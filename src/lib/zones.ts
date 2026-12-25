/** Time zones, exact to the minute (India is +5:30, Nepal +5:45) and right across clock changes. */
const formats = new Map<string, Intl.DateTimeFormat>();
function wall(zone: string, at: Date): number {
  let f = formats.get(zone);
  if (!f) formats.set(zone, f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }));
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(at)) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}
/** Minutes ahead of UTC at that moment. */
export const zoneOffset = (zone: string, at: Date) => Math.round((wall(zone, at) - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
export const zoneHour = (zone: string, at: Date) => new Date(wall(zone, at)).getUTCHours();
/** -1, 0 or 1: whether it's yesterday, today or tomorrow there. */
export const dayApart = (zone: string, home: string, at: Date) => Math.floor(wall(zone, at) / 864e5) - Math.floor(wall(home, at) / 864e5);

export function apartText(minutes: number): string {
  if (!minutes) return 'Same time';
  const m = Math.abs(minutes), h = Math.floor(m / 60), r = m % 60;
  return `${h ? `${h}${r ? `:${String(r).padStart(2, '0')}` : ''} h` : `${r} min`} ${minutes > 0 ? 'ahead' : 'behind'}`;
}

/** Browsers still report some cities by old names. */
const RENAMED: Record<string, string> = { Calcutta: 'Kolkata', Saigon: 'Ho Chi Minh City', Katmandu: 'Kathmandu', Rangoon: 'Yangon', Kiev: 'Kyiv', Godthab: 'Nuuk', Buenos_Aires: 'Buenos Aires', Dacca: 'Dhaka' };
export const cityOf = (zone: string) => { const c = zone.split('/').pop()!; return RENAMED[c] ?? c.replace(/_/g, ' '); };
/** Well-known places that have no zone of their own. */
const ALSO: Record<string, string> = {
  'America/Los_Angeles': 'San Francisco Seattle San Diego Las Vegas Portland California Pacific PST', 'America/New_York': 'Boston Washington Miami Atlanta Philadelphia Eastern EST', 'America/Chicago': 'Houston Dallas Austin Texas Central CST', 'America/Denver': 'Salt Lake City Colorado Mountain MST',
  'America/Toronto': 'Montreal Ottawa Quebec', 'America/Vancouver': 'Victoria', 'America/Sao_Paulo': 'Rio de Janeiro Brasilia Brazil', 'America/Mexico_City': 'Guadalajara Mexico',
  'Europe/London': 'Manchester Edinburgh UK England GMT', 'Europe/Paris': 'Lyon France', 'Europe/Berlin': 'Munich Frankfurt Hamburg Germany', 'Europe/Madrid': 'Barcelona Spain', 'Europe/Rome': 'Milan Naples Italy', 'Europe/Zurich': 'Geneva Switzerland', 'Europe/Amsterdam': 'Rotterdam Netherlands', 'Europe/Istanbul': 'Ankara Turkey',
  'Asia/Kolkata': 'Mumbai Delhi Bangalore Bengaluru Chennai Hyderabad Pune Indore India IST', 'Asia/Calcutta': 'Mumbai Delhi Bangalore Bengaluru Chennai Hyderabad Pune Indore India IST', 'Asia/Shanghai': 'Beijing Shenzhen Guangzhou China', 'Asia/Tokyo': 'Osaka Kyoto Japan', 'Asia/Dubai': 'Abu Dhabi UAE', 'Asia/Karachi': 'Lahore Islamabad Pakistan', 'Asia/Ho_Chi_Minh': 'Hanoi Vietnam', 'Asia/Saigon': 'Hanoi Vietnam', 'Asia/Riyadh': 'Jeddah Saudi Arabia',
  'Australia/Sydney': 'Canberra Australia', 'Africa/Johannesburg': 'Cape Town Pretoria South Africa', 'Africa/Lagos': 'Abuja Nigeria', 'Pacific/Auckland': 'Wellington New Zealand',
};
const FALLBACK = [...Object.keys(ALSO).filter((z) => !['Asia/Calcutta', 'Asia/Saigon'].includes(z)), 'Pacific/Honolulu', 'Africa/Cairo', 'Africa/Nairobi', 'Europe/Moscow', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Hong_Kong', 'Asia/Seoul', 'Asia/Jakarta', 'Asia/Manila', 'Asia/Dhaka', 'Asia/Kathmandu', 'UTC'];
let zones: string[] | null = null;
export function allZones(): string[] {
  if (!zones) { try { zones = (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone'); } catch { zones = FALLBACK; } if (!zones.includes('UTC')) zones = [...zones, 'UTC']; }
  return zones;
}
/** Matches city, region or a well-known place; returns the zone with the name to show for it. */
export function findZones(q: string, limit = 8): { zone: string; hint: string }[] {
  const s = q.trim().toLowerCase();
  if (!s) return [];
  const out: { zone: string; hint: string; rank: number }[] = [];
  for (const zone of allZones()) {
    const name = cityOf(zone).toLowerCase(), also = ALSO[zone] ?? '', region = zone.split('/').slice(0, -1).join(' · ').replace(/_/g, ' ');
    const rank = name.startsWith(s) ? 0 : ` ${name}`.includes(` ${s}`) ? 1 : ` ${also.toLowerCase()}`.includes(` ${s}`) ? 2 : zone.toLowerCase().replace(/_/g, ' ').includes(s) ? 3 : -1;
    if (rank >= 0) out.push({ zone, hint: rank === 2 ? 'Same time as what you typed' : region, rank });
  }
  return out.sort((a, b) => a.rank - b.rank || cityOf(a.zone).localeCompare(cityOf(b.zone))).slice(0, limit);
}
