/** Cross-entity search and routing helpers (no React). */
import { getDB, type ZincDB } from './db';
import { titleOf } from './repo';
import type { EntityType } from '../domain/types';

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
  type: EntityType;
  id: string;
  title: string;
  sub: string;
  href: string;
  score: number;
}

const SEARCH_FIELDS: Record<EntityType, string[]> = {
  project: ['name', 'code', 'summary', 'technology', 'tags'],
  block: ['name', 'kind', 'description'],
  revision: ['label', 'title', 'change', 'rationale'],
  spec: ['metricKey', 'note'],
  issue: ['title', 'description', 'resolution'],
  failure: ['title', 'category', 'tags', 'symptoms', 'rootCause', 'lessons', 'heuristic'],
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
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

