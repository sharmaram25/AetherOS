import { afterEach, describe, expect, it } from 'vitest';
import { vfs, useVfs } from './vfs';
import { memoryBackend } from './vault';
import { writeBackup, readBackupInfo, restoreBackup, verifyBackup, type BackupSink } from './backup';
import { sealWithPassword, utf8 } from './crypto';

const H = '/home';

function memorySink() {
  const parts: Uint8Array[] = [];
  const sink: BackupSink = { async write(c) { parts.push(c.slice()); }, async close() {} };
  return { sink, blob: () => new Blob(parts as BlobPart[]) };
}

async function seededBackup(password = 'correct horse battery') {
  await vfs.mount(memoryBackend());
  await vfs.writeText(`${H}/Notes/a.md`, '# Alpha');
  await vfs.writeText(`${H}/empty.txt`, '');
  const big = new Uint8Array(2.5 * 1024 * 1024).map((_, i) => (i * 31) & 255); // spans 3 chunks
  await vfs.writeBytes(`${H}/Pictures/big.bin`, big);
  vfs.setStarred(`${H}/Notes/a.md`, true);
  const { sink, blob } = memorySink();
  const files = await writeBackup(password, sink);
  await vfs.unmount();
  return { files, file: blob(), big };
}

afterEach(async () => { if (useVfs.getState().backend) await vfs.unmount(); });

describe('backup v2', () => {
  it('round-trips files, empty files, multi-chunk files and metadata', async () => {
    const { file, big } = await seededBackup();
    const info = await readBackupInfo(file);
    expect(info.v).toBe(2);

    await vfs.mount(memoryBackend());
    await vfs.writeText(`${H}/existing.txt`, 'keep me');
    await restoreBackup(file, 'correct horse battery', 'replace');
    expect(await vfs.readText(`${H}/Notes/a.md`)).toBe('# Alpha');
    expect(await vfs.readText(`${H}/empty.txt`)).toBe('');
    expect(await vfs.readBytes(`${H}/Pictures/big.bin`)).toEqual(big);
    expect(vfs.stat(`${H}/Notes/a.md`)!.starred).toBe(true);
    expect(vfs.exists(`${H}/existing.txt`)).toBe(false); // replace mode
  });

  it('merge mode keeps current files and renames conflicts', async () => {
    const { file } = await seededBackup();
    await vfs.mount(memoryBackend());
    await vfs.writeText(`${H}/Notes/a.md`, 'local edit');
    await restoreBackup(file, 'correct horse battery', 'merge');
    expect(await vfs.readText(`${H}/Notes/a.md`)).toBe('local edit');
    expect(await vfs.readText(`${H}/Notes/a (2).md`)).toBe('# Alpha');
  });

  it('rejects a wrong password', async () => {
    const { file } = await seededBackup();
    await expect(verifyBackup(file, 'nope')).rejects.toThrow('Incorrect backup password');
  });

  it('detects truncation at any frame boundary — and never wipes data for it', async () => {
    const { file } = await seededBackup();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const truncated = new Blob([bytes.slice(0, bytes.length - 40)]);
    await expect(verifyBackup(truncated, 'correct horse battery')).rejects.toThrow(/truncated|incomplete|damaged/);

    await vfs.mount(memoryBackend());
    await vfs.writeText(`${H}/precious.txt`, 'do not lose');
    await expect(restoreBackup(truncated, 'correct horse battery', 'replace')).rejects.toThrow();
    expect(await vfs.readText(`${H}/precious.txt`)).toBe('do not lose');
  });

  it('detects a single flipped bit in the ciphertext', async () => {
    const { file } = await seededBackup();
    const bytes = new Uint8Array(await file.arrayBuffer());
    bytes[bytes.length - 200] ^= 0x01;
    await expect(verifyBackup(new Blob([bytes]), 'correct horse battery')).rejects.toThrow(/corrupted|incomplete/);
  });

  it('authenticates the header (editing the file count breaks decryption)', async () => {
    const { file } = await seededBackup();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const text = new TextDecoder().decode(bytes.subarray(0, 400));
    const at = text.indexOf('"files":3');
    expect(at).toBeGreaterThan(0);
    bytes[at + 8] = '9'.charCodeAt(0);
    await expect(verifyBackup(new Blob([bytes]), 'correct horse battery')).rejects.toThrow('Incorrect backup password');
  });

  it('still restores legacy v1 backups', async () => {
    const payload = { nodes: { [`${H}/old.txt`]: { path: `${H}/old.txt`, name: 'old.txt', kind: 'file', size: 3, created: 1, modified: 1, blob: 'b1' } }, blobs: { b1: btoa('old') } };
    const sealed = await sealWithPassword('pw-legacy', utf8(JSON.stringify(payload)));
    const file = new Blob([JSON.stringify({ format: 'aether-backup', created: 'x', files: 1, ...sealed })]);
    await vfs.mount(memoryBackend());
    await restoreBackup(file, 'pw-legacy', 'merge');
    expect(await vfs.readText(`${H}/old.txt`)).toBe('old');
  });
});
