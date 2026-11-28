import { describe, expect, it } from 'vitest';
import { BUILTIN_METRICS } from '../metrics';
import type { MetricDef, Result } from '../types';
import { cornerIdentity, formatCondition, parseCornerLabel, reconcileCondition, suggestDefaultCondition } from './conditions';
import { METRIC_ALIASES, MetricMatcher } from './mapping';
import { detectFormat, detectSimulator, parseSource } from './parsers';
import { buildPlan, fingerprint, type PlanInput } from './plan';
import { convertToMetric, parseUnit, parseValueText } from './quantity';
import { SIM_EXAMPLES } from './examples';

const ex = (name: string) => SIM_EXAMPLES.find((e) => e.name === name)!;
const M = new Map(BUILTIN_METRICS.map((m) => [m.key, m]));

function plan(sources: Array<{ name: string; text: string }>, over: Partial<PlanInput> = {}, columnRoles?: Record<string, 'measurement' | 'condition' | 'run' | 'ignore'>) {
  return buildPlan({
    sources: sources.map((s) => parseSource(s, { columnRoles })),
    metrics: BUILTIN_METRICS,
    rules: [],
    defaultCondition: 'TT 27°C 3.3V',
    existingConditions: [],
    existingResults: [],
    conflictPolicy: 'skip',
    bareUnit: 'si',
    ...over,
  });
}
const committed = (p: ReturnType<typeof plan>) =>
  Object.fromEntries(p.commit.map((c) => [`${c.metricKey}@${c.condition}`, c.value]));

// ── units ────────────────────────────────────────────────────────────────

describe('units and conversion', () => {
  it('parses prefixed and compound units', () => {
    expect(parseUnit('MHz')).toMatchObject({ dim: 'freq', exp10: 6 });
    expect(parseUnit('uW')).toMatchObject({ dim: 'power', exp10: -6 });
    expect(parseUnit('nV/rtHz')).toMatchObject({ dim: 'vnoise', exp10: -9 });
    expect(parseUnit('V/sqrt(Hz)')).toMatchObject({ dim: 'vnoise', exp10: 0 });
    expect(parseUnit('V/ns')).toMatchObject({ dim: 'slew', exp10: 9 });
    expect(parseUnit('meg')).toMatchObject({ dim: 'none', exp10: 6 });
    expect(parseUnit('ms')).toMatchObject({ dim: 'time', exp10: -3 });
    expect(parseUnit('dB')).toMatchObject({ dim: 'dB' });
    expect(parseUnit('dBm')).toBeNull();
  });
  it('converts exactly between SI prefixes', () => {
    expect(convertToMetric(470, 'uW', 'W')).toMatchObject({ ok: true, value: 470e-6 });
    expect(convertToMetric(20.8, 'MHz', 'Hz')).toMatchObject({ ok: true, value: 20.8e6 });
    expect(convertToMetric(6.8, 'u', 'A')).toMatchObject({ ok: true, value: 6.8e-6, assumed: true });
    expect(convertToMetric(27.1, 'nV/rtHz', 'V/√Hz')).toMatchObject({ ok: true, value: 27.1e-9 });
    expect(convertToMetric(1.124e7, 'V/s', 'V/µs')).toMatchObject({ ok: true, value: 11.24 });
    expect(convertToMetric(12, 'V/ns', 'V/µs')).toMatchObject({ ok: true, value: 12000 });
    expect(convertToMetric(0.5, 'mm²', 'µm²')).toMatchObject({ ok: true, value: 500000 });
    expect(convertToMetric(1.2, 'ppm/C', 'ppm/°C')).toMatchObject({ ok: true, value: 1.2 });
  });
  it('converts angle and linear gain where valid', () => {
    const r = convertToMetric(Math.PI / 3, 'rad', '°');
    expect(r.ok && r.value).toBeCloseTo(60, 9);
    const g = convertToMetric(1000, 'V/V', 'dB');
    expect(g.ok && g.value).toBeCloseTo(60, 9);
    expect(convertToMetric(-3, 'V/V', 'dB').ok).toBe(false);
  });
  it('refuses incompatible units with a reason', () => {
    const r = convertToMetric(3, 'mA', 'W');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/current.*power/);
    expect(convertToMetric(1, 'Vpp', 'Vrms').ok).toBe(false);
    expect(convertToMetric(1, 'furlong', 'Hz').ok).toBe(false);
    expect(convertToMetric(1, 'LSB', 'LSB')).toMatchObject({ ok: true, value: 1 }); // custom unit, same text
  });
  it('reads simulator value text', () => {
    expect(parseValueText('2.081130e+07')).toEqual({ kind: 'number', value: 2.08113e7, unit: '' });
    expect(parseValueText('20.8meg')).toEqual({ kind: 'number', value: 20.8, unit: 'meg' });
    expect(parseValueText('(79.42dB,-0.21°)')).toEqual({ kind: 'complex', value: 79.42, unit: 'dB', phase: -0.21 });
    expect(parseValueText('failed').kind).toBe('invalid');
    expect(parseValueText('NaN').kind).toBe('invalid');
    expect(parseValueText('fast').kind).toBe('invalid');
    expect(parseValueText('  ').kind).toBe('empty');
  });
});

