/** Works without a connection, and updates without surprises: a new version waits until it's convenient. */
import { create } from 'zustand';
import { notify, toast } from './notify';
import { session, useSession } from './session';

export const useOffline = create<{ state: 'off' | 'preparing' | 'ready' | 'update' }>(() => ({ state: 'off' }));

let reg: ServiceWorkerRegistration | null = null;
let told = false;

function look() {
  if (!reg) return;
  // The first install has nothing to replace; only a second one is an update.
  if (reg.waiting && navigator.serviceWorker.controller) {
    useOffline.setState({ state: 'update' });
    tell();
  } else useOffline.setState({ state: reg.active ? 'ready' : 'preparing' });
}

function tell() {
  if (told || useSession.getState().phase !== 'desktop') return;
  told = true;
  notify({
    appId: 'settings', tone: 'info', title: 'A new version of AetherOS is ready',
    body: useSession.getState().mode === 'guest' ? 'It will be used the next time you start.' : 'Restarting takes a moment. Your windows come back as they are.',
    actions: useSession.getState().mode === 'guest' ? [] : [{ label: 'Restart now', run: () => void applyUpdate() }],
  });
}

export async function startOffline() {
  if (!('serviceWorker' in navigator)) return;
  try {
    reg = await navigator.serviceWorker.register(new URL('sw.js', document.baseURI), { updateViaCache: 'none' });
  } catch (e) {
    console.warn('[offline] not available', e);
    return;
  }
  const watch = (sw: ServiceWorker | null) => sw?.addEventListener('statechange', look);
  watch(reg.installing);
  reg.addEventListener('updatefound', () => { watch(reg!.installing); look(); });
  look();
  useSession.subscribe((s, p) => { if (s.phase !== p.phase && reg?.waiting) look(); });
  // Long-lived tabs would otherwise never hear of an update.
  let last = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || Date.now() - last < 3_600_000) return;
    last = Date.now();
    void reg?.update().catch(() => {});
  });
}

export async function checkForUpdate() {
  if (!reg) return;
  try {
    await reg.update();
    if (!reg.installing && !reg.waiting) toast('You have the latest version', 'success');
    else if (reg.installing) toast('A new version is downloading');
  } catch { toast('Couldn’t check for updates', 'warn', 'Are you online?'); }
}

/** Saves and closes everything the way locking does, then starts the new version. */
export async function applyUpdate() {
  const next = reg?.waiting;
  if (!next) return;
  await session.lock('AetherOS is restarting to finish an update.');
  if (useSession.getState().phase === 'desktop') return; // changed their mind
  let gone = false;
  const go = () => { if (!gone) { gone = true; location.reload(); } };
  navigator.serviceWorker.addEventListener('controllerchange', go, { once: true });
  setTimeout(go, 4000);
  next.postMessage('use-now');
}
