/**
 * Portable, password-encrypted backups (.aether).
 *
 * Format v2 — a streaming container, so backups scale to vaults larger than RAM:
 *
 *   "AETHRBK2" | u32 headerLen | header JSON | frame* ...
 *   frame = u32 len | AES-256-GCM( type u8 | body )            (IV prepended, tag appended)
 *
 * - One PBKDF2-SHA256 derivation (600k) per backup; every frame gets a fresh random IV.
 * - Each frame's associated data binds it to SHA-256(header), its sequence number and whether it
 *   is the final frame. Reordered, dropped, duplicated or truncated frames fail authentication,
 *   and so does any edit to the header (salt, iteration count, file count…).
 * - Frame types: 1 = manifest (paths, metadata, settings), 2 = file content chunk, 3 = end.
 * - Restores in "replace" mode verify the entire file *before* touching existing data.
 *
 * Format v1 (single sealed JSON blob) is still restorable.
 */
import { vfs, useVfs, type FsNode } from './vfs';
import { deriveKey, encrypt, decrypt, randomBytes, sha256, toB64, fromB64, utf8, fromUtf8, openWithPassword, PBKDF2_ITERATIONS, type Sealed } from './crypto';
import { downloadBlob } from '../lib/download';
import { useSettings, sanitizeSettings, type Settings } from './settings';

const MAGIC = 'AETHRBK2';
const CHUNK = 1024 * 1024;
const T_MANIFEST = 1, T_DATA = 2, T_END = 3;

export interface BackupHeader {
  format: 'aether-backup';
  v: 2;
  created: string;
  files: number;
  bytes: number;
  kdf: 'PBKDF2-SHA256';
  iter: number;
  salt: string;
}

type Entry = Pick<FsNode, 'path' | 'kind' | 'mime' | 'size' | 'created' | 'modified' | 'starred' | 'trashedFrom' | 'trashedAt'>;
interface Manifest { entries: Entry[]; settings?: Partial<Settings> }

export interface BackupSink { write(chunk: Uint8Array): Promise<void>; close(): Promise<void>; abort?(): Promise<void> }
export type Progress = (done: number, total: number) => void;

const u32 = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; };
const readU32 = (b: Uint8Array, o = 0) => new DataView(b.buffer, b.byteOffset + o, 4).getUint32(0);
const aadFor = (hdrHash: string, seq: number, final: boolean) => utf8(`aether-backup/2|${hdrHash}|${seq}|${final ? 'end' : 'more'}`);

function frameBody(type: number, ...parts: Uint8Array[]) {
  const len = parts.reduce((a, p) => a + p.byteLength, 1);
  const out = new Uint8Array(len);
  out[0] = type;
  let o = 1;
  for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out;
}

/**
 * Stream an encrypted backup of the whole vault into `sink`. Returns the number of files written.
 * A file whose stored content is damaged is reported through `onSkip` rather than making it
 * impossible to back up everything else.
 */
export async function writeBackup(password: string, sink: BackupSink, onProgress?: Progress, onSkip?: (path: string) => void): Promise<number> {
  const nodes = Object.values(vfs.walk('/')).sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path));
  const entries: Entry[] = nodes.map(({ path, kind, mime, size, created, modified, starred, trashedFrom, trashedAt }) => ({ path, kind, mime, size, created, modified, starred, trashedFrom, trashedAt }));
  const files = entries.filter((e) => e.kind === 'file');
  const total = files.reduce((a, e) => a + e.size, 0);
  const salt = randomBytes(16);
  const header: BackupHeader = { format: 'aether-backup', v: 2, created: new Date().toISOString(), files: files.length, bytes: total, kdf: 'PBKDF2-SHA256', iter: PBKDF2_ITERATIONS, salt: toB64(salt) };
  const headerBytes = utf8(JSON.stringify(header));
  const hdrHash = await sha256(headerBytes);
  const key = await deriveKey(password, salt, header.iter);

  let seq = 0;
  const frame = async (body: Uint8Array, final = false) => {
    const ct = await encrypt(key, body, aadFor(hdrHash, seq++, final));
    await sink.write(u32(ct.byteLength));
    await sink.write(ct);
  };

  try {
    await sink.write(utf8(MAGIC));
    await sink.write(u32(headerBytes.byteLength));
    await sink.write(headerBytes);
    const { set: _s, reset: _r, ...prefs } = useSettings.getState();
    await frame(frameBody(T_MANIFEST, utf8(JSON.stringify({ entries, settings: prefs } satisfies Manifest))));
    let done = 0;
    let written = 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.kind !== 'file') continue;
      if (!vfs.exists(e.path)) continue; // deleted while the backup was running
      let bytes: Uint8Array;
      try {
        bytes = await vfs.readBytes(e.path);
      } catch (err) {
        if (!onSkip || !useVfs.getState().backend) throw err;
        onSkip(e.path);
        continue;
      }
      written++;
      // Always emit at least one chunk so empty files are represented explicitly.
      for (let off = 0; off < Math.max(1, bytes.byteLength); off += CHUNK) {
        const end = Math.min(bytes.byteLength, off + CHUNK);
        const last = end >= bytes.byteLength;
        await frame(frameBody(T_DATA, u32(i), new Uint8Array([last ? 1 : 0]), bytes.subarray(off, end)));
        done += end - off;
        onProgress?.(done, total);
      }
    }
    await frame(frameBody(T_END), true);
    await sink.close();
    return written;
  } catch (e) {
    await sink.abort?.().catch(() => {});
    throw e;
  }
}

