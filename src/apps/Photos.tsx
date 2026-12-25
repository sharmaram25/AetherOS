import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Images, Folder, Upload, ChevronLeft, ChevronRight, ZoomIn, ZoomOut, Play, Pause, Wand2, RotateCw, RotateCcw, FlipHorizontal, Trash2, Image as ImageIcon,
  Download, Star, X, Check, Info, ShieldCheck, ShieldAlert, Crop as CropIcon, Eye, ImageOff, CheckCircle2, Circle, SlidersHorizontal,
} from 'lucide-react';
import type { AppProps } from '../kernel/registry';
import { useVfs, vfs, type FsNode } from '../kernel/vfs';
import { wm } from '../kernel/windows';
import { useNav } from '../kernel/router';
import { useUnsaved } from '../kernel/unsaved';
import { dialog } from '../kernel/dialog';
import { toast } from '../kernel/notify';
import { useSettings } from '../kernel/settings';
import { importHostFiles, pickHostFiles, exportToHost, stripImageMetadata } from '../kernel/launcher';
import { inspectImage } from '../lib/imagemeta';
import { HOME, dirname, basename, isInside, prettyPath, stem, extname } from '../lib/path';
import { kindOf, formatBytes, mimeOf } from '../lib/mime';
import { formatDate } from '../lib/format';
import { track } from '../lib/gesture';
import { at, display, rectOf } from '../lib/display';
import { thumb, useThumb } from '../shell/thumbs';
import { trashWithUndo } from '../shell/fileops';
import { Button, IconButton, SidebarItem, SectionLabel, Empty, Slider, Segmented, Spinner, cx, openMenu, useObjectUrl, useInterval } from '../ui';
import { SplitView, useWidth } from '../ui/split';

