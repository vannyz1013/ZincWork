/**
 * A revision's recorded results, in two views:
 *  - Matrix: metrics × corners, coloured by spec, worst corner marked, spread per metric.
 *  - Records: every individual result, editable (the M1/M2 table), optionally filtered
 *    to one metric × corner picked from the matrix.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { getDB } from '../../db/db';
import { removeResult, upsertResult } from '../../db/repo';
import { describeTarget, specsForBlock } from '../../domain/compliance';
import { conventionIssue } from '../../domain/conventions';
import { cornerKey, describeReconciliation, reconcileManualCondition } from '../../domain/corners';
import { buildCornerMatrix, cornerSubLabel, groupColumns, type MatrixCell, type MatrixColumn, type MatrixRow } from '../../domain/matrix';
import type { MetricDef, Result, ResultSource, Revision, SimRun } from '../../domain/types';
import { projectConditions, projectNominal } from '../../ui/data';
import { dirArrow, fmtMetric, fmtPct } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { attempt, Card, EditText, QuantityInput, Select, toast } from '../../ui/primitives';
import { useProject } from './context';
import { contextSummary } from '../../domain/runContext';

const SOURCES: ResultSource[] = ['simulation', 'hand-calc', 'measurement'];

type View = 'matrix' | 'records';
interface Filter {
  metricKey: string;
  corner: string;
  label: string;
}

export function ResultsCard({ rev }: { rev: Revision }) {
  const { g, metrics, metricList } = useProject();
  const results = useMemo(() => g.results.filter((r) => r.revisionId === rev.id), [g.results, rev.id]);
  const runs = useLiveQuery(() => getDB().simRuns.where('revisionId').equals(rev.id).toArray(), [rev.id]);
  const nominal = projectNominal(g);
  const specs = useMemo(() => specsForBlock(g.specs, rev.blockId), [g.specs, rev.blockId]);
  const matrix = useMemo(() => buildCornerMatrix({ results, metrics: metricList, specs, nominal: nominal.condition }), [results, metricList, specs, nominal.condition]);
  const [view, setView] = useState<View>('matrix');
  const [filter, setFilter] = useState<Filter | null>(null);
  const shownView: View = results.length === 0 ? 'records' : view;

  return (
    <Card
      title={shownView === 'matrix' ? 'Corner × metric' : 'Recorded results'}
      icon="tradeoff"
      flush
      actions={
        <span className="row wrap" style={{ gap: 8 }}>
          {results.length > 0 && (
            <div className="seg" role="group" aria-label="Results view">
              <button className={shownView === 'matrix' ? 'on' : ''} aria-pressed={shownView === 'matrix'} onClick={() => setView('matrix')}>
                Matrix
              </button>
              <button className={shownView === 'records' ? 'on' : ''} aria-pressed={shownView === 'records'} onClick={() => setView('records')}>
                Records · {results.length}
              </button>
            </div>
          )}
          <Link className="btn ghost sm" to={`/p/${g.project.id}/import?rev=${rev.id}`}>
            <Icon name="upload" /> Import simulation
          </Link>
        </span>
      }
    >
      {shownView === 'matrix' ? (
        <MatrixView
          matrix={matrix}
          nominalLabel={nominal.condition}
          nominalReason={nominal.reason}
          projectId={g.project.id}
          runs={runs ?? []}
          onPick={(row, col) => {
            setFilter({ metricKey: row.metric.key, corner: col.key, label: `${row.metric.name} @ ${col.label || 'no condition'}` });
            setView('records');
          }}
        />
      ) : (
        <RecordsTable rev={rev} results={results} runs={runs ?? []} metrics={metrics} metricList={metricList} filter={filter} clearFilter={() => setFilter(null)} />
      )}
    </Card>
  );
}

// ── Matrix ───────────────────────────────────────────────────────────────

function cellTitle(row: MatrixRow, col: MatrixColumn, cell: MatrixCell | undefined, runs: Map<string, SimRun>, isWorst: boolean): string {
  const m = row.metric;
  const head = `${m.name} @ ${col.label || 'no condition'}`;
  if (!cell) return `${head}\nnot recorded`;
  const lines = [head, fmtMetric(cell.value, m, 4)];
  const conv = conventionIssue(m, cell.value);
  if (conv) lines.push(`⚠ ${conv}`);
  if (cell.margin !== null) lines.push(`spec margin ${fmtPct(cell.margin)} (${cell.specs.map((s) => describeTarget(s, m) + (s.condition ? ` @ ${s.condition}` : '')).join(', ')})`);
  if (isWorst) lines.push(row.worstBasis === 'spec' ? 'worst corner (smallest spec margin)' : `worst corner (${m.direction === 'max' ? 'lowest' : 'highest'} value)`);
  if (cell.conflict) lines.push(`⚠ ${cell.results.length} results disagree: ${cell.results.map((r) => fmtMetric(r.value, m, 4)).join(', ')} — showing ${cell.shown?.source === 'hand-calc' ? 'the hand calculation' : 'the newest simulated / measured one'}`);
  else if (cell.results.length > 1) lines.push(`${cell.results.length} identical results`);
  const o = cell.shown?.origin;
  if (cell.shown?.runId) {
    const run = runs.get(cell.shown.runId);
    lines.push(`run “${run?.name ?? '?'}”${o ? ` · ${o.name} = ${o.raw}${o.unit ? ` [${o.unit}]` : ''} · ${o.ref}` : ''}`);
    const ctx = contextSummary(run?.context);
    if (ctx) lines.push(ctx);
  }
  else if (cell.shown) lines.push(`entered as ${cell.shown.source}`);
  lines.push('click to see the record');
  return lines.join('\n');
}

function MatrixView({
  matrix,
  nominalLabel,
  nominalReason,
  projectId,
  runs,
  onPick,
}: {
  matrix: ReturnType<typeof buildCornerMatrix>;
  nominalLabel: string;
  nominalReason: string;
  projectId: string;
  runs: SimRun[];
  onPick: (row: MatrixRow, col: MatrixColumn) => void;
}) {
  const runById = new Map(runs.map((r) => [r.id, r]));
  const groups = groupColumns(matrix.columns);
  const twoLevel = matrix.columns.length > 1 && groups.some((g) => g.process && g.columns.length > 1);
  const conflicts = matrix.rows.reduce((n, r) => n + [...r.cells.values()].filter((c) => c.conflict).length, 0);
  return (
    <>
      <div className="table-wrap">
        <table className="t matrix">
          <thead>
            {twoLevel && (
              <tr>
                <th className="mcol" rowSpan={2}>
                  Metric
                </th>
                {groups.map((g, i) => (
                  <th key={`${g.process}-${i}`} colSpan={g.columns.length} className="grp">
                    {g.process || (g.columns[0]!.label ? '—' : '')}
                  </th>
                ))}
                <th rowSpan={2} className="r hide-sm" title="max − min over corners">
                  Spread
                </th>
              </tr>
            )}
            <tr>
              {!twoLevel && <th className="mcol">Metric</th>}
              {matrix.columns.map((c) => (
                <th key={c.key} className={`r ccol ${c.nominal ? 'nom' : ''}`} title={`${c.label || 'recorded without a condition'}${c.nominal ? ' — nominal' : ''}`}>
                  {twoLevel ? cornerSubLabel(c) : c.label || 'no condition'}
                  {c.nominal && <span className="nom-mark"> ●</span>}
                </th>
              ))}
              {!twoLevel && (
                <th className="r hide-sm" title="max − min over corners">
                  Spread
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {matrix.rows.map((row) => (
              <tr key={row.metric.key}>
                <th scope="row" className="mcol">
                  <span className="mname">
                    {row.metric.name} <span className="faint">{dirArrow(row.metric)}</span>
                  </span>
                  {row.specs.length > 0 && (
                    <span className="tiny faint mspec">{row.specs.map((s) => describeTarget(s, row.metric) + (s.condition ? ` @ ${s.condition}` : '')).join(' · ')}</span>
                  )}
                </th>
                {matrix.columns.map((col) => {
                  const cell = row.cells.get(col.key);
                  const isWorst = row.worstKey === col.key;
                  return (
                    <td
                      key={col.key}
                      className={`num r cell ${cell ? `bg-${cell.status}` : 'missing'} ${isWorst ? 'worst' : ''}`}
                      title={cellTitle(row, col, cell, runById, isWorst)}
                      onClick={cell ? () => onPick(row, col) : undefined}
                      onKeyDown={cell ? (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onPick(row, col)) : undefined}
                      tabIndex={cell ? 0 : undefined}
                      aria-label={cell ? `${row.metric.name} at ${col.label || 'no condition'}: ${fmtMetric(cell.value, row.metric)}${cell.status !== 'no-data' ? `, ${cell.status}` : ''}${isWorst ? ', worst corner' : ''}` : undefined}
                    >
                      {cell ? (
                        <>
                          {isWorst && <span className="worst-mark" aria-hidden>▾</span>}
                          <span className={cell.status !== 'no-data' ? `cell-${cell.status}` : ''}>{fmtMetric(cell.value, row.metric)}</span>
                          {cell.conflict && (
                            <span className="conflict" aria-hidden>
                              ≠
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="faint">·</span>
                      )}
                    </td>
                  );
                })}
                <td className="num r faint small hide-sm" title={row.spreadRel !== null ? `${(row.spreadRel * 100).toFixed(1)} % of the largest value` : undefined}>
                  {row.spread !== null ? fmtMetric(row.spread, row.metric) : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="legend small" style={{ padding: '8px 16px', borderTop: '1px solid var(--line)' }}>
        <span>
          <span className="sw bg-fail" /> fails
        </span>
        <span>
          <span className="sw bg-marginal" /> marginal
        </span>
        <span>
          <span className="sw bg-pass" /> meets spec
        </span>
        <span>
          <b>▾</b> worst corner
        </span>
        {conflicts > 0 && (
          <span style={{ color: 'var(--marginal)' }}>
            ≠ {conflicts} cell{conflicts > 1 ? 's' : ''} with disagreeing duplicates
          </span>
        )}
        <span title={nominalReason}>
          <span style={{ color: 'var(--accent)' }}>●</span> nominal: {nominalLabel || <Link className="link" to={`/p/${projectId}`}>not set</Link>}
        </span>
        {matrix.unknownMetric.length > 0 && <span className="faint">{matrix.unknownMetric.length} result(s) with a metric not in the library — see Records</span>}
      </div>
    </>
  );
}

// ── Records ──────────────────────────────────────────────────────────────

function RecordsTable({
  rev,
  results,
  runs,
  metrics,
  metricList,
  filter,
  clearFilter,
}: {
  rev: Revision;
  results: Result[];
  runs: SimRun[];
  metrics: Map<string, MetricDef>;
  metricList: MetricDef[];
  filter: Filter | null;
  clearFilter: () => void;
}) {
  const { g } = useProject();
  const runName = new Map(runs.map((r) => [r.id, r.name]));
  const conditions = useMemo(() => projectConditions(g), [g]);
  const nominal = projectNominal(g);
  // Suggest metrics that have specs but no results yet.
  const specKeys = [...new Set(g.specs.filter((s) => s.blockId === null || s.blockId === rev.blockId).map((s) => s.metricKey))];
  const missing = specKeys.filter((k) => !results.some((r) => r.metricKey === k));
  const [newMetric, setNewMetric] = useState<string>('');
  const [newCond, setNewCond] = useState(nominal.condition || 'TT 27°C');
  const metricForNew = newMetric || missing[0] || metricList[0]?.key || '';
  const shown = filter ? results.filter((r) => r.metricKey === filter.metricKey && cornerKey(r.condition) === filter.corner) : results;
  const sorted = [...shown].sort((a, b) => (metrics.get(a.metricKey)?.order ?? 99) - (metrics.get(b.metricKey)?.order ?? 99) || a.condition.localeCompare(b.condition));
  const saveRow = (r: Result, patch: Partial<Result>) => attempt(() => upsertResult({ ...r, ...patch }));
  /** Reconcile a typed condition with the project's recorded corners, and say what happened. */
  const reconcile = (typed: string, exclude?: string) => {
    const rec = reconcileManualCondition(typed, exclude === undefined ? conditions : conditions.filter((c) => c !== exclude || g.results.filter((x) => x.condition === c).length > 1));
    const note = describeReconciliation(rec, typed);
    if (note) toast(note);
    return rec.condition;
  };
  const warnDuplicate = (metricKey: string, condition: string, ignoreId?: string) => {
    const dup = results.some((x) => x.id !== ignoreId && x.metricKey === metricKey && cornerKey(x.condition) === cornerKey(condition));
    if (dup) toast(`${metrics.get(metricKey)?.name ?? metricKey} already has a value at ${condition || 'no condition'} here — both are kept; the matrix marks them ≠ if they differ`);
  };

  return (
    <>
      {filter && (
        <div className="row small" style={{ padding: '8px 16px', borderBottom: '1px solid var(--line)', gap: 8 }}>
          <span className="faint">Showing</span>
          <span className="badge info">{filter.label}</span>
          <button className="btn ghost sm" onClick={clearFilter}>
            Show all {results.length}
          </button>
        </div>
      )}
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
                    {m?.name ?? <span className="t-err">{r.metricKey}</span>} <span className="faint">{dirArrow(m)}</span>
                    {r.runId && (
                      <span
                        className="run-tag"
                        title={`Imported with run “${runName.get(r.runId) ?? '?'}”${r.origin ? `\n${r.origin.name} = ${r.origin.raw}${r.origin.unit ? ` [${r.origin.unit}]` : ''}\n${r.origin.ref}` : ''}`}
                      >
                        sim
                      </span>
                    )}
                  </td>
                  <td>
                    <EditText
                      value={r.condition}
                      placeholder="nominal"
                      onSave={(typed) => {
                        const condition = reconcile(typed, r.condition);
                        if (condition === r.condition) return;
                        warnDuplicate(r.metricKey, condition, r.id);
                        void saveRow(r, { condition });
                      }}
                      ariaLabel="Condition"
                    />
                  </td>
                  <td className="r" style={{ width: 150 }}>
                    <QuantityInput
                      className="inline"
                      value={r.value}
                      metric={m}
                      onSave={(v) => {
                        if (v === null) return void attempt(() => removeResult(r.id));
                        const w = conventionIssue(m, v);
                        if (w) toast(w, true);
                        void saveRow(r, { value: v });
                      }}
                      ariaLabel={`${m?.name} value`}
                    />
                    {conventionIssue(m, r.value) && (
                      <div className="tiny t-warn" title={conventionIssue(m, r.value)!}>
                        sign? see convention
                      </div>
                    )}
                  </td>
                  <td className="hide-sm">
                    <Select className="small" value={r.source} options={SOURCES} onChange={(source) => saveRow(r, { source })} ariaLabel="Source" />
                  </td>
                  <td className="hide-sm">
                    <EditText value={r.note} placeholder="—" onSave={(note) => saveRow(r, { note })} ariaLabel="Note" />
                  </td>
                  <td>
                    <button className="btn ghost sm icon" aria-label="Delete result" title="Delete" onClick={() => attempt(() => removeResult(r.id))}>
                      <Icon name="close" />
                    </button>
                  </td>
                </tr>
              );
            })}
            {!filter && (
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
                      const w = conventionIssue(metrics.get(metricForNew), v);
                      if (w) toast(w, true);
                      const condition = reconcile(newCond);
                      warnDuplicate(metricForNew, condition);
                      void attempt(async () => {
                        await upsertResult({ projectId: g.project.id, revisionId: rev.id, metricKey: metricForNew, value: v, condition, source: 'simulation', note: '' });
                        setNewMetric('');
                        setNewCond(condition);
                      });
                    }}
                  />
                </td>
                <td colSpan={3} className="faint small hide-sm">
                  Enter to add · SI prefixes: 20M, 450u, 2.2p
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {missing.length > 0 && !filter && (
        <div className="small faint" style={{ padding: '8px 16px', borderTop: '1px solid var(--line)' }}>
          Specs without results here: {missing.map((k) => metrics.get(k)?.name ?? k).join(', ')}
        </div>
      )}
    </>
  );
}
