import {
  addVec3,
  clamp,
  DEG_TO_RAD,
  dotVec3,
  lenVec3,
  lerpVec3,
  mat3FromQuat,
  mulQuat,
  normalizeQuat,
  normalizeVec3,
  quatFromAxisAngle,
  quatFromSpherical,
  rotateVecByQuat,
  scaleVec3,
  slerpQuat,
  subVec3,
  transposeMat3,
} from './orbit-math.js';
import { recoverClearance, sweepClearance, sweepMovingBodies } from './clearance.js';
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

interface GuidedTravelPlan {
  startTimeMs: number;
  durationMs: number;
  easing: TravelEasing;
  startPivot: Vec3;
  startOrientation: Quat;
  startFovDeg: number;
  endBodyId: string | null;
  /** Destination rotation pivot (absolute world position when `endBodyId === null`; otherwise live body pos). */
  endPivotFallback: Vec3;
  endOrientation: Quat;
  endFovDeg: number;
  path: readonly Vec3[];
  progress: number;
}

const NEAR_PLANE = 0.12;
const TRAVEL_SEGMENTS = 12;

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
  private travel: GuidedTravelPlan | null = null;
  didArrive = false;
  public lastPointerDiag: PointerNavDiagnostics | null = null;
  public lastPointerWorldDest: Vec3 | null = null;

  readonly reducedMotionQuery: MediaQueryList | null;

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
    return this.travel !== null;
  }

  get isInertiaActive(): boolean {
    return this.inertiaActive;
  }

  get isAnimating(): boolean {
    return this.isTraveling || this.inertiaActive;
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

  /** Wheel and pinch preserve the bearing of the same world-space anchor. */
  zoomAt(
    basis: CameraFrameBasis,
    from: { x: number; y: number },
    to: { x: number; y: number },
    deltaScroll: number,
    bodies: readonly CelestialBodyState[],
    options: { sensitivity?: number; movePivot?: boolean; depth?: number } = {},
  ): number {
    const ray = this.screenRay(basis, from.x, from.y);
    const nextRay = from.x === to.x && from.y === to.y ? ray : this.screenRay(basis, to.x, to.y);
    const resolved = this.resolveRayTarget(ray, bodies);
    const depth = options.depth ?? resolved.refDepth;
    const factor = Math.exp(clamp(deltaScroll, -320, 320) * 0.00165 * clamp(options.sensitivity ?? 1, 0.25, 3));
    const anchor = addVec3(this.position, scaleVec3(ray, depth));
    const pan = scaleVec3(subVec3(ray, nextRay), depth);
    const delta = addVec3(pan, scaleVec3(nextRay, depth * (1 - factor)));
    const fraction = this.moveTo(addVec3(this.position, delta), bodies);
    if (options.movePivot) this.pivot = addVec3(this.pivot, scaleVec3(pan, fraction));
    this.lastPointerDiag = {
      ...resolved,
      refDepth: depth,
      screenX: Math.round(to.x),
      screenY: Math.round(to.y),
      rayDir: nextRay,
      lastStepDist: depth * (1 - factor) * fraction,
    };
    this.lastPointerWorldDest = anchor;
    return fraction === 1 ? depth * factor : Math.max(NEAR_PLANE, dotVec3(subVec3(anchor, this.position), nextRay));
  }

  /** Apply the same world rotation to the existing pivot offset and camera basis. */
  orbitAround(center: Vec3, deltaYawRad: number, deltaPitchRad: number, bodies: readonly CelestialBodyState[]): void {
    if (!Number.isFinite(deltaYawRad) || !Number.isFinite(deltaPitchRad)) return;
    const angle = Math.hypot(deltaYawRad, deltaPitchRad);
    if (angle === 0) return;
    const scale = Math.min(1, 0.6 / angle);
    const yaw = quatFromAxisAngle({ x: 0, y: 1, z: 0 }, deltaYawRad * scale);
    const pitch = quatFromAxisAngle({ x: 1, y: 0, z: 0 }, deltaPitchRad * scale);
    const old = this.orientation;
    const next = normalizeQuat(mulQuat(old, mulQuat(yaw, pitch)));
    const offset = subVec3(this.position, center);
    const local = rotateVecByQuat({ x: -old.x, y: -old.y, z: -old.z, w: old.w }, offset);
    const rotated = rotateVecByQuat(next, local);
    const end = addVec3(center, rotated);
    let fraction = sweepClearance(this.position, end, bodies);

    if (fraction < 1) {
      // At minimum dolly distance the orbit chord can cut the pivot body's
      // clearance sphere. Use the intersection of the endpoint tangents.
      const radiusSquared = dotVec3(offset, offset);
      const denominator = radiusSquared + dotVec3(offset, rotated);
      if (denominator > 0 && bodies.some(({ orbitalPosition: p }) => p.x === center.x && p.y === center.y && p.z === center.z)) {
        const tangent = addVec3(center, scaleVec3(addVec3(offset, rotated), radiusSquared / denominator));
        if (sweepClearance(this.position, tangent, bodies) === 1 && sweepClearance(tangent, end, bodies) === 1) {
          fraction = 1;
        }
      }
    }

    this.position = lerpVec3(this.position, end, fraction);
    this.orientation = slerpQuat(old, next, fraction);
  }

  /** Translates camera and, optionally, its pivot in camera-local axes. */
  translateLocal(right: number, up: number, forward: number, bodies: readonly CelestialBodyState[], movePivot = true): void {
    const delta = rotateVecByQuat(this.orientation, { x: right, y: up, z: -forward });
    const fraction = this.moveTo(addVec3(this.position, delta), bodies);
    if (movePivot) this.pivot = addVec3(this.pivot, scaleVec3(delta, fraction));
  }

  /** Pans camera AND pivot together in the screen-aligned (right, up) plane. */
  panByPixels(
    dxPx: number,
    dyPx: number,
    basis: CameraFrameBasis,
    bodies: readonly CelestialBodyState[],
    sensitivity = 1.0,
  ): void {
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

  setSphericalAroundPivot(azimuthDeg: number, elevationDeg: number, bodies: readonly CelestialBodyState[], dist?: number): void {
    const distance = dist ?? lenVec3(subVec3(this.position, this.pivot));
    if (![azimuthDeg, elevationDeg, distance].every(Number.isFinite) || distance < 0) return;
    this.orientation = quatFromSpherical(azimuthDeg * DEG_TO_RAD, elevationDeg * DEG_TO_RAD);
    const back = rotateVecByQuat(this.orientation, { x: 0, y: 0, z: 1 });
    this.moveTo(addVec3(this.pivot, scaleVec3(back, distance)), bodies);
  }

  moveTo(end: Vec3, bodies: readonly CelestialBodyState[]): number {
    // Reject malformed developer positions before they can poison the pose.
    if (!(Math.abs(end.x) <= 1e9 && Math.abs(end.y) <= 1e9 && Math.abs(end.z) <= 1e9)) return 0;
    const fraction = sweepClearance(this.position, end, bodies);
    this.position = lerpVec3(this.position, end, fraction);
    return fraction;
  }

  syncClearance(previous: readonly CelestialBodyState[], current: readonly CelestialBodyState[], carry?: Vec3): void {
    if (previous.length === 0) {
      this.position = recoverClearance(this.position, current);
    } else if (previous[0].timestampUtcMs !== current[0].timestampUtcMs) {
      // After a long pause, the scene jumps directly to its current UTC state.
      const elapsed = Math.abs(current[0].timestampUtcMs - previous[0].timestampUtcMs) / 1000;
      const end = carry ? addVec3(this.position, carry) : this.position;
      const shortestPeriod = Math.min(...current.filter(body => body.orbitalPeriodSeconds > 0).map(body => body.orbitalPeriodSeconds));
      const canSweep = elapsed <= Math.min(120, shortestPeriod / 100);
      this.position = canSweep
        ? sweepMovingBodies(this.position, end, previous, current)
        : recoverClearance(this.position, current);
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
    this.travel = null;
  }

  startTravel(options: {
    nowMs: number;
    durationMs: number;
    easing: TravelEasing;
    endBodyId: string | null;
    resolvedEndPos: Vec3;
    endPivot: Vec3;
    endOrientation: Quat;
    endFovDeg: number;
    avoidStarRadius?: number;
  }, bodies: readonly CelestialBodyState[]): void {
    this.stopInertia();
    this.didArrive = false;
    const end = options.resolvedEndPos;
    const chord = subVec3(end, this.position);
    const chordLength = lenVec3(chord);
    const side = normalizeVec3(chord.z, 0, -chord.x);
    const lifts: Vec3[] = [];
    if (chordLength > 10 && options.endBodyId !== 'xensenx') {
      const nearest = clamp(-dotVec3(this.position, chord) / chordLength ** 2, 0, 1);
      const distance = lenVec3(lerpVec3(this.position, end, nearest));
      const avoidRadius = options.avoidStarRadius ?? 6.8;
      if (distance < avoidRadius) {
        const magnitude = (avoidRadius - distance) * 1.5 + 3.5;
        lifts.push({ x: -side.x * magnitude, y: Math.min(8, magnitude * 0.45), z: -side.z * magnitude });
      }
    }
    lifts.push({ x: 0, y: 0, z: 0 });
    const detour = Math.max(8, Math.min(45, chordLength * 0.65));
    lifts.push({ x: 0, y: detour, z: 0 }, { x: 0, y: -detour, z: 0 }, scaleVec3(side, detour), scaleVec3(side, -detour));

    let path: Vec3[] = [this.position, end];
    for (const lift of lifts) {
      const segments = lenVec3(lift) === 0 ? 1 : TRAVEL_SEGMENTS;
      const candidate = [this.position];
      for (let i = 1; i <= segments; i++) {
        const t = i / segments;
        candidate.push(addVec3(lerpVec3(this.position, end, t), scaleVec3(lift, 4 * t * (1 - t))));
      }
      if (candidate.slice(1).every((point, i) => sweepClearance(candidate[i], point, bodies) === 1)) {
        path = candidate;
        break;
      }
    }

    this.travel = {
      startTimeMs: options.nowMs,
      durationMs: options.durationMs,
      easing: options.easing,
      startPivot: this.pivot,
      startOrientation: this.orientation,
      startFovDeg: this.fovDeg,
      endBodyId: options.endBodyId,
      endPivotFallback: options.endPivot,
      endOrientation: normalizeQuat(options.endOrientation),
      endFovDeg: options.endFovDeg,
      path,
      progress: 0,
    };
    if (this.prefersReducedMotion || options.durationMs <= 0) this.advanceTravel(1, bodies);
  }

  private advanceTravel(progress: number, bodies: readonly CelestialBodyState[]): boolean {
    const travel = this.travel!;
    const pivot = bodies.find(body => body.id === travel.endBodyId)?.orbitalPosition ?? travel.endPivotFallback;
    const drift = subVec3(pivot, travel.endPivotFallback);
    const count = travel.path.length - 1;
    let reached = travel.progress;
    // Sweep each traversed segment even when a frame skips waypoints or a
    // reduced-motion jump completes the entire route on the input event.
    while (reached < progress) {
      const index = Math.min(count - 1, Math.floor(reached * count + 1e-10));
      const next = Math.min(progress, (index + 1) / count);
      const point = lerpVec3(travel.path[index], travel.path[index + 1], next * count - index);
      const fraction = this.moveTo(addVec3(point, scaleVec3(drift, next)), bodies);
      reached += (next - reached) * fraction;
      if (fraction < 1) {
        this.stopTravel();
        break;
      }
      reached = next;
    }
    this.pivot = lerpVec3(travel.startPivot, pivot, reached);
    this.orientation = slerpQuat(travel.startOrientation, travel.endOrientation, reached);
    this.fovDeg = travel.startFovDeg + (travel.endFovDeg - travel.startFovDeg) * reached;
    travel.progress = reached;
    if (reached === 1) {
      this.didArrive = true;
      this.stopTravel();
    }
    return this.isTraveling;
  }

  /** Advances guided travel or inertial orbit around the current pivot. */
  step(nowMs: number, dtSec: number, bodies: readonly CelestialBodyState[], inertiaDecaySeconds = 0.28): boolean {
    let keepGoing = false;
    const dt = Math.min(dtSec, 0.05);
    if (this.travel) {
      const raw = this.prefersReducedMotion ? 1 : clamp((nowMs - this.travel.startTimeMs) / Math.max(1, this.travel.durationMs), 0, 1);
      return this.advanceTravel(Math.max(this.travel.progress, applyEasing(raw, this.travel.easing)), bodies);
    }
    if (this.prefersReducedMotion) this.stopInertia();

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
