/**
 * Single-writer guarantee across browser tabs.
 *
 * The VFS keeps its directory index in memory, so two tabs writing the same vault would silently
 * overwrite each other's changes. Only the tab holding the `aether-vault` Web Lock may mount it.
 *
 * Hand-off is cooperative: a tab that wants the vault broadcasts "claim"; the current holder
 * flushes its pending writes, locks itself and releases the lock. If the holder is frozen
 * (backgrounded, suspended) and doesn't respond, the lock is stolen after a timeout — and the
 * evicted tab discards its in-memory state without writing, so stale data can never win.
 */
const LOCK = 'aether-vault';
const CLAIM_TIMEOUT = 4000;

type Evict = (opts: { graceful: boolean }) => Promise<void>;

let release: (() => void) | null = null;
let channel: BroadcastChannel | null = null;
let evict: Evict | null = null;

const supported = () => typeof navigator !== 'undefined' && !!navigator.locks && typeof BroadcastChannel !== 'undefined';

export function initTabCoordinator(onEvict: Evict) {
  evict = onEvict;
  if (!supported() || channel) return;
  channel = new BroadcastChannel('aether-session');
  channel.onmessage = (e) => {
    if (e.data?.type === 'claim' && release) void evict?.({ graceful: true });
  };
}

export const holdsVault = () => !!release || !supported();

function request(opts: LockOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    let acquired = false;
    navigator.locks
      .request(LOCK, opts, () => new Promise<void>((done) => {
        acquired = true;
        release = () => { release = null; done(); };
        resolve();
      }))
      .catch((e: DOMException) => {
        if (acquired && e.name === 'AbortError') {
          // Another tab stole the lock while we were unresponsive: drop state, write nothing.
          release = null;
          void evict?.({ graceful: false });
        } else if (!acquired) reject(e);
      });
  });
}

/** Become the vault's only writer, asking any other tab to step aside first. */
export async function acquireVault(): Promise<void> {
  if (!supported() || release) return;
  channel?.postMessage({ type: 'claim' });
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), CLAIM_TIMEOUT);
  try {
    await request({ mode: 'exclusive', signal: ac.signal });
  } catch (e) {
    if ((e as DOMException).name !== 'AbortError') throw e;
    await request({ mode: 'exclusive', steal: true });
  } finally {
    clearTimeout(timer);
  }
}

export function releaseVault() {
  release?.();
}
