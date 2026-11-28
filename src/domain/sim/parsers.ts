/**
 * Simulator output parsers. Each turns text into raw records (name, value text,
 * unit hint, corner) without interpreting metrics or units — that is the plan's job,
 * so the preview can show exactly what was read and from where.
 *
 * Formats
 *  - log         ngspice / LTspice / generic `.meas` output, pasted lists, LTspice
 *                `.step` tables ("Measurement: gbw" blocks), section markers per corner
 *  - csv-wide    one row per corner, one column per measurement (+ corner columns)
 *  - csv-long    one row per measurement: name, value[, unit][, corner columns]
 *  - csv-matrix  one row per measurement, one column per corner (spreadsheet exports)
 */
import { conditionKeyKind, emptyFields, fieldsFromPairs, cornerIdentity, hasCornerInfo, parseCornerLabel, type CornerFields } from './conditions';
import type { SimulatorKind } from '../types';
import { isFailureWord, isNumericText, splitHeaderUnit } from './quantity';

export type SourceFormat = 'log' | 'csv-wide' | 'csv-long' | 'csv-matrix';
export type ColumnRole = 'measurement' | 'condition' | 'run' | 'ignore';

export const FORMAT_LABEL: Record<SourceFormat, string> = {
  log: 'SPICE log / .meas output',
  'csv-wide': 'CSV · row per corner',
  'csv-long': 'CSV · row per measurement',
  'csv-matrix': 'CSV · column per corner',
};
export const SIMULATORS: SimulatorKind[] = ['ngspice', 'ltspice', 'spectre', 'xyce', 'hspice', 'other'];

export interface RawRecord {
  /** Stable within the source: line[:column]. */
  id: string;
  name: string;
  valueText: string;
  /** Unit stated outside the value: a "(MHz)" header or a unit column. */
  unitHint: string;
  unitHintFrom: '' | 'header' | 'unit column';
  /** LTspice "expr=val at x" / ngspice "at=": the x location. */
  at?: string;
  /** True for LTspice "expr=target at x" lines, where the measured quantity may be x. */
  exprForm?: boolean;
  cornerKey: string;
  /** "file.log:12" or "sweep.csv:4 [gbw]" */
  ref: string;
}

export interface RawCorner {
  key: string;
  /** How the source named it ("ss_125c", "step 3: temp=-40", "row 4"). */
  sourceLabel: string;
  fields: CornerFields;
  runId?: string;
}

export interface ColumnInfo {
  index: number;
  header: string;
  name: string;
  unit: string;
  role: ColumnRole;
  autoRole: ColumnRole;
}

export interface SourceProblem {
  ref: string;
  text: string;
  reason: string;
}

export interface ParsedSource {
  name: string;
  format: SourceFormat;
  simulator: SimulatorKind;
  records: RawRecord[];
  corners: RawCorner[];
  /** CSV only. */
  columns: ColumnInfo[];
  problems: SourceProblem[];
  meta: { timestamp: number | null; title: string };
}

export interface ParseOptions {
  format?: SourceFormat | 'auto';
  /** CSV column role overrides, keyed by header text. */
  columnRoles?: Record<string, ColumnRole>;
}

// ── Detection ────────────────────────────────────────────────────────────

const COMMENT = /^\s*(#|\/\/|\*|;|!)/;
/** Drop a leading byte-order mark (spreadsheet CSV exports often have one). */
const stripBom = (s: string) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);