/* ---------- Library ---------- */
function Tile({ node, onClick, selected, selecting, onContextMenu }: { node: FsNode; onClick: (e: React.MouseEvent) => void; selected: boolean; selecting: boolean; onContextMenu: (e: React.MouseEvent) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const url = useThumb(node, ref);
  const [broken, setBroken] = useState(false);
  return (
    <button ref={ref} onClick={onClick} onContextMenu={onContextMenu} aria-label={node.name} aria-pressed={selecting ? selected : undefined}
      className={cx('relative aspect-square rounded-lg overflow-hidden bg-hover group outline-none focus-visible:ring-2 focus-visible:ring-accent transition-transform duration-150', selected && 'ring-3 ring-accent scale-[0.94]')}>
      {url && !broken ? <img src={url} alt="" draggable={false} onError={() => setBroken(true)} className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105 animate-fade-in" />
        : (url === null || broken) && <span className="absolute inset-0 flex items-center justify-center text-faint"><ImageOff size={20} /></span>}
      {node.starred && <Star size={13} className="absolute top-1.5 right-1.5 text-amber-400 fill-amber-400 drop-shadow" />}
      {selecting && <span className="absolute left-1.5 top-1.5 text-white drop-shadow-[0_1px_3px_rgba(0,0,0,.7)]">{selected ? <CheckCircle2 size={20} className="fill-accent" /> : <Circle size={20} />}</span>}
    </button>
  );
}

export default function Photos({ win }: AppProps) {
  const nodes = useVfs((s) => s.nodes);
  const [album, setAlbumRaw] = useState<string>('all');
  const [viewing, setViewing] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const last = useRef<string | null>(null);

  useEffect(() => { if (win.data?.path) { setViewing(win.data.path); setEditing(false); } }, [win.data?._n]); // eslint-disable-line react-hooks/exhaustive-deps

  const all = useMemo(() => Object.values(nodes).filter((n) => n.kind === 'file' && kindOf(n.path) === 'image' && isInside(n.path, HOME)).sort((a, b) => b.created - a.created || a.name.localeCompare(b.name)), [nodes]);
  const albums = useMemo(() => {
    const m = new Map<string, number>();
    all.forEach((n) => m.set(dirname(n.path), (m.get(dirname(n.path)) ?? 0) + 1));
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [all]);
  const list = useMemo(() => (album === 'all' ? all : album === 'starred' ? all.filter((n) => n.starred) : all.filter((n) => dirname(n.path) === album)), [all, album]);
  const setAlbum = (a: string) => { setAlbumRaw(a); setPicked(null); };
  const open = viewing && vfs.exists(viewing) ? viewing : null;

  useEffect(() => { wm.setTitle(win.id, open ? `${basename(open)} — Photos` : 'Photos'); }, [open, win.id]);
  useNav(win.id, { album, viewing: open, editing }, (to) => {
    setAlbum(to.album === 'all' || to.album === 'starred' || vfs.isDir(to.album) ? to.album : 'all');
    if (editing && !to.editing) { void leaveEditor.current(() => { setEditing(false); setViewing(to.viewing); }); return; }
    setViewing(to.viewing); setEditing(false);
  });
  const leaveEditor = useRef<(then: () => void) => Promise<void>>(async (then) => then());

  const target = album === 'all' || album === 'starred' ? `${HOME}/Pictures` : album;
  const importPhotos = async () => {
    const files = await pickHostFiles({ accept: 'image/*' });
    if (files.length) await importHostFiles(files, target);
  };

  const groups = useMemo(() => {
    const g = new Map<string, FsNode[]>();
    list.forEach((n) => {
      const k = new Date(n.created).toLocaleDateString([], { month: 'long', year: 'numeric' });
      g.set(k, [...(g.get(k) ?? []), n]);
    });
    return [...g.entries()];
  }, [list]);

  const pick = (n: FsNode, range: boolean) => {
    const s = new Set(picked ?? []);
    const a = list.findIndex((x) => x.path === last.current), b = list.findIndex((x) => x.path === n.path);
    if (range && a >= 0) list.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((x) => s.add(x.path));
    else if (s.has(n.path)) s.delete(n.path); else s.add(n.path);
    last.current = n.path;
    setPicked(s);
  };
  const chosen = picked ? list.filter((n) => picked.has(n.path)) : [];

  const menu = (e: React.MouseEvent, n: FsNode) => openMenu(e, [
    { label: 'Open', icon: Eye, onClick: () => setViewing(n.path) },
    { label: 'Edit', icon: Wand2, onClick: () => { setViewing(n.path); setEditing(true); } },
    { label: 'Select', icon: CheckCircle2, onClick: () => pick(n, false) },
    { separator: true },
    { label: n.starred ? 'Remove from favorites' : 'Add to favorites', icon: Star, onClick: () => vfs.setStarred(n.path, !n.starred) },
    { label: 'Set as wallpaper', icon: ImageIcon, onClick: () => { useSettings.getState().set({ wallpaper: 'custom:' + n.path }); toast('Wallpaper updated', 'success'); } },
    { label: 'Export', icon: Download, onClick: () => void exportToHost(n.path) },
    { label: 'Show in Files', icon: Folder, onClick: () => { wm.open('files', { path: dirname(n.path), select: n.path }); } },
    { separator: true },
    { label: 'Move to Trash', icon: Trash2, danger: true, onClick: () => void trashWithUndo([n.path]) },
  ]);

  if (open) {
    const around = list.some((n) => n.path === open) ? list : all;
    return editing
      ? <Editor key={open} win={win} path={open} leaveRef={leaveEditor} onClose={() => setEditing(false)} onSaved={(p) => { setViewing(p); setEditing(false); }} />
      : <Viewer path={open} list={around} onClose={() => setViewing(null)} onNav={setViewing} onEdit={() => setEditing(true)} />;
  }

  const title = album === 'all' ? 'All photos' : album === 'starred' ? 'Favorites' : album === HOME ? 'Home' : basename(album);
  return (
    <SplitView width={190} narrow={680} closeOn={album} title={title} sidebarClass="px-2 pb-2 overflow-y-auto" sidebar={<>
      <SectionLabel>Library</SectionLabel>
      <SidebarItem icon={Images} label="All photos" count={all.length} active={album === 'all'} onClick={() => setAlbum('all')} />
      <SidebarItem icon={Star} label="Favorites" count={all.filter((n) => n.starred).length} active={album === 'starred'} onClick={() => setAlbum('starred')} color="#f59e0b" />
      <SectionLabel>Albums</SectionLabel>
      {albums.map(([p, c]) => <SidebarItem key={p} icon={Folder} label={p === HOME ? 'Home' : basename(p)} count={c} active={album === p} onClick={() => setAlbum(p)} />)}
    </>}>
      <div className="h-full flex flex-col" onKeyDown={(e) => { if (e.key === 'Escape' && picked) { e.stopPropagation(); setPicked(null); } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && list.length) { e.preventDefault(); setPicked(new Set(list.map((n) => n.path))); } }}>
        <div className="h-12 shrink-0 flex items-center gap-1.5 px-3 border-b border-line">
          {picked ? (
            <>
              <IconButton icon={X} label="Done selecting" onClick={() => setPicked(null)} />
              <div className="text-[13.5px] font-semibold flex-1 truncate" aria-live="polite">{chosen.length} selected</div>
              <IconButton icon={Star} label="Favorite" disabled={!chosen.length} onClick={() => { const on = chosen.some((n) => !n.starred); chosen.forEach((n) => vfs.setStarred(n.path, on)); setPicked(null); }} />
              <IconButton icon={Download} label="Export" disabled={!chosen.length} onClick={async () => { const l = chosen; setPicked(null); for (const n of l) { await exportToHost(n.path); await new Promise((r) => setTimeout(r, 250)); } }} />
              <IconButton icon={Trash2} label="Move to Trash" disabled={!chosen.length} onClick={() => { void trashWithUndo(chosen.map((n) => n.path)); setPicked(null); }} />
            </>
          ) : (
            <>
              <div className="text-[16px] font-semibold flex-1 truncate"><span className="@max-2xl/app:hidden">{title} <span className="text-muted font-normal text-[13px]">· </span></span><span className="text-muted font-normal text-[13px]">{list.length} photo{list.length === 1 ? '' : 's'}</span></div>
              {list.length > 0 && <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Select</Button>}
              <Button size="sm" icon={Upload} onClick={importPhotos}>Import</Button>
            </>
          )}
        </div>
        <div className="flex-1 overflow-y-auto p-4 @max-2xl/app:p-2"
          onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
          onDrop={async (e) => { if (e.dataTransfer.files.length) { e.preventDefault(); e.stopPropagation(); await importHostFiles(e.dataTransfer.files, target); } }}>
          {list.length === 0 ? <Empty icon={Images} title={album === 'starred' ? 'No favorites yet' : 'No photos yet'} body={album === 'starred' ? 'Click the star on a photo to keep it here.' : 'Import photos or take one with Camera. Location and camera details are removed as they come in.'} action={album === 'starred' ? undefined : <Button variant="primary" icon={Upload} onClick={importPhotos}>Import photos</Button>} />
            : groups.map(([k, items]) => (
              <div key={k} className="mb-6">
                <div className="text-[13px] font-semibold mb-2 px-0.5">{k}</div>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] @max-2xl/app:grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-1.5">
                  {items.map((n) => (
                    <Tile key={n.path} node={n} selecting={!!picked} selected={!!picked?.has(n.path)} onContextMenu={(e) => menu(e, n)}
                      onClick={(e) => { if (picked || e.ctrlKey || e.metaKey || e.shiftKey) pick(n, e.shiftKey); else setViewing(n.path); }} />
                  ))}
                </div>
              </div>
            ))}
        </div>
      </div>
    </SplitView>
  );
}

