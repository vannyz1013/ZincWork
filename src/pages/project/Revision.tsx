import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { create, createRevision, remove, removeResult, setRevisionParent, update, upsertResult } from '../../db/repo';
import { describeTarget } from '../../domain/compliance';
import { diffParams, metricDeltas } from '../../domain/diff';
import { parseResultsPaste } from '../../domain/paste';
import type { DesignParam, Result, ResultSource, Revision, RevisionStatus } from '../../domain/types';
import { evaluateRevision, useDocTitle } from '../../ui/data';
import { AttachmentsPanel, LinksPanel } from '../../ui/entity';
import { dirArrow, fmtDate, fmtMetric, fmtPct } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { attempt, Card, ConfirmButton, EditArea, EditText, Empty, Modal, QuantityInput, Select, StatusBadge, StatusSelect, toast } from '../../ui/primitives';
import { useProject } from './context';
import { NotesList } from './Design';
import { ComplianceDots } from './Overview';
import { summarize } from '../../domain/compliance';

const REV_STATUSES: RevisionStatus[] = ['draft', 'simulated', 'reviewed', 'accepted', 'rejected', 'superseded'];
const SOURCES: ResultSource[] = ['simulation', 'hand-calc', 'measurement'];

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
          <Results rev={rev} />
          {parent && <VsParent rev={rev} parent={parent} />}
          <Params rev={rev} />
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

function Results({ rev }: { rev: Revision }) {
  const { g, metrics, metricList } = useProject();
  const results = g.results.filter((r) => r.revisionId === rev.id);
  const [paste, setPaste] = useState(false);
  const conditions = useMemo(() => [...new Set(g.results.map((r) => r.condition).filter(Boolean))].sort(), [g.results]);
  // Suggest metrics that have specs but no results yet.
  const specKeys = [...new Set(g.specs.filter((s) => s.blockId === null || s.blockId === rev.blockId).map((s) => s.metricKey))];
  const missing = specKeys.filter((k) => !results.some((r) => r.metricKey === k));
  const [newMetric, setNewMetric] = useState<string>('');
  const [newCond, setNewCond] = useState('TT 27°C');
  const metricForNew = newMetric || missing[0] || metricList[0]?.key || '';
  const sorted = [...results].sort((a, b) => (metrics.get(a.metricKey)?.order ?? 99) - (metrics.get(b.metricKey)?.order ?? 99) || a.condition.localeCompare(b.condition));

  const saveRow = (r: Result, patch: Partial<Result>) => attempt(() => upsertResult({ ...r, ...patch }));

  return (
    <Card
      title="Recorded results"
      icon="tradeoff"
      flush
      actions={
        <button className="btn ghost sm" onClick={() => setPaste(true)}>
          Paste from simulator
        </button>
      }
    >
      <datalist id="conditions">
        {conditions.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      <div className="table-wrap">
        <table className="t">
          <thead>
            <tr>
              <th>Metric</th>
              <th>Condition / corner</th>
              <th className="r">Value</th>
              <th className="hide-sm">Source</th>
              <th className="hide-sm">Note</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => {
              const m = metrics.get(r.metricKey);
              return (
                <tr key={r.id}>
                  <td className="nowrap">
                    {m?.name ?? r.metricKey} <span className="faint">{dirArrow(m)}</span>
                  </td>
                  <td>
                    <EditText value={r.condition} placeholder="nominal" onSave={(condition) => saveRow(r, { condition })} />
                  </td>
                  <td className="r" style={{ width: 150 }}>
                    <QuantityInput className="inline" value={r.value} metric={m} onSave={(v) => (v === null ? attempt(() => removeResult(r.id)) : saveRow(r, { value: v }))} ariaLabel={`${m?.name} value`} />
                  </td>
                  <td className="hide-sm">
                    <Select className="small" value={r.source} options={SOURCES} onChange={(source) => saveRow(r, { source })} />
                  </td>
                  <td className="hide-sm">
                    <EditText value={r.note} placeholder="—" onSave={(note) => saveRow(r, { note })} />
                  </td>
                  <td>
                    <button className="btn ghost sm icon" aria-label="Delete result" title="Delete" onClick={() => attempt(() => removeResult(r.id))}>
                      <Icon name="close" />
                    </button>
                  </td>
                </tr>
              );
            })}
            <tr>
              <td>
                <Select
                  className="small"
                  value={metricForNew}
                  ariaLabel="New result metric"
                  options={metricList.map((m) => ({ value: m.key, label: `${missing.includes(m.key) ? '• ' : ''}${m.name}` }))}
                  onChange={setNewMetric}
                />
              </td>
              <td>
                <input className="small" list="conditions" value={newCond} onChange={(e) => setNewCond(e.target.value)} placeholder="nominal" aria-label="New result condition" />
              </td>
              <td className="r">
                <QuantityInput
                  key={`${metricForNew}-${results.length}`}
                  className="small"
                  value={null}
                  metric={metrics.get(metricForNew)}
                  ariaLabel="New result value"
                  placeholder={`value ${metrics.get(metricForNew)?.unit ?? ''}`}
                  onSave={(v) => {
                    if (v === null) return;
                    void attempt(async () => {
                      await upsertResult({ projectId: g.project.id, revisionId: rev.id, metricKey: metricForNew, value: v, condition: newCond.trim(), source: 'simulation', note: '' });
                      setNewMetric('');
                    });
                  }}
                />
              </td>
              <td colSpan={3} className="faint small hide-sm">
                Enter to add · SI prefixes: 20M, 450u, 2.2p
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      {missing.length > 0 && (
        <div className="small faint" style={{ padding: '8px 16px', borderTop: '1px solid var(--line)' }}>
          Specs without results here: {missing.map((k) => metrics.get(k)?.name ?? k).join(', ')}
        </div>
      )}
      {paste && <PasteResults rev={rev} onClose={() => setPaste(false)} />}
    </Card>
  );
}

