import { beforeEach, describe, expect, it } from 'vitest';
import { ZincDB } from './db';
import {
  checkIntegrity,
  create,
  createMetric,
  createProject,
  createRevision,
  ensureBuiltinMetrics,
  link,
  linksOf,
  promoteIssueToFailure,
  raiseIssueFromFinding,
  remove,
  removeMetric,
  setRevisionParent,
  update,
  upsertResult,
} from './repo';
import { seedDemo } from './demo';
import { exportBackup, restoreBackup, validateBackup } from './backup';

let db: ZincDB;
let seq = 0;
beforeEach(async () => {
  db = new ZincDB(`test-${++seq}`);
  await db.open();
  await ensureBuiltinMetrics(db);
});

async function scaffold() {
  const p = await createProject({ name: 'OTA' }, db);
  const b = await create('block', { projectId: p.id, name: 'OTA', kind: 'OTA / op-amp', description: '', status: 'in-design' }, db);
  const r1 = await createRevision({ projectId: p.id, blockId: b.id, params: [{ name: 'Cc', value: '2p' }] }, db);
  const r2 = await createRevision({ projectId: p.id, blockId: b.id, parentId: r1.id }, db);
  const r3 = await createRevision({ projectId: p.id, blockId: b.id, parentId: r2.id }, db);
  return { p, b, r1, r2, r3 };
}

describe('revisions', () => {
  it('auto-labels and inherits parent params', async () => {
    const { r1, r2, r3 } = await scaffold();
    expect([r1.label, r2.label, r3.label]).toEqual(['R1', 'R2', 'R3']);
    expect(r2.params).toEqual([{ name: 'Cc', value: '2p' }]);
    expect(r2.params).not.toBe(r1.params);
  });
  it('refuses lineage cycles', async () => {
    const { r1, r3 } = await scaffold();
    await expect(setRevisionParent(r1.id, r3.id, db)).rejects.toThrow(/cycle/);
  });
  it('deleting a revision re-parents children and detaches issues/reviews', async () => {
    const { p, b, r1, r2, r3 } = await scaffold();
    await upsertResult({ projectId: p.id, revisionId: r2.id, metricKey: 'gbw', value: 1e6, condition: '', source: 'simulation', note: '' }, db);
    const issue = await create(
      'issue',
      { projectId: p.id, blockId: b.id, revisionId: r2.id, title: 'x', description: '', severity: 'minor', status: 'open', resolution: '' },
      db,
    );
    const rv = await create(
      'review',
      { projectId: p.id, title: 'r', date: '', revisionIds: [r2.id, r3.id], participants: '', scope: '', status: 'planned', outcome: '' },
      db,
    );
    await link({ type: 'revision', id: r2.id }, { type: 'issue', id: issue.id }, 'relates-to', '', db);
    await remove('revision', r2.id, db);
    expect((await db.revisions.get(r3.id))?.parentId).toBe(r1.id);
    expect(await db.results.where('revisionId').equals(r2.id).count()).toBe(0);
    expect((await db.issues.get(issue.id))?.revisionId).toBeNull();
    expect((await db.reviews.get(rv.id))?.revisionIds).toEqual([r3.id]);
    expect(await db.links.count()).toBe(0);
    expect(await checkIntegrity(db)).toEqual([]);
  });
});

describe('project deletion', () => {
  it('removes everything owned but keeps failure knowledge', async () => {
    const { p, b, r1 } = await scaffold();
    const f = await create(
      'failure',
      {
        title: 'RHP zero',
        category: 'Stability / compensation',
        tags: [],
        originProjectId: p.id,
        symptoms: '',
        conditions: '',
        expected: '',
        actual: '',
        investigation: '',
        rootCause: '',
        correctiveAction: '',
        verification: '',
        lessons: '',
        heuristic: '',
      },
      db,
    );
    await link({ type: 'failure', id: f.id }, { type: 'block', id: b.id }, 'applies-to', '', db);
    await upsertResult({ projectId: p.id, revisionId: r1.id, metricKey: 'gbw', value: 1, condition: '', source: 'simulation', note: '' }, db);
    const other = await createProject({ name: 'Other' }, db);
    await link({ type: 'failure', id: f.id }, { type: 'project', id: other.id }, 'applies-to', '', db);

    await remove('project', p.id, db);
    expect(await db.projects.count()).toBe(1);
    expect(await db.blocks.count()).toBe(0);
    expect(await db.revisions.count()).toBe(0);
    expect(await db.results.count()).toBe(0);
    expect(await db.activity.where('projectId').equals(p.id).count()).toBe(0);
    const kept = await db.failures.get(f.id);
    expect(kept?.originProjectId).toBeNull();
    // Link to the deleted block is gone, link to the other project survives.
    const ls = await linksOf({ type: 'failure', id: f.id }, db);
    expect(ls.map((l) => l.other.id)).toEqual([other.id]);
    expect(await checkIntegrity(db)).toEqual([]);
  });
});

describe('links', () => {
  it('deduplicates in either direction and refuses self-links', async () => {
    const { p, r1 } = await scaffold();
    const a = await link({ type: 'project', id: p.id }, { type: 'revision', id: r1.id }, 'relates-to', '', db);
    const b = await link({ type: 'revision', id: r1.id }, { type: 'project', id: p.id }, 'relates-to', '', db);
    expect(b.id).toBe(a.id);
    await expect(link({ type: 'project', id: p.id }, { type: 'project', id: p.id }, 'relates-to', '', db)).rejects.toThrow();
  });
});

