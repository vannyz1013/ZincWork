import { describe, expect, it } from 'vitest';
import { compareMetric } from './compare';
import { evaluateSpec, worstValue } from './compliance';
import { conventionIssue, isRejectionMetric, metricDescription, specConventionIssue } from './conventions';
import { buildCornerMatrix } from './matrix';
import { BUILTIN_METRICS } from './metrics';
import { checkPrediction } from './prediction';
import { parseSource } from './sim/parsers';
import { buildPlan } from './sim/plan';
import { buildComparison } from './tradeoff';
import type { MetricDef, Result, Revision, Spec } from './types';

const M = (k: string) => BUILTIN_METRICS.find((m) => m.key === k)!;
let n = 0;
const res = (metricKey: string, value: number, condition: string, revisionId = 'a'): Result => ({
  id: `r${++n}`, projectId: 'p', revisionId, metricKey, value, condition, source: 'simulation', note: '', createdAt: n, updatedAt: n,
});
const spec = (metricKey: string, kind: Spec['kind'], min: number | null, max: number | null): Spec => ({
  id: `s${++n}`, projectId: 'p', blockId: null, metricKey, kind, min, max, condition: '', priority: 'must', note: '', createdAt: 0, updatedAt: 0,
});

describe('rejection convention (C6): positive dB, higher is better', () => {
  it('is stated on the built-in metrics, whatever an older database stored', () => {
    expect(M('psrr').direction).toBe('max');
    expect(M('cmrr').direction).toBe('max');
    expect(metricDescription(M('psrr'))).toMatch(/positive number of dB.*Higher is better/);
    // A database created before M3.1 stored an empty description for built-ins.
    expect(metricDescription({ ...M('cmrr'), description: '' })).toMatch(/record 80, not −80/);
    // Custom metrics keep their own text.
    expect(metricDescription({ key: 'x', builtin: false, description: 'mine' })).toBe('mine');
  });

  it('recognises rejection metrics, including custom ones in dB', () => {
    expect(isRejectionMetric(M('psrr'))).toBe(true);
    expect(isRejectionMetric(M('cmrr'))).toBe(true);
    expect(isRejectionMetric({ key: 'psrr_vss', name: 'PSRR (VSS)', unit: 'dB' })).toBe(true);
    expect(isRejectionMetric({ key: 'supply_rej', name: 'Supply rejection', unit: 'dB' })).toBe(true);
    expect(isRejectionMetric({ key: 'psrr_lin', name: 'PSRR', unit: 'V/V' })).toBe(false);
    expect(isRejectionMetric(M('dc_gain'))).toBe(false);
    expect(isRejectionMetric(M('gain_margin'))).toBe(false);
  });

  it('flags negative values with guidance, never anything else', () => {
    expect(conventionIssue(M('psrr'), -62)).toMatch(/enter 62/);
    expect(conventionIssue(M('psrr'), 62)).toBeNull();
    expect(conventionIssue(M('psrr'), 0)).toBeNull();
    expect(conventionIssue(M('psrr'), null)).toBeNull();
    expect(conventionIssue(M('dc_gain'), -3)).toBeNull();
  });

  it('flags gain-style spec bounds and maximum limits', () => {
    expect(specConventionIssue(M('psrr'), { kind: 'max', min: null, max: -40 })).toMatch(/positive rejection/);
    expect(specConventionIssue(M('psrr'), { kind: 'max', min: null, max: 40 })).toMatch(/normally specified as a minimum/);
    expect(specConventionIssue(M('psrr'), { kind: 'min', min: 60, max: null })).toBeNull();
    expect(specConventionIssue(M('gbw'), { kind: 'max', min: null, max: -1 })).toBeNull();
  });

  it('import preview warns on a negative PSRR but keeps the value as written', () => {
    const p = buildPlan({
      sources: [parseSource({ name: 'x.log', text: 'psrr = -62\ncmrr = 85\ngain = -3' })],
      metrics: BUILTIN_METRICS,
      rules: [{ source: 'gain', metricKey: 'dc_gain' }],
      defaultCondition: 'TT 27°C',
      existingConditions: [],
      existingResults: [],
      conflictPolicy: 'skip',
      bareUnit: 'si',
    });
    const row = (k: string) => p.rows.find((r) => r.metric?.key === k)!;
    expect(row('psrr').state).toBe('warn');
    expect(row('psrr').value).toBe(-62);
    expect(row('psrr').issues.some((i) => i.code === 'rejection-sign')).toBe(true);
    expect(row('cmrr').issues.some((i) => i.code === 'rejection-sign')).toBe(false);
    expect(row('dc_gain').issues.some((i) => i.code === 'rejection-sign')).toBe(false);
    // "Use magnitude" in the mapping is the explicit way to convert — then no warning.
    const q = buildPlan({
      sources: [parseSource({ name: 'x.log', text: 'psrr = -62' })],
      metrics: BUILTIN_METRICS,
      rules: [{ source: 'psrr', metricKey: 'psrr', abs: true }],
      defaultCondition: 'TT 27°C',
      existingConditions: [],
      existingResults: [],
      conflictPolicy: 'skip',
      bareUnit: 'si',
    });
    expect(q.rows[0]!.value).toBe(62);
    expect(q.rows[0]!.issues.some((i) => i.code === 'rejection-sign')).toBe(false);
  });
});

