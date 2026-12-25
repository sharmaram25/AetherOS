import { describe, expect, it } from 'vitest';
import { totp, base32Decode, parseOtpauth } from './totp';
import { evaluate, tryEvaluate, fuzzy } from './calc';
import { normalize, resolve, isInside, extname, stem } from './path';
import { encrypt, decrypt, importAesKey, randomBytes, sealWithPassword, openWithPassword, utf8, fromUtf8 } from '../kernel/crypto';

describe('TOTP (RFC 6238 Appendix B, SHA-1)', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('T=%i → %s', async (t, code) => {
    expect(await totp(secret, 30, 8, t * 1000)).toBe(code);
  });
  it('decodes base32 and otpauth URIs', () => {
    expect(new TextDecoder().decode(base32Decode(secret))).toBe('12345678901234567890');
    expect(parseOtpauth('otpauth://totp/ACME:alice?secret=ABC&issuer=ACME')).toEqual({ secret: 'ABC', issuer: 'ACME', account: 'alice', algorithm: 'SHA-1', digits: 6, period: 30 });
  });
});

describe('AES-GCM primitives', () => {
  it('round-trips and binds associated data', async () => {
    const key = await importAesKey(randomBytes(32));
    const ct = await encrypt(key, utf8('hello'), utf8('slot-a'));
    expect(fromUtf8(await decrypt(key, ct, utf8('slot-a')))).toBe('hello');
    await expect(decrypt(key, ct, utf8('slot-b'))).rejects.toBeTruthy();
  });
  it('uses a fresh IV per encryption', async () => {
    const key = await importAesKey(randomBytes(32));
    const a = await encrypt(key, utf8('same')), b = await encrypt(key, utf8('same'));
    expect(a.slice(0, 12)).not.toEqual(b.slice(0, 12));
  });
  it('password sealing rejects the wrong password', async () => {
    const sealed = await sealWithPassword('right password', utf8('secret'));
    expect(fromUtf8(await openWithPassword('right password', sealed))).toBe('secret');
    await expect(openWithPassword('wrong password', sealed)).rejects.toBeTruthy();
  });
});

describe('calc (safe evaluator, no eval)', () => {
  it('handles precedence, implicit multiplication, functions and percent', () => {
    expect(evaluate('2 + 3 * 4')).toBe(14);
    expect(evaluate('2^3^2')).toBe(512);
    expect(evaluate('2pi')).toBeCloseTo(Math.PI * 2);
    expect(evaluate('sqrt(16) + max(1, 7, 3)')).toBe(11);
    expect(evaluate('50%')).toBe(0.5);
    expect(evaluate('5!')).toBe(120);
  });
  it('refuses code and plain words', () => {
    expect(() => evaluate('alert(1)')).toThrow();
    expect(tryEvaluate('hello world')).toBeNull();
    expect(tryEvaluate('constructor.constructor("x")()')).toBeNull();
  });
  it('fuzzy ranks exact > prefix > substring > subsequence', () => {
    expect(fuzzy('notes', 'Notes')).toBeGreaterThan(fuzzy('not', 'Notes'));
    expect(fuzzy('not', 'Notes')).toBeGreaterThan(fuzzy('ote', 'Notes'));
    expect(fuzzy('xyz', 'Notes')).toBe(-1);
  });
});

describe('paths', () => {
  it('normalizes and confines traversal', () => {
    expect(normalize('/home/../../etc//x/./y')).toBe('/etc/x/y');
    expect(resolve('/home/docs', '../a.txt')).toBe('/home/a.txt');
    expect(resolve('/x', '~/n.md')).toBe('/home/n.md');
    expect(isInside('/home/a', '/home')).toBe(true);
    expect(isInside('/homework', '/home')).toBe(false);
    expect(extname('archive.tar.GZ')).toBe('gz');
    expect(stem('.bashrc')).toBe('.bashrc');
  });
});
