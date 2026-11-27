import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { getDB } from '../../db/db';
import { create, linksOf, raiseIssueFromFinding, remove, update } from '../../db/repo';
import { summarize } from '../../domain/compliance';
import type { Finding, FindingKind, FindingStatus, Review, ReviewStatus, Severity } from '../../domain/types';
import { evaluateRevision, useDocTitle } from '../../ui/data';
import { AttachmentsPanel, LinksPanel } from '../../ui/entity';
import { fmtDate, todayISO } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { attempt, Card, ConfirmButton, EditArea, EditText, Empty, Select, StatusBadge, StatusSelect } from '../../ui/primitives';
import { useProject } from './context';
import { ComplianceDots } from './Overview';
import { SEVERITIES } from './Issues';

const STATUSES: ReviewStatus[] = ['planned', 'in-progress', 'closed'];
const F_KINDS: FindingKind[] = ['finding', 'concern', 'question', 'action'];
const F_STATUSES: FindingStatus[] = ['open', 'resolved', 'accepted-risk'];

export function Reviews() {
  const { g } = useProject();
  const nav = useNavigate();
  useDocTitle(`${g.project.code} · Reviews`);
  const P = `/p/${g.project.id}`;
  const add = () =>
    attempt(async () => {
      // Default scope: the current accepted / latest revision of each block.
      const latest = g.blocks
        .map((b) => g.revisions.filter((r) => r.blockId === b.id).sort((x, y) => y.createdAt - x.createdAt)[0])
        .filter((r): r is NonNullable<typeof r> => !!r);
      const r = await create('review', {
        projectId: g.project.id,
        title: 'Design review',
        date: todayISO(),
        revisionIds: latest.map((x) => x.id),
        participants: '',
        scope: '',
        status: 'planned',
        outcome: '',
      });
      nav(`${P}/reviews/${r.id}`);
    });
  const list = [...g.reviews].sort((a, b) => b.date.localeCompare(a.date));
  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Design reviews</h1>
          <span className="muted">Structured critique of specific revisions: findings, concerns, questions and actions that are tracked to closure.</span>
        </div>
        <button className="btn primary" onClick={add}>
          <Icon name="plus" /> New review
        </button>
      </div>
      <Card flush>
        {list.length === 0 ? (
          <Empty icon="review" title="No reviews yet">
            Even a self-review before layout catches things. Pick the revisions, walk the specs and corners, and log what you find.
          </Empty>
        ) : (
          <div className="list">
            {list.map((r) => {
              const fs = g.findings.filter((f) => f.reviewId === r.id);
              const open = fs.filter((f) => f.status === 'open').length;
              return (
                <Link key={r.id} to={`${P}/reviews/${r.id}`} className="list-item">
                  <Icon name="review" className="faint" />
                  <div className="grow">
                    <div className="ellipsis">{r.title}</div>
                    <div className="faint small">
                      {r.revisionIds
                        .map((id) => g.revisions.find((x) => x.id === id)?.label)
                        .filter(Boolean)
                        .join(', ') || 'no revisions'}{' '}
                      · {fs.length} items{open ? ` · ${open} open` : ''}
                    </div>
                  </div>
                  <span className="faint small num">{fmtDate(r.date)}</span>
                  <StatusBadge status={r.status} />
                </Link>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}

export function ReviewPage() {
  const { rvid } = useParams();
  const { g } = useProject();
  const nav = useNavigate();
  const r = g.reviews.find((x) => x.id === rvid);
  useDocTitle(r?.title);
  const [kind, setKind] = useState<FindingKind>('finding');
  const [severity, setSeverity] = useState<Severity>('minor');
  const [text, setText] = useState('');
  if (!r) return <div className="page"><Empty title="Review not found" /></div>;
  const P = `/p/${g.project.id}`;
  const save = (patch: Partial<Review>) => attempt(() => update('review', r.id, patch));
  const findings = g.findings
    .filter((f) => f.reviewId === r.id)
    .sort((a, b) => Number(a.status !== 'open') - Number(b.status !== 'open') || SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
  const notInScope = g.revisions.filter((x) => !r.revisionIds.includes(x.id));
  const openCount = findings.filter((f) => f.status === 'open').length;

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <div className="row wrap">
            <StatusSelect value={r.status} options={STATUSES} onChange={(status) => save({ status })} />
            <input type="date" className="small num" value={r.date} onChange={(e) => save({ date: e.target.value })} aria-label="Review date" />
            {openCount > 0 && <span className="badge marginal">{openCount} open</span>}
          </div>
          <EditText className="h1" value={r.title} onSave={(title) => title.trim() && save({ title })} ariaLabel="Review title" />
          <EditText className="muted" value={r.participants} placeholder="Participants" onSave={(participants) => save({ participants })} />
        </div>
      </div>
      <div className="grid-main">
        <div className="stack loose">
          <Card title="Under review" icon="revision" flush>
            <div className="list">
              {r.revisionIds.map((id) => {
                const rev = g.revisions.find((x) => x.id === id);
                if (!rev) return null;
                const block = g.blocks.find((b) => b.id === rev.blockId);
                const s = summarize(evaluateRevision(g, rev.id));
                return (
                  <div key={id} className="list-item">
                    <span className="rev-label">{rev.label}</span>
                    <Link to={`${P}/r/${rev.id}`} className="grow ellipsis link">
                      {block?.name} · {rev.title}
                    </Link>
                    {s.total > 0 && <ComplianceDots s={s} />}
                    <StatusBadge status={rev.status} />
                    <button className="btn ghost sm icon" aria-label="Remove from review" onClick={() => save({ revisionIds: r.revisionIds.filter((x) => x !== id) })}>
                      <Icon name="close" />
                    </button>
                  </div>
                );
              })}
              {notInScope.length > 0 && (
                <div className="list-item">
                  <Select
                    className="small"
                    value=""
                    ariaLabel="Add revision to review"
                    options={[
                      { value: '', label: '+ Add revision to review…' },
                      ...notInScope.map((x) => ({ value: x.id, label: `${g.blocks.find((b) => b.id === x.blockId)?.name} · ${x.label} ${x.title}` })),
                    ]}
                    onChange={(v) => v && save({ revisionIds: [...r.revisionIds, v] })}
                  />
                </div>
              )}
            </div>
          </Card>
          <Card title="Scope & checklist" icon="spec">
            <EditArea value={r.scope} placeholder="What is being reviewed: specs at which corners, testbenches, layout readiness, assumptions to challenge…" onSave={(scope) => save({ scope })} minRows={2} />
          </Card>
          <Card title={`Findings (${findings.length})`} icon="review" flush>
            <form
              className="row wrap"
              style={{ padding: '10px 16px', borderBottom: '1px solid var(--line)' }}
              onSubmit={(e) => {
                e.preventDefault();
                if (!text.trim()) return;
                void attempt(() => create('finding', { reviewId: r.id, projectId: g.project.id, kind, severity, text: text.trim(), response: '', status: 'open', owner: '', due: '' }));
                setText('');
              }}
            >
              <Select className="small" value={kind} options={F_KINDS} onChange={setKind} ariaLabel="Kind" />
              <Select className="small" value={severity} options={SEVERITIES} onChange={setSeverity} ariaLabel="Severity" />
              <input className="grow small" placeholder="Log a finding, concern, question or action — Enter to add" value={text} onChange={(e) => setText(e.target.value)} />
            </form>
            {findings.length === 0 ? (
              <div className="empty small">No findings yet.</div>
            ) : (
              <div className="list">
                {findings.map((f) => (
                  <FindingRow key={f.id} f={f} />
                ))}
              </div>
            )}
          </Card>
          <Card title="Outcome" icon="check">
            <EditArea value={r.outcome} placeholder="Verdict: approved / approved with actions / rework needed — and why" onSave={(outcome) => save({ outcome })} minRows={2} />
          </Card>
        </div>
        <div className="stack">
          <LinksPanel refr={{ type: 'review', id: r.id }} />
          <AttachmentsPanel refr={{ type: 'review', id: r.id }} />
          <div>
            <ConfirmButton
              className="btn sm danger"
              confirmText="Delete review and its findings?"
              onConfirm={() =>
                attempt(async () => {
                  await remove('review', r.id);
                  nav(`${P}/reviews`);
                }, 'Review deleted')
              }
            >
              <Icon name="trash" /> Delete review
            </ConfirmButton>
          </div>
        </div>
      </div>
    </div>
  );
}

function FindingRow({ f }: { f: Finding }) {
  const nav = useNavigate();
  const { g } = useProject();
  const save = (patch: Partial<Finding>) => attempt(() => update('finding', f.id, patch));
  const issueLink = useLiveQuery(async () => {
    const ls = await linksOf({ type: 'finding', id: f.id });
    const l = ls.find((x) => x.other.type === 'issue');
    return l ? ((await getDB().issues.get(l.other.id)) ?? null) : null;
  }, [f.id]);
  return (
    <div className="list-item" style={{ alignItems: 'flex-start', opacity: f.status === 'open' ? 1 : 0.75 }}>
      <div className="stack tight" style={{ width: 92, flex: 'none' }}>
        <span className="badge outline">{f.kind}</span>
        <StatusBadge status={f.severity} />
      </div>
      <div className="grow stack tight">
        <EditArea value={f.text} onSave={(text) => text.trim() && save({ text })} minRows={1} />
        <EditArea className="small muted" value={f.response} placeholder="Response / resolution" onSave={(response) => save({ response })} minRows={1} />
        <div className="row wrap small">
          <StatusSelect value={f.status} options={F_STATUSES} onChange={(status) => save({ status })} />
          <span style={{ width: 110 }}>
            <EditText className="small" inline={false} value={f.owner} placeholder="owner" onSave={(owner) => save({ owner })} ariaLabel="Owner" />
          </span>
          <input type="date" className="small num" value={f.due} onChange={(e) => save({ due: e.target.value })} aria-label="Due" />
          {issueLink ? (
            <Link className="link small" to={`/p/${g.project.id}/issues/${issueLink.id}`}>
              → issue: {issueLink.title.slice(0, 40)} ({issueLink.status})
            </Link>
          ) : (
            <button
              className="btn ghost sm"
              onClick={() =>
                attempt(async () => {
                  const i = await raiseIssueFromFinding(f.id);
                  nav(`/p/${g.project.id}/issues/${i.id}`);
                })
              }
            >
              Raise issue
            </button>
          )}
          <div className="grow" />
          <ConfirmButton className="btn ghost sm icon danger" confirmText="✓" title="Delete finding" onConfirm={() => attempt(() => remove('finding', f.id))}>
            <Icon name="trash" />
          </ConfirmButton>
        </div>
      </div>
    </div>
  );
}
