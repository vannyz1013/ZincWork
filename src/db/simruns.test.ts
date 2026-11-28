/**
 * Simulation import at the data layer: atomic commit, rollback, duplicate handling,
 * replace + undo, cascades, integrity, migration, backup, and that imported corner
 * data drives the existing spec / trade-off / revision-diff logic unchanged.
 */
import Dexie from 'dexie';
import { beforeEach, describe, expect, it } from 'vitest';
import { ZincDB } from './db';
import { checkIntegrity, create, createProject, createRevision, ensureBuiltinMetrics, remove, upsertResult } from './repo';
import { createPreset, importSimRun, ImportError, mergeRules, removePreset, removeSimRun, runInputFromPlan, runsWithFingerprint, updatePreset } from './simruns';
import { exportBackup, restoreBackup, validateBackup } from './backup';
import { evaluateSpec, nominalValue } from '../domain/compliance';
import { metricDeltas } from '../domain/diff';
import { BUILTIN_METRICS } from '../domain/metrics';
import { buildComparison } from '../domain/tradeoff';
import { resolveNominal } from '../domain/corners';
import { parseSource } from '../domain/sim/parsers';
import { buildPlan, type PlanInput } from '../domain/sim/plan';
import { SIM_EXAMPLES } from '../domain/sim/examples';
import type { ID, Result } from '../domain/types';

let db: ZincDB;
let seq = 0;
beforeEach(async () => {
  db = new ZincDB(`sim-${++seq}-${Date.now()}`);
  await db.open();
  await ensureBuiltinMetrics(db);
});

const ex = (name: string) => SIM_EXAMPLES.find((e) => e.name === name)!;

async function scaffold() {
  const p = await createProject({ name: 'OTA', code: 'OTA2' }, db);
  const b = await create('block', { projectId: p.id, name: 'OTA', kind: 'OTA / op-amp', description: '', status: 'in-design' }, db);
  const r1 = await createRevision({ projectId: p.id, blockId: b.id }, db);
  const r2 = await createRevision({ projectId: p.id, blockId: b.id, parentId: r1.id }, db);
  return { p, b, r1, r2 };
}

async function planFor(sources: Array<{ name: string; text: string }>, revisionId: ID, over: Partial<PlanInput> = {}) {
  const existingResults = await db.results.where('revisionId').equals(revisionId).toArray();
  const all = await db.results.toArray();
  return buildPlan({
    sources: sources.map((s) => parseSource(s)),
    metrics: BUILTIN_METRICS,
    rules: [],
    defaultCondition: 'TT 27°C 3.3V',
    existingConditions: [...new Set(all.map((r) => r.condition))],
    existingResults,
    conflictPolicy: 'skip',
    bareUnit: 'si',
    ...over,
  });
}

async function doImport(ctx: { p: { id: ID }; b: { id: ID } }, revisionId: ID, sources: Array<{ name: string; text: string }>, over: Partial<PlanInput> = {}, name = 'run') {
  const plan = await planFor(sources, revisionId, over);
  return {
    plan,
    run: await importSimRun(
      runInputFromPlan(plan, { projectId: ctx.p.id, blockId: ctx.b.id, revisionId, name, simulator: 'ngspice', format: 'log', runAt: null, sources, presetId: null }),
      db,
    ),
  };
}

