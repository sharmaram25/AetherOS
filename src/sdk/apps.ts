import { vfs } from '../kernel/vfs';
import { useExtApps, type ExtManifest } from '../kernel/registry';
import { APPS_DIR } from '../lib/path';
import { forgetApp, type Perm } from '../kernel/privacy';
import { dropAppData } from '../kernel/appdata';
import { useSettings } from '../kernel/settings';
import { wm } from '../kernel/windows';

const VALID_PERMS: Perm[] = ['notifications', 'clipboard', 'files', 'storage', 'camera', 'microphone', 'location'];

export function validateManifest(raw: unknown): ExtManifest {
  const m = raw as Partial<ExtManifest>;
  if (!m || typeof m !== 'object') throw new Error('Manifest must be a JSON object');
  if (!m.id || !/^[a-z0-9][a-z0-9-]{1,40}$/.test(m.id)) throw new Error('Manifest "id" must be lowercase letters, numbers and dashes');
  if (!m.name || typeof m.name !== 'string') throw new Error('Manifest needs a "name"');
  if (!m.html || typeof m.html !== 'string') throw new Error('Manifest needs an "html" string');
  const permissions = (Array.isArray(m.permissions) ? m.permissions : []).filter((p): p is Perm => VALID_PERMS.includes(p as Perm));
  return {
    id: m.id, name: m.name.trim().slice(0, 40) || m.id, description: text(m.description, 200), author: text(m.author, 60), version: text(m.version, 20),
    icon: typeof m.icon === 'string' && m.icon ? [...m.icon].slice(0, 2).join('') : '🧩',
    color: typeof m.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(m.color) ? m.color : '#6366f1',
    permissions, width: clamp(m.width, 320, 1600, 720), height: clamp(m.height, 240, 1200, 520), html: m.html, builtin: m.builtin,
  };
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const clamp = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d);

const pathFor = (id: string) => `${APPS_DIR}/${id}.aetherapp`;

export async function loadInstalledApps() {
  const apps: Record<string, Omit<ExtManifest, 'html'> & { path: string }> = {};
  for (const n of vfs.list(APPS_DIR)) {
    if (!n.name.endsWith('.aetherapp')) continue;
    try {
      const { html: _html, ...meta } = validateManifest(JSON.parse(await vfs.readText(n.path)));
      apps[meta.id] = { ...meta, path: n.path };
    } catch (e) {
      console.warn('[sdk] invalid app', n.path, e);
    }
  }
  useExtApps.setState({ apps });
}

export async function installApp(manifest: ExtManifest) {
  const m = validateManifest(manifest);
  await vfs.writeText(pathFor(m.id), JSON.stringify(m, null, 2), 'application/x-aether-app');
  const { html: _h, ...meta } = m;
  useExtApps.setState((s) => ({ apps: { ...s.apps, [m.id]: { ...meta, path: pathFor(m.id) } } }));
  return m;
}

/** Remove an app and everything it left behind: windows, private storage, permissions, dock pin. */
export async function uninstallApp(id: string) {
  const appId = `ext:${id}`;
  wm.appWindows(appId).forEach((w) => wm.close(w.id, true));
  dropAppData(`ext.${id}`);
  forgetApp(appId);
  const { pinned, set } = useSettings.getState();
  if (pinned.includes(appId)) set({ pinned: pinned.filter((p) => p !== appId) });
  await vfs.deletePermanent([pathFor(id), `/System/AppData/ext.${id}.json`]);
  useExtApps.setState((s) => {
    const { [id]: _gone, ...rest } = s.apps;
    return { apps: rest };
  });
}

export async function readManifest(id: string): Promise<ExtManifest | null> {
  try {
    return validateManifest(JSON.parse(await vfs.readText(pathFor(id))));
  } catch {
    return null;
  }
}
