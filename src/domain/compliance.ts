import type { MetricDef, MetricDirection, Result, Spec } from './types';
import { formatQuantity } from './units';

export type ComplianceStatus = 'pass' | 'marginal' | 'fail' | 'no-data';

/** Relative margin below which a passing spec is flagged as marginal. */
export const MARGINAL_THRESHOLD = 0.05;

export interface SpecEvaluation {
  spec: Spec;
  status: ComplianceStatus;
  /** The governing (worst-case) value among matching results. */
  worst: number | null;
  /** Condition of the governing result. */
  worstCondition: string;
  /** Relative margin to the nearest bound (negative = violated). */
  margin: number | null;
  /** Number of results that were checked. */
  checked: number;
}

/** Margin of one value against one bound, relative to the bound (absolute if bound is 0). */
function relMargin(value: number, bound: number, side: 'low' | 'high'): number {
  const diff = side === 'low' ? value - bound : bound - value;
  const scale = Math.abs(bound);
  return scale > 0 ? diff / scale : diff;
}

export function marginOf(spec: Pick<Spec, 'kind' | 'min' | 'max'>, value: number): number | null {
  const lows = spec.kind !== 'max' && spec.min !== null ? relMargin(value, spec.min, 'low') : null;
  const highs = spec.kind !== 'min' && spec.max !== null ? relMargin(value, spec.max, 'high') : null;
  if (lows === null && highs === null) return null;
  if (lows === null) return highs;
  if (highs === null) return lows;
  return Math.min(lows, highs);
}

/** Why a spec cannot be evaluated as written, or null if it is well-formed. */
export function specProblem(spec: Pick<Spec, 'kind' | 'min' | 'max'>): string | null {
  const needMin = spec.kind !== 'max';
  const needMax = spec.kind !== 'min';
  if (needMin && (spec.min === null || !Number.isFinite(spec.min))) return 'Lower bound missing';
  if (needMax && (spec.max === null || !Number.isFinite(spec.max))) return 'Upper bound missing';
  if (spec.kind === 'range' && spec.min! > spec.max!) return 'Lower bound is above upper bound';
  return null;
}

export function resultMatchesSpec(r: Result, spec: Spec): boolean {
  if (r.metricKey !== spec.metricKey) return false;
  if (!spec.condition.trim()) return true;
  return r.condition.toLowerCase().includes(spec.condition.trim().toLowerCase());
}

/**
 * Evaluate a spec against the results of one revision. Every matching result
 * (every corner) is checked; the one with the smallest margin governs.
 */
export function evaluateSpec(spec: Spec, results: Result[]): SpecEvaluation {
  const matching = results.filter((r) => resultMatchesSpec(r, spec) && Number.isFinite(r.value));
  if (specProblem(spec)) return { spec, status: 'no-data', worst: null, worstCondition: '', margin: null, checked: matching.length };
  let worst: Result | null = null;
  let worstMargin: number | null = null;
  for (const r of matching) {
    const m = marginOf(spec, r.value);
    if (m === null) continue;
    if (worstMargin === null || m < worstMargin) {
      worstMargin = m;
      worst = r;
    }
  }
  let status: ComplianceStatus = 'no-data';
  if (worstMargin !== null) {
    status = worstMargin < 0 ? 'fail' : worstMargin < MARGINAL_THRESHOLD ? 'marginal' : 'pass';
  }
  return {
    spec,
    status,
    worst: worst?.value ?? null,
    worstCondition: worst?.condition ?? '',
    margin: worstMargin,
    checked: matching.length,
  };
}

export interface ComplianceSummary {
  pass: number;
  marginal: number;
  fail: number;
  noData: number;
  total: number;
  /** True when every "must" spec has data and none fails. */
  mustMet: boolean;
  /** 0..1 — share of specs with data that pass or are marginal. */
  score: number;
}

export function summarize(evals: SpecEvaluation[]): ComplianceSummary {
  const s = { pass: 0, marginal: 0, fail: 0, noData: 0 };
  let mustMet = true;
  for (const e of evals) {
    if (e.status === 'pass') s.pass++;
    else if (e.status === 'marginal') s.marginal++;
    else if (e.status === 'fail') s.fail++;
    else s.noData++;
    if (e.spec.priority === 'must' && (e.status === 'fail' || e.status === 'no-data')) mustMet = false;
  }
  const withData = s.pass + s.marginal + s.fail;
  return {
    ...s,
    total: evals.length,
    mustMet: evals.length > 0 && mustMet,
    score: withData === 0 ? 0 : (s.pass + s.marginal) / withData,
  };
}

/** Specs relevant to a block: block-scoped ones plus project-wide ones. */
export function specsForBlock(specs: Spec[], blockId: string): Spec[] {
  return specs.filter((s) => s.blockId === null || s.blockId === blockId);
}

/** Human text for a spec target, e.g. "≥ 60 dB", "≤ 500 µW", "1.1 – 1.3 V". */
export function describeTarget(spec: Pick<Spec, 'kind' | 'min' | 'max'>, metric?: Pick<MetricDef, 'unit' | 'si'>): string {
  const f = (v: number | null) => formatQuantity(v, metric?.unit ?? '', { si: metric?.si ?? false });
  if (spec.kind === 'min') return `≥ ${f(spec.min)}`;
  if (spec.kind === 'max') return `≤ ${f(spec.max)}`;
  return `${f(spec.min)} – ${f(spec.max)}`;
}

/**
 * Representative value of a metric for one revision: the nominal result
 * (empty condition, or one mentioning TT/typ/nom) if present, else the most
 * recently recorded one.
 */
export function nominalValue(results: Result[], metricKey: string): Result | null {
  const rs = results.filter((r) => r.metricKey === metricKey && Number.isFinite(r.value));
  if (rs.length === 0) return null;
  const byRecent = [...rs].sort((a, b) => b.updatedAt - a.updatedAt);
  return (
    byRecent.find((r) => r.condition.trim() === '') ??
    byRecent.find((r) => /\b(tt|typ|nom|nominal)\b/i.test(r.condition)) ??
    byRecent[0] ??
    null
  );
}

/** Worst value across all conditions, according to the metric direction. */
export function worstValue(results: Result[], metricKey: string, direction: MetricDirection): Result | null {
  const rs = results.filter((r) => r.metricKey === metricKey && Number.isFinite(r.value));
  if (rs.length === 0) return null;
  if (direction === 'none') return nominalValue(results, metricKey);
  return rs.reduce((w, r) => ((direction === 'max' ? r.value < w.value : r.value > w.value) ? r : w));
}
