/**
 * Engineering conventions ZincWork's judgments depend on.
 *
 * Rejection ratios (PSRR, CMRR) are recorded as POSITIVE rejection in dB: 80 dB
 * means the disturbance is attenuated 10 000×, and higher is better. Every judgment
 * — spec margins, worst corner, Pareto rank, revision verdicts, "optimistic /
 * pessimistic" predictions — follows that convention. Some tools print the same
 * quantity as a gain (−80 dB); stored like that, every one of those judgments
 * would be inverted. Negative values are therefore flagged where they enter
 * (import preview, manual entry, specs, predictions) — never rewritten.
 */
import { BUILTIN_METRICS } from './metrics';
import type { MetricDef } from './types';

const BUILTIN_DESC = new Map(BUILTIN_METRICS.map((m) => [m.key, m.description]));

/** A metric's description; built-ins use the current text shipped with the app. */
export function metricDescription(m: Pick<MetricDef, 'key' | 'builtin' | 'description'>): string {
  return (m.builtin ? BUILTIN_DESC.get(m.key) : undefined) ?? m.description;
}

/** PSRR / CMRR and custom rejection metrics in dB. */
export function isRejectionMetric(m: Pick<MetricDef, 'key' | 'name' | 'unit'> | undefined | null): boolean {
  if (!m) return false;
  if (m.key === 'psrr' || m.key === 'cmrr') return true;
  return m.unit.trim().toLowerCase() === 'db' && /\b(psrr|cmrr|psr|cmr)\b|rejection/i.test(`${m.key.replace(/_/g, ' ')} ${m.name}`);
}

/** Guidance when a value breaks the convention, or null. Values are reported, never changed. */
export function conventionIssue(m: Pick<MetricDef, 'key' | 'name' | 'unit'> | undefined | null, value: number | null | undefined): string | null {
  if (!isRejectionMetric(m) || value === null || value === undefined || !(value < 0)) return null;
  return `${m!.name} is recorded as positive rejection (higher = better). ${value} dB looks like a gain-style value; if it means ${-value} dB of rejection, enter ${-value} — as written it is judged as worse than 0 dB.`;
}

/** Guidance for a spec on a rejection metric, or null. */
export function specConventionIssue(m: Pick<MetricDef, 'key' | 'name' | 'unit'> | undefined | null, spec: { kind: string; min: number | null; max: number | null }): string | null {
  if (!isRejectionMetric(m)) return null;
  if ((spec.min !== null && spec.min < 0) || (spec.max !== null && spec.max < 0))
    return `${m!.name} bounds are positive rejection in dB (e.g. ≥ 60 dB), not negative gains.`;
  if (spec.kind === 'max') return `A maximum on ${m!.name} is unusual: rejection is normally specified as a minimum (≥).`;
  return null;
}
