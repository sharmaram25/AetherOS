/**
 * Merge two JSON documents of the same shape, preferring `current` wherever they disagree.
 *
 * - Objects merge key by key.
 * - Lists of records (things with an `id`) are united by id, so nothing is duplicated.
 * - Lists of plain values are united.
 * - Anything else keeps the current value.
 */
export function mergeData(current: unknown, incoming: unknown): unknown {
  if (current === undefined || current === null) return incoming;
  if (Array.isArray(current)) {
    if (!Array.isArray(incoming)) return current;
    if ([...current, ...incoming].every(hasId)) {
      const known = new Set(current.map((x) => x.id));
      return [...current, ...incoming.filter((x) => !known.has(x.id))];
    }
    if ([...current, ...incoming].every((x) => typeof x !== 'object')) return [...new Set([...current, ...incoming])];
    return current.length ? current : incoming;
  }
  if (isRecord(current) && isRecord(incoming)) {
    const out: Record<string, unknown> = { ...current };
    for (const k of Object.keys(incoming)) {
      if (k === '__proto__') continue;
      out[k] = Object.hasOwn(current, k) ? mergeData(current[k], incoming[k]) : incoming[k];
    }
    return out;
  }
  return current;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const hasId = (v: unknown): v is { id: string } => isRecord(v) && typeof v.id === 'string';
