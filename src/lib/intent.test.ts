import { describe, expect, it } from 'vitest';
import { clock, duration, parseIntent } from './intent';
import { digest } from './digest';

const now = new Date(2026, 11, 26, 14, 0); // Saturday, 2 PM
const apps = [{ id: 'notes', name: 'Notes', keywords: ['markdown', 'journal'] }, { id: 'terminal', name: 'Terminal', keywords: ['shell'] }, { id: 'store', name: 'App Center', keywords: ['apps'] }, { id: 'calculator', name: 'Calculator', keywords: ['math'] }];
const ask = (s: string) => parseIntent(s, { now, apps, boards: [{ id: 'w', name: 'Work' }] });

describe('times and lengths', () => {
  it('reads clocks', () => {
    expect([clock('7'), clock('7pm'), clock('12am'), clock('12 p.m.'), clock('19:30'), clock('noon'), clock('3', true), clock('8', true)]).toEqual(['07:00', '19:00', '00:00', '12:00', '19:30', '12:00', '15:00', '08:00']);
    expect([clock('25'), clock('13pm'), clock('7:75'), clock('soon')]).toEqual([null, null, null, null]);
  });
  it('reads lengths', () => {
    expect([duration('90 s'), duration('1 hour 30 min'), duration('1h30m'), duration('an hour'), duration('2 hours and 5 minutes')]).toEqual([90_000, 5_400_000, 5_400_000, 3_600_000, 7_500_000]);
    expect([duration('0 min'), duration('5 bananas'), duration('')]).toEqual([null, null, null]);
  });
});

describe('requests', () => {
  it.each([
    ['open notes', { do: 'open', app: 'notes' }],
    ['Please open the shell', { do: 'open', app: 'terminal' }],
    ['open budget 2026', { do: 'open-file', name: 'budget 2026' }],
    ['timer 10 minutes', { do: 'timer', ms: 600_000 }],
    ['set a timer for 5', { do: 'timer', ms: 300_000 }],
    ['set a timer for 8 min for Pasta', { do: 'timer', ms: 480_000, label: 'Pasta' }],
    ['20-minute timer', { do: 'timer', ms: 1_200_000 }],
    ['Remind me to stretch in 20 min', { do: 'timer', ms: 1_200_000, label: 'Stretch' }],
    ['remind me to call Sam at 5pm', { do: 'event', title: 'Call Sam', date: '2026-12-26', start: '17:00', reminder: true }],
    ['remind me to call Sam at 9am', { do: 'event', title: 'Call Sam', date: '2026-12-27', start: '09:00', reminder: true }],
    ['remind me to pay rent on monday', { do: 'task', task: { title: 'Pay rent', due: '2026-12-28' } }],
    ['schedule Lunch with Sam tomorrow at 1pm', { do: 'event', title: 'Lunch with Sam', date: '2026-12-27', start: '13:00', end: '14:00', reminder: false }],
    ['add event Review from 2 to 4pm on friday', { do: 'event', title: 'Review', date: '2027-01-01', start: '14:00', end: '16:00' }],
    ['schedule Night shift tomorrow at 11pm for 2 hours', { do: 'event', start: '23:00', end: '01:00', date: '2026-12-27', endDate: '2026-12-28' }],
    ['new event Holiday tomorrow', { do: 'event', title: 'Holiday', date: '2026-12-27', start: undefined }],
    ['wake me up at 7', { do: 'alarm', time: '07:00', days: [] }],
    ['set an alarm for 6:30 am every weekday', { do: 'alarm', time: '06:30', days: [1, 2, 3, 4, 5] }],
    ['alarm at 9 on saturday and sunday', { do: 'alarm', time: '09:00', days: [6, 0] }],
    ["what's on tomorrow?", { do: 'agenda', from: '2026-12-27', to: '2026-12-27' }],
    ['my schedule', { do: 'agenda', label: 'today' }],
    ['add task Send invoice tomorrow !high #work', { do: 'task', task: { title: 'Send invoice', due: '2026-12-27', priority: 'high', board: 'w' } }],
    ['Add milk to my list', { do: 'task', task: { title: 'milk' } }],
    ['New note called Trip Ideas', { do: 'note', title: 'Trip Ideas' }],
    ['focus for 45 minutes', { do: 'focus', minutes: 45 }],
    ['stop focus', { do: 'focus-stop' }],
    ['dark mode', { do: 'theme', theme: 'dark' }],
    ['turn off do not disturb', { do: 'dnd', on: false }],
    ['turn off notifications', { do: 'dnd', on: true }],
    ['what is 18% of 2,450', { do: 'value', value: 441 }],
    ['5 miles in km', { do: 'convert', amount: 5, from: { id: 'mi' }, to: { id: 'km' } }],
    ['100 f to c', { do: 'convert', amount: 100, from: { id: '°F' }, to: { id: '°C' } }],
    ['how many grams in a pound', { do: 'convert', amount: 1, from: { id: 'lb' }, to: { id: 'g' } }],
    ['what time is it in Tokyo', { do: 'time-in', zone: 'Asia/Tokyo' }],
    ['time in mumbai', { do: 'time-in', place: 'mumbai' }],
    ['find budget', { do: 'find', query: 'budget' }],
    ['lock my screen', { do: 'lock' }],
  ])('%s', (text, want) => { expect(ask(text)).toMatchObject(want); });

  it.each([
    'Why is dark mode popular?', 'What does do not disturb do?', 'How does a timer work', 'Is it hard to focus for hours?', 'Show me how to cook rice for ten people',
    'Write a note of thanks to my teacher', 'Tell me about encryption', 'start with the basics of quantum physics', 'Who invented the alarm clock?', 'lock picking history', 'explain light', '',
    'remind me why the sky is blue', 'what is the meaning of life',
  ])('leaves alone: %s', (text) => { expect(ask(text)).toBeNull(); });

  it('stays quick with hostile input', () => {
    const t = performance.now();
    for (const s of ['1'.repeat(299), 'remind me ' + 'at 5 '.repeat(55), 'schedule ' + ' '.repeat(250) + 'x', '(('.repeat(140), 'timer ' + '1 h '.repeat(70)]) ask(s);
    expect(performance.now() - t).toBeLessThan(1000);
  });
});

describe('digest', () => {
  it('uses only sentences that are in the text, in order', () => {
    const src = '# Plan\n\nThe garden project needs a budget. We met on Tuesday. The garden budget covers soil, seeds and tools for the project.\n\n```\nsecret code\n```\n\n- [ ] Buy seeds for the garden project soon.\n';
    const d = digest(src, 2);
    expect(d.headings).toEqual(['Plan']);
    expect(d.sentences.length).toBe(2);
    let at = -1;
    for (const s of d.sentences) { const i = src.indexOf(s); expect(i).toBeGreaterThan(at); at = i; }
  });
  it('copes with nothing at all', () => { expect(digest('')).toMatchObject({ words: 0, sentences: [], headings: [] }); });
});
