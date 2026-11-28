/**
 * End-to-end workflow at the data layer, run against an isolated IndexedDB:
 * Project → Specs → Blocks → Revisions/branching → Calculations → Corner results
 * → Trade-offs → Issues → Failure cases → Decisions → Reviews → Search → History
 * → Deletion → Backup → wipe → Restore → verify.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { ZincDB, TABLE_NAMES } from './db';
import {
  addAttachment,
  checkIntegrity,
  create,
  createProject,
  createRevision,
  ensureBuiltinMetrics,
  link,
  linksOf,
  promoteIssueToFailure,
  raiseIssueFromFinding,
  remove,
  setRevisionParent,
  update,
  upsertResult,
} from './repo';
import { exportBackup, restoreBackup, validateBackup } from './backup';
import { searchAll } from './search';
import { evaluateSpec, specsForBlock, summarize } from '../domain/compliance';
import { evaluateSheet } from '../domain/expr';
import { buildComparison } from '../domain/tradeoff';
import { resolveNominal } from '../domain/corners';
import { parseQuantity } from '../domain/units';
import { BUILTIN_METRICS } from '../domain/metrics';
import type { ID } from '../domain/types';

let db: ZincDB;
let seq = 0;
beforeEach(async () => {
  db = new ZincDB(`wf-${++seq}-${Date.now()}`);
  await db.open();
  await ensureBuiltinMetrics(db);
});

/** Record "metric = value" lines (SI suffixes) at one condition. */
async function rs(projectId: ID, revisionId: ID, text: string, cond = 'TT 27°C') {
  for (const line of text.split('\n')) {
    const [name, valueText] = line.split('=').map((x) => x.trim());
    const value = parseQuantity(valueText!);
    expect(value, line).not.toBeNull();
    await upsertResult({ projectId, revisionId, metricKey: name!, value: value!, condition: cond, source: 'simulation', note: '' }, db);
  }
}

