import {
  clamp,
  crossVec3,
  DEG_TO_RAD,
  lenVec3,
  lerpVec3,
  mat3FromQuat,
  mulQuat,
  normalizeQuat,
  normalizeVec3,
  quatFromAxisAngle,
  quatFromSpherical,
  rotateVecByQuat,
  slerpQuat,
  subVec3,
  transposeMat3,
} from './orbit-math.js';
import type {
  Camera3DState,
  CelestialBodyState,
  Mat3,
  PointerNavDiagnostics,
  Quat,
  TravelEasing,
  Vec3,
} from './types.js';

export interface CameraProjectionPoint {
  screenX: number;
  screenY: number;
  /** Depth along camera forward axis (+ = in front of camera). */
  depth: number;
  /** True Euclidean distance from camera position to point. */
  dist: number;
}

export interface CameraFrameBasis {
  readonly camPos: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly back: Vec3;
  readonly forward: Vec3;
  /** Maps world-space vector into camera-local space (+X right, +Y up, +Z toward viewer). */
  readonly worldToCam: Mat3;
  readonly focalPx: number;
  readonly halfW: number;
  readonly halfH: number;
}

export interface GuidedTravelPlan {
  active: boolean;
  startTimeMs: number;
  durationMs: number;
  easing: TravelEasing;
  startPos: Vec3;
  startPivot: Vec3;
  startOrientation: Quat;
  startFovDeg: number;
  endBodyId: string | null;
  /** Destination camera offset relative to `endBodyId` (or absolute world position when `endBodyId === null`). */
  endOffsetOrPos: Vec3;
  /** Destination rotation pivot (absolute world position when `endBodyId === null`; otherwise live body pos). */
  endPivotFallback: Vec3;
  endOrientation: Quat;
  endFovDeg: number;
  /** Smooth perpendicular deflection so cross-system hops curve gracefully around xensenx. */
  arcLift: Vec3;
}

export interface PointerZoomResult {
  readonly diag: PointerNavDiagnostics;
  readonly movedDist: number;
}

const MAX_WORLD_DISTANCE = 680;
const NEAR_PLANE = 0.12;
const MIN_CLEARANCE_FACTOR = 1.18;

/**
 * Independent, free-space unit-quaternion 3D camera.
 *
 * Unlike a target-locked orbit camera, `position`, `orientation`, and `fovDeg`
 * exist independently anywhere in heliocentric world space. Body selection,
 * guided travel, and optional body-relative tracking are strictly separated.
 */
export class SpatialCamera {
  public position: Vec3;
  public orientation: Quat;
  /** World-space rotation pivot — governs left-drag orbiting ONLY, never restricts pointer zoom! */
  public pivot: Vec3;
  public fovDeg: number;

  // Inertial angular velocity (camera-local yaw/pitch, rad/s)
  private velYaw = 0;
  private velPitch = 0;
  private inertiaActive = false;

  // Guided camera travel state
  private travel: GuidedTravelPlan = {
    active: false,
    startTimeMs: 0,
    durationMs: 1100,
    easing: 'quint-in-out',
    startPos: { x: 0, y: 0, z: 0 },
    startPivot: { x: 0, y: 0, z: 0 },
    startOrientation: { x: 0, y: 0, z: 0, w: 1 },
    startFovDeg: 40,
    endBodyId: null,
    endOffsetOrPos: { x: 0, y: 0, z: 150 },
    endPivotFallback: { x: 0, y: 0, z: 0 },
    endOrientation: { x: 0, y: 0, z: 0, w: 1 },
    endFovDeg: 40,
    arcLift: { x: 0, y: 0, z: 0 },
  };

  // Smooth pointer-zoom session memory (prevents sudden depth jumps crossing a planet).
  private zoomSessionMs = 0;
  private zoomSessionRefDepth = 120;
  private zoomSessionRay: Vec3 | null = null;
  public lastPointerDiag: PointerNavDiagnostics | null = null;
  public lastPointerWorldDest: Vec3 | null = null;

  private readonly reducedMotionQuery: MediaQueryList | null;

  constructor(initial: Camera3DState, respectReducedMotion = true) {
    this.position = { ...initial.position };
    this.orientation = normalizeQuat(initial.orientation);
    this.pivot = { ...initial.pivot };
    this.fovDeg = clamp(initial.fovDeg, 20, 68);

    this.reducedMotionQuery =
      respectReducedMotion && typeof window !== 'undefined' && window.matchMedia
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
  }

