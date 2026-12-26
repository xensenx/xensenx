import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const build = mkdtempSync(path.join(tmpdir(), 'solar-navigation-'));
after(() => rmSync(build, { recursive: true, force: true }));
execFileSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'),
  '--strict', '--skipLibCheck', '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'Bundler',
  '--rootDir', 'src/solar-explorer/engine', '--outDir', build,
  'src/solar-explorer/engine/solar/index.ts', 'src/solar-explorer/engine/globe/candidates-v2/maris-fracture.ts',
], { cwd: root, stdio: 'inherit' });
writeFileSync(path.join(build, 'package.json'), '{"type":"module"}');
const load = module => import(pathToFileURL(path.join(build, module)).href);
const { SpatialCamera } = await load('solar/camera.js');
const { clearanceRadius, recoverClearance, sweepMovingBodies } = await load('solar/clearance.js');
const { createSolarSystem, DEFAULT_SOLAR_CONFIG } = await load('solar/index.js');
const { quatFromSpherical } = await load('solar/orbit-math.js');
const { WORLD_DATA } = await load('globe/candidates-v2/maris-fracture.js');
const { prepareWorld } = await load('globe/geometry.js');
const { PlanetSurfaceRenderer, DEFAULT_SURFACE_DETAIL } = await load('solar/planet-surface.js');
const { SurfaceTileCache } = await load('solar/surface-tiles.js');
const { MotionQuality, RenderBudget } = await load('solar/render-budget.js');

const v = (x = 0, y = 0, z = 0) => ({ x, y, z });
const len = (a, b = v()) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const cameraAt = (position, pivot = v(), orientation = { x: 0, y: 0, z: 0, w: 1 }) =>
  new SpatialCamera({ position, orientation, pivot, fovDeg: 40 });
const sphere = (orbitalPosition = v(), relativeRadius = 1) => ({
  id: 'fixture', kind: 'planet', orbitalPosition, relativeRadius, orbitalPeriodSeconds: 0, timestampUtcMs: 0,
});
const projection = (camera, point) => {
  const projected = {};
  assert.ok(camera.project(camera.buildBasis(1440, 900), point, projected));
  return projected;
};

test('D6 audit pose and arbitrary retargets keep the orbit offset and bearing', () => {
  // The audit measured a 4.24264-unit jump for this 1e-6 radian yaw.
  const camera = cameraAt(v(3));
  camera.orbitAround(v(), 1e-6, 0, []);
  assert.ok(Math.abs(len(camera.position, v(3)) - 3e-6) < 1e-12);
  for (const angle of [-1.55, -0.8, 0, 0.8, 1.55]) {
    const arbitrary = cameraAt(v(8, -3, 4), v(5, 4, -8), quatFromSpherical(0.4, angle));
    const basis = arbitrary.buildBasis(1440, 900);
    const pivot = v(arbitrary.position.x + 20 * basis.forward.x + basis.right.x,
      arbitrary.position.y + 20 * basis.forward.y + basis.right.y,
      arbitrary.position.z + 20 * basis.forward.z + basis.right.z);
    const before = { ...arbitrary.position };
    arbitrary.pivot = pivot;
    assert.deepEqual(arbitrary.position, before);
    const bearing = projection(arbitrary, pivot);
    arbitrary.orbitAround(pivot, 1e-6, -2e-6, []);
    const after = projection(arbitrary, pivot);
    assert.ok(len(arbitrary.position, before) < 5e-5);
    assert.ok(Math.abs(len(arbitrary.position, pivot) - len(before, pivot)) < 1e-10);
    assert.ok(Math.hypot(after.screenX - bearing.screenX, after.screenY - bearing.screenY) < 1e-8);
  }
});

