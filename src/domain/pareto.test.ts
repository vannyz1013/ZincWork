import { describe, expect, it } from 'vitest';
import { dominates, pareto, type Objective } from './pareto';

const obj: Objective[] = [
  { key: 'noise', direction: 'min' },
  { key: 'area', direction: 'min' },
];
const pts = [
  { id: 'a', values: { noise: 30, area: 10 } },
  { id: 'b', values: { noise: 20, area: 20 } },
  { id: 'c', values: { noise: 31, area: 12 } }, // dominated by a and e
  { id: 'd', values: { noise: 25, area: null } },
  { id: 'e', values: { noise: 30, area: 10 } }, // tie with a: neither dominates
];

describe('pareto', () => {
  it('finds the non-dominated front', () => {
    const r = pareto(pts, obj);
    expect([...r.front].sort()).toEqual(['a', 'b', 'e']);
    expect(r.dominatedBy.get('c')).toEqual(['a', 'e']);
    expect(r.incomplete.has('d')).toBe(true);
  });
  it('respects maximize direction', () => {
    const g: Objective[] = [{ key: 'g', direction: 'max' }];
    expect(dominates({ id: 'x', values: { g: 80 } }, { id: 'y', values: { g: 70 } }, g)).toBe(true);
    expect(dominates({ id: 'x', values: { g: 70 } }, { id: 'y', values: { g: 80 } }, g)).toBe(false);
  });
  it('equal points do not dominate', () => {
    expect(dominates(pts[0]!, pts[4]!, obj)).toBe(false);
  });
  it('three objectives', () => {
    const o: Objective[] = [
      { key: 'gain', direction: 'max' },
      { key: 'power', direction: 'min' },
      { key: 'pm', direction: 'max' },
    ];
    const r = pareto(
      [
        { id: 'r1', values: { gain: 68, power: 380, pm: 48 } },
        { id: 'r2', values: { gain: 68, power: 380, pm: 63 } },
        { id: 'r4', values: { gain: 78, power: 470, pm: 66 } },
      ],
      o,
    );
    expect([...r.front].sort()).toEqual(['r2', 'r4']);
  });
});
