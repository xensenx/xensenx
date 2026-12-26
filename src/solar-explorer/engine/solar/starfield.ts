import type { RenderBudget } from './render-budget.js';
import { createSeededRng } from './orbit-math.js';
import type { CameraFrameBasis } from './camera.js';
import type { StarfieldConfig } from './types.js';

interface SphereStar {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  readonly alpha: number;
  readonly rgb: string;
}

interface DistantGalaxy {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radiusPx: number;
  readonly aspect: number;
  readonly tiltRad: number;
  readonly alpha: number;
  readonly kind: 'spiral' | 'elliptical';
}

interface DistantCluster {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly spreadRad: number;
  readonly coreAlpha: number;
  readonly members: readonly { readonly u: number; readonly v: number; readonly r: number; readonly a: number; readonly rgb: string }[];
}

interface DistantNebula {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radiusPx: number;
  readonly aspect: number;
  readonly tiltRad: number;
  readonly alpha: number;
  readonly variant: 0 | 1;
}

const STAR_TINTS = [
  '212, 224, 246', // pale cool blue-white
  '222, 230, 242', // neutral cool-white
  '236, 233, 225', // warm-neutral white
  '244, 226, 200', // subtle warm-white
  '200, 214, 242', // distant pale blue
  '228, 228, 232', // soft neutral gray-white
] as const;

const GAL_ATLAS_W = 384;
const GAL_ATLAS_H = 192;
const GAL_BLIT_W = 224;
const GAL_BLIT_H = 126;

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;
const INV_TWO_PI = 1 / TWO_PI;
const INV_PI = 1 / Math.PI;

/** Fixed orthonormal galactic basis tilted ~34° from the ecliptic plane. */
const GAL_RIGHT = normVec(0.94, 0.24, -0.24);
const GAL_UP = normVec(-0.29, 0.88, -0.37); // galactic north pole
const GAL_FWD = normVec(
  GAL_RIGHT.y * GAL_UP.z - GAL_RIGHT.z * GAL_UP.y,
  GAL_RIGHT.z * GAL_UP.x - GAL_RIGHT.x * GAL_UP.z,
  GAL_RIGHT.x * GAL_UP.y - GAL_RIGHT.y * GAL_UP.x,
);

/**
 * Deterministic 3D celestial deep-space background positioned strictly at infinity.
 *
 * Layers (all anchored to fixed celestial unit vectors — zero translation parallax,
 * zero magnification when zooming toward planets/Sun, zero per-frame noise work):
 *  1. Cached diffuse Milky Way-inspired galactic band (384×192 RGBA atlas projected
 *     into a reused 224×126 blit buffer only when camera orientation/width changes).
 *  2. Small number of distant celestial objects (faint elliptical/spiral galaxies,
 *     diffuse star clusters, and barely visible desaturated nebular wisps).
 *  3. Moderately populated 3D spherical starfield (~72% uniform sky + ~28% clustered
 *     naturally along the galactic plane).
 */
export class SphericalStarfield {
  private readonly stars: readonly SphereStar[];
  private readonly galaxies: readonly DistantGalaxy[];
  private readonly clusters: readonly DistantCluster[];
  private readonly nebulae: readonly DistantNebula[];
  private readonly perm = new Uint8Array(512);

  // Cached diffuse galactic atlas (re-baked ONLY when galacticWidth changes)
  private galAtlas: Uint8Array | null = null;
  private galAtlasWidthKey = '';

  // Reused low-res screen-space galactic blit buffer
  private blitCanvas: HTMLCanvasElement | null = null;
  private blitCtx: CanvasRenderingContext2D | null = null;
  private blitImg: ImageData | null = null;
  private lastBlitKey = '';

  // Tiny pre-baked cached sprite textures for distant galaxies & faint nebulae
  private spiralSprite: HTMLCanvasElement | null = null;
  private ellipSprite: HTMLCanvasElement | null = null;
  private nebulaSprites: (HTMLCanvasElement | null)[] = [null, null];

  constructor(seed: number, count = 2400) {
    const rng = createSeededRng(seed ^ 0x9e3779b9);

    // Deterministic permutation table for galactic band dust lanes & diffuse starlight.
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];

    // 1. Stars: ~72% uniform sky + ~28% naturally clustered inside the galactic band.
    const list: SphereStar[] = [];
    const bandCount = Math.floor(count * 0.28);
    const uniformCount = count - bandCount;

