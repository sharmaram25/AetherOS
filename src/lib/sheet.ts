/**
 * The spreadsheet engine: cell addresses, formulas, moving references around, and CSV.
 * No eval, no recursion between cells (long running totals can't overflow the stack), no DOM.
 */
export const MAX_ROWS = 20_000, MAX_COLS = 702; // A … ZZ

export type Cells = Record<string, string>;
export class CellError { constructor(public code: string) {} }
export type Value = number | string | boolean | CellError;

/* ---------- Addresses ---------- */
export const colName = (c: number): string => (c < 26 ? String.fromCharCode(65 + c) : colName(Math.floor(c / 26) - 1) + String.fromCharCode(65 + (c % 26)));
export const colIndex = (name: string): number => [...name.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
export const cellKey = (r: number, c: number) => `${colName(c)}${r + 1}`;
export function parseKey(k: string): { r: number; c: number } | null {
  const m = /^\$?([A-Z]{1,2})\$?([1-9]\d{0,5})$/i.exec(k);
  if (!m) return null;
  const c = colIndex(m[1]), r = Number(m[2]) - 1;
  return c < MAX_COLS && r < MAX_ROWS ? { r, c } : null;
}
export function usedSize(cells: Cells): { rows: number; cols: number } {
  let rows = 0, cols = 0;
  for (const k in cells) { const p = parseKey(k); if (p) { if (p.r >= rows) rows = p.r + 1; if (p.c >= cols) cols = p.c + 1; } }
  return { rows, cols };
}

/* ---------- Literals ---------- */
/** Text that is a number. Codes such as 007 and digits beyond what a number can hold stay text. */
export function literal(raw: string): Value {
  const t = raw.trim();
  if (t === '') return '';
  if (/^(true|false)$/i.test(t)) return t.toLowerCase() === 'true';
  const m = /^([+-]?)([$€£¥₹]?)((?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{2,3})*,\d{3})?(?:\.\d*)?)(e[+-]?\d+)?(%?)$/i.exec(t);
  if (!m || !/\d/.test(m[3]) || m[3].replace(/\D/g, '').length > 15) return raw;
  const n = Number(m[1] + m[3].replace(/,/g, '') + (m[4] ?? ''));
  return Number.isFinite(n) ? (m[5] ? n / 100 : n) : raw;
}

const DAY = 86_400_000, EPOCH = Date.UTC(1899, 11, 30);
const dateNumber = (s: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? (d.getTime() - EPOCH) / DAY : null;
};
const dateText = (n: number) => { const d = new Date(EPOCH + Math.floor(n) * DAY); if (isNaN(d.getTime())) throw new CellError('#NUM!'); return d.toISOString().slice(0, 10); };

/* ---------- Parsing ---------- */
type Node =
  | { k: 'lit'; v: Value }
  | { k: 'ref'; r: number; c: number }
  | { k: 'range'; r0: number; r1: number; c0: number; c1: number }
  | { k: 'call'; f: string; a: Node[] }
  | { k: 'bin'; op: string; l: Node; r: Node }
  | { k: 'neg'; x: Node } | { k: 'pct'; x: Node };
interface Formula { ast: Node; refs: { r0: number; r1: number; c0: number; c1: number }[] }

const TOKEN = /\s*(?:("(?:[^"]|"")*")|(#(?:REF!|N\/A|NAME\?|VALUE!|DIV\/0!|NUM!))|(\$?[a-z]{1,2}\$?\d+:\$?[a-z]{1,2}\$?\d+|\$?[a-z]{1,2}:\$?[a-z]{1,2}(?![\w(]))|((?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)|(\$?[a-z]{1,2}\$?\d+(?![\w(]))|([a-z_][\w.]*)|(<=|>=|<>|!=|==|[-+*/^&=<>%(),;]))/iy;

