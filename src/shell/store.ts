import { create } from 'zustand';
import { addLayer } from '../kernel/router';

type Panel = 'spotlight' | 'launchpad' | 'quick' | 'center' | 'shortcuts' | 'shield' | 'about' | null;

export const useShell = create<{ panel: Panel; spotlightQuery: string; shielded: boolean }>(() => ({
  panel: null,
  spotlightQuery: '',
  shielded: false,
}));

addLayer({ isOpen: () => useShell.getState().panel !== null, close: () => shell.close() }, (fn) => useShell.subscribe(fn));

export const shell = {
  open(panel: Panel, query = '') {
    useShell.setState((s) => ({ panel: s.panel === panel && !query ? null : panel, spotlightQuery: query }));
  },
  close() {
    useShell.setState({ panel: null });
  },
};
