/**
 * Offline support. Keeps one complete copy of this version of AetherOS, and serves only that copy,
 * so an open desktop never mixes code from two versions. Holds program files only: nothing a person
 * creates ever passes through here.
 *
 * vite.config.ts fills in the version and the file list when building.
 */
const VERSION = '__VERSION__';
const FILES = __FILES__;
const CACHE = `aetheros-${VERSION}`;
const base = new URL(self.registration.scope);
const urlOf = (f) => new URL(f, base).href;
const SHELL = urlOf('index.html');
const wanted = new Set(FILES.map(urlOf));

/** Hosts often answer a missing file with their start page. That must never be stored as a script. */
const sound = (url, res) => res.ok && !res.redirected && (url === SHELL || !/text\/html/.test(res.headers.get('content-type') || ''));

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const queue = [...wanted];
    const worker = async () => {
      for (let url = queue.pop(); url; url = queue.pop()) {
        // Files under /assets/ carry their contents' fingerprint in the name, so an older copy is the same file.
        const old = url.includes('/assets/') ? await caches.match(url) : undefined;
        const res = old || await fetch(url, { cache: url.includes('/assets/') ? 'default' : 'reload', credentials: 'same-origin' });
        if (!sound(url, res)) throw new Error(`Could not store ${url}`);
        await cache.put(url, res);
      }
    };
    try { await Promise.all(Array.from({ length: 6 }, worker)); }
    catch (err) { await caches.delete(CACHE); throw err; } // all or nothing
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('aetheros-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => {
  if (e.data === 'use-now') void self.skipWaiting();
});

async function stored(url, req) {
  // Opening would create it: a copy that was removed (shell/desktopOnly.ts) must stay removed.
  const cache = await caches.has(CACHE).then((kept) => (kept ? caches.open(CACHE) : null)).catch(() => null);
  const hit = await cache?.match(url);
  if (hit) return hit;
  const res = await fetch(req);
  // Large optional parts are kept the first time they're used.
  if (cache && sound(url, res) && res.status === 200) await cache.put(url, res.clone()).catch(() => {});
  return res;
}

self.addEventListener('fetch', (e) => {
  const { request: req } = e;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return;
  url.search = ''; url.hash = '';
  if (req.mode === 'navigate') {
    if (/\.[a-z0-9]+$/i.test(url.pathname) && url.href !== SHELL) return; // a file, not the app
    e.respondWith(stored(SHELL, SHELL));
  } else if (wanted.has(url.href) || url.pathname.startsWith(`${base.pathname}assets/`)) e.respondWith(stored(url.href, req));
});
