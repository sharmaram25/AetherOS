/**
 * Understands short requests without a language model: "timer 10 minutes", "lunch with Sam
 * tomorrow at 1pm". Only whole sentences count. A question that merely mentions "dark mode" or
 * "timer" must never change anything, so whatever isn't clearly a request returns null.
 */
import { addDays, parseYmd, ymd } from './recur';
import { parseQuickTask, type QuickTask } from './quickadd';
import { tryEvaluate, fuzzy } from './calc';
import { UNITS, type Unit } from './units';
import { cityOf, findZones } from './zones';

export type Intent =
  | { do: 'help' | 'lock' | 'now' | 'hello' | 'privacy' | 'focus-stop' | 'empty-trash' }
  | { do: 'open'; app: string } | { do: 'open-file'; name: string }
  | { do: 'note'; title: string } | { do: 'task'; task: QuickTask }
  | { do: 'event'; title: string; date: string; start?: string; end?: string; endDate?: string; reminder: boolean }
  | { do: 'agenda'; from: string; to: string; label: string }
  | { do: 'alarm'; time: string; days: number[] }
  | { do: 'timer'; ms: number; label?: string } | { do: 'focus'; minutes?: number }
  | { do: 'theme'; theme: 'dark' | 'light' } | { do: 'dnd'; on: boolean } | { do: 'wallpaper'; name: string }
  | { do: 'find'; query: string } | { do: 'value'; value: number }
  | { do: 'convert'; amount: number; from: Unit; to: Unit } | { do: 'time-in'; zone: string; place: string };

export interface IntentContext {
  now: Date;
  apps: { id: string; name: string; keywords?: string[] }[];
  boards?: { id: string; name: string }[];
}

const pad = (n: number) => String(n).padStart(2, '0');
const TIME = String.raw`(?:noon|midnight|\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?)`;
const DURATION = String.raw`\d+(?:\.\d+)?\s*(?:hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)`;

/** "7", "7:30", "7pm", "noon" → HH:MM. `day` reads a bare 1–6 as the afternoon, the way people mean meetings. */
export function clock(text: string, day = false): string | null {
  const s = text.trim().toLowerCase();
  if (s === 'noon') return '12:00';
  if (s === 'midnight') return '00:00';
  const m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?(?:m\.?)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (min > 59 || h > 23 || (m[3] && (h < 1 || h > 12))) return null;
  if (m[3]) h = (h % 12) + (m[3] === 'p' ? 12 : 0);
  else if (day && !m[2] && h >= 1 && h <= 6) h += 12;
  return `${pad(h)}:${pad(min)}`;
}

/** "1 hour 30 min", "90s", "1h30" isn't guessed at. Null when any part isn't a length of time. */
export function duration(text: string): number | null {
  let ms = 0, rest = text.trim().toLowerCase().replace(/^(?:an?|one)\s+(?=hour|minute)/, '1 ').replace(/^half an hour$/, '30 min');
  while (rest) {
    const m = /^(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?:\s*(?:,|and)?\s+|(?=\d)|$)/.exec(rest);
    if (!m) return null;
    ms += Number(m[1]) * (m[2][0] === 'h' ? 3_600_000 : m[2][0] === 'm' ? 60_000 : 1000);
    rest = rest.slice(m[0].length);
  }
  return ms > 0 ? ms : null;
}