describe('full engineering workflow', () => {
  it('keeps entities, relations, history and derived metrics correct end to end', async () => {
    // ── Project + specs
    const p = await createProject({ name: 'LDO for sensor AFE', code: 'LDO1', technology: 'GF180MCU' }, db);
    const other = await createProject({ name: 'Bandgap', code: 'BG1' }, db);
    const ea = await create('block', { projectId: p.id, name: 'Error amplifier', kind: 'OTA / op-amp', description: '', status: 'in-design' }, db);
    const pass = await create('block', { projectId: p.id, name: 'Pass device', kind: 'Other', description: '', status: 'exploring' }, db);
    const spec = (metricKey: string, kind: 'min' | 'max' | 'range', min: number | null, max: number | null, blockId: ID | null = null, priority: 'must' | 'should' = 'must', condition = '') =>
      create('spec', { projectId: p.id, blockId, metricKey, kind, min, max, condition, priority, note: '' }, db);
    await spec('dc_gain', 'min', 60, null, ea.id);
    await spec('phase_margin', 'min', 60, null, ea.id);
    await spec('power', 'max', null, 200e-6);
    await spec('vout', 'range', 1.75, 1.85, null, 'should');
    await spec('psrr', 'min', 40, null, pass.id); // other block: must not apply to EA (positive-rejection convention)

    // ── Revisions with a branch
    const r1 = await createRevision({ projectId: p.id, blockId: ea.id, title: 'Baseline', params: [{ name: 'Cc', value: '1p' }] }, db);
    const r2 = await createRevision({ projectId: p.id, blockId: ea.id, parentId: r1.id, title: 'More gm' }, db);
    const r3 = await createRevision({ projectId: p.id, blockId: ea.id, parentId: r2.id, title: 'Cascode' }, db);
    const r2b = await createRevision({ projectId: p.id, blockId: ea.id, parentId: r1.id, title: 'Branch: bigger Cc' }, db);
    expect([r1.label, r2.label, r3.label, r2b.label]).toEqual(['R1', 'R2', 'R3', 'R4']);
    expect(r2b.params).toEqual([{ name: 'Cc', value: '1p' }]);

    // ── Calculation note
    const calc = await create(
      'note',
      { projectId: p.id, blockId: ea.id, revisionId: r1.id, kind: 'calculation', title: 'gm', body: 'ID = 10u\nVov = 0.2\ngm = 2*ID/Vov [S]\nAv = db(gm*(1meg || 1meg)) [dB]', assumption: 'open', pinned: false },
      db,
    );
    const sheet = evaluateSheet(calc.body);
    expect(sheet.vars.get('gm')).toBeCloseTo(1e-4);
    expect(sheet.vars.get('Av')).toBeCloseTo(33.98, 1);

    // ── Corner results via the paste parser
    await rs(p.id, r1.id, 'dc_gain = 55\nphase_margin = 70\npower = 150u\nvout = 1.80');
    await rs(p.id, r2.id, 'dc_gain = 62\nphase_margin = 64\npower = 180u\nvout = 1.80');
    await rs(p.id, r2.id, 'phase_margin = 57', 'SS 125°C');
    await rs(p.id, r3.id, 'dc_gain = 72\nphase_margin = 66\npower = 190u\nvout = 1.81');
    await rs(p.id, r3.id, 'phase_margin = 61\npower = 210u\nvout = 1.849', 'FF -40°C');
    await rs(p.id, r2b.id, 'dc_gain = 60\nphase_margin = 75\npower = 185u');

    // ── Compliance: block scoping + worst corner
    const specs = await db.specs.where('projectId').equals(p.id).toArray();
    const eaSpecs = specsForBlock(specs, ea.id);
    expect(eaSpecs.map((s) => s.metricKey).sort()).toEqual(['dc_gain', 'phase_margin', 'power', 'vout']);
    const results = await db.results.where('projectId').equals(p.id).toArray();
    const evalRev = (id: ID) => eaSpecs.map((s) => evaluateSpec(s, results.filter((r) => r.revisionId === id)));
    const e2 = evalRev(r2.id);
    expect(e2.find((e) => e.spec.metricKey === 'phase_margin')).toMatchObject({ status: 'fail', worst: 57, worstCondition: 'SS 125°C' });
    const e3 = evalRev(r3.id);
    expect(e3.find((e) => e.spec.metricKey === 'power')).toMatchObject({ status: 'fail', worst: 210e-6 });
    expect(e3.find((e) => e.spec.metricKey === 'vout')).toMatchObject({ status: 'marginal', worst: 1.849 });
    expect(summarize(e3).mustMet).toBe(false);
    expect(summarize(evalRev(r2b.id))).toMatchObject({ pass: 2, marginal: 1, noData: 1, mustMet: true });

    // ── Trade-offs: nominal vs worst
    const revs = await db.revisions.where('blockId').equals(ea.id).sortBy('createdAt');
    const nom = resolveNominal(p.nominalCondition, results.map((r) => r.condition));
    expect(nom).toMatchObject({ source: 'auto', condition: 'TT 27°C' });
    const nominal = buildComparison({ revisions: revs, results, specs: eaSpecs, metrics: BUILTIN_METRICS, basis: 'nominal', objectiveKeys: ['dc_gain', 'power'], nominal: nom.condition });
    // R4 (60 dB, 185 µW) is beaten by R2 (62 dB, 180 µW) on both objectives.
    expect([...nominal.front.front].sort()).toEqual([r1.id, r2.id, r3.id].sort());
    expect(nominal.front.dominatedBy.get(r2b.id)).toEqual([r2.id]);
    const worst = buildComparison({ revisions: revs, results, specs: eaSpecs, metrics: BUILTIN_METRICS, basis: 'worst', objectiveKeys: ['dc_gain', 'power'] });
    expect(worst.values.get(r3.id)!.get('power')).toBe(210e-6);
    expect(nominal.values.get(r3.id)!.get('power')).toBe(190e-6);

    // ── Issue → failure case, reused in another project
    const issue = await create(
      'issue',
      { projectId: p.id, blockId: ea.id, revisionId: r2.id, title: 'PM collapses at SS', description: 'ringing at SS 125°C', severity: 'major', status: 'open', resolution: '' },
      db,
    );
    const fc = await promoteIssueToFailure(issue.id, db);
    await update('failure', fc.id, { rootCause: 'non-dominant pole from the cascode node', category: 'Stability / compensation' }, db);
    await link({ type: 'failure', id: fc.id }, { type: 'project', id: other.id }, 'applies-to', '', db);

    // ── Decision that motivated R3
    const dec = await create(
      'decision',
      { projectId: p.id, blockId: ea.id, title: 'Cascode the load', context: '', options: [{ name: 'Cascode', pros: '', cons: '' }], chosen: 'Cascode', rationale: 'gain', consequences: '', status: 'accepted', supersededById: null, date: '2026-11-28' },
      db,
    );
    await link({ type: 'decision', id: dec.id }, { type: 'revision', id: r3.id }, 'motivated', '', db);

    // ── Review → finding → issue
    const rv = await create('review', { projectId: p.id, title: 'PDR', date: '2026-11-28', revisionIds: [r3.id, r2.id], participants: '', scope: '', status: 'in-progress', outcome: '' }, db);
    const fd = await create('finding', { reviewId: rv.id, projectId: p.id, kind: 'action', severity: 'major', text: 'Power exceeds 200 µW at FF', response: '', status: 'open', owner: '', due: '' }, db);
    const fdIssue = await raiseIssueFromFinding(fd.id, db);
    expect(fdIssue.revisionId).toBeNull(); // two revisions under review → not scoped to one

    // ── Attachment + search
    await addAttachment({ type: 'revision', id: r3.id }, new Blob(['f,dB\n1,72'], { type: 'text/csv' }), 'bode.csv', db);
    const byRoot = await searchAll('cascode node', undefined, 40, db);
    expect(byRoot.map((h) => h.id)).toContain(fc.id);
    const byFinding = await searchAll('exceeds FF', ['finding'], 40, db);
    expect(byFinding[0]).toMatchObject({ id: fd.id, href: `/p/${p.id}/reviews/${rv.id}` });
    const byRev = await searchAll('branch', ['revision'], 40, db);
    expect(byRev[0]).toMatchObject({ id: r2b.id, href: `/p/${p.id}/r/${r2b.id}`, sub: 'LDO1' });

    // ── History
    await update('revision', r3.id, { status: 'accepted' }, db);
    const hist = await db.activity.where('projectId').equals(p.id).toArray();
    expect(hist.some((a) => a.action === 'status' && a.entityId === r3.id && /accepted/.test(a.summary))).toBe(true);
    expect(hist.some((a) => a.action === 'linked' && a.entityId === dec.id)).toBe(true);

    // ── Delete the middle of the lineage
    await remove('revision', r2.id, db);
    expect((await db.revisions.get(r3.id))!.parentId).toBe(r1.id);
    expect(await db.results.where('revisionId').equals(r2.id).count()).toBe(0);
    expect((await db.issues.get(issue.id))!.revisionId).toBeNull();
    expect((await db.reviews.get(rv.id))!.revisionIds).toEqual([r3.id]);
    expect(await checkIntegrity(db)).toEqual([]);

    // ── Backup → wipe → restore → verify
    const snapshot = Object.fromEntries(await Promise.all(TABLE_NAMES.map(async (t) => [t, await db[t].count()] as const)));
    const file = JSON.parse(JSON.stringify(await exportBackup(db)));
    validateBackup(file);
    await db.transaction('rw', db.tables, async () => {
      for (const t of db.tables) await t.clear();
    });
    expect(await db.projects.count()).toBe(0);
    const rep = await restoreBackup(file, db);
    expect(rep.integrityProblems).toEqual([]);
    for (const t of TABLE_NAMES) expect([t, await db[t].count()]).toEqual([t, snapshot[t]]);
    expect((await db.revisions.get(r3.id))!.parentId).toBe(r1.id);
    const fcLinks = await linksOf({ type: 'failure', id: fc.id }, db);
    expect(fcLinks.map((l) => l.other.id).sort()).toEqual([issue.id, other.id].sort());
    expect((await linksOf({ type: 'finding', id: fd.id }, db))[0]!.other.id).toBe(fdIssue.id);
    const att = await db.attachments.where('[ownerType+ownerId]').equals(['revision', r3.id]).first();
    expect(await att!.blob.text()).toBe('f,dB\n1,72');

    // ── Deleting the project keeps the knowledge
    await remove('project', p.id, db);
    const kept = await db.failures.get(fc.id);
    expect(kept).toMatchObject({ originProjectId: null, rootCause: 'non-dominant pole from the cascode node' });
    expect((await linksOf({ type: 'failure', id: fc.id }, db)).map((l) => l.other.id)).toEqual([other.id]);
    expect(await db.attachments.count()).toBe(0);
    expect(await checkIntegrity(db)).toEqual([]);
  });
});