// ── corners ──────────────────────────────────────────────────────────────

describe('corner conditions', () => {
  const lbl = (s: string) => formatCondition(parseCornerLabel(s));
  it('reads common naming conventions', () => {
    expect(lbl('ss_125c_3v0')).toBe('SS 125°C 3V');
    expect(lbl('ff_m40c_3v6')).toBe('FF -40°C 3.6V');
    expect(lbl('FF -40C 3.6V')).toBe('FF -40°C 3.6V');
    expect(lbl('tt')).toBe('TT');
    expect(lbl('temp=-40 vdd=3')).toBe('-40°C 3V');
    expect(lbl('snfp-27c-1p8v')).toBe('SNFP 27°C 1.8V');
    expect(lbl('SS 125°C')).toBe('SS 125°C');
    expect(lbl('ff--40c')).toBe('FF -40°C');
  });
  it('flags positional guesses and keeps unknown tokens', () => {
    const f = parseCornerLabel('TT 27 3.3');
    expect(formatCondition(f)).toBe('TT 27°C 3.3V');
    expect(f.inferred).toHaveLength(2);
    const g = parseCornerLabel('ss_125c_hv');
    expect(g.unrecognized).toEqual(['hv']);
    expect(formatCondition(g)).toBe('SS 125°C hv');
    expect(formatCondition(parseCornerLabel('typ'))).toBe('TT');
    expect(parseCornerLabel('typ').inferred).toHaveLength(1);
  });
  it('keeps custom key=value conditions', () => {
    expect(lbl('tt 27c cl=2p')).toBe('TT 27°C cl=2p');
  });
  it('reuses an existing spelling of the same corner', () => {
    const existing = ['TT 27°C', 'SS 125°C', 'ss 125c 3v0'];
    expect(reconcileCondition(parseCornerLabel('ss_125c'), existing)).toBe('SS 125°C');
    expect(reconcileCondition(parseCornerLabel('ss_125c_3v'), existing)).toBe('ss 125c 3v0');
    expect(reconcileCondition(parseCornerLabel('ff_m40c'), existing)).toBe('FF -40°C');
    expect(cornerIdentity(parseCornerLabel('SS 125°C'))).toBe(cornerIdentity(parseCornerLabel('ss_125c')));
  });
  it('suggests the usual nominal condition', () => {
    expect(suggestDefaultCondition(['TT 27°C', 'SS 125°C', 'TT 27°C'])).toBe('TT 27°C');
    expect(suggestDefaultCondition(['SS 125°C'])).toBe('');
  });
});

// ── mapping ──────────────────────────────────────────────────────────────

