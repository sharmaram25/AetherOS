/** The shell's grammar: words, quotes, variables, wildcards, pipes, redirects and chains. Parsing touches nothing. */
type Part = { t: string; q: boolean } | { v: string; q: boolean };
export type Word = Part[];
export interface Pipeline { after: '' | '&&' | '||' | ';'; commands: Word[][]; to?: { word: Word; append: boolean } }

export function parseLine(line: string): Pipeline[] {
  const out: Pipeline[] = [];
  let cur: Pipeline = { after: '', commands: [[]] };
  let word: Word | null = null, target: { append: boolean } | null = null;
  const add = (p: Part) => {
    word ??= [];
    const last = word[word.length - 1];
    if ('t' in p && last && 't' in last && last.q === p.q) last.t += p.t; else word.push(p);
  };
  const endWord = () => {
    if (!word) return;
    if (target) { cur.to = { word, append: target.append }; target = null; } else cur.commands[cur.commands.length - 1].push(word);
    word = null;
  };
  const endPipe = (next: Pipeline['after']) => {
    endWord();
    if (target) throw new Error('aesh: a file name is missing after >');
    const empty = cur.commands.length === 1 && !cur.commands[0].length && !cur.to;
    if (!empty && cur.commands.some((c) => !c.length)) throw new Error('aesh: a command is missing next to |');
    if (empty && (next === '&&' || next === '||' || cur.after === '&&' || cur.after === '||')) throw new Error(`aesh: a command is missing next to ${next === '&&' || next === '||' ? next : cur.after}`);
    if (!empty) out.push(cur);
    cur = { after: next, commands: [[]] };
  };
  const variable = (i: number, q: boolean): number => {
    const m = /^\$(?:\{(\w+|\?)\}|(\w+|\?))/.exec(line.slice(i));
    if (!m) { add({ t: '$', q }); return i; }
    add({ v: m[1] ?? m[2], q });
    return i + m[0].length - 1;
  };
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = '';
      else if (quote === '"' && c === '$') i = variable(i, true);
      else if (quote === '"' && c === '\\' && /["\\$]/.test(line[i + 1] ?? '')) add({ t: line[++i], q: true });
      else add({ t: c, q: true });
    } else if (c === '"' || c === "'") { quote = c; add({ t: '', q: true }); }
    else if (c === '\\' && i + 1 < line.length) add({ t: line[++i], q: true });
    else if (/\s/.test(c)) endWord();
    else if (c === '#' && !word) break; // the rest is a comment
    else if (c === '$') i = variable(i, false);
    else if (line.startsWith('&&', i) || line.startsWith('||', i)) { endPipe(line.slice(i, i + 2) as '&&'); i++; }
    else if (c === ';') endPipe(';');
    else if (c === '|') { endWord(); if (cur.to || target) throw new Error('aesh: > has to come last'); cur.commands.push([]); }
    else if (c === '>') { endWord(); if (cur.to || target) throw new Error('aesh: only one > at a time'); target = { append: line[i + 1] === '>' }; if (target.append) i++; }
    else add({ t: c, q: false });
  }
  if (quote) throw new Error(`aesh: a closing ${quote} is missing`);
  endPipe('');
  return out;
}

/** The text a word stands for. `glob` is set when it has a wildcard that wasn't quoted; null means it vanishes. */
export function expandWord(word: Word, env: Record<string, string>, home: string): { v: string; glob: boolean } | null {
  let v = '', glob = false;
  word.forEach((p, i) => {
    let t = 't' in p ? p.t : Object.hasOwn(env, p.v) ? env[p.v] : '';
    if ('t' in p && !p.q) { if (!i && /^~(\/|$)/.test(t)) t = home + t.slice(1); glob ||= /[*?]/.test(t); }
    v += t;
  });
  return !v && !word.some((p) => p.q) ? null : { v, glob };
}

export function globToRe(g: string) {
  return new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.') + '$', 'i');
}

/** Where the word being typed starts, and what it says without its quotes. */
export function lastWord(line: string): { start: number; text: string; first: boolean } {
  let start = 0, text = '', quote = '', first = true, inWord = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) { if (c === quote) quote = ''; else text += c; continue; }
    if (c === '"' || c === "'") { if (!inWord) { start = i; inWord = true; } quote = c; continue; }
    if (/[\s|;&>]/.test(c)) { if (inWord) first = false; if (/[|;&]/.test(c)) first = true; if (c === '>') first = false; inWord = false; text = ''; start = i + 1; continue; }
    if (!inWord) { start = i; inWord = true; }
    if (c === '\\' && i + 1 < line.length) { text += line[++i]; continue; }
    text += c;
  }
  return { start, text, first };
}
export const escapeWord = (s: string) => s.replace(/[\s"'\\$&|;<>*?#()]/g, '\\$&');
