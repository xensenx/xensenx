import { clamp, createSeededRng } from './orbit-math.js';

export const TILE_RES = 64;
export const TILE_STRIDE = TILE_RES + 2; // 1-texel overlap border on all sides for seam-free bilinear lookup
export const TILE_PIXELS = TILE_STRIDE * TILE_STRIDE; // 4,356
export const TILE_BYTES = TILE_PIXELS * 4; // 17,424 bytes (~17 KB) per tile

export const LEVEL1_GRID = 4; // 4×4 tiles per cube face (96 global regional tiles, ~22° each)
export const LEVEL2_GRID = 8; // 8×8 tiles per cube face (384 global close tiles, ~11° each)

export interface SurfaceTile {
  readonly key: number;
  readonly level: 1 | 2;
  readonly face: number;
  readonly tx: number;
  readonly ty: number;
  readonly ridge: Uint8Array;
  readonly erode: Uint8Array;
  readonly veg: Uint8Array;
  readonly bathy: Uint8Array;
  readonly builtAtMs: number;
}

export interface TileSampleOut {
  r1: number;
  e1: number;
  v1: number;
  b1: number;
  w1: number;
  r2: number;
  e2: number;
  v2: number;
  b2: number;
  w2: number;
}

export interface VisibleTileCoord {
  readonly key: number;
  readonly level: 1 | 2;
  readonly face: number;
  readonly tx: number;
  readonly ty: number;
  readonly priority: number; // lower = closer to center of viewport
}

export function packTileKey(level: 1 | 2, face: number, tx: number, ty: number): number {
  return (level << 20) | (face << 16) | (ty << 8) | tx;
}

export function gridForLevel(level: 1 | 2): number {
  return level === 1 ? LEVEL1_GRID : LEVEL2_GRID;
}

/** Exact bijection: unit-sphere direction -> normalized cube-sphere (face 0..5, u, v ∈ [0,1]). */
export function dirToCube(
  bx: number,
  by: number,
  bz: number,
  out: { face: number; u: number; v: number },
): void {
  const ax = Math.abs(bx);
  const ay = Math.abs(by);
  const az = Math.abs(bz);

  let face: number;
  let u: number;
  let v: number;

  if (ax >= ay && ax >= az) {
    const inv = 1 / (ax || 1e-9);
    if (bx >= 0) {
      face = 0;
      u = -bz * inv;
      v = by * inv;
    } else {
      face = 1;
      u = bz * inv;
      v = by * inv;
    }
  } else if (ay >= ax && ay >= az) {
    const inv = 1 / (ay || 1e-9);
    if (by >= 0) {
      face = 2;
      u = bx * inv;
      v = -bz * inv;
    } else {
      face = 3;
      u = bx * inv;
      v = bz * inv;
    }
  } else {
    const inv = 1 / (az || 1e-9);
    if (bz >= 0) {
      face = 4;
      u = bx * inv;
      v = by * inv;
    } else {
      face = 5;
      u = -bx * inv;
      v = by * inv;
    }
  }

  out.face = face;
  out.u = clamp((u + 1) * 0.5, 0, 1);
  out.v = clamp((v + 1) * 0.5, 0, 1);
}

/** Exact inverse: normalized cube-sphere (face 0..5, u, v) -> unit-sphere direction. */
export function cubeToDir(
  face: number,
  u: number,
  v: number,
  out: { x: number; y: number; z: number },
): void {
  const uc = u * 2 - 1;
  const vc = v * 2 - 1;
  let x = 0;
  let y = 0;
  let z = 0;

  switch (face) {
    case 0: x = 1; y = vc; z = -uc; break;
    case 1: x = -1; y = vc; z = uc; break;
    case 2: x = uc; y = 1; z = -vc; break;
    case 3: x = uc; y = -1; z = vc; break;
    case 4: x = uc; y = vc; z = 1; break;
    default: x = -uc; y = vc; z = -1; break;
  }

  const inv = 1 / (Math.hypot(x, y, z) || 1);
  out.x = x * inv;
  out.y = y * inv;
  out.z = z * inv;
}

