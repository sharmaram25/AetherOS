import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, SquareKanban, List, Flag, CalendarDays, Trash2, Check, X, Inbox, Sun, Hash, Search, CheckCircle2, Circle, Repeat as RepeatIcon, ArrowDownUp, Pencil, CalendarRange } from 'lucide-react';
import type { AppProps } from '../kernel/registry';
import { useAppData } from '../kernel/appdata';
import { randomId } from '../kernel/crypto';
import { addDays, startsBetween, ymd, REPEAT_LABEL, type Repeat } from '../lib/recur';
import { parseQuickTask } from '../lib/quickadd';
import { useNav } from '../kernel/router';
import { dialog } from '../kernel/dialog';
import { toastUndo } from '../kernel/notify';
import { Button, IconButton, Input, Textarea, SidebarItem, SectionLabel, Segmented, Select, cx, openMenu, useNow, type MenuItem } from '../ui';
import { BackBar, SplitView, useWidth } from '../ui/split';

type Status = 'todo' | 'doing' | 'done';
type Priority = 'low' | 'med' | 'high';
type Sort = 'manual' | 'priority' | 'due';
interface Sub { id: string; title: string; done: boolean }
interface Task { id: string; title: string; notes?: string; status: Status; priority: Priority; due?: string; repeat?: Repeat; board: string; created: number; subtasks?: Sub[]; completedAt?: number }
interface Board { id: string; name: string; color: string }
interface Data { tasks: Task[]; boards: Board[]; view?: 'board' | 'list'; sort?: Sort }

const DEFAULT: Data = {
  boards: [{ id: 'personal', name: 'Personal', color: '#0ea5e9' }, { id: 'work', name: 'Work', color: '#a855f7' }],
  tasks: [
    { id: 't1', title: 'Explore AetherOS', status: 'doing', priority: 'med', board: 'personal', created: Date.now(), subtasks: [{ id: 's1', title: 'Open Spotlight with Ctrl K', done: false }, { id: 's2', title: 'Try the Terminal', done: false }, { id: 's3', title: 'Check your privacy score in Shield', done: false }] },
    { id: 't2', title: 'Move passwords into Keychain', status: 'todo', priority: 'high', board: 'personal', created: Date.now() },
    { id: 't3', title: 'Set a passphrase', status: 'todo', priority: 'high', board: 'personal', created: Date.now(), notes: 'Settings → Privacy & Security' },
  ],
};
const COLS: { id: Status; label: string; color: string }[] = [
  { id: 'todo', label: 'To do', color: '#94a3b8' },
  { id: 'doing', label: 'In progress', color: '#0ea5e9' },
  { id: 'done', label: 'Done', color: '#22c55e' },
];
const PRI: Record<Priority, { label: string; color: string; rank: number }> = { high: { label: 'High', color: '#ef4444', rank: 0 }, med: { label: 'Medium', color: '#f59e0b', rank: 1 }, low: { label: 'Low', color: '#94a3b8', rank: 2 } };
const BOARD_COLORS = ['#22c55e', '#f97316', '#ec4899', '#14b8a6', '#6366f1', '#0ea5e9', '#a855f7', '#ef4444'];
const SORTS: Record<Sort, string> = { manual: 'My order', priority: 'Priority', due: 'Due date' };

