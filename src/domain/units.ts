/**
 * SI-prefix parsing and formatting.
 *
 * Scaling goes through the decimal string (mantissa + shifted exponent) instead
 * of multiplying by powers of ten, so "6.8u" is exactly the double nearest to
 * 6.8e-6 rather than 6.8 * 1e-6 (which is one ULP off).
 */

export const SI_PREFIXES: ReadonlyArray<{ symbol: string; exp: number }> = [
  { symbol: 'a', exp: -18 },
  { symbol: 'f', exp: -15 },
  { symbol: 'p', exp: -12 },
  { symbol: 'n', exp: -9 },
  { symbol: 'µ', exp: -6 },
  { symbol: 'm', exp: -3 },
  { symbol: '', exp: 0 },
  { symbol: 'k', exp: 3 },
  { symbol: 'M', exp: 6 },
  { symbol: 'G', exp: 9 },
  { symbol: 'T', exp: 12 },
];

const PREFIX_EXP: Record<string, number> = {
  a: -18,
  f: -15,
  p: -12,
  n: -9,
  u: -6,
  µ: -6, // U+00B5 micro sign
  μ: -6, // U+03BC greek mu
  m: -3,
  k: 3,
  K: 3,
  M: 6,
  meg: 6,
  Meg: 6,
  MEG: 6,
  G: 9,
  T: 12,
};

/** Shift the decimal exponent of a finite number exactly (via its decimal text). */
export function shiftExp(value: number, by: number): number {
  if (!Number.isFinite(value) || value === 0 || by === 0) return value;
  const [mant, exp] = value.toExponential().split('e') as [string, string];
  return Number(`${mant}e${Number(exp) + by}`);
}

const NUM_RE = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(meg|Meg|MEG|[afpnuµμmkKMGT])?\s*(.*)$/;

/**
 * Parse a user-entered quantity such as "25M", "450 µW", "1.2e-3", "3.3k".
 * A trailing unit is accepted and ignored if it matches `unit` (or is empty).
 * Returns null for anything that is not a clean number.
 *
 * Note: "m" is milli, as in SPICE; "M" is mega. "meg" is also mega.
 */
export function parseQuantity(input: string, unit = ''): number | null {
  const text = input.trim().replace(/,/g, '');
  if (!text) return null;
  const m = NUM_RE.exec(text);
  if (!m) return null;
  const [, num, prefix, rest] = m;
  let exp = 0;
  let tail = (rest ?? '').trim();
  if (prefix !== undefined) {
    // "450 m" alone is milli; but "5 mV" with unit "V" — also milli. If the prefix
    // letter is actually the start of the unit (e.g. unit "m²" and text "5 m²"),
    // treat it as the unit.
    const asUnit = (prefix + tail).trim().replace(/^[uμ]/, 'µ');
    if (unit && asUnit === unit.replace(/^[uμ]/, 'µ')) {
      tail = asUnit;
    } else {
      exp = PREFIX_EXP[prefix] ?? 0;
    }
  }
  if (tail && unit && tail !== unit && tail.toLowerCase() !== unit.toLowerCase()) return null;
  if (tail && !unit) return null;
  const base = Number(num);
  if (!Number.isFinite(base)) return null;
  return shiftExp(base, exp);
}

export interface FormatOptions {
  /** Significant digits (default 3). */
  digits?: number;
  /** Use SI prefixes (default true). */
  si?: boolean;
}

/** Trim trailing zeros from a fixed/precision string: "25.0" → "25", "1.20" → "1.2". */
function trimZeros(s: string): string {
  if (!s.includes('.') || s.includes('e')) return s;
  return s.replace(/\.?0+$/, '');
}

/** Format a value in base units, e.g. (2.5e7, 'Hz') → "25 MHz". */
export function formatQuantity(value: number | null | undefined, unit = '', opts: FormatOptions = {}): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  if (!Number.isFinite(value)) return value > 0 ? '∞' : '−∞';
  const digits = opts.digits ?? 3;
  const si = opts.si ?? true;
  const sep = unit ? ' ' : '';
  if (!si || value === 0) {
    const s = value === 0 ? '0' : formatPlain(value, digits);
    return `${s}${sep}${unit}`.trim();
  }
  const exp10 = Math.floor(Math.log10(Math.abs(value)));
  let group = Math.floor(exp10 / 3) * 3;
  group = Math.max(-18, Math.min(12, group));
  let mant = shiftExp(value, -group);
  // Rounding may push 999.6 → 1000; move to the next prefix.
  if (Math.abs(Number(mant.toPrecision(digits))) >= 1000 && group < 12) {
    group += 3;
    mant = shiftExp(value, -group);
  }
  const prefix = SI_PREFIXES.find((p) => p.exp === group)?.symbol ?? '';
  // Number() round-trip drops trailing zeros and expands e-notation (clamped 5e3 THz → 5000).
  return `${String(Number(mant.toPrecision(digits)))}${sep}${prefix}${unit}`;
}

function formatPlain(value: number, digits: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e6 || abs < 1e-3) return value.toExponential(digits - 1).replace('e+', 'e');
  // Keep integers like 1250 intact rather than "1.25e3".
  if (abs >= 10 ** digits) return String(Math.round(value));
  return trimZeros(value.toPrecision(digits));
}

/** Text suitable for an <input>: compact, round-trips through parseQuantity. */
export function toInputText(value: number | null | undefined, si: boolean): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  if (!si || value === 0) return String(value);
  const exp10 = Math.floor(Math.log10(Math.abs(value)));
  const group = Math.max(-18, Math.min(12, Math.floor(exp10 / 3) * 3));
  const mant = shiftExp(value, -group);
  const p = SI_PREFIXES.find((x) => x.exp === group)?.symbol ?? '';
  return `${Number(mant.toPrecision(12))}${p === 'µ' ? 'u' : p}`;
}
