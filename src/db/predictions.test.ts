/**
 * M3 data layer: predictions (persistence, cascades, integrity, backup), the
 * schema v2 → v3 migration, and simulation-run testbench context.
 */
import Dexie from 'dexie';
import { beforeEach, describe, expect, it } from 'vitest';
import { ZincDB } from './db';
import { checkIntegrity, create, createProject, createRevision, ensureBuiltinMetrics, remove, update, upsertResult } from './repo';
import { exportBackup, restoreBackup } from './backup';
import { createPrediction, PredictionError, removePrediction, updatePrediction } from './predictions';
import { importSimRun, updateSimRun } from './simruns';
import { checkPrediction } from '../domain/prediction';
import { BUILTIN_METRICS } from '../domain/metrics';

let db: ZincDB;
let seq = 0;
beforeEach(async () => {
  db = new ZincDB(`m3p-${++seq}-${Date.now()}`);
  await db.open();
  await ensureBuiltinMetrics(db);
});

async function scaffold() {
  const p = await createProject({ name: 'OTA', code: 'OTA1' }, db);
  const b = await create('block', { projectId: p.id, name: 'OTA', kind: 'OTA / op-amp', description: '', status: 'in-design' }, db);
  const r1 = await createRevision({ projectId: p.id, blockId: b.id }, db);
  const put = (metricKey: string, value: number, condition: string) =>
    upsertResult({ projectId: p.id, revisionId: r1.id, metricKey, value, condition, source: 'simulation', note: '' }, db);
  return { p, b, r1, put };
}

async function withSheet() {
  const s = await scaffold();
  const note = await create(
    'note',
    { projectId: s.p.id, blockId: s.b.id, revisionId: s.r1.id, kind: 'calculation', title: 'GBW', body: 'gbw = @gm1/(2*pi*@Cc) [Hz]', assumption: 'open', pinned: false },
    db,
  );
  const pred = await createPrediction(
    {
      revisionId: s.r1.id,
      noteId: note.id,
      line: 'gbw',
      expr: '@gm1/(2*pi*@Cc)',
      sheetUnit: 'Hz',
      sheetValue: 12e6,
      metricKey: 'gbw',
      value: 12e6,
      condition: '',
      params: [{ name: 'Cc', value: '2p' }],
    },
    db,
  );
  return { ...s, note, pred };
}

const runInput = (s: Awaited<ReturnType<typeof scaffold>>, context: Record<string, string>) => ({
  projectId: s.p.id,
  blockId: s.b.id,
  revisionId: s.r1.id,
  name: 'ac',
  simulator: 'ngspice' as const,
  format: 'spice-log',
  runAt: null,
  sources: [{ name: 'a.log', size: 1, text: 'x' }],
  fingerprint: 'f',
  presetId: null,
  corners: [],
  replaceIds: [],
  skipped: 0,
  context,
  rows: [{ rowId: 'row1', cornerKey: 'tt', metricKey: 'gbw', value: 1e6, condition: 'TT 27°C', origin: { name: 'ugf', ref: 'a.log:1', raw: '1e6', unit: '' } }],
});

