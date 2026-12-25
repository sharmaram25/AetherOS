import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Plus } from 'lucide-react';
import { useWindows, wm, workArea, WORKSPACES, TOPBAR_H, type Rect, type Win } from '../kernel/windows';
import { getApp } from '../kernel/registry';
import { useSettings } from '../kernel/settings';
import { display, useDisplay } from '../lib/display';
import { WindowFrame, SnapPreview } from './WindowFrame';
import { AppGlyph, cx } from '../ui';

function overviewLayout(wins: Win[]): Record<string, Rect> {
  const out: Record<string, Rect> = {};
  if (!wins.length) return out;
  const { w: sw0, h: sh0 } = display(), tight = sw0 < 700 || sh0 < 600;
  const top = TOPBAR_H + (tight ? 84 : 150), bottom = tight ? 80 : 110, side = tight ? 16 : 60, gap = tight ? 16 : 40;
  const W = sw0 - side * 2, H = sh0 - top - bottom;
  const n = wins.length, area = workArea();
  let best = { cols: 1, rows: n, cell: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cw = (W - gap * (cols - 1)) / cols, ch = (H - gap * (rows - 1)) / rows;
    const cell = Math.min(cw / 16, ch / 10);
    if (cell > best.cell) best = { cols, rows, cell };
  }
  const { cols, rows } = best;
  const cw = (W - gap * (cols - 1)) / cols, ch = (H - gap * (rows - 1)) / rows;
  wins.forEach((w, i) => {
    const r = Math.floor(i / cols), c = i % cols;
    const inRow = r === rows - 1 ? n - r * cols : cols;
    const rowOffset = ((cols - inRow) * (cw + gap)) / 2;
    const ww = w.state === 'maximized' ? area.w : w.w;
    const wh = w.state === 'maximized' ? area.h : w.h;
    const s = Math.min(1, (cw - 10) / ww, (ch - 36) / wh);
    const sw = ww * s, sh = wh * s;
    out[w.id] = { x: side + rowOffset + c * (cw + gap) + (cw - sw) / 2, y: top + r * (ch + gap) + (ch - 36 - sh) / 2, w: sw, h: sh };
  });
  return out;
}

