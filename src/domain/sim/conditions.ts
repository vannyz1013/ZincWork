/**
 * Operating conditions (corners).
 *
 * Simulators and flows name corners in many ways: "ss_125c_3v0", "FF -40 3.6",
 * "tt", "temp=-40 vdd=3", a CSV with process / temp / vdd columns, a file called
 * "ota_ff_m40c.log". This module reads all of them into one structure and writes
 * one canonical label ("SS 125°C 3V") — the text stored in `Result.condition`, which
 * specs, compliance and Trade-off Studio already match against.
 *
 * Nothing is guessed silently: tokens that were inferred from position (a bare
 * "27" after a process code) are listed in `inferred`, and tokens that mean nothing
 * to ZincWork are kept verbatim in `unrecognized` and in the label.
 */

export interface CornerFields {
  /** Process corner code, upper-case ("TT", "SS", "FNSP"). */
  process?: string;
  tempC?: number;
  supplyV?: number;
  /** Other named conditions, e.g. { cl: "2p", load: "heavy" }. */
  custom: Record<string, string>;
  /** Tokens kept as-is because they were not recognised. */
  unrecognized: string[];
  /** Human notes about tokens that were read by position rather than by unit or key. */
  inferred: string[];
}

export const emptyFields = (): CornerFields => ({ custom: {}, unrecognized: [], inferred: [] });

const PROCESS = /^(tt|ff|ss|fs|sf|fnsp|snfp|fnfp|snsp|ffa|ssa|tm|wp|ws|wo|wz|mc)$/i;
const NOMINAL = /^(typ|typical|nom|nominal)$/i;
const TEMP_KEYS = /^(t|temp|temperature|tj|ta|tempc|temp_c|t_c)$/i;
const SUPPLY_KEYS = /^(vdd|vcc|avdd|dvdd|vdda|vddd|vdd_a|supply|vsupply|vs|vsup|vin_supply|vdd_v|supply_v)$/i;
const PROCESS_KEYS = /^(corner|process|proc|model|models|lib|section|pvt|condition|cond|case|corner_name|process_corner)$/i;

/** Whether a column / parameter name denotes a corner quantity. */
export function conditionKeyKind(name: string): 'process' | 'temp' | 'supply' | null {
  const k = name.trim();
  if (PROCESS_KEYS.test(k)) return 'process';
  if (TEMP_KEYS.test(k)) return 'temp';
  if (SUPPLY_KEYS.test(k) || /^v\(?(vdd|vcc|avdd|supply)\)?$/i.test(k)) return 'supply';
  return null;
}

function num(s: string): number | null {
  const n = Number(s);
  return s.trim() !== '' && Number.isFinite(n) ? n : null;
}

/** "125c", "-40c", "m40c", "n40", "27°C", "27degc" → °C. `bare` also accepts plain numbers. */
function readTemp(tok: string, bare: boolean): number | null {
  const m = /^([+-]|m|n)?(\d+(?:\.\d+)?)(°c|°|c|degc|deg)?$/i.exec(tok);
  if (!m) return null;
  const [, sign, digits, unit] = m;
  if (!unit && !bare && !(sign && /[mn]/i.test(sign))) return null;
  const v = Number(digits) * (sign && sign !== '+' ? -1 : 1);
  return Number.isFinite(v) && v >= -273 && v <= 400 ? v : null;
}

/** "3.3v", "3v3", "1v8", "1p8v", "1p8" (bare) → V. */
function readSupply(tok: string, bare: boolean): number | null {
  let m = /^(\d+(?:\.\d+)?)v$/i.exec(tok);
  if (m) return Number(m[1]);
  m = /^(\d+)[vp](\d+)v?$/i.exec(tok);
  if (m) return Number(`${m[1]}.${m[2]}`);
  if (bare) return num(tok);
  return null;
}

function applyPair(f: CornerFields, key: string, value: string): void {
  const k = key.trim();
  const v = value.trim();
  if (!k) return;
  if (TEMP_KEYS.test(k)) {
    const t = readTemp(v, true);
    if (t !== null) return void (f.tempC = t);
  } else if (SUPPLY_KEYS.test(k) || /^v\(?(vdd|vcc|avdd|supply)\)?$/i.test(k)) {
    const s = readSupply(v, true);
    if (s !== null) return void (f.supplyV = s);
  } else if (PROCESS_KEYS.test(k)) {
    const sub = parseCornerLabel(v);
    if (sub.process) f.process = sub.process;
    if (sub.tempC !== undefined) f.tempC = sub.tempC;
    if (sub.supplyV !== undefined) f.supplyV = sub.supplyV;
    Object.assign(f.custom, sub.custom);
    f.unrecognized.push(...sub.unrecognized);
    f.inferred.push(...sub.inferred);
    return;
  }
  f.custom[k.toLowerCase()] = v;
}

/** Split a label into tokens; '-' separates words but a leading '-' is a sign. */
function tokenize(label: string): string[] {
  return label
    .replace(/\.(log|txt|csv|out|lis|mt0|meas)$/i, '')
    .replace(/([^\s_-])--(?=\d)/g, '$1 -') // "ff--40" → "ff -40"
    .split(/[\s_,;|]+/)
    .flatMap((t) => (/^[^-]+-/.test(t) && !t.includes('=') ? t.split('-') : [t]))
    .filter(Boolean);
}

