/**
 * Corner semantics shared by compliance, comparisons and the corner matrix.
 *
 * A condition is free text ("SS 125°C 3V", "tt", "temp=-40 vdd=3"). It is always
 * read through `parseCornerLabel` and compared by field, never by substring, so
 * "3V" never matches "3.3V" and "27°C" never matches "127°C".
 *
 * Two relations are used:
 *  - `sameCorner(a, b)`: the same operating point (every field equal).
 *  - `conditionMatches(filter, c)`: a partially specified filter (a spec's "only at
 *    condition", e.g. "SS" or "125°C") selects every corner that agrees with each
 *    field the filter states. Fields the filter leaves out are free.
 */
import { cornerIdentity, formatCondition, hasCornerInfo, parseCornerLabel, type CornerFields } from './sim/conditions';

const EPS = 1e-9;
const eqNum = (a: number, b: number) => Math.abs(a - b) <= EPS * Math.max(1, Math.abs(a), Math.abs(b));

const cache = new Map<string, CornerFields>();
/** Parsed fields of a condition label (memoised: labels repeat across thousands of results). */
export function cornerFields(label: string): CornerFields {
  const key = label.trim();
  let f = cache.get(key);
  if (!f) {
    f = parseCornerLabel(key);
    if (cache.size > 5000) cache.clear();
    cache.set(key, f);
  }
  return f;
}

/** Canonical identity of a condition label ('' input → identity of "no information"). */
export function cornerKey(label: string): string {
  return cornerIdentity(cornerFields(label));
}

/** Whether two labels name the same operating point, whatever their spelling. */
export function sameCorner(a: string, b: string): boolean {
  if (a.trim() === b.trim()) return true;
  return cornerKey(a) === cornerKey(b);
}

/**
 * Whether `condition` satisfies `filter`: every field the filter states must be
 * present in the condition with the same value. An empty filter matches anything;
 * an empty condition matches only an empty filter.
 */
export function conditionMatches(filter: string, condition: string): boolean {
  if (!filter.trim()) return true;
  const f = cornerFields(filter);
  if (!hasCornerInfo(f)) return true;
  const c = cornerFields(condition);
  if (f.process !== undefined && c.process !== f.process) return false;
  if (f.tempC !== undefined && (c.tempC === undefined || !eqNum(c.tempC, f.tempC))) return false;
  if (f.supplyV !== undefined && (c.supplyV === undefined || !eqNum(c.supplyV, f.supplyV))) return false;
  for (const [k, v] of Object.entries(f.custom)) {
    const cv = Object.entries(c.custom).find(([ck]) => ck.toLowerCase() === k.toLowerCase())?.[1];
    if (cv === undefined || cv.trim().toLowerCase() !== v.trim().toLowerCase()) return false;
  }
  if (f.unrecognized.length) {
    const have = new Set(c.unrecognized.map((u) => u.toLowerCase()));
    if (!f.unrecognized.every((u) => have.has(u.toLowerCase()))) return false;
  }
  return true;
}

export interface ManualCondition {
  /** What to store. */
  condition: string;
  /** The existing spelling reused, when the input names a corner the project already records. */
  matched: string | null;
  /** Stored text differs from what was typed (reused spelling or canonical form). */
  changed: boolean;
  /** Tokens read by position ("27" → 27 °C); when present and no existing corner matches, the typed text is kept. */
  inferred: string[];
  /** Recorded corners that state more than the input does (e.g. typed "TT 27°C", recorded "TT 27°C 3.3V"). Never merged automatically. */
  moreSpecific: string[];
}

/**
 * Reconcile a condition typed by hand with the corners the project already records,
 * the same way imports do:
 *  - the same physical corner, however spelled ("ss_125c_3v0" vs "SS 125°C 3V"), reuses
 *    the recorded spelling, so it never becomes a second matrix column;
 *  - a new corner is written in canonical form ("ss 125c" → "SS 125°C"), unknown and
 *    custom tokens kept;
 *  - if part of the input was only guessed from position and nothing recorded matches,
 *    the typed text is kept as is;
 *  - a corner that is merely similar (missing a supply, another temperature) is never
 *    substituted — at most it is offered back as `moreSpecific`.
 * `existing` should be ordered by preference (most used first).
 */
export function reconcileManualCondition(input: string, existing: readonly string[]): ManualCondition {
  const raw = input.trim();
  if (!raw) return { condition: '', matched: null, changed: input !== '', inferred: [], moreSpecific: [] };
  const f = cornerFields(raw);
  const id = cornerIdentity(f);
  const recorded = [...new Set(existing.map((e) => e.trim()).filter(Boolean))];
  const match = recorded.find((e) => cornerKey(e) === id) ?? null;
  const moreSpecific = recorded.filter((e) => cornerKey(e) !== id && conditionMatches(raw, e));
  if (match) return { condition: match, matched: match, changed: match !== raw, inferred: f.inferred, moreSpecific };
  // Nothing recognised (only free-form tokens) or partly guessed: keep exactly what was typed.
  const recognised = !!f.process || f.tempC !== undefined || f.supplyV !== undefined || Object.keys(f.custom).length > 0;
  if (f.inferred.length || !hasCornerInfo(f) || !recognised) return { condition: raw, matched: null, changed: false, inferred: f.inferred, moreSpecific };
  const canonical = formatCondition(f) || raw;
  return { condition: canonical, matched: null, changed: canonical !== raw, inferred: [], moreSpecific };
}

