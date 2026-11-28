import { describe, expect, it } from 'vitest';
import { buildComparison, displayValue, relativeDelta, valueStatus } from './tradeoff';
import { BUILTIN_METRICS } from './metrics';
import type { MetricDef, Result, Revision, Spec } from './types';

const M = (k: string) => BUILTIN_METRICS.find((m) => m.key === k)!;
let n = 0;
const res = (revisionId: string, metricKey: string, value: number, condition = ''): Result => ({
  id: `x${++n}`,
  projectId: 'p',
  revisionId,
  metricKey,
  value,
  condition,
  source: 'simulation',
  note: '',
  createdAt: n,
  updatedAt: n,
});
const spec = (metricKey: string, kind: Spec['kind'], min: number | null, max: number | null, extra: Partial<Spec> = {}): Spec => ({
  id: `s-${metricKey}-${kind}`,
  projectId: 'p',
  blockId: null,
  metricKey,
  kind,
  min,
  max,
  condition: '',
  priority: 'must',
  note: '',
  createdAt: 0,
  updatedAt: 0,
  ...extra,
});
const rev = (id: string): Revision => ({
  id,
  projectId: 'p',
  blockId: 'b',
  label: id,
  title: '',
  parentId: null,
  status: 'simulated',
  change: '',
  rationale: '',
  params: [],
  createdAt: 0,
  updatedAt: 0,
});

describe('displayValue', () => {
  const rs = [res('r', 'phase_margin', 66, 'TT 27°C'), res('r', 'phase_margin', 58, 'SS 125°C'), res('r', 'phase_margin', 69, 'FF -40°C')];
  it('nominal picks the nominal corner, worst picks the worst corner', () => {
    expect(displayValue(rs, M('phase_margin'), [], 'nominal', 'TT 27°C')).toBe(66);
    expect(displayValue(rs, M('phase_margin'), [], 'nominal')).toBeNull();
    expect(displayValue(rs, M('phase_margin'), [], 'worst')).toBe(58);
  });
  it('worst for a min-is-better metric is the largest value', () => {
    const p = [res('r', 'power', 470e-6, 'TT'), res('r', 'power', 520e-6, 'FF')];
    expect(displayValue(p, M('power'), [], 'worst')).toBe(520e-6);
  });
  it('worst for a range spec on a direction-less metric is the corner closest to / beyond a bound', () => {
    const v = [res('r', 'vout', 1.2, 'TT'), res('r', 'vout', 1.16, 'SS'), res('r', 'vout', 1.245, 'FF')];
    const s = [spec('vout', 'range', 1.15, 1.25)];
    // 1.245 is 0.4 % from the upper bound; 1.16 is 0.87 % from the lower bound.
    expect(displayValue(v, M('vout'), s, 'worst')).toBe(1.245);
    expect(displayValue(v, M('vout'), [], 'worst', 'TT')).toBe(1.2); // no spec, no direction → nominal
    expect(displayValue(v, M('vout'), [], 'worst')).toBeNull(); // …and no nominal corner → no value, not a guess
  });
});

describe('valueStatus', () => {
  it('judges the shown value, ignoring corner-specific specs', () => {
    const s = [spec('phase_margin', 'min', 60, null), spec('phase_margin', 'min', 70, null, { id: 'x', condition: 'TT' })];
    expect(valueStatus(66, 'phase_margin', s)).toBe('pass');
    expect(valueStatus(61, 'phase_margin', s)).toBe('marginal');
    expect(valueStatus(58, 'phase_margin', s)).toBe('fail');
    expect(valueStatus(null, 'phase_margin', s)).toBe('no-data');
    expect(valueStatus(80, 'gbw', s)).toBe('no-data');
  });
});

describe('buildComparison', () => {
  const revs = [rev('R1'), rev('R2'), rev('R3')];
  const results = [
    res('R1', 'dc_gain', 68),
    res('R1', 'power', 380e-6),
    res('R2', 'dc_gain', 78),
    res('R2', 'power', 470e-6),
    res('R2', 'power', 600e-6, 'FF'),
    res('R3', 'dc_gain', 77),
    res('R3', 'power', 480e-6),
    res('R3', 'slew_rate', 10),
  ];
  const specs = [spec('dc_gain', 'min', 70, null), spec('power', 'max', 500e-6, null), spec('slew_rate', 'min', 9, null, { priority: 'should' })];
  it('columns are metrics with data, in library order; default objectives are must-specs', () => {
    const c = buildComparison({ revisions: revs, results, specs, metrics: BUILTIN_METRICS, basis: 'nominal', objectiveKeys: null });
    expect(c.columns.map((m) => m.key)).toEqual(['dc_gain', 'power', 'slew_rate']);
    expect(c.objectiveKeys).toEqual(['dc_gain', 'power']);
    // R3 is dominated by R2 (less gain, more power) at nominal.
    expect([...c.front.front].sort()).toEqual(['R1', 'R2']);
    expect(c.front.dominatedBy.get('R3')).toEqual(['R2']);
  });
  it('worst basis changes the front', () => {
    const c = buildComparison({ revisions: revs, results, specs, metrics: BUILTIN_METRICS, basis: 'worst', objectiveKeys: null });
    expect(c.values.get('R2')!.get('power')).toBe(600e-6);
    // R2 now burns more than R3 → R3 is no longer dominated.
    expect([...c.front.front].sort()).toEqual(['R1', 'R2', 'R3']);
  });
  it('explicit objectives, ignoring direction-less metrics', () => {
    const metrics: MetricDef[] = [...BUILTIN_METRICS];
    const c = buildComparison({ revisions: revs, results, specs, metrics, basis: 'nominal', objectiveKeys: ['dc_gain', 'vout', 'nonexistent'] });
    expect(c.objectives.map((o) => o.key)).toEqual(['dc_gain']);
    expect([...c.front.front]).toEqual(['R2']);
  });
  it('empty objectives put everything on the front only if complete', () => {
    const c = buildComparison({ revisions: revs, results, specs, metrics: BUILTIN_METRICS, basis: 'nominal', objectiveKeys: [] });
    expect(c.objectives).toEqual([]);
    expect(c.front.front.size).toBe(3);
  });
});

describe('relativeDelta', () => {
  it('direction-aware improvement', () => {
    const d = relativeDelta(78, 70, M('dc_gain'));
    expect(d.rel).toBeCloseTo(8 / 70);
    expect(d.better).toBe(true);
    expect(relativeDelta(470e-6, 400e-6, M('power')).better).toBe(false);
    expect(relativeDelta(1.2, 1.1, M('vout')).better).toBeNull();
    expect(relativeDelta(5, 0, M('dc_gain'))).toEqual({ rel: null, better: null });
    expect(relativeDelta(null, 1, M('dc_gain')).rel).toBeNull();
  });
});
