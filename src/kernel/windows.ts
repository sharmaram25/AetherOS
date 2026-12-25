import { create } from 'zustand';
import { randomId } from './crypto';
import { getApp } from './registry';
import { settings, type DockAutohide, type DockPosition } from './settings';
import { display } from '../lib/display';

export const TOPBAR_H = 30;
export const WORKSPACES = 4;

export type SnapZone = 'left' | 'right' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'max';

export interface Rect { x: number; y: number; w: number; h: number }

export interface Win extends Rect {
  id: string;
  appId: string;
  title: string;
  state: 'normal' | 'minimized' | 'maximized';
  snap: SnapZone | null;
  restore?: Rect;
  z: number;
  ws: number;
  data?: any;
  created: number;
  /**
   * Where the window belongs, and the work area it was placed in. Kept while the window is re-fitted
   * to other screens, so returning to the first one puts it back exactly.
   */
  home?: Rect & { area: Rect };
}

interface WinStore {
  wins: Record<string, Win>;
  order: string[];
  activeId: string | null;
  ws: number;
  overview: boolean;
  switcher: { index: number } | null;
}

export const useWindows = create<WinStore>(() => ({
  wins: {},
  order: [],
  activeId: null,
  ws: 0,
  overview: false,
  switcher: null,
}));

const S = () => useWindows.getState();
let nonce = 0;
const closeGuards = new Map<string, () => boolean | Promise<boolean>>();
/** Windows whose guard is currently asking the user something. */
const closing = new Set<string>();
/** What "Show desktop" hid on each workspace, so it can bring it back. */
const hidden = new Map<number, string[]>();

/** Let an app intercept closing (e.g. to ask about unsaved changes). Return false to cancel. */
export function setCloseGuard(id: string, fn: (() => boolean | Promise<boolean>) | null) {
  if (fn) closeGuards.set(id, fn); else closeGuards.delete(id);
}
const dirty = new Set<string>();
/** Mark a window as holding work that isn't saved anywhere yet. */
export function setDirty(id: string, on: boolean) {
  if (on) dirty.add(id); else dirty.delete(id);
}
let cascade = 0;
/** The work area windows are currently laid out for. */
let laidOut: Rect | null = null;

/** Space windows may fill. A dock that never hides gets its own strip instead of covering them. */
export function workArea(): Rect {
  const { side, hide, size, present } = dockPrefs();
  const { w, h } = display();
  const inset = present && hide === 'never' ? size + 30 : 0;
  const a = { x: 0, y: TOPBAR_H, w, h: h - TOPBAR_H };
  if (side === 'bottom') a.h -= inset; else a.w -= inset;
  if (side === 'left') a.x += inset;
  return a;
}

/**
 * How the dock behaves on *this* screen. Without a mouse there is no edge to hover, so on touch
 * screens it stays put; on phones it becomes a bar along the bottom, out of the keyboard's way.
 */
export function dockPrefs(s = settings(), d = display()): { side: DockPosition; hide: DockAutohide; size: number; present: boolean } {
  const small = d.form === 'phone' || (d.touch && d.h < 560);
  return {
    side: small ? 'bottom' : s.dockPosition,
    hide: d.touch || small ? 'never' : s.dockAutohide,
    size: small ? 46 : d.touch ? Math.max(46, s.dockSize) : s.dockSize,
    present: !(d.touch && d.h < 420),
  };
}

export function zoneRect(zone: SnapZone): Rect {
  const a = workArea();
  const g = 6;
  const hw = Math.round(a.w / 2), hh = Math.round(a.h / 2);
  switch (zone) {
    case 'left': return { x: a.x + g, y: a.y + g, w: hw - g * 1.5, h: a.h - g * 2 };
    case 'right': return { x: a.x + hw + g / 2, y: a.y + g, w: hw - g * 1.5, h: a.h - g * 2 };
    case 'top-left': return { x: a.x + g, y: a.y + g, w: hw - g * 1.5, h: hh - g * 1.5 };
    case 'top-right': return { x: a.x + hw + g / 2, y: a.y + g, w: hw - g * 1.5, h: hh - g * 1.5 };
    case 'bottom-left': return { x: a.x + g, y: a.y + hh + g / 2, w: hw - g * 1.5, h: hh - g * 1.5 };
    case 'bottom-right': return { x: a.x + hw + g / 2, y: a.y + hh + g / 2, w: hw - g * 1.5, h: hh - g * 1.5 };
    case 'max': return a;
  }
}

