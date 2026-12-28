# BloodBench

A browser benchmark whose heavy kernels are written in Blood and compiled to freestanding WebAssembly. It measures compute, RAM bandwidth, hashing, JSON decoding and WebGL shader throughput, then produces a shareable report card. Works on desktop and mobile. Every piece of benchmark logic is versioned by git tag so old releases stay runnable and comparable.

No runtime dependencies: plain ES modules, one stylesheet, one wasm engine compiled by Blood.

## What it measures

| Area | Weight | Tests | Unit |
| --- | --- | --- | --- |
| Compute | 30% | Integer Mix (splitmix64 chains), Float Mandelbrot, SIMD f32 Math | Gmix/s, Mstep/s, GFLOP/s |
| Memory | 25% | RAM Read, RAM Write, RAM Copy, RAM Random | GB/s, Mlook/s |
| Crypto | 15% | BLAKE3, SHA-256 over a 4 MiB buffer | GB/s, MB/s |
| Data | 10% | JSON NDJSON through `std.json.Framer` | MB/s |
| WebGL GPU | 20% | Kaleidoscopic plasma fractal shader, 32 iterations per pixel | MPix/s |

All WASM kernels live in `src/bench.blood` and compile to `bloodbench.wasm` with zero host imports. The WebGL benchmark is host-driven GLSL with a synchronous readback and adaptive internal resolution.

## Scoring

- Raw results are stored in base units (bytes/s, FLOP/s, steps/s, lookups/s, pixels/s).
- Each test is normalized so the protocol reference value equals 1000 points.
- An area score is the geometric mean of its test scores.
- The BloodBench Index is the weighted geometric mean of the available area scores.
- Tiers: SANGUINE (1800+), AORTIC (1200+), ARTERIAL (750+), CAPILLARY (400+), VENOUS (below 400).
- Every run stores a snapshot of its scoring definitions, so runs recorded under an older protocol still render and compare with their original numbers.

Tiers, weights, reference values and formatting live in `web/js/protocol.js`. Bump `PROTOCOL_VERSION` whenever fixtures, references or weights change in a way that makes scores incomparable. Comparisons across protocol versions show a warning.

## Report card, history and versions

After a run finishes, a report modal shows:

- the BloodBench Index and tier,
- horizontal bar scores for every area with a 1000-point reference tick,
- benchmark version, protocol, Blood compiler version, engine size/hash,
- browser, OS, screen resolution and DPR, viewport, CPU threads, reported device memory, GPU renderer, WebGL version and estimated refresh rate,
- per-test raw values and scores.

From the modal you can download the report card as a PNG (1200px wide, drawn with Canvas2D) and copy the full run JSON. The History tab keeps runs in `localStorage`, renders a side-by-side comparison table with deltas, warns about protocol or platform mismatches, and supports export/import JSON and clearing history.

Every git tag matching `v*` is built into its own self-contained app under `dist/versions/<tag>/`. The versions list links between them. Because all versions share the same origin they share local history, so a run from an older tag shows up in the current app for comparison.

## Quick start

Requirements:

- [Blood](https://github.com/anomalyco/blood) 0.0.25 or newer, with `clang` and `wasm-ld` available. Installed at `~/.blood/bin/blood` by the official installer.
- Node.js 20 or newer.

```sh
curl -fsSLO https://github.com/anomalyco/blood/raw/HEAD/tools/install/install.sh &&
  sh install.sh
export PATH="$HOME/.blood/bin:$PATH"

npm test          # build dist/ and run the engine smoke tests
npm run serve     # serve dist/ at http://127.0.0.1:4173
```

Useful scripts:

```sh
node scripts/build.mjs --root-only   # build only the current working tree into dist/
node scripts/build.mjs               # build the working tree plus every v* git tag
node scripts/serve.mjs --port 4174   # static server with correct wasm MIME and no-cache headers
node tests/smoke.mjs                 # engine and scoring smoke tests
node tests/smoke.mjs --perf          # also print rough throughput numbers
```

`scripts/build.mjs` finds Blood on `PATH`, then `~/.blood/bin/blood`, or uses `BLOOD_BIN` when set.

## Releasing a new benchmark version

1. Make changes to the engine, protocol or UI. Bump `PROTOCOL_VERSION` in `web/js/protocol.js` if scores are no longer comparable.
2. Commit the changes.
3. Tag the release: `git tag v1.1.0`.
4. Run `node scripts/build.mjs`. This builds:
   - `dist/` from the current working tree, with `dist/version.json`, `dist/bloodbench.wasm` and a copy of `web/`,
   - `dist/versions/<tag>/` for every `v*` tag, extracted with `git archive` and compiled from its own `src/bench.blood`,
   - `dist/versions.json`, the manifest consumed by the Versions view,
   - `dist/.nojekyll` for GitHub Pages.
5. Run `node scripts/serve.mjs` and verify, or push the tag to trigger CI.

The root build is tagged automatically: an exact clean tag on `HEAD` becomes that tag, otherwise it becomes a `git describe` string or `dev`, and the root `version.json` records `isDev: true`. A dirty working tree appears as `<tag>-dirty`.

## CI and deployment

`.github/workflows/pages.yml` installs Blood, Clang + `wasm-ld`, runs `node scripts/build.mjs`, runs the smoke tests, and deploys `dist/` to GitHub Pages on pushes to `main` and on `v*` tags. In the repository settings, set Pages source to "GitHub Actions". The workflow fetches full history and tags so every tagged version is rebuilt.

In each version's `version.json`, `siteRoot` points back to the site root (`./` at the root, `../../` inside `versions/<tag>/`) so the Versions view and manifest links resolve from any depth.

## Project layout

```
src/bench.blood          Blood WASM kernels (wasm32-unknown-unknown, zero imports)
package.blood            Blood package manifest
web/index.html           App shell: benchmark, history, versions, report dialog
web/css/style.css        Dark arterial theme, responsive with mobile bottom dock
web/js/protocol.js       Tests, areas, references, scoring, formatting, device detection
web/js/wasm.js           Engine loader, deterministic fixtures, calibration, wasm runners
web/js/webgl.js          WebGL renderer, live reactor canvas, shader benchmark
web/js/report.js         Report card DOM + Canvas2D PNG renderer
web/js/storage.js        localStorage run history, export/import
web/js/app.js            Boot, run orchestration, history, compare, versions, modal
scripts/build.mjs        Builds current tree and all tagged versions into dist/
scripts/serve.mjs        Dependency-free static server for dist/
tests/smoke.mjs          Node smoke tests against the compiled wasm and protocol
.github/workflows/pages.yml  CI build and GitHub Pages deploy
```

The engine exports `memory`, `blood_alloc`, `blood_free` and `bb_*` kernels. The smoke tests verify zero wasm imports, required exports, kernel determinism, BLAKE3 against the official empty-input vector, SHA-256 against `node:crypto`, JSON fixture checksum `0xae22fe37c14a30b3` plus rejection cases, memory kernel correctness, and scoring math.

## Privacy

Everything runs locally in the browser. Results stay in `localStorage` until you export or clear them. No analytics, no network requests beyond loading the site's own files.
