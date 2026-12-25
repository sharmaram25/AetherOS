import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft, ChevronRight, ChevronUp, Home, Monitor, FileText, Download, Image, Music, Video, Trash2, Star, Search, LayoutGrid,
  List, FolderPlus, Upload, ArrowUpDown, PanelRight, ExternalLink, Pencil, Copy, Scissors, ClipboardPaste, Lock, Info, RotateCcw,
  NotebookPen, Code2, HardDrive, Clock, CopyPlus, Eye, X, Hash, FilePlus, SquareTerminal, AppWindow, Check, History, Binary, ChevronDown,
} from 'lucide-react';
import type { AppProps } from '../kernel/registry';
import { useVfs, vfs, type FsNode, type BlobInspection } from '../kernel/vfs';
import { downloadBlob } from '../lib/download';
import { wm } from '../kernel/windows';
import { toast, toastUndo } from '../kernel/notify';
import { openPath, importHostFiles, exportToHost, pickHostFiles, appForPath } from '../kernel/launcher';
import { sha256 } from '../kernel/crypto';
import { useSettings } from '../kernel/settings';
import { useSession } from '../kernel/session';
import { HOME, TRASH, dirname, prettyPath, isInside, basename } from '../lib/path';
import { formatBytes, kindOf, isTextMime } from '../lib/mime';
import { formatDate, timeAgo } from '../lib/format';
import { FileIcon, FileLabel } from '../shell/FileIcon';
import { clip, copyInto, deleteForever, duplicate, getDragPaths, hasDragPaths, moveInto, nameProblem, paste as pasteInto, plural, renameItem, sealFile, setDragPaths, trashWithUndo, useFileClipboard } from '../shell/fileops';
import { quickLook } from '../shell/QuickLook';
import { useAppData } from '../kernel/appdata';
import { track } from '../lib/gesture';
import { at, display, rectOf } from '../lib/display';
import { SplitView } from '../ui/split';
import { Button, IconButton, Input, SidebarItem, SectionLabel, Empty, cx, openMenu, openMenuAt, useObjectUrl, type MenuItem, Segmented, InlineRename } from '../ui';
import { useNav } from '../kernel/router';
import { emptyTrash } from '../shell/commands';

const PLACES = [
  { label: 'Home', path: HOME, icon: Home },
  { label: 'Desktop', path: `${HOME}/Desktop`, icon: Monitor },
  { label: 'Documents', path: `${HOME}/Documents`, icon: FileText },
  { label: 'Downloads', path: `${HOME}/Downloads`, icon: Download },
  { label: 'Projects', path: `${HOME}/Projects`, icon: Code2 },
  { label: 'Notes', path: `${HOME}/Notes`, icon: NotebookPen },
];
const MEDIA = [
  { label: 'Pictures', path: `${HOME}/Pictures`, icon: Image },
  { label: 'Music', path: `${HOME}/Music`, icon: Music },
  { label: 'Videos', path: `${HOME}/Videos`, icon: Video },
];

type SortKey = 'name' | 'modified' | 'size' | 'kind';
/** Views that gather items from everywhere instead of showing one folder. */
const SMART: Record<string, string> = { ':starred': 'Starred', ':recent': 'Recents' };
interface Prefs { view: 'grid' | 'list'; sort: { key: SortKey; dir: 1 | -1 }; hidden: boolean }
const PREFS: Prefs = { view: 'grid', sort: { key: 'name', dir: 1 }, hidden: false };

