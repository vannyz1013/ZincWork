import type { MetricDef } from '../domain/types';
import { formatQuantity } from '../domain/units';

export function fmtMetric(value: number | null | undefined, m: MetricDef | undefined, digits = 3): string {
  return formatQuantity(value ?? null, m?.unit ?? '', { si: m?.si ?? false, digits });
}

export function fmtPct(x: number | null | undefined, digits = 1): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return '—';
  const s = (x * 100).toFixed(digits);
  return `${x > 0 ? '+' : ''}${s}%`;
}

export function relTime(t: number, now = Date.now()): string {
  const d = Math.round((now - t) / 1000);
  if (d < 45) return 'just now';
  if (d < 3600) return `${Math.round(d / 60)} min ago`;
  if (d < 86400) return `${Math.round(d / 3600)} h ago`;
  if (d < 86400 * 7) return `${Math.round(d / 86400)} d ago`;
  return fmtDate(t);
}

export function fmtDate(t: number | string): string {
  const d = typeof t === 'string' ? new Date(`${t}T00:00:00`) : new Date(t);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function todayISO(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function dirArrow(m: MetricDef | undefined): string {
  return m?.direction === 'max' ? '↑' : m?.direction === 'min' ? '↓' : '';
}
