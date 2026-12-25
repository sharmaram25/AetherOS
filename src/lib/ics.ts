/** iCalendar (.ics) reading and writing: time zones, repeats, multi-day events and exceptions. */
import { addDays, daysBetween, parseYmd, startsBetween, ymd, type Recurring, type Repeat } from './recur';

export interface IcsEvent extends Recurring {
  /** Identifies the event across files, so importing the same calendar twice updates instead of duplicating. */
  uid?: string;
  title: string; allDay: boolean; start?: string; end?: string; notes?: string; location?: string;
}

const MAX_EVENTS = 10_000;
const pad = (n: number) => String(n).padStart(2, '0');
const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const unescape = (s?: string) => s?.replace(/\\([nN,;\\])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c)).trim() || undefined;

interface Prop { params: Record<string, string>; value: string }

function parseLine(line: string): [string, Prop] | null {
  // The first colon outside quotes separates the name and parameters from the value.
  let quoted = false, i = 0;
  for (; i < line.length; i++) { if (line[i] === '"') quoted = !quoted; else if (line[i] === ':' && !quoted) break; }
  if (i >= line.length) return null;
  const [name, ...rest] = line.slice(0, i).split(';');
  const params: Record<string, string> = Object.create(null);
  for (const p of rest) { const eq = p.indexOf('='); if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, ''); }
  return [name.toUpperCase(), { params, value: line.slice(i + 1) }];
}

/** Minutes that `zone` is ahead of UTC at the instant `t`. */
function zoneOffset(zone: string, t: number): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(t);
  const g = (k: string) => Number(parts.find((p) => p.type === k)!.value);
  return Math.round((Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - Math.floor(t / 1000) * 1000) / 60_000);
}

/** Local day and time for an iCalendar date, or null when it isn't one. */
function when(p: Prop | undefined): { date: string; time?: string } | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(p?.value.trim() ?? '');
  if (!p || !m) return null;
  const [, y, mo, d, h, mi, , z] = m;
  const date = `${y}-${mo}-${d}`;
  if (ymd(parseYmd(date)) !== date) return null;
  if (h === undefined) return { date };
  const wall = Date.UTC(+y, +mo - 1, +d, +h, +mi);
  let instant: Date | null = null;
  if (z) instant = new Date(wall);
  else if (p.params.TZID) {
    try {
      const first = wall - zoneOffset(p.params.TZID, wall) * 60_000;
      instant = new Date(wall - zoneOffset(p.params.TZID, first) * 60_000);
    } catch { /* a zone this browser doesn't know: keep the time as written */ }
  }
  return instant ? { date: ymd(instant), time: hm(instant) } : { date, time: `${h}:${mi}` };
}

function minutesOf(duration: string): number | null {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:\d+S)?)?$/.exec(duration.trim());
  return m ? Number(m[1] ?? 0) * 10080 + Number(m[2] ?? 0) * 1440 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0) : null;
}

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** Our repeats for an RRULE. Several weekdays become one weekly event each. Null = we can't express it. */
function repeats(rule: string, date: string): { repeat: Repeat; date: string; count?: number; until?: string }[] | null {
  const r: Record<string, string> = Object.create(null);
  for (const part of rule.toUpperCase().split(';')) { const [k, v] = part.split('='); if (v) r[k] = v; }
  const every = Number(r.INTERVAL ?? 1);
  if (r.BYSETPOS || r.BYWEEKNO || r.BYYEARDAY || r.BYHOUR || r.BYMINUTE) return null;
  const until = r.UNTIL ? when({ params: {}, value: r.UNTIL })?.date : undefined;
  const count = r.COUNT ? Math.max(1, Number(r.COUNT) || 1) : undefined;
  const one = (repeat: Repeat) => [{ repeat, date, until, count }];
  const byday = r.BYDAY?.split(',');
  if (byday?.some((d) => !DAYS.includes(d))) return null; // "second Tuesday"
  if (r.FREQ === 'DAILY' && every === 1 && !byday && !r.BYMONTH) return one('daily');
  if (r.FREQ === 'WEEKLY' && (every === 1 || every === 2)) {
    const repeat: Repeat = every === 1 ? 'weekly' : 'biweekly';
    const own = parseYmd(date).getDay();
    if (!byday || (byday.length === 1 && byday[0] === DAYS[own])) return one(repeat);
    if (every === 1 && [...byday].sort().join() === 'FR,MO,TH,TU,WE' && own >= 1 && own <= 5) return one('weekdays');
    const first = byday.map((d) => addDays(date, (DAYS.indexOf(d) - own + 7) % 7)).sort();
    return first.map((d, i) => ({ repeat, date: d, until, count: count === undefined ? undefined : Math.ceil((count - i) / first.length) })).filter((x) => x.count !== 0);
  }
  const sameDay = !r.BYMONTHDAY || r.BYMONTHDAY === String(Number(date.slice(8)));
  if (r.FREQ === 'MONTHLY' && every === 1 && !byday && sameDay && !r.BYMONTH) return one('monthly');
  if (r.FREQ === 'YEARLY' && every === 1 && !byday && sameDay && (!r.BYMONTH || r.BYMONTH === String(Number(date.slice(5, 7))))) return one('yearly');
  return null;
}

