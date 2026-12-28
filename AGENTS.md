# BloodBench

Browser benchmark with compute, RAM, crypto, JSON and WebGL tests. The heavy kernels are written in Blood and compiled to a freestanding `wasm32` module with zero host imports. A static report card, local run history and version comparison are part of the app.

## Layout

- `src/bench.blood`, `package.blood`: Blood wasm kernels and manifest.
- `web/js/protocol.js`: tests, areas, reference values, weights, scoring and device detection. Single source of truth for scoring.
- `web/js/wasm.js`: engine loading, deterministic fixtures, calibration and wasm test runners.
- `web/js/webgl.js`: WebGL renderer, live reactor canvas and plasma/Voronoi shader benchmarks.
- `web/js/report.js`: report modal markup and Canvas2D PNG report card.
- `web/js/storage.js`: localStorage history and JSON export/import.
- `web/js/app.js`: boot, run orchestration, history, compare, versions and modal.
- `web/index.html`, `web/css/style.css`: UI and responsive theme.
- `scripts/build.mjs`: builds the current tree and every `v*` tag snapshot into `dist/`.
- `scripts/bundle.mjs`: wraps web ES modules plus embedded wasm, version metadata and manifest into a classic `dist/bundle.js` for offline `file://` and HTTP use.
- `scripts/serve.mjs`: optional dependency-free static server.
- `tests/smoke.mjs`: Node tests for wasm exports, kernels, fixtures, scoring, storage, report markup and bundle integrity.
- `.github/workflows/pages.yml`: CI build and GitHub Pages deploy.

## Invariants

- No runtime dependencies; keep JS, CSS and scripts vanilla.
- `dist/` is generated and gitignored. Never edit it by hand.
- Root build is always labeled `current`, with git info in `gitRef`. Git tags are optional frozen snapshots, extracted with `git archive` and built from their own source. Do not rewrite old tags.
- Every run stores a scoring snapshot so old runs render and compare with their original numbers. Bump `PROTOCOL_VERSION` in `web/js/protocol.js` when fixtures, references or weights change incompatibly.
- The wasm engine must keep zero host imports and export `memory`, `blood_alloc`, `blood_free` and the `bb_*` kernels.
- Source web code uses ES modules; old tagged snapshots are bundled with a fetch shim and file link handling so they keep working offline.
- Blood source style: no `let mut` locals, no `as` casts, no `use` imports, fully qualified names, `@overflow(wrap)` where needed.
- ASCII only in project files; no em dashes in prose.

## Commands

```sh
node scripts/build.mjs              # current + all v* tags into dist/
node scripts/build.mjs --root-only  # current only
node scripts/serve.mjs              # optional HTTP preview of dist/
node tests/smoke.mjs                # engine, scoring and bundle tests
node scripts/build.mjs && node tests/smoke.mjs   # same as npm test
```

`scripts/build.mjs` finds `blood` on `PATH`, then `~/.blood/bin/blood`, or uses `BLOOD_BIN`, and requires Blood 0.0.25 or newer. `dist/index.html` works directly from disk without a server.
