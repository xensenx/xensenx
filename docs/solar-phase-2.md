# Phase 2 — solar navigation and lifecycle

Phase 2 addresses **D6** (orbit continuity), **D7** (clearance), **D8/P6** (gestures and production free-space navigation) and **D9** (late loads and teardown) from the standalone technical audit. The starting website revision was `4c55cf4c5290e1e65e0a8e36eddfd50860d10c89`, the manually accepted [Phase 1 integration](solar-phase-1.md). The [draft PR](https://github.com/xensenx/xensenx/pull/3) tracks acceptance on desktop and the Galaxy Tab A SM-T515. [Work branch preview](https://feature-website-overhaul.xensenx.pages.dev/work/)

## Camera and clearance

- Orbit preserves the measured offset `r = position − pivot`. For old and new unit camera quaternions `q` and `q′`, the same world rotation `q′q⁻¹` carries `r` and the camera basis. Position becomes `pivot + q′q⁻¹r`. An unobstructed single-axis turn of `θ` moves by `2|r⊥|sin(|θ|/2)`, with `r⊥` the component perpendicular to the axis. The audit’s `10⁻⁶` radian yaw at a three-unit offset now moves `3 × 10⁻⁶` units. Replacing a pivot keeps the rendered pose and a subsequent orbit keeps the new pivot’s screen bearing. Camera-local axes remain defined through the poles.
- Every translation checks its segment against clearance spheres and the 680-unit world bound. The sphere test solves `|relativeStart + t × relativeDelta|² = clearanceRadius²` for the first inward contact with `0 ≤ t ≤ 1`. The camera stops just outside the clearance radius. Dolly and orbit use the same `1.38R` planet and `1.48R` star clearance. At the focused sphere’s limit, a two-segment route through the intersection of the endpoint tangent planes lets the camera orbit at constant endpoint radius. Both segments are checked for other bodies.
- Live movement uses the change in each body’s UTC position, with tracking carry and body motion swept over the same interval. A contact removes the inward part of the remaining relative displacement. The moving sphere is padded by the Kepler acceleration bound `n²a/(1−e)²` times `Δt²/8` to cover the deviation from its chord. Simulated time changes and large gaps between rendered UTC samples reconcile the new scene directly, including combined clearance for overlapping spheres.
- Guided approaches keep the existing body fits, orientations and easing. Straight paths and sampled detours are tested before travel. Each traversed segment is swept again using live positions, including skipped segments and the final pose. Reduced motion traverses the same checked route in a single update. If all candidate routes are obstructed, the guide can stop at the collision boundary and leaves the current safe view available for exploration. Interrupting travel retains the rendered pose and the current interpolated pivot.
- Wheel zoom moves along the pointer’s perspective ray. Pinch maintains a world-space point on the ray from the previous midpoint and places it on the new midpoint ray at the scaled depth. The chosen depth carries through the gesture. An obstruction can limit the translation and therefore the anchor. The numerical fixtures measure less than `10⁻⁶` CSS px of drift for unobstructed wheel and moving-midpoint pinch and check that a farther off-ray point exhibits parallax.

## Gestures and navigation

| Input | Behavior |
| --- | --- |
| Primary drag or one finger | Orbit the current pivot. A fresh, unmodified tap can focus a body. |
| Right, middle or Shift-drag | Translate camera and pivot together, disengaging tracking. |
| Two fingers | Pinch around the midpoint and pan as it moves. A midpoint excursion of six CSS px disengages tracking. |
| Wheel or trackpad pinch | Dolly along the pointer ray. Planet tracking stays engaged during dolly. |
| Focused canvas and arrow keys or WASD/QE | Fly relative to the camera and disengage tracking. Shift increases speed. Reduced motion uses discrete key presses and disables inertia. |
| System or R | Restore the responsive overview. The System button is visible while away from the overview or returning to it. |

The gesture has idle, single-pointer and two-pointer states. Adding or removing a pointer resets the motion baseline. A pointer left over from a pinch can resume orbit after moving, with tap and inertia disabled until a fresh gesture. Cancellation and lost capture discard the entire gesture and release its captures. Wheel, keyboard, visibility changes and explicit navigation commands clean up interrupted input. Keyboard flight is scoped to the focusable canvas.

The state snapshot separates selection, arrived focus, tracking, active travel and the restored overview. Selection alone leaves the pose and tracking unchanged. A guided target becomes tracked only on successful arrival. Starting a new guide, panning, keyboard flight and explicit tracking changes use the current pose and update pivot ownership immediately. The overview flag drives System button visibility in both viewport orientations.

## Lifecycle

The dialog still opens the engine and five geography chunks on explicit activation. Each mount owns its abort signal, listeners, observer, render requests, timer, caches and pointer captures. Closing the dialog or unmounting Work invalidates initialization and data preparation. Pending loader tasks settle on abort. A late native import can finish at the browser level, and its result cannot prepare geometry, update caches, publish state, or resume drawing after teardown. Destruction is idempotent. The runtime clears its references and releases the main canvas backing store. Load failures identify the affected geography in the existing status area. Selecting the body retries, and a reload of Work provides a fresh module-loading context for a browser-cached import failure.

## Verification

- TypeScript checking and the production build passed. The build emitted 15 static pages and 14 route-data payloads. The 14 dictionary tests and the built-site dictionary browser smoke passed.
- The eight focused [navigation tests](../scripts/test-solar-navigation.mjs) cover the audit’s tiny-input pose, arbitrary pivots, moving and static clearance, large dolly and pinch deltas, interrupted and reduced-motion travel, anchor projection, pointer handoff, cancellation and lost capture, rapid navigation, denied late preparation, cleanup and recoverable loading failure.
- The [production browser suite](../scripts/test-solar-browser.mjs) observed zero solar requests before activation on Home, About Me, Work and same-document navigation into Work. Activation requested exactly six chunks. The suite exercised repeated modal close/reopen, browser Back/Forward, delayed runtime and geography requests, injected geography failure and recovery, active drag and zoom teardown, hidden-tab suspension, and portrait pinch release and cancellation. It reported zero runtime exceptions.
- The fixed-UTC overview was pixel-identical to the standalone canvas. At matching guided views, the largest mean RGB channel difference across the six bodies was 0.162 on a 0–255 scale in the release check and 0.219 in an earlier Phase 2 run. The five geography sources are unchanged. SHA-256 verification against the audit inventory found all 168 reference files unchanged. The existing Work list, dictionary code, local README edit and six pre-existing SVG deletions were preserved.

## Performance

Paired headless Chromium 159.0.8154.113 runs on the Windows Core i7-14650HX host with 15.6 GiB of RAM. Both use fixed UTC `2026-12-26T12:00:00Z` and the same CDP input sequence. Desktop uses 1440×900 at DPR 1. The portrait stress case uses 800×1280 at DPR 2 with 4× DevTools CPU throttling on the same desktop. The portrait run is an emulation profile. The physical SM-T515 observations from Phase 1 were qualitative, and Phase 2 has no physical-device benchmark yet.

Frame interval is the timestamp difference between consecutive rendering RAF callbacks. Callback time is the instrumented rendering RAF’s wall duration and excludes input processing outside RAF and synchronous first paint. The centered wheel interval includes time between input events. The values are median / P95 / P99 / maximum in ms. Long tasks use the browser’s 50 ms threshold.

| Scenario | Rendered frames before → after | Frame interval before → after | Callback before → after | Long tasks before → after |
| --- | ---: | --- | --- | ---: |
| Desktop overview orbit | 126 → 128 | 12.2 / 36.6 / 39.4 / 42.4 → 12.2 / 36.3 / 36.7 / 37.0 | 7.8 / 8.6 / 8.8 / 9.1 → 7.6 / 8.1 / 9.1 / 9.9 | 0 → 0 |
| Desktop first Goblect approach | 130 → 132 | 6.1 / 18.2 / 163.4 / 181.9 → 6.1 / 18.3 / 145.3 / 151.5 | 7.4 / 16.5 / 162.8 / 183.0 → 7.3 / 18.4 / 147.4 / 156.8 | 2 → 2 |
| Desktop warm Goblect orbit | 275 → 275 | 12.1 / 18.1 / 18.2 / 18.3 → 12.1 / 18.1 / 18.3 / 18.3 | 11.2 / 14.3 / 15.2 / 15.6 → 11.5 / 14.2 / 14.9 / 15.1 | 0 → 0 |
| Desktop centered close zoom | 33 → 32 | 18.3 / 60.5 / 78.2 / 78.2 → 18.2 / 60.9 / 68.1 / 68.1 | 14.5 / 27.3 / 30.9 / 30.9 → 14.4 / 26.2 / 27.2 / 27.2 | 0 → 0 |
| Desktop close Goblect orbit | 171 → 173 | 18.2 / 24.3 / 24.4 / 24.4 → 18.2 / 24.3 / 24.4 / 24.4 | 18.9 / 21.0 / 21.2 / 21.3 → 18.3 / 20.6 / 21.0 / 21.2 | 0 → 0 |
| Portrait overview orbit | 84 → 82 | 30.3 / 36.3 / 42.4 / 42.4 → 30.3 / 36.4 / 42.4 / 42.4 | 23.4 / 27.2 / 27.9 / 27.9 → 23.5 / 27.7 / 30.8 / 30.8 | 0 → 0 |
| Portrait first Goblect approach | 78 → 78 | 30.2 / 60.7 / 636.1 / 636.1 → 30.2 / 66.7 / 684.7 / 684.7 | 26.3 / 63.0 / 638.2 / 638.2 → 26.2 / 65.3 / 683.1 / 683.1 | 8 → 9 |
| Portrait warm Goblect orbit | 61 → 61 | 60.6 / 66.7 / 72.8 / 72.8 → 60.6 / 72.7 / 72.8 / 72.8 | 57.3 / 63.8 / 67.1 / 67.1 → 57.5 / 65.8 / 68.3 / 68.3 | 60 → 61 |
| Portrait centered close zoom | 40 → 40 | 42.4 / 60.6 / 66.6 / 66.6 → 42.3 / 60.6 / 66.6 / 66.6 | 39.1 / 57.7 / 64.2 / 64.2 → 37.6 / 52.9 / 61.3 / 61.3 | 8 → 6 |
| Portrait close Goblect orbit | 61 → 61 | 54.5 / 60.6 / 60.7 / 60.7 → 54.5 / 60.6 / 60.8 / 60.8 | 51.4 / 56.1 / 58.0 / 58.0 → 50.6 / 54.4 / 58.8 / 58.8 | 55 → 52 |

Activation had one sampled rendering RAF in each run. Its duration was 4.6 → 4.8 ms on desktop and 13.1 → 12.2 ms in portrait. One long task was recorded in each activation window. The warm scenarios have similar median intervals. Cold approach tails vary, with the largest portrait callback increasing from 638.2 to 683.1 ms. Synchronous first-use terrain and close rasterization remain the dominant deferred work. A running synchronous preparation or bake yields to close only when it returns. Perspective surface and horizon corrections, adaptive quality, and cache budget work remain deferred.

To reproduce the comparison, build each revision and run the same Phase 2 browser script with `--phase2-benchmark`. Set `SOLAR_TEST_OUTPUT` to a separate directory for each run. Raw traces from this pair are under the ignored `.freebuff/solar-phase2/benchmark-before/after.json` and `.freebuff/solar-phase2/benchmark-after/after.json`.

## Manual acceptance

1. Load the Work preview in a fresh desktop tab, confirm the conventional projects and tabs, and open the explorer. Check that System is hidden at the initial overview. Select two bodies in quick succession, interrupt a guide with a small drag, then press System or R. Watch for a position jump on the first drag and confirm System disappears after arrival.
2. Scroll over an off-center body edge and then into empty space. Try Shift-drag, right-drag and keyboard flight with the canvas focused. Orbit above and below the plane. Zoom hard toward a body, then orbit at closest approach. Compare the behavior with reduced motion enabled.
3. On the SM-T515, open a fresh preview tab and time the first approaches qualitatively. Pinch and move the midpoint, then lift one finger and the other while over the body. Check that the zoom holds. Repeat the approach and close orbit after the surfaces are warm.
4. Close during loading, during a guide and during a drag. Reopen each time. Navigate Back from Work and Forward again. Confirm that the explorer starts closed and the normal Work tabs and projects are accessible.