describe('workflow helpers', () => {
  it('promotes an issue to a failure case exactly once', async () => {
    const { p, b, r1 } = await scaffold();
    const issue = await create(
      'issue',
      { projectId: p.id, blockId: b.id, revisionId: r1.id, title: 'PM low', description: 'rings', severity: 'major', status: 'open', resolution: '' },
      db,
    );
    const f1 = await promoteIssueToFailure(issue.id, db);
    const f2 = await promoteIssueToFailure(issue.id, db);
    expect(f2.id).toBe(f1.id);
    expect(f1).toMatchObject({ title: 'PM low', symptoms: 'rings', originProjectId: p.id });
    expect(await db.failures.count()).toBe(1);
  });
  it('raises an issue from a finding, scoped to the single reviewed revision', async () => {
    const { p, b, r1 } = await scaffold();
    const rv = await create(
      'review',
      { projectId: p.id, title: 'PDR', date: '', revisionIds: [r1.id], participants: '', scope: '', status: 'in-progress', outcome: '' },
      db,
    );
    const fd = await create(
      'finding',
      { reviewId: rv.id, projectId: p.id, kind: 'concern', severity: 'major', text: 'Rz spread\nmore', response: '', status: 'open', owner: '', due: '' },
      db,
    );
    const i = await raiseIssueFromFinding(fd.id, db);
    expect(i).toMatchObject({ title: 'Rz spread', revisionId: r1.id, blockId: b.id, severity: 'major' });
    expect((await raiseIssueFromFinding(fd.id, db)).id).toBe(i.id);
  });
});

describe('activity', () => {
  it('logs creation, status changes, and coalesces edits', async () => {
    const p = await createProject({ name: 'X' }, db);
    await update('project', p.id, { summary: 'a' }, db);
    await update('project', p.id, { summary: 'ab' }, db);
    await update('project', p.id, { phase: 'design' }, db);
    const acts = await db.activity.where('projectId').equals(p.id).sortBy('at');
    expect(acts.map((a) => a.action)).toEqual(['created', 'updated', 'status']);
    expect(acts[2]!.summary).toMatch(/design/);
  });
});

describe('metrics', () => {
  it('custom metrics get unique keys and cannot be removed while used', async () => {
    const a = await createMetric({ name: 'Kick-back', unit: 'V', si: true, direction: 'min', description: '' }, db);
    const b = await createMetric({ name: 'Kick back', unit: 'V', si: true, direction: 'min', description: '' }, db);
    expect(a.key).toBe('kick_back');
    expect(b.key).toBe('kick_back_2');
    const { p, r1 } = await scaffold();
    await upsertResult({ projectId: p.id, revisionId: r1.id, metricKey: a.key, value: 1e-3, condition: '', source: 'simulation', note: '' }, db);
    await expect(removeMetric(a.key, db)).rejects.toThrow(/used/);
    await removeMetric(b.key, db);
    expect(await db.metrics.get(b.key)).toBeUndefined();
  });
});

describe('demo data + backup', () => {
  it('seeds a consistent workspace', async () => {
    await seedDemo(db);
    expect(await db.projects.count()).toBe(2);
    expect(await db.revisions.count()).toBeGreaterThanOrEqual(5);
    expect(await checkIntegrity(db)).toEqual([]);
  });
  it('round-trips through a JSON backup, including attachment bytes', async () => {
    await seedDemo(db);
    const p = (await db.projects.toArray())[0]!;
    await db.attachments.add({
      id: 'att1',
      ownerType: 'project',
      ownerId: p.id,
      projectId: p.id,
      name: 'bode.csv',
      mime: 'text/csv',
      size: 9,
      blob: new Blob(['f,mag\n1,2'], { type: 'text/csv' }),
      createdAt: 1,
    });
    const file = JSON.parse(JSON.stringify(await exportBackup(db)));
    const target = new ZincDB(`restore-${seq}`);
    await target.open();
    const report = await restoreBackup(file, target);
    expect(report.integrityProblems).toEqual([]);
    for (const t of ['projects', 'revisions', 'results', 'links', 'failures', 'findings', 'activity'] as const) {
      expect(await target[t].count()).toBe(await db[t].count());
    }
    const att = await target.attachments.get('att1');
    expect(att?.blob.type).toBe('text/csv');
    expect(await att!.blob.text()).toBe('f,mag\n1,2');
  });
  it('rejects malformed backups without touching data', async () => {
    await seedDemo(db);
    const before = await db.projects.count();
    expect(() => validateBackup({})).toThrow(/format/);
    expect(() => validateBackup({ format: 'zincwork-backup', version: 99, tables: {} })).toThrow(/newer/);
    expect(() => validateBackup({ format: 'zincwork-backup', version: 1, tables: { evil: [] } })).toThrow(/Unknown table/);
    await expect(
      restoreBackup({ format: 'zincwork-backup', version: 1, tables: { projects: [{ id: 'a', name: 'A', tags: [] }, { id: 'a', name: 'B', tags: [] }] } }, db),
    ).rejects.toThrow(/Duplicate/);
    expect(await db.projects.count()).toBe(before);
  });
});
