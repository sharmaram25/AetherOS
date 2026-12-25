import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dockLayout, fitDock, GAP, LINE } from './dock';
import { moveIcons, placeIcons } from './grid';
import { autoScale, clampScale, formOf, useDisplay } from './display';
import { formatRoute, parseRoute, routeData } from './route';
import { fitRect, reflow, setCloseGuard, useWindows, wm, workArea, zoneRect, type Rect } from '../kernel/windows';
import { useSettings } from '../kernel/settings';

describe('dock', () => {
  const shape = { slots: ['icon', 'icon', 'line', 'icon', 'icon', 'icon'] as ('icon' | 'line')[], size: 50, zoom: 1.6 };
  const rest = dockLayout(shape, 0, 0);
  it('rests at its plain size', () => {
    expect(rest.sizes).toEqual([50, 50, LINE, 50, 50, 50]);
    expect(rest.length).toBe(250 + LINE + 5 * GAP);
    expect(rest.shift).toBe(0);
  });
  it('keeps the spot under the pointer still while icons grow', () => {
    for (let at = 0; at <= rest.length; at += 7) {
      const z = dockLayout(shape, at, 1);
      const i = rest.starts.findIndex((s, n) => at <= s + rest.sizes[n]);
      const inside = (at - rest.starts[i]) / rest.sizes[i];
      const now = inside < 0 ? z.starts[i] - (rest.starts[i] - at) : z.starts[i] + inside * z.sizes[i];
      // Both docks are centred on the same point.
      expect(now - z.length / 2 + z.shift).toBeCloseTo(at - rest.length / 2, 6);
    }
  });
  it('shrinks to fit, but stays usable', () => {
    expect(fitDock(shape.slots, 50, 1000)).toBe(50);
    const s = fitDock(shape.slots, 50, 200);
    expect(s * 5 + LINE + GAP * 5).toBeLessThanOrEqual(200);
    expect(fitDock(shape.slots, 50, 10)).toBe(24);
  });
});

describe('desktop icons', () => {
  const key = (r: Record<string, { c: number; r: number }>) => Object.values(r).map((p) => `${p.c},${p.r}`);
  it('gives everything its own cell and keeps saved places', () => {
    const r = placeIcons(['a', 'b', 'c', 'constructor'], { b: { c: 0, r: 0 }, c: { c: 0, r: 0 } }, 4, 3);
    expect(r.b).toEqual({ c: 0, r: 0 });
    expect(new Set(key(r)).size).toBe(4);
  });
  it('finds room for icons saved on a larger screen', () => {
    const r = placeIcons(['a', 'b'], { a: { c: 20, r: 2 } }, 3, 3);
    expect(r.a.c).toBeLessThan(3);
  });
  it('moves a group without breaking its shape, leaving the grid or losing icons', () => {
    const now = { a: { c: 0, r: 0 }, b: { c: 0, r: 1 }, c: { c: 2, r: 0 }, d: { c: 2, r: 1 } };
    const r = moveIcons(now, ['a', 'b'], 9, 0, 3, 3);
    expect(r).toEqual({ a: { c: 2, r: 0 }, b: { c: 2, r: 1 }, c: { c: 0, r: 0 }, d: { c: 0, r: 1 } });
    expect(moveIcons(now, ['a'], 0, 0, 3, 3)).toBe(now);
  });
});

describe('any screen', () => {
  it('picks a scale that suits the monitor', () => {
    expect(autoScale(1920, 1080)).toBe(1);
    expect(autoScale(1366, 768)).toBe(1);
    expect(autoScale(3840, 2160)).toBe(1.5);
    expect(autoScale(7680, 4320)).toBe(3);
    expect(autoScale(3440, 1440)).toBe(1); // ultrawide: more room, same size
    expect(autoScale(1024, 600)).toBe(0.85);
    expect(autoScale(390, 844, true)).toBe(1);
    expect(autoScale(0, 0)).toBe(1);
  });
  it('turning a monitor on its side changes nothing about the size', () => {
    expect(autoScale(2160, 3840)).toBe(autoScale(3840, 2160));
  });
  it('never scales so far that nothing fits', () => {
    expect(clampScale(3, 800, 600)).toBeCloseTo(600 / 360, 3);
    expect(clampScale(0.1, 800, 600)).toBe(0.5);
  });
  it('tells phones, tablets and desktops apart, also sideways', () => {
    expect([formOf(390, 844), formOf(844, 390), formOf(820, 1180), formOf(1440, 900), formOf(1180, 500)]).toEqual(['phone', 'tablet', 'tablet', 'desktop', 'desktop']);
  });
});