const sorted = (list: Task[], sort: Sort) => (sort === 'manual' ? list : [...list].sort((a, b) => (sort === 'priority' ? PRI[a.priority].rank - PRI[b.priority].rank : 0) || (a.due ?? '9').localeCompare(b.due ?? '9')));
const dayText = (d: string, today: string) => (d === today ? 'Today' : d === addDays(today, 1) ? 'Tomorrow' : d === addDays(today, -1) ? 'Yesterday' : new Date(d + 'T12:00').toLocaleDateString([], { month: 'short', day: 'numeric', year: d.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric' }));
/** The next time a repeating task is due, never in the past. */
const nextDue = (t: Task, today: string) => { const from = addDays(t.due! > today ? t.due! : today, 1); return startsBetween({ date: t.due!, repeat: t.repeat }, from, addDays(from, 800))[0]; };

export default function Tasks({ win }: AppProps) {
  const [data, setData] = useAppData<Data>('tasks', DEFAULT);
  // Another app may have written the first task before any board existed.
  const boards = data.boards?.length ? data.boards : DEFAULT.boards;
  const view = data.view ?? 'board', sort = data.sort ?? 'manual';
  const [filter, setFilter] = useState<string>('all');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ col: Status; before: string | null } | null>(null);
  const [adding, setAdding] = useState<Status | null>(null);
  const [ref, width] = useWidth<HTMLDivElement>();
  const single = width > 0 && width < 720;
  const today = ymd(useNow(60_000));

  useEffect(() => { if (win.data?.task) { setFilter('all'); setQ(''); setOpen(win.data.task); } }, [win.data?._n]); // eslint-disable-line react-hooks/exhaustive-deps
  useNav(win.id, { filter, open }, (to) => { setFilter(to.filter === 'all' || to.filter === 'today' || to.filter === 'soon' || boards.some((b) => b.id === to.filter) ? to.filter : 'all'); setOpen(to.open); });

  const boardOf = (id: string) => boards.find((b) => b.id === id);
  const active = data.tasks.filter((t) => t.status !== 'done');
  const dueNow = active.filter((t) => t.due && t.due <= today);
  const soon = active.filter((t) => t.due && t.due > today && t.due <= addDays(today, 7));
  const tasks = useMemo(() => {
    let t = data.tasks;
    if (filter === 'today') t = t.filter((x) => x.due && x.due <= today && x.status !== 'done');
    else if (filter === 'soon') t = t.filter((x) => x.due && x.due > today && x.due <= addDays(today, 7) && x.status !== 'done');
    else if (filter !== 'all') t = t.filter((x) => x.board === filter);
    const s = q.trim().toLowerCase();
    if (s) t = t.filter((x) => [x.title, x.notes, ...(x.subtasks ?? []).map((y) => y.title)].some((y) => y?.toLowerCase().includes(s)));
    return t;
  }, [data.tasks, filter, q, today]);
  const current = data.tasks.find((t) => t.id === open);

  /* ---------- Changes ---------- */
  const change = (fn: (t: Task[]) => Task[], undoTitle?: string) => {
    const before = data.tasks, after = fn(before);
    setData((d) => ({ ...d, boards, tasks: fn(d.tasks) }));
    if (!undoTitle) return;
    const old = new Map(before.map((t) => [t.id, t])), now = new Map(after.map((t) => [t.id, t]));
    const touched = new Set([...old.keys(), ...now.keys()].filter((id) => old.get(id) !== now.get(id)));
    // Put back what changed, in its old place, without touching anything edited since.
    toastUndo(undoTitle, () => setData((d) => {
      const rest = d.tasks.filter((t) => !touched.has(t.id));
      before.forEach((t, i) => { if (touched.has(t.id)) rest.splice(Math.min(i, rest.length), 0, t); });
      return { ...d, tasks: rest };
    }));
  };
  const update = (id: string, p: Partial<Task>) => {
    const t = data.tasks.find((x) => x.id === id);
    if (!t) return;
    const finishing = p.status === 'done' && t.status !== 'done';
    const next = finishing && t.repeat && t.due ? nextDue(t, today) : undefined;
    const patch: Partial<Task> = { ...p, ...(finishing ? { completedAt: Date.now() } : p.status && p.status !== 'done' ? { completedAt: undefined } : {}) };
    if (next) {
      // A finished repeat stays in Done, and the next one takes its place in the list.
      const again: Task = { ...t, id: randomId(8), due: next, status: 'todo', created: Date.now(), completedAt: undefined, subtasks: t.subtasks?.map((s) => ({ ...s, done: false })) };
      change((l) => l.flatMap((x) => (x.id === id ? [{ ...x, ...patch, repeat: undefined }, again] : [x])), `Done. Next one is due ${dayText(next, today)}`);
    } else change((l) => l.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  };
  const toggle = (t: Task) => update(t.id, { status: t.status === 'done' ? 'todo' : 'done' });
  const remove = (t: Task) => { change((l) => l.filter((x) => x.id !== t.id), `Deleted “${t.title || 'Untitled'}”`); if (open === t.id) setOpen(null); };
  const add = (text: string, status: Status = 'todo') => {
    const p = parseQuickTask(text, today, boards);
    if (!p.title) return;
    const t: Task = {
      id: randomId(8), title: p.title, status, priority: p.priority ?? 'med', created: Date.now(),
      board: p.board ?? (boardOf(filter) ? filter : boards[0].id), due: p.due ?? (filter === 'today' ? today : filter === 'soon' ? addDays(today, 1) : undefined),
      ...(status === 'done' ? { completedAt: Date.now() } : {}),
    };
    change((l) => [...l, t]);
  };
  const place = (id: string, col: Status, before: string | null) => {
    const t = data.tasks.find((x) => x.id === id);
    if (!t || before === id) return;
    if (t.status !== col) update(id, { status: col });
    if (sort !== 'manual') return;
    setData((d) => {
      const moving = d.tasks.find((x) => x.id === id);
      if (!moving) return d;
      const rest = d.tasks.filter((x) => x.id !== id);
      const i = before ? rest.findIndex((x) => x.id === before) : -1;
      rest.splice(i < 0 ? rest.length : i, 0, moving);
      return { ...d, tasks: rest };
    });
  };
  const clearDone = (list: Task[]) => { const ids = new Set(list.map((t) => t.id)); change((l) => l.filter((t) => !ids.has(t.id)), `Cleared ${list.length} finished task${list.length === 1 ? '' : 's'}`); };

  const addBoard = async () => {
    const name = await dialog.prompt({ title: 'New board', placeholder: 'e.g. Side project', confirmLabel: 'Create', validate: (v) => (v.trim() ? null : 'Enter a name') });
    if (!name?.trim()) return;
    const b = { id: randomId(6), name: name.trim(), color: BOARD_COLORS[boards.length % BOARD_COLORS.length] };
    setData((d) => ({ ...d, boards: [...boards, b] }));
    setFilter(b.id);
  };
  const editBoard = (id: string, p: Partial<Board>) => setData((d) => ({ ...d, boards: boards.map((b) => (b.id === id ? { ...b, ...p } : b)) }));
  const deleteBoard = async (b: Board) => {
    const n = data.tasks.filter((t) => t.board === b.id).length;
    if (n && !(await dialog.confirm({ title: `Delete “${b.name}” and its ${n} task${n === 1 ? '' : 's'}?`, danger: true, confirmLabel: 'Delete' }))) return;
    const gone = data.tasks.filter((t) => t.board === b.id), at = boards.indexOf(b);
    setData((d) => ({ ...d, boards: boards.filter((x) => x.id !== b.id), tasks: d.tasks.filter((t) => t.board !== b.id) }));
    if (filter === b.id) setFilter('all');
    toastUndo(`Deleted “${b.name}”`, () => setData((d) => ({ ...d, boards: [...d.boards.slice(0, at), b, ...d.boards.slice(at)], tasks: [...d.tasks, ...gone] })));
  };

  const taskMenu = (e: React.MouseEvent, t: Task) => openMenu(e, [
    ...COLS.map((c): MenuItem => ({ label: c.id === 'done' ? 'Mark as done' : `Move to ${c.label}`, checked: t.status === c.id, onClick: () => update(t.id, { status: c.id }) })),
    { separator: true },
    ...(['high', 'med', 'low'] as Priority[]).map((p): MenuItem => ({ label: `${PRI[p].label} priority`, checked: t.priority === p, onClick: () => update(t.id, { priority: p }) })),
    { separator: true },
    { label: 'Due today', icon: Sun, onClick: () => update(t.id, { due: today }) },
    { label: 'Due tomorrow', icon: CalendarDays, onClick: () => update(t.id, { due: addDays(today, 1) }) },
    { separator: true },
    { label: 'Delete', icon: Trash2, danger: true, onClick: () => remove(t) },
  ]);

  const title = filter === 'all' ? 'All tasks' : filter === 'today' ? 'Due today' : filter === 'soon' ? 'Next 7 days' : boardOf(filter)?.name;
  const hint = `Add a task, like “Call the bank tomorrow !high${boards[0] ? ` #${boards[0].name.replace(/\s+/g, '-').toLowerCase()}` : ''}”`;

  return (
    <div ref={ref} className="h-full">
      <SplitView width={190} narrow={860} bar={!(single && current)} closeOn={filter} title={title} sidebarClass="px-2 pb-2 overflow-y-auto" sidebar={<>
        <SectionLabel>Views</SectionLabel>
        <SidebarItem icon={Inbox} label="All tasks" count={active.length} active={filter === 'all'} onClick={() => setFilter('all')} />
        <SidebarItem icon={Sun} label="Due today" count={dueNow.length} active={filter === 'today'} onClick={() => setFilter('today')} color="#f59e0b" />
        <SidebarItem icon={CalendarRange} label="Next 7 days" count={soon.length} active={filter === 'soon'} onClick={() => setFilter('soon')} />
        <SectionLabel action={<IconButton icon={Plus} size={13} className="w-6 h-6" onClick={addBoard} label="New board" />}>Boards</SectionLabel>
        {boards.map((b) => (
          <SidebarItem key={b.id} icon={Hash} label={b.name} color={b.color} count={active.filter((t) => t.board === b.id).length} active={filter === b.id} onClick={() => setFilter(b.id)}
            onDragOver={(e) => { if (drag) e.preventDefault(); }} onDrop={() => { if (drag) update(drag, { board: b.id }); setDrag(null); setOver(null); }}
            onContextMenu={(e) => openMenu(e, [
              { label: 'Rename…', icon: Pencil, onClick: async () => { const n = await dialog.prompt({ title: 'Rename board', value: b.name, confirmLabel: 'Rename', validate: (v) => (v.trim() ? null : 'Enter a name') }); if (n?.trim()) editBoard(b.id, { name: n.trim() }); } },
              { label: 'Change color', onClick: () => editBoard(b.id, { color: BOARD_COLORS[(BOARD_COLORS.indexOf(b.color) + 1) % BOARD_COLORS.length] }) },
              { separator: true },
              { label: 'Delete board', danger: true, icon: Trash2, disabled: boards.length < 2, onClick: () => void deleteBoard(b) },
            ])} />
        ))}
      </>}>
        <div className="h-full flex">
          <div className={cx('flex-1 flex-col min-w-0', single && current ? 'hidden' : 'flex')}>
            <div className="shrink-0 flex items-center gap-2 px-3 py-2 border-b border-line">
              <div className="text-[16px] font-semibold truncate max-w-[30%] @max-4xl/app:hidden">{title}</div>
              <div className="flex-1 min-w-0 max-w-[240px] ml-auto @max-2xl/app:max-w-none"><Input icon={Search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search tasks" className="h-7" /></div>
              <IconButton icon={ArrowDownUp} label={`Sorted by ${SORTS[sort].toLowerCase()}`} onClick={(e) => openMenu(e, (Object.keys(SORTS) as Sort[]).map((s) => ({ label: SORTS[s], checked: sort === s, onClick: () => setData((d) => ({ ...d, sort: s })) })))} />
              <Segmented size="sm" value={view} onChange={(v) => setData((d) => ({ ...d, view: v }))} options={[{ value: 'board', label: '', icon: SquareKanban }, { value: 'list', label: '', icon: List }]} />
            </div>
            <div className="px-3 pt-3"><QuickAdd placeholder={hint} onAdd={(t) => add(t)} /></div>
            {view === 'board' ? (
              <div className="flex-1 min-h-0 flex gap-3 p-3 overflow-x-auto snap-x snap-proximity">
                {COLS.map((c) => {
                  const list = sorted(tasks.filter((t) => t.status === c.id), sort);
                  const mark = (before: string | null) => over?.col === c.id && over.before === before && sort === 'manual' && drag && <div className="h-0.5 rounded-full bg-accent" />;
                  return (
                    <section key={c.id} aria-label={c.label}
                      onDragOver={(e) => { if (!drag) return; e.preventDefault(); if (!(e.target as HTMLElement).closest('[data-task]')) setOver({ col: c.id, before: null }); }}
                      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }}
                      onDrop={(e) => { e.preventDefault(); if (drag) place(drag, c.id, over?.before ?? null); setDrag(null); setOver(null); }}
                      className={cx('flex-1 min-w-[min(260px,78%)] max-w-[420px] snap-start flex flex-col rounded-2xl bg-hover/60 border border-line transition-colors', drag && over?.col === c.id && 'border-accent bg-accent/8')}>
                      <div className="flex items-center gap-2 pl-3 pr-1.5 h-11 shrink-0">
                        <span className="w-2 h-2 rounded-full" style={{ background: c.color }} />
                        <span className="text-[13px] font-semibold">{c.label}</span>
                        <span className="text-[12px] text-faint">{list.length}</span>
                        <span className="flex-1" />
                        {c.id === 'done' && list.length > 0 && <Button size="sm" variant="ghost" onClick={() => clearDone(list)}>Clear</Button>}
                        <IconButton icon={Plus} size={14} className="w-7 h-7" label={`Add to ${c.label}`} onClick={() => setAdding(adding === c.id ? null : c.id)} />
                      </div>
                      <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-2">
                        {adding === c.id && <QuickAdd autoFocus placeholder="Task title" onAdd={(t) => add(t, c.id)} onClose={() => setAdding(null)} />}
                        {list.map((t, i) => (
                          <div key={t.id} data-task className="space-y-2" onDragOver={(e) => {
                            if (!drag) return;
                            const r = e.currentTarget.getBoundingClientRect();
                            const before = e.clientY < r.top + r.height / 2 ? t.id : list[i + 1]?.id ?? null;
                            if (over?.col !== c.id || over.before !== before) setOver({ col: c.id, before });
                          }}>
                            {mark(t.id)}
                            <TaskCard t={t} today={today} board={filter === 'all' || filter === 'today' || filter === 'soon' ? boardOf(t.board) : undefined} selected={open === t.id} dragging={drag === t.id}
                              onOpen={() => setOpen(t.id)} onToggle={() => toggle(t)} onMenu={(e) => taskMenu(e, t)} onDrag={(on) => { setDrag(on ? t.id : null); if (!on) setOver(null); }} />
                          </div>
                        ))}
                        {mark(null)}
                        {!list.length && adding !== c.id && <div className="text-center text-[12px] text-faint py-6 border-2 border-dashed border-line rounded-xl">{q ? 'No matches' : 'Drop tasks here'}</div>}
                      </div>
                    </section>
                  );
                })}
              </div>
            ) : (
              <div className="flex-1 min-h-0 overflow-y-auto"><div className="p-3 max-w-[760px] mx-auto space-y-0.5">
                {sorted(tasks, sort === 'manual' ? 'due' : sort).sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done')).map((t) => (
                  <div key={t.id} onContextMenu={(e) => taskMenu(e, t)} className={cx('flex items-center gap-1 pr-3 rounded-xl hover:bg-hover', open === t.id && 'bg-accent/10')}>
                    <Tick t={t} size={18} onToggle={() => toggle(t)} />
                    <button onClick={() => setOpen(t.id)} className="flex-1 min-w-0 flex items-center gap-3 py-2.5 text-left">
                      <span className={cx('flex-1 text-[13.5px] truncate', t.status === 'done' && 'line-through text-muted')}>{t.title || 'Untitled'}</span>
                      {t.status === 'doing' && <span className="text-[11px] text-accent font-medium shrink-0">In progress</span>}
                      {t.repeat && <RepeatIcon size={12} className="text-faint shrink-0" />}
                      {t.due && <span className={cx('text-[12px] shrink-0', t.due < today && t.status !== 'done' ? 'text-danger' : 'text-muted')}>{dayText(t.due, today)}</span>}
                    </button>
                  </div>
                ))}
                {!tasks.length && <div className="text-center text-faint text-[13px] py-16">{q ? 'No matching tasks' : 'Nothing to do. Enjoy it ✨'}</div>}
              </div></div>
            )}
          </div>
          {current && (
            <div className={cx('flex flex-col animate-fade-in min-w-0', single ? 'w-full' : 'w-[320px] shrink-0 border-l border-line')}>
              {single ? <BackBar label={title ?? 'Tasks'} onBack={() => setOpen(null)}><IconButton icon={Trash2} label="Delete task" onClick={() => remove(current)} /></BackBar> : (
                <div className="h-11 shrink-0 flex items-center px-3 border-b border-line gap-1">
                  <span className="text-[12px] text-muted flex-1">Task details</span>
                  <IconButton icon={Trash2} label="Delete task" onClick={() => remove(current)} />
                  <IconButton icon={X} label="Close details" onClick={() => setOpen(null)} />
                </div>
              )}
              <Details key={current.id} t={current} boards={boards} onChange={(p) => update(current.id, p)} />
            </div>
          )}
        </div>
      </SplitView>
    </div>
  );
}