describe('import transaction', () => {
  it('writes the run, its results with origin, and a history entry', async () => {
    const s = await scaffold();
    const { run, plan } = await doImport(s, s.r1.id, [ex('ota_pvt_sweep.csv')], {}, 'PVT sweep');
    const rs = await db.results.where('runId').equals(run.id).toArray();
    expect(rs).toHaveLength(plan.commit.length);
    expect(rs.length).toBe(34); // 6 measurement columns × 7 corners, minus unmapped vn_1k (7) and one failed cell
    expect(run.corners).toHaveLength(7);
    expect(run.stats).toEqual({ imported: 34, skipped: 8, replaced: 0 });
    expect(run.sources[0]!.text).toBe(ex('ota_pvt_sweep.csv').text);
    const gbw = rs.find((r) => r.metricKey === 'gbw' && r.condition === 'SS 125°C 3V')!;
    expect(gbw.value).toBe(16.9e6);
    expect(gbw.origin).toEqual({ name: 'gbw', ref: 'ota_pvt_sweep.csv:6 [gbw (MHz)]', raw: '16.9', unit: 'MHz' });
    const acts = await db.activity.where('projectId').equals(s.p.id).toArray();
    expect(acts.some((a) => a.action === 'import' && /Imported run “PVT sweep” into R1: 34 results across 7 corners/.test(a.summary))).toBe(true);
    expect(await checkIntegrity(db)).toEqual([]);
  });

  it('rolls back completely when a row is invalid mid-way', async () => {
    const s = await scaffold();
    const plan = await planFor([ex('ota_pvt_sweep.csv')], s.r1.id);
    const input = runInputFromPlan(plan, { projectId: s.p.id, blockId: s.b.id, revisionId: s.r1.id, name: 'bad', simulator: 'other', format: 'csv-wide', runAt: null, sources: [ex('ota_pvt_sweep.csv')], presetId: null });
    // Corrupt one row in the middle: earlier rows and the run record are already written when it is reached.
    input.rows = input.rows.map((r, i) => (i === 20 ? { ...r, metricKey: 'no_such_metric' } : r));
    await expect(importSimRun(input, db)).rejects.toThrow(ImportError);
    const nan = { ...input, rows: input.rows.map((r, i) => (i === 20 ? { ...r, metricKey: 'gbw', value: NaN } : { ...r, metricKey: r.metricKey === 'no_such_metric' ? 'gbw' : r.metricKey })) };
    await expect(importSimRun(nan, db)).rejects.toThrow(/finite/);
    expect(await db.results.count()).toBe(0);
    expect(await db.simRuns.count()).toBe(0);
    expect(await db.activity.filter((a) => a.action === 'import').count()).toBe(0);
  });

  it('validates revision ownership', async () => {
    const s = await scaffold();
    const other = await createProject({ name: 'Other' }, db);
    const plan = await planFor([{ name: 'x', text: 'pm = 60' }], s.r1.id);
    const base = { blockId: s.b.id, revisionId: s.r1.id, name: 'x', simulator: 'other' as const, format: 'log', runAt: null, sources: [{ name: 'x', text: 'pm = 60' }], presetId: null };
    await expect(importSimRun(runInputFromPlan(plan, { ...base, projectId: other.id }), db)).rejects.toThrow(/does not belong/);
    await expect(importSimRun(runInputFromPlan(plan, { ...base, projectId: s.p.id, revisionId: 'nope' }), db)).rejects.toThrow(/no longer exists/);
    await expect(importSimRun(runInputFromPlan(plan, { ...base, projectId: s.p.id, presetId: 'gone' }), db)).rejects.toThrow(/preset/);
    expect(await db.simRuns.count()).toBe(0);
  });

  it('refuses to replace results of another revision or results that changed', async () => {
    const s = await scaffold();
    const foreign = await upsertResult({ projectId: s.p.id, revisionId: s.r2.id, metricKey: 'phase_margin', value: 50, condition: 'TT 27°C 3.3V', source: 'simulation', note: '' }, db);
    const plan = await planFor([{ name: 'x', text: 'pm = 60' }], s.r1.id);
    const input = runInputFromPlan(plan, { projectId: s.p.id, blockId: s.b.id, revisionId: s.r1.id, name: 'x', simulator: 'other', format: 'log', runAt: null, sources: [{ name: 'x', text: 'pm = 60' }], presetId: null });
    await expect(importSimRun({ ...input, replaceIds: [foreign.id] }, db)).rejects.toThrow(/another revision/);
    await expect(importSimRun({ ...input, replaceIds: ['vanished'] }, db)).rejects.toThrow(/changed since the preview/);
    expect(await db.results.count()).toBe(1);
  });
});