function parse(src: string): Formula {
  const toks: { t: 'str' | 'err' | 'range' | 'num' | 'ref' | 'id' | 'op'; v: string }[] = [];
  const names = ['str', 'err', 'range', 'num', 'ref', 'id', 'op'] as const;
  const text = src.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/[“”]/g, '"').trimEnd();
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const m = TOKEN.exec(text);
    if (!m) throw new CellError('#ERROR!');
    const i = names.findIndex((_, j) => m[j + 1] !== undefined);
    toks.push({ t: names[i], v: m[i + 1] });
  }
  if (toks.length > 5000) throw new CellError('#ERROR!');
  let p = 0, depth = 0;
  const refs: Formula['refs'] = [];
  const op = (...v: string[]) => { const t = toks[p]; if (t?.t === 'op' && v.includes(t.v)) { p++; return t.v; } return null; };
  const need = (v: string) => { if (!op(v)) throw new CellError('#ERROR!'); };
  const left = (next: () => Node, ...ops: string[]) => () => { let l = next(); for (let o = op(...ops); o; o = op(...ops)) l = { k: 'bin', op: o, l, r: next() }; return l; };
  const atom = (): Node => {
    const t = toks[p++];
    if (!t) throw new CellError('#ERROR!');
    if (t.t === 'num') return { k: 'lit', v: Number(t.v) };
    if (t.t === 'str') return { k: 'lit', v: t.v.slice(1, -1).replace(/""/g, '"') };
    if (t.t === 'err') return { k: 'lit', v: new CellError(t.v.toUpperCase()) };
    if (t.t === 'ref') {
      const a = parseKey(t.v);
      if (!a) throw new CellError('#REF!');
      refs.push({ r0: a.r, r1: a.r, c0: a.c, c1: a.c });
      return { k: 'ref', ...a };
    }
    if (t.t === 'range') {
      const [x, y] = t.v.replace(/\$/g, '').split(':');
      const whole = !/\d/.test(x);
      const a = parseKey(whole ? `${x}1` : x), b = parseKey(whole ? `${y}1` : y);
      if (!a || !b) throw new CellError('#REF!');
      const box = { r0: whole ? 0 : Math.min(a.r, b.r), r1: whole ? MAX_ROWS - 1 : Math.max(a.r, b.r), c0: Math.min(a.c, b.c), c1: Math.max(a.c, b.c) };
      refs.push(box);
      return { k: 'range', ...box };
    }
    if (t.t === 'id') {
      const f = t.v.toUpperCase();
      if (op('(')) {
        const a: Node[] = [];
        if (!op(')')) { do a.push(toks[p]?.t === 'op' && [',', ';', ')'].includes(toks[p].v) ? { k: 'lit', v: '' } : cmp()); while (op(',', ';')); need(')'); }
        return { k: 'call', f, a };
      }
      if (f === 'TRUE' || f === 'FALSE') return { k: 'lit', v: f === 'TRUE' };
      if (f === 'PI') return { k: 'lit', v: Math.PI };
      throw new CellError('#NAME?');
    }
    if (t.v === '(') { const v = cmp(); need(')'); return v; }
    throw new CellError('#ERROR!');
  };
  const post = (): Node => { let v = atom(); while (op('%')) v = { k: 'pct', x: v }; return v; };
  const sign = (next: () => Node) => (): Node => {
    if (++depth > 200) throw new CellError('#ERROR!');
    const o = op('-', '+');
    const v: Node = o === '-' ? { k: 'neg', x: unary() } : o ? unary() : next();
    depth--;
    return v;
  };
  // As in other spreadsheets, a leading minus binds tighter than ^: -2^2 is 4.
  const unary: () => Node = sign(() => post());
  const cmp: () => Node = left(left(left(left(left(unary, '^'), '*', '/'), '+', '-'), '&'), '=', '==', '<>', '!=', '<', '>', '<=', '>=');
  const ast = cmp();
  if (p < toks.length) throw new CellError('#ERROR!');
  return { ast, refs };
}

const parsed = new Map<string, Formula | CellError>();
function formula(raw: string): Formula | CellError {
  let f = parsed.get(raw);
  if (!f) {
    try { f = parse(raw.slice(1)); } catch (e) { f = e instanceof CellError ? e : new CellError('#ERROR!'); }
    if (parsed.size > 20_000) parsed.clear();
    parsed.set(raw, f);
  }
  return f;
}

