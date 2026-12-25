/** The front door: computers get the desktop, phones and tablets a short explanation. */
import './index.css';
import { device, onPointersChange } from './lib/device';

const root = document.getElementById('root')!;

function failed(e: unknown) {
  console.error('[start]', e);
  const box = document.createElement('div'), title = document.createElement('p'), again = document.createElement('button');
  box.setAttribute('role', 'alert');
  box.className = 'fixed inset-0 flex flex-col items-center justify-center gap-4 p-8 text-center text-[15px]';
  title.textContent = 'AetherOS couldn’t be loaded. Check your connection, then try again.';
  again.textContent = 'Try again';
  again.className = 'h-10 px-5 rounded-xl bg-accent text-accent-fg font-medium';
  again.onclick = () => location.reload();
  box.append(title, again);
  root.replaceChildren(box);
}

async function open() {
  const kind = device();
  if (kind === 'computer') { await import('./start'); return; }
  const { showDesktopOnly } = await import('./shell/desktopOnly');
  const close = showDesktopOnly(root, kind);
  const stop = onPointersChange(() => {
    if (device() !== 'computer') return;
    stop();
    close();
    import('./start').catch(failed);
  });
}

open().catch(failed);
