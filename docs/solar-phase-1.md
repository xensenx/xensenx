# Phase 1 — procedural solar engine migration

**Manual acceptance:** Phase 1 passed the owner's manual evaluation. This report records the initial implementation and verification before Git consolidation. Phase 2 awaits explicit authorization.

## Scope and repository

The active implementation is in `F:\xensenx`, on the existing `feature/website-overhaul` branch (HEAD `d4c011b`, tracking `origin/feature/website-overhaul`). The existing branch was the appropriate baseline because its resumable navigation, responsive artwork and static build are already the intended website overhaul. During the initial implementation and manual evaluation, no new branch, commit, push, pull request, merge or deployment was performed. Git was invoked with a repository-specific, command-local `safe.directory` setting because ownership metadata differs from the running Windows account.

The pre-existing README edit and six deleted organization SVG files were retained. No staged baseline changes were present. The source prototype remains at `F:\original-globe-rendering`, where its previous audit and visual reference continue to apply. `F:\mt-globe-rendering` was outside the work scope.

Installed versions: Qwik 1.20.4, Qwik City 1.20.4 (declared ranges ^1.20.4 and ^1.20.2), Vite 6.4.6. TypeScript ES2022 strict, Qwik City static adapter, native static route-data publishing and predictive dictionary pack generation. No runtime dependencies were added. The repo's existing Cloudflare Pages headers cover cache policy and redirects. No repository CSP is declared in the inspected configuration; security policies, redirects, hosting and external network services were unchanged. The current static build intentionally retains its existing Qwik navigation compatibility layer.

## Module organization and transfer inventory

The migration keeps file structure and relative imports within the framework-independent engine as close to the reference as possible.

| Path in destination | Purpose |
|---|---|
| `src/solar-explorer/engine/solar/` | All 18 reference solar source files. Controller, camera, astronomical math, configuration/contracts, materials, texture/LOD/cache, lighting, star and sky. |
| `src/solar-explorer/engine/globe/` | Shared `geometry.ts`, `projection.ts`, `types.ts` required by the solar engine. |
| `src/solar-explorer/engine/globe/candidates-v2/` | Exact five selected world modules, using original coordinates and names. |
| `src/solar-explorer/runtime.ts` | Imperative client mount adapter, explicit literal dataset imports, contextual body nav and status, cleanup and optional development inspector. |
| `src/solar-explorer/dev/` | Inspector logic, markup fragment and scoped style, imported only in development builds after explorer activation. |
| `src/components/solar-explorer.tsx` and `.css` | Qwik entry/dialog, client task lifetime, modal UI and explorer-specific CSS. |

**Transferred engine files (26):**

- `solar/solar-system.ts`, `camera.ts`, `astronomy.ts`, `orbit-math.ts`, `types.ts`, `config.ts`, `index.ts`.
- `solar/scene-renderer.ts`, `planet-surface.ts`, `surface-tiles.ts`, `lod.ts`, `lighting.ts`, `star-renderer.ts`, `starfield.ts`.
- `solar/volcanic-surface.ts`, `glacial-surface.ts`, `abyssal-surface.ts`, `alien-surface.ts`.
- `globe/geometry.ts`, `projection.ts`, `types.ts`.
- `globe/candidates-v2/maris-fracture.ts`, `draken-spine.ts`, `nordvik-shard.ts`, `sirene-scatter.ts`, `caldera-strait.ts`.

All five datasets and 20 additional engine sources are byte-identical to the original. The only modified copied core module is `solar-system.ts`, which contains two integration-related adjustments described below. Relevant developer UI was adapted from `solar-demo.ts`, the inspector portion of `index.html` and the dev selectors from `solar-styles.css`. It was scoped to an owned host. This preserves the camera/travel, time, star, orbit, lighting, material, surface, LOD, telemetry and export controls. The standalone Candidate explorer link and shell-level globals/lifecycle were removed from the migrated inspector because they refer to the preserved reference shell. No developer interface is imported in production.

