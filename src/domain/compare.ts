/**
 * Corner-aware revision comparison.
 *
 * Two revisions are compared only where they were simulated under the same
 * operating point (`cornerKey`). Corners recorded for one revision only are listed,
 * never compared against a different corner. Per corner, "better" follows the
 * spec margin when a spec judges that corner (this handles range specs and metrics
 * with no better direction), otherwise the metric's direction.
 *
 * The summary names the pattern an engineer cares about: improved everywhere,
 * regressed everywhere, mixed, or — the dangerous one — better at nominal but
 * worse at some corner.
 */
import { marginOf, nominalValue, pickRepresentative, resultMatchesSpec, type ComplianceStatus } from './compliance';
import { compareCorners, cornerKey } from './corners';
import { statusFromMargin } from './tradeoff';
import type { MetricDef, Result, Spec } from './types';

export type Verdict = 'better' | 'worse' | 'same' | 'n/a';

/** Relative changes smaller than this are "the same" (numerical noise, re-imported data). */
export const SAME_TOLERANCE = 1e-6;

export interface CornerDelta {
  key: string;
  /** Label of the corner (the "after" revision's spelling when both have it). */
  corner: string;
  before: number;
  after: number;
  delta: number;
  /** (after − before) / |before|; null when before is 0. */
  rel: number | null;
  verdict: Verdict;
  /** Spec status at this corner before / after ('no-data' when no spec judges it). */
  statusBefore: ComplianceStatus;
  statusAfter: ComplianceStatus;
  nominal: boolean;
}

export type Pattern =
  | 'better-everywhere'
  | 'worse-everywhere'
  | 'unchanged'
  | 'nominal-better-corner-worse'
  | 'nominal-worse-corner-better'
  | 'mixed'
  | 'no-direction'
  | 'no-shared-corners'
  | 'one-sided';

export interface MetricComparison {
  metric: MetricDef;
  /** Nominal value change, when both revisions have a nominal value. */
  nominal: { before: number; after: number; rel: number | null; verdict: Verdict } | null;
  shared: CornerDelta[];
  onlyBefore: string[];
  onlyAfter: string[];
  better: number;
  worse: number;
  same: number;
  /** The shared corner that regressed most (relative), if any. */
  worstRegression: CornerDelta | null;
  /** Corners where a spec passed (or was marginal) before and fails now. */
  newFailures: string[];
  /** Corners that failed before and pass now. */
  fixedFailures: string[];
  /** Worst value over the shared corners, before → after (direction metrics only). */
  worstShared: { before: number; after: number; beforeCorner: string; afterCorner: string } | null;
  pattern: Pattern;
  /** One-sentence engineering summary. */
  summary: string;
}

export interface CompareInput {
  before: readonly Result[];
  after: readonly Result[];
  metrics: readonly MetricDef[];
  specs: readonly Spec[];
  nominal: string;
  /** Labels used in summaries, e.g. "R3" and "R4". */
  beforeLabel?: string;
  afterLabel?: string;
}

interface Point {
  label: string;
  result: Result;
}