describe('metric mapping', () => {
  const m = new MetricMatcher(BUILTIN_METRICS);
  it('matches keys, names and aliases', () => {
    expect(m.match('phase_margin')).toMatchObject({ metricKey: 'phase_margin', via: 'key' });
    expect(m.match('Phase margin')).toMatchObject({ metricKey: 'phase_margin', via: 'key' });
    expect(m.match('UGF')).toMatchObject({ metricKey: 'gbw', via: 'alias' });
    expect(m.match('f3db')).toMatchObject({ metricKey: 'bandwidth', via: 'alias' });
    expect(m.match('i_vdd')).toMatchObject({ metricKey: 'supply_current' });
    expect(m.match('PSRR+')).toMatchObject({ metricKey: 'psrr' });
  });
  it('strips decorations and reads units from names', () => {
    expect(m.match('gbw_MHz')).toMatchObject({ metricKey: 'gbw', via: 'inferred', unitFromName: 'MHz' });
    expect(m.match('power_uw')).toMatchObject({ metricKey: 'power', unitFromName: 'uw' });
    expect(m.match('sr_rise')).toMatchObject({ metricKey: 'slew_rate', via: 'inferred' });
    expect(m.match('meas_pm')).toMatchObject({ metricKey: 'phase_margin', via: 'inferred' });
  });
  it('does not guess ambiguous names', () => {
    expect(m.match('gm').metricKey).toBeNull(); // transconductance or gain margin?
    expect(m.match('vn_1k').metricKey).toBeNull();
    expect(m.match('temp_sensor_out').metricKey).toBeNull();
  });
  it('rules win, support wildcards and explicit ignore', () => {
    const rules = [
      { source: 'vn_1k', metricKey: 'input_noise', unit: 'nV/rtHz' },
      { source: 'dbg_*', metricKey: null },
      { source: 'ugf', metricKey: 'bandwidth' },
    ];
    expect(m.match('VN_1K', rules)).toMatchObject({ metricKey: 'input_noise', via: 'rule' });
    expect(m.match('dbg_node3', rules)).toMatchObject({ ignored: true });
    expect(m.match('ugf', rules)).toMatchObject({ metricKey: 'bandwidth' });
  });
  it('custom metrics match by name; aliases only target existing metrics', () => {
    const custom: MetricDef = { key: 'enob', name: 'ENOB', unit: 'bit', si: false, direction: 'max', description: '', builtin: false, order: 99 };
    const mm = new MetricMatcher([...BUILTIN_METRICS.filter((x) => x.key !== 'gbw'), custom]);
    expect(mm.match('enob').metricKey).toBe('enob');
    expect(mm.match('ugf').metricKey).toBeNull();
    for (const k of Object.keys(METRIC_ALIASES)) expect(M.has(k)).toBe(true);
  });
});

// ── parsers ──────────────────────────────────────────────────────────────

describe('format detection', () => {
  it('detects each example', () => {
    expect(detectFormat(ex('ngspice_ota_tt.log').text)).toBe('log');
    expect(detectFormat(ex('ltspice_ota_pvt.log').text)).toBe('log');
    expect(detectFormat(ex('ota_pvt_sweep.csv').text)).toBe('csv-wide');
    expect(detectFormat(ex('ota_corners_matrix.csv').text)).toBe('csv-matrix');
    expect(detectFormat(ex('bandgap_runs_long.csv').text)).toBe('csv-long');
    expect(detectFormat('gbw = 20.8M\npm = 61')).toBe('log');
    expect(detectFormat('Phase margin, 61.5, SS 125°C\npower, 470u')).toBe('log');
  });
  it('detects the simulator', () => {
    expect(detectSimulator(ex('ngspice_ota_tt.log').text)).toBe('ngspice');
    expect(detectSimulator(ex('ltspice_ota_pvt.log').text)).toBe('ltspice');
    expect(detectSimulator(ex('bandgap_runs_long.csv').text)).toBe('spectre');
    expect(detectSimulator('gbw = 1')).toBe('other');
  });
});

