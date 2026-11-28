import { beforeEach, describe, expect, it } from 'vitest';
import { ZincDB } from './db';
import { create, createProject, createRevision, ensureBuiltinMetrics, remove, upsertResult } from './repo';
import { searchAll } from './search';
import { importSimRun } from './simruns';

let db: ZincDB;
let seq = 0;
beforeEach(async () => {
  db = new ZincDB(`search-${++seq}-${Date.now()}`);
  await db.open();
  await ensureBuiltinMetrics(db);
});

async function scaffold() {
  const p = await createProject({ name: 'SAR driver', code: 'OTA1' }, db);
  const b = await create('block', { projectId: p.id, name: 'Main OTA', kind: 'OTA / op-amp', description: '', status: 'in-design' }, db);
  const r = await createRevision({ projectId: p.id, blockId: b.id, title: 'Re-tuned compensation' }, db);
  for (const [c, v] of [
    ['TT 27°C 3.3V', 61.5],
    ['SS 125°C 3V', 57.2],
    ['FF -40°C 3.6V', 64.8],
  ] as const)
    await upsertResult({ projectId: p.id, revisionId: r.id, metricKey: 'phase_margin', value: v, condition: c, source: 'simulation', note: '' }, db);
  await create('spec', { projectId: p.id, blockId: null, metricKey: 'phase_margin', kind: 'min', min: 60, max: null, condition: 'SS', priority: 'must', note: 'settling to ½ LSB' }, db);
  const run = await importSimRun(
    {
      projectId: p.id, blockId: b.id, revisionId: r.id, name: 'PVT sweep after Cc = 2.4p', simulator: 'ngspice', format: 'csv-wide', runAt: null,
      sources: [{ name: 'ota_pvt_sweep.csv', size: 1, text: 'x' }], fingerprint: 'f', presetId: null, corners: [], replaceIds: [], skipped: 0,
      context: { testbench: 'ac_openloop', load: 'CL=2p' },
      rows: [{ rowId: '1', cornerKey: 'k', metricKey: 'gbw', value: 20.8e6, condition: 'TT 27°C 3.3V', origin: { name: 'ugf_tt', ref: 'ota_pvt_sweep.csv:2', raw: '20.8', unit: 'MHz' } }],
    },
    db,
  );
  return { p, b, r, run };
}

describe('engineering search', () => {
  it('finds results by metric name as one hit per revision × metric, with the corners', async () => {
    const s = await scaffold();
    const hits = await searchAll('phase margin', undefined, 40, db);
    const res = hits.filter((h) => h.kind === 'results');
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ href: `/p/${s.p.id}/r/${s.r.id}`, sub: 'OTA1' });
    expect(res[0]!.detail).toMatch(/3 corners/);
  });

  it('finds results by corner and by the simulator’s measurement name', async () => {
    await scaffold();
    const byCorner = await searchAll('phase 125', undefined, 40, db);
    expect(byCorner.find((h) => h.kind === 'results')!.detail).toMatch(/at SS 125°C 3V/);
    const byOrigin = await searchAll('ugf_tt', undefined, 40, db);
    expect(byOrigin.some((h) => h.kind === 'results' && h.title.startsWith('GBW'))).toBe(true);
  });

  it('finds runs by name, source file and testbench context', async () => {
    await scaffold();
    expect((await searchAll('pvt sweep', undefined, 40, db)).some((h) => h.kind === 'run')).toBe(true);
    expect((await searchAll('ota_pvt_sweep.csv', undefined, 40, db)).some((h) => h.kind === 'run')).toBe(true);
    expect((await searchAll('CL=2p', undefined, 40, db)).some((h) => h.kind === 'run')).toBe(true);
  });

  it('finds specs by metric, condition and note', async () => {
    const s = await scaffold();
    const hits = await searchAll('phase LSB', undefined, 40, db);
    const spec = hits.find((h) => h.kind === 'spec')!;
    expect(spec.title).toBe('Phase margin ≥ 60 ° @ SS');
    expect(spec.href).toBe(`/p/${s.p.id}/specs`);
  });

  it('is not offered when picking something to link (typed searches stay entity-only)', async () => {
    await scaffold();
    const hits = await searchAll('phase', ['revision', 'issue'], 40, db);
    expect(hits.some((h) => h.kind)).toBe(false);
  });

  it('drops hits whose revision or project is gone', async () => {
    const s = await scaffold();
    await remove('revision', s.r.id, db);
    expect((await searchAll('phase', undefined, 40, db)).some((h) => h.kind === 'results' || h.kind === 'run')).toBe(false);
    await remove('project', s.p.id, db);
    expect(await searchAll('phase', undefined, 40, db)).toEqual([]);
  });

  it('keeps existing entity search unchanged and ranks entities first on equal text', async () => {
    const s = await scaffold();
    const hits = await searchAll('re-tuned', undefined, 40, db);
    expect(hits[0]).toMatchObject({ type: 'revision', id: s.r.id });
    expect(hits[0]!.kind).toBeUndefined();
  });
});