/** `simplified` counts events whose repeat rule can't be represented: only their first date is kept. */
export function parseIcs(text: string): { events: IcsEvent[]; simplified: number } {
  const events: IcsEvent[] = [];
  const moved: { uid: string; date: string }[] = [];
  let simplified = 0;
  let cur: Map<string, Prop[]> | null = null;
  let nested = 0;
  for (const line of text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')) {
    if (/^BEGIN:VEVENT\s*$/i.test(line)) { cur = new Map(); nested = 0; continue; }
    if (!cur) continue;
    // Alarms inside an event have descriptions of their own.
    if (/^BEGIN:/i.test(line)) { nested++; continue; }
    if (nested) { if (/^END:/i.test(line)) nested--; continue; }
    if (!/^END:VEVENT\s*$/i.test(line)) {
      const kv = parseLine(line);
      if (kv) cur.set(kv[0], [...(cur.get(kv[0]) ?? []), kv[1]]);
      continue;
    }
    const get = (k: string) => cur!.get(k)?.[0];
    const from = when(get('DTSTART'));
    if (from && get('STATUS')?.value.trim().toUpperCase() !== 'CANCELLED') {
      const allDay = from.time === undefined;
      let to = when(get('DTEND'));
      if (!to && get('DURATION')) {
        const len = minutesOf(get('DURATION')!.value);
        if (len !== null) {
          const e = allDay ? null : new Date(new Date(`${from.date}T${from.time}`).getTime() + len * 60_000);
          to = e ? { date: ymd(e), time: hm(e) } : { date: addDays(from.date, Math.round(len / 1440)) };
        }
      }
      // An all-day event's end is the day after its last day.
      let last = to?.date ?? from.date;
      if (allDay && to) last = addDays(to.date, -1);
      else if (to?.time === '00:00' && last > from.date) { last = addDays(last, -1); to = { date: last, time: '23:59' }; }
      const uid = get('UID')?.value.trim().slice(0, 300) || undefined;
      const base: IcsEvent = {
        uid, title: (unescape(get('SUMMARY')?.value) ?? 'Untitled').slice(0, 500), date: from.date, allDay,
        ...(allDay ? {} : { start: from.time, end: to?.time ?? from.time }),
        ...(last > from.date ? { endDate: last } : {}),
        notes: unescape(get('DESCRIPTION')?.value)?.slice(0, 20_000), location: unescape(get('LOCATION')?.value)?.slice(0, 500),
      };
      const override = when(get('RECURRENCE-ID'));
      const rule = override ? undefined : get('RRULE')?.value.trim();
      const skip = (cur.get('EXDATE') ?? []).flatMap((p) => p.value.split(',').map((value) => when({ params: p.params, value })?.date)).filter((d): d is string => !!d);
      const found = rule ? repeats(rule, from.date) : null;
      if (rule && !found) simplified++;
      if (override && uid) { moved.push({ uid, date: override.date }); base.uid = `${uid}#${override.date}`; }
      if (!found) events.push(base);
      else found.forEach((r, i) => {
        const span = base.endDate ? daysBetween(base.date, base.endDate) : 0;
        const e: IcsEvent = { ...base, date: r.date, repeat: r.repeat, uid: uid && i ? `${uid}#${i}` : uid };
        if (span) e.endDate = addDays(r.date, span);
        if (r.until) e.until = r.until;
        if (r.count) e.until = startsBetween({ date: r.date, repeat: r.repeat }, r.date, addDays(r.date, Math.min(r.count, 1000) * 366)).at(Math.min(r.count, 1000) - 1);
        if (skip.length) e.skip = skip;
        events.push(e);
      });
      if (events.length >= MAX_EVENTS) break;
    }
    cur = null;
  }
  // A single changed occurrence is stored as an event of its own, so its series must leave that day out.
  for (const m of moved) {
    for (const e of events) if (e.repeat && e.uid?.split('#')[0] === m.uid) e.skip = [...new Set([...(e.skip ?? []), m.date])];
  }
  return { events, simplified };
}

