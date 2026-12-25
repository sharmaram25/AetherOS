/**
 * Aether Virtual File System.
 *
 * - The directory index lives in memory while unlocked and is persisted as a single encrypted record.
 * - File contents are stored as individually encrypted blobs keyed by a random id, so renames and
 *   moves never re-encrypt content, and nothing about a file's name leaks from its storage key.
 *
 * Consistency model (crash-safe, single writer):
 * - Blobs are copy-on-write: every write goes to a fresh blob id, and the index is switched over
 *   to it atomically. A crash at any point leaves the on-disk index pointing at complete data.
 * - Blobs that are no longer referenced are deleted only *after* an index that no longer
 *   references them has been durably written. Anything left behind by a crash is collected on
 *   the next mount.
 * - Index saves are serialized and coalesced: there is never more than one in flight, and the
 *   newest in-memory state always wins.
 * - All mutations apply to the *current* state after their awaits, so concurrent writers never
 *   overwrite each other's changes.
 * - Copy-on-write makes version history nearly free: superseded blobs of files in your home
 *   folder are kept as snapshots (at most one per editing burst) instead of being discarded.
 */
import { create } from 'zustand';
import { randomId, utf8, fromUtf8 } from './crypto';
import type { Backend, StoredIndex } from './vault';
import { basename, dirname, extname, isInside, join, normalize, stem, validName, TRASH, HOME, APPDATA } from '../lib/path';
import { mimeOf, isTextMime } from '../lib/mime';
import { mergeData } from '../lib/merge';

export interface FsVersion {
  blob: string;
  size: number;
  /** When this content was originally written. */
  modified: number;
  /** When it was superseded by newer content. */
  at: number;
}

export interface FsNode {
  path: string;
  name: string;
  kind: 'file' | 'dir';
  mime?: string;
  size: number;
  created: number;
  modified: number;
  blob?: string;
  trashedFrom?: string;
  trashedAt?: number;
  starred?: boolean;
  /** Earlier contents, newest first. Only kept for files inside the home folder. */
  versions?: FsVersion[];
}

interface VfsState {
  nodes: Record<string, FsNode>;
  ready: boolean;
  backend: Backend | null;
  rev: number;
  /** Set when the last index save failed (e.g. storage quota exceeded); cleared on success. */
  saveError: string | null;
  /** Wall-clock time of the last durable index commit. */
  lastSaved: number;
}

export const useVfs = create<VfsState>(() => ({ nodes: {}, ready: false, backend: null, rev: 0, saveError: null, lastSaved: 0 }));

/* ---------- Version history policy ---------- */
/** Edits closer together than this are one "burst" and produce a single snapshot. */
export const VERSION_INTERVAL = 5 * 60_000;
export const MAX_VERSIONS = 20;
const MAX_VERSION_FILE = 2 * 1024 * 1024;
const MAX_VERSION_BYTES = 16 * 1024 * 1024;

/* ---------- Decrypted blob cache (RAM only, dropped on lock) ---------- */
const cache = new Map<string, Uint8Array>();
let cacheBytes = 0;
const CACHE_LIMIT = 64 * 1024 * 1024;

function cachePut(id: string, data: Uint8Array) {
  if (data.byteLength > CACHE_LIMIT / 4) return;
  const prev = cache.get(id);
  if (prev) cacheBytes -= prev.byteLength;
  cache.set(id, data);
  cacheBytes += data.byteLength;
  while (cacheBytes > CACHE_LIMIT && cache.size) {
    const first = cache.keys().next().value as string;
    cacheBytes -= cache.get(first)!.byteLength;
    cache.delete(first);
  }
}
function cacheDrop(id: string) {
  const prev = cache.get(id);
  if (prev) { cacheBytes -= prev.byteLength; cache.delete(id); }
}

/* ---------- Persistence ---------- */
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let saveLoop: Promise<void> | null = null;
let dirty = false;
/** Blob ids unreferenced by the in-memory index, awaiting a durable index commit before deletion. */
const doomed = new Set<string>();
/** Blob ids written to storage but not yet linked into the index (protects them from GC). */
const inflight = new Set<string>();
/** While a transaction runs, nothing is committed: the index on disk stays exactly as it was. */
let suspended = false;

