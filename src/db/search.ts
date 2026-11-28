/** Cross-entity search and routing helpers (no React). */
import { getDB, type ZincDB } from './db';
import { titleOf } from './repo';
import { describeTarget } from '../domain/compliance';
import { contextSummary } from '../domain/runContext';
import type { EntityType, MetricDef, Project, Revision } from '../domain/types';

type AnyEntity = Record<string, unknown> & { id: string };

const TABLE: Record<EntityType, string> = {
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
};

export function entityHref(type: EntityType, e: AnyEntity): string {
  const pid = (e.projectId as string) ?? '';
  switch (type) {
    case 'project':
      return `/p/${e.id}`;
    case 'block':
      return `/p/${pid}/b/${e.id}`;
    case 'revision':
      return `/p/${pid}/r/${e.id}`;
    case 'spec':
      return `/p/${pid}/specs`;
    case 'issue':
      return `/p/${pid}/issues/${e.id}`;
    case 'decision':
      return `/p/${pid}/decisions/${e.id}`;
    case 'review':
      return `/p/${pid}/reviews/${e.id}`;
    case 'finding':
      return `/p/${pid}/reviews/${e.reviewId as string}`;
    case 'note':
      return `/p/${pid}/n/${e.id}`;
    case 'milestone':
      return `/p/${pid}`;
    case 'failure':
      return `/failures/${e.id}`;
  }
}


export interface SearchHit {
  /** For entity hits, the entity type. Engineering-data hits (below) use their owner's type. */
  type: EntityType;
  id: string;
  title: string;
  sub: string;
  href: string;
  score: number;
  /** Engineering-data hits: recorded results, simulation runs and specs (global search only, not linkable). */
  kind?: 'results' | 'run' | 'spec' | 'prediction';
  /** Extra context shown under the title (matched corner, source file…). */
  detail?: string;
}

export const HIT_LABEL: Record<NonNullable<SearchHit['kind']>, string> = { results: 'Results', run: 'Sim run', spec: 'Spec', prediction: 'Prediction' };

const SEARCH_FIELDS: Record<EntityType, string[]> = {
  project: ['name', 'code', 'summary', 'technology', 'tags'],
  block: ['name', 'kind', 'description'],
  revision: ['label', 'title', 'change', 'rationale'],
  spec: ['metricKey', 'note'],
  issue: ['title', 'description', 'resolution'],
  failure: ['title', 'category', 'tags', 'symptoms', 'conditions', 'expected', 'actual', 'investigation', 'rootCause', 'correctiveAction', 'verification', 'lessons', 'heuristic'],
  decision: ['title', 'context', 'chosen', 'rationale'],
  review: ['title', 'scope', 'outcome'],
  finding: ['text', 'response'],
  note: ['title', 'body'],
  milestone: ['title'],
};