export const MIN_W = 320, MIN_H = 220;

/** Keep a window's title bar reachable whatever size the screen is now. */
export function fitRect(r: Rect, area = workArea()): Rect {
  const w = Math.max(MIN_W, Math.min(r.w, area.w));
  const h = Math.max(MIN_H, Math.min(r.h, area.h));
  const grab = 120;
  return {
    w, h,
    // A window as large as the screen has nowhere better to be than its corner.
    x: r.w >= area.w ? area.x : Math.round(Math.min(Math.max(r.x, area.x + grab - w), area.x + area.w - grab)),
    y: r.h >= area.h ? area.y : Math.round(Math.min(Math.max(r.y, area.y), area.y + area.h - 40)),
  };
}

/** Move a rect from one work area to another, keeping its place in proportion and its size if it fits. */
export function reflow(r: Rect, from: Rect, to: Rect): Rect {
  const w = Math.max(Math.min(MIN_W, to.w), Math.min(r.w, to.w)), h = Math.max(Math.min(MIN_H, to.h), Math.min(r.h, to.h));
  const slide = (pos: number, size: number, a0: number, a: number, b0: number, b: number, now: number) => {
    const free = a - size;
    const share = free > 0 ? Math.max(0, Math.min(1, (pos - a0) / free)) : 0.5;
    return Math.round(b0 + share * Math.max(0, b - now));
  };
  return { w, h, x: slide(r.x, r.w, from.x, from.w, to.x, to.w, w), y: slide(r.y, r.h, from.y, from.h, to.y, to.h, h) };
}
const sameArea = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

const okRect = (r: Partial<Rect> | undefined): r is Rect => !!r && [r.x, r.y, r.w, r.h].every(Number.isFinite);

function patch(id: string, p: Partial<Win>) {
  const w = S().wins[id];
  if (!w) return;
  useWindows.setState((s) => ({ wins: { ...s.wins, [id]: { ...w, ...p } } }));
}

function topVisible(exclude?: string): string | null {
  const { order, wins, ws } = S();
  for (let i = order.length - 1; i >= 0; i--) {
    const w = wins[order[i]];
    if (w && w.id !== exclude && w.ws === ws && w.state !== 'minimized') return w.id;
  }
  return null;
}

