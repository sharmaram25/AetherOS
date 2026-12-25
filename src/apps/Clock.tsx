import { useEffect, useRef, useState } from 'react';
import { Globe, AlarmClock, Timer as TimerIcon, Watch, Focus, Plus, X, Play, Pause, RotateCcw, Flag, Trash2, Search, Moon, Sun, ChevronUp, ChevronDown } from 'lucide-react';
import type { AppProps } from '../kernel/registry';
import { useAppData } from '../kernel/appdata';
import { CLOCK_DEFAULT, nextRing, type Alarm, type ClockData, useTimers, timers } from '../kernel/scheduler';
import { randomId } from '../kernel/crypto';
import { useSettings } from '../kernel/settings';
import { toast, toastUndo } from '../kernel/notify';
import { formatDuration, formatHm } from '../lib/format';
import { apartText, cityOf, dayApart, findZones, zoneHour, zoneOffset } from '../lib/zones';
import { useNav } from '../kernel/router';
import { useWidth } from '../ui/split';
import { Button, IconButton, Input, Segmented, Slider, Switch, cx, useNow, useInterval } from '../ui';

type Tab = 'world' | 'alarm' | 'stopwatch' | 'timer' | 'focus';
const TABS: Tab[] = ['world', 'alarm', 'stopwatch', 'timer', 'focus'];
const useClock = () => useAppData<ClockData>('clock', CLOCK_DEFAULT);
const span = (ms: number) => { const m = Math.max(1, Math.round(ms / 60_000)), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), r = m % 60; return [d && `${d} day${d > 1 ? 's' : ''}`, h && `${h} h`, !d && r && `${r} min`].filter(Boolean).join(' '); };

export default function Clock({ win }: AppProps) {
  const [tab, setTab] = useState<Tab>(TABS.includes(win.data?.tab) ? win.data!.tab : 'world');
  useEffect(() => { if (TABS.includes(win.data?.tab)) setTab(win.data!.tab); }, [win.data?._n]); // eslint-disable-line react-hooks/exhaustive-deps
  useNav(win.id, tab, setTab, tab);
  const [ref, width] = useWidth<HTMLDivElement>();
  const slim = width > 0 && width < 520;
  return (
    <div ref={ref} className="h-full flex flex-col">
      <div className="px-2 py-2.5 flex justify-center border-b border-line">
        <Segmented size={slim ? 'sm' : 'md'} value={tab} onChange={setTab} className={slim ? 'w-full [&>button]:!px-1 [&>button]:!h-8' : undefined} options={[
          { value: 'world', label: 'World', icon: slim ? undefined : Globe }, { value: 'alarm', label: 'Alarms', icon: slim ? undefined : AlarmClock },
          { value: 'stopwatch', label: 'Stopwatch', icon: slim ? undefined : Watch }, { value: 'timer', label: 'Timers', icon: slim ? undefined : TimerIcon }, { value: 'focus', label: 'Focus', icon: slim ? undefined : Focus },
        ]} />
      </div>
      <div className="flex-1 overflow-y-auto">
        {tab === 'world' && <World />}
        {tab === 'alarm' && <Alarms />}
        {tab === 'stopwatch' && <Stopwatch />}
        {tab === 'timer' && <Timers />}
        {tab === 'focus' && <FocusTab />}
      </div>
    </div>
  );
}

function AnalogClock({ date, size = 180 }: { date: Date; size?: number }) {
  const h = date.getHours() % 12, m = date.getMinutes(), s = date.getSeconds();
  const hand = (deg: number, len: number, w: number, color: string) => <line x1="50" y1="50" x2={50 + len * Math.sin((deg * Math.PI) / 180)} y2={50 - len * Math.cos((deg * Math.PI) / 180)} stroke={color} strokeWidth={w} strokeLinecap="round" />;
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden>
      <circle cx="50" cy="50" r="48" fill="var(--hover)" stroke="var(--line-strong)" />
      {Array.from({ length: 60 }, (_, i) => <line key={i} x1="50" y1="5" x2="50" y2={i % 5 ? 7 : 10} stroke="var(--faint)" strokeWidth={i % 5 ? 0.5 : 1.4} transform={`rotate(${i * 6} 50 50)`} />)}
      {hand(h * 30 + m * 0.5, 24, 3, 'var(--fg)')}
      {hand(m * 6 + s * 0.1, 34, 2, 'var(--fg)')}
      {hand(s * 6, 38, 0.8, 'var(--accent)')}
      <circle cx="50" cy="50" r="2.2" fill="var(--accent)" />
    </svg>
  );
}