function QuickAdd({ placeholder, onAdd, onClose, autoFocus }: { placeholder: string; onAdd: (text: string) => void; onClose?: () => void; autoFocus?: boolean }) {
  const [v, setV] = useState('');
  const submit = () => { if (v.trim()) { onAdd(v); setV(''); } };
  return (
    <div className="relative">
      <Input icon={Plus} value={v} autoFocus={autoFocus} placeholder={placeholder} aria-label="Add a task" className="h-9 pr-14" onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') submit(); else if (e.key === 'Escape' && (v || onClose)) { e.stopPropagation(); setV(''); onClose?.(); } }} />
      {v.trim() && <button onClick={submit} className="absolute right-1.5 top-1.5 h-6 px-2.5 rounded-md bg-accent text-accent-fg text-[12px] font-medium animate-fade-in">Add</button>}
    </div>
  );
}

function Tick({ t, size, onToggle }: { t: Task; size: number; onToggle: () => void }) {
  return (
    <button onClick={(e) => { e.stopPropagation(); onToggle(); }} role="checkbox" aria-checked={t.status === 'done'} aria-label={`Done: ${t.title}`} className="shrink-0 w-9 h-9 flex items-center justify-center rounded-lg transition-transform active:scale-85">
      {t.status === 'done' ? <CheckCircle2 size={size} className="text-success animate-pop" /> : <Circle size={size} style={{ color: PRI[t.priority].color }} />}
    </button>
  );
}

