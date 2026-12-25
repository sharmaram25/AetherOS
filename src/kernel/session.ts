/**
 * Session lifecycle: boot → setup | locked → desktop → locked …
 * Locking unmounts every app, drops decrypted caches and forgets the data key.
 */
import { create } from 'zustand';
import {
  readHeader, createVault, unlockVault, encryptedBackend, memoryBackend, rekeyVault, type VaultHeader, type VaultMode,
  getLockout, registerFailure, clearFailures,
} from './vault';
import { vfs, useVfs } from './vfs';
import { PBKDF2_ITERATIONS } from './crypto';
import { acquireVault, releaseVault, initTabCoordinator } from './tablock';
import { resetCryptoLog } from './cryptolog';
import { refreshWelcome, seedFileSystem } from './seed';
import { useWindows, wm, type Rect, type Win } from './windows';
import { flushAppData, loadAppData, resetAppDataCache, setAppData } from './appdata';
import { loadPrivacy, resetSessionGrants } from './privacy';
import { useSettings } from './settings';
import { dialog } from './dialog';
import { readLegacyV1, deleteLegacyV1 } from './db';
import { loadInstalledApps } from '../sdk/apps';
import { startScheduler, stopScheduler } from './scheduler';
import { sound } from '../lib/sound';
import { useNotify, notify } from './notify';

export type Phase = 'boot' | 'setup' | 'locked' | 'desktop';
export type SessionMode = VaultMode | 'guest';

interface SessionStore {
  phase: Phase;
  mode: SessionMode | null;
  header: VaultHeader | null;
  unlockedAt: number;
  busy: boolean;
  /** Why the session was locked, when it wasn't the user's choice (shown on the lock screen). */
  lockReason: string | null;
}

export const useSession = create<SessionStore>(() => ({ phase: 'boot', mode: null, header: null, unlockedAt: 0, busy: false, lockReason: null }));

let locking = false;
const lockHooks = new Set<() => void | Promise<void>>();
/** Apps register a hook to flush unsaved work before the session locks. */
export function onBeforeLock(fn: () => void | Promise<void>) {
  lockHooks.add(fn);
  return () => { lockHooks.delete(fn); };
}

let unsubSession: (() => void) | null = null;
let unsubHealth: (() => void) | null = null;

/** Surface storage failures (e.g. quota exceeded) instead of failing silently. */
function watchStorageHealth() {
  unsubHealth?.();
  unsubHealth = useVfs.subscribe((s, prev) => {
    if (s.saveError && s.saveError !== prev.saveError) {
      notify({ appId: 'settings', title: 'Changes could not be saved', body: `${s.saveError}. AetherOS will keep retrying — free up space or export a backup.`, tone: 'error' });
    } else if (!s.saveError && prev.saveError) {
      notify({ appId: 'settings', title: 'Saving resumed', body: 'All changes are safely stored again.', tone: 'success', transient: true });
    }
  });
}

interface SavedSession { wins: Win[]; ws: number; area?: Rect }

function watchSessionLayout() {
  unsubSession?.();
  let t: ReturnType<typeof setTimeout> | null = null;
  unsubSession = useWindows.subscribe((s, prev) => {
    if (s.wins === prev.wins && s.order === prev.order && s.ws === prev.ws) return;
    if (t) clearTimeout(t);
    t = setTimeout(() => { if (unsubSession) saveLayout(); }, 500);
  });
}

function saveLayout() {
  const s = useWindows.getState();
  setAppData<SavedSession>('session', { wins: s.order.map((id) => s.wins[id]).filter(Boolean).map((w) => ({ ...w, data: safeData(w.data) })), ws: s.ws, area: wm.area() });
}

function safeData(d: unknown) {
  try {
    const s = JSON.stringify(d ?? null);
    return s.length < 20_000 ? JSON.parse(s) : undefined;
  } catch {
    return undefined;
  }
}

async function enterDesktop(mode: SessionMode) {
  await Promise.all([loadPrivacy(), loadInstalledApps()]);
  const saved = await loadAppData<SavedSession | null>('session', null);
  if (useSettings.getState().restoreSession && saved?.wins?.length) {
    wm.hydrate(saved.wins, saved.area);
    wm.switchWs(saved.ws ?? 0);
  }
  watchSessionLayout();
  watchStorageHealth();
  void startScheduler();
  useSession.setState({ phase: 'desktop', mode, unlockedAt: Date.now(), busy: false, lockReason: null });
}

