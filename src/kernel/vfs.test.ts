import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { vfs, useVfs, VERSION_INTERVAL, MAX_VERSIONS } from './vfs';
import { memoryBackend, encryptedBackend, type Backend, type StoredIndex } from './vault';
import { db } from './db';
import { importAesKey, randomBytes } from './crypto';

const H = '/home';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wraps a backend to record every durable index write and to inject latency. */
function instrumented(inner: Backend, opts: { saveDelay?: () => number; putDelay?: () => number } = {}) {
  const saved: StoredIndex[] = [];
  const b: Backend = {
    ...inner,
    async saveIndex(i) {
      const snapshot = structuredClone(i);
      await sleep(opts.saveDelay?.() ?? 0);
      await inner.saveIndex(snapshot);
      saved.push(snapshot);
    },
    async putBlob(id, d) {
      await sleep(opts.putDelay?.() ?? 0);
      return inner.putBlob(id, d);
    },
  };
  return { backend: b, saved };
}

async function freshEncrypted() {
  await db.clear();
  return encryptedBackend(await importAesKey(randomBytes(32)));
}

afterEach(async () => {
  vi.restoreAllMocks();
  if (useVfs.getState().backend) await vfs.unmount();
});

describe('vfs concurrency', () => {
  it('never loses concurrent writes (index commits use fresh state)', async () => {
    const { backend } = instrumented(memoryBackend(), { putDelay: () => Math.random() * 15 });
    await vfs.mount(backend);
    await Promise.all(Array.from({ length: 30 }, (_, i) => vfs.writeText(`${H}/f${i}.txt`, `content ${i}`)));
    for (let i = 0; i < 30; i++) expect(await vfs.readText(`${H}/f${i}.txt`)).toBe(`content ${i}`);
  });

  it('keeps mkdir/move done while a write is in flight', async () => {
    const { backend } = instrumented(memoryBackend(), { putDelay: () => 30 });
    await vfs.mount(backend);
    const w = vfs.writeText(`${H}/slow.txt`, 'slow');
    await vfs.mkdir(`${H}/made-meanwhile`);
    await w;
    expect(vfs.isDir(`${H}/made-meanwhile`)).toBe(true);
    expect(vfs.exists(`${H}/slow.txt`)).toBe(true);
  });

  it('serializes index saves so the newest state is what lands on disk', async () => {
    const { backend, saved } = instrumented(memoryBackend(), { saveDelay: () => 5 + Math.random() * 25 });
    await vfs.mount(backend);
    for (let i = 0; i < 12; i++) {
      await vfs.writeText(`${H}/n${i}.txt`, String(i));
      await sleep(260 + Math.random() * 20); // let debounced saves overlap with slow commits
    }
    await vfs.flush();
    const last = saved[saved.length - 1];
    for (let i = 0; i < 12; i++) expect(last.nodes[`${H}/n${i}.txt`]).toBeTruthy();
    expect(JSON.stringify(await backend.loadIndex())).toBe(JSON.stringify(last));
  });
});

describe('vfs crash consistency (copy-on-write)', () => {
  it('every durably saved index only references blobs that exist', async () => {
    const inner = memoryBackend();
    const deleted = new Set<string>();
    const { backend, saved } = instrumented({ ...inner, async delBlobs(ids) { ids.forEach((i) => deleted.add(i)); return inner.delBlobs(ids); } });
    await vfs.mount(backend);
    await vfs.writeText(`${H}/a.txt`, 'v1');
    await vfs.flush();
    for (let i = 2; i <= 6; i++) { await vfs.writeText(`${H}/a.txt`, `v${i}`); await vfs.flush(); }
    await vfs.deletePermanent([`${H}/a.txt`]);
    await vfs.flush();
    // Replay: at every durable index, the blob it points to must not have been deleted *yet*.
    const stored = new Set(await inner.listBlobIds());
    for (const idx of saved.slice(0, -1)) {
      const node = idx.nodes[`${H}/a.txt`] as { blob?: string } | undefined;
      if (node?.blob && !deleted.has(node.blob)) expect(stored.has(node.blob)).toBe(true);
    }
    expect(vfs.exists(`${H}/a.txt`)).toBe(false);
  });

  it('writes to a new blob id and reclaims the old one only after commit', async () => {
    const inner = memoryBackend();
    let indexCommitted = false;
    const { backend } = instrumented({
      ...inner,
      async saveIndex(i) { await inner.saveIndex(i); indexCommitted = true; },
      async delBlobs(ids) { expect(indexCommitted).toBe(true); return inner.delBlobs(ids); },
    });
    await vfs.mount(backend);
    // Outside the home folder: no version history, so the old blob is reclaimed.
    const a = await vfs.writeText('/System/state.json', '1');
    await vfs.flush();
    indexCommitted = false;
    const b = await vfs.writeText('/System/state.json', '2');
    expect(b.blob).not.toBe(a.blob);
    expect(await inner.getBlob(a.blob!)).not.toBeNull(); // still there until the index commits
    await vfs.flush();
    expect(await inner.getBlob(a.blob!)).toBeNull();
  });

  it('collects orphaned blobs left behind by an interrupted session', async () => {
    const inner = memoryBackend();
    await vfs.mount(inner);
    await vfs.writeText(`${H}/keep.txt`, 'keep');
    await inner.putBlob('orphan-from-crash', new Uint8Array([1, 2, 3]));
    const n = await vfs.collectGarbage();
    expect(n).toBe(1);
    expect(await inner.getBlob('orphan-from-crash')).toBeNull();
    expect(await vfs.readText(`${H}/keep.txt`)).toBe('keep');
  });
});

