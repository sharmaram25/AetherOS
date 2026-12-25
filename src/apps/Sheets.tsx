import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Save, FolderOpen, FilePlus, Bold, Italic, AlignLeft, AlignCenter, AlignRight, Sigma, Undo2, Redo2, PaintBucket, Percent, DollarSign, Hash,
  MoreHorizontal, ArrowDownAZ, ArrowUpAZ, Plus, Trash2, Scissors, Copy, ClipboardPaste, Search, X, ChevronUp, ChevronDown, Download, SaveAll, Eraser, MoveHorizontal,
} from 'lucide-react';
import type { AppProps } from '../kernel/registry';
import { vfs } from '../kernel/vfs';
import { wm, useWindows } from '../kernel/windows';
import { dialog } from '../kernel/dialog';
import { toast } from '../kernel/notify';
import { downloadBlob } from '../kernel/launcher';
import { useUnsaved } from '../kernel/unsaved';
import { HOME, basename, dirname, extname, prettyPath, stem } from '../lib/path';
import { at, display, rectOf, useDisplay } from '../lib/display';
import { track } from '../lib/gesture';
import {
  CellError, MAX_COLS, MAX_ROWS, cellKey as key, colName, compute, continueSeries, formatTable, localCurrency, mapRefs, parseKey, parseTable, plain, shiftCells, shiftFormula, shiftRefs,
  show, sniff, toRows, toText, usedSize, FUNCTION_NAMES, type Cells, type Format, type TableText,
} from '../lib/sheet';
import { useWidth } from '../ui/split';
import { IconButton, cx, openMenu, openMenuAt, type MenuItem } from '../ui';

interface Style { b?: boolean; i?: boolean; align?: 'left' | 'center' | 'right'; fmt?: Format; dp?: number; bg?: string }
interface Sheet { cells: Cells; styles: Record<string, Style>; widths: Record<number, number> }
interface Pos { r: number; c: number }
interface Area { r0: number; r1: number; c0: number; c1: number }

