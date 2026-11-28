/**
 * Import plan: everything the preview shows and everything a commit writes,
 * computed from parsed sources + mapping choices. Pure and deterministic, so the
 * preview is exactly what gets imported and the whole pipeline is testable
 * without a database or UI.
 *
 * Each raw record becomes a row in one of five states:
 *   ok       will be imported
 *   warn     will be imported; something deserves a look (converted unit, duplicate kept …)
 *   error    will NOT be imported until fixed (unmapped, invalid value, unit mismatch)
 *   ignored  excluded on purpose by a mapping rule
 *   dropped  valid, but excluded by a duplicate / conflict policy
 */
import type { MetricDef, Result } from '../types';
import { reconcileManualCondition } from '../corners';
import { conventionIssue } from '../conventions';
import { formatCondition, hasCornerInfo, mergeFields, reconcileCondition, type CornerFields } from './conditions';
import { MetricMatcher, metricDim, normName, type MappingRule, type NameMatch, type Take } from './mapping';
import { fieldsFromFileName, type ParsedSource, type RawRecord } from './parsers';
import { convertToMetric, parseUnit, parseValueText, siUnitFor } from './quantity';

export type IssueLevel = 'error' | 'warn' | 'info';
export interface RowIssue {
  level: IssueLevel;
  code: string;
  text: string;
}
export type RowState = 'ok' | 'warn' | 'error' | 'ignored' | 'dropped';
export type DuplicatePolicy = 'worst' | 'best' | 'first' | 'last' | 'all';
export type ConflictPolicy = 'skip' | 'replace' | 'keep-both';

export interface PlanRow {
  /** Unique in the plan: "<source index>/<record id>". */
  id: string;
  sourceIndex: number;
  record: RawRecord;
  cornerKey: string;
  condition: string;
  match: NameMatch;
  metric: MetricDef | null;
  take: Take;
  valueText: string;
  /** Unit the value was read in ('' = none stated). */
  unit: string;
  value: number | null;
  issues: RowIssue[];
  state: RowState;
  /** Duplicate group (metric + condition) when it has more than one candidate. */
  dupGroup?: string;
}

export interface PlanCorner {
  key: string;
  sourceIndex: number;
  sourceName: string;
  sourceLabel: string;
  fields: CornerFields;
  /** Condition before any manual override. */
  autoCondition: string;
  condition: string;
  overridden: boolean;
  fromFileName: boolean;
  notes: RowIssue[];
  rows: number;
  runId: string | null;
}

export interface PlanMeasure {
  /** Source name as written (first spelling seen). */
  name: string;
  count: number;
  sample: string;
  match: NameMatch;
  metricKey: string | null;
  declaredUnit: string;
  canTakeAt: boolean;
  canTakePhase: boolean;
  take: Take;
  abs: boolean;
  errors: number;
  warnings: number;
}

export interface DuplicateGroup {
  key: string;
  metricKey: string;
  condition: string;
  rowIds: string[];
  policy: DuplicatePolicy;
}

export interface Conflict {
  rowId: string;
  metricKey: string;
  condition: string;
  existing: Result[];
}

export interface CommitRow {
  rowId: string;
  metricKey: string;
  value: number;
  condition: string;
  cornerKey: string;
  origin: { name: string; ref: string; raw: string; unit: string };
}

export interface ImportPlan {
  rows: PlanRow[];
  corners: PlanCorner[];
  measures: PlanMeasure[];
  duplicates: DuplicateGroup[];
  conflicts: Conflict[];
  commit: CommitRow[];
  /** Existing result ids to delete (conflict policy "replace"). */
  replaceIds: string[];
  counts: Record<RowState, number>;
  /** Reasons the plan cannot be committed at all. */
  blocking: string[];
}

export type PlanRule = MappingRule;