/**
 * Bounded LRU cache of deterministic cube-sphere procedural detail tiles.
 *
 * Tiles store compact terrain/ocean **delta channels** (ridge, erosion, vegetation,
 * bathymetry) anchored strictly to 3D unit-sphere coordinates — NEVER pre-baked RGB!
 * That guarantees:
 *  1. Changing colors, sun angle, snow threshold, or contrast updates instantly (zero rebuild).
 *  2. Zero seams across cube edges, ±180° meridian, and both poles.
 *  3. Same geographical spot looks bit-identical regardless of history or cache eviction.
 *  4. Strictly bounded RAM footprint (default 6 MB, configurable 1–16 MB).
 */
export class SurfaceTileCache {
  private readonly perm = new Uint8Array(512);
  private readonly tiles = new Map<number, SurfaceTile>();
  private budgetBytes = 6 * 1024 * 1024;
  private lastGenMs = 0;
  private protectedKeys: ReadonlySet<number> = new Set();
  private readonly cubeScratch = { face: 0, u: 0, v: 0 };
  private readonly dirScratch = { x: 0, y: 0, z: 0 };

  constructor(seed: number) {
    const rng = createSeededRng(seed ^ 0x6f1a9c3d);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
  }

  setBudgetMB(mb: number): void {
    this.budgetBytes = Math.max(1, Math.min(16, mb)) * 1024 * 1024;
    this.evictIfNeeded();
  }

  get capacity(): number {
    return Math.max(8, Math.floor(this.budgetBytes / TILE_BYTES));
  }

  protect(keys: ReadonlySet<number>): void {
    this.protectedKeys = keys;
  }

  get bytes(): number {
    return this.tiles.size * TILE_BYTES;
  }

  get size(): number {
    return this.tiles.size;
  }

  get memoryKB(): number {
    return Math.round((this.tiles.size * TILE_BYTES) / 1024);
  }

  get budgetKB(): number {
    return Math.round(this.budgetBytes / 1024);
  }

  get lastTileGenMs(): number {
    return this.lastGenMs;
  }

  has(key: number): boolean {
    return this.tiles.has(key);
  }

  getTile(key: number): SurfaceTile | undefined {
    const t = this.tiles.get(key);
    if (t) {
      // Refresh LRU position in O(1)
      this.tiles.delete(key);
      this.tiles.set(key, t);
    }
    return t;
  }

