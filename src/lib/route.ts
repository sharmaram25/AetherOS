/**
 * Addresses. The URL names an app and, where it helps, a page inside it: `#/settings/privacy`.
 *
 * Two rules keep this safe. Nothing personal goes in the address — no paths, titles or searches —
 * because the browser writes its history to disk unencrypted and may sync it. And an address can
 * only *open* things: links from elsewhere can never carry a command, a prompt or a file.
 */
export interface Route { app: string; slug?: string }

interface PageRule { /** The window data key that selects the page. */ key: string; ok: (slug: string) => boolean }
const oneOf = (...v: string[]) => (s: string) => v.includes(s);
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

export const PAGES: Record<string, PageRule> = {
  settings: { key: 'page', ok: oneOf('profile', 'appearance', 'desktop', 'privacy', 'notifications', 'storage', 'accessibility', 'keyboard', 'about') },
  shield: { key: 'tab', ok: oneOf('overview', 'monitor', 'permissions', 'activity', 'network', 'encryption') },
  clock: { key: 'tab', ok: oneOf('world', 'alarm', 'stopwatch', 'timer', 'focus') },
  store: { key: 'tab', ok: oneOf('discover', 'installed', 'dev') },
  calendar: { key: 'date', ok: isDay },
};

export function formatRoute(r: Route | null): string {
  if (!r) return '#/';
  const slug = r.slug && PAGES[r.app]?.ok(r.slug) ? `/${r.slug}` : '';
  return `#/${encodeURIComponent(r.app).replace(/%3A/gi, ':')}${slug}`;
}

/** `null` = the desktop; `undefined` = not an address we understand. */
export function parseRoute(hash: string, known: (app: string) => boolean): Route | null | undefined {
  const raw = hash.replace(/^#?\/*/, '').replace(/\/+$/, '');
  if (!raw) return null;
  if (raw.length > 200) return undefined;
  let parts: string[];
  try { parts = raw.split(/[?&]/)[0].split('/').map(decodeURIComponent); } catch { return undefined; }
  const app = parts[0].trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9:_.-]*$/.test(app) || !known(app)) return undefined;
  // An unknown page still leads to the right app.
  const slug = parts[1]?.toLowerCase();
  return slug && parts.length === 2 && Object.hasOwn(PAGES, app) && PAGES[app].ok(slug) ? { app, slug } : { app };
}

/** The window data that shows a route's page. */
export const routeData = (r: Route) => (r.slug ? { [PAGES[r.app].key]: r.slug } : undefined);