**Excluded:** `candidates.html`, unrelated candidate modules and master JSON, geography generation and visualization scripts, standalone dev server, old `globe/renderer.ts`, `interaction.ts`, `index.ts`, `world-data.ts`, `demo.ts`, full standalone HTML/CSS/app shell, package/TypeScript configuration, dist, node_modules, screenshots, traces and audit output. The five generated TS world modules already contain the dataset data; raw generation assets and other worlds have no solar-runtime dependency. The old globe renderer is also unnecessary because the solar scene uses its own Canvas 2D composition and reuses only geometry/projection contracts.

## Website changes

- Existing `src/routes/work/index.tsx` adds the explorer entry within the existing Work page. Existing project cards, tabs, research links and content remain intact.
- Existing `src/css/style.css` adds one localized entry margin. All explorer styles live in the component stylesheet and are scoped to its dialog (temporary scroll lock applies only while the modal is open).
- Existing `build-tools/route-bundle-graph.ts` removes speculative preload edges from ordinary site chunks into the explorer runtime. It also fails production build if a site chunk statically imports the engine or if Rollup mixes explorer and site sources. Actual module dependencies remain intact.
- New component, stylesheet, runtime and developer/engine files listed above.
- New `scripts/test-solar-browser.mjs` is a dependency-free CDP browser regression/performance/parity test. Raw diagnostic outputs are kept under the existing ignored `.freebuff/solar-phase1/` directory. The existing build and dictionary tests remain unchanged.
- This report is the Phase 1 handover.

## Qwik integration, entry/exit and resource ownership

A **native modal dialog** is created by conditional Qwik rendering only when the visitor presses **Explore solar system**. It fills the viewport and places the surrounding website in the browser's modal inert state. The conventional listing remains mounted and accessible after close. The modal creates no history entry, so normal browser Back/Forward continues to navigate the existing routes and remounts a closed Work page. The existing Work tab selection state is retained. The visible Work return button and native Escape close the explorer. The original in-explorer System button remains a separate return-to-overview action; body buttons provide keyboard-accessible selection and guided travel. **R** still restores overview. Escape closes the modal in production rather than acting as the standalone overview shortcut, a necessary integration behavior. The conventional page's scroll locking is applied only while the dialog is open; the root scrollbar gutter is restored on exit. This is a temporary interface, not a comprehensive Work page redesign.

The conditional Qwik component has a client-only, document-ready visible task. The task opens the actual DOM dialog, imports the adapter dynamically, and initializes the controller only if the task still owns a connected/open element. The canvas and engine instance are absent before activation. Non-serializable resources are closure-local, never stored in Qwik state. The task registers cleanup before issuing the module import, with an AbortController invalidating in-flight setup and data requests. The existing loader interface accepts five literal dynamic imports. The renderer still owns Canvas drawing, camera navigation, simulation, atlas and geography caching, and schedules render work on demand. A lightweight loading overlay reports setup/data readiness and failed load retry instructions. No artificial timeout or waiting spinner is interposed.

Closing or leaving Work aborts setup/loads, destroys the controller, resets main canvas backing dimensions to zero, disconnects engine ResizeObserver and cancels existing RAF/timer/listeners through original teardown and abortable adapter listeners. Dev inspector descendants are disposed when present. An already-running synchronous texture bake cannot be interrupted by a browser event until it returns; this is a pre-existing main-thread limitation and remains deferred. Native import promises cannot be canceled, but invalidated completions cannot mount or cache work after cleanup. The body navigation, loading and title state are updated on engine snapshots.

### Minimal core compatibility adjustments