describe('vfs version history', () => {
  beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue(1_000_000); });
  const at = (t: number) => vi.spyOn(Date, 'now').mockReturnValue(t);

  it('snapshots once per editing burst and restores losslessly', async () => {
    await vfs.mount(memoryBackend());
    const p = `${H}/Notes/plan.md`;
    await vfs.writeText(p, 'draft 1');
    at(1_000_000 + 1000); await vfs.writeText(p, 'draft 2'); // new burst → snapshot "draft 1"
    at(1_000_000 + 2000); await vfs.writeText(p, 'draft 3'); // same burst → no snapshot
    expect(vfs.versions(p).length).toBe(1);
    at(1_000_000 + 2000 + VERSION_INTERVAL); await vfs.writeText(p, 'draft 4');
    const versions = vfs.versions(p);
    expect(versions.length).toBe(2);
    expect(new TextDecoder().decode(await vfs.readVersion(p, versions[1].blob))).toBe('draft 1');

    await vfs.restoreVersion(p, versions[1].blob);
    expect(await vfs.readText(p)).toBe('draft 1');
    // The content we replaced is itself recoverable.
    const after = vfs.versions(p);
    expect(new TextDecoder().decode(await vfs.readVersion(p, after[0].blob))).toBe('draft 4');
  });

  it('caps history and never versions system files', async () => {
    await vfs.mount(memoryBackend());
    const p = `${H}/log.txt`;
    for (let i = 0; i < MAX_VERSIONS + 8; i++) { at(1_000_000 + i * VERSION_INTERVAL); await vfs.writeText(p, `v${i}`); }
    expect(vfs.versions(p).length).toBe(MAX_VERSIONS);
    for (let i = 0; i < 5; i++) { at(9_000_000 + i * VERSION_INTERVAL); await vfs.writeText('/System/AppData/x.json', `${i}`); }
    expect(vfs.versions('/System/AppData/x.json').length).toBe(0);
  });

  it('deleting a file reclaims its version blobs too', async () => {
    const inner = memoryBackend();
    await vfs.mount(inner);
    const p = `${H}/doc.txt`;
    await vfs.writeText(p, 'a');
    at(1_000_000 + VERSION_INTERVAL); await vfs.writeText(p, 'b');
    expect(vfs.versions(p).length).toBe(1);
    await vfs.deletePermanent([p]);
    await vfs.flush();
    expect((await inner.listBlobIds()).length).toBe(0);
  });
});

describe('encrypted backend', () => {
  it('stores only ciphertext and authenticates every blob', async () => {
    const backend = await freshEncrypted();
    await vfs.mount(backend);
    await vfs.writeText(`${H}/secret.txt`, 'the launch code is 0000');
    await vfs.flush();
    const id = vfs.stat(`${H}/secret.txt`)!.blob!;
    const raw = (await db.get<Uint8Array>(`blob:${id}`))!;
    expect(new TextDecoder().decode(raw)).not.toContain('launch code');
    expect(raw.byteLength).toBe('the launch code is 0000'.length + 12 + 16); // IV + GCM tag

    const report = await vfs.fsck();
    expect(report.corrupt).toEqual([]);
    expect(report.ok).toBe(report.blobs);

    // Flip one ciphertext bit: GCM must reject it.
    const tampered = raw.slice();
    tampered[20] ^= 1;
    await db.put(`blob:${id}`, tampered);
    const after = await vfs.fsck();
    expect(after.corrupt).toEqual([`${H}/secret.txt`]);
  });

  it('binds each blob to its slot (records cannot be swapped)', async () => {
    const backend = await freshEncrypted();
    await vfs.mount(backend);
    await vfs.writeText(`${H}/a.txt`, 'A');
    await vfs.writeText(`${H}/b.txt`, 'B');
    await vfs.flush();
    const a = vfs.stat(`${H}/a.txt`)!.blob!, b = vfs.stat(`${H}/b.txt`)!.blob!;
    await db.put(`blob:${a}`, await db.get(`blob:${b}`));
    expect(await backend.verifyBlob(a)).toBe('corrupt');
  });

  it('inspect() exposes IV, tag and sizes without decrypting', async () => {
    await vfs.mount(await freshEncrypted());
    await vfs.writeText(`${H}/x.txt`, 'hello');
    const info = (await vfs.inspect(`${H}/x.txt`))!;
    expect(info.iv).toHaveLength(24);
    expect(info.tag).toHaveLength(32);
    expect(info.overhead).toBe(28);
  });

  it('detach() never writes stale state over another tab', async () => {
    const backend = await freshEncrypted();
    await vfs.mount(backend);
    await vfs.writeText(`${H}/mine.txt`, '1');
    await vfs.flush();
    const before = await db.get('fs:index');
    await vfs.writeText(`${H}/unsaved.txt`, '2'); // debounced, not yet committed
    vfs.detach();
    await sleep(400);
    expect(await db.get('fs:index')).toEqual(before);
  });
});
