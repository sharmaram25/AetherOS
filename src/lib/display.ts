/**
 * One interface, any monitor.
 *
 * The whole OS is laid out in its own pixels and drawn through a single scale factor on <body>:
 * larger on 4K/5K/8K panels running at 100%, slightly smaller on netbooks, 1:1 in between, times
 * the user's own preference. Layout code never sees the physical screen — it works in *local*
 * pixels, and `at()` / `rectOf()` translate pointer events and measured boxes into them.
 */
import { create } from 'zustand';

export interface Display {
  scale: number;
  /** Usable size in local pixels. */
  w: number;
  h: number;
}

/**
 * Scale that suits a physical screen (CSS pixels). Uses the *screen*, not the window, so resizing
 * the browser re-flows the layout rather than shrinking the text, and browser zoom still zooms.
 */
export function autoScale(screenW: number, screenH: number): number {
  const long = Math.max(screenW, screenH), short = Math.min(screenW, screenH);
  if (!(short > 0)) return 1;
  const up = Math.min(long / 2560, short / 1440);
  if (up > 1) return Math.min(4, Math.max(1, Math.round(up * 4) / 4));
  const down = Math.min(long / 1200, short / 720);
  return down < 1 ? Math.max(0.85, Math.round(down * 20) / 20) : 1;
}

/** Never let the interface get so large that nothing fits. */
export function clampScale(wanted: number, w: number, h: number): number {
  const most = Math.max(0.5, Math.min(w / 320, h / 360));
  return Math.round(Math.min(most, Math.max(0.5, wanted)) * 1000) / 1000;
}

const initial = (): Display => (typeof window === 'undefined'
  ? { scale: 1, w: 1280, h: 800 }
  : { scale: 1, w: window.innerWidth, h: window.innerHeight });

export const useDisplay = create<Display>(initial);
export const display = () => useDisplay.getState();

/** A pointer event's position in local pixels. */
export function at(e: { clientX: number; clientY: number }): { x: number; y: number } {
  const { scale } = display();
  return { x: e.clientX / scale, y: e.clientY / scale };
}

/** An element's on-screen box in local pixels. */
export function rectOf(el: Element): DOMRect {
  const r = el.getBoundingClientRect(), { scale } = display();
  return new DOMRect(r.left / scale, r.top / scale, r.width / scale, r.height / scale);
}

let preference = 1;
let auto = 0;
let last = { dpr: 0, sw: 0, iw: 0 };

function measure() {
  const dpr = window.devicePixelRatio || 1, sw = screen.width, iw = window.innerWidth;
  // Some browsers report a smaller screen when the page is zoomed. That isn't a new screen, and
  // compensating for it would cancel the zoom someone just asked for.
  const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(a, b) * 0.012;
  const zoomed = auto > 0 && dpr !== last.dpr && sw !== last.sw && near(sw * dpr, last.sw * last.dpr) && near(iw * dpr, last.iw * last.dpr);
  if (!zoomed) auto = autoScale(sw, screen.height);
  last = { dpr, sw, iw };

  const W = window.innerWidth, H = window.innerHeight;
  if (!(W > 0) || !(H > 0)) return; // hidden
  const scale = clampScale(auto * preference, W, H);
  const w = Math.round((W / scale) * 100) / 100, h = Math.round((H / scale) * 100) / 100;

  const b = document.body.style;
  b.width = `${w}px`;
  b.height = `${h}px`;
  b.transform = `scale(${scale})`;
  b.setProperty('--vw', `${w / 100}px`);
  b.setProperty('--vh', `${h / 100}px`);

  const next: Display = { scale, w, h };
  const cur = display();
  if ((Object.keys(next) as (keyof Display)[]).some((k) => next[k] !== cur[k])) useDisplay.setState(next);
}

/** `factor` is the user's preference on top of the automatic scale. */
export function setDisplayPreference(factor: number) {
  preference = Number.isFinite(factor) ? factor : 1;
  if (started) measure();
}

let started = false;
export function startDisplay() {
  if (started) return;
  started = true;
  measure();
  let raf = 0;
  const soon = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(measure); };
  window.addEventListener('resize', soon);
  document.addEventListener('fullscreenchange', soon);
  // Moving to a monitor with another density doesn't always fire `resize`.
  const watchDensity = () => matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener('change', () => { soon(); watchDensity(); }, { once: true });
  watchDensity();
  window.addEventListener('pageshow', soon);
  // Dragging the browser to another monitor may change nothing but the screen behind it, silently.
  let seen = `${screen.width}x${screen.height}`;
  setInterval(() => { const now = `${screen.width}x${screen.height}`; if (now !== seen) { seen = now; measure(); } }, 1500);
}