/** Read a free-text corner label. */
export function parseCornerLabel(label: string): CornerFields {
  const f = emptyFields();
  const toks = tokenize(label);
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i]!;
    const kv = /^([A-Za-z][\w()]*)\s*[=:]\s*(.+)$/.exec(tok);
    if (kv) {
      applyPair(f, kv[1]!, kv[2]!);
      continue;
    }
    // "temp 27", "vdd 3.3" written as two tokens
    const next = toks[i + 1];
    if (next !== undefined && (TEMP_KEYS.test(tok) || SUPPLY_KEYS.test(tok)) && num(next.replace(/(°?c|v)$/i, '')) !== null) {
      applyPair(f, tok, next.replace(/v$/i, ''));
      i++;
      continue;
    }
    if (!f.process && PROCESS.test(tok)) {
      f.process = tok.toUpperCase();
      continue;
    }
    if (!f.process && NOMINAL.test(tok)) {
      f.process = 'TT';
      f.inferred.push(`“${tok}” read as TT`);
      continue;
    }
    if (f.tempC === undefined) {
      const t = readTemp(tok, false);
      if (t !== null) {
        f.tempC = t;
        continue;
      }
    }
    if (f.supplyV === undefined) {
      const s = readSupply(tok, false);
      if (s !== null) {
        f.supplyV = s;
        continue;
      }
    }
    // Positional reading, only after a process code: "TT 27 3.3".
    if (f.process && /^[+-]?\d+(\.\d+)?$/.test(tok)) {
      const n = Number(tok);
      if (f.tempC === undefined && Number.isInteger(n) && n >= -60 && n <= 200) {
        f.tempC = n;
        f.inferred.push(`“${tok}” read as ${n}°C`);
        continue;
      }
      if (f.supplyV === undefined && n > 0 && n <= 20) {
        f.supplyV = n;
        f.inferred.push(`“${tok}” read as ${n} V`);
        continue;
      }
    }
    f.unrecognized.push(tok);
  }
  return f;
}

/** Fields from named values (CSV columns, LTspice `.step` parameters). */
export function fieldsFromPairs(pairs: ReadonlyArray<readonly [string, string]>): CornerFields {
  const f = emptyFields();
  for (const [k, v] of pairs) if (v.trim() !== '') applyPair(f, k, v);
  return f;
}

/** Later fields win. */
export function mergeFields(a: CornerFields, b: CornerFields): CornerFields {
  return {
    process: b.process ?? a.process,
    tempC: b.tempC ?? a.tempC,
    supplyV: b.supplyV ?? a.supplyV,
    custom: { ...a.custom, ...b.custom },
    unrecognized: [...a.unrecognized, ...b.unrecognized],
    inferred: [...a.inferred, ...b.inferred],
  };
}

export function hasCornerInfo(f: CornerFields): boolean {
  return !!f.process || f.tempC !== undefined || f.supplyV !== undefined || Object.keys(f.custom).length > 0 || f.unrecognized.length > 0;
}

const fmtNum = (n: number) => String(Number(n.toPrecision(6)));

/** Canonical condition label: "SS 125°C 3V cl=2p". '' when there is no information. */
export function formatCondition(f: CornerFields): string {
  const parts: string[] = [];
  if (f.process) parts.push(f.process);
  if (f.tempC !== undefined) parts.push(`${fmtNum(f.tempC)}°C`);
  if (f.supplyV !== undefined) parts.push(`${fmtNum(f.supplyV)}V`);
  for (const [k, v] of Object.entries(f.custom)) parts.push(`${k}=${v}`);
  parts.push(...f.unrecognized);
  return parts.join(' ');
}

/** Identity of a corner for comparison (ignores spelling differences). */
export function cornerIdentity(f: CornerFields): string {
  return JSON.stringify([
    f.process ?? '',
    f.tempC ?? null,
    f.supplyV ?? null,
    Object.entries(f.custom)
      .map(([k, v]) => `${k.toLowerCase()}=${v.toLowerCase()}`)
      .sort(),
    f.unrecognized.map((u) => u.toLowerCase()).sort(),
  ]);
}

/**
 * Prefer an existing spelling: if the project already records "SS 125°C" and the
 * import says "ss_125c", the imported results use "SS 125°C", so they group with
 * existing results and match the same spec conditions.
 */
export function reconcileCondition(fields: CornerFields, existing: readonly string[]): string {
  const canonical = formatCondition(fields);
  if (!hasCornerInfo(fields)) return canonical;
  const id = cornerIdentity(fields);
  for (const e of existing) {
    if (!e.trim()) continue;
    if (cornerIdentity(parseCornerLabel(e)) === id) return e;
  }
  return canonical;
}

/** The project's usual nominal condition (most used TT-like one), or '' if none. */
export function suggestDefaultCondition(existing: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const c of existing) {
    const f = parseCornerLabel(c);
    if (c.trim() && f.process === 'TT') counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}