/** Takes "at 3pm", "from 2 to 4", "for 2 hours" out of a sentence. */
function takeTime(text: string, now: Date): { rest: string; date?: string; start?: string; end?: string; endDate?: string } {
  let s = ` ${text} `, start: string | null = null, end: string | null = null, len: number | null = null;
  const cut = (m: RegExpExecArray) => { s = `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`; };
  const l = new RegExp(String.raw`\sfor (${DURATION}(?:\s+(?:and\s+)?${DURATION})?)(?=\s)`, 'i').exec(s);
  if (l) { len = duration(l[1]); if (len) cut(l); }
  const t = new RegExp(String.raw`\s(?:at|from|@)\s*(${TIME})(?:\s*(?:to|until|till|-|–)\s*(${TIME}))?(?=\s)`, 'i').exec(s)
    ?? /\s(\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?|\d{1,2}:\d{2})(?:\s*(?:to|until|till|-|–)\s*(\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?))?(?=\s)/i.exec(s);
  if (t) {
    // "2 to 4pm" means both in the afternoon.
    const half = t[2] && !/[ap]\.?m/i.test(t[1]) ? /([ap])\.?m/i.exec(t[2])?.[0] ?? '' : '';
    start = clock(t[1] + half, true);
    end = t[2] ? clock(t[2], true) : null;
    if (start) cut(t);
  }
  const { title, due } = parseQuickTask(s, ymd(now));
  const today = ymd(now);
  let date = due;
  // A time that has already passed today can only mean tomorrow.
  if (!date && start) date = start > `${pad(now.getHours())}:${pad(now.getMinutes())}` ? today : addDays(today, 1);
  if (!start || !date) return { rest: title, date };
  let endDate: string | undefined;
  if (!end) {
    const d = parseYmd(date);
    d.setHours(Number(start.slice(0, 2)), Number(start.slice(3)) + Math.round((len ?? 3_600_000) / 60_000), 0, 0);
    end = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (ymd(d) > date) endDate = ymd(d);
  } else if (end <= start) endDate = addDays(date, 1);
  return { rest: title, date, start, end, endDate };
}

const WEEK = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function unitNamed(name: string): { group: string; unit: Unit }[] {
  const s = name.trim(), flat = s.toLowerCase().replace(/^degrees?\s+/, '').replace(/^°/, '');
  const alias: Record<string, string> = { f: '°F', c: '°C', fahrenheit: '°F', celsius: '°C', centigrade: '°C', kph: 'km/h', kmh: 'km/h', foot: 'ft', feet: 'ft', inch: 'in', lbs: 'lb', gallon: 'gal', gallons: 'gal', l: 'L', ml: 'mL', knots: 'kn', gb: 'GB', mb: 'MB', kb: 'kB', tb: 'TB', metres: 'm', metre: 'm', kilometre: 'km', kilometres: 'km', litre: 'L', litres: 'L', hr: 'h', hrs: 'h', mins: 'min', sec: 's' };
  const id = Object.hasOwn(alias, flat) ? alias[flat] : s;
  const out: { group: string; unit: Unit }[] = [];
  for (const [group, list] of Object.entries(UNITS)) for (const unit of list) {
    const full = unit.name.toLowerCase().replace(/ \(us\)$/, '');
    if (unit.id === id || full === flat || full.replace(/s$/, '') === flat || full.replace(/s( per |$)/, '$1') === flat) out.push({ group, unit });
  }
  return out;
}

