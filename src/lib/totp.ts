import { hmac } from '../kernel/crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Decode(input: string): Uint8Array {
  const s = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const c of s) {
    value = (value << 5) | B32.indexOf(c);
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}

export function validSecret(s: string) {
  const clean = s.toUpperCase().replace(/[\s-]/g, '');
  return clean.length >= 16 && /^[A-Z2-7]+=*$/.test(clean);
}

export type TotpAlgorithm = 'SHA-1' | 'SHA-256' | 'SHA-512';
export interface TotpConfig { secret: string; period: number; digits: number; algorithm: TotpAlgorithm }

/** RFC 6238 TOTP. The defaults (SHA-1, 6 digits, 30 s) are what Google Authenticator & co. use. */
export async function totp(secret: string, period = 30, digits = 6, t = Date.now(), algorithm: TotpAlgorithm = 'SHA-1'): Promise<string> {
  const key = base32Decode(secret);
  const counter = Math.floor(t / 1000 / period);
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setUint32(4, counter);
  new DataView(msg.buffer).setUint32(0, Math.floor(counter / 2 ** 32));
  const h = await hmac(algorithm, key, msg);
  const o = h[h.length - 1] & 15;
  const code = (((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 10 ** digits;
  return String(code).padStart(digits, '0');
}

/** Parse otpauth://totp/Label?secret=...&issuer=... URIs. Null when it isn't one we can generate codes for. */
export function parseOtpauth(uri: string): (TotpConfig & { issuer?: string; account?: string }) | null {
  try {
    const u = new URL(uri.trim());
    if (u.protocol !== 'otpauth:' || !/^otpauth:\/\/totp\//i.test(uri.trim())) return null;
    const secret = u.searchParams.get('secret')?.replace(/[\s-]/g, '').toUpperCase();
    if (!secret || !/^[A-Z2-7]+=*$/.test(secret)) return null;
    const algorithm = ({ SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' } as const)[(u.searchParams.get('algorithm') ?? 'SHA1').toUpperCase().replace('-', '') as 'SHA1'];
    const digits = Number(u.searchParams.get('digits') ?? 6), period = Number(u.searchParams.get('period') ?? 30);
    if (!algorithm || ![6, 7, 8].includes(digits) || !(period >= 5 && period <= 300)) return null;
    const label = decodeURIComponent(uri.trim().replace(/^otpauth:\/\/totp\/+/i, '').split('?')[0]);
    const colon = label.indexOf(':');
    const issuer = u.searchParams.get('issuer') ?? (colon > 0 ? label.slice(0, colon) : undefined);
    return { secret, algorithm, digits, period, issuer: issuer || undefined, account: label.slice(colon + 1).trim() || undefined };
  } catch {
    return null;
  }
}

/** How to generate codes for what someone entered: a plain secret or a full otpauth:// link. */
export function totpConfig(entry: string): TotpConfig | null {
  const link = parseOtpauth(entry);
  if (link) return link;
  return validSecret(entry) ? { secret: entry.toUpperCase().replace(/[\s-]/g, ''), period: 30, digits: 6, algorithm: 'SHA-1' } : null;
}

/** What to store: just the secret when everything else is standard, otherwise a link that keeps the details. */
export function normalizeTotp(entry: string): string {
  const c = totpConfig(entry);
  if (!c) return entry.trim();
  if (c.period === 30 && c.digits === 6 && c.algorithm === 'SHA-1') return c.secret;
  return `otpauth://totp/code?secret=${c.secret}&algorithm=${c.algorithm.replace('-', '')}&digits=${c.digits}&period=${c.period}`;
}
