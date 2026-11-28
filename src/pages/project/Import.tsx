/**
 * Simulation import: one page, top to bottom.
 *   Source (target revision, files or paste) → Corners → Measurements (mapping) →
 *   Preview rows → Summary & import (right column)
 * Everything below the source is recomputed live from `buildPlan`, so what the
 * preview shows is exactly what the commit writes.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { getDB } from '../../db/db';
import { createPreset, importSimRun, MAX_IMPORT_BYTES, mergeRules, runInputFromPlan, updatePreset } from '../../db/simruns';
import { formatCondition, suggestDefaultCondition } from '../../domain/sim/conditions';
import { SIM_EXAMPLES } from '../../domain/sim/examples';
import { metricDim, normName, type Take } from '../../domain/sim/mapping';
import { FORMAT_LABEL, parseSource, SIMULATORS, type ColumnRole, type SourceFormat } from '../../domain/sim/parsers';
import { buildPlan, fingerprint, type ConflictPolicy, type DuplicatePolicy, type PlanRow, type PlanRule, type RowState } from '../../domain/sim/plan';
import type { MappingPresetRule, SimRunContext, SimulatorKind } from '../../domain/types';
import { currentRevision, useDocTitle } from '../../ui/data';
import { fmtDate, fmtMetric } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { attempt, Badge, Card, Empty, Select, toast } from '../../ui/primitives';
import { useProject } from './context';
import { ContextFields } from './RunContext';

interface Src {
  name: string;
  text: string;
}

const STATE_TONE: Record<RowState, string> = { ok: 'pass', warn: 'marginal', error: 'fail', ignored: '', dropped: 'outline' };
const STATE_LABEL: Record<RowState, string> = { ok: 'import', warn: 'import', error: 'problem', ignored: 'ignored', dropped: 'not imported' };
const VIA_LABEL: Record<string, string> = { rule: 'mapping', key: 'name', alias: 'alias', inferred: 'guessed', none: '' };
const AUTO = '__auto';
const IGNORE = '__ignore';
const PREVIEW_LIMIT = 400;

export function ImportPage() {
  const { g, metrics, metricList } = useProject();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const P = `/p/${g.project.id}`;
  useDocTitle(`${g.project.code} · Import simulation`);

  // ── target
  const initialRev = g.revisions.find((r) => r.id === params.get('rev'));
  const [blockId, setBlockId] = useState(initialRev?.blockId ?? g.blocks[0]?.id ?? '');
  const blockRevs = g.revisions.filter((r) => r.blockId === blockId).sort((a, b) => a.createdAt - b.createdAt);
  const [revChoice, setRevChoice] = useState(initialRev?.id ?? '');
  const revisionId = blockRevs.some((r) => r.id === revChoice) ? revChoice : (currentRevision(g, blockId)?.id ?? '');
  const rev = g.revisions.find((r) => r.id === revisionId);

  // ── source
  const [files, setFiles] = useState<Src[]>([]);
  const [pasted, setPasted] = useState('');
  const sources: Src[] = useMemo(() => (files.length ? files : pasted.trim() ? [{ name: 'pasted output', text: pasted }] : []), [files, pasted]);
  const [format, setFormat] = useState<SourceFormat | 'auto'>('auto');
  const [columnRoles, setColumnRoles] = useState<Record<string, ColumnRole>>({});
  const parsed = useMemo(() => sources.map((s) => parseSource(s, { format, columnRoles })), [sources, format, columnRoles]);
  const detectedSim = parsed.find((p) => p.simulator !== 'other')?.simulator ?? 'other';
  const [simChoice, setSimChoice] = useState<SimulatorKind | ''>('');
  const simulator = simChoice || detectedSim;

  // ── mapping
  const presets = useLiveQuery(() => getDB().mappingPresets.orderBy('name').toArray(), []) ?? [];
  const [presetId, setPresetId] = useState('');
  const preset = presets.find((p) => p.id === presetId);
  const [manual, setManual] = useState<Record<string, PlanRule>>({});
  const rules = useMemo(() => [...Object.values(manual), ...(preset?.rules ?? [])], [manual, preset]);

  // ── conditions & policies
  const projectConditions = useMemo(() => [...new Set(g.results.map((r) => r.condition))], [g.results]);
  const [defaultCondition, setDefaultCondition] = useState(() => g.project.nominalCondition?.trim() || suggestDefaultCondition(g.results.map((r) => r.condition)));
  const [cornerOverrides, setCornerOverrides] = useState<Record<string, string>>({});
  const [runContext, setRunContext] = useState<SimRunContext>({});
  const [valueOverrides, setValueOverrides] = useState<Record<string, string>>({});
  const [dupPolicy, setDupPolicy] = useState<Record<string, DuplicatePolicy>>({});
  const [conflictPolicy, setConflictPolicy] = useState<ConflictPolicy>('skip');
  const [bareChoice, setBareChoice] = useState<'si' | 'metric' | ''>('');
  const bareUnit = bareChoice || (detectedSim !== 'other' ? 'si' : 'metric');
  const existingResults = useMemo(() => g.results.filter((r) => r.revisionId === revisionId), [g.results, revisionId]);

  const plan = useMemo(
    () =>
      buildPlan({
        sources: parsed,
        metrics: metricList,
        rules,
        defaultCondition,
        existingConditions: projectConditions,
        existingResults,
        conflictPolicy,
        bareUnit,
        cornerOverrides,
        valueOverrides,
        duplicatePolicy: dupPolicy,
      }),
    [parsed, metricList, rules, defaultCondition, projectConditions, existingResults, conflictPolicy, bareUnit, cornerOverrides, valueOverrides, dupPolicy],
  );

  // ── run identity & duplicate import detection
  const fp = useMemo(() => (sources.length ? fingerprint(sources.map((s) => s.text)) : ''), [sources]);
  const sameContent = useLiveQuery(() => (fp ? getDB().simRuns.where('fingerprint').equals(fp).toArray() : []), [fp]) ?? [];
  const sameHere = sameContent.filter((r) => r.revisionId === revisionId);
  const elsewhere = sameContent.filter((r) => r.revisionId !== revisionId);
  const meta = parsed.find((p) => p.meta.title || p.meta.timestamp);
  const runAt = parsed.map((p) => p.meta.timestamp).find((t) => t !== null) ?? null;
  const autoName = meta?.meta.title?.replace(/^\*\s*/, '').slice(0, 80) || (sources.length === 1 ? sources[0]!.name : sources.length ? `${sources.length} files` : '');
  const [nameChoice, setNameChoice] = useState<string | null>(null);
  const runName = nameChoice ?? autoName;
  const [ackErrors, setAckErrors] = useState(false);
  const [ackDuplicate, setAckDuplicate] = useState(false);
  const [busy, setBusy] = useState(false);

  const blockers = [...plan.blocking];
  if (!rev) blockers.push('Choose a revision to import into');
  if (sources.length && !runName.trim()) blockers.push('Give the run a name');
  if (plan.counts.error > 0 && !ackErrors) blockers.push(`${plan.counts.error} measurement${plan.counts.error === 1 ? ' has' : 's have'} problems — fix them, or confirm they are skipped`);
  if (sameHere.length && !ackDuplicate) blockers.push('This exact output was already imported into this revision');
  const canImport = sources.length > 0 && blockers.length === 0 && !busy;

  const reset = () => {
    setCornerOverrides({});
    setValueOverrides({});
    setDupPolicy({});
    setColumnRoles({});
    setAckErrors(false);
    setAckDuplicate(false);
    setNameChoice(null);
  };

  const commit = () =>
    attempt(async () => {
      if (!rev) return;
      setBusy(true);
      try {
        const run = await importSimRun(
          runInputFromPlan(plan, {
            projectId: g.project.id,
            blockId: rev.blockId,
            revisionId: rev.id,
            name: runName,
            simulator,
            format: [...new Set(parsed.map((p) => p.format))].join(', '),
            runAt,
            sources,
            presetId: preset?.id ?? null,
            context: runContext,
          }),
        );
        toast(`Imported ${run.stats.imported} results into ${rev.label}${run.stats.replaced ? ` (${run.stats.replaced} replaced)` : ''}`);
        nav(`${P}/r/${rev.id}`);
      } finally {
        setBusy(false);
      }
    });

  if (g.blocks.length === 0)
    return (
      <div className="page">
        <Empty icon="upload" title="No design blocks yet" action={<Link className="btn" to={`${P}/design`}>Add a block</Link>}>
          Imported results belong to a revision of a block. Create a block and a revision first.
        </Empty>
      </div>
    );

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Import simulation results</h1>
          <span className="muted">
            SPICE logs and <span className="mono">.meas</span> output (ngspice, LTspice), CSV sweeps, or pasted text. Nothing is written until you import; a run can be removed later.
          </span>
        </div>
      </div>

      <datalist id="conditions-known">
        {projectConditions.filter(Boolean).sort().map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      <div className="grid-main">
        <div className="stack loose">
          <SourceCard
            {...{ files, setFiles, pasted, setPasted, format, setFormat, simChoice, setSimChoice, detectedSim, parsed }}
            onChange={reset}
            target={
              <div className="row wrap">
                <label className="field" style={{ minWidth: 180 }}>
                  <span>Block</span>
                  <Select value={blockId} options={g.blocks.map((b) => ({ value: b.id, label: b.name }))} onChange={(v) => { setBlockId(v); setRevChoice(''); }} ariaLabel="Block" />
                </label>
                <label className="field" style={{ minWidth: 220 }}>
                  <span>Revision</span>
                  {blockRevs.length ? (
                    <Select value={revisionId} options={blockRevs.map((r) => ({ value: r.id, label: `${r.label}${r.title ? ` · ${r.title}` : ''} (${r.status})` }))} onChange={setRevChoice} ariaLabel="Revision" />
                  ) : (
                    <span className="small faint">No revisions — <Link className="link" to={`${P}/b/${blockId}`}>create one</Link></span>
                  )}
                </label>
                {rev && <span className="small faint" style={{ alignSelf: 'flex-end', paddingBottom: 6 }}>{existingResults.length} results already recorded</span>}
              </div>
            }
          />

          {sources.length > 0 && (
            <>
              <CornersCard plan={plan} defaultCondition={defaultCondition} setDefaultCondition={setDefaultCondition} overrides={cornerOverrides} setOverrides={setCornerOverrides} />
              <MeasuresCard
                plan={plan}
                parsed={parsed}
                manual={manual}
                setManual={setManual}
                columnRoles={columnRoles}
                setColumnRoles={setColumnRoles}
                presetName={preset?.name}
                onSavePreset={async (name) => {
                  const add = Object.values(manual) as MappingPresetRule[];
                  if (preset && name === null) {
                    await updatePreset(preset.id, { rules: mergeRules(preset.rules, add) });
                    toast(`Preset “${preset.name}” updated`);
                  } else if (name) {
                    const p = await createPreset({ name, simulator: simulator === 'other' ? '' : simulator, rules: mergeRules(preset?.rules ?? [], add) });
                    setPresetId(p.id);
                    toast(`Preset “${p.name}” saved`);
                  }
                  setManual({});
                }}
                presetSelect={
                  <Select
                    className="small"
                    value={presetId}
                    ariaLabel="Mapping preset"
                    options={[{ value: '', label: 'No preset' }, ...presets.map((p) => ({ value: p.id, label: `${p.name} (${p.rules.length})` }))]}
                    onChange={setPresetId}
                  />
                }
              />
              <PreviewCard plan={plan} valueOverrides={valueOverrides} setValueOverrides={setValueOverrides} metricsByKey={metrics} />
            </>
          )}
        </div>

        <div className="stack">
          <div className="stack" style={{ position: 'sticky', top: 16 }}>
            <Card title="Import" icon="upload">
              {sources.length === 0 ? (
                <div className="small muted">Choose files, paste output, or load an example to see a preview here.</div>
              ) : (
                <div className="stack">
                  <div className="kv">
                    <span className="k">Into</span>
                    <span>{rev ? <Link className="link" to={`${P}/r/${rev.id}`}>{rev.label}{rev.title ? ` · ${rev.title}` : ''}</Link> : '—'}</span>
                    <span className="k">Will import</span>
                    <span className="num">
                      <b>{plan.commit.length}</b> results · {new Set(plan.commit.map((c) => c.condition)).size} corners · {new Set(plan.commit.map((c) => c.metricKey)).size} metrics
                    </span>
                    <span className="k">Excluded</span>
                    <span className="small">
                      {plan.counts.error > 0 && <Badge tone="fail">{plan.counts.error} problems</Badge>} {plan.counts.dropped > 0 && <Badge tone="outline">{plan.counts.dropped} duplicates / existing</Badge>}{' '}
                      {plan.counts.ignored > 0 && <Badge>{plan.counts.ignored} ignored</Badge>}
                      {plan.counts.error + plan.counts.dropped + plan.counts.ignored === 0 && <span className="faint">none</span>}
                    </span>
                    {runAt && (
                      <>
                        <span className="k">Simulated</span>
                        <span className="small">{new Date(runAt).toLocaleString()}</span>
                      </>
                    )}
                  </div>
                  <label className="field">
                    <span>Run name</span>
                    <input value={runName} onChange={(e) => setNameChoice(e.target.value)} placeholder="e.g. PVT sweep after Cc = 2.2p" />
                  </label>
                  <details>
                    <summary className="small muted">Testbench context (optional)</summary>
                    <div style={{ marginTop: 6 }}>
                      <ContextFields value={runContext} onChange={setRunContext} />
                      <p className="tiny faint" style={{ marginTop: 4 }}>
                        Recorded with the run. Revision comparisons warn when two runs differ here (e.g. a different load).
                      </p>
                    </div>
                  </details>
                  <div className="field">
                    <span>Numbers without a unit are</span>
                    <div className="seg">
                      <button className={bareUnit === 'si' ? 'on' : ''} onClick={() => setBareChoice('si')} title="What SPICE prints: V/s, Hz, W">SI base units</button>
                      <button className={bareUnit === 'metric' ? 'on' : ''} onClick={() => setBareChoice('metric')} title="The metric's own unit, e.g. V/µs">in the metric's unit</button>
                    </div>
                  </div>
                  {plan.conflicts.length > 0 && (
                    <label className="field">
                      <span>{plan.conflicts.length} already recorded in {rev?.label} (same metric + condition)</span>
                      <Select<ConflictPolicy>
                        value={conflictPolicy}
                        onChange={setConflictPolicy}
                        ariaLabel="Existing results"
                        options={[
                          { value: 'skip', label: 'Keep existing, skip these' },
                          { value: 'replace', label: 'Replace existing (restorable)' },
                          { value: 'keep-both', label: 'Keep both' },
                        ]}
                      />
                    </label>
                  )}
                  {plan.duplicates.length > 0 && <DuplicatesBlock plan={plan} metrics={metrics} setDupPolicy={setDupPolicy} />}
                  {sameHere.length > 0 && (
                    <div className="callout small" style={{ borderColor: 'var(--marginal)' }}>
                      Already imported into {rev?.label} as “{sameHere[0]!.name}” on {fmtDate(sameHere[0]!.createdAt)}.
                      <label className="row" style={{ marginTop: 6 }}>
                        <input type="checkbox" checked={ackDuplicate} onChange={(e) => setAckDuplicate(e.target.checked)} /> Import again anyway
                      </label>
                    </div>
                  )}
                  {elsewhere.length > 0 && (
                    <div className="small faint">
                      Same content was imported into{' '}
                      {elsewhere.map((r, i) => (
                        <span key={r.id}>
                          {i > 0 && ', '}
                          <Link className="link" to={`/p/${r.projectId}/r/${r.revisionId}`}>{g.revisions.find((x) => x.id === r.revisionId)?.label ?? 'another revision'}</Link>
                        </span>
                      ))}
                      . Check the target revision.
                    </div>
                  )}
                  {plan.counts.error > 0 && (
                    <label className="row small">
                      <input type="checkbox" checked={ackErrors} onChange={(e) => setAckErrors(e.target.checked)} /> Skip the {plan.counts.error} measurement{plan.counts.error === 1 ? '' : 's'} with problems
                    </label>
                  )}
                  {blockers.length > 0 && (
                    <ul className="small" style={{ margin: 0, paddingLeft: 18, color: 'var(--text-2)' }}>
                      {blockers.map((b) => (
                        <li key={b}>{b}</li>
                      ))}
                    </ul>
                  )}
                  <button className="btn primary" disabled={!canImport} onClick={commit}>
                    <Icon name="upload" /> Import {plan.commit.length} result{plan.commit.length === 1 ? '' : 's'}
                    {rev ? ` into ${rev.label}` : ''}
                  </button>
                </div>
              )}
            </Card>
            {rev && <RunsList revisionId={rev.id} />}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Source ───────────────────────────────────────────────────────────────

function SourceCard(props: {
  files: Src[];
  setFiles: (f: Src[]) => void;
  pasted: string;
  setPasted: (s: string) => void;
  format: SourceFormat | 'auto';
  setFormat: (f: SourceFormat | 'auto') => void;
  simChoice: SimulatorKind | '';
  setSimChoice: (s: SimulatorKind | '') => void;
  detectedSim: SimulatorKind;
  parsed: ReturnType<typeof parseSource>[];
  target: ReactNode;
  onChange: () => void;
}) {
  const { files, setFiles, pasted, setPasted, format, setFormat, simChoice, setSimChoice, detectedSim, parsed, target, onChange } = props;
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const load = async (list: FileList | null) => {
    if (!list?.length) return;
    await attempt(async () => {
      const arr = [...list];
      const total = arr.reduce((a, f) => a + f.size, 0);
      if (total > MAX_IMPORT_BYTES) throw new Error(`Files total ${(total / 1048576).toFixed(1)} MB; an import is limited to 5 MB of text. Binary .raw waveforms are not supported.`);
      const read = await Promise.all(arr.map(async (f) => ({ name: f.name, text: await f.text() })));
      const binary = read.find((r) => r.text.slice(0, 4000).includes('\u0000'));
      if (binary) throw new Error(`“${binary.name}” looks binary. Import .meas logs or CSV — binary .raw waveforms are not supported.`);
      onChange();
      setFiles([...files.filter((f) => !read.some((r) => r.name === f.name)), ...read]);
    });
    if (input.current) input.current.value = '';
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void load(e.dataTransfer.files);
  };
  const problems = parsed.flatMap((p) => p.problems);
  return (
    <Card title="Source" icon="upload">
      <div className="stack">
        {target}
        <div
          className={`drop ${over ? 'over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={drop}
        >
          <input ref={input} type="file" multiple accept=".log,.txt,.csv,.tsv,.out,.meas,.mt0,.lis" style={{ display: 'none' }} onChange={(e) => void load(e.target.files)} />
          <button className="btn sm" onClick={() => input.current?.click()}>
            <Icon name="upload" /> Choose files
          </button>{' '}
          or drop them here · several files = several corners (named from the file name if the output does not say)
        </div>
        {files.length > 0 ? (
          <div className="row wrap">
            {files.map((f) => (
              <span key={f.name} className="chip">
                <span className="mono">{f.name}</span>
                <span className="faint">{(f.text.length / 1024).toFixed(1)} kB</span>
                <button
                  aria-label={`Remove ${f.name}`}
                  onClick={() => {
                    onChange();
                    setFiles(files.filter((x) => x !== f));
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : (
          <textarea
            className="mono"
            rows={6}
            value={pasted}
            onChange={(e) => {
              if (!pasted) onChange();
              setPasted(e.target.value);
            }}
            placeholder={'…or paste simulator output here, e.g.\n\ndc_gain = 7.81e+01\nugf     = 2.08e+07\npm      = 6.15e+01 at= 2.08e+07'}
            aria-label="Pasted simulator output"
          />
        )}
        <div className="row wrap small">
          <span className="faint">Format</span>
          <Select<SourceFormat | 'auto'>
            className="small"
            value={format}
            onChange={setFormat}
            ariaLabel="Format"
            options={[{ value: 'auto', label: `Auto${parsed.length ? ` · ${[...new Set(parsed.map((p) => FORMAT_LABEL[p.format]))].join(', ')}` : ''}` }, ...(Object.keys(FORMAT_LABEL) as SourceFormat[]).map((f) => ({ value: f, label: FORMAT_LABEL[f] }))]}
          />
          <span className="faint">Simulator</span>
          <Select<SimulatorKind | ''>
            className="small"
            value={simChoice}
            onChange={setSimChoice}
            ariaLabel="Simulator"
            options={[{ value: '', label: `Auto · ${detectedSim}` }, ...SIMULATORS.map((s) => ({ value: s, label: s }))]}
          />
          <div className="grow" />
          <Select
            className="small"
            value=""
            ariaLabel="Load an example"
            options={[{ value: '', label: 'Load an example…' }, ...SIM_EXAMPLES.map((e) => ({ value: e.name, label: e.name }))]}
            onChange={(v) => {
              const e = SIM_EXAMPLES.find((x) => x.name === v);
              if (!e) return;
              onChange();
              setFiles([{ name: e.name, text: e.text }]);
              toast(e.description);
            }}
          />
        </div>
        {problems.length > 0 && (
          <details className="small">
            <summary className="faint">{problems.length} line{problems.length === 1 ? '' : 's'} not read as measurements</summary>
            <table className="t">
              <tbody>
                {problems.slice(0, 50).map((p, i) => (
                  <tr key={i}>
                    <td className="mono faint nowrap">{p.ref}</td>
                    <td className="mono ellipsis" style={{ maxWidth: 320 }}>{p.text}</td>
                    <td className="small">{p.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
      </div>
    </Card>
  );
}

// ── Corners ──────────────────────────────────────────────────────────────

function CornersCard({
  plan,
  defaultCondition,
  setDefaultCondition,
  overrides,
  setOverrides,
}: {
  plan: ReturnType<typeof buildPlan>;
  defaultCondition: string;
  setDefaultCondition: (s: string) => void;
  overrides: Record<string, string>;
  setOverrides: (o: Record<string, string>) => void;
}) {
  const multiSource = new Set(plan.corners.map((c) => c.sourceIndex)).size > 1;
  return (
    <Card
      title={`Corners · ${plan.corners.length}`}
      icon="compare"
      flush
      actions={
        <label className="row small">
          <span className="faint">Default condition</span>
          <input className="small" style={{ width: 150 }} value={defaultCondition} placeholder="nominal" onChange={(e) => setDefaultCondition(e.target.value)} aria-label="Default condition" list="conditions-known" />
        </label>
      }
    >
      <div className="table-wrap">
        <table className="t">
          <thead>
            <tr>
              <th>In the source</th>
              <th>Read as</th>
              <th>Recorded as (condition)</th>
              <th className="r">Values</th>
            </tr>
          </thead>
          <tbody>
            {plan.corners.map((c) => (
              <tr key={c.key}>
                <td className="small">
                  {multiSource && <div className="faint mono tiny">{c.sourceName}</div>}
                  <span className="mono">{c.sourceLabel || <span className="faint">— none —</span>}</span>
                </td>
                <td className="small">
                  <div className="row wrap" style={{ gap: 4 }}>
                    {c.fields.process && <span className="chip">process {c.fields.process}</span>}
                    {c.fields.tempC !== undefined && <span className="chip">{c.fields.tempC} °C</span>}
                    {c.fields.supplyV !== undefined && <span className="chip">{c.fields.supplyV} V</span>}
                    {Object.entries(c.fields.custom).map(([k, v]) => (
                      <span key={k} className="chip">{k}={v}</span>
                    ))}
                    {!formatCondition(c.fields) && <span className="faint">uses default</span>}
                  </div>
                  {c.notes.map((n, i) => (
                    <div key={i} className={`tiny ${n.level === 'warn' ? 't-warn' : 'faint'}`}>{n.text}</div>
                  ))}
                </td>
                <td style={{ minWidth: 170 }}>
                  <input
                    className="small w-full"
                    value={c.condition}
                    placeholder="nominal"
                    list="conditions-known"
                    aria-label={`Condition for ${c.sourceLabel || 'default corner'}`}
                    onChange={(e) => setOverrides({ ...overrides, [c.key]: e.target.value })}
                  />
                  {c.overridden && (
                    <button className="btn ghost sm" style={{ height: 20, padding: '0 4px' }} onClick={() => setOverrides(Object.fromEntries(Object.entries(overrides).filter(([k]) => k !== c.key)))}>
                      reset to “{c.autoCondition || 'nominal'}”
                    </button>
                  )}
                </td>
                <td className="num r faint">{c.rows}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// ── Measurements / mapping ───────────────────────────────────────────────

function MeasuresCard({
  plan,
  parsed,
  manual,
  setManual,
  columnRoles,
  setColumnRoles,
  presetSelect,
  presetName,
  onSavePreset,
}: {
  plan: ReturnType<typeof buildPlan>;
  parsed: ReturnType<typeof parseSource>[];
  manual: Record<string, PlanRule>;
  setManual: (m: Record<string, PlanRule>) => void;
  columnRoles: Record<string, ColumnRole>;
  setColumnRoles: (r: Record<string, ColumnRole>) => void;
  presetSelect: ReactNode;
  presetName: string | undefined;
  /** null = update the selected preset; a string = save as a new preset with that name. */
  onSavePreset: (name: string | null) => Promise<void>;
}) {
  const { metrics, metricList } = useProject();
  const [saveAs, setSaveAs] = useState<string | null>(null);
  const columns = parsed.flatMap((p) => p.columns.map((c) => ({ ...c, file: p.name, format: p.format }))).filter((c, i, a) => a.findIndex((x) => x.header === c.header) === i);
  const manualCount = Object.keys(manual).length;
  const setRule = (name: string, patch: Partial<PlanRule> | null, current: string | null) => {
    const k = normName(name) || name;
    const next = { ...manual };
    if (patch === null) delete next[k];
    else next[k] = { source: name, metricKey: current, ...next[k], ...patch };
    setManual(next);
  };
  return (
    <Card
      title={`Measurements · ${plan.measures.length}`}
      icon="tradeoff"
      flush
      actions={
        <span className="row small">
          {presetSelect}
          {manualCount > 0 && presetName && (
            <button className="btn sm" onClick={() => void attempt(() => onSavePreset(null))}>
              Save {manualCount} to “{presetName}”
            </button>
          )}
          {manualCount > 0 &&
            (saveAs === null ? (
              <button className="btn sm" onClick={() => setSaveAs('')}>
                Save as preset…
              </button>
            ) : (
              <form
                className="row"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!saveAs.trim()) return;
                  void attempt(async () => {
                    await onSavePreset(saveAs.trim());
                    setSaveAs(null);
                  });
                }}
              >
                <input className="small" autoFocus placeholder="Preset name" value={saveAs} onChange={(e) => setSaveAs(e.target.value)} aria-label="Preset name" />
                <button className="btn sm primary" type="submit">Save</button>
              </form>
            ))}
        </span>
      }
    >
      <div className="table-wrap">
        <table className="t">
          <thead>
            <tr>
              <th>Source name</th>
              <th className="hide-sm">Sample</th>
              <th>Metric</th>
              <th>Source unit</th>
              <th className="hide-sm">Use</th>
              <th className="r">n</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {plan.measures.map((m) => {
              const k = normName(m.name) || m.name;
              const rule = manual[k];
              const metric = m.metricKey ? metrics.get(m.metricKey) : undefined;
              const dim = metric ? metricDim(metric) : null;
              const sel = rule ? (rule.metricKey ?? IGNORE) : AUTO;
              const autoLabel = m.match.via === 'rule' ? (m.match.ignored ? 'ignored by preset' : `${metrics.get(m.match.metricKey ?? '')?.name ?? m.match.metricKey} · preset`) : m.metricKey ? `${metric?.name ?? m.metricKey} · ${VIA_LABEL[m.match.via]}` : 'not recognised';
              return (
                <tr key={k}>
                  <td className="mono small nowrap">{m.name}</td>
                  <td className="mono small faint hide-sm ellipsis" style={{ maxWidth: 140 }}>{m.sample}</td>
                  <td>
                    <select
                      className={`small ${!m.metricKey && !m.match.ignored ? 'qty-err' : ''}`}
                      value={sel}
                      aria-label={`Metric for ${m.name}`}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === AUTO) setRule(m.name, null, null);
                        else setRule(m.name, { metricKey: v === IGNORE ? null : v }, m.metricKey);
                      }}
                    >
                      <option value={AUTO}>{rule ? 'Automatic' : autoLabel}</option>
                      <option value={IGNORE}>Ignore this measurement</option>
                      <optgroup label="Metrics">
                        {metricList.map((x) => (
                          <option key={x.key} value={x.key}>
                            {x.name} ({x.unit || '—'})
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </td>
                  <td>
                    <input
                      className="small"
                      style={{ width: 90 }}
                      value={rule?.unit ?? ''}
                      placeholder={m.declaredUnit || (metric ? 'from value' : '')}
                      aria-label={`Source unit for ${m.name}`}
                      disabled={!m.metricKey}
                      onChange={(e) => setRule(m.name, { unit: e.target.value }, m.metricKey)}
                    />
                  </td>
                  <td className="hide-sm small">
                    {(m.canTakeAt || m.canTakePhase) && m.metricKey && (
                      <select className="small" value={rule?.take ?? m.take} aria-label={`Which value of ${m.name}`} onChange={(e) => setRule(m.name, { take: e.target.value as Take }, m.metricKey)}>
                        <option value="value">value</option>
                        {m.canTakeAt && <option value="at">“at” value</option>}
                        {m.canTakePhase && <option value="phase">phase</option>}
                      </select>
                    )}
                    {(dim === 'power' || dim === 'current') && (
                      <label className="row tiny" title="SPICE reports current drawn from a supply as negative">
                        <input type="checkbox" checked={!!(rule?.abs ?? m.abs)} onChange={(e) => setRule(m.name, { abs: e.target.checked }, m.metricKey)} /> magnitude
                      </label>
                    )}
                  </td>
                  <td className="num r faint">{m.count}</td>
                  <td className="nowrap">
                    {m.match.ignored || (rule && rule.metricKey === null) ? (
                      <Badge>ignored</Badge>
                    ) : m.errors > 0 ? (
                      <Badge tone="fail">{m.errors} problem{m.errors === 1 ? '' : 's'}</Badge>
                    ) : m.warnings > 0 ? (
                      <Badge tone="marginal">check</Badge>
                    ) : (
                      <Badge tone="pass">ok</Badge>
                    )}
                    {rule && <span className="tiny faint"> · manual</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {columns.length > 0 && (
        <details className="small" style={{ padding: '8px 16px', borderTop: '1px solid var(--line)' }}>
          <summary className="faint">CSV columns · {columns.length} (change what a column means)</summary>
          <div className="row wrap" style={{ marginTop: 8 }}>
            {columns.map((c) => (
              <label key={c.header} className="chip">
                <span className="mono">{c.header}</span>
                <select
                  className="small"
                  value={columnRoles[c.header] ?? c.role}
                  aria-label={`Role of column ${c.header}`}
                  onChange={(e) => setColumnRoles({ ...columnRoles, [c.header]: e.target.value as ColumnRole })}
                  style={{ border: 0, background: 'transparent', height: 20 }}
                >
                  <option value="measurement">{c.format === 'csv-matrix' ? '—' : 'measurement'}</option>
                  <option value="condition">{c.format === 'csv-matrix' ? 'corner' : 'condition'}</option>
                  <option value="run">run id</option>
                  <option value="ignore">ignore</option>
                </select>
              </label>
            ))}
          </div>
        </details>
      )}
    </Card>
  );
}

// ── Duplicates ───────────────────────────────────────────────────────────

function DuplicatesBlock({ plan, metrics, setDupPolicy }: { plan: ReturnType<typeof buildPlan>; metrics: Map<string, { name: string }>; setDupPolicy: (f: (p: Record<string, DuplicatePolicy>) => Record<string, DuplicatePolicy>) => void }) {
  const all = (policy: DuplicatePolicy) => setDupPolicy(() => Object.fromEntries(plan.duplicates.map((d) => [d.key, policy])));
  return (
    <div className="stack tight">
      <span className="small">
        {plan.duplicates.length} metric/condition pair{plan.duplicates.length === 1 ? ' has' : 's have'} several values
      </span>
      <div className="row wrap small">
        <span className="faint">all:</span>
        {(['worst', 'best', 'first', 'last', 'all'] as const).map((p) => (
          <button key={p} className="btn ghost sm" style={{ height: 22 }} onClick={() => all(p)}>
            {p === 'all' ? 'keep all' : p}
          </button>
        ))}
      </div>
      <div style={{ maxHeight: 160, overflowY: 'auto' }}>
        {plan.duplicates.map((d) => (
          <div key={d.key} className="row small" style={{ gap: 6 }}>
            <span className="grow ellipsis">
              {metrics.get(d.metricKey)?.name ?? d.metricKey} @ {d.condition || 'nominal'} <span className="faint">×{d.rowIds.length}</span>
            </span>
            <Select<DuplicatePolicy>
              className="small"
              value={d.policy}
              ariaLabel={`Duplicates of ${d.metricKey} at ${d.condition}`}
              onChange={(v) => setDupPolicy((p) => ({ ...p, [d.key]: v }))}
              options={[
                { value: 'worst', label: 'keep worst' },
                { value: 'best', label: 'keep best' },
                { value: 'first', label: 'keep first' },
                { value: 'last', label: 'keep last' },
                { value: 'all', label: 'keep all' },
              ]}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Preview ──────────────────────────────────────────────────────────────

function PreviewCard({
  plan,
  valueOverrides,
  setValueOverrides,
  metricsByKey,
}: {
  plan: ReturnType<typeof buildPlan>;
  valueOverrides: Record<string, string>;
  setValueOverrides: (v: Record<string, string>) => void;
  metricsByKey: Map<string, import('../../domain/types').MetricDef>;
}) {
  const [filter, setFilter] = useState<'all' | 'problems' | 'import'>(plan.counts.error > 0 ? 'problems' : 'all');
  const rows = plan.rows.filter((r) => (filter === 'all' ? true : filter === 'problems' ? r.state === 'error' || r.state === 'warn' : r.state === 'ok' || r.state === 'warn'));
  const editable = (r: PlanRow) => r.metric && r.issues.some((i) => i.code === 'invalid' || i.code === 'missing' || i.code === 'unit' || i.code === 'unit-mismatch' || i.code === 'edited');
  return (
    <Card
      title="Preview"
      icon="check"
      flush
      actions={
        <div className="seg">
          <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>All {plan.rows.length}</button>
          <button className={filter === 'problems' ? 'on' : ''} onClick={() => setFilter('problems')}>Needs a look {plan.counts.error + plan.counts.warn}</button>
          <button className={filter === 'import' ? 'on' : ''} onClick={() => setFilter('import')}>Will import {plan.commit.length}</button>
        </div>
      }
    >
      {rows.length === 0 ? (
        <div className="empty small">Nothing in this view.</div>
      ) : (
        <div className="table-wrap" style={{ maxHeight: 560, overflowY: 'auto' }}>
          <table className="t">
            <thead>
              <tr>
                <th>Condition</th>
                <th>Measurement → metric</th>
                <th>As written</th>
                <th className="r">Value</th>
                <th>Notes</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, PREVIEW_LIMIT).map((r) => (
                <tr key={r.id} className={r.state === 'ignored' || r.state === 'dropped' ? 'faint' : ''}>
                  <td className="small nowrap">{r.condition || <span className="faint">nominal</span>}</td>
                  <td className="small">
                    <span className="mono">{r.record.name}</span>
                    {r.metric && <span className="faint"> → {r.metric.name}</span>}
                    <div className="tiny faint mono">{r.record.ref}</div>
                  </td>
                  <td className="small mono">
                    {editable(r) ? (
                      <input
                        className={`small ${r.state === 'error' ? 'qty-err' : ''}`}
                        style={{ width: 110 }}
                        value={valueOverrides[r.id] ?? r.record.valueText}
                        aria-label={`Value for ${r.record.name} at ${r.condition}`}
                        onChange={(e) => setValueOverrides({ ...valueOverrides, [r.id]: e.target.value })}
                      />
                    ) : (
                      <>
                        {r.valueText}
                        {r.take === 'at' && r.record.at && <span className="faint"> at {r.record.at}</span>}
                      </>
                    )}
                    {(r.unit || r.record.unitHint) && <span className="faint"> [{r.unit || r.record.unitHint}]</span>}
                  </td>
                  <td className="num r nowrap">{r.value !== null ? fmtMetric(r.value, metricsByKey.get(r.metric!.key), 4) : '—'}</td>
                  <td className="small" style={{ maxWidth: 320 }}>
                    {r.issues.map((i, k) => (
                      <div key={k} className={i.level === 'error' ? 't-err' : i.level === 'warn' ? 't-warn' : 'faint'}>
                        {i.text}
                      </div>
                    ))}
                  </td>
                  <td>
                    <Badge tone={STATE_TONE[r.state]}>{STATE_LABEL[r.state]}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > PREVIEW_LIMIT && <div className="small faint" style={{ padding: '8px 16px' }}>Showing {PREVIEW_LIMIT} of {rows.length} rows. Every row is still validated and counted.</div>}
        </div>
      )}
    </Card>
  );
}

// ── Runs already in the revision ─────────────────────────────────────────

export function RunsList({ revisionId, compact = true }: { revisionId: string; compact?: boolean }) {
  const runs = useLiveQuery(() => getDB().simRuns.where('revisionId').equals(revisionId).reverse().sortBy('createdAt'), [revisionId]);
  if (!runs?.length) return null;
  return (
    <Card title={`Earlier imports · ${runs.length}`} icon="history" flush>
      <div className="list">
        {runs.slice(0, compact ? 6 : runs.length).map((r) => (
          <div key={r.id} className="list-item small">
            <span className="grow ellipsis">{r.name}</span>
            <span className="faint num">{r.stats.imported}</span>
            <span className="faint">{fmtDate(r.createdAt)}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}
