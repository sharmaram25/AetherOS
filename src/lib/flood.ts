/** Bucket fill. Returns the changed area, or null when there was nothing to do. */
export function floodFill(d: Uint8ClampedArray, W: number, H: number, x: number, y: number, fill: [number, number, number, number], tolerance = 60): { x: number; y: number; w: number; h: number } | null {
  x = Math.floor(x); y = Math.floor(y);
  if (x < 0 || y < 0 || x >= W || y >= H) return null;
  const o = (y * W + x) * 4;
  const [r, g, b, a] = [d[o], d[o + 1], d[o + 2], d[o + 3]];
  if (r === fill[0] && g === fill[1] && b === fill[2] && a === fill[3]) return null;
  // Remembering visited pixels matters: a fill color close to the old one would match again forever.
  const seen = new Uint8Array(W * H);
  const match = (i: number) => {
    if (seen[i]) return false;
    const p = i * 4;
    return (a === 0 && d[p + 3] === 0) || Math.abs(d[p] - r) + Math.abs(d[p + 1] - g) + Math.abs(d[p + 2] - b) + Math.abs(d[p + 3] - a) < tolerance;
  };
  let x0 = x, x1 = x, y0 = y, y1 = y;
  const stack = [y * W + x];
  while (stack.length) {
    const at = stack.pop()!;
    if (!match(at)) continue;
    const row = Math.floor(at / W), start = row * W;
    let l = at, e = at;
    while (l > start && match(l - 1)) l--;
    while (e < start + W - 1 && match(e + 1)) e++;
    let up = false, down = false;
    for (let i = l; i <= e; i++) {
      seen[i] = 1;
      d.set(fill, i * 4);
      if (row > 0) { const m = match(i - W); if (m && !up) stack.push(i - W); up = m; }
      if (row < H - 1) { const m = match(i + W); if (m && !down) stack.push(i + W); down = m; }
    }
    x0 = Math.min(x0, l - start); x1 = Math.max(x1, e - start); y0 = Math.min(y0, row); y1 = Math.max(y1, row);
  }
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