const get = () => useVfs.getState();

function setNodes(nodes: Record<string, FsNode>) {
  useVfs.setState((s) => ({ nodes, rev: s.rev + 1 }));
  scheduleSave();
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; void persist(); }, 250);
}

function discard(...ids: (string | undefined)[]) {
  for (const id of ids) if (id) { doomed.add(id); cacheDrop(id); }
}

/**
 * Durably write the current index, then delete blobs it made unreachable. Serialized: if a save
 * is already running, the loop simply runs once more with the newest state when it finishes.
 */
function persist(): Promise<void> {
  dirty = true;
  if (suspended) return Promise.resolve();
  if (saveLoop) return saveLoop;
  saveLoop = (async () => {
    try {
      while (dirty) {
        dirty = false;
        const { backend, nodes } = get();
        if (!backend) break;
        // Snapshot synchronously with `nodes`: every id in `doomed` is unreferenced by this state.
        const reclaim = [...doomed];
        await backend.saveIndex({ v: 2, nodes: nodes as unknown as Record<string, unknown> });
        if (get().backend !== backend) break;
        useVfs.setState({ saveError: null, lastSaved: Date.now() });
        if (reclaim.length) {
          reclaim.forEach((id) => doomed.delete(id));
          await backend.delBlobs(reclaim).catch((e) => {
            reclaim.forEach((id) => doomed.add(id));
            console.warn('[vfs] blob reclaim deferred', e);
          });
        }
      }
    } catch (e) {
      console.error('[vfs] save failed', e);
      const name = (e as DOMException)?.name;
      useVfs.setState({ saveError: name === 'QuotaExceededError' ? 'Storage is full' : (e as Error)?.message || 'Save failed' });
      dirty = true;
      // Retry with backoff so a transient failure doesn't silently lose the index.
      if (get().backend) setTimeout(() => { if (dirty && !saveLoop) void persist(); }, 3000);
    } finally {
      saveLoop = null;
    }
  })();
  return saveLoop;
}

function now() { return Date.now(); }

function dirNode(path: string, t = now()): FsNode {
  return { path, name: basename(path), kind: 'dir', size: 0, created: t, modified: t };
}

export class FsError extends Error {}
/** The index references content that is no longer in storage. Never treat this as an empty file. */
export class FsMissingError extends FsError {}

/** Folders the system depends on: they can't be moved, renamed or deleted. */
const ROOTS = ['/', HOME, TRASH, '/System', APPDATA, '/Applications'];
export const isProtected = (path: string) => ROOTS.includes(normalize(path));

function ensureParents(nodes: Record<string, FsNode>, path: string) {
  const parts = normalize(path).split('/').filter(Boolean);
  let cur = '';
  for (let i = 0; i < parts.length - 1; i++) {
    cur += '/' + parts[i];
    const n = nodes[cur];
    if (!n) nodes[cur] = dirNode(cur);
    else if (n.kind !== 'dir') throw new FsError(`${cur} is not a directory`);
  }
}

function descendants(nodes: Record<string, FsNode>, path: string) {
  return Object.keys(nodes).filter((p) => isInside(p, path));
}

function blobsOf(n: FsNode | undefined): string[] {
  if (!n) return [];
  const out = n.blob ? [n.blob] : [];
  n.versions?.forEach((v) => out.push(v.blob));
  return out;
}

function versioned(path: string) {
  return isInside(path, HOME) && !isInside(path, TRASH);
}

/**
 * Decide what happens to a file's previous blob when it is overwritten at time `t`:
 * keep it as a snapshot (start of a new editing burst) or discard it.
 */
function supersede(prev: FsNode, t: number): FsVersion[] | undefined {
  const versions = prev.versions ?? [];
  if (!prev.blob) return prev.versions;
  const keep = versioned(prev.path) && prev.size > 0 && prev.size <= MAX_VERSION_FILE
    && (!versions.length || t - versions[0].at >= VERSION_INTERVAL);
  if (!keep) { discard(prev.blob); return prev.versions; }
  const next = [{ blob: prev.blob, size: prev.size, modified: prev.modified, at: t }, ...versions];
  let total = 0;
  const kept: FsVersion[] = [];
  for (const v of next) {
    total += v.size;
    if (kept.length < MAX_VERSIONS && total <= MAX_VERSION_BYTES) kept.push(v);
    else discard(v.blob);
  }
  return kept;
}

