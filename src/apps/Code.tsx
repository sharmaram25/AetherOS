import { useEffect, useMemo, useRef, useState } from 'react';
import { basicSetup } from 'codemirror';
import { EditorView, keymap } from '@codemirror/view';
import { EditorState, Compartment, Prec, type Extension, type Text } from '@codemirror/state';
import { indentWithTab } from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { oneDark } from '@codemirror/theme-one-dark';
import {
  X, Play, PanelLeft, FolderOpen, FilePlus, Save, ChevronRight, ChevronDown, Folder, Eye, Terminal as TermIcon, Trash2, Package, Circle, RefreshCw,
  Search, FolderPlus, Pencil, Square, Files as FilesIcon, WrapText, AArrowDown, AArrowUp, Maximize2,
} from 'lucide-react';
import type { AppProps } from '../kernel/registry';
import { useVfs, vfs, type FsNode } from '../kernel/vfs';
import { wm } from '../kernel/windows';
import { useUnsaved } from '../kernel/unsaved';
import { useNav } from '../kernel/router';
import { useAppData } from '../kernel/appdata';
import { dialog } from '../kernel/dialog';
import { toast, notify } from '../kernel/notify';
import { HOME, basename, extname, isInside, join, prettyPath, dirname } from '../lib/path';
import { mimeOf } from '../lib/mime';
import { renderMarkdown } from '../lib/markdown';
import { buildSandboxDocument } from '../sdk/runtime';
import { CONSOLE_HOOK, runnerDocument } from '../sdk/runner';
import { nameProblem, renameItem, trashWithUndo } from '../shell/fileops';
import { installApp } from '../sdk/apps';
import { FileIcon } from '../shell/FileIcon';
import { useIsDark } from '../shell/theme';
import { Button, IconButton, Empty, Input, cx, openMenu, type MenuItem } from '../ui';
import { SplitView, useWidth } from '../ui/split';
import { useLinkGuard } from './shared';

interface Tab {
  path: string; state: EditorState; dirty: boolean;
  /** What's on disk, as far as this tab knows. */
  saved: Text; blob?: string;
  /** Line endings are kept the way the file had them. */
  crlf: boolean;
  /** Something else changed the file while there were unsaved edits here. */
  conflict?: boolean;
}
interface Prefs { size: number; wrap: boolean }
interface Hit { path: string; line: number; text: string; from: number; len: number }

function langFor(path: string): Extension {
  switch (extname(path)) {
    case 'js': case 'mjs': case 'cjs': return javascript();
    case 'jsx': return javascript({ jsx: true });
    case 'ts': return javascript({ typescript: true });
    case 'tsx': return javascript({ typescript: true, jsx: true });
    case 'json': case 'aetherapp': return json();
    case 'html': case 'htm': case 'svg': case 'xml': return html();
    case 'css': return css();
    case 'md': case 'markdown': return markdown();
    case 'py': return python();
    default: return [];
  }
}

const LANG_NAME: Record<string, string> = { js: 'JavaScript', mjs: 'JavaScript', jsx: 'JSX', ts: 'TypeScript', tsx: 'TSX', json: 'JSON', html: 'HTML', htm: 'HTML', css: 'CSS', md: 'Markdown', py: 'Python', svg: 'SVG', txt: 'Plain text', csv: 'CSV' };

