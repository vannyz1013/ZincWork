import type { DesignParam, MetricDef, Result, Revision } from './types';
import { nominalValue } from './compliance';

export interface ParamChange {
  name: string;
  kind: 'added' | 'removed' | 'changed';
  before: string | null;
  after: string | null;
}

/** Parameter differences from `before` to `after`, matched by name (case-insensitive). */
export function diffParams(before: DesignParam[], after: DesignParam[]): ParamChange[] {
  const key = (n: string) => n.trim().toLowerCase();
  const b = new Map(before.filter((p) => p.name.trim()).map((p) => [key(p.name), p]));
  const a = new Map(after.filter((p) => p.name.trim()).map((p) => [key(p.name), p]));
  const out: ParamChange[] = [];
  for (const [k, p] of a) {
    const old = b.get(k);
    if (!old) out.push({ name: p.name, kind: 'added', before: null, after: p.value });
    else if (old.value.trim() !== p.value.trim()) out.push({ name: p.name, kind: 'changed', before: old.value, after: p.value });
  }
  for (const [k, p] of b) if (!a.has(k)) out.push({ name: p.name, kind: 'removed', before: p.value, after: null });
  return out;
}

export interface MetricDelta {
  metric: MetricDef;
  before: number | null;
  after: number | null;
  /** after − before */
  delta: number | null;
  /** Relative change (after − before) / |before| */
  relative: number | null;
  /** Whether the change is an improvement according to the metric direction. */
  verdict: 'better' | 'worse' | 'same' | 'n/a';
}

/** Nominal-value deltas. `nominal` is the project's nominal corner (see `resolveNominal`). */
export function metricDeltas(metrics: MetricDef[], before: Result[], after: Result[], nominal = ''): MetricDelta[] {
  return metrics
    .map((metric): MetricDelta | null => {
      const b = nominalValue(before, metric.key, nominal)?.value ?? null;
      const a = nominalValue(after, metric.key, nominal)?.value ?? null;
      if (a === null && b === null) return null;
      const delta = a !== null && b !== null ? a - b : null;
      const relative = delta !== null && b !== 0 && b !== null ? delta / Math.abs(b) : null;
      let verdict: MetricDelta['verdict'] = 'n/a';
      if (delta !== null && metric.direction !== 'none') {
        const eps = 1e-9 * Math.max(Math.abs(a!), Math.abs(b!));
        if (Math.abs(delta) <= eps) verdict = 'same';
        else verdict = (metric.direction === 'max') === delta > 0 ? 'better' : 'worse';
      }
      return { metric, before: b, after: a, delta, relative, verdict };
    })
    .filter((d): d is MetricDelta => d !== null);
}

/** Walk parent links from a revision to its root. Guards against cycles. */
export function lineage(rev: Revision, all: Revision[]): Revision[] {
  const byId = new Map(all.map((r) => [r.id, r]));
  const chain: Revision[] = [];
  const seen = new Set<string>();
  let cur: Revision | undefined = rev;
  while (cur && !seen.has(cur.id)) {
    chain.push(cur);
    seen.add(cur.id);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return chain;
}

/** Next free label in the R1, R2 … sequence for a block. */
export function nextRevisionLabel(existing: Pick<Revision, 'label'>[]): string {
  let max = 0;
  for (const r of existing) {
    const m = /^R(\d+)$/i.exec(r.label.trim());
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `R${max + 1}`;
}

/** Would setting `rev.parentId = parentId` create a cycle? */
export function createsCycle(revId: string, parentId: string | null, all: Revision[]): boolean {
  if (!parentId) return false;
  if (parentId === revId) return true;
  const byId = new Map(all.map((r) => [r.id, r]));
  const seen = new Set<string>();
  let cur = byId.get(parentId);
  while (cur && !seen.has(cur.id)) {
    if (cur.id === revId) return true;
    seen.add(cur.id);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return false;
}