const isReferenced = (blob: string) => Object.values(get().nodes).some((n) => n.blob === blob || n.versions?.some((v) => v.blob === blob));

export interface FsckReport {
  files: number;
  blobs: number;
  bytes: number;
  ok: number;
  corrupt: string[];
  missing: string[];
  orphans: number;
  reclaimed: number;
  ms: number;
}

export interface BlobInspection {
  id: string;
  storageKey: string;
  aad: string;
  ciphertextBytes: number;
  plaintextBytes: number;
  overhead: number;
  iv: string;
  tag: string;
  head: string;
}

async function sameContent(path: string, bytes: Uint8Array) {
  if (vfs.stat(path)?.size !== bytes.byteLength) return false;
  const cur = await vfs.readBytes(path).catch(() => null);
  return !!cur && cur.byteLength === bytes.byteLength && cur.every((b, i) => b === bytes[i]);
}

/** Window layout and running timers describe *this* session; a backup's copy is meaningless here. */
const EPHEMERAL = ['session.json', 'timers.json'];

/** Merge a backup's passwords, tasks, events… into the current ones instead of shelving a copy. */
async function mergeAppDataFile(path: string, bytes: Uint8Array | null) {
  if (!bytes || EPHEMERAL.includes(basename(path))) return;
  let incoming: unknown;
  try { incoming = JSON.parse(fromUtf8(bytes)); } catch { return; }
  let current: unknown;
  try { current = JSON.parse(await vfs.readText(path)); } catch { await vfs.writeBytes(path, bytes, 'application/json'); return; }
  await vfs.writeJSON(path, mergeData(current, incoming));
}

