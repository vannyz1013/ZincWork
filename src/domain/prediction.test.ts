import { describe, expect, it } from 'vitest';
import { evaluateSheet } from './expr';
import { BUILTIN_METRICS } from './metrics';
import { paramRef, readParamValue, resolveParams } from './params';
import { checkPrediction, sheetDrift, sheetToMetric } from './prediction';
import { contextMismatch, contextSummary } from './runContext';
import type { MetricDef, Result } from './types';

const M = (k: string) => BUILTIN_METRICS.find((m) => m.key === k)!;
let n = 0;
const res = (metricKey: string, value: number, condition: string, over: Partial<Result> = {}): Result => ({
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

describe('revision parameters', () => {
  it('maps names to @ references', () => {
    expect(paramRef('Cc')).toBe('Cc');
    expect(paramRef('M1/M2 (input pair)')).toBe('M1_M2_input_pair');
    expect(paramRef('I_2nd')).toBe('I_2nd');
    expect(paramRef('2nd stage I')).toBe('_2nd_stage_I');
    expect(paramRef('  ')).toBeNull();
  });

  it('reads single quantities in SI, ignoring a trailing note', () => {
    expect(readParamValue('2.4p')).toEqual({ value: 2.4e-12, unit: 'p' });
    expect(readParamValue('2.4pF')).toMatchObject({ value: 2.4e-12 });
    expect(readParamValue('85u')).toMatchObject({ value: 85e-6 });
    expect(readParamValue('85 uA')).toMatchObject({ value: 85e-6 });
    expect(readParamValue('5.2k (poly)')).toMatchObject({ value: 5200 });
    expect(readParamValue('1meg')).toMatchObject({ value: 1e6 });
    expect(readParamValue('3.3')).toMatchObject({ value: 3.3 });
    expect(readParamValue('100 um²')).toMatchObject({ value: 100e-12 });
  });

  it('refuses values that are not one quantity', () => {
    expect(readParamValue('20u/0.5u ×4')).toHaveProperty('error');
    expect(readParamValue('4 fingers')).toHaveProperty('error');
    expect(readParamValue('')).toHaveProperty('error');
    expect(readParamValue('tbd')).toHaveProperty('error');
  });

  it('reports duplicate references as ambiguous instead of picking one', () => {
    const r = resolveParams([
      { name: 'I tail', value: '40u' },
      { name: 'I_tail', value: '50u' },
      { name: 'Cc', value: '2p' },
    ]);
    expect(r.get('I_tail')).toHaveProperty('error');
    expect((r.get('I_tail') as { error: string }).error).toMatch(/ambiguous/);
    expect(r.get('Cc')).toMatchObject({ value: 2e-12 });
  });
});

describe('sheets with @parameters', () => {
  const params = resolveParams([
    { name: 'Cc', value: '2.4p' },
    { name: 'gm1', value: '200u' },
    { name: 'M1 W/L', value: '20u/0.5u ×4' },
  ]);

  it('reads revision parameters and keeps local variables separate', () => {
    const { lines, vars } = evaluateSheet('Cc = 1p\ngbw = @gm1/(2*pi*@Cc) [Hz]\nlocal = gm1x\nx = Cc', { params });
    expect(vars.get('gbw')).toBeCloseTo(200e-6 / (2 * Math.PI * 2.4e-12));
    expect(lines[1]!.params).toEqual(['Cc', 'gm1']);
    expect(lines[1]!.uses).toEqual([]);
    expect(vars.get('x')).toBe(1e-12); // the local Cc, not the revision's
  });

  it('tracks parameter dependencies through variables', () => {
    const { lines } = evaluateSheet('wu = @gm1/@Cc\ngbw = wu/(2*pi)', { params });
    expect(lines[1]!.params).toEqual(['Cc', 'gm1']);
  });

  it('explains missing, unparsable or unavailable parameters', () => {
    const { lines } = evaluateSheet('a = @Rz\nb = @M1_W_L\nc = @', { params });
    expect(lines[0]!.error).toMatch(/no such parameter/);
    expect(lines[1]!.error).toMatch(/not a single quantity/);
    expect(lines[2]!.error).toMatch(/must be followed/);
    expect(evaluateSheet('a = @Cc').lines[0]!.error).toMatch(/no revision selected/);
  });

  it('a parameter changed between revisions changes the result', () => {
    const r4 = evaluateSheet('gbw = @gm1/(2*pi*@Cc)', { params: resolveParams([{ name: 'gm1', value: '200u' }, { name: 'Cc', value: '2p' }]) }).vars.get('gbw')!;
    const r5 = evaluateSheet('gbw = @gm1/(2*pi*@Cc)', { params: resolveParams([{ name: 'gm1', value: '200u' }, { name: 'Cc', value: '4p' }]) }).vars.get('gbw')!;
    expect(r4 / r5).toBeCloseTo(2);
  });

  it('existing sheets without @ evaluate exactly as before', () => {
    const { vars } = evaluateSheet('ID = 10u\nVov = 0.2\ngm = 2*ID/Vov [S]\nAv = db(gm*(1meg || 1meg)) [dB]');
    expect(vars.get('gm')).toBeCloseTo(1e-4);
    expect(vars.get('Av')).toBeCloseTo(33.98, 1);
  });
});

describe('sheetToMetric', () => {
  it('converts the written unit into the metric unit', () => {
    expect(sheetToMetric(12e6, 'Hz', M('gbw'))).toMatchObject({ ok: true, value: 12e6 });
    expect(sheetToMetric(12, 'MHz', M('gbw'))).toMatchObject({ ok: true, value: 12e6 });
    expect(sheetToMetric(1e7, 'V/s', M('slew_rate'))).toMatchObject({ ok: true, value: 10 });
  });

  it('reads a unitless line as SI, which matters for non-SI metric units', () => {
    const c = sheetToMetric(1e7, '', M('slew_rate'));
    expect(c).toMatchObject({ ok: true, value: 10, readAs: 'V/s', assumed: true });
    expect(sheetToMetric(66, '', M('phase_margin'))).toMatchObject({ ok: true, value: 66 });
    expect(sheetToMetric(450e-6, '', M('power'))).toMatchObject({ ok: true, value: 450e-6 });
  });

  it('refuses incompatible units', () => {
    expect(sheetToMetric(1e-4, 'S', M('gbw'))).toMatchObject({ ok: false });
    expect(sheetToMetric(5, 'mA', M('power'))).toMatchObject({ ok: false });
  });
});

describe('checkPrediction', () => {
  const NOM = 'TT 27°C 3.3V';
  const rs = [res('gbw', 10.8e6, NOM), res('gbw', 8e6, 'SS 125°C 3V'), res('gbw', 99e6, NOM, { source: 'hand-calc', createdAt: 999 }), res('phase_margin', 61, NOM)];

  it('12 MHz predicted vs 10.8 MHz simulated → 1.2 MHz, 11.1 %, rough, optimistic', () => {
    const c = checkPrediction({ metricKey: 'gbw', value: 12e6, condition: '' }, rs, M('gbw'), NOM);
    expect(c.state).toBe('compared');
    expect(c.corner).toBe(NOM);
    expect(c.simulated!.value).toBe(10.8e6); // never the hand-calc result
    expect(c.diff).toBeCloseTo(1.2e6);
    expect(c.rel).toBeCloseTo(0.1111, 3);
    expect(c.quality).toBe('rough');
    expect(c.lean).toBe('optimistic');
  });

  it('compares at the chosen corner', () => {
    const c = checkPrediction({ metricKey: 'gbw', value: 8.4e6, condition: 'ss_125c_3v0' }, rs, M('gbw'), NOM);
    expect(c.simulated!.value).toBe(8e6);
    expect(c.quality).toBe('close');
  });

  it('a min-is-better metric: predicting less power than simulated is optimistic', () => {
    const c = checkPrediction({ metricKey: 'power', value: 400e-6, condition: NOM }, [res('power', 500e-6, NOM)], M('power'), NOM);
    expect(c.lean).toBe('optimistic');
    expect(c.quality).toBe('rough');
  });

  it('judges dB and degree metrics by absolute difference', () => {
    expect(checkPrediction({ metricKey: 'phase_margin', value: 63, condition: '' }, rs, M('phase_margin'), NOM)).toMatchObject({ quality: 'close', diff: 2 });
    expect(checkPrediction({ metricKey: 'phase_margin', value: 75, condition: '' }, rs, M('phase_margin'), NOM)).toMatchObject({ quality: 'off' });
  });

  it('handles a zero simulated value without dividing by zero', () => {
    const custom: MetricDef = { key: 'vos', name: 'Offset', unit: 'V', si: true, direction: 'min', description: '', builtin: false, order: 99 };
    const c = checkPrediction({ metricKey: 'vos', value: 1e-3, condition: NOM }, [res('vos', 0, NOM)], custom, NOM);
    expect(c.rel).toBeNull();
    expect(c.quality).toBeNull();
    expect(c.message).toMatch(/relative error is undefined/);
  });

  it('reports missing data and unknown metrics clearly', () => {
    expect(checkPrediction({ metricKey: 'gbw', value: 1, condition: 'FF -40°C' }, rs, M('gbw'), NOM)).toMatchObject({ state: 'no-result' });
    expect(checkPrediction({ metricKey: 'gbw', value: 1, condition: '' }, rs, M('gbw'), '')).toMatchObject({ state: 'no-result' });
    expect(checkPrediction({ metricKey: 'nope', value: 1, condition: '' }, rs, undefined, NOM)).toMatchObject({ state: 'unknown-metric' });
  });

  it('recognises an exact match', () => {
    expect(checkPrediction({ metricKey: 'gbw', value: 10.8e6, condition: '' }, rs, M('gbw'), NOM).lean).toBe('exact');
  });

  it('sheetDrift reports a changed sheet without touching the prediction', () => {
    expect(sheetDrift({ sheetValue: 12e6 }, 12e6)).toBeNull();
    expect(sheetDrift({ sheetValue: 12e6 }, 13e6)).toBe(13e6);
    expect(sheetDrift({ sheetValue: 12e6 }, undefined)).toBeNull();
  });
});

describe('run context', () => {
  it('summarises only filled fields', () => {
    expect(contextSummary({ testbench: 'ac', load: '', models: 'tt lib' })).toBe('testbench ac · models tt lib');
    expect(contextSummary(undefined)).toBe('');
  });

  it('flags differing fields, ignoring unknown ones and spelling of whitespace / case', () => {
    expect(contextMismatch([{ context: { load: 'CL=2p' } }], [{ context: { load: 'CL=0.5p' } }])).toEqual(['load: CL=2p vs CL=0.5p']);
    expect(contextMismatch([{ context: { load: 'CL = 2p' } }], [{ context: { load: 'cl=2P' } }])).toEqual([]);
    expect(contextMismatch([{ context: { load: 'CL=2p' } }], [{}])).toEqual([]);
    expect(contextMismatch([], [{ context: { models: 'post-layout' } }])).toEqual([]);
  });
});
