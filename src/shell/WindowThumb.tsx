import { useEffect, useRef } from 'react';
import { workArea, type Win } from '../kernel/windows';

/**
 * A still picture of a window, taken from its live DOM. Sandboxed frames are left out of the copy
 * so a preview can never run a third-party app a second time.
 */
export function WindowThumb({ win, width, height }: { win: Win; width: number; height: number }) {
  const host = useRef<HTMLDivElement>(null);
  const area = win.state === 'maximized' ? workArea() : win;
  const scale = Math.min(width / area.w, height / area.h);

  useEffect(() => {
    const src = document.querySelector<HTMLElement>(`[data-win="${CSS.escape(win.id)}"] > [data-win-body]`);
    const el = host.current;
    if (!src || !el) return;
    const copy = src.cloneNode(true) as HTMLElement;
    const from = src.querySelectorAll<HTMLElement>('*'), to = copy.querySelectorAll<HTMLElement>('*');
    const scrolled: [HTMLElement, number, number][] = [];
    from.forEach((a, i) => {
      const b = to[i];
      b.removeAttribute('id');
      if (a.scrollTop || a.scrollLeft) scrolled.push([b, a.scrollTop, a.scrollLeft]);
      if (a instanceof HTMLCanvasElement && a.width && a.height) { try { (b as HTMLCanvasElement).getContext('2d')?.drawImage(a, 0, 0); } catch { /* WebGL or tainted */ } }
    });
    copy.querySelectorAll('iframe, audio, script').forEach((n) => n.replaceWith(Object.assign(document.createElement('div'), { className: 'flex-1' })));
    copy.querySelectorAll('video').forEach((v) => { v.removeAttribute('autoplay'); v.muted = true; });
    Object.assign(copy.style, {
      width: `${area.w}px`, height: `${area.h}px`, transform: `scale(${scale})`, transformOrigin: '0 0', opacity: '1',
      visibility: 'visible', boxShadow: 'none', background: 'var(--elevated)', backdropFilter: 'none', animation: 'none',
    });
    copy.inert = true;
    el.replaceChildren(copy);
    scrolled.forEach(([n, t, l]) => { n.scrollTop = t; n.scrollLeft = l; });
    return () => el.replaceChildren();
    // One snapshot per opening is enough; re-cloning on every title change would be wasteful.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.id]);

  return <div ref={host} aria-hidden className="overflow-hidden rounded-lg pointer-events-none bg-elevated" style={{ width: area.w * scale, height: area.h * scale }} />;
}