describe('predictions', () => {
  it('persists a confirmed prediction with its source and checks it against simulation', async () => {
    const s = await withSheet();
    expect(s.pred).toMatchObject({ projectId: s.p.id, blockId: s.b.id, explanation: '' });
    await s.put('gbw', 10.8e6, 'TT 27°C 3.3V');
    await update('project', s.p.id, { nominalCondition: 'TT 27°C 3.3V' }, db);
    const results = await db.results.where('revisionId').equals(s.r1.id).toArray();
    const c = checkPrediction(s.pred, results, BUILTIN_METRICS.find((m) => m.key === 'gbw'), 'TT 27°C 3.3V');
    expect(c.rel).toBeCloseTo(0.111, 2);
    // The simulation never rewrites the prediction.
    expect((await db.predictions.get(s.pred.id))!.value).toBe(12e6);
    await updatePrediction(s.pred.id, { explanation: 'Neglected the non-dominant pole.' }, db);
    expect((await db.predictions.get(s.pred.id))!.explanation).toMatch(/non-dominant/);
    expect(await checkIntegrity(db)).toEqual([]);
  });

  it('refuses invalid predictions', async () => {
    const s = await scaffold();
    const base = { revisionId: s.r1.id, noteId: null, line: 'x', expr: '1', sheetUnit: '', sheetValue: 1, metricKey: 'gbw', value: 1, condition: '', params: [] };
    await expect(createPrediction({ ...base, value: Number.NaN }, db)).rejects.toThrow(PredictionError);
    await expect(createPrediction({ ...base, metricKey: 'nope' }, db)).rejects.toThrow(/Unknown metric/);
    await expect(createPrediction({ ...base, revisionId: 'gone' }, db)).rejects.toThrow(/no longer exists/);
    await expect(createPrediction({ ...base, noteId: 'gone' }, db)).rejects.toThrow(/sheet no longer exists/);
    await expect(createPrediction({ ...base, line: ' ' }, db)).rejects.toThrow(PredictionError);
    expect(await db.predictions.count()).toBe(0);
  });

  it('outlives its sheet, dies with its revision or project', async () => {
    const s = await withSheet();
    await remove('note', s.note.id, db);
    expect((await db.predictions.get(s.pred.id))!.noteId).toBeNull();
    expect(await checkIntegrity(db)).toEqual([]);
    await remove('revision', s.r1.id, db);
    expect(await db.predictions.count()).toBe(0);

    const t = await withSheet();
    await remove('project', t.p.id, db);
    expect(await db.predictions.count()).toBe(0);
    expect(await checkIntegrity(db)).toEqual([]);
  });

  it('removePrediction deletes only that prediction', async () => {
    const s = await withSheet();
    await removePrediction(s.pred.id, db);
    expect(await db.predictions.count()).toBe(0);
    expect(await db.notes.get(s.note.id)).toBeTruthy();
  });

  it('integrity check catches dangling predictions', async () => {
    const s = await withSheet();
    await db.predictions.update(s.pred.id, { noteId: 'missing' });
    expect((await checkIntegrity(db)).some((p) => p.includes('missing calculation sheet'))).toBe(true);
  });

  it('round-trips through a version-3 backup; a version-2 backup restores without predictions', async () => {
    const s = await withSheet();
    const file = JSON.parse(JSON.stringify(await exportBackup(db)));
    expect(file.version).toBe(3);
    expect(file.tables.predictions).toHaveLength(1);
    const t = new ZincDB(`m3p-restore-${Date.now()}`);
    await t.open();
    expect((await restoreBackup(file, t)).integrityProblems).toEqual([]);
    expect(await t.predictions.get(s.pred.id)).toMatchObject({ line: 'gbw', value: 12e6, params: [{ name: 'Cc', value: '2p' }] });

    const old = JSON.parse(JSON.stringify(file));
    old.version = 2;
    delete old.tables.predictions;
    const u = new ZincDB(`m3p-restore2-${Date.now()}`);
    await u.open();
    expect((await restoreBackup(old, u)).integrityProblems).toEqual([]);
    expect(await u.predictions.count()).toBe(0);
    expect(await u.notes.get(s.note.id)).toBeTruthy();
  });

  it('a backup from a newer app version is refused', async () => {
    const file = JSON.parse(JSON.stringify(await exportBackup(db)));
    file.version = 4;
    await expect(restoreBackup(file, db)).rejects.toThrow(/newer/);
  });
});

