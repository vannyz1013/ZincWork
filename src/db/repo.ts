/**
 * Repository: the only module that writes to the database.
 *
 * Responsibilities
 *  - id + timestamp assignment
 *  - activity history (project timeline)
 *  - cascade / detach rules on delete, so the graph never holds dangling refs
 *  - generic cross-module links
 */
import { getDB, type ZincDB } from './db';
import { BUILTIN_METRICS, slugMetricKey } from '../domain/metrics';
import { createsCycle, nextRevisionLabel } from '../domain/diff';
import type {
  Activity,
  Attachment,
  Block,
  Decision,
  EntityRef,
  EntityType,
  FailureCase,
  Finding,
  ID,
  Issue,
  Link,
  LinkRelation,
  MetricDef,
  Milestone,
  Note,
  Project,
  Result,
  Review,
  Revision,
  Spec,
} from '../domain/types';

export interface EntityMap {
  project: Project;
  block: Block;
  revision: Revision;
  spec: Spec;
  issue: Issue;
  failure: FailureCase;
  decision: Decision;
  review: Review;
  finding: Finding;
  note: Note;
  milestone: Milestone;
}

const TABLE_OF = {
  project: 'projects',
  block: 'blocks',
  revision: 'revisions',
  spec: 'specs',
  issue: 'issues',
  failure: 'failures',
  decision: 'decisions',
  review: 'reviews',
  finding: 'findings',
  note: 'notes',
  milestone: 'milestones',
} as const satisfies Record<EntityType, string>;