  get isTraveling(): boolean {
    return this.travel.active;
  }

  get isInertiaActive(): boolean {
    return this.inertiaActive;
  }

  get isAnimating(): boolean {
    return this.travel.active || this.inertiaActive;
  }

  get prefersReducedMotion(): boolean {
    return Boolean(this.reducedMotionQuery?.matches);
  }

  /** Builds the world-to-camera basis for the current viewport size. */
  buildBasis(width: number, height: number): CameraFrameBasis {
    const camToWorld = mat3FromQuat(this.orientation);
    const right: Vec3 = { x: camToWorld.m00, y: camToWorld.m10, z: camToWorld.m20 };
    const up: Vec3 = { x: camToWorld.m01, y: camToWorld.m11, z: camToWorld.m21 };
    const back: Vec3 = { x: camToWorld.m02, y: camToWorld.m12, z: camToWorld.m22 };
    const forward: Vec3 = { x: -back.x, y: -back.y, z: -back.z };

    const halfW = width * 0.5;
    const halfH = height * 0.5;
    const tanHalf = Math.tan(this.fovDeg * 0.5 * DEG_TO_RAD);
    const focalPx = Math.min(width, height) * 0.5 / Math.max(0.1, tanHalf);

    return {
      camPos: { ...this.position },
      right,
      up,
      back,
      forward,
      worldToCam: transposeMat3(camToWorld),
      focalPx,
      halfW,
      halfH,
    };
  }

  /** Projects a world-space point into 2D screen coordinates. Returns false if behind near plane. */
  project(basis: CameraFrameBasis, p: Vec3, out?: CameraProjectionPoint): boolean {
    const rx = p.x - basis.camPos.x;
    const ry = p.y - basis.camPos.y;
    const rz = p.z - basis.camPos.z;

    const depth = rx * basis.forward.x + ry * basis.forward.y + rz * basis.forward.z;
    const dist = Math.hypot(rx, ry, rz);

    if (out) {
      out.depth = depth;
      out.dist = dist;
    }
    if (depth <= NEAR_PLANE) return false;

    const cx = rx * basis.right.x + ry * basis.right.y + rz * basis.right.z;
    const cy = rx * basis.up.x + ry * basis.up.y + rz * basis.up.z;
    const inv = basis.focalPx / depth;

    if (out) {
      out.screenX = basis.halfW + cx * inv;
      out.screenY = basis.halfH - cy * inv;
    }
    return true;
  }

  /** Exact screen-to-world unit ray passing through canvas-local `(sx, sy)`. */
  screenRay(basis: CameraFrameBasis, sx: number, sy: number): Vec3 {
    const ndcX = (sx - basis.halfW) / basis.focalPx;
    const ndcY = (basis.halfH - sy) / basis.focalPx;
    return normalizeVec3(
      basis.forward.x + basis.right.x * ndcX + basis.up.x * ndcY,
      basis.forward.y + basis.right.y * ndcX + basis.up.y * ndcY,
      basis.forward.z + basis.right.z * ndcX + basis.up.z * ndcY,
    );
  }

  /** Exact perspective apparent disk radius (CSS px) of a sphere of radius `R` at camera distance `dist`. */
  sphereScreenRadius(basis: CameraFrameBasis, worldRadius: number, dist: number): number {
    if (dist <= worldRadius * 1.005) {
      return basis.focalPx * 10;
    }
    return (basis.focalPx * worldRadius) / Math.sqrt(dist * dist - worldRadius * worldRadius);
  }

  /** Distance at which a sphere of radius `R` fills `fillRatio` of the smaller viewport dimension. */
  distanceForBodyFit(bodyRadius: number, fillRatio: number, fovDeg = this.fovDeg): number {
    const tanHalf = Math.tan(fovDeg * 0.5 * DEG_TO_RAD);
    const sinTheta = clamp(fillRatio * tanHalf, 0.01, 0.92);
    return bodyRadius / Math.sin(Math.atan(sinTheta));
  }

