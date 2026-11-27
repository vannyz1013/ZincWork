import { Link, useNavigate, useParams } from 'react-router-dom';
import { create, remove, update } from '../../db/repo';
import type { Decision, DecisionOption, DecisionStatus } from '../../domain/types';
import { useDocTitle } from '../../ui/data';
import { AttachmentsPanel, LinksPanel } from '../../ui/entity';
import { fmtDate, todayISO } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { attempt, Card, ConfirmButton, EditArea, EditText, Empty, Select, StatusBadge, StatusSelect } from '../../ui/primitives';
import { useProject } from './context';

const STATUSES: DecisionStatus[] = ['proposed', 'accepted', 'superseded', 'rejected'];

export function Decisions() {
  const { g } = useProject();
  const nav = useNavigate();
  useDocTitle(`${g.project.code} · Decisions`);
  const P = `/p/${g.project.id}`;
  const add = () =>
    attempt(async () => {
      const d = await create('decision', {
        projectId: g.project.id,
        blockId: null,
        title: 'New decision',
        context: '',
        options: [
          { name: 'Option A', pros: '', cons: '' },
          { name: 'Option B', pros: '', cons: '' },
        ],
        chosen: '',
        rationale: '',
        consequences: '',
        status: 'proposed',
        supersededById: null,
        date: todayISO(),
      });
      nav(`${P}/decisions/${d.id}`);
    });
  const list = [...g.decisions].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Decisions</h1>
          <span className="muted">The options you weighed, what you chose and why. Future-you will ask.</span>
        </div>
        <button className="btn primary" onClick={add}>
          <Icon name="plus" /> Record decision
        </button>
      </div>
      <Card flush>
        {list.length === 0 ? (
          <Empty icon="decision" title="No decisions recorded">
            Topology choices, compensation schemes, sizing strategies: write down the alternatives and the reasoning while you still remember them.
          </Empty>
        ) : (
          <div className="list">
            {list.map((d) => (
              <Link key={d.id} to={`${P}/decisions/${d.id}`} className="list-item" style={{ alignItems: 'flex-start' }}>
                <Icon name="decision" className="faint" />
                <div className="grow">
                  <div className="ellipsis" style={{ textDecoration: d.status === 'superseded' || d.status === 'rejected' ? 'line-through' : undefined }}>
                    {d.title}
                  </div>
                  <div className="faint small ellipsis">
                    {d.chosen ? `Chose ${d.chosen}` : 'undecided'} · {d.options.length} options considered
                    {d.blockId && ` · ${g.blocks.find((b) => b.id === d.blockId)?.name ?? ''}`}
                  </div>
                </div>
                <span className="faint small num nowrap">{fmtDate(d.date)}</span>
                <StatusBadge status={d.status} />
              </Link>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

export function DecisionPage() {
  const { did } = useParams();
  const { g } = useProject();
  const nav = useNavigate();
  const d = g.decisions.find((x) => x.id === did);
  useDocTitle(d?.title);
  if (!d) return <div className="page"><Empty title="Decision not found" /></div>;
  const P = `/p/${g.project.id}`;
  const save = (patch: Partial<Decision>) => attempt(() => update('decision', d.id, patch));
  const setOpt = (i: number, patch: Partial<DecisionOption>) => {
    const old = d.options[i]!;
    const options = d.options.map((o, j) => (j === i ? { ...o, ...patch } : o));
    // keep "chosen" pointing at the renamed option
    void save({ options, chosen: patch.name !== undefined && d.chosen === old.name ? patch.name : d.chosen });
  };
  const successor = g.decisions.find((x) => x.id === d.supersededById);
  const predecessors = g.decisions.filter((x) => x.supersededById === d.id);
  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <div className="row wrap">
            <StatusSelect value={d.status} options={STATUSES} onChange={(status) => save({ status })} />
            <input type="date" className="small num" value={d.date} onChange={(e) => save({ date: e.target.value })} aria-label="Decision date" />
            <Select
              className="small"
              value={d.blockId ?? ''}
              options={[{ value: '', label: 'Project-wide' }, ...g.blocks.map((b) => ({ value: b.id, label: b.name }))]}
              onChange={(v) => save({ blockId: v || null })}
              ariaLabel="Block"
            />
          </div>
          <EditText className="h1" value={d.title} onSave={(title) => title.trim() && save({ title })} ariaLabel="Decision title" autoFocus={d.title === 'New decision'} />
          {successor && (
            <div className="small" style={{ color: 'var(--marginal)' }}>
              Superseded by <Link className="link" to={`${P}/decisions/${successor.id}`}>{successor.title}</Link>
            </div>
          )}
          {predecessors.map((x) => (
            <div key={x.id} className="small faint">
              Supersedes <Link className="link" to={`${P}/decisions/${x.id}`}>{x.title}</Link>
            </div>
          ))}
        </div>
      </div>
      <div className="grid-main">
        <div className="stack loose">
          <Card title="Context" icon="note">
            <EditArea value={d.context} placeholder="The problem and the constraints that force a choice" onSave={(context) => save({ context })} minRows={3} />
          </Card>
          <Card
            title="Options considered"
            icon="compare"
            actions={
              <button className="btn ghost sm" onClick={() => save({ options: [...d.options, { name: `Option ${String.fromCharCode(65 + d.options.length)}`, pros: '', cons: '' }] })}>
                <Icon name="plus" /> Option
              </button>
            }
          >
            <div className="grid-2">
              {d.options.map((o, i) => (
                <div key={i} className={`option-card ${d.chosen === o.name && o.name ? 'chosen' : ''}`}>
                  <div className="row">
                    <EditText className="h2" value={o.name} onSave={(name) => setOpt(i, { name })} ariaLabel="Option name" />
                    <button
                      className={`btn sm ${d.chosen === o.name ? 'primary' : ''}`}
                      onClick={() => save({ chosen: d.chosen === o.name ? '' : o.name, status: d.chosen === o.name ? d.status : d.status === 'proposed' ? 'accepted' : d.status })}
                    >
                      {d.chosen === o.name ? <><Icon name="check" /> Chosen</> : 'Choose'}
                    </button>
                    <ConfirmButton className="btn ghost sm icon danger" confirmText="✓" title="Remove option" onConfirm={() => save({ options: d.options.filter((_, j) => j !== i), chosen: d.chosen === o.name ? '' : d.chosen })}>
                      <Icon name="close" />
                    </ConfirmButton>
                  </div>
                  <div className="stack tight" style={{ marginTop: 6 }}>
                    <span className="upper" style={{ color: 'var(--pass)' }}>For</span>
                    <EditArea value={o.pros} placeholder="Advantages" onSave={(pros) => setOpt(i, { pros })} minRows={1} />
                    <span className="upper" style={{ color: 'var(--fail)' }}>Against</span>
                    <EditArea value={o.cons} placeholder="Costs and risks" onSave={(cons) => setOpt(i, { cons })} minRows={1} />
                  </div>
                </div>
              ))}
            </div>
          </Card>
          <Card title="Rationale" icon="decision">
            <div className="stack">
              <EditArea value={d.rationale} placeholder="Why this option wins under these constraints" onSave={(rationale) => save({ rationale })} minRows={3} />
              <div className="stack tight">
                <span className="upper">Consequences & follow-ups</span>
                <EditArea value={d.consequences} placeholder="What this commits you to; what would make you revisit it" onSave={(consequences) => save({ consequences })} minRows={2} />
              </div>
            </div>
          </Card>
        </div>
        <div className="stack">
          <Card title="Superseded by" icon="history">
            <Select
              className="w-full small"
              value={d.supersededById ?? ''}
              options={[{ value: '', label: '— still standing —' }, ...g.decisions.filter((x) => x.id !== d.id).map((x) => ({ value: x.id, label: x.title }))]}
              onChange={(v) => save({ supersededById: v || null, status: v ? 'superseded' : d.status === 'superseded' ? 'accepted' : d.status })}
            />
          </Card>
          <LinksPanel refr={{ type: 'decision', id: d.id }} hint="Link the revision this decision motivated and the evidence behind it." />
          <AttachmentsPanel refr={{ type: 'decision', id: d.id }} />
          <div>
            <ConfirmButton
              className="btn sm danger"
              onConfirm={() =>
                attempt(async () => {
                  await remove('decision', d.id);
                  nav(`${P}/decisions`);
                }, 'Decision deleted')
              }
            >
              <Icon name="trash" /> Delete decision
            </ConfirmButton>
          </div>
        </div>
      </div>
    </div>
  );
}