describe('ngspice log', () => {
  const src = parseSource(ex('ngspice_ota_tt.log'));
  it('reads measurements, skips banner chatter, keeps failures', () => {
    expect(src.records.map((r) => r.name)).toEqual(['dc_gain', 'ugf', 'pm', 'gm_db', 'cmrr', 'f3db', 'sr_rise', 'sr_fall', 'tsettle', 'i_vdd', 'pwr']);
    expect(src.records.find((r) => r.name === 'pm')).toMatchObject({ valueText: '6.153000e+01', at: '2.081130e+07' });
    expect(src.records.find((r) => r.name === 'f3db')!.valueText).toBe('failed');
    expect(src.meta.title).toMatch(/miller ota/);
    expect(src.meta.timestamp).toBe(new Date(2026, 10, 20, 14, 2, 11).getTime());
    // One temperature → not a corner sweep: everything is the default condition.
    expect(src.corners.map((c) => c.key)).toEqual(['']);
  });
  it('plans a clean nominal import', () => {
    const p = plan([ex('ngspice_ota_tt.log')]);
    const v = committed(p);
    expect(v['dc_gain@TT 27°C 3.3V']).toBe(78.1244);
    expect(v['gbw@TT 27°C 3.3V']).toBe(20.8113e6);
    expect(v['phase_margin@TT 27°C 3.3V']).toBe(61.53);
    expect(v['gain_margin@TT 27°C 3.3V']).toBe(14.2);
    expect(v['settling@TT 27°C 3.3V']).toBe(42.1e-9);
    expect(v['power@TT 27°C 3.3V']).toBe(470.25e-6);
    // sr_rise and sr_fall are both slew rate in V/s → converted to V/µs; worst (smaller) kept.
    expect(v['slew_rate@TT 27°C 3.3V']).toBeCloseTo(10.51, 12);
    expect(p.duplicates).toHaveLength(1);
    // Failed f3db is an error row, not silently dropped; negative supply current is flagged.
    expect(p.rows.find((r) => r.record.name === 'f3db')).toMatchObject({ state: 'error' });
    expect(p.rows.find((r) => r.record.name === 'i_vdd')!.issues.map((i) => i.code)).toContain('negative');
  });
  it('applies "use magnitude" from a rule', () => {
    const p = plan([ex('ngspice_ota_tt.log')], { rules: [{ source: 'i_vdd', metricKey: 'supply_current', abs: true }] });
    expect(committed(p)['supply_current@TT 27°C 3.3V']).toBe(142.5e-6);
  });
  it('reads unitless numbers in the metric unit when asked', () => {
    const p = plan([ex('ngspice_ota_tt.log')], { bareUnit: 'metric' });
    expect(committed(p)['slew_rate@TT 27°C 3.3V']).toBe(1.051e7);
  });
});

