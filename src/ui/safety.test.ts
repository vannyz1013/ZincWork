import { describe, expect, it } from 'vitest';
import { detectEnv, DEV_ORIGIN, LEGACY_ORIGIN, REAL_DATA_ORIGIN, SANDBOX_ORIGIN } from './env';
import { backupAge, backupAgeText } from './safety';

describe('environment detection (C1)', () => {
  it('only the production build on localhost:5199 is the real-data environment', () => {
    expect(detectEnv(REAL_DATA_ORIGIN, true).env).toBe('real');
    expect(detectEnv(REAL_DATA_ORIGIN, true).label).toBe('');
    // Same origin but a dev build: flagged, because code under edit would run on real data.
    expect(detectEnv(REAL_DATA_ORIGIN, false).env).toBe('other');
  });

  it('development and sandbox origins are labelled as disposable', () => {
    expect(detectEnv(DEV_ORIGIN, false)).toMatchObject({ env: 'development', label: 'Development' });
    expect(detectEnv(SANDBOX_ORIGIN, false)).toMatchObject({ env: 'sandbox', label: 'Sandbox' });
    expect(detectEnv(SANDBOX_ORIGIN, true).env).toBe('sandbox');
    expect(detectEnv('http://localhost:4000', false).env).toBe('development');
  });

  it('the pre-M3.1 origin 5188 is identified so its data can be moved', () => {
    const e = detectEnv(LEGACY_ORIGIN, false);
    expect(e.env).toBe('legacy');
    expect(e.detail).toMatch(/restore it at http:\/\/localhost:5199/);
    expect(detectEnv(LEGACY_ORIGIN, true).env).toBe('legacy');
  });

  it('127.0.0.1 is a different origin from localhost — never the real-data store', () => {
    expect(detectEnv('http://127.0.0.1:5199', true).env).toBe('other');
  });
});

describe('backup age (C2)', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const ago = (d: number) => new Date(now - d * 86400000).toISOString();

  it('classifies none / fresh / due / overdue', () => {
    expect(backupAge(null, now)).toEqual({ state: 'none', days: null });
    expect(backupAge('garbage', now).state).toBe('none');
    expect(backupAge(ago(0), now)).toEqual({ state: 'fresh', days: 0 });
    expect(backupAge(ago(6.9), now).state).toBe('fresh');
    expect(backupAge(ago(7), now)).toEqual({ state: 'due', days: 7 });
    expect(backupAge(ago(29), now).state).toBe('due');
    expect(backupAge(ago(30), now)).toEqual({ state: 'overdue', days: 30 });
  });

  it('a backup time in the future (clock change) counts as today', () => {
    expect(backupAge(ago(-2), now)).toEqual({ state: 'fresh', days: 0 });
  });

  it('reads naturally', () => {
    expect(backupAgeText(backupAge(null, now))).toBe('No backup yet');
    expect(backupAgeText(backupAge(ago(0), now))).toBe('Backed up today');
    expect(backupAgeText(backupAge(ago(12), now))).toBe('Last backup 12 d ago');
  });
});