/* ---------- World ---------- */
function World() {
  const now = useNow(1000);
  const use24h = useSettings((s) => s.use24h);
  const [data, setData] = useClock();
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const [shift, setShift] = useState(0); // quarter hours from now
  const home = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const at = shift ? new Date(Math.floor(now.getTime() / 900_000) * 900_000 + shift * 900_000) : now;
  const found = findZones(q).filter((z) => !data.cities.includes(z.zone));
  const add = (z: string) => { setData((d) => ({ ...d, cities: d.cities.includes(z) ? d.cities : [...d.cities, z] })); setQ(''); setHi(0); };
  const remove = (z: string) => {
    const i = data.cities.indexOf(z);
    setData((d) => ({ ...d, cities: d.cities.filter((c) => c !== z) }));
    toastUndo(`${cityOf(z)} removed`, () => setData((d) => (d.cities.includes(z) ? d : { ...d, cities: [...d.cities.slice(0, i), z, ...d.cities.slice(i)] })));
  };
  const move = (z: string, by: number) => setData((d) => { const l = [...d.cities], i = l.indexOf(z), j = i + by; if (i < 0 || j < 0 || j >= l.length) return d; [l[i], l[j]] = [l[j], l[i]]; return { ...d, cities: l }; });
  return (
    <div className="p-5 max-w-[560px] mx-auto">
      <div className="flex flex-col items-center">
        <AnalogClock date={at} size={160} />
        <div className="text-[34px] font-semibold tabular-nums mt-3 leading-tight">{at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: shift ? undefined : '2-digit', hour12: !use24h })}</div>
        <div className="text-muted text-[13px] text-center">{cityOf(home)} · {at.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</div>
      </div>
      {data.cities.length > 0 && (
        <div className="mt-5 flex items-center gap-3 h-8">
          <span className="text-[12px] text-muted whitespace-nowrap">Other time</span>
          <Slider label="Hours from now" value={shift} min={-48} max={48} onChange={setShift} />
          <button onClick={() => setShift(0)} disabled={!shift} className="w-24 shrink-0 text-right text-[12px] tabular-nums text-accent disabled:text-faint">{shift ? `${shift > 0 ? '+' : '−'}${formatHm(`${Math.floor(Math.abs(shift) / 4)}:${(Math.abs(shift) % 4) * 15}`, true).replace(/^0/, '')} · Now` : 'Now'}</button>
        </div>
      )}
      <div className="mt-3 space-y-1.5">
        {data.cities.map((z, i) => {
          const hour = zoneHour(z, at), night = hour < 6 || hour >= 20, day = dayApart(z, home, at);
          return (
            <div key={z} className="group flex items-center gap-3 rounded-xl bg-hover border border-line pl-4 pr-2 py-2.5">
              {night ? <Moon size={17} className="text-indigo-400 shrink-0" aria-label="Night" /> : <Sun size={18} className="text-amber-400 shrink-0" aria-label="Day" />}
              <div className="flex-1 min-w-0"><div className="font-medium text-[14px] truncate">{cityOf(z)}</div><div className="text-[12px] text-muted truncate">{day ? `${day > 0 ? 'Tomorrow' : 'Yesterday'} · ` : ''}{apartText(zoneOffset(z, at) - zoneOffset(home, at))}</div></div>
              <div className="text-[21px] font-semibold tabular-nums whitespace-nowrap">{at.toLocaleTimeString([], { timeZone: z, hour: 'numeric', minute: '2-digit', hour12: !use24h })}</div>
              <div className="flex opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 transition-opacity">
                <div className="flex flex-col">
                  <button aria-label={`Move ${cityOf(z)} up`} disabled={!i} onClick={() => move(z, -1)} className="px-1 text-muted hover:text-fg disabled:opacity-25"><ChevronUp size={14} /></button>
                  <button aria-label={`Move ${cityOf(z)} down`} disabled={i === data.cities.length - 1} onClick={() => move(z, 1)} className="px-1 text-muted hover:text-fg disabled:opacity-25"><ChevronDown size={14} /></button>
                </div>
                <IconButton icon={X} size={14} label={`Remove ${cityOf(z)}`} onClick={() => remove(z)} />
              </div>
            </div>
          );
        })}
        <div className="relative pt-1.5">
          <Input icon={Search} value={q} aria-label="Add a city" placeholder="Add a city" onChange={(e) => { setQ(e.target.value); setHi(0); }} className="h-9"
            onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (found.length) setHi((hi + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length); } else if (e.key === 'Enter' && found[hi]) add(found[hi].zone); else if (e.key === 'Escape' && q) { e.stopPropagation(); setQ(''); } }} />
          {q.trim() && (
            <div className="mt-1.5 rounded-xl border border-line-strong bg-elevated p-1">
              {found.map((z, i) => (
                <button key={z.zone} onMouseEnter={() => setHi(i)} onClick={() => add(z.zone)} className={cx('w-full flex items-center gap-2 px-3 h-9 rounded-lg text-left text-[13px]', i === hi && 'bg-accent text-accent-fg')}>
                  <span className="font-medium truncate">{cityOf(z.zone)}</span><span className={cx('text-[12px] truncate flex-1', i === hi ? 'opacity-80' : 'text-faint')}>{z.hint}</span>
                  <span className="tabular-nums text-[12.5px] whitespace-nowrap">{at.toLocaleTimeString([], { timeZone: z.zone, hour: 'numeric', minute: '2-digit', hour12: !use24h })}</span>
                </button>
              ))}
              {!found.length && <div className="px-3 py-2.5 text-[12.5px] text-muted">Nothing found. Try the largest city nearby.</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------- Alarms ---------- */
const DAY_NAMES = Array.from({ length: 7 }, (_, i) => new Date(2023, 0, 1 + i).toLocaleDateString([], { weekday: 'long' })); // 1 Jan 2023 was a Sunday
function daysText(days: number[]) {
  const s = [...days].sort().join('');
  return !s ? 'Once' : s === '0123456' ? 'Every day' : s === '12345' ? 'Weekdays' : s === '06' ? 'Weekends' : [...days].sort().map((d) => DAY_NAMES[d].slice(0, 3)).join(', ');
}

function Alarms() {
  const now = useNow(10_000);
  const use24h = useSettings((s) => s.use24h);
  const [data, setData] = useClock();
  const [time, setTime] = useState('07:30');
  const [label, setLabel] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const fresh = (a: Alarm) => ({ ...a, since: Date.now(), lastFired: undefined });
  const patch = (id: string, p: Partial<Alarm>) => setData((x) => ({ ...x, alarms: x.alarms.map((a) => (a.id === id ? ('label' in p ? { ...a, ...p } : fresh({ ...a, ...p })) : a)) }));
  const say = (a: Alarm) => { const n = nextRing(a, Date.now()); if (n) toast(`Rings in ${span(n - Date.now())}`); };
  const add = () => {
    if (!/^\d{2}:\d{2}$/.test(time)) return;
    const a: Alarm = { id: randomId(6), time, label: label.trim() || 'Alarm', days: [], enabled: true, since: Date.now() };
    setData((d) => ({ ...d, alarms: [...d.alarms, a] })); setLabel(''); say(a);
  };
  const remove = (a: Alarm) => { setData((x) => ({ ...x, alarms: x.alarms.filter((y) => y.id !== a.id) })); toastUndo('Alarm deleted', () => setData((x) => (x.alarms.some((y) => y.id === a.id) ? x : { ...x, alarms: [...x.alarms, a] }))); };
  const list = [...data.alarms].sort((a, b) => a.time.localeCompare(b.time));
  const next = list.map((a) => nextRing(a, now.getTime())).filter((n): n is number => n !== null).sort((a, b) => a - b)[0];
  return (
    <div className="p-5 max-w-[520px] mx-auto space-y-3">
      <form onSubmit={(e) => { e.preventDefault(); add(); }} className="rounded-2xl bg-hover border border-line p-3 flex gap-2 flex-wrap">
        <Input type="time" aria-label="Time" value={time} onChange={(e) => setTime(e.target.value)} className="!w-32 h-9 text-[15px]" />
        <Input value={label} aria-label="Label" onChange={(e) => setLabel(e.target.value)} placeholder="Label" className="h-9 !w-auto flex-1 min-w-[110px]" />
        <Button type="submit" variant="primary" icon={Plus} className="h-9">Add</Button>
      </form>
      {next && <div className="text-[12.5px] text-muted px-1">Next alarm in {span(next - now.getTime())}. AetherOS has to be open and unlocked for it to ring.</div>}
      {!list.length && <div className="text-center text-[13px] text-muted py-10 max-w-xs mx-auto">No alarms yet. They ring while AetherOS is open, even with Clock closed.</div>}
      {list.map((a) => (
        <div key={a.id} className={cx('rounded-2xl border border-line px-4 py-3 flex items-center gap-2 transition-colors', a.enabled && 'bg-hover')}>
          <div className={cx('flex-1 min-w-0 transition-opacity', !a.enabled && 'opacity-55')}>
            {editing === a.id
              ? <Input type="time" autoFocus aria-label="Alarm time" defaultValue={a.time} onBlur={(e) => { setEditing(null); if (/^\d{2}:\d{2}$/.test(e.target.value) && e.target.value !== a.time) { patch(a.id, { time: e.target.value, enabled: true }); say({ ...a, time: e.target.value, enabled: true }); } }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.value = a.time; e.currentTarget.blur(); } }} className="!w-36 h-9 text-[20px] font-semibold" />
              : <button title="Change the time" onClick={() => setEditing(a.id)} className="text-[30px] font-semibold tabular-nums leading-tight rounded-lg -mx-1.5 px-1.5 hover:bg-active">{formatHm(a.time, use24h)}</button>}
            <input value={a.label} aria-label="Alarm label" onChange={(e) => patch(a.id, { label: e.target.value })} className="block w-full bg-transparent outline-none text-[12.5px] text-muted focus:text-fg truncate" />
            <div className="flex gap-1 pointer-coarse:gap-0.5 mt-2 items-center flex-wrap">
              {DAY_NAMES.map((d, i) => (
                <button key={i} aria-label={d} aria-pressed={a.days.includes(i)} title={d} onClick={() => patch(a.id, { days: a.days.includes(i) ? a.days.filter((z) => z !== i) : [...a.days, i] })}
                  className={cx('w-6 h-6 pointer-coarse:w-7 pointer-coarse:h-7 rounded-full text-[10.5px] font-semibold transition-colors', a.days.includes(i) ? 'bg-accent text-accent-fg' : 'bg-active text-muted hover:text-fg')}>{d[0]}</button>
              ))}
              <span className="text-[11.5px] text-muted ml-1.5 whitespace-nowrap">{daysText(a.days)}</span>
            </div>
          </div>
          <Switch label={`${a.label || 'Alarm'} on`} checked={a.enabled} onChange={(v) => { patch(a.id, { enabled: v }); if (v) say({ ...a, enabled: true }); }} />
          <IconButton icon={Trash2} size={14} label="Delete alarm" onClick={() => remove(a)} />
        </div>
      ))}
    </div>
  );
}

/* ---------- Stopwatch ---------- */
function Stopwatch() {
  // Kept with the rest of Clock's data, so it runs on through closing the window or reloading.
  const [data, setData] = useClock();
  const { start, acc, laps } = data.watch ?? { start: null, acc: 0, laps: [] };
  const put = (watch: ClockData['watch']) => setData((d) => ({ ...d, watch }));
  const [, force] = useState(0);
  useInterval(() => force((x) => x + 1), start ? 33 : null);
  const read = () => acc + (start ? Math.max(0, Date.now() - start) : 0), elapsed = read();
  const lapTimes = laps.map((l, i) => l - (laps[i - 1] ?? 0));
  const best = Math.min(...lapTimes), worst = Math.max(...lapTimes);
  const toggle = () => put(start ? { start: null, acc: read(), laps } : { start: Date.now(), acc, laps });
  const other = () => { if (start) put({ start, acc, laps: [...laps, read()] }); else put(undefined); };
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { root.current?.focus(); }, []);
  return (
    <div ref={root} tabIndex={-1} className="p-5 max-w-[460px] mx-auto flex flex-col items-center outline-none" onKeyDown={(e) => { if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return; if (e.key === ' ') { e.preventDefault(); toggle(); } else if (e.key.toLowerCase() === 'l' && start) other(); else if (e.key.toLowerCase() === 'r' && !start && elapsed) other(); }}>
      <div className={cx('font-semibold tabular-nums tracking-tight mt-6 font-mono whitespace-nowrap', elapsed >= 3_600_000 ? 'text-[42px]' : 'text-[56px]')}>{formatDuration(elapsed, true)}</div>
      <div className="flex gap-3 mt-6">
        <Button size="lg" icon={start ? Flag : RotateCcw} onClick={other} disabled={!start && !elapsed} className="w-28">{start ? 'Lap' : 'Reset'}</Button>
        <Button size="lg" variant={start ? 'danger' : 'primary'} icon={start ? Pause : Play} onClick={toggle} className="w-32">{start ? 'Stop' : elapsed ? 'Continue' : 'Start'}</Button>
      </div>
      <div className="w-full mt-7 text-[13.5px] tabular-nums font-mono">
        {start && laps.length > 0 && <div className="flex justify-between px-3 py-2 border-b border-line text-muted"><span>Lap {laps.length + 1}</span><span>{formatDuration(elapsed - laps[laps.length - 1], true)}</span></div>}
        {lapTimes.map((t, i) => ({ t, i })).reverse().map(({ t, i }) => (
          <div key={i} className={cx('flex gap-3 px-3 py-2 border-b border-line', laps.length > 2 && t === best && 'text-success', laps.length > 2 && t === worst && 'text-danger')}>
            <span className="flex-1">Lap {i + 1}{laps.length > 2 && (t === best ? <span className="font-sans text-[11px]"> · fastest</span> : t === worst ? <span className="font-sans text-[11px]"> · slowest</span> : null)}</span><span>{formatDuration(t, true)}</span><span className="text-faint w-[84px] text-right">{formatDuration(laps[i], true)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------- Timers ---------- */
function Ring({ part, size, stroke, color = 'var(--accent)', children }: { part: number; size: number; stroke: number; color?: string; children: React.ReactNode }) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r;
  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} className="w-full h-full -rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0, Math.min(1, part)))} style={{ transition: 'stroke-dashoffset 1s linear' }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  );
}
const num = (v: string, max: number) => Math.min(max, Math.max(0, Math.floor(Number(v)) || 0));

function Timers() {
  const list = useTimers((s) => s.timers);
  useTimers((s) => s.tick);
  const use24h = useSettings((s) => s.use24h);
  const [h, setH] = useState(0);
  const [m, setM] = useState(5);
  const [s, setS] = useState(0);
  const [label, setLabel] = useState('');
  const total = (h * 3600 + m * 60 + s) * 1000;
  const begin = () => { if (!total) return; timers.add(total, label.trim() || [h && `${h} h`, m && `${m} min`, s && `${s} s`].filter(Boolean).join(' ')); setLabel(''); };
  return (
    <div className="p-5 max-w-[540px] mx-auto space-y-4">
      <form onSubmit={(e) => { e.preventDefault(); begin(); }} className="rounded-2xl bg-hover border border-line p-3 space-y-3">
        <div className="flex gap-2 items-center flex-wrap">
          {([['hours', 'h', h, setH, 99], ['minutes', 'min', m, setM, 59], ['seconds', 's', s, setS, 59]] as const).map(([name, unit, v, set, max]) => (
            <label key={name} className="flex items-center gap-1.5 text-muted text-[13px]"><Input type="number" inputMode="numeric" aria-label={name} min={0} max={max} value={String(v)} onFocus={(e) => e.target.select()} onChange={(e) => set(num(e.target.value, max))} className="!w-14 h-9 text-center text-[15px] text-fg" />{unit}</label>
          ))}
          <Input value={label} aria-label="Label" onChange={(e) => setLabel(e.target.value)} placeholder="Label" className="h-9 !w-auto flex-1 min-w-[110px]" />
          <Button type="submit" variant="primary" icon={Play} disabled={!total} className="h-9">Start</Button>
        </div>
        <div className="flex gap-1.5 flex-wrap">{[1, 3, 5, 10, 15, 25, 30, 60].map((p) => <button type="button" key={p} onClick={() => timers.add(p * 60_000, p === 60 ? '1 hour' : `${p} min`)} className="h-7 px-3 rounded-full bg-active hover:bg-line-strong text-[12px] font-medium">{p === 60 ? '1 h' : `${p} min`}</button>)}</div>
      </form>
      {!list.length && <div className="text-center text-[13px] text-muted py-8">Timers keep running when Clock is closed.</div>}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
        {list.map((t) => {
          const left = t.endsAt ? Math.max(0, t.endsAt - Date.now()) : t.remaining, text = formatDuration(t.endsAt ? left + 999 : left);
          return (
            <div key={t.id} className="relative rounded-2xl bg-hover border border-line p-4 flex flex-col items-center">
              <IconButton icon={X} size={13} label={`Remove ${t.label}`} className="absolute top-1.5 right-1.5 w-7 h-7" onClick={() => { timers.remove(t.id); if (left < t.duration) toastUndo('Timer removed', () => useTimers.setState((x) => (x.timers.some((y) => y.id === t.id) ? x : { timers: [...x.timers, t] }))); }} />
              <Ring part={left / t.duration} size={128} stroke={6}><div className={cx('font-semibold tabular-nums', text.length > 6 ? 'text-[19px]' : 'text-[23px]')}>{text}</div><div className="text-[11px] text-muted h-4">{t.endsAt ? formatHm(new Date(t.endsAt).toTimeString().slice(0, 5), use24h) : left < t.duration ? 'Paused' : ''}</div></Ring>
              <div className="text-[12.5px] text-muted mt-2 truncate max-w-full">{t.label}</div>
              <div className="flex gap-1.5 mt-2">
                <IconButton icon={RotateCcw} label="Reset" onClick={() => timers.reset(t.id)} />
                <IconButton icon={t.endsAt ? Pause : Play} label={t.endsAt ? 'Pause' : 'Start'} active onClick={() => timers.toggle(t.id)} />
                <button onClick={() => timers.extend(t.id, 60_000)} aria-label="Add a minute" className="h-8 px-2 rounded-lg text-[12px] font-medium text-muted hover:text-fg hover:bg-hover">+1 min</button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ---------- Focus ---------- */
function FocusTab() {
  const f = useTimers((s) => s.focus);
  useTimers((s) => s.tick);
  const [data, setData] = useClock();
  const [focusMin, breakMin] = data.focus ?? [25, 5];
  const idle = f.phase === 'idle';
  const total = (f.phase === 'break' ? f.breakMin : f.focusMin) * 60_000;
  const left = idle ? focusMin * 60_000 : f.paused ? f.remaining : Math.max(0, f.endsAt - Date.now());
  const color = f.phase === 'break' ? 'var(--success)' : 'var(--accent)';
  const set = (a: number, b: number) => setData((d) => ({ ...d, focus: [a, b] }));
  return (
    <div className="p-5 flex flex-col items-center">
      <Ring part={idle ? 1 : left / total} size={240} stroke={10} color={color}>
        <div className="text-[12px] uppercase tracking-widest font-semibold" style={{ color }}>{idle ? 'Ready' : f.paused ? 'Paused' : f.phase === 'focus' ? 'Focus' : 'Break'}</div>
        <div className={cx('font-semibold tabular-nums tracking-tight leading-tight', left >= 3_600_000 ? 'text-[42px]' : 'text-[54px]')}>{formatDuration(idle || f.paused ? left : left + 999)}</div>
        {!idle && f.round > 0 && <div className="text-[12px] text-muted">Session {f.round}</div>}
      </Ring>
      {idle ? (
        <>
          <div className="flex gap-1.5 mt-5">{[[25, 5], [50, 10], [90, 20]].map(([a, b]) => <button key={a} aria-pressed={focusMin === a && breakMin === b} onClick={() => set(a, b)} className={cx('h-7 px-3 rounded-full text-[12px] font-medium', focusMin === a && breakMin === b ? 'bg-accent/15 text-accent' : 'bg-hover hover:bg-active')}>{a} / {b}</button>)}</div>
          <div className="flex gap-4 mt-4 text-[12.5px] text-muted items-center flex-wrap justify-center">
            <label className="flex items-center gap-2">Focus <Input type="number" min={1} max={180} value={String(focusMin)} onFocus={(e) => e.target.select()} onChange={(e) => set(Math.max(1, num(e.target.value, 180)), breakMin)} className="!w-16 h-8 text-center" /> min</label>
            <label className="flex items-center gap-2">Break <Input type="number" min={1} max={60} value={String(breakMin)} onFocus={(e) => e.target.select()} onChange={(e) => set(focusMin, Math.max(1, num(e.target.value, 60)))} className="!w-16 h-8 text-center" /> min</label>
          </div>
          <Button size="lg" variant="primary" icon={Play} className="mt-5 w-48" onClick={() => timers.startFocus(focusMin, breakMin)}>Start focusing</Button>
          <p className="text-[12px] text-muted mt-4 max-w-sm text-center">Do Not Disturb turns on while you focus, then goes back to how it was.</p>
        </>
      ) : (
        <div className="flex gap-3 mt-6">
          <Button size="lg" icon={f.paused ? Play : Pause} onClick={() => timers.pauseFocus()}>{f.paused ? 'Resume' : 'Pause'}</Button>
          <Button size="lg" variant="danger" icon={X} onClick={() => timers.stopFocus()}>End</Button>
        </div>
      )}
    </div>
  );
}
