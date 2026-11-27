import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { backupFileName, exportBackup, restoreBackup, validateBackup, type BackupFile } from '../db/backup';
import { getDB, TABLE_NAMES } from '../db/db';
import { seedDemo } from '../db/demo';
import { checkIntegrity, createMetric, ensureBuiltinMetrics, removeMetric, updateMetric } from '../db/repo';
import type { MetricDirection } from '../domain/types';
import { useDocTitle, useMetrics } from '../ui/data';
import { Icon } from '../ui/icons';
import { attempt, Card, DangerButton, EditText, Modal, Select, toast } from '../ui/primitives';

const LAST_BACKUP = 'zincwork.lastBackup';
const THEME = 'zincwork.theme';

export function applyTheme(t: string | null) {
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
}

export function Settings() {
  useDocTitle('Settings');
  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Settings & backup</h1>
          <span className="muted">Your data lives only in this browser. Back it up.</span>
        </div>
      </div>
      <div className="grid-main">
        <div className="stack loose">
          <Backup />
          <MetricLibrary />
        </div>
        <div className="stack">
          <Appearance />
          <Storage />
          <Maintenance />
        </div>
      </div>
    </div>
  );
}

function Backup() {
  const nav = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<BackupFile | null>(null);
  const [last, setLast] = useState(() => localStorage.getItem(LAST_BACKUP));
  const exportNow = () =>
    attempt(async () => {
      const data = await exportBackup();
      const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = backupFileName();
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      const t = new Date().toISOString();
      localStorage.setItem(LAST_BACKUP, t);
      setLast(t);
    }, 'Backup downloaded');
  const pick = async (f: File | undefined) => {
    if (!f) return;
    await attempt(async () => {
      let data: unknown;
      try {
        data = JSON.parse(await f.text());
      } catch {
        throw new Error(`“${f.name}” is not a ZincWork backup (not valid JSON)`);
      }
      const parsed = validateBackup(data);
      setPending(parsed);
    });
    if (fileRef.current) fileRef.current.value = '';
  };
  return (
    <Card title="Backup & restore" icon="download">
      <div className="stack">
        <p className="small muted">
          A backup is one JSON file containing every project, revision, result, failure case, link and attachment. Keep it in a synced folder or on another
          disk. Restoring replaces everything currently in this browser.
        </p>
        <div className="row wrap">
          <button className="btn primary" onClick={exportNow}>
            <Icon name="download" /> Download backup
          </button>
          <button className="btn" onClick={() => fileRef.current?.click()}>
            <Icon name="upload" /> Restore from file…
          </button>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => void pick(e.target.files?.[0])} />
          <span className="small faint">{last ? `Last backup ${new Date(last).toLocaleString()}` : 'No backup made from this browser yet'}</span>
        </div>
      </div>
      {pending && (
        <Modal
          title="Restore backup?"
          onClose={() => setPending(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setPending(null)}>
                Cancel
              </button>
              <button
                className="btn danger solid"
                onClick={() =>
                  attempt(async () => {
                    const rep = await restoreBackup(pending);
                    setPending(null);
                    if (rep.integrityProblems.length) toast(`Restored with ${rep.integrityProblems.length} dangling reference(s) — see Maintenance`, true);
                    else toast('Backup restored');
                    nav('/');
                  })
                }
              >
                Replace all data
              </button>
            </>
          }
        >
          <div className="stack small">
            <span>
              Exported <strong>{new Date(pending.exportedAt).toLocaleString()}</strong>. It contains:
            </span>
            <div className="kv">
              {TABLE_NAMES.filter((t) => (pending.tables[t]?.length ?? 0) > 0).map((t) => (
                <span key={t} style={{ display: 'contents' }}>
                  <span className="k">{t}</span>
                  <span className="num">{pending.tables[t]!.length}</span>
                </span>
              ))}
            </div>
            <span style={{ color: 'var(--marginal)' }}>Everything currently in ZincWork on this device will be replaced. Download a backup first if unsure.</span>
          </div>
        </Modal>
      )}
    </Card>
  );
}

