# Phase 4 — solar rendering performance

Phase 4 addresses first-use procedural stalls (**B1**), viewport rasterization (**B2**), repeated orbit sampling (**O2**), and competing surface cache budgets (**P9**). The comparison starts from the accepted Phase 1 revision `4c55cf4` and Phase 2 revision `c5c86c6`. The [Phase 1](solar-phase-1.md) and [Phase 2](solar-phase-2.md) reports describe the production integration and navigation. Phase 3 remains deferred.

## Rendering and resource ownership

- The initial draw uses the existing seeded stars, procedural disc, atmosphere, and vector geography as they become available. The galaxy texture and planetary atlases are prepared in cooperative slices. Surface work starts after the foreground draw. The first approach can display coastline and basic materials while the engine prepares terrain. Completed atlases replace the fallback or older atlas atomically.
- A frame shares one measured CPU budget for planetary baking, tile work, fine rasterization, and the galactic texture. Active input permits up to 2 ms of background work inside a 13 ms frame window. Stationary work normally receives up to 6 ms, with a small progress allowance after an expensive draw. Units include up to 128 terrain noise samples, biome or shade rows, tile strips, and one fine raster row. The fine raster iterator retains its per-view setup across rows. Fine canvas uploads are grouped into 24-row strips. The deadline is checked between units. The coastline mask uses a CPU-backed readback context.
- Requests are rebuilt from the current view. A guided target has first priority, followed by the selected visible body and then visible projected size. There is one in-progress planetary atlas and one viewport refinement. A view or material revision cancels obsolete work and keeps prior complete results available. Hidden tabs pause through the existing frame lifecycle. Teardown releases iterators, caches, canvases, the settle timer, and the existing Phase 2 listeners and frame requests.
- Motion uses the existing macro atlas tint, cloud density, and emission with a smaller viewport preview. It skips fine crater, tile sampling, and per-pixel microrelief until motion settles. Measured foreground draw duration selects one of three preview scales (0.56, 0.75, or 1 times 288×180). Four consecutive draws over 18 ms reduce the tier. Twenty-four consecutive draws under 9 ms raise it. A single settle timer restarts fine work after the 90 ms input window if the engine has no other work. The stationary target remains the 900×564 fine viewport with the existing high-resolution atlas and tile recipes. The primary viewport uses the detailed buffer while other visible surfaces use their macro atlases.
- The pixel path reuses horizontal coefficients and power-of-two texture wrap indices. Fine strips preserve the previous row’s slope sample at a strip boundary, a narrow correction required to make shading independent of the work-unit size. Canvas writes happen in batches into an unpublished buffer. Orbital world positions are cached until orbital elements change and projected once per frame for both depth passes. UTC state, camera math, and the orthographic surface model inside each disc follow the existing engine.
- Surface tiles store body-independent noise fields with a common seed, so all five planets share the same 6 MiB default LRU. Its developer setting remains 1–16 MiB and applies globally. The active view protects its admitted tile set and requests a complete level only when it fits. A low budget falls back to a complete coarser level and still settles. Resident typed arrays for macro atlases have a 24 MiB LRU. The biome-only bathymetry and shelf fields are released after baking, and one atlas can be in preparation. The viewport holds one reusable fast buffer and one fine buffer. Cloud and emission layers allocate only when used. Superseded backing stores are explicitly released. The main canvas retains the existing DPR limit, with an additional cap of approximately 8 Mi pixels for very large viewports.

## Measurement method

The production suite repeats the same centered wheel sequence, overview and close drags, first and second circuits of all six bodies, and open/close cycles on each revision. The runs use headless Chromium 159.0.8154.113, fixed UTC `2026-12-26T12:00:00Z`, desktop 1440×900 at DPR 1, and portrait 800×1280 at DPR 2 under 4× DevTools CPU throttling on the same Windows i7-14650HX host. Pointer coordinates and input counts are matched. Phase 2 changed the dolly trajectory, so matching input may traverse different world distances in Phase 1. The separate emitted-engine fixture uses matching stationary camera poses for image and method comparisons.

