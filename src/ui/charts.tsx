/**
 * Small hand-rolled SVG charts. No chart library: the needs are narrow
 * (scatter with a Pareto front, per-metric trend across a lineage) and
 * the output must match the design system exactly.
 */
import { useLayoutEffect, useRef, useState } from 'react';

/** Width of a container in CSS px, so SVG text stays at its designed size at any viewport. */
function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setW(Math.max(280, Math.round(el.getBoundingClientRect().width)));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}
import type { MetricDef } from '../domain/types';
import { fmtMetric } from './format';

export interface ScatterPoint {
  id: string;
  label: string;
  x: number;
  y: number;
  tone: 'front' | 'dominated' | 'rejected';
  title: string;
}

function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min === max) {
    const d = Math.abs(min) * 0.1 || 1;
    min -= d;
    max += d;
  }
  const span = max - min;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((s) => s * mag).find((s) => span / s <= count) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}

function extent(vals: number[], bounds: (number | null)[]): [number, number] {
  const all = [...vals, ...bounds.filter((b): b is number => b !== null && Number.isFinite(b))];
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (lo === hi) {
    const d = Math.abs(lo) * 0.1 || 1;
    lo -= d;
    hi += d;
  }
  const pad = (hi - lo) * 0.08;
  return [lo - pad, hi + pad];
}

const TONE_FILL = { front: 'var(--accent)', dominated: 'var(--text-3)', rejected: 'var(--fail)' };

export function ScatterChart({
  points,
  xMetric,
  yMetric,
  xBounds = [],
  yBounds = [],
  frontIds,
  onPick,
  height = 380,
}: {
  points: ScatterPoint[];
  xMetric: MetricDef;
  yMetric: MetricDef;
  /** Spec bounds drawn as guide lines. */
  xBounds?: (number | null)[];
  yBounds?: (number | null)[];
  frontIds: string[];
  onPick?: (id: string) => void;
  height?: number;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const [box, W] = useWidth<HTMLDivElement>(720);
  const narrow = W < 520;
  const H = narrow ? Math.round(height * 0.8) : height;
  const m = { l: narrow ? 58 : 70, r: 14, t: 14, b: 40 };
  const [x0, x1] = extent(
    points.map((p) => p.x),
    xBounds,
  );
  const [y0, y1] = extent(
    points.map((p) => p.y),
    yBounds,
  );
  const sx = (v: number) => m.l + ((v - x0) / (x1 - x0)) * (W - m.l - m.r);
  const sy = (v: number) => H - m.b - ((v - y0) / (y1 - y0)) * (H - m.t - m.b);
  const xt = niceTicks(x0, x1, narrow ? 3 : 5);
  const yt = niceTicks(y0, y1);
  const front = points.filter((p) => frontIds.includes(p.id)).sort((a, b) => a.x - b.x);
  const hp = points.find((p) => p.id === hover);
  // Coincident points (same pixel) share one combined label: "R1, R2".
  const labels = new Map<string, string>();
  const seenAt = new Map<string, string>();
  for (const p of points) {
    const k = `${Math.round(sx(p.x))},${Math.round(sy(p.y))}`;
    const first = seenAt.get(k);
    if (first) labels.set(first, `${labels.get(first)}, ${p.label}`);
    else {
      seenAt.set(k, p.id);
      labels.set(p.id, p.label);
    }
  }

  return (
    <div ref={box}>
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ display: 'block', maxWidth: '100%' }} role="img" aria-label={`${yMetric.name} versus ${xMetric.name}`}>
      {xt.map((v) => (
        <g key={`x${v}`}>
          <line className="grid" x1={sx(v)} x2={sx(v)} y1={m.t} y2={H - m.b} />
          <text x={sx(v)} y={H - m.b + 16} textAnchor="middle">
            {fmtMetric(v, xMetric, 3)}
          </text>
        </g>
      ))}
      {yt.map((v) => (
        <g key={`y${v}`}>
          <line className="grid" x1={m.l} x2={W - m.r} y1={sy(v)} y2={sy(v)} />
          <text x={m.l - 8} y={sy(v) + 3.5} textAnchor="end">
            {fmtMetric(v, yMetric, 3)}
          </text>
        </g>
      ))}
      <line className="axis" x1={m.l} x2={W - m.r} y1={H - m.b} y2={H - m.b} />
      <line className="axis" x1={m.l} x2={m.l} y1={m.t} y2={H - m.b} />
      <text x={(m.l + W - m.r) / 2} y={H - 6} textAnchor="middle">
        {xMetric.name} {xMetric.direction === 'max' ? '→ better' : xMetric.direction === 'min' ? '← better' : ''}
      </text>
      <text transform={`translate(12 ${(m.t + H - m.b) / 2}) rotate(-90)`} textAnchor="middle">
        {yMetric.name} {yMetric.direction === 'max' ? '→ better' : yMetric.direction === 'min' ? '← better' : ''}
      </text>
      {xBounds.map((b, i) => b !== null && b >= x0 && b <= x1 && <line key={`xb${i}`} className="bound" x1={sx(b)} x2={sx(b)} y1={m.t} y2={H - m.b} />)}
      {yBounds.map((b, i) => b !== null && b >= y0 && b <= y1 && <line key={`yb${i}`} className="bound" x1={m.l} x2={W - m.r} y1={sy(b)} y2={sy(b)} />)}
      {front.length > 1 && <polyline className="front" points={front.map((p) => `${sx(p.x)},${sy(p.y)}`).join(' ')} />}
      {points.map((p) => (
        <g
          key={p.id}
          className="pt"
          onMouseEnter={() => setHover(p.id)}
          onMouseLeave={() => setHover(null)}
          onClick={() => onPick?.(p.id)}
          tabIndex={0}
          role="button"
          aria-label={p.title}
          onKeyDown={(e) => e.key === 'Enter' && onPick?.(p.id)}
        >
          <circle cx={sx(p.x)} cy={sy(p.y)} r={hover === p.id ? 7 : 5.5} fill={TONE_FILL[p.tone]} stroke="var(--bg-1)" strokeWidth={1.5} />
          {labels.has(p.id) && (
            <text className="pt-label" x={sx(p.x) + 9} y={sy(p.y) - 7}>
              {labels.get(p.id)}
            </text>
          )}
        </g>
      ))}
      {hp && (
        <g pointerEvents="none">
          <rect x={Math.max(4, Math.min(sx(hp.x) + 10, W - 210))} y={Math.max(sy(hp.y) - 46, 4)} width={200} height={36} rx={5} fill="var(--bg-3)" stroke="var(--line-2)" />
          <text x={Math.max(12, Math.min(sx(hp.x) + 18, W - 202))} y={Math.max(sy(hp.y) - 31, 19)} style={{ fill: 'var(--text)' }}>
            {hp.title.slice(0, 30)}
          </text>
          <text x={Math.max(12, Math.min(sx(hp.x) + 18, W - 202))} y={Math.max(sy(hp.y) - 17, 33)}>
            {fmtMetric(hp.x, xMetric)} · {fmtMetric(hp.y, yMetric)}
          </text>
        </g>
      )}
    </svg>
    </div>
  );
}

