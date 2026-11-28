import { describe, expect, it } from 'vitest';
import { compareMetric, compareRevisions, isHiddenRegression } from './compare';
import { cornerKey } from './corners';
import { buildCornerMatrix, cornerSubLabel, groupColumns } from './matrix';
import { BUILTIN_METRICS } from './metrics';
import type { MetricDef, Result, Spec } from './types';

let n = 0;
const res = (metricKey: string, value: number, condition: string, over: Partial<Result> = {}): Result => ({
  id: `r${++n}`,
  projectId: 'p',
  revisionId: 'a',
  metricKey,
  value,
  condition,
  source: 'simulation',
  note: '',
  createdAt: n,
  updatedAt: n,
  ...over,
});
const spec = (metricKey: string, kind: Spec['kind'], min: number | null, max: number | null, condition = ''): Spec => ({
  id: `s${++n}`,
  projectId: 'p',
  blockId: null,
  metricKey,
  kind,
  min,
  max,
  condition,
  priority: 'must',
  note: '',
  createdAt: 0,
  updatedAt: 0,
});
const M = (k: string) => BUILTIN_METRICS.find((m) => m.key === k)!;
const NOM = 'TT 27°C 3.3V';

// A typical PVT sweep: 5 corners, PM / GBW / power.
const sweep = (rev: string, pm: number[], gbw: number[], pwr: number[]) => {
  const cs = ['TT 27°C 3.3V', 'SS 125°C 3V', 'FF -40°C 3.6V', 'SS -40°C 3V', 'FF 125°C 3.6V'];
  return cs.flatMap((c, i) => [res('phase_margin', pm[i]!, c, { revisionId: rev }), res('gbw', gbw[i]!, c, { revisionId: rev }), res('power', pwr[i]!, c, { revisionId: rev })]);
};

