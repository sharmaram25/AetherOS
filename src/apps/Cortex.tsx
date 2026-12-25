import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Sparkles, Send, Paperclip, Trash2, Cpu, Download, ShieldCheck, Square, X, Zap, FileText, AlertTriangle, Copy, NotebookPen, RefreshCw, ChevronDown, Play, Power, ArrowDown } from 'lucide-react';
import { allApps, type AppProps } from '../kernel/registry';
import { getAppData, loadAppData, setAppData, useAppData } from '../kernel/appdata';
import { vfs } from '../kernel/vfs';
import { wm } from '../kernel/windows';
import { dialog } from '../kernel/dialog';
import { settings, useSettings } from '../kernel/settings';
import { session, useSession } from '../kernel/session';
import { timers, CALENDAR_DEFAULT, CLOCK_DEFAULT, nextRing, type CalendarData, type CalEvent, type ClockData, type Alarm } from '../kernel/scheduler';
import { toast, toastUndo } from '../kernel/notify';
import { randomId } from '../kernel/crypto';
import { openPath } from '../kernel/launcher';
import { copyText } from '../kernel/privacy';
import { formatNumber } from '../lib/calc';
import { digest } from '../lib/digest';
import { display } from '../lib/display';
import { formatDuration, formatHm } from '../lib/format';
import { parseIntent, type Intent } from '../lib/intent';
import { isTextMime } from '../lib/mime';
import { renderMarkdown } from '../lib/markdown';
import { HOME, basename } from '../lib/path';
import { expand, parseYmd, sortDay, ymd, addDays } from '../lib/recur';
import { convert, unitText } from '../lib/units';
import { cityOf } from '../lib/zones';
import { WALLPAPERS } from '../shell/Wallpaper';
import { emptyTrash } from '../shell/commands';
import { Button, IconButton, Select, Badge, cx, openMenuAt } from '../ui';
import { useLinkGuard } from './shared';
import { CORTEX_DEFAULT, MODELS, answer, deleteModel, forgetFiles, gpuReady, loadModel, messages, modelOf, say, stopAnswer, unloadModel, useCortex, type CortexData, type Msg } from './cortexEngine';

/* ---------- Carrying out requests: instant, private, no model needed ---------- */