/* ---------- Viewer ---------- */
interface View { z: number; x: number; y: number }
const FIT: View = { z: 1, x: 0, y: 0 };

function Viewer({ path, list, onClose, onNav, onEdit }: { path: string; list: FsNode[]; onClose: () => void; onNav: (p: string) => void; onEdit: () => void }) {
  const node = useVfs((s) => s.nodes[path]);
  const url = useObjectUrl(() => vfs.objectUrl(path), [path, node?.blob]);
  const [small, setSmall] = useState<string | null>(null);
  const [view, setView] = useState<View>(FIT);
  const [swipe, setSwipe] = useState(0);
  const [moving, setMoving] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [info, setInfo] = useState(false);
  const [failed, setFailed] = useState(false);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [ref, width] = useWidth<HTMLDivElement>();
  const stage = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const idx = list.findIndex((n) => n.path === path);
  const many = list.length > 1;
  const go = useCallback((d: number) => { if (list.length > 1) onNav(list[(idx + d + list.length) % list.length].path); }, [list, idx, onNav]);
  useInterval(() => go(1), playing && many && url ? 4000 : null);

  useEffect(() => { ref.current?.focus(); }, [ref]);
  useEffect(() => {
    setView(FIT); setDims(null); setFailed(false); setSmall(null);
    let live = true;
    // The thumbnail stands in until the full picture is decrypted; the neighbours get theirs early.
    if (node) thumb(node).then((u) => { if (live) setSmall(u); }, () => {});
    for (const d of [1, -1]) { const n = list[(idx + d + list.length) % list.length]; if (n && n.path !== path) void thumb(n).catch(() => {}); }
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  /** Keep the picture on screen: it can only be moved as far as it's larger than the stage. */
  const clamp = (v: View): View => {
    const s = stage.current, i = img.current;
    if (!s || !i || v.z <= 1) return { z: Math.max(1, v.z), x: 0, y: 0 };
    const mx = Math.max(0, (i.offsetWidth * v.z - s.clientWidth) / 2), my = Math.max(0, (i.offsetHeight * v.z - s.clientHeight) / 2);
    return { z: v.z, x: Math.max(-mx, Math.min(mx, v.x)), y: Math.max(-my, Math.min(my, v.y)) };
  };
  /** Zoom while keeping the point under the pointer where it is. */
  const zoomAt = useCallback((k: number, p?: { x: number; y: number }) => setView((v) => {
    const z = Math.max(1, Math.min(12, v.z * k)), f = z / v.z;
    const r = rectOf(stage.current!);
    const px = p ? p.x - r.left - r.width / 2 : 0, py = p ? p.y - r.top - r.height / 2 : 0;
    return clamp({ z, x: px - (px - v.x) * f, y: py - (py - v.y) * f });
  }), []);
  useEffect(() => {
    const el = stage.current!;
    const wheel = (e: WheelEvent) => { e.preventDefault(); zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), at(e)); };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoomAt]);

  // One finger moves or swipes, two pinch.
  const points = useRef(new Map<number, { x: number; y: number }>());
  const start = useRef({ x: 0, y: 0, moved: false });
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if (!points.current.size) start.current = { ...at(e), moved: false };
    points.current.set(e.pointerId, at(e));
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setMoving(true);
  };
  const onMove = (e: React.PointerEvent) => {
    const old = points.current.get(e.pointerId);
    if (!old) return;
    const p = at(e);
    const other = [...points.current].find(([id]) => id !== e.pointerId)?.[1];
    points.current.set(e.pointerId, p);
    if (Math.hypot(p.x - start.current.x, p.y - start.current.y) > 6) start.current.moved = true;
    if (other) {
      const k = Math.hypot(p.x - other.x, p.y - other.y) / Math.max(1, Math.hypot(old.x - other.x, old.y - other.y));
      zoomAt(k, { x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 });
    } else if (view.z > 1) setView((v) => clamp({ ...v, x: v.x + p.x - old.x, y: v.y + p.y - old.y }));
    else if (many && start.current.moved) setSwipe(p.x - start.current.x);
  };
  const onUp = (e: React.PointerEvent) => {
    if (!points.current.delete(e.pointerId) || points.current.size) return;
    setMoving(false);
    if (e.type === 'pointerup' && Math.abs(swipe) > Math.min(120, (width || 400) / 5)) go(swipe < 0 ? 1 : -1);
    setSwipe(0);
  };

  const trash = async () => {
    const next = list[idx + 1] ?? list[idx - 1];
    if ((await trashWithUndo([path])).length) { if (next && next.path !== path) onNav(next.path); else onClose(); }
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    if (k === 'ArrowRight') go(1);
    else if (k === 'ArrowLeft') go(-1);
    else if (k === 'Escape') { if (view.z > 1) setView(FIT); else onClose(); }
    else if (k === '+' || k === '=') zoomAt(1.3);
    else if (k === '-') zoomAt(1 / 1.3);
    else if (k === '0') setView(FIT);
    else if (k === ' ' && e.target === e.currentTarget) setPlaying((p) => !p);
    else if (k === 'e') onEdit();
    else if (k === 'i') setInfo((x) => !x);
    else if (k === 'f') { if (node) vfs.setStarred(path, !node.starred); }
    else if (k === 'Delete') void trash();
    else return;
    e.preventDefault(); e.stopPropagation();
  };

  const tight = width > 0 && width < 560;
  const btn = '!text-white/85 hover:!bg-white/12';
  const src = url ?? small;
  return (
    <div ref={ref} tabIndex={-1} onKeyDown={onKey} className="h-full flex flex-col bg-black/90 text-white outline-none">
      <div className="h-11 shrink-0 flex items-center gap-0.5 px-2 bg-black/40">
        <IconButton icon={ChevronLeft} label="Back to library" onClick={onClose} className={btn} />
        <div className="flex-1 min-w-0 text-[13px] truncate px-1">{basename(path)}{many && !tight && <span className="text-white/50"> · {idx + 1} of {list.length}</span>}</div>
        {!tight && <><IconButton icon={ZoomOut} label="Zoom out" disabled={view.z <= 1} onClick={() => zoomAt(1 / 1.4)} className={btn} /><IconButton icon={ZoomIn} label="Zoom in" onClick={() => zoomAt(1.4)} className={btn} /></>}
        {many && <IconButton icon={playing ? Pause : Play} label={playing ? 'Pause slideshow' : 'Slideshow'} onClick={() => setPlaying(!playing)} className={btn} />}
        <IconButton icon={Star} label="Favorite" onClick={() => node && vfs.setStarred(path, !node.starred)} className={cx(btn, node?.starred && '!text-amber-400 [&_svg]:fill-amber-400')} />
        <IconButton icon={Info} label="Info" active={info} onClick={() => setInfo(!info)} className={btn} />
        <IconButton icon={Wand2} label="Edit" onClick={onEdit} className={btn} />
        <IconButton icon={Trash2} label="Move to Trash" onClick={() => void trash()} className={btn} />
      </div>
      <div className="flex-1 flex min-h-0 relative">
        <div ref={stage} className="flex-1 min-w-0 relative overflow-hidden flex items-center justify-center select-none touch-none" style={{ cursor: view.z > 1 ? (moving ? 'grabbing' : 'grab') : 'zoom-in' }}
          onDoubleClick={(e) => { if (view.z > 1) setView(FIT); else zoomAt(2.5, at(e)); }}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          {src && !failed && <img ref={img} src={src} alt={stem(path)} draggable={false} onError={() => { if (src === url) setFailed(true); }}
            onLoad={(e) => { if (src === url) setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight }); }}
            className={cx('object-contain', extname(path) === 'svg' || src !== url ? 'w-full h-full' : 'max-w-full max-h-full', !moving && 'transition-transform duration-200 ease-out')}
            style={{ transform: `translate(${view.x + swipe}px, ${view.y}px) scale(${view.z})`, imageRendering: dims && dims.w < 200 && view.z > 3 ? 'pixelated' : undefined }} />}
          {!src && !failed && <Spinner size={24} className="text-white/60" />}
          {failed && <div className="text-center text-white/70 text-[13px] px-6"><ImageOff size={30} className="mx-auto mb-2" />Your browser can’t show {extname(path).toUpperCase() || 'this'} pictures.</div>}
          {many && !tight && [-1, 1].map((d) => (
            <button key={d} aria-label={d < 0 ? 'Previous photo' : 'Next photo'} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onClick={() => go(d)}
              className={cx('absolute top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/45 hover:bg-black/70 flex items-center justify-center transition-colors', d < 0 ? 'left-3' : 'right-3')}>{d < 0 ? <ChevronLeft size={20} /> : <ChevronRight size={20} />}</button>
          ))}
          {view.z > 1 && <button onPointerDown={(e) => e.stopPropagation()} onClick={() => setView(FIT)} className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-black/65 text-[12px] tabular-nums">{Math.round(view.z * 100)}% · Fit</button>}
        </div>
        {info && node && <InfoPanel node={node} dims={dims} overlay={width < 720} onClose={() => setInfo(false)} />}
      </div>
    </div>
  );
}

