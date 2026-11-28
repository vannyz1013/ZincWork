/**
 * The prediction learning loop in the UI:
 *  - PredictModal: turn one calculation-sheet line into a prediction (explicit confirm).
 *  - PredictionsCard: on a revision, each prediction against the simulation, with the
 *    error, a reading of it, and a place to write down what it taught.
 *  - SheetPredictions: on a sheet, the predictions recorded from it.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { getDB } from '../../db/db';
import { createPrediction, removePrediction, updatePrediction } from '../../db/predictions';
import type { SheetLine } from '../../domain/expr';
import type { ParamValue } from '../../domain/params';
import { checkPrediction, sheetDrift, sheetToMetric, type PredictionCheck } from '../../domain/prediction';
import { conventionIssue } from '../../domain/conventions';
import { MetricMatcher } from '../../domain/sim/mapping';
import type { MetricDef, Note, Prediction, Revision } from '../../domain/types';
import { formatQuantity } from '../../domain/units';
import { projectConditions, projectNominal } from '../../ui/data';
import { fmtMetric, fmtPct } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { attempt, Card, ConfirmButton, EditArea, Modal, Select, toast } from '../../ui/primitives';
import { useProject } from './context';

const sheetFmt = (v: number, unit: string) => formatQuantity(v, unit, { digits: 4, si: !!unit && !['dB', '°', '%'].includes(unit) });

// ── Create ───────────────────────────────────────────────────────────────

export function PredictModal({
  note,
  line,
  revision,
  params,
  onClose,
}: {
  note: Note;
  line: SheetLine;
  revision: Revision;
  params: ReadonlyMap<string, ParamValue> | null;
  onClose: () => void;
}) {
  const { g, metricList, metrics } = useProject();
  const suggested = useMemo(() => (line.name ? new MetricMatcher(metricList).match(line.name).metricKey : null), [line.name, metricList]);
  const [metricKey, setMetricKey] = useState(suggested ?? '');
  const [condition, setCondition] = useState('');
  const nominal = projectNominal(g);
  const corners = projectConditions(g);
  const metric = metrics.get(metricKey);
  const sheetUnit = line.unit ?? '';
  const conv = metric && line.value !== undefined ? sheetToMetric(line.value, sheetUnit, metric) : null;
  const usedParams = (line.params ?? []).map((ref) => {
    const p = params?.get(ref);
    return { name: p?.name ?? ref, value: p?.raw ?? '' };
  });
  const ok = !!metric && !!conv?.ok && line.value !== undefined && !!line.name;
  const save = () =>
    attempt(async () => {
      if (!ok || !conv?.ok) return;
      await createPrediction({
        revisionId: revision.id,
        noteId: note.id,
        line: line.name!,
        expr: line.expr ?? '',
        sheetUnit,
        sheetValue: line.value!,
        metricKey,
        value: conv.value,
        condition,
        params: usedParams,
      });
      toast(`Prediction recorded for ${revision.label}`);
      onClose();
    });
  return (
    <Modal
      title={`Record “${line.name}” as a prediction`}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!ok} onClick={save}>
            Record prediction for {revision.label}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="card" style={{ padding: '10px 12px' }}>
          <div className="mono small">
            {line.name} = {line.expr}
            {sheetUnit ? ` [${sheetUnit}]` : ''}
          </div>
          <div className="small">
            = <b className="mono">{sheetFmt(line.value ?? Number.NaN, sheetUnit)}</b>
            {usedParams.length > 0 && <span className="faint"> · uses {usedParams.map((p) => `${p.name} = ${p.value}`).join(', ')} from {revision.label}</span>}
          </div>
        </div>
        <label className="field">
          <span>Metric it predicts</span>
          <Select
            value={metricKey}
            ariaLabel="Predicted metric"
            options={[{ value: '', label: '— choose —' }, ...metricList.map((m) => ({ value: m.key, label: `${m.name} (${m.unit})${m.key === suggested ? ' · suggested' : ''}` }))]}
            onChange={setMetricKey}
          />
        </label>
        <label className="field">
          <span>Compare with the simulation at</span>
          <Select
            value={condition}
            ariaLabel="Comparison corner"
            options={[{ value: '', label: `the nominal corner${nominal.condition ? ` (${nominal.condition})` : ' (not set)'}` }, ...corners.map((c) => ({ value: c, label: c }))]}
            onChange={setCondition}
          />
        </label>
        {metric && conv && (
          <div className="small">
            {conv.ok ? (
              <>
                Predicted {metric.name}: <b className="mono">{fmtMetric(conv.value, metric, 4)}</b>
                {conv.note && <span className={conv.assumed ? '' : 'faint'} style={conv.assumed ? { color: 'var(--marginal)' } : undefined}> · {conv.note}</span>}
              </>
            ) : (
              <span className="t-err">Cannot convert: {conv.reason}. Put the right unit on the sheet line, e.g. [Hz].</span>
            )}
          </div>
        )}
        {metric && conv?.ok && conventionIssue(metric, conv.value) && <div className="small t-warn">{conventionIssue(metric, conv.value)}</div>}
        <p className="tiny faint">
          The value is stored as it is now. Editing the sheet later does not change it — the revision page shows when the sheet has moved on.
        </p>
      </div>
    </Modal>
  );
}

// ── Revision page ────────────────────────────────────────────────────────

function useRevisionPredictions(revisionId: string) {
  return useLiveQuery(() => getDB().predictions.where('revisionId').equals(revisionId).sortBy('createdAt'), [revisionId]);
}

const QUALITY_TONE: Record<string, string> = { close: 'pass', rough: 'marginal', off: 'fail' };
const QUALITY_LABEL: Record<string, string> = { close: 'close', rough: 'rough', off: 'off' };

export function PredictionsCard({ rev }: { rev: Revision }) {
  const { g, metrics } = useProject();
  const preds = useRevisionPredictions(rev.id);
  const results = useMemo(() => g.results.filter((r) => r.revisionId === rev.id), [g.results, rev.id]);
  const nominal = projectNominal(g);
  if (!preds?.length) return null;
  const checks = preds.map((p) => ({ p, c: checkPrediction(p, results, metrics.get(p.metricKey), nominal.condition) }));
  const compared = checks.filter((x) => x.c.state === 'compared' && x.c.rel !== null);
  const meanAbs = compared.length ? compared.reduce((a, x) => a + Math.abs(x.c.rel!), 0) / compared.length : null;
  return (
    <Card
      title={`Predictions vs simulation · ${preds.length}`}
      icon="calc"
      flush
      actions={meanAbs !== null ? <span className="small faint" title="Mean absolute relative error over compared predictions">mean |error| {(meanAbs * 100).toFixed(1)} %</span> : undefined}
    >
      <div className="list">
        {checks.map(({ p, c }) => (
          <PredictionRow key={p.id} p={p} c={c} metric={metrics.get(p.metricKey)} projectId={g.project.id} />
        ))}
      </div>
    </Card>
  );
}

function PredictionRow({ p, c, metric, projectId }: { p: Prediction; c: PredictionCheck; metric: MetricDef | undefined; projectId: string }) {
  const { g } = useProject();
  const sheet = p.noteId ? g.notes.find((n) => n.id === p.noteId) : undefined;
  const corners = projectConditions(g);
  const nominal = projectNominal(g);
  return (
    <div className="pred-row">
      <div className="row wrap" style={{ gap: 10 }}>
        <span className="cmp-name">{metric?.name ?? p.metricKey}</span>
        <span className="num small">
          <span className="faint">predicted </span>
          {fmtMetric(p.value, metric, 4)}
        </span>
        <span className="num small">
          <span className="faint">simulated </span>
          {c.simulated ? fmtMetric(c.simulated.value, metric, 4) : <span className="faint">—</span>}
        </span>
        {c.state === 'compared' && (
          <span className="num small">
            <span className="faint">error </span>
            {c.diff !== null && `${c.diff > 0 ? '+' : ''}${fmtMetric(c.diff, metric, 3)}`}
            {c.rel !== null && <span className="faint"> ({fmtPct(c.rel)})</span>}
          </span>
        )}
        <span className="grow" />
        {c.quality && <span className={`badge ${QUALITY_TONE[c.quality]}`}>{QUALITY_LABEL[c.quality]}</span>}
        {c.state === 'no-result' && <span className="badge outline">no simulation yet</span>}
        <ConfirmButton className="btn ghost sm icon danger" confirmText="Delete?" title="Delete prediction" onConfirm={() => attempt(() => removePrediction(p.id), 'Prediction deleted')}>
          <Icon name="close" />
        </ConfirmButton>
      </div>
      <div className="small muted">{c.message}</div>
      <div className="row wrap tiny faint" style={{ gap: 10 }}>
        <span>
          at{' '}
          <Select
            className="small"
            value={p.condition}
            ariaLabel="Comparison corner"
            options={[{ value: '', label: `nominal${nominal.condition ? ` (${nominal.condition})` : ' (not set)'}` }, ...[...new Set([...(p.condition ? [p.condition] : []), ...corners])].map((x) => ({ value: x, label: x }))]}
            onChange={(condition) => attempt(() => updatePrediction(p.id, { condition }))}
          />
        </span>
        <span className="mono">
          {p.line} = {p.expr}
        </span>
        {p.params.length > 0 && <span>with {p.params.map((x) => `${x.name} = ${x.value}`).join(', ')}</span>}
        {sheet ? (
          <Link className="link" to={`/p/${projectId}/n/${sheet.id}`}>
            {sheet.title}
          </Link>
        ) : (
          <span>source sheet deleted</span>
        )}
        {c.simulated?.runId && <span>sim from an imported run</span>}
      </div>
      <EditArea value={p.explanation} placeholder="What did this teach? Which effect did the hand model leave out?" onSave={(explanation) => attempt(() => updatePrediction(p.id, { explanation }))} />
    </div>
  );
}

// ── Sheet page ───────────────────────────────────────────────────────────

export function SheetPredictions({ note, current }: { note: Note; current: ReadonlyMap<string, number> }) {
  const { g, metrics } = useProject();
  const preds = useLiveQuery(() => getDB().predictions.where('noteId').equals(note.id).sortBy('createdAt'), [note.id]);
  if (!preds?.length) return null;
  return (
    <Card title={`Predictions from this sheet · ${preds.length}`} icon="calc" flush>
      <div className="list">
        {preds.map((p) => {
          const rev = g.revisions.find((r) => r.id === p.revisionId);
          const m = metrics.get(p.metricKey);
          const drift = sheetDrift(p, current.get(p.line));
          return (
            <div key={p.id} className="list-item small" style={{ flexWrap: 'wrap' }}>
              {rev && (
                <Link className="rev-label" to={`/p/${g.project.id}/r/${rev.id}`}>
                  {rev.label}
                </Link>
              )}
              <span className="grow">
                {m?.name ?? p.metricKey} = <span className="num">{fmtMetric(p.value, m, 4)}</span> <span className="faint">from {p.line}</span>
              </span>
              {drift !== null && (
                <span className="tiny" style={{ color: 'var(--marginal)' }} title="The recorded prediction is kept as it was">
                  sheet now gives {sheetFmt(drift, p.sheetUnit)}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}
