import { prepareWorld } from '../globe/geometry.js';
import type { WorldData } from '../globe/types.js';
import { computeSystemState } from './astronomy.js';
import { SpatialCamera } from './camera.js';
import { DEFAULT_SOLAR_CONFIG } from './config.js';
import { PlanetLightingShader } from './lighting.js';
import { buildPlanetLodSet, type PlanetLodSet } from './lod.js';
import { DEFAULT_SURFACE_DETAIL, PlanetSurfaceRenderer } from './planet-surface.js';
import {
  clamp,
  crossVec3,
  DEG_TO_RAD,
  lenVec3,
  normalizeVec3,
  subVec3,
  quatFromSpherical,
  quatLookAt,
  rotateVecByQuat,
  sphericalFromQuat,
} from './orbit-math.js';
import { SceneRenderer } from './scene-renderer.js';
import { StarRenderer } from './star-renderer.js';
import { SphericalStarfield } from './starfield.js';
import type {
  CelestialBodyConfig,
  CelestialBodyState,
  LightingConfig,
  LodConfig,
  NavigationMode,
  OrbitPathConfig,
  PivotSource,
  SolarSystemConfig,
  SolarSystemController,
  SolarSystemOptions,
  SolarSystemStateSnapshot,
  SolarTuningOverrides,
  StarVisualConfig,
  StarfieldConfig,
  TravelConfig,
  Vec3,
} from './types.js';

const DRAG_CLICK_THRESHOLD_PX = 6;
const VELOCITY_SMOOTHING = 0.6;
const MAX_SAMPLE_IDLE_MS = 80;
const BODY_SYNC_INTERVAL_MS = 60_000;
const SETTLE_DELAY_MS = 90;
const MAX_CANVAS_PIXELS = 8 * 1024 * 1024;

interface PointerSample {
  x: number;
  y: number;
}

type Gesture =
  | { kind: 'idle' }
  | {
      kind: 'single';
      id: number;
      mode: 'orbit' | 'pan';
      origin: PointerSample;
      last: PointerSample;
      time: number;
      dragged: boolean;
      tap: boolean;
      inertia: boolean;
      yaw: number;
      pitch: number;
    }
  | {
      kind: 'pinch';
      ids: readonly [number, number];
      origin: PointerSample;
      midpoint: PointerSample;
      distance: number;
      depth?: number;
    };

type Transition = { kind: 'focus'; bodyId: string; track: boolean } | { kind: 'overview' };
const FLIGHT_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

function createRenderers(seed: number) {
  const star = new StarRenderer(seed);
  const light = new PlanetLightingShader();
  const surface = new PlanetSurfaceRenderer(seed);
  return {
    star, light, surface,
    sky: new SphericalStarfield(seed, 2400),
    scene: new SceneRenderer(star, light, surface),
  };
}