1. The legacy dynamic module path remains available, marked `/* @vite-ignore */` to avoid misleading Vite dynamic-import analysis. In the website runtime the engine's existing `loadPlanetWorld` hook supplies the exact five literal imports, whose chunks can be traced in production. No native dataset path/assignment was changed.
2. In `loadPlanet` after the awaited world resolution and before geographic preparation/cache writes, check `destroyed` and reject with an AbortError. This narrowly closes the audited late-load race for mount/unmount in Qwik. No other engine lifecycle overhaul or rendering correction was attempted.

The runtime validates ownership before and after imports, and invokes original `destroy()` rather than changing camera/projection/math. Development mode exposes the original inspector with the same settings but does not put the ordinary production controller on `window`.

## Lazy-loading design

Native dynamic imports are split by Vite into a compact runtime and five geography chunks. Qwik's optimizer records dynamic imports in its speculative graph with probabilities; a plain dynamic import alone therefore cannot enforce actuation-only requests here. The existing registered bundle graph adder strips incoming speculative edges to activation-only chunks, leaving the actual Rollup edges for user activation. It retains all unrelated route and dictionary scheduling. The Qwik wrapper code is small, separate from the engine, and can be fetched with the Work page as expected. Production tree-shaking eliminates the development inspector and its markup/styles.

The real browser results and exact emitted chunk inventory follow in the verification section. The engine and dataset modules have no external requests or runtime npm dependencies. Existing application resources, including predictive dictionary packs and fonts, continue to load according to existing site logic.

## Deferred baseline limitations and Phase 2

The audit findings remain inherited from the standalone renderer: orthographic surface inside a perspective body disk, horizon/near-plane inconsistencies, pivot discontinuities after unaligned movement, endpoint-only clearance/tunneling, pinch release refocus, free navigation policy, synchronous atlas/terrain bakes and heavy close viewport rasterization, per-body caches, finite procedural detail, approximate disk occlusion/no true cast shadows/eclipses, star blend discontinuity, slice-boundary slope handling and coarse live stationary temporal cadence. No moons, content panels, organization descriptions/links, geographic markers, website redesign or visual-material changes were introduced. The render scheduler is still demand-based and pauses on background visibility.

Before Phase 2, evaluate the integrated explorer manually on desktop and the real SM-T515 tablet, confirm the temporary entry/exit behavior, and approve the navigation/geometry/lifecycle priorities from the audit. The new browser test and fixed-epoch imagery serve as migration regressions. Actual physical device performance remains unmeasured. Subsequent engineering should occur in the website repository only. No production deployment was performed.

## Verification and results

### Reference preservation and identity

Verified SHA-256 of all 168 inventoried reference source/data/scripts/dist/root files from the original audit. Zero changed files or missing hashes. The original has no Git repository. The five copied geography modules and the default configuration/seed are byte-for-byte identical to the source. The relative order and symbolic radii remain

| Body | Position | Radius | Dataset |
|---|---|---:|---|
| xensenx | central | 2.8 | luminous procedural star |
| Goblect | 1 | 0.35 | Maris Fracture |
| Secure Smart Sync | 2 | 0.50 | Draken Spine |
| SenKosh | 3 | 0.72 | Nordvik Shard |
| VectorQuo | 4 | 1.00 | Sirene Scatter |
| WebXReader | 5 | 0.78 | Caldera Strait |

The destination still has the original README SHA-256 `E70F8B60431294F9D76F8289C2EBC269904877227B0039D6F0E69DD6034424E4` and the same six pre-existing deleted files. No unrelated tracked source changes, staged files, dependency manifest/lock changes, Cloudflare header/redirect changes or edits to either reference project were introduced. The build regenerated the destination's ignored dist/server outputs as intended.

### Production lazy loading and sizes

Reference and migrated builds were made from the current Work branch (with unrelated asset deletions preserved). Headless Chrome, native CDP, same local static-server cache treatment, 1440×900 CSS DPR1, cold page navigations with cleared browser cache and 4.5 seconds after readiness. Counts include the existing Qwik, font, image, route graph and dictionary resources. Encoded bytes include HTTP headers and are uncompressed local-loopback transfer. Exact resource counts can vary with dictionary idle scheduling; this pair had identical existing request counts on homepage and About Me.