/* ---------- Functions ---------- */
type Arg = Value | Value[][];
const flat = (a: Arg[]): Value[] => a.flatMap((x) => (Array.isArray(x) ? x.flat() : [x]));
export function toNumber(v: Value): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof CellError) throw v;
  if (v === '') return 0;
  const n = literal(v);
  if (typeof n === 'number') return n;
  const d = dateNumber(v);
  if (d !== null) return d;
  throw new CellError('#VALUE!');
}
const one = (a: Arg | undefined): Value => { const v = Array.isArray(a) ? a[0]?.[0] ?? '' : a ?? ''; if (v instanceof CellError) throw v; return v; };
const num = (a: Arg | undefined, def?: number): number => (a === undefined && def !== undefined ? def : toNumber(one(a)));
export const toText = (v: Value): string => (typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : v instanceof CellError ? v.code : typeof v === 'number' ? plain(v) : v);
const txt = (a: Arg | undefined) => toText(one(a));
const truthy = (v: Value) => (typeof v === 'string' ? v !== '' && v.toLowerCase() !== 'false' : toNumber(v) !== 0);
/** Numbers from arguments: typed-in values convert, cells in a range only count if they are numbers. */
const nums = (a: Arg[]): number[] => {
  const out: number[] = [];
  for (const x of a) {
    if (Array.isArray(x)) { for (const row of x) for (const v of row) { if (v instanceof CellError) throw v; if (typeof v === 'number') out.push(v); } } else out.push(num(x));
  }
  return out;
};
const list = (a: Arg | undefined): Value[] => (Array.isArray(a) ? a.flat() : [a ?? '']);
const dateArg = (a: Arg | undefined) => new Date(EPOCH + Math.floor(num(a)) * DAY);
const compare = (a: Value, b: Value): number => {
  if (a instanceof CellError) throw a;
  if (b instanceof CellError) throw b;
  // An empty cell equals both 0 and "".
  if (a === '' && typeof b === 'number') a = 0;
  if (b === '' && typeof a === 'number') b = 0;
  const rank = (v: Value) => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === 'string') { const x = a.toLowerCase(), y = (b as string).toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; }
  return Number(a) - Number(b);
};
/** Criteria such as 5, ">=10", "<>done" or "app*". */
function matcher(c: Value): (v: Value) => boolean {
  if (typeof c !== 'string') return (v) => !(v instanceof CellError) && v !== '' && compare(v, c) === 0;
  const m = /^(<=|>=|<>|=|<|>)?([\s\S]*)$/.exec(c)!;
  const want = literal(m[2]);
  if (m[1] && !['=', '<>'].includes(m[1])) return (v) => {
    if (v instanceof CellError || v === '' || typeof v !== typeof want) return false;
    const d = compare(v, want);
    return m[1] === '<' ? d < 0 : m[1] === '>' ? d > 0 : m[1] === '<=' ? d <= 0 : d >= 0;
  };
  let hit: (v: Value) => boolean;
  if (typeof want === 'string') {
    const re = wildcard(want);
    hit = (v) => !(v instanceof CellError) && re(toText(v));
  } else hit = (v) => !(v instanceof CellError) && v !== '' && compare(v, want) === 0;
  return m[1] === '<>' ? (v) => !hit(v) : hit;
}
/** `*` and `?` without a regular expression, so no pattern can make it crawl. */
function wildcard(pat: string): (s: string) => boolean {
  const p = pat.toLowerCase();
  return (str) => {
    const s = str.toLowerCase();
    let i = 0, j = 0, star = -1, mark = 0;
    while (i < s.length) {
      if (p[j] === '*') { star = j++; mark = i; }
      else if (j < p.length && (p[j] === '?' || p[j] === s[i])) { i++; j++; }
      else if (star >= 0) { j = star + 1; i = ++mark; }
      else return false;
    }
    while (p[j] === '*') j++;
    return j === p.length;
  };
}
const picked = (range: Arg | undefined, crit: Arg | undefined, from: Arg | undefined): Value[] => {
  const test = matcher(one(crit)), values = list(from ?? range);
  return list(range).map((v, i) => (test(v) ? values[i] ?? '' : null)).filter((v) => v !== null);
};
const avg = (n: number[]) => { if (!n.length) throw new CellError('#DIV/0!'); return n.reduce((a, b) => a + b, 0) / n.length; };
const variance = (n: number[]) => { if (n.length < 2) throw new CellError('#DIV/0!'); const m = avg(n); return n.reduce((a, b) => a + (b - m) ** 2, 0) / (n.length - 1); };
/** Rounds the way people do on paper: 1.005 to two places is 1.01. */
const roundTo = (x: number, d: number, f: (n: number) => number) => { const k = 10 ** Math.max(-300, Math.min(300, Math.trunc(d))); const s = Number((Math.abs(x) * k).toPrecision(15)); return (Math.sign(x) * f(s)) / k; };
const nameOfMonth = (d: Date, style: 'long' | 'short') => d.toLocaleDateString(undefined, { month: style, timeZone: 'UTC' });