export function detectSimulator(text: string, fileName = ''): SimulatorKind {
  const head = text.slice(0, 20000);
  const meta = /^\s*[#*;/]*\s*simulator\s*[:=]\s*(\w+)/im.exec(head)?.[1]?.toLowerCase();
  if (meta && (['ngspice', 'ltspice', 'spectre', 'xyce', 'hspice'] as string[]).includes(meta)) return meta as SimulatorKind;
  if (/ltspice/i.test(head) || /^\s*Measurement:\s*\S+/m.test(head) || /^\.step\s/m.test(head)) return 'ltspice';
  if (/ngspice|Doing analysis at TEMP|No\. of Data Rows/i.test(head)) return 'ngspice';
  if (/spectre/i.test(head)) return 'spectre';
  if (/xyce/i.test(head)) return 'xyce';
  if (/hspice/i.test(head) || /\.(mt|ma|ms)\d+$/i.test(fileName)) return 'hspice';
  return 'other';
}

function firstDataLines(text: string, n: number): string[] {
  const out: string[] = [];
  for (const l of stripBom(text).split(/\r?\n/)) {
    if (!l.trim() || COMMENT.test(l)) continue;
    out.push(l);
    if (out.length >= n) break;
  }
  return out;
}

function pickDelimiter(line: string): string | null {
  const counts: Array<[string, number]> = ['\t', ';', ','].map((d) => [d, splitCells(line, d).length - 1]);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0]![1] > 0 ? counts[0]![0] : null;
}

/** Guess the format from content. A header row with no numbers and ≥ 1 data row means CSV. */
export function detectFormat(text: string): SourceFormat {
  if (/^\s*Measurement:\s*\S+/m.test(text)) return 'log';
  const [h, d] = firstDataLines(text, 2);
  if (!h || !d) return 'log';
  const delim = pickDelimiter(h);
  if (!delim) return 'log';
  const header = splitCells(h, delim);
  const data = splitCells(d, delim);
  if (header.length < 2 || header.some((c) => isNumericText(c))) return 'log';
  if (/[=:]/.test(header[0]!) && header.length <= 3) return 'log';
  if (data.length < 2) return 'log';
  return csvShape(header.map((c) => headerKey(c)));
}

// ── Log / .meas ──────────────────────────────────────────────────────────

/** Simulator chatter that looks like "name = value" but is not a measurement. */
const NOISE =
  /^(no\. of data rows|total|elapsed|cpu time|dram|maximum ngspice|current ngspice|shared ngspice|text \(code\)|stack|library pages|reference value|initial transient|binary raw file|tnom|temp\b|node\b|source\b|warning|note|info|circuit|date|title|direct newton|gmin stepping|solver|analysis|simulation|run time|total elapsed|files? loaded|netlist|using|\.)/i;

