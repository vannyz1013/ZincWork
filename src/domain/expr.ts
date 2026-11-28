/**
 * Calculation sheets: a tiny, safe (no eval) evaluator for hand calculations.
 *
 *   # square-law first cut
 *   ID   = 50u
 *   Vov  = 0.2
 *   gm   = 2*ID/Vov            [S]
 *   ro   = 1/(0.1*ID)          [Ω]
 *   Av   = db(gm*(ro || ro))   [dB]
 *
 * - One statement per line: `name = expr [unit]` or a bare `expr [unit]`.
 * - Numbers take SPICE-style SI suffixes: 2.2p, 100u, 4.7k, 1meg, 3M (= mega).
 * - Operators: + - * / ^ and `||` (parallel: a||b = ab/(a+b), lowest precedence).
 * - Functions: sqrt ln log10 log exp abs min max pow db dbp sin cos tan atan floor ceil round.
 * - Constants: pi, kB (Boltzmann), q (electron charge), eps0, epsSiO2.
 * - `@name` reads a design parameter of the revision the sheet is evaluated for
 *   (see params.ts). Sheet variables and revision parameters never shadow each other.
 */
import type { ParamValue } from './params';
import { shiftExp } from './units';

const PREFIX: Record<string, number> = {
  f: -15,
  p: -12,
  n: -9,
  u: -6,
  µ: -6,
  μ: -6,
  m: -3,
  k: 3,
  K: 3,
  meg: 6,
  Meg: 6,
  MEG: 6,
  M: 6,
  G: 9,
  T: 12,
};

export const CONSTANTS: Readonly<Record<string, number>> = {
  pi: Math.PI,
  kB: 1.380649e-23,
  q: 1.602176634e-19,
  eps0: 8.8541878128e-12,
  epsSiO2: 3.9 * 8.8541878128e-12,
};

type Fn = (...args: number[]) => number;
const FUNCS: Record<string, { fn: Fn; arity: number | 'n' }> = {
  sqrt: { fn: Math.sqrt, arity: 1 },
  ln: { fn: Math.log, arity: 1 },
  log10: { fn: Math.log10, arity: 1 },
  log: { fn: Math.log10, arity: 1 },
  exp: { fn: Math.exp, arity: 1 },
  abs: { fn: Math.abs, arity: 1 },
  sin: { fn: Math.sin, arity: 1 },
  cos: { fn: Math.cos, arity: 1 },
  tan: { fn: Math.tan, arity: 1 },
  atan: { fn: Math.atan, arity: 1 },
  floor: { fn: Math.floor, arity: 1 },
  ceil: { fn: Math.ceil, arity: 1 },
  round: { fn: Math.round, arity: 1 },
  pow: { fn: Math.pow, arity: 2 },
  min: { fn: Math.min, arity: 'n' },
  max: { fn: Math.max, arity: 'n' },
  /** Voltage/amplitude ratio → dB */
  db: { fn: (x) => 20 * Math.log10(Math.abs(x)), arity: 1 },
  /** Power ratio → dB */
  dbp: { fn: (x) => 10 * Math.log10(Math.abs(x)), arity: 1 },
};

export class ExprError extends Error {}

type Tok =
  | { t: 'num'; v: number }
  | { t: 'id'; v: string }
  | { t: 'param'; v: string }
  | { t: 'op'; v: string }
  | { t: '('; v: string }
  | { t: ')'; v: string }
  | { t: ','; v: string };

