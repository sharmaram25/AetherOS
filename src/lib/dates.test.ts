import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, expand, sortDay, startsBetween } from './recur';
import { formatIcs, parseIcs } from './ics';
import { parseQuickTask } from './quickadd';
import { apartText, cityOf, dayApart, findZones, zoneOffset } from './zones';
import { nextRing, remindersDue, type CalEvent } from '../kernel/scheduler';

describe('repeating events', () => {
  it('steps by whole days across clock changes and leap days', () => {
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30');
    expect(daysBetween('2026-01-01', '2027-01-01')).toBe(365);
  });
  it('keeps month-end repeats on the last day of shorter months', () => {
    expect(startsBetween({ date: '2026-01-31', repeat: 'monthly' }, '2026-01-01', '2026-05-31')).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31']);
    expect(startsBetween({ date: '2024-02-29', repeat: 'yearly' }, '2025-01-01', '2028-12-31')).toEqual(['2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29']);
  });
  it('honours the end date, skipped days and weekdays', () => {
    expect(startsBetween({ date: '2026-12-21', repeat: 'daily', until: '2026-12-24', skip: ['2026-12-22'] }, '2026-12-01', '2026-12-31')).toEqual(['2026-12-21', '2026-12-23', '2026-12-24']);
    expect(startsBetween({ date: '2026-12-25', repeat: 'weekdays' }, '2026-12-25', '2026-12-29')).toEqual(['2026-12-25', '2026-12-28', '2026-12-29']);
    expect(startsBetween({ date: '2026-12-01', repeat: 'biweekly' }, '2026-12-10', '2026-12-31')).toEqual(['2026-12-15', '2026-12-29']);
  });
  it('never repeats before the first day and ignores broken dates', () => {
    expect(startsBetween({ date: '2026-06-10', repeat: 'monthly' }, '2020-01-01', '2026-06-30')).toEqual(['2026-06-10']);
    expect(startsBetween({ date: '2026-02-31', repeat: 'daily' }, '2026-01-01', '2026-12-31')).toEqual([]);
  });
  it('shows a multi-day event that began before the visible range', () => {
    const m = expand([{ date: '2026-12-30', endDate: '2027-01-02' }], '2027-01-01', '2027-01-31');
    expect([...m.keys()]).toEqual(['2027-01-01', '2027-01-02']);
    expect(m.get('2027-01-02')![0]).toMatchObject({ start: '2026-12-30', first: false, last: true });
  });
  it('sorts all-day events first', () => {
    const ev = (title: string, start?: string) => ({ event: { title, date: '2026-01-01', allDay: !start, start }, day: '', start: '', first: true, last: true });
    expect(sortDay([ev('b', '09:00'), ev('a', '09:00'), ev('z')]).map((o) => o.event.title)).toEqual(['z', 'a', 'b']);
  });
});

describe('.ics files', () => {
  const wrap = (...l: string[]) => ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:x', ...l, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  it('brings back exactly what was exported', () => {
    const events = [
      { id: '1', uid: '1@a', title: 'Lunch, with; friends \\ and a very long title that has to be folded — 日本語のタイトル', date: '2026-12-26', allDay: false, start: '12:00', end: '13:30', notes: 'line one\nline two', location: 'Café' },
      { id: '2', uid: '2@a', title: 'Trip', date: '2026-12-26', endDate: '2026-12-29', allDay: true },
      { id: '3', uid: '3@a', title: 'Standup', date: '2026-12-01', allDay: false, start: '09:30', end: '10:00', repeat: 'weekdays' as const, until: '2027-01-31', skip: ['2026-12-25'] },
    ];
    const text = formatIcs(events);
    for (const line of text.split('\r\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    const back = parseIcs(text);
    expect(back.simplified).toBe(0);
    events.forEach(({ id: _id, ...e }, i) => expect(back.events[i]).toMatchObject(e));
  });
  it('reads repeat counts, several weekdays and durations', () => {
    expect(parseIcs(wrap('DTSTART:20261201T090000', 'DURATION:PT1H30M', 'RRULE:FREQ=DAILY;COUNT=3', 'SUMMARY:a')).events[0]).toMatchObject({ end: '10:30', repeat: 'daily', until: '2026-12-03' });
    const two = parseIcs(wrap('DTSTART;VALUE=DATE:20261201', 'RRULE:FREQ=WEEKLY;BYDAY=TU,TH', 'SUMMARY:a')).events;
    expect(two.map((e) => [e.date, e.repeat])).toEqual([['2026-12-01', 'weekly'], ['2026-12-03', 'weekly']]);
  });
  it('says so when a repeat rule has to be simplified', () => {
    const r = parseIcs(wrap('DTSTART:20261201T090000', 'RRULE:FREQ=MONTHLY;BYDAY=2TU', 'SUMMARY:a'));
    expect(r.simplified).toBe(1);
    expect(r.events[0].repeat).toBeUndefined();
  });
  it('ignores alarms, cancelled events and nonsense', () => {
    expect(parseIcs(wrap('DTSTART:20261201T090000', 'SUMMARY:Real', 'BEGIN:VALARM', 'SUMMARY:Alarm', 'END:VALARM')).events[0].title).toBe('Real');
    expect(parseIcs(wrap('DTSTART:20261201', 'STATUS:CANCELLED')).events).toEqual([]);
    expect(parseIcs('not a calendar').events).toEqual([]);
    expect(parseIcs(wrap('DTSTART:20269901')).events).toEqual([]);
  });
});