test('D7 sweeps static and moving spheres, keeps world bounds, and rotates at minimum dolly distance', () => {
  const body = sphere();
  const camera = cameraAt(v(0, 0, 3));
  assert.ok(camera.moveTo(v(0, 0, -3), [body]) < 1);
  assert.ok(camera.position.z > clearanceRadius(body));
  const before = camera.position;
  camera.orbitAround(body.orbitalPosition, 0.15, -0.06, [body]);
  assert.ok(len(camera.position, before) > 0.1);
  assert.ok(Math.abs(len(camera.position) - len(before)) < 1e-10);
  assert.ok(camera.moveTo(v(0, 0, -1e7), [body]) < 1);
  assert.ok(len(camera.position) >= clearanceRadius(body));
  const dolly = cameraAt(v(0, 0, 1.5));
  const center = { x: 720, y: 450 };
  dolly.zoomAt(dolly.buildBasis(1440, 900), center, center, -1e7, [body]);
  assert.ok(dolly.position.z >= clearanceRadius(body) && dolly.position.z < 1.39);
  dolly.zoomAt(dolly.buildBasis(1440, 900), center, { x: 524, y: 433 }, -1e7, [body]);
  assert.ok(len(dolly.position) >= clearanceRadius(body));
  camera.moveTo(v(0, 0, 1e7), []);
  assert.ok(Math.abs(len(camera.position) - 680) < 1e-8);
  const worldLimit = camera.position;
  camera.moveTo(v(NaN, 1, 1), []);
  assert.deepEqual(camera.position, worldLimit);

  // Endpoints are clear of a stationary camera, but the moving body crosses it.
  const previous = [sphere(v(-5))];
  const current = [{ ...sphere(v(5)), timestampUtcMs: 1000 }];
  const displaced = sweepMovingBodies(v(), v(), previous, current);
  assert.ok(displaced.x >= 5 + clearanceRadius(current[0]));
  const carried = sweepMovingBodies(v(-5, 0, 2), v(5, 0, 2), previous, current);
  assert.deepEqual(carried, v(5, 0, 2));

  const overlap = [sphere(v(-0.4)), sphere(v(0.4))];
  const recovered = recoverClearance(v(), overlap);
  assert.ok(overlap.every(item => len(recovered, item.orbitalPosition) >= clearanceRadius(item)));
});

test('cursor zoom and pinch preserve the original world anchor through perspective translation', () => {
  const camera = cameraAt(v(0, 18, 120));
  const basis = camera.buildBasis(1440, 900);
  const from = { x: 875, y: 608 };
  const ray = camera.screenRay(basis, from.x, from.y);
  const { refDepth } = camera.resolveRayTarget(ray, []);
  const anchor = v(ray.x * refDepth, 18 + ray.y * refDepth, 120 + ray.z * refDepth);
  const far = v(ray.x * refDepth * 2 + 14, 18 + ray.y * refDepth * 2, 120 + ray.z * refDepth * 2);
  const before = projection(camera, far);
  camera.zoomAt(basis, from, from, -190, []);
  const zoomed = projection(camera, anchor);
  assert.ok(Math.hypot(zoomed.screenX - from.x, zoomed.screenY - from.y) < 1e-6);
  assert.ok(Math.abs(projection(camera, far).screenX - before.screenX) > 1);

  // Reset the same pose so this pinch uses the same reference depth.
  const pinch = cameraAt(v(0, 18, 120));
  const to = { x: 913, y: 590 };
  const depth = pinch.zoomAt(basis, from, to, -140, [], { movePivot: true });
  const moved = projection(pinch, anchor);
  assert.ok(Math.hypot(moved.screenX - to.x, moved.screenY - to.y) < 1e-6);
  const next = { x: 927, y: 540 };
  pinch.zoomAt(pinch.buildBasis(1440, 900), to, next, 90, [], { depth, movePivot: true });
  const continued = projection(pinch, anchor);
  assert.ok(Math.hypot(continued.screenX - next.x, continued.screenY - next.y) < 1e-6);
});

const guide = (end, durationMs) => ({
  nowMs: 0, durationMs, easing: 'quint-in-out', endBodyId: null, resolvedEndPos: end,
  endPivot: v(0, 0, -4), endOrientation: quatFromSpherical(0.9, -0.5), endFovDeg: 40,
});

test('D6/D7 interrupted, skipped-frame, and reduced-motion travel all use swept paths', () => {
  const star = { ...sphere(), id: 'xensenx', kind: 'star' };
  const bodies = [star];
  for (const instant of [35, 500, 930]) {
    const camera = cameraAt(v(0, 0, 3));
    camera.startTravel(guide(v(0, 0, -3), 1000), bodies);
    camera.step(instant, 0.05, bodies);
    const interruptedPose = camera.position;
    camera.stopTravel();
    camera.pivot = v(7, 3, 4);
    camera.orbitAround(camera.pivot, 1e-6, 1e-6, bodies);
    assert.ok(len(camera.position, interruptedPose) < 2e-5);
    assert.ok(len(camera.position) >= clearanceRadius(star));
  }
  for (const duration of [0, 1000]) {
    const camera = cameraAt(v(0, 0, 3));
    camera.startTravel(guide(v(0, 0, -3), duration), bodies);
    if (duration) camera.step(1000, 1, bodies);
    assert.equal(camera.didArrive, true);
    assert.deepEqual(camera.position, v(0, 0, -3));
    camera.startTravel(guide(v(), duration), bodies);
    if (duration) camera.step(1000, 1, bodies);
    assert.equal(camera.didArrive, false, 'terminal assignment crossed clearance');
    assert.ok(len(camera.position) >= clearanceRadius(star));
  }
});