describe('every judgment follows the positive convention', () => {
  const psrr = M('psrr');
  const corners = ['TT 27°C', 'SS 125°C', 'FF -40°C'];
  const before = corners.map((c, i) => res('psrr', [62, 55, 70][i]!, c, 'a'));
  const after = corners.map((c, i) => res('psrr', [65, 52, 72][i]!, c, 'b'));

  it('spec margin and worst corner: the lowest rejection governs', () => {
    const e = evaluateSpec(spec('psrr', 'min', 60, null), before);
    expect(e).toMatchObject({ status: 'fail', worst: 55, worstCondition: 'SS 125°C' });
    expect(worstValue(before, 'psrr', 'max')!.value).toBe(55);
    const m = buildCornerMatrix({ results: before, metrics: BUILTIN_METRICS, specs: [spec('psrr', 'min', 50, null)], nominal: 'TT 27°C' });
    expect(m.columns.find((c) => c.key === m.rows[0]!.worstKey)!.label).toBe('SS 125°C');
  });

  it('revision comparison: more rejection is better', () => {
    const c = compareMetric(psrr, { before, after, metrics: BUILTIN_METRICS, specs: [], nominal: 'TT 27°C' });
    expect(c.pattern).toBe('nominal-better-corner-worse');
    expect(c.worstRegression!.corner).toBe('SS 125°C');
    expect(c.shared.find((d) => d.corner === 'FF -40°C')!.verdict).toBe('better');
  });

  it('Trade-off ranking: higher PSRR dominates', () => {
    const revs = [{ id: 'a' }, { id: 'b' }] as Revision[];
    const results = [res('psrr', 60, 'TT', 'a'), res('power', 1e-4, 'TT', 'a'), res('psrr', 70, 'TT', 'b'), res('power', 1e-4, 'TT', 'b')];
    const cmp = buildComparison({ revisions: revs, results, specs: [], metrics: BUILTIN_METRICS, basis: 'nominal', objectiveKeys: ['psrr', 'power'], nominal: 'TT' });
    expect([...cmp.front.front]).toEqual(['b']);
  });

  it('prediction labels: predicting more rejection than simulated is optimistic', () => {
    const c = checkPrediction({ metricKey: 'psrr', value: 70, condition: 'TT 27°C' }, before, psrr, 'TT 27°C');
    expect(c.lean).toBe('optimistic');
    expect(c.diff).toBe(8);
    expect(c.quality).toBe('off'); // 8 dB apart: judged in dB, not percent
  });

  it('a custom rejection metric gets the same guidance', () => {
    const custom: MetricDef = { key: 'psrr_vss', name: 'PSRR (VSS)', unit: 'dB', si: false, direction: 'max', description: '', builtin: false, order: 50 };
    expect(conventionIssue(custom, -40)).toMatch(/PSRR \(VSS\) is recorded as positive rejection/);
  });
});