describe('duplicates, conflicts and undo', () => {
  it('detects a repeated import of the same content', async () => {
    const s = await scaffold();
    const { run } = await doImport(s, s.r1.id, [ex('ngspice_ota_tt.log')]);
    expect(await runsWithFingerprint(run.fingerprint, db)).toHaveLength(1);
    // Second import with default policy skips everything that is already recorded.
    const again = await planFor([ex('ngspice_ota_tt.log')], s.r1.id);
    expect(again.commit).toHaveLength(0);
    expect(again.conflicts.length).toBeGreaterThan(0);
    expect(again.blocking.length).toBe(1);
  });

  it('replace keeps a snapshot; removing the run restores the originals', async () => {
    const s = await scaffold();
    const manual = await upsertResult({ projectId: s.p.id, revisionId: s.r1.id, metricKey: 'phase_margin', value: 55, condition: 'TT 27°C 3.3V', source: 'hand-calc', note: 'estimate' }, db);
    const untouched = await upsertResult({ projectId: s.p.id, revisionId: s.r1.id, metricKey: 'area', value: 1200, condition: '', source: 'hand-calc', note: '' }, db);
    const { run } = await doImport(s, s.r1.id, [ex('ngspice_ota_tt.log')], { conflictPolicy: 'replace' });
    expect(run.stats.replaced).toBe(1);
    expect(await db.results.get(manual.id)).toBeUndefined();
    const pm = (await db.results.where('revisionId').equals(s.r1.id).toArray()).filter((r) => r.metricKey === 'phase_margin');
    expect(pm.map((r) => r.value)).toEqual([61.53]);

    const rep = await removeSimRun(run.id, db);
    expect(rep).toEqual({ removed: 9, restored: 1 });
    const left = await db.results.where('revisionId').equals(s.r1.id).toArray();
    expect(left.map((r) => r.id).sort()).toEqual([manual.id, untouched.id].sort());
    expect(await db.results.get(manual.id)).toMatchObject({ value: 55, note: 'estimate', source: 'hand-calc' });
    expect(await db.simRuns.count()).toBe(0);
    expect(await checkIntegrity(db)).toEqual([]);
  });

  it('chained replacements restore without dangling run references', async () => {
    const s = await scaffold();
    const a = await doImport(s, s.r1.id, [{ name: 'a', text: 'pm = 58' }], {}, 'A');
    const b = await doImport(s, s.r1.id, [{ name: 'b', text: 'pm = 60' }], { conflictPolicy: 'replace' }, 'B');
    await removeSimRun(a.run.id, db); // A's pm was already replaced by B: nothing of A is left
    await removeSimRun(b.run.id, db); // restores A's pm, which must no longer point at run A
    const rs = await db.results.toArray();
    expect(rs).toHaveLength(1);
    expect(rs[0]).toMatchObject({ value: 58, runId: null });
    expect(await checkIntegrity(db)).toEqual([]);
  });

  it('removing a run leaves manual results and other runs alone', async () => {
    const s = await scaffold();
    await upsertResult({ projectId: s.p.id, revisionId: s.r1.id, metricKey: 'area', value: 1200, condition: '', source: 'hand-calc', note: '' }, db);
    const a = await doImport(s, s.r1.id, [ex('ota_corners_matrix.csv')], {}, 'matrix');
    const b = await doImport(s, s.r2.id, [ex('ota_corners_matrix.csv')], {}, 'matrix again');
    await removeSimRun(a.run.id, db);
    expect(await db.results.where('revisionId').equals(s.r1.id).count()).toBe(1);
    expect(await db.results.where('runId').equals(b.run.id).count()).toBe(30);
  });

  it('manual edits of an imported result keep its run link', async () => {
    const s = await scaffold();
    const { run } = await doImport(s, s.r1.id, [{ name: 'x', text: 'pm = 60' }]);
    const r = (await db.results.where('runId').equals(run.id).first())!;
    await upsertResult({ ...r, note: 'checked' }, db);
    expect(await db.results.get(r.id)).toMatchObject({ runId: run.id, note: 'checked', origin: r.origin });
  });
});

