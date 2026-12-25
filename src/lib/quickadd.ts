/** Turns "Call the bank tomorrow !high #work" into a task. Words that aren't understood stay in the title. */
import { addDays, parseYmd, ymd } from './recur';

export interface QuickTask { title: string; due?: string; priority?: 'low' | 'med' | 'high'; board?: string }

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const PRIORITY: Record<string, QuickTask['priority']> = { high: 'high', h: 'high', urgent: 'high', med: 'med', medium: 'med', m: 'med', low: 'low', l: 'low' };

export function parseQuickTask(text: string, today: string, boards: { id: string; name: string }[] = []): QuickTask {
  const out: QuickTask = { title: '' };
  let s = ` ${text.replace(/\s+/g, ' ').trim()} `;
  /** Removes the match when `use` accepts it. */
  const take = (re: RegExp, use: (m: RegExpExecArray) => boolean) => {
    const m = re.exec(s);
    if (m && use(m)) s = `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`;
  };
  take(/ !([a-z]+)(?= )/i, (m) => { const p = PRIORITY[m[1].toLowerCase()]; if (p) out.priority = p; return !!p; });
  take(/ #([^\s#]+)(?= )/, (m) => {
    const flat = (x: string) => x.toLowerCase().replace(/[\s_-]+/g, '');
    const b = boards.find((x) => flat(x.name) === flat(m[1])) ?? boards.find((x) => flat(x.name).startsWith(flat(m[1])));
    if (b) out.board = b.id;
    return !!b;
  });
  const due = (d: string) => { out.due = d; return true; };
  const rules: [RegExp, (m: RegExpExecArray) => boolean][] = [
    [/ (?:by |on )?(\d{4}-\d{2}-\d{2})(?= )/, (m) => ymd(parseYmd(m[1])) === m[1] && due(m[1])],
    [/ (?:by |due )?(today|tonight)(?= )/i, () => due(today)],
    [/ (?:by |due )?(tomorrow|tmrw)(?= )/i, () => due(addDays(today, 1))],
    [/ in (\d{1,3}) (day|week)s?(?= )/i, (m) => due(addDays(today, Number(m[1]) * (m[2].toLowerCase() === 'week' ? 7 : 1)))],
    [/ next week(?= )/i, () => due(addDays(today, 7))],
    [new RegExp(` (?:by |on |next |this )(${WEEKDAYS.map((d) => `${d}|${d.slice(0, 3)}`).join('|')})(?= )`, 'i'), (m) => {
      const want = WEEKDAYS.findIndex((d) => d.startsWith(m[1].toLowerCase()));
      return due(addDays(today, ((want - parseYmd(today).getDay() + 6) % 7) + 1));
    }],
  ];
  for (const [re, use] of rules) if (!out.due) take(re, use);
  out.title = s.replace(/\s+/g, ' ').trim();
  // "Tomorrow" on its own is a title, not a date for nothing.
  return out.title ? out : { title: text.trim() };
}
