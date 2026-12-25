import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pencil, Highlighter, Eraser, Minus, Square, Circle, PaintBucket, Pipette, Undo2, Redo2, Save, FolderOpen, FilePlus, Trash2, Type, ArrowUpRight, ZoomIn, ZoomOut, MoreHorizontal, Copy, Hand, Maximize, Check } from 'lucide-react';
import type { AppProps } from '../kernel/registry';
import { vfs } from '../kernel/vfs';
import { useWindows, wm } from '../kernel/windows';
import { useUnsaved } from '../kernel/unsaved';
import { dialog } from '../kernel/dialog';
import { toast } from '../kernel/notify';
import { HOME, basename, dirname, extname, prettyPath, stem } from '../lib/path';
import { floodFill } from '../lib/flood';
import { at, display, rectOf } from '../lib/display';
import { IconButton, Slider, cx, openMenuAt } from '../ui';
import { useWidth } from '../ui/split';

type Tool = 'pen' | 'marker' | 'eraser' | 'line' | 'arrow' | 'rect' | 'ellipse' | 'fill' | 'picker' | 'text' | 'hand';
interface Box { x: number; y: number; w: number; h: number }
interface Step { box: Box; before: ImageData; after: ImageData }
interface Pt { x: number; y: number; p: number }
interface View { z: number; x: number; y: number; fit: boolean }

const PALETTE = ['#111827', '#ffffff', '#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#3b82f6', '#6366f1', '#a855f7', '#ec4899', '#78350f', '#64748b', '#fde68a', '#bbf7d0', '#bfdbfe'];
const SIZES: [string, number, number][] = [['Landscape', 1600, 1000], ['Square', 1200, 1200], ['Portrait', 1000, 1400], ['Phone wallpaper', 1080, 2340], ['Desktop wallpaper', 2560, 1440]];
const MAX_SIDE = 4096;
const HISTORY_BYTES = 200_000_000;
const TOOLS: [Tool, typeof Pencil, string, string][] = [
  ['pen', Pencil, 'Brush', 'b'], ['marker', Highlighter, 'Highlighter', 'm'], ['eraser', Eraser, 'Eraser', 'e'], ['line', Minus, 'Line', 'l'], ['arrow', ArrowUpRight, 'Arrow', 'a'],
  ['rect', Square, 'Rectangle', 'r'], ['ellipse', Circle, 'Ellipse', 'o'], ['fill', PaintBucket, 'Fill', 'g'], ['picker', Pipette, 'Eyedropper', 'i'], ['text', Type, 'Text', 't'], ['hand', Hand, 'Move around', 'h'],
];
const FREEHAND = new Set<Tool>(['pen', 'marker', 'eraser']);
const rgba = (hex: string): [number, number, number, number] => { const v = parseInt(hex.slice(1), 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255, 255]; };

