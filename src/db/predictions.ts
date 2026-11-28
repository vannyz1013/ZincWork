/**
 * Predictions repository. A prediction is created only by an explicit user
 * confirmation, as a snapshot of one calculation-sheet line; it is never derived
 * automatically and never rewritten when the sheet or the simulation changes.
 */
import { getDB, type ZincDB } from './db';
import { log, newId, now } from './repo';
import type { ID, Prediction } from '../domain/types';

export class PredictionError extends Error {}

export type NewPrediction = Omit<Prediction, 'id' | 'createdAt' | 'updatedAt' | 'blockId' | 'projectId' | 'explanation'> & { explanation?: string };

export async function createPrediction(input: NewPrediction, db: ZincDB = getDB()): Promise<Prediction> {
  if (!Number.isFinite(input.value)) throw new PredictionError('The predicted value is not a finite number');
  if (!Number.isFinite(input.sheetValue)) throw new PredictionError('The sheet value is not a finite number');
  if (!input.line.trim()) throw new PredictionError('A prediction needs the sheet variable it comes from');
  return db.transaction('rw', [db.predictions, db.revisions, db.metrics, db.notes, db.activity], async () => {
    const rev = await db.revisions.get(input.revisionId);
    if (!rev) throw new PredictionError('The revision no longer exists');
    if (!(await db.metrics.get(input.metricKey))) throw new PredictionError(`Unknown metric “${input.metricKey}”`);
    if (input.noteId) {
      const n = await db.notes.get(input.noteId);
      if (!n) throw new PredictionError('The calculation sheet no longer exists');
      if (n.projectId !== rev.projectId) throw new PredictionError('The sheet belongs to another project');
    }
    const t = now();
    const p: Prediction = {
      ...input,
      explanation: input.explanation ?? '',
      condition: input.condition.trim(),
      projectId: rev.projectId,
      blockId: rev.blockId,
      id: newId(),
      createdAt: t,
      updatedAt: t,
    };
    await db.predictions.add(p);
    await log(db, { projectId: rev.projectId, entityType: 'revision', entityId: rev.id, action: 'created', summary: `Prediction recorded for ${rev.label}: ${input.metricKey} from “${input.line}”` });
    return p;
  });
}

/** Only the learning note and the comparison corner can change; the predicted value is fixed. */
export async function updatePrediction(id: ID, patch: Partial<Pick<Prediction, 'explanation' | 'condition'>>, db: ZincDB = getDB()): Promise<void> {
  const clean: Partial<Prediction> = {};
  if (patch.explanation !== undefined) clean.explanation = patch.explanation;
  if (patch.condition !== undefined) clean.condition = patch.condition.trim();
  await db.predictions.update(id, { ...clean, updatedAt: now() });
}

export async function removePrediction(id: ID, db: ZincDB = getDB()): Promise<void> {
  await db.predictions.delete(id);
}
