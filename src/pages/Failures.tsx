import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { getDB } from '../db/db';
import { create, link, linksOf, remove, update } from '../db/repo';
import { FAILURE_CATEGORIES, type FailureCase } from '../domain/types';
import { useDocTitle, useEntity, useProjects } from '../ui/data';
import { AttachmentsPanel, LinksPanel } from '../ui/entity';
import { relTime } from '../ui/format';
import { Icon } from '../ui/icons';
import { attempt, Card, ConfirmButton, EditArea, EditText, Empty, Select, TagsInput } from '../ui/primitives';

export function FailureLibrary() {
  useDocTitle('Failure Library');
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const q = sp.get('q') ?? '';
  const cat = sp.get('cat') ?? '';
  const data = useLiveQuery(async () => {
    const db = getDB();
    const [failures, links, projects] = await Promise.all([db.failures.toArray(), db.links.toArray(), db.projects.toArray()]);
    const usage = new Map<string, number>();
    for (const l of links) {
      if (l.fromType === 'failure') usage.set(l.fromId, (usage.get(l.fromId) ?? 0) + 1);
      if (l.toType === 'failure') usage.set(l.toId, (usage.get(l.toId) ?? 0) + 1);
    }
    return { failures, usage, projects: new Map(projects.map((p) => [p.id, p])) };
  }, []);
  if (!data) return null;
  const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
  const list = data.failures
    .filter((f) => !cat || f.category === cat)
    .filter((f) => {
      if (!tokens.length) return true;
      const hay = [f.title, f.symptoms, f.conditions, f.rootCause, f.lessons, f.heuristic, f.category, ...f.tags].join(' ').toLowerCase();
      return tokens.every((t) => hay.includes(t));
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const cats = new Map<string, number>();
  for (const f of data.failures) cats.set(f.category, (cats.get(f.category) ?? 0) + 1);
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    if (v) n.set(k, v);
    else n.delete(k);
    setSp(n, { replace: true });
  };
  const add = () =>
    attempt(async () => {
      const f = await create('failure', {
        title: 'New failure case',
        category: 'Other',
        tags: [],
        originProjectId: null,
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
      });
      nav(`/failures/${f.id}`);
    });

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Failure Library</h1>
          <span className="muted">Every bug you chased down, written so the next design doesn’t repeat it. Shared across all projects.</span>
        </div>
        <button className="btn primary" onClick={add}>
          <Icon name="plus" /> New case
        </button>
      </div>
      <div className="row wrap" style={{ marginBottom: 14 }}>
        <input className="grow" style={{ maxWidth: 420 }} placeholder="Search symptoms, root causes, lessons…" value={q} onChange={(e) => set('q', e.target.value)} aria-label="Search failure cases" />
        <Select
          className="small"
          value={cat}
          ariaLabel="Category"
          options={[{ value: '', label: `All categories (${data.failures.length})` }, ...[...cats].sort().map(([c, n]) => ({ value: c, label: `${c} (${n})` }))]}
          onChange={(v) => set('cat', v)}
        />
      </div>
      {data.failures.length === 0 ? (
        <Card>
          <Empty icon="failure" title="Your library is empty" action={<button className="btn primary" onClick={add}>Write the first case</button>}>
            The most valuable engineering notes are the ones about what went wrong. Promote an issue from any project, or write up a lesson from a lab, a paper or a
            colleague.
          </Empty>
        </Card>
      ) : list.length === 0 ? (
        <Card>
          <Empty icon="search" title="No matching cases" />
        </Card>
      ) : (
        <div className="grid-2">
          {list.map((f) => (
            <Link key={f.id} to={`/failures/${f.id}`} className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="row">
                <Icon name="failure" className="faint" />
                <span className="faint small grow">{f.category}</span>
                {!!data.usage.get(f.id) && <span className="badge outline">{data.usage.get(f.id)} links</span>}
              </div>
              <strong>{f.title}</strong>
              {f.heuristic ? (
                <div className="callout small">{f.heuristic}</div>
              ) : f.rootCause ? (
                <div className="small muted">
                  <span className="faint">Root cause: </span>
                  {f.rootCause}
                </div>
              ) : (
                <div className="small faint">Root cause not written yet.</div>
              )}
              <div className="row wrap small faint" style={{ marginTop: 'auto', gap: 6 }}>
                {f.tags.map((t) => (
                  <span key={t} className="chip">
                    {t}
                  </span>
                ))}
                <span className="grow" />
                {f.originProjectId && <span className="code-tag">{data.projects.get(f.originProjectId)?.code}</span>}
                <span>{relTime(f.updatedAt)}</span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

const SECTIONS: { key: keyof FailureCase; label: string; ph: string }[] = [
  { key: 'symptoms', label: 'Symptoms', ph: 'What you observed, and how you noticed' },
  { key: 'conditions', label: 'Conditions', ph: 'Topology, corner, temperature, supply, testbench, load' },
  { key: 'investigation', label: 'Investigation', ph: 'Hypotheses tried, sweeps run, what ruled each one in or out' },
  { key: 'rootCause', label: 'Root cause', ph: 'The mechanism — not just the symptom' },
  { key: 'correctiveAction', label: 'Corrective action', ph: 'What changed in the design or the flow' },
  { key: 'verification', label: 'Verification', ph: 'How you proved the fix (which sims, which corners)' },
  { key: 'lessons', label: 'Lessons learned', ph: 'What you will do differently from the start next time' },
];

export function FailurePage() {
  const { fid } = useParams();
  const nav = useNavigate();
  const f = useEntity('failure', fid);
  const projects = useProjects() ?? [];
  useDocTitle(f?.title);
  const [applyTo, setApplyTo] = useState('');
  const usedIn = useLiveQuery(async () => {
    if (!fid) return [];
    const ls = await linksOf({ type: 'failure', id: fid });
    return ls.filter((l) => l.other.type === 'project').map((l) => l.other.id);
  }, [fid]);
  if (f === undefined) return null;
  if (f === null) return <div className="page"><Empty title="Failure case not found" /></div>;
  const save = (patch: Partial<FailureCase>) => attempt(() => update('failure', f.id, patch));
  const origin = projects.find((p) => p.id === f.originProjectId);

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <div className="row wrap">
            <Select
              className="small"
              value={f.category}
              options={FAILURE_CATEGORIES.includes(f.category as (typeof FAILURE_CATEGORIES)[number]) ? FAILURE_CATEGORIES : [f.category, ...FAILURE_CATEGORIES]}
              onChange={(category) => save({ category })}
              ariaLabel="Category"
            />
            <span className="faint small">
              first seen in{' '}
              {origin ? (
                <Link className="link" to={`/p/${origin.id}`}>
                  {origin.name}
                </Link>
              ) : (
                'general knowledge'
              )}
            </span>
          </div>
          <EditText className="h1" value={f.title} onSave={(title) => title.trim() && save({ title })} ariaLabel="Case title" autoFocus={f.title === 'New failure case'} />
          <TagsInput tags={f.tags} onChange={(tags) => save({ tags })} />
        </div>
      </div>
      <div className="grid-main">
        <div className="stack loose">
          <Card>
            <div className="stack tight">
              <span className="upper">Rule of thumb</span>
              <EditArea className="h2" value={f.heuristic} placeholder="The one-line check you’ll apply in every future design" onSave={(heuristic) => save({ heuristic })} minRows={1} />
            </div>
          </Card>
          <Card>
            <div className="struct">
              {SECTIONS.slice(0, 2).map((s) => (
                <Section key={s.key} f={f} s={s} save={save} />
              ))}
              <div className="grid-2">
                <div className="blk">
                  <div className="upper">Expected</div>
                  <EditArea value={f.expected} placeholder="What the hand analysis / spec predicted" onSave={(expected) => save({ expected })} />
                </div>
                <div className="blk">
                  <div className="upper" style={{ color: 'var(--fail)' }}>
                    Actual
                  </div>
                  <EditArea value={f.actual} placeholder="What really happened (numbers)" onSave={(actual) => save({ actual })} />
                </div>
              </div>
              {SECTIONS.slice(2).map((s) => (
                <Section key={s.key} f={f} s={s} save={save} />
              ))}
            </div>
          </Card>
        </div>
        <div className="stack">
          <Card title="Reuse in a project" icon="portfolio">
            <div className="stack tight">
              <span className="small muted">Attach this case to a project so it shows up as knowledge that project must check against.</span>
              <div className="row">
                <Select
                  className="grow small"
                  value={applyTo}
                  ariaLabel="Project"
                  options={[{ value: '', label: 'Choose project…' }, ...projects.filter((p) => !usedIn?.includes(p.id)).map((p) => ({ value: p.id, label: `${p.code} · ${p.name}` }))]}
                  onChange={setApplyTo}
                />
                <button
                  className="btn sm"
                  disabled={!applyTo}
                  onClick={() =>
                    attempt(async () => {
                      await link({ type: 'failure', id: f.id }, { type: 'project', id: applyTo }, 'applies-to');
                      setApplyTo('');
                    }, 'Linked to project')
                  }
                >
                  Apply
                </button>
              </div>
            </div>
          </Card>
          <LinksPanel refr={{ type: 'failure', id: f.id }} title="Seen in / applies to" hint="Link the issues where this happened and the projects or blocks it applies to." />
          <AttachmentsPanel refr={{ type: 'failure', id: f.id }} />
          <div>
            <ConfirmButton
              className="btn sm danger"
              onConfirm={() =>
                attempt(async () => {
                  await remove('failure', f.id);
                  nav('/failures');
                }, 'Case deleted')
              }
            >
              <Icon name="trash" /> Delete case
            </ConfirmButton>
          </div>
        </div>
      </div>
    </div>
  );
}

function Section({ f, s, save }: { f: FailureCase; s: (typeof SECTIONS)[number]; save: (p: Partial<FailureCase>) => void }) {
  return (
    <div className="blk">
      <div className="upper">{s.label}</div>
      <EditArea value={String(f[s.key] ?? '')} placeholder={s.ph} onSave={(v) => save({ [s.key]: v } as Partial<FailureCase>)} />
    </div>
  );
}
