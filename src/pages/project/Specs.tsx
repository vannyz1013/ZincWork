import { Link } from 'react-router-dom';
import { create, remove, update } from '../../db/repo';
import type { Spec, SpecKind, SpecPriority } from '../../domain/types';
import { projectConditions, useDocTitle } from '../../ui/data';
import { conditionMatches, describeCondition } from '../../domain/corners';
import { dirArrow } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { attempt, Card, ConfirmButton, EditText, Empty, QuantityInput, Select } from '../../ui/primitives';
import { specProblem } from '../../domain/compliance';
import { metricDescription, specConventionIssue } from '../../domain/conventions';
import { useProject } from './context';

const KINDS: { value: SpecKind; label: string }[] = [
  { value: 'min', label: '≥ min' },
  { value: 'max', label: '≤ max' },
  { value: 'range', label: 'range' },
];
const PRIORITIES: SpecPriority[] = ['must', 'should', 'goal'];

export function Specs() {
  const { g, metrics, metricList } = useProject();
  const p = g.project;
  useDocTitle(`${p.code} · Specs`);
  const save = (s: Spec, patch: Partial<Spec>) => attempt(() => update('spec', s.id, patch));
  const corners = projectConditions(g);
  const add = (metricKey?: string) =>
    attempt(async () => {
      const used = new Set(g.specs.map((s) => s.metricKey));
      const key = metricKey ?? metricList.find((m) => !used.has(m.key) && m.direction !== 'none')?.key ?? metricList[0]!.key;
      const m = metrics.get(key);
      const kind: SpecKind = m?.direction === 'min' ? 'max' : m?.direction === 'none' ? 'range' : 'min';
      await create('spec', { projectId: p.id, blockId: null, metricKey: key, kind, min: null, max: null, condition: '', priority: 'must', note: '' });
    });
  const sorted = [...g.specs].sort(
    (a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority) || (metrics.get(a.metricKey)?.order ?? 0) - (metrics.get(b.metricKey)?.order ?? 0),
  );

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Specifications</h1>
          <span className="muted">
            Targets every revision is checked against. All recorded corners are checked; the worst one governs. Within 5 % of a bound counts as marginal.
          </span>
        </div>
        <button className="btn primary" onClick={() => add()}>
          <Icon name="plus" /> Add spec
        </button>
      </div>
      <Card flush>
        {sorted.length === 0 ? (
          <Empty icon="spec" title="No specs yet" action={<button className="btn primary" onClick={() => add()}>Add the first spec</button>}>
            Start with the must-haves: gain, bandwidth, phase margin, power. Add a condition (e.g. “SS”) to check a spec only at specific corners.
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Metric</th>
                  <th>Applies to</th>
                  <th>Type</th>
                  <th className="r">Min</th>
                  <th className="r">Max</th>
                  <th>Only at condition</th>
                  <th>Priority</th>
                  <th>Note / derivation</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {sorted.map((s) => {
                  const m = metrics.get(s.metricKey);
                  const problem = specProblem(s);
                  return (
                    <tr key={s.id} title={problem ?? undefined}>
                      <td>
                        <Select
                          className="small"
                          value={s.metricKey}
                          options={metricList.map((x) => ({ value: x.key, label: `${x.name} ${dirArrow(x)}` }))}
                          onChange={(metricKey) => save(s, { metricKey })}
                          ariaLabel="Metric"
                        />
                        {problem && (
                          <div className="tiny" style={{ color: 'var(--fail)' }}>
                            {problem} — not evaluated
                          </div>
                        )}
                        {specConventionIssue(m, s) && (
                          <div className="tiny t-warn" title={m ? metricDescription(m) : undefined}>
                            {specConventionIssue(m, s)}
                          </div>
                        )}
                      </td>
                      <td>
                        <Select
                          className="small"
                          value={s.blockId ?? ''}
                          options={[{ value: '', label: 'All blocks' }, ...g.blocks.map((b) => ({ value: b.id, label: b.name }))]}
                          onChange={(v) => save(s, { blockId: v || null })}
                          ariaLabel="Block"
                        />
                      </td>
                      <td>
                        <Select
                          className="small"
                          value={s.kind}
                          options={KINDS}
                          onChange={(kind) => save(s, { kind, min: kind === 'max' ? null : s.min, max: kind === 'min' ? null : s.max })}
                          ariaLabel="Type"
                        />
                      </td>
                      <td className="r" style={{ width: 130 }}>
                        {s.kind !== 'max' && (
                          <QuantityInput className={`small w-full ${problem && problem !== 'Upper bound missing' ? 'qty-err' : ''}`} value={s.min} metric={m} onSave={(min) => save(s, { min })} ariaLabel="Minimum" />
                        )}
                      </td>
                      <td className="r" style={{ width: 130 }}>
                        {s.kind !== 'min' && (
                          <QuantityInput className={`small w-full ${problem && problem !== 'Lower bound missing' ? 'qty-err' : ''}`} value={s.max} metric={m} onSave={(max) => save(s, { max })} ariaLabel="Maximum" />
                        )}
                      </td>
                      <td style={{ width: 150 }}>
                        <EditText value={s.condition} placeholder="all corners" onSave={(condition) => save(s, { condition })} />
                        {s.condition.trim() && <ConditionReading filter={s.condition} corners={corners} />}
                      </td>
                      <td>
                        <Select className="small" value={s.priority} options={PRIORITIES} onChange={(priority) => save(s, { priority })} ariaLabel="Priority" />
                      </td>
                      <td style={{ minWidth: 200 }}>
                        <EditText value={s.note} placeholder="where does this number come from?" onSave={(note) => save(s, { note })} />
                      </td>
                      <td>
                        <ConfirmButton className="btn ghost sm icon" confirmText="✓" title="Delete spec" onConfirm={() => attempt(() => remove('spec', s.id))}>
                          <Icon name="close" />
                        </ConfirmButton>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="small faint" style={{ marginTop: 12 }}>
        Need a metric that isn’t listed (kick-back noise, INL, start-up time…)? Add it in <Link className="link" to="/settings">Settings → Metric library</Link>.
      </p>
    </div>
  );
}

/** How a spec condition is read, and which recorded corners it selects — so a filter that selects nothing is visible. */
function ConditionReading({ filter, corners }: { filter: string; corners: string[] }) {
  const hits = corners.filter((c) => conditionMatches(filter, c));
  return (
    <div className="tiny" title={hits.length ? `Selects: ${hits.join(' · ')}` : undefined}>
      <span className="faint">{describeCondition(filter)}</span>
      {' · '}
      {hits.length ? (
        <span className="faint">
          {hits.length} recorded corner{hits.length > 1 ? 's' : ''}
        </span>
      ) : (
        <span style={{ color: 'var(--marginal)' }}>matches no recorded corner</span>
      )}
    </div>
  );
}
