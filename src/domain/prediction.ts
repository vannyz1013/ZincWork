/**
 * Predictions: a hand calculation checked against the simulation that followed.
 *
 *   hand calculation → prediction (confirmed by the user) → simulation → error → lesson
 *
 * The comparison is made at one corner: the prediction's own condition, or the
 * project's nominal corner. Only simulated / measured results count — comparing a
 * prediction with another hand estimate would teach nothing.
 */
import { nominalValue, pickRepresentative } from './compliance';
import { sameCorner } from './corners';
import { convertToMetric, siUnitFor, type Conversion } from './sim/quantity';
import type { MetricDef, Prediction, Result } from './types';

/**
 * Convert a sheet value into the metric's unit. Sheets compute in SI (SPICE
 * suffixes are SI), so a line without a `[unit]` is read in the SI unit of the
 * metric's dimension: 1e7 on a slew-rate line is 1e7 V/s = 10 V/µs.
 */
export function sheetToMetric(sheetValue: number, sheetUnit: string, metric: Pick<MetricDef, 'unit'>): Conversion & { readAs: string } {
  const unit = sheetUnit.trim();
  const readAs = unit || siUnitFor(metric.unit) || metric.unit;
  const c = convertToMetric(sheetValue, readAs, metric.unit);
  if (c.ok && !unit) return { ...c, assumed: true, readAs, note: `no unit on the line — read as ${readAs || 'the metric’s unit'}` };
  return { ...c, readAs };
}

export type PredictionQuality = 'close' | 'rough' | 'off';

export interface PredictionCheck {
  state: 'compared' | 'no-result' | 'unknown-metric';
  /** The corner actually compared. */
  corner: string;
  simulated: Result | null;
  /** predicted − simulated (metric unit). */
  diff: number | null;
  /** diff / |simulated|; null when simulated is 0. */
  rel: number | null;
  quality: PredictionQuality | null;
  /** optimistic = the hand calculation promised better than simulation delivered. */
  lean: 'optimistic' | 'pessimistic' | 'high' | 'low' | 'exact' | null;
  /** One-sentence reading for the engineer. */
  message: string;
}

/** Units on a log or angular scale are judged by absolute difference, not percent. */
const ABS_SCALE: Record<string, [number, number]> = { dB: [1, 3], '°': [3, 10] };

function qualityOf(metric: MetricDef, diff: number, rel: number | null): PredictionQuality | null {
  const abs = ABS_SCALE[metric.unit];
  if (abs) return Math.abs(diff) <= abs[0] ? 'close' : Math.abs(diff) <= abs[1] ? 'rough' : 'off';
  if (rel === null) return null;
  const r = Math.abs(rel);
  return r <= 0.1 ? 'close' : r <= 0.3 ? 'rough' : 'off';
}

const HINT: Record<PredictionQuality, string> = {
  close: 'a good first-order estimate',
  rough: 'roughly right — look for what the first-order model leaves out',
  off: 'the hand model misses something significant — revisit its assumptions',
};

export function checkPrediction(p: Pick<Prediction, 'metricKey' | 'value' | 'condition'>, results: readonly Result[], metric: MetricDef | undefined, nominal: string): PredictionCheck {
  const base = { simulated: null, diff: null, rel: null, quality: null, lean: null } as const;
  if (!metric) return { ...base, state: 'unknown-metric', corner: p.condition, message: `Metric “${p.metricKey}” is no longer in the library.` };
  const measured = results.filter((r) => r.metricKey === p.metricKey && r.source !== 'hand-calc' && Number.isFinite(r.value));
  let sim: Result | null;
  if (p.condition.trim()) sim = pickRepresentative(measured.filter((r) => sameCorner(r.condition, p.condition)));
  else sim = nominalValue(measured, p.metricKey, nominal);
  const target = p.condition.trim() || nominal || 'nominal';
  if (!sim) {
    return {
      ...base,
      state: 'no-result',
      corner: target,
      message: `No simulated ${metric.name} at ${target} yet — import or record one to check this prediction.`,
    };
  }
  const diff = p.value - sim.value;
  const rel = sim.value !== 0 ? diff / Math.abs(sim.value) : null;
  const quality = qualityOf(metric, diff, rel);
  const scale = Math.max(Math.abs(p.value), Math.abs(sim.value), 1e-300);
  let lean: PredictionCheck['lean'];
  if (Math.abs(diff) <= 1e-9 * scale) lean = 'exact';
  else if (metric.direction === 'none') lean = diff > 0 ? 'high' : 'low';
  else lean = (metric.direction === 'max') === diff > 0 ? 'optimistic' : 'pessimistic';
  const corner = sim.condition.trim() || 'nominal (no condition)';
  const leanText = lean === 'exact' ? 'exact' : lean === 'optimistic' ? 'optimistic (promised more than simulation delivered)' : lean === 'pessimistic' ? 'pessimistic (simulation did better)' : `predicted ${lean}`;
  const message =
    lean === 'exact'
      ? `Matches the simulation at ${corner}.`
      : quality
        ? `${HINT[quality].charAt(0).toUpperCase()}${HINT[quality].slice(1)}; ${leanText}.`
        : `Simulated value is 0, so the relative error is undefined; ${leanText}.`;
  return { state: 'compared', corner, simulated: sim, diff, rel, quality, lean, message };
}

/** Whether the sheet now computes a different value than the one recorded (the prediction itself is never changed). */
export function sheetDrift(p: Pick<Prediction, 'sheetValue'>, current: number | undefined): number | null {
  if (current === undefined || !Number.isFinite(current)) return null;
  const scale = Math.max(Math.abs(p.sheetValue), Math.abs(current), 1e-300);
  return Math.abs(current - p.sheetValue) <= 1e-9 * scale ? null : current;
}
