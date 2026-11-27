import { describe, expect, it } from 'vitest';
import { createsCycle, diffParams, lineage, metricDeltas, nextRevisionLabel } from './diff';
import type { MetricDef, Result, Revision } from './types';

const rev = (id: string, parentId: string | null, label = id): Revision => ({
  id,
  parentId,
  label,
  projectId: 'p',
  blockId: 'b',
  title: '',
  status: 'draft',
  change: '',
  rationale: '',
  params: [],
  createdAt: 0,
  updatedAt: 0,
});

describe('diffParams', () => {
  it('detects added, removed, changed (case-insensitive names)', () => {
    const d = diffParams(
      [
        { name: 'Cc', value: '2p' },
        { name: 'Rz', value: '4k' },
        { name: 'L', value: '0.5u' },
      ],
      [
        { name: 'cc', value: '2.4p' },
        { name: 'L', value: '0.5u' },
        { name: 'I2', value: '85u' },
      ],
    );
    expect(d).toEqual([
      { name: 'cc', kind: 'changed', before: '2p', after: '2.4p' },
      { name: 'I2', kind: 'added', before: null, after: '85u' },
      { name: 'Rz', kind: 'removed', before: '4k', after: null },
    ]);
  });
});

describe('metricDeltas', () => {
  const m = (key: string, direction: MetricDef['direction']): MetricDef => ({
    key,
    name: key,
    unit: '',
    si: false,
    direction,
    description: '',
    builtin: true,
    order: 0,
  });
  const r = (metricKey: string, value: number): Result => ({
    id: metricKey + value,
    projectId: 'p',
    revisionId: 'x',
    metricKey,
    value,
    condition: '',
    source: 'simulation',
    note: '',
    createdAt: 0,
    updatedAt: 0,
  });
  it('judges by direction', () => {
    const d = metricDeltas(
      [m('gain', 'max'), m('power', 'min'), m('vout', 'none'), m('absent', 'max')],
      [r('gain', 70), r('power', 400), r('vout', 1)],
      [r('gain', 78), r('power', 470), r('vout', 1.2)],
    );
    expect(d.map((x) => [x.metric.key, x.verdict])).toEqual([
      ['gain', 'better'],
      ['power', 'worse'],
      ['vout', 'n/a'],
    ]);
    expect(d[1]!.relative).toBeCloseTo(0.175);
  });
});

describe('lineage & cycles', () => {
  const all = [rev('a', null), rev('b', 'a'), rev('c', 'b'), rev('d', 'a')];
  it('walks to the root', () => {
    expect(lineage(all[2]!, all).map((r) => r.id)).toEqual(['c', 'b', 'a']);
  });
  it('survives corrupt cycles', () => {
    const cyc = [rev('x', 'y'), rev('y', 'x')];
    expect(lineage(cyc[0]!, cyc).map((r) => r.id)).toEqual(['x', 'y']);
  });
  it('detects cycles', () => {
    expect(createsCycle('a', 'c', all)).toBe(true);
    expect(createsCycle('a', 'a', all)).toBe(true);
    expect(createsCycle('d', 'c', all)).toBe(false);
    expect(createsCycle('a', null, all)).toBe(false);
  });
  it('labels', () => {
    expect(nextRevisionLabel([])).toBe('R1');
    expect(nextRevisionLabel([{ label: 'R2' }, { label: 'r7' }, { label: 'alt' }])).toBe('R8');
  });
});