function TaskCard({ t, today, board, selected, dragging, onOpen, onToggle, onMenu, onDrag }: {
  t: Task; today: string; board?: Board; selected: boolean; dragging: boolean; onOpen: () => void; onToggle: () => void; onMenu: (e: React.MouseEvent) => void; onDrag: (on: boolean) => void;
}) {
  const subs = t.subtasks ?? [];
  const overdue = !!t.due && t.due < today && t.status !== 'done';
  return (
    <div
      draggable role="button" tabIndex={0} aria-label={t.title || 'Untitled'}
      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); requestAnimationFrame(() => onDrag(true)); }}
      onDragEnd={() => onDrag(false)}
      onClick={onOpen} onContextMenu={onMenu}
      onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter') onOpen(); else if (e.key === ' ') { e.preventDefault(); onToggle(); } }}
      className={cx('rounded-xl bg-elevated border border-line pr-3 pb-2.5 shadow-sm cursor-grab active:cursor-grabbing hover:border-line-strong transition-[border-color,opacity,box-shadow] outline-none focus-visible:ring-2 focus-visible:ring-accent', dragging && 'opacity-40', selected && 'ring-2 ring-accent')}
    >
      <div className="flex items-start">
        <Tick t={t} size={16} onToggle={onToggle} />
        <div className={cx('text-[13px] font-medium flex-1 min-w-0 leading-snug pt-2.5 break-words line-clamp-4', t.status === 'done' && 'line-through text-muted')}>{t.title || 'Untitled'}</div>
      </div>
      <div className="flex items-center gap-x-2.5 gap-y-1 pl-9 mt-1 flex-wrap text-[11px]">
        {t.priority !== 'med' && <span className="flex items-center gap-1 text-muted"><Flag size={11} style={{ color: PRI[t.priority].color }} />{PRI[t.priority].label}</span>}
        {t.due && <span className={cx('flex items-center gap-1', overdue ? 'text-danger font-medium' : 'text-muted')}><CalendarDays size={11} />{dayText(t.due, today)}{t.repeat && <RepeatIcon size={10} />}</span>}
        {subs.length > 0 && <span className="text-muted flex items-center gap-1"><Check size={11} />{subs.filter((s) => s.done).length}/{subs.length}</span>}
        {board && <span className="ml-auto pl-1 flex items-center gap-1.5 text-muted"><span className="w-2 h-2 rounded-full" style={{ background: board.color }} />{board.name}</span>}
      </div>
    </div>
  );
}

