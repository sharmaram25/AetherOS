import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useMotionValue, useSpring, useTransform, type MotionValue } from 'framer-motion';
import { Trash2, LayoutGrid, Pin, PinOff, X, AppWindow, Plus, Settings, ZoomIn } from 'lucide-react';
import { useWindows, wm, dockPrefs, TOPBAR_H, type Win } from '../kernel/windows';
import { getApp, type AppDef } from '../kernel/registry';
import { useSettings, type DockPosition } from '../kernel/settings';
import { useVfs, vfs } from '../kernel/vfs';
import { useNotify } from '../kernel/notify';
import { useTimers } from '../kernel/scheduler';
import { openPath } from '../kernel/launcher';
import { shell, useShell } from './store';
import { AppGlyph, cx, openMenu, openMenuBeside, type MenuItem } from '../ui';
import { emptyTrash } from './commands';
import { TRASH } from '../lib/path';
import { track } from '../lib/gesture';
import { at, display, rectOf, useDisplay } from '../lib/display';
import { dockLayout, fitDock, GAP, LINE, type DockLayout, type DockShape } from '../lib/dock';
import { detent } from '../lib/sound';
import { getDragPaths, hasDragPaths, trashWithUndo } from './fileops';
import { WindowThumb } from './WindowThumb';

/** Apps that know what to do with a file dropped on their icon. */
const OPENS_FILES = new Set(['files', 'notes', 'code', 'photos', 'media', 'sheets', 'preview', 'paint', 'calendar']);

const PAD = 8;           // inside the panel, around the icons
const EDGE = 8;          // between the panel and the screen edge
const PREVIEW_DELAY = 420;
const PREVIEW_GRACE = 220; // time to travel from an icon to its preview

type Slot = { id: string; kind: 'launchpad' | 'app' | 'trash' | 'line'; app?: AppDef };
interface Drag { id: string; x: number; y: number; order: string[]; off: boolean }

/** Unread notifications per app; opening the app counts as having seen them. */
function useBadges() {
  const history = useNotify((s) => s.history);
  const activeApp = useWindows((s) => (s.activeId ? s.wins[s.activeId]?.appId : undefined));
  useEffect(() => {
    if (activeApp && history.some((n) => n.appId === activeApp && !n.read)) {
      useNotify.setState((s) => ({ history: s.history.map((n) => (n.appId === activeApp ? { ...n, read: true } : n)) }));
    }
  }, [activeApp, history]);
  return useMemo(() => {
    const out: Record<string, number> = {};
    for (const n of history) if (n.appId && !n.read) out[n.appId] = (out[n.appId] ?? 0) + 1;
    return out;
  }, [history]);
}

/** Time left on whatever ends first, shown on the Clock icon. */
function useCountdown() {
  return useTimers((s) => {
    void s.tick;
    const ends = s.timers.filter((t) => t.endsAt).map((t) => t.endsAt!);
    if (s.focus.phase !== 'idle' && !s.focus.paused) ends.push(s.focus.endsAt);
    if (!ends.length) return null;
    const left = Math.max(0, Math.min(...ends) - Date.now());
    return left >= 3_600_000 ? `${Math.floor(left / 3_600_000)}h` : left >= 60_000 ? `${Math.ceil(left / 60_000)}m` : `${Math.ceil(left / 1000)}s`;
  });
}