| Cold page | Before requests | After requests | Before bytes | After bytes | Delta | Engine / geography requests after |
|---|---:|---:|---:|---:|---:|---:|
| Home | 50 | 50 | 900,329 | 900,749 | +420 | 0 |
| About Me | 66 | 66 | 1,604,058 | 1,604,478 | +420 | 0 |
| Work conventional | 50 | 55 | 933,084 | 941,679 | +8,595 | 0 |

The small homepage/About Me growth is the updated shared stylesheet/bundle graph. Work additionally receives the Qwik entry and dialog wrapper/style/event code. No canvas existed, no solar rendering executed, and no engine or world data was requested when unopened. Client navigation Home → Work also verified zero solar requests. No external requests were recorded in these page/engine runs. Baseline navigation load event end 60.7/22.8/21.0ms; after 51.4/18.6/24.1ms (home/about/work). These local single-run differences include browser/cache scheduling and do not imply a network speed improvement.

Actual six activation-only production chunks (Vite minified bytes, compression estimated separately per file using zlib gzip level 9 / Brotli quality 11)

| Chunk | Role | Raw B | Gzip B | Brotli B |
|---|---|---:|---:|---:|
| `q-CYNw7DKF.js` | engine and runtime | 157,468 | 56,624 | 46,611 |
| `q-C74LghDI.js` | Maris Fracture | 72,016 | 28,272 | 20,030 |
| `q-BR0HXkBi.js` | Draken Spine | 54,302 | 21,498 | 14,930 |
| `q-DAsXudvM.js` | Nordvik Shard | 67,099 | 26,462 | 19,006 |
| `q-Bg_jX6u6.js` | Sirene Scatter | 62,802 | 25,005 | 17,785 |
| `q-DDoySGHr.js` | Caldera Strait | 47,071 | 18,973 | 13,493 |
| **Total** |  | **460,758** | **176,834** | **131,855** |

The production manifest confirms the runtime has five actual dynamic imports, the runtime has no incoming speculative bundle-graph edge, and no dev inspector source exists in the production bundle. The production inspector button is absent. On first activation six local engine/data requests transferred 462,165 encoded bytes. All subsequent body selections, sustained rotations, maximum zoom and star exploration made zero additional solar requests after those six loaded. Native ESM reuse makes warm remounts local.

First activation after explicit click, including Qwik DOM and create/load completion: 87.7ms wall-clock upper bound (75ms polling cadence), first canvas fill began 24.3ms after click measurement began. The initial canvas is exactly 1440×900. Repeat warm opening readiness 92.5/81.2/90.9ms, first draw 14.9/10.5/9.7ms. Readiness includes sampling and first canvas start is a CPU command marker; these are local measurements, not simulated internet load times or display-presentation latency. Closing/removal checks polled until dialog absent then observed 700ms of stable draw count; measured close-plus-check wall times 806.8/722.3/808.5ms. These timings are not pure destruction CPU cost. The post-close canvas backing size was exactly zero; no render callback drew after closure.

### Functional and visual parity

The automated production CDP test uses native mouse events and emulated touch. It verified overview, system orbit, guided selection, planetary orbit, maximum wheel zoom, all five detailed material profiles, stellar exploration, modal close including Escape, repeated mount, Work tab state, and Qwik Back/Forward navigation. Configuration and renderer are preserved, so the same deterministic celestial state model, atmosphere and celestial background execute in both contexts. The integrated state is evaluated at the same fixed UTC as the reference (26 December 2026 12:00 UTC) by setting Date.now in the isolated test page. Reference uses its existing timestamp parameter. Viewport and canvas are both 1440×900 DPR1, same body-focused approach conditions and settled render. Comparisons exclude differing site/UI chrome by saving only the actual canvas PNG. Mean absolute difference is across RGB channels, on a 0–255 channel scale.