const FN: Record<string, (...a: Arg[]) => Value> = {
  SUM: (...a) => nums(a).reduce((x, y) => x + y, 0),
  PRODUCT: (...a) => nums(a).reduce((x, y) => x * y, 1),
  AVERAGE: (...a) => avg(nums(a)),
  MEDIAN: (...a) => { const s = nums(a).sort((x, y) => x - y), m = s.length >> 1; if (!s.length) throw new CellError('#NUM!'); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; },
  MIN: (...a) => nums(a).reduce((x, y) => Math.min(x, y), Infinity) as number,
  MAX: (...a) => nums(a).reduce((x, y) => Math.max(x, y), -Infinity) as number,
  LARGE: (r, k) => nums([r]).sort((a, b) => b - a)[num(k) - 1] ?? new CellError('#NUM!'),
  SMALL: (r, k) => nums([r]).sort((a, b) => a - b)[num(k) - 1] ?? new CellError('#NUM!'),
  STDEV: (...a) => Math.sqrt(variance(nums(a))),
  VAR: (...a) => variance(nums(a)),
  COUNT: (...a) => flat(a).filter((v) => typeof v === 'number').length,
  COUNTA: (...a) => flat(a).filter((v) => v !== '').length,
  COUNTBLANK: (...a) => flat(a).filter((v) => v === '').length,
  COUNTIF: (r, c) => picked(r, c, undefined).length,
  SUMIF: (r, c, s) => picked(r, c, s).reduce<number>((n, v) => n + (typeof v === 'number' ? v : 0), 0),
  AVERAGEIF: (r, c, s) => avg(picked(r, c, s).filter((v) => typeof v === 'number')),
  SUMPRODUCT: (...a) => { const l = a.map(list); return l[0].reduce<number>((n, _, i) => n + l.reduce((p, x) => p * (typeof x[i] === 'number' ? (x[i] as number) : 0), 1), 0); },
  ABS: (x) => Math.abs(num(x)), SIGN: (x) => Math.sign(num(x)), INT: (x) => Math.floor(num(x)), SQRT: (x) => Math.sqrt(num(x)),
  ROUND: (x, d) => roundTo(num(x), num(d, 0), Math.round), ROUNDUP: (x, d) => roundTo(num(x), num(d, 0), Math.ceil), ROUNDDOWN: (x, d) => roundTo(num(x), num(d, 0), Math.floor), TRUNC: (x, d) => roundTo(num(x), num(d, 0), Math.floor),
  CEILING: (x, s) => { const k = num(s, 1); return k ? Math.ceil(Number((num(x) / k).toPrecision(15))) * k : 0; }, FLOOR: (x, s) => { const k = num(s, 1); return k ? Math.floor(Number((num(x) / k).toPrecision(15))) * k : 0; },
  POWER: (x, y) => num(x) ** num(y), EXP: (x) => Math.exp(num(x)), LN: (x) => Math.log(num(x)), LOG: (x, b) => Math.log(num(x)) / Math.log(num(b, 10)), LOG10: (x) => Math.log10(num(x)),
  MOD: (x, y) => { const b = num(y); if (!b) throw new CellError('#DIV/0!'); return ((num(x) % b) + b) % b; },
  PI: () => Math.PI, SIN: (x) => Math.sin(num(x)), COS: (x) => Math.cos(num(x)), TAN: (x) => Math.tan(num(x)), ASIN: (x) => Math.asin(num(x)), ACOS: (x) => Math.acos(num(x)), ATAN: (x) => Math.atan(num(x)),
  RADIANS: (x) => (num(x) * Math.PI) / 180, DEGREES: (x) => (num(x) * 180) / Math.PI,
  RAND: () => Math.random(), RANDBETWEEN: (a, b) => { const lo = Math.ceil(num(a)), hi = Math.floor(num(b)); return lo + Math.floor(Math.random() * (hi - lo + 1)); },
  AND: (...a) => flat(a).filter((v) => v !== '').every(truthy), OR: (...a) => flat(a).filter((v) => v !== '').some(truthy), NOT: (x) => !truthy(one(x)),
  ISBLANK: (x) => one(x) === '', ISNUMBER: (x) => typeof one(x) === 'number', ISTEXT: (x) => typeof one(x) === 'string' && one(x) !== '',
  CONCAT: (...a) => flat(a).map((v) => { if (v instanceof CellError) throw v; return toText(v); }).join(''),
  TEXTJOIN: (d, skip, ...a) => { const s = truthy(one(skip)); return flat(a).map(toText).filter((v) => !s || v !== '').join(txt(d)); },
  LEN: (x) => txt(x).length, UPPER: (x) => txt(x).toUpperCase(), LOWER: (x) => txt(x).toLowerCase(), TRIM: (x) => txt(x).trim().replace(/ +/g, ' '),
  PROPER: (x) => txt(x).toLowerCase().replace(/(^|[^\p{L}'’])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase()),
  LEFT: (x, n) => txt(x).slice(0, Math.max(0, num(n, 1))), RIGHT: (x, n) => { const s = txt(x); return s.slice(Math.max(0, s.length - Math.max(0, num(n, 1)))); }, MID: (x, s, n) => txt(x).substr(Math.max(0, num(s) - 1), num(n)),
  FIND: (n, h, s) => { const i = txt(h).indexOf(txt(n), num(s, 1) - 1); return i < 0 ? new CellError('#VALUE!') : i + 1; },
  SEARCH: (n, h, s) => { const i = txt(h).toLowerCase().indexOf(txt(n).toLowerCase(), num(s, 1) - 1); return i < 0 ? new CellError('#VALUE!') : i + 1; },
  SUBSTITUTE: (x, a, b) => { const from = txt(a); return from ? txt(x).split(from).join(txt(b)) : txt(x); },
  REPT: (x, n) => { const s = txt(x), k = Math.floor(num(n)); if (k < 0 || s.length * k > 32_000) throw new CellError('#VALUE!'); return s.repeat(k); },
  VALUE: (x) => num(x),
  TODAY: () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; },
  DATE: (y, m, d) => dateText((Date.UTC(num(y), num(m) - 1, num(d)) - EPOCH) / DAY),
  YEAR: (d) => dateArg(d).getUTCFullYear(), MONTH: (d) => dateArg(d).getUTCMonth() + 1, DAY: (d) => dateArg(d).getUTCDate(),
  WEEKDAY: (d, t) => { const w = dateArg(d).getUTCDay(); return num(t, 1) === 2 ? ((w + 6) % 7) + 1 : w + 1; },
  DAYS: (a, b) => num(a) - num(b),
  EDATE: (d, n) => { const x = dateArg(d), day = x.getUTCDate(); x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth() + num(n)); x.setUTCDate(Math.min(day, new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate())); return dateText((x.getTime() - EPOCH) / DAY); },
  MONTHNAME: (d) => nameOfMonth(dateArg(d), 'long'),
  PMT: (rate, n, pv, fv) => { const r = num(rate), k = num(n), p = num(pv), f = num(fv, 0); if (!k) throw new CellError('#DIV/0!'); return r ? -(r * (p * (1 + r) ** k + f)) / ((1 + r) ** k - 1) : -(p + f) / k; },
  INDEX: (r, i, j) => { const t = Array.isArray(r) ? r : [[r]]; const flatRow = t.length === 1 && j === undefined; const y = flatRow ? 0 : num(i) - 1, x = flatRow ? num(i) - 1 : num(j, 1) - 1; return t[y]?.[x] ?? new CellError('#REF!'); },
  MATCH: (v, r, how) => {
    const l = list(r), want = one(v), h = num(how, 1);
    if (h === 0) { const test = typeof want === 'string' ? wildcard(want) : null; const i = l.findIndex((x) => !(x instanceof CellError) && x !== '' && (test ? typeof x === 'string' && test(x) : compare(x, want) === 0)); return i < 0 ? new CellError('#N/A') : i + 1; }
    let at = -1;
    l.forEach((x, i) => { if (!(x instanceof CellError) && x !== '' && typeof x === typeof want && compare(x, want) * h <= 0) at = i; });
    return at < 0 ? new CellError('#N/A') : at + 1;
  },
  VLOOKUP: (v, r, c, near) => {
    const t = Array.isArray(r) ? r : [[r]];
    const row = FN.MATCH(v, t.map((x) => [x[0]]), near === undefined || truthy(one(near)) ? 1 : 0);
    if (row instanceof CellError) return row;
    return t[(row as number) - 1][num(c) - 1] ?? new CellError('#REF!');
  },
};
FN.AVG = FN.AVERAGE; FN.CONCATENATE = FN.CONCAT; FN.POW = FN.POWER; FN.CEIL = FN.CEILING;
export const FUNCTION_NAMES = [...Object.keys(FN).filter((n) => !['AVG', 'CONCATENATE', 'POW', 'CEIL'].includes(n)), 'IF', 'IFS', 'IFERROR'].sort();

/* ---------- Evaluation ---------- */
export interface Computed { value: (k: string) => Value }

export function compute(cells: Cells): Computed {
  const used = usedSize(cells);
  const cache = new Map<string, Value>();
  const busy = new Set<string>();
  const read = (k: string): Value => cache.get(k) ?? (cells[k] === undefined ? '' : cells[k][0] === '=' ? new CellError('#CYCLE!') : literal(cells[k]));

  const run = (n: Node): Arg => {
    switch (n.k) {
      case 'lit': return n.v;
      case 'ref': return read(cellKey(n.r, n.c));
      case 'range': {
        const out: Value[][] = [];
        for (let r = n.r0; r <= Math.min(n.r1, Math.max(used.rows - 1, n.r0)); r++) { const row: Value[] = []; for (let c = n.c0; c <= n.c1; c++) row.push(read(cellKey(r, c))); out.push(row); }
        return out;
      }
      case 'neg': return -num(run(n.x));
      case 'pct': return num(run(n.x)) / 100;
      case 'bin': {
        const l = one(run(n.l)), r = one(run(n.r));
        if (n.op === '&') return toText(l) + toText(r);
        if (['=', '==', '<>', '!=', '<', '>', '<=', '>='].includes(n.op)) {
          const d = compare(l, r);
          return n.op === '<' ? d < 0 : n.op === '>' ? d > 0 : n.op === '<=' ? d <= 0 : n.op === '>=' ? d >= 0 : n.op === '<>' || n.op === '!=' ? d !== 0 : d === 0;
        }
        const a = toNumber(l), b = toNumber(r);
        if (n.op === '+' || n.op === '-') {
          // A date plus days is a date; a date minus a date is a number of days.
          const dl = typeof l === 'string' && dateNumber(l) !== null, dr = typeof r === 'string' && dateNumber(r) !== null;
          const v = n.op === '+' ? a + b : a - b;
          return dl !== dr && !(dr && n.op === '-') ? dateText(v) : v;
        }
        if (n.op === '/' && b === 0) throw new CellError('#DIV/0!');
        return n.op === '*' ? a * b : n.op === '/' ? a / b : a ** b;
      }
      case 'call': {
        // Only the branch that's needed is worked out.
        if (n.f === 'IF') return truthy(one(run(n.a[0] ?? { k: 'lit', v: '' }))) ? (n.a[1] ? run(n.a[1]) : true) : n.a[2] ? run(n.a[2]) : false;
        if (n.f === 'IFS') { for (let i = 0; i + 1 < n.a.length; i += 2) if (truthy(one(run(n.a[i])))) return run(n.a[i + 1]); throw new CellError('#N/A'); }
        if (n.f === 'IFERROR') { try { const v = run(n.a[0]); const f = Array.isArray(v) ? v[0]?.[0] : v; if (f instanceof CellError) throw f; return v; } catch { return n.a[1] ? run(n.a[1]) : ''; } }
        if (n.f === 'ISERROR') { try { one(run(n.a[0])); return false; } catch { return true; } }
        const fn = Object.hasOwn(FN, n.f) ? FN[n.f] : undefined;
        if (!fn) throw new CellError('#NAME?');
        return fn(...n.a.map(run));
      }
    }
  };

  /** Work out a cell after everything it depends on, using a list instead of the call stack. */
  const settle = (start: string) => {
    const stack = [start];
    while (stack.length) {
      const k = stack[stack.length - 1];
      if (cache.has(k)) { stack.pop(); continue; }
      const raw = cells[k];
      if (raw === undefined || raw[0] !== '=' || raw.length < 2) { cache.set(k, raw === undefined ? '' : literal(raw)); stack.pop(); continue; }
      const f = formula(raw);
      if (f instanceof CellError) { cache.set(k, f); stack.pop(); continue; }
      if (!busy.has(k)) {
        busy.add(k);
        let loop = false;
        const before = stack.length;
        for (const b of f.refs) for (let r = b.r0; r <= Math.min(b.r1, used.rows - 1); r++) for (let c = b.c0; c <= Math.min(b.c1, used.cols - 1); c++) {
          const d = cellKey(r, c);
          if (cells[d]?.[0] !== '=' || cache.has(d)) continue;
          if (busy.has(d)) loop = true; else stack.push(d);
        }
        if (loop) { stack.length = before; cache.set(k, new CellError('#CYCLE!')); busy.delete(k); stack.pop(); continue; }
        if (stack.length > before) continue;
      }
      let v: Value;
      try {
        const x = run(f.ast);
        v = Array.isArray(x) ? x[0]?.[0] ?? '' : x;
        if (typeof v === 'number') v = Number.isFinite(v) ? (v === 0 ? 0 : v) : new CellError('#NUM!');
      } catch (e) { v = e instanceof CellError ? e : new CellError('#ERROR!'); }
      cache.set(k, v); busy.delete(k); stack.pop();
    }
  };
  return { value: (k) => { if (!cache.has(k)) settle(k); return cache.get(k)!; } };
}

/* ---------- Showing values ---------- */
export type Format = 'plain' | 'number' | 'percent' | 'currency';
/** Without the binary noise: 0.1 + 0.2 shows as 0.3. */
export function plain(n: number): string {
  const v = Number(n.toPrecision(12));
  if (v !== 0 && (Math.abs(v) >= 1e15 || Math.abs(v) < 1e-7)) return v.toExponential().replace(/e\+?/, 'E');
  return String(v);
}
const REGION_MONEY: Record<string, string> = { US: 'USD', GB: 'GBP', IN: 'INR', JP: 'JPY', CN: 'CNY', CA: 'CAD', AU: 'AUD', NZ: 'NZD', CH: 'CHF', SE: 'SEK', NO: 'NOK', DK: 'DKK', PL: 'PLN', BR: 'BRL', MX: 'MXN', KR: 'KRW', SG: 'SGD', HK: 'HKD', ZA: 'ZAR', TR: 'TRY', AE: 'AED', IL: 'ILS', DE: 'EUR', FR: 'EUR', ES: 'EUR', IT: 'EUR', NL: 'EUR', BE: 'EUR', AT: 'EUR', IE: 'EUR', PT: 'EUR', FI: 'EUR', GR: 'EUR' };
export function localCurrency(locale?: string): string {
  try { return REGION_MONEY[new Intl.Locale(locale ?? navigator.language).maximize().region ?? 'US'] ?? 'USD'; } catch { return 'USD'; }
}
export function show(raw: string, v: Value, format: Format = 'plain', decimals?: number, currency = 'USD'): string {
  if (typeof v !== 'number') return toText(v);
  const d = decimals === undefined ? undefined : Math.max(0, Math.min(10, decimals));
  const o = (min: number) => ({ minimumFractionDigits: d ?? min, maximumFractionDigits: d ?? min });
  if (format === 'number') return v.toLocaleString(undefined, o(2));
  if (format === 'percent') return v.toLocaleString(undefined, { style: 'percent', ...o(0) });
  if (format === 'currency') return v.toLocaleString(undefined, { style: 'currency', currency, ...(d === undefined ? {} : o(d)) });
  if (d !== undefined) return v.toLocaleString(undefined, { ...o(d), useGrouping: false });
  return raw[0] === '=' ? plain(v) : raw.trim(); // what was typed stays as typed
}

/* ---------- Moving references ---------- */
type Mover = (p: { r: number; c: number; ar: boolean; ac: boolean }, end: 'only' | 'first' | 'last') => { r: number; c: number } | null;
/** Rewrites every reference in a formula, leaving text in quotes and function names alone. */
export function mapRefs(raw: string, move: Mover): string {
  if (raw[0] !== '=') return raw;
  const one1 = (ref: string, end: 'only' | 'first' | 'last') => {
    const m = /^(\$?)([a-z]{1,2})(\$?)(\d+)$/i.exec(ref)!;
    const p = parseKey(ref);
    if (!p) return ref;
    const to = move({ ...p, ac: !!m[1], ar: !!m[3] }, end);
    return to && to.r >= 0 && to.c >= 0 && to.r < MAX_ROWS && to.c < MAX_COLS ? `${m[1]}${colName(to.c)}${m[3]}${to.r + 1}` : null;
  };
  return raw.replace(/"(?:[^"]|"")*"|(?<![\w$.])(\$?[a-z]{1,2}\$?\d+)(?::(\$?[a-z]{1,2}\$?\d+))?(?![\w(.])/gi, (all, a?: string, b?: string) => {
    if (!a) return all;
    const x = one1(a, b ? 'first' : 'only');
    if (!b) return x ?? '#REF!';
    const y = one1(b, 'last');
    return x && y ? `${x}:${y}` : '#REF!';
  });
}
/** A formula copied somewhere else: relative references move along, `$` ones stay. */
export const shiftFormula = (raw: string, dr: number, dc: number) => mapRefs(raw, (p) => ({ r: p.ar ? p.r : p.r + dr, c: p.ac ? p.c : p.c + dc }));