function InfoPanel({ node, dims, overlay, onClose }: { node: FsNode; dims: { w: number; h: number } | null; overlay: boolean; onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  const [meta, setMeta] = useState<'checking' | 'clean' | 'found' | 'unknown'>('checking');
  useEffect(() => {
    let live = true;
    setMeta('checking');
    vfs.readBytes(node.path).then((b) => { if (live) { const r = inspectImage(b); setMeta(r ? (r.found ? 'found' : 'clean') : 'unknown'); } }, () => { if (live) setMeta('unknown'); });
    return () => { live = false; };
  }, [node.path, node.blob]);
  const strip = async () => {
    // The button is about to go; keep the keyboard working on the picture.
    panel.current?.closest<HTMLElement>('[tabindex="-1"]')?.focus();
    try {
      const b = await stripImageMetadata(new Blob([await vfs.readBytes(node.path) as Uint8Array<ArrayBuffer>], { type: mimeOf(node.path) }));
      await vfs.writeBytes(node.path, new Uint8Array(await b.arrayBuffer()), node.mime);
      toast('Hidden details removed', 'success', 'The version with them is still in this file’s history.');
    } catch (e) { toast('Could not remove the details', 'error', (e as Error).message); }
  };
  return (
    <div ref={panel} className={cx('w-[240px] shrink-0 p-4 text-[12px] space-y-2.5 overflow-y-auto animate-fade-in', overlay ? 'absolute inset-y-0 right-0 z-10 bg-neutral-900 shadow-2xl' : 'bg-black/40')}>
      <div className="flex items-start gap-1"><div className="font-semibold text-[13px] break-all flex-1">{node.name}</div>{overlay && <button aria-label="Close info" onClick={onClose} className="p-1 -m-1"><X size={14} /></button>}</div>
      {[['Dimensions', dims ? `${dims.w} × ${dims.h}` : '—'], ['Size', formatBytes(node.size)], ['Type', node.mime ?? mimeOf(node.path)], ['Added', formatDate(node.created)], ['Modified', formatDate(node.modified)], ['Location', prettyPath(dirname(node.path))]].map(([k, v]) => (
        <div key={k}><div className="text-white/50">{k}</div><div className="break-all">{v}</div></div>
      ))}
      <div>
        <div className="text-white/50">Hidden details</div>
        <div className="flex items-center gap-1.5">{meta === 'found' ? <><ShieldAlert size={13} className="text-amber-400" /> Camera or location details</> : meta === 'clean' ? <><ShieldCheck size={13} className="text-emerald-400" /> None</> : meta === 'checking' ? 'Checking…' : 'Can’t be checked for this type'}</div>
        {meta === 'found' && <button onClick={strip} className="mt-2 h-7 px-3 rounded-lg bg-white/15 hover:bg-white/25 font-medium">Remove them</button>}
      </div>
    </div>
  );
}

/* ---------- Editor ---------- */
interface Rect { x: number; y: number; w: number; h: number }
interface Adjust { brightness: number; contrast: number; saturate: number; hue: number; blur: number; sepia: number; grayscale: number; rotate: number; flip: boolean; crop: Rect }
const WHOLE: Rect = { x: 0, y: 0, w: 1, h: 1 };
const NEUTRAL: Adjust = { brightness: 100, contrast: 100, saturate: 100, hue: 0, blur: 0, sepia: 0, grayscale: 0, rotate: 0, flip: false, crop: WHOLE };
const PRESETS: { name: string; a: Partial<Adjust> }[] = [
  { name: 'Original', a: {} },
  { name: 'Vivid', a: { saturate: 145, contrast: 112 } },
  { name: 'Warm', a: { sepia: 25, saturate: 120, brightness: 104 } },
  { name: 'Cool', a: { hue: 12, saturate: 88, brightness: 103 } },
  { name: 'Noir', a: { grayscale: 100, contrast: 130 } },
  { name: 'Fade', a: { contrast: 82, brightness: 110, saturate: 80 } },
  { name: 'Drama', a: { contrast: 145, brightness: 92, saturate: 110 } },
  { name: 'Sepia', a: { sepia: 80, contrast: 95 } },
];
const RATIOS: { label: string; r: number | null }[] = [{ label: 'Free', r: null }, { label: '1:1', r: 1 }, { label: '4:3', r: 4 / 3 }, { label: '3:2', r: 3 / 2 }, { label: '16:9', r: 16 / 9 }, { label: '9:16', r: 9 / 16 }];

/** `unit` is how many pixels one step of blur covers, so previews and saved files look alike. */
const filterCss = (a: Adjust, unit: number) => `brightness(${a.brightness}%) contrast(${a.contrast}%) saturate(${a.saturate}%) hue-rotate(${a.hue}deg) blur(${a.blur * unit}px) sepia(${a.sepia}%) grayscale(${a.grayscale}%)`;

/** Draws the edited picture. The preview and the saved file come from this one function. */
function paint(canvas: HTMLCanvasElement, img: HTMLImageElement, a: Adjust, max: number, uncropped = false) {
  // Drawings have no pixels of their own, so they're drawn large.
  const grow = img.dataset.vector ? Math.max(1, 2400 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1)) : 1;
  const nw = (img.naturalWidth || 1600) * grow, nh = (img.naturalHeight || 1000) * grow;
  const rot = ((a.rotate % 360) + 360) % 360, swap = rot % 180 === 90;
  const fw = swap ? nh : nw, fh = swap ? nw : nh;
  const c = uncropped ? WHOLE : a.crop;
  const k = Math.min(1, max / Math.max(fw * c.w, fh * c.h));
  canvas.width = Math.max(1, Math.round(fw * c.w * k));
  canvas.height = Math.max(1, Math.round(fh * c.h * k));
  const g = canvas.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.filter = filterCss(a, (Math.max(fw, fh) * k) / 900);
  g.translate((fw / 2 - c.x * fw) * k, (fh / 2 - c.y * fh) * k);
  if (a.flip) g.scale(-1, 1);
  g.rotate((rot * Math.PI) / 180);
  g.drawImage(img, (-nw / 2) * k, (-nh / 2) * k, nw * k, nh * k);
}

