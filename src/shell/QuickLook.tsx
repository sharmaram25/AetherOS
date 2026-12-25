import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronLeft, ChevronRight, ExternalLink, X } from 'lucide-react';
import { useVfs, vfs, type FsNode } from '../kernel/vfs';
import { openPath } from '../kernel/launcher';
import { kindOf, formatBytes, isTextMime } from '../lib/mime';
import { formatDate } from '../lib/format';
import { addLayer } from '../kernel/router';
import { renderMarkdown } from '../lib/markdown';
import { FileIcon } from './FileIcon';
import { Button, IconButton, Spinner, useObjectUrl } from '../ui';

/**
 * Peek at a file without opening an app: Space opens and closes it, arrows move through the
 * surrounding items, Enter opens the file for real.
 */
export const useQuickLook = create<{ paths: string[]; index: number; onMove?: (path: string) => void }>(() => ({ paths: [], index: 0 }));

export function quickLook(paths: string[], current: string, onMove?: (path: string) => void) {
  const index = Math.max(0, paths.indexOf(current));
  if (paths.length) useQuickLook.setState({ paths, index, onMove });
}
addLayer({ isOpen: () => useQuickLook.getState().paths.length > 0, close: () => close() }, (fn) => useQuickLook.subscribe(fn));
const close = () => useQuickLook.setState({ paths: [], index: 0, onMove: undefined });

export function QuickLook() {
  const { paths, index, onMove } = useQuickLook();
  const path = paths[index];
  const node = useVfs((s) => (path ? s.nodes[path] : undefined));
  const open = !!node;

  useEffect(() => { if (path && !node) close(); }, [path, node]);
  useEffect(() => {
    if (!open) return;
    const go = (d: number) => {
      const i = Math.max(0, Math.min(paths.length - 1, index + d));
      if (i !== index) { useQuickLook.setState({ index: i }); onMove?.(paths[i]); }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'Escape' || e.key === ' ') close();
      else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') go(1);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') go(-1);
      else if (e.key === 'Enter') { close(); void openPath(path); }
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, paths, index, path, onMove]);

  return (
    <AnimatePresence>
      {node && (
        <motion.div
          key="ql" className="fixed inset-0 z-[75] flex items-center justify-center p-8 bg-black/25"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.14 }}
          onMouseDown={(e) => e.target === e.currentTarget && close()}
        >
          <motion.div
            role="dialog" aria-label={`Preview of ${node.name}`}
            initial={{ scale: 0.92, y: 10 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.95 }} transition={{ type: 'spring', stiffness: 480, damping: 34 }}
            className="glass rounded-2xl border border-line-strong shadow-[0_30px_90px_-10px_rgba(0,0,0,0.6)] w-[860px] max-w-full h-[620px] max-h-full flex flex-col overflow-hidden"
          >
            <div className="h-12 shrink-0 flex items-center gap-2 px-3 border-b border-line">
              <IconButton icon={X} label="Close" onClick={close} />
              <div className="flex-1 min-w-0">
                <div className="text-[13px] font-semibold truncate">{node.name}</div>
                <div className="text-[11px] text-muted truncate">{node.kind === 'dir' ? 'Folder' : formatBytes(node.size)} · {formatDate(node.modified)}</div>
              </div>
              {paths.length > 1 && <>
                <span className="text-[11.5px] text-faint tabular-nums">{index + 1} of {paths.length}</span>
                <IconButton icon={ChevronLeft} label="Previous" disabled={index === 0} onClick={() => { useQuickLook.setState({ index: index - 1 }); onMove?.(paths[index - 1]); }} />
                <IconButton icon={ChevronRight} label="Next" disabled={index === paths.length - 1} onClick={() => { useQuickLook.setState({ index: index + 1 }); onMove?.(paths[index + 1]); }} />
              </>}
              <Button size="sm" icon={ExternalLink} onClick={() => { close(); void openPath(path); }}>Open</Button>
            </div>
            <div className="flex-1 min-h-0"><Preview key={node.path + node.modified} node={node} /></div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

const MAX_TEXT = 200_000;

function Preview({ node }: { node: FsNode }) {
  const kind = kindOf(node.path, node.kind === 'dir');
  const media = kind === 'image' || kind === 'audio' || kind === 'video';
  const textual = node.kind === 'file' && !media && kind !== 'pdf' && (isTextMime(node.mime) || kind === 'code' || kind === 'markdown' || kind === 'text' || kind === 'sheet');
  const url = useObjectUrl(media ? () => vfs.objectUrl(node.path) : null, [node.path]);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const children = useVfs((s) => (node.kind === 'dir' ? vfs.list(node.path, s.nodes).length : 0));

  useEffect(() => {
    let alive = true;
    if (textual) vfs.readBytes(node.path).then((b) => alive && setText(new TextDecoder().decode(b.subarray(0, MAX_TEXT)))).catch((e) => alive && setError((e as Error).message));
    return () => { alive = false; };
  }, [node.path, textual]);
  const html = useMemo(() => (kind === 'markdown' && text !== null ? renderMarkdown(text) : null), [kind, text]);

  if (error) return <div className="h-full flex items-center justify-center text-[13px] text-danger px-8 text-center">{error}</div>;
  if (media && !url) return <div className="h-full flex items-center justify-center"><Spinner size={22} /></div>;
  if (kind === 'image') return <div className="h-full flex items-center justify-center p-4 bg-black/20"><img src={url!} alt={node.name} className="max-w-full max-h-full object-contain rounded-lg" /></div>;
  if (kind === 'video') return <video src={url!} controls autoPlay className="w-full h-full bg-black" />;
  if (kind === 'audio') return <div className="h-full flex flex-col items-center justify-center gap-6"><FileIcon node={node} size={140} /><audio src={url!} controls autoPlay className="w-[420px] max-w-[80%]" /></div>;
  if (textual) {
    if (text === null) return <div className="h-full flex items-center justify-center"><Spinner size={22} /></div>;
    return (
      <div className="h-full overflow-auto selectable">
        {html !== null
          ? <div className="prose-aether max-w-[680px] mx-auto px-8 py-6 [&_a]:pointer-events-none" dangerouslySetInnerHTML={{ __html: html }} />
          : <pre className="font-mono text-[12.5px] leading-relaxed p-5 whitespace-pre-wrap [overflow-wrap:anywhere]">{text || '(empty file)'}</pre>}
        {node.size > MAX_TEXT && <div className="text-center text-[11.5px] text-faint pb-5">Showing the first {formatBytes(MAX_TEXT)}. Open the file to see everything.</div>}
      </div>
    );
  }
  return (
    <div className="h-full flex flex-col items-center justify-center gap-4">
      <FileIcon node={node} size={140} />
      <div className="text-[13px] text-muted capitalize">{node.kind === 'dir' ? `Folder · ${children} item${children === 1 ? '' : 's'}` : `${kind === 'unknown' ? 'File' : kind} · ${formatBytes(node.size)}`}</div>
    </div>
  );
}