const NUM = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/;
const ID = /^[A-Za-z_][A-Za-z0-9_]*/;

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ' || c === '\t') {
      i++;
      continue;
    }
    const rest = src.slice(i);
    const n = NUM.exec(rest);
    if (n) {
      let text = n[0];
      i += text.length;
      let exp = 0;
      const after = src.slice(i);
      const pm = /^(meg|Meg|MEG|[fpnuµμmkKMGT])(?![A-Za-z0-9_])/.exec(after);
      if (pm) {
        exp = PREFIX[pm[1]!]!;
        i += pm[1]!.length;
      } else if (/^[A-Za-z_µμ]/.test(after)) {
        throw new ExprError(`Unknown suffix after ${text}: "${after.match(/^[A-Za-zµμ_]+/)?.[0]}"`);
      }
      text = text.replace(/\.$/, '');
      out.push({ t: 'num', v: shiftExp(Number(text), exp) });
      continue;
    }
    if (c === '@') {
      const pid = ID.exec(src.slice(i + 1));
      if (!pid) throw new ExprError('"@" must be followed by a parameter name, e.g. @Cc');
      out.push({ t: 'param', v: pid[0] });
      i += 1 + pid[0].length;
      continue;
    }
    const id = ID.exec(rest);
    if (id) {
      out.push({ t: 'id', v: id[0] });
      i += id[0].length;
      continue;
    }
    if (rest.startsWith('||')) {
      out.push({ t: 'op', v: '||' });
      i += 2;
      continue;
    }
    if (rest.startsWith('**')) {
      out.push({ t: 'op', v: '^' });
      i += 2;
      continue;
    }
    if ('+-*/^'.includes(c)) out.push({ t: 'op', v: c });
    else if (c === '(') out.push({ t: '(', v: c });
    else if (c === ')') out.push({ t: ')', v: c });
    else if (c === ',') out.push({ t: ',', v: c });
    else throw new ExprError(`Unexpected character "${c}"`);
    i++;
  }
  return out;
}

/** Recursive-descent parser that evaluates directly. */
class Parser {
  private pos = 0;
  readonly used = new Set<string>();
  readonly usedParams = new Set<string>();
  constructor(
    private toks: Tok[],
    private vars: ReadonlyMap<string, number>,
    private params: ReadonlyMap<string, ParamValue> | null = null,
  ) {}

  parse(): number {
    if (this.toks.length === 0) throw new ExprError('Empty expression');
    const v = this.parallel();
    if (this.pos < this.toks.length) throw new ExprError(`Unexpected "${this.toks[this.pos]!.v}"`);
    return v;
  }

  private peek() {
    return this.toks[this.pos];
  }
  private isOp(v: string) {
    const t = this.peek();
    return t?.t === 'op' && t.v === v;
  }

