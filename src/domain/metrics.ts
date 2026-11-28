import type { MetricDef } from './types';

/** Built-in analog metrics. Values are always stored in the base unit. */
export const BUILTIN_METRICS: MetricDef[] = [
  { key: 'dc_gain', name: 'DC gain', unit: 'dB', si: false, direction: 'max', description: 'Low-frequency open-loop gain' },
  { key: 'gbw', name: 'GBW', unit: 'Hz', si: true, direction: 'max', description: 'Unity-gain / gain-bandwidth product' },
  { key: 'phase_margin', name: 'Phase margin', unit: '°', si: false, direction: 'max', description: 'Loop phase margin at unity gain' },
  { key: 'gain_margin', name: 'Gain margin', unit: 'dB', si: false, direction: 'max', description: '' },
  { key: 'power', name: 'Power', unit: 'W', si: true, direction: 'min', description: 'Static power from all supplies' },
  { key: 'supply_current', name: 'Supply current', unit: 'A', si: true, direction: 'min', description: '' },
  { key: 'input_noise', name: 'Input noise density', unit: 'V/√Hz', si: true, direction: 'min', description: 'Input-referred noise at spot frequency' },
  { key: 'integrated_noise', name: 'Integrated noise', unit: 'Vrms', si: true, direction: 'min', description: '' },
  { key: 'offset', name: 'Offset (σ)', unit: 'V', si: true, direction: 'min', description: 'Input-referred offset, 1σ Monte Carlo' },
  { key: 'slew_rate', name: 'Slew rate', unit: 'V/µs', si: false, direction: 'max', description: '' },
  { key: 'settling', name: 'Settling time', unit: 's', si: true, direction: 'min', description: '' },
  // Rejection ratios: POSITIVE dB, higher is better (see conventions.ts). A tool that prints −80 dB means 80 dB here.
  { key: 'cmrr', name: 'CMRR', unit: 'dB', si: false, direction: 'max', description: 'Common-mode rejection as a positive number of dB (80 dB = common-mode gain 10 000× below differential gain). Higher is better; record 80, not −80.' },
  { key: 'psrr', name: 'PSRR', unit: 'dB', si: false, direction: 'max', description: 'Power-supply rejection as a positive number of dB (supply-to-output gain referred to the input). Higher is better; record 60, not −60.' },
  { key: 'swing', name: 'Output swing', unit: 'V', si: true, direction: 'max', description: 'Peak-to-peak output range' },
  { key: 'area', name: 'Area', unit: 'µm²', si: false, direction: 'min', description: 'Active / layout area' },
  { key: 'tempco', name: 'Temp. coefficient', unit: 'ppm/°C', si: false, direction: 'min', description: '' },
  { key: 'vout', name: 'Output voltage', unit: 'V', si: true, direction: 'none', description: '' },
  // Added in M2 (appended so existing order values stay stable).
  { key: 'bandwidth', name: 'Bandwidth (−3 dB)', unit: 'Hz', si: true, direction: 'max', description: 'Closed- or open-loop −3 dB frequency' },
].map((m, i) => ({ ...m, builtin: true, order: i }) as MetricDef);

export function slugMetricKey(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'metric'
  );
}
