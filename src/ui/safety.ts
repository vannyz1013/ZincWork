/**
 * Data safety: backup recency and persistent storage.
 *
 * Backups stay user-controlled (Settings → Download backup); this module only
 * tracks when the last one was made and keeps that visible. Persistent storage is
 * requested once, automatically, the first time this origin holds real data — the
 * browser decides (Chromium grants or denies silently, Firefox may ask) — and the
 * result is shown, never re-requested behind the user's back.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { getDB } from '../db/db';

export const LAST_BACKUP_KEY = 'zincwork.lastBackup';
const PERSIST_ASKED_KEY = 'zincwork.persistAsked';
const BACKUP_EVENT = 'zincwork:backup';

export const BACKUP_DUE_DAYS = 7;
export const BACKUP_OVERDUE_DAYS = 30;

export type BackupState = 'none' | 'fresh' | 'due' | 'overdue';

/** How old the last backup is. Pure, for tests. */
export function backupAge(lastIso: string | null, now = Date.now()): { state: BackupState; days: number | null } {
  if (!lastIso) return { state: 'none', days: null };
  const t = Date.parse(lastIso);
  if (!Number.isFinite(t)) return { state: 'none', days: null };
  const days = Math.max(0, Math.floor((now - t) / 86400000));
  return { state: days >= BACKUP_OVERDUE_DAYS ? 'overdue' : days >= BACKUP_DUE_DAYS ? 'due' : 'fresh', days };
}

export function backupAgeText(a: ReturnType<typeof backupAge>): string {
  if (a.state === 'none') return 'No backup yet';
  if (a.days === 0) return 'Backed up today';
  return `Last backup ${a.days} d ago`;
}

/** Record a completed backup download (called by Settings after the file is saved). */
export function markBackup(at = new Date()): void {
  localStorage.setItem(LAST_BACKUP_KEY, at.toISOString());
  window.dispatchEvent(new Event(BACKUP_EVENT));
}

export type PersistState = 'persistent' | 'not-persistent' | 'unsupported' | 'unknown';

async function readPersisted(): Promise<PersistState> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persisted) return 'unsupported';
  try {
    return (await navigator.storage.persisted()) ? 'persistent' : 'not-persistent';
  } catch {
    return 'unknown';
  }
}

/** Ask the browser to keep this origin's data. Returns the resulting state. */
export async function requestPersistence(): Promise<PersistState> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return 'unsupported';
  try {
    localStorage.setItem(PERSIST_ASKED_KEY, new Date().toISOString());
    return (await navigator.storage.persist()) ? 'persistent' : 'not-persistent';
  } catch {
    return 'unknown';
  }
}

export interface DataSafety {
  /** The database holds at least one project. */
  hasData: boolean;
  backup: ReturnType<typeof backupAge>;
  persist: PersistState;
}

export function useDataSafety(): DataSafety | null {
  const projects = useLiveQuery(() => getDB().projects.count(), []);
  const [last, setLast] = useState(() => localStorage.getItem(LAST_BACKUP_KEY));
  const [persist, setPersist] = useState<PersistState>('unknown');
  useEffect(() => {
    const sync = () => setLast(localStorage.getItem(LAST_BACKUP_KEY));
    window.addEventListener(BACKUP_EVENT, sync);
    window.addEventListener('storage', sync);
    void readPersisted().then(setPersist);
    return () => {
      window.removeEventListener(BACKUP_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  const hasData = (projects ?? 0) > 0;
  // First time this origin holds data: ask once for persistent storage.
  useEffect(() => {
    if (!hasData || persist !== 'not-persistent' || localStorage.getItem(PERSIST_ASKED_KEY)) return;
    void requestPersistence().then(setPersist);
  }, [hasData, persist]);
  if (projects === undefined) return null;
  return { hasData, backup: backupAge(last), persist };
}
