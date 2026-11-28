/**
 * Corner × metric matrix for one revision: rows are metrics, columns are the
 * operating points the revision has results for.
 *
 * - A column is one corner identity (`cornerKey`), however it was spelled.
 * - A cell holds every result recorded for that metric at that corner. When there
 *   are several, one is shown (`pickRepresentative`) and `conflict` says whether
 *   they disagree — values are never averaged or invented.
 * - Cell status comes from the specs that judge that corner (`resultMatchesSpec`).
 * - A row's worst corner (only with two or more corners) is the smallest spec margin when a spec applies, else the
 *   extreme value in the metric's worse direction. A metric with no better
 *   direction and no spec has no worst corner: none is claimed.
 */
import { marginOf, pickRepresentative, resultMatchesSpec, type ComplianceStatus } from './compliance';
import { compareCorners, cornerFields, cornerKey, isNominalCondition } from './corners';
import type { CornerFields } from './sim/conditions';
import { statusFromMargin } from './tradeoff';
import type { MetricDef, Result, Spec } from './types';

export interface MatrixColumn {
  key: string;
  /** Display label: the most used spelling of this corner ('' = recorded without a condition). */
  label: string;
  fields: CornerFields;
  nominal: boolean;
  /** Number of results in this column. */
  count: number;
}

export interface MatrixCell {
  results: Result[];
  /** The value shown (null only when results is empty). */
  value: number | null;
  /** The result whose value is shown. */
  shown: Result | null;
  /** Several results at this corner with different values. */
  conflict: boolean;
  /** Smallest margin over the specs judging this corner. */
  margin: number | null;
  status: ComplianceStatus;
  /** Specs that judged this cell. */
  specs: Spec[];
}

export interface MatrixRow {
  metric: MetricDef;
  cells: Map<string, MatrixCell>;
  /** Column key of the worst corner, or null when it cannot be determined. */
  worstKey: string | null;
  /** How the worst corner was decided. */
  worstBasis: 'spec' | 'direction' | null;
  /** max − min over corners (null with fewer than two values). */
  spread: number | null;
  /** spread relative to the largest magnitude, for a quick feel of corner sensitivity. */
  spreadRel: number | null;
  /** Worst cell status in the row (spec-judged cells only). */
  status: ComplianceStatus;
  /** Specs for this metric (any condition). */
  specs: Spec[];
}

export interface CornerMatrix {
  columns: MatrixColumn[];
  rows: MatrixRow[];
  /** Results whose metric is not in the library (shown nowhere else in the matrix). */
  unknownMetric: Result[];
}

const RANK: Record<ComplianceStatus, number> = { fail: 0, marginal: 1, pass: 2, 'no-data': 3 };

export interface MatrixInput {
  results: readonly Result[];
  metrics: readonly MetricDef[];
  /** Specs relevant to the revision's block. */
  specs: readonly Spec[];
  /** The project's nominal corner (see `resolveNominal`). */
  nominal: string;
}

