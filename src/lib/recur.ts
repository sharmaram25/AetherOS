/** Calendar math: repeating and multi-day events, expanded into the days they appear on. */

export type Repeat = 'daily' | 'weekdays' | 'weekly' | 'biweekly' | 'monthly' | 'yearly';

export interface Recurring {
  /** First day, YYYY-MM-DD. */
  date: string;
  /** Last day of a multi-day event (inclusive). */
  endDate?: string;
  repeat?: Repeat;
  /** Last day on which a repeat may start (inclusive). */
  until?: string;
  /** Start dates of individually deleted repeats. */
  skip?: string[];
}

export interface Occurrence<E> {
  event: E;
  /** The day this entry is shown on. */
  day: string;
  /** The start date of the repeat it belongs to. */
  start: string;
  first: boolean;
  last: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Noon avoids every daylight-saving edge when stepping by whole days. */
export const parseYmd = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, 12); };
export const addDays = (s: string, n: number) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
export const daysBetween = (a: string, b: string) => Math.round((parseYmd(b).getTime() - parseYmd(a).getTime()) / 864e5);
const validDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && ymd(parseYmd(s)) === s;

const MAX_SPAN = 366;

/** Start dates of `e` that fall in [from, to]. */
export function startsBetween(e: Recurring, from: string, to: string): string[] {
  if (!validDay(e.date)) return [];
  const end = e.until && e.until < to ? e.until : to;
  if (!e.repeat) return e.date >= from && e.date <= to ? [e.date] : [];
  const skip = new Set(e.skip);
  const out: string[] = [];
  const push = (d: string) => { if (d >= from && d <= end && !skip.has(d)) out.push(d); };

  if (e.repeat === 'monthly' || e.repeat === 'yearly') {
    const base = parseYmd(e.date);
    const f = parseYmd(from);
    const step = e.repeat === 'monthly' ? 1 : 12;
    const months = (f.getFullYear() - base.getFullYear()) * 12 + f.getMonth() - base.getMonth();
    for (let i = Math.max(0, Math.floor(months / step) - 1); ; i++) {
      const first = new Date(base.getFullYear(), base.getMonth() + i * step, 1, 12);
      if (ymd(first) > end) break;
      // The 31st, or Feb 29, falls on the last day of shorter months.
      const len = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
      first.setDate(Math.min(base.getDate(), len));
      push(ymd(first));
    }
    return out;
  }

  const step = e.repeat === 'weekly' ? 7 : e.repeat === 'biweekly' ? 14 : 1;
  const ahead = Math.max(0, Math.ceil(daysBetween(e.date, from) / step)) * step;
  for (let d = addDays(e.date, ahead); d <= end; d = addDays(d, step)) {
    if (e.repeat === 'weekdays') { const w = parseYmd(d).getDay(); if (w === 0 || w === 6) continue; }
    push(d);
  }
  return out;
}

/** Every (event, day) pair visible in [from, to], grouped by day. */
export function expand<E extends Recurring>(events: E[], from: string, to: string): Map<string, Occurrence<E>[]> {
  const out = new Map<string, Occurrence<E>[]>();
  for (const event of events) {
    const span = event.endDate && validDay(event.endDate) && event.endDate > event.date ? Math.min(MAX_SPAN, daysBetween(event.date, event.endDate)) : 0;
    for (const start of startsBetween(event, addDays(from, -span), to)) {
      for (let i = 0; i <= span; i++) {
        const day = span ? addDays(start, i) : start;
        if (day < from || day > to) continue;
        const list = out.get(day) ?? [];
        list.push({ event, day, start, first: i === 0, last: i === span });
        out.set(day, list);
      }
    }
  }
  return out;
}

/** Order within a day: all-day first, then by time, then by title. */
export function sortDay<E extends Recurring & { allDay: boolean; start?: string; title: string }>(list: Occurrence<E>[] = []) {
  return [...list].sort((a, b) => Number(b.event.allDay) - Number(a.event.allDay) || (a.event.start ?? '').localeCompare(b.event.start ?? '') || a.event.title.localeCompare(b.event.title));
}

export const REPEAT_LABEL: Record<Repeat, string> = {
  daily: 'Every day', weekdays: 'Every weekday', weekly: 'Every week', biweekly: 'Every 2 weeks', monthly: 'Every month', yearly: 'Every year',
};