describe('cascades and integrity', () => {
  it('deleting a revision deletes its runs; deleting a project deletes everything', async () => {
    const s = await scaffold();
    await doImport(s, s.r1.id, [ex('ltspice_ota_pvt.log')]);
    await doImport(s, s.r2.id, [ex('ota_pvt_sweep.csv')]);
    await remove('revision', s.r1.id, db);
    expect(await db.simRuns.count()).toBe(1);
    expect(await checkIntegrity(db)).toEqual([]);
    await remove('project', s.p.id, db);
    expect(await db.simRuns.count()).toBe(0);
    expect(await db.results.count()).toBe(0);
    expect(await checkIntegrity(db)).toEqual([]);
  });

  it('integrity check reports orphaned runs and results', async () => {
    const s = await scaffold();
    const { run } = await doImport(s, s.r1.id, [{ name: 'x', text: 'pm = 60' }]);
    await db.simRuns.update(run.id, { blockId: 'elsewhere' });
    await db.results.add({ id: 'orphan', projectId: s.p.id, revisionId: s.r2.id, metricKey: 'gbw', value: 1, condition: '', source: 'simulation', note: '', runId: run.id, createdAt: 0, updatedAt: 0 });
    await db.results.add({ id: 'orphan2', projectId: s.p.id, revisionId: s.r1.id, metricKey: 'gbw', value: 1, condition: '', source: 'simulation', note: '', runId: 'missing', createdAt: 0, updatedAt: 0 });
    const problems = await checkIntegrity(db);
    expect(problems.some((p) => /run .* another block/.test(p))).toBe(true);
    expect(problems.some((p) => /orphan → run belongs to another revision/.test(p))).toBe(true);
    expect(problems.some((p) => /orphan2 → missing run/.test(p))).toBe(true);
  });
});

describe('migration from the M1 schema', () => {
  it('opens an M1 (version 1) database and keeps its data', async () => {
    const name = `m1-${Date.now()}`;
    const v1 = new Dexie(name);
    v1.version(1).stores({
      projects: 'id, status, updatedAt', milestones: 'id, projectId', blocks: 'id, projectId', revisions: 'id, projectId, blockId, parentId',
      results: 'id, projectId, revisionId, metricKey', metrics: 'key, order', specs: 'id, projectId, blockId, metricKey', notes: 'id, projectId, blockId, revisionId, kind',
      issues: 'id, projectId, blockId, revisionId, status', failures: 'id, category, originProjectId, *tags, updatedAt', decisions: 'id, projectId, blockId, status',
      reviews: 'id, projectId, status, *revisionIds', findings: 'id, reviewId, projectId, status', links: 'id, [fromType+fromId], [toType+toId]',
      attachments: 'id, [ownerType+ownerId], projectId', activity: 'id, projectId, at, [entityType+entityId]',
    });
    await v1.open();
    await v1.table('projects').add({ id: 'p', name: 'Old', code: 'OLD', summary: '', technology: '', phase: 'design', status: 'active', tags: [], createdAt: 1, updatedAt: 1 });
    await v1.table('blocks').add({ id: 'b', projectId: 'p', name: 'B', kind: 'Other', description: '', status: 'in-design', createdAt: 1, updatedAt: 1 });
    await v1.table('revisions').add({ id: 'r', projectId: 'p', blockId: 'b', label: 'R1', title: '', parentId: null, status: 'draft', change: '', rationale: '', params: [], createdAt: 1, updatedAt: 1 });
    await v1.table('results').add({ id: 'x', projectId: 'p', revisionId: 'r', metricKey: 'gbw', value: 1e6, condition: 'TT 27°C', source: 'simulation', note: '', createdAt: 1, updatedAt: 1 });
    v1.close();

    const v2 = new ZincDB(name);
    await v2.open();
    await ensureBuiltinMetrics(v2);
    expect(v2.verno).toBe(3); // migrates straight through to the current schema
    expect(await v2.results.get('x')).toMatchObject({ value: 1e6 });
    expect(await v2.simRuns.count()).toBe(0);
    expect(await checkIntegrity(v2)).toEqual([]);
    // The upgraded database accepts imports.
    db = v2;
    const { run } = await doImport({ p: { id: 'p' }, b: { id: 'b' } }, 'r', [{ name: 'x', text: 'pm = 60' }]);
    expect(await v2.results.where('runId').equals(run.id).count()).toBe(1);
  });
});

