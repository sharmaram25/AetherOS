/** Background jobs: alarms, timers, focus sessions and calendar reminders fire even when their apps are closed. */
import { create } from 'zustand';
import { getAppData, loadAppData, setAppData } from './appdata';
import { notify } from './notify';
import { sound } from '../lib/sound';
import { randomId } from './crypto';
import { wm } from './windows';
import { useSettings } from './settings';
import { addDays, startsBetween, ymd, type Recurring } from '../lib/recur';

export { ymd };

export interface Alarm {
  id: string; time: string; label: string; days: number[]; enabled: boolean; lastFired?: string;
  /** When it was created, edited or switched on: it can't have been missed before that. */
  since?: number;
}
export interface ClockData {
  alarms: Alarm[]; cities: string[];
  /** The stopwatch: running since `start`, on top of `acc` ms from before. */
  watch?: { start: number | null; acc: number; laps: number[] };
  /** Preferred focus and break lengths, in minutes. */
  focus?: [number, number];
}
export const CLOCK_DEFAULT: ClockData = { alarms: [], cities: ['America/New_York', 'Europe/London', 'Asia/Tokyo'] };

export interface CalEvent extends Recurring {
  id: string; title: string; start?: string; end?: string; allDay: boolean;
  color: string; notes?: string; location?: string; remind: number | null; notifiedFor?: string;
  /** Where an imported event came from, so importing again updates it. */
  uid?: string;
}
export interface CalendarData { events: CalEvent[] }
export const CALENDAR_DEFAULT: CalendarData = { events: [] };

/** Timers and focus sessions survive locking and reloads; `checkedAt` is when alarms were last evaluated. */
interface SavedTimers { timers: Timer[]; focus: Focus | null; checkedAt: number }

export interface Timer { id: string; label: string; duration: number; endsAt: number | null; remaining: number }
export interface Focus { phase: 'idle' | 'focus' | 'break'; endsAt: number; round: number; focusMin: number; breakMin: number; remaining: number; paused: boolean; prevDnd?: boolean }

export const useTimers = create<{ timers: Timer[]; focus: Focus; tick: number }>(() => ({
  timers: [],
  focus: { phase: 'idle', endsAt: 0, round: 0, focusMin: 25, breakMin: 5, remaining: 25 * 60_000, paused: false },
  tick: 0,
}));

const IDLE = { phase: 'idle' as const, endsAt: 0, paused: false, prevDnd: undefined };

/** Do Not Disturb is borrowed for the length of a focus phase and always handed back. */
function giveBackDnd(f: Focus) {
  if (f.phase === 'focus' && f.prevDnd !== undefined) useSettings.getState().set({ dnd: f.prevDnd });
}

export const timers = {
  add(duration: number, label = 'Timer') {
    const ms = Math.min(Math.max(1000, duration), 7 * 864e5);
    const t: Timer = { id: randomId(6), label, duration: ms, endsAt: Date.now() + ms, remaining: ms };
    useTimers.setState((s) => ({ timers: [...s.timers, t] }));
    return t.id;
  },
  toggle(id: string) {
    useTimers.setState((s) => ({
      timers: s.timers.map((t) => t.id !== id ? t : t.endsAt
        ? { ...t, endsAt: null, remaining: Math.max(0, t.endsAt - Date.now()) }
        : { ...t, endsAt: Date.now() + (t.remaining || t.duration) }),
    }));
  },
  /** Add (or take away) time from a running or paused timer. */
  extend(id: string, ms: number) {
    useTimers.setState((s) => ({
      timers: s.timers.map((t) => {
        if (t.id !== id) return t;
        const left = Math.max(1000, (t.endsAt ? t.endsAt - Date.now() : t.remaining) + ms);
        return { ...t, duration: Math.max(t.duration, left), remaining: left, endsAt: t.endsAt ? Date.now() + left : null };
      }),
    }));
  },
  reset(id: string) {
    useTimers.setState((s) => ({ timers: s.timers.map((t) => t.id === id ? { ...t, endsAt: null, remaining: t.duration } : t) }));
  },
  remove(id: string) {
    useTimers.setState((s) => ({ timers: s.timers.filter((t) => t.id !== id) }));
  },
  startFocus(focusMin = 25, breakMin = 5) {
    const cur = useTimers.getState().focus;
    // Restarting mid-focus must not remember "DND was on" just because focus turned it on.
    const prevDnd = cur.phase === 'focus' && cur.prevDnd !== undefined ? cur.prevDnd : useSettings.getState().dnd;
    useSettings.getState().set({ dnd: true });
    useTimers.setState({ focus: { phase: 'focus', endsAt: Date.now() + focusMin * 60_000, round: cur.phase === 'focus' ? cur.round : cur.round + 1, focusMin, breakMin, remaining: focusMin * 60_000, paused: false, prevDnd } });
  },
  pauseFocus() {
    useTimers.setState((s) => {
      const f = s.focus;
      if (f.phase === 'idle') return s;
      return { focus: f.paused ? { ...f, paused: false, endsAt: Date.now() + f.remaining } : { ...f, paused: true, remaining: Math.max(0, f.endsAt - Date.now()) } };
    });
  },
  stopFocus() {
    const f = useTimers.getState().focus;
    giveBackDnd(f);
    useTimers.setState({ focus: { ...f, ...IDLE, remaining: f.focusMin * 60_000, round: 0 } });
  },
};