### Where the time went

- At the Phase 2 first Goblect pose, desktop atlas creation took 63.6 ms and the biome bake took 108.0 ms inside a 211.0 ms callback. In portrait, the two stages took 278.0 and 512.5 ms inside a 994.7 ms callback. The initial galactic bake took 12.1 ms on desktop and 60.9 ms in portrait.
- After atlas slicing, a targeted before-and-after probe identified the remaining large unit as the coastline `getImageData` call. With the software-backed context, that call fell from 74.9 to 0.9 ms on desktop and 50.3 to 3.3 ms in portrait. The first Goblect atlas unit’s maximum fell from 75.3 to 1.2 ms on desktop and 53.5 to 6.5 ms in portrait. The CPU time for procedural material generation remains visible in the profile. It is spread over many frames.
- Phase 2’s close Goblect profile spent 529.3 ms on desktop and 1711.9 ms in portrait across repeated viewport raster calls. The raster-call maxima were 31.4 and 199.7 ms. The cooperative path uses preview rendering during motion, reuses setup within each fine pass, and uploads the complete fine view without rerasterizing it during every tile-fade step.
- The early Phase 4 portrait probe took about 6.3 s to reach a quiet full-detail first Goblect view, including the fixture’s quiet confirmation, with a 39.3 ms maximum callback and zero long tasks. Lower peak latency can extend the time until the final refinement. The owner’s tablet observations guide manual acceptance.

RAF intervals are timestamps between rendering callbacks. Callback measurements are wall time on the browser main thread, including the cooperative work within each callback. Input-to-draw time runs from the DOM event timestamp to the end of its next drawing callback and can include browser event queueing. The independent input dispatch measurement spans capture-to-bubble on the canvas event path. Deliberate pauses contribute to RAF intervals when a subsequent action starts a fresh render burst. Browser presentation and physical-tablet frame rate were outside these measurements.

Cold activation uses a fresh document with the browser cache cleared. The cached-module case reopens the modal in that same document and starts fresh procedurally. The second body circuit revisits the same bodies in the same mount. Its dwell time can leave some procedural work unfinished on the throttled profile. The direct fixture waits for a settled body before it starts the warm approach. It tracks method calls and the actual duration of procedural units. Its settles include a 275 ms quiet confirmation interval. JavaScript heap is the CDP measurement after forced GC. The Canvas estimate is four bytes per live backing pixel, without compositor copies or `ImageData`. Atlas and tile counts measure known resident typed arrays separately. Process RSS and total GPU memory were outside the measurements.

- Phase 1 and Phase 2 showed mixed portrait zoom latency across the paired runs. Zoom-in input-to-draw P95 was 183.6–223.2 ms in Phase 1 and 182.7–240.5 ms in Phase 2. Zoom-out P95 was 192.8–260.0 and 171.1–253.3 ms, respectively. Wheel dispatch P95 was at most 2.5 ms across those runs. Texture and rendering work accounted for the larger CPU cost. The comparative results give no consistent measured Phase 2 zoom regression under these conditions. The feel of cursor-anchored zoom on the tablet remains a manual check.

### Reproduction

```powershell
$env:SOLAR_TEST_DIST = '<absolute path to build dist>'
$env:SOLAR_TEST_OUTPUT = '<absolute path to results>'
node scripts/test-solar-browser.mjs --phase4-benchmark
```

Set `SOLAR_TEST_FIXTURE_DIR` to an emitted `src/solar-explorer/engine` tree to run the direct-surface profile and capture fixed poses instead. Emit native ES modules with the installed TypeScript compiler using `--target ES2022 --module ESNext --moduleResolution Bundler --strict --skipLibCheck`, setting `--rootDir` to that revision’s engine directory and compiling its `.ts` modules into the fixture directory. The harness injects its profiling hooks on the loopback fixture. They are absent from production.

