import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import {
  FolderPlus, FilePlus, NotebookPen, Image, Settings, SquareTerminal, ArrowDownAZ, ExternalLink, Pencil, Trash2, Copy, CopyPlus, Download,
  ShieldCheck, Upload, Eye, Star, Info, Scissors, ClipboardPaste, LayoutDashboard,
} from 'lucide-react';
import { TopBar } from './TopBar';
import { Dock } from './Dock';
import { WindowLayer } from './WindowLayer';
import { Spotlight } from './Spotlight';
import { Launchpad, Switcher, ShortcutsHelp, About } from './Overlays';
import { NotificationCenter } from './NotificationCenter';
import { QuickLook, quickLook } from './QuickLook';
import { Widgets } from './Widgets';
import { useShortcuts, useAutoLock, usePrivacyShield } from './hooks';
import { useShell } from './store';
import { useSettings, type DesktopSort, type DockPosition } from '../kernel/settings';
import { useVfs, vfs, type FsNode } from '../kernel/vfs';
import { wm, dockPrefs, TOPBAR_H } from '../kernel/windows';
import { openPath, importHostFiles, exportToHost, pickHostFiles } from '../kernel/launcher';
import { HOME } from '../lib/path';
import { kindOf } from '../lib/mime';
import { track } from '../lib/gesture';
import { at, useDisplay } from '../lib/display';
import { placeIcons, moveIcons, type Cell } from '../lib/grid';
import { clip, copyInto, duplicate, getDragPaths, hasDragPaths, moveInto, nameProblem, paste, renameItem, setDragPaths, trashWithUndo, useFileClipboard } from './fileops';
import { FileIcon, FileLabel } from './FileIcon';
import { InlineRename, cx, openMenu, type MenuItem } from '../ui';
import { newNote } from './commands';

const DESK = `${HOME}/Desktop`;

const CELL_W = 92, CELL_H = 96, ORIGIN_Y = TOPBAR_H + 14;

export function Desktop() {
  useShortcuts();
  useAutoLock();
  usePrivacyShield();
  const panel = useShell((s) => s.panel);
  const night = useSettings((s) => s.nightLight);
  const shielded = useShell((s) => s.shielded);

  return (
    <div className={cx('absolute inset-0', shielded && 'privacy-blur')}>
      <DesktopSurface />
      <WindowLayer />
      <Dock />
      <TopBar />
      <AnimatePresence>
        {panel === 'spotlight' && <Spotlight key="sp" />}
        {panel === 'launchpad' && <Launchpad key="lp" />}
        {panel === 'center' && <NotificationCenter key="nc" />}
        {panel === 'shortcuts' && <ShortcutsHelp key="sh" />}
        {panel === 'about' && <About key="ab" />}
      </AnimatePresence>
      <QuickLook />
      <Switcher />
      {shielded && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center pointer-events-none">
          <div className="glass rounded-2xl border border-line-strong px-5 py-3 flex items-center gap-2.5 text-[13px] font-medium shadow-2xl"><Eye size={16} className="text-accent" /> Privacy shield active — click to reveal</div>
        </div>
      )}
      {night > 0 && <div className="fixed inset-0 pointer-events-none z-[99990] mix-blend-multiply" style={{ background: `rgba(255, 140, 40, ${night / 3})` }} />}
    </div>
  );
}

const SORTS: { id: Exclude<DesktopSort, 'free'>; label: string }[] = [{ id: 'name', label: 'Name' }, { id: 'kind', label: 'Kind' }, { id: 'modified', label: 'Date modified' }];

/** Icons and widgets keep clear of a dock on their side of the screen. */
const dockRoom = (side: DockPosition) => { const d = dockPrefs(); return d.present && d.side === side ? d.size + 24 : 0; };