const SECTION_KV = /^(?:[*#;!/]+\s*)?(?:corner|condition|pvt|case|section|run)\s*[:=]\s*(.+?)\s*[*#=-]*$/i;
const SECTION_BANNER = /^(?:[=*#-]{3,})\s*(?:corner\s*[:=]?\s*)?(.+?)\s*[=*#-]{3,}\s*$/i;

function stepPairs(text: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const m of text.replace(/^param\s+/i, '').matchAll(/([A-Za-z_][\w()]*)\s*=\s*(\S+)/g)) out.push([m[1]!, m[2]!]);
  return out;
}

function parseDateLine(s: string): number | null {
  const t = Date.parse(s.trim());
  return Number.isFinite(t) ? t : null;
}

function parseLog(name: string, text: string): ParsedSource {
  const lines = stripBom(text).split(/\r?\n/);
  const records: RawRecord[] = [];
  const corners = new Map<string, RawCorner>();
  const problems: SourceProblem[] = [];
  const meta = { timestamp: null as number | null, title: '' };
  const steps: Array<Array<[string, string]>> = [];
  let section = '';
  let explicitSection = false;
  // ngspice prints "Doing analysis at TEMP = …" per analysis; it marks corners only if temperatures differ.
  const temps = new Set([...text.matchAll(/^\s*doing analysis at temp\s*=\s*([-+\d.eE]+)/gim)].map((x) => Number(x[1])));
  const tempSections = temps.size > 1;

  const corner = (key: string, sourceLabel: string, fields: () => CornerFields) => {
    if (!corners.has(key)) corners.set(key, { key, sourceLabel, fields: fields() });
    return key;
  };
  const sectionKey = () => (section ? `sec:${section}` : '');
  const setSection = (label: string) => {
    section = label.trim();
    corner(`sec:${section}`, section, () => parseCornerLabel(section));
  };
  const add = (r: Omit<RawRecord, 'id' | 'ref' | 'cornerKey' | 'unitHint' | 'unitHintFrom'> & { cornerKey?: string }, line: number, col?: string) => {
    const cornerKey = r.cornerKey ?? sectionKey();
    if (cornerKey === '') corner('', '', emptyFields);
    records.push({ unitHint: '', unitHintFrom: '', ...r, cornerKey, id: col ? `${line}:${col}` : `${line}`, ref: `${name}:${line}` });
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const t = raw.trim();
    const ln = i + 1;
    if (!t) continue;
    let m: RegExpExecArray | null;

    if ((m = /^\.step\s+(.*)$/i.exec(t))) {
      steps.push(stepPairs(m[1]!));
      continue;
    }
    if ((m = SECTION_KV.exec(t)) || (m = SECTION_BANNER.exec(t))) {
      setSection(m[1]!);
      explicitSection = true;
      continue;
    }
    if ((m = /^doing analysis at temp\s*=\s*([-+\d.eE]+)/i.exec(t))) {
      if (!explicitSection && tempSections) setSection(`temp=${Number(m[1])}`);
      continue;
    }
    if ((m = /^date\s*:\s*(.+)$/i.exec(t))) {
      meta.timestamp ??= parseDateLine(m[1]!);
      continue;
    }
    if ((m = /^(?:circuit|title)\s*:\s*\**\s*(.+)$/i.exec(t))) {
      if (!meta.title) meta.title = m[1]!.trim();
      continue;
    }
    // LTspice stepped measurement table
    if ((m = /^Measurement:\s*(\S+)\s*$/i.exec(t))) {
      const mname = m[1]!;
      let j = i + 1;
      while (j < lines.length && !lines[j]!.trim()) j++;
      const header = (lines[j] ?? '').trim();
      if (!/^step\b/i.test(header)) {
        problems.push({ ref: `${name}:${ln}`, text: t, reason: 'Measurement block without a “step” header' });
        continue;
      }
      const cols = header.split(/\t+|\s{2,}/).map((c) => c.trim()).filter(Boolean);
      const exprForm = /=/.test(cols[1] ?? '') && cols.length <= 2;
      const atIdx = cols.findIndex((c, k) => k > 0 && /^at$/i.test(c));
      for (j = j + 1; j < lines.length; j++) {
        const row = lines[j]!.trim();
        const rm = /^(\d+)\s+(.*)$/.exec(row);
        if (!rm) break;
        const cells = rm[2]!.split(/\t+|\s+/).filter(Boolean);
        const stepNo = Number(rm[1]);
        const pairs = steps[stepNo - 1];
        const key = corner(`step:${stepNo}`, pairs?.length ? `step ${stepNo}: ${pairs.map(([k, v]) => `${k}=${v}`).join(' ')}` : `step ${stepNo}`, () =>
          pairs?.length ? fieldsFromPairs(pairs) : { ...emptyFields(), custom: { step: String(stepNo) } },
        );
        add({ name: mname, valueText: cells[0] ?? '', at: atIdx > 1 ? cells[atIdx - 1] : undefined, exprForm, cornerKey: key }, j + 1);
      }
      i = j - 1;
      continue;
    }
    if ((m = /^(?:error|warning)\b.*?\bmeasure(?:ment)?\s*[:"'(]?\s*["']?([A-Za-z_][\w.]*)/i.exec(t)) || (m = /^measurement\s+"?([A-Za-z_][\w.]*)"?\s+fail/i.exec(t))) {
      add({ name: m[1]!, valueText: 'failed' }, ln);
      continue;
    }
    if (COMMENT.test(t) || t.startsWith('.')) continue;

    const kv = /^([^=:\t,]+?)\s*[=:]\s*(.*)$/.exec(t);
    if (kv && kv[1]!.length <= 48 && kv[1]!.trim().split(/\s+/).length <= 4) {
      const mname = kv[1]!.trim();
      if (NOISE.test(mname)) continue;
      const rest = kv[2]!.trim();
      // LTspice: "gbw: mag(v(out))=1 at 2.08e7", "vavg: AVG(v(out))=1.23 FROM 0 TO 1m"
      const ex = /^(.*\))\s*=\s*(\S+)(.*)$/.exec(rest);
      if (ex) {
        const at = /\bat\s*=?\s*(\S+)/i.exec(ex[3]!)?.[1];
        add({ name: mname, valueText: ex[2]!, at, exprForm: true }, ln);
        continue;
      }
      // ngspice: "gbw = 2.08e+07 at= 1.2e-06", "tr = 1.2e-6 targ= ... trig= ..."
      const ann = /\s+(at|from|to|targ|trig|when)\s*=?\s*\S/i.exec(rest);
      const valueText = ann ? rest.slice(0, ann.index).trim() : rest;
      const at = /\bat\s*=?\s*(\S+)/i.exec(rest.slice(ann?.index ?? rest.length))?.[1];
      // "name = value, condition" (pasted list)
      const parts = valueText.split(',').map((x) => x.trim());
      if (parts.length >= 2 && parts[1]) {
        const lbl = parts.slice(1).join(' ');
        add({ name: mname, valueText: parts[0]!, cornerKey: corner(`lbl:${lbl}`, lbl, () => parseCornerLabel(lbl)) }, ln);
      } else add({ name: mname, valueText, at }, ln);
      continue;
    }
    // "metric, value[, condition]" or tab-separated columns (pasted from a spreadsheet)
    const cells = (t.includes('\t') ? t.split('\t') : t.split(',')).map((c) => c.trim());
    if (cells.length >= 2 && cells[0] && !isNumericText(cells[0])) {
      const lbl = cells.slice(2).filter(Boolean).join(' ');
      add({ name: cells[0], valueText: cells[1]!, cornerKey: lbl ? corner(`lbl:${lbl}`, lbl, () => parseCornerLabel(lbl)) : undefined }, ln);
      continue;
    }
    if (/\d/.test(t) && problems.length < 50) problems.push({ ref: `${name}:${ln}`, text: t, reason: 'Line not understood — skipped' });
  }
  return { name, format: 'log', simulator: detectSimulator(text, name), records, corners: [...corners.values()], columns: [], problems, meta };
}

// ── CSV ──────────────────────────────────────────────────────────────────

/** Split one line on `delim`, honouring double quotes ("a, b" and "" escapes). */
export function splitCells(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (q) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"' && cur.trim() === '') {
      q = true;
      cur = '';
    } else if (c === delim) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

/** Header text without its unit, lower-case, for role matching: "Temp (°C)" → "temp". */
const headerKey = (h: string) => h.replace(/\s*[([][^)\]]*[)\]]\s*$/, '').trim().toLowerCase().replace(/\s+/g, '_');

const NAME_COLS = /^(metric|measurement|measurements|meas|name|output|outputs|parameter|param|quantity|signal|expression|expr|result_name|spec_name|meas_name)$/;
const VALUE_COLS = /^(value|values|result|val|measured|meas_value|measurement_value|data)$/;
const UNIT_COLS = /^(unit|units)$/;
const RUN_COLS = /^(run|run_id|runid|run_name|sim|sim_id|point|pt|index|idx|iteration|iter|step|id|#|no|no\.|row|case_id|job)$/;
const IGNORE_COLS = /^(pass\/fail|pass_fail|passfail|status|weight|spec|target|comment|comments|notes?|date|timestamp|test|testbench|tb|type|description|min|max|yield)$/;

function csvShape(keys: string[]): SourceFormat {
  const hasName = keys.some((k) => NAME_COLS.test(k));
  const hasValue = keys.some((k) => VALUE_COLS.test(k));
  if (hasName && hasValue) return 'csv-long';
  if (hasName) return 'csv-matrix';
  return 'csv-wide';
}

function headerRole(key: string): ColumnRole {
  if (RUN_COLS.test(key)) return 'run';
  if (conditionKeyKind(key)) return 'condition';
  if (IGNORE_COLS.test(key)) return 'ignore';
  return 'measurement';
}

/** European decimal comma in ';'-separated files; thousands separators otherwise. */
function cleanNumber(cell: string, delim: string): string {
  if (delim === ';' && /^[+-]?\d+,\d+([eE][+-]?\d+)?\s*\S*$/.test(cell)) return cell.replace(',', '.');
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?(\s*\S*)?$/.test(cell)) return cell.replace(/,/g, '');
  return cell;
}

interface Table {
  delim: string;
  header: string[];
  headerLine: number;
  rows: Array<{ cells: string[]; line: number }>;
  meta: Record<string, string>;
}

function readTable(text: string): Table | null {
  const lines = stripBom(text).split(/\r?\n/);
  const meta: Record<string, string> = {};
  let delim: string | null = null;
  let header: string[] | null = null;
  let headerLine = 0;
  const rows: Table['rows'] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (!l.trim()) continue;
    if (COMMENT.test(l)) {
      const mm = /^\s*(?:#|\/\/|\*|;|!)+\s*([A-Za-z][\w ]{0,30}?)\s*[:=]\s*(.+)$/.exec(l);
      if (mm && !header) meta[mm[1]!.toLowerCase()] = mm[2]!.trim();
      continue;
    }
    if (!header || !delim) {
      delim = pickDelimiter(l);
      if (!delim) continue;
      header = splitCells(l, delim);
      headerLine = i + 1;
      continue;
    }
    const d: string = delim;
    rows.push({ cells: splitCells(l, d).map((c) => cleanNumber(c, d)), line: i + 1 });
  }
  if (!header || !delim) return null;
  return { delim, header, headerLine, rows, meta };
}

function columnsOf(t: Table, opts: ParseOptions, roleFor: (key: string, idx: number) => ColumnRole): ColumnInfo[] {
  return t.header.map((h, index) => {
    const { name, unit } = splitHeaderUnit(h);
    let autoRole = roleFor(headerKey(h), index);
    if (autoRole === 'measurement') {
      const vals = t.rows.map((r) => r.cells[index] ?? '').filter((v) => v.trim() !== '');
      if (vals.length > 0 && !vals.some((v) => isNumericText(v)) && vals.some((v) => !isFailureWord(v))) autoRole = 'condition';
    }
    return { index, header: h, name: name || `column ${index + 1}`, unit, autoRole, role: opts.columnRoles?.[h] ?? autoRole };
  });
}

function rowCorner(cols: ColumnInfo[], cells: string[], line: number, corners: Map<string, RawCorner>): string {
  const pairs: Array<[string, string]> = [];
  let runId = '';
  for (const c of cols) {
    const v = (cells[c.index] ?? '').trim();
    if (!v) continue;
    if (c.role === 'condition') pairs.push([headerKey(c.header), v]);
    else if (c.role === 'run') runId = v;
  }
  const fields = fieldsFromPairs(pairs);
  if (!hasCornerInfo(fields) && !runId) {
    if (!corners.has('')) corners.set('', { key: '', sourceLabel: '', fields: emptyFields() });
    return '';
  }
  const key = `${cornerIdentity(fields)}|${runId}`;
  if (!corners.has(key)) {
    const label = pairs.map(([k, v]) => `${k}=${v}`).join(' ');
    corners.set(key, { key, sourceLabel: [runId && `run ${runId}`, label].filter(Boolean).join(': ') || `row ${line}`, fields, runId: runId || undefined });
  }
  return key;
}

function baseResult(name: string, text: string, t: Table, format: SourceFormat): ParsedSource {
  const ts = t.meta.date ?? t.meta.timestamp ?? t.meta.time;
  return {
    name,
    format,
    simulator: detectSimulator(text, name),
    records: [],
    corners: [],
    columns: [],
    problems: [],
    meta: { timestamp: ts ? parseDateLine(ts) : null, title: t.meta.title ?? t.meta.circuit ?? t.meta.design ?? '' },
  };
}

function parseWide(name: string, text: string, t: Table, opts: ParseOptions): ParsedSource {
  const out = baseResult(name, text, t, 'csv-wide');
  const cols = columnsOf(t, opts, (k) => headerRole(k));
  const corners = new Map<string, RawCorner>();
  for (const r of t.rows) {
    const key = rowCorner(cols, r.cells, r.line, corners);
    for (const c of cols) {
      if (c.role !== 'measurement') continue;
      out.records.push({
        id: `${r.line}:${c.index}`,
        name: c.name,
        valueText: r.cells[c.index] ?? '',
        unitHint: c.unit,
        unitHintFrom: c.unit ? 'header' : '',
        cornerKey: key,
        ref: `${name}:${r.line} [${c.header}]`,
      });
    }
    if (r.cells.length > t.header.length && r.cells.slice(t.header.length).some((x) => x))
      out.problems.push({ ref: `${name}:${r.line}`, text: r.cells.join(t.delim), reason: `Row has ${r.cells.length} cells; the header has ${t.header.length}` });
  }
  out.columns = cols;
  out.corners = [...corners.values()];
  return out;
}

function parseLong(name: string, text: string, t: Table, opts: ParseOptions): ParsedSource {
  const out = baseResult(name, text, t, 'csv-long');
  const keys = t.header.map(headerKey);
  const nameIdx = keys.findIndex((k) => NAME_COLS.test(k));
  const valueIdx = keys.findIndex((k) => VALUE_COLS.test(k));
  const unitIdx = keys.findIndex((k) => UNIT_COLS.test(k));
  const cols = columnsOf(t, opts, (k, i) =>
    i === nameIdx || i === valueIdx || i === unitIdx ? 'ignore' : RUN_COLS.test(k) ? 'run' : IGNORE_COLS.test(k) ? 'ignore' : 'condition',
  ).map((c) => (c.index === nameIdx || c.index === valueIdx || c.index === unitIdx ? { ...c, role: 'ignore' as const, autoRole: 'ignore' as const } : c));
  const valueUnit = splitHeaderUnit(t.header[valueIdx]!).unit;
  const corners = new Map<string, RawCorner>();
  for (const r of t.rows) {
    const mname = (r.cells[nameIdx] ?? '').trim();
    if (!mname) {
      out.problems.push({ ref: `${name}:${r.line}`, text: r.cells.join(t.delim), reason: 'Row has no measurement name' });
      continue;
    }
    const unitCell = unitIdx >= 0 ? (r.cells[unitIdx] ?? '').trim() : '';
    out.records.push({
      id: `${r.line}`,
      name: mname,
      valueText: r.cells[valueIdx] ?? '',
      unitHint: unitCell || valueUnit,
      unitHintFrom: unitCell ? 'unit column' : valueUnit ? 'header' : '',
      cornerKey: rowCorner(cols, r.cells, r.line, corners),
      ref: `${name}:${r.line}`,
    });
  }
  out.columns = cols;
  out.corners = [...corners.values()];
  return out;
}

function parseMatrix(name: string, text: string, t: Table, opts: ParseOptions): ParsedSource {
  const out = baseResult(name, text, t, 'csv-matrix');
  const keys = t.header.map(headerKey);
  const nameIdx = keys.findIndex((k) => NAME_COLS.test(k));
  const unitIdx = keys.findIndex((k) => UNIT_COLS.test(k));
  const cols = columnsOf(t, opts, (k, i) => (i === nameIdx || i === unitIdx || IGNORE_COLS.test(k) || RUN_COLS.test(k) ? 'ignore' : 'condition')).map((c) =>
    c.index === nameIdx || c.index === unitIdx ? { ...c, role: 'ignore' as const, autoRole: 'ignore' as const } : c,
  );
  const corners = new Map<string, RawCorner>();
  for (const c of cols) {
    if (c.role !== 'condition') continue;
    const fields = parseCornerLabel(c.header);
    corners.set(`col:${c.index}`, { key: `col:${c.index}`, sourceLabel: c.header, fields });
  }
  for (const r of t.rows) {
    const mname = (r.cells[nameIdx] ?? '').trim();
    if (!mname) continue;
    const { name: n2, unit: nameUnit } = splitHeaderUnit(mname);
    const unitCell = unitIdx >= 0 ? (r.cells[unitIdx] ?? '').trim() : '';
    for (const c of cols) {
      if (c.role !== 'condition') continue;
      out.records.push({
        id: `${r.line}:${c.index}`,
        name: n2,
        valueText: r.cells[c.index] ?? '',
        unitHint: unitCell || nameUnit,
        unitHintFrom: unitCell ? 'unit column' : nameUnit ? 'header' : '',
        cornerKey: `col:${c.index}`,
        ref: `${name}:${r.line} [${c.header}]`,
      });
    }
  }
  out.columns = cols;
  out.corners = [...corners.values()];
  return out;
}

// ── Entry point ──────────────────────────────────────────────────────────

export function parseSource(src: { name: string; text: string }, opts: ParseOptions = {}): ParsedSource {
  const format = !opts.format || opts.format === 'auto' ? detectFormat(src.text) : opts.format;
  if (format === 'log') return parseLog(src.name, src.text);
  const t = readTable(src.text);
  if (!t)
    return {
      name: src.name,
      format,
      simulator: detectSimulator(src.text, src.name),
      records: [],
      corners: [],
      columns: [],
      problems: [{ ref: src.name, text: '', reason: 'No header row found' }],
      meta: { timestamp: null, title: '' },
    };
  const keys = t.header.map(headerKey);
  if (format === 'csv-long' && (!keys.some((k) => NAME_COLS.test(k)) || !keys.some((k) => VALUE_COLS.test(k)))) {
    const r = parseWide(src.name, src.text, t, opts);
    r.problems.unshift({ ref: src.name, text: t.header.join(t.delim), reason: 'No name + value columns for “row per measurement”; read as row per corner' });
    return r;
  }
  if (format === 'csv-matrix' && !keys.some((k) => NAME_COLS.test(k))) {
    const r = parseWide(src.name, src.text, t, opts);
    r.problems.unshift({ ref: src.name, text: t.header.join(t.delim), reason: 'No measurement-name column for “column per corner”; read as row per corner' });
    return r;
  }
  if (format === 'csv-long') return parseLong(src.name, src.text, t, opts);
  if (format === 'csv-matrix') return parseMatrix(src.name, src.text, t, opts);
  return parseWide(src.name, src.text, t, opts);
}

/**
 * Corner fields from a file name ("ota_ss_125c_3v3.log"). Only recognised tokens
 * count, so "ota" or a date in the name does not pollute the condition.
 */
export function fieldsFromFileName(fileName: string): CornerFields | null {
  const f = parseCornerLabel(fileName.replace(/^.*[\\/]/, ''));
  const clean: CornerFields = { ...f, custom: Object.fromEntries(Object.entries(f.custom).filter(([k]) => conditionKeyKind(k))), unrecognized: [] };
  return clean.process || clean.tempC !== undefined || clean.supplyV !== undefined ? clean : null;
}