const RULE: Record<Repeat, string> = {
  daily: 'FREQ=DAILY', weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', weekly: 'FREQ=WEEKLY', biweekly: 'FREQ=WEEKLY;INTERVAL=2', monthly: 'FREQ=MONTHLY', yearly: 'FREQ=YEARLY',
};

/** Lines may hold at most 75 bytes; longer ones continue on the next line after a space. */
function fold(line: string): string {
  const enc = new TextEncoder();
  const out: string[] = [];
  let cur = '', size = 0;
  for (const c of line) {
    const n = enc.encode(c).length;
    if (size + n > 74) { out.push(cur); cur = ' '; size = 1; }
    cur += c; size += n;
  }
  return [...out, cur].join('\r\n');
}

export function formatIcs(events: (IcsEvent & { id: string })[], now = new Date()): string {
  const esc = (s: string) => s.replace(/[\\,;]/g, (m) => '\\' + m).replace(/\r?\n/g, '\\n');
  const day = (d: string) => d.replace(/-/g, '');
  const at = (d: string, t: string) => `${day(d)}T${t.replace(':', '')}00`;
  const stamp = now.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//AetherOS//Calendar//EN'];
  for (const e of events) {
    const last = e.endDate && e.endDate > e.date ? e.endDate : e.date;
    const start = e.start ?? '00:00';
    lines.push('BEGIN:VEVENT', `UID:${icsUid(e)}`, `DTSTAMP:${stamp}`);
    if (e.allDay) lines.push(`DTSTART;VALUE=DATE:${day(e.date)}`, `DTEND;VALUE=DATE:${day(addDays(last, 1))}`);
    else lines.push(`DTSTART:${at(e.date, start)}`, `DTEND:${at(last, e.end ?? start)}`);
    if (e.repeat) {
      lines.push(`RRULE:${RULE[e.repeat]}${e.until ? `;UNTIL=${e.allDay ? day(e.until) : at(e.until, '23:59')}` : ''}`);
      for (const d of e.skip ?? []) lines.push(e.allDay ? `EXDATE;VALUE=DATE:${day(d)}` : `EXDATE:${at(d, start)}`);
    }
    lines.push(`SUMMARY:${esc(e.title)}`);
    if (e.location) lines.push(`LOCATION:${esc(e.location)}`);
    if (e.notes) lines.push(`DESCRIPTION:${esc(e.notes)}`);
    lines.push('END:VEVENT');
  }
  return [...lines, 'END:VCALENDAR', ''].map(fold).join('\r\n');
}

export const icsUid = (e: { id: string; uid?: string }) => e.uid ?? `${e.id}@aetheros`;