export const ENTITY_LABEL: Record<EntityType, string> = {
  project: 'Project',
  block: 'Block',
  revision: 'Revision',
  spec: 'Spec',
  issue: 'Issue',
  failure: 'Failure case',
  decision: 'Decision',
  review: 'Review',
  finding: 'Finding',
  note: 'Note',
  milestone: 'Milestone',
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function table(db: ZincDB, type: EntityType): import('dexie').Table<any, string> {
  return db[TABLE_OF[type]];
}

export function newId(): ID {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

let clock = 0;
/** Monotonic ms timestamp, so two writes in the same ms still order correctly. */
export function now(): number {
  const t = Date.now();
  clock = t > clock ? t : clock + 1;
  return clock;
}

export function titleOf(type: EntityType, e: object): string {
  const r = e as Record<string, unknown>;
  if (type === 'revision') return `${r.label}${r.title ? ` · ${r.title}` : ''}`;
  if (type === 'spec') return String(r.metricKey);
  if (type === 'finding') return String(r.text).slice(0, 80);
  return String(r.title ?? r.name ?? '(untitled)');
}

function projectIdOf(type: EntityType, e: object): ID | null {
  if (type === 'project') return (e as Project).id;
  if (type === 'failure') return null;
  return ((e as { projectId?: ID }).projectId ?? null) as ID | null;
}

/** Append to the project history (call inside a transaction that includes `activity`). */
export async function log(db: ZincDB, a: Omit<Activity, 'id' | 'at'>): Promise<void> {
  const at = now();
  if (a.action === 'updated') {
    // Coalesce bursts of edits to one entity into a single history entry.
    // Ties on the compound index are ordered by (random) primary key, so sort by time explicitly.
    const last = (await db.activity.where('[entityType+entityId]').equals([a.entityType, a.entityId]).sortBy('at')).at(-1);
    if (last && last.action === 'updated' && at - last.at < 10 * 60_000) {
      await db.activity.update(last.id, { at, summary: a.summary });
      return;
    }
  }
  await db.activity.add({ ...a, id: newId(), at });
}

// ── Generic CRUD ─────────────────────────────────────────────────────────

type CreateInput<T extends EntityType> = Omit<EntityMap[T], 'id' | 'createdAt' | 'updatedAt'> & { id?: ID };

export async function create<T extends EntityType>(type: T, data: CreateInput<T>, db = getDB()): Promise<EntityMap[T]> {
  const t = now();
  const entity = { ...data, id: data.id ?? newId(), createdAt: t, updatedAt: t } as unknown as EntityMap[T];
  await db.transaction('rw', [table(db, type), db.activity], async () => {
    await table(db, type).add(entity);
    await log(db, {
      projectId: projectIdOf(type, entity),
      entityType: type,
      entityId: entity.id,
      action: 'created',
      summary: `${ENTITY_LABEL[type]} “${titleOf(type, entity)}” created`,
    });
  });
  return entity;
}

const STATUS_FIELDS = new Set(['status', 'phase', 'done', 'assumption']);

export async function update<T extends EntityType>(
  type: T,
  id: ID,
  patch: Partial<Omit<EntityMap[T], 'id' | 'createdAt'>>,
  db = getDB(),
): Promise<void> {
  await db.transaction('rw', [table(db, type), db.activity], async () => {
    const before = (await table(db, type).get(id)) as EntityMap[T] | undefined;
    if (!before) throw new Error(`${ENTITY_LABEL[type]} ${id} not found`);
    const after = { ...before, ...patch, updatedAt: now() };
    await table(db, type).put(after);
    const statusKey = Object.keys(patch).find(
      (k) => STATUS_FIELDS.has(k) && (before as unknown as Record<string, unknown>)[k] !== (patch as Record<string, unknown>)[k],
    );
    await log(db, {
      projectId: projectIdOf(type, after),
      entityType: type,
      entityId: id,
      action: statusKey ? 'status' : 'updated',
      summary: statusKey
        ? `${ENTITY_LABEL[type]} “${titleOf(type, after)}” → ${String((after as Record<string, unknown>)[statusKey]).replace(/^true$/, 'done').replace(/^false$/, 'reopened')}`
        : `${ENTITY_LABEL[type]} “${titleOf(type, after)}” edited`,
    });
  });
}

export async function get<T extends EntityType>(type: T, id: ID, db = getDB()): Promise<EntityMap[T] | undefined> {
  return (await table(db, type).get(id)) as EntityMap[T] | undefined;
}

// ── Delete with cascade / detach ─────────────────────────────────────────

/**
 * Delete an entity. Owned children are deleted; non-owned references are
 * detached (set to null) so knowledge such as issues and failure cases is not
 * lost when a revision or block goes away.
 */
export async function remove(type: EntityType, id: ID, db = getDB()): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    const entity = await table(db, type).get(id);
    if (!entity) return;
    const doomed: EntityRef[] = [];
    await collectAndDelete(db, type, id, doomed);
    // links + attachments touching anything deleted
    for (const ref of doomed) {
      await db.links.where('[fromType+fromId]').equals([ref.type, ref.id]).delete();
      await db.links.where('[toType+toId]').equals([ref.type, ref.id]).delete();
      await db.attachments.where('[ownerType+ownerId]').equals([ref.type, ref.id]).delete();
    }
    if (type === 'project') {
      await db.activity.where('projectId').equals(id).delete();
    } else {
      await log(db, {
        projectId: projectIdOf(type, entity),
        entityType: type,
        entityId: id,
        action: 'deleted',
        summary: `${ENTITY_LABEL[type]} “${titleOf(type, entity)}” deleted`,
      });
    }
  });
}

