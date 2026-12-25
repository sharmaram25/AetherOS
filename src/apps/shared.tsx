import { useCallback } from 'react';
import { dialog } from '../kernel/dialog';
import { useSettings } from '../kernel/settings';
import { getApp } from '../kernel/registry';
import { wm } from '../kernel/windows';
import { parseRoute, routeData } from '../lib/route';

/** Confirm before leaving the private environment. */
export async function openExternal(url: string) {
  let u: URL;
  try { u = new URL(url); } catch { return; }
  if (!['http:', 'https:', 'mailto:'].includes(u.protocol)) return;
  if (useSettings.getState().confirmExternalLinks) {
    const ok = await dialog.confirm({
      title: 'Open external link?',
      message: `${u.href}\n\nThis opens a new browser tab outside AetherOS. The site will see your IP address. No referrer is sent.`,
      confirmLabel: 'Open link',
    });
    if (!ok) return;
  }
  window.open(u.href, '_blank', 'noopener,noreferrer');
}

/** Handles clicks on links in documents: `#/app/page` opens that app, anything else asks first. */
export function useLinkGuard() {
  return useCallback((e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a) return;
    const href = a.getAttribute('href');
    if (!href) return;
    e.preventDefault();
    if (href.startsWith('#')) {
      // Same rules as the address bar: a link can open an app or a page, and nothing more.
      const to = href.startsWith('#/') ? parseRoute(href, (id) => { const app = getApp(id); return !!app && !app.hidden; }) : null;
      if (to) wm.open(to.app, routeData(to));
      return;
    }
    void openExternal(href);
  }, []);
}