/** Mounts the Canvas 2D explorer. The caller owns the main canvas backing store. */
export function createSolarSystem(
  canvas: HTMLCanvasElement,
  options: SolarSystemOptions = {},
): SolarSystemController {
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) {
    throw new Error('Unable to acquire Canvas 2D rendering context.');
  }

  const config: SolarSystemConfig = options.config ?? DEFAULT_SOLAR_CONFIG;
  const maxDpr = options.maxDpr ?? 2;
  const respectReducedMotion = options.respectReducedMotion ?? true;
  let onStateChange = options.onStateChange;
  let onBodySelect = options.onBodySelect;
  let worldLoader = options.loadPlanetWorld;

  let renderers: ReturnType<typeof createRenderers> | null = createRenderers(config.seed);

  const initQuat = quatFromSpherical(
    config.defaultCamera.azimuthDeg * DEG_TO_RAD,
    config.defaultCamera.elevationDeg * DEG_TO_RAD,
  );
  const initBack = rotateVecByQuat(initQuat, { x: 0, y: 0, z: 1 });
  const initDist = config.defaultCamera.distance;
  const camera = new SpatialCamera(
    {
      position: {
        x: initBack.x * initDist,
        y: initBack.y * initDist,
        z: initBack.z * initDist,
      },
      orientation: initQuat,
      pivot: { x: 0, y: 0, z: 0 },
      fovDeg: config.defaultCamera.fovDeg,
    },
    respectReducedMotion,
  );

  const lodCache = new Map<string, PlanetLodSet>();
  const pendingLoads = new Set<string>();
  const failedLoads = new Set<string>();
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  const initialTouchAction = canvas.style.touchAction;
  const initialCursor = canvas.style.cursor;

  let overrides: SolarTuningOverrides = cloneOverrides(options.initialOverrides);
  let selectedBodyId: string | null = null;
  let trackedBodyId: string | null = null;
  let pivotSource: PivotSource = 'system';
  let hoveredBodyId: string | null = null;
  let lastStates: CelestialBodyState[] = [];
  let focusedBodyId: string | null = null;
  let transition: Transition | null = null;
  let atOverview = true;

  let cssWidth = 0;
  let cssHeight = 0;
  let dpr = 1;
  let lastRenderCostMs = 0;
  let lastDirectMotion = -Infinity;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;

  let rafId = 0;
  let lastFrameMs = 0;
  let destroyed = false;
  let isHidden = typeof document !== 'undefined' ? document.hidden : false;
  let syncTimerId: ReturnType<typeof setInterval> | null = null;

  const keysDown = new Set<string>();
  let flightBoost = false;
  const pointers = new Map<number, PointerSample>();
  let gesture: Gesture = { kind: 'idle' };
  let lastEmptyTap: { point: PointerSample; time: number } | null = null;

  const getBodyConfig = (id: string | null): CelestialBodyConfig | null =>
    id ? (config.bodies.find((b) => b.id === id) ?? null) : null;
  const getBodyState = (id: string | null): CelestialBodyState | null =>
    id ? (lastStates.find((s) => s.id === id) ?? null) : null;

  const getEffectiveTimestamp = (): number => overrides.simulatedUtcMs ?? Date.now();
  const getEffectiveLighting = (): LightingConfig => ({ ...config.lighting, ...overrides.lighting });
  const getEffectiveStar = (): StarVisualConfig => ({ ...config.star, ...overrides.star });
  const getEffectiveStarfield = (): StarfieldConfig => ({ ...config.starfield, ...overrides.starfield });
  const getEffectiveOrbitPaths = (): OrbitPathConfig => ({ ...config.orbitPaths, ...overrides.orbitPaths });
  const getEffectiveLod = (): LodConfig => ({ ...config.lod, ...overrides.lod });
  const getEffectiveTravel = (): TravelConfig => ({ ...config.travel, ...overrides.travel });

  const getRotSens = (): number => clamp(overrides.rotationSensitivity ?? 1.0, 0.25, 3.0);
  const getPanSens = (): number => clamp(overrides.panSensitivity ?? 1.0, 0.25, 3.0);
  const getZoomSens = (): number => clamp(overrides.zoomSensitivity ?? 1.0, 0.25, 3.0);
  const getScaleAdapt = (): number => clamp(overrides.scaleAdaptation ?? 1.0, 0, 1);
  const getInertiaDecay = (): number => clamp(overrides.inertiaDecaySeconds ?? 0.26, 0.06, 1.0);

  const getNavigationMode = (): NavigationMode => {
    if (camera.isTraveling) return 'travel';
    if (trackedBodyId !== null) return 'tracking';
    return 'free';
  };

  /** Computes scale-adaptive orbit multiplier so close surface inspection feels velvety & precise. */
  const computeOrbitScaleFactor = (): number => {
    const adapt = getScaleAdapt();
    if (adapt <= 0.01) return 1;
    const pivotDist = Math.hypot(
      camera.position.x - camera.pivot.x,
      camera.position.y - camera.pivot.y,
      camera.position.z - camera.pivot.z,
    );
    const tracked = trackedBodyId ? getBodyState(trackedBodyId) : null;
    if (!tracked) return 1;
    const ratio = (pivotDist - tracked.relativeRadius) / Math.max(0.25, tracked.relativeRadius * 2.8);
    const damped = clamp(0.32 + ratio * 0.68, 0.32, 1.0);
    return 1 + (damped - 1) * adapt;
  };

  const snapshotState = (): SolarSystemStateSnapshot => {
    const sph = sphericalFromQuat(camera.orientation);
    const selected = getBodyState(selectedBodyId);
    return {
      navigationMode: getNavigationMode(),
      pivotSource,
      selectedBodyId,
      trackedBodyId,
      focusedBodyId,
      transition: transition?.kind === 'focus' ? { kind: 'focus', bodyId: transition.bodyId } : transition,
      atOverview,
      hoveredBodyId,
      isTraveling: camera.isTraveling,
      distanceToSelected: selected ? lenVec3(subVec3(camera.position, selected.orbitalPosition)) : null,
      distanceToPivot: lenVec3(subVec3(camera.position, camera.pivot)),
      timestampUtcMs: getEffectiveTimestamp(),
      isSimulatedTime: overrides.simulatedUtcMs != null,
      camera: {
        position: { ...camera.position },
        pivot: { ...camera.pivot },
        distanceFromOrigin: lenVec3(camera.position),
        fovDeg: camera.fovDeg,
        azimuthDeg: sph.azimuthDeg,
        elevationDeg: sph.elevationDeg,
      },
      lastFrameMs: lastRenderCostMs,
      pointerDiag: camera.lastPointerDiag,
      surfaceDiag: renderers?.surface.lastDiag ?? null,
      bodies: lastStates,
      loadingCount: pendingLoads.size,
      failedBodyIds: [...failedLoads],
    };
  };

  const emitState = (): void => {
    if (!destroyed && onStateChange) onStateChange(snapshotState());
  };

  const detachTracking = (): void => {
    trackedBodyId = null;
    pivotSource = 'free';
  };

  const interruptMotion = (): boolean => {
    camera.stopInertia();
    if (!transition) return false;
    camera.stopTravel();
    transition = null;
    detachTracking();
    return true;
  };

  const explore = (free: boolean): boolean => {
    lastDirectMotion = performance.now();
    const changed = interruptMotion() || atOverview || (free && pivotSource !== 'free');
    atOverview = false;
    if (free) detachTracking();
    if (trackedBodyId || focusedBodyId === null) return changed;
    focusedBodyId = null;
    return true;
  };

  const finishTravel = (): void => {
    const completed = transition;
    transition = null;
    if (!completed || !camera.didArrive) {
      detachTracking();
    } else if (completed.kind === 'overview') {
      atOverview = true;
      pivotSource = 'system';
    } else {
      focusedBodyId = completed.bodyId;
      trackedBodyId = completed.track ? completed.bodyId : null;
      pivotSource = completed.track ? 'tracked' : 'free';
    }
  };

  const updateBodies = (rebase = false): void => {
    const previous = rebase ? [] : lastStates;
    lastStates = computeSystemState(config, getEffectiveTimestamp(), overrides);
    const tracked = getBodyState(trackedBodyId);
    const previousTracked = tracked && previous.find(body => body.id === tracked.id);
    const carry = tracked && previousTracked ? subVec3(tracked.orbitalPosition, previousTracked.orbitalPosition) : undefined;
    camera.syncClearance(previous, lastStates, carry);
    if (tracked) camera.pivot = tracked.orbitalPosition;
  };

  const cancelSettleTimer = (): void => {
    if (settleTimer !== undefined) clearTimeout(settleTimer);
    settleTimer = undefined;
  };

  const scheduleFrame = (): void => {
    if (destroyed || isHidden || rafId !== 0) return;
    cancelSettleTimer();
    rafId = requestAnimationFrame(tick);
  };

  async function loadWorld(body: CelestialBodyConfig): Promise<WorldData> {
    signal.throwIfAborted();
    if (worldLoader) return worldLoader(body, signal);
    if (!body.datasetModulePath) throw new Error(`Missing datasetModulePath for ${body.id}`);
    const rel = body.datasetModulePath.startsWith('./') ? `../${body.datasetModulePath.slice(2)}` : body.datasetModulePath;
    const module = (await import(/* @vite-ignore */ rel)) as { WORLD_DATA: WorldData };
    return module.WORLD_DATA;
  }

  const loadPlanet = (body: CelestialBodyConfig): void => {
    if (signal.aborted || lodCache.has(body.id) || pendingLoads.has(body.id)) return;
    failedLoads.delete(body.id);
    // Settle the owned task on teardown even if an import or custom loader
    // cannot be cancelled. Only the guarded continuation can prepare geometry.
    let cancel: () => void;
    const data = new Promise<WorldData>((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      void Promise.resolve().then(() => loadWorld(body)).then(resolve, reject);
    });
    pendingLoads.add(body.id);
    void data.then(world => {
      signal.throwIfAborted();
      lodCache.set(body.id, buildPlanetLodSet(world, prepareWorld(world)));
      scheduleFrame();
    }).catch(() => {
      if (!signal.aborted) failedLoads.add(body.id);
    }).finally(() => {
      signal.removeEventListener('abort', cancel);
      if (signal.aborted) return;
      pendingLoads.delete(body.id);
      emitState();
    });
  };

  const resize = (): boolean => {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const nextDpr = Math.min(maxDpr, Math.max(1, window.devicePixelRatio || 1), Math.sqrt(MAX_CANVAS_PIXELS / (w * h)));
    const changed = w !== cssWidth || h !== cssHeight || nextDpr !== dpr;
    if (!changed) return false;

    cssWidth = w;
    cssHeight = h;
    dpr = nextDpr;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    return true;
  };

  const stepKeyboardFlight = (dtSec: number): boolean => {
    if (keysDown.size === 0) return false;

    let forward = 0;
    let right = 0;
    let up = 0;
    if (keysDown.has('KeyW') || keysDown.has('ArrowUp')) forward += 1;
    if (keysDown.has('KeyS') || keysDown.has('ArrowDown')) forward -= 1;
    if (keysDown.has('KeyD') || keysDown.has('ArrowRight')) right += 1;
    if (keysDown.has('KeyA') || keysDown.has('ArrowLeft')) right -= 1;
    if (keysDown.has('KeyE')) up += 1;
    if (keysDown.has('KeyQ')) up -= 1;
    if (forward === 0 && right === 0 && up === 0) return false;

    const changed = explore(true);
    const boost = flightBoost ? 2.5 : 1;
    let nearestDist = Math.hypot(camera.position.x, camera.position.y, camera.position.z);
    for (let i = 0; i < lastStates.length; i++) {
      const b = lastStates[i];
      const d = Math.hypot(
        camera.position.x - b.orbitalPosition.x,
        camera.position.y - b.orbitalPosition.y,
        camera.position.z - b.orbitalPosition.z,
      );
      const sd = Math.max(0.4, d - b.relativeRadius);
      if (sd < nearestDist) nearestDist = sd;
    }
    const speed = clamp(nearestDist * 0.95, 1.8, 120) * boost * getPanSens();
    const mag = Math.hypot(right, up, forward) || 1;
    const step = (speed * Math.min(dtSec, 0.05)) / mag;
    camera.translateLocal(right * step, up * step, forward * step, lastStates);
    if (changed) emitState();
    return true;
  };

  const computeOrbitFadeScale = (): number => {
    let minRatio = 10;
    for (let i = 0; i < lastStates.length; i++) {
      const b = lastStates[i];
      const d = Math.hypot(
        camera.position.x - b.orbitalPosition.x,
        camera.position.y - b.orbitalPosition.y,
        camera.position.z - b.orbitalPosition.z,
      );
      const ratio = d / Math.max(0.25, b.relativeRadius);
      if (ratio < minRatio) minRatio = ratio;
    }
    return clamp((minRatio - 4.2) / 14, 0, 1);
  };

  const drawNavGizmos = (basis: ReturnType<SpatialCamera['buildBasis']>): void => {
    if (!overrides.showNavGizmos) return;
    const pOut = { screenX: 0, screenY: 0, depth: 0, dist: 0 };

    // Rotation pivot crosshair (amber/gold subtle reticle)
    if (camera.project(basis, camera.pivot, pOut)) {
      const x = pOut.screenX;
      const y = pOut.screenY;
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 210, 120, 0.65)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x - 9, y);
      ctx.lineTo(x + 9, y);
      ctx.moveTo(x, y - 9);
      ctx.lineTo(x, y + 9);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Pointer-directed travel destination ring (cool cyan-slate)
    if (camera.lastPointerWorldDest && camera.project(basis, camera.lastPointerWorldDest, pOut)) {
      ctx.save();
      ctx.strokeStyle = 'rgba(130, 200, 255, 0.6)';
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.arc(pOut.screenX, pOut.screenY, 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  };

  const drawFrame = (nowMs: number): boolean => {
    const active = renderers;
    if (!active || cssWidth <= 0 || cssHeight <= 0) return false;
    const renderStart = performance.now();

    updateBodies();
    const dtSec = lastFrameMs > 0 ? (nowMs - lastFrameMs) * 0.001 : 1 / 60;
    const keyMoved = stepKeyboardFlight(dtSec);
    if (destroyed) return false;
    const camMoved = camera.step(nowMs, dtSec, lastStates, getInertiaDecay());
    const settled = transition !== null && !camera.isTraveling;
    if (settled) finishTravel();
    const keepGoing = keyMoved || camMoved;
    lastFrameMs = keepGoing ? nowMs : 0;

    const basis = camera.buildBasis(cssWidth, cssHeight);

    ctx.fillStyle = config.background;
    ctx.fillRect(0, 0, cssWidth, cssHeight);
    active.sky.draw(ctx, basis, cssWidth, cssHeight, getEffectiveStarfield());

    active.scene.draw(
      ctx,
      config,
      lastStates,
      camera,
      basis,
      cssWidth,
      cssHeight,
      lodCache,
      {
        focusedId: selectedBodyId,
        hoveredId: hoveredBodyId,
        lighting: getEffectiveLighting(),
        star: getEffectiveStar(),
        orbitPaths: getEffectiveOrbitPaths(),
        lod: getEffectiveLod(),
        showAxisIndicator: Boolean(overrides.showAxisIndicator),
        orbitFadeScale: computeOrbitFadeScale(),
        bodyOverrides: overrides.bodies,
        surfaceDetail: { ...DEFAULT_SURFACE_DETAIL, ...(overrides.surfaceDetail ?? {}) },
        moving: keepGoing || nowMs - lastDirectMotion < SETTLE_DELAY_MS,
        prepareBodyId: transition?.kind === 'focus' ? transition.bodyId : undefined,
      },
    );

    drawNavGizmos(basis);
    active.surface.finishFrame(renderStart);
    const skyPending = active.sky.refine(active.surface.budget);

    lastRenderCostMs = Number((performance.now() - renderStart).toFixed(2));
    if (settled) emitState();
    return keepGoing || active.surface.needsMoreWork || skyPending;
  };

  const tick = (nowMs: number): void => {
    rafId = 0;
    if (destroyed || isHidden) return;
    if (drawFrame(nowMs)) {
      scheduleFrame();
    } else if (!destroyed && !isHidden && renderers?.surface.needsSettledView && rafId === 0) {
      cancelSettleTimer();
      settleTimer = setTimeout(scheduleFrame, Math.max(1, lastDirectMotion + SETTLE_DELAY_MS - performance.now()));
    }
  };

  const focusBody = (id: string, focusOpts?: { track?: boolean }): void => {
    if (destroyed) return;
    const cfg = getBodyConfig(id);
    if (!cfg) return;
    cancelInput();
    interruptMotion();
    updateBodies();
    const st = getBodyState(id);
    if (!st) return;

    if (cfg.kind === 'planet') loadPlanet(cfg);
    selectedBodyId = id;
    focusedBodyId = null;
    atOverview = false;
    detachTracking();
    transition = { kind: 'focus', bodyId: id, track: focusOpts?.track !== false };

    const travelCfg = getEffectiveTravel();
    const endDist =
      cfg.kind === 'star'
        ? camera.distanceForBodyFit(st.relativeRadius, 0.54, config.defaultCamera.fovDeg)
        : camera.distanceForBodyFit(st.relativeRadius, 0.72, config.defaultCamera.fovDeg);

    let approachDir: Vec3;
    let endOrientation;
    if (cfg.kind === 'planet') {
      const sunDir = st.sunDirectionWorld;
      const worldUp: Vec3 = { x: 0, y: 1, z: 0 };
      let side = crossVec3(sunDir, worldUp);
      if (lenVec3(side) < 0.05) side = { x: 1, y: 0, z: 0 };
      side = normalizeVec3(side.x, side.y, side.z);
      approachDir = normalizeVec3(
        sunDir.x * 0.44 + side.x * 0.86,
        sunDir.y * 0.44 + 0.24,
        sunDir.z * 0.44 + side.z * 0.86,
      );
      const endPos = {
        x: st.orbitalPosition.x + approachDir.x * endDist,
        y: st.orbitalPosition.y + approachDir.y * endDist,
        z: st.orbitalPosition.z + approachDir.z * endDist,
      };
      endOrientation = quatLookAt(endPos, st.orbitalPosition, st.northPoleWorld);
    } else {
      const curDir = normalizeVec3(camera.position.x, camera.position.y, camera.position.z);
      approachDir = curDir;
      const endPos = { x: approachDir.x * endDist, y: approachDir.y * endDist, z: approachDir.z * endDist };
      endOrientation = quatLookAt(endPos, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
    }

    const endOffset = {
      x: approachDir.x * endDist,
      y: approachDir.y * endDist,
      z: approachDir.z * endDist,
    };
    const resolvedEndPos = {
      x: st.orbitalPosition.x + endOffset.x,
      y: st.orbitalPosition.y + endOffset.y,
      z: st.orbitalPosition.z + endOffset.z,
    };

    camera.startTravel({
      nowMs: performance.now(),
      durationMs: travelCfg.durationMs,
      easing: travelCfg.easing,
      endBodyId: id,
      resolvedEndPos,
      endPivot: st.orbitalPosition,
      endOrientation,
      endFovDeg: config.defaultCamera.fovDeg,
      avoidStarRadius: Math.max(7.5, (lastStates[0]?.relativeRadius ?? 2.8) * 2.8),
    }, lastStates);

    if (!camera.isTraveling) finishTravel();
    onBodySelect?.(cfg);
    emitState();
    scheduleFrame();
  };

  const selectBody = (id: string | null): void => {
    if (destroyed) return;
    const body = getBodyConfig(id);
    if (id !== null && !body) return;
    selectedBodyId = id;
    onBodySelect?.(body);
    emitState();
    scheduleFrame();
  };

  const setTracking = (bodyId: string | null): void => {
    if (destroyed) return;
    const body = getBodyState(bodyId);
    if (bodyId !== null && !body) return;
    cancelInput();
    interruptMotion();
    detachTracking();
    if (body && focusedBodyId !== bodyId) focusedBodyId = null;
    if (body) {
      atOverview = false;
      trackedBodyId = body.id;
      pivotSource = 'tracked';
      camera.pivot = body.orbitalPosition;
    }
    emitState();
    scheduleFrame();
  };

  const restoreOverview = (immediate = false): void => {
    if (destroyed) return;
    cancelInput();
    interruptMotion();
    updateBodies();
    detachTracking();
    selectedBodyId = null;
    focusedBodyId = null;
    hoveredBodyId = null;
    atOverview = false;
    transition = { kind: 'overview' };

    const travelCfg = getEffectiveTravel();
    const aspect = cssWidth > 0 && cssHeight > 0 ? cssWidth / cssHeight : 1.6;
    const baseDist = aspect < 0.8 ? config.defaultCamera.distance * 1.44 : config.defaultCamera.distance;
    const endQuat = quatFromSpherical(
      config.defaultCamera.azimuthDeg * DEG_TO_RAD,
      config.defaultCamera.elevationDeg * DEG_TO_RAD,
    );
    const back = rotateVecByQuat(endQuat, { x: 0, y: 0, z: 1 });
    const endPos = { x: back.x * baseDist, y: back.y * baseDist, z: back.z * baseDist };

    camera.startTravel({
      nowMs: performance.now(),
      durationMs: immediate ? 0 : Math.round(travelCfg.durationMs * 0.92),
      easing: travelCfg.easing,
      endBodyId: null,
      resolvedEndPos: endPos,
      endPivot: { x: 0, y: 0, z: 0 },
      endOrientation: endQuat,
      endFovDeg: config.defaultCamera.fovDeg,
    }, lastStates);

    if (!camera.isTraveling) finishTravel();
    onBodySelect?.(null);
    emitState();
    scheduleFrame();
  };
  const fitSystem = (): void => restoreOverview();

  const toLocal = (clientX: number, clientY: number): PointerSample => {
    const rect = canvas.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  const pointerDistance = (a: PointerSample, b: PointerSample): number => Math.hypot(a.x - b.x, a.y - b.y);
  const midpoint = (a: PointerSample, b: PointerSample): PointerSample => ({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 });
  const makeSingle = (
    id: number, point: PointerSample, time: number, mode: 'orbit' | 'pan', fresh: boolean,
  ): Gesture => ({
    kind: 'single', id, mode, origin: point, last: point, time,
    dragged: false, tap: fresh && mode === 'orbit', inertia: fresh && mode === 'orbit', yaw: 0, pitch: 0,
  });

  const rebaseGesture = (time: number): void => {
    const iter = pointers.entries();
    const first = iter.next().value;
    const second = iter.next().value;
    if (first && second) {
      const center = midpoint(first[1], second[1]);
      gesture = {
        kind: 'pinch',
        ids: [first[0], second[0]],
        origin: center,
        midpoint: center,
        distance: Math.max(12, pointerDistance(first[1], second[1])),
      };
      canvas.style.cursor = 'grabbing';
    } else if (first) {
      gesture = makeSingle(first[0], first[1], time, 'orbit', false);
      canvas.style.cursor = 'grab';
    } else {
      gesture = { kind: 'idle' };
      canvas.style.cursor = 'grab';
    }
  };

  const releaseCapture = (id: number): void => {
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  };

  const cancelGesture = (): void => {
    const ids = [...pointers.keys()];
    pointers.clear();
    gesture = { kind: 'idle' };
    lastEmptyTap = null;
    hoveredBodyId = null;
    for (const id of ids) releaseCapture(id);
    canvas.style.cursor = 'grab';
  };

  const cancelInput = (): void => {
    cancelGesture();
    keysDown.clear();
    flightBoost = false;
  };

  const handlePointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
    keysDown.clear();
    const interrupted = interruptMotion();
    const point = toLocal(e.clientX, e.clientY);
    pointers.set(e.pointerId, point);
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // A pointer may have ended before capture was available.
    }
    if (pointers.size === 1) {
      const mode = e.button === 1 || e.button === 2 || e.shiftKey ? 'pan' : 'orbit';
      if (mode !== 'orbit' || e.pointerType !== 'mouse') lastEmptyTap = null;
      gesture = makeSingle(e.pointerId, point, e.timeStamp, mode, true);
    } else {
      lastEmptyTap = null;
      rebaseGesture(e.timeStamp);
    }
    if (interrupted) emitState();
  };

  const handlePointerMove = (e: PointerEvent): void => {
    const point = toLocal(e.clientX, e.clientY);
    const active = gesture;
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, point);

    if (active.kind === 'pinch') {
      if (!active.ids.includes(e.pointerId)) return;
      const first = pointers.get(active.ids[0])!;
      const second = pointers.get(active.ids[1])!;
      const center = midpoint(first, second);
      const distance = Math.max(12, pointerDistance(first, second));
      const delta = -Math.log(distance / active.distance) / 0.00165;
      if (delta !== 0 || pointerDistance(center, active.midpoint) !== 0) {
        const free = pointerDistance(center, active.origin) >= DRAG_CLICK_THRESHOLD_PX;
        const changed = explore(free);
        active.depth = camera.zoomAt(camera.buildBasis(cssWidth, cssHeight), active.midpoint, center, delta, lastStates, {
          sensitivity: getZoomSens(), movePivot: !trackedBodyId, depth: active.depth,
        });
        if (changed) emitState();
        scheduleFrame();
      }
      active.midpoint = center;
      active.distance = distance;
      return;
    }

    if (active.kind === 'single') {
      if (active.id !== e.pointerId) return;
      if (!active.dragged && pointerDistance(point, active.origin) < DRAG_CLICK_THRESHOLD_PX) return;
      if (!active.dragged) {
        active.dragged = true;
        lastEmptyTap = null;
        hoveredBodyId = null;
        canvas.style.cursor = active.mode === 'pan' ? 'move' : 'grabbing';
      }
      const dx = point.x - active.last.x;
      const dy = point.y - active.last.y;
      if (dx === 0 && dy === 0) return;
      const free = active.mode === 'pan';
      // Subsequent orbit events replace the drag velocity. Inertia begins
      // only on a valid release of the original one-pointer gesture.
      const changed = explore(free);
      if (free) {
        camera.panByPixels(dx, dy, camera.buildBasis(cssWidth, cssHeight), lastStates, getPanSens());
      } else {
        const scale = 0.0055 * getRotSens() * computeOrbitScaleFactor();
        const yaw = -dx * scale;
        const pitch = -dy * scale;
        camera.orbitAround(camera.pivot, yaw, pitch, lastStates);
        const dt = e.timeStamp - active.time;
        if (dt > 0.5 && dt < 120) {
          active.yaw += (yaw * 1000 / dt - active.yaw) * VELOCITY_SMOOTHING;
          active.pitch += (pitch * 1000 / dt - active.pitch) * VELOCITY_SMOOTHING;
        } else if (dt >= 120) {
          active.yaw = 0;
          active.pitch = 0;
        }
      }
      active.last = point;
      active.time = e.timeStamp;
      if (changed) emitState();
      scheduleFrame();
      return;
    }

    if (e.pointerType === 'touch' || e.buttons !== 0) return;
    const hit = renderers?.scene.hitTest(point.x, point.y);
    const nextHover = hit?.id ?? null;
    if (nextHover !== hoveredBodyId) {
      hoveredBodyId = nextHover;
      canvas.style.cursor = nextHover ? 'pointer' : 'grab';
      scheduleFrame();
    }
  };

  const handlePointerUp = (e: PointerEvent): void => {
    if (!pointers.delete(e.pointerId)) return;
    releaseCapture(e.pointerId);
    const active = gesture;
    if (active.kind !== 'single') {
      rebaseGesture(e.timeStamp);
      return;
    }

    gesture = { kind: 'idle' };
    const point = toLocal(e.clientX, e.clientY);
    const hit = renderers?.scene.hitTest(point.x, point.y);
    canvas.style.cursor = hit && e.pointerType !== 'touch' ? 'pointer' : 'grab';
    if (active.tap && !active.dragged && pointerDistance(point, active.origin) < DRAG_CLICK_THRESHOLD_PX) {
      if (hit) {
        focusBody(hit.id);
      } else if (e.pointerType === 'mouse') {
        if (lastEmptyTap && e.timeStamp - lastEmptyTap.time < 450 && pointerDistance(point, lastEmptyTap.point) < DRAG_CLICK_THRESHOLD_PX) {
          fitSystem();
        } else {
          lastEmptyTap = { point, time: e.timeStamp };
        }
      }
    } else if (active.inertia && active.dragged && e.timeStamp - active.time <= MAX_SAMPLE_IDLE_MS) {
      camera.launchAngularInertia(active.yaw, active.pitch);
      if (camera.isInertiaActive) scheduleFrame();
    }
    if (active.dragged) emitState();
  };

  const handlePointerCancel = (e: PointerEvent): void => {
    if (!pointers.has(e.pointerId)) return;
    cancelGesture();
    camera.stopInertia();
    scheduleFrame();
  };

  const handlePointerLeave = (e: PointerEvent): void => {
    if (pointers.has(e.pointerId) && !canvas.hasPointerCapture(e.pointerId)) handlePointerCancel(e);
    if (gesture.kind !== 'idle' || hoveredBodyId === null) return;
    hoveredBodyId = null;
    canvas.style.cursor = 'grab';
    scheduleFrame();
  };

  const handleWheel = (e: WheelEvent): void => {
    e.preventDefault();
    let delta = e.deltaY;
    if (e.deltaMode === 1) delta *= 16;
    if (e.deltaMode === 2) delta *= cssHeight;
    if (e.ctrlKey) delta *= 2.4;
    if (delta === 0 || !Number.isFinite(delta)) return;
    if (gesture.kind !== 'idle') cancelGesture();
    keysDown.clear();
    lastEmptyTap = null;
    explore(false);
    const point = toLocal(e.clientX, e.clientY);
    camera.zoomAt(camera.buildBasis(cssWidth, cssHeight), point, point, delta, lastStates, { sensitivity: getZoomSens() });
    scheduleFrame();
    emitState();
  };

  const handleKeyDown = (e: KeyboardEvent): void => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Shift') flightBoost = true;
    if (!FLIGHT_KEYS.has(e.code)) return;
    e.preventDefault();
    lastEmptyTap = null;
    if (gesture.kind !== 'idle') cancelGesture();
    if (camera.prefersReducedMotion && e.repeat) return;
    flightBoost = e.shiftKey;
    const first = keysDown.size === 0;
    keysDown.add(e.code);
    if (camera.prefersReducedMotion || first) stepKeyboardFlight(1 / (camera.prefersReducedMotion ? 30 : 60));
    if (camera.prefersReducedMotion) keysDown.clear();
    scheduleFrame();
  };

  const handleKeyUp = (e: KeyboardEvent): void => {
    keysDown.delete(e.code);
    flightBoost = e.shiftKey;
  };

  const handleWindowBlur = (): void => {
    cancelInput();
    camera.stopInertia();
  };

  const handleResize = (): void => {
    if (destroyed) return;
    if (resize()) {
      scheduleFrame();
    }
  };

  const handleVisibilityChange = (): void => {
    isHidden = document.hidden;
    if (isHidden) {
      cancelSettleTimer();
      handleWindowBlur();
      lastFrameMs = 0;
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      stopSyncTimer();
    } else {
      startSyncTimer();
      scheduleFrame();
      emitState();
    }
  };

  const startSyncTimer = (): void => {
    if (syncTimerId !== null || destroyed || isHidden) return;
    syncTimerId = setInterval(() => {
      if (destroyed || isHidden || overrides.simulatedUtcMs != null) return;
      scheduleFrame();
    }, BODY_SYNC_INTERVAL_MS);
  };

  const stopSyncTimer = (): void => {
    if (syncTimerId !== null) {
      clearInterval(syncTimerId);
      syncTimerId = null;
    }
  };

  let resizeObserver: ResizeObserver | null = null;
  const controller: SolarSystemController = {
    focusBody,
    selectBody,
    setTracking,
    fitSystem,
    resetCamera: () => restoreOverview(true),

    setCameraView(partial): void {
      if (destroyed) return;
      cancelInput();
      explore(true);
      updateBodies();
      if (partial.position) camera.moveTo(partial.position, lastStates);
      if (partial.azimuthDeg !== undefined || partial.elevationDeg !== undefined || partial.distance !== undefined) {
        const cur = sphericalFromQuat(camera.orientation);
        camera.setSphericalAroundPivot(partial.azimuthDeg ?? cur.azimuthDeg, partial.elevationDeg ?? cur.elevationDeg, lastStates, partial.distance);
      }
      if (partial.fovDeg !== undefined && Number.isFinite(partial.fovDeg)) {
        camera.fovDeg = clamp(partial.fovDeg, 20, 68);
      }
      scheduleFrame();
      emitState();
    },

    setOverrides(next: SolarTuningOverrides): void {
      if (destroyed) return;
      const timeOrBodiesChanged = next.simulatedUtcMs !== overrides.simulatedUtcMs || next.bodies || overrides.bodies;
      overrides = cloneOverrides(next);
      if (timeOrBodiesChanged) updateBodies(true);
      scheduleFrame();
      emitState();
    },

    getOverrides(): SolarTuningOverrides {
      return cloneOverrides(overrides);
    },

    resetOverrides(): void {
      if (destroyed) return;
      overrides = {};
      updateBodies(true);
      this.resetCamera();
    },

    exportConfigJson(): string {
      const sph = sphericalFromQuat(camera.orientation);
      const payload = {
        exportedAtUtc: new Date().toISOString(),
        referenceEpochUtc: new Date(config.referenceEpochUtcMs).toISOString(),
        seed: config.seed,
        camera: {
          position: camera.position,
          pivot: camera.pivot,
          pivotSource,
          azimuthDeg: Number(sph.azimuthDeg.toFixed(2)),
          elevationDeg: Number(sph.elevationDeg.toFixed(2)),
          fovDeg: Number(camera.fovDeg.toFixed(1)),
          navigationMode: getNavigationMode(),
          selectedBodyId,
          trackedBodyId,
        },
        controls: {
          rotationSensitivity: getRotSens(),
          panSensitivity: getPanSens(),
          zoomSensitivity: getZoomSens(),
          scaleAdaptation: getScaleAdapt(),
          inertiaDecaySeconds: getInertiaDecay(),
        },
        star: getEffectiveStar(),
        lighting: getEffectiveLighting(),
        starfield: getEffectiveStarfield(),
        orbitPaths: getEffectiveOrbitPaths(),
        lod: getEffectiveLod(),
        travel: getEffectiveTravel(),
        bodies: config.bodies.map((b) => {
          const ov = overrides.bodies?.[b.id];
          return {
            id: b.id,
            name: b.name,
            datasetId: b.datasetId,
            orbitalOrder: b.orbitalOrder,
            relativeRadius: ov?.relativeRadius ?? b.relativeRadius,
            semiMajorAxis: ov?.semiMajorAxis ?? b.semiMajorAxis,
            eccentricity: ov?.eccentricity ?? b.eccentricity,
            orbitalInclinationDeg: ov?.orbitalInclinationDeg ?? b.orbitalInclinationDeg,
            ascendingNodeDeg: ov?.ascendingNodeDeg ?? b.ascendingNodeDeg,
            argumentOfPeriapsisDeg: ov?.argumentOfPeriapsisDeg ?? b.argumentOfPeriapsisDeg,
            orbitalPeriodDays: Math.round((ov?.orbitalPeriodSeconds ?? b.orbitalPeriodSeconds) / 86400),
            initialOrbitalPhaseRad: ov?.initialOrbitalPhaseRad ?? b.initialOrbitalPhaseRad,
            initialSpinPhaseRad: ov?.initialSpinPhaseRad ?? b.initialSpinPhaseRad,
            axialTiltDeg: ov?.axialTiltDeg ?? b.axialTiltDeg,
            axialAzimuthDeg: ov?.axialAzimuthDeg ?? b.axialAzimuthDeg,
            visual: b.kind === 'planet' ? { ...b.overviewStyle, ...(ov?.visual ?? {}) } : undefined,
          };
        }),
      };
      return JSON.stringify(payload, null, 2);
    },

    getState: snapshotState,

    getSunDirectionCamera(bodyId: string): Vec3 | null {
      const proj = renderers?.scene.projectedBodies.find((b) => b.config.id === bodyId);
      return proj ? { ...proj.sunDirCamera } : null;
    },

    resize: handleResize,

    render(): void {
      scheduleFrame();
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      onStateChange = undefined;
      onBodySelect = undefined;
      worldLoader = undefined;
      lifetime.abort();
      cancelInput();
      stopSyncTimer();
      cancelSettleTimer();
      camera.stopTravel();
      camera.stopInertia();
      transition = null;
      if (rafId !== 0) cancelAnimationFrame(rafId);
      rafId = 0;
      resizeObserver?.disconnect();
      resizeObserver = null;
      const disposed = renderers;
      renderers = null;
      disposed?.star.destroy();
      disposed?.light.destroy();
      disposed?.surface.destroy();
      disposed?.sky.destroy();
      lodCache.clear();
      pendingLoads.clear();
      failedLoads.clear();
      lastStates = [];
      canvas.style.touchAction = initialTouchAction;
      canvas.style.cursor = initialCursor;
    },
  };

  try {
    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';
    canvas.addEventListener('pointerdown', handlePointerDown, { signal });
    canvas.addEventListener('pointermove', handlePointerMove, { signal });
    canvas.addEventListener('pointerup', handlePointerUp, { signal });
    canvas.addEventListener('pointercancel', handlePointerCancel, { signal });
    canvas.addEventListener('lostpointercapture', handlePointerCancel, { signal });
    canvas.addEventListener('pointerleave', handlePointerLeave, { signal });
    canvas.addEventListener('wheel', handleWheel, { passive: false, signal });
    canvas.addEventListener('contextmenu', event => event.preventDefault(), { signal });
    canvas.addEventListener('keydown', handleKeyDown, { signal });
    canvas.addEventListener('blur', handleWindowBlur, { signal });
    window.addEventListener('keyup', handleKeyUp, { signal });
    window.addEventListener('blur', handleWindowBlur, { signal });
    window.addEventListener('resize', handleResize, { signal });
    document.addEventListener('visibilitychange', handleVisibilityChange, { signal });
    camera.reducedMotionQuery?.addEventListener('change', () => {
      keysDown.clear();
      camera.stopInertia();
      scheduleFrame();
    }, { signal });
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(handleResize);
      resizeObserver.observe(canvas);
    }

    resize();
    if (cssWidth / cssHeight < 0.8) {
      const distance = config.defaultCamera.distance * 1.44;
      camera.position = { x: initBack.x * distance, y: initBack.y * distance, z: initBack.z * distance };
    }
    if (drawFrame(performance.now())) scheduleFrame();
    for (const body of config.bodies) {
      if (body.kind === 'planet') loadPlanet(body);
    }
    emitState();
    startSyncTimer();
  } catch (error) {
    controller.destroy();
    throw error;
  }
  return controller;
}

