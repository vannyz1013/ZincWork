# ZincWork

A private, local-first workspace for **analog IC design reasoning**: specs, revisions, recorded results, trade-offs, failures, decisions and reviews, all linked together.

It is not an EDA tool. There is no schematic capture and no simulation. ZincWork records *why* a design is the way it is and *what the data said* — and since M2 it reads that data straight from simulator output.

## Run

```bash
npm install
npm run dev        # http://localhost:5188
npm run check      # typecheck + lint + tests + production build
npm run build && npm run preview   # production build (with offline service worker) on :5189
```

All data lives in the browser's IndexedDB on this device. **Settings → Download backup** writes one JSON file that holds everything, attachments included. Restore replaces all data, after validation.

## Modules

| Module | Where | What it does |
|---|---|---|
| Design Workspace | Project → Design / block / revision | Blocks, revision lineage (a tree, with branches), design parameters, recorded results per corner, change and rationale, calculation sheets, assumptions, notes, attachments |
| Simulation import | Project → Import simulation, or a revision's *Import simulation* | ngspice / LTspice logs and `.meas` output, CSV sweeps (three layouts), pasted text → corners, metric mapping, units, preview & validation → one atomic, removable **run** per import |
| Specifications | Project → Specifications | min / max / range targets, scoped to a block or a corner; must / should / goal |
| Trade-off Studio | `/tradeoffs` | Revision × metric table with Δ vs a baseline, colour by spec, n-objective Pareto ranking, 2-D trade-off plane with spec bounds, nominal or worst-corner basis |
| Failure Library | `/failures` | Cross-project cases: symptoms → conditions → expected / actual → investigation → root cause → fix → verification → lessons → rule of thumb |
| Design Review | Project → Reviews | Reviews scoped to revisions; findings, concerns, questions and actions with status, owner and due date; "Raise issue" |
| Portfolio | `/` | Lifecycle phase, milestone progress, spec health, open issues, upcoming milestones, recent activity |

Shared across modules: generic **links** (any entity ↔ any entity, across projects), **attachments**, global **search** (Ctrl K), and an automatic **history** per project.

## Engineering logic (`src/domain`, framework-free and fully tested)

- `units.ts`: SI parse and format (`20M`, `450u`, `2.2p`, `25 MHz`). Decimal-exact scaling goes through the exponent string, not float multiplication.
- `compliance.ts`: each spec is checked against **every recorded corner**, and the worst margin governs. A margin under 5 % counts as *marginal*.
- `pareto.ts`: non-dominated sorting over any number of objectives, respecting each metric's better direction.
- `expr.ts`: calculation-sheet evaluator. SPICE suffixes, `a || b` parallel, `db()`, constants `kB q eps0`. A hand-written parser, never `eval`.
- `diff.ts`: parameter diffs and metric deltas between revisions; lineage and cycle guard.
- `paste.ts`: the M1 one-line paste parser (kept for compatibility; the import page supersedes it).
- `sim/`: simulator import, in four layers, each pure and tested:
  - `quantity.ts`: units with dimensions (`MHz`, `uW`, `nV/rtHz`, `V/ns`, `rad`, `V/V`→dB). Converts only within a dimension; never mA → W.
  - `conditions.ts`: corner labels in any common spelling (`ss_125c_3v0`, `FF -40 3.6`, `temp=-40 vdd=3`, `1p8v`) → one canonical condition (`SS 125°C 3V`), reusing a spelling the project already has. Positional guesses are flagged, unknown tokens kept.
  - `mapping.ts`: measurement name → metric. Preset rule › metric key/name › alias table › decorated name (`gbw_MHz`, `sr_rise`, `meas_pm`). Ambiguous names (`gm`) are never guessed.
  - `parsers.ts` + `plan.ts`: raw records → an import plan (rows in states ok / warn / error / ignored / dropped, duplicates, conflicts with existing results). The preview renders the plan; the commit writes exactly `plan.commit`.
  - `examples/`: representative ngspice, LTspice and CSV outputs used by the tests and by *Load an example*.

## Architecture

```
src/domain   pure types + engineering logic (no React, no DB)
src/db       Dexie schema, repository (the only writer), backup, sample data
src/ui       design system primitives, live-data hooks, charts, shell
src/pages    route components (project pages share one live "project graph")
```

- **Repository rules** (`db/repo.ts`): deletes cascade to owned children and *detach* non-owned references. Deleting a revision re-parents its children and keeps its issues. Deleting a project keeps its failure cases. `checkIntegrity()` reports any dangling reference. The tests assert it stays empty.
- **Data model**: the primary hierarchy uses foreign keys (Project → Block → Revision → Result). Many-to-many and cross-project relations use `Link`.
- **Results** are stored in each metric's base unit. Custom metrics are added in Settings.
- **Simulation runs** (`db/simruns.ts`): an import is one IndexedDB transaction, validated row by row inside it, so any bad row rolls back everything. Each imported result carries `runId` and `origin` (name, file:line, raw text, unit). Results an import *replaces* are snapshotted on the run; removing the run deletes its results and restores them. Same-content imports are detected by fingerprint. Mapping presets are global and reusable.
- **Schema v2** adds `simRuns`, `mappingPresets` and a `runId` index on results. No data migration is needed (fields are optional). Backups are version 2; version-1 backups restore unchanged.
- Hash routing plus a hand-written service worker: deep links and offline use work from any static host or as an installed PWA.

## Simulation import: formats and conventions

| Format | Example | Corners from |
|---|---|---|
| SPICE log / `.meas` | ngspice batch log, `name = value at= x`; LTspice `name: expr=value at x` | section markers (`*** corner: ss_125c ***`, `=== TT 27C ===`), ngspice `Doing analysis at TEMP` when temperatures differ, a condition column in pasted `name, value, condition` lines, file names when several files are imported |
| LTspice stepped log | `.step temp=-40 vdd=3` + `Measurement: gbw` tables, complex `(78dB,-0.2°)` values | `.step` parameters |
| CSV · row per corner | `corner,temp,vdd,gbw (MHz),pm (deg)…` | corner / process / temp / vdd columns (column roles are editable) |
| CSV · row per measurement | `run,corner,metric,value,unit` | the other columns |
| CSV · column per corner | `Output,Unit,tt_27c_3v3,ss_125c_3v0…` | column headers |

- Numbers without a unit are read as SI base units (what SPICE prints: V/s, Hz, W) when a simulator is detected, otherwise in the metric's unit. Either way a non-trivial reading is flagged in the preview, and the choice is a toggle.
- `M` is mega (as everywhere in ZincWork), `meg` is mega, `m` is milli.
- Not supported: binary `.raw` waveforms, Monte Carlo statistics, PSF/Spectre binary results. Export measurements to text or CSV first.

## Next milestone (M3)

1. Corner/PVT matrix view per revision (corners × metrics with spec colouring), built on run corners.
2. Monte Carlo import: per-run sample sets → mean / σ / yield against specs.
3. Markdown + LaTeX rendering for notes and failure cases.
4. Review templates (pre-layout / post-layout checklists generated from specs and linked failure cases).
5. Optional folder sync of the backup file (File System Access API).
