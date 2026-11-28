import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link as RLink, useNavigate } from 'react-router-dom';
import { getDB } from '../db/db';
import { addAttachment, ENTITY_LABEL, link, linksOf, removeAttachment, titleOf, unlink } from '../db/repo';
import { entityHref, HIT_LABEL, searchAll, type SearchHit } from '../db/search';

export { entityHref, searchAll, type SearchHit };
import type { EntityRef, EntityType, LinkRelation } from '../domain/types';
import { Icon } from './icons';
import { attempt, Card, ConfirmButton, Modal, Select } from './primitives';

export const TYPE_ICON: Record<EntityType, string> = {
  project: 'portfolio',
  block: 'block',
  revision: 'revision',
  spec: 'spec',
  issue: 'issue',
  failure: 'failure',
  decision: 'decision',
  review: 'review',
  finding: 'review',
  note: 'note',
  milestone: 'milestone',
};

type AnyEntity = Record<string, unknown> & { id: string };

const TABLE: Record<EntityType, string> = {
  project: 'projects',
  block: 'blocks',
  revision: 'revisions',
  spec: 'specs',
  issue: 'issues',
  failure: 'failures',
  decision: 'decisions',
  review: 'reviews',
  finding: 'findings',
  note: 'notes',
  milestone: 'milestones',
};

/** null = deleted / missing (undefined is reserved for "still loading"). */
async function loadEntity(ref: EntityRef): Promise<AnyEntity | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ((await (getDB() as any)[TABLE[ref.type]].get(ref.id)) as AnyEntity | undefined) ?? null;
}

export function EntityLink({ refr, showType = true }: { refr: EntityRef; showType?: boolean }) {
  const e = useLiveQuery(() => loadEntity(refr), [refr.type, refr.id]);
  if (e === undefined) return <span className="faint">…</span>;
  if (e === null)
    return (
      <span className="row faint" style={{ gap: 6 }} title="This item has since been deleted">
        <Icon name={TYPE_ICON[refr.type]} />
        {showType && <span className="small nowrap">{ENTITY_LABEL[refr.type]}</span>}
        <span className="small" style={{ fontStyle: 'italic' }}>deleted</span>
      </span>
    );
  return (
    <RLink className="row link" style={{ gap: 6, minWidth: 0 }} to={entityHref(refr.type, e)}>
      <Icon name={TYPE_ICON[refr.type]} className="faint" />
      {showType && <span className="faint small nowrap">{ENTITY_LABEL[refr.type]}</span>}
      <span className="ellipsis">{titleOf(refr.type, e)}</span>
    </RLink>
  );
}

// ── Search UI ──────────────────────────────────────────────────────────

