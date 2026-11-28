import { describe, expect, it } from 'vitest';
import { cornerKey, describeReconciliation, reconcileManualCondition } from './corners';
import { buildCornerMatrix } from './matrix';
import { BUILTIN_METRICS } from './metrics';
import type { Result } from './types';

const recorded = ['TT 27°C 3.3V', 'SS 125°C 3V', 'FF -40°C 3.6V', 'TT 27°C', 'TT 27°C cl=2p', 'SS 125°C postlayout'];

describe('manual condition reconciliation (C4)', () => {
  it('reuses the recorded spelling for the same physical corner', () => {
    expect(reconcileManualCondition('ss_125c_3v0', recorded)).toMatchObject({ condition: 'SS 125°C 3V', matched: 'SS 125°C 3V', changed: true });
    expect(reconcileManualCondition('tt 27c 3v3', recorded).condition).toBe('TT 27°C 3.3V');
    expect(reconcileManualCondition('temp=-40 vdd=3.6 ff', recorded).condition).toBe('FF -40°C 3.6V');
    expect(reconcileManualCondition('SS 125°C 3V', recorded)).toMatchObject({ condition: 'SS 125°C 3V', changed: false });
  });

  it('keeps TT 27°C and TT 27°C 3.3V apart (physically different), and says so', () => {
    const r = reconcileManualCondition('TT 27°C', recorded);
    expect(r.condition).toBe('TT 27°C');
    expect(r.matched).toBe('TT 27°C');
    expect(r.moreSpecific).toEqual(['TT 27°C 3.3V', 'TT 27°C cl=2p']);
    const s = reconcileManualCondition('TT 27°C 3.3V', recorded);
    expect(s.condition).toBe('TT 27°C 3.3V');
    expect(s.moreSpecific).toEqual([]);
  });

  it('does not reintroduce substring matching: 3V never becomes 3.3V, 27°C never 127°C', () => {
    expect(reconcileManualCondition('TT 27°C 3V', recorded).condition).toBe('TT 27°C 3V');
    expect(reconcileManualCondition('TT 27°C 3V', recorded).matched).toBeNull();
    expect(reconcileManualCondition('SS 127°C 3V', recorded).condition).toBe('SS 127°C 3V');
    expect(reconcileManualCondition('SS 12°C 3V', recorded).matched).toBeNull();
  });

  it('writes a new corner canonically, keeping custom and unknown tokens', () => {
    expect(reconcileManualCondition('ff 125c 3v6', recorded)).toMatchObject({ condition: 'FF 125°C 3.6V', matched: null, changed: true });
    expect(reconcileManualCondition('TT 27°C cl=5p', recorded).condition).toBe('TT 27°C cl=5p');
    expect(reconcileManualCondition('SS 125°C postlayout', recorded).matched).toBe('SS 125°C postlayout');
    expect(reconcileManualCondition('worst-case-bias', [])).toMatchObject({ condition: 'worst-case-bias', changed: false });
    expect(reconcileManualCondition('worst case bias', ['worst-case-bias']).condition).toBe('worst-case-bias');
    expect(reconcileManualCondition('hot', [])).toMatchObject({ condition: 'hot', changed: false });
  });

  it('keeps ambiguous (positional) input as typed unless it is a recorded corner', () => {
    const fresh = reconcileManualCondition('SS 85 3.0', recorded);
    expect(fresh.condition).toBe('SS 85 3.0');
    expect(fresh.inferred.length).toBeGreaterThan(0);
    expect(describeReconciliation(fresh, 'SS 85 3.0')).toMatch(/kept as typed/);
    // Same reading as a recorded corner → the recorded spelling (the reading is explained).
    const known = reconcileManualCondition('TT 27 3.3', recorded);
    expect(known.condition).toBe('TT 27°C 3.3V');
  });

  it('empty input means "no condition"', () => {
    expect(reconcileManualCondition('   ', recorded)).toMatchObject({ condition: '', matched: null });
  });

  it('prefers the first (most used) spelling when several recorded spellings are the same corner', () => {
    expect(reconcileManualCondition('ss 125c 3v', ['SS 125°C 3V', 'ss_125c_3v0']).condition).toBe('SS 125°C 3V');
    expect(reconcileManualCondition('ss 125c 3v', ['ss_125c_3v0', 'SS 125°C 3V']).condition).toBe('ss_125c_3v0');
  });

  it('explains what happened in one line', () => {
    expect(describeReconciliation(reconcileManualCondition('ss_125c_3v0', recorded), 'ss_125c_3v0')).toMatch(/is the recorded corner SS 125°C 3V/);
    expect(describeReconciliation(reconcileManualCondition('ff 125c 3v6', recorded), 'ff 125c 3v6')).toBe('Recorded as FF 125°C 3.6V');
    expect(describeReconciliation(reconcileManualCondition('SS 125°C 3V', recorded), 'SS 125°C 3V')).toBe('');
    expect(describeReconciliation(reconcileManualCondition('TT 27°C', recorded), 'TT 27°C')).toMatch(/not merged with TT 27°C 3.3V/);
  });

  it('reconciled entries land in the same matrix column as imported ones', () => {
    let n = 0;
    const res = (v: number, c: string): Result => ({ id: `r${++n}`, projectId: 'p', revisionId: 'rev', metricKey: 'gbw', value: v, condition: c, source: 'simulation', note: '', createdAt: n, updatedAt: n });
    const imported = res(20e6, 'SS 125°C 3V');
    const typed = res(19e6, reconcileManualCondition('ss_125c_3v0', [imported.condition]).condition);
    const m = buildCornerMatrix({ results: [imported, typed], metrics: BUILTIN_METRICS, specs: [], nominal: '' });
    expect(m.columns).toHaveLength(1);
    expect(m.rows[0]!.cells.get(cornerKey('SS 125°C 3V'))!.results).toHaveLength(2);
  });
});
