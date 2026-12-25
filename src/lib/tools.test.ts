import { describe, expect, it, vi } from 'vitest';
// These functions work on plain text; the sanitizer needs a real browser and is checked there.
vi.mock('dompurify', () => ({ default: { addHook: () => {}, sanitize: (s: string) => s } }));
import { toggleTask, wikiLinks } from './markdown';
import { evaluate } from './calc';
import { evaluateInt, groupInt, rebase, showInt } from './intcalc';
import { convert, UNITS, unitText } from './units';
import { mergeData } from './merge';
import { floodFill } from './flood';
import { inspectImage, stripImage } from './imagemeta';
import { docShape, shortName } from './docshape';
import { normalizeTotp, parseOtpauth, totpConfig } from './totp';

describe('calculator', () => {
  it('treats percent the way pocket calculators do', () => {
    expect(evaluate('200+10%')).toBeCloseTo(220);
    expect(evaluate('200*10%')).toBeCloseTo(20);
  });
  it('never reaches into the language', () => {
    for (const bad of ['constructor', '__proto__', 'toString()', 'alert(1)', '1;2']) expect(() => evaluate(bad)).toThrow();
  });
});

describe('programmer calculator', () => {
  it('wraps like a processor', () => {
    expect(evaluateInt('127+1', 10, 8)).toBe(-128n);
    expect(showInt(evaluateInt('~0', 10, 16), 16, 16)).toBe('FFFF');
    expect(evaluateInt('FF', 16, 8)).toBe(-1n);
    expect(evaluateInt('1<<63', 10, 64)).toBe(-(2n ** 63n));
  });
  it('follows C precedence', () => {
    expect(evaluateInt('1|2&3^1', 10, 32)).toBe(3n);
    expect(evaluateInt('2+3*4<<1', 10, 32)).toBe(28n);
    expect(evaluateInt('-7/2', 10, 32)).toBe(-3n);
  });
  it('refuses what makes no sense', () => {
    for (const bad of ['1/0', '5%0', '12', '1<<-1', '(1', '1 1', '']) expect(() => evaluateInt(bad, bad === '12' ? 2 : 10, 32)).toThrow();
    expect(() => evaluateInt('('.repeat(5000), 10, 32)).toThrow();
  });
  it('converts what was typed between bases', () => {
    expect(rebase('255 & 15', 10, 16, 32)).toBe('FF & F');
    expect(groupInt('1234567', 10)).toBe('1,234,567');
    expect(groupInt('11110000', 2)).toBe('1111 0000');
  });
});

describe('units', () => {
  const unit = (g: string, id: string) => UNITS[g].find((u) => u.id === id)!;
  it('converts, including temperatures', () => {
    expect(convert(100, unit('Temperature', '°C'), unit('Temperature', '°F'))).toBeCloseTo(212);
    expect(convert(-40, unit('Temperature', '°F'), unit('Temperature', '°C'))).toBeCloseTo(-40);
    expect(convert(0, unit('Temperature', 'K'), unit('Temperature', '°C'))).toBeCloseTo(-273.15);
    expect(convert(1, unit('Length', 'mi'), unit('Length', 'km'))).toBeCloseTo(1.609344);
  });
  it('comes back to where it started for every pair', () => {
    for (const list of Object.values(UNITS)) for (const a of list) for (const b of list) expect(convert(convert(12.5, a, b), b, a)).toBeCloseTo(12.5, 6);
  });
  it('shows no rounding noise', () => {
    expect(unitText(0.1 + 0.2)).toBe((0.3).toLocaleString());
    expect(unitText(Infinity)).toBe('—');
  });
});

