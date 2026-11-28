/**
 * M3.1 hardening at the data layer: metric unit integrity (C3).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { ZincDB } from './db';
import { checkIntegrity, create, createMetric, createProject, createRevision, ensureBuiltinMetrics, metricUsage, removeMetric, updateMetric, upsertResult } from './repo';
import { createPrediction } from './predictions';

let db: ZincDB;
let seq = 0;
beforeEach(async () => {
  db = new ZincDB(`hard-${++seq}-${Date.now()}`);
  await db.open();
  await ensureBuiltinMetrics(db);
});

async function scaffold() {
  const p = await createProject({ name: 'OTA', code: 'OTA1' }, db);
  const b = await create('block', { projectId: p.id, name: 'OTA', kind: 'OTA / op-amp', description: '', status: 'in-design' }, db);
  const r = await createRevision({ projectId: p.id, blockId: b.id }, db);
  return { p, b, r };
}

describe('metric unit lock (C3)', () => {
  it('an unused metric keeps an editable unit', async () => {
    const m = await createMetric({ name: 'Kick-back', unit: 'mV', si: false, direction: 'min', description: '' }, db);
    await updateMetric(m.key, { unit: ' V ' }, db);
    expect((await db.metrics.get(m.key))!.unit).toBe('V');
  });

  it('a metric used by a result cannot change unit; the stored value keeps its meaning', async () => {
    const s = await scaffold();
    const m = await createMetric({ name: 'SR rise', unit: 'V/µs', si: false, direction: 'max', description: '' }, db);
    await upsertResult({ projectId: s.p.id, revisionId: s.r.id, metricKey: m.key, value: 10, condition: 'TT', source: 'simulation', note: '' }, db);
    await expect(updateMetric(m.key, { unit: 'V/s' }, db)).rejects.toThrow(/locked: 1 result store values in V\/µs/);
    expect((await db.metrics.get(m.key))!.unit).toBe('V/µs');
    expect((await db.results.where('metricKey').equals(m.key).first())!.value).toBe(10);
  });

  it('specs and predictions also lock the unit (built-in metrics included)', async () => {
    const s = await scaffold();
    await create('spec', { projectId: s.p.id, blockId: null, metricKey: 'gbw', kind: 'min', min: 20e6, max: null, condition: '', priority: 'must', note: '' }, db);
    await expect(updateMetric('gbw', { unit: 'MHz' }, db)).rejects.toThrow(/1 spec/);
    await createPrediction({ revisionId: s.r.id, noteId: null, line: 'sr', expr: '1', sheetUnit: '', sheetValue: 1, metricKey: 'slew_rate', value: 1, condition: '', params: [] }, db);
    await expect(updateMetric('slew_rate', { unit: 'V/ns' }, db)).rejects.toThrow(/1 prediction/);
  });

  it('other fields stay editable on a used metric, and re-saving the same unit is allowed', async () => {
    const s = await scaffold();
    await upsertResult({ projectId: s.p.id, revisionId: s.r.id, metricKey: 'psrr', value: 60, condition: '', source: 'simulation', note: '' }, db);
    await updateMetric('psrr', { name: 'PSRR (VDD)', si: false, direction: 'max', unit: 'dB' }, db);
    expect(await db.metrics.get('psrr')).toMatchObject({ name: 'PSRR (VDD)', unit: 'dB' });
  });

  it('usage counts results, specs and predictions; deletion is refused while any exist', async () => {
    const s = await scaffold();
    const m = await createMetric({ name: 'Custom', unit: 'V', si: true, direction: 'none', description: '' }, db);
    await createPrediction({ revisionId: s.r.id, noteId: null, line: 'x', expr: '1', sheetUnit: '', sheetValue: 1, metricKey: m.key, value: 1, condition: '', params: [] }, db);
    expect(await metricUsage(m.key, db)).toEqual({ results: 0, specs: 0, predictions: 1, total: 1 });
    // Before M3.1, a metric used only by a prediction could be deleted, leaving a dangling prediction.
    await expect(removeMetric(m.key, db)).rejects.toThrow(/1 prediction/);
    expect(await checkIntegrity(db)).toEqual([]);
    await db.predictions.clear();
    await removeMetric(m.key, db);
    expect(await db.metrics.get(m.key)).toBeUndefined();
  });

  it('refuses to update a metric that does not exist', async () => {
    await expect(updateMetric('nope', { name: 'x' }, db)).rejects.toThrow(/Unknown metric/);
  });
});
