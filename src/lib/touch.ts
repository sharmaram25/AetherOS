/**
 * Long-press opens context menus everywhere. Android does this by itself; iOS never fires
 * `contextmenu`, so we send the event it leaves out.
 */
export function startLongPress() {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let x = 0, y = 0;
  let swallow = false;
  const stop = () => { if (timer) { clearTimeout(timer); timer = null; } };
  window.addEventListener('pointerdown', (e) => {
    stop();
    swallow = false;
    if (e.pointerType !== 'touch' || !e.isPrimary) return;
    const target = e.target as HTMLElement;
    if (target.closest?.('input, textarea, [contenteditable="true"], .cm-editor, .allow-native-menu')) return;
    x = e.clientX; y = e.clientY;
    timer = setTimeout(() => {
      timer = null;
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 2 });
      target.dispatchEvent(ev);
      swallow = ev.defaultPrevented; // lifting the finger must not also click
    }, 550);
  }, true);
  window.addEventListener('pointermove', (e) => { if (timer && Math.hypot(e.clientX - x, e.clientY - y) > 10) stop(); }, true);
  for (const t of ['pointerup', 'pointercancel', 'scroll'] as const) window.addEventListener(t, stop, true);
  window.addEventListener('contextmenu', (e) => { if (e.isTrusted) stop(); }, true); // the browser got there first
  window.addEventListener('click', (e) => { if (swallow) { swallow = false; e.preventDefault(); e.stopPropagation(); } }, true);
}
