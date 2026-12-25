import { useEffect, useMemo, useState } from 'react';
import { Code2, Download, FileQuestion, AlertTriangle, RotateCw } from 'lucide-react';
import type { AppProps } from '../kernel/registry';
import { useVfs, vfs } from '../kernel/vfs';
import { wm } from '../kernel/windows';
import { exportToHost, openPath } from '../kernel/launcher';
import { basename } from '../lib/path';
import { kindOf, formatBytes } from '../lib/mime';
import { useDisplay } from '../lib/display';
import { useWidth } from '../ui/split';
import { Button, Empty, Spinner } from '../ui';

const STEP = 4096;

/** PDFs, and the raw contents of anything no other app can show. */
export default function Preview({ win }: AppProps) {
  const path = win.data?.path as string | undefined;
  const node = useVfs((s) => (path ? s.nodes[path] : undefined));
  const pdf = !!path && kindOf(path) === 'pdf';
  const touch = useDisplay((d) => d.touch);
  const [ref, width] = useWidth<HTMLDivElement>();
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(STEP);
  const [attempt, setAttempt] = useState(0);
  const version = node?.modified;

  useEffect(() => { if (path) wm.setTitle(win.id, `${basename(path)} — Preview`); }, [path, win.id]);
  useEffect(() => { setShown(STEP); }, [path]);
  useEffect(() => {
    if (!path || version === undefined) return;
    let on = true, made: string | null = null;
    setError(null);
    const job = pdf
      ? vfs.objectUrl(path).then((u) => { if (on) { made = u; setUrl(u); } else URL.revokeObjectURL(u); })
      : vfs.readBytes(path).then((b) => { if (on) setBytes(b); });
    job.catch((e: Error) => { if (on) setError(e.message || 'The file could not be read.'); });
    return () => { on = false; if (made) URL.revokeObjectURL(made); setUrl(null); setBytes(null); };
  }, [path, version, pdf, attempt]);

  const cols = width > 0 && width < 560 ? 8 : 16;
  const hex = useMemo(() => {
    if (!bytes) return '';
    const rows: string[] = [];
    for (let i = 0; i < Math.min(bytes.length, shown); i += cols) {
      const s = bytes.subarray(i, i + cols);
      rows.push(`${i.toString(16).padStart(cols === 8 ? 6 : 8, '0')}  ${Array.from(s, (x) => x.toString(16).padStart(2, '0')).join(' ').padEnd(cols * 3)} ${Array.from(s, (x) => (x >= 32 && x < 127 ? String.fromCharCode(x) : '.')).join('')}`);
    }
    return rows.join('\n');
  }, [bytes, shown, cols]);

  if (!path || !node) return <Empty icon={FileQuestion} title={path ? 'This file isn’t there any more' : 'Nothing to preview'} body={path ? 'It may have been moved, renamed or deleted.' : undefined} />;
  const actions = <Button icon={Download} variant="primary" onClick={() => void exportToHost(path)}>Export</Button>;
  if (error) return <Empty icon={AlertTriangle} title="This file couldn’t be opened" body={error} action={<Button icon={RotateCw} onClick={() => setAttempt((n) => n + 1)}>Try again</Button>} />;
  // Mobile browsers have no PDF viewer inside pages; a blank frame would look broken.
  const canShowPdf = (navigator as { pdfViewerEnabled?: boolean }).pdfViewerEnabled ?? !touch;
  if (pdf && !canShowPdf) return <Empty icon={FileQuestion} title={node.name} body="This browser can’t show PDFs inside a page. Export it to read it in another app." action={actions} />;
  if (pdf) return url ? <iframe title={node.name} src={url} className="w-full h-full border-0 bg-white" /> : <div className="h-full grid place-items-center"><Spinner size={22} /></div>;

  return (
    <div ref={ref} className="h-full flex flex-col">
      <div className="p-4 flex flex-wrap items-center gap-3 border-b border-line">
        <div className="flex-1 min-w-[160px]"><div className="font-semibold truncate">{node.name}</div><div className="text-[12px] text-muted truncate">{node.mime} · {formatBytes(node.size)}</div></div>
        <Button icon={Code2} onClick={() => void openPath(path, 'code')}>Open as text</Button>
        {actions}
      </div>
      <div className="flex-1 min-h-0 overflow-auto p-4" tabIndex={0} aria-label="File contents in hexadecimal">
        {bytes ? <pre className="font-mono text-[11.5px] text-muted selectable">{hex || 'This file is empty.'}</pre> : <Spinner size={18} />}
        {bytes && bytes.length > shown && <Button size="sm" className="mt-3" onClick={() => setShown((n) => n * 4)}>Show more ({formatBytes(bytes.length - shown)} left)</Button>}
      </div>
    </div>
  );
}