/** Pick where to save: stream straight to disk when the browser allows it, else build a download. */
export async function openBackupSink(name: string): Promise<BackupSink | null> {
  const picker = (window as Window & { showSaveFilePicker?: (o: unknown) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker({ suggestedName: name, types: [{ description: 'AetherOS backup', accept: { 'application/x-aether-backup': ['.aether'] } }] });
      const w = await (handle as FileSystemFileHandle & { createWritable(): Promise<FileSystemWritableFileStream> }).createWritable();
      return { write: (c) => w.write(c as BufferSource), close: () => w.close(), abort: () => w.abort() };
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return null; // user cancelled
      // No user activation / unsupported: fall through to an in-memory download.
    }
  }
  const parts: Uint8Array[] = [];
  return {
    async write(c) { parts.push(c.slice()); },
    async close() { downloadBlob(new Blob(parts as BlobPart[], { type: 'application/x-aether-backup' }), name); },
  };
}

export function backupFileName() {
  return `aether-backup-${new Date().toISOString().slice(0, 10)}.aether`;
}

/* ---------- Reading ---------- */

export type BackupInfo = (BackupHeader & { headerEnd: number; hdrHash: string }) | (Sealed & { format: 'aether-backup'; v: 1; created?: string; files?: number });

export async function readBackupInfo(file: Blob): Promise<BackupInfo> {
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (fromUtf8(head.subarray(0, 8)) === MAGIC) {
    const len = readU32(head, 8);
    if (len > 1_000_000) throw new Error('Backup header is damaged');
    const headerBytes = new Uint8Array(await file.slice(12, 12 + len).arrayBuffer());
    let header: BackupHeader;
    try { header = JSON.parse(fromUtf8(headerBytes)); } catch { throw new Error('Backup header is damaged'); }
    if (header.format !== 'aether-backup' || header.v !== 2) throw new Error('Unsupported backup version');
    return { ...header, headerEnd: 12 + len, hdrHash: await sha256(headerBytes) };
  }
  let json: Sealed & { format?: string; created?: string; files?: number };
  try { json = JSON.parse(await file.text()); } catch { throw new Error('This is not an AetherOS backup file'); }
  if (json.format !== 'aether-backup') throw new Error('This is not an AetherOS backup file');
  return { ...json, format: 'aether-backup', v: 1 };
}

/** Yield decrypted frames in order; throws on any authentication or framing failure. */
async function* frames(file: Blob, info: BackupHeader & { headerEnd: number; hdrHash: string }, key: CryptoKey) {
  let off = info.headerEnd;
  let seq = 0;
  let ended = false;
  while (off < file.size) {
    if (ended) throw new Error('Backup contains data after its end marker');
    const lenBytes = new Uint8Array(await file.slice(off, off + 4).arrayBuffer());
    if (lenBytes.byteLength < 4) throw new Error('Backup is truncated');
    const len = readU32(lenBytes);
    if (len < 29 || off + 4 + len > file.size) throw new Error('Backup is truncated or damaged');
    const ct = new Uint8Array(await file.slice(off + 4, off + 4 + len).arrayBuffer());
    off += 4 + len;
    // Try the final-frame AAD only if this frame physically ends the file.
    const isLast = off === file.size;
    let body: Uint8Array;
    try {
      body = await decrypt(key, ct, aadFor(info.hdrHash, seq, isLast));
    } catch {
      if (seq === 0) throw new Error('Incorrect backup password');
      throw new Error(isLast ? 'Backup is incomplete — it was cut off before the end' : 'Backup file is corrupted or was modified');
    }
    if (isLast) {
      if (body[0] !== T_END) throw new Error('Backup is incomplete — it was cut off before the end');
      ended = true;
    }
    seq++;
    yield body;
  }
  if (!ended) throw new Error('Backup is incomplete — it was cut off before the end');
}