describe('LTspice stepped log', () => {
  const src = parseSource(ex('ltspice_ota_pvt.log'));
  it('maps .step lines to corners', () => {
    expect(src.corners).toHaveLength(6);
    expect(src.corners.map((c) => formatCondition(c.fields))).toEqual(['-40°C 3V', '27°C 3V', '125°C 3V', '-40°C 3.6V', '27°C 3.6V', '125°C 3.6V']);
    expect(src.records).toHaveLength(24);
  });
  it('takes magnitude of complex gain and the WHEN value of ugf', () => {
    const p = plan([ex('ltspice_ota_pvt.log')]);
    const v = committed(p);
    expect(v['dc_gain@-40°C 3V']).toBe(79.42);
    expect(v['gbw@125°C 3.6V']).toBe(1.772e7);
    expect(v['phase_margin@125°C 3V']).toBe(56.84);
    expect(v['power@27°C 3.6V']).toBe(5.209e-4);
    expect(p.counts.error).toBe(0);
    expect(p.commit).toHaveLength(24);
  });
  it('adds a process code to every corner by override', () => {
    const p0 = plan([ex('ltspice_ota_pvt.log')]);
    const cornerOverrides = Object.fromEntries(p0.corners.map((c) => [c.key, `TT ${c.condition}`]));
    const p = plan([ex('ltspice_ota_pvt.log')], { cornerOverrides });
    expect(new Set(p.commit.map((c) => c.condition))).toEqual(new Set(['TT -40°C 3V', 'TT 27°C 3V', 'TT 125°C 3V', 'TT -40°C 3.6V', 'TT 27°C 3.6V', 'TT 125°C 3.6V']));
  });
  it('a typed override is reconciled with recorded corners (M3.1), never merged with a merely similar one', () => {
    const p0 = plan([ex('ltspice_ota_pvt.log')]);
    const key = p0.corners[0]!.key;
    const recorded = ['TT -40°C 3V', 'TT 27°C 3.3V'];
    const same = plan([ex('ltspice_ota_pvt.log')], { cornerOverrides: { [key]: 'tt_m40c_3v0' }, existingConditions: recorded });
    expect(same.corners.find((c) => c.key === key)!.condition).toBe('TT -40°C 3V');
    const similar = plan([ex('ltspice_ota_pvt.log')], { cornerOverrides: { [key]: 'tt 27c 3v' }, existingConditions: recorded });
    expect(similar.corners.find((c) => c.key === key)!.condition).toBe('TT 27°C 3V');
  });
  it('reads single-line LTspice measurements', () => {
    const p = plan([{ name: 'x.log', text: 'ugf: mag(v(out))=1 AT 2.0811e+07\ngain: mag(v(out))=(78.1dB,-0.2°) at 10\nvavg: AVG(v(out))=1.6502 FROM 0 TO 0.001' }], {
      rules: [{ source: 'vavg', metricKey: 'vout' }],
    });
    expect(committed(p)).toEqual({ 'gbw@TT 27°C 3.3V': 2.0811e7, 'dc_gain@TT 27°C 3.3V': 78.1, 'vout@TT 27°C 3.3V': 1.6502 });
  });
});