describe('backup and restore', () => {
  it('round-trips runs, presets and result origins', async () => {
    const s = await scaffold();
    const preset = await createPreset({ name: 'ngspice OTA bench', simulator: 'ngspice', rules: [{ source: 'i_vdd', metricKey: 'supply_current', abs: true }] }, db);
    const { run } = await doImport(s, s.r1.id, [ex('ngspice_ota_tt.log')], { rules: preset.rules });
    const file = JSON.parse(JSON.stringify(await exportBackup(db)));
    expect(file.version).toBe(3);
    expect(file.tables.simRuns).toHaveLength(1);
    expect(file.tables.mappingPresets).toHaveLength(1);

    const fresh = new ZincDB(`restore-${Date.now()}`);
    await fresh.open();
    const rep = await restoreBackup(file, fresh);
    expect(rep.integrityProblems).toEqual([]);
    expect(await fresh.simRuns.get(run.id)).toMatchObject({ name: 'run', fingerprint: run.fingerprint });
    const rs = await fresh.results.where('runId').equals(run.id).toArray();
    expect(rs).toHaveLength(9);
    expect(rs.find((r) => r.metricKey === 'supply_current')).toMatchObject({ value: 142.5e-6, origin: { name: 'i_vdd' } });
    // Undo still works after restore.
    expect((await removeSimRun(run.id, fresh)).removed).toBe(9);
  });

  it('restores an M1 (version 1) backup without the new tables', async () => {
    const s = await scaffold();
    await upsertResult({ projectId: s.p.id, revisionId: s.r1.id, metricKey: 'gbw', value: 1e6, condition: '', source: 'simulation', note: '' }, db);
    const file = JSON.parse(JSON.stringify(await exportBackup(db)));
    file.version = 1;
    delete file.tables.simRuns;
    delete file.tables.mappingPresets;
    const fresh = new ZincDB(`restore1-${Date.now()}`);
    await fresh.open();
    const rep = await restoreBackup(file, fresh);
    expect(rep.integrityProblems).toEqual([]);
    expect(await fresh.results.count()).toBe(1);
    expect(await fresh.simRuns.count()).toBe(0);
  });

  it('rejects malformed run rows', async () => {
    const s = await scaffold();
    await doImport(s, s.r1.id, [{ name: 'x', text: 'pm = 60' }]);
    const file = JSON.parse(JSON.stringify(await exportBackup(db)));
    delete file.tables.simRuns[0].corners;
    expect(() => validateBackup(file)).toThrow(/corners/);
  });
});

describe('mapping presets', () => {
  it('create, merge, update and remove', async () => {
    const p = await createPreset({ name: 'LTspice', simulator: 'ltspice', rules: [{ source: 'ugf', metricKey: 'gbw' }, { source: ' ', metricKey: null }, { source: 'UGF', metricKey: 'bandwidth' }] }, db);
    expect(p.rules).toEqual([{ source: 'ugf', metricKey: 'gbw' }]);
    const merged = mergeRules(p.rules, [{ source: 'UGF', metricKey: 'bandwidth', take: 'at' }, { source: 'dbg_*', metricKey: null }]);
    expect(merged).toEqual([{ source: 'UGF', metricKey: 'bandwidth', take: 'at' }, { source: 'dbg_*', metricKey: null }]);
    await updatePreset(p.id, { rules: merged }, db);
    expect((await db.mappingPresets.get(p.id))!.rules).toHaveLength(2);
    await expect(createPreset({ name: ' ', simulator: '', rules: [] }, db)).rejects.toThrow();
    await removePreset(p.id, db);
    expect(await db.mappingPresets.count()).toBe(0);
  });
});

