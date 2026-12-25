/** Unit conversion. Each unit is `factor` base units, plus an offset for temperatures. */
export interface Unit { id: string; name: string; factor: number; offset?: number }
const u = (id: string, name: string, factor: number, offset?: number): Unit => ({ id, name, factor, offset });
export const UNITS: Record<string, Unit[]> = {
  Length: [u('m', 'Meters', 1), u('km', 'Kilometers', 1000), u('cm', 'Centimeters', 0.01), u('mm', 'Millimeters', 0.001), u('mi', 'Miles', 1609.344), u('yd', 'Yards', 0.9144), u('ft', 'Feet', 0.3048), u('in', 'Inches', 0.0254), u('nmi', 'Nautical miles', 1852)],
  Weight: [u('kg', 'Kilograms', 1), u('g', 'Grams', 0.001), u('mg', 'Milligrams', 1e-6), u('t', 'Metric tons', 1000), u('lb', 'Pounds', 0.45359237), u('oz', 'Ounces', 0.028349523125), u('st', 'Stone', 6.35029318)],
  Temperature: [u('°C', 'Celsius', 1, 0), u('°F', 'Fahrenheit', 5 / 9, -32), u('K', 'Kelvin', 1, -273.15)],
  Volume: [u('L', 'Liters', 1), u('mL', 'Milliliters', 0.001), u('m³', 'Cubic meters', 1000), u('gal', 'Gallons (US)', 3.785411784), u('qt', 'Quarts (US)', 0.946352946), u('pt', 'Pints (US)', 0.473176473), u('cup', 'Cups (US)', 0.2365882365), u('fl oz', 'Fluid ounces (US)', 0.0295735295625), u('tbsp', 'Tablespoons (US)', 0.01478676478125), u('tsp', 'Teaspoons (US)', 0.00492892159375), u('gal UK', 'Gallons (UK)', 4.54609), u('pt UK', 'Pints (UK)', 0.56826125)],
  Area: [u('m²', 'Square meters', 1), u('km²', 'Square kilometers', 1e6), u('ha', 'Hectares', 1e4), u('ac', 'Acres', 4046.8564224), u('ft²', 'Square feet', 0.09290304), u('yd²', 'Square yards', 0.83612736), u('mi²', 'Square miles', 2589988.110336)],
  Speed: [u('km/h', 'Kilometers per hour', 1 / 3.6), u('mph', 'Miles per hour', 0.44704), u('m/s', 'Meters per second', 1), u('kn', 'Knots', 1852 / 3600), u('ft/s', 'Feet per second', 0.3048)],
  Time: [u('min', 'Minutes', 60), u('s', 'Seconds', 1), u('ms', 'Milliseconds', 0.001), u('h', 'Hours', 3600), u('d', 'Days', 86400), u('wk', 'Weeks', 604800), u('yr', 'Years', 31557600)],
  Data: [u('MB', 'Megabytes', 1e6), u('GB', 'Gigabytes', 1e9), u('TB', 'Terabytes', 1e12), u('kB', 'Kilobytes', 1000), u('B', 'Bytes', 1), u('MiB', 'Mebibytes', 1048576), u('GiB', 'Gibibytes', 1073741824), u('KiB', 'Kibibytes', 1024), u('Mbit', 'Megabits', 125000), u('Gbit', 'Gigabits', 1.25e8)],
  Energy: [u('kcal', 'Kilocalories', 4184), u('kJ', 'Kilojoules', 1000), u('J', 'Joules', 1), u('kWh', 'Kilowatt hours', 3.6e6), u('Wh', 'Watt hours', 3600), u('BTU', 'BTU', 1055.05585262)],
  Pressure: [u('bar', 'Bar', 1e5), u('psi', 'PSI', 6894.757293168), u('kPa', 'Kilopascals', 1000), u('atm', 'Atmospheres', 101325), u('mmHg', 'Millimeters of mercury', 133.322387415)],
};
export function convert(v: number, from: Unit, to: Unit): number {
  return ((v + (from.offset ?? 0)) * from.factor) / to.factor - (to.offset ?? 0);
}
/** Enough digits to be useful, none that are only rounding noise. */
export function unitText(n: number): string {
  if (!Number.isFinite(n)) return '—';
  const a = Math.abs(n), r = Number(n.toPrecision(10));
  if (a !== 0 && (a >= 1e15 || a < 1e-6)) return r.toExponential(5).replace(/\.?0+e\+?/, ' × 10^');
  return r.toLocaleString(undefined, { maximumFractionDigits: a >= 1000 ? 2 : a >= 1 ? 5 : 9 });
}
