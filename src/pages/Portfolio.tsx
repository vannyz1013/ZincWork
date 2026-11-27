import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { getDB } from '../db/db';
import { createProject, ensureBuiltinMetrics } from '../db/repo';
import { seedDemo } from '../db/demo';
import { evaluateSpec, specsForBlock, summarize } from '../domain/compliance';
import { PROJECT_PHASES, type Project, type ProjectStatus } from '../domain/types';
import { Icon } from '../ui/icons';
import { attempt, Card, Empty, Modal, StatusBadge } from '../ui/primitives';
import { fmtDate, relTime } from '../ui/format';
import { useDocTitle } from '../ui/data';

type Filter = 'active' | 'completed' | 'archived' | 'all';

async function loadPortfolio() {
  const db = getDB();
  const [projects, blocks, revisions, results, specs, issues, milestones, activity, failures, findings] = await Promise.all([
    db.projects.toArray(),
    db.blocks.toArray(),
    db.revisions.toArray(),
    db.results.toArray(),
    db.specs.toArray(),
    db.issues.toArray(),
    db.milestones.toArray(),
    db.activity.orderBy('at').reverse().limit(14).toArray(),
    db.failures.count(),
    db.findings.filter((f) => f.status === 'open').count(),
  ]);
  const stats = new Map(
    projects.map((p) => {
      const pBlocks = blocks.filter((b) => b.projectId === p.id);
      const evals = pBlocks.flatMap((b) => {
        const revs = revisions.filter((r) => r.blockId === b.id).sort((a, c) => c.createdAt - a.createdAt);
        const cur = revs.find((r) => r.status === 'accepted') ?? revs.find((r) => r.status !== 'rejected' && r.status !== 'superseded') ?? revs[0];
        if (!cur) return [];
        const rs = results.filter((r) => r.revisionId === cur.id);
        return specsForBlock(
          specs.filter((s) => s.projectId === p.id),
          b.id,
        ).map((s) => evaluateSpec(s, rs));
      });
      const ms = milestones.filter((m) => m.projectId === p.id);
      return [
        p.id,
        {
          compliance: summarize(evals),
          openIssues: issues.filter((i) => i.projectId === p.id && (i.status === 'open' || i.status === 'investigating')).length,
          milestonesDone: ms.filter((m) => m.done).length,
          milestones: ms.length,
          nextMilestone: ms.filter((m) => !m.done).sort((a, b) => (a.due || '9').localeCompare(b.due || '9'))[0],
          revisions: revisions.filter((r) => r.projectId === p.id).length,
        },
      ];
    }),
  );
  const upcoming = milestones
    .filter((m) => !m.done)
    .sort((a, b) => (a.due || '9').localeCompare(b.due || '9'))
    .slice(0, 6)
    .map((m) => ({ m, p: projects.find((p) => p.id === m.projectId) }));
  return { projects, stats, activity, failures, findings, upcoming, totalOpenIssues: issues.filter((i) => i.status === 'open' || i.status === 'investigating').length };
}