export function buildCornerMatrix({ results, metrics, specs, nominal }: MatrixInput): CornerMatrix {
  const byKey = new Map(metrics.map((m) => [m.key, m]));
  const valid = results.filter((r) => Number.isFinite(r.value));
  const unknownMetric = valid.filter((r) => !byKey.has(r.metricKey));
  const known = valid.filter((r) => byKey.has(r.metricKey));

  // Columns: one per corner identity, labelled by the most used spelling.
  const spellings = new Map<string, Map<string, number>>();
  for (const r of known) {
    const k = cornerKey(r.condition);
    const m = spellings.get(k) ?? new Map<string, number>();
    m.set(r.condition.trim(), (m.get(r.condition.trim()) ?? 0) + 1);
    spellings.set(k, m);
  }
  const columns: MatrixColumn[] = [...spellings.entries()].map(([key, sp]) => {
    const label = [...sp.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
    return { key, label, fields: cornerFields(label), nominal: isNominalCondition(label, nominal), count: [...sp.values()].reduce((a, b) => a + b, 0) };
  });
  // An unconditioned column is "nominal" only when no recorded corner is the nominal corner itself.
  const hasNominalCorner = columns.some((c) => c.label && c.nominal);
  for (const c of columns) if (!c.label && hasNominalCorner) c.nominal = false;
  columns.sort((a, b) => compareCorners(a.label, b.label, nominal));

  const usedMetrics = metrics.filter((m) => known.some((r) => r.metricKey === m.key)).sort((a, b) => a.order - b.order);
  const rows: MatrixRow[] = usedMetrics.map((metric) => {
    const mSpecs = specs.filter((s) => s.metricKey === metric.key);
    const cells = new Map<string, MatrixCell>();
    for (const col of columns) {
      const rs = known.filter((r) => r.metricKey === metric.key && cornerKey(r.condition) === col.key);
      if (!rs.length) continue;
      const shown = pickRepresentative(rs)!;
      const conflict = rs.some((r) => Math.abs(r.value - shown.value) > 1e-12 * Math.max(1, Math.abs(shown.value)));
      // Specs judging this corner: by its label (all results in a column share the identity).
      const judging = mSpecs.filter((s) => resultMatchesSpec(shown, s));
      const ms = judging.map((s) => marginOf(s, shown.value)).filter((m): m is number => m !== null);
      const margin = ms.length ? Math.min(...ms) : null;
      cells.set(col.key, { results: rs, value: shown.value, shown, conflict, margin, status: statusFromMargin(margin), specs: judging });
    }

    let worstKey: string | null = null;
    let worstBasis: MatrixRow['worstBasis'] = null;
    const entries = columns.filter((c) => cells.has(c.key)).map((c) => [c.key, cells.get(c.key)!] as const);
    const withMargin = entries.filter(([, c]) => c.margin !== null);
    // A worst corner needs at least two corners to choose between.
    if (withMargin.length > 1) {
      // Column order breaks ties, so the answer never depends on record order.
      worstKey = withMargin.reduce((w, e) => (e[1].margin! < w[1].margin! ? e : w))[0];
      worstBasis = 'spec';
    } else if (metric.direction !== 'none' && entries.length > 1) {
      const pick = metric.direction === 'max' ? (a: number, b: number) => a < b : (a: number, b: number) => a > b;
      worstKey = entries.reduce((w, e) => (pick(e[1].value!, w[1].value!) ? e : w))[0];
      worstBasis = 'direction';
    }

    const values = entries.map(([, c]) => c.value!);
    const spread = values.length > 1 ? Math.max(...values) - Math.min(...values) : null;
    const scale = values.length ? Math.max(...values.map(Math.abs)) : 0;
    const spreadRel = spread !== null && scale > 0 ? spread / scale : null;
    const status = entries.map(([, c]) => c.status).sort((a, b) => RANK[a] - RANK[b])[0] ?? 'no-data';
    return { metric, cells, worstKey, worstBasis, spread, spreadRel, status, specs: mSpecs };
  });

  return { columns, rows, unknownMetric };
}

/** Columns grouped by process code (for a two-level header). Order is preserved. */
export function groupColumns(columns: readonly MatrixColumn[]): Array<{ process: string; columns: MatrixColumn[] }> {
  const groups: Array<{ process: string; columns: MatrixColumn[] }> = [];
  for (const c of columns) {
    const p = c.label ? (c.fields.process ?? '') : '';
    const last = groups[groups.length - 1];
    if (last && last.process === p) last.columns.push(c);
    else groups.push({ process: p, columns: [c] });
  }
  return groups;
}

/** Corner label without the process code, for the second header line ("125°C 3V"). */
export function cornerSubLabel(col: MatrixColumn): string {
  if (!col.label) return 'no condition';
  const f = col.fields;
  const parts: string[] = [];
  if (f.tempC !== undefined) parts.push(`${Number(f.tempC.toPrecision(6))}°C`);
  if (f.supplyV !== undefined) parts.push(`${Number(f.supplyV.toPrecision(6))}V`);
  for (const [k, v] of Object.entries(f.custom)) parts.push(`${k}=${v}`);
  parts.push(...f.unrecognized);
  return parts.join(' ') || (f.process ? '—' : col.label);
}
