/**
 * M3 at the data layer: the nominal-corner setting survives updates, backups and
 * restores of older backups; corner-scoped specs evaluate correctly on stored data.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { ZincDB } from './db';
import { create, createProject, createRevision, ensureBuiltinMetrics, update, upsertResult } from './repo';
import { exportBackup, restoreBackup } from './backup';
import { evaluateSpec, nominalValue } from '../domain/compliance';
import { resolveNominal } from '../domain/corners';

let db: ZincDB;
let seq = 0;
beforeEach(async () => {
  db = new ZincDB(`m3-${++seq}-${Date.now()}`);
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

describe('nominal corner setting', () => {
  it('projects created before M3 have no setting and resolve safely', async () => {
    const { p, put, r1 } = await scaffold();
    await put('gbw', 20e6, 'TT 27°C 3.3V');
    await put('gbw', 12e6, 'TT 125°C 3.3V');
    const proj = (await db.projects.get(p.id))!;
    expect(proj.nominalCondition).toBeUndefined();
    const all = await db.results.toArray();
    const nom = resolveNominal(proj.nominalCondition, all.map((r) => r.condition));
    expect(nom.source).toBe('none');
    expect(nominalValue(all.filter((r) => r.revisionId === r1.id), 'gbw', nom.condition)).toBeNull();
  });

  it('is stored on the project and drives nominal selection', async () => {
    const { p, put } = await scaffold();
    await put('gbw', 20e6, 'TT 27°C 3.3V');
    await put('gbw', 12e6, 'TT 125°C 3.3V');
    await update('project', p.id, { nominalCondition: 'TT 27°C 3.3V' }, db);
    const proj = (await db.projects.get(p.id))!;
    const all = await db.results.toArray();
    const nom = resolveNominal(proj.nominalCondition, all.map((r) => r.condition));
    expect(nom).toMatchObject({ source: 'configured', condition: 'TT 27°C 3.3V' });
    expect(nominalValue(all, 'gbw', nom.condition)?.value).toBe(20e6);
  });

  it('round-trips through a backup, and a version-2 backup without it restores unchanged', async () => {
    const { p } = await scaffold();
    await update('project', p.id, { nominalCondition: 'TT 27°C' }, db);
    const file = await exportBackup(db);
    expect(file.tables.projects![0]).toMatchObject({ nominalCondition: 'TT 27°C' });

    const target = new ZincDB(`m3-restore-${Date.now()}`);
    await target.open();
    const rep = await restoreBackup(file, target);
    expect(rep.integrityProblems).toEqual([]);
    expect((await target.projects.get(p.id))!.nominalCondition).toBe('TT 27°C');

    // An M2 (version 2) file has no nominalCondition field.
    const old = JSON.parse(JSON.stringify(file));
    old.version = 2;
    delete old.tables.projects[0].nominalCondition;
    const t2 = new ZincDB(`m3-restore2-${Date.now()}`);
    await t2.open();
    expect((await restoreBackup(old, t2)).integrityProblems).toEqual([]);
    expect((await t2.projects.get(p.id))!.nominalCondition).toBeUndefined();
  });
});

describe('corner-scoped specs on stored data', () => {
  it('a 3V spec ignores 3.3 V results; a 27°C spec ignores 127 °C results', async () => {
    const { p, b, put } = await scaffold();
    await put('phase_margin', 52, 'TT 27°C 3.3V');
    await put('phase_margin', 63, 'TT 27°C 3V');
    await put('phase_margin', 40, 'SS 127°C 3V');
    const s3v = await create('spec', { projectId: p.id, blockId: b.id, metricKey: 'phase_margin', kind: 'min', min: 60, max: null, condition: '3V', priority: 'must', note: '' }, db);
    const s27 = await create('spec', { projectId: p.id, blockId: b.id, metricKey: 'phase_margin', kind: 'min', min: 50, max: null, condition: '27°C', priority: 'must', note: '' }, db);
    const rs = await db.results.toArray();
    // 3V: TT 27°C 3V (63) and SS 127°C 3V (40) → fails at SS 127°C; the 3.3 V result is not checked.
    expect(evaluateSpec(s3v, rs)).toMatchObject({ checked: 2, status: 'fail', worstCondition: 'SS 127°C 3V' });
    // 27°C: both 27 °C results (52, 63) → passes with 4 % margin; the 127 °C result is not checked.
    expect(evaluateSpec(s27, rs)).toMatchObject({ checked: 2, status: 'marginal', worst: 52 });
  });
});