describe('repo guards (M1.1 regressions)', () => {
  it('a revision parent must be in the same block', async () => {
    const p = await createProject({ name: 'X' }, db);
    const a = await create('block', { projectId: p.id, name: 'A', kind: 'Other', description: '', status: 'exploring' }, db);
    const b = await create('block', { projectId: p.id, name: 'B', kind: 'Other', description: '', status: 'exploring' }, db);
    const ra = await createRevision({ projectId: p.id, blockId: a.id }, db);
    const rb = await createRevision({ projectId: p.id, blockId: b.id }, db);
    await expect(createRevision({ projectId: p.id, blockId: b.id, parentId: ra.id }, db)).rejects.toThrow(/same block/);
    await expect(setRevisionParent(rb.id, ra.id, db)).rejects.toThrow(/same block/);
    await expect(createRevision({ projectId: 'nope', blockId: a.id }, db)).rejects.toThrow(/Block not found/);
  });
  it('links refuse missing endpoints', async () => {
    const p = await createProject({ name: 'X' }, db);
    await expect(link({ type: 'project', id: p.id }, { type: 'failure', id: 'ghost' }, 'relates-to', '', db)).rejects.toThrow(/no longer exists/);
  });
  it('integrity check catches cross-project inconsistencies', async () => {
    const p = await createProject({ name: 'X' }, db);
    const q = await createProject({ name: 'Y' }, db);
    const b = await create('block', { projectId: p.id, name: 'A', kind: 'Other', description: '', status: 'exploring' }, db);
    const r = await createRevision({ projectId: p.id, blockId: b.id }, db);
    await db.results.add({ id: 'bad', projectId: q.id, revisionId: r.id, metricKey: 'gbw', value: 1, condition: '', source: 'simulation', note: '', createdAt: 0, updatedAt: 0 });
    await db.revisions.update(r.id, { projectId: q.id });
    const problems = await checkIntegrity(db);
    expect(problems.some((x) => /block belongs to another project/.test(x))).toBe(true);
  });
});

