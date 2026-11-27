import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { create, createRevision } from '../../db/repo';
import { BLOCK_KINDS, type NoteKind } from '../../domain/types';
import { blockCompliance, useDocTitle } from '../../ui/data';
import { Icon } from '../../ui/icons';
import { attempt, Card, Empty, Modal, Select, StatusBadge } from '../../ui/primitives';
import { relTime } from '../../ui/format';
import { useProject } from './context';
import { ComplianceDots } from './Overview';
import type { ID } from '../../domain/types';

export function Design() {
  const { g } = useProject();
  const p = g.project;
  useDocTitle(`${p.code} · Design`);
  const [adding, setAdding] = useState(false);
  const projectNotes = g.notes.filter((n) => n.blockId === null);
  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Design workspace</h1>
          <span className="muted">Blocks, their revision lineage, calculations and the assumptions underneath.</span>
        </div>
        <NewNoteButton projectId={p.id} blockId={null} />
        <button className="btn primary" onClick={() => setAdding(true)}>
          <Icon name="plus" /> New block
        </button>
      </div>

      {g.blocks.length === 0 ? (
        <Card>
          <Empty icon="block" title="Start with a block" action={<button className="btn primary" onClick={() => setAdding(true)}>New block</button>}>
            A block is a unit you size, simulate and iterate: an OTA, a bias generator, a comparator. Its first revision is created with it.
          </Empty>
        </Card>
      ) : (
        <div className="grid-2">
          {g.blocks.map((b) => {
            const revs = g.revisions.filter((r) => r.blockId === b.id);
            const bc = blockCompliance(g, b.id);
            const notes = g.notes.filter((n) => n.blockId === b.id);
            const issues = g.issues.filter((i) => i.blockId === b.id && (i.status === 'open' || i.status === 'investigating'));
            return (
              <Link key={b.id} to={`/p/${p.id}/b/${b.id}`} className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="row">
                  <Icon name="block" className="faint" />
                  <strong className="grow ellipsis">{b.name}</strong>
                  <StatusBadge status={b.status} />
                </div>
                <div className="faint small">{b.kind}</div>
                {b.description && <div className="muted small" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{b.description}</div>}
                <div className="row wrap small" style={{ gap: 12, marginTop: 'auto' }}>
                  {bc ? (
                    <span className="row" style={{ gap: 6 }}>
                      <span className="rev-label">{bc.rev.label}</span>
                      <ComplianceDots s={bc.summary} />
                    </span>
                  ) : (
                    <span className="faint">no revisions</span>
                  )}
                  <span className="faint">{revs.length} revisions</span>
                  <span className="faint">{notes.length} notes</span>
                  {issues.length > 0 && <span style={{ color: 'var(--marginal)' }}>{issues.length} open issues</span>}
                  <span className="faint grow" style={{ textAlign: 'right' }}>
                    {relTime(Math.max(b.updatedAt, ...revs.map((r) => r.updatedAt)))}
                  </span>
                </div>
              </Link>
            );
          })}
        </div>
      )}

      <div style={{ marginTop: 20 }}>
        <NotesList title="Project notes" notes={projectNotes} projectId={p.id} />
      </div>
      {adding && <NewBlock projectId={p.id} onClose={() => setAdding(false)} />}
    </div>
  );
}

function NewBlock({ projectId, onClose }: { projectId: ID; onClose: () => void }) {
  const nav = useNavigate();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<string>(BLOCK_KINDS[0]);
  const [description, setDescription] = useState('');
  const submit = () =>
    attempt(async () => {
      if (!name.trim()) throw new Error('Name the block');
      const b = await create('block', { projectId, name: name.trim(), kind, description, status: 'exploring' });
      await createRevision({ projectId, blockId: b.id, title: 'Initial topology', status: 'draft' });
      onClose();
      nav(`/p/${projectId}/b/${b.id}`);
    });
  return (
    <Modal
      title="New block"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={submit}>
            Create
          </button>
        </>
      }
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          <span>Name</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Error amplifier" />
        </label>
        <label className="field">
          <span>Kind</span>
          <Select value={kind} options={BLOCK_KINDS} onChange={setKind} />
        </label>
        <label className="field">
          <span>Topology / intent</span>
          <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Topology and the job this block does in the system" />
        </label>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

const NOTE_ICON: Record<NoteKind, string> = { note: 'note', calculation: 'calc', assumption: 'assumption' };

export function NotesList({
  title = 'Notes',
  notes,
  projectId,
  blockId = null,
  revisionId = null,
}: {
  title?: string;
  notes: import('../../domain/types').Note[];
  projectId: ID;
  blockId?: ID | null;
  revisionId?: ID | null;
}) {
  const sorted = [...notes].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  return (
    <Card title={title} icon="note" flush actions={<NewNoteButton projectId={projectId} blockId={blockId} revisionId={revisionId} small />}>
      {sorted.length === 0 ? (
        <div className="empty small">Calculations, assumptions and engineering notes live here.</div>
      ) : (
        <div className="list">
          {sorted.map((n) => (
            <Link key={n.id} to={`/p/${projectId}/n/${n.id}`} className="list-item">
              <Icon name={NOTE_ICON[n.kind]} className="faint" />
              <span className="grow ellipsis">{n.title || '(untitled)'}</span>
              {n.pinned && <span className="badge accent">pinned</span>}
              {n.kind === 'assumption' && <StatusBadge status={n.assumption} />}
              {n.kind === 'calculation' && <span className="faint tiny">calc</span>}
              <span className="faint tiny nowrap">{relTime(n.updatedAt)}</span>
            </Link>
          ))}
        </div>
      )}
    </Card>
  );
}

export function NewNoteButton({ projectId, blockId, revisionId = null, small }: { projectId: ID; blockId: ID | null; revisionId?: ID | null; small?: boolean }) {
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const make = (kind: NoteKind) =>
    attempt(async () => {
      const n = await create('note', {
        projectId,
        blockId,
        revisionId,
        kind,
        title: kind === 'calculation' ? 'New calculation' : kind === 'assumption' ? 'New assumption' : 'New note',
        body: kind === 'calculation' ? '# One assignment per line. SI suffixes: 2p, 100u, 4.7k, 1meg\nID  = 50u\nVov = 0.2\ngm  = 2*ID/Vov   [S]\n' : '',
        assumption: 'open',
        pinned: false,
      });
      nav(`/p/${projectId}/n/${n.id}`);
    });
  return (
    <span style={{ position: 'relative' }}>
      <button className={small ? 'btn ghost sm' : 'btn'} onClick={() => setOpen((o) => !o)} aria-haspopup="menu">
        <Icon name="plus" /> Note
      </button>
      {open && (
        <div
          className="card"
          role="menu"
          style={{ position: 'absolute', right: 0, top: '110%', zIndex: 20, minWidth: 190, padding: 4, boxShadow: 'var(--shadow)' }}
          onMouseLeave={() => setOpen(false)}
        >
          {(['calculation', 'assumption', 'note'] as NoteKind[]).map((k) => (
            <button key={k} className="btn ghost w-full" style={{ justifyContent: 'flex-start' }} role="menuitem" onClick={() => make(k)}>
              <Icon name={NOTE_ICON[k]} /> {k === 'calculation' ? 'Calculation sheet' : k === 'assumption' ? 'Assumption' : 'Engineering note'}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
