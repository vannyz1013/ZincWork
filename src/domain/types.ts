/**
 * ZincWork domain model.
 *
 * The primary hierarchy is carried by foreign keys:
 *   Project ─┬─ Block ── Revision ── Result
 *            ├─ Spec (optionally scoped to a Block)
 *            ├─ Issue, Decision, Note, Milestone
 *            └─ Review ── Finding
 *
 * Cross-module relationships that are many-to-many or that cross project
 * boundaries (a Failure Case reused in another project, a Finding that raised
 * an Issue, a Decision that motivated a Revision) are carried by `Link`.
 */

export type ID = string;

export type EntityType =
  | 'project'
  | 'block'
  | 'revision'
  | 'spec'
  | 'issue'
  | 'failure'
  | 'decision'
  | 'review'
  | 'finding'
  | 'note'
  | 'milestone';

export interface Timestamps {
  createdAt: number;
  updatedAt: number;
}

// ── Project ──────────────────────────────────────────────────────────────

export const PROJECT_PHASES = [
  'concept',
  'specification',
  'architecture',
  'design',
  'verification',
  'layout',
  'signoff',
  'characterization',
] as const;
export type ProjectPhase = (typeof PROJECT_PHASES)[number];

export type ProjectStatus = 'active' | 'on-hold' | 'completed' | 'archived';

export interface Project extends Timestamps {
  id: ID;
  name: string;
  /** Short code used in references, e.g. "OTA2". */
  code: string;
  summary: string;
  /** Process / technology, e.g. "GF180MCU 3.3 V". */
  technology: string;
  phase: ProjectPhase;
  status: ProjectStatus;
  tags: string[];
  /**
   * The corner that counts as "nominal" for this project (e.g. "TT 27°C 3.3V").
   * Absent / '' = not set: see `resolveNominal` for what happens then. Added in M3.
   */
  nominalCondition?: string;
}

export interface Milestone extends Timestamps {
  id: ID;
  projectId: ID;
  title: string;
  /** ISO date (yyyy-mm-dd) or '' */
  due: string;
  done: boolean;
  doneAt: number | null;
}

// ── Design workspace ─────────────────────────────────────────────────────

export const BLOCK_KINDS = [
  'OTA / op-amp',
  'Comparator',
  'Bandgap / reference',
  'LDO / regulator',
  'Bias generator',
  'Current mirror',
  'Oscillator / VCO',
  'Filter',
  'ADC / DAC sub-block',
  'Switch / sampler',
  'Top level',
  'Other',
] as const;

export type BlockStatus = 'exploring' | 'in-design' | 'frozen' | 'abandoned';

export interface Block extends Timestamps {
  id: ID;
  projectId: ID;
  name: string;
  kind: string;
  description: string;
  status: BlockStatus;
}

export type RevisionStatus = 'draft' | 'simulated' | 'reviewed' | 'accepted' | 'rejected' | 'superseded';

export interface DesignParam {
  name: string;
  /** Kept as text so the engineer can write "2u/0.5u", "4 fingers", "100uA". */
  value: string;
}

export interface Revision extends Timestamps {
  id: ID;
  projectId: ID;
  blockId: ID;
  /** Short label, e.g. "R3". Auto-assigned, editable. */
  label: string;
  title: string;
  parentId: ID | null;
  status: RevisionStatus;
  /** What changed versus the parent revision. */
  change: string;
  /** Why the change was made — the hypothesis being tested. */
  rationale: string;
  params: DesignParam[];
}

export type ResultSource = 'simulation' | 'hand-calc' | 'measurement';

export interface Result extends Timestamps {
  id: ID;
  projectId: ID;
  revisionId: ID;
  metricKey: string;
  /** Stored in the metric's base unit (e.g. Hz, W). */
  value: number;
  /** Corner / condition, e.g. "TT 27°C 3.3V". '' means nominal. */
  condition: string;
  source: ResultSource;
  note: string;
  /** Simulation run this result was imported with (absent for manual entry). */
  runId?: ID | null;
  /** Traceability back to the simulator output: measurement name, location, original text. */
  origin?: ResultOrigin;
}

export interface ResultOrigin {
  /** Measurement name as the simulator wrote it, e.g. "ugf_ss". */
  name: string;
  /** Where it came from, e.g. "ota_tt.log:42" or "sweep.csv:5 [gbw (MHz)]". */
  ref: string;
  /** Value text exactly as written, with its unit if any. */
  raw: string;
  /** Source unit used for conversion ('' = none stated). */
  unit: string;
}

export type MetricDirection = 'max' | 'min' | 'none';