function PasteResults({ rev, onClose }: { rev: Revision; onClose: () => void }) {
  const { g, metrics, metricList } = useProject();
  const [text, setText] = useState('');
  const [cond, setCond] = useState('TT 27°C');
  const parsed = parseResultsPaste(text, metricList, cond.trim());
  const commit = () =>
    attempt(async () => {
      for (const r of parsed.rows) {
        await upsertResult({ projectId: g.project.id, revisionId: rev.id, metricKey: r.metricKey, value: r.value, condition: r.condition, source: 'simulation', note: '' });
      }
      toast(`${parsed.rows.length} results added to ${rev.label}`);
      onClose();
    });
  return (
    <Modal
      title={`Paste results into ${rev.label}`}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={parsed.rows.length === 0} onClick={commit}>
            Add {parsed.rows.length} results
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="small muted">
          One result per line: <span className="mono">gbw = 20.8M</span> (.meas style), <span className="mono">Phase margin, 61.5, SS 125°C</span> (CSV), or tab-separated columns
          copied from a spreadsheet. Metric names or keys both work.
        </p>
        <label className="field">
          <span>Default condition (used when a line has none)</span>
          <input value={cond} onChange={(e) => setCond(e.target.value)} />
        </label>
        <textarea className="mono" rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder={'gbw = 2.08e7\nphase_margin = 66\npower = 470u'} autoFocus />
        {(parsed.rows.length > 0 || parsed.errors.length > 0) && (
          <div className="card" style={{ maxHeight: 200, overflowY: 'auto' }}>
            <table className="t">
              <tbody>
                {parsed.rows.map((r) => (
                  <tr key={r.line}>
                    <td className="faint num">{r.line}</td>
                    <td>{metrics.get(r.metricKey)?.name}</td>
                    <td className="num r">{fmtMetric(r.value, metrics.get(r.metricKey), 4)}</td>
                    <td className="small faint">{r.condition || 'nominal'}</td>
                  </tr>
                ))}
                {parsed.errors.map((e) => (
                  <tr key={e.line}>
                    <td className="faint num">{e.line}</td>
                    <td colSpan={3} className="small" style={{ color: 'var(--fail)' }}>
                      {e.reason}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Modal>
  );
}

function VsParent({ rev, parent }: { rev: Revision; parent: Revision }) {
  const { g, metricList } = useProject();
  const P = `/p/${g.project.id}`;
  const params = diffParams(parent.params, rev.params);
  const deltas = metricDeltas(
    metricList,
    g.results.filter((r) => r.revisionId === parent.id),
    g.results.filter((r) => r.revisionId === rev.id),
  );
  return (
    <Card
      title={
        <h2>
          Compared with <Link className="link" to={`${P}/r/${parent.id}`}>{parent.label}</Link>
        </h2>
      }
      icon="compare"
      flush
    >
      <div className="grid-2" style={{ gap: 0 }}>
        <div style={{ borderRight: '1px solid var(--line)' }}>
          <div className="upper" style={{ padding: '10px 16px 4px' }}>
            Parameter changes
          </div>
          {params.length === 0 ? (
            <div className="small faint" style={{ padding: '4px 16px 12px' }}>
              No parameter changes recorded.
            </div>
          ) : (
            <table className="t">
              <tbody>
                {params.map((c) => (
                  <tr key={c.name}>
                    <td className="small">{c.name}</td>
                    <td className="num small faint" style={{ textDecoration: c.kind === 'removed' ? 'line-through' : undefined }}>
                      {c.before ?? '—'}
                    </td>
                    <td className="num small">{c.after ?? <span className="faint">removed</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div>
          <div className="upper" style={{ padding: '10px 16px 4px' }}>
            Nominal metric deltas
          </div>
          {deltas.length === 0 ? (
            <div className="small faint" style={{ padding: '4px 16px 12px' }}>
              No results to compare.
            </div>
          ) : (
            <table className="t">
              <tbody>
                {deltas.map((d) => (
                  <tr key={d.metric.key}>
                    <td className="small">{d.metric.name}</td>
                    <td className="num small faint r">{fmtMetric(d.before, d.metric)}</td>
                    <td className="num small r">{fmtMetric(d.after, d.metric)}</td>
                    <td className={`num small r ${d.verdict === 'better' ? 'cell-pass' : d.verdict === 'worse' ? 'cell-fail' : ''}`}>{fmtPct(d.relative)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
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