/** One-line explanation of a reconciliation for the user ('' when nothing noteworthy happened). */
export function describeReconciliation(r: ManualCondition, typed: string): string {
  const parts: string[] = [];
  if (r.matched && r.changed) parts.push(`“${typed.trim()}” is the recorded corner ${r.matched}`);
  else if (r.changed && r.condition) parts.push(`Recorded as ${r.condition}`);
  if (r.inferred.length && !r.matched) parts.push(`kept as typed (${r.inferred.join('; ')})`);
  if (r.moreSpecific.length)
    parts.push(`not merged with ${r.moreSpecific.slice(0, 2).join(', ')}${r.moreSpecific.length > 2 ? '…' : ''} — those state more (e.g. a supply); edit the condition if it is the same corner`);
  return parts.join('. ');
}

/** Plain-language reading of a filter, for the spec editor ("process SS · 125 °C"). */
export function describeCondition(label: string): string {
  if (!label.trim()) return 'all corners';
  const f = cornerFields(label);
  const parts: string[] = [];
  if (f.process) parts.push(`process ${f.process}`);
  if (f.tempC !== undefined) parts.push(`${f.tempC} °C`);
  if (f.supplyV !== undefined) parts.push(`${f.supplyV} V supply`);
  for (const [k, v] of Object.entries(f.custom)) parts.push(`${k} = ${v}`);
  for (const u of f.unrecognized) parts.push(`“${u}”`);
  return parts.join(' · ');
}

// ── Nominal corner ───────────────────────────────────────────────────────

export interface NominalCorner {
  /** The condition label that counts as nominal ('' when none could be determined). */
  condition: string;
  /**
   * configured: set on the project.
   * auto: not configured, but the project records exactly one typical-process corner.
   * none: no nominal corner; only results with an empty condition count as nominal.
   */
  source: 'configured' | 'auto' | 'none';
  /** Why, in words, for the UI. */
  reason: string;
}

/**
 * Decide the project's nominal corner. A configured value always wins. Without one,
 * a corner is used only when it is unambiguous: exactly one TT corner is recorded.
 * Several TT corners (different temperatures or supplies) are never chosen between.
 */
export function resolveNominal(configured: string | undefined | null, conditions: readonly string[]): NominalCorner {
  const set = configured?.trim();
  if (set) return { condition: set, source: 'configured', reason: `Set on the project: ${set}` };
  const groups = new Map<string, Map<string, number>>();
  for (const c of conditions) {
    if (!c.trim() || cornerFields(c).process !== 'TT') continue;
    const k = cornerKey(c);
    const spellings = groups.get(k) ?? new Map<string, number>();
    spellings.set(c, (spellings.get(c) ?? 0) + 1);
    groups.set(k, spellings);
  }
  if (groups.size === 1) {
    const spellings = [...groups.values()][0]!;
    const label = [...spellings.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
    return { condition: label, source: 'auto', reason: `Not set; ${label} is the only TT corner recorded` };
  }
  if (groups.size > 1)
    return {
      condition: '',
      source: 'none',
      reason: `Not set, and ${groups.size} different TT corners are recorded — choose the nominal corner for this project`,
    };
  return { condition: '', source: 'none', reason: 'Not set, and no TT corner is recorded' };
}

/** Whether a result condition counts as nominal: an empty condition, or the nominal corner itself. */
export function isNominalCondition(condition: string, nominal: string): boolean {
  if (!condition.trim()) return true;
  return !!nominal.trim() && sameCorner(condition, nominal);
}

// ── Corner ordering ──────────────────────────────────────────────────────

const PROCESS_ORDER = ['TT', 'FF', 'SS', 'FS', 'SF', 'FNSP', 'SNFP', 'FNFP', 'SNSP', 'FFA', 'SSA', 'TM', 'WP', 'WS', 'WO', 'WZ', 'MC'];

/** Order corners for display: nominal first, then by process, temperature, supply, rest. */
export function compareCorners(a: string, b: string, nominal = ''): number {
  // With a nominal corner, that corner leads; an unconditioned entry leads only when there is none.
  const lead = (x: string) => (nominal.trim() ? (x.trim() ? sameCorner(x, nominal) : false) : !x.trim());
  const an = lead(a) ? 0 : 1;
  const bn = lead(b) ? 0 : 1;
  if (an !== bn) return an - bn;
  const fa = cornerFields(a);
  const fb = cornerFields(b);
  const pi = (p?: string) => (p === undefined ? 999 : PROCESS_ORDER.indexOf(p) === -1 ? 500 : PROCESS_ORDER.indexOf(p));
  const byProc = pi(fa.process) - pi(fb.process) || (fa.process ?? '').localeCompare(fb.process ?? '');
  if (byProc) return byProc;
  const num = (x?: number) => (x === undefined ? Number.POSITIVE_INFINITY : x);
  const byTemp = num(fa.tempC) - num(fb.tempC);
  if (byTemp && Number.isFinite(byTemp)) return byTemp;
  if (fa.tempC === undefined !== (fb.tempC === undefined)) return fa.tempC === undefined ? 1 : -1;
  const bySup = num(fa.supplyV) - num(fb.supplyV);
  if (bySup && Number.isFinite(bySup)) return bySup;
  if (fa.supplyV === undefined !== (fb.supplyV === undefined)) return fa.supplyV === undefined ? 1 : -1;
  return a.localeCompare(b);
}
