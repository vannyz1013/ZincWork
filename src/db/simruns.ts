/**
 * Simulation runs: atomic import, removal (undo) and mapping presets.
 *
 * An import is one IndexedDB transaction. Every row is validated inside it, after
 * the run record and earlier rows were written, so a bad row aborts the
 * transaction and nothing at all is kept. Replaced results are snapshotted onto the
 * run, so removing the run restores them.
 */
import { getDB, type ZincDB } from './db';
import { log, newId, now } from './repo';
import { fingerprint, runCorners, type CommitRow, type ImportPlan } from '../domain/sim/plan';
import type { ID, MappingPreset, MappingPresetRule, Result, RunCorner, SimRun, SimRunContext, SimRunSource, SimulatorKind } from '../domain/types';

/** Original text is stored with the run; keep it to a sane size. */
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

export class ImportError extends Error {}

/** Trim context fields and drop empty ones. */
export function cleanContext(c: SimRunContext): SimRunContext {
  const out: SimRunContext = {};
  for (const k of ['testbench', 'load', 'models', 'other'] as const) {
    const v = c[k]?.trim();
    if (v) out[k] = v;
  }
  return out;
}

export interface ImportRunInput {
  projectId: ID;
  blockId: ID;
  revisionId: ID;
  name: string;
  simulator: SimulatorKind;
  format: string;
  runAt: number | null;
  sources: SimRunSource[];
  fingerprint: string;
  presetId: ID | null;
  note?: string;
  /** Testbench context (all optional). */
  context?: SimRunContext;
  corners: RunCorner[];
  rows: CommitRow[];
  /** Existing results (same revision) this import replaces. */
  replaceIds: ID[];
  /** Rows the preview excluded (errors, ignored, dropped), for the record. */
  skipped: number;
}

/** Build the import request for a plan the user has reviewed. */
export function runInputFromPlan(
  plan: ImportPlan,
  ctx: Omit<ImportRunInput, 'rows' | 'replaceIds' | 'corners' | 'skipped' | 'fingerprint' | 'sources'> & { sources: Array<{ name: string; text: string }> },
): ImportRunInput {
  return {
    ...ctx,
    sources: ctx.sources.map((s) => ({ name: s.name, size: s.text.length, text: s.text })),
    fingerprint: fingerprint(ctx.sources.map((s) => s.text)),
    rows: plan.commit,
    replaceIds: plan.replaceIds,
    skipped: plan.rows.length - plan.commit.length,
    corners: runCorners(plan).map((c) => ({
      condition: c.condition,
      sourceLabel: c.sourceLabel,
      process: c.fields.process ?? null,
      tempC: c.fields.tempC ?? null,
      supplyV: c.fields.supplyV ?? null,
      custom: c.fields.custom,
      runId: c.runId,
      results: c.results,
    })),
  };
}

export async function importSimRun(input: ImportRunInput, db: ZincDB = getDB()): Promise<SimRun> {
  if (!input.name.trim()) throw new ImportError('A run needs a name');
  if (input.rows.length === 0) throw new ImportError('Nothing to import');
  const bytes = input.sources.reduce((a, s) => a + s.text.length, 0);
  if (bytes > MAX_IMPORT_BYTES) throw new ImportError(`Source text is ${(bytes / 1048576).toFixed(1)} MB; imports are limited to 5 MB`);

  return db.transaction('rw', [db.revisions, db.blocks, db.results, db.simRuns, db.metrics, db.mappingPresets, db.activity], async () => {
    const rev = await db.revisions.get(input.revisionId);
    if (!rev) throw new ImportError('The target revision no longer exists');
    if (rev.projectId !== input.projectId || rev.blockId !== input.blockId) throw new ImportError('The revision does not belong to the chosen project and block');
    const block = await db.blocks.get(input.blockId);
    if (!block || block.projectId !== input.projectId) throw new ImportError('The block does not belong to the chosen project');
    if (input.presetId && !(await db.mappingPresets.get(input.presetId))) throw new ImportError('The mapping preset no longer exists');
    const metricKeys = new Set((await db.metrics.toCollection().primaryKeys()) as string[]);

    const replaced: Result[] = [];
    for (const id of input.replaceIds) {
      const r = await db.results.get(id);
      if (!r) throw new ImportError('A result to be replaced has changed since the preview — check the import again');
      if (r.revisionId !== input.revisionId) throw new ImportError('Refusing to replace a result that belongs to another revision');
      replaced.push(r);
    }

    const t = now();
    const run: SimRun = {
      id: newId(),
      projectId: input.projectId,
      blockId: input.blockId,
      revisionId: input.revisionId,
      name: input.name.trim(),
      simulator: input.simulator,
      format: input.format,
      runAt: input.runAt,
      sources: input.sources,
      fingerprint: input.fingerprint,
      corners: input.corners,
      presetId: input.presetId,
      replaced,
      stats: { imported: input.rows.length, skipped: input.skipped, replaced: replaced.length },
      note: input.note ?? '',
      ...(input.context && Object.values(input.context).some((v) => v?.trim()) ? { context: cleanContext(input.context) } : {}),
      createdAt: t,
      updatedAt: t,
    };
    await db.simRuns.add(run);
    for (const [i, row] of input.rows.entries()) {
      if (!metricKeys.has(row.metricKey)) throw new ImportError(`Row ${i + 1} (${row.origin.ref}): unknown metric “${row.metricKey}”`);
      if (typeof row.value !== 'number' || !Number.isFinite(row.value)) throw new ImportError(`Row ${i + 1} (${row.origin.ref}): value is not a finite number`);
      if (typeof row.condition !== 'string') throw new ImportError(`Row ${i + 1} (${row.origin.ref}): condition missing`);
      await db.results.add({
        id: newId(),
        projectId: input.projectId,
        revisionId: input.revisionId,
        metricKey: row.metricKey,
        value: row.value,
        condition: row.condition,
        source: 'simulation',
        note: '',
        runId: run.id,
        origin: row.origin,
        createdAt: t,
        updatedAt: t,
      });
    }
    if (replaced.length) await db.results.bulkDelete(replaced.map((r) => r.id));
    await db.revisions.update(rev.id, { updatedAt: t });
    const corners = input.corners.length;
    await log(db, {
      projectId: input.projectId,
      entityType: 'revision',
      entityId: rev.id,
      action: 'import',
      summary: `Imported run “${run.name}” into ${rev.label}: ${input.rows.length} result${input.rows.length === 1 ? '' : 's'} across ${corners} corner${corners === 1 ? '' : 's'}${replaced.length ? `, ${replaced.length} replaced` : ''}`,
    });
    return run;
  });
}

