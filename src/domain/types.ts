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
  action: 'created' | 'updated' | 'deleted' | 'status' | 'linked';
  summary: string;
  at: number;
}