/** Metric value along a revision chain, with spec bounds. */
export function TrendChart({
  points,
  metric,
  bounds,
  height = 120,
}: {
  points: { label: string; value: number | null; worst: number | null }[];
  metric: MetricDef;
  bounds: (number | null)[];
  height?: number;
}) {
  const W = 300;
  const H = height;
  const m = { l: 52, r: 10, t: 10, b: 22 };
  const vals = points.flatMap((p) => [p.value, p.worst]).filter((v): v is number => v !== null);
  if (vals.length === 0) return <div className="faint small" style={{ padding: 12 }}>No data yet</div>;
  const [y0, y1] = extent(vals, bounds);
  const n = points.length;
  const sx = (i: number) => m.l + (n === 1 ? (W - m.l - m.r) / 2 : (i / (n - 1)) * (W - m.l - m.r));
  const sy = (v: number) => H - m.b - ((v - y0) / (y1 - y0)) * (H - m.t - m.b);
  const yt = niceTicks(y0, y1, 3);
  const seg = (key: 'value' | 'worst') =>
    points
      .map((p, i) => (p[key] === null ? null : `${sx(i)},${sy(p[key])}`))
      .filter(Boolean)
      .join(' ');
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${metric.name} trend`}>
      {yt.map((v) => (
        <g key={v}>
          <line className="grid" x1={m.l} x2={W - m.r} y1={sy(v)} y2={sy(v)} />
          <text x={m.l - 6} y={sy(v) + 3.5} textAnchor="end">
            {fmtMetric(v, metric, 3)}
          </text>
        </g>
      ))}
      {bounds.map((b, i) => b !== null && <line key={i} className="bound" x1={m.l} x2={W - m.r} y1={sy(b)} y2={sy(b)} />)}
      <polyline className="trend" points={seg('value')} />
      <polyline className="trend" style={{ opacity: 0.45, strokeDasharray: '3 3' }} points={seg('worst')} />
      {points.map((p, i) => (
        <g key={i}>
          {p.worst !== null && p.worst !== p.value && <circle cx={sx(i)} cy={sy(p.worst)} r={2.5} fill="var(--text-3)" />}
          {p.value !== null && <circle cx={sx(i)} cy={sy(p.value)} r={3.5} fill="var(--accent)" />}
          <text x={sx(i)} y={H - 6} textAnchor="middle">
            {p.label}
          </text>
        </g>
      ))}
    </svg>
  );
}
