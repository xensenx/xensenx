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

interface PointerSample {
  x: number;
  y: number;
}

/**
 * Mounts the Hybrid Spatial Camera xensenx Solar System onto a single `<canvas>`.
 *
 * Combines the intuitive feel of an orbit-based globe/system viewer with the
 * spatial freedom of an independent pointer-directed camera — with zero mode switching:
 *  - Left-drag / 1-finger drag: orbit smoothly around the current `pivot` (Sun initially,
 *    focused planet/star after guided travel, translated anchor after panning).
 *  - Right/Middle/Shift+drag / 2-finger drag: pan camera AND pivot together in screen plane.
 *  - Wheel / Trackpad / Pinch midpoint: ALWAYS travel along the pointer ray, completely
 *    independent of the current rotation pivot or selected body!
 *  - Changing pivot NEVER moves the camera.
 */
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

  const starfield = new SphericalStarfield(config.seed, 2400);
  const starRenderer = new StarRenderer(config.seed);
  const lightingShader = new PlanetLightingShader();
  const surfaceRenderer = new PlanetSurfaceRenderer(config.seed);
  const sceneRenderer = new SceneRenderer(starRenderer, lightingShader, surfaceRenderer);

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
  const pendingLoads = new Map<string, Promise<PlanetLodSet>>();

  let overrides: SolarTuningOverrides = cloneOverrides(options.initialOverrides);
  let selectedBodyId: string | null = null;
  let trackedBodyId: string | null = null;
  let pivotSource: PivotSource = 'system';
  let hoveredBodyId: string | null = null;
  let lastStates: CelestialBodyState[] = [];
  let lastTrackedPos: Vec3 | null = null;

  let cssWidth = 0;
  let cssHeight = 0;
  let dpr = 1;
  let lastRenderCostMs = 0;

  let rafId = 0;
  let lastFrameMs = 0;
  let destroyed = false;
  let isHidden = typeof document !== 'undefined' ? document.hidden : false;
  let syncTimerId: ReturnType<typeof setInterval> | null = null;

  // Optional keyboard free-flight keys
  const keysDown = new Set<string>();

  // Pointer / touch gesture state
  const pointers = new Map<number, PointerSample>();
  let activePointerId: number | null = null;
  let dragMode: 'orbit' | 'pan' = 'orbit';
  let ptrDownX = 0;
  let ptrDownY = 0;
  let ptrLastX = 0;
  let ptrLastY = 0;
  let ptrLastTimeMs = 0;
  let ptrDragged = false;
  let velYaw = 0;
  let velPitch = 0;

  let pinchActive = false;
  let pinchDist = 0;
  let pinchMidX = 0;
  let pinchMidY = 0;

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

  const isExperimentalFree = (): boolean => Boolean(overrides.experimentalFreeCamera);

  /** Target-centered genuine world-space spatial zoom along the camera-to-pivot axis. */
  const zoomTowardPivot = (deltaScroll: number): void => {
    camera.stopTravel();
    camera.stopInertia();
    const dx = camera.position.x - camera.pivot.x;
    const dy = camera.position.y - camera.pivot.y;
    const dz = camera.position.z - camera.pivot.z;
    const curDist = Math.max(0.25, Math.hypot(dx, dy, dz));
    const clampedDelta = clamp(deltaScroll, -320, 320);
    const factor = Math.exp(clampedDelta * 0.00145 * getZoomSens());

    const activeBody = trackedBodyId ? getBodyState(trackedBodyId) : null;
    const minDist = activeBody
      ? activeBody.relativeRadius * (activeBody.kind === 'star' ? 1.48 : 1.38)
      : Math.max(3.6, (lastStates[0]?.relativeRadius ?? 2.8) * 1.48);
    const maxDist = activeBody
      ? Math.max(180, activeBody.relativeRadius * 240)
      : 420;

    const nextDist = clamp(curDist * factor, minDist, maxDist);
    const inv = 1 / curDist;
    camera.position = {
      x: camera.pivot.x + dx * inv * nextDist,
      y: camera.pivot.y + dy * inv * nextDist,
      z: camera.pivot.z + dz * inv * nextDist,
    };
    camera.enforceClearance(lastStates);
  };

  /**
   * Silently updates the rotation pivot when the camera travels far away from a tracked body
   * (only used in experimental free camera mode; target-based mode keeps the target stable!).
   */
  const releaseDistantPivotIfNeeded = (): void => {
    if (!isExperimentalFree() || !trackedBodyId) return;
    const st = getBodyState(trackedBodyId);
    if (!st) return;
    const d = Math.hypot(
      camera.position.x - st.orbitalPosition.x,
      camera.position.y - st.orbitalPosition.y,
      camera.position.z - st.orbitalPosition.z,
    );
    const releaseDist = Math.max(22, st.relativeRadius * 16);
    if (d > releaseDist) {
      trackedBodyId = null;
      lastTrackedPos = null;
      pivotSource = 'system';
      // Gently hand pivot back to system center (does NOT move camera position or orientation!).
      camera.pivot = { x: 0, y: 0, z: 0 };
    }
  };

  const emitState = (): void => {
    if (!options.onStateChange) return;
    const sph = sphericalFromQuat(camera.orientation);
    const selState = getBodyState(selectedBodyId);
    const distToSelected = selState
      ? Math.hypot(
          camera.position.x - selState.orbitalPosition.x,
          camera.position.y - selState.orbitalPosition.y,
          camera.position.z - selState.orbitalPosition.z,
        )
      : null;
    const distToPivot = Math.hypot(
      camera.position.x - camera.pivot.x,
      camera.position.y - camera.pivot.y,
      camera.position.z - camera.pivot.z,
    );

    options.onStateChange({
      navigationMode: getNavigationMode(),
      pivotSource,
      selectedBodyId,
      trackedBodyId,
      focusedBodyId: selectedBodyId,
      hoveredBodyId,
      isTraveling: camera.isTraveling,
      distanceToSelected: distToSelected,
      distanceToPivot: distToPivot,
      timestampUtcMs: getEffectiveTimestamp(),
      isSimulatedTime: overrides.simulatedUtcMs != null,
      camera: {
        position: { ...camera.position },
        pivot: { ...camera.pivot },
        distanceFromOrigin: Math.hypot(camera.position.x, camera.position.y, camera.position.z),
        fovDeg: camera.fovDeg,
        azimuthDeg: sph.azimuthDeg,
        elevationDeg: sph.elevationDeg,
      },
      lastFrameMs: lastRenderCostMs,
      pointerDiag: camera.lastPointerDiag,
      surfaceDiag: surfaceRenderer.lastDiag,
      bodies: lastStates,
      loadingCount: pendingLoads.size,
    });
  };

  const scheduleFrame = (): void => {
    if (destroyed || isHidden || rafId !== 0) return;
    rafId = requestAnimationFrame(tick);
  };

  const loadPlanet = (body: CelestialBodyConfig): Promise<PlanetLodSet> => {
    const cached = lodCache.get(body.id);
    if (cached) return Promise.resolve(cached);
    const inflight = pendingLoads.get(body.id);
    if (inflight) return inflight;

    const task = (async (): Promise<PlanetLodSet> => {
      let data: WorldData;
      if (options.loadPlanetWorld) {
        data = await options.loadPlanetWorld(body);
      } else if (body.datasetModulePath) {
        const rel = body.datasetModulePath.startsWith('./')
          ? `../${body.datasetModulePath.slice(2)}`
          : body.datasetModulePath;
        const mod = (await import(/* @vite-ignore */ rel)) as { WORLD_DATA: WorldData };
        data = mod.WORLD_DATA;
      } else {
        throw new Error(`Missing datasetModulePath for ${body.id}`);
      }
      if (destroyed) throw new DOMException("Solar system was destroyed during loading.", "AbortError");
      const prepared = prepareWorld(data);
      const lodSet = buildPlanetLodSet(data, prepared);
      lodCache.set(body.id, lodSet);
      pendingLoads.delete(body.id);
      if (!destroyed) {
        scheduleFrame();
        emitState();
      }
      return lodSet;
    })().catch((err) => {
      pendingLoads.delete(body.id);
      throw err;
    });

    pendingLoads.set(body.id, task);
    return task;
  };

  const preloadSelectedPlanets = (): void => {
    for (const body of config.bodies) {
      if (body.kind === 'planet') {
        void loadPlanet(body).catch(() => {});
      }
    }
  };

  const resize = (): boolean => {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const nextDpr = Math.min(maxDpr, Math.max(1, window.devicePixelRatio || 1));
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
    if (!isExperimentalFree() || keysDown.size === 0) return false;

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

    trackedBodyId = null;
    lastTrackedPos = null;
    pivotSource = 'free';
    camera.stopTravel();
    camera.stopInertia();

    const boost = keysDown.has('ShiftLeft') || keysDown.has('ShiftRight') ? 2.5 : 1.0;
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
    camera.translateLocal(right * step, up * step, forward * step, lastStates, true);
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
    if (destroyed || cssWidth <= 0 || cssHeight <= 0) return false;
    const renderStart = performance.now();

    const nowUtc = getEffectiveTimestamp();
    lastStates = computeSystemState(config, nowUtc, overrides);

    // Keep tracked pivot locked to body's real UTC orbital motion (carrying camera along smoothly).
    const trackedState = trackedBodyId ? getBodyState(trackedBodyId) : null;
    if (trackedState && lastTrackedPos && !camera.isTraveling) {
      const dx = trackedState.orbitalPosition.x - lastTrackedPos.x;
      const dy = trackedState.orbitalPosition.y - lastTrackedPos.y;
      const dz = trackedState.orbitalPosition.z - lastTrackedPos.z;
      if (dx !== 0 || dy !== 0 || dz !== 0) {
        camera.position = {
          x: camera.position.x + dx,
          y: camera.position.y + dy,
          z: camera.position.z + dz,
        };
      }
      camera.pivot = { ...trackedState.orbitalPosition };
    }

    const dtSec = lastFrameMs > 0 ? (nowMs - lastFrameMs) * 0.001 : 1 / 60;
    const wasTraveling = camera.isTraveling;
    const keyMoved = stepKeyboardFlight(dtSec);
    const camMoved = camera.step(nowMs, dtSec, lastStates, getInertiaDecay());
    const keepGoing = keyMoved || camMoved;
    lastFrameMs = keepGoing ? nowMs : 0;

    const liveTracked = trackedBodyId ? getBodyState(trackedBodyId) : null;
    lastTrackedPos = liveTracked ? { ...liveTracked.orbitalPosition } : null;

    const basis = camera.buildBasis(cssWidth, cssHeight);

    ctx.fillStyle = config.background;
    ctx.fillRect(0, 0, cssWidth, cssHeight);
    starfield.draw(ctx, basis, cssWidth, cssHeight, getEffectiveStarfield());

    sceneRenderer.draw(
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
        nowMs,
      },
    );

    drawNavGizmos(basis);

    lastRenderCostMs = Number((performance.now() - renderStart).toFixed(2));
    if (wasTraveling && !camera.isTraveling) {
      emitState();
    }
    return keepGoing || surfaceRenderer.needsMoreWork;
  };

  const tick = (nowMs: number): void => {
    rafId = 0;
    if (destroyed || isHidden) return;
    if (drawFrame(nowMs)) {
      scheduleFrame();
    }
  };

  /**
   * Smoothly travels to a body and makes it the convenient rotation pivot upon arrival,
   * while STILL allowing unrestricted pointer-directed zooming and panning away anytime!
   */
  const focusBody = (id: string, focusOpts?: { track?: boolean }): void => {
    if (destroyed) return;
    const cfg = getBodyConfig(id);
    if (!cfg) return;

    const nowUtc = getEffectiveTimestamp();
    lastStates = computeSystemState(config, nowUtc, overrides);
    const st = getBodyState(id);
    if (!st) return;

    if (cfg.kind === 'planet') {
      void loadPlanet(cfg).catch(() => {});
    }

    selectedBodyId = id;
    // Hybrid default: focused body becomes the intuitive orbit pivot upon arrival!
    const engagePivot = focusOpts?.track !== false;
    trackedBodyId = engagePivot ? id : null;
    pivotSource = engagePivot ? 'tracked' : pivotSource;
    lastTrackedPos = trackedBodyId ? { ...st.orbitalPosition } : null;
    options.onBodySelect?.(cfg);

    const travelCfg = getEffectiveTravel();
    const endDist =
      cfg.kind === 'star'
        ? camera.distanceForBodyFit(st.relativeRadius, 0.54)
        : camera.distanceForBodyFit(st.relativeRadius, 0.72);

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
      endOffsetOrPos: endOffset,
      resolvedEndPos,
      endPivot: st.orbitalPosition,
      endOrientation,
      endFovDeg: config.defaultCamera.fovDeg,
      avoidStarRadius: Math.max(7.5, (lastStates[0]?.relativeRadius ?? 2.8) * 2.8),
    });

    emitState();
    scheduleFrame();
  };

  const selectBody = (id: string | null): void => {
    if (destroyed) return;
    selectedBodyId = id;
    if (id === null) {
      trackedBodyId = null;
      lastTrackedPos = null;
      pivotSource = 'system';
      camera.pivot = { x: 0, y: 0, z: 0 };
      options.onBodySelect?.(null);
    } else {
      options.onBodySelect?.(getBodyConfig(id));
    }
    emitState();
    scheduleFrame();
  };

  const setTracking = (bodyId: string | null): void => {
    if (destroyed) return;
    if (bodyId === null) {
      trackedBodyId = null;
      lastTrackedPos = null;
      pivotSource = 'system';
      // Changing pivot never moves the camera.
      camera.pivot = { x: 0, y: 0, z: 0 };
    } else {
      const cfg = getBodyConfig(bodyId);
      if (!cfg) return;
      trackedBodyId = bodyId;
      selectedBodyId = bodyId;
      pivotSource = 'tracked';
      const st = getBodyState(bodyId);
      if (st) {
        lastTrackedPos = { ...st.orbitalPosition };
        // Changing pivot never moves the camera.
        camera.pivot = { ...st.orbitalPosition };
      }
    }
    emitState();
    scheduleFrame();
  };

  const fitSystem = (): void => {
    if (destroyed) return;
    trackedBodyId = null;
    lastTrackedPos = null;
    selectedBodyId = null;
    pivotSource = 'system';
    hoveredBodyId = null;
    options.onBodySelect?.(null);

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
      durationMs: Math.round(travelCfg.durationMs * 0.92),
      easing: travelCfg.easing,
      endBodyId: null,
      endOffsetOrPos: endPos,
      resolvedEndPos: endPos,
      endPivot: { x: 0, y: 0, z: 0 },
      endOrientation: endQuat,
      endFovDeg: config.defaultCamera.fovDeg,
    });

    emitState();
    scheduleFrame();
  };

  // --- Hybrid pointer, pan, pinch, pointer-ray wheel & keyboard navigation ---

  const toLocal = (clientX: number, clientY: number): { x: number; y: number } => {
    const rect = canvas.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  const initPinch = (): void => {
    const iter = pointers.values();
    const p1 = iter.next().value;
    const p2 = iter.next().value;
    if (!p1 || !p2) return;
    pinchActive = true;
    activePointerId = null;
    pinchMidX = (p1.x + p2.x) * 0.5;
    pinchMidY = (p1.y + p2.y) * 0.5;
    pinchDist = Math.max(12, Math.hypot(p2.x - p1.x, p2.y - p1.y));
    camera.stopInertia();
    camera.stopTravel();
  };

  const handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  const handlePointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1 && e.button !== 2) return;

    camera.stopInertia();
    camera.stopTravel();

    const local = toLocal(e.clientX, e.clientY);
    pointers.set(e.pointerId, local);

    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic event fallback.
    }

    if (pointers.size === 1) {
      pinchActive = false;
      activePointerId = e.pointerId;
      // Right/Middle/Shift panning is only enabled in developer experimental free-camera mode.
      dragMode =
        isExperimentalFree() && (e.button === 1 || e.button === 2 || e.shiftKey)
          ? 'pan'
          : 'orbit';
      ptrDownX = local.x;
      ptrDownY = local.y;
      ptrLastX = local.x;
      ptrLastY = local.y;
      ptrLastTimeMs = e.timeStamp || performance.now();
      ptrDragged = false;
      velYaw = 0;
      velPitch = 0;
    } else if (pointers.size === 2) {
      initPinch();
      canvas.style.cursor = 'grabbing';
    }
  };

  const handlePointerMove = (e: PointerEvent): void => {
    const local = toLocal(e.clientX, e.clientY);
    const sample = pointers.get(e.pointerId);
    if (sample) {
      sample.x = local.x;
      sample.y = local.y;
    }

    // Two-finger touch pinch: target-centered zoom by default; midpoint pan+zoom in experimental mode.
    if (pinchActive && pointers.size >= 2) {
      const iter = pointers.values();
      const p1 = iter.next().value!;
      const p2 = iter.next().value!;
      const midX = (p1.x + p2.x) * 0.5;
      const midY = (p1.y + p2.y) * 0.5;
      const dist = Math.max(12, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      const basis = camera.buildBasis(cssWidth, cssHeight);

      if (isExperimentalFree()) {
        const panX = midX - pinchMidX;
        const panY = midY - pinchMidY;
        if (panX !== 0 || panY !== 0) {
          if (Math.hypot(panX, panY) > 1.5 && trackedBodyId !== null) {
            trackedBodyId = null;
            lastTrackedPos = null;
            pivotSource = 'free';
          }
          camera.panByPixels(panX, panY, basis, lastStates, getPanSens());
        }
      }

      const ratio = dist / pinchDist;
      if (Math.abs(ratio - 1) > 1e-4) {
        const deltaEq = -Math.log(ratio) / 0.00145;
        if (isExperimentalFree()) {
          camera.zoomAlongPointerRay(
            basis,
            midX,
            midY,
            deltaEq,
            lastStates,
            e.timeStamp || performance.now(),
            getZoomSens(),
          );
          releaseDistantPivotIfNeeded();
        } else {
          zoomTowardPivot(deltaEq);
        }
      }

      pinchMidX = midX;
      pinchMidY = midY;
      pinchDist = dist;
      scheduleFrame();
      return;
    }

    if (activePointerId === e.pointerId) {
      const now = e.timeStamp || performance.now();
      const dx = local.x - ptrLastX;
      const dy = local.y - ptrLastY;
      const dtMs = now - ptrLastTimeMs;

      if (!ptrDragged && Math.hypot(local.x - ptrDownX, local.y - ptrDownY) >= DRAG_CLICK_THRESHOLD_PX) {
        ptrDragged = true;
        hoveredBodyId = null;
        canvas.style.cursor = dragMode === 'pan' ? 'move' : 'grabbing';
      }

      if (ptrDragged && (dx !== 0 || dy !== 0)) {
        const basis = camera.buildBasis(cssWidth, cssHeight);
        if (dragMode === 'pan') {
          // Panning moves camera & pivot together so future orbiting rotates around the new region.
          if (trackedBodyId !== null) {
            trackedBodyId = null;
            lastTrackedPos = null;
          }
          pivotSource = 'free';
          camera.panByPixels(dx, dy, basis, lastStates, getPanSens());
        } else {
          // Left-drag / 1-finger drag ALWAYS orbits intuitively around the current rotation pivot!
          const scale = computeOrbitScaleFactor();
          const dYaw = -dx * 0.0055 * getRotSens() * scale;
          const dPitch = -dy * 0.0055 * getRotSens() * scale;
          camera.orbitAround(camera.pivot, dYaw, dPitch, lastStates);

          if (dtMs > 0.5 && dtMs < 120) {
            const dtSec = dtMs * 0.001;
            velYaw = velYaw * (1 - VELOCITY_SMOOTHING) + (dYaw / dtSec) * VELOCITY_SMOOTHING;
            velPitch = velPitch * (1 - VELOCITY_SMOOTHING) + (dPitch / dtSec) * VELOCITY_SMOOTHING;
          }
        }
        ptrLastX = local.x;
        ptrLastY = local.y;
        ptrLastTimeMs = now;
        scheduleFrame();
      }
      return;
    }

    const hit = sceneRenderer.hitTest(local.x, local.y);
    const nextHover = hit ? hit.id : null;
    if (nextHover !== hoveredBodyId) {
      hoveredBodyId = nextHover;
      canvas.style.cursor = nextHover ? 'pointer' : 'grab';
      scheduleFrame();
    }
  };

  const handlePointerUp = (e: PointerEvent): void => {
    if (!pointers.has(e.pointerId)) return;
    if (canvas.hasPointerCapture?.(e.pointerId)) {
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore.
      }
    }
    pointers.delete(e.pointerId);

    if (pinchActive) {
      if (pointers.size >= 2) {
        initPinch();
        return;
      }
      pinchActive = false;
      if (pointers.size === 1) {
        const [remId, rem] = pointers.entries().next().value!;
        activePointerId = remId;
        ptrLastX = rem.x;
        ptrLastY = rem.y;
        ptrLastTimeMs = e.timeStamp || performance.now();
        return;
      }
      activePointerId = null;
      canvas.style.cursor = 'grab';
      emitState();
      return;
    }

    if (e.pointerId !== activePointerId) return;
    const wasDragged = ptrDragged;
    const wasMode = dragMode;
    activePointerId = null;
    ptrDragged = false;

    const local = toLocal(e.clientX, e.clientY);
    if (!wasDragged && wasMode === 'orbit') {
      const hit = sceneRenderer.hitTest(local.x, local.y);
      if (hit) {
        // Single-click / tap initiates smooth guided travel & makes body the target!
        focusBody(hit.id, { track: true });
        return;
      }
    }

    const hit = sceneRenderer.hitTest(local.x, local.y);
    canvas.style.cursor = hit ? 'pointer' : 'grab';

    if (wasDragged) {
      if (wasMode === 'orbit') {
        const idleMs = (e.timeStamp || performance.now()) - ptrLastTimeMs;
        if (idleMs <= MAX_SAMPLE_IDLE_MS) {
          camera.launchAngularInertia(velYaw, velPitch);
          if (camera.isInertiaActive) {
            scheduleFrame();
          }
        }
      }
      emitState();
    }
  };

  const handlePointerLeave = (): void => {
    if (activePointerId !== null || hoveredBodyId === null) return;
    hoveredBodyId = null;
    canvas.style.cursor = 'grab';
    scheduleFrame();
  };

  /** Target-centered spatial zoom by default; pointer-directed ray zoom in experimental mode. */
  const handleWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const local = toLocal(e.clientX, e.clientY);
    let deltaY = e.deltaY;
    if (e.deltaMode === 1) deltaY *= 16;
    else if (e.deltaMode === 2) deltaY *= cssHeight || 600;
    if (e.ctrlKey) deltaY *= 2.4;

    if (isExperimentalFree()) {
      const basis = camera.buildBasis(cssWidth, cssHeight);
      camera.zoomAlongPointerRay(
        basis,
        local.x,
        local.y,
        deltaY,
        lastStates,
        e.timeStamp || performance.now(),
        getZoomSens(),
      );
      releaseDistantPivotIfNeeded();
    } else {
      zoomTowardPivot(deltaY);
    }

    scheduleFrame();
    emitState();
  };

  const handleDoubleClick = (e: MouseEvent): void => {
    const local = toLocal(e.clientX, e.clientY);
    const hit = sceneRenderer.hitTest(local.x, local.y);
    if (hit) {
      focusBody(hit.id, { track: true });
    } else {
      fitSystem();
    }
  };

  const handleKeyDown = (e: KeyboardEvent): void => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    if (
      e.code === 'KeyW' ||
      e.code === 'KeyA' ||
      e.code === 'KeyS' ||
      e.code === 'KeyD' ||
      e.code === 'KeyQ' ||
      e.code === 'KeyE' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight' ||
      e.code === 'ShiftLeft' ||
      e.code === 'ShiftRight'
    ) {
      keysDown.add(e.code);
      scheduleFrame();
    }
  };

  const handleKeyUp = (e: KeyboardEvent): void => {
    keysDown.delete(e.code);
  };

  const handleWindowBlur = (): void => {
    keysDown.clear();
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
      keysDown.clear();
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

  canvas.style.touchAction = 'none';
  canvas.style.cursor = 'grab';
  canvas.addEventListener('pointerdown', handlePointerDown);
  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('pointerup', handlePointerUp);
  canvas.addEventListener('pointercancel', handlePointerUp);
  canvas.addEventListener('pointerleave', handlePointerLeave);
  canvas.addEventListener('wheel', handleWheel, { passive: false });
  canvas.addEventListener('dblclick', handleDoubleClick);
  canvas.addEventListener('contextmenu', handleContextMenu);

  window.addEventListener('keydown', handleKeyDown);
  window.addEventListener('keyup', handleKeyUp);
  window.addEventListener('blur', handleWindowBlur);

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(canvas);
  }
  window.addEventListener('resize', handleResize);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  resize();
  const initAspect = cssWidth > 0 && cssHeight > 0 ? cssWidth / cssHeight : 1.6;
  if (initAspect < 0.8) {
    const d = config.defaultCamera.distance * 1.44;
    camera.position = { x: initBack.x * d, y: initBack.y * d, z: initBack.z * d };
  }
  drawFrame(performance.now());
  emitState();
  startSyncTimer();
  preloadSelectedPlanets();

  return {
    focusBody,
    selectBody,
    setTracking,
    fitSystem,

    resetCamera(): void {
      if (destroyed) return;
      selectedBodyId = null;
      trackedBodyId = null;
      pivotSource = 'system';
      lastTrackedPos = null;
      options.onBodySelect?.(null);
      camera.stopTravel();
      camera.stopInertia();
      const q = quatFromSpherical(
        config.defaultCamera.azimuthDeg * DEG_TO_RAD,
        config.defaultCamera.elevationDeg * DEG_TO_RAD,
      );
      const back = rotateVecByQuat(q, { x: 0, y: 0, z: 1 });
      const aspect = cssWidth > 0 && cssHeight > 0 ? cssWidth / cssHeight : 1.6;
      const d = aspect < 0.8 ? config.defaultCamera.distance * 1.44 : config.defaultCamera.distance;
      camera.orientation = q;
      camera.pivot = { x: 0, y: 0, z: 0 };
      camera.position = { x: back.x * d, y: back.y * d, z: back.z * d };
      camera.fovDeg = config.defaultCamera.fovDeg;
      scheduleFrame();
      emitState();
    },

    setCameraView(partial): void {
      if (destroyed) return;
      camera.stopTravel();
      camera.stopInertia();
      if (partial.position) {
        camera.position = { ...partial.position };
        camera.enforceClearance(lastStates);
      }
      if (partial.azimuthDeg !== undefined || partial.elevationDeg !== undefined || partial.distance !== undefined) {
        const cur = sphericalFromQuat(camera.orientation);
        camera.setSphericalAroundPivot(
          partial.azimuthDeg ?? cur.azimuthDeg,
          partial.elevationDeg ?? cur.elevationDeg,
          partial.distance,
          false,
        );
        camera.enforceClearance(lastStates);
      }
      if (partial.fovDeg !== undefined) {
        camera.fovDeg = clamp(partial.fovDeg, 20, 68);
      }
      scheduleFrame();
      emitState();
    },

    setOverrides(next: SolarTuningOverrides): void {
      if (destroyed) return;
      overrides = cloneOverrides(next);
      scheduleFrame();
      emitState();
    },

    getOverrides(): SolarTuningOverrides {
      return cloneOverrides(overrides);
    },

    resetOverrides(): void {
      if (destroyed) return;
      overrides = {};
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

    getState(): SolarSystemStateSnapshot {
      const sph = sphericalFromQuat(camera.orientation);
      const selState = getBodyState(selectedBodyId);
      const distToSelected = selState
        ? Math.hypot(
            camera.position.x - selState.orbitalPosition.x,
            camera.position.y - selState.orbitalPosition.y,
            camera.position.z - selState.orbitalPosition.z,
          )
        : null;
      const distToPivot = Math.hypot(
        camera.position.x - camera.pivot.x,
        camera.position.y - camera.pivot.y,
        camera.position.z - camera.pivot.z,
      );

      return {
        navigationMode: getNavigationMode(),
        pivotSource,
        selectedBodyId,
        trackedBodyId,
        focusedBodyId: selectedBodyId,
        hoveredBodyId,
        isTraveling: camera.isTraveling,
        distanceToSelected: distToSelected,
        distanceToPivot: distToPivot,
        timestampUtcMs: getEffectiveTimestamp(),
        isSimulatedTime: overrides.simulatedUtcMs != null,
        camera: {
          position: { ...camera.position },
          pivot: { ...camera.pivot },
          distanceFromOrigin: Math.hypot(camera.position.x, camera.position.y, camera.position.z),
          fovDeg: camera.fovDeg,
          azimuthDeg: sph.azimuthDeg,
          elevationDeg: sph.elevationDeg,
        },
        lastFrameMs: lastRenderCostMs,
        pointerDiag: camera.lastPointerDiag,
        surfaceDiag: surfaceRenderer.lastDiag,
        bodies:
          lastStates.length > 0
            ? lastStates
            : computeSystemState(config, getEffectiveTimestamp(), overrides),
        loadingCount: pendingLoads.size,
      };
    },

    getSunDirectionCamera(bodyId: string): Vec3 | null {
      const proj = sceneRenderer.projectedBodies.find((b) => b.config.id === bodyId);
      return proj ? { ...proj.sunDirCamera } : null;
    },

    resize: handleResize,

    render(): void {
      scheduleFrame();
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      keysDown.clear();
      stopSyncTimer();
      camera.stopTravel();
      camera.stopInertia();
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      starRenderer.destroy();
      lightingShader.destroy();
      surfaceRenderer.destroy();
      starfield.destroy();
      lodCache.clear();
      pendingLoads.clear();

      canvas.removeEventListener('pointerdown', handlePointerDown);
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerup', handlePointerUp);
      canvas.removeEventListener('pointercancel', handlePointerUp);
      canvas.removeEventListener('pointerleave', handlePointerLeave);
      canvas.removeEventListener('wheel', handleWheel);
      canvas.removeEventListener('dblclick', handleDoubleClick);
      canvas.removeEventListener('contextmenu', handleContextMenu);

      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleWindowBlur);

      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      canvas.style.touchAction = '';
      canvas.style.cursor = '';
    },
  };
}

function cloneOverrides(src?: SolarTuningOverrides): SolarTuningOverrides {
  if (!src) return {};
  const out: SolarTuningOverrides = {};
  if (src.showAxisIndicator !== undefined) out.showAxisIndicator = src.showAxisIndicator;
  if (src.showNavGizmos !== undefined) out.showNavGizmos = src.showNavGizmos;
  if (src.experimentalFreeCamera !== undefined) out.experimentalFreeCamera = src.experimentalFreeCamera;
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