describe('buildCornerMatrix', () => {
  const rs = sweep('a', [64, 57, 69, 60, 61], [20e6, 14e6, 27e6, 16e6, 22e6], [470e-6, 430e-6, 540e-6, 420e-6, 560e-6]);
  const specs = [spec('phase_margin', 'min', 60, null), spec('power', 'max', 500e-6, null)];
  const m = buildCornerMatrix({ results: rs, metrics: BUILTIN_METRICS, specs, nominal: NOM });

  it('makes one column per corner, nominal first, ordered by process / temperature / supply', () => {
    expect(m.columns.map((c) => c.label)).toEqual(['TT 27°C 3.3V', 'FF -40°C 3.6V', 'FF 125°C 3.6V', 'SS -40°C 3V', 'SS 125°C 3V']);
    expect(m.columns[0]!.nominal).toBe(true);
    expect(groupColumns(m.columns).map((g) => [g.process, g.columns.length])).toEqual([['TT', 1], ['FF', 2], ['SS', 2]]);
    expect(cornerSubLabel(m.columns[1]!)).toBe('-40°C 3.6V');
  });

  it('rows in library order, one cell per recorded corner', () => {
    expect(m.rows.map((r) => r.metric.key)).toEqual(['gbw', 'phase_margin', 'power']);
    expect(m.rows.every((r) => r.cells.size === 5)).toBe(true);
  });

  it('worst corner follows the spec margin when a spec applies', () => {
    const pm = m.rows.find((r) => r.metric.key === 'phase_margin')!;
    expect(pm.worstBasis).toBe('spec');
    expect(m.columns.find((c) => c.key === pm.worstKey)!.label).toBe('SS 125°C 3V');
    expect(pm.cells.get(pm.worstKey!)!.status).toBe('fail');
    expect(pm.status).toBe('fail');
    const pw = m.rows.find((r) => r.metric.key === 'power')!;
    expect(m.columns.find((c) => c.key === pw.worstKey)!.label).toBe('FF 125°C 3.6V');
  });

  it('worst corner follows the direction when no spec applies', () => {
    const g = m.rows.find((r) => r.metric.key === 'gbw')!;
    expect(g.worstBasis).toBe('direction');
    expect(m.columns.find((c) => c.key === g.worstKey)!.label).toBe('SS 125°C 3V');
    expect(g.status).toBe('no-data');
  });

  it('spread is max − min', () => {
    const g = m.rows.find((r) => r.metric.key === 'gbw')!;
    expect(g.spread).toBe(13e6);
    expect(g.spreadRel).toBeCloseTo(13 / 27);
  });

  it('claims no worst corner for a metric with no direction and no spec', () => {
    const v = buildCornerMatrix({ results: [res('vout', 1.2, NOM), res('vout', 1.3, 'SS 125°C')], metrics: BUILTIN_METRICS, specs: [], nominal: NOM });
    expect(v.rows[0]!.worstKey).toBeNull();
    expect(v.rows[0]!.worstBasis).toBeNull();
    expect(v.rows[0]!.spread).toBeCloseTo(0.1);
  });

  it('a range spec judges a direction-less metric by margin', () => {
    const v = buildCornerMatrix({
      results: [res('vout', 1.2, NOM), res('vout', 1.245, 'SS 125°C'), res('vout', 1.16, 'FF -40°C')],
      metrics: BUILTIN_METRICS,
      specs: [spec('vout', 'range', 1.15, 1.25)],
      nominal: NOM,
    });
    const row = v.rows[0]!;
    expect(row.worstBasis).toBe('spec');
    expect(v.columns.find((c) => c.key === row.worstKey)!.label).toBe('SS 125°C');
  });

  it('corner-scoped specs judge only their corners', () => {
    const v = buildCornerMatrix({
      results: [res('phase_margin', 58, NOM), res('phase_margin', 52, 'SS 125°C 3V')],
      metrics: BUILTIN_METRICS,
      specs: [spec('phase_margin', 'min', 55, null, 'SS')],
      nominal: NOM,
    });
    const row = v.rows[0]!;
    expect(row.cells.get(cornerKey(NOM))!.status).toBe('no-data');
    expect(row.cells.get(cornerKey('SS 125°C 3V'))!.status).toBe('fail');
  });

  it('merges spellings of one corner, and flags disagreeing duplicates without averaging', () => {
    const v = buildCornerMatrix({
      results: [res('gbw', 20e6, 'TT 27°C 3.3V', { createdAt: 1 }), res('gbw', 21e6, 'tt_27c_3v3', { createdAt: 2 }), res('gbw', 15e6, 'SS 125°C')],
      metrics: BUILTIN_METRICS,
      specs: [],
      nominal: NOM,
    });
    expect(v.columns).toHaveLength(2);
    const cell = v.rows[0]!.cells.get(cornerKey(NOM))!;
    expect(cell.results).toHaveLength(2);
    expect(cell.conflict).toBe(true);
    expect([20e6, 21e6]).toContain(cell.value);
  });

  it('agreeing duplicates are not a conflict', () => {
    const v = buildCornerMatrix({ results: [res('gbw', 20e6, NOM), res('gbw', 20e6, NOM)], metrics: BUILTIN_METRICS, specs: [], nominal: NOM });
    expect(v.rows[0]!.cells.get(cornerKey(NOM))!.conflict).toBe(false);
  });

  it('keeps unconditioned and unknown corners as their own columns, and lists unknown metrics', () => {
    const v = buildCornerMatrix({
      results: [res('gbw', 1, ''), res('gbw', 2, 'postlayout'), res('nonexistent', 3, NOM), res('gbw', Number.NaN, NOM)],
      metrics: BUILTIN_METRICS,
      specs: [],
      nominal: '',
    });
    expect(v.columns.map((c) => c.label)).toEqual(['', 'postlayout']);
    expect(v.columns[0]!.nominal).toBe(true);
    expect(cornerSubLabel(v.columns[0]!)).toBe('no condition');
    expect(v.unknownMetric.map((r) => r.metricKey)).toEqual(['nonexistent']);
  });

  it('claims no worst corner when there is only one corner', () => {
    const v = buildCornerMatrix({ results: [res('area', 13100, '')], metrics: BUILTIN_METRICS, specs: [spec('area', 'max', null, 20000)], nominal: NOM });
    expect(v.rows[0]!.worstKey).toBeNull();
    expect(v.rows[0]!.status).toBe('pass');
  });

  it('marks one nominal column: the nominal corner, else the unconditioned one', () => {
    const v = buildCornerMatrix({ results: [res('gbw', 1, ''), res('gbw', 2, NOM), res('gbw', 3, 'SS 125°C')], metrics: BUILTIN_METRICS, specs: [], nominal: NOM });
    expect(v.columns.map((c) => [c.label, c.nominal])).toEqual([
      [NOM, true],
      ['SS 125°C', false],
      ['', false],
    ]);
    const w = buildCornerMatrix({ results: [res('gbw', 1, ''), res('gbw', 3, 'SS 125°C')], metrics: BUILTIN_METRICS, specs: [], nominal: NOM });
    expect(w.columns.find((c) => !c.label)!.nominal).toBe(true);
  });

  it('handles an empty revision', () => {
    const v = buildCornerMatrix({ results: [], metrics: BUILTIN_METRICS, specs: [], nominal: NOM });
    expect(v.columns).toEqual([]);
    expect(v.rows).toEqual([]);
  });
});

