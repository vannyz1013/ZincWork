import { describe, expect, it } from 'vitest';
import { parseResultsPaste } from './paste';
import { BUILTIN_METRICS } from './metrics';

describe('parseResultsPaste', () => {
  it('reads .meas, CSV and tab formats', () => {
    const r = parseResultsPaste(
      ['* from ngspice', 'gbw = 2.08e7', 'Phase margin, 61.5, SS 125°C', 'power\t470u\tTT', 'dc_gain: 78.1 dB', 'input noise = 27 nV/√Hz'].join('\n'),
      BUILTIN_METRICS,
      'TT 27°C',
    );
    expect(r.errors).toEqual([]);
    expect(r.rows.map((x) => [x.metricKey, x.value, x.condition])).toEqual([
      ['gbw', 2.08e7, 'TT 27°C'],
      ['phase_margin', 61.5, 'SS 125°C'],
      ['power', 470e-6, 'TT'],
      ['dc_gain', 78.1, 'TT 27°C'],
      ['input_noise', 27e-9, 'TT 27°C'],
    ]);
  });
  it('tolerates trailing .meas annotations', () => {
    const r = parseResultsPaste('gbw = 20.8meg at= 1.2e-6', BUILTIN_METRICS);
    expect(r.rows[0]?.value).toBe(20.8e6);
  });
  it('reports unknown metrics and bad values per line', () => {
    const r = parseResultsPaste('foo = 1\ngbw = fast', BUILTIN_METRICS);
    expect(r.rows).toEqual([]);
    expect(r.errors.map((e) => e.line)).toEqual([1, 2]);
    expect(r.errors[0]!.reason).toMatch(/Unknown metric/);
  });
});