export const wm = {
  /** Open an app. Single-window apps come forward instead of opening twice. */
  open(appId: string, data?: any): string | null {
    const app = getApp(appId);
    if (!app) return null;
    const { wins, ws } = S();
    if (app.single) {
      const existing = Object.values(wins).find((w) => w.appId === appId);
      if (existing) {
        if (data !== undefined) wm.navigate(existing.id, data);
        if (existing.ws !== ws) wm.switchWs(existing.ws);
        wm.focus(existing.id);
        return existing.id;
      }
    }
    const area = workArea();
    // Roomy screens get roomier windows.
    const grow = Math.max(1, Math.min(1.35, area.w / 1700, area.h / 950));
    const w = Math.min(Math.round(app.width * grow), area.w - 40);
    const h = Math.min(Math.round(app.height * grow), area.h - 80);
    const offset = (cascade++ % 6) * 28;
    // Each new window steps aside a little, but always opens completely on screen.
    const inside = (v: number, lo: number, room: number) => Math.round(Math.max(lo + Math.min(8, room / 2), Math.min(v, lo + room - 8)));
    const x = inside(area.x + (area.w - w) / 2 - 80 + offset, area.x, area.w - w);
    const y = inside(area.y + (area.h - h) / 2 - 50 + offset, area.y, area.h - h);
    const id = `${appId}-${randomId(6)}`;
    // On a phone-sized screen a floating window is only in the way.
    const small = area.w < 640 || area.h < 440;
    const win: Win = {
      id, appId, title: app.name, x, y, w, h,
      state: small ? 'maximized' : 'normal', snap: small ? 'max' : null, z: 0, ws, created: Date.now(),
      data: data !== undefined ? { ...data, _n: ++nonce } : undefined,
    };
    useWindows.setState((s) => ({ wins: { ...s.wins, [id]: win }, order: [...s.order, id], activeId: id, overview: false }));
    return id;
  },

  /** Restore a window from a saved session without side effects. */
  hydrate(saved: Win[], area?: Rect) {
    const wins: Record<string, Win> = {};
    for (const w of saved) {
      if (!w?.id || !getApp(w.appId) || !okRect(w)) continue;
      const restore = okRect(w.restore) ? w.restore : undefined;
      const home = okRect(w.home) && okRect(w.home.area) ? w.home : undefined;
      wins[w.id] = { ...w, restore, home, ws: Math.min(WORKSPACES - 1, Math.max(0, w.ws | 0)) };
    }
    const order = [...new Set(saved.map((w) => w?.id))].filter((id) => wins[id]);
    useWindows.setState({ wins, order });
    // The session may have been saved on a different screen.
    laidOut = okRect(area) ? area : workArea();
    wm.refit();
    useWindows.setState({ activeId: topVisible() });
  },

  /** Re-fit every window after the browser window changes size. */
  refit() {
    const { wins } = S();
    const to = workArea(), from = laidOut ?? to;
    laidOut = to;
    const next: Record<string, Win> = {};
    let changed = false;
    for (const w of Object.values(wins)) {
      const home = w.home ?? { x: w.x, y: w.y, w: w.w, h: w.h, area: from };
      const free = !w.snap && w.state !== 'maximized';
      const rect = !free ? (w.snap && w.snap !== 'max' ? zoneRect(w.snap) : { x: w.x, y: w.y, w: w.w, h: w.h })
        : sameArea(home.area, to) ? fitRect(home) : reflow(home, home.area, to);
      const restore = w.restore && (sameArea(from, to) ? fitRect(w.restore) : reflow(w.restore, from, to));
      next[w.id] = { ...w, ...rect, restore, home: free && !sameArea(home.area, to) ? home : undefined };
      changed ||= w.state === 'maximized' || rect.x !== w.x || rect.y !== w.y || rect.w !== w.w || rect.h !== w.h;
    }
    if (changed || !sameArea(from, to)) useWindows.setState({ wins: next });
  },

  close(id: string, force = false) {
    const guard = closeGuards.get(id);
    if (guard && !force) {
      if (closing.has(id)) return; // already asking
      closing.add(id);
      wm.focus(id); // the question should appear over the window it's about
      void (async () => guard())()
        // A guard that fails (say, because saving did) must never cost the user their work.
        .catch((e) => { console.error('[wm] close guard', e); return false; })
        .then((ok) => { closing.delete(id); if (ok) wm.close(id, true); });
      return;
    }
    closeGuards.delete(id);
    closing.delete(id);
    dirty.delete(id);
    useWindows.setState((s) => {
      const { [id]: _gone, ...rest } = s.wins;
      return { wins: rest, order: s.order.filter((o) => o !== id) };
    });
    useWindows.setState({ activeId: topVisible() });
  },

  closeAll() {
    closeGuards.clear();
    closing.clear();
    dirty.clear();
    hidden.clear();
    useWindows.setState({ wins: {}, order: [], activeId: null, overview: false, switcher: null });
  },

  closeApp(appId: string) {
    Object.values(S().wins).filter((w) => w.appId === appId).forEach((w) => wm.close(w.id));
  },

  /** Close without consulting close guards (used by apps after they've handled the prompt). */
  forceClose(id: string) {
    wm.close(id, true);
  },

  focus(id: string) {
    const w = S().wins[id];
    if (!w) return;
    if (w.state === 'minimized') patch(id, { state: w.restore && w.snap === 'max' ? 'maximized' : 'normal' });
    if (w.ws !== S().ws) useWindows.setState({ ws: w.ws });
    useWindows.setState((s) => ({ order: [...s.order.filter((o) => o !== id), id], activeId: id }));
  },

  minimize(id: string) {
    patch(id, { state: 'minimized' });
    useWindows.setState({ activeId: topVisible(id) });
  },

  toggleMaximize(id: string) {
    const w = S().wins[id];
    if (!w) return;
    if (w.state === 'maximized' || w.snap) wm.unsnap(id);
    else wm.snap(id, 'max');
  },

  snap(id: string, zone: SnapZone) {
    const w = S().wins[id];
    if (!w) return;
    const restore = w.snap || w.state === 'maximized' ? w.restore : { x: w.x, y: w.y, w: w.w, h: w.h };
    if (zone === 'max') patch(id, { state: 'maximized', snap: 'max', restore });
    else patch(id, { ...zoneRect(zone), state: 'normal', snap: zone, restore, home: undefined });
    wm.focus(id);
  },

  unsnap(id: string, at?: { x: number; y: number }) {
    const w = S().wins[id];
    if (!w) return;
    const r = w.restore ?? { x: w.x, y: w.y, w: Math.min(w.w, 900), h: Math.min(w.h, 640) };
    patch(id, { ...r, ...(at ?? {}), state: 'normal', snap: null, restore: undefined, home: undefined });
  },

  setBounds(id: string, b: Partial<Rect>) {
    patch(id, { ...b, home: undefined });
  },

  setTitle(id: string, title: string) {
    if (S().wins[id]?.title !== title) patch(id, { title });
  },

  /** Send an open window somewhere (a folder, a page), the way `open` does for single-window apps. */
  navigate(id: string, data: any) {
    patch(id, { data: { ...data, _n: ++nonce } });
  },

  hasUnsaved: () => [...dirty].some((id) => S().wins[id]),

  /** The area windows are laid out in, saved with the session so other screens can translate it. */
  area: () => laidOut ?? workArea(),

  setData(id: string, data: any) {
    patch(id, { data });
  },

  moveToWs(id: string, ws: number) {
    patch(id, { ws });
    if (S().activeId === id) useWindows.setState({ activeId: topVisible(id) });
  },

  switchWs(ws: number) {
    if (ws < 0 || ws >= WORKSPACES) return;
    useWindows.setState({ ws });
    useWindows.setState({ activeId: topVisible() });
  },

  toggleOverview(on?: boolean) {
    useWindows.setState((s) => ({ overview: on ?? !s.overview, switcher: null }));
  },

  showDesktop() {
    const { wins, ws } = S();
    const visible = Object.values(wins).filter((w) => w.ws === ws && w.state !== 'minimized');
    if (visible.length) {
      hidden.set(ws, S().order.filter((id) => visible.some((w) => w.id === id)));
      visible.forEach((w) => patch(w.id, { state: 'minimized' }));
      useWindows.setState({ activeId: null });
      return;
    }
    // Nothing to hide: bring back what the last "Show desktop" put away, in the same order.
    const back = (hidden.get(ws) ?? []).filter((id) => wins[id]?.ws === ws);
    hidden.delete(ws);
    back.forEach((id) => wm.focus(id));
  },

  /** Alt+Tab ordering: most recently focused first, across workspaces. */
  mru(): Win[] {
    const { order, wins } = S();
    return [...order].reverse().map((id) => wins[id]).filter(Boolean);
  },

  appWindows(appId: string) {
    return Object.values(S().wins).filter((w) => w.appId === appId);
  },
};
