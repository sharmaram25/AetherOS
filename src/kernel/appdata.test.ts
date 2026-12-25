import { afterEach, describe, expect, it } from 'vitest';
import { flushAppData, getAppData, loadAppData, resetAppDataCache, setAppData } from './appdata';
import { vfs, useVfs } from './vfs';
import { memoryBackend } from './vault';
import { APPDATA } from '../lib/path';

type D = { list: number[] };
const NONE: D = { list: [] };
const fresh = async () => { resetAppDataCache(); await vfs.mount(memoryBackend()); };
afterEach(async () => { if (useVfs.getState().backend) await vfs.unmount(); resetAppDataCache(); });

describe('app data', () => {
  it('a change made before loading never replaces what is stored', async () => {
    await fresh();
    await vfs.writeJSON(`${APPDATA}/x.json`, { list: [1, 2] });
    setAppData<D>('x', (d) => ({ list: [...d.list, 3] }), NONE);
    await loadAppData('x', NONE);
    await new Promise((r) => setTimeout(r));
    expect(getAppData('x', NONE).list).toEqual([1, 2, 3]);
    expect(await flushAppData()).toBe(true);
    expect(await vfs.readJSON(`${APPDATA}/x.json`, NONE)).toEqual({ list: [1, 2, 3] });
  });
  it('something finishing after locking leaves the vault alone', async () => {
    await fresh();
    await vfs.unmount();
    resetAppDataCache();
    setAppData<D>('x', (d) => ({ list: [...d.list, 9] }), NONE);
    await vfs.mount(memoryBackend());
    await vfs.writeJSON(`${APPDATA}/x.json`, { list: [1] });
    expect(await loadAppData('x', NONE)).toEqual({ list: [1] });
  });
  it('sets damaged files aside instead of overwriting them', async () => {
    await fresh();
    await vfs.writeText(`${APPDATA}/x.json`, '{"list": [1,');
    expect(await loadAppData('x', NONE)).toEqual(NONE);
    expect(await vfs.readText(`${APPDATA}/x.damaged.json`)).toBe('{"list": [1,');
  });
});
