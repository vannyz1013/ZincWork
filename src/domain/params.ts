/**
 * Revision design parameters as calculation-sheet inputs.
 *
 * Parameters are free text ("2.4p", "85u", "5.2k (poly)", "20u/0.5u ×4"). A sheet
 * refers to one as `@name`, where `name` is the parameter name with every run of
 * characters other than letters, digits and `_` replaced by `_` ("M1 W" → `@M1_W`).
 * The `@` keeps revision inputs visibly apart from the sheet's own variables, so a
 * local `Cc = 2p` and the revision's `@Cc` never shadow each other.
 *
 * A value is used only when it reads as one quantity. A trailing parenthetical
 * note ("5.2k (poly)") is ignored; anything else ("20u/0.5u ×4", "4 fingers") is
 * reported, never guessed. Units with a dimension are converted to SI base units,
 * matching the sheet convention (2.4pF → 2.4e-12).
 */
import { parseUnit, parseValueText } from './sim/quantity';
import { shiftExp } from './units';
import type { DesignParam } from './types';

export type ParamValue = { name: string; raw: string; value: number; unit: string } | { name: string; raw: string; error: string };

/** The `@` reference for a parameter name, or null if the name has no usable characters. */
export function paramRef(name: string): string | null {
  const id = name
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!id) return null;
  return /^[0-9]/.test(id) ? `_${id}` : id;
}

/** Read one parameter value as an SI number. */
export function readParamValue(raw: string): { value: number; unit: string } | { error: string } {
  const text = raw.trim().replace(/\s*\([^()]*\)\s*$/, '').trim();
  if (!text) return { error: 'empty value' };
  const p = parseValueText(text);
  if (p.kind !== 'number') return { error: `“${raw.trim()}” is not a single quantity` };
  const u = parseUnit(p.unit);
  if (!u) return { error: `“${raw.trim()}” is not a single quantity (unrecognised “${p.unit}”)` };
  // Area's canonical unit is µm²; sheets work in SI, so report m².
  const exp = u.dim === 'area' ? u.exp10 - 12 : u.exp10;
  let value = shiftExp(p.value, exp);
  if (u.mult !== 1) value *= u.mult;
  if (!Number.isFinite(value)) return { error: `“${raw.trim()}” is not finite` };
  return { value, unit: p.unit };
}

/**
 * Resolve a revision's parameters into `@` references. Two parameters that map to
 * the same reference are both reported as ambiguous instead of one silently winning.
 */
export function resolveParams(params: readonly DesignParam[]): Map<string, ParamValue> {
  const out = new Map<string, ParamValue>();
  const seen = new Map<string, string[]>();
  for (const p of params) {
    const ref = paramRef(p.name);
    if (!ref) continue;
    seen.set(ref, [...(seen.get(ref) ?? []), p.name]);
    const r = readParamValue(p.value);
    out.set(ref, 'error' in r ? { name: p.name, raw: p.value, error: r.error } : { name: p.name, raw: p.value, ...r });
  }
  for (const [ref, names] of seen) {
    if (names.length > 1) out.set(ref, { name: names.join(' / '), raw: '', error: `ambiguous: ${names.map((n) => `“${n}”`).join(' and ')} both map to @${ref}` });
  }
  return out;
}
