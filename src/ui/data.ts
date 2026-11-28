/** Live data hooks. Everything re-renders automatically when IndexedDB changes. */
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo } from 'react';
import { getDB } from '../db/db';
import type { EntityType, ID, MetricDef } from '../domain/types';
import { evaluateSpec, specsForBlock, summarize, type SpecEvaluation } from '../domain/compliance';
import { resolveNominal, type NominalCorner } from '../domain/corners';
import type { EntityMap } from '../db/repo';
import { currentEnv } from './env';

export function useMetrics(): { list: MetricDef[]; map: Map<string, MetricDef> } {
  const list = useLiveQuery(() => getDB().metrics.orderBy('order').toArray(), []) ?? EMPTY;
  return useMemo(() => ({ list, map: new Map(list.map((m) => [m.key, m])) }), [list]);
}
const EMPTY: MetricDef[] = [];

export function useProjects() {
  return useLiveQuery(() => getDB().projects.orderBy('updatedAt').reverse().toArray(), []);
}

export function useEntity<T extends EntityType>(type: T, id: ID | undefined): EntityMap[T] | null | undefined {
  return useLiveQuery(async () => {
    if (!id) return null;
    const tbl = {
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
    }[type] as keyof ReturnType<typeof getDB>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return ((await (getDB()[tbl] as any).get(id)) ?? null) as EntityMap[T] | null;
  }, [type, id]);
}

/**
 * Everything a project page needs, loaded in one live query. A personal
 * workspace holds hundreds — not millions — of rows per project, so loading
 * the project graph wholesale keeps every view consistent and simple.
 */
export function useProjectGraph(projectId: ID | undefined) {
  return useLiveQuery(async () => {
    if (!projectId) return null;
    const db = getDB();
    const project = await db.projects.get(projectId);
    if (!project) return null;
    const pid = projectId;
    const [blocks, revisions, results, specs, notes, issues, decisions, reviews, findings, milestones] = await Promise.all([
      db.blocks.where('projectId').equals(pid).toArray(),
      db.revisions.where('projectId').equals(pid).toArray(),
      db.results.where('projectId').equals(pid).toArray(),
      db.specs.where('projectId').equals(pid).toArray(),
      db.notes.where('projectId').equals(pid).toArray(),
      db.issues.where('projectId').equals(pid).toArray(),
      db.decisions.where('projectId').equals(pid).toArray(),
      db.reviews.where('projectId').equals(pid).toArray(),
      db.findings.where('projectId').equals(pid).toArray(),
      db.milestones.where('projectId').equals(pid).toArray(),
    ]);
    return { project, blocks, revisions, results, specs, notes, issues, decisions, reviews, findings, milestones };
  }, [projectId]);
}
export type ProjectGraph = NonNullable<ReturnType<typeof useProjectGraph>>;

/** The project's nominal corner, resolved against the conditions it actually records. */
export function projectNominal(g: Pick<ProjectGraph, 'project' | 'results'>): NominalCorner {
  return resolveNominal(g.project.nominalCondition, g.results.map((r) => r.condition));
}

/** Distinct recorded conditions of a project, most used first. */
export function projectConditions(g: Pick<ProjectGraph, 'results'>): string[] {
  const counts = new Map<string, number>();
  for (const r of g.results) if (r.condition.trim()) counts.set(r.condition, (counts.get(r.condition) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([c]) => c);
}

const PRIORITY = ['must', 'should', 'goal'];

/** Spec evaluations for one revision (must → should → goal, then creation order). */
export function evaluateRevision(g: ProjectGraph, revisionId: ID): SpecEvaluation[] {
  const rev = g.revisions.find((r) => r.id === revisionId);
  if (!rev) return [];
  const results = g.results.filter((r) => r.revisionId === revisionId);
  return specsForBlock(g.specs, rev.blockId)
    .sort((a, b) => PRIORITY.indexOf(a.priority) - PRIORITY.indexOf(b.priority) || a.createdAt - b.createdAt)
    .map((s) => evaluateSpec(s, results));
}

/**
 * The revision that represents a block "now": the latest accepted one, else
 * the most recently updated non-rejected one.
 */
export function currentRevision(g: ProjectGraph, blockId: ID) {
  const revs = g.revisions.filter((r) => r.blockId === blockId).sort((a, b) => b.createdAt - a.createdAt);
  return revs.find((r) => r.status === 'accepted') ?? revs.find((r) => r.status !== 'rejected' && r.status !== 'superseded') ?? revs[0];
}

export function blockCompliance(g: ProjectGraph, blockId: ID) {
  const rev = currentRevision(g, blockId);
  return rev ? { rev, summary: summarize(evaluateRevision(g, rev.id)) } : null;
}

export function useDocTitle(title: string | undefined) {
  useEffect(() => {
    // Non-real environments say so in the tab title, so a dev or sandbox tab is never mistaken for real data.
    const env = currentEnv();
    const tag = env.env === 'real' ? '' : `[${env.label}] `;
    document.title = `${tag}${title ? `${title} — ZincWork` : 'ZincWork'}`;
  }, [title]);
}
