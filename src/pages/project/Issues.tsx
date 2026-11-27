import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { create, promoteIssueToFailure, remove, update } from '../../db/repo';
import type { Issue, IssueStatus, Severity } from '../../domain/types';
import { useDocTitle } from '../../ui/data';
import { AttachmentsPanel, LinksPanel } from '../../ui/entity';
import { relTime } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { attempt, Card, ConfirmButton, EditArea, EditText, Empty, Select, StatusBadge, StatusSelect } from '../../ui/primitives';
import { useProject } from './context';

export const ISSUE_STATUSES: IssueStatus[] = ['open', 'investigating', 'resolved', 'wont-fix'];
export const SEVERITIES: Severity[] = ['critical', 'major', 'minor', 'info'];

export function Issues() {
  const { g } = useProject();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const filter = sp.get('status') ?? 'unresolved';
  const blockFilter = sp.get('block') ?? '';
  useDocTitle(`${g.project.code} · Issues`);
  const P = `/p/${g.project.id}`;
  const list = g.issues
    .filter((i) => (filter === 'all' ? true : filter === 'unresolved' ? i.status === 'open' || i.status === 'investigating' : i.status === filter))
    .filter((i) => !blockFilter || i.blockId === blockFilter)
    .sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || b.updatedAt - a.updatedAt);
  const add = () =>
    attempt(async () => {
      const i = await create('issue', { projectId: g.project.id, blockId: blockFilter || null, revisionId: null, title: 'New issue', description: '', severity: 'major', status: 'open', resolution: '' });
      nav(`${P}/issues/${i.id}`);
    });
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    if (v) n.set(k, v);
    else n.delete(k);
    setSp(n, { replace: true });
  };
  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Issues</h1>
          <span className="muted">Unexpected behaviour, open problems and their resolution. Promote the instructive ones to the Failure Library.</span>
        </div>
        <button className="btn primary" onClick={add}>
          <Icon name="plus" /> New issue
        </button>
      </div>
      <div className="row wrap" style={{ marginBottom: 12 }}>
        <div className="seg">
          {['unresolved', 'resolved', 'wont-fix', 'all'].map((f) => (
            <button key={f} className={filter === f ? 'on' : ''} onClick={() => set('status', f === 'unresolved' ? '' : f)}>
              {f.replace('-', ' ')}
            </button>
          ))}
        </div>
        <Select className="small" value={blockFilter} options={[{ value: '', label: 'All blocks' }, ...g.blocks.map((b) => ({ value: b.id, label: b.name }))]} onChange={(v) => set('block', v)} ariaLabel="Block filter" />
      </div>
      <Card flush>
        {list.length === 0 ? (
          <Empty icon="issue" title={filter === 'unresolved' ? 'No open issues' : 'Nothing here'}>
            {filter === 'unresolved' ? 'Record issues from the revision where you saw them, so the corner and the sizing stay attached.' : undefined}
          </Empty>
        ) : (
          <div className="list">
            {list.map((i) => {
              const b = g.blocks.find((x) => x.id === i.blockId);
              const r = g.revisions.find((x) => x.id === i.revisionId);
              return (
                <Link key={i.id} to={`${P}/issues/${i.id}`} className="list-item">
                  <StatusBadge status={i.severity} />
                  <div className="grow">
                    <div className="ellipsis">{i.title}</div>
                    <div className="faint small">
                      {[b?.name, r?.label].filter(Boolean).join(' · ') || 'project-level'} · {relTime(i.updatedAt)}
                    </div>
                  </div>
                  <StatusBadge status={i.status} />
                </Link>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}

export function IssuePage() {
  const { iid } = useParams();
  const { g } = useProject();
  const nav = useNavigate();
  const i = g.issues.find((x) => x.id === iid);
  useDocTitle(i?.title);
  if (!i) return <div className="page"><Empty title="Issue not found" /></div>;
  const P = `/p/${g.project.id}`;
  const save = (patch: Partial<Issue>) => attempt(() => update('issue', i.id, patch));
  const revs = g.revisions.filter((r) => !i.blockId || r.blockId === i.blockId);
  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <div className="row">
            <StatusSelect value={i.status} options={ISSUE_STATUSES} onChange={(status) => save({ status })} />
            <Select className="small" value={i.severity} options={SEVERITIES} onChange={(severity) => save({ severity })} ariaLabel="Severity" />
          </div>
          <EditText className="h1" value={i.title} onSave={(title) => title.trim() && save({ title })} ariaLabel="Issue title" autoFocus={i.title === 'New issue'} />
        </div>
        <button
          className="btn"
          title="Create a reusable failure case from this issue (once)"
          onClick={() =>
            attempt(async () => {
              const f = await promoteIssueToFailure(i.id);
              nav(`/failures/${f.id}`);
            })
          }
        >
          <Icon name="failure" /> Promote to Failure Library
        </button>
      </div>
      <div className="grid-main">
        <div className="stack loose">
          <Card>
            <div className="stack">
              <div className="kv">
                <span className="k">Block</span>
                <Select
                  className="small"
                  value={i.blockId ?? ''}
                  options={[{ value: '', label: '— project level —' }, ...g.blocks.map((b) => ({ value: b.id, label: b.name }))]}
                  onChange={(v) => save({ blockId: v || null, revisionId: null })}
                />
                <span className="k">Seen in revision</span>
                <div className="row">
                  <Select
                    className="small"
                    value={i.revisionId ?? ''}
                    options={[{ value: '', label: '—' }, ...revs.map((r) => ({ value: r.id, label: `${r.label} ${r.title}` }))]}
                    onChange={(v) => save({ revisionId: v || null, blockId: v ? (g.revisions.find((r) => r.id === v)?.blockId ?? i.blockId) : i.blockId })}
                  />
                  {i.revisionId && (
                    <Link className="link small" to={`${P}/r/${i.revisionId}`}>
                      open
                    </Link>
                  )}
                </div>
              </div>
              <div className="stack tight">
                <span className="upper">What happened</span>
                <EditArea value={i.description} placeholder="Symptom, the corner / testbench where it shows, how you noticed" onSave={(description) => save({ description })} minRows={4} />
              </div>
              <div className="stack tight">
                <span className="upper">Resolution</span>
                <EditArea value={i.resolution} placeholder="What fixed it — and which revision verifies the fix" onSave={(resolution) => save({ resolution })} minRows={2} />
              </div>
            </div>
          </Card>
        </div>
        <div className="stack">
          <LinksPanel refr={{ type: 'issue', id: i.id }} hint="Link the failure case it matches, the decision it questions, or the revision that resolved it." />
          <AttachmentsPanel refr={{ type: 'issue', id: i.id }} />
          <div>
            <ConfirmButton
              className="btn sm danger"
              onConfirm={() =>
                attempt(async () => {
                  await remove('issue', i.id);
                  nav(`${P}/issues`);
                }, 'Issue deleted')
              }
            >
              <Icon name="trash" /> Delete issue
            </ConfirmButton>
          </div>
        </div>
      </div>
    </div>
  );
}
