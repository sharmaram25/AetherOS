import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, PanelLeft } from 'lucide-react';
import { cx } from './index';

/** An element's own width in layout pixels, so apps respond to their window and not the screen. */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setW(el.offsetWidth);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/**
 * Sidebar + content. With room, they sit side by side; in a narrow window or on a phone the
 * sidebar becomes a drawer behind a button. Content keeps its place in the tree either way, so
 * resizing never resets what's being edited.
 */
export function SplitView({ sidebar, children, title, width = 210, narrow = 620, hidden, bar = true, closeOn, className, sidebarClass }: {
  sidebar: React.ReactNode; children: React.ReactNode;
  /** Shown next to the drawer button when the sidebar is hidden. */
  title?: React.ReactNode;
  width?: number;
  /** Below this window width the sidebar becomes a drawer. */
  narrow?: number;
  /** Hide the sidebar while it would sit beside the content. */
  hidden?: boolean;
  /** Off while a detail view with its own way back fills a narrow window. */
  bar?: boolean;
  /** When this changes, a choice was made and the drawer gets out of the way. */
  closeOn?: unknown;
  className?: string; sidebarClass?: string;
}) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const drawer = w > 0 && w < narrow;
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { setOpen(false); }, [closeOn, drawer]);
  const close = useCallback(() => { setOpen(false); button.current?.focus({ preventScroll: true }); }, []);

  return (
    <div ref={ref} className={cx('h-full flex relative overflow-hidden', className)} onKeyDown={(e) => { if (drawer && open && e.key === 'Escape') { e.stopPropagation(); close(); } }}>
      {drawer && <div aria-hidden onPointerDown={close} className={cx('absolute inset-0 z-30 bg-black/45 transition-opacity duration-200', open ? 'opacity-100' : 'opacity-0 pointer-events-none')} />}
      <div
        inert={drawer && !open}
        className={cx('shrink-0 border-r border-line min-h-0', hidden && !drawer && '!hidden', sidebarClass ?? 'p-2 flex flex-col gap-0.5 overflow-y-auto [&>:not(.flex-1)]:shrink-0',
          drawer ? 'absolute inset-y-0 left-0 z-40 bg-elevated shadow-2xl transition-transform duration-250 ease-[cubic-bezier(.2,.8,.2,1)] max-w-[85%]' : 'bg-hover/40', drawer && !open && '-translate-x-[102%]')}
        style={{ width: drawer ? Math.max(width, 240) : width }}
      >{sidebar}</div>
      <div className="flex-1 min-w-0 flex flex-col">
        {drawer && bar && (
          <div className="h-10 shrink-0 flex items-center gap-2 px-2 border-b border-line">
            <button ref={button} onClick={() => setOpen(true)} aria-label="Show sidebar" aria-expanded={open} className="w-8 h-8 rounded-lg flex items-center justify-center text-muted hover:bg-hover hover:text-fg"><PanelLeft size={16} /></button>
            <div className="font-semibold text-[13.5px] truncate min-w-0 flex-1">{title}</div>
          </div>
        )}
        <div className="flex-1 min-h-0 min-w-0 relative">{children}</div>
      </div>
    </div>
  );
}

/** Header for a detail pane that replaced its list because there wasn't room for both. */
export function BackBar({ label, onBack, children }: { label: string; onBack: () => void; children?: React.ReactNode }) {
  return (
    <div className="h-10 shrink-0 flex items-center gap-1 px-1.5 border-b border-line">
      <button onClick={onBack} className="h-8 pl-1 pr-2.5 rounded-lg flex items-center gap-0.5 text-accent text-[13px] font-medium hover:bg-hover"><ChevronLeft size={17} /> {label}</button>
      <div className="flex-1" />
      {children}
    </div>
  );
}
