import { Link, useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { create, remove, update } from '../../db/repo';
import { describeTarget, summarize } from '../../domain/compliance';
import { sameCorner } from '../../domain/corners';
import { PROJECT_PHASES, type ProjectStatus } from '../../domain/types';
import { blockCompliance, currentRevision, evaluateRevision, projectConditions, projectNominal, useDocTitle } from '../../ui/data';
import { AttachmentsPanel, LinksPanel } from '../../ui/entity';
import { fmtDate, fmtMetric, fmtPct, todayISO } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { attempt, Card, ConfirmButton, DangerButton, EditArea, EditText, Empty, Select, StatusBadge, StatusSelect, TagsInput } from '../../ui/primitives';
import { useProject } from './context';

const STATUSES: ProjectStatus[] = ['active', 'on-hold', 'completed', 'archived'];

export function Overview() {
  const { g } = useProject();
  const p = g.project;
  const nav = useNavigate();
  useDocTitle(p.name);
  const save = (patch: Parameters<typeof update<'project'>>[2]) => attempt(() => update('project', p.id, patch));
  const phaseIdx = PROJECT_PHASES.indexOf(p.phase);

  const openIssues = g.issues.filter((i) => i.status === 'open' || i.status === 'investigating');
  const openAssumptions = g.notes.filter((n) => n.kind === 'assumption' && n.assumption === 'open');
  const invalidated = g.notes.filter((n) => n.kind === 'assumption' && n.assumption === 'invalidated');
  const openFindings = g.findings.filter((f) => f.status === 'open');

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <div className="row">
            <EditText className="code-tag mono" inline={false} value={p.code} onSave={(code) => save({ code: code.toUpperCase().slice(0, 8) })} ariaLabel="Project code" />
            <StatusSelect value={p.status} options={STATUSES} onChange={(status) => save({ status })} />
          </div>
          <EditText className="h1" value={p.name} onSave={(name) => name.trim() && save({ name })} ariaLabel="Project name" />
          <EditText className="muted" value={p.technology} placeholder="Technology / process" onSave={(technology) => save({ technology })} />
        </div>
      </div>

      <div className="grid-main">
        <div className="stack loose">
          <Card>
            <div className="stack">
              <EditArea value={p.summary} placeholder="Goal: what must this circuit do, and what makes it hard?" onSave={(summary) => save({ summary })} />
              <div>
                <div className="row between" style={{ marginBottom: 6 }}>
                  <span className="upper">Lifecycle</span>
                  <Select value={p.phase} options={PROJECT_PHASES} onChange={(phase) => save({ phase })} ariaLabel="Phase" />
                </div>
                <div className="phase-track">
                  {PROJECT_PHASES.map((ph, i) => (
                    <button
                      key={ph}
                      title={ph}
                      aria-label={`Set phase ${ph}`}
                      className={`seg-step ${i < phaseIdx ? 'done' : i === phaseIdx ? 'now' : ''}`}
                      style={{ border: 0, cursor: 'pointer', height: 6 }}
                      onClick={() => save({ phase: ph })}
                    />
                  ))}
                </div>
                <div className="row between tiny faint" style={{ marginTop: 4 }}>
                  <span>{PROJECT_PHASES[0]}</span>
                  <span>{PROJECT_PHASES[PROJECT_PHASES.length - 1]}</span>
                </div>
              </div>
              <TagsInput tags={p.tags} onChange={(tags) => save({ tags })} />
              <NominalCornerSetting />
            </div>
          </Card>

          <SpecStatus />

          <Card
            title="Blocks"
            icon="block"
            flush
            actions={
              <Link className="btn ghost sm" to={`/p/${p.id}/design`}>
                Design workspace <Icon name="arrowRight" />
              </Link>
            }
          >
            {g.blocks.length === 0 ? (
              <Empty icon="block" title="No design blocks yet" action={<Link className="btn" to={`/p/${p.id}/design`}>Add a block</Link>}>
                Split the design into blocks (OTA, bias, reference…). Each block carries its own revision history.
              </Empty>
            ) : (
              <div className="list">
                {g.blocks.map((b) => {
                  const bc = blockCompliance(g, b.id);
                  return (
                    <Link key={b.id} to={`/p/${p.id}/b/${b.id}`} className="list-item">
                      <Icon name="block" className="faint" />
                      <div className="grow">
                        <div className="row">
                          <strong>{b.name}</strong>
                          <span className="faint small">{b.kind}</span>
                        </div>
                      </div>
                      {bc && (
                        <span className="row small" title="Current revision vs specs">
                          <span className="rev-label">{bc.rev.label}</span>
                          <ComplianceDots s={bc.summary} />
                        </span>
                      )}
                      <StatusBadge status={b.status} />
                    </Link>
                  );
                })}
              </div>
            )}
          </Card>

          <Card
            title="Needs attention"
            icon="issue"
            flush
            actions={
              <Link className="btn ghost sm" to={`/p/${p.id}/issues`}>
                All issues
              </Link>
            }
          >
            {openIssues.length + openFindings.length + invalidated.length === 0 ? (
              <div className="empty small">Nothing open. Good place to be.</div>
            ) : (
              <div className="list">
                {invalidated.map((n) => (
                  <Link key={n.id} to={`/p/${p.id}/n/${n.id}`} className="list-item">
                    <StatusBadge status="invalidated" />
                    <span className="grow ellipsis">Assumption: {n.title}</span>
                  </Link>
                ))}
                {openIssues.map((i) => (
                  <Link key={i.id} to={`/p/${p.id}/issues/${i.id}`} className="list-item">
                    <StatusBadge status={i.severity} />
                    <span className="grow ellipsis">{i.title}</span>
                    <StatusBadge status={i.status} />
                  </Link>
                ))}
                {openFindings.map((f) => (
                  <Link key={f.id} to={`/p/${p.id}/reviews/${f.reviewId}`} className="list-item">
                    <span className="badge outline">{f.kind}</span>
                    <span className="grow ellipsis">{f.text}</span>
                    {f.due && <span className="faint small num">{fmtDate(f.due)}</span>}
                  </Link>
                ))}
              </div>
            )}
          </Card>
        </div>

        <div className="stack">
          <Milestones />
          <Card title="Open assumptions" icon="assumption" flush>
            {openAssumptions.length === 0 ? (
              <div className="empty small">No unvalidated assumptions. Record them as notes of kind “assumption” so they don’t hide in your head.</div>
            ) : (
              <div className="list">
                {openAssumptions.map((n) => (
                  <Link key={n.id} to={`/p/${p.id}/n/${n.id}`} className="list-item small">
                    <Icon name="assumption" className="faint" />
                    <span className="grow">{n.title}</span>
                  </Link>
                ))}
              </div>
            )}
          </Card>
          <Card title="Decisions" icon="decision" flush>
            {g.decisions.length === 0 ? (
              <div className="empty small">No decisions recorded.</div>
            ) : (
              <div className="list">
                {[...g.decisions]
                  .sort((a, b) => b.date.localeCompare(a.date))
                  .slice(0, 5)
                  .map((d) => (
                    <Link key={d.id} to={`/p/${p.id}/decisions/${d.id}`} className="list-item small">
                      <span className="grow">{d.title}</span>
                      <StatusBadge status={d.status} />
                    </Link>
                  ))}
              </div>
            )}
          </Card>
          <LinksPanel refr={{ type: 'project', id: p.id }} title="Linked knowledge" hint="Link failure cases from the library that this project must not repeat." />
          <AttachmentsPanel refr={{ type: 'project', id: p.id }} />
          <Card title="Danger zone">
            <div className="stack tight small">
              <span className="muted">Deleting removes all blocks, revisions, results, issues, reviews and notes. Failure cases are kept in the library.</span>
              <div>
                <DangerButton
                  label={
                    <>
                      <Icon name="trash" /> Delete project
                    </>
                  }
                  title={`Delete ${p.name}?`}
                  word={p.code || 'DELETE'}
                  confirmLabel="Delete project permanently"
                  consequence={
                    <div className="stack tight">
                      <span>
                        This permanently removes {g.blocks.length} blocks, {g.revisions.length} revisions, {g.results.length} results, {g.issues.length} issues,{' '}
                        {g.reviews.length} reviews and {g.notes.length} notes. It cannot be undone except by restoring a backup.
                      </span>
                      <span className="muted">Failure cases from this project stay in the library. To keep everything but hide it, set the status to “archived” instead.</span>
                    </div>
                  }
                  onConfirm={() =>
                    attempt(async () => {
                      await remove('project', p.id);
                      nav('/');
                    }, 'Project deleted')
                  }
                />
              </div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

function SpecStatus() {
    const { g, metrics } = useProject();
    const p = g.project;
    const nav = useNavigate();
    const rows = g.blocks.flatMap((b) => {
      const rev = currentRevision(g, b.id);
      return rev ? evaluateRevision(g, rev.id).map((e) => ({ e, b, rev })) : [];
    });
    const s = summarize(rows.map((r) => r.e));
    return (
      <Card
        title="Spec compliance"
        icon="spec"
        flush
        actions={
          <>
            {s.total > 0 && <ComplianceDots s={s} />}
            <Link className="btn ghost sm" to={`/p/${p.id}/specs`}>
              Edit specs
            </Link>
          </>
        }
      >
        {g.specs.length === 0 ? (
          <Empty icon="spec" title="No specifications" action={<Link className="btn" to={`/p/${p.id}/specs`}>Define specs</Link>}>
            Specs turn recorded results into pass / marginal / fail. Every corner you record is checked; the worst one governs.
          </Empty>
        ) : rows.length === 0 ? (
          <div className="empty small">Specs defined, but no revisions with results yet.</div>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Metric</th>
                  <th>Target</th>
                  <th className="r">Worst case</th>
                  <th className="hide-sm">Corner</th>
                  <th className="r">Margin</th>
                  <th>Block · rev</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map(({ e, b, rev }) => {
                  const m = metrics.get(e.spec.metricKey);
                  return (
                    <tr key={`${e.spec.id}-${b.id}`} className="clickable" onClick={() => nav(`/p/${p.id}/r/${rev.id}`)}>
                      <td>
                        {m?.name ?? e.spec.metricKey}
                        {e.spec.priority !== 'must' && <span className="faint small"> · {e.spec.priority}</span>}
                      </td>
                      <td className="num">{describeTarget(e.spec, m)}</td>
                      <td className={`num r cell-${e.status}`}>{fmtMetric(e.worst, m)}</td>
                      <td className="small faint hide-sm">{e.worstCondition || (e.worst !== null ? 'nominal' : '')}</td>
                      <td className={`num r cell-${e.status}`}>{fmtPct(e.margin)}</td>
                      <td className="small">
                        {b.name} · <span className="rev-label">{rev.label}</span>
                      </td>
                      <td>
                        <StatusBadge status={e.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    );
  }

function Milestones() {
    const { g } = useProject();
    const p = g.project;
    const [title, setTitle] = useState('');
    const ms = [...g.milestones].sort((a, b) => Number(a.done) - Number(b.done) || (a.due || '9').localeCompare(b.due || '9'));
    const done = g.milestones.filter((m) => m.done).length;
    const today = todayISO();
    return (
      <Card title="Milestones" icon="milestone" flush actions={g.milestones.length > 0 && <span className="faint small num">{done}/{g.milestones.length}</span>}>
        {g.milestones.length > 0 && (
          <div className="progress" style={{ margin: '0 16px', marginTop: 10 }}>
            <div style={{ width: `${(done / g.milestones.length) * 100}%` }} />
          </div>
        )}
        <div className="list" style={{ marginTop: 4 }}>
          {ms.map((m) => (
            <div key={m.id} className="list-item" style={{ padding: '6px 16px' }}>
              <input type="checkbox" checked={m.done} aria-label={`Done: ${m.title}`} onChange={(e) => attempt(() => update('milestone', m.id, { done: e.target.checked, doneAt: e.target.checked ? Date.now() : null }))} />
              <EditText className={`small ${m.done ? 'faint' : ''}`} value={m.title} onSave={(t) => attempt(() => update('milestone', m.id, { title: t }))} />
              <input
                type="date"
                className="small num"
                style={{ width: 142, padding: '1px 4px', color: !m.done && m.due && m.due < today ? 'var(--fail)' : undefined }}
                value={m.due}
                aria-label="Due date"
                onChange={(e) => attempt(() => update('milestone', m.id, { due: e.target.value }))}
              />
              <ConfirmButton className="btn ghost sm icon" confirmText="✓" title="Delete milestone" onConfirm={() => attempt(() => remove('milestone', m.id))}>
                <Icon name="close" />
              </ConfirmButton>
            </div>
          ))}
        </div>
        <form
          style={{ padding: '8px 16px 12px' }}
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim()) return;
            void attempt(() => create('milestone', { projectId: p.id, title: title.trim(), due: '', done: false, doneAt: null }));
            setTitle('');
          }}
        >
          <input className="w-full small" placeholder="+ Add milestone (Enter)" value={title} onChange={(e) => setTitle(e.target.value)} />
        </form>
      </Card>
    );
}

export function ComplianceDots({ s }: { s: { pass: number; marginal: number; fail: number; noData: number } }) {
  return (
    <span className="row small num" style={{ gap: 5 }} title={`${s.pass} pass · ${s.marginal} marginal · ${s.fail} fail · ${s.noData} no data`}>
      {s.pass > 0 && (
        <>
          <span className="dot pass" />
          {s.pass}
        </>
      )}
      {s.marginal > 0 && (
        <>
          <span className="dot marginal" />
          {s.marginal}
        </>
      )}
      {s.fail > 0 && (
        <>
          <span className="dot fail" />
          {s.fail}
        </>
      )}
      {s.noData > 0 && (
        <>
          <span className="dot" />
          {s.noData}
        </>
      )}
    </span>
  );
}

/**
 * The project's nominal corner: which recorded corner "nominal" means in revision
 * deltas, Trade-off Studio and trend charts. Explicit, because a project usually
 * records several TT corners (temperatures, supplies) and none of them is obviously it.
 */
export function NominalCornerSetting() {
  const { g } = useProject();
  const p = g.project;
  const nominal = projectNominal(g);
  const corners = projectConditions(g);
  const configured = p.nominalCondition?.trim() ?? '';
  const options = [
    { value: '', label: nominal.source === 'auto' ? `Not set — using ${nominal.condition}` : 'Not set' },
    ...[...new Set([...(configured ? [configured] : []), ...corners])].map((c) => ({ value: c, label: c })),
  ];
  const tone = nominal.source === 'none' && corners.length > 0 ? 'var(--marginal)' : undefined;
  return (
    <div className="stack tight">
      <div className="row between wrap">
        <span className="upper">Nominal corner</span>
        <Select
          className="small"
          value={configured}
          ariaLabel="Nominal corner"
          options={options}
          onChange={(v) => attempt(() => update('project', p.id, { nominalCondition: v }))}
        />
      </div>
      <span className="tiny" style={{ color: tone }}>
        {nominal.source === 'configured' && !corners.some((c) => sameCorner(c, configured)) ? (
          <span style={{ color: 'var(--marginal)' }}>No result is recorded at {configured} yet — nominal values will be empty until there is.</span>
        ) : (
          <span className={tone ? '' : 'faint'}>{nominal.reason}. Used for nominal deltas, Trade-off Studio and trends.</span>
        )}
      </span>
    </div>
  );
}
