import { memo, useId, useRef } from 'react';
import { FileText, FileCode2, Music, Video, Sheet, FileArchive, Lock, Calendar, File, Puzzle, Star, FileType2 } from 'lucide-react';
import type { FsNode } from '../kernel/vfs';
import { kindOf, type FileKind } from '../lib/mime';
import { extname, TRASH, HOME } from '../lib/path';
import { shortName, type Bar } from '../lib/docshape';
import { useDocShape, useThumb } from './thumbs';

const KIND_STYLE: Record<FileKind, { icon: typeof File; color: string }> = {
  folder: { icon: File, color: '#38bdf8' },
  text: { icon: FileText, color: '#94a3b8' },
  markdown: { icon: FileType2, color: '#f59e0b' },
  code: { icon: FileCode2, color: '#8b5cf6' },
  image: { icon: File, color: '#ec4899' },
  audio: { icon: Music, color: '#f43f5e' },
  video: { icon: Video, color: '#a855f7' },
  sheet: { icon: Sheet, color: '#22c55e' },
  pdf: { icon: FileText, color: '#ef4444' },
  archive: { icon: FileArchive, color: '#eab308' },
  app: { icon: Puzzle, color: '#6366f1' },
  sealed: { icon: Lock, color: '#14b8a6' },
  calendar: { icon: Calendar, color: '#ef4444' },
  unknown: { icon: File, color: '#64748b' },
};

function FolderGlyph({ size, special }: { size: number; special?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className="drop-shadow-[0_3px_6px_rgba(0,0,0,0.3)]">
      <defs>
        <linearGradient id="fg-back" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#3b9cf0" /><stop offset="1" stopColor="#1d6fd1" /></linearGradient>
        <linearGradient id="fg-front" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#7cc4ff" /><stop offset="1" stopColor="#3a95f0" /></linearGradient>
      </defs>
      <path d="M6 16a4 4 0 0 1 4-4h14l5 5h25a4 4 0 0 1 4 4v29a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4V16Z" fill="url(#fg-back)" />
      <path d="M6 24a4 4 0 0 1 4-4h44a4 4 0 0 1 4 4v26a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4V24Z" fill="url(#fg-front)" />
      <path d="M6 24a4 4 0 0 1 4-4h44a4 4 0 0 1 4 4v1H6v-1Z" fill="#fff" opacity="0.35" />
      {special && <text x="32" y="44" textAnchor="middle" fontSize="16" fill="#1e5fb3" opacity="0.75" fontFamily="system-ui" fontWeight="700">{special}</text>}
    </svg>
  );
}

const SPECIAL: Record<string, string> = {
  [`${HOME}/Documents`]: '≡', [`${HOME}/Downloads`]: '↓', [`${HOME}/Pictures`]: '◉', [`${HOME}/Music`]: '♪',
  [`${HOME}/Videos`]: '▶', [`${HOME}/Notes`]: '✎', [`${HOME}/Projects`]: '</>', [`${HOME}/Desktop`]: '▭', [TRASH]: '🗑',
};

function Thumb({ node, size }: { node: FsNode; size: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const url = useThumb(node, ref);
  return (
    <div ref={ref} className="flex items-center justify-center" style={{ width: size, height: size }}>
      {url ? (
        <div className="overflow-hidden bg-white shadow-[0_3px_8px_rgba(0,0,0,0.35)] ring-white animate-fade-in" style={{ width: size * 0.92, height: size * 0.74, borderRadius: Math.max(2, size * 0.09), '--tw-ring-shadow': `0 0 0 ${Math.max(1, size * 0.04)}px #fff` } as React.CSSProperties}>
          <img src={url} className="w-full h-full object-cover" draggable={false} alt="" />
        </div>
      ) : <DocGlyph node={node} size={size * 0.92} kind="image" />}
    </div>
  );
}

/** A sheet of paper showing the outline of what's written on it, with its type on a tag. */
function DocGlyph({ node, size, kind }: { node: FsNode; size: number; kind: FileKind }) {
  const { icon: Icon, color } = KIND_STYLE[kind];
  const id = useId();
  const ext = extname(node.name).slice(0, 5).toUpperCase();
  const large = size >= 36;
  const bars = useDocShape(node, large);
  const tone: Record<Bar['tone'], string> = { title: '#27304a', text: '#a9b3c9', faint: '#d3d9e6', accent: color, code1: color, code2: '#a9b3c9' };
  const tag = Math.max(15, ext.length * 5.6 + 6);
  return (
    <svg width={size * 0.78} height={size} viewBox="0 0 48 62" className="overflow-visible drop-shadow-[0_3px_5px_rgba(0,0,0,0.32)]" aria-hidden>
      <defs>
        <linearGradient id={`${id}p`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffffff" /><stop offset="1" stopColor="#e9edf6" /></linearGradient>
        <linearGradient id={`${id}f`} x1="0" y1="1" x2="1" y2="0"><stop offset="0" stopColor="#ffffff" /><stop offset="1" stopColor="#b9c3d8" /></linearGradient>
      </defs>
      <path d="M2 6a5 5 0 0 1 5-5h25l14 14v41a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5V6Z" fill={`url(#${id}p)`} />
      <path d="M32 1v9a5 5 0 0 0 5 5h9Z" fill="#8a96b3" opacity="0.28" transform="translate(-0.8 1.2)" />
      <path d="M32 1v9a5 5 0 0 0 5 5h9Z" fill={`url(#${id}f)`} />
      {bars.length
        ? bars.map((b, i) => <rect key={i} x={b.x} y={b.y} width={b.w} height={b.h} rx={b.h / 2} fill={tone[b.tone]} />)
        : <Icon x={large && ext ? 13 : 10} y={large && ext ? 17 : 21} width={large && ext ? 22 : 28} height={large && ext ? 22 : 28} color={color} strokeWidth={2} />}
      {large && ext && (
        <>
          <rect x="-2" y="46" width={tag} height="11" rx="3.4" fill={color} />
          <text x={-2 + tag / 2} y="54.4" textAnchor="middle" fontSize="8.2" fontWeight="800" fill="#fff" fontFamily="var(--font-sans)" letterSpacing="0.2">{ext}</text>
        </>
      )}
    </svg>
  );
}

/** A name under an icon: breaks between words, and long ones lose their middle rather than their end. */
export function FileLabel({ name, full }: { name: string; full?: boolean }) {
  const parts = (full ? name : shortName(name)).split(/(?<=[ _\-–])/);
  return <>{parts.map((p, i) => <span key={i}>{p}<wbr /></span>)}</>;
}

export const FileIcon = memo(function FileIcon({ node, size = 48 }: { node: FsNode; size?: number }) {
  const kind = kindOf(node.path, node.kind === 'dir');
  return (
    <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
      {kind === 'folder' ? <FolderGlyph size={size} special={size >= 40 ? SPECIAL[node.path] : undefined} />
        : kind === 'image' ? <Thumb node={node} size={size} />
        : <DocGlyph node={node} size={size * 0.92} kind={kind} />}
      {node.starred && <Star size={Math.max(10, size * 0.22)} className="absolute -top-0.5 -right-0.5 text-amber-400 fill-amber-400 drop-shadow" />}
    </div>
  );
});