export interface PlanInput {
  sources: ParsedSource[];
  metrics: MetricDef[];
  /** Manual choices first, then the preset's rules. First match wins. */
  rules: PlanRule[];
  /** Condition for results whose source names no corner ('' = nominal). */
  defaultCondition: string;
  /** Conditions already used in the project, to reuse their spelling. */
  existingConditions: string[];
  /** Results already recorded in the target revision. */
  existingResults: Result[];
  conflictPolicy: ConflictPolicy;
  /**
   * How to read a number with no unit anywhere: 'si' = SI base unit of the metric's
   * dimension (what SPICE prints: V/s, m²), 'metric' = the metric's display unit (V/µs).
   */
  bareUnit: 'si' | 'metric';
  cornerOverrides?: Record<string, string>;
  valueOverrides?: Record<string, string>;
  duplicatePolicy?: Record<string, DuplicatePolicy>;
}

const condKey = (c: string) => c.trim().toLowerCase().replace(/\s+/g, ' ');
const measureKey = (name: string) => normName(name) || name.trim().toLowerCase();

function cornerNotes(f: CornerFields): RowIssue[] {
  const out: RowIssue[] = f.inferred.map((t) => ({ level: 'warn' as const, code: 'inferred', text: `Inferred: ${t}` }));
  if (f.unrecognized.length) out.push({ level: 'info', code: 'unrecognized', text: `Kept as written: ${f.unrecognized.join(' ')}` });
  return out;
}