function Editor({ win, path, leaveRef, onClose, onSaved }: { win: AppProps['win']; path: string; leaveRef: React.RefObject<(then: () => void) => Promise<void>>; onClose: () => void; onSaved: (p: string) => void }) {
  const url = useObjectUrl(() => vfs.objectUrl(path), [path]);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [a, setA] = useState<Adjust>(NEUTRAL);
  const [tab, setTab] = useState<'filters' | 'adjust' | 'crop'>('filters');
  const [ratio, setRatio] = useState<number | null>(null);
  const [compare, setCompare] = useState(false);
  const [saving, setSaving] = useState<'copy' | 'same' | null>(null);
  const [ref, width] = useWidth<HTMLDivElement>();
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const set = (p: Partial<Adjust>) => setA((x) => ({ ...x, ...p }));
  const changed = JSON.stringify(a) !== JSON.stringify(NEUTRAL);
  const sliders: [keyof Adjust, string, number, number][] = [['brightness', 'Brightness', 30, 200], ['contrast', 'Contrast', 30, 200], ['saturate', 'Saturation', 0, 250], ['hue', 'Hue', -180, 180], ['sepia', 'Warmth', 0, 100], ['grayscale', 'Mono', 0, 100], ['blur', 'Blur', 0, 12]];

  useEffect(() => {
    if (!url) return;
    let live = true;
    const i = new Image();
    if (extname(path) === 'svg') i.dataset.vector = '1';
    i.src = url;
    i.decode().then(() => { if (live) setImg(i); }, () => { if (live) { toast('This picture can’t be edited', 'error'); onClose(); } });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);
  useLayoutEffect(() => {
    const el = stage.current!;
    const read = () => setRoom({ w: el.clientWidth - 40, h: el.clientHeight - 40 });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cropping = tab === 'crop';
  useEffect(() => {
    const c = canvas.current;
    if (!c || !img || room.w <= 0) return;
    paint(c, img, compare ? { ...NEUTRAL, rotate: a.rotate, flip: a.flip, crop: a.crop } : a, Math.min(2200, Math.max(room.w, room.h) * devicePixelRatio * display().scale), cropping);
    const k = Math.min(room.w / c.width, room.h / c.height);
    setSize({ w: c.width * k, h: c.height * k });
  }, [img, a, room, cropping, compare]);

  const rotate = (deg: number) => setA((x) => {
    const { x: cx0, y: cy0, w, h } = x.crop;
    // Mirrored pictures turn the other way underneath.
    return { ...x, rotate: x.rotate + (x.flip ? -deg : deg), crop: deg > 0 ? { x: 1 - cy0 - h, y: cx0, w: h, h: w } : { x: cy0, y: 1 - cx0 - w, w: h, h: w } };
  });
  const flip = () => setA((x) => ({ ...x, flip: !x.flip, rotate: x.rotate, crop: { ...x.crop, x: 1 - x.crop.x - x.crop.w } }));
  /** The largest centred crop of a shape. */
  const applyRatio = (r: number | null) => {
    setRatio(r);
    if (r === null || !size.w) return;
    const rel = r / (size.w / size.h);
    const w = Math.min(1, rel), h = Math.min(1, 1 / rel);
    set({ crop: { x: (1 - w) / 2, y: (1 - h) / 2, w, h } });
  };

  const write = async (copy: boolean): Promise<string | null> => {
    if (!img) return null;
    const c = document.createElement('canvas');
    // Some browsers refuse very large canvases; 8000 px a side is safe everywhere.
    paint(c, img, a, 8000);
    const ext = extname(path);
    const type = /^jpe?g$/.test(ext) ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, type, 0.94));
    if (!blob) throw new Error('The picture is too large for this device');
    const out = blob.type === 'image/jpeg' ? (/^jpe?g$/.test(ext) ? ext : 'jpg') : blob.type === 'image/webp' ? 'webp' : 'png';
    const target = copy ? vfs.uniquePath(dirname(path), `${stem(path)} (edited).${out}`) : ext === out ? path : vfs.uniquePath(dirname(path), `${stem(path)}.${out}`);
    await vfs.writeBytes(target, new Uint8Array(await blob.arrayBuffer()), blob.type);
    return target;
  };
  const save = async (copy: boolean): Promise<boolean> => {
    setSaving(copy ? 'copy' : 'same');
    try {
      const t = await write(copy);
      if (!t) return false;
      toast(copy ? 'Saved a copy' : 'Photo saved', 'success', t === path ? 'The original is in this file’s history.' : basename(t));
      setA(NEUTRAL);
      onSaved(t);
      return true;
    } catch (e) { toast('Could not save the photo', 'error', (e as Error).message); return false; } finally { setSaving(null); }
  };
  useUnsaved(win, { dirty: changed, name: basename(path), save: () => save(false), rescue: async () => { const t = await write(true); return t ? prettyPath(t) : undefined; } });
  const leave = async (then: () => void) => {
    if (changed) { const r = await dialog.unsaved(basename(path)); if (!r) return; if (r === 'save') { await save(false); return; } }
    then();
  };
  leaveRef.current = leave;

  const stacked = width > 0 && width < 640;
  const noFilter = !('filter' in CanvasRenderingContext2D.prototype);
  return (
    <div ref={ref} className={cx('h-full flex', stacked && 'flex-col')} onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.stopPropagation(); void leave(onClose); } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (changed) void save(false); } }}>
      <div ref={stage} className="flex-1 min-h-0 min-w-0 bg-black/85 flex items-center justify-center relative overflow-hidden">
        <div className="relative" style={{ width: size.w, height: size.h }}>
          <canvas ref={canvas} className="w-full h-full block" />
          {cropping && <CropBox rect={a.crop} ratio={ratio === null || !size.w ? null : ratio / (size.w / size.h)} onChange={(crop) => set({ crop })} />}
        </div>
        {!img && <Spinner size={24} className="text-white/60 absolute" />}
        {changed && !cropping && <button onPointerDown={() => setCompare(true)} onPointerUp={() => setCompare(false)} onPointerLeave={() => setCompare(false)} onContextMenu={(e) => e.preventDefault()} className="absolute bottom-3 left-1/2 -translate-x-1/2 h-8 px-3.5 rounded-full bg-black/60 text-white text-[12px] flex items-center gap-1.5 touch-none select-none"><Eye size={13} /> Hold to compare</button>}
      </div>
      <div className={cx('shrink-0 flex flex-col', stacked ? 'h-[46%] border-t border-line' : 'w-[270px] border-l border-line')}>
        <div className="h-12 shrink-0 flex items-center px-3 border-b border-line gap-2">
          <Segmented size="sm" className="flex-1" value={tab} onChange={setTab} options={[{ value: 'filters', label: 'Filters', icon: Wand2 }, { value: 'adjust', label: 'Adjust', icon: SlidersHorizontal }, { value: 'crop', label: 'Crop', icon: CropIcon }]} />
          <IconButton icon={X} label="Close editor" onClick={() => void leave(onClose)} />
        </div>
        <div className="flex-1 overflow-y-auto p-4">
          {noFilter && tab !== 'crop' && <div className="text-[12px] text-warn mb-3">This browser can’t apply filters. Cropping and rotating work.</div>}
          {tab === 'filters' && (
            <div className={cx('grid gap-2', stacked ? 'grid-cols-4' : 'grid-cols-3')}>
              {PRESETS.map((p) => <Preset key={p.name} name={p.name} img={img} a={{ ...NEUTRAL, ...p.a }} active={JSON.stringify({ ...a, rotate: 0, flip: false, crop: WHOLE }) === JSON.stringify({ ...NEUTRAL, ...p.a })} onClick={() => setA({ ...NEUTRAL, rotate: a.rotate, flip: a.flip, crop: a.crop, ...p.a })} />)}
            </div>
          )}
          {tab === 'adjust' && (
            <div className="space-y-3.5">
              {sliders.map(([k, l, min, max]) => (
                <div key={k}>
                  <div className="flex justify-between text-[12px] mb-1.5"><span>{l}</span><button title="Reset" onClick={() => set({ [k]: NEUTRAL[k] } as Partial<Adjust>)} className="text-muted tabular-nums hover:text-fg">{a[k] as number}</button></div>
                  <Slider label={l} value={a[k] as number} min={min} max={max} onChange={(v) => set({ [k]: v } as Partial<Adjust>)} />
                </div>
              ))}
            </div>
          )}
          {tab === 'crop' && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-1.5">{RATIOS.map((r) => <Button key={r.label} size="sm" variant={ratio === r.r ? 'primary' : 'secondary'} onClick={() => applyRatio(r.r)}>{r.label}</Button>)}</div>
              <div className="grid grid-cols-3 gap-1.5">
                <Button size="sm" icon={RotateCcw} aria-label="Rotate left" onClick={() => rotate(-90)}>Left</Button>
                <Button size="sm" icon={RotateCw} aria-label="Rotate right" onClick={() => rotate(90)}>Right</Button>
                <Button size="sm" icon={FlipHorizontal} onClick={flip}>Flip</Button>
              </div>
              <Button size="sm" variant="ghost" className="w-full" onClick={() => { setRatio(null); set({ crop: WHOLE }); }}>Use the whole photo</Button>
            </div>
          )}
        </div>
        <div className="p-3 border-t border-line flex gap-2">
          <Button variant="ghost" disabled={!changed || !!saving} onClick={() => { setA(NEUTRAL); setRatio(null); }}>Reset</Button>
          <Button className="flex-1" disabled={!changed || !!saving} onClick={() => void save(true)} loading={saving === 'copy'}>Save copy</Button>
          <Button className="flex-1" variant="primary" icon={Check} disabled={!changed || !!saving} onClick={() => void save(false)} loading={saving === 'same'}>Save</Button>
        </div>
      </div>
    </div>
  );
}

