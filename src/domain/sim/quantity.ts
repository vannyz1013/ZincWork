/**
 * Units with dimensions, for converting simulator output into a metric's base unit.
 *
 * `units.ts` handles a value typed in the metric's own unit. Simulator output is
 * messier: "20.8MHz", "470 uW", "12 V/ns", "(78.1dB,-118.3°)", a header that says
 * "(MHz)", a column name ending in "_uw". This module gives every recognised unit a
 * dimension and a scale, so a value is converted only between units of the same
 * dimension — never between, say, mA and W.
 *
 * Scales are kept as (power of ten, extra multiplier) so plain SI rescaling stays
 * decimal-exact through `shiftExp`, like the rest of the app.
 */
import { shiftExp } from '../units';

export interface UnitInfo {
  /** Physical dimension, e.g. 'freq', 'power'. 'none' = a bare number (maybe with an SI prefix). */
  dim: string;
  /** Sub-kind that must agree when both sides state it (Vrms vs Vpp). */
  flavor?: string;
  /** Scale to the dimension's canonical unit: value × mult × 10^exp10. */
  exp10: number;
  mult: number;
}

interface BaseUnit {
  re: RegExp;
  dim: string;
  flavor?: string;
  exp10?: number;
  mult?: number;
  /** Whether an SI prefix may precede it (MHz yes, dB no). */
  prefix: boolean;
}

const BASES: BaseUnit[] = [
  { re: /^hz$/i, dim: 'freq', prefix: true },
  { re: /^rad\/s$/i, dim: 'freq', mult: 1 / (2 * Math.PI), prefix: true },
  { re: /^w$/i, dim: 'power', prefix: true },
  { re: /^A$/, dim: 'current', prefix: true },
  { re: /^v$/i, dim: 'voltage', prefix: true },
  { re: /^v_?rms$/i, dim: 'voltage', flavor: 'rms', prefix: true },
  { re: /^v_?(pp|p-p)$/i, dim: 'voltage', flavor: 'pp', prefix: true },
  { re: /^v_?pk$/i, dim: 'voltage', flavor: 'pk', prefix: true },
  { re: /^(s|sec)$/, dim: 'time', prefix: true },
  { re: /^(ω|Ω|ohms?)$/i, dim: 'resistance', prefix: true },
  { re: /^F$/, dim: 'capacitance', prefix: true },
  { re: /^H$/, dim: 'inductance', prefix: true },
  { re: /^(S|A\/V|mho)$/, dim: 'conductance', prefix: true },
  { re: /^v\/(√|sqrt\(?|rt|sq)?hz\)?$|^v\/hz\^\(?(0\.5|1\/2)\)?$/i, dim: 'vnoise', prefix: true },
  { re: /^a\/(√|sqrt\(?|rt|sq)?hz\)?$|^a\/hz\^\(?(0\.5|1\/2)\)?$/i, dim: 'inoise', prefix: true },
  { re: /^v\/s$/i, dim: 'slew', prefix: true },
  { re: /^v\/ms$/i, dim: 'slew', exp10: 3, prefix: true },
  { re: /^v\/(us|µs|μs)$/i, dim: 'slew', exp10: 6, prefix: true },
  { re: /^v\/ns$/i, dim: 'slew', exp10: 9, prefix: true },
  { re: /^db$/i, dim: 'dB', prefix: false },
  { re: /^(°|deg|degs|degree|degrees)$/i, dim: 'angle', prefix: false },
  { re: /^rad$/i, dim: 'angle', mult: 180 / Math.PI, prefix: true },
  { re: /^ppm\/(°c|°|c|degc|k)$/i, dim: 'tempco', prefix: false },
  { re: /^%\/(°c|°|c|degc|k)$/i, dim: 'tempco', exp10: 4, prefix: false },
  { re: /^(°c|degc|celsius)$/i, dim: 'temperature', prefix: false },
  { re: /^(m²|m\^2|m2)$/i, dim: 'area', exp10: 12, prefix: false },
  { re: /^(mm²|mm\^2|mm2)$/i, dim: 'area', exp10: 6, prefix: false },
  { re: /^(µm²|μm²|um²|um\^2|µm\^2|um2|µm2)$/i, dim: 'area', prefix: false },
  { re: /^(nm²|nm\^2|nm2)$/i, dim: 'area', exp10: -6, prefix: false },
  { re: /^v\/v$/i, dim: 'ratio', prefix: false },
  { re: /^%$/, dim: 'percent', prefix: false },
];