export function parseIntent(text: string, { now, apps, boards }: IntentContext): Intent | null {
  const t = text.trim().replace(/\s+/g, ' ').replace(/^(?:please |hey cortex,? |can you |could you |cortex,? )+/i, '').replace(/(?:,? please)?[?!.\s]*$/i, '');
  const l = t.toLowerCase();
  const today = ymd(now);
  let m: RegExpExecArray | null;
  if (!t || t.length > 300) return null;

  if (/^(?:help|what can you do|commands|what do you do)$/.test(l)) return { do: 'help' };
  if (/^(?:hi|hello|hey|yo|good (?:morning|afternoon|evening))(?: there| cortex)?$/.test(l)) return { do: 'hello' };
  if (/^lock(?: (?:my|the))?(?: (?:screen|computer|desktop))?$/.test(l)) return { do: 'lock' };
  if (/^empty (?:the |my )?trash$/.test(l)) return { do: 'empty-trash' };
  if (/^(?:what(?:'?s| is) (?:the |today'?s )?(?:time|date|day)|what (?:time|day|date) is it|time|date)(?: is it)?(?: today| now)?$/.test(l)) return { do: 'now' };
  if (/^(?:how (?:safe|secure|private) (?:is (?:this|my data)|are (?:my files|you))|(?:is|are) (?:this|my (?:data|files)|you) (?:safe|secure|private|encrypted)|privacy)$/.test(l)) return { do: 'privacy' };

  /* Look and quiet */
  if ((m = /^(?:turn on |switch to |use |enable |go |set )?(dark|light)(?: mode| theme)?(?: on)?$/.exec(l)) || (m = /^(?:switch|change|set) (?:the )?theme to (dark|light)$/.exec(l))) return { do: 'theme', theme: m[1] as 'dark' };
  if ((m = /^(?:(turn on|enable|start|turn off|disable|stop) )?(?:do not disturb|dnd|notifications)(?: (on|off))?$/.exec(l))) {
    const off = /off|disable|stop/.test(`${m[1] ?? ''} ${m[2] ?? ''}`);
    if (l.includes('notifications')) { if (m[1] || m[2]) return { do: 'dnd', on: off }; } else return { do: 'dnd', on: !off };
  }
  if ((m = /^(?:(?:set|change|switch|use) (?:the |my )?)?wallpaper (?:to )?(.+)$/.exec(l))) return { do: 'wallpaper', name: m[1] };

  /* Clock */
  if (/^(?:stop|end|cancel) (?:the |my )?(?:focus|pomodoro)(?: session)?$/.test(l)) return { do: 'focus-stop' };
  if ((m = /^(?:start |begin )?(?:a )?(?:(\d+)[ -]min(?:ute)?s? )?(?:focus|pomodoro)(?: session)?(?: for (.+))?$/.exec(l))) {
    const min = m[1] ? Number(m[1]) : m[2] ? (duration(m[2]) ?? NaN) / 60_000 : undefined;
    if (min === undefined || (min >= 1 && min <= 240)) return { do: 'focus', minutes: min };
  }
  if ((m = /^(?:set |start )?(?:a |an )?(?:timer|countdown)(?: for| of)? (.+?)(?: (?:for|called|named) (.+))?$/.exec(l)) || (m = /^(?:set |start )?(?:a |an )?(.+?) timer(?: (?:for|called|named) (.+))?$/.exec(l))) {
    const ms = duration(m[1].replace(/-/g, ' ')) ?? (/^\d+$/.test(m[1]) ? Number(m[1]) * 60_000 : null);
    if (ms) return { do: 'timer', ms, label: m[2] && t.slice(t.length - m[2].length) };
  }
  if ((m = new RegExp(String.raw`^(?:wake me(?: up)?|(?:set |add )?(?:an )?alarm)(?: at| for)? (${TIME})(?: (.+))?$`).exec(l))) {
    const time = clock(m[1]);
    const when = m[2]?.replace(/^(?:on |every )/, '');
    const days = !when || /^(?:tomorrow|today|tonight)$/.test(when) ? [] : when === 'day' || when === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : /^weekdays?$/.test(when) ? [1, 2, 3, 4, 5] : /^weekends?$/.test(when) ? [0, 6]
      : when.split(/,\s*|\s+and\s+/).map((d) => WEEK.findIndex((w) => d.replace(/s$/, '') === w || d === w.slice(0, 3)));
    if (time && !days.includes(-1)) return { do: 'alarm', time, days };
  }
  if ((m = /^(?:what(?:'s| is) the time|what time is it|time)(?: right now| now)? in (.+)$/.exec(l))) {
    const z = findZones(m[1], 1)[0];
    if (z) return { do: 'time-in', zone: z.zone, place: z.hint.startsWith('Same') ? t.slice(t.length - m[1].length) : cityOf(z.zone) };
  }

  /* Reminders, events, tasks, notes */
  if ((m = /^remind me (?:to |about |that )?(.+)$/i.exec(t))) {
    const body = m[1];
    const inTime = new RegExp(String.raw`^(?:in (${DURATION}(?:\s+(?:and\s+)?${DURATION})?|an hour|half an hour) (?:to |about )?(.+)|(.+) in (${DURATION}(?:\s+(?:and\s+)?${DURATION})?|an hour|half an hour))$`, 'i').exec(body);
    if (inTime) {
      const ms = duration(inTime[1] ?? inTime[4]), label = inTime[2] ?? inTime[3];
      if (ms && label) return { do: 'timer', ms, label: label[0].toUpperCase() + label.slice(1) };
    }
    const w = takeTime(body, now), title = w.rest.replace(/^(?:to|about)\s+/i, '');
    if (w.start && title) return { do: 'event', title: title[0].toUpperCase() + title.slice(1), date: w.date!, start: w.start, reminder: true };
    if (w.date && title) return { do: 'task', task: { title: title[0].toUpperCase() + title.slice(1), due: w.date } };
  }
  if ((m = /^(?:(?:add|create|new|make|schedule|book) (?:an? )?(?:new )?(?:calendar )?(?:event|appointment)\b(?: called| named|:)? ?|schedule |add to (?:my )?calendar:? )(.+)$/i.exec(t))) {
    const w = takeTime(m[1], now);
    if (w.rest) return { do: 'event', title: w.rest[0].toUpperCase() + w.rest.slice(1), date: w.date ?? today, start: w.start, end: w.end, endDate: w.endDate, reminder: false };
  }
  if ((m = /^(?:what(?:'s| is| do i have) (?:on|happening|planned|due|on my (?:calendar|schedule|agenda))|(?:show )?(?:me )?my (?:schedule|agenda|day|calendar)|agenda|schedule)(?: (?:for|on))?(?: (today|tomorrow|this week|the next week|next 7 days))?$/.exec(l))) {
    if (m[1] === 'tomorrow') return { do: 'agenda', from: addDays(today, 1), to: addDays(today, 1), label: 'tomorrow' };
    return m[1] && m[1] !== 'today' ? { do: 'agenda', from: today, to: addDays(today, 6), label: 'the next 7 days' } : { do: 'agenda', from: today, to: today, label: 'today' };
  }
  if ((m = /^(?:add|create|new)(?: a| an)?(?: new)? (?:task|todo|to-do)(?: to|:)? ?(.+)$/i.exec(t))) return { do: 'task', task: parseQuickTask(m[1], today, boards) };
  if ((m = /^add (.+) to (?:my )?(?:tasks|to-?dos?|to-do list|todo list|list)$/i.exec(t))) return { do: 'task', task: parseQuickTask(m[1], today, boards) };
  if ((m = /^(?:new|create|make|start)(?: a| an)?(?: new)? note(?: (?:called|titled|named|about))?(?:: ?| |$)(.*)$/i.exec(t))) return { do: 'note', title: m[1].trim() || 'Untitled' };

  /* Numbers */
  const bare = l.replace(/^(?:what(?:'s| is)|calculate|compute|calc|solve|how much is|convert|how many)\s+/, '');
  const asked = t.slice(t.length - bare.length);
  if ((m = /^(-?\d+(?:\.\d+)?)\s*%\s*of\s*(-?\d+(?:\.\d+)?)$/.exec(bare.replace(/,(?=\d{3}\b)/g, '')))) return { do: 'value', value: (Number(m[1]) * Number(m[2])) / 100 };
  if ((m = /^(-?\d+(?:[.,]\d+)?)\s*(.+?) (?:in|to|into|as) (.+)$/i.exec(asked)) || ((m = /^(\D+?) (?:are )?in (-?\d+(?:\.\d+)?|an?)\s*(.+)$/i.exec(asked)) && (m = [m[0], /^a/i.test(m[2]) ? '1' : m[2], m[3], m[1]] as unknown as RegExpExecArray))) {
    for (const a of unitNamed(m[2])) for (const b of unitNamed(m[3])) if (a.group === b.group) return { do: 'convert', amount: Number(m[1].replace(',', '.')), from: a.unit, to: b.unit };
  }
  const v = tryEvaluate(bare);
  if (v !== null) return { do: 'value', value: v };

  /* Opening and finding */
  if ((m = /^(?:find|search(?: for)?|where(?:'s| is)(?: my)?)(?: files?(?: called| named)?)? (.+)$/.exec(l))) return { do: 'find', query: m[1].replace(/^["“']|["”']$/g, '') };
  if ((m = /^(open|launch|start|show|go to)(?: up)? (?:the |my )?(.+?)(?: app)?$/.exec(l))) {
    const q = m[2];
    if (q.split(' ').length <= 3) {
      const best = apps.map((a) => ({ a, s: Math.max(fuzzy(q, a.name), a.keywords?.includes(q) ? 700 : -1) })).sort((x, y) => y.s - x.s)[0];
      if (best && best.s >= 500) return { do: 'open', app: best.a.id };
    }
    if (m[1] === 'open') return { do: 'open-file', name: q };
  }
  return null;
}