function byCorner(rs: readonly Result[], metricKey: string): Map<string, Point> {
  const groups = new Map<string, Result[]>();
  for (const r of rs) {
    if (r.metricKey !== metricKey || !Number.isFinite(r.value)) continue;
    const k = cornerKey(r.condition);
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const out = new Map<string, Point>();
  for (const [k, g] of groups) {
    const result = pickRepresentative(g)!;
    out.set(k, { label: result.condition.trim(), result });
  }
  return out;
}

function cornerMargin(specs: readonly Spec[], r: Result): number | null {
  const ms = specs.filter((s) => resultMatchesSpec(r, s)).map((s) => marginOf(s, r.value)).filter((m): m is number => m !== null);
  return ms.length ? Math.min(...ms) : null;
}

function verdictOf(metric: MetricDef, before: number, after: number, mBefore: number | null, mAfter: number | null): Verdict {
  const scale = Math.max(Math.abs(before), Math.abs(after), 1e-300);
  if (Math.abs(after - before) <= SAME_TOLERANCE * scale) return 'same';
  if (metric.direction === 'none') {
    // No better direction: only a spec at this corner can say which way is better (closer to the window centre).
    if (mBefore === null || mAfter === null) return 'n/a';
    return mAfter > mBefore ? 'better' : mAfter < mBefore ? 'worse' : 'same';
  }
  return (metric.direction === 'max') === after > before ? 'better' : 'worse';
}

const pct = (x: number | null) => (x === null ? '' : `${x > 0 ? '+' : x < 0 ? '−' : '±'}${Math.abs(x * 100) >= 10 ? Math.abs(x * 100).toFixed(0) : Math.abs(x * 100).toFixed(1)} %`);
const nameCorner = (c: string) => c || 'nominal (no condition)';
function list(cs: readonly string[], max = 2): string {
  const n = cs.map(nameCorner);
  return n.length <= max ? n.join(' and ') : `${n.slice(0, max).join(', ')} and ${n.length - max} more`;
}

export function compareMetric(metric: MetricDef, input: CompareInput): MetricComparison {
  const specs = input.specs.filter((s) => s.metricKey === metric.key);
  const b = byCorner(input.before, metric.key);
  const a = byCorner(input.after, metric.key);
  const shared: CornerDelta[] = [];
  for (const [k, pa] of a) {
    const pb = b.get(k);
    if (!pb) continue;
    const mB = cornerMargin(specs, pb.result);
    const mA = cornerMargin(specs, pa.result);
    const before = pb.result.value;
    const after = pa.result.value;
    shared.push({
      key: k,
      corner: pa.label || pb.label,
      before,
      after,
      delta: after - before,
      rel: before !== 0 ? (after - before) / Math.abs(before) : null,
      verdict: verdictOf(metric, before, after, mB, mA),
      statusBefore: statusFromMargin(mB),
      statusAfter: statusFromMargin(mA),
      nominal: false,
    });
  }
  shared.sort((x, y) => compareCorners(x.corner, y.corner, input.nominal));
  const onlyBefore = [...b.entries()].filter(([k]) => !a.has(k)).map(([, p]) => p.label).sort((x, y) => compareCorners(x, y, input.nominal));
  const onlyAfter = [...a.entries()].filter(([k]) => !b.has(k)).map(([, p]) => p.label).sort((x, y) => compareCorners(x, y, input.nominal));

  const nb = nominalValue([...input.before], metric.key, input.nominal);
  const na = nominalValue([...input.after], metric.key, input.nominal);
  let nominal: MetricComparison['nominal'] = null;
  if (nb && na && cornerKey(nb.condition) === cornerKey(na.condition)) {
    const sharedNominal = shared.find((d) => d.key === cornerKey(na.condition));
    if (sharedNominal) sharedNominal.nominal = true;
    const v = sharedNominal?.verdict ?? verdictOf(metric, nb.value, na.value, cornerMargin(specs, nb), cornerMargin(specs, na));
    nominal = { before: nb.value, after: na.value, rel: nb.value !== 0 ? (na.value - nb.value) / Math.abs(nb.value) : null, verdict: v };
  }

  const better = shared.filter((d) => d.verdict === 'better').length;
  const worse = shared.filter((d) => d.verdict === 'worse').length;
  const same = shared.filter((d) => d.verdict === 'same').length;
  const regressions = shared.filter((d) => d.verdict === 'worse');
  const severity = (d: CornerDelta) => Math.abs(d.rel ?? d.delta);
  const worstRegression = regressions.length ? regressions.reduce((w, d) => (severity(d) > severity(w) ? d : w)) : null;
  const ok = (s: ComplianceStatus) => s === 'pass' || s === 'marginal';
  const newFailures = shared.filter((d) => ok(d.statusBefore) && d.statusAfter === 'fail').map((d) => d.corner);
  const fixedFailures = shared.filter((d) => d.statusBefore === 'fail' && ok(d.statusAfter)).map((d) => d.corner);

  let worstShared: MetricComparison['worstShared'] = null;
  if (metric.direction !== 'none' && shared.length > 1) {
    const lower = metric.direction === 'max';
    const pickB = shared.reduce((w, d) => ((lower ? d.before < w.before : d.before > w.before) ? d : w));
    const pickA = shared.reduce((w, d) => ((lower ? d.after < w.after : d.after > w.after) ? d : w));
    worstShared = { before: pickB.before, after: pickA.after, beforeCorner: pickB.corner, afterCorner: pickA.corner };
  }

  // ── Pattern and sentence
  const name = metric.name;
  const bl = input.beforeLabel ?? 'before';
  let pattern: Pattern;
  let summary: string;
  const nonNominalWorse = regressions.filter((d) => !d.nominal);
  const nonNominalBetter = shared.filter((d) => d.verdict === 'better' && !d.nominal);
  if (shared.length === 0) {
    pattern = a.size && b.size ? 'no-shared-corners' : 'one-sided';
    summary =
      pattern === 'no-shared-corners'
        ? `${name}: no corner in common — ${bl} has ${list(onlyBefore)}, this revision has ${list(onlyAfter)}; not comparable.`
        : a.size
          ? `${name}: only recorded in this revision.`
          : `${name}: only recorded in ${bl}.`;
  } else if (better + worse === 0 && shared.every((d) => d.verdict === 'n/a')) {
    pattern = 'no-direction';
    summary = `${name} changed at ${shared.length} shared corner${shared.length > 1 ? 's' : ''} (no better direction and no spec to judge it).`;
  } else if (worse === 0 && better === 0) {
    pattern = 'unchanged';
    summary = `${name} unchanged at ${shared.length === 1 ? 'the shared corner' : `all ${shared.length} shared corners`}.`;
  } else if (worse === 0) {
    pattern = 'better-everywhere';
    const rels = shared.filter((d) => d.verdict === 'better' && d.rel !== null).map((d) => d.rel!);
    const range = rels.length ? ` (${pct(Math.min(...rels))}${rels.length > 1 && Math.min(...rels) !== Math.max(...rels) ? ` to ${pct(Math.max(...rels))}` : ''})` : '';
    summary =
      shared.length === 1
        ? `${name} improved at ${nameCorner(shared[0]!.corner)}${range}.`
        : `${name} improved at ${better === shared.length ? 'all' : better} of ${shared.length} shared corners${range}.`;
  } else if (better === 0) {
    pattern = 'worse-everywhere';
    summary =
      shared.length === 1
        ? `${name} regressed at ${nameCorner(shared[0]!.corner)} (${pct(worstRegression!.rel)}).`
        : `${name} regressed at ${worse === shared.length ? 'all' : worse} of ${shared.length} shared corners; worst at ${nameCorner(worstRegression!.corner)} (${pct(worstRegression!.rel)}).`;
  } else if (nominal?.verdict === 'better' && nonNominalWorse.length) {
    pattern = 'nominal-better-corner-worse';
    summary = `${name} improved at nominal (${pct(nominal.rel)}) but regressed at ${list(nonNominalWorse.map((d) => d.corner))}${worstRegression ? ` (worst ${pct(worstRegression.rel)})` : ''}.`;
  } else if (nominal?.verdict === 'worse' && nonNominalBetter.length) {
    pattern = 'nominal-worse-corner-better';
    summary = `${name} regressed at nominal (${pct(nominal.rel)}) but improved at ${list(nonNominalBetter.map((d) => d.corner))}.`;
  } else {
    pattern = 'mixed';
    summary = `${name}: better at ${better}, worse at ${worse} of ${shared.length} shared corners; worst regression at ${nameCorner(worstRegression!.corner)} (${pct(worstRegression!.rel)}).`;
  }
  if (newFailures.length) summary += ` Now fails its spec at ${list(newFailures)}.`;
  if (fixedFailures.length) summary += ` Now meets its spec at ${list(fixedFailures)}.`;
  const unmatched = onlyBefore.length + onlyAfter.length;
  if (shared.length && unmatched) summary += ` ${unmatched} corner${unmatched > 1 ? 's' : ''} recorded in only one revision — not compared.`;
  if (shared.length && worstShared && worstShared.beforeCorner !== worstShared.afterCorner)
    summary += ` Worst corner moved from ${nameCorner(worstShared.beforeCorner)} to ${nameCorner(worstShared.afterCorner)}.`;

  return { metric, nominal, shared, onlyBefore, onlyAfter, better, worse, same, worstRegression, newFailures, fixedFailures, worstShared, pattern, summary };
}

/** Compare every metric either revision has results for, in library order. */
export function compareRevisions(input: CompareInput): MetricComparison[] {
  const keys = new Set([...input.before, ...input.after].map((r) => r.metricKey));
  return input.metrics
    .filter((m) => keys.has(m.key))
    .slice()
    .sort((x, y) => x.order - y.order)
    .map((m) => compareMetric(m, input));
}

/** Patterns that hide a regression behind an improvement — the ones worth a warning. */
export function isHiddenRegression(c: MetricComparison): boolean {
  return c.pattern === 'nominal-better-corner-worse' || c.newFailures.length > 0 || (c.pattern === 'mixed' && c.worse > 0);
}