export function SearchList({
  types,
  onPick,
  exclude = [],
  placeholder = types ? 'Search projects, revisions, issues, failure cases…' : 'Search projects, revisions, results, runs, specs, failure cases…',
  autoFocus = true,
}: {
  types?: EntityType[];
  onPick: (h: SearchHit) => void;
  exclude?: string[];
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const typesKey = types?.join(',') ?? '';
  const hits = useLiveQuery(() => searchAll(q, types), [q, typesKey]) ?? [];
  const shown = hits.filter((h) => !exclude.includes(h.id));
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => setSel(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);
  return (
    <div className="palette" style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <input
        className="q"
        autoFocus={autoFocus}
        placeholder={placeholder}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSel((s) => Math.min(s + 1, shown.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSel((s) => Math.max(s - 1, 0));
          } else if (e.key === 'Enter' && shown[sel]) onPick(shown[sel]);
        }}
      />
      <div className="results" ref={listRef} style={{ maxHeight: '50vh' }}>
        {shown.length === 0 && <div className="empty small">No matches</div>}
        {shown.map((h, i) => (
          <div key={`${h.type}:${h.id}`} className={`hit ${i === sel ? 'sel' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => onPick(h)}>
            <Icon name={h.kind === 'results' ? 'tradeoff' : h.kind === 'run' ? 'upload' : h.kind === 'prediction' ? 'calc' : TYPE_ICON[h.type]} className="faint" />
            <span className="type faint small">{h.kind ? HIT_LABEL[h.kind] : ENTITY_LABEL[h.type]}</span>
            <span className="grow ellipsis">
              {h.title}
              {h.detail && <span className="faint tiny"> — {h.detail}</span>}
            </span>
            {h.sub && <span className="code-tag">{h.sub}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

export function SearchPalette({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  return (
    <Modal title="Go to…" onClose={onClose} wide>
      <div style={{ margin: '-16px -18px' }}>
        <SearchList
          onPick={(h) => {
            nav(h.href);
            onClose();
          }}
        />
      </div>
    </Modal>
  );
}

// ── Links panel ──────────────────────────────────────────────────────────

const RELATIONS: LinkRelation[] = ['relates-to', 'caused-by', 'resolved-by', 'motivated', 'raised', 'applies-to', 'references'];

export function LinksPanel({ refr, title = 'Linked items', hint }: { refr: EntityRef; title?: string; hint?: string }) {
  const links = useLiveQuery(() => linksOf(refr), [refr.type, refr.id]) ?? [];
  const [adding, setAdding] = useState(false);
  const [relation, setRelation] = useState<LinkRelation>('relates-to');
  return (
    <Card
      title={title}
      icon="link"
      flush
      actions={
        <button className="btn ghost sm" onClick={() => setAdding(true)}>
          <Icon name="plus" /> Link
        </button>
      }
    >
      {links.length === 0 ? (
        <div className="empty small" style={{ padding: 16 }}>
          {hint ?? 'Connect this to revisions, issues, decisions or failure cases — across any project.'}
        </div>
      ) : (
        <div className="list">
          {links.map((l) => (
            <div className="list-item" key={l.link.id}>
              <span className="faint tiny nowrap" style={{ width: 74 }}>
                {l.direction === 'out' ? l.link.relation : `← ${l.link.relation}`}
              </span>
              <div className="grow">
                <EntityLink refr={l.other} />
                {l.link.note && <div className="faint small">{l.link.note}</div>}
              </div>
              <button className="btn ghost sm icon" aria-label="Unlink" title="Unlink" onClick={() => attempt(() => unlink(l.link.id))}>
                <Icon name="close" />
              </button>
            </div>
          ))}
        </div>
      )}
      {adding && (
        <Modal title="Link to…" onClose={() => setAdding(false)} wide>
          <div className="row" style={{ marginBottom: 10 }}>
            <span className="small muted">Relation</span>
            <Select value={relation} options={RELATIONS} onChange={setRelation} />
          </div>
          <div style={{ margin: '0 -18px -16px', borderTop: '1px solid var(--line)' }}>
            <SearchList
              exclude={[refr.id, ...links.map((l) => l.other.id)]}
              onPick={async (h) => {
                await attempt(() => link(refr, { type: h.type, id: h.id }, relation));
                setAdding(false);
              }}
            />
          </div>
        </Modal>
      )}
    </Card>
  );
}

// ── Attachments ──────────────────────────────────────────────────────────

function fmtSize(n: number) {
  return n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`;
}

const NO_ATTACHMENTS: import('../domain/types').Attachment[] = [];

export function AttachmentsPanel({ refr }: { refr: EntityRef }) {
  const items = useLiveQuery(() => getDB().attachments.where('[ownerType+ownerId]').equals([refr.type, refr.id]).toArray(), [refr.type, refr.id]) ?? NO_ATTACHMENTS;
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const add = async (files: FileList | null) => {
    for (const f of Array.from(files ?? [])) await attempt(() => addAttachment(refr, f, f.name), `Attached ${f.name}`);
  };
  const urls = useMemo(() => new Map(items.map((a) => [a.id, URL.createObjectURL(a.blob)])), [items]);
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls]);
  return (
    <Card title="Attachments" icon="attach" flush>
      {items.length > 0 && (
        <div className="list">
          {items.map((a) => (
            <div className="list-item" key={a.id}>
              {a.mime.startsWith('image/') ? (
                <img src={urls.get(a.id)} alt="" style={{ width: 36, height: 36, objectFit: 'cover', borderRadius: 4, border: '1px solid var(--line)' }} />
              ) : (
                <Icon name="attach" className="faint" />
              )}
              <a className="grow ellipsis link" href={urls.get(a.id)} download={a.name} target="_blank" rel="noreferrer">
                {a.name}
              </a>
              <span className="faint small num">{fmtSize(a.size)}</span>
              <ConfirmButton className="btn ghost sm icon danger" confirmText="✓" title="Delete attachment" onConfirm={() => attempt(() => removeAttachment(a.id))}>
                <Icon name="trash" />
              </ConfirmButton>
            </div>
          ))}
        </div>
      )}
      <div style={{ padding: 10 }}>
        <div
          className={`drop ${over ? 'over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            void add(e.dataTransfer.files);
          }}
          onClick={() => input.current?.click()}
          style={{ cursor: 'pointer' }}
        >
          Drop waveforms, Bode plots, CSV exports or PDFs — or click to choose. Stored locally.
        </div>
        <input ref={input} type="file" multiple hidden onChange={(e) => void add(e.target.files)} />
      </div>
    </Card>
  );
}