describe('addresses', () => {
  const known = (a: string) => ['settings', 'files', 'ext:pomo', 'calendar'].includes(a);
  it('opens apps and pages', () => {
    expect(parseRoute('#/settings/privacy', known)).toEqual({ app: 'settings', slug: 'privacy' });
    expect(parseRoute('#/Files/', known)).toEqual({ app: 'files' });
    expect(parseRoute('#/ext%3Apomo', known)).toEqual({ app: 'ext:pomo' });
    expect(parseRoute('', known)).toBeNull();
    expect(routeData({ app: 'calendar', slug: '2026-12-26' })).toEqual({ date: '2026-12-26' });
  });
  it('survives anything else', () => {
    for (const bad of ['#/nope', '#/%', '#/../../etc', '#/constructor', `#/${'a'.repeat(500)}`, '#/<script>']) expect(parseRoute(bad, known)).toBeUndefined();
    expect(parseRoute('#/settings/not-a-page', known)).toEqual({ app: 'settings' });
    expect(parseRoute('#/files/secret/path', known)).toEqual({ app: 'files' });
  });
  it('round-trips, and never writes a page it does not know', () => {
    expect(parseRoute(formatRoute({ app: 'ext:pomo' }), known)).toEqual({ app: 'ext:pomo' });
    expect(formatRoute({ app: 'files', slug: 'Private folder' })).toBe('#/files');
    expect(formatRoute(null)).toBe('#/');
  });
});

describe('windows', () => {
  const screen = (w: number, h: number) => { useDisplay.setState({ w, h, scale: 1, form: formOf(w, h), touch: false }); wm.refit(); };
  const win = (id: string) => useWindows.getState().wins[id];
  const rect = ({ x, y, w, h }: Rect) => ({ x, y, w, h });
  beforeEach(() => { wm.closeAll(); screen(1440, 900); });
  afterEach(() => { useSettings.getState().set({ dockPosition: 'bottom', dockAutohide: 'maximized' }); });

  it('returns to exactly the same place after a trip to a smaller screen', () => {
    const id = wm.open('files')!;
    wm.setBounds(id, { x: 700, y: 300, w: 640, h: 480 });
    const before = rect(win(id));
    screen(800, 600); screen(1024, 700);
    expect(win(id).x + win(id).w).toBeLessThanOrEqual(1024);
    screen(1440, 900);
    expect(rect(win(id))).toEqual(before);
  });
  it('opens windows completely on screen, whatever its shape', () => {
    for (const [w, h] of [[1080, 1920], [1024, 700], [3440, 1440], [820, 1180], [1280, 640]]) {
      wm.closeAll(); screen(w, h);
      const a = workArea();
      for (let i = 0; i < 8; i++) for (const app of ['calendar', 'code', 'terminal', 'calculator']) {
        const r = win(wm.open(app)!);
        expect(r.x).toBeGreaterThanOrEqual(a.x); expect(r.y).toBeGreaterThanOrEqual(a.y);
        expect(r.x + r.w).toBeLessThanOrEqual(a.x + a.w); expect(r.y + r.h).toBeLessThanOrEqual(a.y + a.h);
        wm.close(r.id, true);
      }
    }
  });
  it('keeps every title bar within reach', () => {
    const a = workArea();
    for (const r of [{ x: -5000, y: -5000, w: 500, h: 400 }, { x: 9999, y: 9999, w: 500, h: 400 }, { x: 0, y: 0, w: 9999, h: 9999 }]) {
      const f = fitRect(r, a);
      expect(f.x + f.w).toBeGreaterThanOrEqual(a.x + 120);
      expect(f.x).toBeLessThanOrEqual(a.x + a.w - 120);
      expect(f.y).toBeGreaterThanOrEqual(a.y);
      expect(f.y).toBeLessThanOrEqual(a.y + a.h - 40);
    }
  });
  it('keeps corner windows in their corner', () => {
    const from = { x: 0, y: 30, w: 1920, h: 1050 }, to = { x: 0, y: 30, w: 1280, h: 690 };
    expect(reflow({ x: 1320, y: 480, w: 600, h: 600 }, from, to)).toEqual({ x: 680, y: 120, w: 600, h: 600 });
  });
  it('snapped halves meet in the middle and undo to the old size', () => {
    const l = zoneRect('left'), r = zoneRect('right');
    expect(r.x - (l.x + l.w)).toBeCloseTo(6, 5);
    const id = wm.open('files')!, before = rect(win(id));
    wm.snap(id, 'left'); wm.snap(id, 'max'); wm.toggleMaximize(id);
    expect(rect(win(id))).toEqual(before);
  });
  it('a window with unsaved work can refuse to close, also when asking fails', async () => {
    const id = wm.open('files')!;
    let answer: () => boolean = () => false;
    setCloseGuard(id, () => answer());
    wm.close(id); await new Promise((r) => setTimeout(r));
    expect(win(id)).toBeDefined();
    answer = () => { throw new Error('disk full'); };
    wm.close(id); await new Promise((r) => setTimeout(r));
    expect(win(id)).toBeDefined();
    answer = () => true;
    wm.close(id); await new Promise((r) => setTimeout(r));
    expect(win(id)).toBeUndefined();
  });
  it('ignores damaged windows in a saved session', () => {
    wm.open('files');
    const good = Object.values(useWindows.getState().wins)[0];
    wm.hydrate([good, { ...good, id: 'b', x: NaN }, { ...good, id: 'c', appId: 'gone' }, null as never]);
    expect(Object.keys(useWindows.getState().wins)).toEqual([good.id]);
  });
});