export default function Paint({ win }: AppProps) {
  const main = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  /** The drawing as of the last finished step; what a cancelled stroke goes back to. */
  const base = useRef<HTMLCanvasElement | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 1600, h: 1000 });
  const [clear, setClear] = useState(false);
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState('#6366f1');
  const [brush, setBrush] = useState(6);
  const [opacity, setOpacity] = useState(100);
  const [filled, setFilled] = useState(false);
  const [path, setPath] = useState<string | null>(null);
  const [suggested, setSuggested] = useState('Drawing.png');
  const [dirty, setDirty] = useState(false);
  const [steps, setSteps] = useState({ undo: 0, redo: 0 });
  const [view, setView] = useState<View>({ z: 0.5, x: 0, y: 0, fit: true });
  const [panning, setPanning] = useState(false);
  const [ref, width] = useWidth<HTMLDivElement>();
  const undo = useRef<Step[]>([]);
  const redo = useRef<Step[]>([]);
  const space = useRef(false);
  const slim = width > 0 && width < 640;

  const g = () => main.current!.getContext('2d', { willReadFrequently: true })!;
  const over = () => overlay.current!.getContext('2d')!;
  const baseCtx = () => { base.current ??= document.createElement('canvas'); return base.current.getContext('2d', { willReadFrequently: true })!; };
  const count = () => setSteps({ undo: undo.current.length, redo: redo.current.length });

  /** Start over with a sheet of the given size. `draw` puts the first content on it. */
  const reset = useCallback((w: number, h: number, transparent: boolean, draw?: (c: CanvasRenderingContext2D) => void) => {
    for (const c of [main.current!, overlay.current!, (baseCtx(), base.current!)]) { c.width = w; c.height = h; }
    const c = g();
    if (!transparent) { c.fillStyle = '#ffffff'; c.fillRect(0, 0, w, h); }
    draw?.(c);
    baseCtx().drawImage(main.current!, 0, 0);
    undo.current = []; redo.current = []; count();
    setSize({ w, h }); setClear(transparent); setDirty(false);
    setView((v) => ({ ...v, fit: true }));
  }, []);
  useEffect(() => { reset(1600, 1000, false); }, [reset]);

  /** Record what changed inside `area` as one step. */
  const commit = (area: Box) => {
    const x = Math.max(0, Math.floor(area.x)), y = Math.max(0, Math.floor(area.y));
    const w = Math.min(size.w, Math.ceil(area.x + area.w)) - x, h = Math.min(size.h, Math.ceil(area.y + area.h)) - y;
    if (w <= 0 || h <= 0) return;
    const box = { x, y, w, h };
    const after = g().getImageData(x, y, w, h);
    undo.current.push({ box, before: baseCtx().getImageData(x, y, w, h), after });
    baseCtx().putImageData(after, x, y);
    redo.current = [];
    let bytes = undo.current.reduce((n, s) => n + s.box.w * s.box.h * 8, 0);
    while (bytes > HISTORY_BYTES && undo.current.length > 1) { const s = undo.current.shift()!; bytes -= s.box.w * s.box.h * 8; }
    setDirty(true); count();
  };
  const travel = (from: Step[], to: Step[], key: 'before' | 'after') => {
    const s = from.pop();
    if (!s) return;
    for (const c of [g(), baseCtx()]) c.putImageData(s[key], s.box.x, s.box.y);
    to.push(s); setDirty(true); count();
  };
  const doUndo = () => travel(undo.current, redo.current, 'before');
  const doRedo = () => travel(redo.current, undo.current, 'after');

  /* ---------- Files ---------- */
  const okToReplace = async () => {
    if (!dirty) return true;
    const a = await dialog.unsaved(path ? basename(path) : 'Untitled drawing');
    return a === 'discard' || (a === 'save' && await save());
  };
  const blobOf = () => new Promise<Blob>((ok, no) => main.current!.toBlob((b) => (b ? ok(b) : no(new Error('The drawing is too large for this device'))), 'image/png'));
  /** Remember the file, so the window shows it again after a restart. `_n` stays: changing it would load the file anew. */
  const remember = (p?: string) => wm.setData(win.id, { path: p, _n: useWindows.getState().wins[win.id]?.data?._n });
  const write = async (target: string) => { await vfs.writeBytes(target, new Uint8Array(await (await blobOf()).arrayBuffer()), 'image/png'); setPath(target); setDirty(false); remember(target); };
  async function save(as = false): Promise<boolean> {
    const target = path && !as ? path : await dialog.save({ defaultName: path ? basename(path) : suggested, startDir: path ? dirname(path) : `${HOME}/Pictures`, extensions: ['png'] });
    if (!target) return false;
    try { await write(target); toast(`Saved ${basename(target)}`, 'success'); return true; } catch (e) { toast('Could not save the drawing', 'error', (e as Error).message); return false; }
  }
  useUnsaved(win, {
    dirty, name: path ? basename(path) : 'Untitled drawing', save: () => save(),
    rescue: async () => { const t = path ?? vfs.uniquePath(`${HOME}/Pictures`, suggested); await write(t); return prettyPath(t); },
  });
  const place = async (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      // Drawings without pixels of their own get a comfortable size; huge photos are brought down.
      const nw = img.naturalWidth || 1600, nh = img.naturalHeight || 1000;
      const k = /svg/.test(blob.type) ? 1600 / Math.max(nw, nh) : Math.min(1, MAX_SIDE / Math.max(nw, nh));
      const w = Math.max(1, Math.round(nw * k)), h = Math.max(1, Math.round(nh * k));
      reset(w, h, !/jpe?g/.test(blob.type), (c) => { c.imageSmoothingQuality = 'high'; c.drawImage(img, 0, 0, w, h); });
    } finally { URL.revokeObjectURL(url); }
  };
  const open = async (p: string) => {
    if (!(await okToReplace())) return;
    try {
      await place(await vfs.readBlob(p));
      setPath(extname(p) === 'png' ? p : null);
      remember(p);
      setSuggested(`${stem(p)}.png`);
    } catch { toast(`Could not open ${basename(p)}`, 'error', 'The picture is damaged or in a format this browser can’t read.'); }
  };
  const pasteOrDrop = async (f: File | null | undefined) => {
    if (!f || !f.type.startsWith('image/') || !(await okToReplace())) return;
    try { await place(f); setPath(null); setSuggested('Drawing.png'); setDirty(true); } catch { toast('That picture could not be read', 'error'); }
  };
  useEffect(() => { if (win.data?.path) void open(win.data.path); }, [win.data?._n]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { wm.setTitle(win.id, `${path ? basename(path) : 'Untitled'}${dirty ? ' •' : ''} — Canvas`); }, [path, dirty, win.id]);
  const fresh = async (w: number, h: number, transparent = false) => { if (await okToReplace()) { reset(w, h, transparent); setPath(null); remember(); setSuggested('Drawing.png'); } };
  const wipe = () => { const c = g(); c.clearRect(0, 0, size.w, size.h); if (!clear) { c.fillStyle = '#ffffff'; c.fillRect(0, 0, size.w, size.h); } commit({ x: 0, y: 0, ...size }); };
  const copy = async () => { try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobOf() })]); toast('Copied as a picture', 'success'); } catch { toast('This browser can’t copy pictures', 'warn'); } };

  /* ---------- Looking around ---------- */
  const fitted = useCallback((): View => {
    const s = stage.current;
    if (!s || !s.clientWidth) return { z: 0.5, x: 0, y: 0, fit: true };
    const pad = s.clientWidth < 500 ? 16 : 40;
    return { z: Math.max(0.02, Math.min((s.clientWidth - pad) / size.w, (s.clientHeight - pad) / size.h, 1)), x: 0, y: 0, fit: true };
  }, [size]);
  useLayoutEffect(() => {
    const read = () => setView((v) => (v.fit ? fitted() : v));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(stage.current!);
    return () => ro.disconnect();
  }, [fitted]);
  /** Part of the sheet always stays in sight. */
  const bound = useCallback((v: View): View => {
    const s = stage.current!;
    const mx = Math.max(0, (size.w * v.z + s.clientWidth) / 2 - 60), my = Math.max(0, (size.h * v.z + s.clientHeight) / 2 - 60);
    return { ...v, x: Math.max(-mx, Math.min(mx, v.x)), y: Math.max(-my, Math.min(my, v.y)) };
  }, [size]);
  const zoomAt = useCallback((k: number, p?: { x: number; y: number }) => setView((v) => {
    const z = Math.max(0.05, Math.min(16, v.z * k)), f = z / v.z;
    const r = rectOf(stage.current!);
    const px = p ? p.x - r.left - r.width / 2 : 0, py = p ? p.y - r.top - r.height / 2 : 0;
    return bound({ z, x: px - (px - v.x) * f, y: py - (py - v.y) * f, fit: false });
  }), [bound]);
  const pan = useCallback((dx: number, dy: number) => setView((v) => bound({ ...v, x: v.x + dx, y: v.y + dy, fit: false })), [bound]);
  useEffect(() => {
    const el = stage.current!;
    const wheel = (e: WheelEvent) => { e.preventDefault(); if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.004), at(e)); else pan(-(e.shiftKey ? e.deltaY : e.deltaX), e.shiftKey ? 0 : -e.deltaY); };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoomAt, pan]);

  /* ---------- Drawing ---------- */
  const pos = (e: { clientX: number; clientY: number }) => { const r = main.current!.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * size.w, y: ((e.clientY - r.top) / r.height) * size.h }; };
  const widthOf = (t: Tool) => (t === 'marker' || t === 'eraser' ? brush * 3 : brush);
  const alphaOf = (t: Tool) => (t === 'eraser' ? 1 : t === 'marker' ? Math.min(0.45, opacity / 100) : opacity / 100);
  /** The stroke being drawn, if any. */
  const stroke = useRef<{ id: number; tool: Tool; pts: Pt[]; box: { x0: number; y0: number; x1: number; y1: number }; began: number } | null>(null);
  const fingers = useRef(new Map<number, { x: number; y: number }>());

  const abandon = () => {
    if (!stroke.current) return;
    stroke.current = null;
    over().clearRect(0, 0, size.w, size.h);
    const c = g();
    c.clearRect(0, 0, size.w, size.h);
    c.drawImage(base.current!, 0, 0);
  };
  const pressure = (e: PointerEvent | React.PointerEvent) => (e.pointerType === 'pen' && e.pressure > 0 ? 0.35 + e.pressure * 1.3 : 1);

  const extend = (p: Pt) => {
    const s = stroke.current!;
    s.pts.push(p);
    const n = s.pts.length, w = widthOf(s.tool);
    const reach = w * 0.9 + 3;
    s.box = { x0: Math.min(s.box.x0, p.x - reach), y0: Math.min(s.box.y0, p.y - reach), x1: Math.max(s.box.x1, p.x + reach), y1: Math.max(s.box.y1, p.y + reach) };
    const c = s.tool === 'eraser' ? g() : over();
    c.save();
    c.lineCap = 'round'; c.lineJoin = 'round';
    c.strokeStyle = c.fillStyle = s.tool === 'eraser' ? '#ffffff' : color;
    if (s.tool === 'eraser' && clear) c.globalCompositeOperation = 'destination-out';
    c.lineWidth = w * p.p;
    c.beginPath();
    if (n === 1) { c.arc(p.x, p.y, (w * p.p) / 2, 0, Math.PI * 2); c.fill(); }
    else {
      // Curves through the midpoints turn separate samples into one smooth line.
      const a = s.pts[Math.max(0, n - 3)], b = s.pts[n - 2];
      c.moveTo((a.x + b.x) / 2, (a.y + b.y) / 2);
      c.quadraticCurveTo(b.x, b.y, (b.x + p.x) / 2, (b.y + p.y) / 2);
      c.stroke();
    }
    c.restore();
  };
  const shape = (q: { x: number; y: number }, square: boolean) => {
    const s = stroke.current!, p = s.pts[0], c = over(), w = brush;
    let dx = q.x - p.x, dy = q.y - p.y;
    if (square) {
      if (s.tool === 'line' || s.tool === 'arrow') { const len = Math.hypot(dx, dy), a = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12); dx = Math.cos(a) * len; dy = Math.sin(a) * len; }
      else { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx || 1) * m; dy = Math.sign(dy || 1) * m; }
    }
    c.clearRect(0, 0, size.w, size.h);
    c.lineCap = 'round'; c.lineJoin = 'round'; c.lineWidth = w; c.strokeStyle = c.fillStyle = color;
    c.beginPath();
    if (s.tool === 'line' || s.tool === 'arrow') {
      c.moveTo(p.x, p.y); c.lineTo(p.x + dx, p.y + dy);
      if (s.tool === 'arrow') { const a = Math.atan2(dy, dx), h = Math.min(Math.hypot(dx, dy) * 0.5, 10 + w * 3); for (const d of [-1, 1]) { c.moveTo(p.x + dx, p.y + dy); c.lineTo(p.x + dx - h * Math.cos(a + d * 0.5), p.y + dy - h * Math.sin(a + d * 0.5)); } }
      c.stroke();
    } else {
      if (s.tool === 'rect') c.rect(p.x, p.y, dx, dy);
      else c.ellipse(p.x + dx / 2, p.y + dy / 2, Math.abs(dx) / 2, Math.abs(dy) / 2, 0, 0, Math.PI * 2);
      if (filled) c.fill();
      c.stroke();
    }
    const reach = w * 4 + 14;
    s.box = { x0: Math.min(p.x, p.x + dx) - reach, y0: Math.min(p.y, p.y + dy) - reach, x1: Math.max(p.x, p.x + dx) + reach, y1: Math.max(p.y, p.y + dy) + reach };
    if (!dx && !dy) s.box = { x0: 0, y0: 0, x1: 0, y1: 0 };
  };
  const finish = () => {
    const s = stroke.current;
    if (!s) return;
    if (FREEHAND.has(s.tool) && s.pts.length > 1) { const l = s.pts[s.pts.length - 1]; extend({ ...l }); }
    stroke.current = null;
    if (s.tool !== 'eraser') {
      const c = g();
      c.globalAlpha = alphaOf(s.tool);
      c.globalCompositeOperation = s.tool === 'marker' ? 'multiply' : 'source-over';
      c.drawImage(overlay.current!, 0, 0);
      c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
      over().clearRect(0, 0, size.w, size.h);
    }
    commit({ x: s.box.x0, y: s.box.y0, w: s.box.x1 - s.box.x0, h: s.box.y1 - s.box.y0 });
  };

  const down = async (e: React.PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    ref.current?.focus({ preventScroll: true });
    if (e.pointerType === 'touch') {
      fingers.current.set(e.pointerId, at(e));
      el.setPointerCapture(e.pointerId);
      // A second finger means "move the sheet", so what the first one started is taken back.
      if (fingers.current.size === 2) { if (stroke.current && Date.now() - stroke.current.began < 400) abandon(); else finish(); return; }
      if (fingers.current.size > 2) return;
    }
    if (stroke.current) return;
    if (e.button === 1 || (e.button === 0 && (space.current || tool === 'hand'))) {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      fingers.current.set(e.pointerId, at(e));
      setPanning(true);
      return;
    }
    if (e.button !== 0) return;
    const p = pos(e);
    const inside = p.x >= 0 && p.y >= 0 && p.x < size.w && p.y < size.h;
    if (tool === 'picker') {
      if (!inside) return;
      const [r, gr, b, a] = g().getImageData(p.x, p.y, 1, 1).data;
      if (a > 0) setColor('#' + [r, gr, b].map((v) => v.toString(16).padStart(2, '0')).join(''));
      setTool('pen');
      return;
    }
    if (tool === 'fill') {
      if (!inside) return;
      const img = g().getImageData(0, 0, size.w, size.h);
      const box = floodFill(img.data, size.w, size.h, p.x, p.y, rgba(color));
      if (box) { g().putImageData(img, 0, 0, box.x, box.y, box.w, box.h); commit(box); }
      return;
    }
    if (tool === 'text') {
      if (!inside) return;
      const text = await dialog.prompt({ title: 'Add text', placeholder: 'Type something', confirmLabel: 'Place', message: 'The brush size sets the size of the letters.' });
      if (!text?.trim()) return;
      const c = g(), px = 10 + brush * 5;
      c.save();
      c.globalAlpha = opacity / 100; c.fillStyle = color; c.font = `600 ${px}px "Inter Variable", system-ui, sans-serif`; c.textBaseline = 'middle';
      c.fillText(text, p.x, p.y);
      const w = c.measureText(text).width;
      c.restore();
      commit({ x: p.x - px / 2, y: p.y - px, w: w + px, h: px * 2 });
      return;
    }
    el.setPointerCapture(e.pointerId);
    stroke.current = { id: e.pointerId, tool, pts: [], began: Date.now(), box: { x0: p.x, y0: p.y, x1: p.x, y1: p.y } };
    if (FREEHAND.has(tool)) extend({ ...p, p: pressure(e) });
    else stroke.current.pts.push({ ...p, p: 1 });
  };
  const move = (e: React.PointerEvent) => {
    const c = cursor.current;
    if (c && stage.current) { const r = rectOf(stage.current), p = at(e); c.style.transform = `translate(${p.x - r.left}px, ${p.y - r.top}px) translate(-50%, -50%)`; c.style.opacity = e.pointerType === 'touch' ? '0' : '1'; }
    const old = fingers.current.get(e.pointerId);
    if (old && (panning || fingers.current.size >= 2)) {
      const p = at(e), other = [...fingers.current].find(([id]) => id !== e.pointerId)?.[1];
      fingers.current.set(e.pointerId, p);
      if (other) {
        const mid = { x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 };
        pan((p.x - old.x) / 2, (p.y - old.y) / 2);
        zoomAt(Math.hypot(p.x - other.x, p.y - other.y) / Math.max(1, Math.hypot(old.x - other.x, old.y - other.y)), mid);
      } else pan(p.x - old.x, p.y - old.y);
      return;
    }
    const s = stroke.current;
    if (!s || s.id !== e.pointerId) return;
    if (!FREEHAND.has(s.tool)) { shape(pos(e), e.shiftKey); return; }
    // Fast strokes report several positions at once; using them all keeps curves round.
    const all = e.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const ev of all.length ? all : [e.nativeEvent]) {
      const p = pos(ev), l = s.pts[s.pts.length - 1];
      if (Math.hypot(p.x - l.x, p.y - l.y) * view.z >= 0.8) extend({ ...p, p: l.p * 0.6 + pressure(ev) * 0.4 });
    }
  };
  const up = (e: React.PointerEvent) => {
    fingers.current.delete(e.pointerId);
    if (panning && !fingers.current.size) setPanning(false);
    if (stroke.current?.id === e.pointerId) { if (e.type === 'pointercancel') abandon(); else finish(); }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input:not([type=range]):not([type=color])')) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (mod) {
      if (k === 'z') { if (e.shiftKey) doRedo(); else doUndo(); }
      else if (k === 'y') doRedo();
      else if (k === 's') void save(e.shiftKey);
      else if (k === 'c') void copy();
      else if (k === '0') setView(fitted());
      else if (k === '1') zoomAt(1 / view.z);
      else return;
    } else if (e.altKey) return;
    else if (k === 'escape' && stroke.current) abandon();
    else if (k === ' ') { if ((e.target as HTMLElement).closest('button')) return; space.current = true; }
    else if (k === '[') setBrush((s) => Math.max(1, s - (s > 20 ? 4 : 1)));
    else if (k === ']') setBrush((s) => Math.min(80, s + (s >= 20 ? 4 : 1)));
    else if (k === '+' || k === '=') zoomAt(1.25);
    else if (k === '-') zoomAt(0.8);
    else { const t = TOOLS.find((x) => x[3] === k); if (!t) return; setTool(t[0]); }
    e.preventDefault(); e.stopPropagation();
  };

  const ring = tool === 'hand' || tool === 'picker' || tool === 'text' || tool === 'fill' ? 0 : widthOf(tool) * view.z;
  const swatch = (c: string) => <button key={c} aria-label={`Color ${c}`} aria-pressed={color === c} onClick={() => { setColor(c); if (tool === 'eraser' || tool === 'picker' || tool === 'hand') setTool('pen'); }} className={cx('w-7 h-7 shrink-0 rounded-lg border border-line-strong transition-transform hover:scale-110', color === c && 'ring-2 ring-accent scale-110')} style={{ background: c }} />;
  const toolButtons = TOOLS.map(([t, I, l, key]) => <IconButton key={t} icon={I} label={`${l} (${key.toUpperCase()})`} active={tool === t} className="shrink-0" onClick={() => setTool(t)} />);
  const picker = (
    <label className="w-9 h-9 shrink-0 rounded-xl border-2 border-line-strong cursor-pointer relative overflow-hidden shadow-inner focus-within:ring-2 focus-within:ring-accent" style={{ background: color }} title="Any color">
      <input type="color" aria-label="Any color" value={color} onChange={(e) => setColor(e.target.value)} className="opacity-0 absolute inset-0 w-full h-full cursor-pointer" />
    </label>
  );
  const settings = (
    <>
      <span className="text-[11.5px] text-muted shrink-0">Size</span><div className="w-24 min-w-14 flex-1 max-w-28"><Slider label="Brush size" value={brush} min={1} max={80} onChange={setBrush} /></div>
      <span className="text-[11.5px] text-muted ml-1 shrink-0">Opacity</span><div className="w-20 min-w-14 flex-1 max-w-24"><Slider label="Opacity" value={opacity} min={5} max={100} onChange={setOpacity} /></div>
    </>
  );
  const divider = <div className="w-px h-6 bg-line mx-1 shrink-0" />;

  return (
    <div ref={ref} className="h-full flex flex-col outline-none" tabIndex={-1} onKeyDown={onKey} onKeyUp={(e) => { if (e.key === ' ') space.current = false; }} onBlur={() => { space.current = false; }}
      onPaste={(e) => { const f = [...e.clipboardData.files].find((x) => x.type.startsWith('image/')); if (f) { e.preventDefault(); void pasteOrDrop(f); } }}>
      <div className="h-12 shrink-0 flex items-center gap-0.5 px-2 border-b border-line">
        <IconButton icon={FilePlus} label="New drawing" onClick={(e) => openMenuAt(e.currentTarget, [...SIZES.map(([l, w, h]) => ({ label: `${l} · ${w} × ${h}`, onClick: () => void fresh(w, h) })), { separator: true }, { label: 'Transparent · 1600 × 1000', onClick: () => void fresh(1600, 1000, true) }])} />
        <IconButton icon={FolderOpen} label="Open" onClick={async () => { const p = await dialog.open({ startDir: `${HOME}/Pictures`, extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif', 'bmp', 'avif'] }); if (p) await open(p); }} />
        <IconButton icon={Save} label="Save (Ctrl S)" onClick={() => void save()} />
        {divider}
        <IconButton icon={Undo2} label="Undo (Ctrl Z)" disabled={!steps.undo} onClick={doUndo} />
        <IconButton icon={Redo2} label="Redo (Ctrl Y)" disabled={!steps.redo} onClick={doRedo} />
        {!slim && <>{divider}<div className="flex gap-0.5 min-w-0 overflow-x-auto [scrollbar-width:none]">{toolButtons}</div></>}
        <div className="flex-1" />
        {width >= 900 && settings}
        <IconButton icon={MoreHorizontal} label="More" onClick={(e) => openMenuAt(e.currentTarget, [
          { label: 'Fill shapes', icon: filled ? Check : undefined, checked: filled, onClick: () => setFilled(!filled) },
          { separator: true },
          { label: 'Copy picture', icon: Copy, onClick: () => void copy() },
          { label: 'Save as…', icon: Save, onClick: () => void save(true) },
          { separator: true },
          { label: 'Clear the sheet', icon: Trash2, danger: true, onClick: wipe },
        ], 'right')} />
      </div>
      <div className="flex-1 flex min-h-0">
        {!slim && <div className="w-14 shrink-0 border-r border-line flex flex-col items-center gap-1.5 py-3 overflow-y-auto">{picker}<div className="h-px w-8 bg-line my-1 shrink-0" />{PALETTE.map(swatch)}</div>}
        <div ref={stage} className="flex-1 min-w-0 relative overflow-hidden touch-none select-none bg-hover/60" style={{ cursor: panning ? 'grabbing' : tool === 'hand' ? 'grab' : tool === 'picker' || tool === 'fill' ? 'crosshair' : tool === 'text' ? 'text' : ring > 6 ? 'none' : 'crosshair' }}
          onPointerDown={(e) => void down(e)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => { if (cursor.current) cursor.current.style.opacity = '0'; }}
          onContextMenu={(e) => e.preventDefault()}
          onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }} onDrop={(e) => { const f = e.dataTransfer.files[0]; if (f) { e.preventDefault(); e.stopPropagation(); void pasteOrDrop(f); } }}>
          <div className="absolute left-1/2 top-1/2 shadow-2xl" style={{ width: size.w * view.z, height: size.h * view.z, transform: `translate(calc(-50% + ${view.x}px), calc(-50% + ${view.y}px))`, background: clear ? 'repeating-conic-gradient(#d4d7de 0 25%, #fff 0 50%) 0 0 / 18px 18px' : '#fff', imageRendering: view.z * display().scale > 3 ? 'pixelated' : undefined }}>
            <canvas ref={main} aria-label="Drawing" className="absolute inset-0 w-full h-full" />
            <canvas ref={overlay} className="absolute inset-0 w-full h-full pointer-events-none" style={{ opacity: alphaOf(tool), mixBlendMode: tool === 'marker' ? 'multiply' : undefined }} />
          </div>
          {ring > 6 && <div ref={cursor} className="absolute left-0 top-0 rounded-full border border-black/70 outline outline-white/80 pointer-events-none opacity-0" style={{ width: ring, height: ring }} />}
        </div>
      </div>
      {slim && (
        <div className="shrink-0 border-t border-line">
          <div className="flex gap-0.5 px-2 pt-1.5 overflow-x-auto [scrollbar-width:none]">{toolButtons}</div>
          <div className="flex items-center gap-1.5 px-2 py-1.5 overflow-x-auto [scrollbar-width:none]">{picker}{PALETTE.map(swatch)}</div>
        </div>
      )}
      {width > 0 && width < 900 && <div className="h-9 shrink-0 border-t border-line flex items-center gap-2 px-3">{settings}</div>}
      <div className="h-7 shrink-0 border-t border-line flex items-center gap-3 pl-3 pr-1 text-[11px] text-muted whitespace-nowrap">
        <span className="tabular-nums">{size.w} × {size.h}</span><span className="truncate flex-1">{TOOLS.find((t) => t[0] === tool)![2]}{ring ? ` · ${brush}px` : ''}</span>
        <IconButton icon={ZoomOut} size={13} className="w-6 h-6" label="Zoom out" onClick={() => zoomAt(0.8)} />
        <button onClick={() => zoomAt(1 / view.z)} title="Actual size" className="tabular-nums w-10 text-center hover:text-fg">{Math.round(view.z * 100)}%</button>
        <IconButton icon={ZoomIn} size={13} className="w-6 h-6" label="Zoom in" onClick={() => zoomAt(1.25)} />
        <IconButton icon={Maximize} size={12} className="w-6 h-6" label="Fit to window" active={view.fit} onClick={() => setView(fitted())} />
      </div>
    </div>
  );
}
