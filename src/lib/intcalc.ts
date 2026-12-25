/** Whole-number arithmetic the way a processor does it: fixed width, any base, bitwise operators. */
export type Base = 2 | 8 | 10 | 16;
export type Bits = 8 | 16 | 32 | 64;
export const DIGITS: Record<Base, string> = { 2: '01', 8: '01234567', 10: '0123456789', 16: '0123456789ABCDEF' };
const wrap = (v: bigint, bits: Bits) => BigInt.asIntN(bits, v);
const PREC: Record<string, number> = { '|': 1, '^': 2, '&': 3, '<<': 4, '>>': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };

export function evaluateInt(src: string, base: Base, bits: Bits): bigint {
  const toks: string[] = [];
  const re = /\s*(<<|>>|[-+*/%&|^~()]|[0-9A-F]+)/iy, text = src.trimEnd();
  while (re.lastIndex < text.length) { const m = re.exec(text); if (!m) throw new Error('Syntax error'); toks.push(m[1].toUpperCase()); }
  let p = 0, depth = 0;
  const unary = (): bigint => {
    if (++depth > 200) throw new Error('Too deep');
    try {
      const t = toks[p++];
      if (t === undefined) throw new Error('Incomplete');
      if (t === '-') return wrap(-unary(), bits);
      if (t === '~') return wrap(~unary(), bits);
      if (t === '+') return unary();
      if (t === '(') { const v = expr(1); if (toks[p++] !== ')') throw new Error('Missing )'); return v; }
      let v = 0n;
      for (const ch of t) { const d = DIGITS[base].indexOf(ch); if (d < 0) throw new Error('Not a digit'); v = v * BigInt(base) + BigInt(d); }
      return wrap(v, bits);
    } finally { depth--; }
  };
  const expr = (min: number): bigint => {
    let l = unary();
    for (let op = toks[p]; PREC[op] >= min; op = toks[p]) {
      p++;
      const r = expr(PREC[op] + 1);
      if ((op === '/' || op === '%') && r === 0n) throw new Error('Division by zero');
      if ((op === '<<' || op === '>>') && r < 0n) throw new Error('Negative shift');
      const n = r > 64n ? 64n : r;
      l = wrap(op === '+' ? l + r : op === '-' ? l - r : op === '*' ? l * r : op === '/' ? l / r : op === '%' ? l % r : op === '&' ? l & r : op === '|' ? l | r : op === '^' ? l ^ r : op === '<<' ? l << n : l >> n, bits);
    }
    return l;
  };
  const v = expr(1);
  if (p < toks.length) throw new Error('Syntax error');
  return v;
}
/** Decimal shows the sign; the others show the bits as they are stored. */
export const showInt = (v: bigint, base: Base, bits: Bits) => (base === 10 ? v : BigInt.asUintN(bits, v)).toString(base).toUpperCase();
/** The same number written in another base, keeping the rest of what was typed. */
export const rebase = (src: string, from: Base, to: Base, bits: Bits) => src.replace(from === 16 ? /[0-9A-F]+/gi : /\d+/g, (d) => { try { return showInt(evaluateInt(d, from, bits), to, bits); } catch { return d; } });
export const groupInt = (s: string, base: Base) => s.replace(/[0-9A-F]+/gi, (d) => (base === 10 ? d.replace(/\B(?=(\d{3})+$)/g, ',') : d.replace(new RegExp(`\\B(?=(.{${base === 8 ? 3 : 4}})+$)`, 'g'), ' ')));