| View | Mean abs channel difference | Pixels differing of 1,296,000 |
|---|---:|---:|
| Overview | **0 (byte-identical PNG)** | 0 |
| Goblect | 0.000275 | 991 |
| Secure Smart Sync | 0.000050 | 144 |
| SenKosh | 0.008166 | 29,009 |
| VectorQuo | 0.008581 | 27,147 |
| WebXReader | 0.000794 | 2,043 |
| xensenx | 0.003286 | 12,002 |

The tiny differences are consistent with progressive refinement timing and cache-history/quantization in the original engine and minified JS compilation. They are visually negligible, and the data and rendering equations remain unchanged. Reviewed the full overview and representative planet images; established material colors, coastlines, atmosphere, star and background match. The original audit already documents strict per-pixel rendering history dependence. No subjective planetary refinement was made. Maximum zoom works as before (and inherits its perspective/geometry/texture limitations).

The emulated 800×1280 CSS tablet at DPR2 allocated 1600×2560 backing canvas, selected SenKosh, and performed actual CDP single-finger drag with increased draw count 2056→2210. The mobile screenshot is available. This is a responsive/touch test on desktop Chrome, not a physical tablet benchmark. The acknowledged pinch-release refocus defect was not changed.

### Lifecycle, accessibility and navigation

All tested cases in the production-browser regression completed without JavaScript exceptions.

| Scenario | Result |
|---|---|
| Close during guided travel and three warm reopen/close cycles | Canvas backing 0×0 after each, no further main-canvas draw, all 8 direct canvas input listeners removed (CDP actual target listener inspection). Focus returned to Work entry; one cycle uses native Escape. |
| Back while engine chunk request held using CDP Fetch interception | No renderer initialized. Returning via Forward preserved conventional Work. Releasing module fetch afterward did not create canvas work. |
| Back while one geography import held | No additional drawing after route removed the dialog; releasing request after removal did not restart renderer or remount. |
| Back during first planet selection / travel and generation path | No further draw after Qwik route removal. JS can't be interrupted mid-synchronous atlas generation; the queued navigation disposes once the main thread returns. |
| Back with pointer held and moving planet | Stopped drawing after route change; no stale explorer on Forward. |
| Back after active wheel zoom | Stopped drawing; conventional Work returned on Forward. |
| Actual Chrome hidden tab while focus travel active | Draw counter stayed 1425 during 1.2s hidden observation; resumed to 1509 after target reactivated. |
| Initial page modal close and reopening | URL/history length preserved, Research tab still selected. |
| Static preview scroll/focus | Work scrolled to 120px, opened and closed explorer, remained 120px; focus returned to entry; all three notable project cards still present. |

Forced-GC same-page measurements: CDP JS heap 4,586,840 bytes (4.37 MiB) before first open, 7,332,252 bytes (6.99 MiB) after exploration and three remounts/close. CDP active JS listener counter 88 before and 88 after. Loaded ES module/data caches and Qwik resumability state remain warm by design; internal canvas backing storage and controller refs are released. The absolute heap excludes some typed-array/Canvas/graphics backing resources and is not total browser memory. Mixed route-transition listener/heap metrics are captured but includes Qwik/dictionary/page lifecycle, so their transient values cannot be attributed to the renderer. This verifies no persistent drawing/listeners on the destroyed main canvas and no duplicate loops across sampled mounts. Extended physical memory/thermal/repeated hour-long behavior remains a Phase 2 optimization investigation.

### Post-migration performance baseline

Same audit desktop (Intel Core i7-14650HX), Chrome headless, 1440×900 DPR1 fixed timestamp, real CDP pointer/wheel input. Two actual full motion benchmark runs were performed before targeted route tests. Samples are 6.5s incl settling (5.2s real pointer movement), extended Goblect orbit 32s incl 30s input. Callback duration measures instrumented RAF callbacks which issued main-canvas draws. It includes Canvas CPU work and callback/snapshot/UI overhead. The standalone audit measured its internal render time, so those figures are close but not strictly identical definitions. Requested frame intervals include input delivery/settle gaps (the browser has a recurring ≈6.1ms cadence); no display-present FPS or GPU utilization is inferred.