## Comparative results

Two runs per revision and viewport. Distributions pool samples within each scenario and preserve the run boundaries for interval calculations. Values are median / P95 / P99 / maximum in ms.

### Rendering callback duration

| Profile and scenario | Phase 1 | Phase 2 | Phase 4 | Long tasks P1 / P2 / P4 |
| --- | --- | --- | --- | --- |
| Desktop rapid overview | 7.8 / 13.8 / 17.6 / 18.8 | 7.7 / 14.2 / 20.6 / 24.6 | 7.5 / 8.2 / 8.6 / 10.7 | 0 (max 0) / 0 (max 0) / 0 (max 0) |
| Desktop cold Goblect approach | 4.7 / 23.6 / 210.1 / 319.9 | 4.4 / 22.5 / 195.4 / 290.9 | 4.5 / 10.1 / 15.7 / 16.7 | 4 (max 320) / 4 (max 291) / 0 (max 0) |
| Desktop continuous zoom in | 16.6 / 27.8 / 39.9 / 42.4 | 11.6 / 30.3 / 34.8 / 40.6 | 7.3 / 7.8 / 12.2 / 13.5 | 0 (max 0) / 0 (max 0) / 0 (max 0) |
| Desktop continuous zoom out | 12.6 / 32.2 / 153.4 / 187.3 | 10.5 / 25.7 / 144.3 / 157.7 | 4.0 / 6.8 / 10.3 / 10.3 | 2 (max 188) / 2 (max 158) / 0 (max 0) |
| Desktop close orbit | 21.0 / 30.3 / 34.0 / 37.8 | 20.1 / 27.9 / 34.4 / 45.8 | 6.1 / 8.6 / 9.0 / 9.5 | 0 (max 0) / 0 (max 0) / 0 (max 0) |
| Desktop first body circuit | 7.4 / 19.7 / 27.4 / 243.1 | 7.3 / 17.2 / 24.6 / 201.6 | 5.0 / 11.6 / 14.8 / 17.4 | 4 (max 243) / 4 (max 201) / 0 (max 0) |
| Desktop warm body circuit | 7.7 / 18.1 / 23.8 / 31.8 | 7.5 / 16.9 / 24.2 / 29.7 | 3.6 / 8.9 / 14.7 / 15.8 | 0 (max 0) / 0 (max 0) / 0 (max 0) |
| Portrait 4× rapid overview | 28.6 / 37.4 / 51.5 / 67.5 | 27.6 / 34.6 / 38.6 / 51.7 | 23.7 / 28.1 / 30.3 / 30.3 | 2 (max 72) / 1 (max 53) / 0 (max 0) |
| Portrait 4× cold Goblect approach | 29.5 / 77.5 / 825.4 / 861.7 | 29.6 / 77.1 / 833.5 / 849.3 | 13.2 / 28.3 / 53.8 / 74.7 | 27 (max 862) / 25 (max 850) / 6 (max 75) |
| Portrait 4× continuous zoom in | 43.7 / 74.3 / 177.2 / 185.9 | 41.2 / 73.6 / 162.9 / 194.9 | 11.4 / 14.5 / 19.8 / 26.8 | 51 (max 188) / 35 (max 196) / 0 (max 0) |
| Portrait 4× continuous zoom out | 52.5 / 86.6 / 105.1 / 106.5 | 40.9 / 86.6 / 104.1 / 109.5 | 10.7 / 20.2 / 29.6 / 29.6 | 72 (max 114) / 50 (max 112) / 0 (max 0) |
| Portrait 4× close orbit | 61.1 / 95.2 / 121.8 / 121.8 | 64.1 / 106.5 / 129.5 / 129.5 | 19.3 / 25.5 / 28.2 / 30.6 | 96 (max 129) / 98 (max 131) / 0 (max 0) |
| Portrait 4× first body circuit | 25.4 / 76.1 / 677.7 / 1027.8 | 27.5 / 76.4 / 656.5 / 1231.3 | 12.7 / 22.5 / 54.2 / 77.0 | 89 (max 1030) / 93 (max 1233) / 25 (max 78) |
| Portrait 4× warm body circuit | 32.0 / 74.9 / 106.3 / 137.4 | 31.0 / 77.3 / 98.2 / 171.4 | 13.1 / 23.1 / 54.7 / 74.0 | 131 (max 144) / 142 (max 173) / 26 (max 74) |

