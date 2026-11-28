import { useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { specsForBlock } from '../domain/compliance';
import { buildComparison, relativeDelta, valueStatus } from '../domain/tradeoff';
import { compareMetric, isHiddenRegression } from '../domain/compare';
import { pareto } from '../domain/pareto';
import type { MetricDef, Revision } from '../domain/types';
import { ScatterChart, type ScatterPoint } from '../ui/charts';
import { currentRevision, projectNominal, useDocTitle, useMetrics, useProjectGraph, useProjects } from '../ui/data';
import { dirArrow, fmtMetric, fmtPct } from '../ui/format';
import { Icon } from '../ui/icons';
import { Card, Empty, Select, StatusBadge } from '../ui/primitives';


export function Tradeoff() {
  useDocTitle('Trade-off Studio');
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const projects = useProjects();
  const { list: metricList, map: metrics } = useMetrics();
  const projectId = sp.get('project') ?? projects?.[0]?.id;
  const g = useProjectGraph(projectId);
  const blockId = sp.get('block') ?? g?.blocks[0]?.id;
  const set = (patch: Record<string, string | null>) => {
    const n = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '') n.delete(k);
      else n.set(k, v);
    }
    setSp(n, { replace: true });
  };

  const model = useMemo(() => {
    if (!g || !blockId) return null;
    const allRevs = g.revisions.filter((r) => r.blockId === blockId).sort((a, b) => a.createdAt - b.createdAt);
    const excluded = new Set((sp.get('hide') ?? '').split(',').filter(Boolean));
    const revs = allRevs.filter((r) => !excluded.has(r.id));
    const specs = specsForBlock(g.specs, blockId);
    const objParam = sp.get('obj');
    const useWorst = sp.get('basis') === 'worst';
    const nominal = projectNominal(g);
    // Columns come from all of the block's revisions so excluding one doesn't reshuffle the table.
    const columnsFrom = buildComparison({ revisions: allRevs, results: g.results, specs, metrics: metricList, basis: 'nominal', objectiveKeys: [] }).columns;
    const cmp = buildComparison({
      revisions: revs,
      results: g.results,
      specs,
      metrics: columnsFrom,
      basis: useWorst ? 'worst' : 'nominal',
      objectiveKeys: objParam !== null ? objParam.split(',').filter(Boolean) : null,
      nominal: nominal.condition,
    });
    const value = (rev: Revision, m: MetricDef) => cmp.values.get(rev.id)?.get(m.key) ?? null;
    // Colour follows the value on screen (nominal or worst corner), not a hidden corner.
    const statusOf = (rev: Revision, m: MetricDef) => valueStatus(value(rev, m), m.key, specs);
    // Corner-by-corner check against the baseline: the single number shown can hide a regression at a corner.
    const resultsOf = (id: string) => g.results.filter((x) => x.revisionId === id);
    const cornerCheck = (rev: Revision, base: Revision, m: MetricDef) =>
      compareMetric(m, { before: resultsOf(base.id), after: resultsOf(rev.id), metrics: metricList, specs, nominal: nominal.condition, beforeLabel: base.label, afterLabel: rev.label });
    return { allRevs, revs, excluded, specs, cols: columnsFrom, objectives: cmp.objectives, objKeys: cmp.objectiveKeys, points: [...cmp.values].map(([id, v]) => ({ id, values: Object.fromEntries(v) })), front: cmp.front, value, statusOf, useWorst, nominal, cornerCheck };
  }, [g, blockId, sp, metricList]);

  if (projects === undefined) return null;
  if (projects.length === 0)
    return (
      <div className="page">
        <Card>
          <Empty icon="tradeoff" title="Nothing to compare yet" action={<Link className="btn primary" to="/">Go to Portfolio</Link>}>
            Trade-off Studio compares the recorded results of a block’s revisions. Create a project and record a few iterations first.
          </Empty>
        </Card>
      </div>
    );

  const block = g?.blocks.find((b) => b.id === blockId);
  const baseId = sp.get('base') ?? (g && blockId ? currentRevision(g, blockId)?.id : undefined);
  const base = model?.revs.find((r) => r.id === baseId);
  const xKey = sp.get('x') ?? model?.objKeys.find((k) => metrics.get(k)?.direction === 'min') ?? model?.cols[0]?.key;
  const yKey = sp.get('y') ?? model?.objKeys.find((k) => k !== xKey && metrics.get(k)?.direction === 'max') ?? model?.cols.find((m) => m.key !== xKey)?.key;
  const xM = xKey ? metrics.get(xKey) : undefined;
  const yM = yKey ? metrics.get(yKey) : undefined;

  let scatter: { points: ScatterPoint[]; front: string[] } | null = null;
  if (model && xM && yM && xM.direction !== 'none' && yM.direction !== 'none') {
    const pts = model.points.filter((p) => p.values[xM.key] != null && p.values[yM.key] != null);
    const f2 = pareto(pts, [
      { key: xM.key, direction: xM.direction },
      { key: yM.key, direction: yM.direction },
    ]);
    scatter = {
      front: [...f2.front],
      points: pts.map((p) => {
        const rev = model.revs.find((r) => r.id === p.id)!;
        return {
          id: p.id,
          label: rev.label,
          x: p.values[xM.key] as number,
          y: p.values[yM.key] as number,
          tone: rev.status === 'rejected' ? 'rejected' : f2.front.has(p.id) ? 'front' : 'dominated',
          title: `${rev.label} ${rev.title}`,
        };
      }),
    };
  }

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Trade-off Studio</h1>
          <span className="muted">Compare a block’s revisions on recorded data, see what each change bought and cost, and find the Pareto front.</span>
        </div>
      </div>

      <div className="row wrap" style={{ marginBottom: 16 }}>
        <Select
          value={projectId ?? ''}
          ariaLabel="Project"
          options={projects.map((p) => ({ value: p.id, label: `${p.code} · ${p.name}` }))}
          onChange={(v) => set({ project: v, block: null, base: null, x: null, y: null, obj: null, hide: null })}
        />
        {g && g.blocks.length > 0 && (
          <Select
            value={blockId ?? ''}
            ariaLabel="Block"
            options={g.blocks.map((b) => ({ value: b.id, label: b.name }))}
            onChange={(v) => set({ block: v, base: null, x: null, y: null, obj: null, hide: null })}
          />
        )}
        <div className="seg" title="Value used per revision">
          <button className={!model?.useWorst ? 'on' : ''} onClick={() => set({ basis: null })} title={model?.nominal.reason}>
            Nominal{model?.nominal.condition ? ` · ${model.nominal.condition}` : ''}
          </button>
          <button className={model?.useWorst ? 'on' : ''} onClick={() => set({ basis: 'worst' })}>
            Worst corner
          </button>
        </div>
        {block && g && (
          <Link className="btn ghost sm" to={`/p/${g.project.id}/b/${block.id}`}>
            Open block <Icon name="arrowRight" />
          </Link>
        )}
      </div>

      {!g || !block || !model ? (
        <Card>
          <Empty icon="block" title="This project has no blocks yet" />
        </Card>
      ) : model.allRevs.length < 2 || model.cols.length === 0 ? (
        <Card>
          <Empty icon="tradeoff" title="Not enough data to compare" action={<Link className="btn" to={`/p/${g.project.id}/b/${block.id}`}>Go to {block.name}</Link>}>
            Record results for at least two revisions of this block. Comparisons only use data you actually recorded.
          </Empty>
        </Card>
      ) : (
        <div className="stack loose">
          <Card title="Revisions" icon="revision" actions={<span className="faint small">click to include / exclude</span>}>
            <div className="row wrap">
              {model.allRevs.map((r) => {
                const on = !model.excluded.has(r.id);
                return (
                  <button
                    key={r.id}
                    className={`btn sm ${on ? '' : 'ghost'}`}
                    style={{ opacity: on ? 1 : 0.5 }}
                    onClick={() => {
                      const h = new Set(model.excluded);
                      if (on) h.add(r.id);
                      else h.delete(r.id);
                      set({ hide: [...h].join(',') });
                    }}
                    title={`${r.title} (${r.status})`}
                  >
                    <span className="rev-label">{r.label}</span>
                    <span className="ellipsis" style={{ maxWidth: 160 }}>
                      {r.title}
                    </span>
                  </button>
                );
              })}
            </div>
          </Card>

          <Card
            title="Comparison"
            icon="compare"
            flush
            actions={
              <span className="small faint">
                Δ vs baseline {base ? <span className="rev-label">{base.label}</span> : '—'} · colour = shown value vs spec · ⚠ = worse than baseline at a shared corner · ✦ = non-dominated over {model.objectives.length} objectives
              </span>
            }
          >
            {!model.useWorst && model.nominal.source === 'none' && g.results.some((x) => x.condition.trim()) && (
              <div className="small" style={{ padding: '8px 16px', borderBottom: '1px solid var(--line)', color: 'var(--marginal)' }}>
                Nominal values are only shown for results recorded without a condition: {model.nominal.reason.charAt(0).toLowerCase() + model.nominal.reason.slice(1)}.{' '}
                <Link className="link" to={`/p/${g.project.id}`}>
                  Set the nominal corner
                </Link>{' '}
                or switch to <button className="link-btn" onClick={() => set({ basis: 'worst' })}>Worst corner</button>.
              </div>
            )}
            <div className="table-wrap">
              <table className="t">
                <thead>
                  <tr>
                    <th>Base</th>
                    <th>Revision</th>
                    {model.cols.map((m) => {
                      const on = model.objKeys.includes(m.key);
                      return (
                        <th key={m.key} className="r">
                          <label className="row" style={{ justifyContent: 'flex-end', gap: 4, cursor: m.direction === 'none' ? 'default' : 'pointer' }} title={m.direction === 'none' ? 'No better direction — not an objective' : 'Use as Pareto objective'}>
                            {m.direction !== 'none' && (
                              <input
                                type="checkbox"
                                checked={on}
                                onChange={() => set({ obj: (on ? model.objKeys.filter((k) => k !== m.key) : [...model.objKeys, m.key]).join(',') || ',' })}
                              />
                            )}
                            {m.name} {dirArrow(m)}
                          </label>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {model.revs.map((r) => {
                    const onFront = model.front.front.has(r.id);
                    return (
                      <tr key={r.id} className={r.status === 'rejected' ? 'dim' : ''}>
                        <td>
                          <input type="radio" name="base" checked={base?.id === r.id} onChange={() => set({ base: r.id })} aria-label={`Use ${r.label} as baseline`} />
                        </td>
                        <td className="nowrap">
                          <Link to={`/p/${g.project.id}/r/${r.id}`} className="row link" style={{ gap: 6 }}>
                            <span className="rev-label">{r.label}</span>
                            <span className="ellipsis" style={{ maxWidth: 220 }}>
                              {r.title}
                            </span>
                          </Link>
                          <div className="row" style={{ gap: 6, marginTop: 2 }}>
                            <StatusBadge status={r.status} />
                            {onFront && model.objectives.length > 1 && (
                              <span className="badge accent" title="Not dominated by any other included revision">
                                ✦ front
                              </span>
                            )}
                            {model.front.dominatedBy.has(r.id) && (
                              <span className="faint tiny">
                                dominated by {model.front.dominatedBy.get(r.id)!.map((id) => model.revs.find((x) => x.id === id)?.label).join(', ')}
                              </span>
                            )}
                          </div>
                        </td>
                        {model.cols.map((m) => {
                          const v = model.value(r, m);
                          const st = model.statusOf(r, m);
                          const b = base && base.id !== r.id ? model.value(base, m) : null;
                          const { rel, better } = relativeDelta(v, b, m);
                          const cc = base && base.id !== r.id ? model.cornerCheck(r, base, m) : null;
                          const flag = cc && isHiddenRegression(cc) ? cc : null;
                          return (
                            <td key={m.key} className="r num">
                              <div className={st !== 'no-data' ? `cell-${st}` : ''}>{v === null ? <span className="faint">·</span> : fmtMetric(v, m)}</div>
                              {rel !== null && (
                                <div className={`tiny ${better === true ? 'cell-pass' : better === false ? 'cell-fail' : 'faint'}`}>{fmtPct(rel)}</div>
                              )}
                              {flag && (
                                <div className="tiny cmp-flag" title={flag.summary}>
                                  ⚠ {flag.worse} corner{flag.worse === 1 ? '' : 's'} worse
                                </div>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                  {model.specs.length > 0 && (
                    <tr>
                      <td />
                      <td className="faint small">Spec</td>
                      {model.cols.map((m) => {
                        const ss = model.specs.filter((s) => s.metricKey === m.key);
                        return (
                          <td key={m.key} className="r num faint small">
                            {ss.map((s) => (s.kind === 'min' ? `≥ ${fmtMetric(s.min, m)}` : s.kind === 'max' ? `≤ ${fmtMetric(s.max, m)}` : `${fmtMetric(s.min, m)}–${fmtMetric(s.max, m)}`)).join(' · ')}
                          </td>
                        );
                      })}
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {model.front.incomplete.size > 0 && model.objectives.length > 0 && (
              <div className="small faint" style={{ padding: '8px 16px', borderTop: '1px solid var(--line)' }}>
                Not ranked (missing an objective value): {[...model.front.incomplete].map((id) => model.revs.find((r) => r.id === id)?.label).join(', ')}
              </div>
            )}
          </Card>

          <Card
            title="Trade-off plane"
            icon="tradeoff"
            actions={
              <div className="row wrap">
                <span className="small faint">x</span>
                <Select
                  className="small"
                  value={xKey ?? ''}
                  ariaLabel="X metric"
                  options={model.cols.filter((m) => m.direction !== 'none').map((m) => ({ value: m.key, label: m.name }))}
                  onChange={(v) => set({ x: v })}
                />
                <span className="small faint">y</span>
                <Select
                  className="small"
                  value={yKey ?? ''}
                  ariaLabel="Y metric"
                  options={model.cols.filter((m) => m.direction !== 'none').map((m) => ({ value: m.key, label: m.name }))}
                  onChange={(v) => set({ y: v })}
                />
              </div>
            }
          >
            {scatter && xM && yM && scatter.points.length > 0 ? (
              <>
                <ScatterChart
                  points={scatter.points}
                  xMetric={xM}
                  yMetric={yM}
                  frontIds={scatter.front}
                  xBounds={model.specs.filter((s) => s.metricKey === xM.key).flatMap((s) => [s.min, s.max])}
                  yBounds={model.specs.filter((s) => s.metricKey === yM.key).flatMap((s) => [s.min, s.max])}
                  onPick={(id) => nav(`/p/${g.project.id}/r/${id}`)}
                />
                <div className="legend" style={{ marginTop: 8 }}>
                  <span>
                    <span className="dot accent" /> on the {xM.name} – {yM.name} front
                  </span>
                  <span>
                    <span className="dot" /> dominated
                  </span>
                  <span>
                    <span className="dot fail" /> rejected revision
                  </span>
                  <span>
                    <svg width="18" height="6">
                      <line x1="0" x2="18" y1="3" y2="3" stroke="var(--marginal)" strokeDasharray="5 4" />
                    </svg>
                    spec bound
                  </span>
                </div>
              </>
            ) : (
              <div className="small faint">Pick two metrics that have a better direction and recorded values.</div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
