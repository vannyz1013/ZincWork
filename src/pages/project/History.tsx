import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { getDB } from '../../db/db';
import type { EntityType } from '../../domain/types';
import { useDocTitle } from '../../ui/data';
import { EntityLink } from '../../ui/entity';
import { Card, Empty } from '../../ui/primitives';
import { useProject } from './context';

const ACTION_TONE: Record<string, string> = { created: 'accent', status: 'info', deleted: 'fail', linked: '', updated: '', import: 'info' };

export function History() {
  const { g } = useProject();
  useDocTitle(`${g.project.code} · History`);
  const [limit, setLimit] = useState(200);
  const [hideEdits, setHideEdits] = useState(true);
  const events = useLiveQuery(
    () =>
      getDB()
        .activity.where('projectId')
        .equals(g.project.id)
        .reverse()
        .sortBy('at')
        .then((a) => a.slice(0, limit)),
    [g.project.id, limit],
  );
  if (!events) return null;
  const shown = events.filter((e) => !hideEdits || e.action !== 'updated');
  const byDay = new Map<string, typeof shown>();
  for (const e of shown) {
    const d = new Date(e.at).toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
    byDay.set(d, [...(byDay.get(d) ?? []), e]);
  }
  const live = new Set<EntityType>(['project', 'block', 'revision', 'issue', 'decision', 'review', 'note', 'failure']);
  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>History</h1>
          <span className="muted">How the project actually evolved — automatically recorded.</span>
        </div>
        <label className="row small muted">
          <input type="checkbox" checked={hideEdits} onChange={(e) => setHideEdits(e.target.checked)} /> Hide plain edits
        </label>
      </div>
      <Card>
        {shown.length === 0 ? (
          <Empty icon="history" title="No history yet" />
        ) : (
          <div className="stack loose">
            {[...byDay].map(([day, evs]) => (
              <div key={day}>
                <div className="upper" style={{ marginBottom: 6 }}>
                  {day}
                </div>
                <div className="timeline">
                  {evs.map((e) => (
                    <div key={e.id} className="ev">
                      <span className="when">{new Date(e.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>
                      <span className="rail">
                        <span className={`dot ${ACTION_TONE[e.action] ?? ''}`} />
                      </span>
                      <span className="row wrap" style={{ gap: 8, minWidth: 0 }}>
                        <span>{e.summary}</span>
                        {e.action !== 'deleted' && live.has(e.entityType) && (
                          <span className="small" style={{ display: 'flex', minWidth: 0, maxWidth: '100%' }}>
                            <EntityLink refr={{ type: e.entityType, id: e.entityId }} showType={false} />
                          </span>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {events.length >= limit && (
              <button className="btn" onClick={() => setLimit((l) => l + 300)}>
                Load older
              </button>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
