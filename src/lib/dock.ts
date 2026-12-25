/**
 * Dock geometry. Everything is derived from the dock's *resting* layout, so magnification never
 * feeds back into itself, and the spot under the pointer stays under the pointer while icons grow.
 */
export interface DockShape { slots: ('icon' | 'line')[]; size: number; zoom: number }
export interface DockLayout {
  sizes: number[];
  /** Start of each slot along the dock, relative to the first one. */
  starts: number[];
  length: number;
  /** How far to nudge the (centred) dock so the pointed-at spot doesn't move. */
  shift: number;
}

export const GAP = 6, LINE = 9;
const REACH = 2.7; // icons this many sizes away from the pointer still react

/** `at` is the pointer's position along the resting dock; `strength` runs from 0 (off) to 1. */
export function dockLayout({ slots, size, zoom }: DockShape, at: number, strength: number): DockLayout {
  const rest = (k: 'icon' | 'line') => (k === 'icon' ? size : LINE);
  const reach = size * REACH;
  const sizes: number[] = [], starts: number[] = [];
  let a = 0, b = 0;            // resting and magnified cursors
  let mapped: number | null = null;
  const length0 = slots.reduce((n, k) => n + rest(k), 0) + GAP * Math.max(0, slots.length - 1);
  const p = Math.max(0, Math.min(length0, at));
  for (const k of slots) {
    const w = rest(k), d = Math.abs(p - (a + w / 2));
    const bump = k === 'icon' && strength > 0 && d < reach ? Math.cos((d / reach) * (Math.PI / 2)) ** 2 : 0;
    const s = w + size * (zoom - 1) * bump * strength;
    if (mapped === null && p <= a + w) mapped = p < a ? b - (a - p) : b + ((p - a) / w) * s;
    sizes.push(s);
    starts.push(b);
    a += w + GAP;
    b += s + GAP;
  }
  const length = Math.max(0, b - GAP);
  const shift = strength > 0 && mapped !== null ? p - length0 / 2 - (mapped - length / 2) : 0;
  return { sizes, starts, length, shift };
}

const MIN = 24;

/** How many icons fit into `room` pixels at the smallest size. */
export const mostIcons = (room: number) => Math.floor((room + GAP) / (MIN + GAP));

/** Largest icon size that still fits `slots` into `room` pixels. */
export function fitDock(slots: DockShape['slots'], wanted: number, room: number) {
  const icons = slots.filter((s) => s === 'icon').length;
  const fixed = (slots.length - icons) * LINE + GAP * (slots.length - 1);
  return Math.max(MIN, Math.min(wanted, Math.floor((room - fixed) / Math.max(1, icons))));
}