Each distribution is min / median / P95 / P99 / max in ms. Samples below are the final full successful run.

| Scenario | RAF frames | Requested interval ms | Draw callback ms | Long tasks |
|---|---:|---|---|---:|
| Overview rotation | 376 | 5.5 / 6.2 / 36.3 / 39.03 / 48.3 | 2.0 / 7.4 / 8.1 / 8.8 / 11.8 | 0 |
| First Goblect selection | 163 | 5.7 / 6.1 / 18.2 / 145.3 / 194.0 | 2.0 / 3.3 / 18.0 / 149.0 / 190.4 | 2 |
| Extended Goblect orbit | 2,212 | 5.7 / 12.2 / 24.3 / 30.4 / 200.0 | 4.2 / 12.3 / 22.5 / 31.8 / 193.4 | 3 |
| Max wheel zoom | 35 | 12.0 / 24.3 / 72.5 / 78.5 / 78.5 | 0.8 / 16.2 / 33.8 / 38.3 / 38.3 | 0 |
| Max zoom orbit | 344 | 12.0 / 18.2 / 24.3 / 24.4 / 24.4 | 11.8 / 19.6 / 21.6 / 22.3 / 22.5 | 0 |

Comparison to standalone audit under equivalent desktop conditions

| Scenario | Reference draw P95 ms | Integrated callback P95 ms (two runs) |
|---|---:|---:|
| Overview rotation | 8.3 | 8.1 / 8.1 |
| First Goblect selection | 16.6 | 18.0 / 18.0 |
| Extended Goblect orbit | 22.0 | 21.8 / 22.5 |
| Max wheel zoom | 26.3 | 27.4 / 33.8 |
| Max zoom orbit | 23.4 | 21.7 / 21.6 |

There is no consistent broad migration-related render slowdown. First-selection and max wheel-zoom tails are modestly higher in these measurements; the existing conditional cache/atlas/raster work and sample timing account for meaningful variability. Do not treat the callback-versus-render comparison as strict acceptance. The inherited synchronous generation hitches, max zoom cost, and close rotation budget exceedance still occur. Main-thread TaskDuration for overview/first selection/extended close/max zoom/max close orbit was 2351/1281/31499/536/6476ms respectively, including browser/application tasks. Frame interval tails and repeated long tasks motivate the future optimization phase. No throttle was used for this migration baseline.

### Tests, local preview and existing issues

All relevant existing local regression suites passed.

| Check | Result |
|---|---|
| `node node_modules/typescript/bin/tsc --noEmit` | Passed |
| `npm run build` (client, SSR, SSG, route-data publishing, predictive dictionary) | Passed, 15 static pages and 14 route-data payloads |
| `node --test scripts/test-dictionary.mjs scripts/test-dictionary-predictive.mjs` | 14 passed, 0 failed; all 2,039 predictive keys and 1,611 shards validated; synthetic 300-route generation passed |
| `node scripts/test-dictionary-browser.mjs` | Passed built-site browser smoke: native selection, editable text, privacy/consent, offline scheduler, predicted packs, controlled external results, contact validation. No live external request performed. |
| `node scripts/test-solar-browser.mjs` | Passed production network, lifecycle, visual parity, Back/Forward, touch and motion benchmark suite. Zero runtime exceptions. |
| Actual Vite static preview (isolated no-SSR config) | Work 200, explorer opened, star travel, close, scroll and focus restored. |
| Actual dev inspector smoke | 145 input/select/button controls; body target + travel, fixed-time/query test, density updated 1.00→0.40; closing/remount resets to 1.00, one inspector, no activation-time exceptions. |