// A small canvas and manual RAF clock keep controller tests deterministic.
// Geometry preparation is real, while Canvas drawing methods are inert.
class TestCanvas extends EventTarget {
  style = {};
  captures = new Set();
  draws = 0;
  width = 26;
  height = 26;
  getBoundingClientRect() { return { left: 0, top: 0, width: 26, height: 26 }; }
  setPointerCapture(id) { this.captures.add(id); }
  hasPointerCapture(id) { return this.captures.has(id); }
  releasePointerCapture(id) {
    this.captures.delete(id);
    dispatch(this, 'lostpointercapture', { pointerId: id });
  }
  getContext() {
    const image = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
    const noop = () => {};
    return new Proxy({
      canvas: this, createImageData: image, getImageData: (_x, _y, w, h) => image(w, h),
      fillRect: () => { this.draws++; }, measureText: () => ({ width: 30 }),
      createRadialGradient: () => ({ addColorStop: noop }), createLinearGradient: () => ({ addColorStop: noop }),
    }, { get: (target, key) => target[key] ?? noop });
  }
}

function dispatch(target, type, fields) {
  const event = new Event(type, { cancelable: true });
  for (const [key, value] of Object.entries(fields)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
  return event;
}

function environment(t) {
  const callbacks = new Map();
  const controllers = [];
  const timers = new Set();
  const observed = new Set();
  let nextFrame = 0;
  const setTimer = globalThis.setInterval;
  const clearTimer = globalThis.clearInterval;
  const document = Object.assign(new EventTarget(), { hidden: false, createElement: () => new TestCanvas() });
  const media = Object.assign(new EventTarget(), { matches: false });
  const window = Object.assign(new EventTarget(), { devicePixelRatio: 1, matchMedia: () => media });
  const globals = {
    document, window,
    requestAnimationFrame: callback => { callbacks.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame: id => callbacks.delete(id),
    setInterval: (callback, delay) => {
      const timer = setTimer(callback, delay);
      timers.add(timer);
      return timer;
    },
    clearInterval: timer => { timers.delete(timer); clearTimer(timer); },
    ResizeObserver: class {
      observe() { observed.add(this); }
      disconnect() { observed.delete(this); }
    },
  };
  const savedGlobals = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  t.after(() => {
    for (const controller of controllers) controller.destroy();
    for (const [key, saved] of savedGlobals) {
      if (saved) Object.defineProperty(globalThis, key, saved);
      else delete globalThis[key];
    }
  });
  const flush = (time = performance.now() + 2000) => {
    const queued = [...callbacks.values()];
    callbacks.clear();
    for (const callback of queued) callback(time);
  };
  const mount = (canvas, options = {}) => {
    const controller = createSolarSystem(canvas, {
      initialOverrides: { simulatedUtcMs: 1798286400000 },
      loadPlanetWorld: async () => WORLD_DATA,
      ...options,
    });
    controllers.push(controller);
    return controller;
  };
  return { callbacks, flush, media, mount, observed, timers };
}

const pointer = (canvas, type, id, x, y) => dispatch(canvas, type, {
  pointerType: 'touch', pointerId: id, clientX: x, clientY: y, button: 0,
});
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

test('surface work measures indivisible units and shares the remaining frame deadline', () => {
  let time = 0;
  const budget = new RenderBudget(() => time);
  function* work(ms) {
    for (let n = 0; n < 10; n++) { time += ms; yield; }
  }
  budget.begin(0, true);
  const atlas = work(0.8);
  while (budget.available) budget.step('atlas', atlas);
  assert.ok(Math.abs(budget.measurements.atlas.totalMs - 2.4) < 1e-9);
  assert.equal(budget.available, false);
  assert.ok(Math.abs(budget.measurements.atlas.maxMs - 0.8) < 1e-9);
  time = 25;
  budget.begin(0, false);
  assert.equal(budget.available, true, 'stationary work must make progress after an expensive draw');
  budget.step('raster', work(1.2));
  assert.equal(budget.available, false);
});

test('motion quality responds to sustained cost and recovers with hysteresis', () => {
  const quality = new MotionQuality();
  quality.observe(100);
  assert.equal(quality.scale, .75);
  for (let i = 0; i < 3; i++) quality.observe(20);
  assert.equal(quality.scale, .56);
  for (let i = 0; i < 23; i++) quality.observe(5);
  assert.equal(quality.scale, .56);
  quality.observe(5);
  assert.equal(quality.scale, .75);
  for (let i = 0; i < 24; i++) quality.observe(5);
  assert.equal(quality.scale, 1);
});

test('global tiles publish atomically and retain the admitted set under pressure', () => {
  const cache = new SurfaceTileCache(42);
  cache.setBudgetMB(1);
  const interrupted = cache.buildTile(2, 0, 0, 0);
  assert.equal(interrupted.next().done, false);
  assert.equal(cache.size, 0);
  interrupted.return();
  const finish = task => {
    let step = task.next();
    while (!step.done) step = task.next();
    return step.value;
  };
  const first = finish(cache.buildTile(2, 0, 0, 0));
  cache.protect(new Set([first.key]));
  const capacity = cache.capacity;
  for (let i = 1; i <= capacity + 2; i++) finish(cache.buildTile(2, (i / 16) | 0, i % 4, ((i / 4) | 0) % 4));
  assert.equal(cache.size, capacity);
  assert.ok(cache.bytes <= 1024 * 1024);
  assert.equal(cache.getTile(first.key), first);
  cache.clear();
  assert.equal(cache.size, 0);
});

test('surface generation cancels stale atlas and viewport jobs and converges under a reduced budget', t => {
  environment(t);
  const renderer = new PlanetSurfaceRenderer(7);
  t.after(() => renderer.destroy());
  const world = prepareWorld(WORLD_DATA);
  const style = DEFAULT_SOLAR_CONFIG.bodies.find(body => body.id === 'goblect').overviewStyle;
  const sun = v(0.3, 0.5, 0.4);
  renderer.beginFrame(false);
  assert.equal(renderer.prepare('old', world, style, sun, 100), null);
  renderer.finishFrame(performance.now() - 30);
  assert.ok(renderer.resourceUsage.work.atlas.units > 0);
  assert.equal(renderer.resourceUsage.atlasBytes, 0);

  const current = () => renderer.prepare('new', world, style, sun, 100);
  let atlas = null;
  for (let i = 0; i < 200 && !atlas; i++) {
    renderer.beginFrame(false);
    atlas = current();
    renderer.finishFrame(performance.now());
  }
  assert.ok(atlas);
  assert.equal(atlas.bodyId, 'new');
  assert.equal(renderer.resourceUsage.atlasBytes, Object.values(atlas)
    .reduce((sum, value) => sum + (ArrayBuffer.isView(value) ? value.byteLength : 0), 0));
  assert.equal(renderer.needsMoreWork, false);

  const config = { ...DEFAULT_SURFACE_DETAIL, cacheBudgetMB: 1 };
  const matrix = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0, m20: 0, m21: 0, m22: 1 };
  const viewport = (x, moving, width = 192, height = 160) => {
    renderer.beginFrame(moving);
    assert.equal(renderer.prepareViewportSurface('new', atlas, style, config, x, height / 2, 512, width, height, matrix, sun, 0), true);
    renderer.finishFrame(performance.now());
  };
  viewport(22, false);
  viewport(96, true);
  assert.equal(renderer.lastDiag.refineStage, 'regional');
  for (let i = 0; i < 160 && renderer.lastDiag.refineStage !== 'fine'; i++) viewport(96, false);
  assert.equal(renderer.lastDiag.refineStage, 'fine');
  assert.equal(renderer.needsMoreWork, false);
  assert.ok(renderer.resourceUsage.tileBytes <= 1024 * 1024);

  const larger = () => viewport(400, false, 800, 800);
  larger();
  for (let i = 0; i < 220 && renderer.needsMoreWork; i++) larger();
  assert.equal(renderer.lastDiag.refineStage, 'fine', 'an oversubscribed view must still reach a stable result');
  assert.equal(renderer.needsMoreWork, false);
  assert.ok(renderer.resourceUsage.tileBytes <= 1024 * 1024);
  for (let i = 0; i < 4; i++) renderer.quality.observe(21);
  const context = new TestCanvas().getContext();
  renderer.beginFrame(true);
  renderer.drawOceanDetail(context, 100, 100, 100, matrix, atlas, style, 0);
  assert.equal(renderer.needsSettledView, true);
  renderer.beginFrame(false);
  renderer.drawOceanDetail(context, 100, 100, 100, matrix, atlas, style, 0);
  assert.equal(renderer.needsSettledView, false);
  renderer.destroy();
  assert.equal(renderer.resourceUsage.atlasBytes, 0);
  assert.equal(renderer.resourceUsage.tileBytes, 0);
});

test('D8 pinch release, reseeding, cancellation and lost capture cannot select or fling', async t => {
  const { callbacks, flush, media, mount } = environment(t);
  const canvas = new TestCanvas();
  const changes = [];
  media.matches = true;
  const controller = mount(canvas, { onBodySelect: body => changes.push(body?.id) });
  await nextTurn();
  controller.focusBody('xensenx');
  flush();
  assert.deepEqual(changes, ['xensenx']);
  const before = controller.getState().camera.position;

  pointer(canvas, 'pointerdown', 1, 13, 13);
  pointer(canvas, 'pointerdown', 2, 25, 13);
  pointer(canvas, 'pointermove', 2, 37, 13);
  pointer(canvas, 'pointerdown', 3, 10, 10);
  pointer(canvas, 'pointerup', 3, 10, 10);
  pointer(canvas, 'pointerup', 2, 37, 13);
  pointer(canvas, 'pointerup', 1, 13, 13);
  flush();
  assert.deepEqual(changes, ['xensenx']);
  assert.ok(len(controller.getState().camera.position, before) > 0.1);
  assert.equal(canvas.captures.size, 0);

  // A valid tap still selects the body after the pinch sequence.
  controller.focusBody('xensenx');
  flush();
  pointer(canvas, 'pointerdown', 4, 13, 13);
  pointer(canvas, 'pointerup', 4, 13, 13);
  assert.equal(changes.length, 3);
  media.matches = false;
  for (const type of ['pointercancel', 'lostpointercapture']) {
    pointer(canvas, 'pointerdown', 5, 13, 13);
    pointer(canvas, type, 5, 13, 13);
    pointer(canvas, 'pointerup', 5, 13, 13);
    assert.equal(changes.length, 3);
    pointer(canvas, 'pointerdown', 6, 13, 13);
    await new Promise(resolve => setTimeout(resolve, 10));
    pointer(canvas, 'pointermove', 6, 21, 18);
    pointer(canvas, type, 6, 21, 18);
    pointer(canvas, 'pointerup', 6, 21, 18);
    const stopped = controller.getState().camera.position;
    flush();
    assert.deepEqual(controller.getState().camera.position, stopped);
    assert.equal(callbacks.size, 0, 'cancelled drag left an animation running');
    assert.equal(canvas.captures.size, 0);
  }
});

test('focus, selection, tracking and overview survive rapid navigation changes', async t => {
  const { flush, media, mount } = environment(t);
  const canvas = new TestCanvas();
  const controller = mount(canvas);
  await nextTurn();
  assert.equal(controller.getState().atOverview, true);
  controller.selectBody('goblect');
  assert.equal(controller.getState().atOverview, true);
  controller.focusBody('goblect');
  assert.deepEqual(controller.getState().transition, { kind: 'focus', bodyId: 'goblect' });
  assert.equal(controller.getState().trackedBodyId, null);
  flush(performance.now() + 500);
  const interrupted = controller.getState().camera.position;
  controller.setTracking('senkosh');
  assert.deepEqual(controller.getState().camera.position, interrupted);
  assert.equal(controller.getState().selectedBodyId, 'goblect');
  assert.equal(controller.getState().trackedBodyId, 'senkosh');
  assert.equal(controller.getState().transition, null);

  controller.fitSystem();
  controller.focusBody('vectorquo', { track: false });
  flush();
  assert.equal(controller.getState().focusedBodyId, 'vectorquo');
  assert.equal(controller.getState().trackedBodyId, null);
  assert.equal(controller.getState().pivotSource, 'free');
  controller.setTracking('vectorquo');
  controller.selectBody(null);
  assert.equal(controller.getState().trackedBodyId, 'vectorquo');
  assert.equal(controller.getState().selectedBodyId, null);

  media.matches = true;
  media.dispatchEvent(new Event('change'));
  const before = controller.getState().camera.position;
  const key = dispatch(canvas, 'keydown', { code: 'ArrowUp' });
  assert.ok(key.defaultPrevented);
  const stepped = controller.getState().camera.position;
  assert.ok(len(stepped, before) > 0);
  assert.equal(controller.getState().trackedBodyId, null);
  dispatch(canvas, 'keydown', { code: 'ArrowUp', repeat: true });
  flush();
  assert.deepEqual(controller.getState().camera.position, stepped);
  controller.fitSystem();
  assert.equal(controller.getState().atOverview, true);
  assert.equal(controller.getState().pivotSource, 'system');

  controller.setOverrides({ simulatedUtcMs: 1798286400000 + 86_400_000 });
  const beforeTracking = controller.getState().camera.position;
  controller.setTracking('goblect');
  assert.equal(controller.getState().trackedBodyId, 'goblect');
  assert.deepEqual(controller.getState().camera.position, beforeTracking);

  // Each production body can be reached from another body using the same
  // reduced-motion route validation as a skipped animation frame.
  for (const start of DEFAULT_SOLAR_CONFIG.bodies) {
    for (const end of DEFAULT_SOLAR_CONFIG.bodies) {
      controller.focusBody(start.id);
      controller.focusBody(end.id);
      const state = controller.getState();
      assert.equal(state.focusedBodyId, end.id, `${start.id} → ${end.id}`);
      assert.equal(state.isTraveling, false);
      assert.ok(state.bodies.every(body => len(state.camera.position, body.orbitalPosition) >= clearanceRadius(body)));
    }
  }
});

test('D9 delayed resolve/reject after teardown cannot prepare, publish, or restart rendering', async t => {
  const { callbacks, flush, mount, observed, timers } = environment(t);
  const oldCanvas = new TestCanvas();
  const deferred = [];
  let oldUpdates = 0;
  let lateReads = 0;
  const old = mount(oldCanvas, {
    onStateChange: () => oldUpdates++,
    loadPlanetWorld: (body, signal) => new Promise((resolve, reject) => deferred.push({ signal, resolve, reject })),
  });
  await nextTurn();
  assert.equal(deferred.length, 5);
  assert.equal(old.getState().loadingCount, 5);
  assert.equal(observed.size, 1);
  assert.equal(timers.size, 1);
  pointer(oldCanvas, 'pointerdown', 1, 10, 10);
  const stopped = oldUpdates;
  const draws = oldCanvas.draws;
  old.destroy();
  assert.equal(oldCanvas.captures.size, 0);
  assert.equal(observed.size, 0);
  assert.equal(timers.size, 0);
  const current = mount(new TestCanvas());
  const lateWorld = new Proxy(WORLD_DATA, {
    get(target, key) {
      if (key !== 'then') lateReads++;
      return Reflect.get(target, key);
    },
  });
  assert.ok(deferred.every(({ signal }) => signal.aborted));
  deferred[0].reject(new Error('late failure'));
  for (const task of deferred.slice(1)) task.resolve(lateWorld);
  await nextTurn();
  flush();
  old.render();
  old.focusBody('goblect');
  old.resize();
  old.destroy();
  assert.equal(oldUpdates, stopped);
  assert.equal(oldCanvas.draws, draws);
  assert.equal(lateReads, 0);
  assert.equal(old.getState().loadingCount, 0);
  assert.deepEqual(old.getState().bodies, []);
  assert.equal(current.getState().loadingCount, 0);
  assert.deepEqual(current.getState().failedBodyIds, []);
  current.destroy();
  assert.equal(callbacks.size, 0);
  assert.equal(observed.size, 0);
  assert.equal(timers.size, 0);
});

test('D9 a failed load is published, deduplicated, and can be retried', async t => {
  const { mount } = environment(t);
  let attempts = 0;
  const controller = mount(new TestCanvas(), {
    loadPlanetWorld: body => {
      if (body.id === 'goblect' && ++attempts === 1) throw new Error('fixture load failure');
      return Promise.resolve(WORLD_DATA);
    },
  });
  await nextTurn();
  assert.deepEqual(controller.getState().failedBodyIds, ['goblect']);
  assert.equal(controller.getState().loadingCount, 0);
  controller.focusBody('goblect');
  controller.focusBody('goblect');
  assert.equal(controller.getState().loadingCount, 1);
  await nextTurn();
  assert.equal(attempts, 2);
  assert.deepEqual(controller.getState().failedBodyIds, []);
  assert.equal(controller.getState().loadingCount, 0);
});
