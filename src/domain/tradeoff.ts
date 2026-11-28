/**
 * Trade-off comparison model: everything Trade-off Studio shows, computed from
 * recorded results only. Kept framework-free so it can be tested directly.
 */
import { MARGINAL_THRESHOLD, marginOf, nominalValue, worstValue, type ComplianceStatus } from './compliance';
import { pareto, type Objective, type ParetoResult } from './pareto';
import type { MetricDef, Result, Revision, Spec } from './types';

export type Basis = 'nominal' | 'worst';

const RANK: Record<ComplianceStatus, number> = { fail: 0, marginal: 1, pass: 2, 'no-data': 3 };

export function statusFromMargin(m: number | null): ComplianceStatus {
  return m === null ? 'no-data' : m < 0 ? 'fail' : m < MARGINAL_THRESHOLD ? 'marginal' : 'pass';
}

/** Specs that judge a single displayed value: unconditioned ones (a corner-specific spec can't judge a nominal number). */
function judgingSpecs(specs: Spec[], key: string): Spec[] {
  return specs.filter((s) => s.metricKey === key && !s.condition.trim());
}

/**
 * The value a revision shows for a metric.
 *  - nominal: the result at the project's nominal corner (or an unconditioned one)
 *  - worst:   the corner with the smallest spec margin if a spec exists
 *             (this handles range specs and metrics with no better direction),
 *             otherwise the worst value by the metric's direction.
 */
export function displayValue(results: Result[], metric: MetricDef, specs: Spec[], basis: Basis, nominal = ''): number | null {
  if (basis === 'nominal') return nominalValue(results, metric.key, nominal)?.value ?? null;
  const ss = judgingSpecs(specs, metric.key);
  const rs = results.filter((r) => r.metricKey === metric.key && Number.isFinite(r.value));
  if (ss.length && rs.length) {
    let worst: { v: number; m: number } | null = null;
    for (const r of rs) {
      const ms = ss.map((s) => marginOf(s, r.value)).filter((m): m is number => m !== null);
      if (!ms.length) continue;
      const m = Math.min(...ms);
      if (!worst || m < worst.m) worst = { v: r.value, m };
    }
    if (worst) return worst.v;
  }
  return worstValue(results, metric.key, metric.direction, nominal)?.value ?? null;
}

/** Spec status of a displayed value (worst over the judging specs). */
export function valueStatus(value: number | null, metricKey: string, specs: Spec[]): ComplianceStatus {
  const ss = judgingSpecs(specs, metricKey);
  if (!ss.length || value === null) return 'no-data';
  return ss.map((s) => statusFromMargin(marginOf(s, value))).sort((a, b) => RANK[a] - RANK[b])[0]!;
}

export interface ComparisonInput {
  revisions: Revision[];
  results: Result[];
  specs: Spec[];
  metrics: MetricDef[];
  basis: Basis;
  /** Objective metric keys; null = default (metrics with a "must" spec and a direction). */
  objectiveKeys: string[] | null;
  /** The project's nominal corner (see `resolveNominal`); '' = only unconditioned results are nominal. */
  nominal?: string;
}

export interface Comparison {
  /** Metrics that have at least one recorded result for these revisions, in library order. */
  columns: MetricDef[];
  objectiveKeys: string[];
  objectives: Objective[];
  /** revisionId → metricKey → displayed value */
  values: Map<string, Map<string, number | null>>;
  front: ParetoResult;
}

export function buildComparison(input: ComparisonInput): Comparison {
  const { revisions, results, specs, metrics, basis } = input;
  const byRev = new Map<string, Result[]>();
  for (const r of results) byRev.set(r.revisionId, [...(byRev.get(r.revisionId) ?? []), r]);
  const used = new Set(revisions.flatMap((rv) => (byRev.get(rv.id) ?? []).map((r) => r.metricKey)));
  const columns = metrics.filter((m) => used.has(m.key)).sort((a, b) => a.order - b.order);
  const objectiveKeys =
    input.objectiveKeys ??
    columns.filter((m) => m.direction !== 'none' && specs.some((s) => s.metricKey === m.key && s.priority === 'must')).map((m) => m.key);
  const byKey = new Map(metrics.map((m) => [m.key, m]));
  const objectives: Objective[] = objectiveKeys
    .map((k) => byKey.get(k))
    .filter((m): m is MetricDef => !!m && m.direction !== 'none')
    .map((m) => ({ key: m.key, direction: m.direction as 'max' | 'min' }));
  const values = new Map<string, Map<string, number | null>>();
  for (const rv of revisions) {
    const rs = byRev.get(rv.id) ?? [];
    values.set(rv.id, new Map(columns.map((m) => [m.key, displayValue(rs, m, specs, basis, input.nominal ?? '')])));
  }
  const front = pareto(
    revisions.map((rv) => ({ id: rv.id, values: Object.fromEntries(values.get(rv.id)!) })),
    objectives,
  );
  return { columns, objectiveKeys, objectives, values, front };
}

/** Relative change of `value` versus `base`, and whether it is an improvement. */
export function relativeDelta(value: number | null, base: number | null, metric: MetricDef): { rel: number | null; better: boolean | null } {
  if (value === null || base === null || base === 0) return { rel: null, better: null };
  const rel = (value - base) / Math.abs(base);
  if (metric.direction === 'none' || Math.abs(rel) < 1e-9) return { rel, better: null };
  return { rel, better: (metric.direction === 'max') === rel > 0 };
}