  /** Generates and inserts one tile deterministically from exact S² coordinates. */
  *buildTile(level: 1 | 2, face: number, tx: number, ty: number): Generator<void, SurfaceTile> {
    const key = packTileKey(level, face, tx, ty);
    const existing = this.getTile(key);
    if (existing) return existing;

    let computeMs = 0;
    const grid = gridForLevel(level);
    const invGrid = 1 / grid;
    const ridge = new Uint8Array(TILE_PIXELS);
    const erode = new Uint8Array(TILE_PIXELS);
    const veg = new Uint8Array(TILE_PIXELS);
    const bathy = new Uint8Array(TILE_PIXELS);
    const dir = this.dirScratch;

    const uBase = tx * invGrid;
    const vBase = ty * invGrid;
    const step = invGrid / TILE_RES;

    for (let py = 0; py < TILE_STRIDE; py++) {
      const rowStart = performance.now();
      // Include 1-texel overlap margin on all sides (-0.5 .. TILE_RES + 0.5)
      const v = vBase + (py - 0.5) * step;
      for (let px = 0; px < TILE_STRIDE; px++) {
        const u = uBase + (px - 0.5) * step;
        cubeToDir(face, u, v, dir);
        const bx = dir.x;
        const by = dir.y;
        const bz = dir.z;
        const idx = py * TILE_STRIDE + px;

        if (level === 1) {
          // Regional scale (f = 16..44): secondary mountain ridges, valleys, foothills, shelf contours.
          const wx = this.noise3(bx * 11 + 2.3, by * 11 - 1.7, bz * 11 + 4.1) - 0.5;
          const wy = this.noise3(bx * 11 - 3.1, by * 11 + 3.4, bz * 11 - 0.9) - 0.5;
          const wz = this.noise3(bx * 11 + 1.5, by * 11 + 2.2, bz * 11 - 3.8) - 0.5;
          const rx = bx + wx * 0.065;
          const ry = by + wy * 0.065;
          const rz = bz + wz * 0.065;

          const rr1 = 1 - Math.abs(this.noise3(rx * 22 + 5.1, ry * 22 - 2.6, rz * 22 + 1.9) * 2 - 1);
          const rr2 = 1 - Math.abs(this.noise3(rx * 38 - 3.7, ry * 38 + 4.2, rz * 38 - 2.1) * 2 - 1);
          const rVal = rr1 * rr1 * 0.62 + rr2 * rr2 * 0.38;

          const e1 = this.noise3(rx * 18 - 1.4, ry * 18 + 3.9, rz * 18 + 2.7);
          const e2 = this.noise3(bx * 34 + 6.2, by * 34 - 4.1, bz * 34 + 1.3);
          const eVal = e1 * 0.6 + e2 * 0.4;

          const vg1 = this.noise3(bx * 16 + 3.8, by * 16 - 5.2, bz * 16 + 0.4);
          const vg2 = this.noise3(bx * 30 - 2.9, by * 30 + 1.6, bz * 30 - 4.7);
          const vVal = vg1 * 0.58 + vg2 * 0.42;

          const b1 = this.noise3(bx * 21 - 4.5, by * 21 + 2.1, bz * 21 + 5.3);
          const b2 = this.noise3(bx * 40 + 1.1, by * 40 - 3.6, bz * 40 - 2.4);
          const bVal = b1 * 0.6 + b2 * 0.4;

          ridge[idx] = Math.round(clamp(rVal, 0, 1) * 255);
          erode[idx] = Math.round(clamp(eVal, 0, 1) * 255);
          veg[idx] = Math.round(clamp(vVal, 0, 1) * 255);
          bathy[idx] = Math.round(clamp(bVal, 0, 1) * 255);
        } else {
          // Close scale (f = 48..148): fine ridge networks, erosion gullies, forest mottling, coastal shoals.
          const wx = this.noise3(bx * 28 - 4.2, by * 28 + 1.9, bz * 28 - 3.1) - 0.5;
          const wy = this.noise3(bx * 28 + 2.7, by * 28 - 3.5, bz * 28 + 1.4) - 0.5;
          const wz = this.noise3(bx * 28 + 0.8, by * 28 + 4.3, bz * 28 - 2.6) - 0.5;
          const rx = bx + wx * 0.028;
          const ry = by + wy * 0.028;
          const rz = bz + wz * 0.028;

          const rr1 = 1 - Math.abs(this.noise3(rx * 56 - 2.3, ry * 56 + 5.4, rz * 56 - 1.2) * 2 - 1);
          const rr2 = 1 - Math.abs(this.noise3(rx * 96 + 4.8, ry * 96 - 1.7, rz * 96 + 3.6) * 2 - 1);
          const rr3 = 1 - Math.abs(this.noise3(bx * 148 - 1.9, by * 148 + 2.5, bz * 148 - 4.4) * 2 - 1);
          const rVal = rr1 * rr1 * 0.5 + rr2 * rr2 * 0.34 + rr3 * 0.16;

          const e1 = this.noise3(rx * 52 + 3.1, ry * 52 - 4.8, rz * 52 + 1.6);
          const e2 = this.noise3(bx * 92 - 5.4, by * 92 + 2.3, bz * 92 - 0.7);
          const eVal = e1 * 0.56 + e2 * 0.44;

          const vg1 = this.noise3(bx * 46 - 1.6, by * 46 + 4.9, bz * 46 + 2.8);
          const vg2 = this.noise3(bx * 84 + 5.7, by * 84 - 2.1, bz * 84 - 3.3);
          const vVal = vg1 * 0.58 + vg2 * 0.42;

          const b1 = this.noise3(bx * 58 + 2.4, by * 58 - 1.5, bz * 58 + 4.6);
          const b2 = this.noise3(bx * 108 - 3.9, by * 108 + 3.2, bz * 108 - 1.8);
          const bVal = b1 * 0.58 + b2 * 0.42;

          ridge[idx] = Math.round(clamp(rVal, 0, 1) * 255);
          erode[idx] = Math.round(clamp(eVal, 0, 1) * 255);
          veg[idx] = Math.round(clamp(vVal, 0, 1) * 255);
          bathy[idx] = Math.round(clamp(bVal, 0, 1) * 255);
        }
      }
      computeMs += performance.now() - rowStart;
      if (py % 4 === 3) yield;
    }

    const tile: SurfaceTile = { key, level, face, tx, ty, ridge, erode, veg, bathy, builtAtMs: performance.now() };
    this.tiles.set(key, tile);
    this.evictIfNeeded();
    this.lastGenMs = +computeMs.toFixed(2);
    return tile;
  }