export function Portfolio() {
  useDocTitle('Portfolio');
  const data = useLiveQuery(loadPortfolio, []);
  const [filter, setFilter] = useState<Filter>('active');
  const [creating, setCreating] = useState(false);
  const nav = useNavigate();

  if (!data) return null;
  const projects = data.projects
    .filter((p) => (filter === 'all' ? true : filter === 'active' ? p.status === 'active' || p.status === 'on-hold' : p.status === filter))
    .sort((a, b) => b.updatedAt - a.updatedAt);

  if (data.projects.length === 0) {
    return (
      <div className="page">
        <FirstRun onCreate={() => setCreating(true)} />
        {creating && <NewProject onClose={() => setCreating(false)} />}
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Portfolio</h1>
          <span className="muted">Every design you have carried, where it stands, and what it taught you.</span>
        </div>
        <button className="btn primary" onClick={() => setCreating(true)}>
          <Icon name="plus" /> New project
        </button>
      </div>

      <div className="kpis" style={{ marginBottom: 20 }}>
        <Kpi label="Active projects" value={data.projects.filter((p) => p.status === 'active').length} />
        <Kpi label="Open issues" value={data.totalOpenIssues} />
        <Kpi label="Open review items" value={data.findings} />
        <Kpi label="Failure cases in library" value={data.failures} to="/failures" />
      </div>

      <div className="grid-main">
        <Card
          flush
          title={
            <div className="seg" role="tablist">
              {(['active', 'completed', 'archived', 'all'] as Filter[]).map((f) => (
                <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)} role="tab" aria-selected={filter === f}>
                  {f[0]!.toUpperCase() + f.slice(1)}
                </button>
              ))}
            </div>
          }
        >
          {projects.length === 0 ? (
            <Empty icon="archive" title={`No ${filter} projects`} />
          ) : (
            <div className="list">
              {projects.map((p) => (
                <ProjectRow key={p.id} p={p} s={data.stats.get(p.id)!} onOpen={() => nav(`/p/${p.id}`)} />
              ))}
            </div>
          )}
        </Card>

        <div className="stack">
          <Card title="Next milestones" icon="milestone" flush>
            {data.upcoming.length === 0 ? (
              <div className="empty small">No open milestones.</div>
            ) : (
              <div className="list">
                {data.upcoming.map(({ m, p }) => (
                  <Link key={m.id} to={`/p/${m.projectId}`} className="list-item">
                    <span className="code-tag">{p?.code}</span>
                    <span className="grow ellipsis">{m.title}</span>
                    <span className={`small num ${m.due && m.due < new Date().toISOString().slice(0, 10) ? 'cell-fail' : 'faint'}`} style={m.due && m.due < new Date().toISOString().slice(0, 10) ? { color: 'var(--fail)' } : undefined}>
                      {m.due ? fmtDate(m.due) : 'no date'}
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </Card>
          <Card title="Recent activity" icon="history" flush>
            <div className="list">
              {data.activity.map((a) => (
                <div key={a.id} className="list-item small">
                  <span className="grow">{a.summary}</span>
                  <span className="faint tiny nowrap">{relTime(a.at)}</span>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>
      {creating && <NewProject onClose={() => setCreating(false)} />}
    </div>
  );
}

function Kpi({ label, value, to }: { label: string; value: number; to?: string }) {
  const inner = (
    <>
      <div className="upper">{label}</div>
      <div className="v">{value}</div>
    </>
  );
  return to ? (
    <Link to={to} className="kpi">
      {inner}
    </Link>
  ) : (
    <div className="kpi">{inner}</div>
  );
}

type Stats = Awaited<ReturnType<typeof loadPortfolio>>['stats'] extends Map<string, infer S> ? S : never;

function ProjectRow({ p, s, onOpen }: { p: Project; s: Stats; onOpen: () => void }) {
  const idx = PROJECT_PHASES.indexOf(p.phase);
  const c = s.compliance;
  return (
    <div className="list-item clickable" style={{ alignItems: 'flex-start', padding: '14px 16px', cursor: 'pointer' }} onClick={onOpen}>
      <span className="code-tag" style={{ marginTop: 2 }}>
        {p.code}
      </span>
      <div className="grow stack tight">
        <div className="row wrap">
          <Link to={`/p/${p.id}`} style={{ fontWeight: 600 }} onClick={(e) => e.stopPropagation()}>
            {p.name}
          </Link>
          {p.status !== 'active' && <StatusBadge status={p.status} />}
          {p.technology && <span className="faint small">{p.technology}</span>}
        </div>
        <div className="row" style={{ gap: 10 }}>
          <div className="phase-track" style={{ width: 180 }} title={`Phase: ${p.phase}`}>
            {PROJECT_PHASES.map((ph, i) => (
              <div key={ph} className={`seg-step ${i < idx ? 'done' : i === idx ? 'now' : ''}`} />
            ))}
          </div>
          <span className="small muted">{p.phase}</span>
        </div>
        <div className="row wrap small" style={{ gap: 12 }}>
          {c.total > 0 ? (
            <span className="row" style={{ gap: 6 }} title="Spec compliance of each block's current revision (worst corner)">
              <span className="dot pass" />
              {c.pass}
              <span className="dot marginal" />
              {c.marginal}
              <span className="dot fail" />
              {c.fail}
              {c.noData > 0 && (
                <>
                  <span className="dot" />
                  {c.noData}
                </>
              )}
              <span className="faint">specs</span>
            </span>
          ) : (
            <span className="faint">no specs yet</span>
          )}
          <span className="faint">·</span>
          <span className={s.openIssues ? '' : 'faint'}>{s.openIssues} open issues</span>
          <span className="faint">·</span>
          <span className="faint">{s.revisions} revisions</span>
          {s.milestones > 0 && (
            <>
              <span className="faint">·</span>
              <span className="faint">
                {s.milestonesDone}/{s.milestones} milestones
              </span>
            </>
          )}
        </div>
        {s.nextMilestone && (
          <div className="small faint">
            Next: <span className="muted">{s.nextMilestone.title}</span>
            {s.nextMilestone.due && ` · ${fmtDate(s.nextMilestone.due)}`}
          </div>
        )}
      </div>
      <span className="faint tiny nowrap hide-sm">{relTime(p.updatedAt)}</span>
    </div>
  );
}

function FirstRun({ onCreate }: { onCreate: () => void }) {
  const nav = useNavigate();
  return (
    <div className="card" style={{ maxWidth: 720, margin: '6vh auto 0', padding: '28px 32px' }}>
      <div className="row" style={{ gap: 12, marginBottom: 14 }}>
        <div className="brand-mark" style={{ width: 36, height: 36, fontSize: 14 }}>
          Zn
        </div>
        <div>
          <h1>Welcome to ZincWork</h1>
          <div className="muted">A private workspace for the reasoning behind your analog designs.</div>
        </div>
      </div>
      <div className="stack" style={{ marginTop: 10 }}>
        <p className="muted">
          Record specs, then iterate in revisions: what you changed, why, and what the simulator said at every corner. ZincWork checks each revision against
          the specs, compares iterations on a Pareto chart, and turns the bugs you chase into a failure library you can reuse in the next project.
        </p>
        <p className="faint small">Everything stays in this browser (IndexedDB). No account, no server. Export a backup file from Settings at any time.</p>
        <div className="row wrap" style={{ marginTop: 8 }}>
          <button className="btn primary" onClick={onCreate}>
            <Icon name="plus" /> Create a project
          </button>
          <button
            className="btn"
            onClick={() =>
              attempt(async () => {
                const id = await seedDemo();
                nav(`/p/${id}`);
              }, 'Sample workspace loaded')
            }
          >
            Explore a sample OTA project
          </button>
        </div>
      </div>
    </div>
  );
}

export function NewProject({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [technology, setTechnology] = useState('');
  const [summary, setSummary] = useState('');
  const [status] = useState<ProjectStatus>('active');
  const submit = () =>
    attempt(async () => {
      if (!name.trim()) throw new Error('Give the project a name');
      await ensureBuiltinMetrics();
      const p = await createProject({ name: name.trim(), code: code.trim() || undefined, technology, summary, status, phase: 'specification' });
      onClose();
      nav(`/p/${p.id}`);
    });
  return (
    <Modal
      title="New project"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={submit}>
            Create
          </button>
        </>
      }
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          <span>Name</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Low-dropout regulator for sensor AFE" />
        </label>
        <div className="grid-2">
          <label className="field">
            <span>Code</span>
            <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="LDO1" maxLength={8} />
          </label>
          <label className="field">
            <span>Technology</span>
            <input value={technology} onChange={(e) => setTechnology(e.target.value)} placeholder="GF180MCU · 3.3 V" />
          </label>
        </div>
        <label className="field">
          <span>Goal</span>
          <textarea rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="What must this circuit do, for whom, and what makes it hard?" />
        </label>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