async function collectAndDelete(db: ZincDB, type: EntityType, id: ID, doomed: EntityRef[]): Promise<void> {
  doomed.push({ type, id });
  switch (type) {
    case 'project': {
      for (const b of await db.blocks.where('projectId').equals(id).toArray()) await collectAndDelete(db, 'block', b.id, doomed);
      for (const t of ['spec', 'note', 'issue', 'decision', 'review', 'milestone', 'revision'] as const) {
        const rows = await table(db, t).where('projectId').equals(id).toArray();
        for (const r of rows) if (!doomed.some((d) => d.type === t && d.id === r.id)) await collectAndDelete(db, t, r.id, doomed);
      }
      await db.results.where('projectId').equals(id).delete();
      await db.simRuns.where('projectId').equals(id).delete();
      await db.predictions.where('projectId').equals(id).delete();
      await db.attachments.where('projectId').equals(id).delete();
      // Failure knowledge outlives the project it came from.
      await db.failures.where('originProjectId').equals(id).modify({ originProjectId: null });
      break;
    }
    case 'block': {
      for (const r of await db.revisions.where('blockId').equals(id).toArray()) await collectAndDelete(db, 'revision', r.id, doomed);
      for (const s of await db.specs.where('blockId').equals(id).toArray()) doomed.push({ type: 'spec', id: s.id });
      await db.specs.where('blockId').equals(id).delete();
      await db.notes.where('blockId').equals(id).modify({ blockId: null });
      await db.issues.where('blockId').equals(id).modify({ blockId: null });
      await db.decisions.where('blockId').equals(id).modify({ blockId: null });
      break;
    }
    case 'revision': {
      const rev = await db.revisions.get(id);
      await db.results.where('revisionId').equals(id).delete();
      await db.simRuns.where('revisionId').equals(id).delete();
      await db.predictions.where('revisionId').equals(id).delete();
      // Re-parent children onto the deleted revision's parent to keep lineage.
      await db.revisions.where('parentId').equals(id).modify({ parentId: rev?.parentId ?? null });
      await db.notes.where('revisionId').equals(id).modify({ revisionId: null });
      await db.issues.where('revisionId').equals(id).modify({ revisionId: null });
      await db.reviews
        .where('revisionIds')
        .equals(id)
        .modify((r: Review) => {
          r.revisionIds = r.revisionIds.filter((x) => x !== id);
        });
      break;
    }
    case 'review': {
      for (const f of await db.findings.where('reviewId').equals(id).toArray()) doomed.push({ type: 'finding', id: f.id });
      await db.findings.where('reviewId').equals(id).delete();
      break;
    }
    case 'decision': {
      await db.decisions.filter((d) => d.supersededById === id).modify({ supersededById: null });
      break;
    }
    case 'note': {
      // A prediction is a snapshot: it outlives the sheet it was computed on.
      await db.predictions.where('noteId').equals(id).modify({ noteId: null });
      break;
    }
    default:
      break;
  }
  await table(db, type).delete(id);
}

// ── Specialised creators ─────────────────────────────────────────────────

export async function createProject(
  data: Partial<Omit<Project, 'id' | 'createdAt' | 'updatedAt'>> & { name: string },
  db = getDB(),
): Promise<Project> {
  return create(
    'project',
    {
      code: data.code ?? data.name.replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase(),
      summary: '',
      technology: '',
      phase: 'concept',
      status: 'active',
      tags: [],
      ...data,
    },
    db,
  );
}

export async function createRevision(
  data: Partial<Omit<Revision, 'id' | 'createdAt' | 'updatedAt'>> & { blockId: ID; projectId: ID },
  db = getDB(),
): Promise<Revision> {
  const siblings = await db.revisions.where('blockId').equals(data.blockId).toArray();
  const block = await db.blocks.get(data.blockId);
  if (!block || block.projectId !== data.projectId) throw new Error('Block not found in this project');
  const parent = data.parentId ? await db.revisions.get(data.parentId) : undefined;
  if (data.parentId && (!parent || parent.blockId !== data.blockId)) throw new Error('A parent revision must belong to the same block');
  let params = data.params;
  if (!params && parent) params = parent.params.map((p) => ({ ...p }));
  return create(
    'revision',
    {
      label: data.label ?? nextRevisionLabel(siblings),
      title: '',
      parentId: null,
      status: 'draft',
      change: '',
      rationale: '',
      ...data,
      params: params ?? [],
    },
    db,
  );
}