export function Dock() {
  const prefs = useSettings();
  const { pinned, dockMagnify, dockZoom, reducedMotion, set } = prefs;
  const view = useDisplay();
  // What suits this screen, which on touch devices isn't always what was chosen for a desktop.
  const { side, hide: dockAutohide, size: wanted, present } = dockPrefs(prefs, view);
  const vertical = side !== 'bottom';
  const { wins, activeId, ws, overview } = useWindows();
  const panel = useShell((s) => s.panel);
  const trashCount = useVfs((s) => vfs.list(TRASH, s.nodes).length);
  const badges = useBadges();
  const countdown = useCountdown();

  const [near, setNear] = useState(false);
  const nearRef = useRef(false);
  const [drop, setDrop] = useState<string | null>(null);
  /** An icon being dragged: reorders live, and pulling it off the dock unpins it. */
  const [drag, setDrag] = useState<Drag | null>(null);
  const justDragged = useRef(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const [pop, setPop] = useState<{ id: string; preview: boolean } | null>(null);
  const popTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* ---------- What's in the dock ---------- */
  const counting = !!countdown; // a running timer brings Clock into view, wherever it was started
  const slots = useMemo<Slot[]>(() => {
    const order = (drag?.order ?? pinned).filter((id) => getApp(id));
    const running = [...new Set(Object.values(wins).sort((a, b) => a.created - b.created).map((w) => w.appId).concat(counting ? 'clock' : []))].filter((id) => !order.includes(id) && getApp(id));
    const app = (id: string): Slot => ({ id, kind: 'app', app: getApp(id)! });
    if (view.form === 'phone') {
      // A handful of finger-sized icons: what's open first, then favourites. The rest is in Launchpad.
      const fit = Math.max(2, Math.floor((view.w - 40) / (wanted + GAP)) - 1);
      const open = order.filter((id) => Object.values(wins).some((w) => w.appId === id));
      const keep = new Set([...open, ...running, ...order].slice(0, fit));
      return [{ id: 'launchpad', kind: 'launchpad' }, ...[...order, ...running].filter((id) => keep.has(id)).map(app)];
    }
    return [
      { id: 'launchpad', kind: 'launchpad' },
      ...(order.length ? [{ id: 'l1', kind: 'line' } as Slot, ...order.map(app)] : []),
      ...(running.length ? [{ id: 'l2', kind: 'line' } as Slot, ...running.map(app)] : []),
      { id: 'l3', kind: 'line' }, { id: 'trash', kind: 'trash' },
    ];
  }, [pinned, wins, drag?.order, counting, view.form, view.w, wanted]);

  /* ---------- Geometry ---------- */
  const axisStart = vertical ? TOPBAR_H : 0;
  const axisLen = vertical ? view.h - TOPBAR_H : view.w;
  const kinds = useMemo<DockShape['slots']>(() => slots.map((s) => (s.kind === 'line' ? 'line' : 'icon')), [slots]);
  const size = fitDock(kinds, wanted, axisLen - 2 * (PAD + 12));
  const shape = useMemo<DockShape>(() => ({ slots: kinds, size, zoom: dockZoom }), [kinds, size, dockZoom]);
  const restLen = kinds.reduce((n, k) => n + (k === 'icon' ? size : LINE), 0) + GAP * (kinds.length - 1);
  const thickness = size + PAD * 2;

  // Only the *strength* is animated: icons follow the pointer with no lag, and ease in and out.
  const pointer = useMotionValue(0);
  const wantedStrength = useMotionValue(0);
  const strength = useSpring(wantedStrength, { stiffness: 420, damping: 38, mass: 0.6 });
  const geo = useTransform([pointer, strength], ([p, s]: number[]) => dockLayout(shape, p, reducedMotion ? 0 : Math.max(0, Math.min(1, s))));
  const shift = useTransform(geo, (g) => g.shift);
  const canMagnify = dockMagnify && !view.touch && !drag && !reducedMotion && size >= 30;

  const along = (e: { clientX: number; clientY: number }) => (vertical ? at(e).y : at(e).x) - axisStart - (axisLen - restLen) / 2;
  const onMove = (e: React.PointerEvent) => {
    if (e.pointerType === 'touch' || !canMagnify) { wantedStrength.set(0); return; }
    const r = rectOf(rowRef.current!);
    // Moving through a preview or tooltip shouldn't magnify the icons beneath it.
    const cross = vertical ? at(e).x : at(e).y;
    const inside = vertical ? cross >= r.left - size * (dockZoom - 1) && cross <= r.right + size * (dockZoom - 1) : cross >= r.top - size * (dockZoom - 1);
    if (inside) pointer.set(along(e));
    wantedStrength.set(inside ? 1 : 0);
  };

  /* ---------- Hiding ---------- */
  const dockRect = useMemo(() => {
    const main = axisStart + (axisLen - restLen) / 2 - PAD, len = restLen + PAD * 2, t = thickness + EDGE;
    return side === 'bottom' ? { x: main, y: view.h - t, w: len, h: t } : { x: side === 'left' ? 0 : view.w - t, y: main, w: t, h: len };
  }, [axisStart, axisLen, restLen, thickness, side, view]);
  const covered = useMemo(() => {
    const here = Object.values(wins).filter((w) => w.ws === ws && w.state !== 'minimized');
    if (here.some((w) => w.state === 'maximized')) return true;
    const relevant = dockAutohide === 'overlap' ? here : here.filter((w) => w.snap);
    return relevant.some((w) => w.x < dockRect.x + dockRect.w && w.x + w.w > dockRect.x && w.y < dockRect.y + dockRect.h && w.y + w.h > dockRect.y);
  }, [wins, ws, dockAutohide, dockRect]);
  const hidden = !present || !near && !drag && !pop?.preview && !overview && panel !== 'launchpad' && dockAutohide !== 'never' && (dockAutohide === 'always' || covered);

  // Proximity-based reveal: works even when a mouseleave is missed (iframes, drags, re-renders).
  useEffect(() => {
    let dwell: ReturnType<typeof setTimeout> | null = null;
    const update = (on: boolean) => { if (dwell) { clearTimeout(dwell); dwell = null; } nearRef.current = on; setNear(on); };
    const fn = (e: PointerEvent) => {
      const p = at(e), d = side === 'bottom' ? display().h - p.y : side === 'left' ? p.x : display().w - p.x;
      if (nearRef.current) { if (d > thickness + EDGE + 28) update(false); return; }
      // A short dwell, so brushing the edge on the way to a scrollbar doesn't summon the dock.
      if (d <= 4) dwell ??= setTimeout(() => update(true), 70);
      else if (dwell) { clearTimeout(dwell); dwell = null; }
    };
    const leave = () => update(false);
    window.addEventListener('pointermove', fn);
    document.documentElement.addEventListener('pointerleave', leave);
    return () => { if (dwell) clearTimeout(dwell); window.removeEventListener('pointermove', fn); document.documentElement.removeEventListener('pointerleave', leave); };
  }, [side, thickness]);

  /* ---------- Tooltips and window previews ---------- */
  const stopPop = () => { if (popTimer.current) { clearTimeout(popTimer.current); popTimer.current = null; } };
  useEffect(() => stopPop, []);
  const enter = (id: string, windows: number) => {
    stopPop();
    if (drag) return;
    // Once one preview is open, neighbours answer immediately.
    const instant = pop?.preview;
    setPop({ id, preview: !!instant && windows > 0 });
    if (windows && !instant) popTimer.current = setTimeout(() => setPop({ id, preview: true }), PREVIEW_DELAY);
  };
  const leave = () => { stopPop(); if (pop?.preview) popTimer.current = setTimeout(() => setPop(null), PREVIEW_GRACE); else setPop(null); };
  const dismiss = () => { stopPop(); setPop(null); };
  const windowsOf = (id: string) => Object.values(wins).filter((w) => w.appId === id).sort((a, b) => a.created - b.created);

  /* ---------- Actions ---------- */
  const startDrag = (e: React.PointerEvent, app: AppDef) => {
    if (e.button !== 0) return;
    const { x: sx, y: sy } = at(e);
    justDragged.current = false;
    let state: Drag | null = null;
    track(e, {
      move: (ev) => {
        const p = at(ev);
        if (!state) {
          if (Math.hypot(p.x - sx, p.y - sy) < 8) return;
          justDragged.current = true;
          wantedStrength.set(0);
          dismiss();
          state = { id: app.id, x: 0, y: 0, order: pinned, off: false };
        }
        const row = rectOf(rowRef.current!);
        const away = side === 'bottom' ? row.top - p.y : side === 'left' ? p.x - row.right : row.left - p.x;
        const off = away > 60;
        const along = vertical ? p.y : p.x;
        const rest = state.order.filter((id) => id !== app.id);
        // Insert before the first icon whose centre lies beyond the pointer.
        const before = rest.find((id) => {
          const el = rowRef.current!.querySelector(`[data-app="${CSS.escape(id)}"]`), r = el && rectOf(el);
          return !!r && (vertical ? r.top + r.height / 2 : r.left + r.width / 2) > along;
        });
        const order = off ? state.order : before ? rest.flatMap((id) => (id === before ? [app.id, id] : [id])) : [...rest, app.id];
        if (order.join() !== state.order.join() || off !== state.off) detent('tick', useSettings.getState().sounds);
        state = { id: app.id, x: p.x, y: p.y, order, off };
        setDrag(state);
      },
      end: ({ cancelled }) => {
        setDrag(null);
        // The click that follows a drag must not also open the app; one that never comes must not linger.
        setTimeout(() => { justDragged.current = false; });
        if (!state || cancelled) return;
        if (state.off) set({ pinned: pinned.filter((p) => p !== app.id) });
        else set({ pinned: state.order });
      },
    });
  };

  const click = (app: AppDef, e: React.MouseEvent) => {
    if (justDragged.current) return;
    dismiss();
    const mine = windowsOf(app.id);
    if (!mine.length) { wm.open(app.id); return; }
    if (e.shiftKey && !app.single) { wm.open(app.id); return; }
    const active = mine.find((w) => w.id === activeId);
    if (active && mine.length === 1) { wm.minimize(active.id); return; }
    if (active) { wm.focus(mine[(mine.indexOf(active) + 1) % mine.length].id); return; }
    // Return to the window used most recently, preferring this workspace.
    const recent = wm.mru().filter((w) => w.appId === app.id);
    wm.focus((recent.find((w) => w.ws === ws) ?? recent[0]).id);
  };

  // Scrolling over an icon flips through that app's windows.
  const wheelAt = useRef(0);
  const wheel = (app: AppDef, e: React.WheelEvent) => {
    const mine = windowsOf(app.id);
    if (mine.length < 2 || Date.now() - wheelAt.current < 160 || Math.abs(e.deltaY) < 4) return;
    wheelAt.current = Date.now();
    const i = mine.findIndex((w) => w.id === activeId);
    wm.focus(mine[(i + (e.deltaY > 0 ? 1 : -1) + mine.length) % mine.length].id);
  };

  const appMenu = (e: React.MouseEvent, app: AppDef) => {
    dismiss();
    const mine = windowsOf(app.id);
    const isPinned = pinned.includes(app.id);
    openMenuBeside(e, [
      ...(mine.length ? [{ header: `${mine.length} window${mine.length > 1 ? 's' : ''}` } as MenuItem, ...mine.map((w) => ({ label: w.title, icon: AppWindow, checked: w.id === activeId || undefined, onClick: () => wm.focus(w.id) })), { separator: true } as MenuItem] : []),
      ...(!app.single || !mine.length ? [{ label: mine.length ? 'New window' : 'Open', icon: Plus, onClick: () => { wm.open(app.id); } }] : []),
      { label: isPinned ? 'Unpin from dock' : 'Keep in dock', icon: isPinned ? PinOff : Pin, onClick: () => set({ pinned: isPinned ? pinned.filter((p) => p !== app.id) : [...pinned, app.id] }) },
      ...(mine.length ? [{ separator: true } as MenuItem, { label: mine.length > 1 ? 'Close all windows' : 'Quit', icon: X, danger: true, onClick: () => wm.closeApp(app.id) }] : []),
    ], e.currentTarget, side);
  };

  const dockMenu = (e: React.MouseEvent) => {
    dismiss();
    openMenu(e, [
      { label: 'Position on screen', submenu: (['left', 'bottom', 'right'] as DockPosition[]).map((p) => ({ label: p.replace(/^./, (c) => c.toUpperCase()), checked: prefs.dockPosition === p, onClick: () => set({ dockPosition: p }) })) },
      { label: 'Hide', submenu: ([['never', 'Never'], ['maximized', 'Behind maximized windows'], ['overlap', 'When a window overlaps it'], ['always', 'Always']] as const).map(([v, label]) => ({ label, checked: prefs.dockAutohide === v, onClick: () => set({ dockAutohide: v }) })) },
      { label: 'Magnification', icon: ZoomIn, checked: dockMagnify || undefined, onClick: () => set({ dockMagnify: !dockMagnify }) },
      { separator: true },
      { label: 'Dock settings…', icon: Settings, onClick: () => { wm.open('settings', { page: 'desktop' }); } },
    ]);
  };

  // Dragging a divider resizes the dock, like pulling on its edge.
  const startResize = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const from = size, { x: sx, y: sy } = at(e);
    wantedStrength.set(0);
    dismiss();
    track(e, {
      move: (ev) => {
        const p = at(ev), d = side === 'bottom' ? sy - p.y : side === 'left' ? p.x - sx : sx - p.x;
        set({ dockSize: Math.round(Math.max(36, Math.min(72, from + d))) });
      },
      end: ({ cancelled }) => { if (cancelled) set({ dockSize: wanted }); },
    });
  };

  const onKey = (e: React.KeyboardEvent) => {
    const keys = vertical ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
    const d = keys.indexOf(e.key);
    if (d < 0) return;
    e.preventDefault();
    const all = [...rowRef.current!.querySelectorAll<HTMLButtonElement>('button')];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    all[(i + (d ? 1 : -1) + all.length) % all.length]?.focus();
  };

  const away = thickness + EDGE + 24;
  const common = { geo, size, side, dimmed: !!drag };
  const popSlot = pop && !drag ? slots.findIndex((s) => s.id === pop.id) : -1;
  const popped = popSlot >= 0 ? slots[popSlot] : null;

  return (
    <>
      {/* Edge strip: catches the pointer over embedded frames, and reveals the dock during file drags. */}
      <div className={cx('fixed z-40', side === 'bottom' ? 'bottom-0 inset-x-0 h-1' : side === 'left' ? 'left-0 bottom-0 w-1' : 'right-0 bottom-0 w-1')} style={vertical ? { top: TOPBAR_H } : undefined} onDragEnter={() => { nearRef.current = true; setNear(true); }} />
      <motion.div
        className={cx('fixed z-40 flex justify-center items-center pointer-events-none', side === 'bottom' ? 'inset-x-0' : 'bottom-0', side === 'left' && 'left-2', side === 'right' && 'right-2')}
        style={side === 'bottom' ? { bottom: EDGE } : { top: TOPBAR_H }}
        initial={false}
        animate={side === 'bottom' ? { y: hidden ? away : 0, x: 0 } : { x: hidden ? (side === 'left' ? -away : away) : 0, y: 0 }}
        transition={reducedMotion ? { duration: 0 } : { type: 'spring', stiffness: 420, damping: 38 }}
      >
        <motion.div style={vertical ? { y: shift } : { x: shift }} className="pointer-events-auto shrink-0">
          <div
            ref={rowRef}
            role="toolbar"
            aria-label="Dock"
            aria-orientation={vertical ? 'vertical' : 'horizontal'}
            inert={hidden}
            className={cx('relative flex rounded-[22px] glass touch-none border border-line-strong shadow-2xl shadow-black/30', vertical ? 'flex-col' : 'flex-row', side === 'left' ? 'items-start' : 'items-end')}
            style={{ gap: GAP, padding: PAD - 1, [vertical ? 'width' : 'height']: thickness }}
            onPointerMove={onMove}
            onPointerLeave={() => wantedStrength.set(0)}
            onContextMenu={(e) => { if (!e.defaultPrevented) dockMenu(e); }}
            onKeyDown={onKey}
          >
            <AnimatePresence initial={false} mode="popLayout">
              {slots.map((s, i) => {
                if (s.kind === 'line') {
                  return (
                    <div key={s.id} role="separator" onPointerDown={startResize} title="Drag to resize"
                      className={cx('group flex items-center justify-center shrink-0', vertical ? 'w-full cursor-ew-resize' : 'h-full cursor-ns-resize')} style={{ [vertical ? 'height' : 'width']: LINE }}>
                      <span className={cx('bg-line-strong group-hover:bg-accent transition-colors rounded-full', vertical ? 'h-px w-3/5' : 'w-px h-3/5')} />
                    </div>
                  );
                }
                if (s.kind === 'launchpad') {
                  return (
                    <DockItem key={s.id} index={i} {...common} label="Launchpad" onClick={() => { dismiss(); shell.open('launchpad'); }} onEnter={() => enter(s.id, 0)} onLeave={leave}
                      glyph={<div className="w-full h-full rounded-[27%] bg-gradient-to-br from-white/25 to-white/5 border border-white/20 flex items-center justify-center"><LayoutGrid className="w-[46%] h-[46%] text-fg" /></div>} />
                  );
                }
                if (s.kind === 'trash') {
                  return (
                    <div key={s.id} className="shrink-0" onDragOver={(e) => { if (hasDragPaths(e)) { e.preventDefault(); setDrop('trash'); } }} onDragLeave={() => setDrop(null)}
                      onDrop={(e) => { e.preventDefault(); setDrop(null); void trashWithUndo(getDragPaths(e)); }}>
                      <DockItem index={i} {...common} label={trashCount ? `Trash, ${trashCount} item${trashCount > 1 ? 's' : ''}` : 'Trash'} highlight={drop === 'trash'}
                        onClick={() => { dismiss(); wm.open('files', { path: TRASH }); }} onEnter={() => enter(s.id, 0)} onLeave={leave}
                        onContextMenu={(e) => { dismiss(); openMenuBeside(e, [{ label: 'Open Trash', onClick: () => { wm.open('files', { path: TRASH }); } }, { label: 'Empty Trash…', icon: Trash2, danger: true, disabled: !trashCount, onClick: emptyTrash }], e.currentTarget, side); }}
                        glyph={
                          <div className={cx('w-full h-full rounded-[27%] flex items-center justify-center border transition-colors', drop === 'trash' ? 'bg-danger/40 border-danger' : 'bg-gradient-to-br from-white/20 to-white/5 border-white/20')}>
                            <Trash2 className={cx('w-[46%] h-[46%]', trashCount ? 'text-fg fill-fg/20' : 'text-muted')} />
                          </div>
                        } />
                    </div>
                  );
                }
                const app = s.app!, mine = windowsOf(app.id);
                return (
                  <motion.div
                    key={s.id}
                    data-app={app.id}
                    className="shrink-0"
                    layout={drag ? 'position' : false}
                    initial={{ scale: 0.3, opacity: 0 }}
                    animate={{ scale: 1, opacity: drag?.id === app.id ? 0.25 : 1 }}
                    exit={{ scale: 0.3, opacity: 0, transition: { duration: 0.14 } }}
                    transition={reducedMotion ? { duration: 0 } : { type: 'spring', stiffness: 560, damping: 38 }}
                    onPointerDown={(e) => startDrag(e, app)}
                    onAuxClick={(e) => { if (e.button === 1) { dismiss(); wm.open(app.id); } }}
                    onWheel={(e) => wheel(app, e)}
                    onDragOver={(e) => { if (hasDragPaths(e) && OPENS_FILES.has(app.id)) { e.preventDefault(); setDrop(app.id); } }}
                    onDragLeave={() => setDrop((d) => (d === app.id ? null : d))}
                    onDrop={(e) => { e.preventDefault(); setDrop(null); getDragPaths(e).forEach((p) => { if (app.id !== 'files' || vfs.isDir(p)) void openPath(p, app.id); }); }}
                  >
                    <DockItem
                      index={i} {...common} label={app.name} highlight={drop === app.id}
                      running={mine.length} active={mine.some((w) => w.id === activeId)} asleep={mine.length > 0 && mine.every((w) => w.state === 'minimized')}
                      badge={badges[app.id] ? String(Math.min(99, badges[app.id])) : app.id === 'clock' ? countdown : null} badgeTone={badges[app.id] ? 'alert' : 'info'}
                      onClick={(e) => click(app, e)} onContextMenu={(e) => appMenu(e, app)}
                      onEnter={() => enter(app.id, mine.length)} onLeave={leave}
                      glyph={<AppGlyph app={app} size={size} />}
                    />
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        </motion.div>
      </motion.div>

      {popped && !hidden && (
        <Popover key={pop!.preview ? 'preview' : 'tip'} geo={geo} index={popSlot} side={side} axisStart={axisStart} axisLen={axisLen} offset={EDGE + PAD} interactive={pop!.preview}
          onEnter={stopPop} onLeave={leave}>
          {pop!.preview && popped.app && windowsOf(popped.app.id).length
            ? <Previews wins={windowsOf(popped.app.id)} activeId={activeId} vertical={vertical} onPick={(id) => { dismiss(); wm.focus(id); }} />
            : <div className="px-2.5 py-1 text-[12px] font-medium whitespace-nowrap">{popped.app?.name ?? (popped.kind === 'launchpad' ? 'Launchpad' : trashCount ? `Trash · ${trashCount}` : 'Trash')}</div>}
        </Popover>
      )}

      <AnimatePresence>
        {drag && (
          <motion.div
            key="ghost"
            className="fixed left-0 top-0 z-[60] pointer-events-none flex flex-col items-center gap-2"
            style={{ x: drag.x - size / 2, y: drag.y - size / 2 }}
            initial={{ scale: 1 }} animate={{ scale: 1.15, opacity: drag.off ? 0.75 : 1 }}
            exit={{ scale: drag.off ? 0.2 : 1, opacity: 0, transition: { duration: 0.16 } }}
          >
            <AppGlyph app={getApp(drag.id)!} size={size} />
            {drag.off && pinned.includes(drag.id) && <div className="px-2.5 py-1 rounded-lg glass border border-line-strong text-[12px] font-medium shadow-lg whitespace-nowrap">Unpin</div>}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

/* ---------- One icon ---------- */
function DockItem({ geo, index, size, side, label, glyph, onClick, onContextMenu, onEnter, onLeave, running = 0, active, asleep, highlight, badge, badgeTone = 'alert', dimmed }: {
  geo: MotionValue<DockLayout>; index: number; size: number; side: DockPosition; label: string; glyph: React.ReactNode;
  onClick: (e: React.MouseEvent) => void; onContextMenu?: (e: React.MouseEvent) => void; onEnter: () => void; onLeave: () => void;
  running?: number; active?: boolean; asleep?: boolean; highlight?: boolean; badge?: string | null; badgeTone?: 'alert' | 'info'; dimmed?: boolean;
}) {
  const px = useTransform(geo, (g) => g.sizes[index] ?? size);
  const scale = useTransform(px, (p) => p / size);
  // A single hop when the app's first window opens, so a launch is always visibly acknowledged.
  const [hop, setHop] = useState(false);
  const before = useRef(running);
  useEffect(() => {
    const launched = running > 0 && before.current === 0;
    before.current = running;
    if (!launched) return;
    setHop(true);
    const t = setTimeout(() => setHop(false), 520);
    return () => clearTimeout(t);
  }, [running]);
  const out = side === 'bottom' ? [0, -1] : side === 'left' ? [1, 0] : [-1, 0]; // away from the screen edge

  return (
    <motion.button
      style={{ width: px, height: px }}
      className="relative block shrink-0 rounded-[27%] focus-visible:!outline-offset-4"
      onClick={onClick}
      onContextMenu={onContextMenu}
      onPointerEnter={(e) => { if (e.pointerType !== 'touch') onEnter(); }}
      onPointerLeave={onLeave}
      onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) onEnter(); }}
      onBlur={onLeave}
      aria-label={running ? `${label}, ${running} window${running > 1 ? 's' : ''} open` : label}
    >
      {/* The tile scales as one piece, so its symbol, corners and shading keep their proportions. */}
      <motion.div className="absolute left-0 top-0" style={{ width: size, height: size, scale, transformOrigin: '0 0' }}><div
        className={cx('w-full h-full transition-[filter,scale] duration-150', hop && 'dock-hop', highlight && 'scale-115 brightness-125', !dimmed && 'active:brightness-75')}
        style={{ ['--hop-x' as string]: out[0], ['--hop-y' as string]: out[1] }}
      >{glyph}</div></motion.div>
      {badge && (
        <span className={cx('absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full flex items-center justify-center text-[10.5px] font-bold tabular-nums shadow-md animate-pop pointer-events-none', badgeTone === 'alert' ? 'bg-danger text-white' : 'bg-elevated text-fg border border-line-strong')}>{badge}</span>
      )}
      {running > 0 && (
        <span className={cx('absolute flex gap-[3px] pointer-events-none', side === 'bottom' ? '-bottom-[6px] left-1/2 -translate-x-1/2' : 'top-1/2 -translate-y-1/2 flex-col', side === 'left' && '-left-[6px]', side === 'right' && '-right-[6px]')}>
          {Array.from({ length: active ? 1 : Math.min(running, 3) }, (_, i) => (
            <span key={i} className={cx('rounded-full transition-all duration-200', active ? 'bg-accent shadow-[0_0_6px_var(--accent)]' : asleep ? 'bg-fg/30' : 'bg-fg/65')} style={active ? (side === 'bottom' ? { width: 14, height: 4 } : { width: 4, height: 14 }) : { width: 4, height: 4 }} />
          ))}
        </span>
      )}
    </motion.button>
  );
}

/* ---------- Tooltip / preview bubble, glued to its (possibly magnified) icon ---------- */
function Popover({ geo, index, side, axisStart, axisLen, offset, interactive, children, onEnter, onLeave }: {
  geo: MotionValue<DockLayout>; index: number; side: DockPosition; axisStart: number; axisLen: number; offset: number; interactive: boolean; children: React.ReactNode; onEnter: () => void; onLeave: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [half, setHalf] = useState(0);
  const vertical = side !== 'bottom';
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => setHalf((vertical ? el.offsetHeight : el.offsetWidth) / 2);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [vertical]);
  const main = useTransform(geo, (g) => {
    const c = axisStart + (axisLen - g.length) / 2 + g.shift + (g.starts[index] ?? 0) + (g.sizes[index] ?? 0) / 2;
    return Math.round(Math.max(axisStart + 6, Math.min(axisStart + axisLen - 2 * half - 6, c - half)));
  });
  const lift = useTransform(geo, (g) => (g.sizes[index] ?? 0) + offset + 10);

  return createPortal(
    <motion.div
      ref={ref}
      role={interactive ? 'group' : 'tooltip'}
      className={cx('fixed z-[45]', !interactive && 'pointer-events-none')}
      style={side === 'bottom' ? { left: main, bottom: lift } : side === 'left' ? { top: main, left: lift } : { top: main, right: lift }}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
    >
      <div className="glass rounded-xl border border-line-strong shadow-xl shadow-black/25 animate-fade-in">{children}</div>
    </motion.div>,
    document.body,
  );
}

function Previews({ wins, activeId, vertical, onPick }: { wins: Win[]; activeId: string | null; vertical: boolean; onPick: (id: string) => void }) {
  const W = wins.length > 4 ? 140 : 190, H = W * 0.62;
  return (
    <div className={cx('p-2 flex gap-2 max-w-[calc(var(--vw)*100-24px)] max-h-[calc(var(--vh)*100-80px)] overflow-auto', vertical && 'flex-col')}>
      {wins.map((w) => (
        <div key={w.id} className={cx('group/pv relative rounded-xl p-1.5 transition-colors hover:bg-hover shrink-0', w.id === activeId && 'bg-active')} onAuxClick={(e) => { if (e.button === 1) wm.close(w.id); }}>
          <button onClick={() => onPick(w.id)} className="block text-left rounded-lg" style={{ width: W }} aria-label={`Switch to ${w.title}`}>
            <span className="block text-[11.5px] font-medium truncate mb-1.5 pr-6 pl-0.5">{w.title}</span>
            <span className="flex items-center justify-center" style={{ width: W, height: H }}><WindowThumb win={w} width={W} height={H} /></span>
          </button>
          <button onClick={() => wm.close(w.id)} aria-label={`Close ${w.title}`} className="absolute top-1 right-1 w-[22px] h-[22px] rounded-md flex items-center justify-center text-muted opacity-0 group-hover/pv:opacity-100 focus-visible:opacity-100 hover:bg-danger hover:text-white transition-all"><X size={13} /></button>
          {(w.state === 'minimized') && <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded-md bg-black/60 text-white text-[10px] font-medium pointer-events-none">Minimized</span>}
        </div>
      ))}
    </div>
  );
}
