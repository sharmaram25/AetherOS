/** File actions shared by Files, the Desktop and the Dock, so they behave the same everywhere. */
import { create } from 'zustand';
import { vfs, type FsNode } from '../kernel/vfs';
import { dialog } from '../kernel/dialog';
import { notify, toast, toastUndo } from '../kernel/notify';
import { useSettings } from '../kernel/settings';
import { sealWithPassword } from '../kernel/crypto';
import { sound } from '../lib/sound';
import { basename, dirname, isInside, join, prettyPath, validName, HOME, TRASH } from '../lib/path';

export const DRAG_MIME = 'application/x-aether-paths';

export const plural = (n: number, one = 'item') => `${n} ${one}${n === 1 ? '' : 's'}`;

/* ---------- Drag payload ---------- */
export function setDragPaths(e: React.DragEvent, paths: string[]) {
  e.dataTransfer.setData(DRAG_MIME, JSON.stringify(paths));
  e.dataTransfer.effectAllowed = 'copyMove';
  if (paths.length > 1) {
    const ghost = document.createElement('div');
    ghost.className = 'drag-count';
    ghost.textContent = plural(paths.length);
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, -12, -8);
    setTimeout(() => ghost.remove());
  }
}
export const hasDragPaths = (e: React.DragEvent) => e.dataTransfer.types.includes(DRAG_MIME);
export function getDragPaths(e: React.DragEvent): string[] {
  try {
    const v: unknown = JSON.parse(e.dataTransfer.getData(DRAG_MIME));
    return Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string' && vfs.exists(p)) : [];
  } catch { return []; }
}

/* ---------- Clipboard ---------- */
export const useFileClipboard = create<{ mode: 'copy' | 'cut'; paths: string[] }>(() => ({ mode: 'copy', paths: [] }));

export function clip(mode: 'copy' | 'cut', paths: string[]) {
  if (!paths.length) return;
  useFileClipboard.setState({ mode, paths });
  toast(`${mode === 'copy' ? 'Copied' : 'Cut'} ${plural(paths.length)}`);
}

/** Paste into `dir`; returns the new paths. */
export async function paste(dir: string): Promise<string[]> {
  const { mode, paths } = useFileClipboard.getState();
  const live = paths.filter((p) => vfs.exists(p));
  if (!live.length) return [];
  if (mode === 'copy') return copyInto(live, dir);
  useFileClipboard.setState({ paths: [] });
  return moveInto(live, dir);
}

/* ---------- Operations ---------- */

/** Drop anything already contained in another selected folder, so it isn't handled twice. */
const topLevel = (paths: string[]) => paths.filter((p) => !paths.some((q) => q !== p && isInside(p, q)));

async function each(paths: string[], fn: (p: string) => Promise<string | null>) {
  const done: string[] = [];
  for (const p of topLevel(paths)) {
    try { const r = await fn(p); if (r) done.push(r); } catch (e) { toast((e as Error).message, 'error'); }
  }
  return done;
}

export async function moveInto(paths: string[], dir: string): Promise<string[]> {
  if (dir === TRASH) return trashWithUndo(paths);
  const undo: [string, string][] = [];
  const out = await each(paths, async (p) => {
    if (p === dir || dirname(p) === dir) return null;
    const to = await vfs.move(p, vfs.uniquePath(dir, basename(p)));
    undo.push([to, p]);
    return to;
  });
  if (out.length) {
    toastUndo(`Moved ${plural(out.length)} to ${basename(dir) === 'home' ? 'Home' : basename(dir)}`, async () => {
      await each(undo.map(([to]) => to), async (to) => {
        const from = undo.find(([t]) => t === to)![1];
        return vfs.move(to, vfs.uniquePath(dirname(from), basename(from)));
      });
    });
  }
  return out;
}

export function copyInto(paths: string[], dir: string) {
  return each(paths, async (p) => {
    if (dir === p || isInside(dir, p)) throw new Error('Cannot copy a folder into itself');
    return vfs.copy(p, vfs.uniquePath(dir, basename(p)));
  });
}

export const duplicate = (paths: string[]) => each(paths, (p) => vfs.copy(p, vfs.uniquePath(dirname(p), basename(p))));

export async function trashWithUndo(paths: string[]): Promise<string[]> {
  const inTrash = paths.filter((p) => isInside(p, TRASH));
  if (inTrash.length) { await deleteForever(inTrash); return []; }
  const moved = await vfs.trash(topLevel(paths));
  if (moved.length) {
    if (useSettings.getState().sounds) sound('trash');
    toastUndo(`Moved ${plural(moved.length)} to Trash`, async () => { for (const p of moved) await vfs.restore(p); });
  }
  return moved;
}

export async function deleteForever(paths: string[]): Promise<boolean> {
  if (!paths.length) return false;
  const ok = await dialog.confirm({
    title: paths.length === 1 ? `Delete “${basename(paths[0])}” forever?` : `Delete ${plural(paths.length)} forever?`,
    message: 'Its encrypted contents and version history are erased. This cannot be undone.', confirmLabel: 'Delete', danger: true,
  });
  if (ok) await vfs.deletePermanent(paths);
  return ok;
}

export const nameProblem = (dir: string, current?: string) => (v: string) =>
  validName(v) ?? (v !== current && vfs.exists(join(dir, v)) ? 'That name is already taken' : null);

/** Rename in place, keeping the item's spot on the desktop. */
export async function renameItem(n: FsNode, name: string): Promise<string | null> {
  try {
    const np = await vfs.rename(n.path, name);
    const { desktopLayout, wallpaper, set } = useSettings.getState();
    if (desktopLayout[n.path]) { const { [n.path]: cell, ...rest } = desktopLayout; set({ desktopLayout: { ...rest, [np]: cell } }); }
    if (wallpaper === `custom:${n.path}`) set({ wallpaper: `custom:${np}` });
    return np;
  } catch (e) { toast((e as Error).message, 'error'); return null; }
}

export async function sealFile(n: FsNode) {
  const pw = await dialog.prompt({ title: `Seal “${n.name}”`, message: 'Creates a password-encrypted copy you can safely share or store anywhere. Anyone with the password can open it.', password: true, label: 'Password (min 8 characters)', confirmLabel: 'Continue', validate: (v) => (v.length < 8 ? 'At least 8 characters' : null) });
  if (!pw) return;
  const again = await dialog.prompt({ title: 'Confirm password', message: 'There is no way to recover a sealed file if this password is lost.', password: true, confirmLabel: 'Seal', validate: (v) => (v !== pw ? 'Passwords do not match' : null) });
  if (!again) return;
  try {
    const sealed = await sealWithPassword(pw, await vfs.readBytes(n.path));
    const dest = vfs.uniquePath(dirname(n.path), n.name + '.sealed');
    await vfs.writeText(dest, JSON.stringify({ ...sealed, name: n.name }), 'application/x-aether-sealed');
    notify({ appId: 'files', title: 'File sealed', body: `${prettyPath(dest)} · AES-256-GCM`, tone: 'success' });
  } catch (e) { toast((e as Error).message, 'error'); }
}

export { HOME };