function cloneOverrides(src?: SolarTuningOverrides): SolarTuningOverrides {
  if (!src) return {};
  const out: SolarTuningOverrides = {};
  if (src.showAxisIndicator !== undefined) out.showAxisIndicator = src.showAxisIndicator;
  if (src.showNavGizmos !== undefined) out.showNavGizmos = src.showNavGizmos;
  if (src.simulatedUtcMs !== undefined) out.simulatedUtcMs = src.simulatedUtcMs;
  if (src.rotationSensitivity !== undefined) out.rotationSensitivity = src.rotationSensitivity;
  if (src.panSensitivity !== undefined) out.panSensitivity = src.panSensitivity;
  if (src.zoomSensitivity !== undefined) out.zoomSensitivity = src.zoomSensitivity;
  if (src.scaleAdaptation !== undefined) out.scaleAdaptation = src.scaleAdaptation;
  if (src.inertiaDecaySeconds !== undefined) out.inertiaDecaySeconds = src.inertiaDecaySeconds;
  if (src.lighting) out.lighting = { ...src.lighting };
  if (src.star) out.star = { ...src.star };
  if (src.starfield) out.starfield = { ...src.starfield };
  if (src.orbitPaths) out.orbitPaths = { ...src.orbitPaths };
  if (src.lod) out.lod = { ...src.lod };
  if (src.travel) out.travel = { ...src.travel };
  if (src.surfaceDetail) out.surfaceDetail = { ...src.surfaceDetail };
  if (src.bodies) {
    out.bodies = {};
    for (const k of Object.keys(src.bodies)) {
      const b = src.bodies[k];
      out.bodies[k] = { ...b, ...(b.visual ? { visual: { ...b.visual } } : {}) };
    }
  }
  return out;
}
