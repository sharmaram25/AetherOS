/**
 * Back, Forward and links, for an operating system.
 *
 * A history entry is a *place*: the window in front, and where that window is (a folder, a note, a
 * settings page). Places are kept in memory only. The browser's own history gets an opaque number
 * and an address without anything personal in it (see lib/route.ts).
 *
 * Rather than pushing entries by hand all over the code, we watch the state that matters and
 * reconcile: whenever things settle, compare "where are we" with "what does the current entry say"
 * and push, replace or do nothing. Entries whose window is gone are skipped over.
 */
import { useEffect, useRef } from 'react';
import { useWindows, wm } from './windows';
import { getApp } from './registry';
import { useDialogs, cancelDialog } from './dialog';
import { useSession } from './session';
import { toast } from './notify';
import { randomId } from './crypto';
import { formatRoute, parseRoute, routeData, type Route } from '../lib/route';

interface Place { win: string | null; app: string | null; at?: unknown; slug?: string; overlay?: boolean }

/* ---------- What the rest of the system tells us ---------- */
interface Spot { at: unknown; slug?: string; go: (at: any) => void }
const spots = new Map<string, Spot>();

/**
 * Tell the router where a window is. `go` must bring the window back to a place it reported
 * earlier. `slug` is a public name for the place and only for pages that reveal nothing personal.
 */