describe('CSV sweeps', () => {
  it('row per corner: corner columns, header units, unmapped and failed cells', () => {
    const p = plan([ex('ota_pvt_sweep.csv')]);
    expect(p.corners.map((c) => c.condition)).toEqual(['TT 27°C 3.3V', 'SS 125°C 3V', 'FF -40°C 3.6V', 'SS -40°C 3V', 'FF 125°C 3.6V', 'FS 27°C 3.3V', 'SF 27°C 3.3V']);
    const v = committed(p);
    expect(v['gbw@SS 125°C 3V']).toBe(16.9e6);
    expect(v['power@FF 125°C 3.6V']).toBe(540e-6);
    expect(v['slew_rate@TT 27°C 3.3V']).toBe(11.2);
    // "failed" cell and the unmapped vn_1k column are errors, never imported silently.
    const failed = p.rows.find((r) => r.record.name === 'gbw' && r.condition === 'SS -40°C 3V')!;
    expect(failed.state).toBe('error');
    expect(p.measures.find((m) => m.name === 'vn_1k')).toMatchObject({ metricKey: null, errors: 7 });
    expect(p.rows.some((r) => r.record.name === 'notes')).toBe(false); // notes column ignored by role
  });
  it('row per corner: manual mapping fixes the unmapped column', () => {
    const p = plan([ex('ota_pvt_sweep.csv')], { rules: [{ source: 'vn_1k', metricKey: 'input_noise' }] });
    expect(committed(p)['input_noise@TT 27°C 3.3V']).toBe(27.1e-9);
    expect(p.counts.error).toBe(1);
  });
  it('column roles can be overridden', () => {
    const p = plan([ex('ota_pvt_sweep.csv')], {}, { 'vn_1k (nV/rtHz)': 'ignore' });
    expect(p.counts.error).toBe(1);
  });
  it('column per corner: prefixes in cells combine with the unit column', () => {
    const p = plan([ex('ota_corners_matrix.csv')]);
    expect(p.counts.error).toBe(0);
    const v = committed(p);
    expect(v['gbw@SS 125°C 3V']).toBe(16.92e6);
    expect(v['power@TT 27°C 3.3V']).toBe(470.2e-6);
    expect(v['input_noise@FF -40°C 3.6V']).toBe(24e-9);
    expect(v['slew_rate@SNFP 27°C 3.3V']).toBe(10.8);
    expect(p.commit).toHaveLength(30);
  });
  it('row per measurement: unit column, run ids', () => {
    const p = plan([ex('bandgap_runs_long.csv')], { defaultCondition: '' });
    expect(p.counts.error).toBe(0);
    const v = committed(p);
    expect(v['vout@SS 125°C 1.62V']).toBe(1.1961);
    expect(v['supply_current@FF -40°C 1.98V']).toBe(13.1e-6);
    expect(v['tempco@TT 27°C 1.8V']).toBe(8.4);
    expect(p.corners.map((c) => c.runId)).toEqual(['1', '2', '3']);
  });
  it('ignores a byte-order mark from spreadsheet exports', () => {
    const p = plan([{ name: 'bom.csv', text: '﻿corner,pm\ntt,61' }]);
    expect(committed(p)).toEqual({ 'phase_margin@TT': 61 });
  });
  it('handles quotes, semicolons and decimal commas', () => {
    const text = 'corner;temp;"gbw (MHz)";pm\n"tt";27;20,8;61,5\nss;125;16,9;57,2';
    const p = plan([{ name: 'eu.csv', text }]);
    expect(committed(p)).toMatchObject({ 'gbw@TT 27°C': 20.8e6, 'phase_margin@SS 125°C': 57.2 });
  });
});

// ── validation ───────────────────────────────────────────────────────────

