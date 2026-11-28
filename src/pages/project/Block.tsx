import { Link, useNavigate, useParams } from 'react-router-dom';
import { createRevision, remove, update } from '../../db/repo';
import { evaluateSpec, specsForBlock, summarize, worstValue, nominalValue, describeTarget } from '../../domain/compliance';
import { lineage } from '../../domain/diff';
import { BLOCK_KINDS, type BlockStatus, type Revision } from '../../domain/types';
import { TrendChart } from '../../ui/charts';
import { currentRevision, evaluateRevision, projectNominal, useDocTitle } from '../../ui/data';
import { AttachmentsPanel, LinksPanel } from '../../ui/entity';
import { fmtDate, fmtMetric } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { attempt, Card, ConfirmButton, EditArea, EditText, Empty, Select, StatusBadge, StatusSelect } from '../../ui/primitives';
import { useProject } from './context';
import { NotesList } from './Design';
import { ComplianceDots } from './Overview';

const BLOCK_STATUSES: BlockStatus[] = ['exploring', 'in-design', 'frozen', 'abandoned'];

/** Depth-first ordering of a revision forest, oldest first. */
export function revisionTree(revs: Revision[]): { rev: Revision; depth: number }[] {
  const ids = new Set(revs.map((r) => r.id));
  const kids = new Map<string | null, Revision[]>();
  for (const r of revs) {
    const parent = r.parentId && ids.has(r.parentId) ? r.parentId : null;
    kids.set(parent, [...(kids.get(parent) ?? []), r]);
  }
  for (const list of kids.values()) list.sort((a, b) => a.createdAt - b.createdAt);
  const out: { rev: Revision; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    for (const r of kids.get(parent) ?? []) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push({ rev: r, depth });
      walk(r.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export function BlockPage() {
  const { bid } = useParams();
  const { g, metrics } = useProject();
  const nav = useNavigate();
  const b = g.blocks.find((x) => x.id === bid);
  useDocTitle(b?.name);
  if (!b) return <div className="page"><Empty title="Block not found" /></div>;
  const P = `/p/${g.project.id}`;
  const revs = g.revisions.filter((r) => r.blockId === b.id);
  const tree = revisionTree(revs);
  const cur = currentRevision(g, b.id);
  const specs = specsForBlock(g.specs, b.id).sort((x, y) => (metrics.get(x.metricKey)?.order ?? 99) - (metrics.get(y.metricKey)?.order ?? 99));
  const ordered = [...revs].sort((a, c) => a.createdAt - c.createdAt);
  const chain = cur ? lineage(cur, revs).reverse() : [];
  const nominal = projectNominal(g);
  const save = (patch: Parameters<typeof update<'block'>>[2]) => attempt(() => update('block', b.id, patch));

  const newRevision = (parent?: Revision) =>
    attempt(async () => {
      const r = await createRevision({ projectId: g.project.id, blockId: b.id, parentId: parent?.id ?? null });
      nav(`${P}/r/${r.id}`);
    });

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <div className="row">
            <Select value={b.kind} options={BLOCK_KINDS.includes(b.kind as (typeof BLOCK_KINDS)[number]) ? BLOCK_KINDS : [b.kind, ...BLOCK_KINDS]} onChange={(kind) => save({ kind })} ariaLabel="Block kind" className="small" />
            <StatusSelect value={b.status} options={BLOCK_STATUSES} onChange={(status) => save({ status })} />
          </div>
          <EditText className="h1" value={b.name} onSave={(name) => name.trim() && save({ name })} ariaLabel="Block name" />
          <EditArea className="muted" value={b.description} placeholder="Topology and the job this block does" onSave={(description) => save({ description })} minRows={1} />
        </div>
        <Link className="btn" to={`/tradeoffs?project=${g.project.id}&block=${b.id}`}>
          <Icon name="tradeoff" /> Compare revisions
        </Link>
        <button className="btn primary" onClick={() => newRevision(cur)}>
          <Icon name="plus" /> New revision{cur ? ` from ${cur.label}` : ''}
        </button>
      </div>

      <div className="grid-main">
        <div className="stack loose">
          <Card title="Revision lineage" icon="revision" flush actions={<span className="faint small">{revs.length} revisions</span>}>
            {tree.length === 0 ? (
              <Empty icon="revision" title="No revisions" action={<button className="btn" onClick={() => newRevision()}>Create R1</button>} />
            ) : (
              <div className="tree">
                {tree.map(({ rev, depth }) => {
                  const s = summarize(evaluateRevision(g, rev.id));
                  return (
                    <Link key={rev.id} to={`${P}/r/${rev.id}`} className="tree-node">
                      <span className="tree-indent">
                        {Array.from({ length: depth }, (_, i) => (
                          <i key={i} className={i === depth - 1 ? 'elbow' : ''} />
                        ))}
                      </span>
                      <span className="rev-label">{rev.label}</span>
                      <span className="grow ellipsis">{rev.title || <span className="faint">untitled</span>}</span>
                      {rev.id === cur?.id && <span className="badge accent">current</span>}
                      {s.total > 0 && <ComplianceDots s={s} />}
                      <StatusBadge status={rev.status} />
                      <span className="faint tiny nowrap hide-sm" style={{ width: 80, textAlign: 'right' }}>
                        {fmtDate(rev.createdAt)}
                      </span>
                    </Link>
                  );
                })}
              </div>
            )}
          </Card>

          {specs.length > 0 && ordered.length > 0 && (
            <Card title="Spec × revision matrix" icon="spec" flush actions={<span className="faint small">worst corner per cell</span>}>
              <div className="table-wrap">
                <table className="t">
                  <thead>
                    <tr>
                      <th>Spec</th>
                      <th>Target</th>
                      {ordered.map((r) => (
                        <th key={r.id} className="r">
                          <Link to={`${P}/r/${r.id}`} className="link" style={{ opacity: r.status === 'rejected' ? 0.6 : 1 }}>
                            {r.label}
                          </Link>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {specs.map((s) => {
                      const m = metrics.get(s.metricKey);
                      return (
                        <tr key={s.id}>
                          <td className="nowrap">{m?.name ?? s.metricKey}</td>
                          <td className="num faint">{describeTarget(s, m)}</td>
                          {ordered.map((r) => {
                            const e = evaluateSpec(
                              s,
                              g.results.filter((x) => x.revisionId === r.id),
                            );
                            return (
                              <td key={r.id} className={`num r cell-${e.status}`} title={e.worstCondition}>
                                {e.worst === null ? <span className="faint">·</span> : fmtMetric(e.worst, m)}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {specs.length > 0 && chain.length > 1 && (
            <Card title={`Trends along ${chain.map((r) => r.label).join(' → ')}`} icon="tradeoff">
              <div className="legend" style={{ marginBottom: 8 }}>
                <span title={nominal.reason}>
                  <span className="dot accent" /> nominal{nominal.condition ? ` (${nominal.condition})` : ''}
                </span>
                <span>
                  <span className="dot" /> worst corner
                </span>
                <span>
                  <svg width="18" height="6">
                    <line x1="0" x2="18" y1="3" y2="3" className="bound" stroke="var(--marginal)" strokeDasharray="5 4" />
                  </svg>
                  spec bound
                </span>
              </div>
              <div className="grid-3">
                {[...new Set(specs.map((s) => s.metricKey))].map((key) => {
                  const m = metrics.get(key);
                  if (!m) return null;
                  const ss = specs.filter((s) => s.metricKey === key);
                  return (
                    <div key={key}>
                      <div className="small" style={{ marginBottom: 2 }}>
                        {m.name}
                      </div>
                      <TrendChart
                        metric={m}
                        bounds={ss.flatMap((s) => [s.min, s.max])}
                        points={chain.map((r) => {
                          const rs = g.results.filter((x) => x.revisionId === r.id);
                          return { label: r.label, value: nominalValue(rs, key, nominal.condition)?.value ?? null, worst: worstValue(rs, key, m.direction, nominal.condition)?.value ?? null };
                        })}
                      />
                    </div>
                  );
                })}
              </div>
            </Card>
          )}
        </div>

        <div className="stack">
          <NotesList title="Notes & calculations" notes={g.notes.filter((n) => n.blockId === b.id)} projectId={g.project.id} blockId={b.id} />
          <Card title="Issues" icon="issue" flush actions={<Link className="btn ghost sm" to={`${P}/issues?block=${b.id}`}>All</Link>}>
            {g.issues.filter((i) => i.blockId === b.id).length === 0 ? (
              <div className="empty small">No issues recorded for this block.</div>
            ) : (
              <div className="list">
                {g.issues
                  .filter((i) => i.blockId === b.id)
                  .sort((a, c) => c.updatedAt - a.updatedAt)
                  .map((i) => (
                    <Link key={i.id} to={`${P}/issues/${i.id}`} className="list-item small">
                      <span className={`dot ${i.status === 'resolved' ? 'pass' : i.status === 'open' ? 'fail' : 'marginal'}`} />
                      <span className="grow ellipsis">{i.title}</span>
                    </Link>
                  ))}
              </div>
            )}
          </Card>
          <Card title="Decisions" icon="decision" flush>
            {g.decisions.filter((d) => d.blockId === b.id).length === 0 ? (
              <div className="empty small">No decisions for this block yet.</div>
            ) : (
              <div className="list">
                {g.decisions
                  .filter((d) => d.blockId === b.id)
                  .map((d) => (
                    <Link key={d.id} to={`${P}/decisions/${d.id}`} className="list-item small">
                      <span className="grow ellipsis">{d.title}</span>
                      <StatusBadge status={d.status} />
                    </Link>
                  ))}
              </div>
            )}
          </Card>
          <LinksPanel refr={{ type: 'block', id: b.id }} hint="Link failure cases this block must be checked against." />
          <AttachmentsPanel refr={{ type: 'block', id: b.id }} />
          <div>
            <ConfirmButton
              className="btn sm danger"
              confirmText="Delete block and all its revisions?"
              onConfirm={() =>
                attempt(async () => {
                  await remove('block', b.id);
                  nav(`${P}/design`);
                }, 'Block deleted')
              }
            >
              <Icon name="trash" /> Delete block
            </ConfirmButton>
          </div>
        </div>
      </div>
    </div>
  );
}