  /**
   * Bilinearly samples cached L1 and L2 deltas for exact body-fixed point (bx, by, bz).
   * Callers pass uniform level weights (globalW1, globalW2) so adjacent tiles NEVER
   * differ in fade opacity or produce 1px slope discontinuities at tile boundaries!
   */
  sample(
    bx: number,
    by: number,
    bz: number,
    wantLevel1: boolean,
    wantLevel2: boolean,
    out: TileSampleOut,
  ): void {
    const c = this.cubeScratch;
    dirToCube(bx, by, bz, c);

    // Level 1 lookup
    if (wantLevel1) {
      const tx1 = Math.min(LEVEL1_GRID - 1, Math.floor(c.u * LEVEL1_GRID));
      const ty1 = Math.min(LEVEL1_GRID - 1, Math.floor(c.v * LEVEL1_GRID));
      const tile1 = this.tiles.get(packTileKey(1, c.face, tx1, ty1));
      if (tile1) {
        const lu = (c.u * LEVEL1_GRID - tx1) * TILE_RES + 0.5;
        const lv = (c.v * LEVEL1_GRID - ty1) * TILE_RES + 0.5;
        const x0 = Math.max(0, Math.min(TILE_STRIDE - 2, Math.floor(lu)));
        const y0 = Math.max(0, Math.min(TILE_STRIDE - 2, Math.floor(lv)));
        const fx = lu - x0;
        const fy = lv - y0;
        const i00 = y0 * TILE_STRIDE + x0;
        const i10 = i00 + 1;
        const i01 = i00 + TILE_STRIDE;
        const i11 = i01 + 1;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;
        const inv255 = 1 / 255;

        out.r1 = (tile1.ridge[i00] * w00 + tile1.ridge[i10] * w10 + tile1.ridge[i01] * w01 + tile1.ridge[i11] * w11) * inv255;
        out.e1 = (tile1.erode[i00] * w00 + tile1.erode[i10] * w10 + tile1.erode[i01] * w01 + tile1.erode[i11] * w11) * inv255;
        out.v1 = (tile1.veg[i00] * w00 + tile1.veg[i10] * w10 + tile1.veg[i01] * w01 + tile1.veg[i11] * w11) * inv255;
        out.b1 = (tile1.bathy[i00] * w00 + tile1.bathy[i10] * w10 + tile1.bathy[i01] * w01 + tile1.bathy[i11] * w11) * inv255;
        out.w1 = 1;
      } else {
        out.r1 = 0.5; out.e1 = 0.5; out.v1 = 0.5; out.b1 = 0.5; out.w1 = 0;
      }
    } else {
      out.r1 = 0.5; out.e1 = 0.5; out.v1 = 0.5; out.b1 = 0.5; out.w1 = 0;
    }

    // Level 2 lookup
    if (wantLevel2) {
      const tx2 = Math.min(LEVEL2_GRID - 1, Math.floor(c.u * LEVEL2_GRID));
      const ty2 = Math.min(LEVEL2_GRID - 1, Math.floor(c.v * LEVEL2_GRID));
      const tile2 = this.tiles.get(packTileKey(2, c.face, tx2, ty2));
      if (tile2) {
        const lu = (c.u * LEVEL2_GRID - tx2) * TILE_RES + 0.5;
        const lv = (c.v * LEVEL2_GRID - ty2) * TILE_RES + 0.5;
        const x0 = Math.max(0, Math.min(TILE_STRIDE - 2, Math.floor(lu)));
        const y0 = Math.max(0, Math.min(TILE_STRIDE - 2, Math.floor(lv)));
        const fx = lu - x0;
        const fy = lv - y0;
        const i00 = y0 * TILE_STRIDE + x0;
        const i10 = i00 + 1;
        const i01 = i00 + TILE_STRIDE;
        const i11 = i01 + 1;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;
        const inv255 = 1 / 255;

        out.r2 = (tile2.ridge[i00] * w00 + tile2.ridge[i10] * w10 + tile2.ridge[i01] * w01 + tile2.ridge[i11] * w11) * inv255;
        out.e2 = (tile2.erode[i00] * w00 + tile2.erode[i10] * w10 + tile2.erode[i01] * w01 + tile2.erode[i11] * w11) * inv255;
        out.v2 = (tile2.veg[i00] * w00 + tile2.veg[i10] * w10 + tile2.veg[i01] * w01 + tile2.veg[i11] * w11) * inv255;
        out.b2 = (tile2.bathy[i00] * w00 + tile2.bathy[i10] * w10 + tile2.bathy[i01] * w01 + tile2.bathy[i11] * w11) * inv255;
        out.w2 = 1;
      } else {
        out.r2 = 0.5; out.e2 = 0.5; out.v2 = 0.5; out.b2 = 0.5; out.w2 = 0;
      }
    } else {
      out.r2 = 0.5; out.e2 = 0.5; out.v2 = 0.5; out.b2 = 0.5; out.w2 = 0;
    }
  }