  /**
   * Resolves a stable reference distance along a world ray for predictable pointer-directed flight.
   * Priority:
   *   1. Direct ray intersection with any celestial sphere (using actual surface hit distance).
   *   2. Intersection with the ecliptic plane (y = 0) when pointing forward within [4, 340] units.
   *   3. Smooth fallback derived from camera distance to origin (never snaps to zero or infinity).
   */
  resolveRayTarget(
    rayDir: Vec3,
    bodies: readonly CelestialBodyState[],
  ): { refDepth: number; hitSource: 'body' | 'ecliptic' | 'fallback'; hitBodyId: string | null } {
    const ox = this.position.x;
    const oy = this.position.y;
    const oz = this.position.z;

    let bestT = Infinity;
    let bestId: string | null = null;

    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      const cx = b.orbitalPosition.x - ox;
      const cy = b.orbitalPosition.y - oy;
      const cz = b.orbitalPosition.z - oz;
      const bProj = cx * rayDir.x + cy * rayDir.y + cz * rayDir.z;
      if (bProj <= 0) continue;

      const cSq = cx * cx + cy * cy + cz * cz;
      const dSq = cSq - bProj * bProj;
      // Generous grazing pickup radius makes aiming near a distant planet feel forgiving.
      const rPick = b.relativeRadius * 1.45;
      if (dSq > rPick * rPick) continue;

      const hitT = Math.max(b.relativeRadius * 0.4, bProj - Math.sqrt(Math.max(0, rPick * rPick - dSq)));
      if (hitT < bestT) {
        bestT = hitT;
        bestId = b.id;
      }
    }

    if (bestId !== null && Number.isFinite(bestT)) {
      return { refDepth: clamp(bestT, 1.5, 420), hitSource: 'body', hitBodyId: bestId };
    }

    // Ecliptic plane intersection (y = 0).
    if (Math.abs(rayDir.y) > 0.04) {
      const tPlane = -oy / rayDir.y;
      if (tPlane > 4 && tPlane < 340) {
        return { refDepth: tPlane, hitSource: 'ecliptic', hitBodyId: null };
      }
    }

