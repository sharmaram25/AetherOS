/**
 * Per-app structured storage. Every app's state is a JSON file under /System/AppData,
 * which means it is encrypted, included in backups, and wiped with the vault.
 *
 * Safety rules:
 * - A change made before the stored value has loaded waits for it, so defaults can never
 *   overwrite real data.
 * - A file that exists but can't be read is set aside and reported, never silently replaced.
 * - A failed write stays queued and is retried.
 */
import { create } from 'zustand';
import { useCallback, useEffect } from 'react';
import { vfs, useVfs } from './vfs';
import { notify } from './notify';
import { APPDATA } from '../lib/path';

interface AppDataStore {
  /** `undefined` for a loaded key means "nothing stored yet": every reader uses its own fallback. */
  data: Record<string, unknown>;
  loaded: Record<string, boolean>;
}

const useStore = create<AppDataStore>(() => ({ data: {}, loaded: {} }));
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const loading = new Map<string, Promise<void>>();
/** Bumped whenever the vault changes underneath us; results of older loads are discarded. */
let epoch = 0;

const SAVE_DELAY = 300;
const RETRY_DELAY = 3000;

const pathFor = (key: string) => `${APPDATA}/${key}.json`;

async function read(key: string): Promise<unknown> {
  const path = pathFor(key);
  if (!vfs.exists(path)) return undefined;
  try {
    return JSON.parse(await vfs.readText(path)) ?? undefined;
  } catch (e) {
    if (!useVfs.getState().backend) throw e; // locked mid-read: says nothing about the file
    const aside = vfs.uniquePath(APPDATA, `${key}.damaged.json`);
    await vfs.move(path, aside).catch(() => {});
    console.error('[appdata] unreadable', key, e);
    notify({
      appId: 'shield', tone: 'error', title: `Saved data for “${key}” is damaged`,
      body: `It was set aside as ${aside} and this app is starting fresh. You can recover it by restoring a backup with “Merge”.`,
    });
    return undefined;
  }
}

export async function loadAppData<T>(key: string, fallback: T): Promise<T> {
  if (!useStore.getState().loaded[key]) {
    let job = loading.get(key);
    if (!job) {
      const at = epoch;
      job = read(key).then((v) => {
        if (at !== epoch) return;
        useStore.setState((st) => (st.loaded[key] ? st : { data: { ...st.data, [key]: v }, loaded: { ...st.loaded, [key]: true } }));
      }).catch((e) => console.warn('[appdata] load interrupted', key, e))
        .finally(() => { if (loading.get(key) === job) loading.delete(key); });
      loading.set(key, job);
    }
    await job;
  }
  return getAppData(key, fallback);
}

export function getAppData<T>(key: string, fallback: T): T {
  return (useStore.getState().data[key] as T | undefined) ?? fallback;
}

export function setAppData<T>(key: string, value: T | ((prev: T) => T), fallback?: T) {
  // Something finishing late, after locking. Keeping it would shadow the real data at the next unlock.
  if (!useVfs.getState().backend) return;
  if (!useStore.getState().loaded[key] && typeof value === 'function' && vfs.exists(pathFor(key))) {
    // An update computed from the previous value must see the real one, not the fallback.
    const at = epoch;
    void loadAppData(key, fallback).then(() => {
      if (at === epoch && useStore.getState().loaded[key]) setAppData(key, value, fallback);
    });
    return;
  }
  useStore.setState((st) => {
    const prev = ((st.data[key] as T | undefined) ?? fallback) as T;
    const next = typeof value === 'function' ? (value as (p: T) => T)(prev) : value;
    return { data: { ...st.data, [key]: next }, loaded: { ...st.loaded, [key]: true } };
  });
  schedule(key, SAVE_DELAY);
}

function schedule(key: string, delay: number) {
  const t = timers.get(key);
  if (t) clearTimeout(t);
  timers.set(key, setTimeout(() => void save(key), delay));
}

async function save(key: string): Promise<boolean> {
  const t = timers.get(key);
  if (t) clearTimeout(t);
  timers.delete(key);
  const value = useStore.getState().data[key];
  if (!useVfs.getState().backend || value === undefined) return true;
  const at = epoch;
  try {
    await vfs.writeJSON(pathFor(key), value);
    return true;
  } catch (e) {
    console.error('[appdata]', key, e);
    if (at === epoch && useVfs.getState().backend) {
      const full = (e as DOMException)?.name === 'QuotaExceededError';
      useVfs.setState({ saveError: full ? 'Storage is full' : (e as Error)?.message || 'Save failed' });
      if (!timers.has(key)) schedule(key, RETRY_DELAY);
    }
    return false;
  }
}

/** Write everything that's queued. Resolves to `false` if anything could not be stored. */
export async function flushAppData(): Promise<boolean> {
  const results = await Promise.all([...timers.keys()].map(save));
  return results.every(Boolean);
}

/** Forget one key entirely, including anything queued for it (the caller deletes the file). */
export function dropAppData(key: string) {
  const t = timers.get(key);
  if (t) clearTimeout(t);
  timers.delete(key);
  useStore.setState((st) => {
    const { [key]: _d, ...data } = st.data;
    const { [key]: _l, ...loaded } = st.loaded;
    return { data, loaded };
  });
}

export function resetAppDataCache() {
  epoch++;
  timers.forEach((t) => clearTimeout(t));
  timers.clear();
  loading.clear();
  useStore.setState({ data: {}, loaded: {} });
}

/** React hook: `[value, setValue, loaded]` backed by encrypted storage. */
export function useAppData<T>(key: string, fallback: T): [T, (v: T | ((p: T) => T)) => void, boolean] {
  const loaded = useStore((s) => !!s.loaded[key]);
  const value = useStore((s) => (s.data[key] as T | undefined) ?? fallback);
  const ready = useVfs((s) => s.ready);
  useEffect(() => {
    if (ready && !loaded) void loadAppData(key, fallback);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ready, loaded]);
  const set = useCallback((v: T | ((p: T) => T)) => setAppData<T>(key, v, fallback),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key]);
  return [value, set, loaded];
}