export function WindowLayer() {
  const { wins, order, activeId, ws, overview } = useWindows();
  const screen = useDisplay();

  // Stable render order (by creation) so windows never remount; stacking comes from z-index.
  const list = useMemo(() => Object.values(wins).sort((a, b) => a.created - b.created), [wins]);
  const zOf = useMemo(() => Object.fromEntries(order.map((id, i) => [id, i + 10])), [order]);
  const layout = useMemo(() => (overview ? overviewLayout(order.map((id) => wins[id]).filter((w) => w && w.ws === ws)) : {}), [overview, wins, order, ws, screen.w, screen.h]); // eslint-disable-line react-hooks/exhaustive-deps

  // Focus windows when the user clicks into an iframe inside them (iframes swallow pointer events).
  useEffect(() => {
    const onBlur = () => setTimeout(() => {
      const el = document.activeElement as HTMLElement | null;
      if (el?.tagName === 'IFRAME') {
        const id = el.closest<HTMLElement>('[data-win]')?.dataset.win;
        if (id && useWindows.getState().activeId !== id) wm.focus(id);
      }
    });
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);

  // Keep every window reachable when the browser window shrinks, and snapped ones snapped.
  useEffect(() => {
    const fit = () => wm.refit();
    fit(); // remember which screen the windows are laid out for
    const unscreen = useDisplay.subscribe(fit);
    // The dock's size, side and hiding change how much room windows have.
    const unsub = useSettings.subscribe((s, p) => { if (s.dockAutohide !== p.dockAutohide || s.dockPosition !== p.dockPosition || (s.dockSize !== p.dockSize && s.dockAutohide === 'never')) fit(); });
    return () => { unscreen(); unsub(); };
  }, []);

  // Overview: arrows pick a window, Enter opens it, Delete closes it.
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => { setPicked(overview ? useWindows.getState().activeId : null); }, [overview]);
  useEffect(() => {
    if (!overview) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const ids = Object.keys(layout);
      const go = (dx: number, dy: number) => {
        const from = picked && layout[picked] ? layout[picked] : null;
        if (!from) { setPicked(ids[0] ?? null); return; }
        const cx0 = from.x + from.w / 2, cy0 = from.y + from.h / 2;
        let best: string | null = null, score = Infinity;
        for (const id of ids) {
          const r = layout[id], ox = r.x + r.w / 2 - cx0, oy = r.y + r.h / 2 - cy0;
          const along = ox * dx + oy * dy, across = Math.abs(ox * dy) + Math.abs(oy * dx);
          if (id === picked || along <= 1) continue;
          if (along + across * 2 < score) { score = along + across * 2; best = id; }
        }
        if (best) setPicked(best);
      };
      if (e.key === 'Escape') wm.toggleOverview(false);
      else if (e.key === 'ArrowLeft') go(-1, 0);
      else if (e.key === 'ArrowRight') go(1, 0);
      else if (e.key === 'ArrowUp') go(0, -1);
      else if (e.key === 'ArrowDown') go(0, 1);
      else if (e.key === 'Enter' && picked && layout[picked]) { wm.focus(picked); wm.toggleOverview(false); }
      else if (e.key === 'Delete' && picked) wm.close(picked);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [overview, layout, picked]);

  return (
    <>
      <AnimatePresence>
        {overview && (
          <motion.div
            key="ov-bg"
            className="fixed inset-0 bg-black/45 backdrop-blur-md"
            style={{ zIndex: 5 }}
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            onClick={() => wm.toggleOverview(false)}
          />
        )}
      </AnimatePresence>
      <div className="fixed inset-0 pointer-events-none" style={{ zIndex: overview ? 6 : 1 }}>
        <div className="pointer-events-auto">
          <AnimatePresence>
            {list.map((w) => (
              <WindowFrame
                key={w.id}
                win={w}
                z={zOf[w.id] ?? 1}
                active={w.id === activeId}
                currentWs={ws}
                overviewRect={overview ? layout[w.id] ?? null : null}
                picked={overview && picked === w.id}
              />
            ))}
          </AnimatePresence>
        </div>
      </div>
      {overview && <WorkspaceStrip />}
      <SnapPreview />
    </>
  );
}

function WorkspaceStrip() {
  const { wins, ws } = useWindows();
  return (
    <motion.div
      initial={{ y: -30, opacity: 0 }} animate={{ y: 0, opacity: 1 }}
      className="fixed left-0 right-0 flex justify-center gap-4 @max-3xl/screen:gap-2"
      style={{ top: TOPBAR_H + 24, zIndex: 7 }}
    >
      {Array.from({ length: WORKSPACES }, (_, i) => {
        const items = Object.values(wins).filter((w) => w.ws === i);
        return (
          <button
            key={i}
            onClick={() => wm.switchWs(i)}
            aria-label={`Workspace ${i + 1}, ${items.length} window${items.length === 1 ? '' : 's'}`}
            className={cx('w-[168px] h-[96px] @max-3xl/screen:w-[76px] @max-3xl/screen:h-[52px] overflow-hidden shrink-0 rounded-xl border-2 p-2 flex flex-col transition-all text-left',
              i === ws ? 'border-accent bg-white/15' : 'border-white/15 bg-white/5 hover:bg-white/10')}
          >
            <div className="text-[11px] font-semibold text-white/80"><span className="@max-3xl/screen:hidden">Workspace </span>{i + 1}</div>
            <div className="flex-1 flex flex-wrap gap-1 items-end content-end @max-3xl/screen:hidden">
              {items.slice(0, 8).map((w) => {
                const app = getApp(w.appId);
                return app ? <AppGlyph key={w.id} app={app} size={20} /> : null;
              })}
              {!items.length && <span className="text-[11px] text-white/40 flex items-center gap-1"><Plus size={11} /> Empty</span>}
            </div>
          </button>
        );
      })}
    </motion.div>
  );
}
