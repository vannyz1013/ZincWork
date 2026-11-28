/** Testbench context of simulation runs: summary text and comparability check. */
import type { SimRunContext } from './types';

export const CONTEXT_FIELDS: ReadonlyArray<{ key: keyof SimRunContext; label: string; placeholder: string }> = [
  { key: 'testbench', label: 'Testbench', placeholder: 'e.g. ac_openloop, tran_settling' },
  { key: 'load', label: 'Load', placeholder: 'e.g. CL=2p, RL=10k' },
  { key: 'models', label: 'Models', placeholder: 'e.g. sky130 lib, post-layout RC' },
  { key: 'other', label: 'Other', placeholder: 'anything else that affects comparability' },
];

/** "testbench ac_openloop · load CL=2p" — '' when there is no context. */
export function contextSummary(c: SimRunContext | undefined): string {
  if (!c) return '';
  return CONTEXT_FIELDS.filter((f) => c[f.key]?.trim())
    .map((f) => `${f.label.toLowerCase()} ${c[f.key]!.trim()}`)
    .join(' · ');
}

/**
 * Fields on which two sets of runs (e.g. a parent's and a child's) disagree, like
 * "load: CL=2p vs CL=0.5p". A field one side leaves empty is unknown, not different.
 */
export function contextMismatch(a: ReadonlyArray<{ context?: SimRunContext }>, b: ReadonlyArray<{ context?: SimRunContext }>): string[] {
  const out: string[] = [];
  for (const f of CONTEXT_FIELDS) {
    const vals = (rs: ReadonlyArray<{ context?: SimRunContext }>) => [...new Set(rs.map((r) => r.context?.[f.key]?.trim()).filter((x): x is string => !!x))];
    const va = vals(a);
    const vb = vals(b);
    if (!va.length || !vb.length) continue;
    const norm = (xs: string[]) => xs.map((x) => x.toLowerCase().replace(/\s+/g, '')).sort().join('|');
    if (norm(va) !== norm(vb)) out.push(`${f.label.toLowerCase()}: ${va.join(', ')} vs ${vb.join(', ')}`);
  }
  return out;
}
