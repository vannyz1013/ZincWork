import { describe, expect, it } from 'vitest';
import { describeTarget, evaluateSpec, marginOf, nominalValue, summarize, worstValue } from './compliance';
import type { Result, Spec } from './types';

const spec = (p: Partial<Spec>): Spec => ({
  id: 's',
  projectId: 'p',
  blockId: null,
  metricKey: 'pm',
  kind: 'min',
  min: 60,
  max: null,
  condition: '',
  priority: 'must',
  note: '',
  createdAt: 0,
  updatedAt: 0,
  ...p,
});
let n = 0;
const res = (metricKey: string, value: number, condition = '', updatedAt = ++n): Result => ({
  id: `r${n}`,
  projectId: 'p',
  revisionId: 'rev',
  metricKey,
  value,
  condition,
  source: 'simulation',
  note: '',
  createdAt: 0,
  updatedAt,
});

describe('marginOf', () => {
  it('computes relative margins for each kind', () => {
    expect(marginOf({ kind: 'min', min: 60, max: null }, 66)).toBeCloseTo(0.1);
    expect(marginOf({ kind: 'max', min: null, max: 500e-6 }, 470e-6)).toBeCloseTo(0.06);
    expect(marginOf({ kind: 'range', min: 1.15, max: 1.25 }, 1.24)).toBeCloseTo(0.01 / 1.25);
    expect(marginOf({ kind: 'min', min: 0, max: null }, -2)).toBe(-2);
  });
});

describe('evaluateSpec', () => {
  it('the worst corner governs', () => {
    const e = evaluateSpec(spec({}), [res('pm', 66, 'TT'), res('pm', 58, 'SS 125°C'), res('pm', 69, 'FF')]);
    expect(e.status).toBe('fail');
    expect(e.worst).toBe(58);
    expect(e.worstCondition).toBe('SS 125°C');
    expect(e.checked).toBe(3);
  });
  it('flags marginal passes', () => {
    expect(evaluateSpec(spec({}), [res('pm', 61.5)]).status).toBe('marginal');
    expect(evaluateSpec(spec({}), [res('pm', 66)]).status).toBe('pass');
  });
  it('filters by condition text', () => {
    const e = evaluateSpec(spec({ condition: 'tt' }), [res('pm', 66, 'TT 27°C'), res('pm', 40, 'SS')]);
    expect(e.status).toBe('pass');
    expect(e.checked).toBe(1);
  });
  it('no-data when nothing matches', () => {
    expect(evaluateSpec(spec({}), [res('gain', 70)]).status).toBe('no-data');
  });
});

describe('summarize', () => {
  it('counts and checks must specs', () => {
    const a = evaluateSpec(spec({}), [res('pm', 66)]);
    const b = evaluateSpec(spec({ metricKey: 'gain', priority: 'should' }), []);
    expect(summarize([a, b])).toMatchObject({ pass: 1, noData: 1, total: 2, mustMet: true, score: 1 });
    const c = evaluateSpec(spec({ metricKey: 'gain' }), []);
    expect(summarize([a, c]).mustMet).toBe(false);
    expect(summarize([]).mustMet).toBe(false);
  });
});

describe('nominal / worst value', () => {
  it('uses the nominal corner, else an unconditioned result — never an arbitrary TT one', () => {
    const rs = [res('g', 1, 'SS'), res('g', 2, 'TT 27°C'), res('g', 3, 'FF')];
    expect(nominalValue(rs, 'g', 'TT 27°C')?.value).toBe(2);
    expect(nominalValue(rs, 'g')).toBeNull();
    expect(nominalValue([...rs, res('g', 9, '')], 'g')?.value).toBe(9);
    expect(nominalValue([...rs, res('g', 9, '')], 'g', 'TT 27°C')?.value).toBe(2);
    expect(nominalValue(rs, 'none', 'TT 27°C')).toBeNull();
  });
  it('worst by direction', () => {
    const rs = [res('g', 1, 'SS'), res('g', 2, 'TT'), res('g', 3, 'FF')];
    expect(worstValue(rs, 'g', 'max')?.value).toBe(1);
    expect(worstValue(rs, 'g', 'min')?.value).toBe(3);
  });
});

describe('describeTarget', () => {
  it('renders with units', () => {
    expect(describeTarget({ kind: 'min', min: 20e6, max: null }, { unit: 'Hz', si: true })).toBe('≥ 20 MHz');
    expect(describeTarget({ kind: 'range', min: 1.15, max: 1.25 }, { unit: 'V', si: true })).toBe('1.15 V – 1.25 V');
  });
});
