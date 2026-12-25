/**
 * One reliable pointer gesture. Ends exactly once, whether the button is released, the browser
 * cancels the pointer (touch scrolling, pen leaving, OS gestures) or the window loses focus —
 * so nothing can stay stuck to the cursor. Escape cancels.
 */
export function track(e: { pointerId: number }, on: { move: (e: PointerEvent) => void; end: (e: { cancelled: boolean }) => void }) {
  let over = false;
  const finish = (cancelled: boolean) => {
    if (over) return;
    over = true;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('blur', blur);
    window.removeEventListener('keydown', key, true);
    on.end({ cancelled });
  };
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    if (ev.pointerType === 'mouse' && ev.buttons === 0) { finish(false); return; } // released outside the page
    on.move(ev);
  };
  const up = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) finish(false); };
  const cancel = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) finish(true); };
  const blur = () => finish(false);
  const key = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); finish(true); } };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('blur', blur);
  window.addEventListener('keydown', key, true);
}
