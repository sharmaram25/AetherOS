import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppProps } from '../kernel/registry';
import { allApps, getApp } from '../kernel/registry';
import { isProtected, vfs } from '../kernel/vfs';
import { wm, useWindows } from '../kernel/windows';
import { useSettings } from '../kernel/settings';
import { session, useSession } from '../kernel/session';
import { dialog } from '../kernel/dialog';
import { notify } from '../kernel/notify';
import { setAppData, loadAppData } from '../kernel/appdata';
import { exportToHost, openPath } from '../kernel/launcher';
import { sealWithPassword, openWithPassword, sha256, utf8, fromUtf8, toB64, fromB64, type Sealed } from '../kernel/crypto';
import { useNetwork } from '../kernel/privacy';
import { HOME, resolve, basename, dirname, join, prettyPath, isInside } from '../lib/path';
import { formatBytes, mimeOf } from '../lib/mime';
import { evaluate, formatNumber } from '../lib/calc';
import { generatePassword } from '../lib/strength';
import { display } from '../lib/display';
import { escapeWord, expandWord, globToRe, lastWord, parseLine, type Pipeline, type Word } from '../lib/shell';
import { VERSION } from '../lib/version';
import { runnerDocument } from '../sdk/runner';
import { cx } from '../ui';

/* ---------- ANSI-ish rendering ---------- */
const C = { reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[90m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', blue: '\x1b[34m', magenta: '\x1b[35m', cyan: '\x1b[36m' };
const COLORS: Record<string, string> = { '31': '#f87171', '32': '#4ade80', '33': '#facc15', '34': '#60a5fa', '35': '#c084fc', '36': '#22d3ee', '90': '#7c8293' };

function Ansi({ text }: { text: string }) {
  const parts: { t: string; color?: string; bold?: boolean }[] = [];
  let color: string | undefined, bold = false;
  for (const chunk of text.split(/(\x1b\[\d+m)/)) {
    const m = /^\x1b\[(\d+)m$/.exec(chunk);
    if (m) {
      if (m[1] === '0') { color = undefined; bold = false; }
      else if (m[1] === '1') bold = true;
      else color = COLORS[m[1]];
    } else if (chunk) parts.push({ t: chunk, color, bold });
  }
  return <>{parts.map((p, i) => <span key={i} style={{ color: p.color, fontWeight: p.bold ? 700 : undefined }}>{p.t}</span>)}</>;
}

interface Ctx { cwd: string; env: Record<string, string>; aliases: Record<string, string>; history: string[]; setCwd: (p: string) => void; clear: () => void; winId: string; stopped: () => boolean }
type Cmd = (args: string[], stdin: string, ctx: Ctx) => Promise<string> | string;

const BLOCKED = (name: string): Cmd => () => `${C.yellow}${name}: network access is disabled for apps in AetherOS — by design.${C.reset}\n${C.dim}Your data never leaves this device. See \`privacy\` for details.${C.reset}`;

function flags(args: string[]) {
  const f = new Set<string>();
  const rest: string[] = [];
  for (const a of args) {
    if (/^-[a-zA-Z]+$/.test(a)) for (const ch of a.slice(1)) f.add(ch);
    else rest.push(a);
  }
  return { f, rest };
}

/** A command that found nothing: no message, but `&&` stops there. */
class Quiet extends Error { constructor(public out = '') { super(''); } }

/** What to work on: the named files, or what came through the pipe. */
async function inputOf(files: string[], stdin: string, c: Ctx): Promise<string> {
  if (!files.length) return stdin;
  const parts: string[] = [];
  for (const f of files) { const p = resolve(c.cwd, f); if (need(p).kind === 'dir') throw new Error(`${f}: Is a directory`); parts.push(await vfs.readText(p)); }
  return parts.join('');
}
/** Where a copy or move ends up. Replacing a file is fine when asked for with -f; the old one goes to the Trash. */
async function clearWay(dest: string, src: string, force: boolean, name: string) {
  if (dest === src || !vfs.exists(dest)) return;
  if (!force) throw new Error(`${name}: ${prettyPath(dest)} already exists (use -f to replace it)`);
  await vfs.trash([dest]);
}

function expandGlobs(args: { v: string; glob: boolean }[], cwd: string) {
  return args.flatMap(({ v: a, glob }) => {
    if (!glob) return [a];
    const full = resolve(cwd, a);
    const dir = dirname(full), re = globToRe(basename(full));
    const m = vfs.list(dir).filter((n) => re.test(n.name) && (basename(full).startsWith('.') || !n.name.startsWith('.'))).map((n) => (a.startsWith('/') ? n.path : n.path.startsWith(cwd + '/') ? n.path.slice(cwd.length + 1) : n.path));
    return m.length ? m : [a];
  });
}

const need = (p: string) => { if (!vfs.exists(p)) throw new Error(`${prettyPath(p)}: No such file or directory`); return vfs.stat(p)!; };

/** Runs away from AetherOS, in the same kind of sealed frame as Code's runner: no files, no network. */
function runJs(code: string, c: Ctx): Promise<string> {
  if (!code.trim()) throw new Error('usage: js EXPRESSION');
  let expr = code;
  // An expression prints its value; anything longer uses console.log.
  if (!/^\s*(const|let|var|function|class|for|while|if|return|throw|import|\{)|;\s*\S|console\./.test(code)) expr = `console.log(await (${code.replace(/;\s*$/, '')}\n))`;
  return new Promise((done, fail) => {
    const f = document.createElement('iframe'), out: string[] = [], began = Date.now();
    let bad = false;
    f.sandbox.add('allow-scripts'); f.style.display = 'none'; f.srcdoc = runnerDocument(expr);
    const end = (extra?: string) => { clearInterval(timer); window.removeEventListener('message', hear); f.remove(); if (extra) { out.push(extra); bad = true; } if (bad) fail(new Error(out.join('\n'))); else done(out.join('\n')); };
    const hear = (e: MessageEvent) => {
      if (e.source !== f.contentWindow || e.data?.__run !== true) return;
      if (e.data.level === 'done') { end(); return; }
      if (e.data.level === 'error') bad = true;
      if (out.length < 2000) out.push(String(e.data.text));
    };
    const timer = setInterval(() => { if (c.stopped()) end(); else if (Date.now() - began > 10_000) end('js: stopped after 10 seconds'); }, 100);
    window.addEventListener('message', hear);
    document.body.append(f);
  });
}

const COMMANDS: Record<string, Cmd & { help?: string }> = {};
const cmdOf = (name: string | undefined) => (name && Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined);
function def(name: string, help: string, fn: Cmd) { (fn as Cmd & { help?: string }).help = help; COMMANDS[name] = fn as Cmd & { help: string }; }

def('help', 'List commands', () => {
  const names = Object.keys(COMMANDS).sort();
  const w = Math.max(...names.map((n) => n.length)) + 2;
  return `${C.bold}AetherOS shell${C.reset} — pipes (|), redirects (> >>), chaining (&& || ;), $VARS, wildcards (*) and Tab completion. Ctrl C stops a command.\n\n` +
    names.map((n) => `  ${C.cyan}${n.padEnd(w)}${C.reset}${COMMANDS[n].help ?? ''}`).join('\n');
});
def('pwd', 'Print working directory', (_a, _s, c) => c.cwd);
def('cd', 'Change directory', (a, _s, c) => {
  const p = resolve(c.cwd, a[0] ?? HOME);
  if (a[0] === '-') { const prev = c.env.OLDPWD || HOME; c.env.OLDPWD = c.cwd; c.setCwd(prev); return prev; }
  if (!vfs.isDir(p)) throw new Error(`cd: ${a[0]}: Not a directory`);
  c.env.OLDPWD = c.cwd;
  c.setCwd(p);
  return '';
});
def('ls', 'List directory contents (-l long, -a all)', (args, _s, c) => {
  const { f, rest } = flags(args);
  const targets = rest.length ? rest : ['.'];
  const out: string[] = [];
  for (const t of targets) {
    const p = resolve(c.cwd, t);
    const n = need(p);
    const items = n.kind === 'dir' ? vfs.list(p).filter((x) => f.has('a') || !x.name.startsWith('.')) : [n];
    if (targets.length > 1) out.push(`${C.bold}${t}:${C.reset}`);
    if (f.has('l')) {
      out.push(`${C.dim}total ${items.length}${C.reset}`);
      for (const x of items) {
        const d = new Date(x.modified);
        const date = d.toLocaleDateString([], { month: 'short', day: '2-digit' }) + ' ' + d.toTimeString().slice(0, 5);
        out.push(`${x.kind === 'dir' ? 'd' : '-'}rw-------  ${formatBytes(x.size).padStart(8)}  ${date}  ${x.kind === 'dir' ? C.blue + C.bold + x.name + '/' + C.reset : x.name}`);
      }
    } else {
      out.push(items.map((x) => (x.kind === 'dir' ? `${C.blue}${C.bold}${x.name}/${C.reset}` : /\.(js|py|sh)$/.test(x.name) ? `${C.green}${x.name}${C.reset}` : x.name)).join('  '));
    }
  }
  return out.join('\n');
});
def('cat', 'Print file contents (-n numbers lines)', async (a, stdin, c) => { const { f, rest } = flags(a); const t = await inputOf(rest, stdin, c); return f.has('n') ? number(t) : t; });
const number = (t: string) => t.replace(/\n$/, '').split('\n').map((l, i) => `${C.dim}${String(i + 1).padStart(5)}${C.reset}  ${l}`).join('\n');
def('echo', 'Print text', (a) => (a[0] === '-n' ? a.slice(1) : a).join(' '));
def('touch', 'Create empty file / update time', async (a, _s, c) => {
  for (const f of a) { const p = resolve(c.cwd, f); if (vfs.isDir(p)) continue; if (vfs.exists(p)) await vfs.writeBytes(p, (await vfs.readBytes(p)).slice(), vfs.stat(p)!.mime); else await vfs.writeText(p, ''); }
  return '';
});
def('mkdir', 'Create directories', async (a, _s, c) => { const { f, rest } = flags(a); if (!rest.length) throw new Error('usage: mkdir NAME...'); for (const d of rest) { const p = resolve(c.cwd, d); if (vfs.exists(p) && !f.has('p')) throw new Error(`mkdir: ${d} already exists`); await vfs.mkdir(p); } return ''; });
def('rm', 'Move to Trash (-r folders, -f delete for good)', async (args, _s, c) => {
  const { f, rest } = flags(args);
  if (!rest.length) throw new Error('usage: rm [-r] [-f] NAME...');
  const paths = rest.map((t) => resolve(c.cwd, t)).filter((p) => !f.has('f') || vfs.exists(p));
  for (const p of paths) {
    if (need(p).kind === 'dir' && !f.has('r')) throw new Error(`rm: ${prettyPath(p)} is a folder (use -r)`);
    if (isProtected(p) || p === '/' || isInside(p, '/System')) throw new Error(`rm: ${prettyPath(p)} is part of AetherOS and stays`);
  }
  if (!paths.length) return '';
  if (!f.has('f')) { await vfs.trash(paths); return ''; }
  const files = paths.reduce((n, p) => n + (vfs.isDir(p) ? vfs.walk(p).filter((x) => x.kind === 'file').length : 1), 0);
  // One question, because nothing can bring these back.
  if ((files > 1 || paths.some((p) => vfs.isDir(p))) && !(await dialog.confirm({ title: `Delete ${files === 1 ? '1 file' : `${files} files`} for good?`, message: `${paths.slice(0, 5).map(prettyPath).join('\n')}${paths.length > 5 ? `\nand ${paths.length - 5} more` : ''}\n\nThey won’t go to the Trash. Without -f, they would.`, danger: true, confirmLabel: 'Delete' }))) throw new Error('rm: cancelled, nothing was deleted');
  await vfs.deletePermanent(paths);
  return '';
});
def('rmdir', 'Remove empty directory', async (a, _s, c) => {
  for (const t of a) { const p = resolve(c.cwd, t); if (need(p).kind !== 'dir') throw new Error(`rmdir: ${t}: not a folder`); if (vfs.list(p).length) throw new Error(`rmdir: ${t}: Directory not empty`); await vfs.deletePermanent([p]); }
  return '';
});
def('mv', 'Move or rename (-f replace)', async (args, _s, c) => {
  const { f, rest: a } = flags(args);
  if (a.length < 2) throw new Error('usage: mv [-f] SOURCE... DEST');
  const dest = resolve(c.cwd, a[a.length - 1]), into = vfs.isDir(dest);
  if (a.length > 2 && !into) throw new Error(`mv: ${a[a.length - 1]} is not a folder`);
  for (const s of a.slice(0, -1)) { const src = resolve(c.cwd, s), to = into ? join(dest, basename(src)) : dest; need(src); await clearWay(to, src, f.has('f'), 'mv'); await vfs.move(src, to); }
  return '';
});
def('cp', 'Copy (-r folders, -f replace)', async (args, _s, c) => {
  const { f, rest } = flags(args);
  if (rest.length < 2) throw new Error('usage: cp [-r] [-f] SOURCE... DEST');
  const dest = resolve(c.cwd, rest[rest.length - 1]), into = vfs.isDir(dest);
  if (rest.length > 2 && !into) throw new Error(`cp: ${rest[rest.length - 1]} is not a folder`);
  for (const s of rest.slice(0, -1)) {
    const src = resolve(c.cwd, s), to = into ? join(dest, basename(src)) : dest;
    if (need(src).kind === 'dir' && !f.has('r')) throw new Error(`cp: ${s} is a folder (use -r)`);
    await clearWay(to, src, f.has('f'), 'cp');
    await vfs.copy(src, to);
  }
  return '';
});
def('tree', 'Show directory tree', (a, _s, c) => {
  const root = resolve(c.cwd, a[0] ?? '.');
  need(root);
  const lines = [`${C.blue}${C.bold}${prettyPath(root)}${C.reset}`];
  let dirs = 0, files = 0;
  const walk = (p: string, prefix: string) => {
    const items = vfs.list(p).filter((x) => !x.name.startsWith('.'));
    items.forEach((x, i) => {
      const last = i === items.length - 1;
      lines.push(`${prefix}${last ? '└── ' : '├── '}${x.kind === 'dir' ? C.blue + C.bold + x.name + C.reset : x.name}`);
      if (x.kind === 'dir') { dirs++; walk(x.path, prefix + (last ? '    ' : '│   ')); } else files++;
    });
  };
  walk(root, '');
  return lines.join('\n') + `\n\n${dirs} directories, ${files} files`;
});
def('find', 'Find files: find [path] [-name pattern]', (a, _s, c) => {
  const idx = a.indexOf('-name');
  const pat = idx >= 0 ? a[idx + 1] : '*';
  const root = resolve(c.cwd, idx === 0 ? '.' : a[0] ?? '.');
  need(root);
  const re = globToRe(pat ?? '*');
  return vfs.walk(root).filter((n) => re.test(n.name)).map((n) => prettyPath(n.path)).sort().join('\n');
});
def('grep', 'Search text: grep [-i] [-n] [-r] [-v] [-c] PATTERN [files]', async (args, stdin, c) => {
  const { f, rest } = flags(args);
  const [pat, ...files] = rest;
  if (!pat) throw new Error('usage: grep PATTERN [FILE...]');
  let re: RegExp;
  try { re = new RegExp(pat, f.has('i') ? 'i' : ''); } catch { re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), f.has('i') ? 'i' : ''); }
  const hl = (l: string) => l.replace(new RegExp(re.source, re.flags + 'g'), (m) => `${C.red}${C.bold}${m}${C.reset}`);
  const sources: { name: string; text: string }[] = [];
  if (!files.length && !f.has('r')) sources.push({ name: '', text: stdin });
  const targets = files.length ? files : f.has('r') ? ['.'] : [];
  for (const t of targets) {
    const p = resolve(c.cwd, t);
    const n = need(p);
    const list = n.kind === 'dir' ? (f.has('r') ? vfs.walk(p).filter((x) => x.kind === 'file' && x.size < 1_000_000) : []) : [n];
    for (const x of list) { try { sources.push({ name: prettyPath(x.path), text: await vfs.readText(x.path) }); } catch { /* skip */ } }
  }
  const out: string[] = [];
  const multi = sources.length > 1 || f.has('r');
  for (const s of sources) s.text.split('\n').forEach((l, i) => {
    if (re.test(l)) out.push(`${multi ? C.magenta + s.name + C.reset + ':' : ''}${f.has('n') ? C.green + (i + 1) + C.reset + ':' : ''}${hl(l)}`);
  });
  if (f.has('v')) { const all = sources.flatMap((s) => s.text.replace(/\n$/, '').split('\n').filter((l) => !re.test(l))); if (!all.length) throw new Quiet(); return f.has('c') ? String(all.length) : all.join('\n'); }
  if (f.has('c')) return String(out.length);
  if (!out.length) throw new Quiet();
  return out.join('\n');
});
const takeN = (a: string[]) => { const i = a.indexOf('-n'); const short = a.findIndex((x) => /^-\d+$/.test(x)); const n = i >= 0 ? Number(a[i + 1]) : short >= 0 ? Number(a[short].slice(1)) : 10; if (!Number.isInteger(n) || n < 0) throw new Error('-n needs a whole number'); return { n, files: a.filter((_, j) => i >= 0 ? j !== i && j !== i + 1 : j !== short) }; };
def('head', 'First lines (-n N)', async (a, stdin, c) => { const { n, files } = takeN(a); const t = await inputOf(files, stdin, c); return t.replace(/\n$/, '').split('\n').slice(0, n).join('\n'); });
def('tail', 'Last lines (-n N)', async (a, stdin, c) => { const { n, files } = takeN(a); const t = await inputOf(files, stdin, c); return n ? t.replace(/\n$/, '').split('\n').slice(-n).join('\n') : ''; });
def('wc', 'Count lines, words, bytes', async (a, stdin, c) => {
  const { f, rest } = flags(a);
  const t = await inputOf(rest, stdin, c);
  const l = t ? t.split('\n').length - (t.endsWith('\n') ? 1 : 0) : 0, w = t.trim() ? t.trim().split(/\s+/).length : 0, b = utf8(t).length;
  if (f.has('l')) return String(l);
  if (f.has('w')) return String(w);
  return `${String(l).padStart(7)}${String(w).padStart(8)}${String(b).padStart(8)}${rest[0] ? ' ' + rest[0] : ''}`;
});
def('sort', 'Sort lines (-r reverse, -n numeric, -u once each)', async (a, stdin, c) => { const { f, rest } = flags(a); let l = (await inputOf(rest, stdin, c)).replace(/\n$/, '').split('\n').sort((x, y) => (f.has('n') ? (parseFloat(x) || 0) - (parseFloat(y) || 0) : x.localeCompare(y))); if (f.has('u')) l = [...new Set(l)]; return (f.has('r') ? l.reverse() : l).join('\n'); });
def('uniq', 'Remove adjacent duplicates (-c counts them)', async (a, stdin, c) => {
  const { f, rest } = flags(a), out: { l: string; n: number }[] = [];
  for (const l of (await inputOf(rest, stdin, c)).replace(/\n$/, '').split('\n')) { const p = out[out.length - 1]; if (p?.l === l) p.n++; else out.push({ l, n: 1 }); }
  return out.map((x) => (f.has('c') ? `${String(x.n).padStart(5)} ${x.l}` : x.l)).join('\n');
});
def('nl', 'Number lines', async (a, stdin, c) => number(await inputOf(a, stdin, c)));
def('tee', 'Write to a file and pass it on', async (a, stdin, c) => { for (const f of a) await vfs.writeText(resolve(c.cwd, f), stdin.replace(/\x1b\[\d+m/g, '')); return stdin; });
def('seq', 'Count: seq [from] to', (a) => { const n = a.map(Number), from = a.length > 1 ? n[0] : 1, to = n[n.length - 1]; if (!a.length || n.some((x) => !Number.isInteger(x)) || Math.abs(to - from) > 100_000) throw new Error('usage: seq [FROM] TO'); const d = to < from ? -1 : 1; return Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => from + i * d).join('\n'); });
def('stat', 'Details of a file', (a, _s, c) => a.map((t) => { const p = resolve(c.cwd, t), n = need(p); return [`${C.bold}${prettyPath(p)}${C.reset}`, `  Kind      ${n.kind === 'dir' ? 'folder' : n.mime ?? 'file'}`, `  Size      ${formatBytes(n.size)}`, `  Created   ${new Date(n.created).toLocaleString()}`, `  Modified  ${new Date(n.modified).toLocaleString()}`].join('\n'); }).join('\n'));
def('cal', 'This month: cal [month] [year]', (a) => {
  const now = new Date(), m = a[0] ? Number(a[0]) - 1 : now.getMonth(), y = a[1] ? Number(a[1]) : now.getFullYear();
  if (!(m >= 0 && m < 12) || !(y > 0 && y < 10_000)) throw new Error('usage: cal [MONTH] [YEAR]');
  const first = new Date(y, m, 1), days = new Date(y, m + 1, 0).getDate(), title = first.toLocaleDateString([], { month: 'long', year: 'numeric' });
  const cells = [...Array<string>(first.getDay()).fill('  '), ...Array.from({ length: days }, (_, i) => { const t = String(i + 1).padStart(2); return y === now.getFullYear() && m === now.getMonth() && i + 1 === now.getDate() ? `${C.cyan}${C.bold}${t}${C.reset}` : t; })];
  const rows: string[] = [];
  for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7).join(' '));
  return `${C.bold}${title.padStart(10 + Math.ceil(title.length / 2))}${C.reset}\n${C.dim}Su Mo Tu We Th Fr Sa${C.reset}\n${rows.join('\n')}`;
});
def('export-file', 'Save a file to your computer, unencrypted', async (a, _s, c) => { for (const f of a) { const p = resolve(c.cwd, f); need(p); await exportToHost(p); } return ''; });
def('open', 'Open a file or folder with its app', async (a, _s, c) => { for (const f of a.length ? a : ['.']) { const p = resolve(c.cwd, f); need(p); await openPath(p); } return ''; });
def('edit', 'Open a file in Code', async (a, _s, c) => { const p = resolve(c.cwd, a[0] ?? ''); if (!vfs.exists(p)) await vfs.writeText(p, ''); wm.open('code', { path: p }); return ''; });
def('clear', 'Clear the screen', (_a, _s, c) => { c.clear(); return ''; });
def('history', 'Command history', (_a, _s, c) => c.history.map((h, i) => `${String(i + 1).padStart(4)}  ${h}`).join('\n'));
def('whoami', 'Current user', () => useSettings.getState().userName.toLowerCase().replace(/\s+/g, ''));
def('hostname', 'Host name', () => 'aether');
def('date', 'Current date and time', () => new Date().toString());
def('uptime', 'Session uptime', () => { const s = Math.floor((Date.now() - useSession.getState().unlockedAt) / 1000); return `up ${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s`; });
def('apps', 'List installed apps', () => allApps().map((a) => `${C.cyan}${a.id.padEnd(14)}${C.reset}${a.name}`).join('\n'));
def('ps', 'List running windows', () => {
  const s = useWindows.getState();
  return `${C.dim}  PID        APP           WS  STATE      TITLE${C.reset}\n` + s.order.map((id) => {
    const w = s.wins[id];
    return `  ${id.split('-').pop()!.padEnd(9)}  ${(getApp(w.appId)?.name ?? w.appId).padEnd(12)}  ${String(w.ws + 1).padEnd(2)}  ${w.state.padEnd(9)}  ${w.title}`;
  }).join('\n');
});
def('kill', 'Close a window by PID or app id (-9 without asking)', async (args) => {
  const force = args.includes('-9'), a = args.filter((x) => x !== '-9');
  const s = useWindows.getState();
  const hits = Object.values(s.wins).filter((w) => a.includes(w.id.split('-').pop()!) || a.includes(w.appId));
  if (!hits.length) throw new Error('kill: no such process');
  for (const w of hits) await wm.close(w.id, force);
  const left = hits.filter((w) => useWindows.getState().wins[w.id]).length;
  if (left) throw new Error(`kill: ${left} still open`);
  return `Closed ${hits.length} window${hits.length > 1 ? 's' : ''}`;
});
def('calc', 'Evaluate math: calc 2^10 * sin(pi/4)', (a) => formatNumber(evaluate(a.join(' '))));
def('sha256', 'SHA-256 of files or stdin', async (a, stdin, c) => { if (!a.length) return sha256(stdin); const out: string[] = []; for (const f of a) { const p = resolve(c.cwd, f); if (need(p).kind === 'dir') throw new Error(`sha256: ${f}: Is a directory`); out.push(`${await sha256(await vfs.readBytes(p))}  ${f}`); } return out.join('\n'); });
def('base64', 'Encode / decode (-d) base64', async (a, stdin, c) => { const { f, rest } = flags(a), t = await inputOf(rest, stdin, c); if (!f.has('d')) return toB64(utf8(t)); try { return fromUtf8(fromB64(t.replace(/\s/g, ''))); } catch { throw new Error('base64: this isn’t valid base64'); } });
def('uuid', 'Random UUID', () => crypto.randomUUID());
def('passgen', 'Generate a password: passgen [length] | passgen words', (a) => (a[0] === 'words' ? generatePassword({ length: 0, upper: true, digits: true, symbols: false, words: true, wordCount: 5 }) : generatePassword({ length: Math.max(4, Math.min(256, Math.floor(Number(a[0])) || 20)), upper: true, digits: true, symbols: true })));
def('seal', 'Encrypt a file with a password → FILE.sealed', async (a, _s, c) => {
  const p = resolve(c.cwd, a[0] ?? '');
  need(p);
  const pw = await dialog.prompt({ title: `Seal ${basename(p)}`, password: true, label: 'Password (min 8 chars)', validate: (v) => (v.length < 8 ? 'Too short' : null) });
  if (!pw) return 'cancelled';
  const sealed = await sealWithPassword(pw, await vfs.readBytes(p));
  const dest = vfs.uniquePath(dirname(p), basename(p) + '.sealed');
  await vfs.writeText(dest, JSON.stringify({ ...sealed, name: basename(p) }), 'application/x-aether-sealed');
  return `${C.green}✓${C.reset} sealed → ${prettyPath(dest)} ${C.dim}(AES-256-GCM, PBKDF2 600k)${C.reset}`;
});
def('unseal', 'Decrypt a .sealed file', async (a, _s, c) => {
  const p = resolve(c.cwd, a[0] ?? '');
  need(p);
  const pw = await dialog.prompt({ title: `Unseal ${basename(p)}`, password: true });
  if (!pw) return 'cancelled';
  const sealed = JSON.parse(await vfs.readText(p)) as Sealed & { name?: string };
  let bytes: Uint8Array;
  try { bytes = await openWithPassword(pw, sealed); } catch { throw new Error('unseal: wrong password'); }
  const name = sealed.name ?? basename(p).replace(/\.sealed$/, '');
  const dest = vfs.uniquePath(dirname(p), name);
  await vfs.writeBytes(dest, bytes, mimeOf(name));
  return `${C.green}✓${C.reset} unsealed → ${prettyPath(dest)}`;
});
def('du', 'Disk usage of a path', (a, _s, c) => { const p = resolve(c.cwd, a[0] ?? '.'); need(p); const n = vfs.walk(p).reduce((s, x) => s + x.size, 0) + (vfs.stat(p)!.size); return `${formatBytes(n)}\t${prettyPath(p)}`; });
def('df', 'Storage summary', async () => {
  const u = vfs.usage();
  const est = await navigator.storage?.estimate?.().catch(() => undefined);
  return `Filesystem      Files   Used       Quota\naetherfs (enc)  ${String(u.files).padEnd(6)}  ${formatBytes(u.bytes).padEnd(9)}  ${est?.quota ? formatBytes(est.quota) : '—'}`;
});
def('env', 'Show environment', (_a, _s, c) => Object.entries(c.env).map(([k, v]) => `${k}=${v}`).join('\n'));
def('export', 'Set variable: export NAME=value', (a, _s, c) => { for (const kv of a) { const [k, ...v] = kv.split('='); if (!/^[A-Za-z_]\w*$/.test(k)) throw new Error(`export: “${k}” can’t be a name`); c.env[k] = v.join('='); } return ''; });
def('alias', 'Define alias: alias ll="ls -l"', (a, _s, c) => {
  if (!a.length) return Object.entries(c.aliases).map(([k, v]) => `alias ${k}='${v}'`).join('\n');
  for (const kv of a) { const [k, ...v] = kv.split('='); if (k && v.length) c.aliases[k] = v.join('='); }
  setAppData('terminal', (d: any) => ({ ...d, aliases: c.aliases }), { history: [], aliases: {} });
  return '';
});
def('theme', 'Switch theme: theme dark|light|auto', (a) => { const t = a[0] as 'dark' | 'light' | 'auto'; if (!['dark', 'light', 'auto'].includes(t)) throw new Error('usage: theme dark|light|auto'); useSettings.getState().set({ theme: t }); return `theme → ${t}`; });
def('lock', 'Lock the session', () => { setTimeout(() => void session.lock(), 200); return 'Locking…'; });
def('notify', 'Send a notification: notify TITLE [BODY]', (a) => { notify({ appId: 'terminal', title: a[0] ?? 'Hello', body: a.slice(1).join(' ') || undefined }); return ''; });
def('sleep', 'Wait N seconds', async (a, _s, c) => { const end = Date.now() + Math.min(3600, Number(a[0]) || 1) * 1000; while (Date.now() < end && !c.stopped()) await new Promise((r) => setTimeout(r, Math.min(100, Math.max(1, end - Date.now())))); return ''; });
def('js', 'Run JavaScript in isolation: js \'[1,2,3].map(x => x * 2)\'', (a, stdin, c) => runJs(a.length ? a.join(' ') : stdin, c));
def('which', 'Locate a command', (a) => a.map((n) => (cmdOf(n) ? `/bin/${n}` : `${n} not found`)).join('\n'));
def('man', 'Show help for a command', (a) => (cmdOf(a[0]) ? `${C.bold}${a[0]}${C.reset} — ${cmdOf(a[0])!.help}` : `No manual entry for ${a[0]}`));
def('privacy', 'Privacy status', () => {
  const s = useSession.getState();
  const n = useNetwork.getState();
  return [`${C.bold}Privacy status${C.reset}`,
    `  Encryption     ${C.green}AES-256-GCM${C.reset} ${s.mode === 'passphrase' ? '(PBKDF2-SHA256 · 600,000 rounds)' : s.mode === 'guest' ? '(RAM only — erased on exit)' : '(non-extractable device key)'}`,
    `  Telemetry      ${C.green}none${C.reset}`,
    `  External reqs  ${n.external ? C.yellow : C.green}${n.external}${C.reset} this session`,
    `  App network    ${C.green}blocked by Content-Security-Policy${C.reset}`].join('\n');
});
def('neofetch', 'System info', () => {
  const u = vfs.usage();
  const s = useSession.getState();
  const name = useSettings.getState().userName.toLowerCase().replace(/\s+/g, '');
  const logo = [
    `${C.magenta}        ▲        `,
    `${C.magenta}       ▲ ▲       `,
    `${C.blue}      ▲ ◆ ▲      `,
    `${C.blue}     ▲  ◆  ▲     `,
    `${C.cyan}    ▲   ◆   ▲    `,
    `${C.cyan}   ▲▲▲▲▲▲▲▲▲▲▲   `,
  ];
  const info = [
    `${C.bold}${C.cyan}${name}${C.reset}@${C.bold}${C.cyan}aether${C.reset}`,
    '─'.repeat(name.length + 7),
    `${C.cyan}OS${C.reset}       AetherOS ${VERSION} Halcyon`,
    `${C.cyan}Kernel${C.reset}   WebCrypto · IndexedDB · ${navigator.userAgent.includes('Firefox') ? 'Gecko' : /Chrome|Chromium/.test(navigator.userAgent) ? 'Blink' : 'WebKit'}`,
    `${C.cyan}Uptime${C.reset}   ${Math.floor((Date.now() - s.unlockedAt) / 60000)} min`,
    `${C.cyan}Shell${C.reset}    aesh 1.0`,
    `${C.cyan}Apps${C.reset}     ${allApps().length} installed`,
    `${C.cyan}Files${C.reset}    ${u.files} (${formatBytes(u.bytes)}, encrypted)`,
    `${C.cyan}CPU${C.reset}      ${navigator.hardwareConcurrency} threads`,
    `${C.cyan}Display${C.reset}  ${screen.width}×${screen.height} @${devicePixelRatio}x · interface ${Math.round(display().scale * 100)}%`,
    `${C.cyan}Vault${C.reset}    ${s.mode}`,
    '',
    `${C.red}███${C.green}███${C.yellow}███${C.blue}███${C.magenta}███${C.cyan}███${C.reset}`,
  ];
  if (display().form === 'phone') return info.join('\n'); // no room for the picture beside it
  return Array.from({ length: Math.max(logo.length, info.length) }, (_, i) => `${logo[i] ?? ' '.repeat(17)}${C.reset}  ${info[i] ?? ''}`).join('\n');
});
for (const n of ['curl', 'wget', 'ssh', 'ping', 'nc', 'telnet', 'ftp']) def(n, 'Disabled — no network for apps', BLOCKED(n));
def('exit', 'Close this terminal', (_a, _s, c) => { setTimeout(() => wm.close(c.winId), 50); return ''; });

/* ---------- Execution ---------- */
async function runLine(line: string, ctx: Ctx): Promise<string> {
  const outputs: string[] = [];
  let ok = true;
  const fail = (e: unknown) => { ok = false; ctx.env['?'] = '1'; if (e instanceof Quiet) { if (e.out) outputs.push(e.out); } else outputs.push(`${C.red}${(e as Error).message}${C.reset}`); };
  let list: Pipeline[] = [];
  try {
    // Without quotes the shell would take the > of an arrow for "write to a file".
    if (/^\s*js\s+[^'"\s].*=>/.test(line)) throw new Error("js: put the code in single quotes, like  js '[1, 2].map((x) => x * 2)'");
    list = parseLine(line);
  } catch (e) { fail(e); }
  for (const p of list) {
    if (ctx.stopped()) break;
    if ((p.after === '&&' && !ok) || (p.after === '||' && ok)) continue;
    try { outputs.push(await runPipeline(p, ctx)); ok = true; ctx.env['?'] = '0'; } catch (e) { fail(e); }
  }
  return outputs.filter(Boolean).join('\n');
}

async function runPipeline(p: Pipeline, ctx: Ctx): Promise<string> {
  const text = (w: Word) => expandWord(w, ctx.env, HOME);
  let data = '';
  for (let words of p.commands) {
    if (ctx.stopped()) return '';
    const first = words.length ? text(words[0]) : null;
    // An alias is replaced once, so `alias ls="ls -l"` doesn't go round in circles.
    if (first && Object.hasOwn(ctx.aliases, first.v)) words = [...(parseLine(ctx.aliases[first.v])[0]?.commands[0] ?? []), ...words.slice(1)];
    const args = words.map(text).filter((x) => x !== null);
    if (!args.length) continue;
    const name = args[0].v, cmd = cmdOf(name);
    if (!cmd) {
      const sum = args.map((x) => x.v).join(' ');
      if (/^[\d(.-][\d\s+\-*/().^%!]*$/.test(sum) && /\d/.test(sum)) { data = formatNumber(evaluate(sum)); continue; }
      const near = Object.keys(COMMANDS).find((n) => n.length > 2 && Math.abs(n.length - name.length) < 2 && [...n].sort().join('') === [...name.toLowerCase()].sort().join(''));
      throw new Error(`aesh: command not found: ${name}${name === 'sudo' ? ' — you already own everything here 😉' : near ? `. Did you mean ${near}?` : ''}`);
    }
    data = await cmd(expandGlobs(args.slice(1), ctx.cwd), data, ctx);
  }
  const to = p.to && text(p.to.word);
  if (p.to) {
    if (!to) throw new Error('aesh: a file name is missing after >');
    const path = resolve(ctx.cwd, to.v), plain = data.replace(/\x1b\[\d+m/g, '');
    if (vfs.isDir(path)) throw new Error(`aesh: ${to.v} is a folder`);
    const prev = p.to.append && vfs.exists(path) ? await vfs.readText(path) : '';
    await vfs.writeText(path, prev + (prev && !prev.endsWith('\n') ? '\n' : '') + plain + (!plain || plain.endsWith('\n') ? '' : '\n'));
    return '';
  }
  return data;
}

/* ---------- UI ---------- */
interface Line { id: number; prompt?: string; text: string }
let lineId = 0;
/** Keep the screen quick: only so much output stays on it. */
const MAX_LINES = 1500, MAX_TEXT = 200_000;
const trim = (l: Line[]) => (l.length > MAX_LINES ? l.slice(-MAX_LINES) : l);

export default function Terminal({ win }: AppProps) {
  const [cwd, setCwd] = useState<string>(win.data?.cwd && vfs.isDir(win.data.cwd) ? win.data.cwd : HOME);
  const [lines, setLines] = useState<Line[]>(() => [{ id: lineId++, text: `${C.bold}AetherOS${C.reset} shell ${C.dim}· type ${C.reset}${C.cyan}help${C.reset}${C.dim} for commands, ${C.reset}${C.cyan}neofetch${C.reset}${C.dim} for system info${C.reset}` }]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [hIdx, setHIdx] = useState(-1);
  const draft = useRef('');
  /** Goes up with every command and every Ctrl C, so a stopped command can't print or change the prompt later. */
  const run = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const user = useSettings((s) => s.userName.toLowerCase().replace(/\s+/g, '')) || 'user';
  const ctxRef = useRef<Ctx>({
    cwd, env: { HOME, USER: user, SHELL: '/bin/aesh', TERM: 'aether-256color', OLDPWD: HOME }, aliases: { ll: 'ls -l', la: 'ls -la', '..': 'cd ..' },
    history: [], setCwd, clear: () => setLines([]), winId: win.id, stopped: () => false,
  });
  ctxRef.current.cwd = cwd;
  ctxRef.current.setCwd = setCwd;

  useEffect(() => {
    void loadAppData<{ history: string[]; aliases: Record<string, string> }>('terminal', { history: [], aliases: {} }).then((d) => {
      ctxRef.current.history = d.history ?? [];
      ctxRef.current.aliases = { ...ctxRef.current.aliases, ...(d.aliases ?? {}) };
    });
  }, []);

  useEffect(() => { wm.setTitle(win.id, `${user}@aether: ${prettyPath(cwd)}`); }, [cwd, user, win.id]);
  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight }); }, [lines]);
  useEffect(() => { if (useWindows.getState().activeId === win.id) inputRef.current?.focus(); }, [win.id]);

  const prompt = (p = cwd) => `${C.green}${C.bold}${user}@aether${C.reset}:${C.blue}${C.bold}${prettyPath(p)}${C.reset}$ `;

  const submit = async () => {
    const cmd = input;
    setInput('');
    setHIdx(-1);
    const pr = prompt();
    setLines((l) => [...l, { id: lineId++, prompt: pr, text: cmd }]);
    if (!cmd.trim()) return;
    const ctx = ctxRef.current;
    // A command typed with a leading space isn't remembered.
    if (!/^\s/.test(cmd)) {
      ctx.history = [...ctx.history.filter((h) => h !== cmd), cmd].slice(-500);
      setAppData('terminal', (d: any) => ({ ...d, history: ctx.history }), { history: [], aliases: {} });
    }
    setBusy(true);
    const mine = ++run.current;
    const out = await runLine(cmd, { ...ctx, env: ctx.env, aliases: ctx.aliases, stopped: () => run.current !== mine, get cwd() { return ctxRef.current.cwd; }, setCwd: (p) => { ctxRef.current.cwd = p; setCwd(p); } });
    if (run.current !== mine) return;
    setBusy(false);
    if (out) setLines((l) => trim([...l, { id: lineId++, text: out.length > MAX_TEXT ? `${out.slice(0, MAX_TEXT)}\n${C.yellow}… ${(out.length - MAX_TEXT).toLocaleString()} more characters. Add “> file.txt” to keep all of it.${C.reset}` : out }]));
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const stop = () => {
    run.current++;
    setBusy(false);
    setLines((l) => [...l, busy ? { id: lineId++, text: '^C' } : { id: lineId++, prompt: prompt(), text: input + '^C' }]);
    if (!busy) setInput('');
  };

  const complete = () => {
    const { start, text: last, first } = lastWord(input);
    const head = input.slice(0, start);
    // What to show, and what it completes to.
    let found: { show: string; to: string }[];
    if (first) found = [...new Set([...Object.keys(COMMANDS), ...Object.keys(ctxRef.current.aliases)])].filter((c) => c.startsWith(last)).sort().map((c) => ({ show: c, to: c }));
    else {
      const slash = last.lastIndexOf('/') + 1, base = last.slice(0, slash), prefix = last.slice(slash).toLowerCase();
      const dir = resolve(cwd, base.replace(/^~(?=\/|$)/, HOME) || '.');
      found = vfs.isDir(dir) ? vfs.list(dir).filter((n) => n.name.toLowerCase().startsWith(prefix) && (prefix || !n.name.startsWith('.'))).map((n) => ({ show: n.name + (n.kind === 'dir' ? '/' : ''), to: base + n.name + (n.kind === 'dir' ? '/' : '') })) : [];
    }
    const write = (w: string) => (w.startsWith('~/') ? '~/' + escapeWord(w.slice(2)) : escapeWord(w));
    if (found.length === 1) setInput(head + write(found[0].to) + (found[0].to.endsWith('/') ? '' : ' '));
    else if (found.length > 1) {
      let common = found[0].to;
      for (const f of found) while (!f.to.toLowerCase().startsWith(common.toLowerCase())) common = common.slice(0, -1);
      if (common.length > last.length) setInput(head + write(common));
      else setLines((l) => [...l, { id: lineId++, prompt: prompt(), text: input }, { id: lineId++, text: found.slice(0, 200).map((c) => (c.show.endsWith('/') ? `${C.blue}${c.show}${C.reset}` : c.show)).join('  ') + (found.length > 200 ? `  … ${found.length - 200} more` : '') }]);
    }
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const h = ctxRef.current.history;
    if (e.key === 'Enter') { e.preventDefault(); if (!busy) void submit(); }
    else if (e.key === 'Tab') { e.preventDefault(); complete(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (hIdx < 0) draft.current = input; const i = hIdx < 0 ? h.length - 1 : Math.max(0, hIdx - 1); if (h[i] !== undefined) { setHIdx(i); setInput(h[i]); } }
    else if (e.key === 'ArrowDown') { e.preventDefault(); if (hIdx < 0) return; const i = hIdx + 1; if (i >= h.length) { setHIdx(-1); setInput(draft.current); } else { setHIdx(i); setInput(h[i]); } }
    else if (e.ctrlKey && e.key === 'l') { e.preventDefault(); setLines([]); }
    else if (e.ctrlKey && e.key === 'c' && !window.getSelection()?.toString() && e.currentTarget.selectionStart === e.currentTarget.selectionEnd) { e.preventDefault(); stop(); }
    else if (e.ctrlKey && e.key === 'u') { e.preventDefault(); setInput(''); }
  };

  const rendered = useMemo(() => lines.map((l) => (
    <div key={l.id} className="term-line">{l.prompt && <Ansi text={l.prompt} />}<Ansi text={l.text} /></div>
  )), [lines]);

  return (
    <div className="h-full bg-[#0c0d12]/95 text-[#e5e7eb] font-mono text-[13px] leading-[1.55] flex flex-col" onMouseUp={() => { if (!window.getSelection()?.toString()) inputRef.current?.focus(); }}>
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 selectable">
        {rendered}
        <div className="flex flex-wrap term-line">
          {!busy && <Ansi text={prompt()} />}
          <input
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKey}
            readOnly={busy}
            aria-label="Command"
            autoCapitalize="off"
            spellCheck={false}
            autoComplete="off"
            className={cx('flex-1 bg-transparent outline-none text-[#e5e7eb] caret-[var(--accent)] min-w-[140px]', busy && '!flex-none w-0 !min-w-0')}
          />
          {busy && <button onClick={stop} className="text-[#7c8293] hover:text-[#e5e7eb]"><span className="animate-pulse">running…</span> Ctrl C to stop</button>}
        </div>
      </div>
    </div>
  );
}