/** Insert (n > 0) or delete (n < 0) rows or columns at `i`. Works for cells, and styles through `T`. */
export function shiftCells<T>(map: Record<string, T>, axis: 'r' | 'c', i: number, n: number): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k in map) {
    const p = parseKey(k);
    if (!p) continue;
    if (n < 0 && p[axis] >= i && p[axis] < i - n) continue;
    if (p[axis] >= i) p[axis] += n;
    if (p.r < MAX_ROWS && p.c < MAX_COLS) out[cellKey(p.r, p.c)] = map[k];
  }
  return out;
}
export function shiftRefs(cells: Cells, axis: 'r' | 'c', i: number, n: number): Cells {
  const out: Cells = {};
  for (const k in cells) {
    const raw = cells[k];
    if (raw[0] !== '=') { out[k] = raw; continue; }
    out[k] = raw.replace(/"(?:[^"]|"")*"|(?<![\w$.])\$?[a-z]{1,2}\$?\d+(?::\$?[a-z]{1,2}\$?\d+)?(?![\w(.])/gi, (ref) => {
      if (ref[0] === '"') return ref;
      if (ref.includes(':') && n < 0) {
        const [a, b] = ref.split(':').map((x) => parseKey(x));
        if (a && b && Math.min(a[axis], b[axis]) >= i && Math.max(a[axis], b[axis]) < i - n) return '#REF!'; // all of it is gone
      }
      return mapRefs(`=${ref}`, (p, end) => {
        const at = p[axis];
        if (at < i) return p;
        if (n < 0 && at < i - n) return end === 'only' ? null : { ...p, [axis]: end === 'first' ? i : i - 1 };
        return { ...p, [axis]: at + n };
      }).slice(1);
    });
  }
  return out;
}