let fast: ReturnType<typeof setInterval> | null = null;
let slow: ReturnType<typeof setInterval> | null = null;
let unsub: (() => void) | null = null;
/** Invalidates a start that is still loading when the session locks. */
let run = 0;
let checkedAt = 0;

/** A timer that ended while the session was locked is reported as such, without the alarm sound. */
const LATE = 60_000;

function fastTick() {
  const now = Date.now();
  const s = useTimers.getState();
  const done = s.timers.filter((t) => t.endsAt && t.endsAt <= now);
  if (done.length) {
    useTimers.setState({ timers: s.timers.map((t) => done.includes(t) ? { ...t, endsAt: null, remaining: t.duration } : t) });
    done.forEach((t) => {
      const late = now - t.endsAt! > LATE;
      if (!late) sound('alarm');
      notify({ appId: 'clock', title: `${t.label} finished`, body: late ? `It ended at ${clockTime(t.endsAt!)}, while AetherOS was locked or closed.` : 'Your timer is done.', tone: 'success', actions: [{ label: 'Open Clock', run: () => wm.open('clock', { tab: 'timer' }) }] });
    });
  }
  const f = s.focus;
  if (f.phase !== 'idle' && !f.paused && f.endsAt <= now) {
    const late = now - f.endsAt > LATE;
    if (!late) sound('alarm');
    if (f.phase === 'focus') {
      giveBackDnd(f);
      const breakEnds = f.endsAt + f.breakMin * 60_000;
      if (breakEnds <= now) {
        notify({ appId: 'clock', title: 'Focus session complete', body: `It ended at ${clockTime(f.endsAt)}, while AetherOS was locked or closed.`, tone: 'success' });
        useTimers.setState({ focus: { ...f, ...IDLE, remaining: f.focusMin * 60_000 } });
      } else {
        notify({ appId: 'clock', title: 'Focus session complete', body: `Nice work. Take a ${f.breakMin}-minute break.`, tone: 'success' });
        useTimers.setState({ focus: { ...f, phase: 'break', prevDnd: undefined, endsAt: breakEnds, remaining: f.breakMin * 60_000 } });
      }
    } else {
      notify({ appId: 'clock', title: 'Break is over', body: 'Ready for another focus session?', actions: [{ label: 'Start focus', run: () => timers.startFocus(f.focusMin, f.breakMin) }] });
      useTimers.setState({ focus: { ...f, ...IDLE, remaining: f.focusMin * 60_000 } });
    }
  }
  useTimers.setState((st) => ({ tick: st.tick + 1 }));
}

const clockTime = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: !useSettings.getState().use24h });

/** The most recent moment in (from, to] at which this alarm should have rung, or null. */
export function alarmDue(a: Pick<Alarm, 'time' | 'days' | 'enabled'>, from: number, to: number): number | null {
  if (!a.enabled || !/^\d{2}:\d{2}$/.test(a.time)) return null;
  for (const back of [0, 1]) {
    const day = addDays(ymd(new Date(to)), -back);
    const at = new Date(`${day}T${a.time}`);
    if (at.getTime() > from && at.getTime() <= to && (!a.days.length || a.days.includes(at.getDay()))) return at.getTime();
  }
  return null;
}

/** When this alarm rings next, or null when it's off. */
export function nextRing(a: Pick<Alarm, 'time' | 'days' | 'enabled'>, now: number): number | null {
  if (!a.enabled || !/^\d{2}:\d{2}$/.test(a.time)) return null;
  for (let i = 0; i <= 7; i++) {
    const at = new Date(`${addDays(ymd(new Date(now)), i)}T${a.time}`);
    if (at.getTime() > now && (!a.days.length || a.days.includes(at.getDay()))) return at.getTime();
  }
  return null;
}

/** Start dates whose reminder should fire now: due, not started more than a minute ago. */
export function remindersDue(e: CalEvent, now: number): string[] {
  if (e.remind == null || e.allDay || !e.start) return [];
  const today = ymd(new Date(now));
  return startsBetween(e, today, addDays(today, Math.ceil(e.remind / 1440) + 1)).filter((d) => {
    const at = new Date(`${d}T${e.start}`).getTime();
    return now >= at - e.remind! * 60_000 && now <= at + 60_000 && (e.notifiedFor ?? '') < `${d}T${e.start}`;
  });
}

