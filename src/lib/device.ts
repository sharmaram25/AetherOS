/**
 * AetherOS is a desktop: it needs a mouse or trackpad and room for windows. This tells computers
 * from everything else before any of the real code is downloaded.
 */
export interface DeviceSigns {
  ua: string;
  platform: string;
  touchPoints: number;
  /** The main pointer is a finger. */
  coarse: boolean;
  /** A mouse, trackpad or pen is available too. */
  anyFine: boolean;
  /** The shorter side of the screen, in CSS pixels. */
  shortSide: number;
}

/**
 * `mobile`: a phone or tablet. `touch`: only a finger to work with right now, like a convertible
 * laptop without its keyboard; that can change at any moment.
 */
export type Device = 'computer' | 'mobile' | 'touch';

export function deviceOf(s: DeviceSigns): Device {
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(s.ua)) return 'mobile';
  if (s.platform === 'MacIntel' && s.touchPoints > 1) return 'mobile'; // iPads say they are Macs; no Mac has a touch screen
  if (!s.coarse) return 'computer';
  if (s.shortSide > 0 && s.shortSide < 600) return 'mobile'; // a phone asking for the desktop site
  return s.anyFine ? 'computer' : 'touch';
}

export const device = (): Device => deviceOf({
  ua: navigator.userAgent,
  platform: navigator.platform,
  touchPoints: navigator.maxTouchPoints,
  coarse: matchMedia('(pointer: coarse)').matches,
  anyFine: matchMedia('(any-pointer: fine)').matches,
  shortSide: Math.min(screen.width, screen.height),
});

/** Calls back whenever a mouse or keyboard is attached or removed. */
export function onPointersChange(fn: () => void): () => void {
  const queries = ['(pointer: coarse)', '(any-pointer: fine)'].map((q) => matchMedia(q));
  queries.forEach((q) => q.addEventListener('change', fn));
  return () => queries.forEach((q) => q.removeEventListener('change', fn));
}
