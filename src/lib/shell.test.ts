import { describe, expect, it } from 'vitest';
import { escapeWord, expandWord, globToRe, lastWord, parseLine } from './shell';

const env = { A: 'x y', '?': '1' };
const run = (l: string) => parseLine(l).map((p) => [p.after, p.commands.map((c) => c.map((w) => expandWord(w, env, '/home')).filter(Boolean).map((w) => w!.v + (w!.glob ? '*!' : ''))), p.to && [expandWord(p.to.word, env, '/home')!.v, p.to.append]]);

describe('shell', () => {
  it('splits words, pipes and chains', () => {
    expect(run('ls -l | grep a && echo b; pwd || x')).toEqual([['', [['ls', '-l'], ['grep', 'a']], undefined], ['&&', [['echo', 'b']], undefined], [';', [['pwd']], undefined], ['||', [['x']], undefined]]);
  });
  it('leaves operators in quotes alone', () => {
    expect(run('echo "a > b" \'c | d && e\'')).toEqual([['', [['echo', 'a > b', 'c | d && e']], undefined]]);
    expect(run('echo "a > b" >> "my file.txt"')[0][2]).toEqual(['my file.txt', true]);
  });
  it('expands variables, home and wildcards only where it should', () => {
    expect(run('echo $A "$A" \'$A\' "$?" ${A}z $NONE ~/a "~" \\$A a~')[0][1]).toEqual([['echo', 'x y', 'x y', '$A', '1', 'x yz', '/home/a', '~', '$A', 'a~']]);
    expect(run('find . -name "*.md" *.txt \\*')[0][1]).toEqual([['find', '.', '-name', '*.md', '*.txt*!', '*']]);
    expect(run('echo "" x # note')[0][1]).toEqual([['echo', '', 'x']]);
  });
  it('explains mistakes', () => { for (const l of ['echo "a', 'ls >', 'ls |', '| ls', 'ls && ', '&& ls', 'a > b > c']) expect(() => parseLine(l), l).toThrow(/aesh/); });
  it('completes', () => {
    expect(lastWord('cat my\\ fi')).toEqual({ start: 4, text: 'my fi', first: false }); expect(lastWord('ls | gr')).toEqual({ start: 5, text: 'gr', first: true }); expect(lastWord('cat ')).toEqual({ start: 4, text: '', first: false }); expect(lastWord('cat "my fi')).toEqual({ start: 4, text: 'my fi', first: false });
    expect(run(`cat ${escapeWord("it's (a) $file*.txt")}`)[0][1]).toEqual([['cat', "it's (a) $file*.txt"]]);
  });
  it('globs', () => { expect(globToRe('*.m?').test('a.b.md')).toBe(true); expect(globToRe('a(b').test('a(b')).toBe(true); });
});