The existing `npm run preview` uses Qwik's SSR preview middleware, which reports missing `server/entry.preview` (HTTP 400). The baseline static build also does not emit this module and had no `src/entry.preview`. To preserve unrelated build/navigation architecture, production tests use a local static HTTP fixture and an ignored, plain Vite static preview configuration. This matches the static-deployment artifact rather than introducing a backend. Direct preview works.

A development-only Qwik City `getContainer(...null).closest` task error was observed before explorer activation. To attribute it correctly, archived the unchanged baseline HEAD sources to an ignored isolated dev fixture and observed the identical stack on baseline About Me/Work query routes. Production browser tests were exception-free. This is a pre-existing dev router issue and was left outside scope. Original build warnings (duplicate alt key from optimizer for site-image and public font URLs resolved at runtime) also appeared in the baseline build. The initial integrated 15px width mismatch caused by global scrollbar-gutter was corrected by disabling the gutter only while the dialog is open, then parity tests passed. No known unresolved production integration defect arose in the tested scope. Physical device behavior, all browser variants, very long memory pressure and broader engine correctness remain future evaluation.

## Local manual evaluation and reproduction

- **Static production preview:** [http://127.0.0.1:4176/work/](http://127.0.0.1:4176/work/) — click **Explore solar system**. **← Work** or Escape exits. Select any celestial body via its name or on the canvas; **← System** returns to overview. Conventional tabs remain available.
- **Development:** [http://127.0.0.1:5175/work/](http://127.0.0.1:5175/work/) — open the explorer, then **Dev Controls** in the lower-right. It is excluded from production. Optional developer `?t=2026-12-26T12%3A00%3A00Z` pins the timestamp and `&axis=1` enables the axis overlay on activation.

From the website root

```powershell
npm run build
node node_modules/vite/bin/vite.js preview --config .freebuff/solar-phase1/static-preview.config.mjs
npm run dev -- --host 127.0.0.1 --port 5175 --strictPort
```

Run the two servers in separate terminals. Browser verification uses Node 24+ and installed Chrome; `CHROME_PATH` can override path. With reference prototype already served at its original URL (or set `SOLAR_REFERENCE_URL`), execute `node scripts/test-solar-browser.mjs`. For the before baseline, the script supports `--baseline` when run against the pre-migration dist. Do not modify the reference to run the comparison.

Local artifacts in `.freebuff/solar-phase1` (ignored diagnostic files, available in the evaluation workspace only)

- [before.json](../.freebuff/solar-phase1/before.json), [after.json](../.freebuff/solar-phase1/after.json), [first-performance-run.json](../.freebuff/solar-phase1/first-performance-run.json) — resource records, activation, performance distributions and raw callbacks, lifecycle, visual differences.
- [chunks.json](../.freebuff/solar-phase1/chunks.json) — emitted chunk origin/size inventory and bundle graph checks.
- [preservation.json](../.freebuff/solar-phase1/preservation.json) — reference SHA-256, transferred-file equality and README hash.
- [Integrated overview](../.freebuff/solar-phase1/integrated-overview-ui.png), integrated/reference Canvas PNG pairs for all bodies, [Goblect max](../.freebuff/solar-phase1/integrated-goblect-max.png), [emulated tablet SenKosh](../.freebuff/solar-phase1/integrated-tablet-senkosh.png) and [development inspector](../.freebuff/solar-phase1/dev-inspector.png).
- [local-preview-dev.json](../.freebuff/solar-phase1/local-preview-dev.json) and [baseline-dev-errors.json](../.freebuff/solar-phase1/baseline-dev-errors.json) record preview/inspector and baseline dev router checks. The isolated baseline fixture is ignored, including a temporary archived source snapshot, with junctions to the existing dependencies/public assets for read access; it is not a deployed application or additional Git repository.

Phase 1 implementation, validation, and manual evaluation are complete. Explicit approval is required before Phase 2.