/** Change a revision's parent, refusing cycles. */
export async function setRevisionParent(revId: ID, parentId: ID | null, db = getDB()): Promise<void> {
  const rev = await db.revisions.get(revId);
  if (!rev) throw new Error('Revision not found');
  const all = await db.revisions.where('blockId').equals(rev.blockId).toArray();
  if (parentId && !all.some((r) => r.id === parentId)) throw new Error('A parent revision must belong to the same block');
  if (createsCycle(revId, parentId, all)) throw new Error('That parent would create a cycle in the revision lineage');
  await update('revision', revId, { parentId }, db);
}

// ── Results (high volume, not individually logged) ───────────────────────

export async function upsertResult(
  data: Omit<Result, 'id' | 'createdAt' | 'updatedAt'> & { id?: ID },
  db = getDB(),
): Promise<Result> {
  const t = now();
  const existing = data.id ? await db.results.get(data.id) : undefined;
  const r: Result = { ...data, id: data.id ?? newId(), createdAt: existing?.createdAt ?? t, updatedAt: t };
  await db.results.put(r);
  await db.revisions.update(r.revisionId, { updatedAt: t });
  return r;
}

export async function removeResult(id: ID, db = getDB()): Promise<void> {
  await db.results.delete(id);
}

// ── Metrics library ──────────────────────────────────────────────────────

export async function ensureBuiltinMetrics(db = getDB()): Promise<void> {
  const have = new Set(await db.metrics.toCollection().primaryKeys());
  const missing = BUILTIN_METRICS.filter((m) => !have.has(m.key));
  if (missing.length) await db.metrics.bulkAdd(missing);
}

export async function createMetric(
  data: Omit<MetricDef, 'key' | 'builtin' | 'order'> & { key?: string },
  db = getDB(),
): Promise<MetricDef> {
  const all = await db.metrics.toArray();
  let key = data.key || slugMetricKey(data.name);
  const base = key;
  for (let i = 2; all.some((m) => m.key === key); i++) key = `${base}_${i}`;
  const m: MetricDef = { ...data, key, builtin: false, order: all.reduce((a, b) => Math.max(a, b.order), 0) + 1 };
  await db.metrics.add(m);
  return m;
}

export interface MetricUsage {
  results: number;
  specs: number;
  predictions: number;
  total: number;
}

/** Records whose stored numbers are expressed in this metric's unit. */
export async function metricUsage(key: string, db = getDB()): Promise<MetricUsage> {
  const [results, specs, predictions] = await Promise.all([
    db.results.where('metricKey').equals(key).count(),
    db.specs.where('metricKey').equals(key).count(),
    db.predictions.where('metricKey').equals(key).count(),
  ]);
  return { results, specs, predictions, total: results + specs + predictions };
}

