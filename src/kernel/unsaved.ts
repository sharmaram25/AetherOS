import { useEffect, useRef } from 'react';
import { setCloseGuard, setDirty, type Win } from './windows';
import { dialog } from './dialog';
import { onBeforeLock, useSession } from './session';
import { notify } from './notify';
import { loadAppData, setAppData } from './appdata';

/** What was kept while locking. Locking clears all notices, so the news waits in the vault for the next unlock. */
interface Kept { appId: string; where: string }
useSession.subscribe((s, p) => {
  if (s.phase !== 'desktop' || p.phase === 'desktop') return;
  void loadAppData<Kept[]>('kept', []).then((list) => {
    if (!list.length) return;
    setAppData<Kept[]>('kept', []);
    for (const k of list.slice(0, 3)) notify({ appId: k.appId, title: 'Your work was kept', body: `Saved to ${k.where} when AetherOS locked.` });
  });
});

/**
 * Everything a window with a document needs so that work can't be lost by accident: asking before
 * it closes, warning before the page is left, and keeping a copy when AetherOS locks itself.
 */
export function useUnsaved(win: Win, o: {
  dirty: boolean;
  name: string;
  /** Resolves to false if the user backed out (say, from choosing a file name). */
  save: () => Promise<boolean>;
  /** Save without asking anything. Returns what was kept, for the notice. */
  rescue: () => Promise<string | void>;
}) {
  const ref = useRef(o);
  ref.current = o;
  useEffect(() => { setDirty(win.id, o.dirty); }, [win.id, o.dirty]);
  useEffect(() => {
    setCloseGuard(win.id, async () => {
      const { dirty, name, save } = ref.current;
      if (!dirty) return true;
      const answer = await dialog.unsaved(name);
      return answer === 'discard' || (answer === 'save' && await save());
    });
    const off = onBeforeLock(async () => {
      if (!ref.current.dirty) return;
      const kept = await ref.current.rescue();
      if (kept) setAppData<Kept[]>('kept', (l) => [...l, { appId: win.appId, where: kept }], []);
    });
    return () => { setCloseGuard(win.id, null); setDirty(win.id, false); off(); };
  }, [win.id, win.appId]);
}