const BLANK: Sheet = { cells: {}, styles: {}, widths: {} };
const CSV: TableText = { delimiter: ',', newline: '\n', bom: false };
const COL_W = 104, HEAD_W = 46, HEAD_H = 26;
const FILLS = [['None', ''], ['Yellow', '#eab308'], ['Green', '#22c55e'], ['Blue', '#3b82f6'], ['Purple', '#a855f7'], ['Pink', '#ec4899'], ['Red', '#ef4444'], ['Gray', '#94a3b8']];
const areaOf = (a: Pos, b: Pos): Area => ({ r0: Math.min(a.r, b.r), r1: Math.max(a.r, b.r), c0: Math.min(a.c, b.c), c1: Math.max(a.c, b.c) });
const areaName = (a: Area) => (a.r0 === a.r1 && a.c0 === a.c1 ? key(a.r0, a.c0) : `${key(a.r0, a.c0)}:${key(a.r1, a.c1)}`);
const clampN = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/** Files can come from anywhere; keep only what a sheet can hold. */
function readSheet(text: string): Sheet {
  const j = JSON.parse(text) as Partial<Sheet> | null;
  if (!j || typeof j !== 'object' || typeof j.cells !== 'object') throw new Error('This isn’t a spreadsheet file.');
  const cells: Cells = {}, styles: Sheet['styles'] = {}, widths: Sheet['widths'] = {};
  for (const [k, v] of Object.entries(j.cells ?? {})) if (parseKey(k) && (typeof v === 'string' || typeof v === 'number') && v !== '') cells[k.toUpperCase()] = String(v);
  for (const [k, v] of Object.entries(j.styles ?? {})) if (parseKey(k) && v && typeof v === 'object') styles[k.toUpperCase()] = { ...v, bg: typeof v.bg === 'string' && /^#[0-9a-f]{6}$/i.test(v.bg) ? v.bg : undefined };
  for (const [k, v] of Object.entries(j.widths ?? {})) if (Number(k) >= 0 && Number(v) > 0) widths[Number(k)] = clampN(Number(v), 32, 800);
  return { cells, styles, widths };
}

/** What was last copied here, so pasting inside Sheets keeps formulas and formatting. */
let clip: { text: string; area: Area; cells: Cells; styles: Sheet['styles']; cut: string | null } | null = null;

export default function Sheets({ win }: AppProps) {
  const [sheet, setSheet] = useState<Sheet>(BLANK);
  const [sel, setSel] = useState<Pos>({ r: 0, c: 0 });
  const [anchor, setAnchor] = useState<Pos>({ r: 0, c: 0 });
  const [edit, setEditState] = useState<string | null>(null);
  const [inBar, setInBar] = useState(false);
  const [path, setPath] = useState<string | null>(null);
  const [table, setTable] = useState<TableText>(CSV);
  const [suggested, setSuggested] = useState('Spreadsheet.sheet');
  const [dirty, setDirty] = useState(false);
  const [past, setPast] = useState<Sheet[]>([]);
  const [future, setFuture] = useState<Sheet[]>([]);
  const [fillTo, setFillTo] = useState<Area | null>(null);
  const [find, setFind] = useState<string | null>(null);
  const [scroll, setScroll] = useState({ x: 0, y: 0, w: 800, h: 500 });
  const [root, width] = useWidth<HTMLDivElement>();
  const grid = useRef<HTMLDivElement>(null), layer = useRef<HTMLDivElement>(null), cellInput = useRef<HTMLInputElement>(null), bar = useRef<HTMLInputElement>(null);
  const isActive = useWindows((s) => s.activeId === win.id);
  const touch = useDisplay((s) => s.touch);
  const ROW = touch ? 34 : 26;
  const money = useMemo(() => localCurrency(), []);
  const calc = useMemo(() => compute(sheet.cells), [sheet.cells]);
  const used = useMemo(() => usedSize(sheet.cells), [sheet.cells]);
  const k = key(sel.r, sel.c), area = areaOf(anchor, sel);
  const multi = area.r0 !== area.r1 || area.c0 !== area.c1;
  const rows = clampN(Math.max(used.rows + 40, sel.r + 40, 100), 1, MAX_ROWS), cols = clampN(Math.max(used.cols + 6, sel.c + 4, 26), 1, MAX_COLS);
  const xs = useMemo(() => { const x = [0]; for (let c = 0; c < cols; c++) x.push(x[c] + (sheet.widths[c] ?? COL_W)); return x; }, [sheet.widths, cols]);

  // The typed text also lives in a ref, so finishing an edit twice (Enter, then blur) does nothing the second time.
  const editRef = useRef<string | null>(null), caretMode = useRef(false), pointed = useRef<{ start: number; end: number } | null>(null);
  const setEdit = (v: string | null) => { editRef.current = v; setEditState(v); if (v === null) pointed.current = null; };
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  const live = useRef({ sheet, sel, area }); live.current = { sheet, sel, area };

  useEffect(() => { wm.setTitle(win.id, `${path ? basename(path) : 'Untitled'}${dirty ? ' •' : ''} — Sheets`); }, [path, dirty, win.id]);
  useEffect(() => { if (win.data?.path) void open(win.data.path); }, [win.data?._n]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---- Changes and undo ---- */
  const change = useCallback((fn: (s: Sheet) => Sheet) => {
    const old = live.current.sheet, next = fn(old);
    if (next === old) return;
    live.current.sheet = next; dirtyRef.current = true;
    setPast((p) => [...p.slice(-199), old]); setFuture([]); setSheet(next); setDirty(true);
  }, []);
  const undo = () => { const p = past[past.length - 1]; if (!p) return; setFuture((f) => [...f, sheet]); setPast(past.slice(0, -1)); live.current.sheet = p; setSheet(p); setDirty(true); };
  const redo = () => { const n = future[future.length - 1]; if (!n) return; setPast((p) => [...p, sheet]); setFuture(future.slice(0, -1)); live.current.sheet = n; setSheet(n); setDirty(true); };
  const setCell = (ck: string, v: string) => change((s) => {
    if ((s.cells[ck] ?? '') === v) return s;
    const cells = { ...s.cells };
    if (v === '') delete cells[ck]; else cells[ck] = v;
    return { ...s, cells };
  });
  const styleArea = (p: Partial<Style>, a = area) => change((s) => {
    const styles = { ...s.styles };
    // A whole column can be thousands of cells; style as far as there is something to see.
    const r1 = a.r1 >= rows - 1 ? Math.max(used.rows + 40, 100) : a.r1;
    for (let r = a.r0; r <= r1; r++) for (let c = a.c0; c <= Math.min(a.c1, cols - 1); c++) {
      const st: Style = { ...styles[key(r, c)], ...p };
      for (const x in st) if (!st[x as keyof Style] && st[x as keyof Style] !== 0) delete st[x as keyof Style];
      if (Object.keys(st).length) styles[key(r, c)] = st; else delete styles[key(r, c)];
    }
    return { ...s, styles };
  });
  const each = (a: Area, fn: (k: string, r: number, c: number) => void) => { for (let r = a.r0; r <= Math.min(a.r1, Math.max(used.rows - 1, a.r0)); r++) for (let c = a.c0; c <= Math.min(a.c1, Math.max(used.cols - 1, a.c0)); c++) fn(key(r, c), r, c); };
  const clear = (a = area) => change((s) => { const cells = { ...s.cells }; let any = false; each(a, (ck) => { if (ck in cells) { delete cells[ck]; any = true; } }); return any ? { ...s, cells } : s; });

  /* ---- Files ---- */
  const reset = (s: Sheet) => { live.current.sheet = s; setSheet(s); setPast([]); setFuture([]); setDirty(false); setEdit(null); setSel({ r: 0, c: 0 }); setAnchor({ r: 0, c: 0 }); grid.current?.scrollTo(0, 0); };
  const okToReplace = async () => {
    finish();
    if (!dirtyRef.current) return true;
    const a = await dialog.unsaved(path ? basename(path) : 'Untitled spreadsheet');
    return a === 'discard' || (a === 'save' && await save());
  };
  async function open(p: string) {
    if (!(await okToReplace())) return;
    try {
      const text = await vfs.readText(p);
      if (extname(p) === 'sheet') { reset(readSheet(text)); setTable(CSV); setPath(p); } else {
        const t = sniff(text), data = parseTable(text, extname(p) === 'tsv' ? '\t' : t.delimiter), cells: Cells = {};
        const over = data.length > MAX_ROWS || data.some((r) => r.length > MAX_COLS);
        data.slice(0, MAX_ROWS).forEach((row, r) => row.slice(0, MAX_COLS).forEach((v, c) => { if (v !== '') cells[key(r, c)] = v; }));
        reset({ cells, styles: {}, widths: fit(cells, null, {}) });
        setTable({ ...t, delimiter: extname(p) === 'tsv' ? '\t' : t.delimiter });
        // Saving over the original would throw away what didn't fit, so it becomes a copy.
        setPath(over ? null : p);
        if (over) { setSuggested(`${stem(p)} (part).csv`); void dialog.alert({ title: `${basename(p)} is too large to open in full`, message: `Sheets holds up to ${MAX_ROWS.toLocaleString()} rows and ${MAX_COLS} columns. The first part is open as a copy; your file has not been changed.` }); }
      }
      wm.setData(win.id, { path: p });
    } catch (e) { toast(`Could not open ${basename(p)}`, 'error', e instanceof SyntaxError ? 'The file is damaged.' : (e as Error).message); }
  }
  const write = async (target: string) => {
    const s = live.current.sheet, ext = extname(target);
    await vfs.writeText(target, ext === 'sheet' ? JSON.stringify(s) : formatTable(toRows(s.cells, (ck) => s.cells[ck] ?? ''), ext === 'tsv' ? { ...table, delimiter: '\t' } : table));
    if (live.current.sheet === s) setDirty(false);
    setPath(target);
  };
  async function save(as = false): Promise<boolean> {
    finish();
    let target = path && !as ? path : await dialog.save({ defaultName: path ? basename(path) : suggested, startDir: path ? dirname(path) : `${HOME}/Documents`, extensions: ['sheet', 'csv', 'tsv'] });
    if (!target) return false;
    // CSV can't hold formatting. Say so once, at the moment it matters.
    if (extname(target) !== 'sheet' && Object.keys(live.current.sheet.styles).length) {
      const a = await dialog.choice({ title: 'Keep the formatting?', message: `${extname(target).toUpperCase()} files hold only text and formulas. A Sheets file also keeps bold, colors and number formats.`, choices: [{ id: 'csv', label: `Save as ${extname(target).toUpperCase()}`, variant: 'secondary' }, { id: 'sheet', label: 'Save as Sheets file', variant: 'primary' }] });
      if (!a) return false;
      if (a === 'sheet') target = vfs.uniquePath(dirname(target), `${stem(target)}.sheet`);
    }
    try { await write(target); wm.setData(win.id, { path: target }); toast(`Saved ${basename(target)}`, 'success'); return true; } catch (e) { toast('Could not save the spreadsheet', 'error', (e as Error).message); return false; }
  }
  useUnsaved(win, {
    dirty: dirty || (edit !== null && edit !== (sheet.cells[k] ?? '')), name: path ? basename(path) : 'Untitled spreadsheet', save: () => save(),
    rescue: async () => { finish(); const styled = Object.keys(live.current.sheet.styles).length > 0; const t = path && (!styled || extname(path) === 'sheet') ? path : vfs.uniquePath(`${HOME}/Documents`, path ? `${stem(path)}.sheet` : 'Spreadsheet.sheet'); await write(t); wm.setData(win.id, { path: t }); return prettyPath(t); },
  });
  const fresh = async () => { if (await okToReplace()) { reset(BLANK); setPath(null); setTable(CSV); setSuggested('Spreadsheet.sheet'); wm.setData(win.id, {}); focusCell(); } };
  const exportCsv = () => {
    finish();
    const s = live.current.sheet, v = compute(s.cells);
    downloadBlob(new Blob([formatTable(toRows(s.cells, (ck) => (s.cells[ck]?.[0] === '=' ? toText(v.value(ck)) : s.cells[ck] ?? '')))], { type: 'text/csv' }), `${path ? stem(path) : 'Spreadsheet'}.csv`);
  };

  /* ---- Column widths ---- */
  function fit(cells: Cells, only: number[] | null, styles = live.current.sheet.styles): Record<number, number> {
    const v = compute(cells), long: Record<number, number> = {};
    for (const ck in cells) { const p = parseKey(ck)!; if (only && !only.includes(p.c)) continue; const st = styles[ck]; long[p.c] = Math.max(long[p.c] ?? 0, show(cells[ck], v.value(ck), st?.fmt, st?.dp, money).length); }
    const out: Record<number, number> = {};
    for (const c in long) { const w = clampN(Math.round(long[c] * 7.3 + 18), 56, 320); if (only || w > COL_W) out[c] = w; }
    return out;
  }

  /* ---- Moving about ---- */
  const go = (p: Pos, extend = false) => {
    const to = { r: clampN(p.r, 0, MAX_ROWS - 1), c: clampN(p.c, 0, MAX_COLS - 1) };
    live.current.sel = to;
    setSel(to); if (!extend) setAnchor(to);
  };
  /** The edge of the current block of filled cells, as Ctrl+Arrow does everywhere else. */
  const edge = (from: Pos, dr: number, dc: number): Pos => {
    const has = (p: Pos) => !!sheet.cells[key(p.r, p.c)], ok = (p: Pos) => p.r >= 0 && p.c >= 0 && p.r < Math.max(used.rows, 1) && p.c < Math.max(used.cols, 1);
    let p = from, n = { r: p.r + dr, c: p.c + dc };
    if (!ok(n)) return dr > 0 || dc > 0 ? from : { r: Math.max(0, n.r), c: Math.max(0, n.c) };
    if (has(p) && has(n)) { while (ok(n) && has(n)) { p = n; n = { r: p.r + dr, c: p.c + dc }; } return p; }
    while (ok(n)) { p = n; if (has(p)) return p; n = { r: p.r + dr, c: p.c + dc }; }
    return p;
  };
  const focusCell = () => cellInput.current?.focus({ preventScroll: true });
  useEffect(() => { if (isActive && !display().touch && !root.current?.contains(document.activeElement)) focusCell(); }, [isActive]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const g = grid.current!, read = () => setScroll({ x: g.scrollLeft, y: g.scrollTop, w: g.clientWidth, h: g.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(g);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    const g = grid.current!, x = xs[sel.c] ?? 0, x2 = xs[sel.c + 1] ?? x, y = sel.r * ROW;
    if (x < g.scrollLeft) g.scrollLeft = x; else if (x2 + HEAD_W > g.scrollLeft + g.clientWidth) g.scrollLeft = Math.min(x, x2 + HEAD_W - g.clientWidth);
    if (y < g.scrollTop) g.scrollTop = y; else if (y + ROW + HEAD_H > g.scrollTop + g.clientHeight) g.scrollTop = y + ROW + HEAD_H - g.clientHeight;
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---- Editing ---- */
  function finish(): void {
    const v = editRef.current;
    if (v === null) return;
    setEdit(null); setInBar(false);
    // Forgive a forgotten closing bracket.
    const open1 = v[0] === '=' ? (v.replace(/"[^"]*"/g, '').match(/\(/g)?.length ?? 0) - (v.replace(/"[^"]*"/g, '').match(/\)/g)?.length ?? 0) : 0;
    const s = live.current.sel;
    setCell(key(s.r, s.c), open1 > 0 ? v + ')'.repeat(open1) : v[0] === '=' ? mapRefs(v, (p) => p) : v);
  }
  const begin = (v: string, fromBar = false, caret = true) => { caretMode.current = caret; setAnchor(sel); setInBar(fromBar); setEdit(v); if (!fromBar) focusCell(); };
  const commit = (dr: number, dc: number) => { finish(); if (multi && !dr && !dc) return; go({ r: sel.r + dr, c: sel.c + dc }); if (!display().touch || dr || dc) focusCell(); };
  const cancel = () => { setEdit(null); setInBar(false); focusCell(); };

  /** While writing a formula, clicking a cell adds its address, and dragging makes it a range. */
  const point = (e: React.PointerEvent, p: Pos): boolean => {
    const v = editRef.current, el = inBar ? bar.current : cellInput.current;
    if (v === null || v[0] !== '=' || !el) return false;
    const was = pointed.current, caret = el.selectionStart ?? v.length;
    if (!(was && caret === was.end) && !/[=(,;+\-*/^&<>:]\s*$/.test(v.slice(0, caret))) return false;
    e.preventDefault();
    const start = was && caret === was.end ? was.start : caret, head = v.slice(0, start), tail = v.slice(was && caret === was.end ? was.end : caret);
    const put = (a: Area) => {
      const name = areaName(a);
      setEdit(head + name + tail);
      pointed.current = { start, end: start + name.length };
      requestAnimationFrame(() => { el.focus({ preventScroll: true }); el.setSelectionRange(start + name.length, start + name.length); });
    };
    put(areaOf(p, p));
    track(e, { move: (ev) => put(areaOf(p, cellAt(ev))), end: () => {} });
    return true;
  };

  /* ---- Pointer ---- */
  const cellAt = (e: { clientX: number; clientY: number }): Pos => {
    const b = rectOf(layer.current!), p = at(e), x = p.x - b.left, y = p.y - b.top;
    let lo = 0, hi = xs.length - 2;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (xs[m] <= x) lo = m; else hi = m - 1; }
    return { r: clampN(Math.floor(y / ROW), 0, rows - 1), c: lo };
  };
  /** Follow a drag, scrolling when it reaches the edge of the view. */
  const sweep = (e: React.PointerEvent, move: (p: Pos) => void, end: (cancelled: boolean) => void = () => {}) => {
    let last = { clientX: e.clientX, clientY: e.clientY };
    const timer = setInterval(() => {
      const g = grid.current;
      if (!g) return;
      const b = rectOf(g), p = at(last), dx = p.x > b.right - 16 ? 1 : p.x < b.left + HEAD_W ? -1 : 0, dy = p.y > b.bottom - 16 ? 1 : p.y < b.top + HEAD_H ? -1 : 0;
      if (dx || dy) { g.scrollLeft += dx * 18; g.scrollTop += dy * 14; move(cellAt(last)); }
    }, 30);
    track(e, { move: (ev) => { last = { clientX: ev.clientX, clientY: ev.clientY }; move(cellAt(ev)); }, end: ({ cancelled }) => { clearInterval(timer); end(cancelled); } });
  };
  const onDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('[data-handle],input')) return;
    const p = cellAt(e);
    if (point(e, p)) return;
    if (e.pointerType === 'touch') return; // a finger scrolls; taps arrive as clicks
    e.preventDefault();
    finish();
    if (e.button !== 0) { if (!(p.r >= area.r0 && p.r <= area.r1 && p.c >= area.c0 && p.c <= area.c1)) go(p); focusCell(); return; }
    go(p, e.shiftKey); focusCell();
    sweep(e, (q) => go(q, true));
  };
  const onTap = (e: React.MouseEvent) => {
    if ((e.nativeEvent as PointerEvent).pointerType !== 'touch' || (e.target as HTMLElement).closest('[data-handle],input') || pointed.current) return;
    const p = cellAt(e), same = p.r === sel.r && p.c === sel.c;
    if (same && !multi && edit === null) { begin(sheet.cells[k] ?? ''); return; }
    finish(); go(p);
    (document.activeElement as HTMLElement | null)?.blur();
  };
  const pickCols = (e: React.PointerEvent, c: number) => {
    if (e.button !== 0) { if (!(area.r0 === 0 && area.r1 >= rows - 1 && c >= area.c0 && c <= area.c1)) wholeCols(c, c); return; }
    e.preventDefault(); finish(); const from = e.shiftKey ? anchor.c : c; wholeCols(from, c); focusCell();
    if (e.pointerType !== 'touch') sweep(e, (p) => wholeCols(from, p.c));
  };
  const pickRows = (e: React.PointerEvent, r: number) => {
    if (e.button !== 0) { if (!(area.c0 === 0 && area.c1 >= cols - 1 && r >= area.r0 && r <= area.r1)) wholeRows(r, r); return; }
    e.preventDefault(); finish(); const from = e.shiftKey ? anchor.r : r; wholeRows(from, r); focusCell();
    if (e.pointerType !== 'touch') sweep(e, (p) => wholeRows(from, p.r));
  };
  // The far corner is the anchor, so choosing a whole column doesn't scroll to its end.
  const wholeCols = (a: number, b: number) => { setAnchor({ r: rows - 1, c: a }); setSel({ r: 0, c: b }); };
  const wholeRows = (a: number, b: number) => { setAnchor({ r: a, c: cols - 1 }); setSel({ r: b, c: 0 }); };
  const resize = (e: React.PointerEvent, c: number) => {
    e.preventDefault(); e.stopPropagation();
    const x0 = at(e).x, w0 = sheet.widths[c] ?? COL_W, before = sheet;
    const group = area.r0 === 0 && area.r1 >= rows - 1 && c >= area.c0 && c <= area.c1 ? Array.from({ length: area.c1 - area.c0 + 1 }, (_, i) => area.c0 + i) : [c];
    let w = w0;
    const next = () => ({ ...before, widths: { ...before.widths, ...Object.fromEntries(group.map((i) => [i, w])) } });
    track(e, { move: (ev) => { w = clampN(Math.round(w0 + at(ev).x - x0), 32, 800); setSheet(next()); }, end: ({ cancelled }) => { setSheet(before); if (!cancelled && w !== w0) change(() => next()); } });
  };
  const autoFit = (cs: number[]) => change((s) => ({ ...s, widths: { ...s.widths, ...Object.fromEntries(cs.map((c) => [c, COL_W])), ...fit(s.cells, cs) } }));

  /* ---- Filling ---- */
  const fill = (from: Area, to: Area) => change((s) => {
    const cells = { ...s.cells }, styles = { ...s.styles };
    const down = to.r1 > from.r1 || to.r0 < from.r0, back = to.r0 < from.r0 || to.c0 < from.c0;
    const count = down ? (back ? from.r0 - to.r0 : to.r1 - from.r1) : back ? from.c0 - to.c0 : to.c1 - from.c1;
    const n = down ? from.r1 - from.r0 + 1 : from.c1 - from.c0 + 1;
    for (let o = down ? from.c0 : from.r0; o <= (down ? from.c1 : from.r1); o++) {
      const name = (i: number) => (down ? key(from.r0 + i, o) : key(o, from.c0 + i));
      const src = Array.from({ length: n }, (_, i) => cells[name(i)] ?? '');
      if (back) src.reverse();
      const sg = back ? -1 : 1;
      continueSeries(src, count, (raw, by) => shiftFormula(raw, down ? by * sg : 0, down ? 0 : by * sg)).forEach((v, i) => {
        const to1 = name(back ? -1 - i : n + i), st = s.styles[name(back ? n - 1 - (i % n) : i % n)];
        if (v === '') delete cells[to1]; else cells[to1] = v;
        if (st) styles[to1] = st; else delete styles[to1];
      });
    }
    return { ...s, cells, styles };
  });
  const onHandle = (e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation(); finish();
    const from = area;
    // With a finger, the handle stretches the selection; with a mouse, it fills.
    if (e.pointerType === 'touch') { setAnchor({ r: from.r0, c: from.c0 }); sweep(e, (p) => go({ r: Math.max(from.r0, p.r), c: Math.max(from.c0, p.c) }, true)); return; }
    let to: Area | null = null;
    sweep(e, (p) => {
      const dr = p.r > from.r1 ? p.r - from.r1 : p.r < from.r0 ? p.r - from.r0 : 0, dc = p.c > from.c1 ? p.c - from.c1 : p.c < from.c0 ? p.c - from.c0 : 0;
      to = !dr && !dc ? null : Math.abs(dr) >= Math.abs(dc) ? { ...from, r0: Math.min(from.r0, p.r), r1: Math.max(from.r1, p.r) } : { ...from, c0: Math.min(from.c0, p.c), c1: Math.max(from.c1, p.c) };
      setFillTo(to);
    }, (cancelled) => { setFillTo(null); if (to && !cancelled) { fill(from, to); setAnchor({ r: to.r0, c: to.c0 }); setSel({ r: to.r1, c: to.c1 }); } });
  };
  const fillDown = (right = false) => {
    const a = area;
    if (right ? a.c0 === a.c1 : a.r0 === a.r1) { if (right ? a.c0 : a.r0) change((s) => { const src = right ? key(a.r0, a.c0 - 1) : key(a.r0 - 1, a.c0), cells = { ...s.cells }; if (cells[src]) cells[k] = shiftFormula(cells[src], right ? 0 : 1, right ? 1 : 0); return { ...s, cells }; }); return; }
    change((s) => { const cells = { ...s.cells }; for (let r = a.r0; r <= Math.min(a.r1, rows - 1); r++) for (let c = a.c0; c <= a.c1; c++) { const src = right ? key(r, a.c0) : key(a.r0, c), raw = s.cells[src]; if (raw === undefined) delete cells[key(r, c)]; else cells[key(r, c)] = shiftFormula(raw, right ? 0 : r - a.r0, right ? c - a.c0 : 0); } return { ...s, cells }; });
  };

  /* ---- Clipboard ---- */
  const grab = (cut: boolean) => {
    const a = { ...area, r1: Math.min(area.r1, Math.max(area.r0, used.rows - 1)), c1: Math.min(area.c1, Math.max(area.c0, used.cols - 1)) };
    const cells: Cells = {}, styles: Sheet['styles'] = {};
    const out: string[][] = [];
    for (let r = a.r0; r <= a.r1; r++) { const row: string[] = []; for (let c = a.c0; c <= a.c1; c++) { const ck = key(r, c); if (sheet.cells[ck]) cells[ck] = sheet.cells[ck]; if (sheet.styles[ck]) styles[ck] = sheet.styles[ck]; row.push(shown(ck)); } out.push(row); }
    const text = formatTable(out, { delimiter: '\t', newline: '\n', bom: false }).replace(/\n$/, '');
    clip = { text, area: a, cells, styles, cut: cut ? win.id : null };
    return text;
  };
  const drop = (text: string) => {
    if (!text) return;
    text = text.replace(/\r\n/g, '\n');
    const own = clip && clip.text === text ? clip : null;
    const data = own ? null : parseTable(text.replace(/\n$/, ''), '\t');
    const h = own ? own.area.r1 - own.area.r0 + 1 : data!.length, w = own ? own.area.c1 - own.area.c0 + 1 : Math.max(...data!.map((r) => r.length));
    const moved = own?.cut === win.id;
    // One copied block fills a larger selection when it fits a whole number of times.
    const ah = area.r1 - area.r0 + 1, aw = area.c1 - area.c0 + 1, ny = !moved && ah % h === 0 && ah <= 5000 ? ah / h : 1, nx = !moved && aw % w === 0 && aw <= MAX_COLS ? aw / w : 1;
    const lost = area.r0 + h > MAX_ROWS || area.c0 + w > MAX_COLS;
    change((s) => {
      const cells = { ...s.cells }, styles = { ...s.styles };
      if (moved) { for (const ck in own!.cells) delete cells[ck]; for (const ck in own!.styles) delete styles[ck]; }
      for (let r = 0; r < h * ny; r++) for (let c = 0; c < w * nx; c++) {
        const tr = area.r0 + r, tc = area.c0 + c;
        if (tr >= MAX_ROWS || tc >= MAX_COLS) continue;
        const to = key(tr, tc);
        let v: string;
        if (own) {
          const sr = own.area.r0 + (r % h), sc = own.area.c0 + (c % w), from = key(sr, sc);
          v = own.cells[from] ?? '';
          if (!moved) v = shiftFormula(v, tr - sr, tc - sc);
          if (own.styles[from]) styles[to] = own.styles[from]; else delete styles[to];
        } else v = data![r % h][c % w] ?? '';
        if (v === '') delete cells[to]; else cells[to] = v;
      }
      if (moved) {
        // Cells that pointed at what was moved follow it.
        const a = own!.area, dr = area.r0 - a.r0, dc = area.c0 - a.c0, inside = (p: Pos) => p.r >= a.r0 && p.r <= a.r1 && p.c >= a.c0 && p.c <= a.c1;
        for (const ck in cells) if (cells[ck][0] === '=') cells[ck] = mapRefs(cells[ck], (p) => (inside(p) ? { r: p.r + dr, c: p.c + dc } : p));
      }
      return { ...s, cells, styles };
    });
    if (moved) clip = null;
    setAnchor({ r: area.r0, c: area.c0 }); setSel({ r: Math.min(MAX_ROWS - 1, area.r0 + h * ny - 1), c: Math.min(MAX_COLS - 1, area.c0 + w * nx - 1) });
    if (lost) toast('Some of it didn’t fit', 'warn', 'The paste ran past the last row or column.');
  };
  const menuCopy = async (cut: boolean) => { try { await navigator.clipboard.writeText(grab(cut)); toast(cut ? 'Cut · paste to move it' : 'Copied'); } catch { toast(`Press Ctrl ${cut ? 'X' : 'C'} instead`, 'warn', 'The browser didn’t allow access to the clipboard.'); } };
  const menuPaste = async () => { try { drop(await navigator.clipboard.readText()); } catch { toast('Press Ctrl V instead', 'warn', 'The browser didn’t allow access to the clipboard.'); } focusCell(); };

  /* ---- Rows, columns, sorting ---- */
  const insert = (axis: 'r' | 'c', i: number, n: number) => {
    const u = axis === 'r' ? used.rows : used.cols;
    if (n > 0 && u + n > (axis === 'r' ? MAX_ROWS : MAX_COLS)) { toast('The sheet is full', 'warn'); return; }
    change((s) => {
      const widths: Record<number, number> = {};
      if (axis === 'c') { for (const x in s.widths) { const c = Number(x); if (n < 0 && c >= i && c < i - n) continue; widths[c >= i ? c + n : c] = s.widths[c]; } }
      return { cells: shiftCells(shiftRefs(s.cells, axis, i, n), axis, i, n), styles: shiftCells(s.styles, axis, i, n), widths: axis === 'c' ? widths : s.widths };
    });
    if (n < 0) go(axis === 'r' ? { r: i, c: sel.c } : { r: sel.r, c: i });
  };
  const sortBy = (c: number, down: boolean) => {
    const whole = area.r0 === area.r1 || area.r1 >= used.rows;
    let r0 = whole ? 0 : area.r0;
    const r1 = whole ? used.rows - 1 : area.r1, c0 = whole ? 0 : area.c0, c1 = whole ? used.cols - 1 : area.c1;
    const val = (r: number) => calc.value(key(r, c));
    // A first row of words above numbers, dates or a styled heading is a title row and stays on top.
    if (whole && r1 > 0) { const kind = (r: number) => (/^\d{4}-\d\d-\d\d$/.test(toText(val(r))) ? 'date' : typeof val(r)); let head = false; for (let x = c0; x <= c1 && !head; x++) { const a = calc.value(key(0, x)), b = calc.value(key(1, x)); head = typeof a === 'string' && a !== '' && typeof b === 'number'; } if (head || kind(0) !== kind(1) || sheet.styles[key(0, c)]?.b) r0 = 1; }
    const order = Array.from({ length: Math.max(0, r1 - r0 + 1) }, (_, i) => r0 + i);
    const rank = (r: number) => { const v = val(r); return v === '' ? 3 : typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2; };
    order.sort((a, b) => {
      const ra = rank(a), rb = rank(b), x = val(a), y = val(b);
      if (ra === 3 || rb === 3) return ra - rb; // blanks go last either way
      const d = ra !== rb ? ra - rb : ra === 0 ? (x as number) - (y as number) : toText(x).localeCompare(toText(y), undefined, { numeric: true, sensitivity: 'base' });
      return down ? -d : d;
    });
    if (order.every((r, i) => r === r0 + i)) return;
    change((s) => {
      const cells = { ...s.cells }, styles = { ...s.styles };
      order.forEach((from, i) => { const to = r0 + i; for (let x = c0; x <= c1; x++) { const a = key(from, x), b = key(to, x); if (s.cells[a]) cells[b] = shiftFormula(s.cells[a], to - from, 0); else delete cells[b]; if (s.styles[a]) styles[b] = s.styles[a]; else delete styles[b]; } });
      return { ...s, cells, styles };
    });
    toast(`Sorted by column ${colName(c)}${r0 === 1 && whole ? ', keeping the title row' : ''}`);
  };
  const total = (fn: string) => {
    // Several cells chosen: the answer goes under each column. Otherwise add up the numbers above, or to the left.
    if (multi) { const r1 = Math.min(area.r1, Math.max(used.rows - 1, area.r0)); change((s) => { const cells = { ...s.cells }; for (let c = area.c0; c <= Math.min(area.c1, Math.max(used.cols - 1, area.c0)); c++) cells[key(r1 + 1, c)] = `=${fn}(${key(area.r0, c)}:${key(r1, c)})`; return { ...s, cells }; }); go({ r: r1 + 1, c: area.c0 }); return; }
    const isNum = (r: number, c: number) => r >= 0 && c >= 0 && typeof calc.value(key(r, c)) === 'number';
    let r = sel.r - 1, c = sel.c - 1;
    if (isNum(r, sel.c)) { while (isNum(r - 1, sel.c)) r--; begin(`=${fn}(${areaName({ r0: r, r1: sel.r - 1, c0: sel.c, c1: sel.c })})`); } else if (isNum(sel.r, c)) { while (isNum(sel.r, c - 1)) c--; begin(`=${fn}(${areaName({ r0: sel.r, r1: sel.r, c0: c, c1: sel.c - 1 })})`); } else begin(`=${fn}(`);
  };

  /* ---- Finding ---- */
  const hits = useMemo(() => { const q = find?.trim().toLowerCase(); if (!q) return []; return Object.keys(sheet.cells).filter((ck) => shown(ck).toLowerCase().includes(q) || sheet.cells[ck].toLowerCase().includes(q)).map((ck) => parseKey(ck)!).sort((a, b) => a.r - b.r || a.c - b.c); }, [find, sheet]); // eslint-disable-line react-hooks/exhaustive-deps
  const hitAt = hits.findIndex((h) => h.r === sel.r && h.c === sel.c);
  const nextHit = (d: number) => { if (!hits.length) return; if (hitAt >= 0) { go(hits[(hitAt + d + hits.length) % hits.length]); return; } const i = hits.findIndex((h) => h.r > sel.r || (h.r === sel.r && h.c > sel.c)); go(hits[d > 0 ? Math.max(0, i) : ((i < 0 ? hits.length : i) - 1 + hits.length) % hits.length]); };

  /* ---- Keyboard ---- */
  const suggest = useMemo(() => { if (edit === null || edit[0] !== '=') return []; const m = /(?:^=|[(,;+\-*/^&<>=\s])([a-z]{1,12})$/i.exec(edit); return m ? FUNCTION_NAMES.filter((f) => f.startsWith(m[1].toUpperCase())).sort((a, b) => common(a) - common(b)).slice(0, 6) : []; }, [edit]);
  const [hint, setHint] = useState(0);
  useEffect(() => { setHint(0); }, [suggest]);
  const takeHint = (f: string) => { setEdit(editRef.current!.replace(/[a-z]+$/i, `${f}(`)); (inBar ? bar.current : cellInput.current)?.focus(); };
  const editKey = (e: React.KeyboardEvent): boolean => {
    if (e.nativeEvent.isComposing) return true;
    if (suggest.length && (e.key === 'Tab' || ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && suggest.length > 1))) { e.preventDefault(); if (e.key === 'Tab') takeHint(suggest[hint]); else setHint((hint + (e.key === 'ArrowDown' ? 1 : -1) + suggest.length) % suggest.length); return true; }
    if (e.key === 'Enter') { e.preventDefault(); commit(e.shiftKey ? -1 : 1, 0); return true; }
    if (e.key === 'Tab') { e.preventDefault(); commit(0, e.shiftKey ? -1 : 1); return true; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); return true; }
    if (e.key === 'F4') { // A1 → $A$1 → A$1 → $A1
      const el = e.currentTarget as HTMLInputElement, v = editRef.current!, i = el.selectionStart ?? v.length;
      for (const m of v.matchAll(/(\$?)([a-z]{1,2})(\$?)(\d+)/gi)) if (i >= m.index && i <= m.index + m[0].length) { e.preventDefault(); const n = m[1] ? (m[3] ? ['', '$'] : ['', '']) : m[3] ? ['$', ''] : ['$', '$']; const t = `${n[0]}${m[2]}${n[1]}${m[4]}`; setEdit(v.slice(0, m.index) + t + v.slice(m.index + m[0].length)); requestAnimationFrame(() => el.setSelectionRange(m.index + t.length, m.index + t.length)); break; }
      return true;
    }
    return false;
  };
  const cellKeyDown = (e: React.KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey, dirs: Record<string, [number, number]> = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (edit !== null) {
      if (editKey(e)) return;
      // Typing straight over a cell: arrows finish and move on. After F2 or a double-click they move the caret.
      if (dirs[e.key] && !caretMode.current && !mod && !e.shiftKey && edit[0] !== '=') { e.preventDefault(); commit(...dirs[e.key]); }
      return;
    }
    if (e.nativeEvent.isComposing || (e.altKey && !mod)) return;
    const page = Math.max(1, Math.floor((scroll.h - HEAD_H) / ROW) - 1);
    let done = true;
    if (dirs[e.key]) { const [dr, dc] = dirs[e.key]; go(mod ? edge(sel, dr, dc) : { r: sel.r + dr, c: sel.c + dc }, e.shiftKey); }
    else if (e.key === 'Tab') go({ r: sel.r, c: sel.c + (e.shiftKey ? -1 : 1) });
    else if (e.key === 'Enter' && !mod) { if (e.shiftKey) go({ r: sel.r - 1, c: sel.c }); else begin(sheet.cells[k] ?? ''); }
    else if (e.key === 'F2') begin(sheet.cells[k] ?? '');
    else if (e.key === 'Home') go({ r: mod ? 0 : sel.r, c: 0 }, e.shiftKey);
    else if (e.key === 'End') go({ r: mod ? Math.max(0, used.rows - 1) : sel.r, c: Math.max(0, used.cols - 1) }, e.shiftKey);
    else if (e.key === 'PageDown' || e.key === 'PageUp') go({ r: sel.r + (e.key === 'PageDown' ? page : -page), c: sel.c }, e.shiftKey);
    else if (e.key === 'Delete' || e.key === 'Backspace') clear();
    else if (e.key === 'Escape' && multi) go(sel);
    else if (mod && !e.altKey) {
      const x = e.key.toLowerCase();
      if (x === 'a') { setAnchor({ r: Math.max(0, used.rows - 1), c: Math.max(0, used.cols - 1) }); setSel({ r: 0, c: 0 }); }
      else if (x === 'z') { if (e.shiftKey) redo(); else undo(); }
      else if (x === 'y') redo();
      else if (x === 'b') styleArea({ b: !st.b });
      else if (x === 'i') styleArea({ i: !st.i });
      else if (x === 'd') fillDown();
      else if (x === 'r') fillDown(true);
      else done = false;
    } else done = false;
    if (done) { e.preventDefault(); e.stopPropagation(); }
  };
  const onRootKey = (e: React.KeyboardEvent) => {
    // With focus on a toolbar button, the grid's keys still work; Enter, Space and Tab belong to the button.
    if (!(e.target as HTMLElement).closest('input') && edit === null && !e.defaultPrevented && !['Enter', ' ', 'Tab', 'Escape'].includes(e.key)) { focusCell(); cellKeyDown(e); if (e.defaultPrevented) return; }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const x = e.key.toLowerCase();
    if (x === 's') { e.preventDefault(); void save(e.shiftKey); } else if (x === 'f') { e.preventDefault(); setFind((f) => f ?? ''); } else if (x === 'o') { e.preventDefault(); void pickFile(); }
  };
  const pickFile = async () => { const p = await dialog.open({ extensions: ['sheet', 'csv', 'tsv'], startDir: `${HOME}/Documents` }); if (p) await open(p); };

  /* ---- Menus ---- */
  const nr = Math.min(area.r1 - area.r0 + 1, rows), nc = Math.min(area.c1 - area.c0 + 1, cols);
  const plural = (n: number, w: string) => (n === 1 ? w : `${n} ${w}s`);
  const cellMenu = (): MenuItem[] => [
    { label: 'Cut', icon: Scissors, shortcut: 'Ctrl X', onClick: () => void menuCopy(true) }, { label: 'Copy', icon: Copy, shortcut: 'Ctrl C', onClick: () => void menuCopy(false) }, { label: 'Paste', icon: ClipboardPaste, shortcut: 'Ctrl V', onClick: () => void menuPaste() },
    { separator: true },
    { label: `Insert ${plural(nr, 'row')} above`, icon: Plus, disabled: nr >= rows, onClick: () => insert('r', area.r0, nr) }, { label: `Insert ${plural(nr, 'row')} below`, icon: Plus, disabled: nr >= rows, onClick: () => insert('r', area.r1 + 1, nr) },
    { label: `Insert ${plural(nc, 'column')} left`, icon: Plus, disabled: nc >= cols, onClick: () => insert('c', area.c0, nc) }, { label: `Insert ${plural(nc, 'column')} right`, icon: Plus, disabled: nc >= cols, onClick: () => insert('c', area.c1 + 1, nc) },
    { separator: true },
    { label: 'Sort A to Z', icon: ArrowDownAZ, onClick: () => sortBy(sel.c, false) }, { label: 'Sort Z to A', icon: ArrowUpAZ, onClick: () => sortBy(sel.c, true) },
    { separator: true },
    { label: 'Clear contents', icon: Eraser, shortcut: 'Del', onClick: () => clear() }, { label: 'Clear formatting', icon: Eraser, onClick: () => styleArea({ b: undefined, i: undefined, align: undefined, bg: undefined, fmt: undefined, dp: undefined }) },
    { label: `Delete ${plural(nr, 'row')}`, icon: Trash2, danger: true, disabled: nr >= rows, onClick: () => insert('r', area.r0, -nr) }, { label: `Delete ${plural(nc, 'column')}`, icon: Trash2, danger: true, disabled: nc >= cols, onClick: () => insert('c', area.c0, -nc) },
  ];
  const colMenu = (c: number): MenuItem[] => [{ header: `Column ${colName(c)}` }, { label: 'Fit width to contents', icon: MoveHorizontal, onClick: () => autoFit(c >= area.c0 && c <= area.c1 ? Array.from({ length: nc }, (_, i) => area.c0 + i) : [c]) }, ...cellMenu()];

  const st = sheet.styles[k] ?? {};
  function shown(ck: string) { const s = sheet.styles[ck]; return show(sheet.cells[ck] ?? '', calc.value(ck), s?.fmt, s?.dp, money); }
  const format = (fmt: Format) => styleArea({ fmt: st.fmt === fmt ? undefined : fmt, dp: undefined });
  const decimals = (d: number) => { const now = st.dp ?? (st.fmt === 'number' || st.fmt === 'currency' ? 2 : st.fmt === 'percent' ? 0 : (/\.(\d+)$/.exec(shown(k))?.[1].length ?? 0)); styleArea({ dp: clampN(now + d, 0, 10) }); };
  const formatItems: MenuItem[] = [
    { label: 'As typed', checked: !st.fmt && st.dp === undefined, onClick: () => styleArea({ fmt: undefined, dp: undefined }) }, { label: 'Number · 1,234.50', checked: st.fmt === 'number', onClick: () => styleArea({ fmt: 'number', dp: undefined }) },
    { label: 'Percent · 12%', checked: st.fmt === 'percent', onClick: () => styleArea({ fmt: 'percent', dp: undefined }) }, { label: `Currency · ${show('', 1234.5, 'currency', undefined, money)}`, checked: st.fmt === 'currency', onClick: () => styleArea({ fmt: 'currency', dp: undefined }) },
    { separator: true }, { label: 'More decimals', onClick: () => decimals(1) }, { label: 'Fewer decimals', onClick: () => decimals(-1) },
  ];
  const fillItems: MenuItem[] = FILLS.map(([label, v]) => ({ label, color: v || undefined, checked: (st.bg ?? '') === v, onClick: () => styleArea({ bg: v || undefined }) }));
  const fnItems: MenuItem[] = [['Sum', 'SUM'], ['Average', 'AVERAGE'], ['Count', 'COUNT'], ['Smallest', 'MIN'], ['Largest', 'MAX']].map(([label, f]) => ({ label, onClick: () => total(f) }));

  /* ---- What's in view ---- */
  const r0 = Math.max(0, Math.floor(scroll.y / ROW) - 4), r1 = Math.min(rows - 1, Math.ceil((scroll.y + scroll.h) / ROW) + 4);
  let c0 = 0; while (c0 < cols - 1 && xs[c0 + 1] < scroll.x) c0++;
  let c1 = c0; while (c1 < cols - 1 && xs[c1] < scroll.x + scroll.w) c1++;
  const box = (a: Area) => ({ left: xs[a.c0], top: a.r0 * ROW, width: xs[Math.min(a.c1, cols - 1) + 1] - xs[a.c0], height: (Math.min(a.r1, rows - 1) - a.r0 + 1) * ROW });
  const visible: { ck: string; r: number; c: number }[] = [];
  // Long text to the left of the view can still reach into it, so look a little further back.
  for (let r = r0; r <= r1; r++) for (let c = Math.max(0, c0 - 6); c <= c1; c++) { const ck = key(r, c); if (sheet.cells[ck] !== undefined || sheet.styles[ck]?.bg) visible.push({ ck, r, c }); }
  const hitSet = new Set(hits.map((h) => key(h.r, h.c)));

  const stats = useMemo(() => {
    if (!multi) return null;
    let count = 0, filled = 0, sum = 0, min = Infinity, max = -Infinity;
    each(area, (ck) => { const v = calc.value(ck); if (v !== '') filled++; if (typeof v === 'number') { count++; sum += v; min = Math.min(min, v); max = Math.max(max, v); } });
    return { count, filled, sum, min, max };
  }, [sel, anchor, calc]); // eslint-disable-line react-hooks/exhaustive-deps
  const err = calc.value(k) instanceof CellError ? ERRORS[toText(calc.value(k))] : null;

  const hints = (place: string) => suggest.length > 0 && (
    <div data-handle className={cx('absolute z-30 bg-elevated border border-line-strong rounded-xl shadow-xl p-1 min-w-[180px] cursor-default', place)}>
      {suggest.map((f, i) => <button key={f} tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => takeHint(f)} className={cx('w-full text-left px-2.5 h-7 rounded-lg font-mono text-[12px] flex items-center justify-between', i === hint ? 'bg-accent text-accent-fg' : 'hover:bg-hover')}>{f}{i === hint && !touch && <span className="text-[10px] opacity-75 font-sans">Tab</span>}</button>)}
    </div>
  );
  const small = width > 0 && width < 700, tiny = width > 0 && width < 460;
  const sep = <div className="w-px h-6 bg-line mx-1 shrink-0" />;
  return (
    <div ref={root} className="h-full flex flex-col" onKeyDown={onRootKey}>
      <div className="h-11 shrink-0 flex items-center gap-0.5 px-2 border-b border-line overflow-hidden" onMouseDown={(e) => e.preventDefault()}>
        <IconButton icon={FilePlus} label="New spreadsheet" onClick={() => void fresh()} />
        <IconButton icon={FolderOpen} label="Open (Ctrl O)" onClick={() => void pickFile()} />
        <IconButton icon={Save} label="Save (Ctrl S)" onClick={() => void save()} />
        {sep}
        <IconButton icon={Undo2} label="Undo (Ctrl Z)" disabled={!past.length} onClick={undo} />
        <IconButton icon={Redo2} label="Redo (Ctrl Y)" disabled={!future.length} onClick={redo} />
        {!tiny && <>{sep}
          <IconButton icon={Bold} label="Bold (Ctrl B)" active={!!st.b} onClick={() => styleArea({ b: !st.b })} />
          {!small && <><IconButton icon={Italic} label="Italic (Ctrl I)" active={!!st.i} onClick={() => styleArea({ i: !st.i })} />
            <IconButton icon={AlignLeft} label="Align left" active={st.align === 'left'} onClick={() => styleArea({ align: st.align === 'left' ? undefined : 'left' })} />
            <IconButton icon={AlignCenter} label="Center" active={st.align === 'center'} onClick={() => styleArea({ align: st.align === 'center' ? undefined : 'center' })} />
            <IconButton icon={AlignRight} label="Align right" active={st.align === 'right'} onClick={() => styleArea({ align: st.align === 'right' ? undefined : 'right' })} />
            {sep}
            <IconButton icon={DollarSign} label="Currency" active={st.fmt === 'currency'} onClick={() => format('currency')} />
            <IconButton icon={Percent} label="Percent" active={st.fmt === 'percent'} onClick={() => format('percent')} /></>}
          <IconButton icon={Hash} label="Number format" active={st.fmt === 'number'} onClick={(e) => openMenuAt(e.currentTarget, formatItems)} />
          <IconButton icon={PaintBucket} label="Cell color" active={!!st.bg} onClick={(e) => openMenuAt(e.currentTarget, fillItems)} /></>}
        <IconButton icon={Sigma} label="Add a total" onClick={(e) => openMenuAt(e.currentTarget, fnItems)} />
        <div className="flex-1" />
        {!small && <IconButton icon={Search} label="Find (Ctrl F)" active={find !== null} onClick={() => setFind(find === null ? '' : null)} />}
        <IconButton icon={MoreHorizontal} label="More" onClick={(e) => openMenuAt(e.currentTarget, [
          ...(small ? [{ label: 'Find', icon: Search, onClick: () => setFind('') } as MenuItem] : []),
          ...(tiny ? [{ label: 'Number format', icon: Hash, submenu: formatItems }, { label: 'Cell color', icon: PaintBucket, submenu: fillItems }, { label: 'Bold', icon: Bold, checked: !!st.b, onClick: () => styleArea({ b: !st.b }) }] as MenuItem[] : []),
          ...(small ? [{ label: 'Italic', icon: Italic, checked: !!st.i, onClick: () => styleArea({ i: !st.i }) }, { label: 'Align', icon: AlignLeft, submenu: (['left', 'center', 'right'] as const).map((a) => ({ label: a[0].toUpperCase() + a.slice(1), checked: st.align === a, onClick: () => styleArea({ align: a }) })) }, { separator: true }] as MenuItem[] : []),
          ...(small ? [{ label: 'Rows, columns and sorting', icon: Plus, submenu: cellMenu() }] as MenuItem[] : []),
          { label: 'Save as…', icon: SaveAll, shortcut: 'Ctrl ⇧ S', onClick: () => void save(true) }, { label: 'Download as CSV', icon: Download, onClick: exportCsv },
        ], 'right')} />
      </div>
      <div className="h-9 shrink-0 flex items-center gap-2 px-2 border-b border-line relative">
        <div aria-live="polite" className="min-w-14 text-center text-[12px] font-mono font-semibold text-muted truncate">{areaName({ ...area, r1: Math.min(area.r1, rows - 1), c1: Math.min(area.c1, cols - 1) })}</div>
        <span className="text-faint italic font-serif text-[14px]">fx</span>
        <input
          ref={bar} aria-label={`Contents of ${k}`} spellCheck={false} autoComplete="off" autoCapitalize="off"
          value={edit ?? sheet.cells[k] ?? ''}
          onFocus={() => { if (editRef.current === null) begin(sheet.cells[k] ?? '', true); else setInBar(true); }}
          onChange={(e) => { pointed.current = null; setInBar(true); setEdit(e.target.value); }}
          onKeyDown={(e) => { if (edit !== null) editKey(e); }}
          onBlur={(e) => { if (!(e.relatedTarget as HTMLElement | null)?.closest?.('[data-cellinput]')) finish(); }}
          className="flex-1 min-w-0 h-7 bg-transparent outline-none font-mono text-[12.5px]"
          placeholder="Value or formula, e.g. =SUM(A1:A5)"
        />
        {inBar && hints('left-16 top-full mt-1')}
      </div>
      {find !== null && (
        <div className="h-10 shrink-0 flex items-center gap-1 px-2 border-b border-line">
          <Search size={14} className="text-faint ml-1.5 shrink-0" />
          <input autoFocus aria-label="Find in this sheet" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); nextHit(e.shiftKey ? -1 : 1); } else if (e.key === 'Escape') { e.stopPropagation(); setFind(null); focusCell(); } }} className="flex-1 min-w-0 h-7 px-1.5 bg-transparent outline-none text-[13px]" />
          <span className="text-[12px] text-muted tabular-nums whitespace-nowrap">{find.trim() ? (hits.length ? `${hitAt >= 0 ? `${hitAt + 1} of ` : ''}${hits.length}` : 'No matches') : ''}</span>
          <IconButton icon={ChevronUp} label="Previous match" disabled={!hits.length} onClick={() => nextHit(-1)} /><IconButton icon={ChevronDown} label="Next match" disabled={!hits.length} onClick={() => nextHit(1)} />
          <IconButton icon={X} label="Close find" onClick={() => { setFind(null); focusCell(); }} />
        </div>
      )}
      <div
        ref={grid} role="grid" aria-label="Cells" aria-rowcount={rows} aria-colcount={cols} className="flex-1 min-h-0 overflow-auto relative select-none tabular-nums text-[12.5px] overscroll-contain"
        onScroll={(e) => { const g = e.currentTarget; setScroll({ x: g.scrollLeft, y: g.scrollTop, w: g.clientWidth, h: g.clientHeight }); }}
      >
        <div className="relative" style={{ width: xs[cols] + HEAD_W, height: rows * ROW + HEAD_H }}>
          <div className="sticky top-0 z-20 bg-elevated border-b border-line" style={{ height: HEAD_H }}>
            <button aria-label="Select everything" onClick={() => { setAnchor({ r: rows - 1, c: cols - 1 }); setSel({ r: 0, c: 0 }); focusCell(); }} className="sticky left-0 z-10 block bg-elevated border-r border-line hover:bg-active" style={{ width: HEAD_W, height: HEAD_H - 1 }} />
            {Array.from({ length: c1 - c0 + 1 }, (_, i) => c0 + i).map((c) => (
              <div key={c} role="columnheader" onPointerDown={(e) => pickCols(e, c)} onContextMenu={(e) => openMenu(e, colMenu(c))}
                className={cx('absolute top-0 flex items-center justify-center text-[11px] font-medium border-r border-line', c >= area.c0 && c <= area.c1 ? 'text-accent bg-accent/12 font-semibold' : 'text-muted hover:bg-hover')}
                style={{ left: HEAD_W + xs[c], width: xs[c + 1] - xs[c], height: HEAD_H - 1 }}>
                {colName(c)}
                <span data-handle onPointerDown={(e) => resize(e, c)} onDoubleClick={() => autoFit([c])} className="absolute -right-1.5 pointer-coarse:-right-3 inset-y-0 w-3 pointer-coarse:w-6 cursor-col-resize z-10 touch-none after:absolute after:inset-y-1 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:rounded-full hover:after:bg-accent" />
              </div>
            ))}
          </div>
          <div className="sticky left-0 z-10" style={{ width: HEAD_W, height: 0 }}>
            {Array.from({ length: r1 - r0 + 1 }, (_, i) => r0 + i).map((r) => (
              <div key={r} role="rowheader" onPointerDown={(e) => pickRows(e, r)} onContextMenu={(e) => openMenu(e, cellMenu())}
                className={cx('absolute left-0 w-full flex items-center justify-center text-[11px] border-r border-b border-line', r >= area.r0 && r <= area.r1 ? 'text-accent font-semibold' : 'text-muted', 'bg-elevated')}
                style={{ top: r * ROW, height: ROW }}>{r + 1}</div>
            ))}
          </div>
          <div
            ref={layer} onPointerDown={onDown} onClick={onTap} onDoubleClick={(e) => { if (!display().touch && !(e.target as HTMLElement).closest('[data-handle],input')) begin(sheet.cells[k] ?? ''); }}
            onContextMenu={(e) => { if ((e.nativeEvent as PointerEvent).pointerType === 'touch') { finish(); go(cellAt(e)); } openMenu(e, cellMenu()); }}
            className="absolute cursor-cell" style={{ left: HEAD_W, top: HEAD_H, width: xs[cols], height: rows * ROW, backgroundImage: 'linear-gradient(to top, var(--line) 1px, transparent 1px)', backgroundSize: `100% ${ROW}px` }}
          >
            {Array.from({ length: c1 - c0 + 1 }, (_, i) => c0 + i).map((c) => <i key={c} className="absolute inset-y-0 w-px bg-line pointer-events-none" style={{ left: xs[c + 1] - 1 }} />)}
            {visible.map(({ ck, r, c }) => {
              const s = sheet.styles[ck], v = calc.value(ck), text = shown(ck), bad = v instanceof CellError, number = typeof v === 'number';
              const align = s?.align ?? (number ? 'right' : typeof v === 'boolean' ? 'center' : 'left');
              let span = c + 1;
              // Text runs on over empty neighbours; a number that doesn't fit shows ### rather than wrong digits.
              if (!number && align === 'left' && text.length * 6 > xs[c + 1] - xs[c]) while (span < Math.min(cols, c + 12) && sheet.cells[key(r, span)] === undefined) span++;
              const tight = number && text.length * 7.4 > xs[c + 1] - xs[c] - 8 && xs[c + 1] - xs[c] < 220;
              return (
                <div key={ck} id={`${win.id}-${ck}`} role="gridcell" data-k={ck} className="absolute pointer-events-none flex items-center" style={{ left: xs[c], top: r * ROW, width: xs[span] - xs[c] - 1, height: ROW - 1 }}>
                  {s?.bg && <i className="absolute inset-y-0 left-0" style={{ width: xs[c + 1] - xs[c] - 1, background: s.bg, opacity: 0.24 }} />}
                  {hitSet.has(ck) && <i className="absolute inset-y-0 left-0 bg-warn/30" style={{ width: xs[c + 1] - xs[c] - 1 }} />}
                  <span className={cx('relative w-full px-1.5 whitespace-pre overflow-hidden', !tight && 'text-ellipsis', bad && 'text-danger', s?.b && 'font-semibold', s?.i && 'italic')} style={{ textAlign: align }}>{tight ? '###' : text.replace(/\s*\n\s*/g, ' ')}</span>
                </div>
              );
            })}
            {multi && <div className="absolute pointer-events-none bg-accent/12 border border-accent" style={box(area)} />}
            {fillTo && <div className="absolute pointer-events-none border-2 border-dashed border-accent" style={box(fillTo)} />}
            <div className="absolute z-[2]" style={box(areaOf(sel, sel))}>
              <input
                ref={cellInput} data-cellinput aria-label={`${k}${sheet.cells[k] ? `, ${shown(k)}` : ', empty'}`} spellCheck={false} autoComplete="off" autoCapitalize="off" tabIndex={edit === null && touch ? -1 : 0}
                value={edit !== null && !inBar ? edit : ''}
                onChange={(e) => { pointed.current = null; if (editRef.current === null) { caretMode.current = false; setAnchor(sel); } setInBar(false); setEdit(e.target.value); }}
                onKeyDown={cellKeyDown}
                onBlur={(e) => { if (e.relatedTarget !== bar.current) finish(); }}
                onCopy={(e) => { if (edit === null) { e.preventDefault(); e.clipboardData.setData('text/plain', grab(false)); } }}
                onCut={(e) => { if (edit === null) { e.preventDefault(); e.clipboardData.setData('text/plain', grab(true)); } }}
                onPaste={(e) => { if (edit === null) { e.preventDefault(); drop(e.clipboardData.getData('text/plain')); } }}
                className={cx('absolute left-0 top-0 h-full px-1.5 outline-none text-fg', edit !== null && !inBar ? 'bg-elevated shadow-lg font-mono text-[12px] select-text cursor-text' : 'opacity-0 pointer-events-none w-full')}
                style={edit !== null && !inBar ? { width: `max(100%, ${Math.min(60, edit.length + 3)}ch)`, maxWidth: Math.max(120, scroll.w - HEAD_W - 12) } : undefined}
              />
              <div className="absolute -inset-px border-2 border-accent pointer-events-none rounded-[2px]" />
              {edit !== null && !inBar && hints(sel.r * ROW - scroll.y > scroll.h - HEAD_H - ROW - 200 ? 'bottom-full mb-1 left-0' : 'top-full mt-1 left-0')}
              {edit !== null && inBar && <div className="absolute inset-0.5 bg-elevated pointer-events-none px-1 flex items-center font-mono text-[12px] overflow-hidden whitespace-pre">{edit}</div>}
            </div>
            {edit === null && area.r1 < rows - 1 && area.c1 < cols - 1 && (
              <span data-handle title={touch ? undefined : 'Drag to fill'} onPointerDown={onHandle} className="absolute z-[3] w-4 h-4 pointer-coarse:w-9 pointer-coarse:h-9 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center cursor-crosshair touch-none" style={{ left: xs[area.c1 + 1] - 1, top: (area.r1 + 1) * ROW - 1 }}>
                <i className="w-2 h-2 pointer-coarse:w-3.5 pointer-coarse:h-3.5 pointer-coarse:rounded-full bg-accent ring-2 ring-elevated rounded-[2px]" />
              </span>
            )}
          </div>
        </div>
      </div>
      <div className="h-6 shrink-0 border-t border-line flex items-center gap-4 px-3 text-[11px] text-muted justify-end whitespace-nowrap overflow-hidden tabular-nums">
        {err ? <span className="text-danger truncate mr-auto">{err}</span> : stats?.count ? (
          <><span>Sum {plainNice(stats.sum)}</span><span>Average {plainNice(stats.sum / stats.count)}</span>{!tiny && <><span>Count {stats.count}</span><span>Min {plainNice(stats.min)}</span><span>Max {plainNice(stats.max)}</span></>}</>
        ) : stats?.filled ? <span>{stats.filled} filled cells</span> : <span className="truncate">{used.rows ? `${used.rows.toLocaleString()} rows · ${used.cols} columns` : touch ? 'Tap a cell, then tap again to type' : 'Type in a cell, or = to start a formula'}</span>}
      </div>
    </div>
  );
}

const COMMON = ['SUM', 'AVERAGE', 'IF', 'COUNT', 'MAX', 'MIN', 'ROUND', 'COUNTIF', 'SUMIF', 'VLOOKUP', 'TODAY', 'CONCAT'];
const common = (f: string) => { const i = COMMON.indexOf(f); return i < 0 ? 99 : i; };
const plainNice = (n: number) => { const s = Number(plain(n)); return Math.abs(s) >= 1e15 ? plain(n) : s.toLocaleString(undefined, { maximumFractionDigits: 4 }); };
const ERRORS: Record<string, string> = {
  '#DIV/0!': 'Dividing by zero or an empty cell', '#NAME?': 'There is no function or name like that', '#VALUE!': 'Text was used where a number is needed', '#REF!': 'A cell this formula needs was deleted',
  '#NUM!': 'The result is not a number that can be shown', '#N/A': 'Nothing matched', '#CYCLE!': 'This formula depends on itself', '#ERROR!': 'The formula is not complete',
};
