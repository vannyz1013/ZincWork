import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { getDB } from '../../db/db';
import { create, createRevision, remove, setRevisionParent, update } from '../../db/repo';
import { removeSimRun, updateSimRun } from '../../db/simruns';
import { describeTarget, summarize } from '../../domain/compliance';
import type { DesignParam, Revision, RevisionStatus, SimRun } from '../../domain/types';
import { evaluateRevision, useDocTitle } from '../../ui/data';
import { AttachmentsPanel, LinksPanel } from '../../ui/entity';
import { fmtDate, fmtMetric, fmtPct } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { attempt, Card, ConfirmButton, EditArea, EditText, Empty, Modal, Select, StatusBadge, StatusSelect, toast } from '../../ui/primitives';
import { useProject } from './context';
import { NotesList } from './Design';
import { ComplianceDots } from './Overview';
import { CompareWithParent } from './RevisionCompare';
import { ResultsCard } from './RevisionResults';
import { PredictionsCard } from './Predictions';
import { RunContextEditor } from './RunContext';

const REV_STATUSES: RevisionStatus[] = ['draft', 'simulated', 'reviewed', 'accepted', 'rejected', 'superseded'];

export function RevisionPage() {
  const { rid } = useParams();
  const { g } = useProject();
  const nav = useNavigate();
  const rev = g.revisions.find((r) => r.id === rid);
  const block = g.blocks.find((b) => b.id === rev?.blockId);
  useDocTitle(rev ? `${rev.label} ${rev.title}` : undefined);
  if (!rev || !block) return <div className="page"><Empty title="Revision not found" /></div>;
  const P = `/p/${g.project.id}`;
  const siblings = g.revisions.filter((r) => r.blockId === rev.blockId);
  const parent = siblings.find((r) => r.id === rev.parentId);
  const children = siblings.filter((r) => r.parentId === rev.id);
  const save = (patch: Parameters<typeof update<'revision'>>[2]) => attempt(() => update('revision', rev.id, patch));
  const issues = g.issues.filter((i) => i.revisionId === rev.id);
  const reviews = g.reviews.filter((r) => r.revisionIds.includes(rev.id));

  const branch = () =>
    attempt(async () => {
      const r = await createRevision({ projectId: g.project.id, blockId: block.id, parentId: rev.id });
      nav(`${P}/r/${r.id}`);
    });

  const newIssue = () =>
    attempt(async () => {
      const i = await create('issue', {
        projectId: g.project.id,
        blockId: block.id,
        revisionId: rev.id,
        title: 'New issue',
        description: '',
        severity: 'major',
        status: 'open',
        resolution: '',
      });
      nav(`${P}/issues/${i.id}`);
    });

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <div className="row wrap">
            <span className="rev-label" style={{ fontSize: 14 }}>{rev.label}</span>
            <StatusSelect value={rev.status} options={REV_STATUSES} onChange={(status) => save({ status })} />
            <span className="faint small">
              of <Link className="link" to={`${P}/b/${block.id}`}>{block.name}</Link> · created {fmtDate(rev.createdAt)}
            </span>
          </div>
          <EditText className="h1" value={rev.title} placeholder="What is this iteration?" onSave={(title) => save({ title })} ariaLabel="Revision title" />
          <div className="row wrap small">
            <span className="faint">Parent</span>
            <Select
              className="small"
              value={rev.parentId ?? ''}
              ariaLabel="Parent revision"
              options={[{ value: '', label: '— root —' }, ...siblings.filter((r) => r.id !== rev.id).map((r) => ({ value: r.id, label: `${r.label} ${r.title}` }))]}
              onChange={(v) => attempt(() => setRevisionParent(rev.id, v || null))}
            />
            {children.length > 0 && (
              <span className="faint">
                → {children.map((c, i) => (
                  <span key={c.id}>
                    {i > 0 && ', '}
                    <Link className="link" to={`${P}/r/${c.id}`}>{c.label}</Link>
                  </span>
                ))}
              </span>
            )}
          </div>
        </div>
        <Link className="btn" to={`/tradeoffs?project=${g.project.id}&block=${block.id}&focus=${rev.id}`}>
          <Icon name="tradeoff" /> Compare
        </Link>
        <button className="btn primary" onClick={branch}>
          <Icon name="plus" /> New revision from {rev.label}
        </button>
      </div>

      <div className="grid-main">
        <div className="stack loose">
          <Card>
            <div className="grid-2">
              <div className="stack tight">
                <span className="upper">Change{parent ? ` vs ${parent.label}` : ''}</span>
                <EditArea value={rev.change} placeholder="What changed in this iteration?" onSave={(change) => save({ change })} />
              </div>
              <div className="stack tight">
                <span className="upper">Rationale / hypothesis</span>
                <EditArea value={rev.rationale} placeholder="Why — what do you expect this change to do, and at what cost?" onSave={(rationale) => save({ rationale })} />
              </div>
            </div>
          </Card>

          <Compliance rev={rev} />
          <ResultsCard rev={rev} />
          {parent && <CompareWithParent rev={rev} parent={parent} />}
          <PredictionsCard rev={rev} />
          <Params rev={rev} />
          <SimRuns rev={rev} />
        </div>

        <div className="stack">
          <Card
            title="Issues"
            icon="issue"
            flush
            actions={
              <button className="btn ghost sm" onClick={newIssue}>
                <Icon name="plus" /> Issue
              </button>
            }
          >
            {issues.length === 0 ? (
              <div className="empty small">Anything unexpected in this revision? Record it while it’s fresh.</div>
            ) : (
              <div className="list">
                {issues.map((i) => (
                  <Link key={i.id} to={`${P}/issues/${i.id}`} className="list-item small">
                    <StatusBadge status={i.status} />
                    <span className="grow ellipsis">{i.title}</span>
                  </Link>
                ))}
              </div>
            )}
          </Card>
          {reviews.length > 0 && (
            <Card title="Reviewed in" icon="review" flush>
              <div className="list">
                {reviews.map((r) => (
                  <Link key={r.id} to={`${P}/reviews/${r.id}`} className="list-item small">
                    <span className="grow ellipsis">{r.title}</span>
                    <StatusBadge status={r.status} />
                  </Link>
                ))}
              </div>
            </Card>
          )}
          <NotesList title="Notes for this revision" notes={g.notes.filter((n) => n.revisionId === rev.id)} projectId={g.project.id} blockId={block.id} revisionId={rev.id} />
          <LinksPanel refr={{ type: 'revision', id: rev.id }} hint="Link the decision that motivated this revision, or the failure case it fixes." />
          <AttachmentsPanel refr={{ type: 'revision', id: rev.id }} />
          <div>
            <ConfirmButton
              className="btn sm danger"
              confirmText={`Delete ${rev.label} and its results?`}
              onConfirm={() =>
                attempt(async () => {
                  await remove('revision', rev.id);
                  nav(`${P}/b/${block.id}`);
                }, `${rev.label} deleted — children re-parented`)
              }
            >
              <Icon name="trash" /> Delete revision
            </ConfirmButton>
          </div>
        </div>
      </div>
    </div>
  );
}