export function useNav<T>(winId: string, here: T, go: (at: T) => void, slug?: string) {
  const goRef = useRef(go);
  goRef.current = go;
  const key = JSON.stringify(here) ?? '';
  useEffect(() => {
    spots.set(winId, { at: here, slug, go: (v) => goRef.current(v) });
    schedule();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [winId, key, slug]);
  useEffect(() => () => { spots.delete(winId); }, [winId]);
}

/** Things that cover the desktop and that Back should close first (topmost last). */
interface Layer { isOpen: () => boolean; close: () => void }
const layers: Layer[] = [];
export function addLayer(layer: Layer, subscribe: (fn: () => void) => unknown) {
  layers.push(layer);
  subscribe(() => schedule());
}
const topLayer = () => {
  const { stack } = useDialogs.getState();
  if (stack.length) return { close: () => cancelDialog(stack[stack.length - 1]) };
  for (let i = layers.length - 1; i >= 0; i--) if (layers[i].isOpen()) return layers[i];
  return null;
};

/* ---------- History ---------- */
let session = randomId(8);
let entries = new Map<number, Place>();
let idx = 0;
let running = false;
let pending: ReturnType<typeof setTimeout> | null = null;
/** We asked the browser to step back over a closed overlay and are waiting for it to happen. */
let stepping: { to: number; timer: ReturnType<typeof setTimeout> } | null = null;
/** Until then, changes are the result of a Back/Forward and refine that entry instead of adding one. */
let settling = 0;
/** An address opened before the desktop was ready (locked, first run). */
let waiting: Route | null = null;

const same = (a: Place | undefined, b: Place) => !!a && !a.overlay === !b.overlay && a.win === b.win && JSON.stringify(a.at) === JSON.stringify(b.at);
const known = (id: string) => { const a = getApp(id); return !!a && !a.hidden; };

function here(): Place {
  const { activeId, wins } = useWindows.getState();
  const w = activeId ? wins[activeId] : undefined;
  const spot = w && spots.get(w.id);
  return { win: w?.id ?? null, app: w?.appId ?? null, at: spot?.at, slug: spot?.slug, ...(topLayer() ? { overlay: true } : {}) };
}

function write(how: 'push' | 'replace', p: Place) {
  const i = how === 'push' ? idx + 1 : idx;
  const app = p.app && known(p.app) ? p.app : null;
  try {
    // Browsers refuse (and may throw) when a page navigates too often; the app itself must not care.
    history[how === 'push' ? 'pushState' : 'replaceState']({ aether: session, i }, '', formatRoute(app ? { app, slug: p.slug } : null));
  } catch { how = 'replace'; }
  if (how === 'push') { idx = i; for (const k of entries.keys()) if (k > i) entries.delete(k); }
  entries.set(idx, p);
  // The tab title ends up in the browser's history too, so it names the app and never the document.
  const name = app && getApp(app)?.name;
  document.title = name ? `${name} — AetherOS` : 'AetherOS';
}

function schedule() {
  if (!running || pending) return;
  pending = setTimeout(() => { pending = null; reconcile(); });
}

function reconcile() {
  if (!running || stepping) return;
  const now = here(), cur = entries.get(idx);
  if (same(cur, now)) { if (cur!.slug !== now.slug) write('replace', now); return; }
  if (cur?.overlay && !now.overlay) {
    // The overlay closed by itself. If it led nowhere, take its entry off the stack again.
    if (same(entries.get(idx - 1), now)) {
      stepping = { to: idx - 1, timer: setTimeout(() => { stepping = null; schedule(); }, 400) };
      history.back();
    } else write('replace', now);
    return;
  }
  const refine = !cur
    || (Date.now() < settling && !now.overlay)
    || (cur.win === now.win && cur.at === undefined && !now.overlay)          // the app finished loading
    || (!!cur.win && !useWindows.getState().wins[cur.win] && !now.overlay);  // that window was closed
  write(refine ? 'replace' : 'push', now);
}

function onPop(e: PopStateEvent) {
  const st = e.state as { aether?: string; i?: number } | null;
  if (stepping) {
    const ours = st?.aether === session && st.i === stepping.to;
    clearTimeout(stepping.timer);
    stepping = null;
    if (ours) { idx = st!.i!; schedule(); return; }
  }
  if (!st || typeof st.i !== 'number' || st.aether !== session) {
    // Typed or clicked address, or an entry from before a reload: all we have is the URL.
    const typed = !st;
    if (typed) { idx += 1; for (const k of entries.keys()) if (k >= idx) entries.delete(k); } else if (typeof st!.i === 'number') idx = st!.i;
    const r = parseRoute(location.hash, known);
    if (r === undefined && typed && running) toast('That link doesn’t lead anywhere in AetherOS', 'warn');
    if (!running) { waiting = r ?? null; hide(); return; }
    settling = Date.now() + 500;
    if (r) openRoute(r); else if (r === null && useWindows.getState().activeId && !topLayer()) showNothing();
    write('replace', here());
    schedule();
    return;
  }
  if (!running) { idx = st.i; hide(); return; }

  const dir = Math.sign(st.i - idx) || -1;
  idx = st.i;
  settling = Date.now() + 500;

  // Back closes whatever is on top before it goes anywhere.
  const layer = topLayer();
  if (layer && dir < 0) { layer.close(); schedule(); return; }

  const target = entries.get(idx);
  const now = here();
  const dead = !target || target.overlay || (target.win !== null && !useWindows.getState().wins[target.win]);
  if (dead || same(target, now)) {
    if (entries.has(idx + dir)) { history.go(dir); return; }
    write('replace', now); // nothing further that way: stay where we are
    return;
  }
  if (target.win === null) showNothing();
  else {
    const w = useWindows.getState();
    if (w.activeId !== target.win || w.wins[target.win].state === 'minimized') wm.focus(target.win);
    const spot = spots.get(target.win);
    if (spot && target.at !== undefined && JSON.stringify(spot.at) !== JSON.stringify(target.at)) {
      try { spot.go(target.at); } catch (err) { console.warn('[router] could not return to a place', err); }
    }
  }
  schedule();
}

/** Back to a bare desktop: tuck away what's in front, without the "Show desktop" toggle. */
function showNothing() {
  const { wins, ws } = useWindows.getState();
  Object.values(wins).filter((w) => w.ws === ws && w.state !== 'minimized').forEach((w) => wm.minimize(w.id));
}

function openRoute(r: Route) {
  const data = routeData(r);
  // Bring back the window that's already there rather than opening another one.
  const open = wm.mru().find((w) => w.appId === r.app);
  if (open) {
    wm.focus(open.id);
    if (data) wm.navigate(open.id, data);
  } else wm.open(r.app, data);
}

/** While locked, the address bar shouldn't say what was open. */
function hide() {
  try { history.replaceState({ aether: session, i: idx }, '', '#/'); } catch { /* rate limited */ }
  document.title = 'AetherOS';
}

function start() {
  if (running) return;
  running = true;
  session = randomId(8);
  entries = new Map();
  if (waiting) { settling = Date.now() + 800; openRoute(waiting); waiting = null; }
  write('replace', here());
}

function stop() {
  if (!running) return;
  running = false;
  if (pending) { clearTimeout(pending); pending = null; }
  if (stepping) { clearTimeout(stepping.timer); stepping = null; }
  entries.clear();
  spots.clear();
  session = randomId(8); // entries from this session can no longer be resolved
  hide();
}

let booted = false;
export function startRouter() {
  if (booted) return;
  booted = true;
  const st = history.state as { i?: number } | null;
  if (typeof st?.i === 'number' && st.i >= 0) idx = st.i;
  // A host that serves the app for every path lets people use /notes as well as /#/notes.
  const base = new URL('.', document.baseURI).pathname;
  const path = location.pathname.startsWith(base) ? location.pathname.slice(base.length).replace(/^index\.html$/, '') : '';
  if (path && !location.hash) { try { history.replaceState(history.state, '', `${base}#/${path}`); } catch { /* ignore */ } }
  waiting = parseRoute(location.hash, (id) => known(id) || id.startsWith('ext:')) ?? null;

  window.addEventListener('popstate', onPop);
  // Shortcuts on the installed app's icon come here instead of reloading (and locking) an open desktop.
  (window as unknown as { launchQueue?: { setConsumer(fn: (p: { targetURL?: string }) => void): void } }).launchQueue?.setConsumer(({ targetURL }) => {
    try { const { hash } = new URL(targetURL ?? ''); if (hash.length > 2 && hash !== location.hash) location.hash = hash; } catch { /* nothing to open */ }
  });
  useWindows.subscribe((s, p) => { if (s.activeId !== p.activeId || s.overview !== p.overview || s.wins !== p.wins) schedule(); });
  useDialogs.subscribe(schedule);
  addLayer({ isOpen: () => useWindows.getState().overview, close: () => wm.toggleOverview(false) }, () => {});
  const follow = (phase: string) => (phase === 'desktop' ? start() : stop());
  useSession.subscribe((s, p) => { if (s.phase !== p.phase) follow(s.phase); });
  follow(useSession.getState().phase);

  // Leaving is only ever interrupted when something would actually be lost.
  window.addEventListener('beforeunload', (e) => {
    const s = useSession.getState();
    if (s.phase !== 'desktop') return;
    if (s.mode === 'guest' || wm.hasUnsaved() || unsaved()) { e.preventDefault(); e.returnValue = ''; }
  });
}

let unsaved = () => false;
export const setUnsavedCheck = (fn: () => boolean) => { unsaved = fn; };
