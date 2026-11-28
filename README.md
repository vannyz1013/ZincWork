# ZincWork

A private, local-first workspace for **analog IC design reasoning**: specs, revisions, recorded results, trade-offs, failures, decisions and reviews, all linked together.

It is not an EDA tool. There is no schematic capture and no simulation. ZincWork records *why* a design is the way it is and *what the data said* — and since M2 it reads that data straight from simulator output.

## Run

ZincWork keeps its data in the browser's IndexedDB, which is **per origin** (scheme + host + port). Each environment below is a different origin, so each has its own, completely separate database. Changing the port or using `127.0.0.1` instead of `localhost` gives you a different, empty database — nothing is lost, it is just elsewhere.

| Environment | Command | Open | What its data is |
|---|---|---|---|
| **Real data** | `npm run app` | http://localhost:5199 | Your engineering data. Production build with the offline service worker; installable as an app. |
| Development | `npm run dev` | http://localhost:5180 | Disposable. Code you are editing runs here, so never keep real data here. |
| Sandbox | `npm run sandbox` | http://localhost:5197 | Disposable test data (load the sample project from the Portfolio). |
| Old origin (before M3.1) | `npm run legacy` | http://localhost:5188 | Where data lived when ZincWork ran on the dev server. Use it only to export that data (below). |

Every non-real environment says so in the sidebar and in the tab title (e.g. `[Development]`).

```bash
npm install
npm run check      # typecheck + lint + tests + production build — run before `npm run app` after any code change
npm run app        # build, then serve the real-data origin on http://localhost:5199
npm run dev        # development server on http://localhost:5180 (disposable data)
```

Run `npm run app` only from a commit whose `npm run check` passes: the real-data origin runs whatever was built, including database upgrades. Make a backup before upgrading.

### Backups

**Settings → Download backup** writes one JSON file with everything, attachments included. **Restore** replaces all data of the origin you are on, after validating the file. Backups never leave your machine unless you move the file yourself. The sidebar shows how old the last backup is (amber after 7 days, red after 30), and ZincWork asks the browser once for persistent storage when the first project exists; Settings shows the result and can ask again.

### Moving data between origins (e.g. from the old 5188 origin to 5199)

Nothing moves automatically. To move data, do it yourself:

1. `npm run legacy`, open http://localhost:5188, and go to Settings → **Download backup**. (Opening it with current code upgrades that database's schema in place; the upgrade only adds tables and changes no records.)
2. Stop it. `npm run app`, open http://localhost:5199, Settings → **Restore from file…**, choose the file. Restore replaces whatever the 5199 origin holds.
3. Check Settings → Maintenance → integrity, then keep the backup file.

## Modules

| Module | Where | What it does |
|---|---|---|
| Design Workspace | Project → Design / block / revision | Blocks, revision lineage (a tree, with branches), design parameters, recorded results per corner, change and rationale, calculation sheets, assumptions, notes, attachments |
| Corner intelligence | A revision page | **Corner × metric matrix** (corners grouped by process, ordered by temperature / supply, coloured by spec, worst corner and spread per metric; a cell opens its records) and a **corner-aware comparison** with the parent revision (only shared corners are compared; "improved at nominal but regressed at SS 125°C" is called out) |
| Predictions | A calculation sheet → *predict* on a line; results on the revision page | A hand-calculated value recorded, on confirmation, as a prediction of a metric; checked against the simulation at the nominal or a chosen corner (error, close / rough / off, optimistic / pessimistic) with a note on what it taught. Sheets read the revision's design parameters as `@name` |
| Simulation import | Project → Import simulation, or a revision's *Import simulation* | ngspice / LTspice logs and `.meas` output, CSV sweeps (three layouts), pasted text → corners, metric mapping, units, preview & validation → one atomic, removable **run** per import |
| Specifications | Project → Specifications | min / max / range targets, scoped to a block or a corner (matched field by field: process, temperature, supply); must / should / goal |
| Trade-off Studio | `/tradeoffs` | Revision × metric table with Δ vs a baseline, colour by spec, n-objective Pareto ranking, 2-D trade-off plane with spec bounds, nominal or worst-corner basis |
| Failure Library | `/failures` | Cross-project cases: symptoms → conditions → expected / actual → investigation → root cause → fix → verification → lessons → rule of thumb |
| Design Review | Project → Reviews | Reviews scoped to revisions; findings, concerns, questions and actions with status, owner and due date; "Raise issue" |
| Portfolio | `/` | Lifecycle phase, milestone progress, spec health, open issues, upcoming milestones, recent activity |

