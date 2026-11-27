import type { MetricDef } from './types';
import { parseQuantity } from './units';

export interface PastedResult {
  line: number;
  metricKey: string;
  value: number;
  condition: string;
}

export interface PasteParse {
  rows: PastedResult[];
  errors: { line: number; text: string; reason: string }[];
}

const norm = (s: string) => s.toLowerCase().replace(/[\s_\-()]+/g, '');

/**
 * Parse results pasted from a simulator log, a .meas output or a spreadsheet.
 *
 *   gbw = 20.8M                 (SPICE .meas style, "=" or ":")
 *   Phase margin, 61.5, SS 125°C (CSV: metric, value[, condition])
 *   power<TAB>470u<TAB>TT        (spreadsheet columns)
 *
 * Metrics match by key or display name, ignoring case, spaces and underscores.
 * A condition column overrides `defaultCondition`.
 */
export function parseResultsPaste(text: string, metrics: MetricDef[], defaultCondition = ''): PasteParse {
  const byName = new Map<string, MetricDef>();
  for (const m of metrics) {
    byName.set(norm(m.key), m);
    byName.set(norm(m.name), m);
  }
  const out: PasteParse = { rows: [], errors: [] };
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const t = raw.trim();
    if (!t || t.startsWith('#') || t.startsWith('*') || t.startsWith(';')) return;
    let cells: string[];
    if (t.includes('\t')) cells = t.split('\t');
    else if (/^[^=:,]+[=:]/.test(t)) {
      const idx = t.search(/[=:]/);
      const rest = t.slice(idx + 1).split(',');
      cells = [t.slice(0, idx), ...rest];
    } else cells = t.split(',');
    cells = cells.map((c) => c.trim());
    const [name = '', valueText = '', condition] = cells;
    const m = byName.get(norm(name));
    if (!m) return out.errors.push({ line, text: raw, reason: `Unknown metric “${name}”` });
    let value = parseQuantity(valueText, m.unit);
    // SPICE .meas output may append "at=…", "from=… to=…", "targ=… trig=…". Only then is the
    // first token taken alone — a bare wrong unit ("5 V" for a Hz metric) must still be rejected.
    const annotated = /^(\S+)\s+(at|from|to|targ|trig)\b/i.exec(valueText);
    if (value === null && annotated) value = parseQuantity(annotated[1]!, m.unit);
    if (value === null) return out.errors.push({ line, text: raw, reason: `Cannot read value “${valueText}”` });
    out.rows.push({ line, metricKey: m.key, value, condition: condition?.trim() || defaultCondition });
  });
  return out;
}
