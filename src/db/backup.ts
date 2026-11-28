/**
 * Backup / restore. A backup is one self-contained JSON file: every table,
 * with attachment blobs inlined as base64. Restore validates the file fully
 * before it touches the database, then replaces everything in one transaction.
 */
import { getDB, TABLE_NAMES, type TableName, type ZincDB } from './db';
import { checkIntegrity, ensureBuiltinMetrics } from './repo';

export const BACKUP_FORMAT = 'zincwork-backup';
/** 2 = M2 (simulation runs, mapping presets); 3 = M3 (predictions). Older files restore unchanged. */
export const BACKUP_VERSION = 3;

interface SerializedAttachment {
  [k: string]: unknown;
  blob: { base64: string; type: string };
}

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  app: string;
  counts: Partial<Record<TableName, number>>;
  tables: Partial<Record<TableName, unknown[]>>;
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode(...bytes.subarray(i, i + CH));
  return btoa(s);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export async function exportBackup(db: ZincDB = getDB()): Promise<BackupFile> {
  const tables: BackupFile['tables'] = {};
  const counts: BackupFile['counts'] = {};
  await db.transaction('r', db.tables, async () => {
    for (const name of TABLE_NAMES) {
      const rows = await db[name].toArray();
      tables[name] = rows;
      counts[name] = rows.length;
    }
  });
  // Blobs cannot be read inside an IndexedDB transaction without it committing; do it after.
  tables.attachments = await Promise.all(
    (tables.attachments as { blob: Blob }[]).map(async (a) => ({
      ...a,
      blob: { base64: bytesToBase64(new Uint8Array(await a.blob.arrayBuffer())), type: a.blob.type },
    })),
  );
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: new Date().toISOString(), app: 'ZincWork', counts, tables };
}

export class BackupError extends Error {}

type FieldKind = 'string' | 'number' | 'array' | 'object';
/** Fields the app cannot render without. Extra / unknown fields are preserved. */
const REQUIRED: Record<TableName, Record<string, FieldKind>> = {
  metrics: { name: 'string', unit: 'string' },
  projects: { name: 'string', tags: 'array' },
  milestones: { projectId: 'string', title: 'string' },
  blocks: { projectId: 'string', name: 'string' },
  revisions: { projectId: 'string', blockId: 'string', label: 'string', params: 'array' },
  results: { projectId: 'string', revisionId: 'string', metricKey: 'string', value: 'number' },
  specs: { projectId: 'string', metricKey: 'string', kind: 'string' },
  notes: { projectId: 'string', kind: 'string', body: 'string' },
  issues: { projectId: 'string', title: 'string' },
  failures: { title: 'string', tags: 'array' },
  decisions: { projectId: 'string', title: 'string', options: 'array' },
  reviews: { projectId: 'string', title: 'string', revisionIds: 'array' },
  findings: { reviewId: 'string', projectId: 'string', text: 'string' },
  links: { fromType: 'string', fromId: 'string', toType: 'string', toId: 'string' },
  attachments: { ownerType: 'string', ownerId: 'string', name: 'string', blob: 'object' },
  activity: { at: 'number', summary: 'string' },
  simRuns: { projectId: 'string', blockId: 'string', revisionId: 'string', name: 'string', corners: 'array', replaced: 'array', sources: 'array' },
  mappingPresets: { name: 'string', rules: 'array' },
  predictions: { projectId: 'string', revisionId: 'string', metricKey: 'string', value: 'number', params: 'array' },
};

function kindOf(v: unknown): FieldKind | 'other' {
  if (Array.isArray(v)) return 'array';
  if (v !== null && typeof v === 'object') return 'object';
  if (typeof v === 'string') return 'string';
  if (typeof v === 'number' && Number.isFinite(v)) return 'number';
  return 'other';
}

/** Validate structure without writing anything. Returns parsed tables. */
export function validateBackup(data: unknown): BackupFile {
  if (!data || typeof data !== 'object') throw new BackupError('Not a ZincWork backup (not an object)');
  const f = data as Partial<BackupFile>;
  if (f.format !== BACKUP_FORMAT) throw new BackupError('Not a ZincWork backup (format marker missing)');
  if (typeof f.version !== 'number' || f.version > BACKUP_VERSION)
    throw new BackupError(`Backup version ${String(f.version)} is newer than this app supports (${BACKUP_VERSION})`);
  if (!f.tables || typeof f.tables !== 'object') throw new BackupError('Backup has no tables');
  for (const [name, rows] of Object.entries(f.tables)) {
    if (!(TABLE_NAMES as readonly string[]).includes(name)) throw new BackupError(`Unknown table “${name}”`);
    if (!Array.isArray(rows)) throw new BackupError(`Table “${name}” is not a list`);
    const pk = name === 'metrics' ? 'key' : 'id';
    const seen = new Set<string>();
    for (const r of rows) {
      const id = (r as Record<string, unknown>)?.[pk];
      if (typeof id !== 'string' || !id) throw new BackupError(`A row in “${name}” has no ${pk}`);
      if (seen.has(id)) throw new BackupError(`Duplicate ${pk} “${id}” in “${name}”`);
      seen.add(id);
      for (const [field, kind] of Object.entries(REQUIRED[name as TableName])) {
        if (kindOf((r as Record<string, unknown>)[field]) !== kind)
          throw new BackupError(`Row “${id}” in “${name}” has an invalid “${field}” (expected ${kind})`);
      }
      if (name === 'attachments' && typeof (r as SerializedAttachment).blob?.base64 !== 'string')
        throw new BackupError(`Attachment “${id}” has no file data`);
    }
  }
  return f as BackupFile;
}

export interface RestoreReport {
  counts: Partial<Record<TableName, number>>;
  integrityProblems: string[];
}

/** Replace the whole database with the backup's contents. */
export async function restoreBackup(data: unknown, db: ZincDB = getDB()): Promise<RestoreReport> {
  const file = validateBackup(data);
  const prepared: Partial<Record<TableName, unknown[]>> = {};
  for (const name of TABLE_NAMES) {
    const rows = file.tables[name] ?? [];
    prepared[name] =
      name === 'attachments'
        ? (rows as SerializedAttachment[]).map((a) => {
            let bytes: Uint8Array<ArrayBuffer>;
            try {
              bytes = base64ToBytes(a.blob.base64);
            } catch {
              throw new BackupError(`Attachment “${String(a.name)}” has corrupt file data`);
            }
            return { ...a, blob: new Blob([bytes], { type: a.blob.type || 'application/octet-stream' }) };
          })
        : rows;
  }
  await db.transaction('rw', db.tables, async () => {
    for (const name of TABLE_NAMES) await db[name].clear();
    for (const name of TABLE_NAMES) {
      const rows = prepared[name]!;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if (rows.length) await (db[name] as any).bulkAdd(rows);
    }
  });
  // A backup made before a metric was added (or a hand-trimmed one) still gets the built-ins.
  await ensureBuiltinMetrics(db);
  const counts = Object.fromEntries(TABLE_NAMES.map((n) => [n, prepared[n]!.length]));
  return { counts, integrityProblems: await checkIntegrity(db) };
}

export function backupFileName(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `zincwork-backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.json`;
}