const PREFIX: Record<string, number> = {
  a: -18, f: -15, p: -12, n: -9, u: -6, µ: -6, μ: -6, m: -3, k: 3, K: 3, M: 6, meg: 6, Meg: 6, MEG: 6, G: 9, T: 12,
};

function lookupBase(s: string): UnitInfo | null {
  for (const b of BASES) if (b.re.test(s)) return { dim: b.dim, flavor: b.flavor, exp10: b.exp10 ?? 0, mult: b.mult ?? 1 };
  return null;
}

/**
 * Parse a unit string such as "MHz", "uW", "nV/rtHz", "V/us", "dB", "deg", "%".
 * An empty string is a bare number; a lone prefix ("m", "meg") is a scaled bare number.
 * Returns null for text that is not a recognised unit.
 */
export function parseUnit(text: string): UnitInfo | null {
  const s = text.trim().replace(/^\[|\]$/g, '').replace(/^\(|\)$/g, '').trim();
  if (!s) return { dim: 'none', exp10: 0, mult: 1 };
  const whole = lookupBase(s);
  if (whole) return whole;
  for (const p of ['meg', 'Meg', 'MEG', ...'afpnuµμmkKMGT']) {
    if (!s.startsWith(p)) continue;
    const rest = s.slice(p.length);
    if (!rest) return { dim: 'none', exp10: PREFIX[p]!, mult: 1 };
    const b = BASES.find((x) => x.prefix && x.re.test(rest));
    if (b) return { dim: b.dim, flavor: b.flavor, exp10: (b.exp10 ?? 0) + PREFIX[p]!, mult: b.mult ?? 1 };
  }
  return null;
}

const DIM_LABEL: Record<string, string> = {
  freq: 'frequency', power: 'power', current: 'current', voltage: 'voltage', time: 'time', resistance: 'resistance',
  capacitance: 'capacitance', inductance: 'inductance', conductance: 'conductance', vnoise: 'voltage noise density',
  inoise: 'current noise density', slew: 'slew rate', dB: 'decibels', angle: 'angle', tempco: 'temperature coefficient',
  temperature: 'temperature', area: 'area', ratio: 'linear ratio', percent: 'percent', none: 'no unit',
};
export const dimLabel = (d: string) => DIM_LABEL[d] ?? d;

/** The SI base-unit symbol of a metric's dimension ("V/µs" → "V/s"), or null. */
const SI_SYMBOL: Record<string, string> = {
  freq: 'Hz', power: 'W', current: 'A', voltage: 'V', time: 's', resistance: 'Ω', capacitance: 'F', inductance: 'H',
  conductance: 'S', vnoise: 'V/√Hz', inoise: 'A/√Hz', slew: 'V/s', dB: 'dB', angle: '°', tempco: 'ppm/°C', area: 'm²',
  temperature: '°C', ratio: 'V/V', percent: '%',
};
export function siUnitFor(metricUnit: string): string | null {
  const u = parseUnit(metricUnit);
  if (!u || u.dim === 'none') return null;
  if (u.flavor) return metricUnit;
  return SI_SYMBOL[u.dim] ?? null;
}

export type Conversion =
  | { ok: true; value: number; /** Human note when something non-trivial happened. */ note?: string; assumed?: boolean }
  | { ok: false; reason: string };

/**
 * Convert `value` expressed in `fromUnit` into the metric's unit.
 *  - no source unit → the value is taken as already in the metric's unit (flagged `assumed`)
 *  - same dimension → rescaled
 *  - V/V → dB as 20·log10
 *  - anything else → refused, with a reason
 * A metric whose unit ZincWork does not know (custom metrics) accepts only the same unit text.
 */