function useGrid() {
  const { dockPosition, dockSize } = useSettings();
  const { w, h, form } = useDisplay();
  return useMemo(() => ({
    rows: Math.max(1, Math.floor((h - TOPBAR_H - 20 - Math.max(20, dockRoom('bottom'))) / CELL_H)),
    cols: Math.max(1, Math.floor((w - 28 - dockRoom('left') - dockRoom('right')) / CELL_W)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [dockPosition, dockSize, w, h, form]);
}

const originX = () => 14 + dockRoom('left');
const xy = (c: Cell) => ({ x: originX() + c.c * CELL_W, y: ORIGIN_Y + c.r * CELL_H });

function DesktopSurface() {
  const nodes = useVfs((s) => s.nodes);
  const { showDesktopIcons, showWidgets, desktopSort, desktopLayout, set } = useSettings();
  const clipCount = useFileClipboard((s) => s.paths.length);
  const [selected, setSelected] = useState<string[]>([]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [band, setBand] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [dropping, setDropping] = useState(false);
  const [over, setOver] = useState<string | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const dragFrom = useRef<{ x: number; y: number } | null>(null);
  const grid = useGrid();

  const items = useMemo(() => {
    const list = vfs.list(DESK, nodes).filter((n) => !n.name.startsWith('.'));
    if (desktopSort === 'kind') list.sort((a, b) => Number(b.kind === 'dir') - Number(a.kind === 'dir') || kindOf(a.path).localeCompare(kindOf(b.path)) || a.name.localeCompare(b.name));
    if (desktopSort === 'modified') list.sort((a, b) => b.modified - a.modified);
    return list;
  }, [nodes, desktopSort]);
  const cells = useMemo(() => placeIcons(items.map((n) => n.path), desktopSort === 'free' ? desktopLayout : {}, grid.cols, grid.rows), [items, desktopSort, desktopLayout, grid]);

  // Forget selections of items that no longer exist.
  useEffect(() => { setSelected((s) => (s.every((p) => nodes[p]) ? s : s.filter((p) => nodes[p]))); }, [nodes]);

  const place = (layout: Record<string, Cell>) => set({ desktopSort: 'free', desktopLayout: layout });
  const begin = (path: string) => { setSelected([path]); setRenaming(path); };

  const surfaceMenu = (e: React.MouseEvent) => {
    const cell = cellAt(at(e).x, at(e).y);
    const create = async (name: string, write: (p: string) => Promise<unknown>) => {
      const path = vfs.uniquePath(DESK, name);
      await write(path);
      if (desktopSort === 'free') set({ desktopLayout: { ...cells, [path]: cell } });
      begin(path);
    };
    const menu: MenuItem[] = [
      { label: 'New folder', icon: FolderPlus, onClick: () => void create('New Folder', (p) => vfs.mkdir(p)) },
      { label: 'New text file', icon: FilePlus, onClick: () => void create('Untitled.txt', (p) => vfs.writeText(p, '')) },
      { label: 'New note', icon: NotebookPen, onClick: newNote },
      { label: 'Paste', icon: ClipboardPaste, shortcut: 'Ctrl V', disabled: !clipCount, onClick: () => void paste(DESK).then(setSelected) },
      { label: 'Import files…', icon: Upload, onClick: async () => { const f = await pickHostFiles(); if (f.length) await importHostFiles(f, DESK); } },
      { separator: true },
      { label: 'Sort by', icon: ArrowDownAZ, submenu: [...SORTS.map((s) => ({ label: s.label, checked: desktopSort === s.id, onClick: () => set({ desktopSort: s.id }) })), { separator: true }, { label: 'Keep where I put them', checked: desktopSort === 'free', onClick: () => place(cells) }] },
      { label: 'Open Terminal here', icon: SquareTerminal, onClick: () => { wm.open('terminal', { cwd: DESK }); } },
      { separator: true },
      { label: 'Change wallpaper…', icon: Image, onClick: () => { wm.open('settings', { page: 'appearance' }); } },
      { label: showWidgets ? 'Hide widgets' : 'Show widgets', icon: LayoutDashboard, onClick: () => set({ showWidgets: !showWidgets }) },
      { label: 'Desktop settings…', icon: Settings, onClick: () => { wm.open('settings', { page: 'desktop' }); } },
    ];
    openMenu(e, menu);
  };

  const itemMenu = (e: React.MouseEvent, n: FsNode) => {
    e.stopPropagation();
    const sel = selected.includes(n.path) ? selected : [n.path];
    if (!selected.includes(n.path)) setSelected([n.path]);
    openMenu(e, [
      { label: 'Open', icon: ExternalLink, shortcut: '↵', onClick: () => sel.forEach((p) => void openPath(p)) },
      { label: 'Quick look', icon: Eye, shortcut: 'Space', onClick: () => quickLook(items.map((i) => i.path), n.path, (p) => setSelected([p])) },
      { label: 'Rename', icon: Pencil, shortcut: 'F2', disabled: sel.length > 1, onClick: () => begin(n.path) },
      { label: 'Duplicate', icon: CopyPlus, onClick: () => void duplicate(sel).then(setSelected) },
      { label: 'Copy', icon: Copy, shortcut: 'Ctrl C', onClick: () => clip('copy', sel) },
      { label: 'Cut', icon: Scissors, shortcut: 'Ctrl X', onClick: () => clip('cut', sel) },
      { separator: true },
      { label: n.starred ? 'Remove from Starred' : 'Add to Starred', icon: Star, onClick: () => sel.forEach((p) => vfs.setStarred(p, !n.starred)) },
      ...(n.kind === 'file' ? [{ label: 'Export to computer', icon: Download, onClick: () => sel.forEach((p) => { if (!vfs.isDir(p)) void exportToHost(p); }) }] : []),
      { label: 'Show in Files', icon: Info, onClick: () => { wm.open('files', { path: DESK, select: n.path }); } },
      { separator: true },
      { label: 'Move to Trash', icon: Trash2, danger: true, shortcut: 'Del', onClick: () => void trashWithUndo(sel) },
    ]);
  };

  const cellAt = (x: number, y: number): Cell => ({
    c: Math.max(0, Math.min(grid.cols - 1, Math.floor((x - originX()) / CELL_W))),
    r: Math.max(0, Math.min(grid.rows - 1, Math.floor((y - ORIGIN_Y) / CELL_H))),
  });

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || e.target !== surfaceRef.current) return;
    const add = e.ctrlKey || e.metaKey || e.shiftKey;
    const base = add ? selected : [];
    setSelected(base);
    const { x: sx, y: sy } = at(e);
    track(e, {
      move: (ev) => {
        const p = at(ev), b = { x: Math.min(sx, p.x), y: Math.min(sy, p.y), w: Math.abs(p.x - sx), h: Math.abs(p.y - sy) };
        if (b.w + b.h < 4) return;
        setBand(b);
        const hit = items.filter((n) => {
          const p = xy(cells[n.path]);
          return p.x < b.x + b.w && p.x + CELL_W - 8 > b.x && p.y < b.y + b.h && p.y + CELL_H - 8 > b.y;
        }).map((n) => n.path);
        setSelected([...new Set([...base, ...hit])]);
      },
      end: ({ cancelled }) => { setBand(null); if (cancelled) setSelected(base); },
    });
  };

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDropping(false);
    if (hasDragPaths(e)) {
      const paths = getDragPaths(e);
      const target = cellAt(at(e).x, at(e).y);
      const mine = paths.filter((p) => cells[p]);
      if (mine.length && dragFrom.current) {
        const from = cellAt(dragFrom.current.x, dragFrom.current.y);
        if (target.c !== from.c || target.r !== from.r) place(moveIcons(cells, mine, target.c - from.c, target.r - from.r, grid.cols, grid.rows));
        return;
      }
      const added = e.altKey ? await copyInto(paths, DESK) : await moveInto(paths, DESK);
      if (desktopSort === 'free' && added.length) set({ desktopLayout: { ...cells, [added[0]]: target } });
      setSelected(added);
      return;
    }
    if (e.dataTransfer.files.length) setSelected(await importHostFiles(e.dataTransfer.files, DESK));
  };

  /** Dropping onto a folder puts things inside it. */
  const folderDrop = (n: FsNode) => n.kind !== 'dir' ? {} : {
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); e.stopPropagation(); setDropping(false); if (over !== n.path) setOver(n.path); },
    onDragLeave: () => setOver((o) => (o === n.path ? null : o)),
    onDrop: async (e: React.DragEvent) => {
      const paths = getDragPaths(e);
      if (paths.includes(n.path)) { setOver(null); return; } // dropped on itself: let the desktop place it
      e.preventDefault(); e.stopPropagation(); setOver(null); setDropping(false);
      if (hasDragPaths(e)) { if (e.altKey) await copyInto(paths, n.path); else await moveInto(paths, n.path); }
      else if (e.dataTransfer.files.length) await importHostFiles(e.dataTransfer.files, n.path);
    },
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.target !== surfaceRef.current) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    const last = selected[selected.length - 1];
    const step = (dc: number, dr: number) => {
      const from = cells[last];
      let best: string | null = from ? null : items[0]?.path ?? null, score = Infinity;
      if (from) for (const n of items) {
        const c = cells[n.path], x = c.c - from.c, y = c.r - from.r;
        const along = x * dc + y * dr, across = Math.abs(x * dr) + Math.abs(y * dc);
        if (along > 0 && along + across * 3 < score) { score = along + across * 3; best = n.path; }
      }
      if (best) setSelected(e.shiftKey ? [...new Set([...selected, best])] : [best]);
    };
    if (e.altKey) return;
    if (e.key === 'ArrowDown') step(0, 1);
    else if (e.key === 'ArrowUp') step(0, -1);
    else if (e.key === 'ArrowLeft') step(-1, 0);
    else if (e.key === 'ArrowRight') step(1, 0);
    else if (e.key === 'Delete' || (e.key === 'Backspace' && mod)) { if (selected.length) void trashWithUndo(selected); }
    else if (e.key === 'Enter') selected.forEach((p) => void openPath(p));
    else if (e.key === ' ' && last) quickLook(items.map((i) => i.path), last, (p) => setSelected([p]));
    else if (e.key === 'F2' && last) begin(last);
    else if (e.key === 'Escape') setSelected([]);
    else if (mod && k === 'a') setSelected(items.map((i) => i.path));
    else if (mod && k === 'c') clip('copy', selected);
    else if (mod && k === 'x') clip('cut', selected);
    else if (mod && k === 'v') void paste(DESK).then((p) => p.length && setSelected(p));
    else if (!mod && e.key.length === 1) { const n = items.find((i) => i.name.toLowerCase().startsWith(k)); if (n) setSelected([n.path]); return; }
    else return;
    e.preventDefault();
  };

  return (
    <div
      ref={surfaceRef}
      className="absolute inset-0 z-0 !outline-none"
      aria-label="Desktop"
      onPointerDown={onDown}
      onContextMenu={(e) => e.target === surfaceRef.current && surfaceMenu(e)}
      onDragOver={(e) => { e.preventDefault(); if (!dropping && !hasDragPaths(e)) setDropping(true); }}
      onDragLeave={(e) => { if (!e.relatedTarget || e.target === surfaceRef.current) setDropping(false); }}
      onDrop={onDrop}
      tabIndex={-1}
      onKeyDown={onKey}
    >
      {showDesktopIcons && items.map((n) => {
        const p = xy(cells[n.path]);
        const sel = selected.includes(n.path);
        const editing = renaming === n.path;
        return (
          <div
            key={n.path}
            role="button"
            aria-label={n.name}
            aria-pressed={sel}
            draggable={!editing}
            onDragStart={(e) => {
              dragFrom.current = at(e);
              setDragPaths(e, sel ? selected : [n.path]);
            }}
            onDragEnd={() => { dragFrom.current = null; setOver(null); setDropping(false); }}
            {...folderDrop(n)}
            onPointerDown={(e) => {
              e.stopPropagation();
              if (editing) return;
              surfaceRef.current?.focus({ preventScroll: true });
              if (e.ctrlKey || e.metaKey || e.shiftKey) setSelected((s) => (s.includes(n.path) ? s.filter((x) => x !== n.path) : [...s, n.path]));
              else if (!sel) setSelected([n.path]);
            }}
            onClick={(e) => { if ((e.nativeEvent as PointerEvent).pointerType === 'touch') { if (!editing) void openPath(n.path); return; } if (!e.ctrlKey && !e.metaKey && !e.shiftKey && selected.length > 1) setSelected([n.path]); }}
            onDoubleClick={() => { if (!editing) void openPath(n.path); }}
            onContextMenu={(e) => itemMenu(e, n)}
            className="absolute left-0 top-0 flex flex-col items-center gap-1 p-1.5 rounded-xl transition-transform duration-300 ease-[cubic-bezier(.2,.8,.2,1)]"
            style={{ transform: `translate(${p.x}px, ${p.y}px)`, width: CELL_W - 8, zIndex: editing ? 2 : undefined }}
          >
            <div className={cx('rounded-xl p-1.5 transition-all duration-150', sel && 'bg-white/20', over === n.path && 'bg-accent/40 ring-2 ring-accent scale-110')}>
              <FileIcon node={n} size={52} />
            </div>
            {editing
              ? <InlineRename value={n.name} selectStem={n.kind === 'file'} className="text-center" validate={nameProblem(DESK, n.name)} onDone={async (v) => {
                setRenaming(null);
                if (v) { const np = await renameItem(n, v); if (np) setSelected([np]); }
                surfaceRef.current?.focus({ preventScroll: true });
              }} />
              : <span title={n.name} className={cx('text-[11.5px] leading-tight text-center px-1 py-0.5 -mx-1.5 rounded-md [overflow-wrap:anywhere] max-w-[calc(100%+12px)] text-white', sel ? 'line-clamp-4' : 'line-clamp-2', ' [text-shadow:0_1px_3px_rgba(0,0,0,0.8)]', sel && 'bg-accent [text-shadow:none] text-accent-fg')}><FileLabel name={n.name} full={sel} /></span>}
          </div>
        );
      })}
      {band && <div className="fixed border border-accent/70 bg-accent/15 rounded-sm pointer-events-none" style={{ left: band.x, top: band.y, width: band.w, height: band.h }} />}
      {dropping && (
        <div className="fixed inset-3 top-[40px] rounded-3xl border-2 border-dashed border-white/50 bg-white/5 flex items-center justify-center pointer-events-none animate-fade-in">
          <div className="glass rounded-2xl px-5 py-3 text-[14px] font-medium flex items-center gap-2 border border-line-strong"><ShieldCheck size={17} className="text-success" /> Drop to import & encrypt</div>
        </div>
      )}
      {showWidgets && <Widgets />}
    </div>
  );
}