export async function searchAll(query: string, types?: EntityType[], limit = 40, db: ZincDB = getDB()): Promise<SearchHit[]> {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const projects = new Map((await db.projects.toArray()).map((p) => [p.id, p]));
  const hits: SearchHit[] = [];
  for (const type of types ?? (Object.keys(TABLE) as EntityType[])) {
    if (type === 'spec' || type === 'milestone') continue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows: AnyEntity[] = await (db as any)[TABLE[type]].toArray();
    for (const r of rows) {
      const title = titleOf(type, r);
      const hay = SEARCH_FIELDS[type]
        .map((f) => (Array.isArray(r[f]) ? (r[f] as string[]).join(' ') : String(r[f] ?? '')))
        .join(' ')
        .toLowerCase();
      if (tokens.length && !tokens.every((t) => hay.includes(t))) continue;
      const tl = title.toLowerCase();
      const score = tokens.reduce((s, t) => s + (tl.startsWith(t) ? 4 : tl.includes(t) ? 2 : 0), 0) + ((r.updatedAt as number) ?? 0) / 1e14;
      const proj = projects.get(r.projectId as string);
      hits.push({
        type,
        id: r.id,
        title,
        sub: type === 'project' ? String(r.technology || '') : type === 'failure' ? String(r.category) : (proj?.code ?? ''),
        href: entityHref(type, r),
        score,
      });
    }
  }
  // Engineering data is searched only from the global palette (it cannot be linked).
  if (!types && tokens.length) hits.push(...(await engineeringHits(tokens, projects, db)));
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Results (one hit per revision × metric, so a 7-corner sweep is one line, not seven),
 * simulation runs (name, source files, testbench context), predictions (metric,
 * learning note, sheet line, corner) and specs (metric, target, condition, note). Hits whose revision or project no longer exists are dropped.
 * Ranked below entity hits with the same text match.
 */
async function engineeringHits(tokens: string[], projects: Map<string, Project>, db: ZincDB): Promise<SearchHit[]> {
  const metrics = new Map<string, MetricDef>((await db.metrics.toArray()).map((m) => [m.key, m]));
  const revisions = new Map<string, Revision>((await db.revisions.toArray()).map((r) => [r.id, r]));
  const out: SearchHit[] = [];
  const all = (hay: string) => tokens.every((t) => hay.includes(t));
  const titleScore = (title: string) => tokens.reduce((s, t) => s + (title.toLowerCase().startsWith(t) ? 3 : title.toLowerCase().includes(t) ? 1.5 : 0), 0);

  const groups = new Map<string, { rev: Revision; metricKey: string; conds: Set<string>; origins: Set<string>; notes: string[]; updated: number }>();
  for (const r of await db.results.toArray()) {
    const rev = revisions.get(r.revisionId);
    if (!rev || !projects.has(rev.projectId)) continue;
    const k = `${r.revisionId}|${r.metricKey}`;
    const g = groups.get(k) ?? { rev, metricKey: r.metricKey, conds: new Set<string>(), origins: new Set<string>(), notes: [], updated: 0 };
    if (r.condition.trim()) g.conds.add(r.condition.trim());
    if (r.origin?.name) g.origins.add(r.origin.name);
    if (r.note) g.notes.push(r.note);
    g.updated = Math.max(g.updated, r.updatedAt);
    groups.set(k, g);
  }
  for (const g of groups.values()) {
    const m = metrics.get(g.metricKey);
    const name = m?.name ?? g.metricKey;
    const hay = [name, g.metricKey, ...g.conds, ...g.origins, ...g.notes].join(' ').toLowerCase();
    if (!all(hay)) continue;
    const proj = projects.get(g.rev.projectId);
    const cornerHits = [...g.conds].filter((c) => tokens.some((t) => c.toLowerCase().includes(t)));
    const originHits = [...g.origins].filter((o) => tokens.some((t) => o.toLowerCase().includes(t)));
    const title = `${name} · ${g.rev.label} ${g.rev.title}`.trim();
    out.push({
      type: 'revision',
      kind: 'results',
      id: `results:${g.rev.id}:${g.metricKey}`,
      title,
      sub: proj?.code ?? '',
      href: `/p/${g.rev.projectId}/r/${g.rev.id}`,
      detail: [
        `${g.conds.size || 1} corner${g.conds.size > 1 ? 's' : ''}`,
        cornerHits.length ? `at ${cornerHits.slice(0, 3).join(', ')}` : '',
        originHits.length ? `simulator name ${originHits.slice(0, 2).join(', ')}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
      score: titleScore(name) * 0.8 + g.updated / 1e14,
    });
  }

  for (const run of await db.simRuns.toArray()) {
    const rev = revisions.get(run.revisionId);
    if (!rev || !projects.has(run.projectId)) continue;
    const ctx = contextSummary(run.context);
    const hay = [run.name, run.simulator, run.format, ctx, run.note, ...run.sources.map((x) => x.name)].join(' ').toLowerCase();
    if (!all(hay)) continue;
    out.push({
      type: 'revision',
      kind: 'run',
      id: `run:${run.id}`,
      title: `${run.name} → ${rev.label}`,
      sub: projects.get(run.projectId)?.code ?? '',
      href: `/p/${run.projectId}/r/${rev.id}`,
      detail: [run.sources.map((x) => x.name).join(', '), `${run.stats.imported} results`, ctx].filter(Boolean).join(' · '),
      score: titleScore(run.name) * 0.8 + run.updatedAt / 1e14,
    });
  }

  // Predictions: the learning notes ("why the hand model was off") are knowledge worth finding again.
  for (const pr of await db.predictions.toArray()) {
    const rev = revisions.get(pr.revisionId);
    if (!rev || !projects.has(pr.projectId)) continue;
    const m = metrics.get(pr.metricKey);
    const name = m?.name ?? pr.metricKey;
    const hay = [name, pr.metricKey, 'prediction', pr.explanation, pr.line, pr.expr, pr.condition, ...pr.params.map((x) => x.name)].join(' ').toLowerCase();
    if (!all(hay)) continue;
    const snippet = pr.explanation.trim().replace(/\s+/g, ' ');
    out.push({
      type: 'revision',
      kind: 'prediction',
      id: `prediction:${pr.id}`,
      title: `${name} prediction · ${rev.label} ${rev.title}`.trim(),
      sub: projects.get(pr.projectId)?.code ?? '',
      href: `/p/${pr.projectId}/r/${rev.id}`,
      detail: [snippet ? (snippet.length > 90 ? `${snippet.slice(0, 90)}…` : snippet) : `${pr.line} = ${pr.expr}`, pr.condition ? `at ${pr.condition}` : ''].filter(Boolean).join(' · '),
      score: titleScore(name) * 0.8 + pr.updatedAt / 1e14,
    });
  }

  for (const sp of await db.specs.toArray()) {
    if (!projects.has(sp.projectId)) continue;
    const m = metrics.get(sp.metricKey);
    const name = m?.name ?? sp.metricKey;
    const hay = [name, sp.metricKey, sp.condition, sp.note, sp.priority].join(' ').toLowerCase();
    if (!all(hay)) continue;
    const target = describeTarget(sp, m);
    out.push({
      type: 'spec',
      kind: 'spec',
      id: `spec:${sp.id}`,
      title: `${name} ${target}${sp.condition ? ` @ ${sp.condition}` : ''}`,
      sub: projects.get(sp.projectId)?.code ?? '',
      href: `/p/${sp.projectId}/specs`,
      detail: [sp.priority, sp.note].filter(Boolean).join(' · '),
      score: titleScore(name) * 0.8 + sp.updatedAt / 1e14,
    });
  }
  return out;
}