describe('merging a backup', () => {
  it('adds what is missing and keeps what is here', () => {
    const now = { events: [{ id: 'a', title: 'mine' }], tags: ['x'], theme: 'dark', nested: { a: 1 } };
    const old = { events: [{ id: 'a', title: 'theirs' }, { id: 'b', title: 'new' }], tags: ['x', 'y'], theme: 'light', nested: { a: 2, b: 3 } };
    expect(mergeData(now, old)).toEqual({ events: [{ id: 'a', title: 'mine' }, { id: 'b', title: 'new' }], tags: ['x', 'y'], theme: 'dark', nested: { a: 1, b: 3 } });
  });
  it('cannot be used to change prototypes', () => {
    mergeData({}, JSON.parse('{"__proto__":{"polluted":1}}'));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('bucket fill', () => {
  const canvas = (rows: string[]) => { const d = new Uint8ClampedArray(rows.length * rows[0].length * 4); rows.join('').split('').forEach((c, i) => d.set(c === '#' ? [0, 0, 0, 255] : [255, 255, 255, 255], i * 4)); return d; };
  it('stops at lines and reports the area it changed', () => {
    const d = canvas(['..#..', '..#..', '..#..']);
    expect(floodFill(d, 5, 3, 0, 0, [255, 0, 0, 255])).toEqual({ x: 0, y: 0, w: 2, h: 3 });
    expect([...d.slice(12, 16)]).toEqual([255, 255, 255, 255]);
  });
  it('finishes when the new color is close to the old one, and ignores clicks outside', () => {
    const d = canvas(['....', '....']);
    expect(floodFill(d, 4, 2, 1, 1, [250, 250, 250, 255])).toEqual({ x: 0, y: 0, w: 4, h: 2 });
    expect(floodFill(d, 4, 2, 9, 9, [0, 0, 0, 255])).toBeNull();
    expect(floodFill(d, 4, 2, 0, 0, [250, 250, 250, 255])).toBeNull();
  });
});

describe('hidden information in pictures', () => {
  const s = (t: string) => [...t].map((c) => c.charCodeAt(0));
  const seg = (m: number, body: number[]) => [0xff, m, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
  const exif = (o: number) => seg(0xe1, [...s('Exif\0\0'), ...s('MM'), 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0]);
  const scanData = [0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9];
  const jpeg = (...parts: number[][]) => new Uint8Array([0xff, 0xd8, ...parts.flat(), ...scanData]);
  const jfif = seg(0xe0, s('JFIF\0')), icc = seg(0xe2, s('ICC_PROFILE\0x'));
  it('removes it from JPEGs and keeps the picture and color profile bit for bit', () => {
    const b = jpeg(jfif, exif(1), icc, seg(0xfe, s('secret')));
    expect(inspectImage(b)).toEqual({ found: true, orientation: 1 });
    expect([...stripImage(b)!]).toEqual([...jpeg(jfif, icc)]);
  });
  it('does not turn a photo on its side', () => {
    const b = jpeg(exif(6));
    expect(inspectImage(b)).toEqual({ found: true, orientation: 6 });
    expect(stripImage(b)).toBeNull();
  });
  it('removes PNG text and WebP EXIF', () => {
    const chunk = (t: string, body: number[]) => [0, 0, 0, body.length, ...s(t), ...body, 0, 0, 0, 0];
    const png = (...c: number[][]) => new Uint8Array([0x89, ...s('PNG\r\n'), 0x1a, 10, ...c.flat(), ...chunk('IEND', [])]);
    expect([...stripImage(png(chunk('IHDR', [1]), chunk('tEXt', s('gps')), chunk('IDAT', [9])))!]).toEqual([...png(chunk('IHDR', [1]), chunk('IDAT', [9]))]);
    const riff = (t: string, body: number[]) => [...s(t), body.length, 0, 0, 0, ...body];
    const body = [...s('WEBP'), ...riff('VP8X', [0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0]), ...riff('EXIF', [1, 2])];
    const out = stripImage(new Uint8Array([...s('RIFF'), body.length, 0, 0, 0, ...body]))!;
    expect(out[20]).toBe(0);
    expect(out[4]).toBe(out.length - 8);
    expect(inspectImage(out)).toEqual({ found: false, orientation: 1 });
  });
  it('gives up on damaged files instead of guessing', () => {
    const b = jpeg(exif(1));
    for (let n = 0; n < b.length - scanData.length; n++) expect(stripImage(b.slice(0, n))).toBeNull();
    expect(stripImage(new Uint8Array(s('GIF89a')))).toBeNull();
  });
});

describe('document icons', () => {
  it('stay inside the page and never hold words', () => {
    const text = '# A heading that is rather long, longer than the page\n\nSome text\n- [ ] item\n```\ncode\n```\n'.repeat(20);
    for (const kind of ['markdown', 'code', 'text', 'sheet'] as Parameters<typeof docShape>[1][]) {
      const bars = docShape(text, kind);
      expect(bars.length).toBeGreaterThan(0);
      for (const b of bars) { expect(b.x).toBeGreaterThanOrEqual(7); expect(b.x + b.w).toBeLessThanOrEqual(43); expect(b.y + b.h).toBeLessThanOrEqual(48); }
      expect(JSON.stringify(bars)).not.toContain('heading');
    }
    expect(docShape('', 'text')).toEqual([]);
  });
  it('shorten names in the middle', () => {
    expect(shortName('Welcome.md')).toBe('Welcome.md');
    const n = shortName('A very long document name that goes on (2).pdf');
    expect([...n].length).toBeLessThanOrEqual(24);
    expect(n).toMatch(/…\(2\)\.pdf$|….*\(2\)\.pdf$/);
  });
});

describe('two-factor setup', () => {
  it('accepts links and plain secrets, and refuses what it cannot generate', () => {
    expect(parseOtpauth('otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&algorithm=SHA256&digits=8&period=60')).toMatchObject({ algorithm: 'SHA-256', digits: 8, period: 60 });
    expect(parseOtpauth('otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP')).toBeNull();
    expect(parseOtpauth('otpauth://totp/x?secret=not!valid')).toBeNull();
    expect(totpConfig('jbsw y3dp ehpk 3pxp')?.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(totpConfig('hello')).toBeNull();
  });
  it('stores a link only when the details matter', () => {
    expect(normalizeTotp('otpauth://totp/x?secret=JBSWY3DPEHPK3PXP')).toBe('JBSWY3DPEHPK3PXP');
    const kept = normalizeTotp('otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&digits=8');
    expect(totpConfig(kept)).toMatchObject({ secret: 'JBSWY3DPEHPK3PXP', digits: 8 });
  });
});

describe('checklists and links in notes', () => {
  it('ticks the right box, skipping code blocks', () => {
    const src = '- [ ] one\n```\n- [ ] not a box\n```\n> 1. [x] two\n- [ ] three';
    expect(toggleTask(src, 1)).toBe(src.replace('[x] two', '[ ] two'));
    expect(toggleTask(src, 2)).toBe(src.replace('[ ] three', '[x] three'));
    expect(toggleTask(src, 9)).toBe(src);
  });
  it('finds links to other notes', () => {
    expect(wikiLinks('See [[Ideas]] and [[Trip 2026|the trip]], not [[a\nb]]')).toEqual(['Ideas', 'Trip 2026']);
  });
});
