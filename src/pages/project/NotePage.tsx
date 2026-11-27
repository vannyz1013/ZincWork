import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { remove, update } from '../../db/repo';
import { evaluateSheet } from '../../domain/expr';
import { formatQuantity } from '../../domain/units';
import type { AssumptionState, Note, NoteKind } from '../../domain/types';
import { useDocTitle } from '../../ui/data';
import { AttachmentsPanel, LinksPanel } from '../../ui/entity';
import { relTime } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { attempt, Card, ConfirmButton, EditArea, EditText, Empty, Select, StatusSelect } from '../../ui/primitives';
import { useProject } from './context';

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
  const [src, setSrc] = useState(note.body);
  const [dirty, setDirty] = useState(false);
  const { lines } = useMemo(() => evaluateSheet(src), [src]);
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
  return (
    <Card
      title="Calculation"
      icon="calc"
      actions={
        <span className="small faint">
          {errors > 0 ? <span style={{ color: 'var(--fail)' }}>{errors} line{errors > 1 ? 's' : ''} with errors</span> : 'all lines evaluate'} · {dirty ? 'unsaved' : 'saved'}
        </span>
      }
    >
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
                </>
              ) : (
                ' '
              )}
            </div>
          ))}
        </div>
      </div>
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
          Comments start with <span className="mono">#</span>. The <span className="mono">[unit]</span> only affects display.
        </div>
      </div>
    </Card>
  );
}