export function convertToMetric(value: number, fromUnit: string, metricUnit: string): Conversion {
  if (!Number.isFinite(value)) return { ok: false, reason: 'Value is not a finite number' };
  const from = parseUnit(fromUnit);
  const to = parseUnit(metricUnit);
  const src = fromUnit.trim();
  if (!from) {
    if (to === null && src.toLowerCase() === metricUnit.trim().toLowerCase()) return { ok: true, value };
    return { ok: false, reason: `Unrecognised unit “${src}”` };
  }
  if (from.dim === 'none') {
    // Bare number (possibly SI-prefixed): assume the metric's own unit, as manual entry does.
    return { ok: true, value: shiftExp(value, from.exp10), assumed: true };
  }
  if (!to) return { ok: false, reason: `Metric unit “${metricUnit}” is not one ZincWork can convert into from “${src}”` };
  if (to.dim === 'none') return { ok: false, reason: `Metric has no unit, but the source says “${src}”` };
  if (from.dim === 'ratio' && to.dim === 'dB') {
    if (value <= 0) return { ok: false, reason: 'A linear ratio must be positive to convert to dB' };
    return { ok: true, value: 20 * Math.log10(value), note: 'V/V → dB (20·log10)' };
  }
  if (from.dim !== to.dim)
    return { ok: false, reason: `“${src}” is ${dimLabel(from.dim)}; the metric is ${dimLabel(to.dim)} (${metricUnit})` };
  if (from.flavor && to.flavor && from.flavor !== to.flavor)
    return { ok: false, reason: `“${src}” is a ${from.flavor} quantity; the metric is ${to.flavor} (${metricUnit})` };
  let v = shiftExp(value, from.exp10 - to.exp10);
  if (from.mult !== to.mult) v = (v * from.mult) / to.mult;
  const same = from.exp10 === to.exp10 && from.mult === to.mult;
  return { ok: true, value: v, note: same ? undefined : `${src} → ${metricUnit}` };
}

// ── Value text ───────────────────────────────────────────────────────────

export type ValueParse =
  | { kind: 'number'; value: number; unit: string }
  /** LTspice complex output "(78.1dB,-118.3°)": magnitude + phase. */
  | { kind: 'complex'; value: number; unit: string; phase: number }
  | { kind: 'invalid'; reason: string }
  | { kind: 'empty' };

const INVALID_WORDS = /^(failed|fail|nan|[+-]?inf(inity)?|n\/?a|error|err|undefined|null|none|x+|\?+|-+|—|–)$/i;
const NUM = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(.*)$/;

/**
 * Read a simulator value: "2.08e+07", "20.8meg", "470uW", "61.5 deg", "(78.1dB,-118.3°)".
 * The number is returned unscaled; any prefix stays in `unit` ("meg", "uW"), so the
 * unit and the prefix are interpreted together by `convertToMetric`.
 */
export function parseValueText(text: string): ValueParse {
  const t = text.trim().replace(/^["']|["']$/g, '').trim();
  if (!t) return { kind: 'empty' };
  if (INVALID_WORDS.test(t)) return { kind: 'invalid', reason: `Simulator reported “${t}”` };
  const cx = /^\(\s*([^,()]+?)\s*,\s*([^,()]+?)\s*\)$/.exec(t);
  if (cx) {
    const mag = NUM.exec(cx[1]!);
    const ph = NUM.exec(cx[2]!);
    if (mag && ph && Number.isFinite(Number(mag[1])) && Number.isFinite(Number(ph[1])))
      return { kind: 'complex', value: Number(mag[1]), unit: mag[2]!.trim(), phase: Number(ph[1]) };
    return { kind: 'invalid', reason: `Cannot read complex value “${t}”` };
  }
  const m = NUM.exec(t);
  if (!m) return { kind: 'invalid', reason: `Not a number: “${t}”` };
  const value = Number(m[1]);
  if (!Number.isFinite(value)) return { kind: 'invalid', reason: `Not a finite number: “${t}”` };
  return { kind: 'number', value, unit: m[2]!.trim() };
}

/** True for text that reads as a number (or complex value). */
export const isNumericText = (s: string) => {
  const k = parseValueText(s).kind;
  return k === 'number' || k === 'complex';
};
/** True for a simulator's way of saying "no result" (failed, NaN, N/A …). */
export const isFailureWord = (s: string) => INVALID_WORDS.test(s.trim());

/** Extract a unit written in a header or name: "gbw (MHz)" → ["gbw", "MHz"]. */
export function splitHeaderUnit(header: string): { name: string; unit: string } {
  const m = /^(.*?)\s*[([]\s*([^()[\]]*?)\s*[)\]]\s*$/.exec(header.trim());
  if (m && m[1] && parseUnit(m[2]!) && m[2]) return { name: m[1].trim(), unit: m[2] };
  return { name: header.trim(), unit: '' };
}