/* ---------- Filling ---------- */
/** Carry a run of cells on: 1, 2 → 3, 4; Item 1 → Item 2; Mon → Tue; dates by day; formulas shift. */
export function continueSeries(src: string[], count: number, step: (raw: string, by: number) => string): string[] {
  const n = src.length;
  const parts = src.map((s) => /^(\D*?)(-?\d+(?:\.\d+)?)$/.exec(s));
  const dates = src.map((s) => dateNumber(s));
  const seq = (nums2: number[]) => { const d = n > 1 ? nums2[1] - nums2[0] : 1; return nums2.every((v, i) => i === 0 || Math.abs(v - nums2[i - 1] - d) < 1e-9) ? d : null; };
  if (src.every((s) => s[0] !== '=' && s !== '')) {
    if (dates.every((d) => d !== null)) { const d = seq(dates as number[]); if (d !== null) return Array.from({ length: count }, (_, i) => dateText(dates[n - 1]! + d * (i + 1))); }
    const words = src.map((s) => DAYS.concat(MONTHS).find((l) => l.some((w) => w.toLowerCase() === s.trim().toLowerCase())));
    if (words[0] && words.every((w) => w === words[0])) {
      const l = words[0], at = src.map((s) => l.findIndex((w) => w.toLowerCase() === s.trim().toLowerCase()));
      const d = n > 1 ? at[1] - at[0] : 1;
      return Array.from({ length: count }, (_, i) => l[(((at[n - 1] + d * (i + 1)) % l.length) + l.length) % l.length]);
    }
    if (parts.every((p) => p && p[1] === parts[0]![1]) && (n > 1 || parts[0]![1])) {
      const vals = parts.map((p) => Number(p![2])), d = seq(vals);
      if (d !== null) return Array.from({ length: count }, (_, i) => parts[0]![1] + plain(vals[n - 1] + d * (i + 1)));
    }
  }
  return Array.from({ length: count }, (_, i) => step(src[i % n], n * (Math.floor(i / n) + 1)));
}
const DAYS = [['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']];
const MONTHS = [['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']];

