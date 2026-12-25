import { describe, expect, it } from 'vitest';
import { CellError, colIndex, colName, compute, continueSeries, formatTable, literal, parseTable, shiftCells, shiftFormula, shiftRefs, show, sniff, toText, type Cells } from './sheet';

const calc = (f: string, cells: Cells = {}) => toText(compute({ ...cells, Z99: f }).value('Z99'));
const grid = { A1: '1', A2: '2', A3: '3', B1: 'apple', B2: 'Pear', B3: 'apple', C1: '10', C2: '', C3: '30' };

describe('sheet', () => {
  it('names columns', () => {
    for (const c of [0, 25, 26, 51, 52, 701]) expect(colIndex(colName(c))).toBe(c);
    expect(colName(26)).toBe('AA');
  });
  it('tells numbers from codes', () => {
    expect(literal('1,234.50')).toBe(1234.5); expect(literal('1,00,000')).toBe(100000); expect(literal('12%')).toBe(0.12);
    expect(literal('007')).toBe('007'); expect(literal('4111111111111111')).toBe('4111111111111111'); expect(literal('1,2')).toBe('1,2'); expect(literal('.')).toBe('.');
    expect(literal('-$5')).toBe(-5); expect(literal('true')).toBe(true);
  });
  it('computes', () => {
    expect(calc('=1+2*3')).toBe('7'); expect(calc('=2^3^2')).toBe('64'); expect(calc('=-2^2')).toBe('4'); expect(calc('=50%*10')).toBe('5'); expect(calc('=0.1+0.2')).toBe('0.3');
    expect(calc('=SUM(A1:A3, 4)', grid)).toBe('10'); expect(calc('=SUM(A:A)', grid)).toBe('6'); expect(calc('=IF(A1>5,"big","small")', grid)).toBe('small');
    expect(calc('=A1&"-"&B1', grid)).toBe('1-apple'); expect(calc('=COUNTIF(B1:B3,"apple")', grid)).toBe('2'); expect(calc('=SUMIF(B1:B3,"a*",C1:C3)', grid)).toBe('40');
    expect(calc('=SUMIF(A1:A3,">=2")', grid)).toBe('5'); expect(calc('=VLOOKUP(2,A1:B3,2,FALSE)', grid)).toBe('Pear'); expect(calc('=INDEX(C1:C3,MATCH("pear",B1:B3,0)+1)', grid)).toBe('30');
    expect(calc('=ROUND(1.005,2)')).toBe('1.01'); expect(calc('=ROUND(-2.5,0)')).toBe('-3'); expect(calc('=MIN(5,3)')).toBe('3'); expect(calc('=IFERROR(1/0,"none")')).toBe('none');
    expect(calc('=LOG10(1000)')).toBe('3'); expect(calc('=log10(100)+A1', grid)).toBe('3');
  });
  it('handles dates', () => {
    expect(calc('="2026-01-31"+1')).toBe('2026-02-01'); expect(calc('=DAYS("2026-03-01","2026-02-01")')).toBe('28'); expect(calc('=EDATE("2026-01-31",1)')).toBe('2026-02-28');
    expect(calc('=A1-A2', { A1: '2026-01-10', A2: '2026-01-01' })).toBe('9');
  });
  it('reports errors without throwing', () => {
    expect(calc('=1/0')).toBe('#DIV/0!'); expect(calc('=NOPE(1)')).toBe('#NAME?'); expect(calc('=constructor(1)')).toBe('#NAME?'); expect(calc('=1+')).toBe('#ERROR!'); expect(calc('="a"+1')).toBe('#VALUE!');
    expect(calc('=A1', { A1: '=1/0' })).toBe('#DIV/0!'); expect(calc('=' + '('.repeat(5000))).toBe('#ERROR!'); expect(calc('=MIN(A1:A3)')).toBe('#NUM!');
  });
  it('finds loops', () => {
    const v = compute({ A1: '=B1', B1: '=A1+1', C1: '=A1', D1: '=D1' });
    for (const k of ['A1', 'B1', 'C1', 'D1']) expect((v.value(k) as CellError).code).toBe('#CYCLE!');
  });
  it('gives the same answer in any order', () => {
    const cells = { A1: '=B1+C1', B1: '=C1*2', C1: '5', D1: '=A1+B1' };
    for (const first of ['A1', 'D1', 'B1']) { const v = compute(cells); v.value(first); expect(v.value('D1')).toBe(25); }
  });
  it('survives very long chains', () => {
    const cells: Cells = { A1: '1' };
    for (let i = 2; i <= 20_000; i++) cells[`A${i}`] = `=A${i - 1}+1`;
    expect(compute(cells).value('A20000')).toBe(20_000);
  });
  it('moves references', () => {
    expect(shiftFormula('=A1+$B$2+C$3&"A1"', 1, 1)).toBe('=B2+$B$2+D$3&"A1"'); expect(shiftFormula('=A1', -1, 0)).toBe('=#REF!'); expect(shiftFormula('=LOG10(A1)', 1, 0)).toBe('=LOG10(A2)');
    expect(shiftRefs({ X1: '=SUM(A1:A5)+A3' }, 'r', 2, 1).X1).toBe('=SUM(A1:A6)+A4');
    expect(shiftRefs({ X1: '=SUM(A1:A5)+A3' }, 'r', 2, -1).X1).toBe('=SUM(A1:A4)+#REF!');
    expect(shiftRefs({ X1: '=SUM(A2:A5)' }, 'r', 0, -3).X1).toBe('=SUM(A1:A2)');
    expect(shiftRefs({ X1: '=SUM(B2:B3)' }, 'c', 1, -1).X1).toBe('=SUM(#REF!)');
    expect(shiftCells({ A1: 1, A2: 2, A3: 3 }, 'r', 1, -1)).toEqual({ A1: 1, A2: 3 });
  });
  it('continues series', () => {
    const f = (s: string[], n: number) => continueSeries(s, n, (r, by) => shiftFormula(r, by, 0));
    expect(f(['1', '2'], 2)).toEqual(['3', '4']); expect(f(['5'], 2)).toEqual(['5', '5']); expect(f(['Item 1'], 2)).toEqual(['Item 2', 'Item 3']); expect(f(['Sat'], 2)).toEqual(['Sun', 'Mon']);
    expect(f(['2026-01-31'], 1)).toEqual(['2026-02-01']); expect(f(['=A1'], 2)).toEqual(['=A2', '=A3']); expect(f(['a', 'b'], 3)).toEqual(['a', 'b', 'a']);
  });
  it('reads and writes CSV exactly', () => {
    for (const t of ['a,b\nc,"d,""e"""\n', '\ufeffa;b\r\n"x\r\ny";2\r\n', 'a\tb\n1\t\n']) { const s = sniff(t); expect(formatTable(parseTable(t, s.delimiter), s)).toBe(t); }
    expect(parseTable('5" pipe,1', ',')).toEqual([['5" pipe', '1']]);
  });
  it('shows numbers', () => {
    expect(show('2024', 2024)).toBe('2024'); expect(show('1.50', 1.5)).toBe('1.50'); expect(show('=x', 1 / 3)).toBe('0.333333333333'); expect(show('5', 5, 'percent')).toMatch(/500/);
  });
});
