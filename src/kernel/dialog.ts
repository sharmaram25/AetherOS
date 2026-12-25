import { create } from 'zustand';
import { randomId } from './crypto';

export interface ConfirmOpts { title: string; message?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean; requireText?: string }
export interface PromptOpts { title: string; message?: string; label?: string; value?: string; placeholder?: string; password?: boolean; confirmLabel?: string; validate?: (v: string) => string | null; selectStem?: boolean }
export interface PickOpts { title?: string; mode: 'open' | 'save' | 'folder'; startDir?: string; extensions?: string[]; defaultName?: string; multiple?: boolean }
export interface ChoiceOpts { title: string; message?: string; choices: { id: string; label: string; variant?: 'primary' | 'secondary' | 'danger' }[]; cancelLabel?: string }
export interface PermissionOpts { appId: string; appName: string; perm: string; reason?: string }

type DialogSpec =
  | { kind: 'confirm'; opts: ConfirmOpts }
  | { kind: 'prompt'; opts: PromptOpts }
  | { kind: 'alert'; opts: ConfirmOpts }
  | { kind: 'pick'; opts: PickOpts }
  | { kind: 'choice'; opts: ChoiceOpts }
  | { kind: 'permission'; opts: PermissionOpts };

export type Dialog = DialogSpec & { id: string; resolve: (v: any) => void };

export const useDialogs = create<{ stack: Dialog[] }>(() => ({ stack: [] }));

function push<T>(spec: DialogSpec): Promise<T> {
  return new Promise<T>((resolve) => {
    const id = randomId(8);
    let settled = false;
    const d = { ...spec, id, resolve: (v: T) => { if (settled) return; settled = true; useDialogs.setState((s) => ({ stack: s.stack.filter((x) => x.id !== id) })); resolve(v); } } as Dialog;
    useDialogs.setState((s) => ({ stack: [...s.stack, d] }));
  });
}

/** Answer a dialog with its safe, do-nothing outcome. */
export function cancelDialog(d: Dialog) {
  d.resolve(d.kind === 'confirm' ? false : d.kind === 'permission' ? 'deny' : null);
}

export const dialog = {
  confirm: (opts: ConfirmOpts) => push<boolean>({ kind: 'confirm', opts }),
  alert: (opts: ConfirmOpts) => push<void>({ kind: 'alert', opts }),
  prompt: (opts: PromptOpts) => push<string | null>({ kind: 'prompt', opts }),
  pick: (opts: PickOpts) => push<string | string[] | null>({ kind: 'pick', opts }),
  open: (opts: Omit<PickOpts, 'mode'> = {}) => push<string | null>({ kind: 'pick', opts: { ...opts, mode: 'open' } }),
  save: (opts: Omit<PickOpts, 'mode'> = {}) => push<string | null>({ kind: 'pick', opts: { ...opts, mode: 'save' } }),
  folder: (opts: Omit<PickOpts, 'mode'> = {}) => push<string | null>({ kind: 'pick', opts: { ...opts, mode: 'folder' } }),
  permission: (opts: PermissionOpts) => push<'once' | 'always' | 'deny'>({ kind: 'permission', opts }),
  /** Several ways forward. Resolves to the chosen id, or null when cancelled. */
  choice: (opts: ChoiceOpts) => push<string | null>({ kind: 'choice', opts }),
  /** The standard "you have unsaved work" question. Escape always means "keep editing". */
  unsaved: (name: string) => push<'save' | 'discard' | null>({
    kind: 'choice',
    opts: {
      title: `Save changes to “${name}”?`, message: "Your changes will be lost if you don't save them.",
      choices: [{ id: 'discard', label: "Don't save", variant: 'danger' }, { id: 'save', label: 'Save', variant: 'primary' }],
    },
  }),
  dismissAll() {
    useDialogs.getState().stack.forEach(cancelDialog);
  },
};
