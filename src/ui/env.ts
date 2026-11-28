/**
 * Which environment this page is running in.
 *
 * IndexedDB is origin-scoped (scheme + host + port): every origin below has its own,
 * completely separate database. Nothing moves between them except through a backup
 * file you download and restore yourself.
 *
 *   real         http://localhost:5199  production build (`npm run app`) — your engineering data
 *   development  http://localhost:5180  `npm run dev` — disposable data; code under edit runs here
 *   sandbox      http://localhost:5197  `npm run sandbox` — disposable test data
 *   legacy       http://localhost:5188  where data lived before M3.1 (old dev origin) — export it, then restore at 5199
 *   other        anything else (another port, 127.0.0.1, a file host…)
 */
export const REAL_DATA_ORIGIN = 'http://localhost:5199';
export const DEV_ORIGIN = 'http://localhost:5180';
export const SANDBOX_ORIGIN = 'http://localhost:5197';
export const LEGACY_ORIGIN = 'http://localhost:5188';

export type AppEnv = 'real' | 'development' | 'sandbox' | 'legacy' | 'other';

export interface EnvInfo {
  env: AppEnv;
  origin: string;
  /** Short label for the badge ('' for the real-data origin, which needs none). */
  label: string;
  /** One sentence on what this origin's data is. */
  detail: string;
}

export function detectEnv(origin: string, production: boolean): EnvInfo {
  if (origin === REAL_DATA_ORIGIN && production) return { env: 'real', origin, label: '', detail: `Your engineering data (${REAL_DATA_ORIGIN}). Back it up regularly.` };
  if (origin === REAL_DATA_ORIGIN)
    return { env: 'other', origin, label: 'Real-data origin, dev build', detail: 'This is the real-data origin served by the development server. Serve it with `npm run app` (production build) instead.' };
  if (origin === LEGACY_ORIGIN)
    return {
      env: 'legacy',
      origin,
      label: 'Old origin · 5188',
      detail: `Data entered before M3.1 lives here. Download a backup in Settings and restore it at ${REAL_DATA_ORIGIN}.`,
    };
  if (!production || origin === DEV_ORIGIN)
    return { env: origin === SANDBOX_ORIGIN ? 'sandbox' : 'development', origin, label: origin === SANDBOX_ORIGIN ? 'Sandbox' : 'Development', detail: `Disposable data for ${origin === SANDBOX_ORIGIN ? 'testing' : 'development'} — not your engineering data (that is at ${REAL_DATA_ORIGIN}).` };
  if (origin === SANDBOX_ORIGIN) return { env: 'sandbox', origin, label: 'Sandbox', detail: `Disposable test data — not your engineering data (that is at ${REAL_DATA_ORIGIN}).` };
  return { env: 'other', origin, label: origin.replace(/^https?:\/\//, ''), detail: `A separate database for ${origin} — not the real-data origin ${REAL_DATA_ORIGIN}.` };
}

let cached: EnvInfo | null = null;
export function currentEnv(): EnvInfo {
  if (!cached) cached = detectEnv(typeof location === 'undefined' ? '' : location.origin, import.meta.env.PROD);
  return cached;
}