    for (let i = 0; i < uniformCount; i++) {
      const u = rng() * 2 - 1;
      const phi = rng() * TWO_PI;
      const s = Math.sqrt(Math.max(0, 1 - u * u));
      list.push(makeStar(s * Math.cos(phi), u, s * Math.sin(phi), rng, false));
    }

    for (let i = 0; i < bandCount; i++) {
      // Box-Muller-like soft concentration around the galactic equator (never a hard edge).
      const lat = ((rng() + rng() + rng()) / 3 - 0.5) * 0.62;
      const lon = rng() * TWO_PI;
      const cl = Math.cos(lat);
      const gx = cl * Math.cos(lon);
      const gy = Math.sin(lat);
      const gz = cl * Math.sin(lon);
      // Map galactic local -> world celestial unit direction.
      const x = gx * GAL_RIGHT.x + gy * GAL_UP.x + gz * GAL_FWD.x;
      const y = gx * GAL_RIGHT.y + gy * GAL_UP.y + gz * GAL_FWD.y;
      const z = gx * GAL_RIGHT.z + gy * GAL_UP.z + gz * GAL_FWD.z;
      list.push(makeStar(x, y, z, rng, true));
    }
    this.stars = list;

    // 2. Four exceptionally distant, faint elliptical / spiral galaxies (celestial-anchored).
    const galSpecs: readonly [number, number, number, number, number, number, number, 'spiral' | 'elliptical'][] = [
      [-0.64, 0.56, -0.52, 22, 0.36, 0.62, 0.24, 'spiral'],
      [0.72, -0.44, -0.54, 17, 0.52, -0.48, 0.20, 'elliptical'],
      [-0.38, -0.62, 0.68, 19, 0.30, 1.05, 0.19, 'spiral'],
      [0.44, 0.68, 0.58, 14, 0.58, -0.82, 0.18, 'elliptical'],
    ];
    this.galaxies = galSpecs.map(([x, y, z, radiusPx, aspect, tiltRad, alpha, kind]) => {
      const n = normVec(x, y, z);
      return { x: n.x, y: n.y, z: n.z, radiusPx, aspect, tiltRad, alpha, kind };
    });

    // 3. Three small diffuse star clusters (tight deterministic clusters of micro-stars).
    const clDirs = [
      normVec(0.58, 0.32, -0.75),
      normVec(-0.74, -0.18, -0.65),
      normVec(-0.26, 0.42, 0.87),
    ];
    this.clusters = clDirs.map((dir, ci) => {
      const memberCount = 16 + (ci % 2) * 5;
      const members: { u: number; v: number; r: number; a: number; rgb: string }[] = [];
      for (let m = 0; m < memberCount; m++) {
        const ang = rng() * TWO_PI;
        const dist = Math.pow(rng(), 1.45);
        members.push({
          u: Math.cos(ang) * dist,
          v: Math.sin(ang) * dist,
          r: 0.42 + (1 - dist) * 0.46,
          a: 0.12 + (1 - dist) * 0.34 * rng(),
          rgb: STAR_TINTS[Math.floor(rng() * 4)],
        });
      }
      return { x: dir.x, y: dir.y, z: dir.z, spreadRad: 0.018 + ci * 0.003, coreAlpha: 0.09, members };
    });