export function describeUsage(u: MetricUsage): string {
  return [
    u.results ? `${u.results} result${u.results > 1 ? 's' : ''}` : '',
    u.specs ? `${u.specs} spec${u.specs > 1 ? 's' : ''}` : '',
    u.predictions ? `${u.predictions} prediction${u.predictions > 1 ? 's' : ''}` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * Update a metric's definition. Its unit cannot change while results, specs or
 * predictions use it: their numbers are stored in that unit, so a new unit would
 * silently change what every one of them means (10 V/µs would become 10 V/s).
 * Name, SI-prefix display and direction stay editable.
 */
export async function updateMetric(key: string, patch: Partial<Omit<MetricDef, 'key' | 'builtin'>>, db = getDB()) {
  await db.transaction('rw', [db.metrics, db.results, db.specs, db.predictions], async () => {
    const m = await db.metrics.get(key);
    if (!m) throw new Error(`Unknown metric “${key}”`);
    if (patch.unit !== undefined && patch.unit.trim() !== m.unit) {
      const u = await metricUsage(key, db);
      if (u.total > 0)
        throw new Error(
          `The unit of ${m.name} is locked: ${describeUsage(u)} store values in ${m.unit || 'its unit'}. Changing it would change what they mean. Create a new metric for the other unit.`,
        );
      patch = { ...patch, unit: patch.unit.trim() };
    }
    await db.metrics.update(key, patch);
  });
}

/** A metric can be removed only if no result, spec or prediction uses it. */
export async function removeMetric(key: string, db = getDB()): Promise<void> {
  const u = await metricUsage(key, db);
  if (u.total > 0) throw new Error(`Metric is used by ${describeUsage(u)}`);
  await db.metrics.delete(key);
}

// ── Links ────────────────────────────────────────────────────────────────

export async function link(
  from: EntityRef,
  to: EntityRef,
  relation: LinkRelation = 'relates-to',
  note = '',
  db = getDB(),
): Promise<Link> {
  if (from.type === to.type && from.id === to.id) throw new Error('Cannot link an item to itself');
  if (!(await table(db, from.type).get(from.id)) || !(await table(db, to.type).get(to.id))) throw new Error('Cannot link: one of the items no longer exists');
  const existing = (await linksOf(from, db)).find((l) => l.other.type === to.type && l.other.id === to.id);
  if (existing) return existing.link;
  const l: Link = { id: newId(), fromType: from.type, fromId: from.id, toType: to.type, toId: to.id, relation, note, createdAt: now() };
  await db.transaction('rw', [...new Set([db.links, db.activity, table(db, from.type), table(db, to.type)])], async () => {
    await db.links.add(l);
    for (const [a, b] of [
      [from, to],
      [to, from],
    ] as const) {
      const ent = await table(db, a.type).get(a.id);
      const other = await table(db, b.type).get(b.id);
      const pid = ent ? projectIdOf(a.type, ent) : null;
      if (pid && other)
        await log(db, {
          projectId: pid,
          entityType: a.type,
          entityId: a.id,
          action: 'linked',
          summary: `${ENTITY_LABEL[a.type]} “${titleOf(a.type, ent)}” linked to ${ENTITY_LABEL[b.type].toLowerCase()} “${titleOf(b.type, other)}”`,
        });
    }
  });
  return l;
}

export async function unlink(id: ID, db = getDB()): Promise<void> {
  await db.links.delete(id);
}

export interface ResolvedLink {
  link: Link;
  other: EntityRef;
  /** 'out' when the given entity is the link's source. */
  direction: 'out' | 'in';
}

export async function linksOf(ref: EntityRef, db = getDB()): Promise<ResolvedLink[]> {
  const out = await db.links.where('[fromType+fromId]').equals([ref.type, ref.id]).toArray();
  const inc = await db.links.where('[toType+toId]').equals([ref.type, ref.id]).toArray();
  return [
    ...out.map((link) => ({ link, other: { type: link.toType, id: link.toId }, direction: 'out' as const })),
    ...inc.map((link) => ({ link, other: { type: link.fromType, id: link.fromId }, direction: 'in' as const })),
  ];
}

// ── Workflow helpers that span modules ───────────────────────────────────

/** Promote an issue into a reusable failure case, pre-filled and linked. */
export async function promoteIssueToFailure(issueId: ID, db = getDB()): Promise<FailureCase> {
  const issue = await db.issues.get(issueId);
  if (!issue) throw new Error('Issue not found');
  const existing = (await linksOf({ type: 'issue', id: issueId }, db)).find((l) => l.other.type === 'failure');
  if (existing) {
    const f = await db.failures.get(existing.other.id);
    if (f) return f;
  }
  const rev = issue.revisionId ? await db.revisions.get(issue.revisionId) : undefined;
  const block = issue.blockId ? await db.blocks.get(issue.blockId) : undefined;
  const f = await create(
    'failure',
    {
      title: issue.title,
      category: 'Other',
      tags: [],
      originProjectId: issue.projectId,
      symptoms: issue.description,
      conditions: [block?.name, rev ? `${rev.label} ${rev.title}`.trim() : ''].filter(Boolean).join(' · '),
      expected: '',
      actual: '',
      investigation: '',
      rootCause: '',
      correctiveAction: issue.resolution,
      verification: '',
      lessons: '',
      heuristic: '',
    },
    db,
  );
  await link({ type: 'issue', id: issueId }, { type: 'failure', id: f.id }, 'caused-by', '', db);
  return f;
}

/** Turn a review finding into a tracked issue, linked back to the finding. */
export async function raiseIssueFromFinding(findingId: ID, db = getDB()): Promise<Issue> {
  const finding = await db.findings.get(findingId);
  if (!finding) throw new Error('Finding not found');
  const existing = (await linksOf({ type: 'finding', id: findingId }, db)).find((l) => l.other.type === 'issue');
  if (existing) {
    const i = await db.issues.get(existing.other.id);
    if (i) return i;
  }
  const review = await db.reviews.get(finding.reviewId);
  const revId = review?.revisionIds.length === 1 ? review.revisionIds[0]! : null;
  const rev = revId ? await db.revisions.get(revId) : undefined;
  const issue = await create(
    'issue',
    {
      projectId: finding.projectId,
      blockId: rev?.blockId ?? null,
      revisionId: revId,
      title: finding.text.split('\n')[0]!.slice(0, 120),
      description: `Raised in review “${review?.title ?? ''}”.\n\n${finding.text}`,
      severity: finding.severity,
      status: 'open',
      resolution: '',
    },
    db,
  );
  await link({ type: 'finding', id: findingId }, { type: 'issue', id: issue.id }, 'raised', '', db);
  return issue;
}

// ── Attachments ──────────────────────────────────────────────────────────

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export async function addAttachment(owner: EntityRef, file: File | Blob, name: string, db = getDB()): Promise<Attachment> {
  if (file.size > MAX_ATTACHMENT_BYTES) throw new Error('Attachments are limited to 25 MB each');
  const ent = await table(db, owner.type).get(owner.id);
  const a: Attachment = {
    id: newId(),
    ownerType: owner.type,
    ownerId: owner.id,
    projectId: ent ? projectIdOf(owner.type, ent) : null,
    name,
    mime: file.type || 'application/octet-stream',
    size: file.size,
    blob: file,
    createdAt: now(),
  };
  await db.attachments.add(a);
  return a;
}

export async function removeAttachment(id: ID, db = getDB()): Promise<void> {
  await db.attachments.delete(id);
}

// ── Integrity ────────────────────────────────────────────────────────────

/** Report every reference that points at nothing. Empty array = healthy. */
export async function checkIntegrity(db = getDB()): Promise<string[]> {
  const problems: string[] = [];
  const ids = async (t: EntityType) => new Set((await table(db, t).toCollection().primaryKeys()) as string[]);
  const sets = Object.fromEntries(
    await Promise.all((Object.keys(TABLE_OF) as EntityType[]).map(async (t) => [t, await ids(t)] as const)),
  ) as Record<EntityType, Set<string>>;
  const metrics = new Set((await db.metrics.toCollection().primaryKeys()) as string[]);
  const need = (cond: boolean, msg: string) => {
    if (!cond) problems.push(msg);
  };
  const hasP = (id: ID) => sets.project.has(id);

  const blocks = new Map((await db.blocks.toArray()).map((b) => [b.id, b]));
  const revisions = new Map((await db.revisions.toArray()).map((r) => [r.id, r]));
  for (const x of blocks.values()) need(hasP(x.projectId), `block ${x.id} → missing project`);
  for (const x of revisions.values()) {
    need(hasP(x.projectId), `revision ${x.id} → missing project`);
    const b = blocks.get(x.blockId);
    need(!!b, `revision ${x.id} → missing block`);
    need(!b || b.projectId === x.projectId, `revision ${x.id} → block belongs to another project`);
    const parent = x.parentId ? revisions.get(x.parentId) : undefined;
    need(!x.parentId || !!parent, `revision ${x.id} → missing parent`);
    need(!parent || parent.blockId === x.blockId, `revision ${x.id} → parent belongs to another block`);
  }
  const runs = new Map((await db.simRuns.toArray()).map((r) => [r.id, r]));
  for (const x of runs.values()) {
    const rev = revisions.get(x.revisionId);
    need(hasP(x.projectId), `run ${x.id} → missing project`);
    need(!!rev, `run ${x.id} → missing revision`);
    need(!rev || (rev.projectId === x.projectId && rev.blockId === x.blockId), `run ${x.id} → revision belongs to another block or project`);
  }
  for (const x of await db.results.toArray()) {
    const rev = revisions.get(x.revisionId);
    need(!!rev, `result ${x.id} → missing revision`);
    need(!rev || rev.projectId === x.projectId, `result ${x.id} → project differs from its revision`);
    need(metrics.has(x.metricKey), `result ${x.id} → unknown metric ${x.metricKey}`);
    if (x.runId) {
      const run = runs.get(x.runId);
      need(!!run, `result ${x.id} → missing run ${x.runId}`);
      need(!run || run.revisionId === x.revisionId, `result ${x.id} → run belongs to another revision`);
    }
  }
  for (const x of await db.predictions.toArray()) {
    const rev = revisions.get(x.revisionId);
    need(hasP(x.projectId), `prediction ${x.id} → missing project`);
    need(!!rev, `prediction ${x.id} → missing revision`);
    need(!rev || (rev.projectId === x.projectId && rev.blockId === x.blockId), `prediction ${x.id} → revision belongs to another block or project`);
    need(metrics.has(x.metricKey), `prediction ${x.id} → unknown metric ${x.metricKey}`);
    need(!x.noteId || sets.note.has(x.noteId), `prediction ${x.id} → missing calculation sheet`);
  }
  for (const x of await db.specs.toArray()) {
    need(hasP(x.projectId), `spec ${x.id} → missing project`);
    need(!x.blockId || sets.block.has(x.blockId), `spec ${x.id} → missing block`);
    need(metrics.has(x.metricKey), `spec ${x.id} → unknown metric ${x.metricKey}`);
  }
  for (const t of ['note', 'issue'] as const) {
    for (const x of (await table(db, t).toArray()) as (Note | Issue)[]) {
      need(hasP(x.projectId), `${t} ${x.id} → missing project`);
      need(!x.blockId || sets.block.has(x.blockId), `${t} ${x.id} → missing block`);
      need(!x.revisionId || sets.revision.has(x.revisionId), `${t} ${x.id} → missing revision`);
    }
  }
  for (const x of await db.decisions.toArray()) {
    need(hasP(x.projectId), `decision ${x.id} → missing project`);
    need(!x.supersededById || sets.decision.has(x.supersededById), `decision ${x.id} → missing successor`);
  }
  for (const x of await db.reviews.toArray()) {
    need(hasP(x.projectId), `review ${x.id} → missing project`);
    for (const r of x.revisionIds) need(sets.revision.has(r), `review ${x.id} → missing revision ${r}`);
  }
  const reviews = new Map((await db.reviews.toArray()).map((r) => [r.id, r]));
  for (const x of await db.findings.toArray()) {
    const rv = reviews.get(x.reviewId);
    need(!!rv, `finding ${x.id} → missing review`);
    need(!rv || rv.projectId === x.projectId, `finding ${x.id} → project differs from its review`);
  }
  for (const x of await db.milestones.toArray()) need(hasP(x.projectId), `milestone ${x.id} → missing project`);
  for (const x of await db.failures.toArray()) need(!x.originProjectId || hasP(x.originProjectId), `failure ${x.id} → missing origin project`);
  for (const l of await db.links.toArray()) {
    need(sets[l.fromType]?.has(l.fromId) ?? false, `link ${l.id} → missing ${l.fromType} ${l.fromId}`);
    need(sets[l.toType]?.has(l.toId) ?? false, `link ${l.id} → missing ${l.toType} ${l.toId}`);
  }
  for (const a of await db.attachments.toArray())
    need(sets[a.ownerType]?.has(a.ownerId) ?? false, `attachment ${a.id} → missing ${a.ownerType}`);
  return problems;
}
