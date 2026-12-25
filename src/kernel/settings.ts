import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type ThemePref = 'dark' | 'light' | 'auto';
export type DockAutohide = 'never' | 'maximized' | 'overlap' | 'always';
export type DockPosition = 'bottom' | 'left' | 'right';
export type DesktopSort = 'free' | 'name' | 'kind' | 'modified';

export interface Settings {
  userName: string;
  avatar: string;
  avatarColor: string;
  theme: ThemePref;
  accent: string;
  wallpaper: string;
  animatedWallpaper: boolean;
  blur: boolean;
  reducedMotion: boolean;
  /** The user's preference on top of the automatic display scale. */
  uiScale: number;
  use24h: boolean;
  showSeconds: boolean;

  dockSize: number;
  dockMagnify: boolean;
  /** How large the icon under the pointer grows, as a multiple of its size. */
  dockZoom: number;
  dockPosition: DockPosition;
  dockAutohide: DockAutohide;
  pinned: string[];

  showDesktopIcons: boolean;
  showWidgets: boolean;
  restoreSession: boolean;

  autoLockMinutes: number;
  lockOnHide: boolean;
  privacyShield: boolean;
  clipboardClearSeconds: number;
  stripMetadata: boolean;
  confirmExternalLinks: boolean;

  dnd: boolean;
  sounds: boolean;
  tourDone: boolean;

  /** 0 = off, up to 1 = warmest. */
  nightLight: number;
  desktopSort: DesktopSort;
  /** Hand-placed desktop icons: path → grid cell. */
  desktopLayout: Record<string, { c: number; r: number }>;
}

export const ACCENTS = ['#6d7cff', '#8b5cf6', '#ec4899', '#f43f5e', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#06b6d4', '#3b82f6', '#94a3b8'];

export const DEFAULT_PINNED = ['files', 'notes', 'code', 'terminal', 'keychain', 'calendar', 'tasks', 'photos', 'cortex', 'store', 'settings'];

export const DEFAULT_SETTINGS: Settings = {
  userName: 'Aether User',
  avatar: '',
  avatarColor: '#6d7cff',
  theme: 'dark',
  accent: '#6d7cff',
  wallpaper: 'aurora',
  animatedWallpaper: true,
  blur: true,
  reducedMotion: false,
  uiScale: 1,
  use24h: false,
  showSeconds: false,
  dockSize: 52,
  dockMagnify: true,
  dockZoom: 1.6,
  dockPosition: 'bottom',
  dockAutohide: 'maximized',
  pinned: DEFAULT_PINNED,
  showDesktopIcons: true,
  showWidgets: true,
  restoreSession: true,
  autoLockMinutes: 15,
  lockOnHide: false,
  privacyShield: false,
  clipboardClearSeconds: 45,
  stripMetadata: true,
  confirmExternalLinks: true,
  dnd: false,
  sounds: true,
  tourDone: false,
  nightLight: 0,
  desktopSort: 'name',
  desktopLayout: {},
};

const CHOICES: Partial<Record<keyof Settings, readonly unknown[]>> = {
  theme: ['dark', 'light', 'auto'],
  dockAutohide: ['never', 'maximized', 'overlap', 'always'],
  dockPosition: ['bottom', 'left', 'right'],
  desktopSort: ['free', 'name', 'kind', 'modified'],
};
const RANGES: Partial<Record<keyof Settings, [number, number]>> = {
  uiScale: [0.7, 2], dockSize: [36, 72], dockZoom: [1.1, 2.2], autoLockMinutes: [0, 1440], clipboardClearSeconds: [0, 3600], nightLight: [0, 1],
};
const HEX = /^#[0-9a-f]{6}$/i;

/**
 * Keep only known settings with sane values. Used for anything we didn't just produce ourselves:
 * restored backups and whatever is sitting in localStorage. Accent colors reach CSS, so they are
 * checked strictly.
 */
export function sanitizeSettings(input: unknown): Partial<Settings> {
  const out: Record<string, unknown> = {};
  if (!input || typeof input !== 'object') return out;
  const src = input as Record<string, unknown>;
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    if (!Object.hasOwn(src, key)) continue;
    const v = src[key], def = DEFAULT_SETTINGS[key];
    if (CHOICES[key]) { if (CHOICES[key]!.includes(v)) out[key] = v; continue; }
    if (key === 'accent' || key === 'avatarColor') { if (typeof v === 'string' && HEX.test(v)) out[key] = v; continue; }
    if (key === 'pinned') { if (Array.isArray(v)) out[key] = [...new Set(v.filter((x) => typeof x === 'string'))].slice(0, 40); continue; }
    if (key === 'desktopLayout') {
      if (v && typeof v === 'object') out[key] = Object.fromEntries(Object.entries(v).filter(([, p]) => Number.isInteger((p as { c?: number })?.c) && Number.isInteger((p as { r?: number })?.r)).slice(0, 500));
      continue;
    }
    if (typeof v !== typeof def) continue;
    if (typeof v === 'number') {
      const [lo, hi] = RANGES[key] ?? [-Infinity, Infinity];
      if (Number.isFinite(v)) out[key] = Math.min(hi, Math.max(lo, v));
    } else out[key] = typeof v === 'string' ? v.slice(0, 500) : v;
  }
  return out;
}

interface SettingsStore extends Settings {
  set: (patch: Partial<Settings>) => void;
  reset: () => void;
}

export const useSettings = create<SettingsStore>()(
  persist(
    (set) => ({
      ...DEFAULT_SETTINGS,
      set: (patch) => set(patch),
      reset: () => set(DEFAULT_SETTINGS),
    }),
    { name: 'aether.settings', version: 2, merge: (saved, current) => ({ ...current, ...sanitizeSettings(saved) }) },
  ),
);

export const settings = () => useSettings.getState();
