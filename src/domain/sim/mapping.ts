/**
 * Mapping simulator measurement names onto ZincWork metrics.
 *
 * Resolution order for one name:
 *   1. a mapping rule (from the chosen preset, or a manual choice in the preview)
 *   2. the metric's own key or display name ("phase_margin", "Phase margin")
 *   3. a known alias of a built-in metric ("ugf", "pm", "idd", "f3db" …)
 *   4. the same after removing decorations: a unit suffix ("gbw_mhz" → gbw in MHz),
 *      an edge/sign suffix ("sr_rise"), or a "meas_" prefix
 * Anything else is reported as unmapped; it is never dropped silently.
 *
 * Aliases live in one table so new conventions are added in one place.
 */
import type { MappingPresetRule, MetricDef } from '../types';
import { parseUnit } from './quantity';

/** Which number of a measurement to use (LTspice prints "expr=val at x", or complex values). */
export type Take = 'value' | 'at' | 'phase';

/** A mapping rule: see `MappingPresetRule`. `source` may contain '*' wildcards. */
export type MappingRule = MappingPresetRule;

/** Built-in aliases, normalised on use. Avoids genuinely ambiguous names (e.g. "gm"). */
export const METRIC_ALIASES: Record<string, readonly string[]> = {
  dc_gain: ['gain', 'a0', 'adc', 'av', 'av0', 'avol', 'aol', 'dcgain', 'gain_dc', 'open_loop_gain', 'ol_gain', 'a_dc', 'gain_db', 'adm', 'gain_lf'],
  gbw: ['gbw', 'ugf', 'ugb', 'ugbw', 'fu', 'ft', 'f_unity', 'unity_gain_freq', 'unity_gain_frequency', 'gain_bandwidth', 'gbp', 'f0db', 'f_0db', 'crossover'],
  bandwidth: ['bw', 'f3db', 'f_3db', 'f-3db', 'bw3db', 'bw_3db', 'f_minus3db', 'fc', 'f_c', 'cutoff', '3db_bw', 'bandwidth_3db'],
  phase_margin: ['pm', 'phm', 'phasemargin', 'pm_deg', 'phase_mrg', 'phmargin'],
  gain_margin: ['gain_margin', 'gmargin', 'gm_db', 'gainmargin'],
  power: ['pwr', 'pdiss', 'pd', 'p_total', 'ptot', 'ptotal', 'pdc', 'p_avg', 'pavg', 'power_total', 'total_power', 'p_dc', 'power_dc'],
  supply_current: ['idd', 'iq', 'i_supply', 'isupply', 'ivdd', 'i_vdd', 'icc', 'ivcc', 'iq_total', 'quiescent_current', 'idd_total', 'i_q', 'i_dd', 'isup'],
  input_noise: ['vn', 'en', 'inoise', 'input_noise', 'noise_in', 'vnoise_in', 'vn_in', 'inoise_density', 'input_referred_noise', 'vn_density', 'noise_density'],
  integrated_noise: ['vn_rms', 'noise_rms', 'vnoise_rms', 'int_noise', 'inoise_total', 'vnoise_total', 'integrated_noise', 'total_noise', 'noise_int'],
  offset: ['vos', 'voffset', 'vos_sigma', 'offset_sigma', 'sigma_vos', 'input_offset', 'vio'],
  slew_rate: ['sr', 'slew', 'slewrate', 'sr_avg', 'slew_rate'],
  settling: ['ts', 'tsettle', 't_settle', 'tsettling', 'settling_time', 't_settling', 'tset'],
  cmrr: ['cmrr', 'cmrr_dc', 'cmr'],
  psrr: ['psrr', 'psrr_dc', 'psr', 'psrr_vdd', 'psrrp', 'psrr_plus', 'psrrn', 'psrr_minus', 'psrr_vss'],
  swing: ['swing', 'vswing', 'output_swing', 'vout_pp', 'vo_pp', 'out_swing', 'ovr'],
  area: ['area', 'layout_area', 'active_area'],
  tempco: ['tc', 'tempco', 'tcv', 'tc_vref', 'tcvref', 'temp_coeff', 'temperature_coefficient', 'ppm'],
  vout: ['vout', 'vo', 'v_out', 'vref', 'v_ref', 'vbg', 'vreg', 'v_reg', 'vout_dc', 'vo_dc', 'output_voltage'],
};