describe('compareMetric — corner-aware revision comparison', () => {
  const before = sweep('a', [64, 57, 69, 60, 61], [20e6, 14e6, 27e6, 16e6, 22e6], [470e-6, 430e-6, 540e-6, 420e-6, 560e-6]);
  const input = (after: Result[], specs: Spec[] = []) => ({ before, after, metrics: BUILTIN_METRICS, specs, nominal: NOM, beforeLabel: 'R1' });

  it('GBW increased at all shared corners', () => {
    const after = sweep('b', [64, 57, 69, 60, 61], [22e6, 15e6, 29e6, 17e6, 24e6], [470e-6, 430e-6, 540e-6, 420e-6, 560e-6]);
    const c = compareMetric(M('gbw'), input(after));
    expect(c.pattern).toBe('better-everywhere');
    expect(c.better).toBe(5);
    expect(c.summary).toMatch(/^GBW improved at all of 5 shared corners/);
    expect(isHiddenRegression(c)).toBe(false);
  });

  it('PM improved at TT but degraded at SS — flagged as a hidden regression', () => {
    const after = sweep('b', [67, 54, 70, 61, 62], [20e6, 14e6, 27e6, 16e6, 22e6], [470e-6, 430e-6, 540e-6, 420e-6, 560e-6]);
    const c = compareMetric(M('phase_margin'), input(after, [spec('phase_margin', 'min', 55, null)]));
    expect(c.nominal).toMatchObject({ before: 64, after: 67, verdict: 'better' });
    expect(c.pattern).toBe('nominal-better-corner-worse');
    expect(c.worstRegression!.corner).toBe('SS 125°C 3V');
    expect(c.newFailures).toEqual(['SS 125°C 3V']);
    expect(c.summary).toMatch(/improved at nominal \(\+4\.7 %\) but regressed at SS 125°C 3V/);
    expect(c.summary).toMatch(/Now fails its spec at SS 125°C 3V/);
    expect(isHiddenRegression(c)).toBe(true);
  });

  it('power improved nominally but increased at FF (min-is-better metric)', () => {
    const after = sweep('b', [64, 57, 69, 60, 61], [20e6, 14e6, 27e6, 16e6, 22e6], [450e-6, 420e-6, 580e-6, 410e-6, 555e-6]);
    const c = compareMetric(M('power'), input(after));
    expect(c.pattern).toBe('nominal-better-corner-worse');
    expect(c.worse).toBe(1);
    expect(c.worstRegression!.corner).toBe('FF -40°C 3.6V');
    expect(c.worstShared).toMatchObject({ beforeCorner: 'FF 125°C 3.6V', afterCorner: 'FF -40°C 3.6V' });
    expect(c.summary).toMatch(/Worst corner moved from FF 125°C 3.6V to FF -40°C 3.6V/);
  });

  it('a revision that looks better overall but has a new worst-case regression', () => {
    const after = sweep('b', [70, 58, 72, 55, 66], [20e6, 14e6, 27e6, 16e6, 22e6], [470e-6, 430e-6, 540e-6, 420e-6, 560e-6]);
    const c = compareMetric(M('phase_margin'), input(after, [spec('phase_margin', 'min', 58, null)]));
    expect(c.better).toBe(4);
    expect(c.worse).toBe(1);
    expect(c.newFailures).toEqual(['SS -40°C 3V']);
    expect(isHiddenRegression(c)).toBe(true);
  });

  it('never compares different operating conditions', () => {
    const c = compareMetric(M('gbw'), {
      before: [res('gbw', 20e6, 'TT 27°C 3.3V')],
      after: [res('gbw', 10e6, 'SS 125°C 3V', { revisionId: 'b' })],
      metrics: BUILTIN_METRICS,
      specs: [],
      nominal: NOM,
      beforeLabel: 'R1',
    });
    expect(c.shared).toEqual([]);
    expect(c.pattern).toBe('no-shared-corners');
    expect(c.onlyBefore).toEqual(['TT 27°C 3.3V']);
    expect(c.onlyAfter).toEqual(['SS 125°C 3V']);
    expect(c.nominal).toBeNull();
    expect(c.summary).toMatch(/not comparable/);
  });

  it('lists corners present in only one revision, and matches respelled corners', () => {
    const c = compareMetric(M('gbw'), {
      before: [res('gbw', 20e6, 'TT 27°C 3.3V'), res('gbw', 14e6, 'SS 125°C 3V')],
      after: [res('gbw', 21e6, 'tt_27c_3v3', { revisionId: 'b' }), res('gbw', 26e6, 'FF -40°C 3.6V', { revisionId: 'b' })],
      metrics: BUILTIN_METRICS,
      specs: [],
      nominal: NOM,
    });
    expect(c.shared.map((d) => d.corner)).toEqual(['tt_27c_3v3']);
    expect(c.shared[0]!.nominal).toBe(true);
    expect(c.onlyBefore).toEqual(['SS 125°C 3V']);
    expect(c.onlyAfter).toEqual(['FF -40°C 3.6V']);
    expect(c.summary).toMatch(/2 corners recorded in only one revision — not compared/);
  });

  it('treats numerically identical values as unchanged', () => {
    const c = compareMetric(M('gbw'), { before: [res('gbw', 20e6, NOM)], after: [res('gbw', 20e6 * (1 + 1e-9), NOM, { revisionId: 'b' })], metrics: BUILTIN_METRICS, specs: [], nominal: NOM });
    expect(c.pattern).toBe('unchanged');
  });

  it('a direction-less metric is judged by its range spec, or not at all', () => {
    const vout = M('vout');
    const before = [res('vout', 1.2, NOM), res('vout', 1.24, 'SS 125°C')];
    const after = [res('vout', 1.21, NOM, { revisionId: 'b' }), res('vout', 1.2, 'SS 125°C', { revisionId: 'b' })];
    const judged = compareMetric(vout, { before, after, metrics: BUILTIN_METRICS, specs: [spec('vout', 'range', 1.15, 1.25)], nominal: NOM });
    // Nominal moved 1.20 → 1.21 (less margin to 1.25), SS moved 1.24 → 1.20 (more margin).
    expect(judged.shared.find((d) => d.corner === 'SS 125°C')!.verdict).toBe('better');
    expect(judged.shared.find((d) => d.nominal)!.verdict).toBe('worse');
    expect(judged.pattern).toBe('nominal-worse-corner-better');
    const unjudged = compareMetric(vout, { before, after, metrics: BUILTIN_METRICS, specs: [], nominal: NOM });
    expect(unjudged.pattern).toBe('no-direction');
  });

  it('handles a zero before-value without dividing by zero', () => {
    const custom: MetricDef = { key: 'offset_mean', name: 'Offset', unit: 'V', si: true, direction: 'min', description: '', builtin: false, order: 99 };
    const c = compareMetric(custom, { before: [res('offset_mean', 0, NOM)], after: [res('offset_mean', 1e-3, NOM, { revisionId: 'b' })], metrics: [custom], specs: [], nominal: NOM });
    expect(c.shared[0]!.rel).toBeNull();
    expect(c.shared[0]!.verdict).toBe('worse');
    expect(c.summary).toMatch(/regressed/);
  });

  it('compareRevisions covers every metric either side has', () => {
    const cs = compareRevisions({ before: [res('gbw', 1, NOM)], after: [res('power', 1, NOM, { revisionId: 'b' })], metrics: BUILTIN_METRICS, specs: [], nominal: NOM, beforeLabel: 'R1' });
    expect(cs.map((c) => [c.metric.key, c.pattern])).toEqual([
      ['gbw', 'one-sided'],
      ['power', 'one-sided'],
    ]);
    expect(cs[0]!.summary).toBe('GBW: only recorded in R1.');
  });
});