describe('schema v2 → v3 migration', () => {
  it('opens an M2 database, keeps its data and adds the predictions table', async () => {
    const name = `m3-mig-${Date.now()}`;
    const v2 = new Dexie(name);
    v2.version(1).stores({
      projects: 'id, status, updatedAt', milestones: 'id, projectId', blocks: 'id, projectId', revisions: 'id, projectId, blockId, parentId',
      results: 'id, projectId, revisionId, metricKey', metrics: 'key, order', specs: 'id, projectId, blockId, metricKey', notes: 'id, projectId, blockId, revisionId, kind',
      issues: 'id, projectId, blockId, revisionId, status', failures: 'id, category, originProjectId, *tags, updatedAt', decisions: 'id, projectId, blockId, status',
      reviews: 'id, projectId, status, *revisionIds', findings: 'id, reviewId, projectId, status', links: 'id, [fromType+fromId], [toType+toId]',
      attachments: 'id, [ownerType+ownerId], projectId', activity: 'id, projectId, at, [entityType+entityId]',
    });
    v2.version(2).stores({ results: 'id, projectId, revisionId, metricKey, runId', simRuns: 'id, projectId, blockId, revisionId, fingerprint, createdAt', mappingPresets: 'id, name' });
    await v2.open();
    await v2.table('projects').add({ id: 'p', name: 'Old', code: 'OLD', summary: '', technology: '', phase: 'design', status: 'active', tags: [], createdAt: 1, updatedAt: 1 });
    await v2.table('blocks').add({ id: 'b', projectId: 'p', name: 'B', kind: 'Other', description: '', status: 'in-design', createdAt: 1, updatedAt: 1 });
    await v2.table('revisions').add({ id: 'r', projectId: 'p', blockId: 'b', label: 'R1', title: '', parentId: null, status: 'draft', change: '', rationale: '', params: [], createdAt: 1, updatedAt: 1 });
    await v2.table('simRuns').add({ id: 'run', projectId: 'p', blockId: 'b', revisionId: 'r', name: 'old run', simulator: 'ngspice', format: 'spice-log', runAt: null, sources: [], fingerprint: 'f', corners: [], presetId: null, replaced: [], stats: { imported: 1, skipped: 0, replaced: 0 }, note: '', createdAt: 1, updatedAt: 1 });
    await v2.table('results').add({ id: 'x', projectId: 'p', revisionId: 'r', metricKey: 'gbw', value: 1e6, condition: 'TT 27°C', source: 'simulation', note: '', runId: 'run', createdAt: 1, updatedAt: 1 });
    v2.close();

    const v3 = new ZincDB(name);
    await v3.open();
    await ensureBuiltinMetrics(v3);
    expect(v3.verno).toBe(3);
    expect(await v3.results.get('x')).toMatchObject({ value: 1e6, runId: 'run' });
    const run = (await v3.simRuns.get('run'))!;
    expect(run.name).toBe('old run');
    expect(run.context).toBeUndefined();
    expect((await v3.projects.get('p'))!.nominalCondition).toBeUndefined();
    expect(await v3.predictions.count()).toBe(0);
    expect(await checkIntegrity(v3)).toEqual([]);
    v3.close();
  });
});

describe('simulation run context', () => {
  it('is stored when given, trimmed, and editable afterwards', async () => {
    const s = await scaffold();
    const run = await importSimRun(runInput(s, { testbench: ' ac_openloop ', load: 'CL=2p', models: '', other: '  ' }), db);
    expect(run.context).toEqual({ testbench: 'ac_openloop', load: 'CL=2p' });
    await updateSimRun(run.id, { context: { testbench: 'ac_openloop', load: 'CL=0.5p', models: 'post-layout' } }, db);
    expect((await db.simRuns.get(run.id))!.context).toEqual({ testbench: 'ac_openloop', load: 'CL=0.5p', models: 'post-layout' });
  });

  it('a run imported with empty context has none', async () => {
    const s = await scaffold();
    const run = await importSimRun(runInput(s, { testbench: '', load: ' ' }), db);
    expect(run.context).toBeUndefined();
  });
});
