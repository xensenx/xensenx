import type { PreparedPolygon, PreparedWorld, WorldData } from './types.js';

const DEG_TO_RAD = Math.PI / 180;

/**
 * Converts interleaved [lonDeg, latDeg, ...] rings into precomputed unit-sphere
 * Float32Arrays with bounding caps so the render loop performs zero per-vertex
 * trigonometry and can skip or fast-accept non-straddling landmasses in O(1).
 *
 * Coordinate convention at (lon = 0, lat = 0):
 *   +x = East (right on screen)
 *   +y = North (up on screen)
 *   +z = Toward viewer
 */
export function preparePolygons(
  polygons: readonly (readonly number[])[],
): PreparedPolygon[] {
  const prepared: PreparedPolygon[] = new Array(polygons.length);

  for (let p = 0; p < polygons.length; p++) {
    const src = polygons[p];
    const count = src.length >> 1;
    const x = new Float32Array(count);
    const y = new Float32Array(count);
    const z = new Float32Array(count);

    let sx = 0;
    let sy = 0;
    let sz = 0;

    for (let i = 0; i < count; i++) {
      const lon = src[i * 2] * DEG_TO_RAD;
      const lat = src[i * 2 + 1] * DEG_TO_RAD;
      const cosLat = Math.cos(lat);
      const vx = cosLat * Math.sin(lon);
      const vy = Math.sin(lat);
      const vz = cosLat * Math.cos(lon);

      x[i] = vx;
      y[i] = vy;
      z[i] = vz;

      sx += vx;
      sy += vy;
      sz += vz;
    }

    // Approximate bounding cap center from normalized vertex centroid.
    const cLen = Math.hypot(sx, sy, sz);
    const capX = cLen > 1e-9 ? sx / cLen : 0;
    const capY = cLen > 1e-9 ? sy / cLen : 0;
    const capZ = cLen > 1e-9 ? sz / cLen : 1;

    let minDot = 1;
    for (let i = 0; i < count; i++) {
      const dot = x[i] * capX + y[i] * capY + z[i] * capZ;
      if (dot < minDot) minDot = dot;
    }

    const clampedDot = Math.max(-1, Math.min(1, minDot));
    const maxAngle = Math.acos(clampedDot);
    // capSinRadius stays conservative up to 90°; >= 90° disables hemisphere fast-path.
    const capSinRadius = minDot <= 0 ? 1 : Math.min(1, Math.sin(maxAngle) + 1e-4);
    // Exact 3D Euclidean chord bound for viewport-frustum culling at deep zoom.
    const capChordRadius = Math.min(2, 2 * Math.sin(maxAngle * 0.5) + 1e-4);

    prepared[p] = {
      count,
      x,
      y,
      z,
      capX,
      capY,
      capZ,
      capSinRadius,
      capChordRadius,
    };
  }

  return prepared;
}

export function getMaxVertexCount(polygons: readonly PreparedPolygon[]): number {
  let max = 0;
  for (let i = 0; i < polygons.length; i++) {
    if (polygons[i].count > max) max = polygons[i].count;
  }
  return max;
}

/** Precomputes unit-sphere buffers for all terrain/water layers of a WorldData object. */
export function prepareWorld(world: WorldData): PreparedWorld {
  const land = preparePolygons(world.land);
  const inlandWater = preparePolygons(world.inlandWater);
  const lakeIslands = preparePolygons(world.lakeIslands);
  const maxVertexCount = Math.max(
    1,
    getMaxVertexCount(land),
    getMaxVertexCount(inlandWater),
    getMaxVertexCount(lakeIslands),
  );
  return {
    meta: world.meta,
    land,
    inlandWater,
    lakeIslands,
    maxVertexCount,
  };
}
