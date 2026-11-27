import { describe, expect, it } from 'vitest';
import { formatQuantity, parseQuantity, shiftExp, toInputText } from './units';

describe('parseQuantity', () => {
  it('parses SI prefixes exactly', () => {
    expect(parseQuantity('6.8u')).toBe(6.8e-6);
    expect(parseQuantity('25M')).toBe(25e6);
    expect(parseQuantity('1meg')).toBe(1e6);
    expect(parseQuantity('3.3k')).toBe(3300);
    expect(parseQuantity('2.2p')).toBe(2.2e-12);
    expect(parseQuantity('450µ')).toBe(450e-6);
    expect(parseQuantity('450μ')).toBe(450e-6);
    expect(parseQuantity('5m')).toBe(5e-3);
  });
  it('accepts a trailing matching unit', () => {
    expect(parseQuantity('25 MHz', 'Hz')).toBe(25e6);
    expect(parseQuantity('450 µW', 'W')).toBe(450e-6);
    expect(parseQuantity('12 nV/√Hz', 'V/√Hz')).toBe(12e-9);
    expect(parseQuantity('60 dB', 'dB')).toBe(60);
    expect(parseQuantity('1200 µm²', 'µm²')).toBe(1200);
    expect(parseQuantity('1200 um²', 'µm²')).toBe(1200);
  });
  it('rejects junk and mismatched units', () => {
    expect(parseQuantity('')).toBeNull();
    expect(parseQuantity('abc')).toBeNull();
    expect(parseQuantity('5 V', 'Hz')).toBeNull();
    expect(parseQuantity('5 x')).toBeNull();
  });
  it('handles exponents and signs', () => {
    expect(parseQuantity('-1.5e-3')).toBe(-1.5e-3);
    expect(parseQuantity('+2')).toBe(2);
    expect(parseQuantity('1,000')).toBe(1000);
  });
});

describe('formatQuantity', () => {
  it('chooses engineering prefixes', () => {
    expect(formatQuantity(25e6, 'Hz')).toBe('25 MHz');
    expect(formatQuantity(470e-6, 'W')).toBe('470 µW');
    expect(formatQuantity(27e-9, 'V/√Hz')).toBe('27 nV/√Hz');
    expect(formatQuantity(1.234e3, 'Ω')).toBe('1.23 kΩ');
    expect(formatQuantity(0, 'V')).toBe('0 V');
  });
  it('uses the micro sign U+00B5', () => {
    expect(formatQuantity(1e-6, 'W').codePointAt(2)).toBe(0xb5);
  });
  it('rolls over when rounding reaches 1000', () => {
    expect(formatQuantity(999.7e3, 'Hz')).toBe('1 MHz');
  });
  it('plain formatting for non-SI metrics', () => {
    expect(formatQuantity(78.14, 'dB', { si: false })).toBe('78.1 dB');
    expect(formatQuantity(13100, 'µm²', { si: false })).toBe('13100 µm²');
  });
  it('handles missing and infinite values', () => {
    expect(formatQuantity(null, 'V')).toBe('—');
    expect(formatQuantity(Infinity)).toBe('∞');
  });
});

describe('round-trip', () => {
  it('toInputText parses back to the same value', () => {
    for (const v of [6.8e-6, 20.8e6, 470e-6, 2.4e-12, 5200, 0.1 + 0.2, -3.3e-3]) {
      expect(parseQuantity(toInputText(v, true))).toBeCloseTo(v, 15);
    }
    expect(parseQuantity(toInputText(6.8e-6, true))).toBe(6.8e-6);
  });
  it('shiftExp is decimal exact', () => {
    expect(shiftExp(6.8, -6)).toBe(6.8e-6);
    expect(shiftExp(1e-9, 12)).toBe(1000);
  });
});
