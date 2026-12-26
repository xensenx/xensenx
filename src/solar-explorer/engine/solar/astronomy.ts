import {
  clamp,
  DEG_TO_RAD,
  eccentricToTrueAnomaly,
  mat3FromQuat,
  mulMat3,
  mulMat3Vec3,
  mulQuat,
  normalizeAngle,
  normalizeVec3,
  quatFromAxisAngle,
  solveKepler,
  transposeMat3,
  TWO_PI,
} from './orbit-math.js';
import type {
  BodyTuningOverride,
  CelestialBodyConfig,
  CelestialBodyState,
  Mat3,
  SolarSystemConfig,
  SolarTuningOverrides,
  Vec3,
} from './types.js';

/**
 * Computes a heliocentric ecliptic position along a genuine 3D Keplerian ellipse
 * with the central star placed strictly at the focus `(0, 0, 0)`.
 *
 * Transformation order (standard celestial mechanics):
 *   1. Perifocal plane: `(r cos ν, 0, -r sin ν)` (CCW viewed from +Y ecliptic north).
 *   2. Argument of periapsis `ω` around local +Y.
 *   3. Inclination `i` around local +X.
 *   4. Longitude of ascending node `Ω` around ecliptic +Y.
 */
export function computeEllipticalPosition(
  semiMajorAxis: number,
  eccentricity: number,
  trueAnomalyRad: number,
  inclinationRad: number,
  ascendingNodeRad: number,
  argPeriapsisRad: number,
): Vec3 {
  if (semiMajorAxis <= 0) return { x: 0, y: 0, z: 0 };

  const e = clamp(eccentricity, 0, 0.55);
  const r = (semiMajorAxis * (1 - e * e)) / (1 + e * Math.cos(trueAnomalyRad));

  // Rotate inside orbital plane by ω + ν.
  const u = argPeriapsisRad + trueAnomalyRad;
  const px = r * Math.cos(u);
  const pz = -r * Math.sin(u);

  // Tilt orbital plane around X axis by inclination i.
  const cosI = Math.cos(inclinationRad);
  const sinI = Math.sin(inclinationRad);
  const ix = px;
  const iy = -pz * sinI;
  const iz = pz * cosI;

  // Rotate ascending node around ecliptic north (+Y) by Ω.
  const cosN = Math.cos(ascendingNodeRad);
  const sinN = Math.sin(ascendingNodeRad);
  return {
    x: ix * cosN + iz * sinN,
    y: iy,
    z: -ix * sinN + iz * cosN,
  };
}

/**
 * Builds the exact orthonormal 3x3 matrix mapping body-fixed unit-sphere coordinates
 * (+X east at lon=0, +Y north pole, +Z lon=0 equator) into heliocentric ecliptic world space:
 *   R_bodyToWorld = R_y(axialAzimuth) * R_z(axialTilt) * R_y(spinPhase)
 */
export function computeBodyToWorldMatrix(
  axialTiltRad: number,
  axialAzimuthRad: number,
  spinPhaseRad: number,
): Mat3 {
  const qAz = quatFromAxisAngle({ x: 0, y: 1, z: 0 }, axialAzimuthRad);
  const qTilt = quatFromAxisAngle({ x: 0, y: 0, z: 1 }, axialTiltRad);
  const qSpin = quatFromAxisAngle({ x: 0, y: 1, z: 0 }, spinPhaseRad);
  const q = mulQuat(mulQuat(qAz, qTilt), qSpin);
  return mat3FromQuat(q);
}

/** Transforms a world-space unit vector into the body's rotating geographical frame. */
export function worldToBodyDirection(worldDir: Vec3, bodyToWorld: Mat3): Vec3 {
  const worldToBody = transposeMat3(bodyToWorld);
  const d = mulMat3Vec3(worldToBody, worldDir);
  return normalizeVec3(d.x, d.y, d.z);
}

/** Computes the exact world-to-camera projection matrix for OrthographicProjector. */
export function computeBodyToCameraMatrix(bodyToWorld: Mat3, cameraWorldToCam: Mat3): Mat3 {
  return mulMat3(cameraWorldToCam, bodyToWorld);
}

/**
 * Computes complete deterministic Keplerian orbital & rotational state for a single body
 * directly from UTC milliseconds (no incremental state integration, zero storage).
 */