/** Names come from people and files; they must show up exactly as written. */
const lit = (s: string) => s.replace(/[\\`*_[\]<>#|~&]/g, (c) => `&#${c.charCodeAt(0)};`);
const b = (s: string) => `**${lit(s.trim())}**`;
const hm = (t: string) => formatHm(t, settings().use24h);
function dayName(d: string) {
  const today = ymd(new Date());
  if (d === today) return 'today';
  if (d === addDays(today, 1)) return 'tomorrow';
  return parseYmd(d).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}

interface TaskLite { id: string; title: string; status: string; due?: string; priority: string }
type TaskData = { tasks: TaskLite[]; boards: { id: string; name: string }[] };
const NO_TASKS: TaskData = { tasks: [], boards: [] };

async function carryOut(i: Intent): Promise<string> {
  const set = useSettings.getState().set;
  switch (i.do) {
    case 'help': return `I can do these things right away, even offline:\n\n- **Plan** — “schedule lunch with Sam tomorrow at 1pm”, “what’s on this week”\n- **Remember** — “remind me to call the bank at 5pm”, “add task send invoice friday !high”\n- **Time** — “timer 10 minutes”, “wake me at 7 every weekday”, “focus for 45 minutes”, “time in Tokyo”\n- **Write** — “new note called Groceries”\n- **Calculate** — “18% of 2450”, “5 miles in km”\n- **Find and open** — “find budget”, “open notes”\n- **Adjust** — “dark mode”, “do not disturb on”, “wallpaper ember”, “lock my screen”\n- **Summarize** — attach a text file and say “summarize”\n\nFor open questions, load a language model below. It runs on your own graphics card, and nothing you type leaves this device.`;
    case 'hello': return `Hi ${lit(settings().userName.split(' ')[0])}! Ask me to plan something, set a timer or find a file. Type **help** to see what I can do.`;
    case 'lock': setTimeout(() => void session.lock(), 700); return 'Locking now.';
    case 'now': { const d = new Date(); return `It’s **${hm(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`)}** on ${d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}.`; }
    case 'privacy': return 'Your files are encrypted with **AES-256-GCM** and stay on this device, and so does this conversation. [Open Shield](#/shield) to see your privacy score and a live network log.';
    case 'empty-trash': await emptyTrash(); return vfs.list('/Trash').length ? 'Nothing was deleted.' : 'The Trash is empty.';
    case 'open': wm.open(i.app); return `Opened ${b(allApps().find((a) => a.id === i.app)?.name ?? i.app)}.`;
    case 'open-file': {
      const hit = vfs.search(i.name, 1)[0];
      if (!hit) return `I couldn’t find an app or file called ${b(i.name)}.`;
      await openPath(hit.path);
      return `Opened ${b(hit.name)}.`;
    }
    case 'note': {
      const path = vfs.uniquePath(`${HOME}/Notes`, `${i.title.replace(/[/\\:*?"<>|]/g, '-').slice(0, 80)}.md`);
      await vfs.writeText(path, `# ${i.title}\n\n`);
      wm.open('notes', { path });
      return `Created the note ${b(i.title)}.`;
    }
    case 'task': {
      const d = await loadAppData<TaskData>('tasks', NO_TASKS);
      const task = { id: randomId(8), status: 'todo', created: Date.now(), ...i.task, priority: i.task.priority ?? 'med', board: i.task.board ?? d.boards[0]?.id ?? 'personal' };
      setAppData<TaskData>('tasks', (t) => ({ ...t, tasks: [...t.tasks, task] }), NO_TASKS);
      toastUndo('Task added', () => setAppData<TaskData>('tasks', (t) => ({ ...t, tasks: t.tasks.filter((x) => x.id !== task.id) }), NO_TASKS));
      return `Added ${b(task.title)} to your [tasks](#/tasks)${i.task.due ? `, due ${dayName(i.task.due)}` : ''}.`;
    }
    case 'event': {
      await loadAppData('calendar', CALENDAR_DEFAULT);
      const e: CalEvent = { id: randomId(10), title: i.title, date: i.date, endDate: i.endDate, allDay: !i.start, start: i.start, end: i.end ?? i.start, color: i.reminder ? '#f59e0b' : '#6366f1', remind: i.reminder ? 0 : i.start ? 10 : null };
      setAppData<CalendarData>('calendar', (d) => ({ ...d, events: [...d.events, e] }), CALENDAR_DEFAULT);
      toastUndo(i.reminder ? 'Reminder set' : 'Event added', () => setAppData<CalendarData>('calendar', (d) => ({ ...d, events: d.events.filter((x) => x.id !== e.id) }), CALENDAR_DEFAULT));
      const at = `${dayName(i.date)}${i.start ? ` at ${hm(i.start)}` : ''}`;
      return i.reminder ? `I’ll remind you to ${b(i.title[0].toLowerCase() + i.title.slice(1))} ${at}. It’s in your [calendar](#/calendar/${i.date}).` : `Added ${b(i.title)} to your [calendar](#/calendar/${i.date}), ${at}${i.end ? ` until ${hm(i.end)}` : ''}.`;
    }
    case 'agenda': {
      const [{ events }, { tasks }] = await Promise.all([loadAppData('calendar', CALENDAR_DEFAULT), loadAppData<TaskData>('tasks', NO_TASKS)]);
      const byDay = expand(events, i.from, i.to);
      const out: string[] = [];
      for (let d = i.from; d <= i.to; d = addDays(d, 1)) {
        const list = sortDay(byDay.get(d)).map(({ event: e, first }) => `- ${e.allDay || !first ? '' : `${hm(e.start!)} · `}${b(e.title)}${e.location ? ` · ${lit(e.location)}` : ''}`);
        const due = tasks.filter((t) => t.status !== 'done' && (t.due === d || (d === i.from && d === ymd(new Date()) && t.due && t.due < d))).map((t) => `- ${lit(t.title)} (task${t.due! < d ? `, was due ${dayName(t.due!)}` : ' due'})`);
        if (list.length + due.length) out.push(`${i.from === i.to ? '' : `**${dayName(d).replace(/^./, (c) => c.toUpperCase())}**\n\n`}${[...list, ...due].join('\n')}`);
      }
      return out.length ? `Here’s ${i.label}:\n\n${out.join('\n\n')}` : `Nothing is planned for ${i.label}.`;
    }
    case 'alarm': {
      await loadAppData('clock', CLOCK_DEFAULT);
      const a: Alarm = { id: randomId(8), time: i.time, label: 'Alarm', days: i.days, enabled: true, since: Date.now() };
      setAppData<ClockData>('clock', (d) => ({ ...d, alarms: [...d.alarms, a] }), CLOCK_DEFAULT);
      toastUndo('Alarm set', () => setAppData<ClockData>('clock', (d) => ({ ...d, alarms: d.alarms.filter((x) => x.id !== a.id) }), CLOCK_DEFAULT));
      const next = nextRing(a, Date.now());
      return `[Alarm](#/clock/alarm) set for **${hm(i.time)}**${next ? `, next ${dayName(ymd(new Date(next)))}` : ''}. It rings while AetherOS is open.`;
    }
    case 'timer': {
      const id = timers.add(i.ms, i.label ?? 'Timer');
      toastUndo('Timer started', () => timers.remove(id));
      return `${i.label ? `Timer for ${b(i.label)}` : 'Timer'} started: **${formatDuration(i.ms)}**. It keeps running if you close me. [Open Clock](#/clock/timer)`;
    }
    case 'focus': { const [f, r] = getAppData<ClockData>('clock', CLOCK_DEFAULT).focus ?? [25, 5]; timers.startFocus(i.minutes ?? f, r); return `Focus started for **${i.minutes ?? f} minutes**. Notifications are silenced until it ends. [Open Clock](#/clock/focus)`; }
    case 'focus-stop': timers.stopFocus(); return 'Focus session ended.';
    case 'theme': set({ theme: i.theme }); return `Switched to **${i.theme} mode**.`;
    case 'dnd': set({ dnd: i.on }); return `Do Not Disturb is **${i.on ? 'on' : 'off'}**.`;
    case 'wallpaper': {
      const w = WALLPAPERS.find((x) => x.id === i.name || x.name.toLowerCase() === i.name);
      if (!w) return `These wallpapers are available: ${WALLPAPERS.map((x) => x.name).join(', ')}.`;
      const old = settings().wallpaper;
      set({ wallpaper: w.id });
      toastUndo('Wallpaper changed', () => set({ wallpaper: old }));
      return `Wallpaper changed to **${w.name}**.`;
    }
    case 'value': return `**${formatNumber(i.value)}**`;
    case 'convert': return `${unitText(i.amount)} ${i.from.id} = **${unitText(convert(i.amount, i.from, i.to))} ${i.to.id}**`;
    case 'time-in': return `It’s **${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: !settings().use24h, timeZone: i.zone })}** in ${i.place === cityOf(i.zone) ? i.place : i.place.replace(/(^|\s)\S/g, (c) => c.toUpperCase())}, ${new Date().toLocaleDateString([], { weekday: 'long', timeZone: i.zone })}.`;
    case 'find': {
      const names = vfs.search(i.query, 8).map((n) => n.path);
      const inside = (await vfs.grep(i.query, HOME, 8)).filter((g) => !names.includes(g.node.path));
      if (!names.length && !inside.length) return `No file is called ${b(i.query)} or mentions it.`;
      const row = (path: string, more = '') => `- [${lit(basename(path))}](#file:${encodeURIComponent(path)})${more}`;
      return [names.length && names.map((p) => row(p)).join('\n'), inside.length && `Mentioned in:\n\n${inside.map((g) => row(g.node.path, ` · ${lit(g.line.slice(0, 90))}`)).join('\n')}`].filter(Boolean).join('\n\n');
    }
  }
}

/* ---------- View ---------- */
const MAX_FILE = 2_000_000;
const SUGGESTIONS = ['What can you do?', 'What’s on today?', 'Schedule lunch tomorrow at 1pm', 'Timer 5 minutes', '5 miles in km'];
const Mark = ({ size = 28, pulse }: { size?: number; pulse?: boolean }) => (
  <div className="rounded-lg bg-gradient-to-br from-violet-500 to-cyan-500 flex items-center justify-center text-white shrink-0" style={{ width: size, height: size, borderRadius: size * 0.28 }}><Sparkles size={size * 0.48} className={cx(pulse && 'animate-pulse')} /></div>
);

export default function Cortex({ win }: AppProps) {
  const [data, setData, loaded] = useAppData<CortexData>('cortex', CORTEX_DEFAULT);
  const { phase, model: running, progress, busy, text } = useCortex();
  const [input, setInput] = useState('');
  const [working, setWorking] = useState(false);
  const [gpu, setGpu] = useState<boolean | null>(null);
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [away, setAway] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const modelBtn = useRef<HTMLButtonElement>(null);
  const guard = useLinkGuard();
  const ready = phase === 'ready';
  const chosen = modelOf(data.model), have = !!data.have?.includes(chosen.id);

  useEffect(() => { let on = true; void gpuReady().then((ok) => on && setGpu(ok)); return () => { on = false; }; }, []);

  // Follow the answer, unless someone scrolled up to read.
  const toEnd = (smooth = false) => scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  const last = data.messages.at(-1);
  useLayoutEffect(() => { if (!away || last?.role === 'user') toEnd(); }, [last?.id, text, working, phase]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { const el = field.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 140)}px`; } }, [input]);
  const focus = () => { if (!display().touch) requestAnimationFrame(() => field.current?.focus()); };

  const send = async (raw: string) => {
    const t = raw.trim(), att = file;
    if (!t || busy || working) return;
    setInput(''); setFile(null); setAway(false);
    setWorking(true);
    try {
      const boards = getAppData<TaskData>('tasks', NO_TASKS).boards;
      const intent = att ? null : parseIntent(t, { now: new Date(), apps: allApps(), boards });
      say({ role: 'user', content: t, attachment: att?.name, local: !!intent }, att ?? undefined);
      if (intent) { say({ role: 'assistant', content: await carryOut(intent), local: true }); return; }
      if (useCortex.getState().phase === 'ready') { void answer().then(focus); return; }
      if (att) {
        const d = digest(att.text);
        const facts = `${d.words.toLocaleString()} words · about ${d.minutes} min to read`;
        say({ role: 'assistant', local: true, content: d.sentences.length
          ? `**${lit(att.name)}** · ${facts}\n\n${d.headings.length > 1 ? `Sections: ${d.headings.map(lit).join(' · ')}\n\n` : ''}The sentences that say the most:\n\n${d.sentences.map((s) => `> ${lit(s)}`).join('\n>\n')}\n\nThese are quoted from the file. ${gpu ? 'To ask questions about it, load a language model below.' : ''}`
          : `**${lit(att.name)}** · ${facts}. There aren’t enough full sentences in it to pick highlights.` });
        return;
      }
      say({ role: 'assistant', local: true, content: gpu
        ? 'I can carry out requests right away (type **help** for examples). For a question like this, load a language model below. It runs privately on your graphics card.'
        : 'I can carry out requests (type **help** for examples), but not answer open questions here: this browser can’t use the graphics card for a language model.' });
    } catch (e) {
      say({ role: 'system', content: (e as Error).message || 'That didn’t work.' });
    } finally { setWorking(false); focus(); }
  };

  // Opened with a question, for example from Spotlight. Forgotten at once: a restored window must not ask again.
  const asked = win.data?.prompt as string | undefined;
  const done = useRef<unknown>(null);
  useEffect(() => {
    if (!asked || !loaded || done.current === win.data) return;
    done.current = win.data;
    wm.setData(win.id, undefined);
    if (busy || working) setInput(asked); else void send(asked);
  }, [win.data?._n, loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    if (!have) {
      const est = await navigator.storage?.estimate?.().catch(() => null);
      const free = est?.quota ? est.quota - (est.usage ?? 0) : Infinity;
      const ok = await dialog.confirm({
        title: `Download ${chosen.name}?`,
        message: `${chosen.size} will be downloaded once from huggingface.co and kept in this browser${useSession.getState().mode === 'guest' ? ', also after this guest session ends' : ''}.${free < chosen.bytes * 1.1 ? '\n\nYour browser may not have enough free storage for it.' : ''}\n\nOnly the model is fetched. Your messages and files are never sent anywhere.`,
        confirmLabel: 'Download',
      });
      if (!ok) return;
    }
    await loadModel(chosen.id);
    focus();
  };

  const attach = async () => {
    const p = await dialog.open({ title: 'Choose a text file for Cortex to read', extensions: ['md', 'txt', 'js', 'ts', 'json', 'csv', 'html', 'css', 'py', 'log', 'xml', 'yaml', 'yml'] });
    if (!p) return;
    const node = vfs.stat(p);
    if (!node || !isTextMime(node.mime)) { toast('Cortex can only read text files', 'warn'); return; }
    if (node.size > MAX_FILE) { toast('That file is too large', 'warn', 'Cortex reads text files up to 2 MB.'); return; }
    try { setFile({ name: basename(p), text: await vfs.readText(p) }); if (!input) setInput('Summarize this file'); focus(); }
    catch (e) { toast('Couldn’t read that file', 'error', (e as Error).message); }
  };

  const clear = () => {
    stopAnswer();
    const old = messages();
    setData((d) => ({ ...d, messages: [] }));
    toastUndo('Conversation cleared', () => setData((d) => ({ ...d, messages: [...old, ...d.messages].slice(-200) })));
    forgetFiles();
  };
  const saveNote = async (m: Msg) => {
    const path = vfs.uniquePath(`${HOME}/Notes`, 'From Cortex.md');
    await vfs.writeText(path, `${m.content}\n`);
    toast('Saved as a note', 'success');
    wm.open('notes', { path });
  };
  const again = (m: Msg) => { setData((d) => ({ ...d, messages: d.messages.filter((x) => x.id !== m.id) })); setAway(false); void answer(); };
  const modelMenu = () => modelBtn.current && openMenuAt(modelBtn.current, [
    ...MODELS.map((m) => ({ label: `${m.name} · ${data.have?.includes(m.id) ? 'downloaded' : m.size}`, checked: running === m.id, disabled: busy, onClick: () => { if (running !== m.id) { void unloadModel(); setData((d) => ({ ...d, model: m.id })); } } })),
    { separator: true as const },
    { label: 'Turn off (frees graphics memory)', icon: Power, onClick: () => void unloadModel() },
    { label: `Delete ${modelOf(running!).name}`, icon: Trash2, danger: true, onClick: () => void remove(running!) },
  ]);
  const remove = async (id: string) => {
    if (!(await dialog.confirm({ title: `Delete ${modelOf(id).name}?`, message: `This frees ${modelOf(id).size.replace('~', 'about ')} in this browser. You can download it again later.`, confirmLabel: 'Delete', danger: true }))) return;
    try { await deleteModel(id); toast('Model deleted', 'success'); } catch (e) { toast('Couldn’t delete the model', 'error', (e as Error).message); }
  };

  const onLink = (e: React.MouseEvent) => {
    const href = (e.target as HTMLElement).closest('a')?.getAttribute('href');
    if (href?.startsWith('#file:')) {
      e.preventDefault();
      let path = ''; try { path = decodeURIComponent(href.slice(6)); } catch { /* not ours */ }
      if (path && vfs.exists(path)) void openPath(path); else toast('That file isn’t there any more', 'warn');
      return;
    }
    guard(e);
  };

  return (
    <div className="h-full flex flex-col">
      <div className="h-12 shrink-0 flex items-center gap-2 px-3 border-b border-line">
        <Mark />
        <div className="flex-1 min-w-0">
          <div className="text-[13.5px] font-semibold leading-tight">Cortex</div>
          {ready
            ? <button ref={modelBtn} onClick={modelMenu} aria-haspopup="menu" className="max-w-full text-[11px] text-muted hover:text-fg flex items-center gap-1 rounded"><span className="w-1.5 h-1.5 rounded-full bg-success shrink-0" /><span className="truncate">{modelOf(running!).name} · on this device</span><ChevronDown size={11} className="shrink-0" /></button>
            : <div className="text-[11px] text-muted flex items-center gap-1"><Zap size={10} className="shrink-0" /><span className="truncate">Carries out requests, instantly and offline</span></div>}
        </div>
        <Badge tone="success" className="@max-sm/app:hidden"><ShieldCheck size={10} /> Private</Badge>
        <IconButton icon={Trash2} label="Clear conversation" disabled={!data.messages.length} onClick={clear} />
      </div>

      <div className="relative flex-1 min-h-0">
        <div
          ref={scroller} role="log" aria-label="Conversation" tabIndex={0}
          onScroll={(e) => { const el = e.currentTarget; setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 80); }}
          className="h-full overflow-y-auto px-4 @max-sm/app:px-3 py-5 space-y-4 outline-none" onClick={onLink}
        >
          {loaded && !data.messages.length && (
            <div className="flex flex-col items-center text-center pt-6 @max-sm/app:pt-2 animate-fade-in">
              <Mark size={64} />
              <div className="mt-4 text-[20px] font-semibold">How can I help?</div>
              <div className="text-[13px] text-muted mt-1 max-w-sm">I run entirely on this device. Nothing you ask is ever sent to a server.</div>
              <div className="flex flex-wrap gap-2 justify-center mt-6 max-w-md">
                {SUGGESTIONS.map((s) => <button key={s} onClick={() => void send(s)} className="min-h-8 px-3.5 rounded-full bg-hover border border-line hover:border-accent hover:text-accent text-[12.5px] transition-colors">{s}</button>)}
              </div>
            </div>
          )}
          {data.messages.map((m, i) => m.role === 'system'
            ? <div key={m.id} role="status" className="text-center text-[11.5px] text-muted max-w-md mx-auto">{m.content}</div>
            : <Bubble key={m.id} m={m} onNote={saveNote} onAgain={ready && !busy && !m.local && i === data.messages.length - 1 ? again : undefined} />)}
          {(busy || working) && (
            <div className="flex gap-3">
              <Mark pulse />
              <div className="max-w-[85%] min-w-0 rounded-2xl rounded-bl-md px-3.5 py-2.5 bg-hover border border-line text-[13.5px]">
                {text ? <Prose src={text} /> : <span className="flex gap-1 py-1.5" aria-label="Thinking">{[0, 1, 2].map((i) => <span key={i} className="w-1.5 h-1.5 rounded-full bg-muted animate-bounce" style={{ animationDelay: `${i * 0.15}s` }} />)}</span>}
              </div>
            </div>
          )}
        </div>
        {away && <button aria-label="Go to the latest message" onClick={() => { setAway(false); toEnd(true); }} className="absolute bottom-3 left-1/2 -translate-x-1/2 w-9 h-9 rounded-full glass border border-line-strong shadow-lg flex items-center justify-center animate-fade-in"><ArrowDown size={16} /></button>}
      </div>

      {!ready && gpu !== null && (
        <div className="mx-3 mb-2 rounded-xl border border-line bg-hover p-3">
          {phase === 'loading' ? (
            <div>
              <div className="flex items-center gap-2 text-[12px] mb-1.5"><span className="flex-1 min-w-0 truncate text-muted" title={progress.text}>{modelOf(running ?? data.model).name}: {progress.text}</span><span className="tabular-nums">{Math.round(progress.p * 100)}%</span><Button size="sm" variant="ghost" onClick={() => void unloadModel()}>Cancel</Button></div>
              <div role="progressbar" aria-valuenow={Math.round(progress.p * 100)} aria-valuemin={0} aria-valuemax={100} aria-label="Loading the model" className="h-1.5 rounded-full bg-line overflow-hidden"><div className="h-full bg-accent transition-[width]" style={{ width: `${progress.p * 100}%` }} /></div>
            </div>
          ) : gpu ? (
            <>
              <div className="flex items-center gap-2">
                <Cpu size={16} className="text-accent shrink-0 @max-sm/app:hidden" />
                <Select value={chosen.id} onChange={(v) => setData((d) => ({ ...d, model: v }))} options={MODELS.map((m) => ({ value: m.id, label: `${m.name} · ${data.have?.includes(m.id) ? 'downloaded' : m.size}` }))} className="flex-1 min-w-0" />
                <Button size="sm" variant="primary" icon={have ? Play : Download} onClick={() => void start()}>{have ? 'Start' : 'Download'}</Button>
                {have && <IconButton icon={Trash2} label={`Delete ${chosen.name} from this browser`} onClick={() => void remove(chosen.id)} />}
              </div>
              <div className="text-[11px] text-faint mt-1.5">{chosen.note}. {have ? 'Already in this browser; works offline.' : 'Downloaded once, then works offline.'}</div>
            </>
          ) : <div className="flex items-center gap-2 text-[12px] text-muted"><AlertTriangle size={14} className="text-warn shrink-0" /> Open questions need a browser with WebGPU and a supported graphics card. Everything under “help” works without it.</div>}
        </div>
      )}

      <div className="p-3 pt-0">
        {file && (
          <div className="mb-2 max-w-full inline-flex items-center gap-2 h-7 pl-2.5 pr-1 rounded-lg bg-accent/12 text-accent text-[12px]">
            <FileText size={12} className="shrink-0" /><span className="truncate">{file.name}</span><button aria-label={`Remove ${file.name}`} onClick={() => setFile(null)} className="w-5 h-5 shrink-0 rounded hover:bg-accent/20 flex items-center justify-center"><X size={11} /></button>
          </div>
        )}
        <div className="flex items-end gap-2 rounded-2xl border border-line-strong bg-hover focus-within:border-accent focus-within:ring-3 focus-within:ring-accent/15 p-1.5 transition-all">
          <IconButton icon={Paperclip} label="Attach a text file" onClick={() => void attach()} />
          <textarea
            ref={field} value={input} rows={1} autoFocus={!display().touch} aria-label="Message Cortex"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return; // choosing a character, not sending
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(input); }
              else if (e.key === 'Escape' && busy) { e.preventDefault(); e.stopPropagation(); stopAnswer(); }
              else if (e.key === 'ArrowUp' && !input) { const q = data.messages.findLast((m) => m.role === 'user'); if (q) { e.preventDefault(); setInput(q.content); } }
            }}
            placeholder="Ask, or say what to do…"
            className="flex-1 min-w-0 bg-transparent outline-none resize-none text-[13.5px] leading-5 py-1.5"
          />
          {busy
            ? <IconButton icon={Square} label="Stop" onClick={stopAnswer} />
            : <button aria-label="Send" onClick={() => void send(input)} disabled={!input.trim() || working} className="w-8 h-8 shrink-0 rounded-xl bg-accent text-accent-fg flex items-center justify-center disabled:opacity-40 transition-opacity"><Send size={15} /></button>}
        </div>
      </div>
    </div>
  );
}

function Prose({ src }: { src: string }) {
  return <div className="prose-aether !text-[13.5px] break-words [&_pre]:overflow-x-auto [&>*:first-child]:!mt-0 [&>*:last-child]:!mb-0" dangerouslySetInnerHTML={{ __html: renderMarkdown(src) }} />;
}

function Bubble({ m, onNote, onAgain }: { m: Msg; onNote: (m: Msg) => void; onAgain?: (m: Msg) => void }) {
  const mine = m.role === 'user';
  return (
    <div className={cx('group/msg flex gap-3', mine && 'justify-end')}>
      {!mine && <Mark />}
      <div className={cx('min-w-0 max-w-[85%] flex flex-col', mine ? 'items-end' : 'items-start')}>
        <div className={cx('max-w-full rounded-2xl px-3.5 py-2.5 text-[13.5px] selectable', mine ? 'bg-accent text-accent-fg rounded-br-md' : 'bg-hover border border-line rounded-bl-md')}>
          {m.attachment && <div className="text-[11.5px] opacity-80 flex items-center gap-1 mb-1"><FileText size={11} className="shrink-0" /><span className="truncate">{m.attachment}</span></div>}
          {mine ? <div className="whitespace-pre-wrap break-words">{m.content}</div> : <Prose src={m.content} />}
          {m.stopped && <div className="text-[11px] text-faint mt-1.5">Stopped early</div>}
        </div>
        {!mine && !m.local && (
          <div className="flex gap-0.5 mt-1 opacity-0 group-hover/msg:opacity-100 focus-within:opacity-100 [[data-touch=true]_&]:opacity-100 transition-opacity">
            <IconButton icon={Copy} size={13} label="Copy" className="w-7 h-7" onClick={() => void copyText(m.content)} />
            <IconButton icon={NotebookPen} size={13} label="Save as a note" className="w-7 h-7" onClick={() => onNote(m)} />
            {onAgain && <IconButton icon={RefreshCw} size={13} label="Answer again" className="w-7 h-7" onClick={() => onAgain(m)} />}
          </div>
        )}
      </div>
    </div>
  );
}