export interface MetricDef {
  key: string;
  name: string;
  /** Base unit symbol, e.g. "Hz", "W", "dB", "°". */
  unit: string;
  /** If true, values are shown/entered with SI prefixes (k, M, µ, n …). */
  si: boolean;
  /** Which direction is better. */
  direction: MetricDirection;
  description: string;
  builtin: boolean;
  order: number;
}

export type SpecKind = 'min' | 'max' | 'range';
export type SpecPriority = 'must' | 'should' | 'goal';

export interface Spec extends Timestamps {
  id: ID;
  projectId: ID;
  /** null = applies to the project's top-level / any block. */
  blockId: ID | null;
  metricKey: string;
  kind: SpecKind;
  /** Lower bound (min / range). Base units. */
  min: number | null;
  /** Upper bound (max / range). Base units. */
  max: number | null;
  /** If set, only results whose condition contains this text are checked. */
  condition: string;
  priority: SpecPriority;
  note: string;
}

export type NoteKind = 'note' | 'calculation' | 'assumption';
export type AssumptionState = 'open' | 'validated' | 'invalidated';

export interface Note extends Timestamps {
  id: ID;
  projectId: ID;
  blockId: ID | null;
  revisionId: ID | null;
  kind: NoteKind;
  title: string;
  /** For calculations: one assignment per line, evaluated by domain/expr. */
  body: string;
  assumption: AssumptionState;
  pinned: boolean;
}

// ── Issues, failures, decisions ──────────────────────────────────────────

export type Severity = 'critical' | 'major' | 'minor' | 'info';
export type IssueStatus = 'open' | 'investigating' | 'resolved' | 'wont-fix';

export interface Issue extends Timestamps {
  id: ID;
  projectId: ID;
  blockId: ID | null;
  revisionId: ID | null;
  title: string;
  description: string;
  severity: Severity;
  status: IssueStatus;
  resolution: string;
}

export const FAILURE_CATEGORIES = [
  'Stability / compensation',
  'Bias / operating point',
  'Headroom / swing',
  'Noise',
  'Offset / matching',
  'Bandwidth / speed',
  'Power',
  'PSRR / CMRR',
  'Start-up',
  'Process / corner sensitivity',
  'Temperature',
  'Layout / parasitics',
  'Simulation setup',
  'Measurement setup',
  'Other',
] as const;

export interface FailureCase extends Timestamps {
  id: ID;
  title: string;
  category: string;
  tags: string[];
  /** Project where it was first observed (may be null for imported knowledge). */
  originProjectId: ID | null;
  symptoms: string;
  conditions: string;
  expected: string;
  actual: string;
  investigation: string;
  rootCause: string;
  correctiveAction: string;
  verification: string;
  lessons: string;
  /** Short, reusable rule of thumb distilled from the case. */
  heuristic: string;
}

export type DecisionStatus = 'proposed' | 'accepted' | 'superseded' | 'rejected';

export interface DecisionOption {
  name: string;
  pros: string;
  cons: string;
}

export interface Decision extends Timestamps {
  id: ID;
  projectId: ID;
  blockId: ID | null;
  title: string;
  context: string;
  options: DecisionOption[];
  /** Name of the chosen option. */
  chosen: string;
  rationale: string;
  consequences: string;
  status: DecisionStatus;
  supersededById: ID | null;
  /** ISO date */
  date: string;
}

// ── Reviews ──────────────────────────────────────────────────────────────

export type ReviewStatus = 'planned' | 'in-progress' | 'closed';

export interface Review extends Timestamps {
  id: ID;
  projectId: ID;
  title: string;
  date: string;
  /** Revisions under review. */
  revisionIds: ID[];
  participants: string;
  scope: string;
  status: ReviewStatus;
  outcome: string;
}

export type FindingKind = 'finding' | 'concern' | 'question' | 'action';
export type FindingStatus = 'open' | 'resolved' | 'accepted-risk';

export interface Finding extends Timestamps {
  id: ID;
  reviewId: ID;
  projectId: ID;
  kind: FindingKind;
  severity: Severity;
  text: string;
  response: string;
  status: FindingStatus;
  owner: string;
  due: string;
}

// ── Links, attachments, history ──────────────────────────────────────────

export type LinkRelation =
  | 'relates-to'
  | 'caused-by'
  | 'resolved-by'
  | 'motivated'
  | 'raised'
  | 'applies-to'
  | 'references';

export interface EntityRef {
  type: EntityType;
  id: ID;
}