export default function Files({ win }: AppProps) {
  const nodes = useVfs((s) => s.nodes);
  const [prefs, setPrefs] = useAppData<Prefs>('files', PREFS);
  const { view, sort, hidden: showHidden } = prefs;
  const setView = (v: Prefs['view']) => setPrefs((p) => ({ ...p, view: v }));
  const setSort = (fn: (s: Prefs['sort']) => Prefs['sort']) => setPrefs((p) => ({ ...p, sort: fn(p.sort) }));
  const clipboard = useFileClipboard();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [band, setBand] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const [path, setPath] = useState<string>(win.data?.path && vfs.isDir(win.data.path) ? win.data.path : HOME);
  const [back, setBack] = useState<string[]>([]);
  const [fwd, setFwd] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>(win.data?.select ? [win.data.select] : []);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState(Math.min(win.w, display().w) >= 860);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [hostDrop, setHostDrop] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  // React to "open folder" requests from elsewhere.
  useEffect(() => {
    if (win.data?.path && vfs.isDir(win.data.path)) navigate(win.data.path);
    if (win.data?.select) setSelected([win.data.select]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.data?._n]);

  useEffect(() => {
    if (SMART[path] || nodes[path]) return;
    // The folder was moved or deleted: fall back to the closest one that still exists.
    let p = dirname(path);
    while (p !== '/' && !nodes[p]) p = dirname(p);
    setPath(p === '/' ? HOME : p);
  }, [nodes, path]);
  useEffect(() => { setSelected((s) => (s.every((p) => nodes[p]) ? s : s.filter((p) => nodes[p]))); }, [nodes]);

  useEffect(() => {
    wm.setTitle(win.id, SMART[path] ?? (path === HOME ? 'Home' : path === TRASH ? 'Trash' : basename(path)));
  }, [path, win.id]);

  const inTrash = path === TRASH || isInside(path, TRASH);
  const starredView = path === ':starred';
  const recentView = path === ':recent';
  const smart = path in SMART;

  const items = useMemo(() => {
    let list: FsNode[];
    if (recentView) {
      const q = query.trim().toLowerCase();
      return vfs.walk(HOME, nodes).filter((n) => n.kind === 'file' && !n.name.startsWith('.') && (!q || n.name.toLowerCase().includes(q))).sort((a, b) => b.modified - a.modified).slice(0, 60);
    }
    if (starredView) list = Object.values(nodes).filter((n) => n.starred && !isInside(n.path, TRASH) && (!query.trim() || n.name.toLowerCase().includes(query.trim().toLowerCase())));
    else if (query.trim()) list = inTrash ? vfs.list(path, nodes).filter((n) => n.name.toLowerCase().includes(query.trim().toLowerCase())) : vfs.search(query, 200).filter((n) => path === HOME || isInside(n.path, path));
    else list = vfs.list(path, nodes);
    if (!showHidden) list = list.filter((n) => !n.name.startsWith('.'));
    const k = sort.key;
    return [...list].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
      let r = 0;
      if (k === 'name') r = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      else if (k === 'modified') r = a.modified - b.modified;
      else if (k === 'size') r = a.size - b.size;
      else r = kindOf(a.path).localeCompare(kindOf(b.path));
      return r * sort.dir;
    });
  }, [nodes, path, query, sort, starredView, recentView, inTrash, showHidden]);

  const navigate = (p: string) => {
    if (p === path) return;
    setBack((b) => [...b, path]);
    setFwd([]);
    setPath(p);
    setSelected([]);
    setQuery('');
  };
  useNav(win.id, path, (p) => { if (SMART[p] || vfs.isDir(p)) navigate(p); });
  const goBack = () => { const b = [...back]; const p = b.pop(); if (!p) return; setBack(b); setFwd((f) => [path, ...f]); setPath(p); setSelected([]); };
  const goFwd = () => { const [p, ...rest] = fwd; if (!p) return; setFwd(rest); setBack((b) => [...b, path]); setPath(p); setSelected([]); };

  const open = (n: FsNode) => (n.kind === 'dir' && !inTrash ? navigate(n.path) : void openPath(n.path));

  const select = (n: FsNode, e: React.MouseEvent) => {
    // A tap opens, the way it does on every touch screen; long-press selects and offers the menu.
    if ((e.nativeEvent as PointerEvent).pointerType === 'touch' && selected.length < 2) { setSelected([n.path]); open(n); return; }
    if (e.shiftKey && anchor) {
      const a = items.findIndex((i) => i.path === anchor), b = items.findIndex((i) => i.path === n.path);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      setSelected(items.slice(lo, hi + 1).map((i) => i.path));
    } else if (e.ctrlKey || e.metaKey) {
      setSelected((s) => (s.includes(n.path) ? s.filter((x) => x !== n.path) : [...s, n.path]));
      setAnchor(n.path);
    } else {
      setSelected([n.path]);
      setAnchor(n.path);
    }
  };

  /* ---------- actions ---------- */
  const targetDir = smart ? HOME : path;
  const create = async (name: string, write: (p: string) => Promise<unknown>) => {
    if (inTrash) return;
    const p = vfs.uniquePath(targetDir, name);
    try { await write(p); } catch (e) { toast((e as Error).message, 'error'); return; }
    setQuery('');
    if (smart) navigate(targetDir);
    setSelected([p]);
    setRenaming(p);
  };
  const newFolder = () => create('New Folder', (p) => vfs.mkdir(p));
  const newFile = () => create('Untitled.txt', (p) => vfs.writeText(p, ''));

  const finishRename = async (n: FsNode, name: string | null) => {
    setRenaming(null);
    if (name) { const np = await renameItem(n, name); if (np) setSelected([np]); }
    rootRef.current?.focus({ preventScroll: true });
  };
  const nameField = (n: FsNode, className?: string) => (
    <InlineRename value={n.name} selectStem={n.kind === 'file'} className={className} validate={nameProblem(dirname(n.path), n.name)} onDone={(v) => void finishRename(n, v)} />
  );

  const trash = async (paths: string[]) => {
    if (!paths.length) return;
    if (inTrash) await deleteForever(paths); else await trashWithUndo(paths);
  };

  const paste = async () => {
    if (inTrash) return;
    const added = await pasteInto(targetDir);
    if (added.length) setSelected(added);
  };

  const peek = (p = selected[selected.length - 1]) => { if (p && !inTrash) quickLook(items.map((i) => i.path), p, (np) => { setSelected([np]); reveal(np); }); };
  const reveal = (p: string) => listRef.current?.querySelector(`[data-path="${CSS.escape(p)}"]`)?.scrollIntoView({ block: 'nearest' });

  const itemMenu = (e: React.MouseEvent, n: FsNode) => {
    e.stopPropagation();
    const sel = selected.includes(n.path) ? selected : [n.path];
    if (!selected.includes(n.path)) setSelected([n.path]);
    const single = sel.length === 1;
    if (inTrash) {
      openMenu(e, [
        { label: 'Put back', icon: RotateCcw, onClick: async () => { for (const p of sel) await vfs.restore(p); } },
        { separator: true },
        { label: 'Delete forever…', icon: Trash2, danger: true, onClick: () => trash(sel) },
      ]);
      return;
    }
    const openWith: MenuItem[] = ['code', 'notes', 'photos', 'media', 'sheets', 'preview'].map((id) => ({ label: { code: 'Code', notes: 'Notes', photos: 'Photos', media: 'Media', sheets: 'Sheets', preview: 'Preview' }[id]!, checked: appForPath(n.path) === id, onClick: () => void openPath(n.path, id) }));
    openMenu(e, [
      { label: 'Open', icon: ExternalLink, shortcut: '↵', onClick: () => sel.forEach((p) => { const x = vfs.stat(p); if (x) open(x); }) },
      { label: 'Quick look', icon: Eye, shortcut: 'Space', onClick: () => peek(n.path) },
      ...(n.kind === 'file' && single ? [{ label: 'Open with', icon: AppWindow, submenu: openWith }] : []),
      ...(n.kind === 'dir' && single ? [{ label: 'Open in new window', icon: AppWindow, onClick: () => { wm.open('files', { path: n.path }); } }, { label: 'Open in Terminal', icon: SquareTerminal, onClick: () => { wm.open('terminal', { cwd: n.path }); } }] : []),
      { separator: true },
      { label: 'Rename', icon: Pencil, shortcut: 'F2', disabled: !single, onClick: () => setRenaming(n.path) },
      { label: 'Duplicate', icon: CopyPlus, onClick: () => void duplicate(sel).then(setSelected) },
      { label: 'Copy', icon: Copy, shortcut: 'Ctrl C', onClick: () => clip('copy', sel) },
      { label: 'Cut', icon: Scissors, shortcut: 'Ctrl X', onClick: () => clip('cut', sel) },
      { separator: true },
      { label: n.starred ? 'Remove from Starred' : 'Add to Starred', icon: Star, onClick: () => sel.forEach((p) => vfs.setStarred(p, !n.starred)) },
      ...(n.kind === 'file' ? [
        { label: 'Export to computer', icon: Download, onClick: () => sel.forEach((p) => { if (!vfs.isDir(p)) void exportToHost(p); }) },
        { label: 'Seal with password…', icon: Lock, disabled: !single, onClick: () => void sealFile(n) },
      ] : []),
      ...(n.kind === 'file' && /\.(png|jpe?g|webp|svg)$/i.test(n.name) && single ? [{ label: 'Set as wallpaper', icon: Image, onClick: () => { useSettings.getState().set({ wallpaper: 'custom:' + n.path }); toast('Wallpaper updated', 'success'); } }] : []),
      { label: 'Get info', icon: Info, onClick: () => { setPreview(true); setSelected([n.path]); } },
      { separator: true },
      { label: 'Move to Trash', icon: Trash2, shortcut: 'Del', danger: true, onClick: () => trash(sel) },
    ]);
  };

  const bgMenu = (e: React.MouseEvent) => {
    if (inTrash) {
      openMenu(e, [{ label: 'Empty Trash…', icon: Trash2, danger: true, disabled: !items.length, onClick: emptyTrash }]);
      return;
    }
    openMenu(e, [
      { label: 'New folder', icon: FolderPlus, shortcut: 'Ctrl Shift N', onClick: newFolder },
      { label: 'New file…', icon: FilePlus, onClick: newFile },
      { label: 'Import files…', icon: Upload, onClick: importFiles },
      { label: 'Paste', icon: ClipboardPaste, shortcut: 'Ctrl V', disabled: !clipboard.paths.length, onClick: paste },
      { separator: true },
      { label: 'Open in Terminal', icon: SquareTerminal, onClick: () => { wm.open('terminal', { cwd: targetDir }); } },
      { label: view === 'grid' ? 'View as list' : 'View as icons', icon: view === 'grid' ? List : LayoutGrid, onClick: () => setView(view === 'grid' ? 'list' : 'grid') },
      { label: 'Show hidden files', checked: showHidden, onClick: () => setPrefs((p) => ({ ...p, hidden: !p.hidden })) },
    ]);
  };

  const importFiles = async () => {
    const files = await pickHostFiles();
    if (files.length) await importHostFiles(files, targetDir);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') { if (e.key === 'Escape') { setQuery(''); rootRef.current?.focus(); } return; }
    if (e.altKey) return;
    const mod = e.ctrlKey || e.metaKey;
    const idx = items.findIndex((i) => i.path === selected[selected.length - 1]);
    const cols = view === 'grid' && listRef.current ? Math.max(1, Math.floor((listRef.current.clientWidth - 24 + 4) / 108)) : 1;
    const move = (d: number) => {
      e.preventDefault();
      const next = items[Math.max(0, Math.min(items.length - 1, (idx < 0 ? -1 : idx) + d))];
      if (!next) return;
      if (e.shiftKey && anchor) {
        const a = items.findIndex((i) => i.path === anchor), b = items.indexOf(next);
        const range = items.slice(Math.min(a, b), Math.max(a, b) + 1).map((i) => i.path);
        setSelected([...range.filter((p) => p !== next.path), next.path]); // the moving end stays last
      } else { setSelected([next.path]); setAnchor(next.path); }
      reveal(next.path);
    };
    if (e.key === 'ArrowRight' && view === 'grid') move(1);
    else if (e.key === 'ArrowLeft' && view === 'grid') move(-1);
    else if (e.key === 'ArrowDown') move(cols);
    else if (e.key === 'ArrowUp') move(-cols);
    else if (e.key === 'Enter' && selected.length) { const n = vfs.stat(selected[0]); if (n) open(n); }
    else if (e.key === ' ' && selected.length) { e.preventDefault(); peek(); }
    else if (e.key === 'Escape') { setSelected([]); setQuery(''); }
    else if (e.key === 'Backspace' && !mod) goBack();
    else if (e.key === 'Delete' || (e.key === 'Backspace' && mod)) void trash(selected);
    else if (e.key === 'F2' && selected.length === 1 && !inTrash) setRenaming(selected[0]);
    else if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); rootRef.current?.querySelector<HTMLInputElement>('[data-search]')?.focus(); }
    else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); setSelected(items.map((i) => i.path)); }
    else if (mod && e.key.toLowerCase() === 'c' && selected.length) clip('copy', selected);
    else if (mod && e.key.toLowerCase() === 'x' && selected.length) clip('cut', selected);
    else if (mod && e.key.toLowerCase() === 'v') void paste();
    else if (mod && e.shiftKey && e.key.toLowerCase() === 'n') { e.preventDefault(); void newFolder(); }
    else if (!mod && e.key.length === 1 && e.key !== ' ') {
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < 800 ? typed.current.text : '') + e.key.toLowerCase(), at: now };
      const hit = items.find((i) => i.name.toLowerCase().startsWith(typed.current.text));
      if (hit) { setSelected([hit.path]); setAnchor(hit.path); reveal(hit.path); }
    }
  };

  /** Rubber-band selection, starting anywhere that isn't an item. */
  const startBand = (e: React.PointerEvent) => {
    const el = listRef.current!;
    const t = e.target as HTMLElement;
    if (e.button !== 0 || t.closest('[data-path], thead, button, input') || at(e).x > rectOf(el).left + el.clientWidth) return;
    const add = e.ctrlKey || e.metaKey || e.shiftKey, base = add ? selected : [];
    if (!add) setSelected([]);
    const box = rectOf(el), p0 = at(e);
    const sx = p0.x - box.left, sy = p0.y - box.top + el.scrollTop;
    track(e, {
      move: (ev) => {
        const p = at(ev);
        if (p.y > box.bottom - 24) el.scrollTop += 12; else if (p.y < box.top + 24) el.scrollTop -= 12;
        const x = p.x - box.left, y = p.y - box.top + el.scrollTop;
        const b = { x: Math.max(0, Math.min(sx, x)), y: Math.max(0, Math.min(sy, y)), w: Math.abs(x - sx), h: Math.abs(y - sy) };
        if (b.w + b.h < 5) return;
        setBand(b);
        const hit = [...el.querySelectorAll<HTMLElement>('[data-path]')].filter((n) => {
          const r = rectOf(n), nx = r.left - box.left, ny = r.top - box.top + el.scrollTop;
          return nx < b.x + b.w && nx + r.width > b.x && ny < b.y + b.h && ny + r.height > b.y;
        }).map((n) => n.dataset.path!);
        setSelected([...new Set([...base, ...hit])]);
      },
      end: ({ cancelled }) => { setBand(null); if (cancelled) setSelected(base); },
    });
  };

  /* ---------- drag & drop ---------- */
  const dragProps = (n: FsNode) => ({
    draggable: renaming !== n.path,
    onDragStart: (e: React.DragEvent) => {
      const paths = selected.includes(n.path) ? selected : [n.path];
      if (!selected.includes(n.path)) setSelected([n.path]);
      setDragPaths(e, paths);
    },
    ...(n.kind === 'dir' ? dropProps(n.path) : {}),
  });

  function dropProps(dir: string) {
    return {
      onDragOver: (e: React.DragEvent) => { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = hasDragPaths(e) ? (e.altKey ? 'copy' : 'move') : 'copy'; setDropTarget(dir); },
      onDragLeave: () => setDropTarget((t) => (t === dir ? null : t)),
      onDrop: async (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        setDropTarget(null);
        setHostDrop(false);
        if (hasDragPaths(e)) {
          const paths = getDragPaths(e);
          const landed = e.altKey ? await copyInto(paths, dir) : await moveInto(paths, dir);
          if (dir === path && landed.length) setSelected(landed);
        } else if (e.dataTransfer.files.length) {
          await importHostFiles(e.dataTransfer.files, dir);
        }
      },
    };
  }

  const crumbs = smart ? [] : path.split('/').filter(Boolean);
  const selNodes = selected.map((p) => nodes[p]).filter(Boolean);
  const selSize = selNodes.reduce((a, n) => a + n.size, 0);
  const trashCount = vfs.list(TRASH, nodes).length;
  const usage = useMemo(() => vfs.usage(), [nodes]);
  const guest = useSession((x) => x.mode === 'guest');

  return (
    <div ref={rootRef} className="h-full !outline-none" onKeyDown={onKey} tabIndex={0}>
    <SplitView width={196} narrow={640} closeOn={path} title={SMART[path] ?? (path === HOME ? 'Home' : path === TRASH ? 'Trash' : basename(path))} sidebarClass="flex flex-col" sidebar={<>
        <div className="flex-1 overflow-y-auto px-2 pb-2">
          <SectionLabel>Favorites</SectionLabel>
          {PLACES.map((p) => <SidebarItem key={p.path} icon={p.icon} label={p.label} active={path === p.path} onClick={() => navigate(p.path)} {...dropTargets(p.path)} />)}
          <SidebarItem icon={Star} label="Starred" active={starredView} onClick={() => navigate(':starred')} color="#f59e0b" />
          <SidebarItem icon={Clock} label="Recents" active={recentView} onClick={() => navigate(':recent')} />
          <SectionLabel>Media</SectionLabel>
          {MEDIA.map((p) => <SidebarItem key={p.path} icon={p.icon} label={p.label} active={path === p.path} onClick={() => navigate(p.path)} {...dropTargets(p.path)} />)}
          <SectionLabel>System</SectionLabel>
          <SidebarItem icon={Trash2} label="Trash" count={trashCount} active={inTrash} onClick={() => navigate(TRASH)} onDrop={(e) => { e.preventDefault(); e.stopPropagation(); void trashWithUndo(getDragPaths(e).filter((p) => !isInside(p, TRASH))); }} />
        </div>
        <div className="p-3 border-t border-line">
          <div className="flex items-center gap-2 text-[11.5px] text-muted"><HardDrive size={13} /> {usage.files} files · {formatBytes(usage.bytes)}</div>
          <div className="mt-2 h-1.5 rounded-full bg-line overflow-hidden flex">
            {Object.entries(usage.byKind).map(([k, v], i) => (
              <div key={k} style={{ width: `${(v / Math.max(1, usage.bytes)) * 100}%`, background: ['#6366f1', '#ec4899', '#22c55e', '#f59e0b', '#06b6d4'][i % 5] }} />
            ))}
          </div>
          <div className="mt-2 flex items-center gap-1.5 text-[11px] text-success"><Lock size={11} /> {guest ? 'In memory only' : 'Encrypted at rest'}</div>
        </div>
      </>}>
      <div className="h-full flex flex-col min-w-0">
        <div className="h-12 shrink-0 flex items-center gap-1 px-2 border-b border-line">
          <IconButton icon={ChevronLeft} label="Back" disabled={!back.length} onClick={goBack} />
          <IconButton icon={ChevronRight} label="Forward" disabled={!fwd.length} onClick={goFwd} />
          <IconButton icon={ChevronUp} className="@max-2xl/app:hidden" label="Enclosing folder" disabled={path === '/' || smart} onClick={() => navigate(dirname(path))} />
          <div className="flex-1 flex items-center gap-0.5 min-w-0 overflow-hidden px-1 @max-2xl/app:hidden">
            {smart ? <span className="font-semibold text-[13px] px-1.5">{SMART[path]}</span> : crumbs.map((c, i) => {
              const p = '/' + crumbs.slice(0, i + 1).join('/');
              return (
                <span key={p} className="flex items-center gap-0.5 shrink-0 last:shrink">
                  {i > 0 && <ChevronRight size={13} className="text-faint" />}
                  <button
                    onClick={() => navigate(p)}
                    {...dropProps(p)}
                    className={cx('px-1.5 py-1 rounded-md text-[13px] hover:bg-hover truncate max-w-[160px]', i === crumbs.length - 1 ? 'font-semibold' : 'text-muted', dropTarget === p && 'bg-accent/20 ring-1 ring-accent')}
                  >
                    {p === HOME ? 'Home' : p === TRASH ? 'Trash' : c}
                  </button>
                </span>
              );
            })}
          </div>
          <div className="w-[200px] @max-2xl/app:w-auto @max-2xl/app:flex-1 min-w-0"><Input data-search icon={Search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search ${SMART[path] ?? (path === HOME ? 'Home' : basename(path))}`} className="h-7" /></div>
          <IconButton icon={ArrowUpDown} label="Sort" onClick={(e) => openMenuAt(e.currentTarget, ([['name', 'Name'], ['modified', 'Date modified'], ['size', 'Size'], ['kind', 'Kind']] as [SortKey, string][]).map(([k, l]) => ({ label: l, checked: sort.key === k, onClick: () => setSort((s) => ({ key: k, dir: s.key === k ? (s.dir === 1 ? -1 : 1) : k === 'name' ? 1 : -1 })) })), 'right')} />
          <Segmented size="sm" value={view} onChange={setView} options={[{ value: 'grid', label: '', icon: LayoutGrid }, { value: 'list', label: '', icon: List }]} />
          {!inTrash && <IconButton icon={FolderPlus} label="New folder" onClick={newFolder} />}
          {!inTrash && <IconButton icon={Upload} label="Import from computer" onClick={importFiles} />}
          <IconButton icon={PanelRight} label="Preview pane" active={preview} onClick={() => setPreview(!preview)} />
        </div>

        {inTrash && items.length > 0 && (
          <div className="flex items-center gap-3 px-4 py-2 bg-hover border-b border-line text-[12.5px]">
            <Trash2 size={14} className="text-muted" />
            <span className="flex-1 text-muted">Items in Trash are still encrypted. Emptying the Trash erases their encrypted data.</span>
            <Button size="sm" variant="danger" onClick={emptyTrash}>Empty Trash</Button>
          </div>
        )}

        <div className="flex-1 flex min-h-0 relative">
          <div
            ref={listRef}
            onPointerDown={startBand}
            className={cx('flex-1 overflow-y-auto relative outline-none', hostDrop && 'ring-2 ring-inset ring-accent bg-accent/5')}
            onContextMenu={(e) => { if (e.target === e.currentTarget || (e.target as HTMLElement).dataset.bg) bgMenu(e); }}
            onDragOver={(e) => { if (!inTrash && !smart) { e.preventDefault(); if (!hasDragPaths(e)) setHostDrop(true); } }}
            onDragLeave={(e) => { if (e.target === e.currentTarget) setHostDrop(false); }}
            onDrop={(e) => { if (!inTrash && !smart) void dropProps(path).onDrop(e); }}
          >
            {band && <div className="absolute border border-accent/70 bg-accent/15 rounded-sm pointer-events-none z-20" style={{ left: band.x, top: band.y, width: band.w, height: band.h }} />}
            {items.length === 0 ? (
              <div data-bg="1" className="h-full">
                {query ? <Empty icon={Search} title="No matches" body={`Nothing named “${query}” here.`} />
                  : inTrash ? <Empty icon={Trash2} title="Trash is empty" body="Deleted items appear here until you empty the Trash." />
                  : starredView ? <Empty icon={Star} title="No starred items" body="Right-click a file or folder and choose “Add to Starred”." />
                  : recentView ? <Empty icon={Clock} title="Nothing recent" body="Files you create or edit show up here." />
                  : <Empty icon={Upload} title="This folder is empty" body="Drop files here to import them. They're encrypted on the way in." action={<Button icon={Upload} onClick={importFiles}>Import files</Button>} />}
              </div>
            ) : view === 'grid' ? (
              <div data-bg="1" className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-1 p-3 content-start">
                {items.map((n) => {
                  const sel = selected.includes(n.path);
                  const cut = clipboard.mode === 'cut' && clipboard.paths.includes(n.path);
                  return (
                    <div
                      key={n.path}
                      role="button"
                      aria-pressed={sel}
                      data-path={n.path}
                      {...dragProps(n)}
                      onClick={(e) => select(n, e)}
                      onDoubleClick={() => open(n)}
                      onContextMenu={(e) => itemMenu(e, n)}
                      className={cx('flex flex-col items-center gap-1.5 p-2 rounded-xl transition-colors outline-none', sel ? 'bg-accent/15' : 'hover:bg-hover', dropTarget === n.path && 'ring-2 ring-accent bg-accent/10', cut && 'opacity-45')}
                    >
                      <FileIcon node={n} size={54} />
                      {renaming === n.path ? nameField(n, 'text-center') : <span className={cx('text-[12px] leading-tight text-center line-clamp-3 [overflow-wrap:anywhere] px-1 rounded', sel && 'bg-accent text-accent-fg')}><FileLabel name={n.name} full={sel} /></span>}
                      {(query || smart) && <span className="text-[10.5px] text-faint truncate max-w-full -mt-1">{prettyPath(dirname(n.path))}</span>}
                    </div>
                  );
                })}
              </div>
            ) : (
              <table className="w-full table-fixed text-[12.5px]">
                <thead className="sticky top-0 glass z-10">
                  <tr className="text-left text-faint text-[11.5px]">
                    {([['name', 'Name', ''], ['modified', 'Modified', 'w-44 @max-lg/app:w-28'], ['size', 'Size', 'w-24'], ['kind', 'Kind', 'w-28 @max-2xl/app:hidden']] as [SortKey, string, string][]).map(([k, l, w]) => (
                      <th key={k} className={cx('font-medium px-3 h-8 border-b border-line cursor-pointer hover:text-fg', w)} aria-sort={sort.key === k ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined} onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? (s.dir === 1 ? -1 : 1) : 1 }))}>
                        {l} {sort.key === k && (sort.dir === 1 ? '↑' : '↓')}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {items.map((n, i) => {
                    const sel = selected.includes(n.path);
                    return (
                      <tr
                        key={n.path}
                        data-path={n.path}
                        {...dragProps(n)}
                        onClick={(e) => select(n, e)}
                        onDoubleClick={() => open(n)}
                        onContextMenu={(e) => itemMenu(e, n)}
                        className={cx('h-8 cursor-default', sel ? 'bg-accent text-accent-fg' : i % 2 ? 'bg-hover/50' : '', dropTarget === n.path && 'outline-2 outline-accent')}
                      >
                        <td className="px-3"><div className="flex items-center gap-2.5 min-w-0"><FileIcon node={n} size={20} />{renaming === n.path ? nameField(n) : <span className="truncate">{n.name}</span>}{(query || smart) && <span className={cx('text-[11px] truncate', sel ? 'opacity-75' : 'text-faint')}>{prettyPath(dirname(n.path))}</span>}</div></td>
                        <td className={cx('px-3', !sel && 'text-muted')}>{formatDate(n.modified)}</td>
                        <td className={cx('px-3 tabular-nums', !sel && 'text-muted')}>{n.kind === 'dir' ? `${vfs.list(n.path, nodes).length} items` : formatBytes(n.size)}</td>
                        <td className={cx('px-3 capitalize @max-2xl/app:hidden', !sel && 'text-muted')}>{kindOf(n.path, n.kind === 'dir')}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
          {preview && <PreviewPane nodes={selNodes} dir={nodes[path]} onClose={() => setPreview(false)} />}
        </div>

        <div className="h-7 shrink-0 border-t border-line flex items-center px-3 text-[11.5px] text-muted gap-3">
          <span>{plural(items.length)}</span>
          {selected.length > 0 && <span>· {selected.length} selected{selSize ? ` · ${formatBytes(selSize)}` : ''}</span>}
          <span className="flex-1" />
          <span className="truncate @max-lg/app:hidden">{SMART[path] ?? prettyPath(path)}</span>
        </div>
      </div>
    </SplitView>
    </div>
  );

  function dropTargets(dir: string) {
    const { onDrop } = dropProps(dir);
    return { onDrop: (e: React.DragEvent) => void onDrop(e) };
  }
}

function PreviewPane({ nodes, dir, onClose }: { nodes: FsNode[]; dir?: FsNode; onClose: () => void }) {
  const n = nodes.length === 1 ? nodes[0] : null;
  const kind = n ? kindOf(n.path, n.kind === 'dir') : null;
  const [text, setText] = useState<string | null>(null);
  const [hash, setHash] = useState<string | null>(null);
  const url = useObjectUrl(n && (kind === 'image' || kind === 'audio' || kind === 'video') && n.size < 50_000_000 ? () => vfs.objectUrl(n.path) : null, [n?.path, n?.modified]);
  const target0 = n ?? (nodes.length === 0 ? dir : null);
  const childCount = useVfs((s) => (target0?.kind === 'dir' ? vfs.list(target0.path, s.nodes).length : 0));

  useEffect(() => {
    setText(null);
    setHash(null);
    if (n && n.kind === 'file' && isTextMime(n.mime) && n.size < 200_000 && kind !== 'image') {
      vfs.readText(n.path).then((t) => setText(t.slice(0, 2000))).catch(() => {});
    }
  }, [n?.path, n?.modified]); // eslint-disable-line react-hooks/exhaustive-deps

  const target = n ?? (nodes.length === 0 ? dir : null);

  return (
    <div className="w-[260px] shrink-0 border-l border-line flex flex-col overflow-y-auto @max-2xl/app:absolute @max-2xl/app:inset-y-0 @max-2xl/app:right-0 @max-2xl/app:z-20 @max-2xl/app:w-[min(300px,100%)] @max-2xl/app:bg-elevated @max-2xl/app:shadow-2xl">
      <div className="flex items-center justify-between px-3 h-9 border-b border-line">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-faint">Info</span>
        <IconButton icon={X} size={13} className="w-6 h-6" onClick={onClose} />
      </div>
      {nodes.length > 1 ? (
        <div className="p-6 text-center">
          <div className="text-[28px] font-semibold">{nodes.length}</div>
          <div className="text-[12.5px] text-muted">items selected · {formatBytes(nodes.reduce((a, x) => a + x.size, 0))}</div>
        </div>
      ) : target ? (
        <div className="p-4 space-y-4">
          <div className="flex justify-center rounded-xl bg-hover border border-line min-h-[140px] items-center overflow-hidden">
            {url && kind === 'image' ? <img src={url} className="max-h-[200px] max-w-full object-contain" alt="" />
              : url && kind === 'video' ? <video src={url} controls className="max-h-[200px] w-full" />
              : url && kind === 'audio' ? <div className="p-3 w-full"><FileIcon node={target} size={64} /><audio src={url} controls className="w-full mt-3" /></div>
              : text != null ? <pre className="text-[10.5px] font-mono p-3 w-full max-h-[200px] overflow-hidden text-muted whitespace-pre-wrap break-all selectable">{text || '(empty file)'}</pre>
              : <div className="py-6"><FileIcon node={target} size={72} /></div>}
          </div>
          <div>
            <div className="font-semibold text-[13.5px] break-all">{target.path === HOME ? 'Home' : target.name}</div>
            <div className="text-[12px] text-muted capitalize">{kindOf(target.path, target.kind === 'dir')}{target.kind === 'file' ? ` · ${formatBytes(target.size)}` : ` · ${childCount} items`}</div>
          </div>
          <dl className="text-[12px] space-y-2">
            {[['Where', prettyPath(dirname(target.path))], ...(target.kind === 'dir' ? [['Contents', formatBytes(vfs.walk(target.path).reduce((a, x) => a + x.size, 0))]] : []), ['Created', formatDate(target.created)], ['Modified', formatDate(target.modified)], ...(target.kind === 'file' ? [['Type', target.mime ?? '—']] : []), ['Storage', useSession.getState().mode === 'guest' ? 'Memory only (guest session)' : 'AES-256-GCM encrypted']].map(([k, v]) => (
              <div key={k} className="flex gap-2"><dt className="text-faint w-16 shrink-0">{k}</dt><dd className="text-fg wrap-anywhere selectable">{v}</dd></div>
            ))}
            {target.trashedFrom && <div className="flex gap-2"><dt className="text-faint w-16 shrink-0">From</dt><dd className="break-all">{prettyPath(target.trashedFrom)}</dd></div>}
          </dl>
          {target.kind === 'file' && (
            <div>
              {hash ? (
                <div className="text-[10.5px] font-mono break-all text-muted bg-hover rounded-lg p-2 border border-line selectable"><span className="text-faint">SHA-256</span><br />{hash}</div>
              ) : (
                <Button size="sm" icon={Hash} onClick={async () => { try { setHash(await sha256(await vfs.readBytes(target.path))); } catch (e) { toast((e as Error).message, 'error'); } }}>Compute checksum</Button>
              )}
            </div>
          )}
          {target.kind === 'file' && (
            <div className="flex gap-1.5">
              <Button size="sm" variant="primary" icon={ExternalLink} onClick={() => void openPath(target.path)}>Open</Button>
              <Button size="sm" icon={Download} onClick={() => void exportToHost(target.path)}>Export</Button>
            </div>
          )}
          {target.kind === 'file' && <VersionHistory node={target} />}
          {target.kind === 'file' && <StorageInspector node={target} />}
        </div>
      ) : null}
      {nodes.length === 0 && !target && <div className="p-6 text-center text-[12px] text-faint"><Check size={16} className="mx-auto mb-2" />Select an item to see details</div>}
    </div>
  );
}

/* ---------- Version history ---------- */
function VersionHistory({ node }: { node: FsNode }) {
  const versions = node.versions ?? [];
  const [open, setOpen] = useState(false);
  const [peek, setPeek] = useState<{ blob: string; text: string | null } | null>(null);
  const textual = isTextMime(node.mime);

  if (!versions.length) {
    return (
      <div className="rounded-xl border border-line p-3 text-[11.5px] text-muted flex gap-2">
        <History size={14} className="shrink-0 mt-0.5 text-faint" />
        <span>No earlier versions yet. Each time you start a new round of edits, the previous content is kept as an encrypted snapshot.</span>
      </div>
    );
  }

  const show = async (blob: string) => {
    if (peek?.blob === blob) { setPeek(null); return; }
    setPeek({ blob, text: null });
    if (!textual) return;
    const bytes = await vfs.readVersion(node.path, blob);
    setPeek({ blob, text: new TextDecoder().decode(bytes.subarray(0, 1500)) });
  };

  const restore = async (blob: string, when: number) => {
    await vfs.restoreVersion(node.path, blob);
    toastUndo(`Restored version from ${formatDate(when)}`, async () => {
      const latest = vfs.versions(node.path)[0];
      if (latest) await vfs.restoreVersion(node.path, latest.blob);
    });
  };

  const exportVersion = async (blob: string, when: number) => {
    const bytes = await vfs.readVersion(node.path, blob);
    const stamp = new Date(when).toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const dot = node.name.lastIndexOf('.');
    const name = dot > 0 ? `${node.name.slice(0, dot)} (${stamp})${node.name.slice(dot)}` : `${node.name} (${stamp})`;
    downloadBlob(new Blob([bytes as BlobPart], { type: node.mime }), name);
  };

  return (
    <div className="rounded-xl border border-line overflow-hidden">
      <button onClick={() => setOpen(!open)} className="w-full flex items-center gap-2 px-3 h-9 text-[12px] font-medium hover:bg-hover">
        <History size={14} className="text-accent" /> Version history
        <span className="text-faint font-normal">· {versions.length}</span>
        <span className="flex-1" />
        <ChevronDown size={13} className={cx('text-faint transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="border-t border-line max-h-[280px] overflow-y-auto">
          {versions.map((v) => (
            <div key={v.blob} className="border-b border-line last:border-0">
              <div className="flex items-center gap-2 px-3 py-2 text-[11.5px]">
                <button onClick={() => show(v.blob)} className="flex-1 min-w-0 text-left">
                  <div className="font-medium truncate">{formatDate(v.modified)}</div>
                  <div className="text-faint">{formatBytes(v.size)} · replaced {timeAgo(v.at)}</div>
                </button>
                <IconButton icon={Download} size={12} className="w-6 h-6" label="Export this version" onClick={() => void exportVersion(v.blob, v.modified)} />
                <Button size="sm" className="h-6 px-2 text-[11px]" onClick={() => void restore(v.blob, v.modified)}>Restore</Button>
              </div>
              {peek?.blob === v.blob && textual && (
                <pre className="mx-3 mb-2 p-2 rounded-lg bg-hover border border-line text-[10px] font-mono text-muted max-h-[140px] overflow-auto whitespace-pre-wrap break-all selectable">{peek.text ?? 'Decrypting…'}</pre>
              )}
            </div>
          ))}
          <button onClick={() => vfs.clearVersions(node.path)} className="w-full h-8 text-[11px] text-faint hover:text-danger hover:bg-hover">Delete history for this file</button>
        </div>
      )}
    </div>
  );
}

/* ---------- Storage inspector: show the exact encrypted record ---------- */
function StorageInspector({ node }: { node: FsNode }) {
  const [info, setInfo] = useState<BlobInspection | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void vfs.inspect(node.path).then((i) => { if (alive) setInfo(i); });
    return () => { alive = false; };
  }, [open, node.path, node.blob]);

  const Field = ({ k, v, mono = true, tone }: { k: string; v: string; mono?: boolean; tone?: string }) => (
    <div className="flex gap-2"><span className="w-[58px] shrink-0 text-faint">{k}</span><span className={cx('break-all selectable', mono && 'font-mono', tone)}>{v}</span></div>
  );

  return (
    <div className="rounded-xl border border-line overflow-hidden">
      <button onClick={() => setOpen(!open)} className="w-full flex items-center gap-2 px-3 h-9 text-[12px] font-medium hover:bg-hover">
        <Binary size={14} className="text-success" /> How it's stored
        <span className="flex-1" />
        <ChevronDown size={13} className={cx('text-faint transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="border-t border-line p-3 space-y-1.5 text-[10.5px]">
          {!info ? <div className="text-faint">Reading raw record…</div> : (
            <>
              <Field k="Key" v={info.storageKey} />
              <Field k="Cipher" v={info.iv ? 'AES-256-GCM' : 'none (guest, RAM only)'} mono={false} />
              {info.iv && <Field k="IV" v={info.iv.match(/.{2}/g)!.join(' ')} tone="text-sky-400" />}
              {info.iv && <Field k="AAD" v={info.aad} />}
              <Field k="Bytes" v={`${formatBytes(info.plaintextBytes)} → ${formatBytes(info.ciphertextBytes)} (+${info.overhead} B: IV + tag)`} mono={false} />
              <div className="rounded-lg bg-black/80 p-2 font-mono text-[10px] leading-relaxed break-all text-emerald-300/90 selectable">
                <span className="text-sky-400">{info.iv}</span>
                {info.head}
                <span className="text-white/40">…</span>
                <span className="text-amber-300">{info.tag}</span>
              </div>
              <div className="text-faint leading-relaxed">
                <span className="text-sky-400">IV</span> · <span className="text-emerald-300/90">ciphertext</span> · <span className="text-amber-300">GCM auth tag</span>.
                The file name lives only in the encrypted index. The AAD ties this record to its storage slot, so if it's swapped, replayed or changed by a single bit it won't decrypt.
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
