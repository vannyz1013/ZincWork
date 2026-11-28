import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { remove, update } from '../../db/repo';
import { evaluateSheet, type SheetLine } from '../../domain/expr';
import { paramRef, resolveParams } from '../../domain/params';
import { formatQuantity } from '../../domain/units';
import type { AssumptionState, Note, NoteKind, Revision } from '../../domain/types';
import { currentRevision, useDocTitle } from '../../ui/data';
import { AttachmentsPanel, LinksPanel } from '../../ui/entity';
import { relTime } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { attempt, Card, ConfirmButton, EditArea, EditText, Empty, Select, StatusSelect } from '../../ui/primitives';
import { useProject } from './context';
import { PredictModal, SheetPredictions } from './Predictions';

const KINDS: { value: NoteKind; label: string }[] = [
  { value: 'note', label: 'Engineering note' },
  { value: 'calculation', label: 'Calculation sheet' },
  { value: 'assumption', label: 'Assumption' },
];
const A_STATES: AssumptionState[] = ['open', 'validated', 'invalidated'];

export function NotePage() {
  const { nid } = useParams();
  const { g } = useProject();
  const nav = useNavigate();
  const n = g.notes.find((x) => x.id === nid);
  useDocTitle(n?.title);
  if (!n) return <div className="page"><Empty title="Note not found" /></div>;
  const save = (patch: Partial<Note>) => attempt(() => update('note', n.id, patch));
  const back = n.blockId ? `/p/${g.project.id}/b/${n.blockId}` : `/p/${g.project.id}/design`;
  const revs = g.revisions.filter((r) => !n.blockId || r.blockId === n.blockId);
  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <div className="row wrap">
            <Select className="small" value={n.kind} options={KINDS} onChange={(kind) => save({ kind })} ariaLabel="Note kind" />
            {n.kind === 'assumption' && <StatusSelect value={n.assumption} options={A_STATES} onChange={(assumption) => save({ assumption })} />}
            <label className="row small muted">
              <input type="checkbox" checked={n.pinned} onChange={(e) => save({ pinned: e.target.checked })} /> pinned
            </label>
            <span className="faint small">edited {relTime(n.updatedAt)}</span>
          </div>
          <EditText className="h1" value={n.title} placeholder="Title" onSave={(title) => save({ title })} ariaLabel="Note title" />
          <div className="row wrap small">
            <span className="faint">Block</span>
            <Select
              className="small"
              value={n.blockId ?? ''}
              options={[{ value: '', label: '— project —' }, ...g.blocks.map((b) => ({ value: b.id, label: b.name }))]}
              onChange={(v) => save({ blockId: v || null, revisionId: null })}
            />
            <span className="faint">Revision</span>
            <Select className="small" value={n.revisionId ?? ''} options={[{ value: '', label: '—' }, ...revs.map((r) => ({ value: r.id, label: `${r.label} ${r.title}` }))]} onChange={(v) => save({ revisionId: v || null })} />
          </div>
        </div>
      </div>
      <div className="grid-main">
        <div className="stack">
          {n.kind === 'calculation' ? (
            <CalcSheet key={n.id} note={n} />
          ) : (
            <Card>
              <EditArea
                value={n.body}
                placeholder={n.kind === 'assumption' ? 'What are you assuming, why is it reasonable, and how will you validate it?' : 'Write…'}
                onSave={(body) => save({ body })}
                minRows={14}
              />
            </Card>
          )}
        </div>
        <div className="stack">
          {n.kind === 'calculation' && <CalcHelp />}
          <LinksPanel refr={{ type: 'note', id: n.id }} />
          <AttachmentsPanel refr={{ type: 'note', id: n.id }} />
          <div>
            <ConfirmButton
              className="btn sm danger"
              onConfirm={() =>
                attempt(async () => {
                  await remove('note', n.id);
                  nav(back);
                }, 'Note deleted')
              }
            >
              <Icon name="trash" /> Delete note
            </ConfirmButton>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Live calculation sheet: source on the left, evaluated values aligned line-by-line on the right. */
function CalcSheet({ note }: { note: Note }) {
  const { g } = useProject();
  const [src, setSrc] = useState(note.body);
  const [dirty, setDirty] = useState(false);
  // Which revision's parameters `@name` reads: the sheet's own revision, else one the user picks
  // (default: the block's current revision), so one sheet stays useful across revisions.
  const candidates = g.revisions.filter((r) => !note.blockId || r.blockId === note.blockId).sort((a, b) => a.createdAt - b.createdAt);
  const fallback = note.blockId ? currentRevision(g, note.blockId) : undefined;
  const [pickedRev, setPickedRev] = useState<string>('');
  const ctxRev: Revision | undefined = note.revisionId ? g.revisions.find((r) => r.id === note.revisionId) : (candidates.find((r) => r.id === pickedRev) ?? fallback);
  const params = useMemo(() => (ctxRev ? resolveParams(ctxRev.params) : null), [ctxRev]);
  const { lines, vars } = useMemo(() => evaluateSheet(src, { params }), [src, params]);
  const [predicting, setPredicting] = useState<SheetLine | null>(null);
  // Debounced autosave + save on unmount; the latest text is kept in a ref so
  // timers and cleanup never write a stale version.
  const latest = useRef({ src, dirty });
  latest.current = { src, dirty };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commit = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (latest.current.dirty) {
      const body = latest.current.src;
      void attempt(() => update('note', note.id, { body }));
      setDirty(false);
    }
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => () => commitRef.current(), []);
  useEffect(() => {
    if (!dirty) return;
    timer.current = setTimeout(() => commitRef.current(), 1200);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [src, dirty]);
  const errors = lines.filter((l) => l.error).length;
  const usesParams = /@[A-Za-z_]/.test(src);
  return (
    <>
    <Card
      title="Calculation"
      icon="calc"
      actions={
        <span className="small faint">
          {errors > 0 ? <span style={{ color: 'var(--fail)' }}>{errors} line{errors > 1 ? 's' : ''} with errors</span> : 'all lines evaluate'} · {dirty ? 'unsaved' : 'saved'}
        </span>
      }
    >
      <div className="row wrap small" style={{ gap: 8, marginBottom: 10 }}>
        <span className="faint">Parameters (@name) from</span>
        {note.revisionId ? (
          <span className="rev-label" title="This sheet belongs to a revision">{ctxRev?.label ?? '—'}</span>
        ) : candidates.length ? (
          <Select
            className="small"
            value={ctxRev?.id ?? ''}
            ariaLabel="Revision whose parameters the sheet reads"
            options={candidates.map((r) => ({ value: r.id, label: `${r.label} ${r.title}${r.id === fallback?.id ? ' (current)' : ''}` }))}
            onChange={setPickedRev}
          />
        ) : (
          <span className="faint">no revision{note.blockId ? ' in this block' : ''}</span>
        )}
        {!usesParams && ctxRev && ctxRev.params.length > 0 && <span className="faint tiny">— write @name to use one</span>}
      </div>
      <div className="calc">
        <textarea
          aria-label="Calculation source"
          spellCheck={false}
          value={src}
          rows={Math.max(14, lines.length + 2)}
          onChange={(e) => {
            setSrc(e.target.value);
            setDirty(true);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 's') {
              e.preventDefault();
              commit();
            }
          }}
        />
        <div className="out" aria-label="Results">
          {lines.map((l) => (
            <div key={l.line} className={l.kind === 'blank' || l.kind === 'comment' ? 'skip' : ''} title={l.error ?? (l.value !== undefined ? String(l.value) : '')}>
              <span className="ln">{l.line}</span>
              {l.error ? (
                <span className="err">⚠ {l.error}</span>
              ) : l.value !== undefined ? (
                <>
                  {l.name && <span className="name">{l.name} = </span>}
                  <span className="val">{formatQuantity(l.value, l.unit ?? '', { digits: 4, si: !!l.unit && !['dB', '°', '%'].includes(l.unit) })}</span>
                  {l.params && l.params.length > 0 && (
                    <span className="param-src" title={`Uses ${ctxRev?.label ?? 'revision'} parameters: ${l.params.map((r) => `@${r} = ${params?.get(r)?.raw ?? '?'}`).join(', ')}`}>
                      @{ctxRev?.label}
                    </span>
                  )}
                  {l.kind === 'assign' && l.name && ctxRev && (
                    <button className="predict-btn" onClick={() => setPredicting(l)} aria-label={`Record ${l.name} as a prediction for ${ctxRev.label}`} title={`Record ${l.name} as a prediction for ${ctxRev.label}`}>
                      predict
                    </button>
                  )}
                </>
              ) : (
                ' '
              )}
            </div>
          ))}
        </div>
      </div>
    </Card>
    {ctxRev && <ParamsPanel rev={ctxRev} params={params} />}
    <SheetPredictions note={note} current={vars} />
    {predicting && ctxRev && <PredictModal note={note} line={predicting} revision={ctxRev} params={params} onClose={() => setPredicting(null)} />}
    </>
  );
}

