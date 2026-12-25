/**
 * The Aether SDK runtime injected into every sandboxed app.
 *
 * Apps run in `<iframe sandbox="allow-scripts">` with an opaque origin: they cannot read
 * AetherOS storage, cookies or the parent DOM, and SANDBOX_CSP cuts them off from the network.
 * Everything an app can do goes through this message bridge, where each call is checked against
 * the app's declared permissions and the user's consent.
 */

/**
 * A policy of their own for apps, previews and scripts. The page's policy has to allow the hosts AI
 * models are downloaded from; code from elsewhere must not even reach those, or it could use them
 * to send data out. It can only narrow what the page allows, in development too.
 */
export const SANDBOX_CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; worker-src blob:; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'">`;

export const SDK_RUNTIME = `
(() => {
  // Peer connections aren't covered by the policy above.
  for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel']) { try { delete window[k]; Object.defineProperty(window, k, { value: undefined }); } catch {} }
  let seq = 0;
  const pending = new Map();
  const handlers = {};
  addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.__aether !== true || e.source !== parent) return;
    if (d.id && pending.has(d.id)) {
      const p = pending.get(d.id); pending.delete(d.id);
      d.error ? p.reject(new Error(d.error)) : p.resolve(d.result);
    } else if (d.event) {
      if (d.event === 'theme') applyTheme(d.data);
      (handlers[d.event] || []).forEach((f) => { try { f(d.data); } catch (err) { console.error(err); } });
    }
  });
  const call = (method, ...params) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    parent.postMessage({ __aether: true, id, method, params }, '*');
  });
  function applyTheme(t) {
    if (!t) return;
    const r = document.documentElement;
    r.style.setProperty('--aether-accent', t.accent);
    r.style.colorScheme = t.dark ? 'dark' : 'light';
    r.dataset.theme = t.dark ? 'dark' : 'light';
  }
  applyTheme(window.__AETHER_THEME);
  window.aether = {
    version: '1.0',
    call,
    on: (event, fn) => { (handlers[event] = handlers[event] || []).push(fn); },
    info: () => call('app.info'),
    theme: () => call('theme.get'),
    setTitle: (t) => call('window.setTitle', String(t)),
    notify: (title, body) => call('notify', String(title), body == null ? undefined : String(body)),
    clipboard: { write: (text) => call('clipboard.write', String(text)) },
    storage: {
      get: (key) => call('storage.get', String(key)),
      set: (key, value) => call('storage.set', String(key), value),
      remove: (key) => call('storage.remove', String(key)),
      keys: () => call('storage.keys'),
    },
    fs: {
      open: (opts) => call('fs.pickOpen', opts || {}),
      save: (name, content, opts) => call('fs.pickSave', String(name), content, opts || {}),
      read: (path) => call('fs.readText', String(path)),
      write: (path, text) => call('fs.writeText', String(path), String(text)),
      list: (path) => call('fs.list', String(path || '~')),
    },
  };
  // The browser's own message boxes would freeze the whole desktop, so apps get one of ours.
  window.alert = (m) => { call('ui.alert', String(m)).catch(() => {}); };
  // Work inside an app counts as being here, so AetherOS doesn't lock in the middle of it.
  let told = 0;
  const busy = (e) => { const now = Date.now(); if (e.isTrusted && now - told > 5000) { told = now; parent.postMessage({ __aether: true, method: 'activity' }, '*'); } };
  for (const ev of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(ev, busy, { passive: true, capture: true });
  addEventListener('pointerdown', () => parent.postMessage({ __aether: true, method: 'window.focus' }, '*'), true);
  window.addEventListener('error', (e) => parent.postMessage({ __aether: true, method: 'log', params: ['error', String(e.message)] }, '*'));
})();
`;

/** `extra` is trusted script that runs before the app's own. */
export function buildSandboxDocument(html: string, theme: { dark: boolean; accent: string }, extra = '') {
  const accent = /^#[0-9a-f]{3,8}$/i.test(theme.accent) ? theme.accent : '#6d7cff';
  const boot = `<script>window.__AETHER_THEME=${JSON.stringify({ dark: !!theme.dark, accent })};</script><script>${SDK_RUNTIME}</script>${extra && `<script>${extra}</script>`}`;
  const base = `<style>:root{--aether-accent:${accent};color-scheme:${theme.dark ? 'dark' : 'light'}}html,body{margin:0}</style>`;
  // Always first, whatever the app's own markup looks like: a policy placed at the app's <head> tag
  // could be dodged with a fake one inside a comment. The parser merges what follows into the page.
  return `<!doctype html><meta charset="utf-8">${SANDBOX_CSP}${boot}${base}${html.replace(/^\s*<!doctype[^>]*>/i, '')}`;
}