/** Decrypt and check every frame without changing anything. */
export async function verifyBackup(file: Blob, password: string, onProgress?: Progress) {
  const info = await readBackupInfo(file);
  if (info.v === 1) { await openWithPassword(password, info).catch(() => { throw new Error('Incorrect backup password'); }); return info; }
  const key = await deriveKey(password, fromB64(info.salt), info.iter);
  let seen = 0;
  for await (const body of frames(file, info, key)) {
    if (body[0] === T_DATA) { seen += body.byteLength - 6; onProgress?.(seen, info.bytes); }
  }
  return info;
}

export async function restoreBackup(file: Blob, password: string, mode: 'merge' | 'replace', restoreSettings = false, onProgress?: Progress) {
  const info = await readBackupInfo(file);
  if (info.v === 1) return restoreV1(info, password, mode, restoreSettings);

  const key = await deriveKey(password, fromB64(info.salt), info.iter);
  // Authenticate everything first: never touch the current vault for a backup we can't fully read.
  for await (const _ of frames(file, info, key)) { /* throws on the first bad frame */ }

  let manifest: Manifest | null = null;
  let pending: { index: number; parts: Uint8Array[] } | null = null;
  let done = 0;
  // Atomic: if storage fills up or the tab closes half-way, the current vault is untouched.
  await vfs.transaction(async () => {
    if (mode === 'replace') await vfs.clearForImport();
    for await (const body of frames(file, info, key)) {
      const type = body[0];
      if (type === T_MANIFEST) {
        manifest = JSON.parse(fromUtf8(body.subarray(1)));
        for (const e of manifest!.entries) if (e.kind === 'dir') await vfs.importEntry(e as FsNode, null, mode);
      } else if (type === T_DATA) {
        if (!manifest) throw new Error('Backup is damaged (content before manifest)');
        const index = readU32(body, 1);
        const last = body[5] === 1;
        const chunk = body.slice(6);
        if (!pending || pending.index !== index) pending = { index, parts: [] };
        pending.parts.push(chunk);
        done += chunk.byteLength;
        if (last) {
          const entry = manifest.entries[index];
          if (!entry || entry.kind !== 'file') throw new Error('Backup is damaged (bad file reference)');
          const size = pending.parts.reduce((a, p) => a + p.byteLength, 0);
          const bytes = pending.parts.length === 1 ? pending.parts[0] : new Uint8Array(size);
          if (pending.parts.length > 1) { let o = 0; for (const p of pending.parts) { bytes.set(p, o); o += p.byteLength; } }
          await vfs.importEntry(entry as FsNode, bytes, mode);
          pending = null;
        }
        onProgress?.(done, info.bytes);
      }
    }
    vfs.ensureRoots();
  });
  const restored = manifest as Manifest | null; // assigned inside the transaction
  if (restoreSettings && restored?.settings) useSettings.getState().set(sanitizeSettings(restored.settings));
  return info.files;
}

/* ---------- Legacy v1 ---------- */
interface PayloadV1 { nodes: Record<string, FsNode>; blobs: Record<string, string>; settings?: Partial<Settings> }

async function restoreV1(info: Sealed, password: string, mode: 'merge' | 'replace', restoreSettings: boolean) {
  let bytes: Uint8Array;
  try { bytes = await openWithPassword(password, info); } catch { throw new Error('Incorrect backup password'); }
  const payload = JSON.parse(fromUtf8(bytes)) as PayloadV1;
  const blobs: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(payload.blobs)) blobs[k] = fromB64(v);
  await vfs.transaction(() => vfs.importAll({ nodes: payload.nodes, blobs }, mode));
  if (restoreSettings && payload.settings) useSettings.getState().set(sanitizeSettings(payload.settings));
  return Object.values(payload.nodes).filter((n) => n.kind === 'file').length;
}