describe('quick add', () => {
  const today = '2026-12-26'; // a Saturday
  const boards = [{ id: 'w', name: 'Work Projects' }, { id: 'h', name: 'Home' }];
  it('understands dates, priority and board', () => {
    expect(parseQuickTask('Call the bank tomorrow !high #work', today, boards)).toEqual({ title: 'Call the bank', due: '2026-12-27', priority: 'high', board: 'w' });
    expect(parseQuickTask('Report by friday', today)).toMatchObject({ title: 'Report', due: '2027-01-01' });
    expect(parseQuickTask('Pay rent in 2 weeks', today)).toMatchObject({ title: 'Pay rent', due: '2027-01-09' });
    expect(parseQuickTask('Renew on 2027-02-28', today)).toMatchObject({ title: 'Renew', due: '2027-02-28' });
  });
  it('leaves what it does not understand in the title', () => {
    expect(parseQuickTask('Buy #milk !soon', today, boards)).toEqual({ title: 'Buy #milk !soon' });
    expect(parseQuickTask('Pay on 2027-02-31', today).due).toBeUndefined();
    expect(parseQuickTask('Tomorrow', today)).toEqual({ title: 'Tomorrow' });
  });
});

describe('time zones', () => {
  it('is exact for half and quarter hours and clock changes', () => {
    const winter = new Date('2026-01-15T12:00:00Z'), summer = new Date('2026-07-15T12:00:00Z');
    expect(zoneOffset('Asia/Kolkata', winter)).toBe(330);
    expect(zoneOffset('Asia/Kathmandu', winter)).toBe(345);
    expect([zoneOffset('Europe/London', winter), zoneOffset('Europe/London', summer)]).toEqual([0, 60]);
    expect(zoneOffset('America/New_York', summer)).toBe(-240);
  });
  it('knows which day it is there', () => {
    const at = new Date('2026-06-01T23:00:00Z');
    expect(dayApart('Asia/Tokyo', 'UTC', at)).toBe(1);
    expect(dayApart('UTC', 'Asia/Tokyo', at)).toBe(-1);
  });
  it('writes differences and finds places without a zone of their own', () => {
    expect([apartText(0), apartText(330), apartText(-60), apartText(45)]).toEqual(['Same time', '5:30 h ahead', '1 h behind', '45 min ahead']);
    expect(findZones('mumbai').map((z) => cityOf(z.zone))).toContain('Kolkata');
    expect(findZones('tokyo')[0].zone).toBe('Asia/Tokyo');
    expect(findZones('   ')).toEqual([]);
  });
});

describe('alarms and reminders', () => {
  const now = new Date(2026, 11, 26, 8, 0).getTime(); // Saturday, 8 AM local time
  const day = (n: number) => { const d = new Date(now); d.setDate(d.getDate() + n); return d; };
  it('finds the next ring', () => {
    expect(nextRing({ time: '09:00', days: [], enabled: true }, now)).toBe(new Date(2026, 11, 26, 9).getTime());
    expect(nextRing({ time: '08:00', days: [], enabled: true }, now)).toBe(new Date(2026, 11, 27, 8).getTime());
    expect(nextRing({ time: '07:00', days: [6], enabled: true }, now)).toBe(day(7).setHours(7, 0, 0, 0));
    expect(nextRing({ time: '09:00', days: [1], enabled: true }, now)).toBe(day(2).setHours(9, 0, 0, 0));
    expect(nextRing({ time: '09:00', days: [], enabled: false }, now)).toBeNull();
    expect(nextRing({ time: 'later', days: [], enabled: true }, now)).toBeNull();
  });
  it('reminds once, also for repeats and across midnight', () => {
    const e: CalEvent = { id: 'a', title: 'x', date: '2026-12-01', start: '08:10', end: '09:00', allDay: false, color: '', remind: 10, repeat: 'daily' };
    expect(remindersDue(e, now)).toEqual(['2026-12-26']);
    expect(remindersDue({ ...e, notifiedFor: '2026-12-26T08:10' }, now)).toEqual([]);
    expect(remindersDue({ ...e, skip: ['2026-12-26'] }, now)).toEqual([]);
    expect(remindersDue({ ...e, remind: 5 }, now)).toEqual([]);
    expect(remindersDue({ ...e, repeat: undefined, date: '2026-12-27', start: '07:00', remind: 1440 }, now)).toEqual(['2026-12-27']);
  });
});
