import { describe, expect, it } from 'vitest';
import { compareCorners, conditionMatches, describeCondition, isNominalCondition, resolveNominal, sameCorner } from './corners';
import { evaluateSpec, nominalValue, worstValue } from './compliance';
import { metricDeltas } from './diff';
import { BUILTIN_METRICS } from './metrics';
import { buildComparison, displayValue } from './tradeoff';
import type { Result, Spec } from './types';

let n = 0;
const res = (metricKey: string, value: number, condition = '', over: Partial<Result> = {}): Result => ({
  id: `r${++n}`,
  projectId: 'p',
  revisionId: 'rev',
  metricKey,
  value,
  condition,
  source: 'simulation',
  note: '',
  createdAt: n,
  updatedAt: n,
  ...over,
});
const spec = (p: Partial<Spec>): Spec => ({
  id: 's',
  projectId: 'p',
  blockId: null,
  metricKey: 'phase_margin',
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

describe('conditionMatches — field-wise, never substring', () => {
  it('does not let 3V select 3.3V, nor 27°C select 127°C (the M2 bugs)', () => {
    expect(conditionMatches('3V', 'TT 27°C 3.3V')).toBe(false);
    expect(conditionMatches('3V', 'SS 125°C 3V')).toBe(true);
    expect(conditionMatches('27°C', 'FF 127°C 3.3V')).toBe(false);
    expect(conditionMatches('27°C', 'TT 27°C 3.3V')).toBe(true);
  });

  it('keeps process codes apart (SS ≠ SSA, FS ≠ SF, TT ≠ TM)', () => {
    expect(conditionMatches('SS', 'SSA 125°C')).toBe(false);
    expect(conditionMatches('FS', 'SF 27°C')).toBe(false);
    expect(conditionMatches('TT', 'TM 27°C')).toBe(false);
    expect(conditionMatches('ss', 'SS 125°C 3V')).toBe(true);
  });

  it('distinguishes −40 °C from 40 °C, and reads every common spelling', () => {
    expect(conditionMatches('-40°C', 'FF 40°C 3.6V')).toBe(false);
    expect(conditionMatches('-40°C', 'FF -40°C 3.6V')).toBe(true);
    expect(conditionMatches('m40c', 'FF -40°C 3.6V')).toBe(true);
    expect(conditionMatches('temp=-40 vdd=3.6', 'ff_m40c_3v6')).toBe(true);
    expect(conditionMatches('1v8', 'TT 27°C 1.8V')).toBe(true);
    expect(conditionMatches('1v8', 'TT 27°C 18V')).toBe(false);
  });

  it('treats unstated fields as free (partial filters)', () => {
    expect(conditionMatches('SS', 'SS 125°C 3V')).toBe(true);
    expect(conditionMatches('SS', 'SS -40°C 3.6V')).toBe(true);
    expect(conditionMatches('125°C', 'SS 125°C 3V')).toBe(true);
    expect(conditionMatches('SS 125°C', 'SS 125°C')).toBe(true);
    expect(conditionMatches('SS 125°C 3V', 'SS 125°C')).toBe(false); // filter needs a supply the result does not state
  });

  it('requires a stated field to be present in the result', () => {
    expect(conditionMatches('SS', '')).toBe(false);
    expect(conditionMatches('125°C', 'SS')).toBe(false);
    expect(conditionMatches('', '')).toBe(true);
    expect(conditionMatches('  ', 'SS 125°C')).toBe(true);
  });

  it('matches custom and unknown tokens exactly, case-insensitively', () => {
    expect(conditionMatches('cl=2p', 'TT 27°C cl=2p')).toBe(true);
    expect(conditionMatches('cl=2p', 'TT 27°C cl=20p')).toBe(false);
    expect(conditionMatches('CL=2P', 'TT 27°C cl=2p')).toBe(true);
    expect(conditionMatches('postlayout', 'TT 27°C postlayout')).toBe(true);
    expect(conditionMatches('post', 'TT 27°C postlayout')).toBe(false);
    expect(conditionMatches('hot', 'TT 27°C')).toBe(false);
  });

  it('reads "nominal" / "typ" as the TT process', () => {
    expect(conditionMatches('nominal', 'TT 27°C 3.3V')).toBe(true);
    expect(conditionMatches('typ', 'SS 27°C')).toBe(false);
  });

  it('describes how a filter is read', () => {
    expect(describeCondition('ss_125c')).toBe('process SS · 125 °C');
    expect(describeCondition('')).toBe('all corners');
    expect(describeCondition('hot')).toBe('“hot”');
  });
});

describe('sameCorner', () => {
  it('ignores spelling but not values', () => {
    expect(sameCorner('ss_125c_3v0', 'SS 125°C 3V')).toBe(true);
    expect(sameCorner('SS 125°C 3V', 'SS 125°C 3.3V')).toBe(false);
    expect(sameCorner('SS 125°C', 'SS 125°C 3V')).toBe(false);
    expect(sameCorner('', '')).toBe(true);
  });
});

describe('evaluateSpec with corner-scoped specs', () => {
  const rs = [res('phase_margin', 70, 'TT 27°C 3.3V'), res('phase_margin', 55, 'TT 27°C 3V'), res('phase_margin', 52, 'SS 127°C 3.3V')];

  it('a 3V spec checks only the 3 V corner', () => {
    const e = evaluateSpec(spec({ condition: '3V' }), rs);
    expect(e.checked).toBe(1);
    expect(e.worstCondition).toBe('TT 27°C 3V');
    expect(e.status).toBe('fail');
  });

  it('a 27°C spec ignores the 127 °C corner', () => {
    const e = evaluateSpec(spec({ condition: '27°C', min: 54 }), rs);
    expect(e.checked).toBe(2);
    expect(e.worst).toBe(55);
    expect(e.status).toBe('marginal');
  });

  it('a spec whose condition selects nothing reports no data, never a pass', () => {
    const e = evaluateSpec(spec({ condition: 'FF' }), rs);
    expect(e.status).toBe('no-data');
    expect(e.checked).toBe(0);
  });

  it('reports a deterministic worst corner when margins tie', () => {
    const a = evaluateSpec(spec({ min: 50 }), [res('phase_margin', 55, 'SS 125°C'), res('phase_margin', 55, 'FF -40°C')]);
    const b = evaluateSpec(spec({ min: 50 }), [res('phase_margin', 55, 'FF -40°C'), res('phase_margin', 55, 'SS 125°C')]);
    expect(a.worstCondition).toBe(b.worstCondition);
  });

  it('range specs take the side closest to violation at each corner', () => {
    const r = [res('vout', 1.24, 'SS 125°C'), res('vout', 1.16, 'FF -40°C'), res('vout', 1.2, 'TT 27°C')];
    const e = evaluateSpec(spec({ metricKey: 'vout', kind: 'range', min: 1.15, max: 1.25 }), r);
    expect(e.worstCondition).toBe('SS 125°C');
    expect(e.margin).toBeCloseTo(0.01 / 1.25);
  });
});

describe('resolveNominal', () => {
  it('uses the configured corner when set', () => {
    expect(resolveNominal('TT 27°C 3.3V', ['SS 125°C'])).toMatchObject({ condition: 'TT 27°C 3.3V', source: 'configured' });
  });

  it('auto-selects only when exactly one TT corner is recorded', () => {
    expect(resolveNominal(undefined, ['TT 27°C 3.3V', 'tt_27c_3v3', 'SS 125°C 3V'])).toMatchObject({ source: 'auto' });
    expect(resolveNominal('', ['SS 125°C', 'FF -40°C'])).toMatchObject({ condition: '', source: 'none' });
  });

  it('never chooses between several TT corners', () => {
    const r = resolveNominal('', ['TT 27°C 3.3V', 'TT 125°C 3.3V', 'TT 27°C 3V']);
    expect(r.source).toBe('none');
    expect(r.condition).toBe('');
    expect(r.reason).toMatch(/3 different TT corners/);
  });

  it('auto picks the most-used spelling deterministically', () => {
    expect(resolveNominal('', ['tt_27c', 'TT 27°C', 'TT 27°C']).condition).toBe('TT 27°C');
    expect(resolveNominal('', ['TT 27°C', 'tt_27c']).condition).toBe(resolveNominal('', ['tt_27c', 'TT 27°C']).condition);
  });
});

describe('nominalValue with an explicit nominal corner', () => {
  it('picks the configured corner, not the most recently edited TT result (the M2 bug)', () => {
    const rs = [res('gbw', 20e6, 'TT 27°C 3.3V', { updatedAt: 1 }), res('gbw', 12e6, 'TT 125°C 3.3V', { updatedAt: 999 })];
    expect(nominalValue(rs, 'gbw', 'TT 27°C 3.3V')?.value).toBe(20e6);
    expect(nominalValue(rs, 'gbw', 'tt_27c_3v3')?.value).toBe(20e6);
  });

  it('without a nominal corner, only unconditioned results are nominal', () => {
    const rs = [res('gbw', 20e6, 'TT 27°C 3.3V'), res('gbw', 12e6, 'TT 125°C 3.3V')];
    expect(nominalValue(rs, 'gbw')).toBeNull();
    expect(nominalValue([...rs, res('gbw', 15e6, '')], 'gbw')?.value).toBe(15e6);
  });

  it('prefers the nominal corner over an unconditioned entry, and falls back to it', () => {
    const rs = [res('gbw', 15e6, ''), res('gbw', 20e6, 'TT 27°C')];
    expect(nominalValue(rs, 'gbw', 'TT 27°C')?.value).toBe(20e6);
    expect(nominalValue([res('gbw', 15e6, '')], 'gbw', 'TT 27°C')?.value).toBe(15e6);
  });

  it('is independent of record order and edit time', () => {
    const a = res('gbw', 1, 'TT 27°C', { id: 'a', createdAt: 5, updatedAt: 100 });
    const b = res('gbw', 2, 'TT 27°C', { id: 'b', createdAt: 5, updatedAt: 1 });
    expect(nominalValue([a, b], 'gbw', 'TT 27°C')?.id).toBe(nominalValue([b, a], 'gbw', 'TT 27°C')?.id);
  });

  it('prefers simulated / measured data over a hand estimate at the same corner', () => {
    const hand = res('gbw', 30e6, 'TT 27°C', { source: 'hand-calc', createdAt: 99 });
    const sim = res('gbw', 20e6, 'TT 27°C', { createdAt: 1 });
    expect(nominalValue([hand, sim], 'gbw', 'TT 27°C')?.value).toBe(20e6);
  });

  it('metrics without a direction report the nominal value as "worst", never a random corner', () => {
    const rs = [res('vout', 1.2, 'TT 27°C'), res('vout', 1.3, 'SS 125°C')];
    expect(worstValue(rs, 'vout', 'none', 'TT 27°C')?.value).toBe(1.2);
    expect(worstValue(rs, 'vout', 'none')).toBeNull();
  });

  it('isNominalCondition', () => {
    expect(isNominalCondition('', '')).toBe(true);
    expect(isNominalCondition('TT 27°C', '')).toBe(false);
    expect(isNominalCondition('tt_27c', 'TT 27°C')).toBe(true);
  });
});

describe('nominal corner in deltas and Trade-off Studio', () => {
  const before = [res('gbw', 10e6, 'TT 27°C 3.3V'), res('gbw', 30e6, 'TT -40°C 3.3V')];
  const after = [res('gbw', 12e6, 'TT 27°C 3.3V', { revisionId: 'r2' }), res('gbw', 5e6, 'TT -40°C 3.3V', { revisionId: 'r2' })];
  const gbw = BUILTIN_METRICS.find((m) => m.key === 'gbw')!;

  it('revision deltas compare the nominal corner', () => {
    const d = metricDeltas(BUILTIN_METRICS, before, after, 'TT 27°C 3.3V').find((x) => x.metric.key === 'gbw')!;
    expect(d.before).toBe(10e6);
    expect(d.after).toBe(12e6);
    expect(d.verdict).toBe('better');
    // No nominal corner → no nominal delta rather than an arbitrary one.
    expect(metricDeltas(BUILTIN_METRICS, before, after, '').find((x) => x.metric.key === 'gbw')).toBeUndefined();
  });

  it('Trade-off nominal basis uses the nominal corner', () => {
    expect(displayValue(after, gbw, [], 'nominal', 'TT 27°C 3.3V')).toBe(12e6);
    const c = buildComparison({
      revisions: [{ id: 'rev' } as never, { id: 'r2' } as never],
      results: [...before, ...after],
      specs: [],
      metrics: BUILTIN_METRICS,
      basis: 'nominal',
      objectiveKeys: [],
      nominal: 'TT 27°C 3.3V',
    });
    expect(c.values.get('rev')!.get('gbw')).toBe(10e6);
  });
});

describe('compareCorners', () => {
  it('orders nominal first, then process, temperature, supply', () => {
    const cs = ['SS 125°C 3V', 'FF -40°C 3.6V', 'TT 125°C 3.3V', 'TT 27°C 3.3V', 'TT -40°C 3.3V', 'odd', 'SS -40°C 3V'];
    const sorted = [...cs].sort((a, b) => compareCorners(a, b, 'TT 27°C 3.3V'));
    expect(sorted).toEqual(['TT 27°C 3.3V', 'TT -40°C 3.3V', 'TT 125°C 3.3V', 'FF -40°C 3.6V', 'SS -40°C 3V', 'SS 125°C 3V', 'odd']);
  });
});
