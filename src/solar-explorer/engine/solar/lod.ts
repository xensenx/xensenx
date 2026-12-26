import { preparePolygons } from '../globe/geometry.js';
import type { PreparedPolygon, PreparedWorld, WorldData } from '../globe/types.js';

export interface PlanetLodSet {
  /** Simplified continental silhouettes for intermediate screen sizes (~10–15% vertices). */
  readonly mid: PreparedWorld;
  /** Complete unmodified original geographical dataset for close/exploration view. */
  readonly high: PreparedWorld;
}

/**
 * Decimates unit-sphere polygon rings purely for intermediate overview LOD (LOD 1),
 * leaving the original `WorldData` and LOD 2 (`high`) completely untouched.
 */
function simplifyForMidLod(
  polygons: readonly (readonly number[])[],
  minVertices: number,
  stride: number,
  dropBelowVertices: number,
): PreparedPolygon[] {
  const simplified: (readonly number[])[] = [];

  for (let i = 0; i < polygons.length; i++) {
    const src = polygons[i];
    const vertCount = src.length >> 1;
    if (vertCount < dropBelowVertices) continue;

    if (vertCount <= minVertices) {
      simplified.push(src);
      continue;
    }

    const out: number[] = [];
    for (let v = 0; v < vertCount; v += stride) {
      out.push(src[v * 2], src[v * 2 + 1]);
    }
    if ((out.length >> 1) >= 4) {
      simplified.push(out);
    }
  }

  return preparePolygons(simplified);
}

/**
 * Builds both intermediate (LOD 1) and full unmodified (LOD 2) prepared worlds.
 */
export function buildPlanetLodSet(world: WorldData, fullPrepared: PreparedWorld): PlanetLodSet {
  // Drop tiny islets in LOD 1 (< 14 verts) and stride larger rings by 3x for crisp silhouettes.
  const midLand = simplifyForMidLod(world.land, 16, 3, 14);
  const midWater = simplifyForMidLod(world.inlandWater, 16, 3, 24);
  let maxVert = 1;
  for (let i = 0; i < midLand.length; i++) if (midLand[i].count > maxVert) maxVert = midLand[i].count;
  for (let i = 0; i < midWater.length; i++) if (midWater[i].count > maxVert) maxVert = midWater[i].count;

  const mid: PreparedWorld = {
    meta: world.meta,
    land: midLand,
    inlandWater: midWater,
    lakeIslands: [],
    maxVertexCount: maxVert,
  };

  return { mid, high: fullPrepared };
}