function MetricLibrary() {
  const { list } = useMetrics();
  const usage = useLiveQuery(async () => {
    const db = getDB();
    const m = new Map<string, number>();
    for (const r of await db.results.toArray()) m.set(r.metricKey, (m.get(r.metricKey) ?? 0) + 1);
    for (const s of await db.specs.toArray()) m.set(s.metricKey, (m.get(s.metricKey) ?? 0) + 1);
    return m;
  }, []);
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('');
  const [si, setSi] = useState(true);
  const [direction, setDirection] = useState<MetricDirection>('max');
  const DIRS: { value: MetricDirection; label: string }[] = [
    { value: 'max', label: '↑ higher is better' },
    { value: 'min', label: '↓ lower is better' },
    { value: 'none', label: '— target value' },
  ];
  return (
    <Card title="Metric library" icon="spec" flush actions={<span className="faint small">{list.length} metrics</span>}>
      <div className="table-wrap">
        <table className="t">
          <thead>
            <tr>
              <th>Name</th>
              <th>Base unit</th>
              <th>SI prefixes</th>
              <th>Better</th>
              <th className="r">Used</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((m) => (
              <tr key={m.key}>
                <td>
                  <EditText value={m.name} onSave={(n) => n.trim() && attempt(() => updateMetric(m.key, { name: n.trim() }))} />
                  <div className="faint tiny mono">{m.key}</div>
                </td>
                <td style={{ width: 110 }}>
                  <EditText className="mono" value={m.unit} onSave={(u) => attempt(() => updateMetric(m.key, { unit: u }))} />
                </td>
                <td>
                  <input type="checkbox" checked={m.si} aria-label="Use SI prefixes" onChange={(e) => attempt(() => updateMetric(m.key, { si: e.target.checked }))} />
                </td>
                <td>
                  <Select className="small" value={m.direction} options={DIRS} onChange={(d) => attempt(() => updateMetric(m.key, { direction: d }))} />
                </td>
                <td className="r num faint">{usage?.get(m.key) ?? 0}</td>
                <td>
                  {!m.builtin && !(usage?.get(m.key) ?? 0) && (
                    <button className="btn ghost sm icon" aria-label="Delete metric" onClick={() => attempt(() => removeMetric(m.key))}>
                      <Icon name="close" />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form
        className="row wrap"
        style={{ padding: '12px 16px', borderTop: '1px solid var(--line)' }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          void attempt(async () => {
            await createMetric({ name: name.trim(), unit: unit.trim(), si, direction, description: '' });
            setName('');
            setUnit('');
          }, 'Metric added');
        }}
      >
        <input placeholder="New metric, e.g. Kick-back noise" value={name} onChange={(e) => setName(e.target.value)} className="grow" aria-label="Metric name" />
        <input placeholder="unit (V, Hz, LSB…)" value={unit} onChange={(e) => setUnit(e.target.value)} style={{ width: 130 }} aria-label="Unit" />
        <label className="row small muted">
          <input type="checkbox" checked={si} onChange={(e) => setSi(e.target.checked)} /> SI
        </label>
        <Select className="small" value={direction} options={DIRS} onChange={setDirection} ariaLabel="Better direction" />
        <button className="btn" type="submit">
          <Icon name="plus" /> Add
        </button>
      </form>
      <div className="small faint" style={{ padding: '0 16px 12px' }}>
        Values are stored in the base unit. With SI prefixes on, 20M Hz shows as 20 MHz. Use plain units (dB, °, µm², ppm/°C) with SI off.
      </div>
    </Card>
  );
}

function Appearance() {
  const [theme, setTheme] = useState(() => localStorage.getItem(THEME) ?? 'system');
  return (
    <Card title="Appearance" icon="sun">
      <div className="seg">
        {['system', 'dark', 'light'].map((t) => (
          <button
            key={t}
            className={theme === t ? 'on' : ''}
            onClick={() => {
              setTheme(t);
              if (t === 'system') localStorage.removeItem(THEME);
              else localStorage.setItem(THEME, t);
              applyTheme(t === 'system' ? null : t);
            }}
          >
            {t}
          </button>
        ))}
      </div>
    </Card>
  );
}

function Storage() {
  const [est, setEst] = useState<{ usage?: number; quota?: number } | null>(null);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  useEffect(() => {
    void navigator.storage?.estimate?.().then(setEst);
    void navigator.storage?.persisted?.().then(setPersisted);
  }, []);
  const mb = (n?: number) => (n === undefined ? '?' : `${(n / 1024 / 1024).toFixed(1)} MB`);
  return (
    <Card title="Storage" icon="archive">
      <div className="stack tight small">
        <div className="kv">
          <span className="k">Used</span>
          <span className="num">{mb(est?.usage)}</span>
          <span className="k">Available</span>
          <span className="num">{mb(est?.quota)}</span>
          <span className="k">Persistent</span>
          <span>{persisted === null ? '—' : persisted ? <span className="badge pass">yes</span> : <span className="badge marginal">no</span>}</span>
        </div>
        {persisted === false && (
          <>
            <span className="muted">Without persistent storage, the browser may evict data under disk pressure. Ask it to keep ZincWork’s data:</span>
            <div>
              <button
                className="btn sm"
                onClick={() =>
                  attempt(async () => {
                    const ok = await navigator.storage.persist();
                    setPersisted(ok);
                    if (!ok) throw new Error('The browser declined. Installing ZincWork as an app (PWA) usually grants it.');
                  }, 'Storage is now persistent')
                }
              >
                Request persistent storage
              </button>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

function Maintenance() {
  const nav = useNavigate();
  const [problems, setProblems] = useState<string[] | null>(null);
  return (
    <Card title="Maintenance" icon="settings">
      <div className="stack">
        <div className="stack tight">
          <button className="btn sm" onClick={() => attempt(async () => setProblems(await checkIntegrity()))}>
            Check data integrity
          </button>
          {problems && (problems.length === 0 ? <span className="small" style={{ color: 'var(--pass)' }}>No dangling references.</span> : (
            <div className="small" style={{ color: 'var(--fail)', maxHeight: 160, overflowY: 'auto' }}>
              {problems.map((p) => (
                <div key={p} className="mono tiny">
                  {p}
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="stack tight">
          <span className="small muted">Add the sample OTA project alongside your data.</span>
          <div>
            <button
              className="btn sm"
              onClick={() =>
                attempt(async () => {
                  const id = await seedDemo();
                  nav(`/p/${id}`);
                }, 'Sample project added')
              }
            >
              Load sample project
            </button>
          </div>
        </div>
        <hr style={{ margin: 0 }} />
        <div className="stack tight">
          <span className="small muted">Erase every project, failure case and attachment from this browser.</span>
          <div>
            <DangerButton
              label={
                <>
                  <Icon name="trash" /> Erase all data
                </>
              }
              title="Erase all ZincWork data?"
              word="ERASE"
              confirmLabel="Erase everything"
              consequence="Every project, revision, result, failure case, link and attachment in this browser will be deleted. Download a backup first unless you are certain."
              onConfirm={() =>
                attempt(async () => {
                  const db = getDB();
                  await db.transaction('rw', db.tables, async () => {
                    for (const t of db.tables) await t.clear();
                  });
                  await ensureBuiltinMetrics();
                  nav('/');
                }, 'All data erased')
              }
            />
          </div>
        </div>
      </div>
    </Card>
  );
}