describe('validation', () => {
  it('rejects a unit that contradicts the header', () => {
    const p = plan([{ name: 'x.csv', text: 'corner,power (W)\ntt,3mA' }]);
    expect(p.rows[0]!.issues.map((i) => i.code)).toContain('unit-mismatch');
    expect(p.commit).toHaveLength(0);
    expect(p.blocking.length).toBeGreaterThan(0);
  });
  it('rejects incompatible inline units', () => {
    const p = plan([{ name: 'x', text: 'gbw = 5 V\npower = 3 mA\npm = 61 deg' }]);
    expect(p.rows.map((r) => r.state)).toEqual(['error', 'error', 'ok']);
  });
  it('value overrides correct a bad cell', () => {
    const p0 = plan([ex('ota_pvt_sweep.csv')]);
    const bad = p0.rows.find((r) => r.state === 'error' && r.record.name === 'gbw')!;
    const p = plan([ex('ota_pvt_sweep.csv')], { valueOverrides: { [bad.id]: '18.1' } });
    expect(committed(p)['gbw@SS -40°C 3V']).toBe(18.1e6);
  });
  it('reports a missing value and an empty source', () => {
    expect(plan([{ name: 'x', text: 'gbw =' }]).rows[0]!.issues[0]!.code).toBe('missing');
    expect(plan([{ name: 'x', text: '' }]).blocking[0]).toMatch(/No measurements/);
  });
  it('duplicates in one import: worst kept by default; policy selectable', () => {
    const text = 'corner,pm\ntt,61\ntt,58\ntt,63';
    let p = plan([{ name: 'x.csv', text }]);
    expect(committed(p)).toEqual({ 'phase_margin@TT': 58 });
    expect(p.counts.dropped).toBe(2);
    const key = p.duplicates[0]!.key;
    p = plan([{ name: 'x.csv', text }], { duplicatePolicy: { [key]: 'last' } });
    expect(committed(p)).toEqual({ 'phase_margin@TT': 63 });
    p = plan([{ name: 'x.csv', text }], { duplicatePolicy: { [key]: 'all' } });
    expect(p.commit).toHaveLength(3);
  });
  it('conflicts with existing results: skip, replace or keep both', () => {
    const existing: Result = {
      id: 'e1', projectId: 'p', revisionId: 'r', metricKey: 'phase_margin', value: 60, condition: 'TT 27°C 3.3V', source: 'simulation', note: '', createdAt: 0, updatedAt: 0,
    };
    const src = [{ name: 'x', text: 'pm = 61.5\ngbw = 20M' }];
    const skip = plan(src, { existingResults: [existing] });
    expect(skip.commit.map((c) => c.metricKey)).toEqual(['gbw']);
    expect(skip.conflicts).toHaveLength(1);
    const rep = plan(src, { existingResults: [existing], conflictPolicy: 'replace' });
    expect(rep.commit).toHaveLength(2);
    expect(rep.replaceIds).toEqual(['e1']);
    const both = plan(src, { existingResults: [existing], conflictPolicy: 'keep-both' });
    expect(both.commit).toHaveLength(2);
    expect(both.replaceIds).toEqual([]);
  });
  it('multiple files: conditions from file names', () => {
    const p = plan([
      { name: 'ota_ss_125c.log', text: 'pm = 57.2\ngbw = 16.9meg' },
      { name: 'ota_ff_m40c.log', text: 'pm = 64.8\ngbw = 25.6meg' },
    ]);
    expect(committed(p)).toEqual({ 'phase_margin@SS 125°C': 57.2, 'gbw@SS 125°C': 16.9e6, 'phase_margin@FF -40°C': 64.8, 'gbw@FF -40°C': 25.6e6 });
  });
  it('multiple files without corner info collide and are flagged', () => {
    const p = plan([
      { name: 'a.log', text: 'pm = 57' },
      { name: 'b.log', text: 'pm = 60' },
    ]);
    expect(p.corners.every((c) => c.notes.some((n) => n.code === 'shared'))).toBe(true);
    expect(p.duplicates).toHaveLength(1);
  });
  it('section markers split a pasted log into corners', () => {
    const text = '*** corner: ss_125c ***\npm = 57.2\n*** corner: ff_m40c ***\npm = 64.8\n=== TT 27C ===\npm = 61.5';
    expect(committed(plan([{ name: 'x', text }]))).toEqual({ 'phase_margin@SS 125°C': 57.2, 'phase_margin@FF -40°C': 64.8, 'phase_margin@TT 27°C': 61.5 });
  });
  it('reuses existing condition spellings in the project', () => {
    const p = plan([ex('ota_pvt_sweep.csv')], { existingConditions: ['SS 125°C 3.0V'] });
    expect(p.corners[1]!.condition).toBe('SS 125°C 3.0V');
  });
  it('fingerprint is content-based and order-insensitive', () => {
    expect(fingerprint(['a', 'b'])).toBe(fingerprint(['b\r\n', 'a']));
    expect(fingerprint(['a'])).not.toBe(fingerprint(['b']));
  });
  it('the legacy paste formats still work', () => {
    const p = plan([{ name: 'paste', text: ['* from ngspice', 'gbw = 2.08e7', 'Phase margin, 61.5, SS 125°C', 'power\t470u\tTT', 'dc_gain: 78.1 dB', 'input noise = 27 nV/√Hz'].join('\n') }], {
      defaultCondition: 'TT 27°C',
    });
    expect(p.commit.map((c) => [c.metricKey, c.value, c.condition])).toEqual([
      ['gbw', 2.08e7, 'TT 27°C'],
      ['phase_margin', 61.5, 'SS 125°C'],
      ['power', 470e-6, 'TT'],
      ['dc_gain', 78.1, 'TT 27°C'],
      ['input_noise', 27e-9, 'TT 27°C'],
    ]);
  });
});
