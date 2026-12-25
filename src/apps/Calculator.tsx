import { useEffect, useState } from 'react';
import { History, Delete, Trash2, ArrowDownUp, Copy } from 'lucide-react';
import type { AppProps } from '../kernel/registry';
import { useWindows } from '../kernel/windows';
import { useAppData } from '../kernel/appdata';
import { copyText } from '../kernel/privacy';
import { toast, toastUndo } from '../kernel/notify';
import { evaluate, formatNumber } from '../lib/calc';
import { DIGITS, evaluateInt, groupInt, rebase, showInt, type Base, type Bits } from '../lib/intcalc';
import { UNITS, convert, unitText } from '../lib/units';
import { useNav } from '../kernel/router';
import { IconButton, Input, Segmented, Select, cx } from '../ui';

type Mode = 'standard' | 'scientific' | 'programmer' | 'convert';
const MODES: Mode[] = ['standard', 'scientific', 'programmer', 'convert'];
interface Saved { items: { e: string; r: string }[]; mode?: Mode; angle?: 'deg' | 'rad'; bits?: Bits; unit?: [string, string, string] }
const FNS = ['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'ln', 'log', 'sqrt', 'abs', 'exp'];
const NAMES: Record<string, string> = { '/': 'Divide', '*': 'Multiply', '-': 'Subtract', '+': 'Add', '=': 'Equals', '⌫': 'Delete last', C: 'Clear', '±': 'Change sign', '%': 'Percent' };
/** Trim what binary arithmetic adds: 0.1 + 0.2 carries on as 0.3. */
const clean = (v: number) => String(Number(v.toPrecision(14)));
/** 1234567*2 → 1,234,567 × 2 */
const pretty = (e: string) => e.replace(/\d+(\.\d*)?(e[+-]?\d+)?/gi, (n) => { const [i, ...f] = n.split('.'); return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (f.length ? '.' + f.join('') : ''); }).replace(/\*/g, ' × ').replace(/\//g, ' ÷ ').replace(/(?<=[\d)%!eπi]) ?([+-]) ?/g, ' $1 ').replace(/pi/g, 'π').replace(/-/g, '−');

export default function Calculator({ win }: AppProps) {
  const [saved, setSaved] = useAppData<Saved>('calculator', { items: [] });
  const [mode, setModeState] = useState<Mode>(MODES.includes(win.data?.mode) ? win.data!.mode : saved.mode ?? 'standard');
  const setMode = (m: Mode) => { setModeState(m); setSaved((s) => ({ ...s, mode: m })); };
  useNav(win.id, mode, setModeState, mode);
  const [expr, setExpr] = useState('');
  /** What `=` just worked out. The next digit starts over; the next operator carries on from it. */
  const [done, setDone] = useState<{ e: string; r: string } | null>(null);
  const [error, setError] = useState('');
  const [showHist, setShowHist] = useState(false);
  const [base, setBase] = useState<Base>(10);
  const [code, setCode] = useState('');
  const angle = saved.angle ?? 'deg', bits = saved.bits ?? 64;
  const active = useWindows((s) => s.activeId === win.id);

  const live = (() => { try { const v = evaluate(expr, { angle }); return Number.isFinite(v) ? formatNumber(Number(v.toPrecision(14))) : ''; } catch { return ''; } })();
  const shown = done?.r ?? live;

  const press = (k: string) => {
    setError('');
    const was = done;
    setDone(null);
    if (k === 'C') { setExpr(''); return; }
    if (k === '⌫') { setExpr((e) => (was ? '' : e.replace(/([a-z]+\(|[\s\S])$/i, ''))); return; }
    if (k === '=') {
      if (!expr) return;
      if (was) { setDone(was); return; }
      try {
        const open = (expr.match(/\(/g)?.length ?? 0) - (expr.match(/\)/g)?.length ?? 0), full = expr + ')'.repeat(Math.max(0, open));
        const v = evaluate(full, { angle });
        if (!Number.isFinite(v)) { setError(Number.isNaN(v) ? 'Not a number' : /\//.test(full) ? 'Can’t divide by zero' : 'Too large'); return; }
        const r = formatNumber(Number(v.toPrecision(14)));
        if (!/^-?[\d.]+$/.test(full)) setSaved((s) => ({ ...s, items: [{ e: full, r }, ...s.items.filter((h) => h.e !== full)].slice(0, 100) }));
        setDone({ e: full, r }); setExpr(clean(v));
      } catch { setError('Not complete'); }
      return;
    }
    if (k === '±') { setExpr((e) => (e.startsWith('-(') && e.endsWith(')') ? e.slice(2, -1) : /^-[\d.]+$/.test(e) ? e.slice(1) : /^[\d.]+$/.test(e) ? `-${e}` : e ? `-(${e})` : '-')); return; }
    if (k === '1/x') { setExpr((e) => `1/(${e || '1'})`); return; }
    const text = k === '√' ? 'sqrt(' : FNS.includes(k) ? `${k}(` : k === 'x²' ? '^2' : k === 'xʸ' ? '^' : k;
    const carriesOn = /^[-+*/%^!)]/.test(text);
    setExpr((e) => {
      if (was && !carriesOn) e = '';
      // A second operator replaces the first; a second point in one number is ignored.
      if (/^[+*/]$/.test(text)) return e.replace(/[-+*/]+$/, '') ? e.replace(/[-+*/]+$/, '') + text : e;
      if (text === '-' && /[-+]$/.test(e)) return e.slice(0, -1) + '-';
      if (text === '.' && /\d*\.\d*$/.test(e)) return e;
      return e + text;
    });
  };

  /* ---- Programmer ---- */
  let value = 0n, codeError = '';
  try { value = code ? evaluateInt(code, base, bits) : 0n; } catch (e) { codeError = (e as Error).message; try { value = evaluateInt(code.replace(/[^0-9A-F)]+$/i, ''), base, bits); } catch { value = 0n; } }
  const pressCode = (k: string) => {
    if (k === 'AC') setCode('');
    else if (k === '⌫') setCode((c) => c.replace(/(\s*(<<|>>|[-+*/%&|^])\s*|[\s\S])$/, ''));
    else if (k === '=') { if (!codeError) setCode(showInt(value, base, bits)); }
    else if (/^(<<|>>|[-+*/%&|^])$/.test(k)) setCode((c) => (c || k === '-' ? `${c.trimEnd()} ${k} `.trimStart() : c));
    else setCode((c) => c + k);
  };
  const toBase = (b: Base) => { setCode((c) => rebase(c, base, b, bits)); setBase(b); };

  const copy = () => { const v = mode === 'programmer' ? showInt(value, base, bits) : done ? clean(evaluate(done.e, { angle })) : live ? clean(evaluate(expr, { angle })) : ''; if (v) { void copyText(v); toast('Copied'); } };
  useEffect(() => {
    if (!active || mode === 'convert' || showHist) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.closest('[role=dialog]') || e.altKey) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key === 'c' && !getSelection()?.toString()) { e.preventDefault(); copy(); return; }
      if (mod) return;
      // Enter works the sum out, even if a button was clicked last.
      const k = { Enter: '=', '=': '=', Backspace: '⌫', Escape: 'C', Delete: 'C', C: '', x: '*', '×': '*', '÷': '/', ',': '.' }[e.key] ?? e.key;
      if (mode === 'programmer') { const d = e.key.toUpperCase(); if (k === 'C') pressCode('AC'); else if (e.key === '<' || e.key === '>') pressCode(e.key + e.key); else if (DIGITS[base].includes(d) && d.length === 1) pressCode(d); else if (/^[-+*/%&|^~()=⌫]$/.test(k)) pressCode(k); else return; }
      else if (/^[0-9+\-*/().^%!=⌫eC]$/.test(k)) press(k);
      else return;
      e.preventDefault();
    };
    const onPaste = (e: ClipboardEvent) => {
      if (/^(INPUT|TEXTAREA)$/.test((e.target as HTMLElement).tagName)) return;
      const text = (e.clipboardData?.getData('text/plain') ?? '').trim().replace(/(\d),(?=\d{3})/g, '$1').replace(/[×x]/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
      if (!text || text.length > 200 || !(mode === 'programmer' ? /^[0-9a-f\s+\-*/%&|^~()<>]+$/i : /^[\w\s.+\-*/%^!()]+$/).test(text)) return;
      e.preventDefault();
      if (mode === 'programmer') setCode((c) => c + text.toUpperCase()); else { setExpr((x) => (done ? text : x + text)); setDone(null); setError(''); }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('paste', onPaste);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('paste', onPaste); };
  });

  const std = ['C', '±', '%', '/', '7', '8', '9', '*', '4', '5', '6', '-', '1', '2', '3', '+', '0', '.', '⌫', '='];
  const sci = ['sin', 'cos', 'tan', '(', ')', 'asin', 'acos', 'atan', 'x²', 'xʸ', 'ln', 'log', '√', '1/x', '!', 'pi', 'e', 'abs', 'exp', angle];
  const prog = ['&', '|', '^', '~', 'AC', '⌫', '<<', '>>', '(', ')', '%', '/', 'A', 'B', '7', '8', '9', '*', 'C', 'D', '4', '5', '6', '-', 'E', 'F', '1', '2', '3', '+'];
  const big = shown.length > 20 ? 'text-[18px]' : shown.length > 14 ? 'text-[24px]' : shown.length > 9 ? 'text-[31px]' : 'text-[40px]';

  return (
    <div className="h-full flex flex-col p-3 gap-2.5">
      <div className="flex items-center gap-1.5">
        <Segmented size="sm" value={mode} onChange={(m) => { setMode(m); setShowHist(false); }} options={[{ value: 'standard', label: 'Basic' }, { value: 'scientific', label: 'Science' }, { value: 'programmer', label: 'Dev' }, { value: 'convert', label: 'Units' }]} className="flex-1 [&>button]:!px-1" />
        {(mode === 'standard' || mode === 'scientific') && <IconButton icon={History} active={showHist} label="History" onClick={() => setShowHist(!showHist)} />}
      </div>
      {mode === 'convert' ? <Converter saved={saved.unit} onSave={(unit) => setSaved((s) => ({ ...s, unit }))} /> : showHist ? (
        <div className="flex-1 overflow-y-auto rounded-2xl bg-hover border border-line p-2">
          <div className="flex justify-between items-center px-2 pb-2 h-7"><span className="text-[12px] font-semibold text-muted">History</span>{saved.items.length > 0 && <IconButton icon={Trash2} size={13} label="Clear history" className="w-6 h-6" onClick={() => { const old = saved.items; setSaved((s) => ({ ...s, items: [] })); toastUndo('History cleared', () => setSaved((s) => ({ ...s, items: [...s.items, ...old].slice(0, 100) }))); }} />}</div>
          {!saved.items.length && <div className="text-center text-[12.5px] text-muted py-8">What you work out appears here.</div>}
          {saved.items.map((h, i) => (
            <button key={i} title="Use this again" onClick={() => { setExpr(h.e); setDone(null); setError(''); setShowHist(false); }} className="w-full text-right px-3 py-2 rounded-xl hover:bg-active">
              <div className="text-[12px] text-muted font-mono truncate">{pretty(h.e)}</div>
              <div className="text-[18px] font-semibold tabular-nums truncate">{h.r}</div>
            </button>
          ))}
        </div>
      ) : mode === 'programmer' ? (
        <>
          <div className="rounded-2xl bg-hover border border-line p-3 selectable">
            <div className={cx('text-right font-mono break-all min-h-[42px] flex items-end justify-end', code.length > 24 ? 'text-[13px]' : 'text-[20px]')}>{code.replace(/\*/g, '×').replace(/\//g, '÷') || '0'}</div>
            <div className="mt-2 text-[12px] font-mono space-y-0.5">
              {([[16, 'HEX'], [10, 'DEC'], [8, 'OCT'], [2, 'BIN']] as [Base, string][]).map(([b, l]) => (
                <button key={b} aria-pressed={base === b} title={`Type in ${l}`} onClick={() => toBase(b)} className={cx('w-full flex gap-3 px-2 py-1 rounded-lg text-left', base === b ? 'bg-accent/15 text-accent' : 'hover:bg-active')}>
                  <span className={cx('w-8 shrink-0', base !== b && 'text-faint')}>{l}</span><span className={cx('flex-1 break-all', b === 2 && bits === 64 && 'text-[10.5px]')}>{groupInt(showInt(value, b, bits), b)}</span>
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 mt-2">
              <Segmented size="sm" value={String(bits) as '64'} onChange={(b) => setSaved((s) => ({ ...s, bits: Number(b) as Bits }))} options={(['8', '16', '32', '64'] as const).map((b) => ({ value: b as '64', label: `${b}-bit` }))} className="flex-1 [&>button]:!px-1" />
              <IconButton icon={Copy} size={14} label="Copy" className="w-7 h-7" onClick={copy} />
            </div>
            <div className="text-[11.5px] h-4 mt-1 text-danger">{codeError && !['Incomplete', 'Missing )'].includes(codeError) ? codeError : ''}</div>
          </div>
          <div className="flex-1 grid grid-cols-6 gap-1.5 min-h-[190px]">
            {prog.map((k) => { const digit = /^[0-9A-F]$/.test(k); return <Key key={k} k={k} label={{ '&': 'AND', '|': 'OR', '^': 'XOR', '~': 'NOT', '%': 'MOD', AC: 'C' }[k]} size="text-[14px]" disabled={digit && !DIGITS[base].includes(k)} plain={digit} onPress={() => pressCode(k)} />; })}
            <Key k="0" size="text-[14px]" className="col-span-3" onPress={() => pressCode('0')} /><Key k="=" size="text-[14px]" className="col-span-3" onPress={() => pressCode('=')} />
          </div>
        </>
      ) : (
        <>
          <div className="group relative rounded-2xl bg-hover border border-line px-4 py-3 text-right min-h-[96px] flex flex-col justify-end selectable">
            <div className="text-[14px] text-muted font-mono break-all min-h-[20px] max-h-[63px] overflow-y-auto">{done ? `${pretty(done.e)} =` : pretty(expr)}</div>
            <div aria-live="polite" className={cx('font-semibold tabular-nums tracking-tight break-all leading-tight', error ? 'text-[20px] text-danger' : big, !done && !error && 'opacity-80')}>{error || shown || (expr && !live ? '…' : '0')}</div>
            {shown && !error && <IconButton icon={Copy} size={13} label="Copy result" onClick={copy} className="!absolute left-2 bottom-2 w-7 h-7 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100" />}
          </div>
          {mode === 'scientific' && <div className="grid grid-cols-5 gap-1.5 h-[150px]">{sci.map((k) => <Key key={k} k={k} label={k === 'pi' ? 'π' : k === angle ? (angle === 'deg' ? 'Deg' : 'Rad') : undefined} title={k === angle ? 'Angles in degrees or radians' : undefined} size="text-[14px]" plain={k === 'e'} onPress={() => (k === angle ? setSaved((s) => ({ ...s, angle: angle === 'deg' ? 'rad' : 'deg' })) : press(k))} />)}</div>}
          <div className="flex-1 grid grid-cols-4 gap-1.5 min-h-[200px]">{std.map((k) => <Key key={k} k={k} size={mode === 'standard' ? 'text-[20px]' : 'text-[15px]'} onPress={() => press(k)} />)}</div>
        </>
      )}
    </div>
  );
}

function Key({ k, label, title, size, disabled, plain, className, onPress }: { k: string; label?: string; title?: string; size: string; disabled?: boolean; plain?: boolean; className?: string; onPress: () => void }) {
  const op = !plain && ['/', '*', '-', '+'].includes(k), eq = k === '=', fn = !plain && ['C', '±', '%', '⌫'].includes(k);
  return (
    <button onClick={onPress} disabled={disabled} title={title} aria-label={plain ? undefined : label ?? NAMES[k]}
      className={cx('rounded-xl font-medium transition-[transform,background-color,filter] duration-100 active:scale-95 flex items-center justify-center select-none disabled:opacity-25 min-h-0 touch-manipulation', size,
        eq ? 'bg-accent text-accent-fg hover:brightness-110 shadow-lg shadow-accent/25' : op ? 'bg-accent/15 text-accent hover:bg-accent/25' : fn ? 'bg-active hover:bg-line-strong' : 'bg-hover hover:bg-active', className)}>
      {k === '⌫' ? <Delete size={18} /> : label ?? { '/': '÷', '*': '×', '-': '−' }[k] ?? k}
    </button>
  );
}

function Converter({ saved, onSave }: { saved?: [string, string, string]; onSave: (v: [string, string, string]) => void }) {
  const kind = saved && UNITS[saved[0]] ? saved[0] : 'Length', list = UNITS[kind];
  const from = list.find((x) => x.id === saved?.[1]) ?? list[0], to = list.find((x) => x.id === saved?.[2]) ?? list[1];
  const [text, setText] = useState('1');
  const v = (() => { try { return evaluate(text.replace(/,(?=\d{3})/g, '') || '0'); } catch { return NaN; } })();
  const out = convert(v, from, to);
  const options = list.map((x) => ({ value: x.id, label: `${x.name} (${x.id})` }));
  // Choosing the unit on the other side swaps them.
  const pick = (a: string, b: string) => onSave([kind, a, b]);
  return (
    <div className="flex-1 flex flex-col gap-3 min-h-0 overflow-y-auto">
      <Select value={kind} onChange={(k) => onSave([k, UNITS[k][0].id, UNITS[k][1].id])} options={Object.keys(UNITS).map((k) => ({ value: k, label: k }))} className="w-full" />
      <div className="rounded-2xl bg-hover border border-line p-3.5 space-y-2">
        <Input value={text} aria-label={`Amount in ${from.name}`} inputMode="decimal" onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} className="h-12 !text-[24px] font-semibold tabular-nums" />
        <Select value={from.id} onChange={(id) => pick(id, id === to.id ? from.id : to.id)} options={options} className="w-full" />
      </div>
      <div className="flex justify-center -my-1"><IconButton icon={ArrowDownUp} label="Swap units" onClick={() => pick(to.id, from.id)} /></div>
      <div className="rounded-2xl bg-hover border border-line p-3.5 space-y-2">
        <button title="Copy" onClick={() => { if (Number.isFinite(out)) { void copyText(clean(out)); toast('Copied'); } }} className="w-full text-left min-h-12 px-3 text-[24px] font-semibold tabular-nums break-all leading-tight hover:text-accent transition-colors">{unitText(out)}</button>
        <Select value={to.id} onChange={(id) => pick(id === from.id ? to.id : from.id, id)} options={options} className="w-full" />
      </div>
      <div className="text-[12px] text-muted text-center">1 {from.id} = {unitText(convert(1, from, to))} {to.id}</div>
      <div className="space-y-0.5 pb-1">{list.filter((x) => x !== from && x !== to).map((x) => <button key={x.id} onClick={() => pick(from.id, x.id)} className="w-full flex justify-between gap-3 px-3 py-1.5 rounded-lg hover:bg-hover text-[12.5px]"><span className="text-muted">{x.name}</span><span className="tabular-nums font-medium">{unitText(convert(v, from, x))}</span></button>)}</div>
    </div>
  );
}
