import { describe, expect, it } from 'vitest';
import { evaluate, evaluateSheet } from './expr';

describe('evaluate', () => {
  it('precedence and associativity', () => {
    expect(evaluate('1 + 2 * 3')).toBe(7);
    expect(evaluate('(1 + 2) * 3')).toBe(9);
    expect(evaluate('2 ^ 3 ^ 2')).toBe(512);
    expect(evaluate('-2 ^ 2')).toBe(-4);
    expect(evaluate('2 ** 3')).toBe(8);
    expect(evaluate('10 / 4 / 5')).toBe(0.5);
  });
  it('SI suffixes', () => {
    expect(evaluate('100u')).toBe(100e-6);
    expect(evaluate('2.2p')).toBe(2.2e-12);
    expect(evaluate('1meg + 1k')).toBe(1001000);
    expect(evaluate('3M')).toBe(3e6);
    expect(evaluate('5m')).toBe(0.005);
    expect(() => evaluate('100uA')).toThrow(/suffix/);
  });
  it('parallel operator', () => {
    expect(evaluate('1k || 1k')).toBe(500);
    expect(evaluate('2 * (3k || 6k)')).toBe(4000);
    expect(evaluate('1k + 1k || 2k')).toBe(1000);
    expect(evaluate('0 || 5')).toBe(0);
  });
  it('functions and constants', () => {
    expect(evaluate('db(1000)')).toBeCloseTo(60);
    expect(evaluate('dbp(100)')).toBeCloseTo(20);
    expect(evaluate('sqrt(16)')).toBe(4);
    expect(evaluate('max(1, 5, 3)')).toBe(5);
    expect(evaluate('2*pi')).toBeCloseTo(6.2832, 4);
    expect(evaluate('kB*300/q')).toBeCloseTo(0.02585, 5);
  });
  it('errors', () => {
    expect(() => evaluate('')).toThrow();
    expect(() => evaluate('1 +')).toThrow();
    expect(() => evaluate('foo')).toThrow(/Undefined variable/);
    expect(() => evaluate('nope(1)')).toThrow(/Unknown function/);
    expect(() => evaluate('sqrt(1, 2)')).toThrow(/argument/);
    expect(() => evaluate('(1 + 2')).toThrow(/\)/);
    expect(() => evaluate('1 $ 2')).toThrow(/Unexpected/);
  });
  it('is not eval: no access to globals or prototypes', () => {
    expect(() => evaluate('constructor')).toThrow(/Undefined/);
    expect(() => evaluate('toString')).toThrow(/Undefined/);
    expect(() => evaluate('constructor(1)')).toThrow(/Unknown function/);
  });
});

describe('evaluateSheet', () => {
  it('evaluates lines in order with units and comments', () => {
    const src = ['# sizing', 'ID = 50u', 'Vov = 0.2', 'gm = 2*ID/Vov  [S]  # square law', '', 'gm*10k'].join('\n');
    const { lines, vars } = evaluateSheet(src);
    expect(lines.map((l) => l.kind)).toEqual(['comment', 'assign', 'assign', 'assign', 'blank', 'expr']);
    expect(vars.get('gm')).toBeCloseTo(5e-4);
    expect(lines[3]!.unit).toBe('S');
    expect(lines[3]!.uses?.sort()).toEqual(['ID', 'Vov']);
    expect(lines[5]!.value).toBeCloseTo(5);
  });
  it('reports per-line errors and keeps going', () => {
    const { lines } = evaluateSheet('a = 1\nb = c + 1\nd = a + 1\ne = 1/0\npi = 3');
    expect(lines[1]!.error).toMatch(/Undefined variable "c"/);
    expect(lines[2]!.value).toBe(2);
    expect(lines[3]!.error).toMatch(/infinite/);
    expect(lines[4]!.error).toMatch(/reserved/);
  });
  it('redefinition uses the latest value', () => {
    expect(evaluateSheet('x = 1\nx = x + 1').vars.get('x')).toBe(2);
  });
  it('does not treat == as assignment', () => {
    const { lines } = evaluateSheet('a == 1');
    expect(lines[0]!.kind).toBe('expr');
    expect(lines[0]!.error).toBeDefined();
  });
});