export const session = {
  async boot() {
    const header = await readHeader();
    if (!header) {
      useSession.setState({ phase: 'setup', header: null });
      return;
    }
    useSession.setState({ header, mode: header.mode });
    if (header.mode === 'device') {
      try {
        await session.unlock();
        return;
      } catch (e) {
        console.error(e);
      }
    }
    useSession.setState({ phase: 'locked' });
  },

  async setup(opts: { passphrase: string | null; hint?: string; guest?: boolean; importLegacy?: boolean }) {
    useSession.setState({ busy: true });
    const legacy = opts.importLegacy ? await readLegacyV1() : [];
    const userName = useSettings.getState().userName;
    if (opts.guest) {
      await vfs.mount(memoryBackend(), () => seedFileSystem(vfs, { userName }));
      await enterDesktop('guest');
      return;
    }
    await acquireVault();
    const dek = await createVault(opts.passphrase, opts.hint);
    const header = await readHeader();
    await vfs.mount(encryptedBackend(dek), () => seedFileSystem(vfs, { userName, legacy }));
    if (legacy.length) await deleteLegacyV1();
    useSession.setState({ header });
    clearFailures();
    await enterDesktop(header!.mode);
  },

  /** Throws with a user-facing message on failure. */
  async unlock(passphrase?: string) {
    const lock = getLockout();
    if (lock.until > Date.now()) throw new Error(`Too many attempts. Try again in ${Math.ceil((lock.until - Date.now()) / 1000)}s.`);
    useSession.setState({ busy: true });
    let dek: CryptoKey;
    try {
      dek = await unlockVault(passphrase);
    } catch (e) {
      useSession.setState({ busy: false });
      const l = registerFailure();
      const msg = (e as Error).message || 'Unable to unlock';
      if (l.until > Date.now()) throw new Error(`${msg}. Locked for ${Math.ceil((l.until - Date.now()) / 1000)}s.`);
      throw new Error(msg);
    }
    clearFailures();
    try {
      // Become the only tab allowed to write this vault (others flush and lock).
      await acquireVault();
      await vfs.mount(encryptedBackend(dek));
      await refreshWelcome(vfs, useSettings.getState().userName).catch(() => {});
      const header = await readHeader();
      useSession.setState({ header });
      await enterDesktop(header!.mode);
      if (useSettings.getState().sounds) sound('unlock');
      if (passphrase && header?.mode === 'passphrase' && (header.iter ?? 0) < PBKDF2_ITERATIONS) void upgradeKdf(passphrase);
    } catch (e) {
      releaseVault();
      vfs.detach();
      useSession.setState({ busy: false });
      // The passphrase was right; this is a storage problem, not a brute-force attempt.
      throw new Error(`Unlocked, but your files couldn't be opened: ${(e as Error).message || 'unknown error'}`);
    }
  },

  /** `reason` is set when the system locks on its own (inactivity, another tab). */
  async lock(reason: string | null = null) {
    if (locking) return;
    locking = true;
    try { await lockNow(reason); } finally { locking = false; }
  },

  /** Another tab took over the vault. `graceful` = we were asked and may still flush. */
  async evict({ graceful }: { graceful: boolean }) {
    const s = useSession.getState();
    if (s.phase !== 'desktop' || s.mode === 'guest') { releaseVault(); return; }
    const reason = 'AetherOS was opened in another tab. Unlock here to continue in this one.';
    if (graceful) { await session.lock(reason); return; }
    // The lock was stolen while we were frozen: our state may be stale — write nothing.
    dialog.dismissAll();
    unsubSession?.(); unsubSession = null;
    unsubHealth?.(); unsubHealth = null;
    // Discard queued app data first, so nothing below can schedule a write from stale state.
    resetAppDataCache();
    stopScheduler();
    wm.closeAll();
    vfs.detach();
    resetSessionGrants();
    useNotify.setState({ history: [], toasts: [], centerOpen: false });
    useSession.setState({ phase: 'locked', lockReason: reason });
  },

  async teardown() {
    dialog.dismissAll();
    unsubSession?.();
    unsubSession = null;
    unsubHealth?.();
    unsubHealth = null;
    const guest = useSession.getState().mode === 'guest';
    stopScheduler({ keep: !guest });
    // Persist layout before the windows go away.
    if (!guest) saveLayout();
    await flushAppData();
    wm.closeAll();
    await vfs.unmount();
    resetAppDataCache();
    resetSessionGrants();
    resetCryptoLog();
    releaseVault();
    useNotify.setState({ history: [], toasts: [], centerOpen: false });
  },
};

async function lockNow(reason: string | null) {
  const s = useSession.getState();
  if (s.phase !== 'desktop') return;
  if (s.mode === 'guest') {
    const ok = await dialog.confirm({
      title: 'End guest session?',
      message: 'Guest sessions are never saved. Locking will permanently erase everything from this session.',
      confirmLabel: 'Erase & exit', danger: true,
    });
    if (!ok) return;
    await session.teardown();
    useSession.setState({ phase: 'setup', mode: null });
    return;
  }
  await Promise.allSettled([...lockHooks].map((fn) => fn()));
  // Storage may be refusing writes. When someone is here to answer, don't drop their work
  // without asking; when the system is locking on its own, protecting the data comes first.
  const saved = (await flushAppData()) && (await vfs.flush());
  if (!saved && !reason) {
    const ok = await dialog.confirm({
      title: 'Some changes could not be saved',
      message: `${useVfs.getState().saveError ?? 'Storage refused the write'}. If you lock now, the most recent changes will be lost.`,
      confirmLabel: 'Lock anyway', cancelLabel: 'Stay unlocked', danger: true,
    });
    if (!ok) return;
  }
  await session.teardown();
  if (useSettings.getState().sounds) sound('lock');
  useSession.setState({ phase: 'locked', lockReason: reason });
}

/** Re-wrap the data key with the current KDF cost (vaults created under older, weaker settings). */
async function upgradeKdf(passphrase: string) {
  try {
    const h = useSession.getState().header;
    const header = await rekeyVault(passphrase, passphrase, h?.hint);
    useSession.setState({ header });
    notify({ appId: 'shield', title: 'Key protection upgraded', body: `Your passphrase now uses ${PBKDF2_ITERATIONS.toLocaleString()} PBKDF2 rounds.`, tone: 'success' });
  } catch (e) {
    console.warn('[vault] KDF upgrade skipped', e);
  }
}

initTabCoordinator((opts) => session.evict(opts));

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => { void flushAppData(); void vfs.flush(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { void flushAppData(); void vfs.flush(); }
  });
}
