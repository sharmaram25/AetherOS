/** Finds and removes hidden information in pictures (GPS position, camera, comments) without touching the image itself. */

export interface MetaReport { found: boolean; /** EXIF orientation, 1 when the image is stored upright. */ orientation: number }

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
const concat = (parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) { out.set(p, i); i += p.length; } return out; };

function orientationOf(tiff: Uint8Array): number {
  if (tiff.length < 14) return 1;
  const v = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const le = v.getUint16(0) === 0x4949;
  const ifd = v.getUint32(4, le);
  if (ifd + 2 > tiff.length) return 1;
  const n = v.getUint16(ifd, le);
  for (let i = 0; i < n; i++) {
    const at = ifd + 2 + i * 12;
    if (at + 12 > tiff.length) break;
    if (v.getUint16(at, le) === 0x0112) { const o = v.getUint16(at + 8, le); return o >= 1 && o <= 8 ? o : 1; }
  }
  return 1;
}

/** Splits a file into parts, marking which hold metadata. Null when it isn't a format we know or is damaged. */
function scan(b: Uint8Array): { parts: { data: Uint8Array; meta: boolean }[]; orientation: number; kind: 'jpeg' | 'png' | 'webp' } | null {
  const parts: { data: Uint8Array; meta: boolean }[] = [];
  let orientation = 1;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b[0] === 0xff && b[1] === 0xd8) {
    parts.push({ data: b.subarray(0, 2), meta: false });
    let i = 2;
    while (i + 4 <= b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; } // padding
      if (m === 0xda) { parts.push({ data: b.subarray(i), meta: false }); return { parts, orientation, kind: 'jpeg' }; }
      const end = i + 2 + v.getUint16(i + 2);
      if (end > b.length || end < i + 4) return null;
      // Kept: JFIF header (APP0), color profile (APP2) and Adobe color transform (APP14). They affect how it looks.
      const icc = m === 0xe2 && ascii(b, i + 4, 11) === 'ICC_PROFILE';
      const meta = m === 0xfe || (m >= 0xe1 && m <= 0xef && m !== 0xee && !icc);
      if (m === 0xe1 && ascii(b, i + 4, 4) === 'Exif') orientation = orientationOf(b.subarray(i + 10, end));
      parts.push({ data: b.subarray(i, end), meta });
      i = end;
    }
    return null;
  }
  if (b.length > 8 && ascii(b, 1, 3) === 'PNG') {
    parts.push({ data: b.subarray(0, 8), meta: false });
    let i = 8;
    while (i + 12 <= b.length) {
      const end = i + 12 + v.getUint32(i);
      if (end > b.length) return null;
      const type = ascii(b, i + 4, 4);
      if (type === 'eXIf') orientation = orientationOf(b.subarray(i + 8, end - 4));
      parts.push({ data: b.subarray(i, end), meta: ['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME'].includes(type) });
      i = end;
      if (type === 'IEND') return { parts, orientation, kind: 'png' };
    }
    return null;
  }
  if (b.length > 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    parts.push({ data: b.subarray(0, 12), meta: false });
    let i = 12;
    while (i + 8 <= b.length) {
      const size = v.getUint32(i + 4, true), end = Math.min(b.length, i + 8 + size + (size & 1));
      const type = ascii(b, i, 4);
      if (type === 'EXIF') { const d = b.subarray(i + 8, end); orientation = orientationOf(ascii(d, 0, 4) === 'Exif' ? d.subarray(6) : d); }
      parts.push({ data: b.subarray(i, end), meta: type === 'EXIF' || type === 'XMP ' });
      i = end;
    }
    return { parts, orientation, kind: 'webp' };
  }
  return null;
}

/** What a picture carries besides the picture. Null when the format can't be checked. */
export function inspectImage(b: Uint8Array): MetaReport | null {
  const s = scan(b);
  return s && { found: s.parts.some((p) => p.meta), orientation: s.orientation };
}

/**
 * The same picture without its hidden information, bit for bit. Null when that isn't possible:
 * an unknown format, or a photo stored sideways that relies on its metadata to be shown upright.
 */
export function stripImage(b: Uint8Array): Uint8Array | null {
  const s = scan(b);
  if (!s) return null;
  if (!s.parts.some((p) => p.meta)) return b;
  if (s.orientation !== 1) return null;
  const out = concat(s.parts.filter((p) => !p.meta).map((p) => p.data));
  if (s.kind === 'webp') {
    new DataView(out.buffer).setUint32(4, out.length - 8, true);
    if (ascii(out, 12, 4) === 'VP8X') out[20] &= ~0x0c; // the header's "has EXIF" and "has XMP" flags
  }
  return out;
}