  private evictIfNeeded(): void {
    for (const key of this.tiles.keys()) {
      if (this.tiles.size <= this.capacity) break;
      if (!this.protectedKeys.has(key)) this.tiles.delete(key);
    }
    for (const key of this.tiles.keys()) {
      if (this.tiles.size <= this.capacity) break;
      this.tiles.delete(key);
    }
  }

  /** Fast smooth 3D value noise on S² (zero allocations). */
  private noise3(x: number, y: number, z: number): number {
    const p = this.perm;
    const fx = Math.floor(x);
    const fy = Math.floor(y);
    const fz = Math.floor(z);
    const xi = fx & 255;
    const yi = fy & 255;
    const zi = fz & 255;

    const xf = x - fx;
    const yf = y - fy;
    const zf = z - fz;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const w = zf * zf * (3 - 2 * zf);

    const a = p[xi] + yi;
    const aa = p[a] + zi;
    const ab = p[a + 1] + zi;
    const b = p[xi + 1] + yi;
    const ba = p[b] + zi;
    const bb = p[b + 1] + zi;

    const x00 = p[aa] + u * (p[ba] - p[aa]);
    const x10 = p[ab] + u * (p[bb] - p[ab]);
    const x01 = p[aa + 1] + u * (p[ba + 1] - p[aa + 1]);
    const x11 = p[ab + 1] + u * (p[bb + 1] - p[ab + 1]);

    const y0 = x00 + v * (x10 - x00);
    const y1 = x01 + v * (x11 - x01);
    return (y0 + w * (y1 - y0)) / 255;
  }

  clear(): void {
    this.tiles.clear();
    this.lastGenMs = 0;
  }
}