    // 4. Two barely visible desaturated nebular wisps nestled near the galactic plane.
    const nebDirs = [
      { dir: normVec(0.28, -0.14, -0.95), r: 62, aspect: 0.56, tilt: 0.42, alpha: 0.11, variant: 0 as const },
      { dir: normVec(-0.82, 0.12, 0.56), r: 54, aspect: 0.48, tilt: -0.58, alpha: 0.09, variant: 1 as const },
    ];
    this.nebulae = nebDirs.map((n) => ({
      x: n.dir.x, y: n.dir.y, z: n.dir.z,
      radiusPx: n.r, aspect: n.aspect, tiltRad: n.tilt, alpha: n.alpha, variant: n.variant,
    }));
  }

  /**
   * Projects celestial background strictly through the active camera rotation basis
   * (zero translation parallax, zero magnification during planetary approach).
   */
  draw(
    ctx: CanvasRenderingContext2D,
    basis: CameraFrameBasis,
    width: number,
    height: number,
    config: StarfieldConfig,
  ): void {
    const galVis = clampNum(config.galacticVisibility ?? 0.72, 0, 1.5);
    const galWidth = clampNum(config.galacticWidth ?? 1.0, 0.5, 1.8);
    const distVis = clampNum(config.distantObjectsVisibility ?? 0.75, 0, 1.5);
    const starDens = clampNum(config.density, 0, 1);
    const starBright = Math.max(0, config.brightness);

    // 1. Cached diffuse galactic band (drawn first, deepest background layer).
    if (galVis > 0.01) {
      this.drawGalacticBand(ctx, basis, width, height, galVis, galWidth);
    }

    // 2. Faint distant galaxies, nebular wisps & diffuse star clusters.
    if (distVis > 0.01) {
      this.drawDistantObjects(ctx, basis, width, height, distVis);
    }

    // 3. Spherical starfield (tiny faint points + subtle warm/cool tints).
    const stars = this.stars;
    const count = Math.floor(stars.length * starDens);
    if (count <= 0 || starBright <= 0.01) return;

    const rx0 = basis.right.x;
    const ry0 = basis.right.y;
    const rz0 = basis.right.z;
    const ux0 = basis.up.x;
    const uy0 = basis.up.y;
    const uz0 = basis.up.z;
    const fx0 = basis.forward.x;
    const fy0 = basis.forward.y;
    const fz0 = basis.forward.z;
    const focal = basis.focalPx;
    const hw = basis.halfW;
    const hh = basis.halfH;
    const twoPi = TWO_PI;

    for (let i = 0; i < count; i++) {
      const s = stars[i];
      const fDot = s.x * fx0 + s.y * fy0 + s.z * fz0;
      if (fDot <= 0.08) continue;

      const inv = focal / fDot;
      const sx = hw + (s.x * rx0 + s.y * ry0 + s.z * rz0) * inv;
      const sy = hh - (s.x * ux0 + s.y * uy0 + s.z * uz0) * inv;
      if (sx < -3 || sx > width + 3 || sy < -3 || sy > height + 3) continue;

      const a = Math.min(0.90, s.alpha * starBright);
      if (a < 0.014) continue;

      ctx.fillStyle = `rgba(${s.rgb}, ${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, s.radius, 0, twoPi);
      ctx.fill();
    }
  }

  /** Projects cached diffuse galactic band into a reused 224×126 offscreen blit buffer. */
  private drawGalacticBand(
    ctx: CanvasRenderingContext2D,
    basis: CameraFrameBasis,
    width: number,
    height: number,
    vis: number,
    galWidth: number,
  ): void {
    this.atlasWidthRequest = galWidth;
    if (!this.galAtlas) return;

    if (!this.blitCanvas) {
      this.blitCanvas = document.createElement('canvas');
      this.blitCanvas.width = GAL_BLIT_W;
      this.blitCanvas.height = GAL_BLIT_H;
      this.blitCtx = this.blitCanvas.getContext('2d');
      this.blitImg = this.blitCtx ? this.blitCtx.createImageData(GAL_BLIT_W, GAL_BLIT_H) : null;
    }
    const bCtx = this.blitCtx;
    const bImg = this.blitImg;
    if (!bCtx || !bImg || !this.galAtlas) return;

    const r = basis.right;
    const u = basis.up;
    const f = basis.forward;
    const aspect = width / Math.max(1, height);
    const fovScale = Math.max(0.1, basis.focalPx / Math.max(1, basis.halfH));
    const bKey =
      `${this.galAtlasWidthKey}|${Math.round(r.x * 200)},${Math.round(r.y * 200)},${Math.round(r.z * 200)}` +
      `|${Math.round(f.x * 200)},${Math.round(f.y * 200)},${Math.round(f.z * 200)}` +
      `|${aspect.toFixed(2)}|${fovScale.toFixed(2)}`;

    if (bKey !== this.lastBlitKey) {
      this.lastBlitKey = bKey;
      const atlas = this.galAtlas;
      const bytes = bImg.data;
      const invFov = 1 / fovScale;

      for (let py = 0; py < GAL_BLIT_H; py++) {
        const ny = (1 - (py + 0.5) / (GAL_BLIT_H * 0.5)) * invFov;
        for (let px = 0; px < GAL_BLIT_W; px++) {
          const nx = (((px + 0.5) / (GAL_BLIT_W * 0.5)) - 1) * aspect * invFov;
          // Camera ray direction in world space (strictly rotation-only — zero parallax!)
          const wx = f.x + r.x * nx + u.x * ny;
          const wy = f.y + r.y * nx + u.y * ny;
          const wz = f.z + r.z * nx + u.z * ny;
          const invLen = 1 / (Math.hypot(wx, wy, wz) || 1);
          const dx = wx * invLen;
          const dy = wy * invLen;
          const dz = wz * invLen;

          // Project into tilted galactic frame
          const gx = dx * GAL_RIGHT.x + dy * GAL_RIGHT.y + dz * GAL_RIGHT.z;
          const gy = dx * GAL_UP.x + dy * GAL_UP.y + dz * GAL_UP.z;
          const gz = dx * GAL_FWD.x + dy * GAL_FWD.y + dz * GAL_FWD.z;

          const uu = (Math.atan2(gx, gz) + Math.PI) * INV_TWO_PI;
          const vv = (HALF_PI - Math.asin(gy < -1 ? -1 : gy > 1 ? 1 : gy)) * INV_PI;

          const afx = uu * GAL_ATLAS_W - 0.5;
          const afy = vv * GAL_ATLAS_H - 0.5;
          const x0 = Math.floor(afx);
          const y0 = Math.floor(afy);
          const tx = afx - x0;
          const ty = afy - y0;
          const ix0 = ((x0 % GAL_ATLAS_W) + GAL_ATLAS_W) % GAL_ATLAS_W;
          const ix1 = ix0 === GAL_ATLAS_W - 1 ? 0 : ix0 + 1;
          const iy0 = y0 < 0 ? 0 : y0 >= GAL_ATLAS_H ? GAL_ATLAS_H - 1 : y0;
          const iy1 = iy0 === GAL_ATLAS_H - 1 ? iy0 : iy0 + 1;

          const row0 = iy0 * GAL_ATLAS_W;
          const row1 = iy1 * GAL_ATLAS_W;
          const i00 = (row0 + ix0) * 4;
          const i10 = (row0 + ix1) * 4;
          const i01 = (row1 + ix0) * 4;
          const i11 = (row1 + ix1) * 4;
          const w00 = (1 - tx) * (1 - ty);
          const w10 = tx * (1 - ty);
          const w01 = (1 - tx) * ty;
          const w11 = tx * ty;

          const o4 = (py * GAL_BLIT_W + px) * 4;
          bytes[o4] = atlas[i00] * w00 + atlas[i10] * w10 + atlas[i01] * w01 + atlas[i11] * w11;
          bytes[o4 + 1] = atlas[i00 + 1] * w00 + atlas[i10 + 1] * w10 + atlas[i01 + 1] * w01 + atlas[i11 + 1] * w11;
          bytes[o4 + 2] = atlas[i00 + 2] * w00 + atlas[i10 + 2] * w10 + atlas[i01 + 2] * w01 + atlas[i11 + 2] * w11;
          bytes[o4 + 3] = atlas[i00 + 3] * w00 + atlas[i10 + 3] * w10 + atlas[i01 + 3] * w01 + atlas[i11 + 3] * w11;
        }
      }
      bCtx.putImageData(bImg, 0, 0);
    }

    ctx.save();
    ctx.globalAlpha = clampNum(vis * 0.85, 0, 1);
    ctx.drawImage(this.blitCanvas!, 0, 0, width, height);
    ctx.restore();
  }

  private atlasWidthRequest: number | null = null;
  private atlasJob: { key: string; rows: Generator<void, Uint8Array> } | null = null;

  refine(budget: RenderBudget): boolean {
    const width = this.atlasWidthRequest;
    this.atlasWidthRequest = null;
    const key = width?.toFixed(2);
    if (this.atlasJob && this.atlasJob.key !== key) {
      this.atlasJob = null;
    }
    if (width === null || key === this.galAtlasWidthKey) return false;

    this.atlasJob ??= { key: width.toFixed(2), rows: this.bakeGalacticAtlas(width) };
    while (budget.available) {
      const step = budget.step('sky', this.atlasJob.rows);
      if (step.done) {
        this.galAtlas = step.value;
        this.galAtlasWidthKey = this.atlasJob.key;
        this.lastBlitKey = '';
        this.atlasJob = null;
        break;
      }
    }
    return true;
  }

  /** Bakes the desaturated Milky Way band (cool gray-blue + warm-neutral core + dark dust lanes). */
  private *bakeGalacticAtlas(widthMult: number): Generator<void, Uint8Array> {
    const out = new Uint8Array(GAL_ATLAS_W * GAL_ATLAS_H * 4);
    const bandSigma = 0.21 * clampNum(widthMult, 0.5, 1.8);
    const invTwoS2 = 1 / (2 * bandSigma * bandSigma);

    for (let py = 0; py < GAL_ATLAS_H; py++) {
      const lat = HALF_PI - (py + 0.5) * (Math.PI / GAL_ATLAS_H);
      const cosLat = Math.cos(lat);
      const by = Math.sin(lat);

      // Primary soft Gaussian galactic plane envelope
      const baseEnv = Math.exp(-(lat * lat) * invTwoS2);
      if (baseEnv < 0.015) continue;

      for (let px = 0; px < GAL_ATLAS_W; px++) {
        const lon = (px + 0.5) * (TWO_PI / GAL_ATLAS_W) - Math.PI;
        const bx = cosLat * Math.sin(lon);
        const bz = cosLat * Math.cos(lon);

        // Domain-warped organic cloud structure (zero meridian seams!)
        const w1 = this.noise3(bx * 2.6 + 3.1, by * 2.6 - 1.7, bz * 2.6 + 4.3) - 0.5;
        const w2 = this.noise3(bx * 5.2 - 2.4, by * 5.2 + 3.8, bz * 5.2 - 1.2) - 0.5;

        const cloudMacro = this.noise3(bx * 3.8 + w1 * 0.7, by * 5.4 - w1 * 0.3, bz * 3.8 - w1 * 0.6);
        const cloudFine = this.noise3(bx * 8.4 + w2 * 0.4, by * 11.0 + w2 * 0.25, bz * 8.4 - w2 * 0.35);

        // Soft bulge/core warmth concentrated toward one longitude (Milky Way center at lon ≈ -0.4 rad)
        const dCore = Math.cos(lon + 0.42) * 0.5 + 0.5;
        const coreBulge = Math.pow(dCore, 2.8) * Math.exp(-(lat * lat) / (bandSigma * bandSigma * 3.2));

        // Subtle dark dust lanes slicing irregularly along the galactic equator
        const laneNoise = this.noise3(bx * 4.9 + w1 * 0.85 + 7.2, by * 9.5 + w2 * 0.3, bz * 4.9 - w1 * 0.7);
        const dustRidge = 1 - Math.abs(laneNoise * 2 - 1);
        const dustMask =
          Math.pow(dustRidge, 3.2) *
          Math.exp(-(lat * lat) / (bandSigma * bandSigma * 0.42)) *
          0.62;

        const density =
          baseEnv *
          (0.45 + 0.65 * cloudMacro + 0.28 * cloudFine) *
          (0.88 + 0.52 * coreBulge) *
          (1 - dustMask);

        const alpha = clampNum(density * 0.145, 0, 0.20);
        if (alpha < 0.004) continue;

        // Desaturated gray-blue outer starlight -> faint warm-neutral core dustlight (NO pink/purple!)
        const warmT = clampNum(coreBulge * 0.85 + (cloudMacro - 0.45) * 0.25, 0, 1);
        const r = Math.round(122 + warmT * 52);
        const g = Math.round(138 + warmT * 26);
        const b = Math.round(162 - warmT * 12);

        const o4 = (py * GAL_ATLAS_W + px) * 4;
        out[o4] = r;
        out[o4 + 1] = g;
        out[o4 + 2] = b;
        out[o4 + 3] = Math.round(alpha * 255);
      }
      yield;
    }
    return out;
  }

  /** Renders faint distant galaxies, diffuse star clusters & muted nebular wisps at infinity. */
  private drawDistantObjects(
    ctx: CanvasRenderingContext2D,
    basis: CameraFrameBasis,
    width: number,
    height: number,
    vis: number,
  ): void {
    const r = basis.right;
    const u = basis.up;
    const f = basis.forward;
    const focal = basis.focalPx;
    const hw = basis.halfW;
    const hh = basis.halfH;

    // 1. Faint nebular wisps (pre-baked cached sprites)
    for (let i = 0; i < this.nebulae.length; i++) {
      const n = this.nebulae[i];
      const fDot = n.x * f.x + n.y * f.y + n.z * f.z;
      if (fDot <= 0.14) continue;
      const inv = focal / fDot;
      const sx = hw + (n.x * r.x + n.y * r.y + n.z * r.z) * inv;
      const sy = hh - (n.x * u.x + n.y * u.y + n.z * u.z) * inv;
      const rad = n.radiusPx;
      if (sx + rad < 0 || sx - rad > width || sy + rad < 0 || sy - rad > height) continue;

      const sp = this.getNebulaSprite(n.variant);
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(n.tiltRad);
      ctx.scale(1, n.aspect);
      ctx.globalAlpha = clampNum(n.alpha * vis, 0, 0.24);
      ctx.drawImage(sp, -rad, -rad, rad * 2, rad * 2);
      ctx.restore();
    }

    // 2. Distant elliptical & spiral galaxies (pre-baked cached sprites)
    for (let i = 0; i < this.galaxies.length; i++) {
      const g = this.galaxies[i];
      const fDot = g.x * f.x + g.y * f.y + g.z * f.z;
      if (fDot <= 0.14) continue;
      const inv = focal / fDot;
      const sx = hw + (g.x * r.x + g.y * r.y + g.z * r.z) * inv;
      const sy = hh - (g.x * u.x + g.y * u.y + g.z * u.z) * inv;
      const rad = g.radiusPx;
      if (sx + rad < 0 || sx - rad > width || sy + rad < 0 || sy - rad > height) continue;

      const sp = g.kind === 'spiral' ? this.getSpiralSprite() : this.getEllipSprite();
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(g.tiltRad);
      ctx.scale(1, g.aspect);
      ctx.globalAlpha = clampNum(g.alpha * vis, 0, 0.42);
      ctx.drawImage(sp, -rad, -rad, rad * 2, rad * 2);
      ctx.restore();
    }

    // 3. Small diffuse star clusters
    for (let i = 0; i < this.clusters.length; i++) {
      const c = this.clusters[i];
      const fDot = c.x * f.x + c.y * f.y + c.z * f.z;
      if (fDot <= 0.14) continue;
      const inv = focal / fDot;
      const sx = hw + (c.x * r.x + c.y * r.y + c.z * r.z) * inv;
      const sy = hh - (c.x * u.x + c.y * u.y + c.z * u.z) * inv;
      const spreadPx = Math.max(10, Math.min(28, c.spreadRad * focal));
      if (sx + spreadPx < 0 || sx - spreadPx > width || sy + spreadPx < 0 || sy - spreadPx > height) continue;

      const halo = ctx.createRadialGradient(sx, sy, 0, sx, sy, spreadPx * 1.1);
      halo.addColorStop(0, `rgba(210, 222, 238, ${(c.coreAlpha * vis).toFixed(3)})`);
      halo.addColorStop(1, 'rgba(210, 222, 238, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(sx, sy, spreadPx * 1.1, 0, TWO_PI);
      ctx.fill();

      for (let m = 0; m < c.members.length; m++) {
        const mb = c.members[m];
        const a = Math.min(0.75, mb.a * vis);
        if (a < 0.02) continue;
        ctx.fillStyle = `rgba(${mb.rgb}, ${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx + mb.u * spreadPx, sy + mb.v * spreadPx, mb.r, 0, TWO_PI);
        ctx.fill();
      }
    }
  }

  private getSpiralSprite(): HTMLCanvasElement {
    if (this.spiralSprite) return this.spiralSprite;
    const size = 48;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    if (ctx) {
      const half = size * 0.5;
      const g = ctx.createRadialGradient(half, half, 0, half, half, half);
      g.addColorStop(0, 'rgba(242, 232, 214, 0.95)');
      g.addColorStop(0.20, 'rgba(214, 212, 216, 0.55)');
      g.addColorStop(0.55, 'rgba(156, 170, 192, 0.22)');
      g.addColorStop(1, 'rgba(140, 156, 180, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);

      // Subtle logarithmic spiral arm hints
      ctx.strokeStyle = 'rgba(200, 210, 226, 0.28)';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      for (let arm = 0; arm < 2; arm++) {
        ctx.beginPath();
        const baseA = arm * Math.PI;
        for (let k = 0; k <= 16; k++) {
          const t = k / 16;
          const r = 3 + t * (half - 6);
          const a = baseA + t * 2.25;
          const x = half + Math.cos(a) * r;
          const y = half + Math.sin(a) * r;
          if (k === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
    this.spiralSprite = c;
    return c;
  }

  private getEllipSprite(): HTMLCanvasElement {
    if (this.ellipSprite) return this.ellipSprite;
    const size = 48;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    if (ctx) {
      const half = size * 0.5;
      const g = ctx.createRadialGradient(half, half, 0, half, half, half);
      g.addColorStop(0, 'rgba(238, 228, 210, 0.92)');
      g.addColorStop(0.28, 'rgba(206, 204, 206, 0.48)');
      g.addColorStop(0.68, 'rgba(154, 162, 178, 0.16)');
      g.addColorStop(1, 'rgba(140, 150, 168, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
    }
    this.ellipSprite = c;
    return c;
  }

  private getNebulaSprite(variant: 0 | 1): HTMLCanvasElement {
    const existing = this.nebulaSprites[variant];
    if (existing) return existing;
    const size = 64;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    if (ctx) {
      const img = ctx.createImageData(size, size);
      const data = img.data;
      const off = variant === 0 ? 5.3 : -8.7;
      for (let py = 0; py < size; py++) {
        const ny = (py + 0.5) / (size * 0.5) - 1;
        for (let px = 0; px < size; px++) {
          const nx = (px + 0.5) / (size * 0.5) - 1;
          const r2 = nx * nx + ny * ny;
          if (r2 >= 1) continue;
          const falloff = Math.pow(1 - r2, 2.0);
          const n = this.noise3(nx * 2.2 + off, ny * 2.2 - off, off * 0.35);
          const wisp = Math.pow(clampNum(n * 1.15 - 0.15, 0, 1), 1.35);
          const a = falloff * wisp;
          const o4 = (py * size + px) * 4;
          // Extremely desaturated cool slate-gray / faint warm-neutral tint
          if (variant === 0) {
            data[o4] = 136; data[o4 + 1] = 154; data[o4 + 2] = 176;
          } else {
            data[o4] = 162; data[o4 + 1] = 154; data[o4 + 2] = 148;
          }
          data[o4 + 3] = Math.round(clampNum(a, 0, 1) * 255);
        }
      }
      ctx.putImageData(img, 0, 0);
    }
    this.nebulaSprites[variant] = c;
    return c;
  }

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

  destroy(): void {
    this.atlasJob = null;
    this.atlasWidthRequest = null;
    this.galAtlas = null;
    if (this.blitCanvas) {
      this.blitCanvas.width = 0;
      this.blitCanvas.height = 0;
      this.blitCanvas = null;
    }
    this.blitCtx = null;
    this.blitImg = null;
    for (const c of [this.spiralSprite, this.ellipSprite, this.nebulaSprites[0], this.nebulaSprites[1]]) {
      if (c) { c.width = 0; c.height = 0; }
    }
    this.spiralSprite = null;
    this.ellipSprite = null;
    this.nebulaSprites = [null, null];
  }
}

function makeStar(x: number, y: number, z: number, rng: () => number, inBand: boolean): SphereStar {
  const mag = rng();
  // Mostly tiny and faint; occasional slightly clearer warm/cool/pale-blue stars.
  const radius = mag > 0.975 ? 1.35 : mag > 0.89 ? 0.96 : mag > 0.60 ? 0.68 : 0.44;
  const baseA =
    mag > 0.975
      ? 0.56 + rng() * 0.24
      : mag > 0.89
        ? 0.30 + rng() * 0.16
        : mag > 0.60
          ? 0.14 + rng() * 0.12
          : 0.06 + rng() * 0.09;
  const alpha = inBand ? baseA * 0.82 : baseA;
  const rgb = STAR_TINTS[Math.floor(rng() * STAR_TINTS.length)];
  return { x, y, z, radius, alpha, rgb };
}

function normVec(x: number, y: number, z: number): { x: number; y: number; z: number } {
  const inv = 1 / (Math.hypot(x, y, z) || 1);
  return { x: x * inv, y: y * inv, z: z * inv };
}

function clampNum(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
