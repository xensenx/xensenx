import type { Mat3, Quat, Vec3 } from './types.js';

export const TWO_PI = Math.PI * 2;
export const DEG_TO_RAD = Math.PI / 180;
export const RAD_TO_DEG = 180 / Math.PI;
export const SECONDS_PER_DAY = 86_400;

/** Deterministic Mulberry32 PRNG. */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function normalizeAngle(rad: number): number {
  const mod = rad % TWO_PI;
  return mod < 0 ? mod + TWO_PI : mod;
}

export function wrapSignedAngle(rad: number): number {
  const n = normalizeAngle(rad + Math.PI);
  return n - Math.PI;
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// --- Vec3 helpers ---

export function vec3(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

export function addVec3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function subVec3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scaleVec3(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function dotVec3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function crossVec3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function lenVec3(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

export function normalizeVec3(x: number, y: number, z: number): Vec3 {
  const len = Math.hypot(x, y, z);
  if (len < 1e-12) return { x: 0, y: 0, z: 1 };
  const inv = 1 / len;
  return { x: x * inv, y: y * inv, z: z * inv };
}

export function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

// --- Unit quaternion helpers ---

export const QUAT_IDENTITY: Quat = { x: 0, y: 0, z: 0, w: 1 };

export function normalizeQuat(q: Quat): Quat {
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  if (len < 1e-12) return QUAT_IDENTITY;
  const inv = 1 / len;
  return { x: q.x * inv, y: q.y * inv, z: q.z * inv, w: q.w * inv };
}

export function quatFromAxisAngle(axis: Vec3, angleRad: number): Quat {
  const half = angleRad * 0.5;
  const s = Math.sin(half);
  const n = normalizeVec3(axis.x, axis.y, axis.z);
  return { x: n.x * s, y: n.y * s, z: n.z * s, w: Math.cos(half) };
}

/** Hamilton product a * b. */
export function mulQuat(a: Quat, b: Quat): Quat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

/** Rotates vector v by unit quaternion q. */
export function rotateVecByQuat(q: Quat, v: Vec3): Vec3 {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx),
  };
}

/** Spherical linear interpolation between two unit quaternions (always shortest path). */
export function slerpQuat(a: Quat, b: Quat, t: number): Quat {
  let bx = b.x;
  let by = b.y;
  let bz = b.z;
  let bw = b.w;
  let dot = a.x * bx + a.y * by + a.z * bz + a.w * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (dot > 0.9995) {
    return normalizeQuat({
      x: a.x + (bx - a.x) * t,
      y: a.y + (by - a.y) * t,
      z: a.z + (bz - a.z) * t,
      w: a.w + (bw - a.w) * t,
    });
  }
  const theta0 = Math.acos(clamp(dot, -1, 1));
  const theta = theta0 * t;
  const sinTheta = Math.sin(theta);
  const sinTheta0 = Math.sin(theta0);
  const s0 = Math.cos(theta) - (dot * sinTheta) / sinTheta0;
  const s1 = sinTheta / sinTheta0;
  return {
    x: s0 * a.x + s1 * bx,
    y: s0 * a.y + s1 * by,
    z: s0 * a.z + s1 * bz,
    w: s0 * a.w + s1 * bw,
  };
}

/** Builds camera orientation quaternion from azimuth around +Y and elevation above XZ plane. */
export function quatFromSpherical(azimuthRad: number, elevationRad: number): Quat {
  const qYaw = quatFromAxisAngle({ x: 0, y: 1, z: 0 }, azimuthRad);
  const qPitch = quatFromAxisAngle({ x: 1, y: 0, z: 0 }, -elevationRad);
  return normalizeQuat(mulQuat(qYaw, qPitch));
}

/** Extracts approximate azimuth & elevation (degrees) from camera orientation quaternion for UI readouts. */
export function sphericalFromQuat(q: Quat): { azimuthDeg: number; elevationDeg: number } {
  const back = rotateVecByQuat(q, { x: 0, y: 0, z: 1 });
  const elevationRad = Math.asin(clamp(back.y, -1, 1));
  const azimuthRad = Math.atan2(back.x, back.z);
  return {
    azimuthDeg: azimuthRad * RAD_TO_DEG,
    elevationDeg: elevationRad * RAD_TO_DEG,
  };
}

/** Builds a camera orientation quaternion looking from `camPos` toward `target` keeping `hintUp` upright. */
export function quatLookAt(camPos: Vec3, target: Vec3, hintUp: Vec3 = { x: 0, y: 1, z: 0 }): Quat {
  const back = normalizeVec3(camPos.x - target.x, camPos.y - target.y, camPos.z - target.z);
  let right = crossVec3(hintUp, back);
  if (lenVec3(right) < 1e-5) {
    right = crossVec3({ x: 0, y: 0, z: 1 }, back);
  }
  right = normalizeVec3(right.x, right.y, right.z);
  const up = crossVec3(back, right);
  return quatFromBasis(right, up, back);
}

/** Converts orthonormal columns (right, up, back) into a unit quaternion. */
export function quatFromBasis(r: Vec3, u: Vec3, b: Vec3): Quat {
  const trace = r.x + u.y + b.z;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    return normalizeQuat({
      w: 0.25 / s,
      x: (u.z - b.y) * s,
      y: (b.x - r.z) * s,
      z: (r.y - u.x) * s,
    });
  }
  if (r.x > u.y && r.x > b.z) {
    const s = 2 * Math.sqrt(1 + r.x - u.y - b.z);
    return normalizeQuat({
      w: (u.z - b.y) / s,
      x: 0.25 * s,
      y: (u.x + r.y) / s,
      z: (b.x + r.z) / s,
    });
  }
  if (u.y > b.z) {
    const s = 2 * Math.sqrt(1 + u.y - r.x - b.z);
    return normalizeQuat({
      w: (b.x - r.z) / s,
      x: (u.x + r.y) / s,
      y: 0.25 * s,
      z: (b.y + u.z) / s,
    });
  }
  const s = 2 * Math.sqrt(1 + b.z - r.x - u.y);
  return normalizeQuat({
    w: (r.y - u.x) / s,
    x: (b.x + r.z) / s,
    y: (b.y + u.z) / s,
    z: 0.25 * s,
  });
}

// --- Mat3 helpers ---

/** Converts a unit quaternion to a row-major 3x3 rotation matrix. */
export function mat3FromQuat(q: Quat): Mat3 {
  const x2 = q.x + q.x;
  const y2 = q.y + q.y;
  const z2 = q.z + q.z;
  const xx = q.x * x2;
  const xy = q.x * y2;
  const xz = q.x * z2;
  const yy = q.y * y2;
  const yz = q.y * z2;
  const zz = q.z * z2;
  const wx = q.w * x2;
  const wy = q.w * y2;
  const wz = q.w * z2;
  return {
    m00: 1 - (yy + zz),
    m01: xy - wz,
    m02: xz + wy,
    m10: xy + wz,
    m11: 1 - (xx + zz),
    m12: yz - wx,
    m20: xz - wy,
    m21: yz + wx,
    m22: 1 - (xx + yy),
  };
}

/** Multiplies two row-major 3x3 matrices (A * B). */
export function mulMat3(a: Mat3, b: Mat3): Mat3 {
  return {
    m00: a.m00 * b.m00 + a.m01 * b.m10 + a.m02 * b.m20,
    m01: a.m00 * b.m01 + a.m01 * b.m11 + a.m02 * b.m21,
    m02: a.m00 * b.m02 + a.m01 * b.m12 + a.m02 * b.m22,
    m10: a.m10 * b.m00 + a.m11 * b.m10 + a.m12 * b.m20,
    m11: a.m10 * b.m01 + a.m11 * b.m11 + a.m12 * b.m21,
    m12: a.m10 * b.m02 + a.m11 * b.m12 + a.m12 * b.m22,
    m20: a.m20 * b.m00 + a.m21 * b.m10 + a.m22 * b.m20,
    m21: a.m20 * b.m01 + a.m21 * b.m11 + a.m22 * b.m21,
    m22: a.m20 * b.m02 + a.m21 * b.m12 + a.m22 * b.m22,
  };
}

/** Transpose of a 3x3 matrix (inverse for orthonormal rotation matrices). */
export function transposeMat3(m: Mat3): Mat3 {
  return {
    m00: m.m00,
    m01: m.m10,
    m02: m.m20,
    m10: m.m01,
    m11: m.m11,
    m12: m.m21,
    m20: m.m02,
    m21: m.m12,
    m22: m.m22,
  };
}

export function mulMat3Vec3(m: Mat3, v: Vec3): Vec3 {
  return {
    x: m.m00 * v.x + m.m01 * v.y + m.m02 * v.z,
    y: m.m10 * v.x + m.m11 * v.y + m.m12 * v.z,
    z: m.m20 * v.x + m.m21 * v.y + m.m22 * v.z,
  };
}

// --- Keplerian orbital mechanics ---

/**
 * Computes a Kepler-inspired orbital period from a reference inner orbit.
 * T = basePeriod * (a / baseA)^(3/2)
 */
export function keplerPeriodDays(a: number, baseA: number, basePeriodDays: number): number {
  return Math.round(basePeriodDays * Math.pow(a / baseA, 1.5));
}

/**
 * Solves Kepler's equation M = E - e * sin(E) for eccentric anomaly E
 * using 6 Newton-Raphson iterations (accurate to < 1e-12 for moderate eccentricity e < 0.5).
 */
export function solveKepler(meanAnomalyRad: number, eccentricity: number): number {
  const M = normalizeAngle(meanAnomalyRad);
  if (eccentricity < 1e-7) return M;
  let E = eccentricity < 0.8 ? M : Math.PI;
  for (let i = 0; i < 6; i++) {
    const f = E - eccentricity * Math.sin(E) - M;
    const fp = 1 - eccentricity * Math.cos(E);
    const delta = f / fp;
    E -= delta;
    if (Math.abs(delta) < 1e-12) break;
  }
  return normalizeAngle(E);
}

/** Converts eccentric anomaly E and eccentricity e to true anomaly ν in [0, 2π). */
export function eccentricToTrueAnomaly(E: number, e: number): number {
  if (e < 1e-7) return normalizeAngle(E);
  const halfE = E * 0.5;
  const sinT = Math.sqrt(1 + e) * Math.sin(halfE);
  const cosT = Math.sqrt(1 - e) * Math.cos(halfE);
  return normalizeAngle(2 * Math.atan2(sinT, cosT));
}
