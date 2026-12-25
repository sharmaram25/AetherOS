import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, Trash2, Upload, Download, MapPin, Bell, CalendarDays, X, Repeat as RepeatIcon, Search, Circle, MoreHorizontal, Pencil, Copy } from 'lucide-react';
import type { AppProps } from '../kernel/registry';
import { useAppData } from '../kernel/appdata';
import { CALENDAR_DEFAULT, type CalendarData, type CalEvent } from '../kernel/scheduler';
import { addDays, daysBetween, expand, parseYmd, sortDay, startsBetween, ymd, REPEAT_LABEL, type Occurrence, type Repeat } from '../lib/recur';
import { formatIcs, icsUid, parseIcs } from '../lib/ics';
import { formatHm } from '../lib/format';
import { track } from '../lib/gesture';
import { at, rectOf } from '../lib/display';
import { randomId } from '../kernel/crypto';
import { useNav } from '../kernel/router';
import { useSettings } from '../kernel/settings';
import { vfs } from '../kernel/vfs';
import { wm } from '../kernel/windows';
import { dialog } from '../kernel/dialog';
import { toast, toastUndo } from '../kernel/notify';
import { pickHostFiles, downloadBlob } from '../kernel/launcher';
import { Button, IconButton, Input, Textarea, Segmented, Select, Switch, cx, useNow, openMenu, type MenuItem } from '../ui';
import { useWidth } from '../ui/split';

const COLORS = ['#6366f1', '#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#0ea5e9', '#a855f7', '#ec4899'];
const COLOR_NAMES = ['Indigo', 'Red', 'Orange', 'Yellow', 'Green', 'Teal', 'Blue', 'Purple', 'Pink'];
const HOUR_H = 48;
const REMIND = [['none', 'No reminder'], ['0', 'At start time'], ['5', '5 minutes before'], ['10', '10 minutes before'], ['30', '30 minutes before'], ['60', '1 hour before'], ['1440', '1 day before'], ['10080', '1 week before']] as const;

type Occ = Occurrence<CalEvent>;
type View = 'month' | 'week' | 'agenda';
interface TaskLite { id: string; title: string; due?: string; status: string }
/** An event being edited, and which repeat of it was opened. */
interface Editing { ev: CalEvent; from: string | null }

