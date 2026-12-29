# BloodBench

![BloodBench](bloodbench.png)

A browser benchmark whose heavy kernels are written in Blood and compiled to freestanding WebAssembly. It measures compute, RAM bandwidth, hashing, JSON decoding and WebGL shader throughput, including a raymarched Voronoi drops scene, then produces a shareable report card. Works on desktop and mobile. The working tree always builds as `current`, and optional git tags freeze older snapshots that stay runnable and comparable.

No runtime dependencies: plain ES modules in source, one stylesheet, one wasm engine compiled by Blood. The built site is a self-contained folder that runs straight from `file://` or from any static web server.

## What it measures

| Area | Weight | Tests | Unit |
| --- | --- | --- | --- |
| Compute | 30% | Integer Mix (splitmix64 chains), Float Mandelbrot, SIMD f32 Math | Gmix/s, Mstep/s, GFLOP/s |
| Memory | 25% | RAM Read, RAM Write, RAM Copy, RAM Random | GB/s, Mlook/s |
| Crypto | 15% | BLAKE3, SHA-256 over a 4 MiB buffer | GB/s, MB/s |
| Data | 10% | JSON NDJSON through `std.json.Framer` | MB/s |
| WebGL GPU | 20% | Kaleidoscopic plasma fractal, raymarched 3D red drops exploding across a Voronoi cell field | MPix/s |

All WASM kernels live in `src/bench.blood` and compile to `bloodbench.wasm` with zero host imports. The WebGL benchmarks are host-driven GLSL with synchronous readback, frame output verification and adaptive internal resolution.

## Scoring

- Raw results are stored in base units (bytes/s, FLOP/s, steps/s, lookups/s, pixels/s).
- Each test is normalized so the protocol reference value equals 1000 points.
- An area score is the geometric mean of its test scores multiplied by test coverage, so missing or failed tests lower the area instead of being ignored.
- The BloodBench Index is the weighted geometric mean of the available area scores multiplied by area weight coverage. An incomplete run is marked `INCOMPLETE` and penalized rather than outscoring a complete run.
- Tiers: SANGUINE (1800+), AORTIC (1200+), ARTERIAL (750+), CAPILLARY (400+), VENOUS (below 400). Incomplete runs get the INCOMPLETE tier.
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

The root build is always labeled `current`, so you get a runnable, comparable build without creating a git tag. Its `version.json` also records a `gitRef` (`v1.0.0`, `v1.0.0-dirty`, a describe string or `untagged`) for traceability. Every git tag matching `v*` is built into its own self-contained snapshot under `dist/versions/<tag>/`. The Versions view links between current and every tagged snapshot. Over HTTP all versions share local history through the same origin; from `file://` browsers that allow `localStorage` on file pages also share runs between `dist/index.html` and `dist/versions/<tag>/index.html`. If a browser restricts local storage for local files, Export/Import JSON transfers runs between them.

## Quick start

Requirements:

- [Blood](https://github.com/anomalyco/blood) 0.0.26 or newer on `PATH`, with `clang` and `wasm-ld` available. `scripts/build.mjs` also checks `~/.blood/bin/blood` as a fallback, honors `BLOOD_BIN` and enforces the minimum Blood version.
- Node.js 20 or newer.

```sh
# Install Blood once if it is not installed yet:
curl -fsSLO https://github.com/anomalyco/blood/raw/HEAD/tools/install/install.sh &&
  sh install.sh

npm test          # build dist/ and run the engine smoke tests
npm run serve     # optional: serve dist/ at http://127.0.0.1:4173
```

You do not need a web server to use the benchmark: open `dist/index.html` directly in a browser (double-click it, or `xdg-open dist/index.html`). The build writes a classic `bundle.js` with the wasm engine, version metadata and version manifest embedded, so there are no module or fetch restrictions from `file://`. Tagged snapshots under `dist/versions/<tag>/` work the same way.

Useful scripts:

```sh
node scripts/build.mjs --root-only   # build only the current working tree into dist/
node scripts/build.mjs               # build current plus every v* git tag snapshot
node scripts/serve.mjs --port 4174   # optional static server with wasm MIME and no-cache headers
node tests/smoke.mjs                 # engine, scoring and bundle smoke tests
node tests/smoke.mjs --perf          # also print rough throughput numbers
```

## Builds and releases

1. Make changes to the engine, protocol or UI. Bump `PROTOCOL_VERSION` in `web/js/protocol.js` if scores are no longer comparable.
2. Run `node scripts/build.mjs`. This builds:
   - `dist/` from the current working tree, labeled `current`, with `dist/bundle.js`, `dist/version.json`, `dist/bloodbench.wasm` and the web assets,
   - `dist/versions/<tag>/` for every `v*` tag, extracted with `git archive` and compiled from its own `src/bench.blood`,
   - `dist/versions.json`, the manifest consumed by the Versions view and embedded in each bundle,
   - `dist/.nojekyll` for GitHub Pages.
3. Open `dist/index.html` directly or run `node scripts/serve.mjs` to verify.
4. Optionally freeze a release snapshot: commit, `git tag v1.1.1`, then run `node scripts/build.mjs` again to publish the tagged copy. Push tags to trigger CI.

`current` is always first in the shelf and does not require a tag. When no tags exist, `latest` points at `current`; otherwise `latest` points at the newest tagged snapshot. Tagged snapshots are built from their own archived source, so changing the current tree never rewrites an old tag. Old snapshots that predate the offline bundle still run from `file://` because the generated bundle serves their `fetch()` calls from embedded data.

## CI and deployment

`.github/workflows/pages.yml` installs pinned Blood 0.0.26 and Clang + `wasm-ld`, runs `node scripts/build.mjs`, runs the smoke tests, and deploys `dist/` to GitHub Pages on pushes to `main` and on `v*` tags. In the repository settings, set Pages source to "GitHub Actions". The workflow fetches full history and tags so every tagged version is rebuilt. Because tags are rebuilt with the current Blood toolchain, each run records `bloodVersion` and comparisons warn when the compiler differs.

In each version's `version.json`, `siteRoot` points back to the site root (`./` at the root, `../../` inside `versions/<tag>/`) so the Versions view and manifest links resolve from any depth.

## Project layout

```
src/bench.blood          Blood WASM kernels (wasm32-unknown-unknown, zero imports)
package.blood            Blood package manifest
web/index.html           App shell: benchmark, history, versions, report dialog
web/css/style.css        Dark arterial theme, responsive with mobile bottom dock
web/js/protocol.js       Tests, areas, references, scoring, formatting, device detection
web/js/wasm.js           Engine loader, deterministic fixtures, calibration, wasm runners
web/js/webgl.js          WebGL renderer, live reactor canvas, plasma + Voronoi shader benchmarks
web/js/report.js         Report card DOM + Canvas2D PNG renderer
web/js/storage.js        localStorage run history, export/import
web/js/app.js            Boot, run orchestration, history, compare, versions, modal
scripts/build.mjs        Builds current tree and all tagged versions into dist/
scripts/bundle.mjs       Zero-dependency ES module bundler + embedded wasm/runtime
scripts/serve.mjs        Dependency-free static server for dist/
tests/smoke.mjs          Node smoke tests for wasm, scoring, storage, report and bundle
.github/workflows/pages.yml  CI build and GitHub Pages deploy
```

The engine exports `memory`, `blood_alloc`, `blood_free` and `bb_*` kernels. The smoke tests verify zero wasm imports, required exports, kernel determinism, BLAKE3 against official empty and multi-chunk vectors, SHA-256 against `node:crypto`, JSON fixture checksum `0xae22fe37c14a30b3` plus rejection and line-ending cases, memory kernel correctness and guard rejections, scoring and incomplete-run math, color sanitization, storage failure handling, report card markup, and that `dist/bundle.js` parses as a classic script with the exact compiled wasm embedded.

## Privacy

Everything runs locally in the browser. Results stay in `localStorage` until you export or clear them. No analytics, no network requests beyond loading the site's own files; when opened from `dist/index.html` there are no network requests at all.