describe('backup compatibility (M1.1 regressions)', () => {
  const base = { format: 'zincwork-backup', version: 1, exportedAt: '2026-11-28T00:00:00Z' };
  it('rejects rows missing required fields, naming the row and field', () => {
    expect(() => validateBackup({ ...base, tables: { revisions: [{ id: 'r', projectId: 'p', blockId: 'b', label: 'R1' }] } })).toThrow(/“r”.*“params”/);
    expect(() => validateBackup({ ...base, tables: { results: [{ id: 'x', projectId: 'p', revisionId: 'r', metricKey: 'gbw', value: '5' }] } })).toThrow(/value/);
    expect(() => validateBackup({ ...base, tables: { attachments: [{ id: 'a', ownerType: 'project', ownerId: 'p', name: 'f', blob: {} }] } })).toThrow(/file data/);
  });
  it('corrupt attachment bytes abort the restore before anything is erased', async () => {
    const p = await createProject({ name: 'Keep me' }, db);
    const bad = {
      ...base,
      tables: { attachments: [{ id: 'a', ownerType: 'project', ownerId: p.id, projectId: p.id, name: 'f.bin', mime: '', size: 1, createdAt: 0, blob: { base64: '@@not base64@@', type: '' } }] },
    };
    await expect(restoreBackup(bad, db)).rejects.toThrow(/corrupt/);
    expect((await db.projects.get(p.id))?.name).toBe('Keep me');
  });
  it('a backup without a metrics table still restores the built-in metrics', async () => {
    const p = { id: 'p', name: 'Old', code: 'OLD', summary: '', technology: '', phase: 'design', status: 'active', tags: [], createdAt: 0, updatedAt: 0 };
    const rep = await restoreBackup({ ...base, tables: { projects: [p] } }, db);
    expect(rep.integrityProblems).toEqual([]);
    expect(await db.metrics.count()).toBe(BUILTIN_METRICS.length);
  });
  it('unknown extra fields are preserved (forward compatible within a version)', async () => {
    const p = { id: 'p', name: 'X', code: 'X', summary: '', technology: '', phase: 'design', status: 'active', tags: [], createdAt: 0, updatedAt: 0, futureField: 42 };
    await restoreBackup({ ...base, tables: { projects: [p] } }, db);
    expect(((await db.projects.get('p')) as unknown as Record<string, unknown>).futureField).toBe(42);
  });
});