const minutes = (t?: string) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : 0);
const hm = (m: number) => { const x = Math.max(0, Math.min(1439, Math.round(m))); return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
const fmt = (d: string, o: Intl.DateTimeFormatOptions) => parseYmd(d).toLocaleDateString([], o);
/** 0 = Sunday. Follows the person's region where the browser knows it. */
const WEEK_START = (() => {
  try {
    const l = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    return ((l.getWeekInfo?.() ?? l.weekInfo)?.firstDay ?? 7) % 7;
  } catch { return 0; }
})();
const weekOf = (d: string) => addDays(d, -((parseYmd(d).getDay() - WEEK_START + 7) % 7));
const isTyping = (e: React.KeyboardEvent) => (e.target as HTMLElement).closest('input, textarea, select');

/** Where a timed event sits within one day, in minutes. */
const span = (o: Occ): [number, number] => {
  const s = o.first ? minutes(o.event.start) : 0;
  const e = o.last ? minutes(o.event.end) || s + 60 : 1440;
  return [s, Math.max(s + 20, e)];
};

export default function Calendar({ win }: AppProps) {
  const now = useNow(30_000);
  const today = ymd(now);
  const [data, setData] = useAppData<CalendarData>('calendar', CALENDAR_DEFAULT);
  const [tasks] = useAppData<{ tasks: TaskLite[] }>('tasks', { tasks: [] });
  const [view, setView] = useState<View>('month');
  const [cursor, setCursor] = useState<string>(() => win.data?.date ?? today);
  const [selDate, setSelDate] = useState(cursor);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [ref, width] = useWidth<HTMLDivElement>();
  const narrow = width > 0 && width < 680;
  const weekDays = width > 0 && width < 560 ? 3 : 7;

  const goTo = (d: string) => { setCursor(d); setSelDate(d); };
  useEffect(() => {
    if (win.data?.date) goTo(win.data.date);
    if (win.data?.path && /\.ics$/i.test(win.data.path)) vfs.readText(win.data.path).then(importIcs, (e) => toast('That calendar file could not be read', 'error', (e as Error).message));
  }, [win.data?._n]); // eslint-disable-line react-hooks/exhaustive-deps
  useNav(win.id, { view, cursor }, (to) => { setView(to.view); goTo(to.cursor); }, cursor === today ? undefined : cursor);

  const first = view === 'week' ? (weekDays === 7 ? weekOf(cursor) : cursor) : weekOf(cursor.slice(0, 8) + '01');
  const byDate = useMemo(() => expand(data.events, first, addDays(first, 41)), [data.events, first]);
  const dayOf = (d: string) => sortDay(byDate.get(d) ?? expand(data.events, d, d).get(d));
  const due = useMemo(() => {
    const m = new Map<string, TaskLite[]>();
    for (const t of tasks.tasks) if (t.due && t.status !== 'done') m.set(t.due, [...(m.get(t.due) ?? []), t]);
    return m;
  }, [tasks.tasks]);

  /* ---------- Changing events ---------- */
  const commit = (change: (e: CalEvent[]) => CalEvent[], undoTitle?: string) => {
    const before = data.events, after = change(before);
    setData((d) => ({ ...d, events: change(d.events) }));
    if (!undoTitle) return;
    // Undo touches only the events this change touched, so later edits elsewhere survive it.
    const old = new Map(before.map((e) => [e.id, e])), now = new Map(after.map((e) => [e.id, e]));
    const touched = new Set([...old.keys(), ...now.keys()].filter((id) => old.get(id) !== now.get(id)));
    toastUndo(undoTitle, () => setData((d) => ({ ...d, events: [...d.events.filter((e) => !touched.has(e.id)), ...before.filter((e) => touched.has(e.id))] })));
  };

  const blank = (date = selDate, start?: string, end?: string): Editing => {
    const h = now.getHours() + 1;
    const s = start ?? hm(Math.min(23, h) * 60);
    return { from: null, ev: { id: randomId(10), title: '', date, allDay: !start && view === 'month', start: s, end: end ?? hm(minutes(s) + 60), color: COLORS[0], remind: 10 } };
  };
  const newEvent = (date?: string, start?: string, end?: string) => setEditing(blank(date, start, end));
  const edit = (o: Occ) => setEditing({
    from: o.start,
    ev: { ...o.event, date: o.start, endDate: o.event.endDate ? addDays(o.start, daysBetween(o.event.date, o.event.endDate)) : undefined },
  });

  /** Which repeats a change applies to. Null = never mind. */
  const scope = async (master: CalEvent, start: string, verb: string, rule = false): Promise<'one' | 'following' | 'all' | null> => {
    if (!master.repeat) return 'all';
    const choices = [
      ...(rule ? [] : [{ id: 'one', label: 'Only this one' }]),
      ...(start > startsBetween(master, master.date, start)[0] ? [{ id: 'following', label: 'This and later' }] : []),
      { id: 'all', label: 'Every one', variant: 'primary' as const },
    ];
    if (choices.length === 1) return 'all';
    return dialog.choice({ title: `${verb} a repeating event`, message: `“${master.title}” repeats ${REPEAT_LABEL[master.repeat].toLowerCase()}. What should change?`, choices }) as Promise<'one' | 'following' | 'all' | null>;
  };

  const save = async (next: CalEvent, from: string | null, undoTitle?: string): Promise<boolean> => {
    const clean: CalEvent = { ...next, notifiedFor: undefined };
    if (clean.endDate && clean.endDate <= clean.date) delete clean.endDate;
    if (!clean.repeat) { delete clean.until; delete clean.skip; }
    if (clean.until && clean.until < clean.date) clean.until = clean.date;
    const master = data.events.find((e) => e.id === next.id);
    if (!master || from === null) { commit((l) => [...l.filter((e) => e.id !== clean.id), clean], undoTitle); return true; }
    const which = await scope(master, from, undoTitle ? 'Move' : 'Change', clean.repeat !== master.repeat || clean.until !== master.until);
    if (!which) return false;
    const shift = daysBetween(from, clean.date);
    const all: CalEvent = {
      ...clean,
      date: addDays(master.date, shift),
      endDate: clean.endDate ? addDays(master.date, shift + daysBetween(clean.date, clean.endDate)) : undefined,
      skip: clean.repeat ? clean.skip?.map((d) => addDays(d, shift)) : undefined,
      until: clean.until && clean.until === master.until ? addDays(clean.until, Math.max(0, shift)) : clean.until,
    };
    if (!master.repeat) commit((l) => l.map((e) => (e.id === master.id ? clean : e)), undoTitle);
    else if (which === 'all') commit((l) => l.map((e) => (e.id === master.id ? all : e)), undoTitle);
    else if (which === 'one') {
      const single: CalEvent = { ...clean, id: randomId(10), uid: undefined, repeat: undefined, until: undefined, skip: undefined };
      commit((l) => [...l.map((e) => (e.id === master.id ? { ...e, skip: [...(e.skip ?? []), from] } : e)), single], undoTitle);
    } else {
      const later: CalEvent = { ...clean, id: randomId(10), uid: undefined, skip: clean.skip?.filter((d) => d > from).map((d) => addDays(d, shift)) };
      commit((l) => [...l.map((e) => (e.id === master.id ? { ...e, until: addDays(from, -1) } : e)), later], undoTitle);
    }
    return true;
  };

  const remove = async (ev: CalEvent, from: string) => {
    const master = data.events.find((e) => e.id === ev.id);
    if (!master) return;
    const which = await scope(master, from, 'Delete');
    if (!which) return;
    const title = `Deleted “${master.title}”`;
    if (which === 'all') commit((l) => l.filter((e) => e.id !== master.id), title);
    else if (which === 'one') commit((l) => l.map((e) => (e.id === master.id ? { ...e, skip: [...(e.skip ?? []), from] } : e)), title);
    else commit((l) => l.map((e) => (e.id === master.id ? { ...e, until: addDays(from, -1) } : e)), title);
    setEditing(null);
  };

  /** Move one occurrence so that the day that was grabbed lands on `day`. */
  const moveTo = (o: Occ, day: string, start?: string) => {
    const shift = daysBetween(o.day, day);
    if (!shift && (start === undefined || start === o.event.start)) return;
    const e = o.event;
    const date = addDays(o.start, shift);
    const next: CalEvent = { ...e, date, endDate: e.endDate ? addDays(date, daysBetween(e.date, e.endDate)) : undefined };
    if (start !== undefined) {
      const days = e.endDate ? daysBetween(e.date, e.endDate) : 0;
      const end = minutes(start) + Math.max(0, days * 1440 + minutes(e.end) - minutes(e.start));
      next.start = start;
      next.end = days ? hm(end % 1440) : hm(end);
      if (days) next.endDate = addDays(date, Math.floor(end / 1440));
    }
    void save(next, o.start, `Moved “${e.title}” to ${fmt(day, { weekday: 'short', month: 'short', day: 'numeric' })}`);
  };
  const resizeTo = (o: Occ, end: string) => { if (end !== o.event.end) void save({ ...o.event, date: o.start, end }, o.start, `“${o.event.title}” now ends at ${formatHm(end, useSettings.getState().use24h)}`); };

  const menu = (e: React.MouseEvent, o: Occ) => openMenu(e, [
    { label: 'Edit…', icon: Pencil, onClick: () => edit(o) },
    { label: 'Duplicate', icon: Copy, onClick: () => commit((l) => [...l, { ...o.event, id: randomId(10), uid: undefined, notifiedFor: undefined, date: o.start, endDate: o.event.endDate ? addDays(o.start, daysBetween(o.event.date, o.event.endDate)) : undefined, repeat: undefined, until: undefined, skip: undefined }], 'Event duplicated') },
    { label: 'Tomorrow', icon: ChevronRight, onClick: () => moveTo(o, addDays(o.day, 1)) },
    { separator: true },
    { label: 'Delete', icon: Trash2, danger: true, onClick: () => void remove(o.event, o.start) },
  ]);

  /* ---------- Files ---------- */
  function importIcs(text: string) {
    const { events, simplified } = parseIcs(text);
    if (!events.length) { toast('No events found in that file', 'warn'); return; }
    let added = 0, updated = 0;
    const known = new Map(data.events.map((e) => [icsUid(e), e]));
    const incoming = new Map<string, CalEvent>();
    for (const e of events) {
      const had = e.uid ? known.get(e.uid) : undefined;
      if (had) updated++; else added++;
      const id = had?.id ?? randomId(10);
      const next: CalEvent = { ...e, id, uid: had ? had.uid : e.uid, color: had?.color ?? COLORS[added % COLORS.length], remind: had ? had.remind : e.allDay ? null : 10 };
      incoming.set(id, next);
      if (e.uid) known.set(e.uid, next);
    }
    goTo(events.map((e) => e.date).sort().find((d) => d >= today) ?? events[0].date);
    commit((l) => [...l.filter((e) => !incoming.has(e.id)), ...incoming.values()], `${added ? `Imported ${added} event${added === 1 ? '' : 's'}` : ''}${added && updated ? ', ' : ''}${updated ? `${added ? 'updated' : 'Updated'} ${updated}` : ''}`);
    if (simplified) toast(`${simplified} event${simplified === 1 ? ' repeats' : 's repeat'} in a way Calendar can't show`, 'warn', 'Only the first date was imported for those.');
  }
  const importFile = async () => { const [f] = await pickHostFiles({ accept: '.ics,text/calendar', multiple: false }); if (f) importIcs(await f.text()); };
  const exportFile = () => {
    if (!data.events.length) { toast('There are no events to export', 'warn'); return; }
    downloadBlob(new Blob([formatIcs(data.events)], { type: 'text/calendar' }), 'aether-calendar.ics');
  };

  /* ---------- Moving around ---------- */
  const step = (dir: number) => {
    if (view === 'month') {
      const d = parseYmd(cursor.slice(0, 8) + '01');
      d.setMonth(d.getMonth() + dir);
      const next = ymd(d);
      setCursor(next);
      setSelDate(next.slice(0, 7) === today.slice(0, 7) ? today : next);
    } else goTo(addDays(cursor, dir * (view === 'week' ? weekDays : 7)));
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (editing || isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    const move = view === 'month' ? ({ arrowleft: -1, arrowright: 1, arrowup: -7, arrowdown: 7 } as Record<string, number>)[k] : undefined;
    if (move !== undefined) { const d = addDays(selDate, move); setSelDate(d); if (d.slice(0, 7) !== cursor.slice(0, 7)) setCursor(d); }
    else if (k === 'pageup' || (view !== 'month' && k === 'arrowleft')) step(-1);
    else if (k === 'pagedown' || (view !== 'month' && k === 'arrowright')) step(1);
    else if (k === 't') goTo(today);
    else if (k === 'm') setView('month');
    else if (k === 'w') setView('week');
    else if (k === 'a') setView('agenda');
    else if (k === 'n' || (k === 'enter' && e.target === e.currentTarget)) newEvent();
    else return;
    e.preventDefault();
  };

  const title = view === 'week'
    ? (() => { const e = addDays(first, weekDays - 1); return `${fmt(first, { month: 'short', day: 'numeric' })} – ${fmt(e, { month: first.slice(0, 7) === e.slice(0, 7) ? undefined : 'short', day: 'numeric' })}`; })()
    : fmt(cursor, { month: narrow ? 'short' : 'long', year: 'numeric' });

  const files: MenuItem[] = [
    { label: 'Import .ics…', icon: Upload, onClick: () => void importFile() },
    { label: 'Export .ics', icon: Download, onClick: exportFile },
  ];
  const selected = dayOf(selDate);

  return (
    <div ref={ref} className="h-full flex flex-col outline-none" tabIndex={-1} onKeyDown={onKey}>
      <div className="shrink-0 flex flex-wrap items-center gap-x-1.5 gap-y-1 px-3 py-2 border-b border-line">
        <div className="text-[17px] font-semibold truncate min-w-[104px] mr-auto" aria-live="polite">{title}</div>
        <div className="flex items-center gap-0.5">
          <IconButton icon={ChevronLeft} onClick={() => step(-1)} label="Previous" />
          <Button size="sm" onClick={() => goTo(today)}>Today</Button>
          <IconButton icon={ChevronRight} onClick={() => step(1)} label="Next" />
        </div>
        <Segmented size="sm" value={view} onChange={(v) => { setView(v); if (v !== 'month') setCursor(selDate); }} options={[{ value: 'month', label: 'Month' }, { value: 'week', label: weekDays === 3 ? '3 days' : 'Week' }, { value: 'agenda', label: 'Agenda' }]} />
        <IconButton icon={MoreHorizontal} label="Import and export" onClick={(e) => openMenu(e, files)} />
        <Button size="sm" variant="primary" icon={Plus} onClick={() => newEvent()}>{narrow ? 'New' : 'New event'}</Button>
      </div>
      <div className={cx('flex-1 flex min-h-0', narrow && 'flex-col')}>
        <div className={cx('min-w-0 min-h-0 flex flex-col', narrow && view === 'month' ? 'shrink-0' : 'flex-1')}>
          {view === 'month' && <MonthGrid first={first} month={cursor.slice(0, 7)} today={today} selDate={selDate} byDate={byDate} due={due} compact={narrow} onSelect={setSelDate} onNew={newEvent} onEdit={edit} onMenu={menu} onMove={moveTo} />}
          {view === 'week' && <WeekGrid first={first} days={weekDays} today={today} now={now} byDate={byDate} onNew={newEvent} onEdit={edit} onMenu={menu} onMove={moveTo} onResize={resizeTo} onDay={(d) => { goTo(d); setView('month'); }} />}
          {view === 'agenda' && <Agenda events={data.events} from={cursor} today={today} due={due} onEdit={edit} onMenu={menu} onNew={() => newEvent()} />}
        </div>
        {view === 'month' && (
          <div className={cx('flex flex-col min-h-0', narrow ? 'flex-1 border-t border-line' : 'w-[260px] shrink-0 border-l border-line')}>
            <div className={cx('border-b border-line flex items-baseline', narrow ? 'px-4 py-2 gap-2' : 'p-4 flex-col')}>
              <div className="text-[12px] text-accent font-semibold uppercase tracking-wide">{fmt(selDate, { weekday: 'long' })}</div>
              <div className={cx('font-semibold', narrow ? 'text-[15px]' : 'text-[22px]')}>{fmt(selDate, { month: 'long', day: 'numeric' })}</div>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
              {!selected.length && !due.has(selDate) && <div className="text-center text-[12.5px] text-faint py-8">Nothing planned</div>}
              {selected.map((o) => <EventCard key={o.event.id + o.start} o={o} onClick={() => edit(o)} onMenu={(e) => menu(e, o)} />)}
              {due.get(selDate)?.map((t) => <TaskLine key={t.id} t={t} />)}
            </div>
            {!narrow && <div className="p-2 border-t border-line"><Button className="w-full" icon={Plus} onClick={() => newEvent()}>Add event</Button></div>}
          </div>
        )}
      </div>
      {editing && (
        <EventEditor key={editing.ev.id + editing.from} ev={editing.ev} isNew={editing.from === null}
          onSave={async (e) => { if (await save(e, editing.from)) { setEditing(null); setSelDate(e.date); if (view === 'month') setCursor(e.date); } }}
          onDelete={() => void remove(editing.ev, editing.from!)} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

function useTimeText() {
  const h24 = useSettings((s) => s.use24h);
  return (o: Occ) => {
    const e = o.event;
    if (e.allDay || (!o.first && !o.last)) return 'All day';
    if (!o.first) return `Until ${formatHm(e.end, h24)}`;
    if (!o.last) return `From ${formatHm(e.start, h24)}`;
    return `${formatHm(e.start, h24)}${e.end && e.end !== e.start ? ` – ${formatHm(e.end, h24)}` : ''}`;
  };
}

function EventCard({ o, onClick, onMenu }: { o: Occ; onClick: () => void; onMenu: (e: React.MouseEvent) => void }) {
  const e = o.event;
  const text = useTimeText();
  return (
    <button onClick={onClick} onContextMenu={onMenu} className="w-full flex gap-2.5 p-2.5 rounded-xl text-left transition-[filter] hover:brightness-110" style={{ background: e.color + '1c' }}>
      <span className="w-1 rounded-full shrink-0" style={{ background: e.color }} />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium truncate">{e.title}</div>
        <div className="text-[11.5px] text-muted truncate">{text(o)}{e.location ? ` · ${e.location}` : ''}</div>
      </div>
      {e.repeat && <RepeatIcon size={12} className="text-faint shrink-0 mt-1" aria-label="Repeats" />}
    </button>
  );
}

function TaskLine({ t }: { t: TaskLite }) {
  return (
    <button onClick={() => wm.open('tasks', { task: t.id })} className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left hover:bg-hover">
      <Circle size={14} className="text-muted shrink-0" />
      <span className="text-[13px] truncate flex-1">{t.title}</span>
      <span className="text-[11px] text-faint">Task due</span>
    </button>
  );
}

/** Rows of a week, so that an event over several days keeps the same row on each of them. */
function layWeek(days: string[], byDate: Map<string, Occ[]>): (Occ | undefined)[][] {
  const rows: (Occ | undefined)[][] = days.map(() => []);
  days.forEach((d, i) => {
    const list = sortDay(byDate.get(d)).sort((a, b) => Number(a.first && a.last) - Number(b.first && b.last));
    for (const o of list) {
      if (i > 0 && !o.first) continue; // placed from the first day it's visible on
      const n = o.first && o.last ? 1 : days.slice(i).filter((x) => byDate.get(x)?.some((y) => y.event === o.event && y.start === o.start)).length;
      let lane = 0;
      while (rows.slice(i, i + n).some((r) => r[lane])) lane++;
      for (let k = 0; k < n; k++) rows[i + k][lane] = byDate.get(days[i + k])!.find((y) => y.event === o.event && y.start === o.start);
    }
  });
  return rows;
}

function MonthGrid({ first, month, today, selDate, byDate, due, compact, onSelect, onNew, onEdit, onMenu, onMove }: {
  first: string; month: string; today: string; selDate: string; byDate: Map<string, Occ[]>; due: Map<string, TaskLite[]>; compact: boolean;
  onSelect: (d: string) => void; onNew: (d: string) => void; onEdit: (o: Occ) => void; onMenu: (e: React.MouseEvent, o: Occ) => void; onMove: (o: Occ, d: string) => void;
}) {
  const h24 = useSettings((s) => s.use24h);
  const drag = useRef<Occ | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(3);
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const read = () => setFits(Math.max(1, Math.floor((el.clientHeight / 6 - 32) / 21)));
    const ro = new ResizeObserver(read);
    ro.observe(el);
    read();
    return () => ro.disconnect();
  }, []);
  const weeks = Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, i) => addDays(first, w * 7 + i)));

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="grid grid-cols-7 border-b border-line">{weeks[0].map((d) => <div key={d} className={cx('h-7 flex items-center px-3 text-[11.5px] font-medium text-muted', compact ? 'justify-center' : 'justify-end')}>{fmt(d, { weekday: compact ? 'narrow' : 'short' })}</div>)}</div>
      <div ref={grid} role="grid" aria-label="Month" className="flex-1 grid grid-rows-6 min-h-0">
        {weeks.map((days) => {
          const lanes = compact ? [] : layWeek(days, byDate);
          return (
            <div key={days[0]} role="row" className="grid grid-cols-7 min-h-0">
              {days.map((d, i) => {
                const all = byDate.get(d) ?? [];
                const inMonth = d.slice(0, 7) === month;
                const row = lanes[i] ?? [];
                // One line is kept for "+2 more" when they don't all fit.
                const room = row.length > fits ? Math.max(0, fits - 1) : fits;
                const hidden = row.slice(room).filter(Boolean).length;
                const cell = cx('w-6 h-6 flex items-center justify-center rounded-full text-[12px] tabular-nums', d === today ? 'bg-accent text-accent-fg font-semibold' : !inMonth && 'text-faint');
                return (
                  <div key={d} role="gridcell" aria-selected={selDate === d} aria-label={`${fmt(d, { month: 'long', day: 'numeric' })}, ${all.length} event${all.length === 1 ? '' : 's'}`}
                    onClick={() => onSelect(d)} onDoubleClick={() => onNew(d)}
                    onContextMenu={(e) => { onSelect(d); openMenu(e, [{ label: 'New event', icon: Plus, onClick: () => onNew(d) }]); }}
                    onDragOver={(e) => { if (drag.current) { e.preventDefault(); setOver(d); } }}
                    onDragLeave={() => setOver((x) => (x === d ? null : x))}
                    onDrop={(e) => { e.preventDefault(); if (drag.current) onMove(drag.current, d); drag.current = null; setOver(null); }}
                    className={cx('border-b border-line min-h-0 overflow-hidden cursor-default transition-colors', i < 6 && !compact && 'border-r', compact ? 'h-12 flex flex-col items-center pt-1' : 'pt-1 flex flex-col gap-0.5', !inMonth && 'bg-hover/40',
                      over === d ? 'bg-accent/20' : selDate === d && 'bg-accent/12')}>
                    <div className={cx('flex', !compact && 'justify-end px-1')}><span className={cell}>{Number(d.slice(8))}</span></div>
                    {compact ? (
                      <div className="flex gap-0.5 mt-0.5 h-1.5">
                        {all.slice(0, 3).map((o) => <span key={o.event.id + o.start} className="w-1.5 h-1.5 rounded-full" style={{ background: o.event.color }} />)}
                        {all.length < 3 && due.has(d) && <span className="w-1.5 h-1.5 rounded-full border border-muted" />}
                      </div>
                    ) : (
                      <>
                        {row.slice(0, room).map((o, lane) => {
                          if (!o) return <div key={lane} className="h-[19px] shrink-0" />;
                          const e = o.event;
                          const bar = e.allDay || !o.first || !o.last;
                          return (
                            <button key={e.id + o.start} tabIndex={-1} title={e.title}
                              draggable onDragStart={(ev) => { drag.current = o; ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', ''); }} onDragEnd={() => { drag.current = null; setOver(null); }}
                              onClick={(ev) => { ev.stopPropagation(); onSelect(d); onEdit(o); }} onDoubleClick={(ev) => ev.stopPropagation()} onContextMenu={(ev) => { ev.stopPropagation(); onMenu(ev, o); }}
                              className={cx('h-[19px] shrink-0 text-left text-[11px] truncate px-1.5 font-medium hover:brightness-110', o.first && 'ml-1 rounded-l-md', o.last && 'mr-1 rounded-r-md')}
                              style={bar ? { background: `color-mix(in oklab, ${e.color} 88%, black)`, color: '#fff' } : { background: e.color + '26' }}>
                              {bar && !o.first && i > 0 ? '\u00a0' : <>{!bar && <span className="text-muted mr-1">{formatHm(e.start, h24, true)}</span>}{e.title}</>}
                            </button>
                          );
                        })}
                        {hidden > 0 && <span className="text-[10.5px] text-muted px-2.5">+{hidden} more</span>}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Side-by-side columns for events that overlap. */
function columns(list: Occ[]): Map<Occ, { col: number; of: number }> {
  const out = new Map<Occ, { col: number; of: number }>();
  let group: { o: Occ; col: number }[] = [], ends: number[] = [], groupEnd = -1;
  const flush = () => { group.forEach((g) => out.set(g.o, { col: g.col, of: ends.length })); group = []; ends = []; groupEnd = -1; };
  for (const o of [...list].sort((a, b) => span(a)[0] - span(b)[0] || span(b)[1] - span(a)[1])) {
    const [s, e] = span(o);
    if (s >= groupEnd) flush();
    let col = ends.findIndex((x) => x <= s);
    if (col < 0) col = ends.length;
    ends[col] = e;
    group.push({ o, col });
    groupEnd = Math.max(groupEnd, e);
  }
  flush();
  return out;
}

interface Ghost { day: string; from: number; to: number; o?: Occ; mode: 'new' | 'move' | 'resize' }

function WeekGrid({ first, days: count, today, now, byDate, onNew, onEdit, onMenu, onMove, onResize, onDay }: {
  first: string; days: number; today: string; now: Date; byDate: Map<string, Occ[]>; onNew: (d: string, from: string, to?: string) => void; onEdit: (o: Occ) => void;
  onMenu: (e: React.MouseEvent, o: Occ) => void; onMove: (o: Occ, d: string, start: string) => void; onResize: (o: Occ, end: string) => void; onDay: (d: string) => void;
}) {
  const h24 = useSettings((s) => s.use24h);
  const days = Array.from({ length: count }, (_, i) => addDays(first, i));
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [gutter, setGutter] = useState(0);
  const dragged = useRef(false);
  useLayoutEffect(() => {
    const el = scroller.current!;
    el.scrollTop = HOUR_H * 7.5;
    const read = () => setGutter(el.offsetWidth - el.clientWidth);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** Day and minute under the pointer. */
  const spot = (e: { clientX: number; clientY: number }) => {
    const r = rectOf(body.current!), p = at(e);
    return { day: days[Math.max(0, Math.min(count - 1, Math.floor(((p.x - r.left) / r.width) * count)))], min: Math.max(0, Math.min(1440, ((p.y - r.top) / HOUR_H) * 60)) };
  };

  const begin = (e: React.PointerEvent, mode: Ghost['mode'], o?: Occ) => {
    // With a finger, dragging scrolls; a long press opens the menu instead.
    if (e.button !== 0 || e.pointerType === 'touch') return;
    e.stopPropagation();
    dragged.current = false;
    const start = spot(e), origin = at(e);
    const grab = o ? start.min - span(o)[0] : 0;
    let g: Ghost | null = null;
    track(e, {
      move: (ev) => {
        const p = at(ev);
        if (!g && Math.hypot(p.x - origin.x, p.y - origin.y) < 5) return;
        dragged.current = true;
        const s = spot(ev);
        const snap = (m: number) => Math.round(m / 15) * 15;
        if (mode === 'new') { const a = Math.floor(start.min / 15) * 15, b = snap(s.min); g = { mode, day: start.day, from: Math.min(a, b), to: Math.max(a + 15, b) }; }
        else if (mode === 'resize') g = { mode, o, day: o!.day, from: span(o!)[0], to: Math.max(span(o!)[0] + 15, snap(s.min)) };
        else { const len = span(o!)[1] - span(o!)[0]; const from = Math.max(0, Math.min(1440 - Math.min(len, 1425), snap(s.min - grab))); g = { mode, o, day: s.day, from, to: from + len }; }
        setGhost(g);
        const r = rectOf(scroller.current!);
        if (p.y < r.top + 28) scroller.current!.scrollTop -= 12; else if (p.y > r.bottom - 28) scroller.current!.scrollTop += 12;
      },
      end: ({ cancelled }) => {
        setGhost(null);
        setTimeout(() => { dragged.current = false; }, 0);
        if (cancelled || !g) return;
        if (g.mode === 'new') onNew(g.day, hm(g.from), hm(g.to));
        else if (g.mode === 'resize') onResize(o!, hm(g.to));
        else onMove(o!, g.day, hm(g.from));
      },
    });
  };

  const allDay = (d: string) => sortDay(byDate.get(d)).filter((o) => o.event.allDay);
  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex border-b border-line pl-14 shrink-0 max-h-[40%] overflow-y-auto" style={{ paddingRight: gutter }}>
        {days.map((d) => (
          <div key={d} className="flex-1 px-1 py-1.5 border-l border-line min-w-0">
            <button onClick={() => onDay(d)} className="flex items-baseline gap-1.5 px-1 rounded-md hover:bg-hover max-w-full"><span className="text-[11.5px] text-muted truncate">{fmt(d, { weekday: 'short' })}</span><span className={cx('text-[16px] font-semibold tabular-nums', d === today && 'text-accent')}>{Number(d.slice(8))}</span></button>
            {allDay(d).map((o) => <button key={o.event.id + o.start} onClick={() => onEdit(o)} onContextMenu={(e) => onMenu(e, o)} className="block w-full text-left text-[11px] truncate px-1.5 py-0.5 rounded-md text-white mt-0.5" style={{ background: `color-mix(in oklab, ${o.event.color} 88%, black)` }}>{o.event.title}</button>)}
          </div>
        ))}
      </div>
      <div className="flex-1 overflow-y-auto overflow-x-hidden relative" ref={scroller}>
        <div className="flex relative" style={{ height: HOUR_H * 24 }}>
          <div className="w-14 shrink-0">
            {Array.from({ length: 24 }, (_, h) => <div key={h} className="text-[10.5px] text-faint text-right pr-2 relative -top-2" style={{ height: HOUR_H }}>{h ? formatHm(`${h}:00`, h24).replace(':00 ', ' ') : ''}</div>)}
          </div>
          <div ref={body} className="flex-1 flex min-w-0">
            {days.map((d) => {
              const list = (byDate.get(d) ?? []).filter((o) => !o.event.allDay && o.event.start);
              const cols = columns(list);
              return (
                <div key={d} className="flex-1 border-l border-line relative min-w-0" style={{ backgroundImage: `linear-gradient(to bottom, transparent ${HOUR_H - 1}px, var(--line) ${HOUR_H - 1}px)`, backgroundSize: `100% ${HOUR_H}px` }}
                  onPointerDown={(e) => begin(e, 'new')}
                  onDoubleClick={(e) => { const m = Math.floor(spot(e).min / 30) * 30; onNew(d, hm(Math.min(m, 1410))); }}
                  onContextMenu={(e) => { const m = Math.min(Math.floor(spot(e).min / 30) * 30, 1410); openMenu(e, [{ label: `New event at ${formatHm(hm(m), h24)}`, icon: Plus, onClick: () => onNew(d, hm(m)) }]); }}>
                  {list.map((o) => {
                    const [s, en] = span(o), e = o.event, { col, of } = cols.get(o)!;
                    const h = ((en - s) / 60) * HOUR_H - 2;
                    return (
                      <button key={e.id + o.start} onPointerDown={(ev) => { if (o.first) begin(ev, 'move', o); else ev.stopPropagation(); }} onClick={() => { if (!dragged.current) onEdit(o); }} onDoubleClick={(ev) => ev.stopPropagation()} onContextMenu={(ev) => { ev.stopPropagation(); onMenu(ev, o); }}
                        className={cx('absolute rounded-lg px-1.5 text-left overflow-hidden border-l-[3px] flex flex-col justify-start transition-[filter,opacity] hover:brightness-110', h > 30 ? 'py-1' : 'py-0', ghost?.o === o && 'opacity-30')}
                        style={{ top: (s / 60) * HOUR_H, height: h, left: `calc(${(col / of) * 100}% + 2px)`, width: `calc(${100 / of}% - 5px)`, background: `color-mix(in oklab, ${e.color} 24%, var(--elevated))`, borderColor: e.color }}>
                        <div className="text-[11.5px] font-semibold truncate w-full">{e.title}</div>
                        {h > 30 && <div className="text-[10.5px] text-muted truncate w-full">{o.first ? formatHm(e.start, h24, true) : '…'}–{o.last ? formatHm(e.end, h24, true) : '…'}{e.location ? ` · ${e.location}` : ''}</div>}
                        {o.first && o.last && <span onPointerDown={(ev) => begin(ev, 'resize', o)} className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize" />}
                      </button>
                    );
                  })}
                  {ghost?.day === d && (
                    <div className="absolute left-0.5 right-1 rounded-lg px-2 py-0.5 text-[11px] font-semibold text-white pointer-events-none z-20 shadow-lg" style={{ top: (ghost.from / 60) * HOUR_H, height: ((ghost.to - ghost.from) / 60) * HOUR_H - 2, background: (ghost.o?.event.color ?? COLORS[0]) + 'd0' }}>
                      {formatHm(hm(ghost.from), h24, true)}–{formatHm(hm(ghost.to), h24, true)}
                    </div>
                  )}
                  {d === today && <div className="absolute left-0 right-0 h-0.5 bg-danger pointer-events-none z-10" style={{ top: (nowMin / 60) * HOUR_H }}><div className="w-2 h-2 rounded-full bg-danger -mt-[3px] -ml-1" /></div>}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function Agenda({ events, from, today, due, onEdit, onMenu, onNew }: { events: CalEvent[]; from: string; today: string; due: Map<string, TaskLite[]>; onEdit: (o: Occ) => void; onMenu: (e: React.MouseEvent, o: Occ) => void; onNew: () => void }) {
  const [q, setQ] = useState('');
  const [months, setMonths] = useState(3);
  const s = q.trim().toLowerCase();
  const groups = useMemo(() => {
    const hit = s ? events.filter((e) => [e.title, e.location, e.notes].some((x) => x?.toLowerCase().includes(s))) : events;
    // Searching covers a year either side; otherwise it's what comes next.
    const start = s ? addDays(from, -365) : from, end = addDays(from, s ? 365 : months * 31);
    const m = expand(hit, start, end);
    const days = new Set(m.keys());
    if (!s) for (const d of due.keys()) if (d >= start && d <= end) days.add(d);
    return [...days].sort().map((d) => ({ d, list: sortDay(m.get(d)), tasks: s ? [] : due.get(d) ?? [] })).slice(0, 400);
  }, [events, from, s, months, due]);
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-4 pt-3 w-full max-w-[720px] mx-auto"><Input icon={Search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search events" aria-label="Search events" /></div>
      {!groups.length ? (
        <div className="flex-1 flex flex-col items-center justify-center text-faint gap-3"><CalendarDays size={28} /><span className="text-[13px]">{s ? 'No matching events' : 'Nothing coming up'}</span>{!s && <Button icon={Plus} onClick={onNew}>New event</Button>}</div>
      ) : (
        <div className="flex-1 overflow-y-auto px-4 py-4">
          <div className="max-w-[688px] mx-auto space-y-5">
            {groups.map(({ d, list, tasks }) => (
              <div key={d}>
                <div className={cx('text-[12.5px] font-semibold mb-2', d === today ? 'text-accent' : 'text-muted')}>{d === today ? 'Today · ' : d === addDays(today, 1) ? 'Tomorrow · ' : ''}{fmt(d, { weekday: 'long', month: 'long', day: 'numeric', year: d.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric' })}</div>
                <div className="space-y-1.5">{list.map((o) => <EventCard key={o.event.id + o.start} o={o} onClick={() => onEdit(o)} onMenu={(e) => onMenu(e, o)} />)}{tasks.map((t) => <TaskLine key={t.id} t={t} />)}</div>
              </div>
            ))}
            {!s && months < 24 && <Button className="mx-auto flex" onClick={() => setMonths(months + 3)}>Show later events</Button>}
          </div>
        </div>
      )}
    </div>
  );
}

function EventEditor({ ev, isNew, onSave, onDelete, onClose }: { ev: CalEvent; isNew: boolean; onSave: (e: CalEvent) => void | Promise<void>; onDelete: () => void; onClose: () => void }) {
  const [e, setE] = useState(ev);
  const box = useRef<HTMLDivElement>(null);
  const set = (p: Partial<CalEvent>) => setE((x) => ({ ...x, ...p }));
  const last = e.endDate && e.endDate > e.date ? e.endDate : e.date;
  const changed = JSON.stringify(e) !== JSON.stringify(ev);
  const badDate = !/^\d{4}-\d{2}-\d{2}$/.test(e.date);
  const backwards = !e.allDay && last === e.date && !!e.start && !!e.end && e.end < e.start;
  const problem = badDate ? 'Choose a date' : !e.allDay && !e.start ? 'Choose a start time' : backwards ? 'The event ends before it starts' : null;
  const ok = !!e.title.trim() && !problem;
  const submit = () => { if (ok) void onSave({ ...e, title: e.title.trim(), end: e.end || e.start }); };
  const close = async () => {
    if (changed && (isNew ? e.title.trim() || e.notes?.trim() : true)) {
      const a = await dialog.unsaved(e.title.trim() || 'New event');
      if (a === null) return;
      if (a === 'save') { if (ok) submit(); return; }
    }
    onClose();
  };
  // Tab stays inside while the editor covers the calendar.
  const trap = (k: React.KeyboardEvent) => {
    k.stopPropagation();
    if (k.key === 'Escape') { k.preventDefault(); void close(); }
    else if (k.key === 'Enter' && (k.ctrlKey || k.metaKey || (k.target as HTMLElement).dataset.title)) { k.preventDefault(); submit(); }
    else if (k.key === 'Tab') {
      const f = [...box.current!.querySelectorAll<HTMLElement>('button, input, select, textarea')].filter((x) => !(x as HTMLButtonElement).disabled);
      const edge = k.shiftKey ? f[0] : f[f.length - 1];
      if (document.activeElement === edge) { k.preventDefault(); (k.shiftKey ? f[f.length - 1] : f[0]).focus(); }
    }
  };
  const label = 'text-[12px] text-muted w-14 shrink-0';
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/30 animate-fade-in p-2" onPointerDown={(x) => x.target === x.currentTarget && void close()}>
      <div ref={box} role="dialog" aria-modal aria-label={isNew ? 'New event' : 'Edit event'} className="w-full max-w-[430px] max-h-full overflow-y-auto bg-elevated rounded-2xl border border-line-strong shadow-2xl p-5 space-y-3 animate-pop" onKeyDown={trap}>
        <div className="flex items-center gap-2">
          <span className="w-1.5 h-7 rounded-full shrink-0" style={{ background: e.color }} />
          <Input autoFocus data-title="1" value={e.title} onChange={(x) => set({ title: x.target.value })} placeholder="Event title" aria-label="Event title" maxLength={500} className="h-9 text-[15px] font-semibold border-0 bg-transparent px-1 focus:ring-0" />
          <IconButton icon={X} label="Close" onClick={() => void close()} />
        </div>
        <div className="flex flex-wrap gap-2 pl-1">{COLORS.map((c, i) => <button key={c} aria-label={COLOR_NAMES[i]} title={COLOR_NAMES[i]} aria-pressed={e.color === c} onClick={() => set({ color: c })} className={cx('w-5 h-5 rounded-full transition-transform hover:scale-115', e.color === c && 'ring-2 ring-offset-2 ring-offset-elevated ring-fg/60')} style={{ background: c }} />)}</div>
        <label className="flex items-center gap-2 text-[12.5px]"><span className={label}>All day</span><Switch checked={e.allDay} onChange={(v) => set({ allDay: v, start: e.start ?? '09:00', end: e.end ?? '10:00' })} /></label>
        <div className="flex items-center gap-2">
          <span className={label}>Starts</span>
          <Input type="date" aria-label="Start date" value={e.date} onChange={(x) => { const d = x.target.value; set({ date: d, endDate: d && e.endDate && !badDate ? addDays(d, daysBetween(e.date, e.endDate)) : e.endDate }); }} />
          {!e.allDay && <Input type="time" aria-label="Start time" className="max-w-[120px]" value={e.start ?? ''} onChange={(x) => {
            const s = x.target.value;
            // Moving the start keeps the length.
            const len = minutes(e.end) - minutes(e.start);
            set(s && e.start && e.end && last === e.date && len >= 0 ? { start: s, end: hm(minutes(s) + len) } : { start: s });
          }} />}
        </div>
        <div className="flex items-center gap-2">
          <span className={label}>Ends</span>
          <Input type="date" aria-label="End date" min={e.date} value={last} onChange={(x) => set({ endDate: x.target.value > e.date ? x.target.value : undefined })} />
          {!e.allDay && <Input type="time" aria-label="End time" className="max-w-[120px]" value={e.end ?? ''} onChange={(x) => set({ end: x.target.value })} />}
        </div>
        {problem && <div role="alert" className="text-[12px] text-danger pl-16">{problem}</div>}
        <div className="flex items-center gap-2">
          <span className={label}>Repeats</span>
          <Select value={e.repeat ?? 'none'} onChange={(v) => set({ repeat: v === 'none' ? undefined : v as Repeat })} options={[{ value: 'none', label: 'Never' }, ...Object.entries(REPEAT_LABEL).map(([value, l]) => ({ value, label: l }))]} className="flex-1 min-w-0" />
        </div>
        {e.repeat && (
          <div className="flex items-center gap-2">
            <span className={label}>Until</span>
            <Input type="date" aria-label="Repeat until" min={e.date} value={e.until ?? ''} onChange={(x) => set({ until: x.target.value || undefined })} />
            {e.until ? <Button size="sm" onClick={() => set({ until: undefined })}>Forever</Button> : <span className="text-[12px] text-faint shrink-0">Forever</span>}
          </div>
        )}
        {!e.allDay && (
          <div className="flex items-center gap-2"><span className={label}><Bell size={13} className="inline -mt-0.5" /> Alert</span>
            <Select value={String(e.remind ?? 'none')} onChange={(v) => set({ remind: v === 'none' ? null : Number(v) })} options={REMIND.map(([value, l]) => ({ value, label: l }))} className="flex-1 min-w-0" />
          </div>
        )}
        <Input icon={MapPin} value={e.location ?? ''} onChange={(x) => set({ location: x.target.value })} placeholder="Location" aria-label="Location" />
        <Textarea rows={3} value={e.notes ?? ''} onChange={(x) => set({ notes: x.target.value })} placeholder="Notes" aria-label="Notes" />
        <div className="flex justify-between pt-1">
          {!isNew ? <Button variant="ghost" icon={Trash2} className="text-danger" onClick={onDelete}>Delete</Button> : <span />}
          <div className="flex gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!ok} onClick={submit}>{isNew ? 'Add event' : 'Save'}</Button></div>
        </div>
      </div>
    </div>
  );
}