/** Lower-case and drop separators: "Phase_Margin (deg)" → "phasemargindeg". */
export const normName = (s: string) => s.toLowerCase().replace(/[^a-z0-9µ]+/g, '');

/** Separator-aware tokens: "gbw_MHz" → ["gbw","MHz"], "srRise" → ["sr","Rise"]. */
function tokens(s: string): string[] {
  return s
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .split(/[^A-Za-z0-9µμ]+/)
    .filter(Boolean);
}

const STRIP_SUFFIX = /^(rise|fall|pos|neg|up|dn|down|plus|minus|avg|r|f)$/i;
const STRIP_PREFIX = /^(meas|res|result|m)$/i;

export interface NameMatch {
  metricKey: string | null;
  via: 'rule' | 'key' | 'alias' | 'inferred' | 'none';
  /** true when a rule explicitly ignores the measurement. */
  ignored: boolean;
  /** Unit read from the name ("gbw_mhz" → "MHz"). */
  unitFromName?: string;
  rule?: MappingRule;
  /** What was removed to reach the match, for the preview. */
  detail?: string;
}

function globToRegex(glob: string): RegExp {
  const esc = glob.toLowerCase().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${esc}$`);
}

export function ruleMatches(rule: MappingRule, name: string): boolean {
  if (rule.source.includes('*')) return globToRegex(rule.source).test(name.toLowerCase().trim());
  return normName(rule.source) === normName(name);
}

export class MetricMatcher {
  private exact = new Map<string, string>();
  private alias = new Map<string, string>();
  constructor(metrics: readonly MetricDef[]) {
    for (const m of metrics) {
      this.exact.set(normName(m.key), m.key);
      this.exact.set(normName(m.name), m.key);
    }
    const known = new Set(metrics.map((m) => m.key));
    for (const [key, list] of Object.entries(METRIC_ALIASES)) {
      if (!known.has(key)) continue;
      for (const a of list) if (!this.exact.has(normName(a))) this.alias.set(normName(a), key);
    }
  }

  private direct(n: string): { key: string; via: 'key' | 'alias' } | null {
    const k = this.exact.get(n);
    if (k) return { key: k, via: 'key' };
    const a = this.alias.get(n);
    return a ? { key: a, via: 'alias' } : null;
  }

  match(name: string, rules: readonly MappingRule[] = []): NameMatch {
    const rule = rules.find((r) => ruleMatches(r, name));
    if (rule) return { metricKey: rule.metricKey, via: 'rule', ignored: rule.metricKey === null, rule };
    const d = this.direct(normName(name));
    if (d) return { metricKey: d.key, via: d.via, ignored: false };
    // Decorations: strip a unit suffix, edge/sign suffixes and a meas_ prefix, in that order.
    let toks = tokens(name);
    let unitFromName: string | undefined;
    const removed: string[] = [];
    const last = toks.at(-1);
    if (toks.length > 1 && last) {
      const u = parseUnit(last);
      if (u && u.dim !== 'none') {
        unitFromName = last;
        removed.push(`unit “${last}”`);
        toks = toks.slice(0, -1);
      }
    }
    while (toks.length > 1 && STRIP_SUFFIX.test(toks.at(-1)!)) removed.push(`“${toks.pop()}”`);
    if (toks.length > 1 && STRIP_PREFIX.test(toks[0]!)) removed.push(`“${toks.shift()}”`);
    if (removed.length) {
      const d2 = this.direct(normName(toks.join('')));
      if (d2) return { metricKey: d2.key, via: 'inferred', ignored: false, unitFromName, detail: `ignoring ${removed.join(', ')}` };
    }
    return { metricKey: null, via: 'none', ignored: false };
  }
}

/** Dimension of a metric's unit, or null if ZincWork does not know the unit. */
export function metricDim(m: Pick<MetricDef, 'unit'>): string | null {
  const u = parseUnit(m.unit);
  return u ? u.dim : null;
}
