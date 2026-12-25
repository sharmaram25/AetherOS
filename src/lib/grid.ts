/** Desktop icon grid: remembers hand-placed cells and always finds room for everything else. */

export interface Cell { c: number; r: number }
const key = (p: Cell) => `${p.c},${p.r}`;

/**
 * Give every path a unique cell inside `cols`×`rows`, filling column by column. Saved cells win
 * where they still fit; anything displaced (smaller screen, two icons claiming a cell) flows
 * into the next free one without forgetting its saved place.
 */
export function placeIcons(paths: string[], saved: Record<string, Cell>, cols: number, rows: number): Record<string, Cell> {
  const out: Record<string, Cell> = {};
  const used = new Set<string>();
  for (const p of paths) {
    const s = Object.hasOwn(saved, p) ? saved[p] : undefined;
    if (s && s.c >= 0 && s.r >= 0 && s.c < cols && s.r < rows && !used.has(key(s))) { out[p] = s; used.add(key(s)); }
  }
  let i = 0;
  for (const p of paths) {
    if (Object.hasOwn(out, p)) continue;
    let cell: Cell;
    do { cell = { c: Math.floor(i / rows), r: i % rows }; i++; } while (used.has(key(cell)));
    out[p] = cell;
    used.add(key(cell));
  }
  return out;
}

/** Move `paths` by a whole-cell offset, keeping their arrangement; occupied targets swap out of the way. */
export function moveIcons(current: Record<string, Cell>, paths: string[], dc: number, dr: number, cols: number, rows: number): Record<string, Cell> {
  const moving = paths.filter((p) => current[p]);
  if (!moving.length || (!dc && !dr)) return current;
  const cs = moving.map((p) => current[p].c), rs = moving.map((p) => current[p].r);
  const x = Math.max(-Math.min(...cs), Math.min(cols - 1 - Math.max(...cs), dc));
  const y = Math.max(-Math.min(...rs), Math.min(rows - 1 - Math.max(...rs), dr));
  const next = { ...current };
  const taken = new Set<string>();
  for (const p of moving) { next[p] = { c: current[p].c + x, r: current[p].r + y }; taken.add(key(next[p])); }
  const free = moving.map((p) => current[p]).filter((cell) => !taken.has(key(cell)));
  for (const p of Object.keys(current)) {
    if (moving.includes(p) || !taken.has(key(current[p]))) continue;
    next[p] = free.shift() ?? current[p];
  }
  return next;
}