  // a || b  (lowest)
  private parallel(): number {
    let v = this.additive();
    while (this.isOp('||')) {
      this.pos++;
      const r = this.additive();
      v = v === 0 || r === 0 ? 0 : (v * r) / (v + r);
    }
    return v;
  }
  private additive(): number {
    let v = this.term();
    while (this.isOp('+') || this.isOp('-')) {
      const op = this.toks[this.pos++]!.v;
      const r = this.term();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  private term(): number {
    let v = this.unary();
    while (this.isOp('*') || this.isOp('/')) {
      const op = this.toks[this.pos++]!.v;
      const r = this.unary();
      v = op === '*' ? v * r : v / r;
    }
    return v;
  }
  private unary(): number {
    if (this.isOp('-')) {
      this.pos++;
      return -this.unary();
    }
    if (this.isOp('+')) {
      this.pos++;
      return this.unary();
    }
    return this.power();
  }
  // right-associative; binds tighter than unary minus on the left: -2^2 = -4
  private power(): number {
    const base = this.atom();
    if (this.isOp('^')) {
      this.pos++;
      const e = this.unary();
      return Math.pow(base, e);
    }
    return base;
  }
  private atom(): number {
    const t = this.peek();
    if (!t) throw new ExprError('Unexpected end of expression');
    if (t.t === 'num') {
      this.pos++;
      return t.v;
    }
    if (t.t === '(') {
      this.pos++;
      const v = this.parallel();
      if (this.peek()?.t !== ')') throw new ExprError('Missing ")"');
      this.pos++;
      return v;
    }
    if (t.t === 'param') {
      this.pos++;
      if (!this.params) throw new ExprError(`@${t.v}: no revision selected to read parameters from`);
      const p = this.params.get(t.v);
      if (!p) throw new ExprError(`@${t.v}: the revision has no such parameter`);
      if ('error' in p) throw new ExprError(`@${t.v}: ${p.error}`);
      this.usedParams.add(t.v);
      return p.value;
    }
    if (t.t === 'id') {
      this.pos++;
      if (this.peek()?.t === '(') {
        const f = Object.hasOwn(FUNCS, t.v) ? FUNCS[t.v] : undefined;
        if (!f) throw new ExprError(`Unknown function "${t.v}"`);
        this.pos++;
        const args: number[] = [];
        if (this.peek()?.t !== ')') {
          args.push(this.parallel());
          while (this.peek()?.t === ',') {
            this.pos++;
            args.push(this.parallel());
          }
        }
        if (this.peek()?.t !== ')') throw new ExprError('Missing ")"');
        this.pos++;
        if (f.arity !== 'n' && args.length !== f.arity) {
          throw new ExprError(`${t.v}() takes ${f.arity} argument${f.arity === 1 ? '' : 's'}`);
        }
        if (f.arity === 'n' && args.length === 0) throw new ExprError(`${t.v}() needs arguments`);
        return f.fn(...args);
      }
      if (this.vars.has(t.v)) {
        this.used.add(t.v);
        return this.vars.get(t.v)!;
      }
      if (Object.hasOwn(CONSTANTS, t.v)) return CONSTANTS[t.v]!;
      throw new ExprError(`Undefined variable "${t.v}"`);
    }
    throw new ExprError(`Unexpected "${t.v}"`);
  }
}

export function evaluate(expr: string, vars: ReadonlyMap<string, number> = new Map()): number {
  return new Parser(tokenize(expr), vars).parse();
}

export interface SheetLine {
  line: number;
  source: string;
  kind: 'blank' | 'comment' | 'assign' | 'expr';
  name?: string;
  expr?: string;
  unit?: string;
  value?: number;
  error?: string;
  /** Variables this line reads. */
  uses?: string[];
  /** Revision parameters (`@name`) this line reads, directly or through variables it uses. */
  params?: string[];
}

export interface SheetOptions {
  /** Revision parameters available as `@name` (null = no revision context). */
  params?: ReadonlyMap<string, ParamValue> | null;
}

const ASSIGN = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)\s*(.*)$/;
const UNIT = /\s*\[([^\]]*)\]\s*$/;

/** Evaluate a whole calculation sheet line by line. Later lines see earlier variables. */
export function evaluateSheet(src: string, opts: SheetOptions = {}): { lines: SheetLine[]; vars: Map<string, number> } {
  const vars = new Map<string, number>();
  // Which revision parameters each variable depends on, transitively (for traceability).
  const deps = new Map<string, Set<string>>();
  const lines: SheetLine[] = [];
  src.split(/\r?\n/).forEach((raw, idx) => {
    const line = idx + 1;
    const noComment = raw.replace(/\s*(#|\/\/).*$/, '');
    if (!raw.trim()) return lines.push({ line, source: raw, kind: 'blank' });
    if (!noComment.trim()) return lines.push({ line, source: raw, kind: 'comment' });
    let body = noComment;
    let unit: string | undefined;
    const u = UNIT.exec(body);
    if (u) {
      unit = u[1]!.trim();
      body = body.slice(0, u.index);
    }
    const a = ASSIGN.exec(body);
    const name = a?.[1];
    const expr = (a ? a[2]! : body).trim();
    const entry: SheetLine = { line, source: raw, kind: a ? 'assign' : 'expr', name, expr, unit };
    try {
      if (name && (Object.hasOwn(FUNCS, name) || Object.hasOwn(CONSTANTS, name))) throw new ExprError(`"${name}" is a reserved name`);
      const p = new Parser(tokenize(expr), vars, opts.params ?? null);
      const value = p.parse();
      if (!Number.isFinite(value)) throw new ExprError(Number.isNaN(value) ? 'Result is not a number' : 'Result is infinite');
      entry.value = value;
      entry.uses = [...p.used];
      const ps = new Set(p.usedParams);
      for (const u of p.used) for (const x of deps.get(u) ?? []) ps.add(x);
      entry.params = [...ps].sort();
      if (name) {
        vars.set(name, value);
        deps.set(name, ps);
      }
    } catch (e) {
      entry.error = e instanceof Error ? e.message : String(e);
    }
    lines.push(entry);
  });
  return { lines, vars };
}