function Details({ t, boards, onChange }: { t: Task; boards: Board[]; onChange: (p: Partial<Task>) => void }) {
  const subs = t.subtasks ?? [];
  const list = useRef<HTMLDivElement>(null);
  const focusSub = (i: number) => requestAnimationFrame(() => list.current?.querySelectorAll('input')[i]?.focus());
  const addSub = (after = subs.length - 1) => { onChange({ subtasks: [...subs.slice(0, after + 1), { id: randomId(6), title: '', done: false }, ...subs.slice(after + 1)] }); focusSub(after + 1); };
  const dropSub = (i: number) => { onChange({ subtasks: subs.filter((_, k) => k !== i) }); focusSub(Math.max(0, i - 1)); };
  const setSub = (i: number, p: Partial<Sub>) => onChange({ subtasks: subs.map((s, k) => (k === i ? { ...s, ...p } : s)) });
  const label = 'text-muted text-[12.5px]';
  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      <Textarea rows={2} aria-label="Title" value={t.title} onChange={(e) => onChange({ title: e.target.value.replace(/\n/g, ' ') })} className="text-[15px] font-semibold" />
      <div className="grid grid-cols-[62px_minmax(0,1fr)] gap-y-2.5 items-center">
        <span className={label}>Status</span><Segmented size="sm" value={t.status} onChange={(v) => onChange({ status: v })} options={COLS.map((c) => ({ value: c.id, label: c.id === 'doing' ? 'Doing' : c.label }))} />
        <span className={label}>Priority</span><Segmented size="sm" value={t.priority} onChange={(v) => onChange({ priority: v })} options={(['low', 'med', 'high'] as Priority[]).map((p) => ({ value: p, label: PRI[p].label }))} />
        <span className={label}>Due</span>
        <div className="flex gap-1"><Input type="date" aria-label="Due date" value={t.due ?? ''} onChange={(e) => onChange({ due: e.target.value || undefined, ...(e.target.value ? {} : { repeat: undefined }) })} />{t.due && <IconButton icon={X} size={13} label="Clear due date" onClick={() => onChange({ due: undefined, repeat: undefined })} />}</div>
        {t.due && <><span className={label}>Repeats</span><Select value={t.repeat ?? 'none'} onChange={(v) => onChange({ repeat: v === 'none' ? undefined : v as Repeat })} options={[{ value: 'none', label: 'Never' }, ...Object.entries(REPEAT_LABEL).map(([value, l]) => ({ value, label: l }))]} /></>}
        <span className={label}>Board</span><Select value={t.board} onChange={(v) => onChange({ board: v })} options={boards.map((b) => ({ value: b.id, label: b.name }))} />
      </div>
      <div>
        <div className="text-[12px] text-muted mb-1.5 flex justify-between"><span>Checklist</span>{subs.length > 0 && <span className="tabular-nums">{subs.filter((s) => s.done).length} of {subs.length}</span>}</div>
        {subs.length > 0 && <div className="h-1 rounded-full bg-hover overflow-hidden mb-2"><div className="h-full bg-success rounded-full transition-[width] duration-300" style={{ width: `${(subs.filter((s) => s.done).length / subs.length) * 100}%` }} /></div>}
        <div ref={list}>
          {subs.map((s, i) => (
            <div key={s.id} className="flex items-center gap-2 group py-0.5">
              <button role="checkbox" aria-checked={s.done} aria-label={s.title || 'Item'} onClick={() => setSub(i, { done: !s.done })} className="p-1 -m-1">{s.done ? <CheckCircle2 size={15} className="text-success" /> : <Circle size={15} className="text-muted" />}</button>
              <input value={s.title} aria-label="Checklist item" placeholder="Item" onChange={(e) => setSub(i, { title: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addSub(i); } else if (e.key === 'Backspace' && !s.title) { e.preventDefault(); dropSub(i); } }}
                className={cx('flex-1 min-w-0 bg-transparent outline-none text-[13px] placeholder:text-faint', s.done && 'line-through text-muted')} />
              <button aria-label="Remove item" onClick={() => dropSub(i)} className="opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 text-muted p-1"><X size={13} /></button>
            </div>
          ))}
        </div>
        <button onClick={() => addSub()} className="text-[12.5px] text-accent flex items-center gap-1 mt-1"><Plus size={13} /> Add item</button>
      </div>
      <div>
        <div className="text-[12px] text-muted mb-1.5">Notes</div>
        <Textarea rows={6} aria-label="Notes" value={t.notes ?? ''} onChange={(e) => onChange({ notes: e.target.value })} placeholder="Add details…" />
      </div>
      <div className="text-[11px] text-faint">Created {new Date(t.created).toLocaleString()}{t.completedAt ? ` · completed ${new Date(t.completedAt).toLocaleString()}` : ''}</div>
    </div>
  );
}