describe('imported results feed existing analysis', () => {
  it('specs, worst corner, nominal, trade-offs and revision deltas', async () => {
    const s = await scaffold();
    const spec = (metricKey: string, kind: 'min' | 'max', v: number, condition = '') =>
      create('spec', { projectId: s.p.id, blockId: s.b.id, metricKey, kind, min: kind === 'min' ? v : null, max: kind === 'max' ? v : null, condition, priority: 'must', note: '' }, db);
    const pmSpec = await spec('phase_margin', 'min', 60);
    const gbwSpec = await spec('gbw', 'min', 18e6);
    const pwrSpec = await spec('power', 'max', 500e-6);
    const pmHot = await spec('phase_margin', 'min', 58, 'SS');

    await doImport(s, s.r1.id, [ex('ota_pvt_sweep.csv')], {}, 'R1 PVT');
    await doImport(s, s.r2.id, [ex('ota_corners_matrix.csv')], {}, 'R2 corners');
    const all = await db.results.toArray();
    const r1 = all.filter((r) => r.revisionId === s.r1.id);
    const r2 = all.filter((r) => r.revisionId === s.r2.id);

    // Worst corner governs: R1 PM is 57.2 at SS 125°C → fails 60°.
    expect(evaluateSpec(pmSpec, r1)).toMatchObject({ status: 'fail', worst: 57.2, worstCondition: 'SS 125°C 3V', checked: 7 });
    // The "failed" SS -40 gbw cell was not imported, so 6 corners are checked.
    expect(evaluateSpec(gbwSpec, r1)).toMatchObject({ status: 'fail', worst: 16.9e6, checked: 6 });
    expect(evaluateSpec(pwrSpec, r1)).toMatchObject({ status: 'fail', worst: 540e-6, worstCondition: 'FF 125°C 3.6V' });
    // Corner-scoped spec matches only SS corners.
    expect(evaluateSpec(pmHot, r1)).toMatchObject({ status: 'fail', checked: 2, worst: 57.2 });
    expect(evaluateSpec(pmHot, r2)).toMatchObject({ status: 'fail', checked: 1, worst: 57.21 });

    // Nominal is the project's nominal corner: here resolved automatically because
    // the imports record exactly one TT corner.
    const nom = resolveNominal(undefined, all.map((r) => r.condition));
    expect(nom).toMatchObject({ source: 'auto', condition: 'TT 27°C 3.3V' });
    expect(nominalValue(r1, 'gbw', nom.condition)).toMatchObject({ value: 20.8e6, condition: 'TT 27°C 3.3V' });
    expect(nominalValue(r1, 'gbw')).toBeNull();

    // Trade-off Studio: worst basis per revision.
    const revs = await db.revisions.where('blockId').equals(s.b.id).toArray();
    const specs = await db.specs.toArray();
    const worst = buildComparison({ revisions: revs, results: all, specs, metrics: BUILTIN_METRICS, basis: 'worst', objectiveKeys: ['gbw', 'power'] });
    expect(worst.values.get(s.r1.id)!.get('phase_margin')).toBe(57.2);
    expect(worst.values.get(s.r2.id)!.get('power')).toBe(512.4e-6);
    const nominal = buildComparison({ revisions: revs, results: all, specs, metrics: BUILTIN_METRICS, basis: 'nominal', objectiveKeys: null, nominal: nom.condition });
    expect(nominal.values.get(s.r2.id)!.get('gbw')).toBe(20.81e6);

    // Revision comparison (nominal deltas) works across imported runs.
    const d = metricDeltas(BUILTIN_METRICS, r1, r2, nom.condition).find((x) => x.metric.key === 'dc_gain')!;
    expect(d.before).toBe(78.1);
    expect(d.after).toBe(78.12);
  });

  it('conditions reuse the spelling already used by manual results', async () => {
    const s = await scaffold();
    const manual: Result = await upsertResult({ projectId: s.p.id, revisionId: s.r1.id, metricKey: 'gbw', value: 1, condition: 'SS 125°C', source: 'simulation', note: '' }, db);
    await doImport(s, s.r2.id, [{ name: 'x.csv', text: 'corner,pm\nss_125c,57' }]);
    const r = await db.results.where('revisionId').equals(s.r2.id).first();
    expect(r!.condition).toBe(manual.condition);
  });
});