export function computeBodyState(
  config: CelestialBodyConfig,
  referenceEpochUtcMs: number,
  timestampUtcMs: number,
  override?: BodyTuningOverride,
  starRotationPeriodOverrideSec?: number,
): CelestialBodyState {
  const elapsedSeconds = (timestampUtcMs - referenceEpochUtcMs) * 0.001;

  const relativeRadius = override?.relativeRadius ?? config.relativeRadius;
  const semiMajorAxis =
    config.kind === 'star' ? 0 : Math.max(2, override?.semiMajorAxis ?? config.semiMajorAxis);
  const eccentricity =
    config.kind === 'star' ? 0 : clamp(override?.eccentricity ?? config.eccentricity, 0, 0.45);
  const orbitalInclinationRad =
    (override?.orbitalInclinationDeg ?? config.orbitalInclinationDeg) * DEG_TO_RAD;
  const ascendingNodeRad = (override?.ascendingNodeDeg ?? config.ascendingNodeDeg) * DEG_TO_RAD;
  const argumentOfPeriapsisRad =
    (override?.argumentOfPeriapsisDeg ?? config.argumentOfPeriapsisDeg) * DEG_TO_RAD;
  const orbitalPeriodSeconds =
    config.kind === 'star'
      ? 0
      : Math.max(60, override?.orbitalPeriodSeconds ?? config.orbitalPeriodSeconds);
  const initialPhaseRad =
    config.kind === 'star' ? 0 : (override?.initialOrbitalPhaseRad ?? config.initialOrbitalPhaseRad);
  const initialSpinPhaseRad = override?.initialSpinPhaseRad ?? config.initialSpinPhaseRad;
  const axialTiltRad = (override?.axialTiltDeg ?? config.axialTiltDeg) * DEG_TO_RAD;
  const axialAzimuthRad = (override?.axialAzimuthDeg ?? config.axialAzimuthDeg) * DEG_TO_RAD;

  // Keplerian mean -> eccentric -> true anomaly.
  const meanAnomalyRad =
    config.kind === 'star' || orbitalPeriodSeconds <= 0
      ? 0
      : normalizeAngle(initialPhaseRad + (TWO_PI * elapsedSeconds) / orbitalPeriodSeconds);
  const eccentricAnomalyRad =
    config.kind === 'star' ? 0 : solveKepler(meanAnomalyRad, eccentricity);
  const trueAnomalyRad =
    config.kind === 'star' ? 0 : eccentricToTrueAnomaly(eccentricAnomalyRad, eccentricity);
  const heliocentricDistance =
    config.kind === 'star' ? 0 : semiMajorAxis * (1 - eccentricity * Math.cos(eccentricAnomalyRad));

  const orbitalPosition =
    config.kind === 'star'
      ? { x: 0, y: 0, z: 0 }
      : computeEllipticalPosition(
          semiMajorAxis,
          eccentricity,
          trueAnomalyRad,
          orbitalInclinationRad,
          ascendingNodeRad,
          argumentOfPeriapsisRad,
        );

  const effectiveRotationSec =
    config.kind === 'star' && starRotationPeriodOverrideSec !== undefined
      ? Math.max(60, starRotationPeriodOverrideSec)
      : config.rotationPeriodSeconds;

  const spinPhaseRad =
    effectiveRotationSec > 0
      ? normalizeAngle(
          initialSpinPhaseRad + (TWO_PI * elapsedSeconds) / effectiveRotationSec,
        )
      : 0;

  const bodyToWorld = computeBodyToWorldMatrix(axialTiltRad, axialAzimuthRad, spinPhaseRad);
  const northPoleWorld = normalizeVec3(bodyToWorld.m01, bodyToWorld.m11, bodyToWorld.m21);

  const sunDirectionWorld: Vec3 =
    config.kind === 'star'
      ? { x: 0, y: 0, z: 0 }
      : normalizeVec3(-orbitalPosition.x, -orbitalPosition.y, -orbitalPosition.z);

  const sunDirectionBody: Vec3 =
    config.kind === 'star'
      ? { x: 0, y: 0, z: 0 }
      : worldToBodyDirection(sunDirectionWorld, bodyToWorld);

  return {
    id: config.id,
    kind: config.kind,
    timestampUtcMs,
    relativeRadius,
    semiMajorAxis,
    eccentricity,
    orbitalInclinationRad,
    ascendingNodeRad,
    argumentOfPeriapsisRad,
    orbitalPeriodSeconds,
    axialTiltRad,
    axialAzimuthRad,
    meanAnomalyRad,
    eccentricAnomalyRad,
    trueAnomalyRad,
    heliocentricDistance,
    orbitalPosition,
    spinPhaseRad,
    bodyToWorld,
    sunDirectionWorld,
    sunDirectionBody,
    northPoleWorld,
  };
}

/** Computes complete Keplerian states for all bodies at the given UTC timestamp. */
export function computeSystemState(
  config: SolarSystemConfig,
  timestampUtcMs: number,
  overrides?: SolarTuningOverrides,
): CelestialBodyState[] {
  const effectiveUtcMs = overrides?.simulatedUtcMs ?? timestampUtcMs;
  const result = new Array<CelestialBodyState>(config.bodies.length);
  for (let i = 0; i < config.bodies.length; i++) {
    const body = config.bodies[i];
    result[i] = computeBodyState(
      body,
      config.referenceEpochUtcMs,
      effectiveUtcMs,
      overrides?.bodies?.[body.id],
      body.kind === 'star' ? overrides?.star?.rotationPeriodSeconds : undefined,
    );
  }
  return result;
}