### Inter-render interval

| Profile and scenario | Phase 1 | Phase 2 | Phase 4 |
| --- | --- | --- | --- |
| Desktop rapid overview | 17.8 / 36.0 / 37.1 / 37.5 | 12.2 / 36.0 / 39.4 / 39.4 | 24.0 / 36.1 / 36.9 / 39.2 |
| Desktop cold Goblect approach | 6.1 / 24.4 / 212.0 / 321.4 | 6.1 / 24.2 / 194.0 / 290.8 | 6.1 / 12.2 / 18.2 / 24.4 |
| Desktop continuous zoom in | 24.1 / 60.1 / 60.9 / 66.3 | 24.2 / 67.2 / 72.6 / 78.0 | 12.2 / 77.7 / 89.9 / 90.8 |
| Desktop continuous zoom out | 18.1 / 56.4 / 157.4 / 193.8 | 18.2 / 66.9 / 150.4 / 163.3 | 55.0 / 67.1 / 78.0 / 78.0 |
| Desktop close orbit | 18.3 / 30.4 / 36.4 / 36.8 | 18.2 / 30.3 / 31.1 / 47.4 | 6.1 / 30.7 / 36.3 / 39.4 |
| Portrait 4× rapid overview | 33.3 / 42.5 / 69.7 / 69.7 | 30.4 / 36.4 / 51.4 / 54.5 | 30.3 / 36.4 / 42.3 / 48.5 |
| Portrait 4× cold Goblect approach | 30.4 / 84.8 / 824.1 / 860.3 | 30.3 / 84.8 / 836.2 / 854.3 | 18.2 / 30.5 / 54.6 / 78.8 |
| Portrait 4× continuous zoom in | 48.5 / 78.7 / 181.7 / 187.9 | 48.5 / 78.5 / 169.5 / 200.0 | 53.1 / 68.5 / 236.2 / 242.4 |
| Portrait 4× continuous zoom out | 54.6 / 97.1 / 139.3 / 139.5 | 54.6 / 103.0 / 133.1 / 139.2 | 60.6 / 67.9 / 192.4 / 192.4 |
| Portrait 4× close orbit | 60.7 / 97.0 / 133.3 / 133.3 | 66.7 / 109.0 / 133.3 / 133.3 | 24.2 / 36.3 / 36.5 / 42.5 |

### Input latency

Ranges are the two run-level P95s in ms. The input test uses 28 wheel events per direction with waits between CDP dispatches. RAF intervals for zoom therefore include these waits and the settle delay.