/** The revision parameters a sheet can read, with how each one was understood. */
function ParamsPanel({ rev, params }: { rev: Revision; params: ReturnType<typeof resolveParams> | null }) {
  if (!rev.params.length) return null;
  return (
    <Card title={`${rev.label} parameters`} icon="spec" flush actions={<span className="faint small">read-only here · edit on the revision</span>}>
      <table className="t">
        <tbody>
          {rev.params.map((p, i) => {
            const ref = paramRef(p.name);
            const v = ref ? params?.get(ref) : undefined;
            return (
              <tr key={`${i}-${p.name}`}>
                <td className="mono small">{ref ? `@${ref}` : <span className="faint">—</span>}</td>
                <td className="small">{p.name}</td>
                <td className="mono small">{p.value}</td>
                <td className="small r">
                  {!v ? null : 'error' in v ? <span className="faint">{v.error}</span> : <span className="num">{formatQuantity(v.value, '', { digits: 4, si: true })}</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}

function CalcHelp() {
  return (
    <Card title="Sheet syntax" icon="calc">
      <div className="stack tight small muted">
        <div>
          <span className="mono">name = expr [unit]</span> — one per line; later lines use earlier names.
        </div>
        <div>
          SI suffixes: <span className="mono">f p n u m k meg M G</span> (<span className="mono">m</span> = milli, <span className="mono">M</span>/<span className="mono">meg</span> = mega).
        </div>
        <div>
          Operators: <span className="mono">+ − * / ^</span> and <span className="mono">a || b</span> for parallel (lowest precedence).
        </div>
        <div>
          Functions: <span className="mono">sqrt ln log10 exp abs min max pow db dbp sin cos tan atan</span>
        </div>
        <div>
          Constants: <span className="mono">pi kB q eps0 epsSiO2</span>
        </div>
        <div>
          Comments start with <span className="mono">#</span>. The <span className="mono">[unit]</span> sets how a value is shown and read as a prediction (no unit = SI).
        </div>
        <div>
          <span className="mono">@Cc</span> reads the revision parameter “Cc” (other characters become <span className="mono">_</span>: “M1 W” → <span className="mono">@M1_W</span>). Sheet variables never shadow it.
        </div>
        <div>
          <b>predict</b> on a line records its value as a prediction of a metric for the revision, to check against simulation later.
        </div>
      </div>
    </Card>
  );
}