export interface RemoveRunReport {
  removed: number;
  restored: number;
}

/** Remove a run and every result it created; restore what it replaced. */
export async function removeSimRun(id: ID, db: ZincDB = getDB()): Promise<RemoveRunReport> {
  return db.transaction('rw', [db.simRuns, db.results, db.revisions, db.activity], async () => {
    const run = await db.simRuns.get(id);
    if (!run) return { removed: 0, restored: 0 };
    const removed = await db.results.where('runId').equals(id).delete();
    let restored = 0;
    const rev = await db.revisions.get(run.revisionId);
    if (rev) {
      for (const r of run.replaced) {
        if (await db.results.get(r.id)) continue;
        // A replaced result may itself have come from a run that is gone by now.
        const runId = r.runId && r.runId !== id && (await db.simRuns.get(r.runId)) ? r.runId : null;
        await db.results.add({ ...r, runId });
        restored++;
      }
      await db.revisions.update(rev.id, { updatedAt: now() });
    }
    await db.simRuns.delete(id);
    await log(db, {
      projectId: run.projectId,
      entityType: 'revision',
      entityId: run.revisionId,
      action: 'import',
      summary: `Removed imported run “${run.name}”${rev ? ` from ${rev.label}` : ''}: ${removed} result${removed === 1 ? '' : 's'} removed${restored ? `, ${restored} restored` : ''}`,
    });
    return { removed, restored };
  });
}

export async function updateSimRun(id: ID, patch: Partial<Pick<SimRun, 'name' | 'note' | 'runAt' | 'context'>>, db: ZincDB = getDB()): Promise<void> {
  if (patch.name !== undefined && !patch.name.trim()) throw new Error('A run needs a name');
  const p = patch.context ? { ...patch, context: cleanContext(patch.context) } : patch;
  await db.simRuns.update(id, { ...p, updatedAt: now() });
}

/** Runs that imported exactly this content before. */
export async function runsWithFingerprint(fp: string, db: ZincDB = getDB()): Promise<SimRun[]> {
  return db.simRuns.where('fingerprint').equals(fp).toArray();
}

// ── Mapping presets ──────────────────────────────────────────────────────

function cleanRules(rules: MappingPresetRule[]): MappingPresetRule[] {
  const seen = new Set<string>();
  const out: MappingPresetRule[] = [];
  for (const r of rules) {
    const source = r.source.trim();
    if (!source || seen.has(source.toLowerCase())) continue;
    seen.add(source.toLowerCase());
    const rule: MappingPresetRule = { source, metricKey: r.metricKey };
    if (r.unit?.trim()) rule.unit = r.unit.trim();
    if (r.take && r.take !== 'value') rule.take = r.take;
    if (r.abs) rule.abs = true;
    out.push(rule);
  }
  return out;
}

export async function createPreset(data: { name: string; simulator: SimulatorKind | ''; rules: MappingPresetRule[]; note?: string }, db: ZincDB = getDB()): Promise<MappingPreset> {
  if (!data.name.trim()) throw new Error('A preset needs a name');
  const t = now();
  const p: MappingPreset = { id: newId(), name: data.name.trim(), simulator: data.simulator, rules: cleanRules(data.rules), note: data.note ?? '', createdAt: t, updatedAt: t };
  await db.mappingPresets.add(p);
  return p;
}

export async function updatePreset(id: ID, patch: Partial<Pick<MappingPreset, 'name' | 'simulator' | 'rules' | 'note'>>, db: ZincDB = getDB()): Promise<void> {
  if (patch.name !== undefined && !patch.name.trim()) throw new Error('A preset needs a name');
  const p = { ...patch, ...(patch.rules ? { rules: cleanRules(patch.rules) } : {}), updatedAt: now() };
  await db.mappingPresets.update(id, p);
}

/** Runs keep their results; they only forget which preset was used. */
export async function removePreset(id: ID, db: ZincDB = getDB()): Promise<void> {
  await db.transaction('rw', [db.mappingPresets, db.simRuns], async () => {
    await db.simRuns.filter((r) => r.presetId === id).modify({ presetId: null });
    await db.mappingPresets.delete(id);
  });
}

/** Merge new rules into a preset: rules for the same source are replaced. */
export function mergeRules(base: MappingPresetRule[], add: MappingPresetRule[]): MappingPresetRule[] {
  const keys = new Set(add.map((r) => r.source.trim().toLowerCase()));
  return cleanRules([...add, ...base.filter((r) => !keys.has(r.source.trim().toLowerCase()))]);
}
