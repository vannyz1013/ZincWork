import type { MetricDirection } from './types';

export interface Objective {
  key: string;
  direction: Exclude<MetricDirection, 'none'>;
}

export interface ParetoPoint {
  id: string;
  values: Record<string, number | null | undefined>;
}

/** True if a is at least as good as b in every objective and strictly better in one. */
export function dominates(a: ParetoPoint, b: ParetoPoint, objectives: Objective[]): boolean {
  let strictly = false;
  for (const o of objectives) {
    const av = a.values[o.key];
    const bv = b.values[o.key];
    if (av == null || bv == null) return false;
    const better = o.direction === 'max' ? av > bv : av < bv;
    const worse = o.direction === 'max' ? av < bv : av > bv;
    if (worse) return false;
    if (better) strictly = true;
  }
  return strictly;
}

export interface ParetoResult {
  /** Ids on the non-dominated front. */
  front: Set<string>;
  /** id → ids that dominate it. */
  dominatedBy: Map<string, string[]>;
  /** Ids excluded because a value is missing for some objective. */
  incomplete: Set<string>;
}

/**
 * Non-dominated sorting over any number of objectives (O(n²·k), fine for the
 * tens of revisions a block accumulates).
 */
export function pareto(points: ParetoPoint[], objectives: Objective[]): ParetoResult {
  const incomplete = new Set<string>();
  const complete = points.filter((p) => {
    const ok = objectives.every((o) => p.values[o.key] != null && Number.isFinite(p.values[o.key] as number));
    if (!ok) incomplete.add(p.id);
    return ok;
  });
  const front = new Set<string>();
  const dominatedBy = new Map<string, string[]>();
  for (const p of complete) {
    const by = complete.filter((q) => q.id !== p.id && dominates(q, p, objectives)).map((q) => q.id);
    if (by.length === 0) front.add(p.id);
    else dominatedBy.set(p.id, by);
  }
  return { front, dominatedBy, incomplete };
}