function Preset({ name, img, a, active, onClick }: { name: string; img: HTMLImageElement | null; a: Adjust; active: boolean; onClick: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => { if (img && ref.current) paint(ref.current, img, a, 150); }, [img]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <button onClick={onClick} aria-pressed={active} className="flex flex-col items-center gap-1 group">
      <span className={cx('w-full aspect-square rounded-lg overflow-hidden bg-hover transition-shadow', active ? 'ring-2 ring-accent' : 'group-hover:ring-2 group-hover:ring-line-strong')}><canvas ref={ref} className="w-full h-full object-cover" /></span>
      <span className={cx('text-[11px]', active ? 'text-fg font-medium' : 'text-muted')}>{name}</span>
    </button>
  );
}

/** Crop handles over the picture. Everything is a fraction of its size, and `ratio` is w/h in those terms. */
function CropBox({ rect: r, ratio, onChange }: { rect: Rect; ratio: number | null; onChange: (r: Rect) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const MIN = 0.05;
  const begin = (e: React.PointerEvent, dx: -1 | 0 | 1, dy: -1 | 0 | 1) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const box = rectOf(ref.current!), from = at(e), s = r;
    track(e, {
      move: (ev) => {
        const p = at(ev), mx = (p.x - from.x) / box.width, my = (p.y - from.y) / box.height;
        if (!dx && !dy) { onChange({ ...s, x: Math.max(0, Math.min(1 - s.w, s.x + mx)), y: Math.max(0, Math.min(1 - s.h, s.y + my)) }); return; }
        // The edge or corner opposite the handle stays put.
        const ax = dx < 0 ? s.x + s.w : s.x, ay = dy < 0 ? s.y + s.h : s.y;
        const maxW = dx < 0 ? ax : 1 - ax, maxH = dy < 0 ? ay : 1 - ay;
        let w = dx ? Math.max(MIN, Math.min(maxW, s.w + mx * dx)) : s.w, h = dy ? Math.max(MIN, Math.min(maxH, s.h + my * dy)) : s.h;
        if (ratio) {
          if (dx && (!dy || Math.abs(mx) >= Math.abs(my))) h = w / ratio; else w = h * ratio;
          const k = Math.min(1, maxW / w, maxH / h);
          w *= k; h *= k;
        }
        onChange({ x: dx < 0 ? ax - w : ax, y: dy < 0 ? ay - h : ay, w, h });
      },
      end: ({ cancelled }) => { if (cancelled) onChange(s); },
    });
  };
  const handles: [-1 | 0 | 1, -1 | 0 | 1][] = ratio ? [[-1, -1], [1, -1], [-1, 1], [1, 1]] : [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
  const pct = (n: number) => `${n * 100}%`;
  return (
    <div ref={ref} className="absolute inset-0 touch-none">
      <div onPointerDown={(e) => begin(e, 0, 0)} className="absolute cursor-move shadow-[0_0_0_9999px_rgba(0,0,0,.55)] outline outline-white/90 [clip-path:none]" style={{ left: pct(r.x), top: pct(r.y), width: pct(r.w), height: pct(r.h) }}>
        {[1, 2].map((i) => <span key={i}><i className="absolute inset-y-0 w-px bg-white/35" style={{ left: pct(i / 3) }} /><i className="absolute inset-x-0 h-px bg-white/35" style={{ top: pct(i / 3) }} /></span>)}
        {handles.map(([x, y]) => (
          <span key={`${x}${y}`} onPointerDown={(e) => begin(e, x, y)} className="absolute w-8 h-8 -m-4 flex items-center justify-center" style={{ left: pct((x + 1) / 2), top: pct((y + 1) / 2), cursor: x && y ? (x === y ? 'nwse-resize' : 'nesw-resize') : x ? 'ew-resize' : 'ns-resize' }}>
            <span className="bg-white rounded-full shadow" style={{ width: y && !x ? 22 : x && !y ? 5 : 12, height: x && !y ? 22 : y && !x ? 5 : 12 }} />
          </span>
        ))}
      </div>
    </div>
  );
}
