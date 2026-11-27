/**
 * Sample workspace: a realistic two-stage Miller OTA iteration history, so
 * every module has real recorded data to work with on first launch.
 * Loaded only on explicit request (empty-state button or Settings).
 */
import { getDB, type ZincDB } from './db';
import { create, createProject, createRevision, ensureBuiltinMetrics, link, update, upsertResult } from './repo';
import type { ID, ResultSource } from '../domain/types';

type Row = [metric: string, value: number, condition?: string, source?: ResultSource];

async function results(db: ZincDB, projectId: ID, revisionId: ID, rows: Row[]) {
  for (const [metricKey, value, condition = 'TT 27°C', source = 'simulation'] of rows) {
    await upsertResult({ projectId, revisionId, metricKey, value, condition, source, note: '' }, db);
  }
}

export async function seedDemo(db: ZincDB = getDB()): Promise<ID> {
  await ensureBuiltinMetrics(db);
  // One transaction: the sample appears all at once (and not at all if anything fails).
  return db.transaction('rw', db.tables, () => seed(db));
}

async function seed(db: ZincDB): Promise<ID> {

  const p = await createProject(
    {
      name: 'SAR ADC driver OTA',
      code: 'OTA1',
      summary:
        'Two-stage Miller-compensated OTA driving the 2 pF sampling network of a 10-bit SAR ADC. Goal: settle to ½ LSB within one sampling phase at minimum power.',
      technology: 'GF180MCU · 3.3 V',
      phase: 'layout',
      status: 'active',
      tags: ['OTA', 'ADC', 'compensation'],
    },
    db,
  );
  const P = p.id;

  for (const [title, done, due] of [
    ['Specification frozen', true, '2026-09-15'],
    ['Schematic meets specs at TT', true, '2026-10-10'],
    ['Corner + Monte Carlo sign-off (schematic)', true, '2026-10-31'],
    ['Pre-layout design review', true, '2026-11-12'],
    ['Layout + LVS clean', false, '2026-12-05'],
    ['Post-layout re-verification', false, '2026-12-19'],
  ] as const) {
    await create('milestone', { projectId: P, title, done, doneAt: done ? Date.now() : null, due }, db);
  }

  const ota = await create(
    'block',
    {
      projectId: P,
      name: 'Main OTA',
      kind: 'OTA / op-amp',
      description: 'PMOS input pair, NMOS mirror load, common-source second stage, Miller Cc with nulling resistor.',
      status: 'frozen',
    },
    db,
  );
  const bias = await create(
    'block',
    {
      projectId: P,
      name: 'Bias generator',
      kind: 'Bias generator',
      description: 'Constant-gm (β-multiplier) reference with start-up, distributes 10 µA mirrors.',
      status: 'in-design',
    },
    db,
  );

  // Specs (base units)
  const spec = (metricKey: string, kind: 'min' | 'max', v: number, priority: 'must' | 'should' | 'goal' = 'must', note = '') =>
    create(
      'spec',
      { projectId: P, blockId: ota.id, metricKey, kind, min: kind === 'min' ? v : null, max: kind === 'max' ? v : null, condition: '', priority, note },
      db,
    );
  await spec('dc_gain', 'min', 70, 'must', 'Gain error < ½ LSB for 10 bit in unity-gain feedback');
  await spec('gbw', 'min', 20e6, 'must', 'Settling within the 50 ns sampling phase');
  await spec('phase_margin', 'min', 60, 'must', 'All corners; ringing eats settling budget');
  await spec('power', 'max', 500e-6, 'must');
  await spec('input_noise', 'max', 30e-9, 'should', '@ 1 MHz');
  await spec('slew_rate', 'min', 10, 'should');
  await spec('area', 'max', 20000, 'goal');

  // Revisions
  const r1 = await createRevision(
    {
      projectId: P,
      blockId: ota.id,
      title: 'Baseline two-stage Miller',
      status: 'superseded',
      change: 'First sizing from gm/Id hand calculation.',
      rationale: 'Establish a baseline that meets GBW at the lowest current; expect PM to need work.',
      params: [
        { name: 'M1/M2 (input pair)', value: '20u/0.5u ×4' },
        { name: 'M3/M4 (load)', value: '5u/1u ×2' },
        { name: 'M6 (2nd stage)', value: '40u/0.5u ×4' },
        { name: 'I_tail', value: '40u' },
        { name: 'I_2nd', value: '70u' },
        { name: 'Cc', value: '2p' },
      ],
    },
    db,
  );
  await results(db, P, r1.id, [
    ['dc_gain', 68.2],
    ['gbw', 24e6],
    ['phase_margin', 48],
    ['power', 380e-6],
    ['input_noise', 32e-9],
    ['slew_rate', 12],
    ['area', 9800, '', 'hand-calc'],
  ]);

  const r2 = await createRevision(
    {
      projectId: P,
      blockId: ota.id,
      parentId: r1.id,
      title: 'Add nulling resistor',
      status: 'superseded',
      change: 'Series Rz = 4 kΩ with Cc.',
      rationale: 'Move the RHP zero to the LHP (Rz > 1/gm6) to recover phase margin without raising Cc.',
    },
    db,
  );
  await update('revision', r2.id, { params: [...r1.params, { name: 'Rz', value: '4k (poly)' }] }, db);
  await results(db, P, r2.id, [
    ['dc_gain', 68.2],
    ['gbw', 23e6],
    ['phase_margin', 63],
    ['phase_margin', 58, 'SS 125°C'],
    ['power', 380e-6],
    ['input_noise', 32e-9],
    ['slew_rate', 12],
    ['area', 10200, '', 'hand-calc'],
  ]);

  const r3 = await createRevision(
    {
      projectId: P,
      blockId: ota.id,
      parentId: r2.id,
      title: 'Cascoded first-stage load',
      status: 'rejected',
      change: 'Cascode the NMOS mirror load (M3/M4 + M3c/M4c).',
      rationale: 'Gain is 1.8 dB short. Cascoding the load raises ro of stage 1 by ~gm·ro without extra current.',
    },
    db,
  );
  await update(
    'revision',
    r3.id,
    { params: [...(await db.revisions.get(r2.id))!.params.filter((x) => x.name !== 'M3/M4 (load)'), { name: 'M3/M4 (load)', value: '5u/1u ×2 + cascode 5u/0.5u' }, { name: 'Vb_casc', value: '1.1' }] },
    db,
  );
  await results(db, P, r3.id, [
    ['dc_gain', 78.5],
    ['gbw', 21.5e6],
    ['phase_margin', 61],
    ['phase_margin', 54, 'SS 125°C'],
    ['power', 420e-6],
    ['input_noise', 28e-9],
    ['slew_rate', 11],
    ['area', 12500, '', 'hand-calc'],
  ]);

  const r4 = await createRevision(
    {
      projectId: P,
      blockId: ota.id,
      parentId: r3.id,
      title: 'Re-tuned compensation',
      status: 'accepted',
      change: 'Cc 2p → 2.4p, Rz 4k → 5.2k, I_2nd 70u → 85u.',
      rationale:
        'Non-dominant pole moved down with the cascode (extra node). Raise gm6 to push p2 out and retune Rz so the LHP zero sits near p2 across corners.',
    },
    db,
  );
  await update(
    'revision',
    r4.id,
    {
      params: (await db.revisions.get(r3.id))!.params.map((x) =>
        x.name === 'Cc' ? { ...x, value: '2.4p' } : x.name === 'Rz' ? { ...x, value: '5.2k (poly)' } : x.name === 'I_2nd' ? { ...x, value: '85u' } : x,
      ),
    },
    db,
  );
  await results(db, P, r4.id, [
    ['dc_gain', 78.1],
    ['dc_gain', 74.6, 'SS 125°C'],
    ['gbw', 20.8e6],
    ['gbw', 20.1e6, 'SS 125°C'],
    ['phase_margin', 66],
    ['phase_margin', 61.5, 'SS 125°C'],
    ['phase_margin', 69, 'FF -40°C'],
    ['power', 470e-6],
    ['input_noise', 27e-9],
    ['slew_rate', 10.5],
    ['area', 13100, '', 'hand-calc'],
  ]);

  const r5 = await createRevision(
    {
      projectId: P,
      blockId: ota.id,
      parentId: r3.id,
      title: 'Low-noise input pair (branch)',
      status: 'rejected',
      change: 'Input pair W ×2 at same current (lower Vov), L 0.5u → 0.7u.',
      rationale: 'Explore whether the noise “should” spec can be met with margin; expect area and PM cost.',
    },
    db,
  );
  await results(db, P, r5.id, [
    ['dc_gain', 79.2],
    ['gbw', 24e6],
    ['phase_margin', 57],
    ['phase_margin', 51, 'SS 125°C'],
    ['power', 420e-6],
    ['input_noise', 21e-9],
    ['slew_rate', 11],
    ['area', 18200, '', 'hand-calc'],
  ]);

  // Notes: calculation, assumptions, rationale note
  await create(
    'note',
    {
      projectId: P,
      blockId: ota.id,
      revisionId: r1.id,
      kind: 'calculation',
      title: 'First-cut sizing (gm/Id)',
      body: [
        '# Targets',
        'CL    = 2p              [F]',
        'GBW   = 20meg           [Hz]',
        '# Allen–Holberg: Cc > 0.22·CL; take Cc ≈ CL for RHP-zero margin',
        'Cc    = CL              [F]',
        'gm1   = 2*pi*GBW*Cc     [S]',
        '# gm/Id = 15 S/A (moderate inversion)',
        'Id1   = gm1/15          [A]',
        'Itail = 2*Id1           [A]',
        '# p2 = gm6/CL ≥ 2.2·GBW',
        'gm6   = 2.2*gm1*CL/Cc   [S]',
        'Rz    = (1 + CL/Cc)/gm6 [Ω]',
        '# λ ≈ 0.08 V⁻¹ at L = 0.5 µm (assumption)',
        'ro    = 1/(0.08*Id1)    [Ω]',
        'A1    = db(gm1*(ro||ro)) [dB]',
      ].join('\n'),
      assumption: 'open',
      pinned: true,
    },
    db,
  );
  await create(
    'note',
    {
      projectId: P,
      blockId: ota.id,
      revisionId: null,
      kind: 'assumption',
      title: 'Load = 2 pF (sampling cap + routing)',
      body: 'CDAC total 1.6 pF + ~0.4 pF routing estimate. Must be re-checked after top-level floorplan.',
      assumption: 'validated',
      pinned: false,
    },
    db,
  );
  await create(
    'note',
    {
      projectId: P,
      blockId: ota.id,
      revisionId: null,
      kind: 'assumption',
      title: 'Poly Rz spread is ±20 % over process',
      body: 'From PDK model card, not yet confirmed with corner simulation of R4. Drives the Rz-spread review action.',
      assumption: 'open',
      pinned: false,
    },
    db,
  );
  await create(
    'note',
    {
      projectId: P,
      blockId: bias.id,
      revisionId: null,
      kind: 'note',
      title: 'Start-up strategy',
      body: 'β-multiplier has a zero-current state. Plan: diode-connected start-up leg that turns off once Vgs of M_ref exceeds ~0.6 V. Verify with supply-ramp transient at all corners, including slow ramps (1 ms).',
      assumption: 'open',
      pinned: false,
    },
    db,
  );

  // Issues
  const iPM = await create(
    'issue',
    {
      projectId: P,
      blockId: ota.id,
      revisionId: r3.id,
      title: 'Phase margin drops to 54° at SS 125°C',
      description: 'After cascoding the first-stage load, PM at the slow corner is below the 60° spec. TT looks fine (61°).',
      severity: 'major',
      status: 'resolved',
      resolution: 'R4: raised I_2nd to 85 µA and retuned Cc/Rz. SS 125°C PM now 61.5°.',
    },
    db,
  );
  await create(
    'issue',
    {
      projectId: P,
      blockId: ota.id,
      revisionId: r4.id,
      title: 'PM margin at SS is only 1.5° above spec',
      description: 'Accepted for now; layout parasitics on the Cc/Rz node will likely cost a few degrees.',
      severity: 'minor',
      status: 'investigating',
      resolution: '',
    },
    db,
  );

  // Failure library
  const fRhp = await create(
    'failure',
    {
      title: 'RHP zero erodes phase margin in a two-stage Miller OTA',
      category: 'Stability / compensation',
      tags: ['Miller', 'RHP zero', 'two-stage'],
      originProjectId: P,
      symptoms: 'Phase margin well below the hand-calculated value; closed-loop step response rings for several cycles.',
      conditions: 'Two-stage OTA, Miller Cc directly between stage-1 output and stage-2 output, large CL.',
      expected: 'PM ≈ 60° from the dominant/non-dominant pole estimate.',
      actual: 'PM = 48° at TT, worse at SS.',
      investigation: 'Bode phase drops faster than two poles explain. Swept Cc: PM barely improves. Extracted zero from the transfer function: RHP zero at gm6/Cc ≈ 3·GBW.',
      rootCause: 'Feed-forward path through Cc creates a right-half-plane zero at gm6/Cc that adds phase lag (not lead).',
      correctiveAction: 'Series nulling resistor Rz ≥ 1/gm6 to move the zero into the LHP; place it near p2.',
      verification: 'PM 63° at TT after Rz = 4 kΩ; verified across corners in R4.',
      lessons: 'Always include the Miller RHP zero in the first-cut phase-margin budget. Increasing Cc alone moves both GBW and the zero.',
      heuristic: 'Two-stage Miller: start with Rz ≈ 1/gm6 × (1 + CL/Cc) and check PM at the slow-hot corner first.',
    },
    db,
  );
  await create(
    'failure',
    {
      title: 'GBW looked fine because the testbench omitted the real load',
      category: 'Simulation setup',
      tags: ['testbench', 'load', 'GBW'],
      originProjectId: null,
      symptoms: 'GBW and PM in simulation comfortably exceeded spec; top-level simulation later showed slow, ringing settling.',
      conditions: 'Block-level AC testbench with an ideal 0.5 pF load instead of the sampling network.',
      expected: 'Block-level numbers predict top-level behaviour.',
      actual: 'Top-level PM 15° lower; settling 40 % slower.',
      investigation: 'Compared block testbench with top-level netlist: load capacitance 4× larger plus switch resistance.',
      rootCause: 'Testbench load did not represent the real load (CDAC + routing + switch Ron).',
      correctiveAction: 'Testbench load now derived from the load assumption note and updated whenever that assumption changes.',
      verification: 'Block vs top-level PM agree within 2°.',
      lessons: 'A spec is only as good as the conditions it was simulated under. Record the load as an explicit assumption.',
      heuristic: 'Before trusting any AC result, check that CL, RL and source impedance match the real environment.',
    },
    db,
  );
  const fStart = await create(
    'failure',
    {
      title: 'Self-biased reference stuck in the zero-current state',
      category: 'Start-up',
      tags: ['bandgap', 'β-multiplier', 'start-up'],
      originProjectId: null,
      symptoms: 'Reference output stays near 0 V on some power-up transients; DC operating point looks correct.',
      conditions: 'Slow supply ramp (≥ 1 ms), SS corner, cold.',
      expected: 'Reference settles to nominal within 20 µs of supply reaching 90 %.',
      actual: 'Output remains at 0 V indefinitely in ~1 of 5 ramp profiles.',
      investigation: 'DC sweep from 0 shows two stable solutions. Start-up device turned off before the core current exceeded the degenerate point under slow ramps.',
      rootCause: 'Start-up leg disabled by a node that rises with VDD, not with the core current.',
      correctiveAction: 'Drive the start-up disable from the core current mirror output; add hysteresis.',
      verification: 'Supply-ramp sweep 1 µs–10 ms × all corners: always starts.',
      lessons: 'DC operating point never proves start-up. Transient supply ramps at all corners do.',
      heuristic: 'Any self-biased loop has a zero state: always simulate slow ramps and a ramp with a glitch.',
    },
    db,
  );
  await link({ type: 'issue', id: iPM.id }, { type: 'failure', id: fRhp.id }, 'relates-to', 'Same mechanism, different trigger (cascode added a node).', db);
  await link({ type: 'failure', id: fStart.id }, { type: 'block', id: bias.id }, 'applies-to', 'Check before freezing the bias block.', db);

  // Decisions
  const dComp = await create(
    'decision',
    {
      projectId: P,
      blockId: ota.id,
      title: 'Compensation: Miller + nulling resistor',
      context: 'Two-stage OTA needs PM ≥ 60° at all corners with a 2 pF load and < 500 µW.',
      options: [
        { name: 'Miller + Rz', pros: 'Simple, well understood, one extra resistor.', cons: 'Rz tracks poly spread, not gm6 → zero position varies over corners.' },
        { name: 'Ahuja (cascode) compensation', pros: 'Removes the RHP zero; better PSRR.', cons: 'Extra branch current and headroom; more complex to verify.' },
        { name: 'Bigger Cc only', pros: 'Trivial.', cons: 'Kills GBW and slew rate; RHP zero still present.' },
      ],
      chosen: 'Miller + Rz',
      rationale: 'Meets PM with margin at TT and passes SS after retuning; lowest power and verification effort for a first tape-out.',
      consequences: 'Must check PM sensitivity to ±20 % Rz spread; if it fails, revisit Ahuja.',
      status: 'accepted',
      supersededById: null,
      date: '2026-10-08',
    },
    db,
  );
  await link({ type: 'decision', id: dComp.id }, { type: 'revision', id: r2.id }, 'motivated', '', db);
  await link({ type: 'decision', id: dComp.id }, { type: 'failure', id: fRhp.id }, 'references', '', db);
  const dLoad = await create(
    'decision',
    {
      projectId: P,
      blockId: ota.id,
      title: 'Recover gain with a cascoded load, not a third stage',
      context: 'R2 is 1.8 dB short of the 70 dB gain spec.',
      options: [
        { name: 'Cascode stage-1 load', pros: 'No extra pole stage; ~+10 dB.', cons: 'Costs swing at stage-1 output; adds a node.' },
        { name: 'Longer channel load', pros: 'Simplest.', cons: 'Only ~+3 dB; slower mirror pole.' },
        { name: 'Third gain stage', pros: 'Plenty of gain.', cons: 'Nested compensation; stability risk.' },
      ],
      chosen: 'Cascode stage-1 load',
      rationale: 'Stage-1 output swing is small in this topology, so headroom cost is acceptable.',
      consequences: 'Watch PM: the cascode adds a non-dominant pole (it did — see R3 issue).',
      status: 'accepted',
      supersededById: null,
      date: '2026-10-15',
    },
    db,
  );
  await link({ type: 'decision', id: dLoad.id }, { type: 'revision', id: r3.id }, 'motivated', '', db);

  // Review
  const rv = await create(
    'review',
    {
      projectId: P,
      title: 'Pre-layout review — Main OTA R4',
      date: '2026-11-12',
      revisionIds: [r4.id],
      participants: 'Self-review + supervisor',
      scope: 'Schematic-level performance across corners, compensation robustness, readiness for layout.',
      status: 'closed',
      outcome: 'Approved for layout with two open actions.',
    },
    db,
  );
  const fd = (kind: 'finding' | 'concern' | 'question' | 'action', severity: 'critical' | 'major' | 'minor' | 'info', text: string, status: 'open' | 'resolved' | 'accepted-risk', response = '', owner = 'me', due = '') =>
    create('finding', { reviewId: rv.id, projectId: P, kind, severity, text, status, response, owner, due }, db);
  const fRz = await fd('action', 'major', 'Re-run PM across corners with Rz at ±20 % spread before layout freeze.', 'open', '', 'me', '2026-11-29');
  await fd('concern', 'minor', 'Cc/Rz node routing parasitics may cost 2–4° PM after extraction.', 'accepted-risk', 'Tracked as issue; layout will keep Cc next to M6.');
  await fd('question', 'info', 'Is the tail-current-source noise contribution documented?', 'resolved', 'Yes — 9 % of total input noise at 1 MHz; added to the noise note.');
  await fd('finding', 'info', 'All must-specs pass at TT, SS 125°C and FF −40°C.', 'resolved');
  await link({ type: 'finding', id: fRz.id }, { type: 'decision', id: dComp.id }, 'references', '', db);

  // A second, completed project for the portfolio
  const p2 = await createProject(
    {
      name: 'Bandgap reference (coursework)',
      code: 'BGR0',
      summary: 'Brokaw-style bandgap for the analog IC course. Learning project; kept for its lessons.',
      technology: 'Generic 180 nm · 1.8 V',
      phase: 'characterization',
      status: 'completed',
      tags: ['bandgap', 'coursework'],
    },
    db,
  );
  const bg = await create(
    'block',
    { projectId: p2.id, name: 'Bandgap core', kind: 'Bandgap / reference', description: 'Brokaw cell, 8:1 BJT ratio.', status: 'frozen' },
    db,
  );
  await create(
    'spec',
    { projectId: p2.id, blockId: null, metricKey: 'tempco', kind: 'max', min: null, max: 30, condition: '', priority: 'must', note: '−40…125 °C' },
    db,
  );
  await create(
    'spec',
    { projectId: p2.id, blockId: null, metricKey: 'vout', kind: 'range', min: 1.15, max: 1.25, condition: '', priority: 'must', note: '' },
    db,
  );
  const b1 = await createRevision({ projectId: p2.id, blockId: bg.id, title: 'Initial Brokaw cell', status: 'superseded', change: '', rationale: 'Textbook sizing.' }, db);
  await results(db, p2.id, b1.id, [
    ['tempco', 48, '−40…125°C'],
    ['vout', 1.21],
  ]);
  const b2 = await createRevision(
    { projectId: p2.id, blockId: bg.id, parentId: b1.id, title: 'Trimmed R2/R1 ratio', status: 'accepted', change: 'R2/R1 5.1 → 5.6', rationale: 'Curvature minimum was at 70 °C; move it to the centre of the range.' },
    db,
  );
  await results(db, p2.id, b2.id, [
    ['tempco', 22, '−40…125°C'],
    ['vout', 1.224],
  ]);
  await link({ type: 'failure', id: fStart.id }, { type: 'project', id: p2.id }, 'applies-to', 'Observed during the course lab.', db);
  await create('milestone', { projectId: p2.id, title: 'Lab report submitted', done: true, doneAt: Date.now(), due: '2026-05-10' }, db);

  return P;
}
