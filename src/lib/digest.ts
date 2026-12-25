/** A summary made of the text's own most telling sentences. Works offline and never invents anything. */
const COMMON = new Set('the a an and or but if then than that this these those of in on at to for from by with as is are was were be been being it its i you he she we they them his her our your their my me us not no so do does did have has had will would can could should may might must about into over after before between out up down just also more most some any all each other such only own same too very what which who when where why how there here'.split(' '));

const plain = (src: string) => src
  .replace(/^---\n[\s\S]*?\n---\n/, '')
  .replace(/(```|~~~)[\s\S]*?(\1|$)/g, '\n')
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, a: string, b?: string) => b ?? a)
  .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, '')
  .replace(/^\s*>\s?/gm, '')
  .replace(/[*_`~]{1,3}/g, '');
const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];

export interface Digest { words: number; minutes: number; headings: string[]; sentences: string[] }

export function digest(src: string, take = 4): Digest {
  const text = plain(src.slice(0, 400_000));
  const headings = [...text.matchAll(/^#{1,3}\s+(.+?)\s*#*$/gm)].map((m) => m[1]).slice(0, 8);
  const list = text.replace(/^#{1,6}\s.*$/gm, '\n').split(/\n\s*\n|\n(?=\S)/).flatMap((p) => p.replace(/\s+/g, ' ').trim().split(/(?<=[.!?…。！？])\s+(?=[\p{Lu}\p{N}"“(])|(?<=[。！？])/u)).map((s) => s.trim()).filter(Boolean);
  const count = words(text).length;
  const seen = new Map<string, number>();
  for (const s of list) for (const w of new Set(words(s))) if (w.length > 2 && !COMMON.has(w)) seen.set(w, (seen.get(w) ?? 0) + 1);
  const used = new Set<string>();
  const sentences = list
    .map((s, i) => {
      const key = words(s).filter((w) => seen.has(w));
      // Average weight, so long sentences don't win by length; the opening usually says what it's about.
      const score = key.length < 3 ? 0 : key.reduce((n, w) => n + Math.log(1 + seen.get(w)!), 0) / Math.sqrt(key.length + 4) * (i === 0 ? 1.5 : 1);
      return { s, i, score };
    })
    .sort((a, b) => b.score - a.score)
    .filter(({ s, score }) => { const k = s.toLowerCase(); if (!score || s.length > 600 || used.has(k)) return false; used.add(k); return true; })
    .slice(0, take).sort((a, b) => a.i - b.i).map((x) => x.s);
  return { words: count, minutes: Math.max(1, Math.round(count / 220)), headings, sentences };
}