/* ---------- CSV ---------- */
export interface TableText { delimiter: string; newline: string; bom: boolean }
export function sniff(text: string): TableText {
  const head = text.slice(0, 20_000).replace(/"(?:[^"]|"")*"/g, '');
  const line = head.split(/\r?\n/).find((l) => l.trim()) ?? '';
  const count = (d: string) => line.split(d).length - 1;
  const delimiter = ['\t', ';', ','].reduce((best, d) => (count(d) > count(best) ? d : best), ',');
  return { delimiter, newline: text.includes('\r\n') ? '\r\n' : '\n', bom: text.charCodeAt(0) === 0xfeff };
}
export function parseTable(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cur = '', quoted = false, fresh = true;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch !== '"') cur += ch; else if (text[i + 1] === '"') { cur += '"'; i++; } else quoted = false; }
    else if (ch === '"' && fresh) { quoted = true; fresh = false; }
    else if (ch === delimiter) { row.push(cur); cur = ''; fresh = true; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; fresh = true; }
    else { cur += ch; fresh = false; }
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
export function formatTable(rows: string[][], t: TableText = { delimiter: ',', newline: '\n', bom: false }): string {
  const esc = (v: string) => (v.includes(t.delimiter) || /["\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return (t.bom ? '\ufeff' : '') + rows.map((r) => r.map(esc).join(t.delimiter)).join(t.newline) + (rows.length ? t.newline : '');
}
export function toRows(cells: Cells, read: (k: string) => string): string[][] {
  const { rows, cols } = usedSize(cells);
  return Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => read(cellKey(r, c))));
}