| Profile and scenario | Input to draw P1 | P2 | P4 | Dispatch P95 P1 / P2 / P4 |
| --- | --- | --- | --- | --- |
| Desktop rapid overview | 14.1–20.9 | 13.0–22.5 | 13.6–14.2 | 0.2–0.2 / 0.1–0.2 / 0.1–0.2 |
| Desktop continuous zoom in | 100.0–102.6 | 77.7–87.5 | 18.7–19.7 | 0.3–0.4 / 0.3–0.4 / 0.2–0.4 |
| Desktop continuous zoom out | 106.1–149.8 | 103.3–123.5 | 12.6–17.8 | 0.3–0.5 / 0.2–0.2 / 0.2–0.2 |
| Desktop close orbit | 40.0–54.0 | 38.6–51.9 | 13.5–14.3 | 0.1–0.1 / 0.1–0.2 / 0.2–0.2 |
| Portrait 4× rapid overview | 52.3–68.4 | 46.0–54.6 | 35.6–36.3 | 0.5–1.3 / 0.5–0.8 / 0.7–0.7 |
| Portrait 4× continuous zoom in | 183.6–223.2 | 182.7–240.5 | 23.6–27.3 | 1.1–2.3 / 1.4–1.4 / 1.4–2.2 |
| Portrait 4× continuous zoom out | 192.8–260.0 | 171.1–253.3 | 22.9–48.7 | 1.5–1.7 / 2.3–2.5 / 0.6–0.7 |
| Portrait 4× close orbit | 136.3–196.7 | 147.0–188.8 | 29.5–30.0 | 0.6–1.2 / 0.6–1.4 / 0.6–0.8 |

### Activation and resources

Each cell gives click-to-first-draw / geography-ready ranges in ms, followed by the two-run long-task total and its maximum. Geography-ready uses the browser fixture’s polling cadence.

| Profile and module state | Phase 1 | Phase 2 | Phase 4 |
| --- | --- | --- | --- |
| Desktop cold | 31.2–86.8 / 88.1–204.3, 0 (0 ms) | 30.6–91.6 / 88.2–163.9, 0 (0 ms) | 23.2–82.5 / 83.3–203.6, 0 (0 ms) |
| Desktop cached modules | 10.5–11.2 / 78.7–93.4, 0 (0 ms) | 11.0–15.0 / 83.1–94.0, 0 (0 ms) | 7.5–9.8 / 80.6–88.7, 0 (0 ms) |
| Portrait 4× cold | 119.6–130.1 / 326.2–353.9, 2 (141 ms) | 88.5–122.1 / 305.5–341.6, 2 (140 ms) | 68.3–70.5 / 222.2–242.4, 2 (69 ms) |
| Portrait 4× cached modules | 36.1–37.1 / 189.5–195.8, 2 (88 ms) | 31.2–33.6 / 192.2–201.6, 2 (96 ms) | 31.9–36.7 / 126.4–132.2, 0 (0 ms) |

The production test confirms six solar requests on cold activation and zero on same-document cached-module remount. The cached-module test still creates new procedural resources.

Each memory cell gives post-GC JS heap / estimated Canvas backing MiB (two-run ranges).

| Profile and checkpoint | Phase 1 | Phase 2 | Phase 4 |
| --- | --- | --- | --- |
| Desktop first circuit | 6.2–6.2 / 11.1–11.1 | 6.2–6.2 / 11.1–11.1 | 6.3–6.4 / 9.9–9.9 |
| Desktop warm circuit | 6.4–6.4 / 11.1–11.1 | 6.4–6.4 / 11.1–11.1 | 6.5–6.5 / 9.9–9.9 |
| Desktop closed after remount | 4.7–4.7 / 0.0–0.0 | 4.8–4.8 / 0.0–0.0 | 4.8–4.9 / 0.0–0.0 |
| Portrait 4× first circuit | 6.0–6.0 / 21.8–22.3 | 6.0–6.0 / 21.8–21.8 | 6.0–6.1 / 20.6–20.6 |
| Portrait 4× warm circuit | 6.1–6.1 / 21.8–21.8 | 6.2–6.2 / 21.8–21.8 | 6.3–6.3 / 20.6–20.6 |
| Portrait 4× closed after remount | 4.7–4.7 / 0.0–0.0 | 4.7–4.8 / 0.0–0.0 | 4.9–4.9 / 0.0–0.0 |

In the direct fixture, the desktop view after all six visits retained these measured resources before disposal.