export interface Link {
  id: ID;
  fromType: EntityType;
  fromId: ID;
  toType: EntityType;
  toId: ID;
  relation: LinkRelation;
  note: string;
  createdAt: number;
}

export interface Attachment {
  id: ID;
  ownerType: EntityType;
  ownerId: ID;
  projectId: ID | null;
  name: string;
  mime: string;
  size: number;
  blob: Blob;
  createdAt: number;
}

export interface Activity {
  id: ID;
  projectId: ID | null;
  entityType: EntityType;
  entityId: ID;
  /** 'import' = a simulation run was imported into, or removed from, a revision. */
  action: 'created' | 'updated' | 'deleted' | 'status' | 'linked' | 'import';
  summary: string;
  at: number;
}

// ── Simulation import ────────────────────────────────────────────────────

export type SimulatorKind = 'ngspice' | 'ltspice' | 'spectre' | 'xyce' | 'hspice' | 'other';

/** One operating condition of a run, as read and as recorded. */
export interface RunCorner {
  /** Text stored in Result.condition. */
  condition: string;
  /** How the source named it. */
  sourceLabel: string;
  process: string | null;
  tempC: number | null;
  supplyV: number | null;
  custom: Record<string, string>;
  /** Run / point identifier from the source, if any. */
  runId: string | null;
  results: number;
}

export interface SimRunSource {
  name: string;
  size: number;
  /** Original text, kept for traceability (re-checking what was imported). */
  text: string;
}

/**
 * A simulation run: one import operation. Owns the results it created; removing
 * the run removes them and restores anything it replaced.
 */
export interface SimRun extends Timestamps {
  id: ID;
  projectId: ID;
  blockId: ID;
  revisionId: ID;
  name: string;
  simulator: SimulatorKind;
  format: string;
  /** When the simulation ran, if the output says (ms epoch), else null. */
  runAt: number | null;
  sources: SimRunSource[];
  /** Content hash of the sources, for duplicate-import detection. */
  fingerprint: string;
  corners: RunCorner[];
  presetId: ID | null;
  /** Results this import replaced (restored if the run is removed). */
  replaced: Result[];
  stats: { imported: number; skipped: number; replaced: number };
  note: string;
  /** What the run was simulated under, when it matters for comparing results. Added in M3; all optional. */
  context?: SimRunContext;
}

/**
 * Testbench context of a simulation run: the things that make two runs comparable
 * or not (a 2 pF load vs a 0.5 pF one, schematic vs post-layout, model library).
 */
export interface SimRunContext {
  /** Testbench name / type, e.g. "ac_openloop", "tran_settling". */
  testbench?: string;
  /** Load conditions, e.g. "CL=2p", "RL=10k". */
  load?: string;
  /** Model / library context, e.g. "sky130 tt lib", "post-layout RC". */
  models?: string;
  /** Anything else that matters. */
  other?: string;
}

export interface MappingPresetRule {
  source: string;
  metricKey: string | null;
  unit?: string;
  take?: 'value' | 'at' | 'phase';
  /** Use the magnitude (SPICE reports supply current / power as negative). */
  abs?: boolean;
}

/** Saved measurement-name → metric mapping for one simulator / testbench convention. */
export interface MappingPreset extends Timestamps {
  id: ID;
  name: string;
  simulator: SimulatorKind | '';
  rules: MappingPresetRule[];
  /** Default unit per source when names carry none, etc. Free text for the user. */
  note: string;
}

// ── Predictions (M3) ─────────────────────────────────────────────────────

/**
 * A hand-calculated value recorded, on purpose, as a prediction of a metric for
 * one revision — so the simulation that follows can be checked against it. It is
 * a snapshot: later edits to the sheet never rewrite it.
 */
export interface Prediction extends Timestamps {
  id: ID;
  projectId: ID;
  blockId: ID;
  revisionId: ID;
  /** Calculation sheet it came from (null once that sheet is deleted). */
  noteId: ID | null;
  /** Sheet variable that holds the prediction, e.g. "gbw". */
  line: string;
  /** Its expression when recorded, e.g. "gm1/(2*pi*@Cc)". */
  expr: string;
  /** Unit written on the sheet line ('' = none; read as SI). */
  sheetUnit: string;
  /** Value as the sheet computed it (in sheetUnit). */
  sheetValue: number;
  metricKey: string;
  /** Predicted value in the metric's unit. */
  value: number;
  /** Corner to compare at; '' = the project's nominal corner. */
  condition: string;
  /** Revision parameters the value depended on, with their values at the time. */
  params: DesignParam[];
  /** What the comparison taught: why the hand model was off, what was neglected. */
  explanation: string;
}
