/** M1.1 audit: edge cases and regressions for the high-risk pure logic. */
import { describe, expect, it } from 'vitest';
import { evaluate, evaluateSheet } from './expr';
import { evaluateSpec, specProblem, marginOf } from './compliance';
import { formatQuantity, parseQuantity } from './units';
import type { Result, Spec } from './types';

describe('expr: audit', () => {
  it('negative exponents, exponent + prefix, unicode micro', () => {
    expect(evaluate('2^-1')).toBe(0.5);
    expect(evaluate('1e3k')).toBe(1e6);
    expect(evaluate('4.7µ')).toBe(4.7e-6);
    expect(evaluate('4.7μ')).toBe(4.7e-6);
    expect(evaluate('.5m')).toBe(5e-4);
    expect(evaluate('2.')).toBe(2);
  });
  it('a bare exponent marker is an error, not a silent value', () => {
    expect(() => evaluate('2e')).toThrow(/suffix/);
    expect(() => evaluate('1x')).toThrow(/suffix/);
  });
  it('functions reject wrong arity and need parentheses', () => {
    expect(() => evaluate('pow(2)')).toThrow(/2 arguments/);
    expect(() => evaluate('max()')).toThrow(/needs arguments/);
    expect(() => evaluate('sqrt')).toThrow(/Undefined variable/);
  });
  it('overflow and NaN are reported per line', () => {
    const { lines } = evaluateSheet('a = 10^400\nb = sqrt(-1)\nc = ln(0)');
    expect(lines.map((l) => l.error)).toEqual(['Result is infinite', 'Result is not a number', 'Result is infinite']);
  });
  it('pathological nesting fails gracefully instead of crashing the sheet', () => {
    const deep = `${'('.repeat(20000)}1${')'.repeat(20000)}`;
    const { lines } = evaluateSheet(`x = ${deep}\ny = 2`);
    expect(lines[0]!.error).toBeDefined();
    expect(lines[1]!.value).toBe(2);
  });
  it('prototype names are neither functions, constants nor reserved', () => {
    for (const name of ['__proto__', 'constructor', 'hasOwnProperty', 'valueOf']) {
      expect(() => evaluate(name)).toThrow(/Undefined variable/);
      expect(() => evaluate(`${name}(1)`)).toThrow(/Unknown function/);
      const { vars } = evaluateSheet(`${name} = 3\ny = ${name} * 2`);
      expect(vars.get('y')).toBe(6);
    }
  });
  it('inline comments and unit brackets', () => {
    const { lines } = evaluateSheet('gm = 1m [S] # transconductance\nAv = gm * 10k // gain\n[V]');
    expect(lines[0]).toMatchObject({ value: 1e-3, unit: 'S' });
    expect(lines[1]!.value).toBeCloseTo(10);
    expect(lines[2]!.error).toBeDefined(); // a unit with no expression
  });
  it('CRLF input', () => {
    expect(evaluateSheet('a = 1\r\nb = a + 1').vars.get('b')).toBe(2);
  });
});

const S = (p: Partial<Spec>): Spec => ({
  id: 's',
  projectId: 'p',
  blockId: null,
  metricKey: 'm',
  kind: 'min',
  min: null,
  max: null,
  condition: '',
  priority: 'must',
  note: '',
  createdAt: 0,
  updatedAt: 0,
  ...p,
});
const R = (value: number, condition = ''): Result => ({
  id: `${value}${condition}`,
  projectId: 'p',
  revisionId: 'r',
  metricKey: 'm',
  value,
  condition,
  source: 'simulation',
  note: '',
  createdAt: 0,
  updatedAt: 0,
});

describe('specs: audit', () => {
  it('specProblem detects missing and inverted bounds', () => {
    expect(specProblem({ kind: 'min', min: null, max: null })).toMatch(/Lower/);
    expect(specProblem({ kind: 'max', min: 5, max: null })).toMatch(/Upper/);
    expect(specProblem({ kind: 'range', min: 2, max: 1 })).toMatch(/above/);
    expect(specProblem({ kind: 'range', min: 1, max: 2 })).toBeNull();
    expect(specProblem({ kind: 'max', min: null, max: 0 })).toBeNull();
  });
  it('an ill-formed spec never produces a verdict', () => {
    expect(evaluateSpec(S({ kind: 'range', min: 2, max: 1 }), [R(1.5)]).status).toBe('no-data');
    expect(evaluateSpec(S({ kind: 'min', min: null }), [R(1)]).status).toBe('no-data');
  });
  it('margins with negative bounds and zero bounds', () => {
    // PSRR expressed as a negative dB number: ≤ −60 dB
    expect(marginOf({ kind: 'max', min: null, max: -60 }, -66)).toBeCloseTo(0.1);
    expect(marginOf({ kind: 'max', min: null, max: -60 }, -55)).toBeLessThan(0);
    // Offset ≤ 0 is absolute
    expect(marginOf({ kind: 'max', min: null, max: 0 }, 0.001)).toBeCloseTo(-0.001);
  });
  it('exactly on the bound passes as marginal, exactly 5 % margin passes', () => {
    expect(evaluateSpec(S({ min: 60 }), [R(60)]).status).toBe('marginal');
    expect(evaluateSpec(S({ min: 10 }), [R(10.5)]).status).toBe('pass');
  });
  it('the condition filter is case-insensitive and partial', () => {
    const e = evaluateSpec(S({ min: 60, condition: 'ss' }), [R(50, 'TT'), R(61, 'SS 125°C'), R(62, 'ss -40°C')]);
    expect(e.checked).toBe(2);
    expect(e.worst).toBe(61);
  });
  it('non-finite values are ignored', () => {
    expect(evaluateSpec(S({ min: 1 }), [R(NaN), R(Infinity)]).status).toBe('no-data');
  });
});

describe('units: audit', () => {
  it('extremes clamp to the prefix table', () => {
    expect(formatQuantity(1e-21, 'F')).toBe('0.001 aF');
    expect(formatQuantity(5e15, 'Hz')).toBe('5000 THz');
    expect(formatQuantity(-470e-6, 'W')).toBe('-470 µW');
  });
  it('mega vs milli is case-sensitive, as in SPICE', () => {
    expect(parseQuantity('1M')).toBe(1e6);
    expect(parseQuantity('1m')).toBe(1e-3);
    expect(parseQuantity('1MEG')).toBe(1e6);
  });
});
