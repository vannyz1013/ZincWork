/**
 * "Compared with <parent>": parameter changes plus a corner-aware metric comparison.
 * Each metric gets one sentence that names the pattern (better everywhere, better at
 * nominal but worse at a corner, …) and can be expanded to the per-corner table.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { getDB } from '../../db/db';
import { Link } from 'react-router-dom';
import { specsForBlock } from '../../domain/compliance';
import { compareRevisions, isHiddenRegression, type MetricComparison } from '../../domain/compare';
import { diffParams } from '../../domain/diff';
import type { Revision } from '../../domain/types';
import { projectNominal } from '../../ui/data';
import { fmtMetric, fmtPct } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { Card, StatusBadge } from '../../ui/primitives';
import { useProject } from './context';
import { contextMismatch } from '../../domain/runContext';

const PATTERN_TONE: Record<string, string> = {
  'better-everywhere': 'pass',
  'worse-everywhere': 'fail',
  'nominal-better-corner-worse': 'marginal',
  'nominal-worse-corner-better': 'marginal',
  mixed: 'marginal',
  unchanged: '',
  'no-direction': '',
  'no-shared-corners': 'outline',
  'one-sided': 'outline',
};
const PATTERN_LABEL: Record<string, string> = {
  'better-everywhere': 'improved',
  'worse-everywhere': 'regressed',
  'nominal-better-corner-worse': 'hidden regression',
  'nominal-worse-corner-better': 'trade',
  mixed: 'mixed',
  unchanged: 'unchanged',
  'no-direction': 'changed',
  'no-shared-corners': 'not comparable',
  'one-sided': 'one side only',
};

export function CompareWithParent({ rev, parent }: { rev: Revision; parent: Revision }) {
  const { g, metricList } = useProject();
  const P = `/p/${g.project.id}`;
  const nominal = projectNominal(g);
  const params = diffParams(parent.params, rev.params);
  const comparisons = useMemo(
    () =>
      compareRevisions({
        before: g.results.filter((r) => r.revisionId === parent.id),
        after: g.results.filter((r) => r.revisionId === rev.id),
        metrics: metricList,
        specs: specsForBlock(g.specs, rev.blockId),
        nominal: nominal.condition,
        beforeLabel: parent.label,
        afterLabel: rev.label,
      }),
    [g.results, g.specs, parent.id, parent.label, rev.id, rev.label, rev.blockId, metricList, nominal.condition],
  );
  const hidden = comparisons.filter(isHiddenRegression);
  const runs = useLiveQuery(() => getDB().simRuns.where('revisionId').anyOf([parent.id, rev.id]).toArray(), [parent.id, rev.id]);
  const mismatch = contextMismatch(
    (runs ?? []).filter((r) => r.revisionId === parent.id),
    (runs ?? []).filter((r) => r.revisionId === rev.id),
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
      actions={
        hidden.length > 0 ? (
          <span className="badge marginal" title={hidden.map((c) => c.summary).join('\n')}>
            ⚠ {hidden.length} metric{hidden.length > 1 ? 's' : ''} regressed at a corner
          </span>
        ) : undefined
      }
    >
      {mismatch.length > 0 && (
        <div className="small" style={{ padding: '8px 16px', borderBottom: '1px solid var(--line)', color: 'var(--marginal)' }}>
          ⚠ The runs differ in testbench context — {mismatch.join('; ')}. Differences may come from the testbench, not the design.
        </div>
      )}
      <div className="compare-grid">
        <div className="compare-params">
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
          <div className="upper row between" style={{ padding: '10px 16px 4px' }}>
            <span>Metrics, corner by corner</span>
            <span className="faint" style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 400 }} title={nominal.reason}>
              nominal: {nominal.condition || 'not set'}
            </span>
          </div>
          {comparisons.length === 0 ? (
            <div className="small faint" style={{ padding: '4px 16px 12px' }}>
              No results to compare.
            </div>
          ) : (
            <div className="list">
              {comparisons.map((c) => (
                <MetricRow key={c.metric.key} c={c} beforeLabel={parent.label} afterLabel={rev.label} />
              ))}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

function MetricRow({ c, beforeLabel, afterLabel }: { c: MetricComparison; beforeLabel: string; afterLabel: string }) {
  const [open, setOpen] = useState(false);
  const m = c.metric;
  const canOpen = c.shared.length > 0 || c.onlyBefore.length > 0 || c.onlyAfter.length > 0;
  return (
    <div className="cmp-row">
      <button className="cmp-head" onClick={() => canOpen && setOpen(!open)} aria-expanded={canOpen ? open : undefined} disabled={!canOpen}>
        {canOpen && <Icon name="chevron" className={open ? 'rot90' : ''} />}
        <span className="cmp-name">{m.name}</span>
        {c.nominal && (
          <span className="num small" title={`nominal: ${fmtMetric(c.nominal.before, m)} → ${fmtMetric(c.nominal.after, m)}`}>
            <span className="faint">{fmtMetric(c.nominal.before, m)} → </span>
            {fmtMetric(c.nominal.after, m)}{' '}
            <span className={c.nominal.verdict === 'better' ? 'cell-pass' : c.nominal.verdict === 'worse' ? 'cell-fail' : 'faint'}>{fmtPct(c.nominal.rel)}</span>
          </span>
        )}
        <span className="grow" />
        {c.shared.length > 0 && (
          <span className="tiny num faint" title={`${c.better} better · ${c.worse} worse · ${c.same} unchanged of ${c.shared.length} shared corners`}>
            <span className="cell-pass">▲{c.better}</span> <span className="cell-fail">▼{c.worse}</span>
            {c.same ? ` =${c.same}` : ''}
          </span>
        )}
        <span className={`badge ${PATTERN_TONE[c.pattern] ?? ''}`}>{PATTERN_LABEL[c.pattern] ?? c.pattern}</span>
      </button>
      <div className={`cmp-sum small ${isHiddenRegression(c) ? 'warn' : 'muted'}`}>{c.summary}</div>
      {open && (
        <div className="table-wrap">
          <table className="t cmp-table">
            <thead>
              <tr>
                <th>Corner</th>
                <th className="r">{beforeLabel}</th>
                <th className="r">{afterLabel}</th>
                <th className="r">Δ</th>
                <th className="hide-sm">Spec</th>
              </tr>
            </thead>
            <tbody>
              {c.shared.map((d) => (
                <tr key={d.key}>
                  <td className="small nowrap">
                    {d.corner || 'no condition'}
                    {d.nominal && <span style={{ color: 'var(--accent)' }}> ●</span>}
                  </td>
                  <td className="num r small faint">{fmtMetric(d.before, m)}</td>
                  <td className="num r small">{fmtMetric(d.after, m)}</td>
                  <td className={`num r small ${d.verdict === 'better' ? 'cell-pass' : d.verdict === 'worse' ? 'cell-fail' : 'faint'}`}>
                    {d.rel !== null ? fmtPct(d.rel) : fmtMetric(d.delta, m)}
                  </td>
                  <td className="small hide-sm nowrap">
                    {d.statusBefore === 'no-data' && d.statusAfter === 'no-data' ? (
                      <span className="faint">—</span>
                    ) : d.statusBefore === d.statusAfter ? (
                      <StatusBadge status={d.statusAfter} />
                    ) : (
                      <>
                        <StatusBadge status={d.statusBefore} /> → <StatusBadge status={d.statusAfter} />
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {c.onlyBefore.map((x) => (
                <tr key={`b-${x}`} className="dim">
                  <td className="small">{x || 'no condition'}</td>
                  <td colSpan={4} className="small faint">
                    only in {beforeLabel} — not compared
                  </td>
                </tr>
              ))}
              {c.onlyAfter.map((x) => (
                <tr key={`a-${x}`} className="dim">
                  <td className="small">{x || 'no condition'}</td>
                  <td colSpan={4} className="small faint">
                    only in {afterLabel} — not compared
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