Shared across modules: generic **links** (any entity ↔ any entity, across projects), **attachments**, global **search** (Ctrl K — also finds recorded results by metric, corner or simulator name, simulation runs by name, file or testbench, and specs), and an automatic **history** per project.

**Nominal corner.** Each project sets which corner "nominal" means (Overview → *Nominal corner*). Nominal deltas, Trade-off Studio's nominal basis and trend charts use it. If it is not set, a corner is used only when exactly one TT corner is recorded; with several TT corners nothing is guessed and nominal values stay empty until you choose.

## Engineering logic (`src/domain`, framework-free and fully tested)

- `units.ts`: SI parse and format (`20M`, `450u`, `2.2p`, `25 MHz`). Decimal-exact scaling goes through the exponent string, not float multiplication.
- `compliance.ts`: each spec is checked against **every recorded corner**, and the worst margin governs. A margin under 5 % counts as *marginal*.
- `corners.ts`: condition semantics. `conditionMatches` (a spec's partial condition vs a result's corner, field by field — `3V` never selects 3.3 V, `27°C` never 127 °C), `sameCorner`, `resolveNominal`, corner ordering.
- `matrix.ts` / `compare.ts`: the corner × metric matrix and the corner-aware revision comparison (patterns and one-line summaries).
- `params.ts` / `prediction.ts`: revision parameters as sheet inputs (`@Cc`, SI; anything that is not one quantity is refused), prediction unit conversion (a unitless line is SI) and the prediction-vs-simulation check. `runContext.ts`: testbench context of runs and when two runs are not comparable.
- `conventions.ts`: conventions the judgments rely on. **PSRR and CMRR are positive rejection in dB, higher is better** (record 80 dB, not −80 dB): spec margins, worst corner, Pareto rank, revision verdicts and prediction labels all assume it. Negative values are flagged in the import preview, on manual entry, on specs and in the predict dialog — never rewritten; *use magnitude* in a mapping preset converts gain-style output explicitly.
- `pareto.ts`: non-dominated sorting over any number of objectives, respecting each metric's better direction.
- `expr.ts`: calculation-sheet evaluator. SPICE suffixes, `a || b` parallel, `db()`, constants `kB q eps0`, `@name` revision parameters. A hand-written parser, never `eval`.
- `diff.ts`: parameter diffs and metric deltas between revisions; lineage and cycle guard.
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
- **Schema v2** adds `simRuns`, `mappingPresets` and a `runId` index on results. No data migration is needed (fields are optional).
- **Schema v3** (M3) adds `predictions`. `Project.nominalCondition` and `SimRun.context` are optional fields; existing data needs no migration. Backups are version 3; version-1 and -2 backups restore unchanged. A prediction is a snapshot: deleting its sheet keeps it (source shown as deleted); deleting its revision or project deletes it.
- Pages other than the portfolio and project overview are separate chunks, prefetched when the app is idle so the service worker caches them for offline use.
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

## Next milestone (M4) — candidates

To be decided from use of M3, not assumed:

1. Failure-case suggestions: tag failure cases with metrics / block kinds; a revision whose spec fails or is marginal surfaces matching cases.
2. Monte Carlo import: per-run sample sets → mean / σ / yield against specs.
3. Prediction history across revisions: how a hand model's error trends as the design evolves.
4. Optional folder sync of the backup file (File System Access API).