const baseTheme = EditorView.theme({
  '&': { backgroundColor: 'transparent', height: '100%', fontSize: 'var(--code-size, 13px)' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: 'var(--faint)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--fg)' },
  '.cm-activeLine': { backgroundColor: 'var(--hover)' },
  '.cm-content': { padding: '12px 0' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': { backgroundColor: 'color-mix(in oklab, var(--accent) 30%, transparent) !important' },
  '.cm-panels': { backgroundColor: 'var(--elevated)', color: 'var(--fg)' },
  '.cm-tooltip': { backgroundColor: 'var(--elevated)', border: '1px solid var(--line-strong)', borderRadius: '8px' },
});

const isPreviewable = (p: string) => ['md', 'markdown', 'html', 'htm', 'svg'].includes(extname(p));
const isMd = (p: string) => /\.(md|markdown)$/i.test(p);
const PREVIEW_HOOK = `(()=>{${CONSOLE_HOOK}__hook((level,text)=>parent.postMessage({__run:true,level,text:String(text).slice(0,20000)},'*'));addEventListener('error',e=>parent.postMessage({__run:true,level:'error',text:e.message},'*'));addEventListener('unhandledrejection',e=>console.error('Unhandled rejection:',e.reason));})()`;

export default function Code({ win }: AppProps) {
  const nodes = useVfs((s) => s.nodes);
  const dark = useIsDark();
  const [prefs, setPrefs] = useAppData<Prefs>('code', { size: 13, wrap: true });
  const [rootRef, width] = useWidth<HTMLDivElement>();
  const single = width > 0 && width < 760;
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langComp = useRef(new Compartment());
  const themeComp = useRef(new Compartment());
  const wrapComp = useRef(new Compartment());
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const tabsRef = useRef<Tab[]>([]);
  const activeRef = useRef<string | null>(null);
  const [root, setRoot] = useState(`${HOME}/Projects`);
  const [sidebar, setSidebar] = useState(true);
  const [side, setSide] = useState<'files' | 'search'>('files');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [panel, setPanel] = useState<'none' | 'console' | 'preview'>('none');
  const [logs, setLogs] = useState<{ level: string; text: string }[]>([]);
  const [run, setRun] = useState<{ id: number; doc: string; busy: boolean } | null>(null);
  const [cursor, setCursor] = useState({ line: 1, col: 1, sel: 0 });
  const [previewTick, setPreviewTick] = useState(0);
  const linkGuard = useLinkGuard();
  const runnerRef = useRef<HTMLIFrameElement>(null);
  const previewRef = useRef<HTMLIFrameElement>(null);
  const logEnd = useRef<HTMLDivElement>(null);
  const live = useRef({ dark, wrap: prefs.wrap });
  live.current = { dark, wrap: prefs.wrap };

  /** Tabs live in a ref so that async work always sees the latest, and in state for drawing. */
  const putTabs = (fn: (t: Tab[]) => Tab[]) => { tabsRef.current = fn(tabsRef.current); setTabs(tabsRef.current); };
  const patchTab = (path: string, p: Partial<Tab>) => putTabs((ts) => ts.map((t) => (t.path === path ? { ...t, ...p } : t)));
  const docOf = (t: Tab) => (t.path === activeRef.current && viewRef.current ? viewRef.current.state.doc : t.state.doc);

  const makeState = (path: string, doc: string) => EditorState.create({
    doc,
    extensions: [
      basicSetup,
      keymap.of([indentWithTab, { key: 'Mod-s', preventDefault: true, run: () => { void saveRef.current(); return true; } }, { key: 'Mod-Enter', run: () => { runRef.current(); return true; } }]),
      langComp.current.of(langFor(path)),
      themeComp.current.of(live.current.dark ? oneDark : []),
      wrapComp.current.of(live.current.wrap ? EditorView.lineWrapping : []),
      Prec.highest(baseTheme),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) {
          const p = activeRef.current;
          const t = tabsRef.current.find((x) => x.path === p);
          if (t) { const dirty = !u.state.doc.eq(t.saved); if (dirty !== t.dirty) patchTab(t.path, { dirty }); }
          setPreviewTick((x) => x + 1);
        }
        if (u.selectionSet || u.docChanged) {
          const { head: pos, from, to } = u.state.selection.main;
          const line = u.state.doc.lineAt(pos);
          setCursor({ line: line.number, col: pos - line.from + 1, sel: to - from });
        }
      }),
    ],
  });

  useEffect(() => {
    const view = new EditorView({ parent: hostRef.current!, state: EditorState.create({ doc: '' }) });
    viewRef.current = view;
    return () => { view.destroy(); viewRef.current = null; };
  }, []);

  useEffect(() => { viewRef.current?.dispatch({ effects: [themeComp.current.reconfigure(dark ? oneDark : []), wrapComp.current.reconfigure(prefs.wrap ? EditorView.lineWrapping : [])] }); }, [dark, prefs.wrap]);

  // Bring back the tabs that were open, then whatever was asked for.
  useEffect(() => {
    const d = win.data ?? {};
    void (async () => {
      if (d.root && vfs.isDir(d.root)) setRoot(d.root);
      if (Array.isArray(d.tabs) && !tabsRef.current.length) for (const p of d.tabs.slice(0, 30)) if (typeof p === 'string') await openFile(p, { quiet: true });
      const p = d.path ?? d.active;
      if (typeof p === 'string') { if (vfs.exists(p)) await openFile(p); else if (d.path) toast(`${basename(p)} no longer exists`, 'warn'); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.data?._n]);
  const openList = tabs.map((t) => t.path).join('\n');
  useEffect(() => {
    if (tabs.length || win.data?.tabs) wm.setData(win.id, { root, active, tabs: tabs.map((t) => t.path), _n: win.data?._n });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openList, active, root]);
  useNav(win.id, active, (p) => { if (p && p !== activeRef.current && vfs.exists(p)) void openFile(p); });

  const dirty = tabs.filter((t) => t.dirty);
  useUnsaved(win, {
    dirty: dirty.length > 0,
    name: dirty.length === 1 ? basename(dirty[0].path) : `${dirty.length} files`,
    save: () => saveAll(true),
    rescue: async () => { const n = tabsRef.current.filter((t) => t.dirty).map((t) => basename(t.path)); await saveAll(false); return n.join(', '); },
  });

  // Follow files that other apps change, move or delete.
  useEffect(() => {
    for (const t of tabsRef.current) {
      const n = nodes[t.path];
      if (n?.blob === t.blob) continue;
      if (!n) {
        const to = Object.values(nodes).filter((x) => x.kind === 'file' && x.blob === t.blob && t.blob && !isInside(x.path, '/Trash') && !tabsRef.current.some((y) => y.path === x.path));
        if (to.length === 1) {
          if (activeRef.current === t.path) { activeRef.current = to[0].path; setActive(to[0].path); }
          patchTab(t.path, { path: to[0].path });
        } else if (!t.dirty) patchTab(t.path, { dirty: true, blob: undefined });
        continue;
      }
      if (t.dirty) { if (t.blob !== undefined) patchTab(t.path, { conflict: true, blob: n.blob }); continue; }
      void reload(t.path);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes]);

  async function reload(path: string) {
    const blob = vfs.stat(path)?.blob;
    let text: string;
    try { text = await vfs.readText(path); } catch { return; }
    const t = tabsRef.current.find((x) => x.path === path);
    if (!t || t.dirty || vfs.stat(path)?.blob !== blob) return;
    const state = makeState(path, text);
    if (state.doc.eq(docOf(t))) { patchTab(path, { blob, saved: state.doc }); return; }
    // Replacing the text as an edit keeps the cursor, the scroll position and undo.
    patchTab(path, { blob, saved: state.doc, crlf: text.includes('\r\n'), conflict: false });
    if (path === activeRef.current && viewRef.current) viewRef.current.dispatch({ changes: { from: 0, to: viewRef.current.state.doc.length, insert: state.doc }, selection: { anchor: Math.min(viewRef.current.state.selection.main.head, state.doc.length) } });
    else patchTab(path, { state });
  }

  // Output from the runner and from previews
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const mine = e.source && (e.source === runnerRef.current?.contentWindow || e.source === previewRef.current?.contentWindow);
      if (!mine || !e.data) return;
      if (e.data.__run) {
        setLogs((l) => [...l, { level: String(e.data.level), text: String(e.data.text) }].slice(-1000));
        if (e.data.level === 'done') setRun((r) => r && { ...r, busy: false });
      } else if (e.data.__aether === true && e.data.id) (e.source as Window).postMessage({ __aether: true, id: e.data.id, error: 'This works once the app is installed' }, '*');
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);
  useEffect(() => { logEnd.current?.scrollIntoView({ block: 'nearest' }); }, [logs, panel]);

  useEffect(() => {
    wm.setTitle(win.id, active ? `${basename(active)}${tabs.find((t) => t.path === active)?.dirty ? ' •' : ''} — Code` : 'Code');
  }, [active, tabs, win.id]);

  function syncActive() {
    const v = viewRef.current, p = activeRef.current;
    if (v && p) patchTab(p, { state: v.state });
  }

  const opening = useRef(new Map<string, Promise<void>>());
  async function openFile(path: string, o: { quiet?: boolean; hit?: Hit } = {}) {
    if (!vfs.exists(path) || vfs.isDir(path)) return;
    if (!tabsRef.current.some((t) => t.path === path)) {
      const node = vfs.stat(path)!;
      if (node.size > 5_000_000) { toast('File is too large to edit', 'error', 'Code opens files up to 5 MB.'); return; }
      // Two quick clicks must not open the file twice.
      const job = opening.current.get(path) ?? (async () => {
        const text = await vfs.readText(path);
        if (text.slice(0, 8000).includes('\0')) throw new Error('This isn’t a text file');
        const state = makeState(path, text);
        putTabs((ts) => [...ts, { path, state, dirty: false, saved: state.doc, blob: node.blob, crlf: text.includes('\r\n') }]);
      })();
      opening.current.set(path, job);
      try { await job; } catch (e) { toast(`Could not open ${basename(path)}`, 'error', (e as Error).message); return; } finally { opening.current.delete(path); }
    }
    if (o.quiet) return;
    if (activeRef.current !== path) activate(path);
    if (!isInside(path, root) && isInside(path, HOME)) setRoot(dirname(path));
    setExpanded((e) => { const x = new Set(e); for (let d = dirname(path); d.length > 1; d = dirname(d)) x.add(d); return x; });
    if (o.hit && viewRef.current) {
      const len = viewRef.current.state.doc.length, from = Math.min(o.hit.from, len);
      viewRef.current.dispatch({ selection: { anchor: from, head: Math.min(from + o.hit.len, len) }, effects: EditorView.scrollIntoView(from, { y: 'center' }) });
    }
  }

  function activate(path: string) {
    syncActive();
    const t = tabsRef.current.find((x) => x.path === path);
    const v = viewRef.current;
    if (!t || !v) return;
    activeRef.current = path;
    setActive(path);
    v.setState(t.state);
    v.dispatch({ effects: [themeComp.current.reconfigure(live.current.dark ? oneDark : []), wrapComp.current.reconfigure(live.current.wrap ? EditorView.lineWrapping : [])] });
    const { head: pos } = v.state.selection.main, line = v.state.doc.lineAt(pos);
    setCursor({ line: line.number, col: pos - line.from + 1, sel: 0 });
    if (!isPreviewable(path)) setPanel((p) => (p === 'preview' ? 'none' : p));
    if (!live.current || document.activeElement?.closest('[role=dialog]')) return;
    requestAnimationFrame(() => viewRef.current?.focus());
  }

  /** `ask`: a person is there to answer when the file changed underneath. */
  async function saveTab(path: string, ask = true): Promise<boolean> {
    const t = tabsRef.current.find((x) => x.path === path);
    if (!t) return true;
    if (t.conflict && ask) {
      const a = await dialog.choice({ title: `“${basename(path)}” was changed elsewhere`, message: 'Another app saved a different version while you were editing it here. Replacing it keeps the other version in the file’s history.', choices: [{ id: 'theirs', label: 'Load theirs' }, { id: 'mine', label: 'Replace with mine', variant: 'primary' }] });
      if (!a) return false;
      if (a === 'theirs') { patchTab(path, { dirty: false, conflict: false }); await reload(path); return true; }
    }
    const doc = docOf(t);
    try { await vfs.writeText(path, doc.sliceString(0, undefined, t.crlf ? '\r\n' : '\n'), mimeOf(path)); } catch (e) { toast(`Could not save ${basename(path)}`, 'error', (e as Error).message); return false; }
    // Typing may have gone on while the file was being encrypted.
    const now = tabsRef.current.find((x) => x.path === path);
    if (now) patchTab(path, { saved: doc, blob: vfs.stat(path)?.blob, conflict: false, dirty: !docOf(now).eq(doc) });
    return true;
  }
  async function saveActive() {
    const p = activeRef.current;
    if (p && await saveTab(p)) toast(`Saved ${basename(p)}`, 'success');
  }
  async function saveAll(ask: boolean): Promise<boolean> {
    let ok = true;
    for (const t of tabsRef.current.filter((x) => x.dirty)) ok = (await saveTab(t.path, ask)) && ok;
    return ok;
  }
  const saveRef = useRef(saveActive);
  saveRef.current = saveActive;

  /** False when the person decided to keep editing. */
  async function closeTab(path: string): Promise<boolean> {
    if (tabsRef.current.find((x) => x.path === path)?.dirty) {
      const a = await dialog.unsaved(basename(path));
      if (!a || (a === 'save' && !(await saveTab(path)))) return false;
    }
    const idx = tabsRef.current.findIndex((x) => x.path === path);
    if (idx < 0) return true;
    if (activeRef.current === path) {
      const next = tabsRef.current[idx + 1] ?? tabsRef.current[idx - 1];
      if (next) activate(next.path);
      else { activeRef.current = null; setActive(null); setPanel('none'); viewRef.current?.setState(EditorState.create({ doc: '' })); }
    }
    putTabs((ts) => ts.filter((x) => x.path !== path));
    return true;
  }
  const closeMany = async (paths: string[]) => { for (const p of paths) if (!(await closeTab(p))) return; };

  /* ---------- Files ---------- */
  async function newFile(dir = root) {
    const name = await dialog.prompt({ title: 'New file', value: 'untitled.js', selectStem: true, message: `In ${prettyPath(dir)}`, confirmLabel: 'Create', validate: nameProblem(dir) });
    if (!name) return;
    const p = join(dir, name);
    const start = /\.html?$/i.test(name) ? '<!doctype html>\n<html>\n<head>\n  <meta charset="utf-8">\n  <title>My page</title>\n  <style>\n    body { font: 16px system-ui; padding: 2rem; }\n  </style>\n</head>\n<body>\n  <h1>Hello</h1>\n  <script>\n    console.log(\'ready\');\n  </script>\n</body>\n</html>\n' : '';
    try { await vfs.writeText(p, start, mimeOf(p)); await openFile(p); } catch (e) { toast('Could not create the file', 'error', (e as Error).message); }
  }
  async function newFolder(dir = root) {
    const name = await dialog.prompt({ title: 'New folder', value: 'New folder', message: `In ${prettyPath(dir)}`, confirmLabel: 'Create', validate: nameProblem(dir) });
    if (!name) return;
    try { await vfs.mkdir(join(dir, name)); setExpanded((s) => new Set(s).add(dir)); } catch (e) { toast('Could not create the folder', 'error', (e as Error).message); }
  }
  async function openFolder() {
    const p = await dialog.folder({ startDir: root });
    if (p) { setRoot(p); setSidebar(true); setSide('files'); }
  }
  const nodeMenu = (e: React.MouseEvent, n: FsNode | null) => {
    const dir = !n ? root : n.kind === 'dir' ? n.path : dirname(n.path);
    openMenu(e, [
      { label: 'New file…', icon: FilePlus, onClick: () => void newFile(dir) },
      { label: 'New folder…', icon: FolderPlus, onClick: () => void newFolder(dir) },
      ...(n ? [
        { separator: true },
        { label: 'Rename…', icon: Pencil, onClick: async () => { const v = await dialog.prompt({ title: `Rename “${n.name}”`, value: n.name, selectStem: n.kind === 'file', confirmLabel: 'Rename', validate: nameProblem(dirname(n.path), n.name) }); if (v && v !== n.name) await renameItem(n, v); } },
        { label: 'Reveal in Files', icon: FolderOpen, onClick: () => wm.open('files', { path: dirname(n.path), select: n.path }) },
        { separator: true },
        { label: 'Move to Trash', icon: Trash2, danger: true, onClick: async () => {
          const inside = tabsRef.current.filter((t) => t.path === n.path || isInside(t.path, n.path)).map((t) => t.path);
          for (const p of inside) if (!(await closeTab(p))) return;
          await trashWithUndo([n.path]);
        } },
      ] as MenuItem[] : []),
    ]);
  };

  /* ---------- Running ---------- */
  const currentText = () => viewRef.current?.state.doc.toString() ?? '';
  function runActive() {
    const p = activeRef.current;
    if (!p) return;
    if (isPreviewable(p)) { setPanel(panel === 'preview' && !single ? 'none' : 'preview'); return; }
    if (!['js', 'mjs', 'cjs'].includes(extname(p))) { toast('Only JavaScript, HTML, SVG and Markdown can be run', 'warn'); return; }
    setLogs([{ level: 'system', text: `▶ ${basename(p)}` }]);
    setRun((r) => ({ id: (r?.id ?? 0) + 1, doc: runnerDocument(currentText()), busy: true }));
    setPanel('console');
  }
  const runRef = useRef(runActive);
  runRef.current = runActive;
  const stop = () => { if (run?.busy) setLogs((l) => [...l, { level: 'done', text: 'Stopped' }]); setRun(null); };

  async function packageApp() {
    if (!active) return;
    const name = (await dialog.prompt({ title: 'Install as Aether app', message: 'Packages this HTML file as a sandboxed app and adds it to Launchpad.', value: basename(active).replace(/\.\w+$/, '').replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), confirmLabel: 'Install', validate: (v) => (v.trim() ? null : 'Enter a name') }))?.trim();
    if (!name) return;
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'my-app';
    try {
      await installApp({ id, name, icon: '🧩', color: '#6366f1', description: `Built in Code from ${basename(active)}`, permissions: ['notifications', 'storage', 'clipboard'], html: currentText() });
      notify({ appId: 'store', title: `${name} installed`, body: 'Find it in Launchpad. It runs sandboxed with no network access.', tone: 'success', actions: [{ label: 'Open', run: () => wm.open('ext:' + id) }] });
    } catch (e) { toast((e as Error).message, 'error'); }
  }

  /** The text being previewed; it follows typing after a short pause. */
  const [shown, setShown] = useState<{ path: string; text: string; n: number } | null>(null);
  useEffect(() => {
    if (panel !== 'preview' || !active) { setShown(null); return; }
    const show = () => setShown((s) => { const text = currentText(); return s?.path === active && s.text === text ? s : { path: active, text, n: (s?.n ?? 0) + 1 }; });
    if (shown?.path !== active) { show(); return; }
    const t = setTimeout(show, isMd(active) ? 120 : 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel, active, previewTick]);
  const previewHtml = useMemo(() => {
    if (!shown || isMd(shown.path)) return '';
    if (extname(shown.path) === 'svg') return `<!doctype html><body style="margin:0;display:grid;place-items:center;height:100vh;background:#8881">${shown.text}</body>`;
    return buildSandboxDocument(shown.text, { dark, accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() }, PREVIEW_HOOK);
  }, [shown, dark]);
  const mdHtml = useMemo(() => (shown && isMd(shown.path) ? renderMarkdown(shown.text) : ''), [shown]);

  const ext = active ? extname(active) : '';
  const canPreview = !!active && isPreviewable(active);
  const canRun = canPreview || ['js', 'mjs', 'cjs'].includes(ext);
  const current = tabs.find((t) => t.path === active);
  const errors = logs.filter((l) => l.level === 'error').length;

  const onKey = (e: React.KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (e.shiftKey && e.key.toLowerCase() === 'f') { setSide('search'); setSidebar(true); }
    else if (e.key === '=' || e.key === '+') setPrefs((p) => ({ ...p, size: Math.min(28, p.size + 1) }));
    else if (e.key === '-') setPrefs((p) => ({ ...p, size: Math.max(9, p.size - 1) }));
    else return;
    e.preventDefault(); e.stopPropagation();
  };

  const explorer = (
    <>
      <div className="h-9 shrink-0 flex items-center gap-0.5 pl-3 pr-1 text-[11px] font-semibold uppercase tracking-wider text-faint">
        <button className="truncate flex-1 text-left hover:text-fg" title={prettyPath(root)} onClick={openFolder}>{root === HOME ? 'Home' : basename(root)}</button>
        <IconButton icon={FilesIcon} size={13} className="w-7 h-7" label="Files" active={side === 'files'} onClick={() => setSide('files')} />
        <IconButton icon={Search} size={13} className="w-7 h-7" label="Search in folder (Ctrl Shift F)" active={side === 'search'} onClick={() => setSide('search')} />
        <IconButton icon={FilePlus} size={13} className="w-7 h-7" label="New file" onClick={() => void newFile()} />
      </div>
      {side === 'files' ? (
        <div className="flex-1 overflow-y-auto pb-6 text-[12.5px]" onContextMenu={(e) => { if (e.target === e.currentTarget) nodeMenu(e, null); }}>
          <Tree dir={root} nodes={nodes} depth={0} expanded={expanded} setExpanded={setExpanded} active={active} onOpen={openFile} onMenu={nodeMenu} />
        </div>
      ) : <FindInFiles root={root} nodes={nodes} onOpen={(h) => void openFile(h.path, { hit: h })} />}
    </>
  );

  return (
    <div ref={rootRef} className="h-full flex flex-col" style={{ '--code-size': `${prefs.size}px` } as React.CSSProperties} onKeyDown={onKey}>
      <SplitView width={220} narrow={760} hidden={!sidebar} closeOn={active} sidebarClass="flex flex-col" title={active ? <span>{basename(active)}{current?.dirty ? ' •' : ''}</span> : 'Code'} sidebar={explorer}>
        <div className="h-full flex flex-col">
          <div className="h-10 shrink-0 flex items-center gap-0.5 px-1.5 border-b border-line">
            {!single && <IconButton icon={PanelLeft} label={sidebar ? 'Hide explorer' : 'Show explorer'} active={sidebar} onClick={() => setSidebar(!sidebar)} />}
            <IconButton icon={FilePlus} label="New file" onClick={() => void newFile()} />
            <IconButton icon={FolderOpen} label="Open folder" onClick={openFolder} />
            <IconButton icon={Save} label="Save (Ctrl S)" disabled={!active} onClick={saveActive} />
            <div className="flex-1" />
            {(ext === 'html' || ext === 'htm') && <Button size="sm" icon={Package} onClick={packageApp}>{single ? 'Install' : 'Install as app'}</Button>}
            {run?.busy ? <Button size="sm" variant="danger" icon={Square} onClick={stop}>Stop</Button> : (
              <Button size="sm" className="mx-1" variant={canRun ? 'primary' : 'secondary'} icon={canPreview ? Eye : Play} disabled={!canRun} onClick={runActive}>{canPreview ? 'Preview' : 'Run'}</Button>
            )}
            <IconButton icon={TermIcon} label={errors ? `Console, ${errors} error${errors === 1 ? '' : 's'}` : 'Console'} active={panel === 'console'} className={errors && panel !== 'console' ? '!text-danger' : undefined} onClick={() => setPanel(panel === 'console' ? 'none' : 'console')} />
          </div>
          {tabs.length > 0 && (
            <div role="tablist" className="h-9 shrink-0 flex items-end overflow-x-auto border-b border-line bg-hover/30 [scrollbar-width:none]" onWheel={(e) => { if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY; }}>
              {tabs.map((t) => (
                <div
                  key={t.path} role="tab" tabIndex={0} aria-selected={t.path === active} title={prettyPath(t.path)}
                  ref={(el) => { if (el && t.path === active) el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }}
                  onClick={() => { if (t.path !== active) activate(t.path); }}
                  onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); activate(t.path); } }}
                  onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
                  onAuxClick={(e) => e.button === 1 && void closeTab(t.path)}
                  onContextMenu={(e) => openMenu(e, [
                    { label: 'Close', onClick: () => void closeTab(t.path) },
                    { label: 'Close others', disabled: tabs.length < 2, onClick: () => void closeMany(tabsRef.current.filter((x) => x.path !== t.path).map((x) => x.path)) },
                    { label: 'Close all', onClick: () => void closeMany(tabsRef.current.map((x) => x.path)) },
                    { separator: true },
                    { label: 'Reveal in Files', onClick: () => { wm.open('files', { path: dirname(t.path), select: t.path }); } },
                  ])}
                  className={cx('group h-full flex items-center gap-2 pl-3 pr-1.5 border-r border-line cursor-default text-[12.5px] shrink-0 max-w-[200px]',
                    t.path === active ? 'text-fg border-t-2 border-t-accent' : 'text-muted hover:bg-hover')}
                  style={t.path === active ? { background: 'var(--window)' } : undefined}
                >
                  <span className={cx('truncate', t.conflict && 'text-warn')}>{basename(t.path)}</span>
                  <button aria-label={`Close ${basename(t.path)}`} onClick={(e) => { e.stopPropagation(); void closeTab(t.path); }} className="w-5 h-5 rounded flex items-center justify-center hover:bg-active">
                    {t.dirty ? <Circle size={8} className="fill-current group-hover:hidden" /> : null}
                    <X size={12} className={cx(t.dirty && 'hidden group-hover:block')} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="flex-1 flex min-h-0 relative">
            <div className="flex-1 min-w-0 relative">
              <div ref={hostRef} className={cx('absolute inset-0 selectable', !active && 'invisible')} />
              {!active && <Empty icon={FilePlus} title="No file open" body="Open a file from the explorer, or create a new one. Everything is saved encrypted." action={<Button variant="primary" icon={FilePlus} onClick={() => void newFile()}>New file</Button>} />}
            </div>
            {panel === 'preview' && active && shown && (
              <div className={cx('flex flex-col', single ? 'absolute inset-0 z-10 bg-elevated' : 'w-[45%] min-w-[260px] border-l border-line')}>
                <div className="h-8 shrink-0 flex items-center gap-1 px-3 border-b border-line text-[11.5px] text-muted">
                  <Eye size={12} /> <span className="truncate flex-1">Live preview{isMd(active) ? '' : ' · sandboxed'}</span>
                  {!isMd(active) && <IconButton icon={RefreshCw} size={12} className="w-6 h-6" label="Reload" onClick={() => setShown({ path: active, text: currentText(), n: shown.n + 1 })} />}
                  <IconButton icon={X} size={12} className="w-6 h-6" label="Close preview" onClick={() => setPanel('none')} />
                </div>
                {isMd(active)
                  ? <div className="flex-1 overflow-y-auto p-6 @max-2xl/app:p-4 selectable" onClick={linkGuard}><div className="prose-aether" dangerouslySetInnerHTML={{ __html: mdHtml }} /></div>
                  : <iframe key={shown.n} ref={previewRef} title="Preview" sandbox="allow-scripts" srcDoc={previewHtml} className="flex-1 w-full" style={{ background: dark ? '#14161f' : '#fff' }} />}
              </div>
            )}
          </div>
          {panel === 'console' && (
            <div className="h-[36%] min-h-[120px] shrink-0 border-t border-line flex flex-col">
              <div className="h-8 shrink-0 flex items-center gap-1 px-3 border-b border-line text-[11.5px] text-muted">
                <TermIcon size={12} /> Console
                <span className="flex-1" />
                <IconButton icon={Trash2} size={12} className="w-6 h-6" label="Clear" onClick={() => setLogs([])} />
                <IconButton icon={X} size={12} className="w-6 h-6" label="Close console" onClick={() => setPanel('none')} />
              </div>
              <div className="flex-1 overflow-y-auto font-mono text-[12px] p-2 selectable" role="log">
                {logs.length === 0 && <div className="text-faint px-1 font-sans">Press Run to execute JavaScript. It has no access to your files or the network.</div>}
                {logs.map((l, i) => (
                  <div key={i} className={cx('px-1 py-0.5 border-b border-line/50 whitespace-pre-wrap [overflow-wrap:anywhere]',
                    l.level === 'error' ? 'text-danger bg-danger/8' : l.level === 'warn' ? 'text-warn' : l.level === 'system' || l.level === 'done' ? 'text-faint' : 'text-fg')}>{l.text}</div>
                ))}
                <div ref={logEnd} />
              </div>
            </div>
          )}
          <div className="h-6 shrink-0 border-t border-line flex items-center gap-3 pl-3 pr-1 text-[11px] text-muted whitespace-nowrap overflow-hidden">
            {active ? (
              <>
                <span className="tabular-nums">Ln {cursor.line}, Col {cursor.col}{cursor.sel ? ` (${cursor.sel} selected)` : ''}</span>
                <span>{LANG_NAME[ext] ?? (ext.toUpperCase() || 'Plain text')}</span>
                {!single && <span>{current?.crlf ? 'CRLF' : 'LF'}</span>}
                {current?.conflict && <span className="text-warn">Changed elsewhere</span>}
                <span className="flex-1 truncate text-right" title={prettyPath(active)}>{!single && prettyPath(active)}</span>
              </>
            ) : <span className="flex-1">Ready</span>}
            <span className="flex">
              <IconButton icon={AArrowDown} size={13} className="w-6 h-5" label="Smaller text" onClick={() => setPrefs((p) => ({ ...p, size: Math.max(9, p.size - 1) }))} />
              <IconButton icon={AArrowUp} size={13} className="w-6 h-5" label="Larger text" onClick={() => setPrefs((p) => ({ ...p, size: Math.min(28, p.size + 1) }))} />
              <IconButton icon={WrapText} size={13} className="w-6 h-5" label="Wrap lines" active={prefs.wrap} onClick={() => setPrefs((p) => ({ ...p, wrap: !p.wrap }))} />
            </span>
          </div>
        </div>
      </SplitView>
      {run && <iframe key={run.id} ref={runnerRef} title="Script runner" sandbox="allow-scripts" srcDoc={run.doc} className="hidden" />}
    </div>
  );
}

/** Text search through every file in the open folder. */
function FindInFiles({ root, nodes, onOpen }: { root: string; nodes: Record<string, FsNode>; onOpen: (h: Hit) => void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'more'>('idle');
  useEffect(() => {
    const s = q.toLowerCase();
    if (s.length < 2) { setHits([]); setState('idle'); return; }
    let live = true;
    setState('busy');
    const t = setTimeout(async () => {
      const out: Hit[] = [];
      const files = vfs.walk(root).filter((n) => n.kind === 'file' && n.size < 1_000_000 && !/^(image|audio|video)\//.test(mimeOf(n.path)) || extname(n.path) === 'svg');
      for (const f of files) {
        if (!live) return;
        let text: string;
        try { text = await vfs.readText(f.path); } catch { continue; }
        if (text.slice(0, 8000).includes('\0')) continue;
        // Offsets are counted the way the editor counts them, with single-character line ends.
        let from = 0;
        for (const [i, line] of text.replace(/\r\n?/g, '\n').split('\n').entries()) {
          const at = line.toLowerCase().indexOf(s);
          if (at >= 0) out.push({ path: f.path, line: i + 1, text: line.slice(Math.max(0, at - 24), at + 120), from: from + at, len: s.length });
          from += line.length + 1;
          if (out.length >= 300) { if (live) { setHits(out); setState('more'); } return; }
        }
      }
      if (live) { setHits(out); setState('done'); }
    }, 220);
    return () => { live = false; clearTimeout(t); };
  }, [q, root, nodes]);
  const groups = useMemo(() => { const m = new Map<string, Hit[]>(); hits.forEach((h) => m.set(h.path, [...(m.get(h.path) ?? []), h])); return [...m]; }, [hits]);
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-2 pb-2"><Input autoFocus icon={Search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search in files" className="h-7" /></div>
      <div className="flex-1 overflow-y-auto pb-3 text-[12px]" aria-live="polite">
        <div className="px-3 pb-1 text-faint">{state === 'busy' ? 'Searching…' : state === 'idle' ? '' : `${hits.length}${state === 'more' ? '+' : ''} result${hits.length === 1 ? '' : 's'}`}</div>
        {groups.map(([p, list]) => (
          <div key={p}>
            <div className="px-3 py-1 font-medium truncate" title={prettyPath(p)}>{basename(p)} <span className="text-faint">{list.length}</span></div>
            {list.map((h) => <button key={h.line} onClick={() => onOpen(h)} className="w-full text-left flex gap-2 pl-5 pr-2 py-0.5 hover:bg-hover font-mono text-[11.5px]"><span className="text-faint tabular-nums shrink-0">{h.line}</span><span className="truncate text-muted">{h.text.trim()}</span></button>)}
          </div>
        ))}
      </div>
    </div>
  );
}

function Tree({ dir, nodes, depth, expanded, setExpanded, active, onOpen, onMenu }: {
  dir: string; nodes: Record<string, FsNode>; depth: number; expanded: Set<string>; setExpanded: (f: (s: Set<string>) => Set<string>) => void; active: string | null; onOpen: (p: string) => void; onMenu: (e: React.MouseEvent, n: FsNode) => void;
}) {
  const items = vfs.list(dir, nodes).filter((n) => !n.name.startsWith('.'));
  if (!items.length && depth === 0) return <div className="px-3 py-2 text-faint text-[12px]">Empty folder</div>;
  return (
    <>
      {items.map((n) => {
        const open = expanded.has(n.path);
        return (
          <div key={n.path}>
            <button
              onClick={() => (n.kind === 'dir' ? setExpanded((s) => { const x = new Set(s); if (x.has(n.path)) x.delete(n.path); else x.add(n.path); return x; }) : onOpen(n.path))}
              onContextMenu={(e) => onMenu(e, n)}
              aria-expanded={n.kind === 'dir' ? open : undefined}
              className={cx('w-full flex items-center gap-1.5 h-[26px] pr-2 text-left hover:bg-hover', active === n.path && 'bg-accent/15 text-fg')}
              style={{ paddingLeft: 8 + depth * 12 }}
            >
              {n.kind === 'dir' ? (open ? <ChevronDown size={13} className="text-faint shrink-0" /> : <ChevronRight size={13} className="text-faint shrink-0" />) : <span className="w-[13px] shrink-0" />}
              {n.kind === 'dir' ? <Folder size={14} className="text-sky-500 shrink-0" /> : <FileIcon node={n} size={15} />}
              <span className="truncate">{n.name}</span>
            </button>
            {n.kind === 'dir' && open && <Tree dir={n.path} nodes={nodes} depth={depth + 1} expanded={expanded} setExpanded={setExpanded} active={active} onOpen={onOpen} onMenu={onMenu} />}
          </div>
        );
      })}
    </>
  );
}