export function buildPlan(input: PlanInput): ImportPlan {
  const matcher = new MetricMatcher(input.metrics);
  const metricByKey = new Map(input.metrics.map((m) => [m.key, m]));
  const multi = input.sources.length > 1;

  // ── corners
  const corners = new Map<string, PlanCorner>();
  input.sources.forEach((src, si) => {
    const fileFields = multi ? fieldsFromFileName(src.name) : null;
    for (const c of src.corners) {
      const key = `${si}|${c.key}`;
      const fromFileName = !!fileFields && (!hasCornerInfo(c.fields) || c.key === '');
      const fields = fileFields ? mergeFields(fileFields, c.fields) : c.fields;
      const autoCondition = hasCornerInfo(fields) ? reconcileCondition(fields, input.existingConditions) : input.defaultCondition.trim();
      const ov = input.cornerOverrides?.[key];
      corners.set(key, {
        key,
        sourceIndex: si,
        sourceName: src.name,
        sourceLabel: c.sourceLabel,
        fields,
        autoCondition,
        // A typed override is reconciled like manual entry: the same corner reuses the recorded spelling.
        condition: ov !== undefined ? reconcileManualCondition(ov, input.existingConditions).condition : autoCondition,
        overridden: ov !== undefined,
        fromFileName,
        notes: cornerNotes(fields),
        rows: 0,
        runId: c.runId ?? null,
      });
    }
  });
  const cornerList = [...corners.values()];
  const withInfo = cornerList.filter((c) => hasCornerInfo(c.fields)).length;
  for (const c of cornerList) {
    if (!hasCornerInfo(c.fields) && withInfo > 0 && !c.overridden)
      c.notes.push({ level: 'warn', code: 'no-corner', text: `No condition in the source — recorded as ${c.condition || 'nominal'}` });
    if (c.fromFileName) c.notes.push({ level: 'info', code: 'file-name', text: `Condition read from file name “${c.sourceName}”` });
  }
  const byCondition = new Map<string, PlanCorner[]>();
  for (const c of cornerList) byCondition.set(condKey(c.condition), [...(byCondition.get(condKey(c.condition)) ?? []), c]);
  for (const group of byCondition.values())
    if (group.length > 1)
      for (const c of group)
        c.notes.push({ level: 'warn', code: 'shared', text: `${group.length} source corners share the condition “${c.condition || 'nominal'}”` });

  // ── rows
  const rows: PlanRow[] = [];
  input.sources.forEach((src, si) => {
    for (const rec of src.records) {
      const id = `${si}/${rec.id}`;
      const cornerKey = `${si}|${rec.cornerKey}`;
      const corner = corners.get(cornerKey);
      if (corner) corner.rows++;
      const condition = corner?.condition ?? input.defaultCondition.trim();
      const match = matcher.match(rec.name, input.rules);
      const rule = match.rule as PlanRule | undefined;
      const valueText = input.valueOverrides?.[id] ?? rec.valueText;
      const row: PlanRow = { id, sourceIndex: si, record: rec, cornerKey, condition, match, metric: null, take: 'value', valueText, unit: '', value: null, issues: [], state: 'ok' };
      rows.push(row);
      if (valueText !== rec.valueText) row.issues.push({ level: 'info', code: 'edited', text: `Value edited (was “${rec.valueText}”)` });
      if (match.ignored) {
        row.state = 'ignored';
        continue;
      }
      if (!match.metricKey) {
        row.issues.push({ level: 'error', code: 'unmapped', text: `“${rec.name}” is not mapped to a metric` });
        continue;
      }
      const metric = metricByKey.get(match.metricKey) ?? null;
      if (!metric) {
        row.issues.push({ level: 'error', code: 'unknown-metric', text: `Mapped to “${match.metricKey}”, which is not in the metric library` });
        continue;
      }
      row.metric = metric;
      if (match.via === 'inferred' && match.detail) row.issues.push({ level: 'info', code: 'inferred-name', text: `Matched ${metric.name} ${match.detail}` });

      const parsed = parseValueText(valueText);
      if (parsed.kind === 'empty') {
        row.issues.push({ level: 'error', code: 'missing', text: 'No value' });
        continue;
      }
      if (parsed.kind === 'invalid') {
        row.issues.push({ level: 'error', code: 'invalid', text: parsed.reason });
        continue;
      }
      const dim = metricDim(metric);
      let take: Take = rule?.take ?? 'value';
      if (!rule?.take) {
        if (parsed.kind === 'complex' && dim === 'angle') take = 'phase';
        else if (rec.at && rec.exprForm && (dim === 'freq' || dim === 'time')) take = 'at';
      }
      row.take = take;

      let num: number;
      let unit: string;
      const declared = rule?.unit?.trim() || rec.unitHint || match.unitFromName || '';
      if (take === 'phase') {
        if (parsed.kind !== 'complex') {
          row.issues.push({ level: 'error', code: 'take', text: 'Phase requested, but the value is not complex' });
          continue;
        }
        num = parsed.phase;
        unit = '°';
      } else if (take === 'at') {
        const a = rec.at ? parseValueText(rec.at) : null;
        if (!a || a.kind !== 'number') {
          row.issues.push({ level: 'error', code: 'take', text: rec.at ? `Cannot read “at” value “${rec.at}”` : 'No “at” value on this line' });
          continue;
        }
        num = a.value;
        unit = a.unit;
        row.issues.push({ level: 'info', code: 'take-at', text: `Using the “at” value (${rec.at}), not ${valueText}` });
      } else {
        num = parsed.value;
        unit = parsed.unit;
        if (parsed.kind === 'complex') row.issues.push({ level: 'info', code: 'complex', text: `Magnitude of ${valueText}` });
      }
      // Combine an inline prefix with a declared unit ("20.8meg" + header "Hz"), and
      // refuse an inline unit that contradicts the declared one.
      if (take === 'value' && declared) {
        const inline = parseUnit(unit);
        const decl = parseUnit(declared);
        if (!unit) unit = declared;
        else if (inline && inline.dim === 'none') unit = `${unit}${declared}`;
        else if (inline && decl && decl.dim !== 'none' && inline.dim !== decl.dim) {
          row.issues.push({ level: 'error', code: 'unit-mismatch', text: `Value says “${unit}” but ${rec.unitHintFrom || 'the mapping'} says “${declared}”` });
          continue;
        }
      }
      let bareNote = '';
      if (input.bareUnit === 'si' && take !== 'phase') {
        const inline = parseUnit(unit);
        const si = siUnitFor(metric.unit);
        if (inline && inline.dim === 'none' && si) {
          const same = parseUnit(si);
          const target = parseUnit(metric.unit);
          if (same && target && (same.exp10 !== target.exp10 || same.mult !== target.mult)) bareNote = `No unit stated — read as SI ${si}`;
          unit = `${unit}${si}`;
        }
      }
      row.unit = unit;
      if (bareNote) row.issues.push({ level: 'warn', code: 'assumed-si', text: bareNote });
      if (rule?.abs && num < 0) {
        num = -num;
        row.issues.push({ level: 'info', code: 'abs', text: 'Sign removed (magnitude)' });
      }
      const conv = convertToMetric(num, unit, metric.unit);
      if (!conv.ok) {
        row.issues.push({ level: 'error', code: 'unit', text: conv.reason });
        continue;
      }
      row.value = conv.value;
      if (conv.note) row.issues.push({ level: 'info', code: 'converted', text: `Converted ${conv.note}` });
      if (conv.assumed && metric.si && metric.unit) row.issues.push({ level: 'info', code: 'assumed', text: `No unit stated — read as ${metric.unit}` });
      if (conv.value < 0 && (dim === 'power' || dim === 'current') && !rule?.abs)
        row.issues.push({ level: 'warn', code: 'negative', text: 'Negative — SPICE reports supply current as negative; set “use magnitude” in the mapping if that is the case' });
      const rejection = conventionIssue(metric, conv.value);
      if (rejection && !rule?.abs)
        row.issues.push({ level: 'warn', code: 'rejection-sign', text: `${rejection} If the simulator reports it as a gain, set “use magnitude” in the mapping.` });
      if (conv.value <= 0 && (dim === 'freq' || dim === 'time'))
        row.issues.push({ level: 'warn', code: 'nonpositive', text: `${metric.name} ≤ 0 is unusual` });
    }
  });
  for (const r of rows) {
    if (r.state === 'ignored') continue;
    r.state = r.issues.some((i) => i.level === 'error') ? 'error' : r.issues.some((i) => i.level === 'warn') ? 'warn' : 'ok';
  }

  // ── duplicates within the import (same metric + condition)
  const live = () => rows.filter((r) => r.state === 'ok' || r.state === 'warn');
  const groups = new Map<string, PlanRow[]>();
  for (const r of live()) {
    const k = `${r.metric!.key}@${condKey(r.condition)}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const duplicates: DuplicateGroup[] = [];
  for (const [key, members] of groups) {
    if (members.length < 2) continue;
    const metric = members[0]!.metric!;
    const allSame = members.every((m) => m.value === members[0]!.value);
    const policy: DuplicatePolicy = input.duplicatePolicy?.[key] ?? (allSame || metric.direction === 'none' ? 'first' : 'worst');
    duplicates.push({ key, metricKey: metric.key, condition: members[0]!.condition, rowIds: members.map((m) => m.id), policy });
    let keep: PlanRow[];
    if (policy === 'all') keep = members;
    else if (policy === 'first') keep = [members[0]!];
    else if (policy === 'last') keep = [members.at(-1)!];
    else {
      const sign = metric.direction === 'none' ? 0 : (metric.direction === 'max') === (policy === 'best') ? 1 : -1;
      keep = [members.reduce((a, b) => (sign * (b.value! - a.value!) > 0 ? b : a))];
    }
    for (const m of members) {
      m.dupGroup = key;
      if (keep.includes(m)) {
        m.issues.push({ level: 'warn', code: 'duplicate', text: `${members.length} values for ${metric.name} @ ${m.condition || 'nominal'} — ${policy === 'all' ? 'keeping all' : `kept (${policy})`}` });
        m.state = 'warn';
      } else {
        m.issues.push({ level: 'warn', code: 'duplicate', text: `Duplicate of ${metric.name} @ ${m.condition || 'nominal'} — not imported (${policy})` });
        m.state = 'dropped';
      }
    }
  }

  // ── conflicts with results already in the revision
  const conflicts: Conflict[] = [];
  const replace = new Set<string>();
  for (const r of live()) {
    const existing = input.existingResults.filter((e) => e.metricKey === r.metric!.key && condKey(e.condition) === condKey(r.condition));
    if (!existing.length) continue;
    conflicts.push({ rowId: r.id, metricKey: r.metric!.key, condition: r.condition, existing });
    const where = `${r.metric!.name} @ ${r.condition || 'nominal'}`;
    if (input.conflictPolicy === 'skip') {
      r.issues.push({ level: 'warn', code: 'conflict', text: `${where} already recorded — skipped (existing kept)` });
      r.state = 'dropped';
    } else if (input.conflictPolicy === 'replace') {
      for (const e of existing) replace.add(e.id);
      r.issues.push({ level: 'warn', code: 'conflict', text: `${where} already recorded — will replace ${existing.length} existing (restored if this run is removed)` });
      r.state = 'warn';
    } else {
      r.issues.push({ level: 'warn', code: 'conflict', text: `${where} already recorded — both kept` });
      r.state = 'warn';
    }
  }

  // ── measures (one line per source name, where mapping is decided)
  const measures = new Map<string, PlanMeasure>();
  for (const r of rows) {
    const k = measureKey(r.record.name);
    let m = measures.get(k);
    if (!m) {
      const rule = r.match.rule as PlanRule | undefined;
      m = {
        name: r.record.name,
        count: 0,
        sample: r.record.valueText,
        match: r.match,
        metricKey: r.match.metricKey,
        declaredUnit: rule?.unit || r.record.unitHint || r.match.unitFromName || '',
        canTakeAt: false,
        canTakePhase: false,
        take: r.take,
        abs: !!rule?.abs,
        errors: 0,
        warnings: 0,
      };
      measures.set(k, m);
    }
    m.count++;
    if (r.record.at) m.canTakeAt = true;
    if (parseValueText(r.valueText).kind === 'complex') m.canTakePhase = true;
    if (r.state === 'error') m.errors++;
    if (r.issues.some((i) => i.level === 'warn')) m.warnings++;
  }

  const commit: CommitRow[] = live().map((r) => ({
    rowId: r.id,
    metricKey: r.metric!.key,
    value: r.value!,
    condition: r.condition,
    cornerKey: r.cornerKey,
    origin: { name: r.record.name, ref: r.record.ref, raw: r.valueText + (r.record.at && r.take === 'at' ? ` at ${r.record.at}` : ''), unit: r.unit },
  }));
  const counts: Record<RowState, number> = { ok: 0, warn: 0, error: 0, ignored: 0, dropped: 0 };
  for (const r of rows) counts[r.state]++;
  const blocking: string[] = [];
  if (rows.length === 0) blocking.push('No measurements found in the source');
  else if (commit.length === 0) blocking.push('Nothing to import — every measurement is excluded or has a problem');

  return { rows, corners: cornerList, measures: [...measures.values()], duplicates, conflicts, commit, replaceIds: [...replace], counts, blocking };
}

/** Run corners as stored on the SimRun (only those that produced results). */
export function runCorners(plan: ImportPlan): Array<{ condition: string; sourceLabel: string; fields: CornerFields; runId: string | null; results: number }> {
  const counts = new Map<string, number>();
  for (const c of plan.commit) counts.set(c.cornerKey, (counts.get(c.cornerKey) ?? 0) + 1);
  return plan.corners
    .filter((c) => counts.has(c.key))
    .map((c) => ({ condition: c.condition, sourceLabel: c.sourceLabel || formatCondition(c.fields), fields: c.fields, runId: c.runId, results: counts.get(c.key)! }));
}

/** Short, stable content hash (cyrb53) of the source texts, for duplicate-import detection. */
export function fingerprint(texts: readonly string[]): string {
  const norm = texts.map((t) => t.replace(/\r\n?/g, '\n').trim()).sort().join('\n\u0000\n');
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < norm.length; i++) {
    const ch = norm.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}