export const vfs = {
  async mount(backend: Backend, seed?: () => Promise<void>) {
    cache.clear();
    cacheBytes = 0;
    doomed.clear();
    inflight.clear();
    const idx = await backend.loadIndex();
    useVfs.setState({ backend, nodes: (idx?.nodes as Record<string, FsNode>) ?? {}, ready: false, saveError: null });
    const nodes = { ...get().nodes };
    for (const p of ROOTS) if (!nodes[p]) nodes[p] = dirNode(p);
    useVfs.setState({ nodes });
    if (!idx && seed) await seed();
    await persist();
    useVfs.setState({ ready: true });
    // Reclaim blobs orphaned by an interrupted session, off the critical path.
    if (idx) setTimeout(() => { void vfs.collectGarbage().catch((e) => console.warn('[vfs] gc', e)); }, 1500);
  },

  async unmount() {
    await vfs.flush();
    vfs.detach();
  },

  /**
   * Drop the backend *without* writing anything. Used when another tab has taken over the
   * vault: our in-memory state is stale and must never be persisted over theirs.
   */
  detach() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    dirty = false;
    suspended = false;
    cache.clear();
    cacheBytes = 0;
    doomed.clear();
    inflight.clear();
    useVfs.setState({ nodes: {}, ready: false, backend: null, saveError: null });
  },

  /**
   * Write any outstanding changes now. Resolves to `true` once everything is durable, or `false`
   * if storage refused the write (see `saveError`), so callers can warn before discarding state.
   */
  async flush(): Promise<boolean> {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      dirty = true;
    }
    while (saveLoop) await saveLoop;
    // Covers both fresh changes and ones left over from a failed save.
    if (dirty && get().backend) await persist();
    return !dirty;
  },

  /** True while there are index changes not yet durably written. */
  pending: () => !!saveTimer || !!saveLoop || dirty,

  /**
   * Run a bulk change atomically. Nothing reaches the on-disk index until `fn` succeeds, so an
   * error, a full disk or a closed tab half-way through leaves the vault exactly as it was.
   */
  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (suspended) throw new FsError('Another restore is already running');
    if (!(await vfs.flush())) throw new FsError(get().saveError ?? 'Storage is not accepting changes');
    const { backend, nodes: before } = get();
    if (!backend) throw new FsError('File system is locked');
    suspended = true;
    try {
      const result = await fn();
      if (get().backend !== backend) throw new FsError('The session was locked before the change finished');
      suspended = false;
      if (!(await vfs.flush())) throw new FsError(get().saveError ?? 'The change could not be saved');
      return result;
    } catch (e) {
      suspended = false;
      if (get().backend === backend) {
        const old = new Set(Object.values(before).flatMap(blobsOf));
        // Drop content written by the failed transaction, and un-condemn everything it replaced.
        for (const n of Object.values(get().nodes)) discard(...blobsOf(n).filter((b) => !old.has(b)));
        old.forEach((b) => doomed.delete(b));
        setNodes(before);
      }
      throw e;
    } finally {
      suspended = false;
    }
  },

  stat: (path: string): FsNode | undefined => get().nodes[normalize(path)],
  exists: (path: string) => !!get().nodes[normalize(path)],
  isDir: (path: string) => get().nodes[normalize(path)]?.kind === 'dir',

  list(path: string, nodes = get().nodes): FsNode[] {
    const dir = normalize(path);
    const prefix = dir === '/' ? '/' : dir + '/';
    const out: FsNode[] = [];
    for (const p in nodes) {
      if (p !== dir && p.startsWith(prefix) && !p.slice(prefix.length).includes('/')) out.push(nodes[p]);
    }
    return out.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.kind === 'dir' ? -1 : 1));
  },

  walk(path: string, nodes = get().nodes): FsNode[] {
    const dir = normalize(path);
    return Object.values(nodes).filter((n) => isInside(n.path, dir));
  },

  async readBytes(path: string): Promise<Uint8Array> {
    const node = vfs.stat(path);
    if (!node) throw new FsError(`No such file: ${path}`);
    if (node.kind === 'dir') throw new FsError(`${path} is a directory`);
    if (!node.blob) return new Uint8Array();
    const hit = cache.get(node.blob);
    if (hit) return hit;
    const backend = get().backend;
    if (!backend) throw new FsError('File system is locked');
    const data = await backend.getBlob(node.blob);
    // Returning "empty" here would let an editor autosave nothing over a file that can still be
    // recovered from version history or a backup.
    if (!data) throw new FsMissingError(`The contents of “${node.name}” are missing from storage`);
    cachePut(node.blob, data);
    return data;
  },

  async readText(path: string): Promise<string> {
    return fromUtf8(await vfs.readBytes(path));
  },

  async readJSON<T>(path: string, fallback: T): Promise<T> {
    try {
      if (!vfs.exists(path)) return fallback;
      return JSON.parse(await vfs.readText(path)) as T;
    } catch {
      return fallback;
    }
  },

  async readBlob(path: string): Promise<Blob> {
    const node = vfs.stat(path);
    const bytes = await vfs.readBytes(path);
    return new Blob([bytes as BlobPart], { type: node?.mime || mimeOf(path) });
  },

  async objectUrl(path: string): Promise<string> {
    return URL.createObjectURL(await vfs.readBlob(path));
  },

  async writeBytes(path: string, data: Uint8Array, mime?: string): Promise<FsNode> {
    const p = normalize(path);
    const backend = get().backend;
    if (!backend) throw new FsError('File system is locked');
    if (get().nodes[p]?.kind === 'dir') throw new FsError(`${p} is a directory`);
    // Copy-on-write: new content always goes to a fresh blob; the old one is retired only after
    // the index stops referencing it durably.
    const id = randomId(20);
    inflight.add(id);
    try {
      await backend.putBlob(id, data);
    } catch (e) {
      inflight.delete(id);
      throw e;
    }
    inflight.delete(id);
    if (get().backend !== backend) throw new FsError('File system was locked during the write');
    // Commit against the *current* state — other writes may have landed while we awaited.
    const nodes = { ...get().nodes };
    const existing = nodes[p];
    if (existing?.kind === 'dir') { discard(id); scheduleSave(); throw new FsError(`${p} is a directory`); }
    ensureParents(nodes, p);
    cachePut(id, data);
    const t = now();
    const node: FsNode = {
      ...(existing ?? {}),
      path: p, name: basename(p), kind: 'file', mime: mime || existing?.mime || mimeOf(p),
      size: data.byteLength, blob: id, created: existing?.created ?? t, modified: t,
      versions: existing ? supersede(existing, t) : undefined,
    };
    if (!node.versions?.length) delete node.versions;
    nodes[p] = node;
    const parent = nodes[dirname(p)];
    if (parent) nodes[dirname(p)] = { ...parent, modified: t };
    setNodes(nodes);
    return node;
  },

  writeText(path: string, text: string, mime?: string) {
    return vfs.writeBytes(path, utf8(text), mime);
  },

  writeJSON(path: string, value: unknown) {
    return vfs.writeText(path, JSON.stringify(value), 'application/json');
  },

  async mkdir(path: string) {
    const p = normalize(path);
    const nodes = { ...get().nodes };
    if (nodes[p]) {
      if (nodes[p].kind !== 'dir') throw new FsError(`${p} exists and is a file`);
      return nodes[p];
    }
    ensureParents(nodes, p);
    nodes[p] = dirNode(p);
    setNodes(nodes);
    return nodes[p];
  },

  /** Returns a non-colliding path inside `dir` for `name` ("file (2).txt"). */
  uniquePath(dir: string, name: string, nodes = get().nodes) {
    let candidate = join(dir, name);
    if (!nodes[candidate]) return candidate;
    const ext = extname(name);
    const base = stem(name);
    for (let i = 2; i < 10_000; i++) {
      candidate = join(dir, ext ? `${base} (${i}).${ext}` : `${base} (${i})`);
      if (!nodes[candidate]) return candidate;
    }
    return join(dir, `${base}-${randomId(4)}${ext ? '.' + ext : ''}`);
  },

  async move(src: string, dest: string, opts: { overwrite?: boolean } = {}) {
    const from = normalize(src);
    const to = normalize(dest);
    if (from === to) return to;
    if (from === '/' || isInside(to, from)) throw new FsError('Cannot move a folder into itself');
    if (isProtected(from)) throw new FsError(`“${basename(from)}” is a system folder and can't be moved`);
    if (isProtected(to)) throw new FsError(`“${basename(to)}” is a system folder and can't be replaced`);
    const nodes = { ...get().nodes };
    if (!nodes[from]) throw new FsError(`No such file: ${from}`);
    if (nodes[to]) {
      if (!opts.overwrite) throw new FsError(`${basename(to)} already exists`);
      if (isInside(from, to)) throw new FsError(`Can't replace “${basename(to)}” with something inside it`);
      for (const q of [to, ...descendants(nodes, to)]) { discard(...blobsOf(nodes[q])); delete nodes[q]; }
    }
    ensureParents(nodes, to);
    const leavingTrash = isInside(from, TRASH) && !isInside(to, TRASH);
    for (const p of [from, ...descendants(nodes, from)]) {
      const n = { ...nodes[p] };
      delete nodes[p];
      if (leavingTrash) { delete n.trashedFrom; delete n.trashedAt; }
      const np = to + p.slice(from.length);
      // Moving or renaming doesn't change content, so the content's timestamp is kept.
      nodes[np] = { ...n, path: np, name: basename(np) };
    }
    setNodes(nodes);
    return to;
  },

  async rename(path: string, name: string) {
    const clean = name.trim();
    const problem = validName(clean);
    if (problem) throw new FsError(problem);
    return vfs.move(path, join(dirname(path), clean));
  },

  async copy(src: string, dest: string) {
    const from = normalize(src);
    const to = normalize(dest);
    const node = vfs.stat(from);
    if (!node) throw new FsError(`No such file: ${from}`);
    if (from === to) throw new FsError('Source and destination are the same');
    if (node.kind === 'dir') {
      if (isInside(to, from)) throw new FsError('Cannot copy a folder into itself');
      await vfs.mkdir(to);
      for (const child of vfs.list(from)) await vfs.copy(child.path, join(to, child.name));
      return to;
    }
    const bytes = await vfs.readBytes(from);
    await vfs.writeBytes(to, bytes.slice(), node.mime);
    return to;
  },

  /** Move items to the Trash. Returns their new paths (for undo). */
  async trash(paths: string[]): Promise<string[]> {
    const moved: string[] = [];
    for (const raw of paths) {
      const p = normalize(raw);
      const node = vfs.stat(p);
      if (!node || isProtected(p)) continue;
      if (isInside(p, TRASH)) { await vfs.deletePermanent([p]); continue; }
      const dest = vfs.uniquePath(TRASH, node.name);
      await vfs.move(p, dest);
      const nodes = { ...get().nodes };
      nodes[dest] = { ...nodes[dest], trashedFrom: p, trashedAt: now() };
      setNodes(nodes);
      moved.push(dest);
    }
    return moved;
  },

  async restore(trashPath: string) {
    const node = vfs.stat(trashPath);
    if (!node) return;
    const target = node.trashedFrom ?? join(HOME, node.name);
    const dest = vfs.exists(target) ? vfs.uniquePath(dirname(target), basename(target)) : target;
    await vfs.move(trashPath, dest);
    return dest;
  },

  async deletePermanent(paths: string[]) {
    const nodes = { ...get().nodes };
    for (const raw of paths) {
      const p = normalize(raw);
      if (!nodes[p]) continue;
      if (isProtected(p)) throw new FsError(`“${basename(p)}” is a system folder and can't be deleted`);
      for (const q of [p, ...descendants(nodes, p)]) {
        discard(...blobsOf(nodes[q]));
        delete nodes[q];
      }
    }
    // Blobs are reclaimed by the save loop once this index is durable.
    setNodes(nodes);
  },

  async emptyTrash() {
    await vfs.deletePermanent(vfs.list(TRASH).map((n) => n.path));
  },

  setStarred(path: string, starred: boolean) {
    const nodes = { ...get().nodes };
    if (!nodes[path]) return;
    nodes[path] = { ...nodes[path], starred };
    setNodes(nodes);
  },

  search(query: string, limit = 50): FsNode[] {
    const q = query.toLowerCase().trim();
    if (!q) return [];
    const out: FsNode[] = [];
    for (const n of Object.values(get().nodes)) {
      if (n.path.startsWith('/System') || isInside(n.path, TRASH)) continue;
      if (n.name.toLowerCase().includes(q)) out.push(n);
    }
    return out
      .sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)) || b.modified - a.modified)
      .slice(0, limit);
  },

  /** Full-text search over small text files (decrypts on demand). */
  async grep(query: string, root = HOME, limit = 30) {
    const q = query.toLowerCase();
    const results: { node: FsNode; line: string; lineNo: number }[] = [];
    for (const n of vfs.walk(root)) {
      if (n.kind !== 'file' || n.size > 512_000 || !isTextMime(n.mime)) continue;
      try {
        const lines = (await vfs.readText(n.path)).split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].toLowerCase().includes(q)) {
            results.push({ node: n, line: lines[i].trim().slice(0, 160), lineNo: i + 1 });
            break;
          }
        }
      } catch { /* skip */ }
      if (results.length >= limit) break;
    }
    return results;
  },

  usage() {
    let files = 0, dirs = 0, bytes = 0, versions = 0, versionBytes = 0;
    const byKind: Record<string, number> = {};
    for (const n of Object.values(get().nodes)) {
      if (n.kind === 'dir') { dirs++; continue; }
      files++;
      bytes += n.size;
      const k = (n.mime || 'other').split('/')[0];
      byKind[k] = (byKind[k] ?? 0) + n.size;
      for (const v of n.versions ?? []) { versions++; versionBytes += v.size; }
    }
    return { files, dirs, bytes, byKind, versions, versionBytes };
  },

  /* ---------- Version history ---------- */

  versions(path: string): FsVersion[] {
    return vfs.stat(path)?.versions ?? [];
  },

  async readVersion(path: string, blob: string): Promise<Uint8Array> {
    const v = vfs.versions(path).find((x) => x.blob === blob);
    if (!v) throw new FsError('That version no longer exists');
    const hit = cache.get(blob);
    if (hit) return hit;
    const backend = get().backend;
    if (!backend) throw new FsError('File system is locked');
    const data = await backend.getBlob(blob);
    if (!data) throw new FsError('Version data is missing');
    return data;
  },

  /**
   * Make an earlier version current. The content being replaced is snapshotted first, so a
   * restore can itself be undone from the same history.
   */
  async restoreVersion(path: string, blob: string) {
    const bytes = await vfs.readVersion(path, blob);
    const p = normalize(path);
    const nodes = { ...get().nodes };
    const n = nodes[p];
    if (!n) throw new FsError(`No such file: ${p}`);
    const t = now();
    const others = (n.versions ?? []).filter((v) => v.blob !== blob);
    const current: FsVersion[] = n.blob ? [{ blob: n.blob, size: n.size, modified: n.modified, at: t }] : [];
    // Re-point the file at the restored blob; no re-encryption is needed.
    nodes[p] = { ...n, blob, size: bytes.byteLength, modified: t, versions: [...current, ...others].slice(0, MAX_VERSIONS) };
    (n.versions ?? []).slice(MAX_VERSIONS - current.length).forEach((v) => { if (v.blob !== blob) discard(v.blob); });
    cachePut(blob, bytes);
    setNodes(nodes);
  },

  clearVersions(path: string) {
    const p = normalize(path);
    const nodes = { ...get().nodes };
    const n = nodes[p];
    if (!n?.versions?.length) return;
    discard(...n.versions.map((v) => v.blob));
    const { versions: _v, ...rest } = n;
    nodes[p] = rest;
    setNodes(nodes);
  },

  /* ---------- Integrity ---------- */

  /** Delete stored blobs that no index entry references (left behind by crashes). */
  async collectGarbage(): Promise<number> {
    const backend = get().backend;
    if (!backend) return 0;
    await vfs.flush();
    const stored = await backend.listBlobIds();
    if (get().backend !== backend) return 0;
    // Computed synchronously after the await, so writes that landed meanwhile are included.
    const live = new Set<string>([...inflight, ...doomed]);
    for (const n of Object.values(get().nodes)) blobsOf(n).forEach((b) => live.add(b));
    const orphans = stored.filter((id) => !live.has(id));
    if (orphans.length) await backend.delBlobs(orphans);
    return orphans.length;
  },

  /**
   * Full integrity scan: authenticate every blob the index references (GCM tag check), find
   * missing data, and reclaim orphans. Reads ciphertext directly; nothing is cached.
   */
  async fsck(onProgress?: (done: number, total: number) => void): Promise<FsckReport> {
    const backend = get().backend;
    if (!backend) throw new FsError('File system is locked');
    const t0 = performance.now();
    const refs: { path: string; blob: string; size: number }[] = [];
    let files = 0;
    for (const n of Object.values(get().nodes)) {
      if (n.kind !== 'file') continue;
      files++;
      if (n.blob) refs.push({ path: n.path, blob: n.blob, size: n.size });
      n.versions?.forEach((v) => refs.push({ path: `${n.path} (version)`, blob: v.blob, size: v.size }));
    }
    const report: FsckReport = { files, blobs: refs.length, bytes: 0, ok: 0, corrupt: [], missing: [], orphans: 0, reclaimed: 0, ms: 0 };
    for (let i = 0; i < refs.length; i++) {
      const r = refs[i];
      const status = await backend.verifyBlob(r.blob);
      if (get().backend !== backend) throw new FsError('The scan stopped because the session was locked');
      // The file may have been edited or deleted while we were scanning; that's not damage.
      if (status !== 'ok' && !isReferenced(r.blob)) { report.blobs--; continue; }
      if (status === 'ok') { report.ok++; report.bytes += r.size; }
      else if (status === 'missing') report.missing.push(r.path);
      else report.corrupt.push(r.path);
      if (onProgress && (i % 8 === 0 || i === refs.length - 1)) onProgress(i + 1, refs.length);
    }
    report.reclaimed = await vfs.collectGarbage();
    report.orphans = report.reclaimed;
    report.ms = performance.now() - t0;
    return report;
  },

  /** Show exactly how a file is stored: storage key, AAD, IV, GCM tag and ciphertext head. */
  async inspect(path: string): Promise<BlobInspection | null> {
    const n = vfs.stat(path);
    const backend = get().backend;
    if (!n?.blob || !backend) return null;
    const raw = await backend.rawBlob(n.blob);
    if (!raw) return null;
    const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    const encrypted = backend.kind === 'encrypted';
    return {
      id: n.blob,
      storageKey: `blob:${n.blob}`,
      aad: encrypted ? `blob:${n.blob}` : '— (guest session: RAM only, not encrypted)',
      ciphertextBytes: raw.byteLength,
      plaintextBytes: n.size,
      overhead: raw.byteLength - n.size,
      iv: encrypted ? hex(raw.subarray(0, 12)) : '',
      tag: encrypted ? hex(raw.subarray(raw.byteLength - 16)) : '',
      head: hex(raw.subarray(encrypted ? 12 : 0, Math.min(raw.byteLength - (encrypted ? 16 : 0), (encrypted ? 12 : 0) + 96))),
    };
  },

  /** Raw export of everything (used for encrypted backups). */
  async exportAll() {
    const nodes = get().nodes;
    const blobs: Record<string, Uint8Array> = {};
    for (const n of Object.values(nodes)) {
      if (n.kind === 'file' && n.blob) blobs[n.blob] = await vfs.readBytes(n.path);
    }
    return { nodes, blobs };
  },

  async importAll(data: { nodes: Record<string, FsNode>; blobs: Record<string, Uint8Array> }, mode: 'merge' | 'replace') {
    if (mode === 'replace') await vfs.clearForImport();
    const sorted = Object.values(data.nodes).sort((a, b) => a.path.length - b.path.length);
    for (const n of sorted) await vfs.importEntry(n, n.blob ? data.blobs[n.blob] ?? null : null, mode);
    vfs.ensureRoots();
  },

  /** Remove everything (used before a "replace" restore). Blobs are reclaimed after the next commit. */
  async clearForImport() {
    const nodes = get().nodes;
    for (const p in nodes) discard(...blobsOf(nodes[p]));
    setNodes(Object.fromEntries(ROOTS.map((p) => [p, dirNode(p)])));
  },

  /** Import one node from a backup, preserving its timestamps and flags. */
  async importEntry(n: FsNode, bytes: Uint8Array | null, mode: 'merge' | 'replace') {
    if (!n?.path || n.path === '/') return;
    const path = normalize(n.path);
    if (n.kind === 'dir') { if (!vfs.exists(path)) await vfs.mkdir(path); return; }
    let dest = path;
    if (mode === 'merge' && vfs.exists(path)) {
      if (isInside(path, APPDATA)) { await mergeAppDataFile(path, bytes); return; }
      if (!isInside(path, HOME) && !isInside(path, TRASH)) return; // already installed: keep it
      if (bytes && await sameContent(path, bytes)) return; // identical: nothing to restore
      dest = vfs.uniquePath(dirname(path), basename(path));
    }
    await vfs.writeBytes(dest, bytes ?? new Uint8Array(), n.mime);
    const nodes = { ...get().nodes };
    const cur = nodes[dest];
    if (!cur) return;
    nodes[dest] = {
      ...cur,
      created: typeof n.created === 'number' ? n.created : cur.created,
      modified: typeof n.modified === 'number' ? n.modified : cur.modified,
      ...(n.starred ? { starred: true } : {}),
      ...(n.trashedFrom ? { trashedFrom: n.trashedFrom, trashedAt: n.trashedAt } : {}),
    };
    setNodes(nodes);
  },

  ensureRoots() {
    const nodes = get().nodes;
    const missing = ROOTS.filter((p) => !nodes[p]);
    if (!missing.length) return;
    const next = { ...nodes };
    for (const p of missing) next[p] = dirNode(p);
    setNodes(next);
  },
};

export type Vfs = typeof vfs;
