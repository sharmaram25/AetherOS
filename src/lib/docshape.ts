/** What a document looks like from a distance: the shapes drawn on its icon. Never contains its words. */
import type { FileKind } from './mime';

export interface Bar { x: number; y: number; w: number; h: number; tone: 'title' | 'text' | 'faint' | 'accent' | 'code1' | 'code2' }

/** The writing area of the page, in the icon's own units. */
const LEFT = 7, RIGHT = 41, TOP = 13, BOTTOM = 45, WIDTH = RIGHT - LEFT;

export function docShape(text: string, kind: FileKind): Bar[] {
  const out: Bar[] = [];
  const lines = text.slice(0, 6000).split(/\r?\n/);
  let y = TOP;
  // The folded corner takes the top right.
  const room = () => (y < 16 ? WIDTH - 10 : WIDTH);
  const put = (x: number, w: number, h: number, tone: Bar['tone']) => out.push({ x, y, w: Math.max(2, Math.min(w, LEFT + room() - x)), h, tone });

  if (kind === 'sheet') {
    const rows = lines.filter((l) => l.trim()).slice(0, 6);
    const cols = Math.min(4, Math.max(1, ...rows.map((r) => r.split(/[,\t;]/).length)));
    rows.forEach((r, i) => {
      const cells = r.split(/[,\t;]/);
      for (let c = 0; c < cols; c++) if (cells[c]?.trim()) out.push({ x: LEFT + (c * WIDTH) / cols, y: TOP + 3 + i * 5, w: WIDTH / cols - 1.6, h: 3, tone: i === 0 ? 'accent' : c === 0 ? 'text' : 'faint' });
    });
    return out;
  }
  let fence = false;
  for (const raw of lines) {
    if (y > BOTTOM - 1.6) break;
    const line = raw.trim();
    if (!line) { if (out.length) y += 1.6; continue; }
    if (kind === 'code') {
      const indent = Math.min(12, ((raw.match(/^\s*/)![0].replace(/\t/g, '  ').length) / 2) * 3);
      const len = (line.length / 46) * WIDTH;
      if (/^(\/\/|#|\/\*|\*|<!--|--)/.test(line)) put(LEFT + indent, len, 1.8, 'faint');
      else {
        const first = Math.max(3, ((line.match(/^[<\w$@.-]+/)?.[0].length ?? 2) / 46) * WIDTH);
        put(LEFT + indent, first, 1.8, 'code1');
        if (len > first + 2 && LEFT + indent + first + 1.4 < LEFT + room() - 2) put(LEFT + indent + first + 1.4, len - first - 1.4, 1.8, 'code2');
      }
      y += 3.4;
      continue;
    }
    if (kind === 'markdown') {
      if (/^(```|~~~)/.test(line)) { fence = !fence; continue; }
      const head = !fence && /^(#{1,6})\s+(.*)/.exec(line);
      if (head) {
        const big = head[1].length === 1;
        if (out.length) y += 1.2;
        put(LEFT, (head[2].length / (big ? 24 : 34)) * WIDTH, big ? 3.4 : 2.4, big ? 'title' : 'accent');
        y += big ? 6 : 4.6;
        continue;
      }
      if (/^([-*_]\s*){3,}$/.test(line) || /^\|?[\s:|-]+\|?$/.test(line)) continue;
      const item = !fence && /^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)/.exec(line);
      if (item) { put(LEFT, 2, 2, 'accent'); put(LEFT + 4, (item[3].length / 48) * WIDTH, 1.8, 'text'); y += 3.8; continue; }
    }
    // A paragraph wraps over a few lines.
    for (let left = Math.min(3, line.length / 52); left > 0 && y < BOTTOM - 1; left--) { put(LEFT, Math.min(1, left) * WIDTH, 1.8, fence ? 'faint' : 'text'); y += 3.4; }
  }
  return out;
}

/**
 * A file name short enough for two lines under an icon. The end stays visible, because that's
 * where the type and the "(2)" are.
 */
export function shortName(name: string, max = 24): string {
  const chars = [...name];
  if (chars.length <= max) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? [...name.slice(dot)].length : 0;
  const tail = Math.min(ext <= 8 ? ext + 4 : 6, max - 8);
  return `${chars.slice(0, max - tail - 1).join('').trimEnd()}…${chars.slice(-tail).join('')}`;
}
