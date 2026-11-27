# ZincWork

A private, local-first workspace for **analog IC design reasoning**: specs, revisions, recorded results, trade-offs, failures, decisions and reviews, all linked together.

It is not an EDA tool. There is no schematic capture and no simulation. ZincWork records *why* a design is the way it is and *what the data said*.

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
- `paste.ts`: imports results pasted from `.meas` output, CSV or spreadsheet columns.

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
- Hash routing plus a hand-written service worker: deep links and offline use work from any static host or as an installed PWA.

## Next milestone (M2)

1. Import simulator outputs directly: ngspice/LTspice `.raw` and `.meas` logs, and CSV corner sweeps, mapped to metrics with saved mappings.
2. Corner/PVT matrix view per revision (corners × metrics, Monte Carlo σ).
3. Markdown + LaTeX rendering for notes and failure cases.
4. Review templates (pre-layout / post-layout checklists generated from specs and linked failure cases).
5. Optional folder sync of the backup file (File System Access API) for automatic off-browser copies.