    // Smooth fallback proportional to distance from system center (bounded comfortably for interstellar roaming).
    const distOrigin = Math.hypot(ox, oy, oz);
    return {
      refDepth: clamp(distOrigin * 0.72, 16, 260),
      hitSource: 'fallback',
      hitBodyId: null,
    };
  }

  /**
   * Translates the camera directly along the screen-to-world pointer ray.
   * Works identically regardless of which celestial body is selected or tracked!
   *
   * Positive `deltaScroll` zooms OUT (moves backward along ray); negative zooms IN.
   */
  zoomAlongPointerRay(
    basis: CameraFrameBasis,
    sx: number,
    sy: number,
    deltaScroll: number,
    bodies: readonly CelestialBodyState[],
    nowMs: number,
    sensitivity = 1.0,
  ): PointerZoomResult {
    this.stopTravel();

    const freshRay = this.screenRay(basis, sx, sy);
    const resolved = this.resolveRayTarget(freshRay, bodies);

    // Keep continuous scroll gestures smooth & jump-free when sweeping near planet edges.
    let refDepth: number;
    let rayDir: Vec3;
    if (nowMs - this.zoomSessionMs < 360 && this.zoomSessionRay !== null) {
      // Gently blend toward updated depth instead of snapping abruptly.
      refDepth = this.zoomSessionRefDepth * 0.72 + resolved.refDepth * 0.28;
      // Follow fresh pointer ray smoothly.
      rayDir = freshRay;
    } else {
      refDepth = resolved.refDepth;
      rayDir = freshRay;
    }

    this.zoomSessionMs = nowMs;
    this.zoomSessionRefDepth = refDepth;
    this.zoomSessionRay = rayDir;

    // Exponential dolly distance along ray (smooth & reversible at every scale).
    const rate = 0.00165 * clamp(sensitivity, 0.25, 3.0);
    const clampedDelta = clamp(deltaScroll, -320, 320);
    const rawStep = refDepth * (1 - Math.exp(clampedDelta * rate));
    // Note: wheel deltaY < 0 = zoom IN (+rayDir); deltaY > 0 = zoom OUT (-rayDir).
    const maxStep = Math.max(0.4, refDepth * 0.65);
    const step = clamp(rawStep, -maxStep, maxStep);

    this.position = {
      x: this.position.x + rayDir.x * step,
      y: this.position.y + rayDir.y * step,
      z: this.position.z + rayDir.z * step,
    };

    this.enforceClearance(bodies);
    // Keep session depth coherent after moving forward/backward.
    this.zoomSessionRefDepth = clamp(this.zoomSessionRefDepth - step, 1.8, 360);

    const diag: PointerNavDiagnostics = {
      screenX: Math.round(sx),
      screenY: Math.round(sy),
      rayDir,
      hitSource: resolved.hitSource,
      hitBodyId: resolved.hitBodyId,
      refDepth,
      lastStepDist: step,
    };
    this.lastPointerDiag = diag;
    this.lastPointerWorldDest = {
      x: this.position.x + rayDir.x * Math.max(2, refDepth - step),
      y: this.position.y + rayDir.y * Math.max(2, refDepth - step),
      z: this.position.z + rayDir.z * Math.max(2, refDepth - step),
    };

    return { diag, movedDist: Math.abs(step) };
  }

  /** Rotates camera look orientation freely in its own local space (head-turn / steering). */
  lookBy(deltaYawRad: number, deltaPitchRad: number): void {
    this.stopTravel();
    const qYaw = quatFromAxisAngle({ x: 0, y: 1, z: 0 }, deltaYawRad);
    const qPitch = quatFromAxisAngle({ x: 1, y: 0, z: 0 }, deltaPitchRad);
    this.orientation = normalizeQuat(mulQuat(this.orientation, mulQuat(qYaw, qPitch)));
  }

  /**
   * Orbits camera position & orientation smoothly around an explicit tracked body center.
   * Only invoked when the user has explicitly engaged body-relative tracking mode!
   */
  orbitAround(
    center: Vec3,
    deltaYawRad: number,
    deltaPitchRad: number,
    bodies: readonly CelestialBodyState[],
  ): void {
    this.stopTravel();
    const offset = subVec3(this.position, center);
    const dist = Math.max(0.5, lenVec3(offset));

    const qYaw = quatFromAxisAngle({ x: 0, y: 1, z: 0 }, deltaYawRad);
    const qPitch = quatFromAxisAngle({ x: 1, y: 0, z: 0 }, deltaPitchRad);
    this.orientation = normalizeQuat(mulQuat(this.orientation, mulQuat(qYaw, qPitch)));

    const back = rotateVecByQuat(this.orientation, { x: 0, y: 0, z: 1 });
    this.position = {
      x: center.x + back.x * dist,
      y: center.y + back.y * dist,
      z: center.z + back.z * dist,
    };
    this.enforceClearance(bodies);
  }

  /** Translates camera (and optionally rotation pivot together) in camera-local axes. */
  translateLocal(
    rightAmt: number,
    upAmt: number,
    forwardAmt: number,
    bodies: readonly CelestialBodyState[],
    movePivot = true,
  ): void {
    this.stopTravel();
    const right = rotateVecByQuat(this.orientation, { x: 1, y: 0, z: 0 });
    const up = rotateVecByQuat(this.orientation, { x: 0, y: 1, z: 0 });
    const forward = rotateVecByQuat(this.orientation, { x: 0, y: 0, z: -1 });

    const dx = right.x * rightAmt + up.x * upAmt + forward.x * forwardAmt;
    const dy = right.y * rightAmt + up.y * upAmt + forward.y * forwardAmt;
    const dz = right.z * rightAmt + up.z * upAmt + forward.z * forwardAmt;

    this.position = {
      x: this.position.x + dx,
      y: this.position.y + dy,
      z: this.position.z + dz,
    };
    if (movePivot) {
      this.pivot = {
        x: this.pivot.x + dx,
        y: this.pivot.y + dy,
        z: this.pivot.z + dz,
      };
    }
    this.enforceClearance(bodies);
  }

  /** Pans camera AND pivot together in the screen-aligned (right, up) plane. */
  panByPixels(
    dxPx: number,
    dyPx: number,
    basis: CameraFrameBasis,
    bodies: readonly CelestialBodyState[],
    sensitivity = 1.0,
  ): void {
    this.stopTravel();
    const pivotDist = Math.hypot(
      this.position.x - this.pivot.x,
      this.position.y - this.pivot.y,
      this.position.z - this.pivot.z,
    );
    const { refDepth } = this.resolveRayTarget(basis.forward, bodies);
    const scaleDepth = Math.min(refDepth, Math.max(2.5, pivotDist));
    const worldPerPx = (scaleDepth / Math.max(1, basis.focalPx)) * clamp(sensitivity, 0.25, 3.0);
    this.translateLocal(-dxPx * worldPerPx, dyPx * worldPerPx, 0, bodies, true);
  }

  /** Sets spherical orientation around current pivot (or origin when `aroundOrigin` is true). */
  setSphericalAroundPivot(azimuthDeg: number, elevationDeg: number, dist?: number, aroundOrigin = false): void {
    this.stopTravel();
    this.stopInertia();
    const center = aroundOrigin ? { x: 0, y: 0, z: 0 } : this.pivot;
    if (aroundOrigin) this.pivot = { x: 0, y: 0, z: 0 };
    const d = dist ?? Math.max(2.5, Math.hypot(this.position.x - center.x, this.position.y - center.y, this.position.z - center.z));
    this.orientation = quatFromSpherical(azimuthDeg * DEG_TO_RAD, elevationDeg * DEG_TO_RAD);
    const back = rotateVecByQuat(this.orientation, { x: 0, y: 0, z: 1 });
    this.position = {
      x: center.x + back.x * d,
      y: center.y + back.y * d,
      z: center.z + back.z * d,
    };
  }

  /** Ensures the camera never penetrates any celestial surface or escapes numerical precision bounds. */
  enforceClearance(bodies: readonly CelestialBodyState[]): void {
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      const dx = this.position.x - b.orbitalPosition.x;
      const dy = this.position.y - b.orbitalPosition.y;
      const dz = this.position.z - b.orbitalPosition.z;
      const dist = Math.hypot(dx, dy, dz);
      const minR = b.relativeRadius * MIN_CLEARANCE_FACTOR;
      if (dist < minR) {
        const n = dist > 1e-6 ? { x: dx / dist, y: dy / dist, z: dz / dist } : { x: 0, y: 0, z: 1 };
        this.position = {
          x: b.orbitalPosition.x + n.x * minR,
          y: b.orbitalPosition.y + n.y * minR,
          z: b.orbitalPosition.z + n.z * minR,
        };
      }
    }

    const rWorld = Math.hypot(this.position.x, this.position.y, this.position.z);
    if (rWorld > MAX_WORLD_DISTANCE) {
      const s = MAX_WORLD_DISTANCE / rWorld;
      this.position = {
        x: this.position.x * s,
        y: this.position.y * s,
        z: this.position.z * s,
      };
    }
  }

  launchAngularInertia(velYaw: number, velPitch: number): void {
    if (this.prefersReducedMotion) return;
    const speed = Math.hypot(velYaw, velPitch);
    if (speed < 0.035) return;
    const maxSpeed = 6.0;
    const s = speed > maxSpeed ? maxSpeed / speed : 1;
    this.velYaw = velYaw * s;
    this.velPitch = velPitch * s;
    this.inertiaActive = true;
  }

  stopInertia(): void {
    this.inertiaActive = false;
    this.velYaw = 0;
    this.velPitch = 0;
  }

  stopTravel(): void {
    this.travel.active = false;
  }

  /**
   * Starts a smooth, interruptible guided camera journey in continuous 3D world space.
   * When `endBodyId` is provided, `endOffsetOrPos` is treated as an offset relative to the
   * moving body's live world position so arrival is always exact.
   */
  startTravel(options: {
    nowMs: number;
    durationMs: number;
    easing: TravelEasing;
    endBodyId: string | null;
    endOffsetOrPos: Vec3;
    resolvedEndPos: Vec3;
    endPivot: Vec3;
    endOrientation: Quat;
    endFovDeg: number;
    avoidStarRadius?: number;
  }): boolean {
    this.stopInertia();

    if (this.prefersReducedMotion || options.durationMs <= 0) {
      this.travel.active = false;
      this.position = { ...options.resolvedEndPos };
      this.pivot = { ...options.endPivot };
      this.orientation = normalizeQuat(options.endOrientation);
      this.fovDeg = options.endFovDeg;
      return false;
    }

    // Gentle perpendicular detour when the flight path passes close through the central star.
    let arcLift: Vec3 = { x: 0, y: 0, z: 0 };
    const chord = subVec3(options.resolvedEndPos, this.position);
    const chordLen = lenVec3(chord);
    const avoidR = options.avoidStarRadius ?? 6.8;
    if (chordLen > 10 && options.endBodyId !== 'xensenx') {
      const inv = 1 / chordLen;
      const dx = chord.x * inv;
      const dy = chord.y * inv;
      const dz = chord.z * inv;
      const tClosest = clamp(-(this.position.x * dx + this.position.y * dy + this.position.z * dz), 0, chordLen);
      const cx = this.position.x + dx * tClosest;
      const cy = this.position.y + dy * tClosest;
      const cz = this.position.z + dz * tClosest;
      const dStar = Math.hypot(cx, cy, cz);
      if (dStar < avoidR) {
        const upAxis: Vec3 = { x: 0, y: 1, z: 0 };
        let side = crossVec3({ x: dx, y: dy, z: dz }, upAxis);
        const sLen = lenVec3(side);
        side = sLen > 0.1 ? { x: side.x / sLen, y: side.y / sLen, z: side.z / sLen } : upAxis;
        const mag = (avoidR - dStar) * 1.5 + 3.5;
        arcLift = {
          x: side.x * mag,
          y: Math.min(8, mag * 0.45),
          z: side.z * mag,
        };
      }
    }

    this.travel = {
      active: true,
      startTimeMs: options.nowMs,
      durationMs: options.durationMs,
      easing: options.easing,
      startPos: { ...this.position },
      startPivot: { ...this.pivot },
      startOrientation: { ...this.orientation },
      startFovDeg: this.fovDeg,
      endBodyId: options.endBodyId,
      endOffsetOrPos: { ...options.endOffsetOrPos },
      endPivotFallback: { ...options.endPivot },
      endOrientation: normalizeQuat(options.endOrientation),
      endFovDeg: options.endFovDeg,
      arcLift,
    };
    return true;
  }

  /** Advances active guided travel and/or inertial orbital motion around the current pivot. */
  step(
    nowMs: number,
    dtSec: number,
    bodies: readonly CelestialBodyState[],
    inertiaDecaySeconds = 0.28,
  ): boolean {
    let keepGoing = false;
    const dt = Math.min(dtSec, 0.05);

    if (this.travel.active) {
      const tr = this.travel;
      const raw = clamp((nowMs - tr.startTimeMs) / Math.max(1, tr.durationMs), 0, 1);
      const t = applyEasing(raw, tr.easing);

      let endPos = tr.endOffsetOrPos;
      let endPivot = tr.endPivotFallback;
      if (tr.endBodyId) {
        const b = bodies.find((x) => x.id === tr.endBodyId);
        if (b) {
          endPivot = b.orbitalPosition;
          endPos = {
            x: b.orbitalPosition.x + tr.endOffsetOrPos.x,
            y: b.orbitalPosition.y + tr.endOffsetOrPos.y,
            z: b.orbitalPosition.z + tr.endOffsetOrPos.z,
          };
        }
      }

      const bump = 4 * t * (1 - t);
      const basePos = lerpVec3(tr.startPos, endPos, t);
      this.position = {
        x: basePos.x + tr.arcLift.x * bump,
        y: basePos.y + tr.arcLift.y * bump,
        z: basePos.z + tr.arcLift.z * bump,
      };
      this.pivot = lerpVec3(tr.startPivot, endPivot, t);
      this.orientation = slerpQuat(tr.startOrientation, tr.endOrientation, t);
      this.fovDeg = tr.startFovDeg + (tr.endFovDeg - tr.startFovDeg) * t;
      this.enforceClearance(bodies);

      if (raw >= 1) {
        this.travel.active = false;
        this.position = { ...endPos };
        this.pivot = { ...endPivot };
        this.orientation = tr.endOrientation;
        this.fovDeg = tr.endFovDeg;
      } else {
        keepGoing = true;
      }
      return keepGoing;
    }

    if (this.inertiaActive) {
      const decay = Math.exp(-dt / clamp(inertiaDecaySeconds, 0.06, 1.0));
      this.velYaw *= decay;
      this.velPitch *= decay;

      const angSpeed = Math.hypot(this.velYaw, this.velPitch);
      if (angSpeed >= 0.01) {
        this.orbitAround(this.pivot, this.velYaw * dt, this.velPitch * dt, bodies);
        keepGoing = true;
      } else {
        this.velYaw = 0;
        this.velPitch = 0;
        this.inertiaActive = false;
      }
    }

    return keepGoing;
  }
}

function applyEasing(t: number, easing: TravelEasing): number {
  switch (easing) {
    case 'cubic-out':
      return 1 - Math.pow(1 - t, 3);
    case 'expo-out':
      return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
    case 'quint-in-out':
    default:
      return t < 0.5 ? 16 * t * t * t * t * t : 1 - Math.pow(-2 * t + 2, 5) / 2;
  }
}