| Revision | Atlas typed arrays MiB | Tile payload MiB | Estimated Canvas backing MiB | JS heap MiB |
| --- | ---: | ---: | ---: | ---: |
| Phase 1 | 25.00 | 5.83 | 10.85 | 3.93 |
| Phase 2 | 25.00 | 5.80 | 10.85 | 3.96 |
| Phase 4 | 20.00 | 2.87 | 9.67 | 4.12 |

The direct fixture measured zero retained atlas, tile, and canvas bytes after teardown. Production also observed a zero-sized retained main canvas and zero canvas backing bytes after both closes.

### Fixed-camera fidelity

Mean absolute RGB channel differences on a 0–255 scale, from static Canvas captures at fixed UTC and viewport.

| View | Phase 1 vs Phase 4 | Phase 2 vs Phase 4 |
| --- | ---: | ---: |
| overview | 0.0000 | 0.0000 |
| goblect | 0.1028 | 0.0036 |
| goblect-close | 0.0199 | 0.0199 |
| secure-smart-sync | 0.0941 | 0.0162 |
| senkosh | 0.0255 | 0.0255 |
| vectorquo | 0.0384 | 0.0161 |
| webxreader | 0.1686 | 0.0134 |
| xensenx | 0.0000 | 0.0000 |

## Remaining limits

The throttled close-orbit callback P95 fell from 106.5 to 25.5 ms versus Phase 2, and its inter-render interval P95 fell from 109.0 to 36.3 ms. Both zoom directions had zero long tasks in the delivery runs, with considerably shorter input-to-draw tails. Their maximum intervals between draws increased in portrait, where the samples include waits between wheel events and the deferred full-detail redraw. This separates the spacing of requested draws from observed input response.

Cooperative work trades time to full detail for a shorter interruption window. The throttled direct fixture settles first Goblect in roughly six seconds, including the quiet confirmation. Foreground vector, lighting, stellar, and background drawing can still use most of a throttled frame. Motion tiers deliberately reduce raster work while the camera changes and yield back to the stationary quality settings. Cold activation still includes module transfer, evaluation, and vector preparation. The 30 FPS pacing target in the weak profile was reached in some stretches and exceeded in interval P95 for overview and close orbit. Physical-device pacing remains to be evaluated on the preview.

Raw browser timing and retention records are under `.freebuff/solar-phase4/benchmark-phase1`, `benchmark-phase2`, and `benchmark-delivery`. The fixed-camera captures and method timings are under `profile-phase1`, `profile-phase2`, and `profile-final`. The focused readback probe is under `probe-old` and `probe-final`.

## Changed files

- Engine scheduling and rendering live in `render-budget.ts`, `planet-surface.ts`, `surface-tiles.ts`, `scene-renderer.ts`, `solar-system.ts`, and `starfield.ts` under `src/solar-explorer/engine/solar/`.
- The four material bakers in `abyssal-surface.ts`, `alien-surface.ts`, `glacial-surface.ts`, and `volcanic-surface.ts` yield at row boundaries.
- Benchmark, fixture, and regression changes are in `scripts/test-solar-browser.mjs`, `scripts/solar-performance-fixture.mjs`, and `scripts/test-solar-navigation.mjs`.

## Physical-tablet acceptance

1. Open Work in a fresh tab on the SM-T515. Confirm the explorer opens promptly and watch the first approach to Goblect, then SenKosh and VectorQuo. Check that the initial coastline and colors remain stable during refinement.
2. Continuously pinch inward and outward while a newly visited surface is refining. Move the midpoint and lift one finger at a time. Orbit rapidly at close range, then stop and confirm that the view settles into the fine surface. Repeat on a warm revisit.
3. Move quickly around the overview, visit all six bodies twice, then leave the explorer open and idle. Background the tab and return. Close mid-approach, reopen, and check Work’s normal project list and navigation.
4. Repeat on desktop at ordinary and high DPR. Compare the settled material appearance and the difference between first and warm visits. Report any sustained thermal or memory-related slowdown observed during an extended tablet session.
