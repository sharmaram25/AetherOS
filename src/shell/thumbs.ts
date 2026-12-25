/** Small previews of pictures, made once and kept in memory only while the desktop is unlocked. */
import { useEffect, useState, type RefObject } from 'react';
import { vfs, type FsNode } from '../kernel/vfs';
import { onBeforeLock } from '../kernel/session';
import { docShape, type Bar } from '../lib/docshape';
import { kindOf } from '../lib/mime';

const MAX = 600, SIZE = 360;
const cache = new Map<string, Promise<string>>();
let running = 0;
const queue: (() => void)[] = [];

/** Decoding is heavy; a few at a time keeps scrolling smooth. */
async function turn<T>(job: () => Promise<T>): Promise<T> {
  if (running >= 4) await new Promise<void>((r) => queue.push(r));
  running++;
  try { return await job(); } finally { running--; queue.shift()?.(); }
}

async function make(path: string): Promise<string> {
  const blob = await vfs.readBlob(path);
  // Vector and animated pictures are shown as they are.
  if (blob.size < 60_000 || /svg|gif/.test(blob.type)) return URL.createObjectURL(blob);
  try {
    const full = await createImageBitmap(blob);
    const k = Math.min(1, SIZE / Math.min(full.width, full.height));
    const c = new OffscreenCanvas(Math.max(1, Math.round(full.width * k)), Math.max(1, Math.round(full.height * k)));
    const g = c.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(full, 0, 0, c.width, c.height);
    full.close();
    return URL.createObjectURL(await c.convertToBlob({ type: 'image/webp', quality: 0.82 }));
  } catch { return URL.createObjectURL(blob); }
}

export function thumb(node: FsNode): Promise<string> {
  const key = node.blob ?? `${node.path}@${node.modified}`;
  let p = cache.get(key);
  if (p) { cache.delete(key); cache.set(key, p); return p; }
  p = turn(() => make(node.path));
  p.catch(() => cache.delete(key));
  cache.set(key, p);
  if (cache.size > MAX) { const [old, url] = cache.entries().next().value!; cache.delete(old); void url.then(URL.revokeObjectURL, () => {}); }
  return p;
}

const shapes = new Map<string, Promise<Bar[]>>();
/** The outline of a text document for its icon; empty for anything that isn't readable text. */
export function useDocShape(node: FsNode, on: boolean): Bar[] {
  const key = node.blob ?? '';
  const [got, setGot] = useState<{ key: string; bars: Bar[] } | null>(null);
  const kind = kindOf(node.path);
  const want = on && !!key && node.size > 0 && node.size < 300_000 && (kind === 'markdown' || kind === 'text' || kind === 'code' || kind === 'sheet');
  useEffect(() => {
    if (!want) return;
    let live = true;
    let p = shapes.get(key);
    if (!p) {
      p = turn(() => vfs.readText(node.path)).then((t) => (t.slice(0, 2000).includes('\0') ? [] : docShape(t, kind)));
      p.catch(() => shapes.delete(key));
      shapes.set(key, p);
      if (shapes.size > 500) shapes.delete(shapes.keys().next().value!);
    }
    p.then((bars) => { if (live) setGot({ key, bars }); }, () => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want, key, kind]);
  // While an edited file is being read again its previous outline stays, so the icon never blinks.
  return want ? got?.bars ?? [] : [];
}

onBeforeLock(() => { for (const p of cache.values()) void p.then(URL.revokeObjectURL, () => {}); cache.clear(); shapes.clear(); });

/** The preview for `node`, loaded once `ref` comes near the visible part of the page. */
export function useThumb(node: FsNode, ref: RefObject<Element | null>): string | null | undefined {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const key = node.blob ?? node.modified;
  useEffect(() => {
    let live = true;
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => {
      if (!e.some((x) => x.isIntersecting)) return;
      io.disconnect();
      thumb(node).then((u) => { if (live) setUrl(u); }, () => { if (live) setUrl(null); });
    }, { rootMargin: '300px' });
    io.observe(el);
    return () => { live = false; io.disconnect(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.path, key]);
  return url;
}