function Compliance({ rev }: { rev: Revision }) {
  const { g, metrics } = useProject();
  const evals = evaluateRevision(g, rev.id);
  const s = summarize(evals);
  if (evals.length === 0)
    return (
      <Card title="Spec compliance" icon="spec">
        <div className="small muted">
          No specs apply to this block. <Link className="link" to={`/p/${g.project.id}/specs`}>Define specs</Link> to see pass / marginal / fail.
        </div>
      </Card>
    );
  return (
    <Card
      title="Spec compliance"
      icon="spec"
      flush
      actions={
        <span className="row small" style={{ gap: 10 }}>
          <ComplianceDots s={s} />
          {s.mustMet ? <span className="badge pass">all must-specs met</span> : <span className="badge fail">must-specs not met</span>}
        </span>
      }
    >
      <div className="table-wrap">
        <table className="t">
          <thead>
            <tr>
              <th>Metric</th>
              <th>Target</th>
              <th className="r">Worst</th>
              <th className="hide-sm">at</th>
              <th className="r">Margin</th>
              <th className="r hide-sm">Corners</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {evals.map((e) => {
              const m = metrics.get(e.spec.metricKey);
              return (
                <tr key={e.spec.id}>
                  <td>
                    {m?.name ?? e.spec.metricKey} <span className="faint small">{e.spec.priority !== 'must' ? `· ${e.spec.priority}` : ''}</span>
                  </td>
                  <td className="num">
                    {describeTarget(e.spec, m)}
                    {e.spec.condition && <span className="faint small"> @ {e.spec.condition}</span>}
                  </td>
                  <td className={`num r cell-${e.status}`}>{fmtMetric(e.worst, m)}</td>
                  <td className="small faint hide-sm">{e.worst !== null ? e.worstCondition || 'nominal' : ''}</td>
                  <td className={`num r cell-${e.status}`}>{fmtPct(e.margin)}</td>
                  <td className="num r faint hide-sm">{e.checked || ''}</td>
                  <td>
                    <StatusBadge status={e.status} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Params({ rev }: { rev: Revision }) {
  const setParams = (params: DesignParam[]) => attempt(() => update('revision', rev.id, { params }));
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  return (
    <Card title="Design parameters" icon="spec" flush actions={<span className="faint small">sizing, bias, passives — free text</span>}>
      <table className="t">
        <tbody>
          {rev.params.map((p, i) => (
            <tr key={`${i}-${p.name}`}>
              <td style={{ width: '40%' }}>
                <EditText value={p.name} onSave={(n) => setParams(rev.params.map((x, j) => (j === i ? { ...x, name: n } : x)))} ariaLabel="Parameter name" />
              </td>
              <td>
                <EditText className="mono" value={p.value} onSave={(v) => setParams(rev.params.map((x, j) => (j === i ? { ...x, value: v } : x)))} ariaLabel={`${p.name} value`} />
              </td>
              <td style={{ width: 40 }}>
                <button className="btn ghost sm icon" aria-label="Remove parameter" onClick={() => setParams(rev.params.filter((_, j) => j !== i))}>
                  <Icon name="close" />
                </button>
              </td>
            </tr>
          ))}
          <tr>
            <td>
              <input className="small w-full" placeholder="+ name (e.g. M1 W/L)" value={name} onChange={(e) => setName(e.target.value)} aria-label="New parameter name" />
            </td>
            <td>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!name.trim()) return;
                  void setParams([...rev.params, { name: name.trim(), value: value.trim() }]);
                  setName('');
                  setValue('');
                }}
              >
                <input className="small w-full mono" placeholder="value (Enter to add)" value={value} onChange={(e) => setValue(e.target.value)} aria-label="New parameter value" />
              </form>
            </td>
            <td />
          </tr>
        </tbody>
      </table>
    </Card>
  );
}

/** Simulation runs imported into this revision: provenance, source text, undo. */
function SimRuns({ rev }: { rev: Revision }) {
  const runs = useLiveQuery(() => getDB().simRuns.where('revisionId').equals(rev.id).reverse().sortBy('createdAt'), [rev.id]);
  const [viewing, setViewing] = useState<SimRun | null>(null);
  if (!runs?.length) return null;
  return (
    <Card title={`Simulation runs · ${runs.length}`} icon="upload" flush>
      <div className="table-wrap">
        <table className="t">
          <thead>
            <tr>
              <th>Run</th>
              <th className="hide-sm">Source</th>
              <th className="r">Results</th>
              <th className="hide-sm">Corners</th>
              <th className="hide-sm">Imported</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <td>
                  <EditText value={r.name} onSave={(name) => attempt(() => updateSimRun(r.id, { name }))} ariaLabel="Run name" />
                  <div className="tiny faint">
                    {r.simulator} · {r.format}
                    {r.runAt ? ` · simulated ${new Date(r.runAt).toLocaleString()}` : ''}
                  </div>
                  <RunContextEditor run={r} />
                </td>
                <td className="small hide-sm">
                  {r.sources.map((s) => (
                    <div key={s.name} className="mono ellipsis" style={{ maxWidth: 200 }}>{s.name}</div>
                  ))}
                  <button className="btn ghost sm" style={{ height: 20, padding: '0 4px' }} onClick={() => setViewing(r)}>view source</button>
                </td>
                <td className="num r">
                  {r.stats.imported}
                  {r.stats.replaced > 0 && <div className="tiny faint">{r.stats.replaced} replaced</div>}
                  {r.stats.skipped > 0 && <div className="tiny faint">{r.stats.skipped} skipped</div>}
                </td>
                <td className="small hide-sm" style={{ maxWidth: 260 }}>
                  {r.corners.map((c) => c.condition || 'nominal').join(' · ')}
                </td>
                <td className="small faint hide-sm nowrap">{fmtDate(r.createdAt)}</td>
                <td>
                  <ConfirmButton
                    className="btn ghost sm danger"
                    confirmText={`Remove ${r.stats.imported} results?`}
                    onConfirm={() =>
                      attempt(async () => {
                        const rep = await removeSimRun(r.id);
                        toast(`Run removed: ${rep.removed} results deleted${rep.restored ? `, ${rep.restored} earlier results restored` : ''}`);
                      })
                    }
                  >
                    Remove
                  </ConfirmButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {viewing && (
        <Modal title={`Source of “${viewing.name}”`} onClose={() => setViewing(null)} wide>
          <div className="stack">
            {viewing.sources.map((s) => (
              <div key={s.name} className="stack tight">
                <span className="mono small">{s.name}</span>
                <pre className="source">{s.text}</pre>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </Card>
  );
}
