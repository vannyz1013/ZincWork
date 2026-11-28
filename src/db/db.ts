import Dexie, { type EntityTable, type Table } from 'dexie';
import type {
  Activity,
  Attachment,
  Block,
  Decision,
  FailureCase,
  Finding,
  Issue,
  Link,
  MappingPreset,
  MetricDef,
  Milestone,
  Note,
  Prediction,
  Project,
  Result,
  Review,
  Revision,
  SimRun,
  Spec,
} from '../domain/types';

export class ZincDB extends Dexie {
  projects!: EntityTable<Project, 'id'>;
  milestones!: EntityTable<Milestone, 'id'>;
  blocks!: EntityTable<Block, 'id'>;
  revisions!: EntityTable<Revision, 'id'>;
  results!: EntityTable<Result, 'id'>;
  metrics!: Table<MetricDef, string>;
  specs!: EntityTable<Spec, 'id'>;
  notes!: EntityTable<Note, 'id'>;
  issues!: EntityTable<Issue, 'id'>;
  failures!: EntityTable<FailureCase, 'id'>;
  decisions!: EntityTable<Decision, 'id'>;
  reviews!: EntityTable<Review, 'id'>;
  findings!: EntityTable<Finding, 'id'>;
  links!: EntityTable<Link, 'id'>;
  attachments!: EntityTable<Attachment, 'id'>;
  activity!: EntityTable<Activity, 'id'>;
  simRuns!: EntityTable<SimRun, 'id'>;
  mappingPresets!: EntityTable<MappingPreset, 'id'>;
  predictions!: EntityTable<Prediction, 'id'>;

  constructor(name = 'zincwork') {
    super(name);
    this.version(1).stores({
      projects: 'id, status, updatedAt',
      milestones: 'id, projectId',
      blocks: 'id, projectId',
      revisions: 'id, projectId, blockId, parentId',
      results: 'id, projectId, revisionId, metricKey',
      metrics: 'key, order',
      specs: 'id, projectId, blockId, metricKey',
      notes: 'id, projectId, blockId, revisionId, kind',
      issues: 'id, projectId, blockId, revisionId, status',
      failures: 'id, category, originProjectId, *tags, updatedAt',
      decisions: 'id, projectId, blockId, status',
      reviews: 'id, projectId, status, *revisionIds',
      findings: 'id, reviewId, projectId, status',
      links: 'id, [fromType+fromId], [toType+toId]',
      attachments: 'id, [ownerType+ownerId], projectId',
      activity: 'id, projectId, at, [entityType+entityId]',
    });
    // M2: simulation runs and mapping presets. Existing results need no change:
    // `runId` is optional and absent means "entered by hand".
    this.version(2).stores({
      results: 'id, projectId, revisionId, metricKey, runId',
      simRuns: 'id, projectId, blockId, revisionId, fingerprint, createdAt',
      mappingPresets: 'id, name',
    });
    // M3: hand-calculation predictions. New table only; existing data is untouched.
    // (Project.nominalCondition and SimRun.context are optional, unindexed fields.)
    this.version(3).stores({
      predictions: 'id, projectId, revisionId, noteId, metricKey',
    });
  }
}

/** Every table that a backup must contain, in restore order. */
export const TABLE_NAMES = [
  'metrics',
  'projects',
  'milestones',
  'blocks',
  'revisions',
  'simRuns',
  'results',
  'specs',
  'notes',
  'predictions',
  'issues',
  'failures',
  'decisions',
  'reviews',
  'findings',
  'links',
  'attachments',
  'activity',
  'mappingPresets',
] as const;
export type TableName = (typeof TABLE_NAMES)[number];

let instance: ZincDB | null = null;

export function getDB(): ZincDB {
  if (!instance) instance = new ZincDB();
  return instance;
}

/** Test hook: swap in a fresh, isolated database. */
export function setDB(db: ZincDB): void {
  instance = db;
}
