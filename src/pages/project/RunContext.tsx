/**
 * Testbench context of a simulation run: shown compactly, edited in place, all optional.
 */
import { useState } from 'react';
import { updateSimRun } from '../../db/simruns';
import { CONTEXT_FIELDS, contextSummary } from '../../domain/runContext';
import type { SimRun, SimRunContext } from '../../domain/types';
import { attempt } from '../../ui/primitives';

export function RunContextEditor({ run }: { run: SimRun }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<SimRunContext>(run.context ?? {});
  const summary = contextSummary(run.context);
  if (!open)
    return (
      <div className="tiny">
        {summary ? <span className="muted">{summary}</span> : <span className="faint">no testbench context</span>}{' '}
        <button
          className="link-btn tiny"
          onClick={() => {
            setDraft(run.context ?? {});
            setOpen(true);
          }}
        >
          {summary ? 'edit' : 'add'}
        </button>
      </div>
    );
  return (
    <form
      className="ctx-form"
      onSubmit={(e) => {
        e.preventDefault();
        void attempt(async () => {
          await updateSimRun(run.id, { context: draft });
          setOpen(false);
        });
      }}
    >
      <ContextFields value={draft} onChange={setDraft} />
      <div className="row" style={{ gap: 6 }}>
        <button type="submit" className="btn sm primary">
          Save
        </button>
        <button type="button" className="btn sm ghost" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function ContextFields({ value, onChange }: { value: SimRunContext; onChange: (c: SimRunContext) => void }) {
  return (
    <div className="ctx-grid">
      {CONTEXT_FIELDS.map((f) => (
        <label key={f.key} className="field">
          <span>{f.label}</span>
          <input className="small" value={value[f.key] ?? ''} placeholder={f.placeholder} onChange={(e) => onChange({ ...value, [f.key]: e.target.value })} />
        </label>
      ))}
    </div>
  );
}