function untilText(minutes: number) {
  if (minutes < 1) return 'Starting now';
  if (minutes < 60) return `Starts in ${minutes} min`;
  if (minutes < 1440) { const h = Math.round(minutes / 60); return `Starts in ${h} hour${h > 1 ? 's' : ''}`; }
  const d = Math.round(minutes / 1440);
  return `Starts in ${d} day${d > 1 ? 's' : ''}`;
}

function slowTick() {
  const now = Date.now();
  // Look back at everything since the previous check, so a throttled background tab can't skip
  // over an alarm, and one that passed while locked is still reported.
  const from = Math.max(checkedAt, now - 864e5);
  checkedAt = now;

  const clock = getAppData<ClockData>('clock', CLOCK_DEFAULT);
  const fired = new Map<string, string>();
  for (const a of clock.alarms) {
    const at = alarmDue(a, Math.max(from, a.since ?? 0), now);
    if (at === null) continue;
    const key = `${ymd(new Date(at))} ${a.time}`;
    if (a.lastFired === key) continue;
    fired.set(a.id, key);
    const late = now - at > 5 * 60_000;
    if (!late) sound('alarm');
    notify({
      appId: 'clock', tone: 'warn', title: late ? `Missed alarm: ${a.label || 'Alarm'}` : a.label || 'Alarm',
      body: late ? `It was set for ${clockTime(at)}. AetherOS can only ring while it's open and unlocked.` : `It's ${clockTime(at)}.`,
      actions: late ? [] : [{ label: 'Snooze 9 min', run: () => timers.add(9 * 60_000, `Snooze · ${a.label || 'Alarm'}`) }],
    });
  }
  if (fired.size) {
    setAppData<ClockData>('clock', (c) => ({ ...c, alarms: c.alarms.map((a) => fired.has(a.id) ? { ...a, lastFired: fired.get(a.id), enabled: a.days.length ? a.enabled : false } : a) }), CLOCK_DEFAULT);
  }

  const cal = getAppData<CalendarData>('calendar', CALENDAR_DEFAULT);
  const reminded = new Map<string, string>();
  for (const e of cal.events) {
    for (const d of remindersDue(e, now)) {
      const at = new Date(`${d}T${e.start}`).getTime();
      reminded.set(e.id, `${d}T${e.start}`);
      sound('notify');
      const left = Math.max(0, Math.round((at - now) / 60_000));
      notify({ appId: 'calendar', title: e.title, body: `${untilText(left)}${left ? ` · ${clockTime(at)}` : ''}${e.location ? ' · ' + e.location : ''}`, actions: [{ label: 'View', run: () => wm.open('calendar', { date: d }) }] });
    }
  }
  if (reminded.size) {
    setAppData<CalendarData>('calendar', (c) => ({ ...c, events: c.events.map((e) => (reminded.has(e.id) ? { ...e, notifiedFor: reminded.get(e.id) } : e)) }), CALENDAR_DEFAULT);
  }
}

const EMPTY: SavedTimers = { timers: [], focus: null, checkedAt: 0 };

function saveTimers() {
  const { timers: list, focus } = useTimers.getState();
  setAppData<SavedTimers>('timers', { timers: list, focus: focus.phase === 'idle' ? null : focus, checkedAt });
}

export async function startScheduler() {
  halt();
  const me = ++run;
  const [saved] = await Promise.all([loadAppData<SavedTimers>('timers', EMPTY), loadAppData('clock', CLOCK_DEFAULT), loadAppData('calendar', CALENDAR_DEFAULT)]);
  if (me !== run) return;
  useTimers.setState((s) => ({ timers: saved.timers ?? [], focus: saved.focus ?? s.focus }));
  checkedAt = saved.checkedAt || Date.now();
  unsub = useTimers.subscribe((s, prev) => { if (s.timers !== prev.timers || s.focus !== prev.focus) saveTimers(); });
  fast = setInterval(fastTick, 1000);
  slow = setInterval(slowTick, 10_000);
  fastTick();
  slowTick();
}

function halt() {
  run++;
  if (fast) clearInterval(fast);
  if (slow) clearInterval(slow);
  unsub?.();
  fast = slow = unsub = null;
}

/**
 * Stop background jobs. With `keep`, running timers and focus sessions are saved so they carry on
 * after unlocking; otherwise (guest sessions, eviction by another tab) they end here.
 */
export function stopScheduler({ keep = false } = {}) {
  const wasRunning = !!fast;
  halt();
  if (keep && wasRunning) saveTimers();
  if (!keep) giveBackDnd(useTimers.getState().focus);
  useTimers.setState((s) => ({ timers: [], focus: { ...s.focus, ...IDLE, round: 0 } }));
}
