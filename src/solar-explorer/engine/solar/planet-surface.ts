import type { PreparedPolygon, PreparedWorld } from '../globe/types.js';
import { MotionQuality, RenderBudget } from './render-budget.js';
import { clamp, createSeededRng } from './orbit-math.js';
import {
  cubeToDir,
  dirToCube,
  gridForLevel,
  packTileKey,
  SurfaceTileCache,
  type TileSampleOut,
  type VisibleTileCoord,
} from './surface-tiles.js';
import { bakeAbyssalAtlas } from './abyssal-surface.js';
import { bakeAlienAtlas } from './alien-surface.js';
import { bakeGlacialAtlas } from './glacial-surface.js';
import {
  bakeVolcanicAtlas,
  buildCraterCatalog,
  evalCraters,
  type CraterDef,
} from './volcanic-surface.js';
import type {
  Mat3,
  PlanetOverviewStyle,
  SurfaceDetailConfig,
  SurfaceDetailDiag,
  Vec3,
} from './types.js';

export const DEFAULT_SURFACE_DETAIL: SurfaceDetailConfig = {
  maxLevel: 2,
  regionalThresholdPx: 210,
  closeThresholdPx: 480,
  cacheBudgetMB: 6,
  showTiles: false,
};

interface ViewportRect {
  x0: number;
  y0: number;
  w: number;
  h: number;
}

interface ViewportBuffers {
  oceanCanvas: HTMLCanvasElement;
  oceanCtx: CanvasRenderingContext2D;
  oceanImg: ImageData;
  landCanvas: HTMLCanvasElement;
  landCtx: CanvasRenderingContext2D;
  landImg: ImageData;
  cloudCanvas: HTMLCanvasElement | null;
  cloudCtx: CanvasRenderingContext2D | null;
  cloudImg: ImageData | null;
  emissiveCanvas: HTMLCanvasElement | null;
  emissiveCtx: CanvasRenderingContext2D | null;
  emissiveImg: ImageData | null;
  slopeRow: Float32Array;
  columns: Float64Array;
  w: number;
  h: number;
  rect: ViewportRect;
}

const VP_FAST_MAX_W = 288;
const VP_FAST_MAX_H = 180;
const VP_FINE_MAX_W = 900;
const VP_FINE_MAX_H = 564;
const ATLAS_BUDGET_BYTES = 24 * 1024 * 1024;

const ATLAS_W = 512;
const ATLAS_H = 256;
const ATLAS_PIXELS = ATLAS_W * ATLAS_H;

const SDF_W = 256;
const SDF_H = 128;

const BLIT_MID = 128;
const BLIT_HIGH = 224;

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;
const INV_TWO_PI = 1 / TWO_PI;
const INV_PI = 1 / Math.PI;

interface BlitBuffer {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  img: ImageData;
  size: number;
  lastKey: string;
}

interface SphereLookup {
  readonly size: number;
  readonly nx: Float32Array;
  readonly ny: Float32Array;
  readonly nz: Float32Array;
  readonly mask: Uint8Array;
}

interface Cyclone {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  readonly swirl: number;
  readonly strength: number;
}

interface PlanetAtlas {
  readonly bodyId: string;
  /** Signed coastal distance on S² (radians, negative=ocean, positive=land), computed once. */
  readonly coastSdf: Float32Array;
  /** Precomputed base terrain fields at ATLAS_W x ATLAS_H so tuning sliders rebuild cheaply. */
  readonly elevBase: Float32Array;
  readonly ridgeBase: Float32Array;
  readonly moistNoise: Float32Array;
  readonly tempNoise: Float32Array;
  /** Cached ocean albedo RGB (ATLAS_W * ATLAS_H * 3). */
  readonly oceanRgb: Uint8Array;
  /** Cached land base albedo RGB before directional hillshading (ATLAS_W * ATLAS_H * 3). */
  readonly landRgb: Uint8Array;
  /** Cached shaded land albedo RGB with sunDirBody hillshading (ATLAS_W * ATLAS_H * 3). */
  landShadedRgb: Uint8Array;
  /** Compact tangent-space terrain normal slopes (sx, sy) for directional hillshading. */
  readonly slopeX: Int8Array;
  readonly slopeY: Int8Array;
  /** Cached filamentary cloud density alpha [0..255] (ATLAS_W * ATLAS_H). */
  cloudAlpha: Uint8Array;
  /** Optional volcanic emissive lava RGB (allocated only for surfaceProfile === 'volcanic'). */
  emissiveRgb: Uint8Array | null;
  /** Shaded volcanic basin RGB so impact craters on ancient basalt plains get directional sun relief. */
  oceanShadedRgb: Uint8Array | null;
  /** Deterministic spherical crater catalog (allocated only for surfaceProfile === 'volcanic'). */
  craters: CraterDef[] | null;
  biomeKey: string;
  shadeKey: string;
  cloudKey: string;
}

interface AtlasBuild extends PlanetAtlas {
  readonly bathyNoise: Float32Array;
  readonly shelfNoise: Float32Array;
}

function makeBlit(size: number): BlitBuffer {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to create planet surface blit canvas.');
  return { canvas, ctx, img: ctx.createImageData(size, size), size, lastKey: '' };
}

function makeSphereLookup(size: number): SphereLookup {
  const total = size * size;
  const nx = new Float32Array(total);
  const ny = new Float32Array(total);
  const nz = new Float32Array(total);
  const mask = new Uint8Array(total);
  const invHalf = 1 / (size * 0.5);

  for (let py = 0; py < size; py++) {
    const y = 1 - (py + 0.5) * invHalf;
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) * invHalf - 1;
      const r2 = x * x + y * y;
      const idx = py * size + px;
      if (r2 <= 1.03) {
        const inv = r2 > 1 ? 1 / Math.sqrt(r2) : 1;
        nx[idx] = x * inv;
        ny[idx] = y * inv;
        nz[idx] = r2 > 1 ? 0 : Math.sqrt(1 - r2);
        mask[idx] = 1;
      }
    }
  }
  return { size, nx, ny, nz, mask };
}

interface AtlasRequest {
  readonly id: string;
  readonly key: string;
  readonly priority: number;
  readonly work: () => Generator<void, PlanetAtlas | undefined>;
}

interface ViewportRequest {
  readonly key: string;
  readonly work: () => Generator<void, void>;
}

/** Body-fixed surface atlases and viewport-aligned detail for the Canvas 2D scene. */
export class PlanetSurfaceRenderer {
  private readonly perm = new Uint8Array(512);
  private readonly cyclones: readonly Cyclone[];
  private readonly atlases = new Map<string, PlanetAtlas>();

  private readonly lookupMid: SphereLookup;
  private readonly lookupHigh: SphereLookup;
  // Tiles contain body-independent fields evaluated with the same seed and cube
  // coordinates for every planet. Each material applies its own biome and weights.
  private readonly tiles: SurfaceTileCache;
  readonly budget = new RenderBudget();
  private readonly quality = new MotionQuality();
  private moving = false;
  needsSettledView = false;
  private atlasRequest: AtlasRequest | null = null;
  private atlasJob: { key: string; work: Generator<void, PlanetAtlas | undefined> } | null = null;
  private viewportRequest: ViewportRequest | null = null;
  private viewportJob: { key: string; work: Generator<void, void> } | null = null;
  private atlasBytes = 0;
  private readonly baseSeed: number;

  private oceanBlit: BlitBuffer | null = null;
  private landBlit: BlitBuffer | null = null;
  private cloudBlit: BlitBuffer | null = null;
  private emissiveBlit: BlitBuffer | null = null;
  private sharedBlitKey = '';

  private vpActive: ViewportBuffers | null = null;
  private vpFast: ViewportBuffers | null = null;
  private vpFine: ViewportBuffers | null = null;
  private vpFastKey = '';
  private vpFineKey = '';
  private lastLevelByBody = new Map<string, 0 | 1 | 2>();
  private lastVisibleTiles: VisibleTileCoord[] = [];
  private pendingWorkFlag = false;
  private activeViewportBody = '';
  private fineProgress = 0;
  private lastRefineMs = 0;
  private readonly tileSampleScratch: TileSampleOut = {
    r1: 0.5, e1: 0.5, v1: 0.5, b1: 0.5, w1: 0,
    r2: 0.5, e2: 0.5, v2: 0.5, b2: 0.5, w2: 0,
  };

  constructor(seed: number) {
    this.baseSeed = seed;
    this.tiles = new SurfaceTileCache(seed);
    const rng = createSeededRng(seed ^ 0x4b1d7f3);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];

    // Pre-generate 3 subtle mid-latitude swirling weather systems on S².
    this.cyclones = [
      makeCyclone(rng, 0.56, 0.34, 2.4, 0.92),
      makeCyclone(rng, -0.49, 0.29, -2.2, 0.85),
      makeCyclone(rng, 0.31, 0.24, 1.8, 0.65),
    ];

    this.lookupMid = makeSphereLookup(BLIT_MID);
    this.lookupHigh = makeSphereLookup(BLIT_HIGH);
  }

  /** Returns true if progressive tile builds, fade-ins, or crisp viewport strips remain pending. */
  get needsMoreWork(): boolean {
    return this.pendingWorkFlag;
  }

  /** Latest diagnostic snapshot for Developer Controls telemetry. */
  get lastDiag(): SurfaceDetailDiag | null {
    const vp = this.vpActive;
    if (!vp) return null;
    const fine = vp === this.vpFine;
    return {
      activeLevel: this.lastLevelByBody.get(this.activeViewportBody) ?? 0,
      visibleTiles: this.lastVisibleTiles.length,
      cachedTiles: this.tiles.size,
      cacheMemoryKB: this.tiles.memoryKB,
      cacheBudgetKB: this.tiles.budgetKB,
      pendingTiles: this.lastVisibleTiles.filter(tile => !this.tiles.has(tile.key)).length,
      refineStage: fine ? 'fine' : 'regional',
      refineProgressPct: fine ? 100 : this.fineProgress,
      lastTileGenMs: this.tiles.lastTileGenMs,
      lastRefineMs: this.lastRefineMs,
      blitSize: `${vp.w}?${vp.h}`,
    };
  }

  get resourceUsage() {
    return { atlasBytes: this.atlasBytes, tileBytes: this.tiles.bytes, work: this.budget.measurements };
  }

  beginFrame(moving: boolean): void {
    this.moving = moving;
    this.pendingWorkFlag = false;
    this.needsSettledView = false;
    this.atlasRequest = null;
    this.viewportRequest = null;
    this.vpActive = null;
  }

  /** Give foreground drawing priority over all procedural jobs in this frame. */
  finishFrame(frameStart: number): void {
    const drawMs = performance.now() - frameStart;
    if (this.moving) this.quality.observe(drawMs);
    this.budget.begin(frameStart, this.moving);

    const atlas = this.atlasRequest;
    if (this.atlasJob && this.atlasJob.key !== atlas?.key) {
      this.atlasJob.work.return(undefined);
      this.atlasJob = null;
    }
    if (atlas) {
      this.pendingWorkFlag = true;
      if (this.budget.available) {
        this.atlasJob ??= { key: atlas.key, work: atlas.work() };
        while (this.budget.available) {
          const result = this.budget.step('atlas', this.atlasJob.work);
          if (result.done) {
            if (result.value) this.storeAtlas(atlas.id, result.value);
            this.atlasJob = null;
            break;
          }
        }
      }
    }

    const viewport = this.viewportRequest;
    if (this.viewportJob && this.viewportJob.key !== viewport?.key) {
      this.viewportJob.work.return();
      this.viewportJob = null;
    }
    if (viewport) {
      this.pendingWorkFlag = true;
      if (this.budget.available) {
        const start = performance.now();
        if (!this.viewportJob) {
          this.refineStage = 'tile';
          this.viewportJob = { key: viewport.key, work: viewport.work() };
        }
        // The generator labels tile and raster units so diagnostics reflect the actual stage.
        while (this.budget.available && this.viewportJob) {
          const work = this.viewportJob.work;
          const result = this.budget.step(this.refineStage, work);
          if (result.done) this.viewportJob = null;
        }
        this.lastRefineMs = performance.now() - start;
      }
    }
  }

  private refineStage: 'tile' | 'raster' = 'tile';

  prepareViewportSurface(
    bodyId: string,
    atlas: PlanetAtlas,
    style: PlanetOverviewStyle,
    detailCfg: SurfaceDetailConfig,
    cx: number,
    cy: number,
    radius: number,
    viewW: number,
    viewH: number,
    bodyToCam: Mat3,
    sunDirCamera: Vec3,
    driftRad: number,
  ): boolean {
    const prev = this.lastLevelByBody.get(bodyId) ?? 0;
    const regional = radius >= detailCfg.regionalThresholdPx * (prev >= 1 ? 0.86 : 1);
    const close = radius >= detailCfg.closeThresholdPx * (prev === 2 ? 0.86 : 1);
    const level = detailCfg.maxLevel >= 2 && close ? 2 : detailCfg.maxLevel >= 1 && regional ? 1 : 0;
    this.lastLevelByBody.set(bodyId, level);
    this.activeViewportBody = bodyId;
    if (level === 0) return false;

    const x0 = Math.max(0, Math.floor(cx - radius - 2));
    const y0 = Math.max(0, Math.floor(cy - radius - 2));
    const vw = Math.min(viewW, Math.ceil(cx + radius + 2)) - x0;
    const vh = Math.min(viewH, Math.ceil(cy + radius + 2)) - y0;
    if (vw <= 4 || vh <= 4) return false;

    const rect: ViewportRect = { x0, y0, w: vw, h: vh };
    const clouds = (style.cloudOpacity ?? 0) >= 0.015 && (style.cloudCoverage ?? 0) >= 0.03;
    const emission = style.surfaceProfile === 'volcanic' && atlas.emissiveRgb !== null;
    const viewKey = `${bodyId}|${level}|${detailCfg.cacheBudgetMB}|${atlas.biomeKey}|${atlas.shadeKey}|${atlas.cloudKey}` +
      `|${x0},${y0},${vw},${vh},${Math.round(cx * 2)},${Math.round(cy * 2)},${Math.round(radius * 2)}` +
      `|${Object.values(bodyToCam).map(value => Math.round(value * 600)).join(',')}` +
      `|${Math.round(sunDirCamera.x * 24)},${Math.round(sunDirCamera.y * 24)},${Math.round(sunDirCamera.z * 24)}` +
      `|${Math.round(driftRad * 180)}|${JSON.stringify(style)}`;

    if (this.vpFine && this.vpFineKey === viewKey) {
      this.vpActive = this.vpFine;
      return true;
    }

    const scale = this.quality.scale;
    const fast = fitAspect(vw, vh, VP_FAST_MAX_W * scale, VP_FAST_MAX_H * scale, 8);
    const fastKey = `${viewKey}|${fast.w}x${fast.h}`;
    if (!this.vpFast || this.vpFastKey !== fastKey) {
      this.vpFast = ensureVpBuffers(this.vpFast, fast.w, fast.h, rect, clouds, emission, true);
      this.rasterizeViewportRows(
        this.vpFast, 0, fast.h, cx, cy, radius, bodyToCam, sunDirCamera, atlas, style, level, driftRad, 0, 0, clouds, true,
      ).next();
      uploadViewportRows(this.vpFast, 0, fast.h);
      this.vpFastKey = fastKey;
    }
    this.vpActive = this.vpFast;
    if (this.moving) {
      this.lastVisibleTiles = [];
      // The next stationary draw resumes full-quality work after the input window.
      this.needsSettledView = true;
      return true;
    }

    const work = function* (this: PlanetSurfaceRenderer): Generator<void, void> {
      this.refineStage = 'tile';
      this.fineProgress = 0;
      this.tiles.protect(new Set());
      this.tiles.setBudgetMB(detailCfg.cacheBudgetMB);
      let visible = this.collectVisibleTiles(cx, cy, radius, rect, bodyToCam, level);
      // Admit complete levels. If a level cannot fit, never rebuild tiles which
      // would evict other tiles needed for the same view.
      if (visible.length > this.tiles.capacity) visible = visible.filter(tile => tile.level === 1);
      if (visible.length > this.tiles.capacity) visible = [];
      this.lastVisibleTiles = visible;

      const pin = new Set(visible.map(tile => tile.key));
      this.tiles.protect(pin);
      try {
        for (const tile of visible) {
          if (!this.tiles.getTile(tile.key)) yield* this.tiles.buildTile(tile.level, tile.face, tile.tx, tile.ty);
        }
        this.refineStage = 'raster';
        yield;

        const level1 = visible.some(tile => tile.level === 1) ? 1 : 0;
        const level2 = visible.some(tile => tile.level === 2) ? 1 : 0;
        const fine = fitAspect(vw, vh, VP_FINE_MAX_W, VP_FINE_MAX_H);
        this.vpFineKey = '';
        const buffer = ensureVpBuffers(this.vpFine, fine.w, fine.h, rect, clouds, emission);
        this.vpFine = buffer;
        yield* this.rasterizeViewportRows(
          buffer, 0, fine.h, cx, cy, radius, bodyToCam, sunDirCamera,
          atlas, style, level, driftRad, level1, level2, clouds, false,
        );
        for (let row = 0; row < fine.h; row += 24) {
          uploadViewportRows(buffer, row, Math.min(row + 24, fine.h));
          yield;
        }
        this.vpFineKey = viewKey;
      } finally {
        this.tiles.protect(new Set());
      }
    }.bind(this);
    this.viewportRequest = { key: viewKey, work };
    return true;
  }

  /** Draws the active viewport-aligned ocean buffer (crisp shoals & deep bathymetry). */
  drawViewportOcean(ctx: CanvasRenderingContext2D): void {
    const vp = this.vpActive;
    if (!vp) return;
    ctx.drawImage(vp.oceanCanvas, 0, 0, vp.w, vp.h, vp.rect.x0, vp.rect.y0, vp.rect.w, vp.rect.h);
  }

  /** Draws the active viewport-aligned land buffer (clipped strictly inside vector land). */
  drawViewportLand(ctx: CanvasRenderingContext2D): void {
    const vp = this.vpActive;
    if (!vp) return;
    ctx.drawImage(vp.landCanvas, 0, 0, vp.w, vp.h, vp.rect.x0, vp.rect.y0, vp.rect.w, vp.rect.h);
  }

  /** Draws the active viewport-aligned cloud buffer (kept naturally soft, shaded by sun). */
  drawViewportClouds(ctx: CanvasRenderingContext2D, style: PlanetOverviewStyle): void {
    const vp = this.vpActive;
    if (!vp?.cloudCanvas || (style.cloudOpacity ?? 0) < 0.015 || (style.cloudCoverage ?? 0) < 0.03) return;
    ctx.drawImage(vp.cloudCanvas, 0, 0, vp.w, vp.h, vp.rect.x0, vp.rect.y0, vp.rect.w, vp.rect.h);
  }

  /** Draws localized emissive volcanic lava AFTER directional lighting (glows softly on night side!). */
  drawViewportEmissive(ctx: CanvasRenderingContext2D, pulse: number, style: PlanetOverviewStyle): void {
    const vp = this.vpActive;
    if (!vp?.emissiveCanvas || style.surfaceProfile !== 'volcanic' || (style.lavaEmissive ?? 0) < 0.02) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = clamp(pulse, 0.5, 1.15);
    ctx.drawImage(vp.emissiveCanvas, 0, 0, vp.w, vp.h, vp.rect.x0, vp.rect.y0, vp.rect.w, vp.rect.h);
    ctx.restore();
  }

  /** Draws L0 emissive volcanic lava AFTER directional lighting. */
  drawEmissiveDetail(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    bodyToCam: Mat3,
    atlas: PlanetAtlas,
    style: PlanetOverviewStyle,
    driftRad: number,
    pulse: number,
  ): void {
    if (style.surfaceProfile !== 'volcanic' || !atlas.emissiveRgb || (style.lavaEmissive ?? 0) < 0.02) return;
    this.syncBlits(radius, bodyToCam, atlas, style, driftRad);
    const s = radius * 2.02;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = clamp(pulse, 0.5, 1.15);
    ctx.drawImage(this.emissiveBlit!.canvas, cx - radius * 1.01, cy - radius * 1.01, s, s);
    ctx.restore();
  }

  /** Optional developer overlay rendering active cube-sphere detail tile bounds & coordinates. */
  drawTileOverlay(
    ctx: CanvasRenderingContext2D,
    bodyId: string,
    cx: number,
    cy: number,
    radius: number,
    bodyToCam: Mat3,
  ): void {
    const vis = this.lastVisibleTiles;
    const cache = this.tiles;
    if (!vis.length || this.activeViewportBody !== bodyId) return;

    const dir = { x: 0, y: 0, z: 0 };
    const project = (face: number, u: number, v: number): { x: number; y: number; z: number } => {
      cubeToDir(face, u, v, dir);
      const px = bodyToCam.m00 * dir.x + bodyToCam.m01 * dir.y + bodyToCam.m02 * dir.z;
      const py = bodyToCam.m10 * dir.x + bodyToCam.m11 * dir.y + bodyToCam.m12 * dir.z;
      const pz = bodyToCam.m20 * dir.x + bodyToCam.m21 * dir.y + bodyToCam.m22 * dir.z;
      return { x: cx + px * radius, y: cy - py * radius, z: pz };
    };

    ctx.save();
    ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < vis.length; i++) {
      const t = vis[i];
      if (t.level === 1 && vis.some((o) => o.level === 2)) continue; // keep overlay uncluttered
      const g = gridForLevel(t.level);
      const u0 = t.tx / g;
      const v0 = t.ty / g;
      const u1 = (t.tx + 1) / g;
      const v1 = (t.ty + 1) / g;
      const ready = cache.has(t.key);

      ctx.strokeStyle = ready ? 'rgba(130, 206, 255, 0.34)' : 'rgba(255, 194, 110, 0.45)';
      ctx.lineWidth = ready ? 0.8 : 1.1;
      ctx.beginPath();
      const steps = 6;
      let started = false;
      const edge = (ua: number, va: number, ub: number, vb: number) => {
        for (let s = 0; s <= steps; s++) {
          const f = s / steps;
          const p = project(t.face, ua + (ub - ua) * f, va + (vb - va) * f);
          if (p.z < -0.02) { started = false; continue; }
          if (!started) { ctx.moveTo(p.x, p.y); started = true; }
          else ctx.lineTo(p.x, p.y);
        }
      };
      edge(u0, v0, u1, v0);
      edge(u1, v0, u1, v1);
      edge(u1, v1, u0, v1);
      edge(u0, v1, u0, v0);
      ctx.stroke();

      const mid = project(t.face, (u0 + u1) * 0.5, (v0 + v1) * 0.5);
      if (mid.z > 0.12) {
        ctx.fillStyle = ready ? 'rgba(190, 228, 255, 0.58)' : 'rgba(255, 212, 146, 0.72)';
        ctx.fillText(`f${t.face}.${t.level}.${t.tx},${t.ty}`, mid.x, mid.y);
      }
    }
    ctx.restore();
  }

  /** Collects visible front-hemisphere cube-sphere tiles inside the viewport rect, sorted center-out. */
  private collectVisibleTiles(
    cx: number,
    cy: number,
    radius: number,
    rect: ViewportRect,
    bodyToCam: Mat3,
    maxLevel: 1 | 2,
  ): VisibleTileCoord[] {
    const out: VisibleTileCoord[] = [];
    const seen = new Set<number>();
    const r00 = bodyToCam.m00, r01 = bodyToCam.m10, r02 = bodyToCam.m20;
    const r10 = bodyToCam.m01, r11 = bodyToCam.m11, r12 = bodyToCam.m21;
    const r20 = bodyToCam.m02, r21 = bodyToCam.m12, r22 = bodyToCam.m22;

    const cube = { face: 0, u: 0, v: 0 };
    const samplesX = 30;
    const samplesY = 22;
    const midX = rect.x0 + rect.w * 0.5;
    const midY = rect.y0 + rect.h * 0.5;

    for (let sy = 0; sy < samplesY; sy++) {
      const py = rect.y0 + (sy / (samplesY - 1)) * rect.h;
      const ny = (cy - py) / radius;
      for (let sx = 0; sx < samplesX; sx++) {
        const px = rect.x0 + (sx / (samplesX - 1)) * rect.w;
        const nx = (px - cx) / radius;
        const r2 = nx * nx + ny * ny;
        if (r2 > 1.03) continue;
        const nz = r2 >= 1 ? 0 : Math.sqrt(1 - r2);
        const invN = r2 > 1 ? 1 / Math.sqrt(r2) : 1;
        const bx = (r00 * nx + r01 * ny) * invN + r02 * nz;
        const by = (r10 * nx + r11 * ny) * invN + r12 * nz;
        const bz = (r20 * nx + r21 * ny) * invN + r22 * nz;

        dirToCube(bx, by, bz, cube);
        const distCenter = Math.hypot(px - midX, py - midY);

        // Always request Level 1 parents so L2 fades seamlessly on top of L1!
        for (let lv: 1 | 2 = 1; lv <= maxLevel; lv = (lv + 1) as 1 | 2) {
          const g = gridForLevel(lv);
          const tx = Math.min(g - 1, Math.floor(cube.u * g));
          const ty = Math.min(g - 1, Math.floor(cube.v * g));
          const key = packTileKey(lv, cube.face, tx, ty);
          if (!seen.has(key)) {
            seen.add(key);
            out.push({ key, level: lv, face: cube.face, tx, ty, priority: distCenter + (lv === 1 ? -10000 : 0) });
          }
          if (lv === 2) break;
        }
      }
    }

    out.sort((a, b) => a.priority - b.priority);
    return out;
  }

  /**
   * Rasterizes rows [rowStart, rowEnd) of the viewport-aligned multiscale surface buffer.
   * Conditions regional/fine cube-sphere tile deltas strictly on the L0 macro biome, ridge,
   * elevation, moisture, temperature, and coastal SDF fields!
   */
  private *rasterizeViewportRows(
    vp: ViewportBuffers,
    rowStart: number,
    rowEnd: number,
    cx: number,
    cy: number,
    radius: number,
    bodyToCam: Mat3,
    sunDirCamera: Vec3,
    atlas: PlanetAtlas,
    style: PlanetOverviewStyle,
    level: 1 | 2,
    driftRad: number,
    levelW1: number,
    levelW2: number,
    drawClouds: boolean,
    preview: boolean,
  ): Generator<void, void> {
    const dw = vp.w;
    const dh = vp.h;
    const stride = vp.oceanImg.width;
    const { x0, y0, w: vw, h: vh } = vp.rect;
    const stepX = vw / dw;
    const stepY = vh / dh;

    // Inverse (transpose) of bodyToCam maps camera normal -> body-fixed vector on S²
    const r00 = bodyToCam.m00, r01 = bodyToCam.m10, r02 = bodyToCam.m20;
    const r10 = bodyToCam.m01, r11 = bodyToCam.m11, r12 = bodyToCam.m21;
    const r20 = bodyToCam.m02, r21 = bodyToCam.m12, r22 = bodyToCam.m22;

    const oBytes = vp.oceanImg.data;
    const lBytes = vp.landImg.data;
    const cBytes = vp.cloudImg?.data;
    const eBytes = vp.emissiveImg?.data;
    const isVolcanic = style.surfaceProfile === 'volcanic' && atlas.emissiveRgb !== null && atlas.craters !== null;
    const isGlacial = style.surfaceProfile === 'glacial';
    const isAbyssal = style.surfaceProfile === 'abyssal';
    const isAlien = style.surfaceProfile === 'alien';
    const oRgb = (isVolcanic || isGlacial || isAbyssal || isAlien) && atlas.oceanShadedRgb ? atlas.oceanShadedRgb : atlas.oceanRgb;
    const lRgb = atlas.landShadedRgb;
    const emRgb = atlas.emissiveRgb;
    const cAlpha = atlas.cloudAlpha;
    const elevA = atlas.elevBase;
    const ridgeA = atlas.ridgeBase;
    const moistA = atlas.moistNoise;
    const tempA = atlas.tempNoise;
    const sdfA = atlas.coastSdf;

    const snowRgb = parseHex(style.polarIceColor ?? '#DCE8EF');
    const mineralRgb = parseHex(style.mineralColor ?? '#9C6244');
    const lavaRgb = parseHex(style.lavaColor ?? '#E87328');
    const cloudRgb: RGB = style.cloudColor ? parseHex(style.cloudColor) : [236, 243, 252];
    const detailGain = clamp(style.terrainDetail ?? 1.0, 0, 1.5);
    const regGain = clamp(style.regionalDetail ?? 1.0, 0, 1.5) * detailGain;
    const fineGain = (level === 2 ? clamp(style.fineDetail ?? 1.0, 0, 1.5) : 0) * detailGain;
    const mtnInt = clamp(style.mountainIntensity ?? 1.05, 0, 1.5);
    const contrast = clamp(style.terrainContrast ?? 1.15, 0.4, 1.8);
    const snowThr = clamp(style.snowElevation ?? 0.78, 0.3, 1.0);
    const craterDens = clamp(style.craterDensity ?? 0.92, 0, 1.5);
    const craterSz = clamp(style.craterSize ?? 1.0, 0.5, 1.8);
    const fracInt = clamp(style.fractureIntensity ?? 0.95, 0, 1.5);
    const lavaCov = clamp(style.lavaCoverage ?? 0.34, 0, 1);
    const lavaEm = clamp(style.lavaEmissive ?? 0.92, 0, 1.5);
    const bRough = clamp(style.basinRoughness ?? 0.22, 0, 1);
    const bRefl = clamp(style.basinReflectivity ?? 0.48, 0, 1);
    const iceRefl = clamp(style.iceReflectivity ?? 0.44, 0, 1);
    const oIceRough = clamp(style.oceanIceRoughness ?? 0.28, 0, 1);
    const iceFracD = clamp(style.iceFractureDensity ?? 0.95, 0, 1.5);
    const contRelief = clamp(style.continentalRelief ?? 1.12, 0.2, 1.8);
    const oBright = clamp(style.oceanBrightness ?? 0.96, 0.6, 1.4);
    const wSmooth = clamp(style.waterSmoothness ?? 0.86, 0, 1);
    const mtnElev = clamp(style.mountainElevation ?? 0.96, 0.2, 1.8);
    const ridgeSharp = clamp(style.mountainRidgeSharpness ?? 0.82, 0.3, 1.8);
    const valleyDepth = clamp(style.valleyDepth ?? 0.82, 0, 1.6);
    const fineGeo = clamp(style.fineGeoIntensity ?? 0.58, 0, 1.5);
    const gShadow = clamp(style.geologicalShadow ?? 0.68, 0, 1.5);
    const wScale = clamp(style.waveScale ?? 0.90, 0.5, 2.0);
    const wDens = clamp(style.waveDensity ?? 0.68, 0, 1.5);
    const wAmp = clamp(style.waveAmplitude ?? 0.48, 0, 1.5);
    const wSpeed = clamp(style.waveSpeed ?? 0.28, 0, 2.0);
    const curInt = clamp(style.oceanCurrentIntensity ?? 0.40, 0, 1.5);
    const subVis = clamp(style.submergedVisibility ?? 0.14, 0, 1);
    const sRefl = clamp(style.surfaceReflectivity ?? 0.28, 0, 1);
    const erInt = clamp(style.erosionIntensity ?? 0.74, 0, 1.5);
    const cRough = clamp(style.continentalRoughness ?? 0.76, 0, 1.5);
    const wavePhase = driftRad * 4.2 * wSpeed;
    const actInt = clamp(style.volcanicActivity ?? 0.82, 0, 1.5);
    const cloudOp = clamp(style.cloudOpacity ?? 0.56, 0, 0.9);
    const uShift = (driftRad * INV_TWO_PI) % 1;
    const crOut = { h: 0, rim: 0, lava: 0 };

    // Half-vector H = normalize(L + V) with V=(0,0,1) for glassy obsidian basin specular sheen.
    let ohx = sunDirCamera.x;
    let ohy = sunDirCamera.y;
    let ohz = sunDirCamera.z + 1;
    const ohLen = Math.hypot(ohx, ohy, ohz) || 1;
    ohx /= ohLen; ohy /= ohLen; ohz /= ohLen;

    // Normalize planar sun direction for sharp directional relief across secondary & fine mountain ridges.
    const sunLen = Math.hypot(sunDirCamera.x, sunDirCamera.y) || 1;
    const sunPx = sunDirCamera.x / sunLen;
    const sunPy = sunDirCamera.y / sunLen;

    const slopeRow = vp.slopeRow;
    const ts = this.tileSampleScratch;
    const wantL2 = level === 2;

    // Pre-filter visible tier-1 craters ONCE per frame against viewport bounding cone (10x faster!).
    let visCraters: CraterDef[] | null = null;
    if (!preview && isVolcanic && atlas.craters) {
      const midSx = x0 + vw * 0.5;
      const midSy = y0 + vh * 0.5;
      const cnx = clamp((midSx - cx) / radius, -0.98, 0.98);
      const cny = clamp((cy - midSy) / radius, -0.98, 0.98);
      const cnz = Math.sqrt(Math.max(0, 1 - cnx * cnx - cny * cny));
      const cbx = r00 * cnx + r01 * cny + r02 * cnz;
      const cby = r10 * cnx + r11 * cny + r12 * cnz;
      const cbz = r20 * cnx + r21 * cny + r22 * cnz;
      const halfDiag = Math.hypot(vw, vh) * 0.5;
      const maxAng = Math.min(Math.PI, Math.asin(clamp(halfDiag / radius, 0, 1)) + 0.14);
      const minCos = Math.cos(maxAng);
      visCraters = [];
      for (let ci = 0; ci < atlas.craters.length; ci++) {
        const cr = atlas.craters[ci];
        if (cr.tier !== 1) continue;
        if (cbx * cr.x + cby * cr.y + cbz * cr.z >= minCos) {
          visCraters.push(cr);
        }
      }
    }

    const columns = vp.columns;
    if (rowStart === 0) {
      for (let px = 0; px < dw; px++) columns[px] = (x0 + (px + 0.5) * stepX - cx) / radius;
    }
    const useL1 = levelW1 > 0.005;
    const useL2 = wantL2 && levelW2 > 0.005;

    for (let py = rowStart; py < rowEnd; py++) {
      const sy = y0 + (py + 0.5) * stepY;
      const ny = (cy - sy) / radius;
      const ny2 = ny * ny;
      let prevH = 0;

      for (let px = 0; px < dw; px++) {
        const o4 = (py * stride + px) * 4;
        const nx = columns[px];
        const r2 = nx * nx + ny2;

        if (r2 > 1.012) {
          oBytes[o4 + 3] = 0;
          lBytes[o4 + 3] = 0;
          if (cBytes) cBytes[o4 + 3] = 0;
          if (eBytes) eBytes[o4 + 3] = 0;
          slopeRow[px] = 0;
          prevH = 0;
          continue;
        }

        const nz = r2 >= 1 ? 0 : Math.sqrt(1 - r2);
        const bx = r00 * nx + r01 * ny + r02 * nz;
        const by = r10 * nx + r11 * ny + r12 * nz;
        const bz = r20 * nx + r21 * ny + r22 * nz;

        // Exact equirectangular UV for L0 macro atlas
        const u = (Math.atan2(bx, bz) + Math.PI) * INV_TWO_PI;
        const absBy = by < -1 ? -1 : by > 1 ? 1 : by;
        const v = (HALF_PI - Math.asin(absBy)) * INV_PI;

        const fx = u * ATLAS_W - 0.5;
        const fy = v * ATLAS_H - 0.5;
        const ax0 = Math.floor(fx);
        const ay0 = Math.floor(fy);
        const tx = fx - ax0;
        const ty = fy - ay0;

        const ix0 = ax0 & (ATLAS_W - 1);
        const ix1 = ix0 === ATLAS_W - 1 ? 0 : ix0 + 1;
        const iy0 = ay0 < 0 ? 0 : ay0 >= ATLAS_H ? ATLAS_H - 1 : ay0;
        const iy1 = iy0 === ATLAS_H - 1 ? iy0 : iy0 + 1;

        const row0 = iy0 * ATLAS_W;
        const row1 = iy1 * ATLAS_W;
        const p00 = row0 + ix0;
        const p10 = row0 + ix1;
        const p01 = row1 + ix0;
        const p11 = row1 + ix1;
        const i00 = p00 * 3;
        const i10 = p10 * 3;
        const i01 = p01 * 3;
        const i11 = p11 * 3;

        const w00 = (1 - tx) * (1 - ty);
        const w10 = tx * (1 - ty);
        const w01 = (1 - tx) * ty;
        const w11 = tx * ty;

        // Bilinear L0 ocean & land foundation
        let oR = oRgb[i00] * w00 + oRgb[i10] * w10 + oRgb[i01] * w01 + oRgb[i11] * w11;
        let oG = oRgb[i00 + 1] * w00 + oRgb[i10 + 1] * w10 + oRgb[i01 + 1] * w01 + oRgb[i11 + 1] * w11;
        let oB = oRgb[i00 + 2] * w00 + oRgb[i10 + 2] * w10 + oRgb[i01 + 2] * w01 + oRgb[i11 + 2] * w11;

        let lR = lRgb[i00] * w00 + lRgb[i10] * w10 + lRgb[i01] * w01 + lRgb[i11] * w11;
        let lG = lRgb[i00 + 1] * w00 + lRgb[i10 + 1] * w10 + lRgb[i01 + 1] * w01 + lRgb[i11 + 1] * w11;
        let lB = lRgb[i00 + 2] * w00 + lRgb[i10 + 2] * w10 + lRgb[i01 + 2] * w01 + lRgb[i11 + 2] * w11;

        let w1 = 0;
        if (!preview) {
          const macroElev = elevA[p00] * w00 + elevA[p10] * w10 + elevA[p01] * w01 + elevA[p11] * w11;
          const macroRidge = ridgeA[p00] * w00 + ridgeA[p10] * w10 + ridgeA[p01] * w01 + ridgeA[p11] * w11;
          const macroMoist = moistA[p00] * w00 + moistA[p10] * w10 + moistA[p01] * w01 + moistA[p11] * w11;
          const macroTemp = tempA[p00] * w00 + tempA[p10] * w10 + tempA[p01] * w01 + tempA[p11] * w11;
          const sdf = sampleSdfBilinear(sdfA, u, v);

          // Deterministic L1 + L2 cube-sphere tile deltas with uniform level weights (ZERO tile seams!)
          let w2 = 0;
          if (useL1 || useL2) {
            this.tiles.sample(bx, by, bz, useL1, useL2, ts);
            w1 = ts.w1 * levelW1 * regGain;
            w2 = ts.w2 * levelW2 * fineGain;
          }

          if (isVolcanic) {
            // --- VOLCANIC MATERIAL SEPARATION: smooth glassy obsidian basins vs rugged cratered continents! ---
            const actZone = clamp(macroTemp + 0.5, 0, 1);
            const rugged = smoothstep(0.28, 0.72, actZone);
            const onLand = sdf >= -0.008;

            // Only evaluate fine tier-1 craters on rugged continents (keeps obsidian basins smooth & distinct!).
            if (onLand && visCraters && visCraters.length > 0) {
              evalCraters(bx, by, bz, visCraters, craterDens, craterSz, -1, crOut);
            } else {
              crOut.h = 0; crOut.rim = 0; crOut.lava = 0;
            }

            let emR = emRgb![i00] * w00 + emRgb![i10] * w10 + emRgb![i01] * w01 + emRgb![i11] * w11;
            let emG = emRgb![i00 + 1] * w00 + emRgb![i10 + 1] * w10 + emRgb![i01 + 1] * w01 + emRgb![i11 + 1] * w11;
            let emB = emRgb![i00 + 2] * w00 + emRgb![i10 + 2] * w10 + emRgb![i01 + 2] * w01 + emRgb![i11 + 2] * w11;

            const microFrac =
              (w1 > 0.005 ? Math.pow(clamp(1 - Math.abs(ts.r1 * 2 - 1), 0, 1), 3.6) * 0.62 * w1 : 0) +
              (w2 > 0.005 ? Math.pow(clamp(1 - Math.abs(ts.r2 * 2 - 1), 0, 1), 4.0) * 0.45 * w2 : 0);

            // Continental height (strong rugged relief + fractures + fine craters)
            const hVal =
              (ts.r1 * 0.55 + ts.e1 * 0.45) * (0.34 + 0.66 * rugged) * w1 * 0.64 * contRelief +
              (ts.r2 * 0.62 + ts.e2 * 0.38) * (0.28 + 0.72 * rugged) * w2 * 0.48 * contRelief +
              crOut.h * 0.66 * contRelief -
              microFrac * 0.24 * fracInt;

            const dx = px > 0 ? hVal - prevH : 0;
            const dy = py > 0 ? slopeRow[px] - hVal : 0;
            prevH = hVal;
            slopeRow[px] = hVal;

            const slopeDot = clamp((-dx * sunPx - dy * sunPy) * 3.4 * mtnInt * contrast, -0.38, 0.38);
            const rockGrain = (w1 > 0.005 ? (ts.e1 - 0.5) * 0.2 * w1 : 0) + (w2 > 0.005 ? (ts.e2 - 0.5) * 0.22 * w2 : 0);
            const fracDark = 1 - clamp(microFrac * 0.42 * fracInt, 0, 0.44);
            const rimLift = crOut.rim * 40;

            // 1. OBSIDIAN BASINS: smooth glassy solidified flow ripples + subtle specular sheen (NO heavy crags!)
            const smoothFlow =
              (w1 > 0.005 ? (ts.b1 - 0.5) * 0.22 * w1 * bRough : 0) +
              (w2 > 0.005 ? (ts.b2 - 0.5) * 0.14 * w2 * bRough : 0);
            const ndlBasin = nx * sunDirCamera.x + ny * sunDirCamera.y + nz * sunDirCamera.z;
            const obsSpec =
              bRefl > 0.01 && ndlBasin > 0.04
                ? Math.pow(Math.max(0, nx * ohx + ny * ohy + nz * ohz), 18) * bRefl * 46 * clamp(ndlBasin * 2.2, 0, 1)
                : 0;
            const oShade = 1 + smoothFlow + slopeDot * 0.18 * bRough;
            oR = clamp(oR * oShade + obsSpec * 0.88, 0, 255);
            oG = clamp(oG * oShade + obsSpec * 0.84, 0, 255);
            oB = clamp(oB * oShade + obsSpec * 0.96, 0, 255);

            // 2. VOLCANIC CONTINENTS: matte dusty basalt, strong mountain ridges, craters, copper streaks
            const minStreak = w1 > 0.005 ? clamp((ts.v1 - 0.48) * 0.48 * w1, 0, 0.26) : 0;
            const lShade = (1 + slopeDot + rockGrain * 0.95) * fracDark;
            lR = lerp(lR * lShade + rimLift, mineralRgb[0], minStreak * 0.56);
            lG = lerp(lG * lShade + rimLift * 0.72, mineralRgb[1], minStreak * 0.56);
            lB = lerp(lB * lShade + rimLift * 0.58, mineralRgb[2], minStreak * 0.56);
            lR = clamp(lR, 0, 255);
            lG = clamp(lG, 0, 255);
            lB = clamp(lB, 0, 255);

            // 3. CONSTRAINED HAIRLINE LAVA: restricted to continents & narrow fractured boundary seams!
            if (actInt > 0.05 && lavaCov > 0.05 && lavaEm > 0.05 && microFrac > 0.54) {
              const geoGate = smoothstep(-0.024, 0.010, sdf);
              const zf = smoothstep(0.54, 0.78, actZone) * geoGate;
              if (zf > 0.01) {
                const lf = clamp(((microFrac - 0.54) / 0.46) * zf * actInt * lavaEm * (0.58 + 0.82 * lavaCov), 0, 0.95);
                // Brighter hot core inside darker cooling orange edge
                const hotCore = smoothstep(0.56, 0.92, lf);
                emR = Math.min(255, emR + lerp(lavaRgb[0] * 0.78, 255, hotCore) * lf * 1.04);
                emG = Math.min(255, emG + lerp(lavaRgb[1] * 0.42, 206, hotCore) * lf * 0.92);
                emB = Math.min(255, emB + lerp(lavaRgb[2] * 0.18, 110, hotCore) * lf * 0.65);
              }
            }

            if (emR > 3 || emG > 2) {
              eBytes![o4] = emR;
              eBytes![o4 + 1] = emG;
              eBytes![o4 + 2] = emB;
              eBytes![o4 + 3] = 255;
            } else {
              eBytes![o4 + 3] = 0;
            }
          } else if (isGlacial) {
            // --- GLACIAL MATERIAL SEPARATION: smooth fractured frozen oceans vs high-relief crystalline continents! ---
            const onLand = sdf >= -0.008;
            const mtnMask = smoothstep(0.12, 0.52, macroRidge * 1.15 + (macroElev - 0.42) * 0.72);
            const fineFrac =
              (w1 > 0.005 ? Math.pow(clamp(1 - Math.abs(ts.r1 * 2 - 1), 0, 1), 4.2) * 0.65 * w1 : 0) +
              (w2 > 0.005 ? Math.pow(clamp(1 - Math.abs(ts.r2 * 2 - 1), 0, 1), 4.6) * 0.45 * w2 : 0);

            const hVal = onLand
              ? (ts.r1 * 0.60 + ts.e1 * 0.40) * (0.30 + 0.70 * mtnMask) * w1 * 0.62 * contRelief +
                (ts.r2 * 0.66 + ts.e2 * 0.34) * (0.26 + 0.74 * mtnMask) * w2 * 0.48 * contRelief
              : (ts.b1 - 0.5) * 0.14 * w1 * oIceRough + fineFrac * 0.18 * oIceRough;

            const dx = px > 0 ? hVal - prevH : 0;
            const dy = py > 0 ? slopeRow[px] - hVal : 0;
            prevH = hVal;
            slopeRow[px] = hVal;

            const slopeDot = clamp((-dx * sunPx - dy * sunPy) * 3.3 * mtnInt * contrast, -0.34, 0.34);

            // 1. FROZEN OCEANS: smooth deep compacted ice + non-emissive pressure ridges & dark fissures + subtle crystalline glint!
            const seaThick = (w1 > 0.005 ? (ts.b1 - 0.5) * 0.24 * w1 : 0) + (w2 > 0.005 ? (ts.b2 - 0.5) * 0.14 * w2 : 0);
            const ndlIce = nx * sunDirCamera.x + ny * sunDirCamera.y + nz * sunDirCamera.z;
            const iceSpec =
              iceRefl > 0.01 && ndlIce > 0.04
                ? Math.pow(Math.max(0, nx * ohx + ny * ohy + nz * ohz), 16) * iceRefl * 44 * clamp(ndlIce * 2.1, 0, 1)
                : 0;
            const leadCrest = clamp((fineFrac - 0.46) * 1.15 * iceFracD, 0, 0.38);
            const leadDark = clamp((fineFrac - 0.74) * 1.4 * iceFracD, 0, 0.32);
            const oShade = 1 + seaThick * (0.45 + 0.55 * oIceRough) + slopeDot * 0.22 * oIceRough;
            oR = clamp(oR * oShade + leadCrest * 34 - leadDark * 26 + iceSpec * 0.78, 0, 255);
            oG = clamp(oG * oShade + leadCrest * 52 - leadDark * 28 + iceSpec * 0.94, 0, 255);
            oB = clamp(oB * oShade + leadCrest * 62 - leadDark * 24 + iceSpec * 1.04, 0, 255);

            // 2. GLACIAL CONTINENTS: crisp crystalline rock ridges, glacial valleys, crevasses, diffuse fresh snow!
            const crev = clamp((fineFrac - 0.48) * 0.9 * iceFracD * (1 - mtnMask * 0.5), 0, 0.42);
            const rockGrain = (w1 > 0.005 ? (ts.e1 - 0.5) * 0.22 * w1 : 0) + (w2 > 0.005 ? (ts.e2 - 0.5) * 0.20 * w2 : 0);
            const lShade = 1 + slopeDot + rockGrain * (0.42 + 0.58 * mtnMask);
            // Subtle cool cyan tint in shaded glacial slopes (approximates subsurface ice scattering!)
            const subT = clamp(-slopeDot * 0.65, 0, 0.22);
            lR = clamp(lR * lShade * (1 - subT * 0.45) - crev * 20, 0, 255);
            lG = clamp(lG * lShade + subT * 10 - crev * 8, 0, 255);
            lB = clamp(lB * lShade + subT * 22 + crev * 8, 0, 255);
          } else if (isAbyssal) {
            // --- DEEP PETROL-TEAL OCEAN (unchanged!) vs WEBXREADER-CLASS MATTE CHARCOAL MOUNTAINS ---
            const onLand = sdf >= -0.008;
            const mtnMask = smoothstep(0.10, 0.48, macroRidge * 1.15 + (macroElev - 0.42) * 0.72);
            const rockMask = smoothstep(0.20, 0.58, macroRidge * 1.1 + Math.max(0, macroElev - 0.44) * 1.2);
            const offshoreDist = Math.max(0, -sdf);
            const openSea = smoothstep(0.024, 0.14, offshoreDist);

            // Use SurfaceTileCache's ALREADY-ridged ts.r1/ts.r2 DIRECTLY (just like WebXReader!)
            // — do NOT fold them with sFold(), which previously flattened ridge crests into mush!
            const hVal = onLand
              ? (ts.r1 * 0.64 + ts.e1 * 0.36) * (0.28 + 0.72 * mtnMask) * w1 * 0.72 * contRelief * mtnElev +
                (ts.r2 * 0.68 + ts.e2 * 0.32) * (0.24 + 0.76 * mtnMask) * w2 * 0.58 * contRelief * fineGeo
              : 0;

            const dx = onLand && px > 0 ? hVal - prevH : 0;
            const dy = onLand && py > 0 ? slopeRow[px] - hVal : 0;
            prevH = onLand ? hVal : 0;
            slopeRow[px] = onLand ? hVal : 0;

            // WebXReader-class diffuse directional relief shading (pure matte — ZERO specular on rock!)
            const slopeDot = onLand
              ? clamp((-dx * sunPx - dy * sunPy) * 3.1 * mtnInt * contrast, -0.34, 0.34)
              : 0;

            // 1. DEEP PETROL-TEAL WATER: broad swells, Fresnel grazing reflection & soft #367D82 sheen
            const roughness = 1 - wSmooth * 0.76;
            const curWarp = w1 > 0.005 ? (ts.b1 - 0.5) * 1.35 : 0;
            const swellCoord = (bx * 0.84 + bz * 0.50 + by * 0.22) * 24.0 * wScale + curWarp + wavePhase;
            // Broad coherent swell group envelope (Miller's Planet long parallel fronts, subtle from orbit!)
            const envRaw = w1 > 0.005 ? ts.v1 * 0.58 + ts.b1 * 0.42 : 0.5;
            const waveEnv = openSea * smoothstep(0.50 - wDens * 0.18, 0.88 - wDens * 0.12, envRaw);
            const primarySwell = Math.sin(swellCoord) * 0.5 + 0.5;
            const flankSwell = Math.sin(swellCoord * 1.95 + 0.7) * 0.5 + 0.5;
            const waveBroad = Math.pow(primarySwell, 2.2) * 0.74 + Math.pow(flankSwell, 2.5) * 0.26;
            const swellSlope = (Math.cos(swellCoord) * 0.74 + Math.cos(swellCoord * 1.95 + 0.7) * 0.26) * waveEnv * wAmp;

            // Subtle directional close-range ocean surface structure (L2 only, suppressed by smoothness!)
            const ripple =
              w2 > 0.005
                ? Math.sin((bx * 0.72 - bz * 0.66) * 72 * wScale + ts.b2 * 2.6 + wavePhase * 1.4) *
                  0.032 * w2 * openSea * (0.35 + 0.65 * roughness)
                : 0;

            // Barely perceptible submerged optical depth shift
            const subFine =
              ((w1 > 0.005 ? (ts.b1 - 0.5) * 0.09 * w1 : 0) + (w2 > 0.005 ? (ts.b2 - 0.5) * 0.07 * w2 : 0)) *
              subVis *
              (0.25 + 0.75 * clamp(1 - offshoreDist / 0.28, 0, 1));

            // Water optical response: soft directional specular + subtle grazing-angle Fresnel!
            const ndlW = nx * sunDirCamera.x + ny * sunDirCamera.y + nz * sunDirCamera.z;
            const dayVis = clamp(ndlW * 1.85 + 0.10, 0, 1);
            const fresnel = Math.pow(clamp(1 - nz, 0, 1), 3.0) * dayVis * sRefl * 0.58;
            const specBase =
              sRefl > 0.01 && ndlW > 0.02
                ? Math.pow(Math.max(0, nx * ohx + ny * ohy + nz * ohz + swellSlope * 0.095), 14) *
                  sRefl * 36 * clamp(ndlW * 1.9, 0, 1) * (0.78 + 0.22 * wSmooth)
                : 0;

            const oShade = clamp(
              1 +
                subFine +
                swellSlope * (0.088 + 0.032 * w2) +
                ripple +
                (w1 > 0.005 ? (ts.v1 - 0.5) * 0.052 * curInt * roughness : 0),
              0.84,
              1.18,
            );
            // Soft blend of grazing Fresnel + wave crest sheen toward restrained reflection #47858A (71, 133, 138)
            const reflMix = clamp(waveBroad * waveEnv * wAmp * 0.14 * dayVis + fresnel, 0, 0.34);
            oR = clamp(lerp(oR * oShade, 71, reflMix) + specBase * 0.54, 0, 255);
            oG = clamp(lerp(oG * oShade, 133, reflMix) + specBase * 0.86, 0, 255);
            oB = clamp(lerp(oB * oShade, 138, reflMix) + specBase * 0.90, 0, 255);

            // 2. ANCIENT MATTE ROCK: WebXReader-class multiscale ridge/erosion relief, ZERO metallic glare!
            if (onLand && (w1 > 0.005 || w2 > 0.005)) {
              const ridgeCrest =
                ((ts.r1 - 0.46) * 0.62 * w1 + (ts.r2 - 0.45) * 0.56 * w2 * fineGeo) *
                mtnMask * (0.75 + 0.25 * ridgeSharp);
              const erodeVal =
                ((ts.e1 - 0.5) * 0.46 * w1 + (ts.e2 - 0.5) * 0.48 * w2 * fineGeo) *
                (0.28 + 0.72 * rockMask) * cRough * erInt;
              const shade = clamp(1 + slopeDot + erodeVal * 0.16 * contrast + ridgeCrest * 0.14, 0.56, 1.22);
              lR *= shade;
              lG *= shade;
              lB *= shade;

              // Cool deep charcoal shadowing inside mountain erosion chutes & valleys (never black holes!)
              if (rockMask > 0.12 && ridgeCrest < -0.02) {
                const dark = clamp(-ridgeCrest * rockMask * 0.64 * gShadow * (0.7 + 0.3 * valleyDepth), 0, 0.28);
                lR *= 1 - dark;
                lG *= 1 - dark * 0.96;
                lB *= 1 - dark * 0.90;
              }

              // Very restrained matte mineral exposure strictly on highest fine crests (#707A7C max!)
              if (w2 > 0.005 && macroElev + macroRidge * 0.45 > 0.56) {
                const crest = smoothstep(0.60, 0.90, ts.r1 * 0.46 + ts.r2 * 0.54) * w2 * mtnMask * fineGeo;
                const minL = clamp(crest * 0.18, 0, 0.18);
                lR = lerp(lR, mineralRgb[0], minL);
                lG = lerp(lG, mineralRgb[1], minL);
                lB = lerp(lB, mineralRgb[2], minL);
              }

              lR = clamp(lR, 0, 255);
              lG = clamp(lG, 0, 255);
              lB = clamp(lB, 0, 255);
            }
            void oBright;
          } else if (isAlien) {
            // --- BLUE-GREEN OCEAN + CRIMSON MARINE BLOOM FILAMENTS vs NATURAL GREEN/GRAY-BROWN MOUNTAINS ---
            const onLand = sdf >= -0.008;
            const offshoreDist = Math.max(0, -sdf);

            if (!onLand && (w1 > 0.005 || w2 > 0.005)) {
              const shelfZ = clamp(1 - offshoreDist / 0.14, 0, 1);
              const bDelta = (ts.b1 - 0.5) * 0.42 * w1 + (ts.b2 - 0.5) * 0.30 * w2;
              const oShift = 1 + bDelta * (0.05 + 0.11 * shelfZ);

              // Detect crimson bloom presence straight from L0 ocean RGB (ZERO extra memory!)
              // and sharpen organic filamentous red-tide detail ONLY inside blooms at L1/L2!
              const bloomSig = clamp((oR - oG) / 52, 0, 1);
              if (bloomSig > 0.04) {
                const fil1 = (ts.b1 - 0.46) * 0.65 * w1;
                const fil2 = (ts.r2 - 0.48) * 0.58 * w2;
                const fMod = (fil1 + fil2) * bloomSig;
                // Positive filaments concentrate toward #571F2C/#A72D40; troughs diffuse softly!
                const coreBoost = clamp(fMod * 0.55, -0.22, 0.36);
                if (coreBoost > 0) {
                  oR = lerp(oR, 167, coreBoost * 0.55);
                  oG = lerp(oG, 45, coreBoost * 0.50);
                  oB = lerp(oB, 64, coreBoost * 0.42);
                } else {
                  const backT = clamp(-coreBoost * 1.15, 0, 0.32);
                  oR = lerp(oR, 35, backT);
                  oG = lerp(oG, 85, backT);
                  oB = lerp(oB, 96, backT);
                }
              }

              // Soft blue-green Fresnel grazing sheen (restrained, non-glossy water response)
              const ndlA = nx * sunDirCamera.x + ny * sunDirCamera.y + nz * sunDirCamera.z;
              const dayA = clamp(ndlA * 1.85 + 0.08, 0, 1);
              const fresA = Math.pow(clamp(1 - nz, 0, 1), 3.1) * dayA * sRefl * 0.46;
              oR = clamp(lerp(oR * oShift, 71, fresA), 0, 255);
              oG = clamp(lerp(oG * oShift, 126, fresA), 0, 255);
              oB = clamp(lerp(oB * oShift, 122, fresA), 0, 255);
            }

            // WebXReader-class crisp multiscale terrain relief (separated from biome coloration!)
            const mtnMask = smoothstep(0.10, 0.48, macroRidge * 1.15 + (macroElev - 0.42) * 0.72);
            const vegMask = smoothstep(0.36, 0.72, macroMoist) * (1 - mtnMask * 0.62);
            const rockMask = smoothstep(0.22, 0.60, macroRidge * 1.1 + Math.max(0, macroElev - 0.46) * 1.2);

            const hVal = onLand
              ? (ts.r1 * 0.64 + ts.e1 * 0.36) * (0.28 + 0.72 * mtnMask) * w1 * 0.72 +
                (ts.r2 * 0.68 + ts.e2 * 0.32) * (0.24 + 0.76 * mtnMask) * w2 * 0.58
              : 0;
            const dx = onLand && px > 0 ? hVal - prevH : 0;
            const dy = onLand && py > 0 ? slopeRow[px] - hVal : 0;
            prevH = onLand ? hVal : 0;
            slopeRow[px] = onLand ? hVal : 0;

            if (onLand && (w1 > 0.005 || w2 > 0.005)) {
              const slopeDot = clamp((-dx * sunPx - dy * sunPy) * 3.15 * mtnInt * contrast, -0.34, 0.34);
              const ridgeCrest = ((ts.r1 - 0.46) * 0.62 * w1 + (ts.r2 - 0.45) * 0.56 * w2) * mtnMask;
              const erodeVal = ((ts.e1 - 0.5) * 0.48 * w1 + (ts.e2 - 0.5) * 0.48 * w2) * (0.3 + 0.7 * rockMask);
              const vegVal = ((ts.v1 - 0.5) * 0.36 * w1 + (ts.v2 - 0.5) * 0.28 * w2) * vegMask;

              const shade = clamp(1 + slopeDot + erodeVal * 0.16 * contrast + ridgeCrest * 0.14, 0.58, 1.24);
              // Keep lush green free of yellow cast!
              lR = lR * shade - vegVal * 10;
              lG = lG * shade + vegVal * 11;
              lB = lB * shade - vegVal * 4;

              if (rockMask > 0.12 && ridgeCrest < -0.02) {
                const dark = clamp(-ridgeCrest * rockMask * 0.60, 0, 0.26);
                lR *= 1 - dark;
                lG *= 1 - dark * 0.96;
                lB *= 1 - dark * 0.92;
              }

              lR = clamp(lR, 0, 255);
              lG = clamp(lG, 0, 255);
              lB = clamp(lB, 0, 255);
            }
          } else if (w1 > 0.005 || w2 > 0.005) {
            // --- OCEAN & COASTAL SHOAL CONDITIONING ---
            if (sdf < 0.03) {
              const shelfZone = clamp(1 - Math.max(0, -sdf) / 0.14, 0, 1);
              const bDelta = ((ts.b1 - 0.5) * 0.65 * w1 + (ts.b2 - 0.5) * 0.45 * w2);
              const oShift = 1 + bDelta * (0.14 + 0.22 * shelfZone);
              oR = clamp(oR * oShift + shelfZone * bDelta * 14, 0, 255);
              oG = clamp(oG * oShift + shelfZone * bDelta * 22, 0, 255);
              oB = clamp(oB * oShift + shelfZone * bDelta * 16, 0, 255);
            }

            // --- LAND CONDITIONED ON MACRO BIOME, MOUNTAINS & ELEVATION ---
            const mtnMask = smoothstep(0.10, 0.48, macroRidge * 1.15 + (macroElev - 0.42) * 0.72);
            const vegMask = smoothstep(0.38, 0.72, macroMoist) * (1 - mtnMask * 0.62);
            const rockMask = smoothstep(0.24, 0.62, macroRidge * 1.1 + Math.max(0, macroElev - 0.48) * 1.2);

            // Combined micro-elevation signal for fast directional ridge hillshading
            const hVal =
              (ts.r1 * 0.64 + ts.e1 * 0.36) * (0.28 + 0.72 * mtnMask) * w1 * 0.68 +
              (ts.r2 * 0.68 + ts.e2 * 0.32) * (0.22 + 0.78 * mtnMask) * w2 * 0.52;

            // Finite-difference slope along screen X/Y (zero extra noise lookups!)
            const dx = px > 0 ? hVal - prevH : 0;
            const dy = py > 0 ? slopeRow[px] - hVal : 0;
            prevH = hVal;
            slopeRow[px] = hVal;

            // Sun-aligned relief shading on secondary & fine mountain chains + valleys
            const slopeDot = clamp((-dx * sunPx - dy * sunPy) * 3.1 * mtnInt * contrast, -0.34, 0.34);
            const ridgeCrest = ((ts.r1 - 0.46) * 0.62 * w1 + (ts.r2 - 0.45) * 0.52 * w2) * mtnMask;
            const erodeVal = ((ts.e1 - 0.5) * 0.48 * w1 + (ts.e2 - 0.5) * 0.44 * w2) * (0.3 + 0.7 * rockMask);
            const vegVal = ((ts.v1 - 0.5) * 0.42 * w1 + (ts.v2 - 0.5) * 0.32 * w2) * vegMask;

            // Subtle natural color modulation (never digital noise!)
            const shade = 1 + slopeDot + erodeVal * 0.16 * contrast + ridgeCrest * 0.14;
            lR = lR * shade - vegVal * 18;
            lG = lG * shade + vegVal * 12;
            lB = lB * shade - vegVal * 10;

            // Subtle cool-rock darkening in deep mountain erosion chutes
            if (rockMask > 0.12 && ridgeCrest < -0.02) {
              const dark = clamp(-ridgeCrest * rockMask * 0.55, 0, 0.22);
              lR *= 1 - dark;
              lG *= 1 - dark * 0.96;
              lB *= 1 - dark * 0.88;
            }

            // Fine localized snow ledges strictly along high cool alpine ridges
            const latNorm = Math.abs(Math.asin(absBy)) / HALF_PI;
            const approxTemp = clamp(1 - Math.pow(latNorm, 1.35) * 1.15 - macroElev * 0.42 + macroTemp * 0.18, 0, 1);
            const snowLine = snowThr - 0.08;
            if (approxTemp < 0.52 && macroElev + macroRidge * 0.45 > snowLine) {
              const crest = smoothstep(0.56, 0.86, (ts.r1 * 0.48 + ts.r2 * 0.52)) * w2 * mtnMask;
              const sn = clamp(crest * smoothstep(0.52, 0.24, approxTemp) * 0.62, 0, 0.62);
              lR = lerp(lR, snowRgb[0], sn);
              lG = lerp(lG, snowRgb[1], sn);
              lB = lerp(lB, snowRgb[2], sn);
            }

            lR = clamp(lR, 0, 255);
            lG = clamp(lG, 0, 255);
            lB = clamp(lB, 0, 255);
          } else {
            slopeRow[px] = 0;
            prevH = 0;
          }
        } else if (eBytes && emRgb) {
          for (let channel = 0; channel < 3; channel++) {
            eBytes[o4 + channel] = emRgb[i00 + channel] * w00 + emRgb[i10 + channel] * w10 +
              emRgb[i01 + channel] * w01 + emRgb[i11 + channel] * w11;
          }
          eBytes[o4 + 3] = eBytes[o4] > 3 || eBytes[o4 + 1] > 2 ? 255 : 0;
        }

        oBytes[o4] = oR;
        oBytes[o4 + 1] = oG;
        oBytes[o4 + 2] = oB;
        oBytes[o4 + 3] = 255;

        lBytes[o4] = lR;
        lBytes[o4 + 1] = lG;
        lBytes[o4 + 2] = lB;
        lBytes[o4 + 3] = 255;

        // Soft viewport-resolution cloud sampling (subtle silkiness variance, never over-sharpened!)
        if (drawClouds && cBytes) {
          let cu = u - uShift;
          cu -= Math.floor(cu);
          const cfx = cu * ATLAS_W - 0.5;
          const cx0 = Math.floor(cfx);
          const ctx1 = cfx - cx0;
          const cix0 = cx0 & (ATLAS_W - 1);
          const cix1 = cix0 === ATLAS_W - 1 ? 0 : cix0 + 1;
          const ca0 =
            cAlpha[row0 + cix0] * (1 - ctx1) * (1 - ty) +
            cAlpha[row0 + cix1] * ctx1 * (1 - ty) +
            cAlpha[row1 + cix0] * (1 - ctx1) * ty +
            cAlpha[row1 + cix1] * ctx1 * ty;
          if (ca0 > 1.5) {
            const softVar = w1 > 0.01 ? 0.90 + ts.v1 * 0.22 : 1.0;
            cBytes[o4] = cloudRgb[0];
            cBytes[o4 + 1] = cloudRgb[1];
            cBytes[o4 + 2] = cloudRgb[2];
            cBytes[o4 + 3] = Math.round(clamp(ca0 * softVar * cloudOp, 0, 238));
          } else {
            cBytes[o4 + 3] = 0;
          }
        }
      }
      if (!preview) {
        this.fineProgress = Math.min(99, Math.floor(100 * (py + 1) / dh));
        yield;
      }
    }

  }

  /** Returns the last complete atlas and requests the latest visible revision. */
  prepare(
    bodyId: string,
    world: PreparedWorld,
    style: PlanetOverviewStyle,
    sunDirBody: Vec3,
    priority: number,
  ): PlanetAtlas | null {
    const atlas = this.atlases.get(bodyId);
    if (atlas) {
      this.atlases.delete(bodyId);
      this.atlases.set(bodyId, atlas);
    }

    const isVolc = style.surfaceProfile === 'volcanic';
    const isGlac = style.surfaceProfile === 'glacial';
    const isAbys = style.surfaceProfile === 'abyssal';
    const isAlien = style.surfaceProfile === 'alien';
    const biomeKey = isVolc
      ? [
          'V',
          style.oceanColor,
          style.lowlandColor ?? '#302D30',
          style.plainsColor ?? '#453A36',
          style.landColor,
          style.highlandColor ?? '#5E4B42',
          style.mineralColor ?? '#9C6244',
          style.sulfurColor ?? '#B39A58',
          style.lavaColor ?? '#E87328',
          (style.mountainDensity ?? 0.88).toFixed(2),
          (style.mountainIntensity ?? 1.08).toFixed(2),
          (style.terrainContrast ?? 1.18).toFixed(2),
          (style.mineralCoverage ?? 0.56).toFixed(2),
          (style.basinRoughness ?? 0.22).toFixed(2),
          (style.continentalRelief ?? 1.12).toFixed(2),
          (style.basinMineral ?? 0.22).toFixed(2),
          (style.boundaryWidth ?? 0.032).toFixed(3),
          (style.craterDensity ?? 0.95).toFixed(2),
          (style.craterSize ?? 1.0).toFixed(2),
          (style.fractureIntensity ?? 0.95).toFixed(2),
          (style.volcanicActivity ?? 0.82).toFixed(2),
          (style.lavaCoverage ?? 0.34).toFixed(2),
          (style.lavaEmissive ?? 0.92).toFixed(2),
          (style.terrainDetail ?? 1.0).toFixed(2),
        ].join('|')
      : isGlac
      ? [
          'G',
          style.oceanColor,
          style.shallowOceanColor ?? '#427F9E',
          style.plainsColor ?? '#83BACD',
          style.landColor,
          style.highlandColor ?? '#B0C9D8',
          style.polarIceColor ?? '#E3EFF4',
          (style.snowCoverage ?? 0.56).toFixed(2),
          (style.glacierCoverage ?? 0.54).toFixed(2),
          (style.iceFractureDensity ?? 0.95).toFixed(2),
          (style.iceFractureScale ?? 1.0).toFixed(2),
          (style.oceanIceRoughness ?? 0.28).toFixed(2),
          (style.continentalRelief ?? 1.14).toFixed(2),
          (style.boundaryWidth ?? 0.042).toFixed(3),
          (style.terrainDetail ?? 1.0).toFixed(2),
        ].join('|')
      : isAbys
      ? [
          'A',
          style.oceanColor,
          style.shallowOceanColor ?? '#286C73',
          style.plainsColor ?? '#0B3943',
          style.landColor,
          style.lowlandColor ?? '#171D20',
          style.highlandColor ?? '#353D40',
          style.polarIceColor ?? '#5C6669',
          style.mineralColor ?? '#707A7C',
          (style.oceanBrightness ?? 0.94).toFixed(2),
          (style.oceanDepthContrast ?? 0.92).toFixed(2),
          (style.darkOceanCoverage ?? 0.52).toFixed(2),
          (style.oceanDepthSoftness ?? 0.92).toFixed(2),
          (style.waterClarity ?? 0.24).toFixed(2),
          (style.submergedVisibility ?? 0.14).toFixed(2),
          (style.oceanCurrentIntensity ?? 0.40).toFixed(2),
          (style.coastalShelfIntensity ?? 0.34).toFixed(2),
          (style.mountainElevation ?? 0.96).toFixed(2),
          (style.mountainRangeScale ?? 1.0).toFixed(2),
          (style.mountainBrightness ?? 0.96).toFixed(2),
          (style.mountainRidgeSharpness ?? 0.82).toFixed(2),
          (style.valleyDepth ?? 0.82).toFixed(2),
          (style.geologicalShadow ?? 0.68).toFixed(2),
          (style.plateauCoverage ?? 0.46).toFixed(2),
          (style.coastalCliffIntensity ?? 0.88).toFixed(2),
          (style.erosionIntensity ?? 0.74).toFixed(2),
          (style.continentalRelief ?? 0.88).toFixed(2),
          (style.terrainContrast ?? 0.96).toFixed(2),
          (style.boundaryWidth ?? 0.036).toFixed(3),
          (style.terrainDetail ?? 1.0).toFixed(2),
        ].join('|')
      : isAlien
      ? [
          'AL',
          style.oceanColor,
          style.shallowOceanColor ?? '#62518B',
          style.plainsColor ?? '#40345F',
          style.landColor,
          style.lowlandColor ?? '#315B39',
          style.highlandColor ?? '#514744',
          style.mineralColor ?? '#98483E',
          (style.vegetationCoverage ?? 0.58).toFixed(2),
          (style.alienMineralCoverage ?? 0.52).toFixed(2),
          (style.mountainDensity ?? 0.94).toFixed(2),
          (style.mountainIntensity ?? 1.06).toFixed(2),
          (style.terrainContrast ?? 1.12).toFixed(2),
          (style.coastalShelfWidth ?? 0.95).toFixed(2),
          (style.coastalShelfIntensity ?? 0.66).toFixed(2),
          (style.oceanDepthVariation ?? 0.85).toFixed(2),
          (style.terrainDetail ?? 1.0).toFixed(2),
        ].join('|')
      : [
          style.oceanColor,
          style.shallowOceanColor ?? '#397F91',
          style.lowlandColor ?? '#647E68',
          style.plainsColor ?? '#929C79',
          style.highlandColor ?? '#8B8175',
          style.polarIceColor ?? '#DCE8EF',
          (style.vegetationCoverage ?? 0.64).toFixed(2),
          (style.mountainDensity ?? 0.85).toFixed(2),
          (style.mountainIntensity ?? 0.92).toFixed(2),
          (style.terrainContrast ?? 1.05).toFixed(2),
          (style.coastalShelfWidth ?? 1.0).toFixed(2),
          (style.coastalShelfIntensity ?? 0.82).toFixed(2),
          (style.oceanDepthVariation ?? 0.85).toFixed(2),
          (style.polarIceCoverage ?? 0.34).toFixed(2),
          (style.snowElevation ?? 0.72).toFixed(2),
          (style.terrainDetail ?? 1.0).toFixed(2),
        ].join('|');

    const shadeKey = `${Math.round(sunDirBody.x * 16)},${Math.round(sunDirBody.y * 16)},${Math.round(sunDirBody.z * 16)}|${(style.mountainIntensity ?? 0.92).toFixed(2)}|${(style.terrainContrast ?? 1.05).toFixed(2)}`;
    const cloudKey = `${(style.cloudCoverage ?? 0.34).toFixed(2)}|${(style.cloudScale ?? 1.0).toFixed(2)}|${(style.cloudElongation ?? 1.0).toFixed(2)}|${(style.cloudStreakIntensity ?? 0).toFixed(2)}|${style.cloudColor ?? ''}`;
    if (atlas?.biomeKey === biomeKey && atlas.shadeKey === shadeKey && atlas.cloudKey === cloudKey) return atlas;

    if (!this.atlasRequest || priority > this.atlasRequest.priority) {
      this.atlasRequest = {
        id: bodyId, key: `${bodyId}|${biomeKey}|${shadeKey}|${cloudKey}`, priority,
        work: this.generateAtlas.bind(this, bodyId, world, style, sunDirBody, biomeKey, shadeKey, cloudKey, atlas),
      };
    }

    return atlas ?? null;
  }

  private *generateAtlas(
    bodyId: string, world: PreparedWorld, style: PlanetOverviewStyle, sunDirBody: Vec3,
    biomeKey: string, shadeKey: string, cloudKey: string, atlas?: PlanetAtlas,
  ): Generator<void, PlanetAtlas> {
    let result: PlanetAtlas;
    if (!atlas || atlas.biomeKey !== biomeKey) {
      const working = yield* this.createAtlas(bodyId, world);
      yield* this.bakeBiomes(working, style);
      // These two intermediate fields are used only by the biome baker.
      const { bathyNoise, shelfNoise, ...published } = working;
      result = published;
    } else {
      result = { ...atlas };
      if (atlas.shadeKey !== shadeKey) {
        result.landShadedRgb = new Uint8Array(atlas.landShadedRgb.length);
        if (atlas.oceanShadedRgb) result.oceanShadedRgb = new Uint8Array(atlas.oceanShadedRgb.length);
      }
      if (atlas.cloudKey !== cloudKey) result.cloudAlpha = new Uint8Array(atlas.cloudAlpha.length);
    }

    if (result.shadeKey !== shadeKey) yield* this.applyHillshade(result, sunDirBody, style);
    if (result.cloudKey !== cloudKey) yield* this.bakeClouds(result, style);
    result.biomeKey = biomeKey;
    result.shadeKey = shadeKey;
    result.cloudKey = cloudKey;
    return result;
  }

  private storeAtlas(id: string, atlas: PlanetAtlas): void {
    const size = (item: PlanetAtlas) => Object.values(item).reduce(
      (bytes, value) => bytes + (ArrayBuffer.isView(value) ? value.byteLength : 0), 0,
    );
    const old = this.atlases.get(id);
    if (old) this.atlasBytes -= size(old);
    this.atlases.delete(id);
    this.atlases.set(id, atlas);
    this.atlasBytes += size(atlas);
    for (const [key, entry] of this.atlases) {
      if (this.atlasBytes <= ATLAS_BUDGET_BYTES || key === id) break;
      this.atlasBytes -= size(entry);
      this.atlases.delete(key);
    }
  }

  /**
   * Projects ocean, land, and clouds in ONE shared spherical-coord pass (cuts trig & matrix
   * work by ~3x!) and skips pixel work completely when view orientation/drift are unchanged.
   */
  private syncBlits(
    radius: number,
    bodyToCam: Mat3,
    atlas: PlanetAtlas,
    style: PlanetOverviewStyle,
    driftRad: number,
  ): void {
    const high = radius >= 66;
    const reduced = high && this.moving && this.quality.scale < 0.75;
    if (reduced) this.needsSettledView = true;
    const targetSize = high && !reduced ? BLIT_HIGH : BLIT_MID;
    if (!this.oceanBlit || this.oceanBlit.size !== targetSize) {
      for (const old of [this.oceanBlit, this.landBlit, this.cloudBlit, this.emissiveBlit]) {
        if (old) releaseCanvas(old.canvas);
      }
      this.oceanBlit = makeBlit(targetSize);
      this.landBlit = makeBlit(targetSize);
      this.cloudBlit = makeBlit(targetSize);
      this.emissiveBlit = makeBlit(targetSize);
      this.sharedBlitKey = '';
    }
    const oBlit = this.oceanBlit!;
    const lBlit = this.landBlit!;
    const cBlit = this.cloudBlit!;
    const eBlit = this.emissiveBlit!;

    const opacity = clamp(style.cloudOpacity ?? 0, 0, 0.9);
    const coverage = clamp(style.cloudCoverage ?? 0, 0, 1);
    const drawClouds = opacity >= 0.015 && coverage >= 0.03;
    const drawEmissive = style.surfaceProfile === 'volcanic' && atlas.emissiveRgb !== null && (style.lavaEmissive ?? 0) >= 0.02;

    const key =
      `${atlas.bodyId}|${atlas.biomeKey}|${atlas.shadeKey}|${atlas.cloudKey}` +
      `|${drawClouds ? `${Math.round(driftRad * 90)}:${opacity.toFixed(2)}` : 'nocloud'}` +
      `|${drawEmissive ? 'em' : 'noem'}` +
      `|${rotKey(bodyToCam, targetSize)}`;
    if (key === this.sharedBlitKey) return;
    this.sharedBlitKey = key;

    const lookup = targetSize === BLIT_HIGH ? this.lookupHigh : this.lookupMid;
    const r00 = bodyToCam.m00, r01 = bodyToCam.m10, r02 = bodyToCam.m20;
    const r10 = bodyToCam.m01, r11 = bodyToCam.m11, r12 = bodyToCam.m21;
    const r20 = bodyToCam.m02, r21 = bodyToCam.m12, r22 = bodyToCam.m22;

    const oBytes = oBlit.img.data;
    const lBytes = lBlit.img.data;
    const cBytes = cBlit.img.data;
    const eBytes = eBlit.img.data;
    const oRgb = atlas.oceanShadedRgb ? atlas.oceanShadedRgb : atlas.oceanRgb;
    const lRgb = atlas.landShadedRgb;
    const emRgb = atlas.emissiveRgb;
    const cAlpha = atlas.cloudAlpha;
    const cloudRgb: RGB = style.cloudColor ? parseHex(style.cloudColor) : [236, 243, 252];

    const nxA = lookup.nx, nyA = lookup.ny, nzA = lookup.nz, maskA = lookup.mask;
    const total = lookup.size * lookup.size;
    const uShift = (driftRad * INV_TWO_PI) % 1;

    for (let i = 0; i < total; i++) {
      const o4 = i * 4;
      if (!maskA[i]) {
        oBytes[o4 + 3] = 0;
        lBytes[o4 + 3] = 0;
        if (drawClouds) cBytes[o4 + 3] = 0;
        if (drawEmissive) eBytes[o4 + 3] = 0;
        continue;
      }

      const x = nxA[i], y = nyA[i], z = nzA[i];
      const bx = r00 * x + r01 * y + r02 * z;
      const by = r10 * x + r11 * y + r12 * z;
      const bz = r20 * x + r21 * y + r22 * z;

      // Single atan2/asin per pixel shared across ocean, land, and clouds!
      const u = (Math.atan2(bx, bz) + Math.PI) * INV_TWO_PI;
      const v = (HALF_PI - Math.asin(by < -1 ? -1 : by > 1 ? 1 : by)) * INV_PI;

      const fx = u * ATLAS_W - 0.5;
      const fy = v * ATLAS_H - 0.5;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;

      const ix0 = ((x0 % ATLAS_W) + ATLAS_W) % ATLAS_W;
      const ix1 = ix0 === ATLAS_W - 1 ? 0 : ix0 + 1;
      const iy0 = y0 < 0 ? 0 : y0 >= ATLAS_H ? ATLAS_H - 1 : y0;
      const iy1 = iy0 === ATLAS_H - 1 ? iy0 : iy0 + 1;

      const row0 = iy0 * ATLAS_W;
      const row1 = iy1 * ATLAS_W;
      const i00 = (row0 + ix0) * 3;
      const i10 = (row0 + ix1) * 3;
      const i01 = (row1 + ix0) * 3;
      const i11 = (row1 + ix1) * 3;

      const w00 = (1 - tx) * (1 - ty);
      const w10 = tx * (1 - ty);
      const w01 = (1 - tx) * ty;
      const w11 = tx * ty;

      oBytes[o4] = oRgb[i00] * w00 + oRgb[i10] * w10 + oRgb[i01] * w01 + oRgb[i11] * w11;
      oBytes[o4 + 1] = oRgb[i00 + 1] * w00 + oRgb[i10 + 1] * w10 + oRgb[i01 + 1] * w01 + oRgb[i11 + 1] * w11;
      oBytes[o4 + 2] = oRgb[i00 + 2] * w00 + oRgb[i10 + 2] * w10 + oRgb[i01 + 2] * w01 + oRgb[i11 + 2] * w11;
      oBytes[o4 + 3] = 255;

      lBytes[o4] = lRgb[i00] * w00 + lRgb[i10] * w10 + lRgb[i01] * w01 + lRgb[i11] * w11;
      lBytes[o4 + 1] = lRgb[i00 + 1] * w00 + lRgb[i10 + 1] * w10 + lRgb[i01 + 1] * w01 + lRgb[i11 + 1] * w11;
      lBytes[o4 + 2] = lRgb[i00 + 2] * w00 + lRgb[i10 + 2] * w10 + lRgb[i01 + 2] * w01 + lRgb[i11 + 2] * w11;
      lBytes[o4 + 3] = 255;

      if (drawClouds) {
        let cu = u - uShift;
        cu -= Math.floor(cu);
        const cfx = cu * ATLAS_W - 0.5;
        const cx0 = Math.floor(cfx);
        const ctx1 = cfx - cx0;
        const cix0 = ((cx0 % ATLAS_W) + ATLAS_W) % ATLAS_W;
        const cix1 = cix0 === ATLAS_W - 1 ? 0 : cix0 + 1;
        const ca =
          cAlpha[row0 + cix0] * (1 - ctx1) * (1 - ty) +
          cAlpha[row0 + cix1] * ctx1 * (1 - ty) +
          cAlpha[row1 + cix0] * (1 - ctx1) * ty +
          cAlpha[row1 + cix1] * ctx1 * ty;
        if (ca > 1.5) {
          // Soft clean cool-white clouds (or muted silver-gray via cloudColor).
          cBytes[o4] = cloudRgb[0];
          cBytes[o4 + 1] = cloudRgb[1];
          cBytes[o4 + 2] = cloudRgb[2];
          cBytes[o4 + 3] = Math.round(clamp(ca * opacity, 0, 238));
        } else {
          cBytes[o4 + 3] = 0;
        }
      }
      if (drawEmissive && emRgb) {
        const er = emRgb[i00] * w00 + emRgb[i10] * w10 + emRgb[i01] * w01 + emRgb[i11] * w11;
        const eg = emRgb[i00 + 1] * w00 + emRgb[i10 + 1] * w10 + emRgb[i01 + 1] * w01 + emRgb[i11 + 1] * w11;
        const eb = emRgb[i00 + 2] * w00 + emRgb[i10 + 2] * w10 + emRgb[i01 + 2] * w01 + emRgb[i11 + 2] * w11;
        if (er > 3 || eg > 2) {
          eBytes[o4] = er;
          eBytes[o4 + 1] = eg;
          eBytes[o4 + 2] = eb;
          eBytes[o4 + 3] = 255;
        } else {
          eBytes[o4 + 3] = 0;
        }
      }
    }

    oBlit.ctx.putImageData(oBlit.img, 0, 0);
    lBlit.ctx.putImageData(lBlit.img, 0, 0);
    if (drawClouds) cBlit.ctx.putImageData(cBlit.img, 0, 0);
    if (drawEmissive) eBlit.ctx.putImageData(eBlit.img, 0, 0);
  }

  /** Blits ocean bathymetry & geography-derived coastal shelves onto the planet disk. */
  drawOceanDetail(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    bodyToCam: Mat3,
    atlas: PlanetAtlas,
    style: PlanetOverviewStyle,
    driftRad: number,
  ): void {
    this.syncBlits(radius, bodyToCam, atlas, style, driftRad);
    const s = radius * 2.02;
    ctx.drawImage(this.oceanBlit!.canvas, cx - radius * 1.01, cy - radius * 1.01, s, s);
  }

  /** Blits biome-coherent terrain, mountain ranges, hillshading & polar ice strictly inside clipped land. */
  drawLandDetail(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    bodyToCam: Mat3,
    atlas: PlanetAtlas,
    style: PlanetOverviewStyle,
    driftRad: number,
  ): void {
    this.syncBlits(radius, bodyToCam, atlas, style, driftRad);
    const s = radius * 2.02;
    ctx.drawImage(this.landBlit!.canvas, cx - radius * 1.01, cy - radius * 1.01, s, s);
  }

  /** Blits filamentary wispy clouds drifting longitudinally in body-fixed coordinates. */
  drawClouds(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    bodyToCam: Mat3,
    atlas: PlanetAtlas,
    style: PlanetOverviewStyle,
    driftRad: number,
  ): void {
    const opacity = clamp(style.cloudOpacity ?? 0, 0, 0.9);
    const coverage = clamp(style.cloudCoverage ?? 0, 0, 1);
    if (opacity < 0.015 || coverage < 0.03) return;
    this.syncBlits(radius, bodyToCam, atlas, style, driftRad);
    const s = radius * 2.02;
    ctx.drawImage(this.cloudBlit!.canvas, cx - radius * 1.01, cy - radius * 1.01, s, s);
  }

  /** Generates the one-time spherical SDF & base multiscale noise fields for a planet. */
  private *createAtlas(bodyId: string, world: PreparedWorld): Generator<void, AtlasBuild> {
    const coastSdf = yield* buildSphericalCoastSdf(world.land);

    const elevBase = new Float32Array(ATLAS_PIXELS);
    const ridgeBase = new Float32Array(ATLAS_PIXELS);
    yield;
    const moistNoise = new Float32Array(ATLAS_PIXELS);
    const tempNoise = new Float32Array(ATLAS_PIXELS);
    yield;
    const bathyNoise = new Float32Array(ATLAS_PIXELS);
    const shelfNoise = new Float32Array(ATLAS_PIXELS);
    yield;

    for (let py = 0; py < ATLAS_H; py++) {
      const lat = HALF_PI - (py + 0.5) * (Math.PI / ATLAS_H);
      const cosLat = Math.cos(lat);
      const by = Math.sin(lat);

      for (let px = 0; px < ATLAS_W; px++) {
        if (px !== 0 && (px & 127) === 0) yield;
        const lon = ((px + 0.5) * (TWO_PI / ATLAS_W)) - Math.PI;
        const bx = cosLat * Math.sin(lon);
        const bz = cosLat * Math.cos(lon);
        const idx = py * ATLAS_W + px;

        // Domain warp for organic interconnected tectonic belts & mountain chains.
        const wx = this.noise3(bx * 3.1 + 1.7, by * 3.1 - 2.3, bz * 3.1 + 0.9) - 0.5;
        const wy = this.noise3(bx * 3.1 - 3.2, by * 3.1 + 1.4, bz * 3.1 - 2.1) - 0.5;
        const wz = this.noise3(bx * 3.1 + 2.8, by * 3.1 + 3.5, bz * 3.1 - 1.6) - 0.5;
        const pxw = bx + wx * 0.42;
        const pyw = by + wy * 0.42;
        const pzw = bz + wz * 0.42;

        // Broad continental elevation field.
        const b1 = this.noise3(pxw * 3.8 + 0.5, pyw * 3.8 - 1.1, pzw * 3.8 + 2.3);
        const b2 = this.noise3(pxw * 7.6 - 2.1, pyw * 7.6 + 2.6, pzw * 7.6 - 0.4);
        const b3 = this.noise3(bx * 15.5 + 4.1, by * 15.5 - 3.2, bz * 15.5 + 1.9);
        elevBase[idx] = b1 * 0.54 + b2 * 0.30 + b3 * 0.16;

        // Interconnected ridged mountain networks (crisp tectonic spines + foothills).
        const r1 = 1 - Math.abs(this.noise3(pxw * 4.8 - 4.2, pyw * 4.8 + 1.8, pzw * 4.8 + 3.1) * 2 - 1);
        const r2 = 1 - Math.abs(this.noise3(pxw * 10.6 + 2.4, pyw * 10.6 - 3.5, pzw * 10.6 - 1.8) * 2 - 1);
        const r3 = 1 - Math.abs(this.noise3(bx * 23.0 - 1.5, by * 23.0 + 4.2, bz * 23.0 - 2.7) * 2 - 1);
        const chainMask = clamp((this.noise3(bx * 2.4 - 5.1, by * 2.4 + 0.7, bz * 2.4 + 3.8) - 0.22) * 1.9, 0.14, 1.0);
        ridgeBase[idx] = (Math.pow(r1, 2.7) * 0.54 + Math.pow(r2, 2.3) * 0.30 + r3 * 0.16) * chainMask;

        // Climate noise fields (moisture + temperature wobble).
        const m1 = this.noise3(bx * 4.0 + 6.3, by * 4.0 - 2.9, bz * 4.0 + 1.5);
        const m2 = this.noise3(bx * 9.5 - 1.4, by * 9.5 + 5.1, bz * 9.5 - 3.3);
        moistNoise[idx] = m1 * 0.65 + m2 * 0.35;
        tempNoise[idx] = this.noise3(bx * 3.4 - 2.7, by * 3.4 + 4.4, bz * 3.4 - 0.8) - 0.5;

        // Ocean basin bathymetry & irregular shelf width modulation.
        const o1 = this.noise3(bx * 3.6 + 2.1, by * 3.6 - 4.3, bz * 3.6 + 0.6);
        const o2 = this.noise3(bx * 8.4 - 3.7, by * 8.4 + 1.9, bz * 8.4 - 2.5);
        const o3 = this.noise3(bx * 17.5 + 0.8, by * 17.5 + 3.1, bz * 17.5 - 4.0);
        bathyNoise[idx] = o1 * 0.55 + o2 * 0.31 + o3 * 0.14;
        shelfNoise[idx] = this.noise3(bx * 6.2 + 7.2, by * 6.2 - 1.6, bz * 6.2 + 4.9);
      }
      yield;
    }

    return {
      bodyId,
      coastSdf,
      elevBase,
      ridgeBase,
      moistNoise,
      tempNoise,
      bathyNoise,
      shelfNoise,
      oceanRgb: new Uint8Array(ATLAS_PIXELS * 3),
      landRgb: new Uint8Array(ATLAS_PIXELS * 3),
      landShadedRgb: new Uint8Array(ATLAS_PIXELS * 3),
      slopeX: new Int8Array(ATLAS_PIXELS),
      slopeY: new Int8Array(ATLAS_PIXELS),
      cloudAlpha: new Uint8Array(ATLAS_PIXELS),
      emissiveRgb: null,
      oceanShadedRgb: null,
      craters: null,
      biomeKey: '',
      shadeKey: '',
      cloudKey: '',
    };
  }

  /** Bakes geographically coherent ocean bathymetry, biomes, mountains, snow, polar ice & height gradients. */
  private *bakeBiomes(atlas: AtlasBuild, style: PlanetOverviewStyle): Generator<void, void> {
    if (style.surfaceProfile === 'alien') {
      if (!atlas.oceanShadedRgb) atlas.oceanShadedRgb = new Uint8Array(ATLAS_PIXELS * 3);
      yield* bakeAlienAtlas(
        {
          atlasW: ATLAS_W,
          atlasH: ATLAS_H,
          elevBase: atlas.elevBase,
          ridgeBase: atlas.ridgeBase,
          moistNoise: atlas.moistNoise,
          tempNoise: atlas.tempNoise,
          bathyNoise: atlas.bathyNoise,
          shelfNoise: atlas.shelfNoise,
          coastSdf: atlas.coastSdf,
          oceanRgb: atlas.oceanRgb,
          landRgb: atlas.landRgb,
          slopeX: atlas.slopeX,
          slopeY: atlas.slopeY,
        },
        style,
        (x, y, z) => this.noise3(x, y, z),
        (u, v) => sampleSdfBilinear(atlas.coastSdf, u, v),
      );
      return;
    }

    if (style.surfaceProfile === 'abyssal') {
      if (!atlas.oceanShadedRgb) atlas.oceanShadedRgb = new Uint8Array(ATLAS_PIXELS * 3);
      yield* bakeAbyssalAtlas(
        {
          atlasW: ATLAS_W,
          atlasH: ATLAS_H,
          elevBase: atlas.elevBase,
          ridgeBase: atlas.ridgeBase,
          moistNoise: atlas.moistNoise,
          tempNoise: atlas.tempNoise,
          bathyNoise: atlas.bathyNoise,
          shelfNoise: atlas.shelfNoise,
          coastSdf: atlas.coastSdf,
          oceanRgb: atlas.oceanRgb,
          landRgb: atlas.landRgb,
          slopeX: atlas.slopeX,
          slopeY: atlas.slopeY,
        },
        style,
        (x, y, z) => this.noise3(x, y, z),
        (u, v) => sampleSdfBilinear(atlas.coastSdf, u, v),
      );
      return;
    }

    if (style.surfaceProfile === 'glacial') {
      if (!atlas.oceanShadedRgb) atlas.oceanShadedRgb = new Uint8Array(ATLAS_PIXELS * 3);
      yield* bakeGlacialAtlas(
        {
          atlasW: ATLAS_W,
          atlasH: ATLAS_H,
          elevBase: atlas.elevBase,
          ridgeBase: atlas.ridgeBase,
          moistNoise: atlas.moistNoise,
          tempNoise: atlas.tempNoise,
          bathyNoise: atlas.bathyNoise,
          shelfNoise: atlas.shelfNoise,
          coastSdf: atlas.coastSdf,
          oceanRgb: atlas.oceanRgb,
          landRgb: atlas.landRgb,
          slopeX: atlas.slopeX,
          slopeY: atlas.slopeY,
        },
        style,
        (x, y, z) => this.noise3(x, y, z),
        (u, v) => sampleSdfBilinear(atlas.coastSdf, u, v),
      );
      return;
    }

    if (style.surfaceProfile === 'volcanic') {
      if (!atlas.emissiveRgb) atlas.emissiveRgb = new Uint8Array(ATLAS_PIXELS * 3);
      if (!atlas.oceanShadedRgb) atlas.oceanShadedRgb = new Uint8Array(ATLAS_PIXELS * 3);
      if (!atlas.craters) atlas.craters = buildCraterCatalog(this.baseSeed ^ 0x3b8a1d);
      yield* bakeVolcanicAtlas(
        {
          atlasW: ATLAS_W,
          atlasH: ATLAS_H,
          elevBase: atlas.elevBase,
          ridgeBase: atlas.ridgeBase,
          moistNoise: atlas.moistNoise,
          tempNoise: atlas.tempNoise,
          bathyNoise: atlas.bathyNoise,
          shelfNoise: atlas.shelfNoise,
          coastSdf: atlas.coastSdf,
          oceanRgb: atlas.oceanRgb,
          landRgb: atlas.landRgb,
          emissiveRgb: atlas.emissiveRgb,
          slopeX: atlas.slopeX,
          slopeY: atlas.slopeY,
        },
        style,
        atlas.craters,
        (x, y, z) => this.noise3(x, y, z),
        (u, v) => sampleSdfBilinear(atlas.coastSdf, u, v),
      );
      return;
    }

    const deep = parseHex(style.oceanColor); // #173653
    const shallow = parseHex(style.shallowOceanColor ?? '#397F91'); // #397F91
    const vegBase = parseHex(style.lowlandColor ?? '#647E68'); // #647E68
    const plains = parseHex(style.plainsColor ?? '#929C79'); // #929C79
    const highland = parseHex(style.highlandColor ?? '#8B8175'); // #8B8175
    const snow = parseHex(style.polarIceColor ?? '#DCE8EF'); // #DCE8EF

    // Derived natural intermediate shades to avoid flat 2-color ramps.
    const abyss: RGB = [Math.round(deep[0] * 0.58), Math.round(deep[1] * 0.65), Math.round(deep[2] * 0.74)];
    const midOcean: RGB = [
      Math.round(deep[0] * 0.76 + shallow[0] * 0.24),
      Math.round(deep[1] * 0.76 + shallow[1] * 0.24),
      Math.round(deep[2] * 0.76 + shallow[2] * 0.24),
    ];
    const richVeg: RGB = [
      Math.max(0, Math.round(vegBase[0] * 0.78)),
      Math.max(0, Math.round(vegBase[1] * 0.88)),
      Math.max(0, Math.round(vegBase[2] * 0.80)),
    ];
    const dryPlains: RGB = [
      Math.min(255, Math.round(plains[0] * 1.07 + 4)),
      Math.min(255, Math.round(plains[1] * 0.99)),
      Math.max(0, Math.round(plains[2] * 0.90)),
    ];
    const darkRock: RGB = [
      Math.max(0, Math.round(highland[0] * 0.78)),
      Math.max(0, Math.round(highland[1] * 0.78)),
      Math.max(0, Math.round(highland[2] * 0.82)),
    ];

    const vegCov = clamp(style.vegetationCoverage ?? 0.64, 0, 1);
    const mtnDens = clamp(style.mountainDensity ?? 0.85, 0, 1.5);
    const mtnInt = clamp(style.mountainIntensity ?? 0.92, 0, 1.5);
    const contrast = clamp(style.terrainContrast ?? 1.05, 0.4, 1.8);
    const shelfW = clamp(style.coastalShelfWidth ?? 1.0, 0.2, 2.2);
    const shelfInt = clamp(style.coastalShelfIntensity ?? 0.82, 0, 1.5);
    const oceanVar = clamp(style.oceanDepthVariation ?? 0.85, 0, 1.5);
    const iceCov = clamp(style.polarIceCoverage ?? 0.34, 0, 1);
    const snowThr = clamp(style.snowElevation ?? 0.72, 0.3, 1.0);
    const detail = clamp(style.terrainDetail ?? 1.0, 0, 1.5);

    const heightMap = new Float32Array(ATLAS_PIXELS);
    const oRgb = atlas.oceanRgb;
    const lRgb = atlas.landRgb;

    for (let py = 0; py < ATLAS_H; py++) {
      const lat = HALF_PI - (py + 0.5) * (Math.PI / ATLAS_H);
      const absLat = Math.abs(lat); // 0..pi/2
      const latNorm = absLat / HALF_PI; // 0 equator .. 1 pole
      const cosLat = Math.cos(lat);

      for (let px = 0; px < ATLAS_W; px++) {
        const idx = py * ATLAS_W + px;
        const o3 = idx * 3;
        const u = (px + 0.5) / ATLAS_W;
        const v = (py + 0.5) / ATLAS_H;
        const sdf = sampleSdfBilinear(atlas.coastSdf, u, v); // radians: <0 sea, >0 land

        // --- OCEAN BATHYMETRY & GEOGRAPHY-DERIVED COASTAL SHELVES ---
        const shelfNoise = atlas.shelfNoise[idx];
        const bathy = atlas.bathyNoise[idx];
        // Irregular natural continental shelf width (0.04..0.20 rad modulated by shelf noise).
        const maxShelfRad = (0.055 + shelfNoise * 0.11) * shelfW;
        const offshoreDist = Math.max(0, -sdf);
        // Keep shelf warm & turquoise right up to/slightly past coastline so vector clip never seams.
        const shelfT = sdf > 0.015 ? 0 : Math.pow(clamp(1 - offshoreDist / maxShelfRad, 0, 1), 1.65);

        // Basin depth variation from abyssal trenches -> deep navy -> mid-ocean ridges.
        const ridgeT = clamp((bathy - 0.52) * 2.1 * oceanVar, 0, 1);
        const abyssT = clamp((0.46 - bathy) * 2.4 * oceanVar, 0, 1);
        let orR = lerp(deep[0], abyss[0], abyssT * 0.78);
        let orG = lerp(deep[1], abyss[1], abyssT * 0.78);
        let orB = lerp(deep[2], abyss[2], abyssT * 0.78);
        orR = lerp(orR, midOcean[0], ridgeT * 0.58);
        orG = lerp(orG, midOcean[1], ridgeT * 0.58);
        orB = lerp(orB, midOcean[2], ridgeT * 0.58);

        // Shallow turquoise water over real continental shelves.
        const shMix = clamp(shelfT * shelfInt * (0.72 + 0.28 * shelfNoise), 0, 0.94);
        oRgb[o3] = Math.round(lerp(orR, shallow[0], shMix));
        oRgb[o3 + 1] = Math.round(lerp(orG, shallow[1], shMix));
        oRgb[o3 + 2] = Math.round(lerp(orB, shallow[2], shMix));

        // --- TERRESTRIAL ELEVATION, MOUNTAIN CHAINS & BIOMES ---
        const inlandDist = Math.max(0, sdf);
        // Gentle inland continental rise so mountains emerge naturally away from coasts.
        const inlandFactor = clamp(inlandDist / 0.18, 0, 1);
        const eBase = atlas.elevBase[idx];
        const rBase = atlas.ridgeBase[idx];
        const ridgeStrength = Math.pow(clamp(rBase * (0.72 + 0.55 * mtnDens), 0, 1.35), 1.08);
        const elevation = clamp(
          0.12 +
            inlandFactor * 0.22 +
            (eBase - 0.45) * 0.34 * detail +
            ridgeStrength * (0.36 + 0.44 * inlandFactor) * mtnInt * detail,
          0,
          1,
        );
        heightMap[idx] = elevation * (sdf >= -0.02 ? 1 : 0);

        // Temperature approximation (warm equator -> cool temperate -> cold polar, lapse-rate cooling with altitude).
        const tempWobble = atlas.tempNoise[idx] * 0.18;
        const temp = clamp(1 - Math.pow(latNorm, 1.35) * 1.15 - elevation * 0.46 + tempWobble, 0, 1);

        // Moisture approximation (highest along coasts & temperate storm belts, drier in deep interiors).
        const coastMoist = Math.exp(-inlandDist / 0.26);
        const beltMoist = 0.55 + 0.45 * Math.cos((latNorm - 0.34) * 5.2);
        const drySubtrop = Math.exp(-Math.pow((latNorm - 0.32) / 0.14, 2)) * 0.28 * (1 - coastMoist);
        const moisture = clamp(
          (coastMoist * 0.48 + beltMoist * 0.22 + atlas.moistNoise[idx] * 0.52 - drySubtrop) *
            (0.42 + 0.85 * vegCov),
          0,
          1,
        );

        // 1. Blend vegetated lowlands (#647E68) <-> temperate plains (#929C79) <-> drier plains.
        const vegT = smoothstep(0.32, 0.72, moisture);
        const richT = smoothstep(0.62, 0.92, moisture) * smoothstep(0.35, 0.75, temp);
        const dryT = smoothstep(0.34, 0.12, moisture);

        let lr = lerp(plains[0], vegBase[0], vegT);
        let lg = lerp(plains[1], vegBase[1], vegT);
        let lb = lerp(plains[2], vegBase[2], vegT);
        lr = lerp(lr, richVeg[0], richT * 0.58);
        lg = lerp(lg, richVeg[1], richT * 0.58);
        lb = lerp(lb, richVeg[2], richT * 0.58);
        lr = lerp(lr, dryPlains[0], dryT * 0.45);
        lg = lerp(lg, dryPlains[1], dryT * 0.45);
        lb = lerp(lb, dryPlains[2], dryT * 0.45);

        // 2. Subtle mid-elevation foothills & exposed rocky mountain chains (#8B8175).
        const rockT = smoothstep(0.42, 0.68, elevation + (eBase - 0.5) * 0.08);
        const steepRock = smoothstep(0.38, 0.82, ridgeStrength * mtnInt);
        const rockMix = clamp(Math.max(rockT, steepRock * 0.78), 0, 1);
        const rkShade = smoothstep(0.48, 0.86, elevation + ridgeStrength * 0.22);
        const rr = lerp(highland[0], darkRock[0], rkShade * 0.52);
        const rg = lerp(highland[1], darkRock[1], rkShade * 0.52);
        const rb = lerp(highland[2], darkRock[2], rkShade * 0.52);
        lr = lerp(lr, rr, rockMix);
        lg = lerp(lg, rg, rockMix);
        lb = lerp(lb, rb, rockMix);

        // 3. Apply restrained terrain micro-contrast.
        const micro = (eBase - 0.5) * 0.14 * contrast;
        lr = clamp(lr * (1 + micro), 0, 255);
        lg = clamp(lg * (1 + micro), 0, 255);
        lb = clamp(lb * (1 + micro), 0, 255);

        // 4. High mountain peak snow (crisp tight alpine crests & high peaks, never broad blurry blankets!).
        const peakSnow =
          smoothstep(snowThr - 0.02, snowThr + 0.085, elevation + ridgeStrength * 0.14 + (1 - temp) * 0.09) *
          smoothstep(0.55, 0.28, temp) *
          smoothstep(0.24, 0.52, ridgeStrength * mtnInt);
        if (peakSnow > 0.01) {
          const ps = clamp(peakSnow * 0.9, 0, 0.92);
          lr = lerp(lr, snow[0], ps);
          lg = lerp(lg, snow[1], ps);
          lb = lerp(lb, snow[2], ps);
        }

        // 5. Irregular permanent polar ice restricted to far polar latitudes (~64°-78°, temperate world!).
        if (iceCov > 0.01) {
          const edgeLat = 0.88 - iceCov * 0.22 + atlas.tempNoise[idx] * 0.11 + (atlas.elevBase[idx] - 0.5) * 0.08;
          const iceT = smoothstep(edgeLat - 0.06, edgeLat + 0.07, latNorm + elevation * 0.08);
          if (iceT > 0.01) {
            const ic = clamp(iceT * 0.94, 0, 0.95);
            lr = lerp(lr, snow[0], ic);
            lg = lerp(lg, snow[1], ic);
            lb = lerp(lb, snow[2], ic);
          }
        }

        lRgb[o3] = Math.round(lr);
        lRgb[o3 + 1] = Math.round(lg);
        lRgb[o3 + 2] = Math.round(lb);
      }

      // Compute compact tangent-space elevation slopes once per biome bake (used by sun hillshade).
      void cosLat;
      yield;
    }

    const sxArr = atlas.slopeX;
    const syArr = atlas.slopeY;
    for (let py = 0; py < ATLAS_H; py++) {
      const pyN = py > 0 ? py - 1 : 0;
      const pyS = py < ATLAS_H - 1 ? py + 1 : ATLAS_H - 1;
      for (let px = 0; px < ATLAS_W; px++) {
        const pxW = px === 0 ? ATLAS_W - 1 : px - 1;
        const pxE = px === ATLAS_W - 1 ? 0 : px + 1;
        const dx = (heightMap[py * ATLAS_W + pxE] - heightMap[py * ATLAS_W + pxW]) * 9.8;
        const dy = (heightMap[pyN * ATLAS_W + px] - heightMap[pyS * ATLAS_W + px]) * 9.8;
        const idx = py * ATLAS_W + px;
        sxArr[idx] = Math.round(clamp(dx, -1, 1) * 120);
        syArr[idx] = Math.round(clamp(dy, -1, 1) * 120);
      }
      yield;
    }
  }

  /**
   * Computes crisp directional relief hillshading across mountain ranges from `sunDirBody`.
   * Runs ONLY when the sun moves relative to the planet body — never during camera rotation!
   */
  private *applyHillshade(atlas: PlanetAtlas, sunDirBody: Vec3, style: PlanetOverviewStyle): Generator<void, void> {
    const mtnInt = clamp(style.mountainIntensity ?? 0.92, 0, 1.5);
    const contrast = clamp(style.terrainContrast ?? 1.05, 0.4, 1.8);
    const strength = clamp(0.42 * mtnInt * contrast, 0, 0.85);

    const lx = sunDirBody.x;
    const ly = sunDirBody.y;
    const lz = sunDirBody.z;

    const src = atlas.landRgb;
    const dst = atlas.landShadedRgb;
    const sxArr = atlas.slopeX;
    const syArr = atlas.slopeY;

    for (let py = 0; py < ATLAS_H; py++) {
      const lat = HALF_PI - (py + 0.5) * (Math.PI / ATLAS_H);
      const cosLat = Math.cos(lat);
      const sinLat = Math.sin(lat);

      for (let px = 0; px < ATLAS_W; px++) {
        const lon = ((px + 0.5) * (TWO_PI / ATLAS_W)) - Math.PI;
        const sinLon = Math.sin(lon);
        const cosLon = Math.cos(lon);

        // Local east/north tangent basis at (lon, lat) dot sunDirBody.
        const sunE = lx * cosLon - lz * sinLon;
        const sunN = -lx * sinLat * sinLon + ly * cosLat - lz * sinLat * cosLon;

        const idx = py * ATLAS_W + px;
        // Slope points downhill when subtracted from normal: perturbed N ≈ (-sx, -sy, 1).
        const isAbys = style.surfaceProfile === 'abyssal';
        const isAlien = style.surfaceProfile === 'alien';
        const dot = (-sxArr[idx] / 120) * sunE + (-syArr[idx] / 120) * sunN;
        const shade = isAbys
          ? clamp(1 + dot * Math.min(0.96, strength), 0.58, 1.22)
          : isAlien
          ? clamp(1 + dot * strength, 0.60, 1.24)
          : clamp(1 + dot * strength, 0.64, 1.24);

        const o3 = idx * 3;
        dst[o3] = clamp(Math.round(src[o3] * shade), 0, 255);
        dst[o3 + 1] = clamp(Math.round(src[o3 + 1] * shade), 0, 255);
        dst[o3 + 2] = clamp(Math.round(src[o3 + 2] * shade), 0, 255);

        if (atlas.oceanShadedRgb) {
          if (isAbys || isAlien) {
            // Pristine oceans NEVER receive land-style cliff hillshading!
            atlas.oceanShadedRgb[o3] = atlas.oceanRgb[o3];
            atlas.oceanShadedRgb[o3 + 1] = atlas.oceanRgb[o3 + 1];
            atlas.oceanShadedRgb[o3 + 2] = atlas.oceanRgb[o3 + 2];
          } else {
            const oShade = clamp(1 + dot * strength * 0.85, 0.68, 1.22);
            atlas.oceanShadedRgb[o3] = clamp(Math.round(atlas.oceanRgb[o3] * oShade), 0, 255);
            atlas.oceanShadedRgb[o3 + 1] = clamp(Math.round(atlas.oceanRgb[o3 + 1] * oShade), 0, 255);
            atlas.oceanShadedRgb[o3 + 2] = clamp(Math.round(atlas.oceanRgb[o3 + 2] * oShade), 0, 255);
          }
        }
      }
      yield;
    }
  }

  /**
   * Bakes crisp filamentary atmospheric cloud bands, Coriolis-stretched wisps, and
   * localized swirling weather systems into a reusable 512×256 alpha map.
   */
  private *bakeClouds(atlas: PlanetAtlas, style: PlanetOverviewStyle): Generator<void, void> {
    const coverage = clamp(style.cloudCoverage ?? 0.34, 0, 1);
    const scale = clamp(style.cloudScale ?? 1.0, 0.5, 2.0);
    const streakInt = clamp(style.cloudStreakIntensity ?? 0, 0, 2.0);
    const isAbyssal = style.surfaceProfile === 'abyssal';
    const out = atlas.cloudAlpha;

    if (coverage < 0.03) {
      out.fill(0);
      return;
    }

    if (style.surfaceProfile === 'alien') {
      // VectorQuo-distinct scattered pale lavender-gray clouds, wispy bands & occasional weather systems!
      const thr = 0.64 - coverage * 0.33;
      const invSpan = 1 / 0.25;
      const ox = -16.2;
      const oy = 12.8;
      const oz = -9.4;
      const systems: readonly Cyclone[] = [
        { x: -0.45, y: 0.36, z: 0.82, radius: 0.36, swirl: 2.0, strength: 0.72 },
        { x: 0.62, y: -0.31, z: 0.72, radius: 0.30, swirl: -1.85, strength: 0.65 },
        { x: 0.14, y: 0.28, z: -0.95, radius: 0.32, swirl: 1.7, strength: 0.62 },
      ];

      for (let py = 0; py < ATLAS_H; py++) {
        const lat = HALF_PI - (py + 0.5) * (Math.PI / ATLAS_H);
        const absLat = Math.abs(lat);
        const cosLat = Math.cos(lat);
        const by0 = Math.sin(lat);
        const belt = 0.82 + 0.18 * Math.cos((absLat - 0.62) * 3.0);

        for (let px = 0; px < ATLAS_W; px++) {
          const lon = ((px + 0.5) * (TWO_PI / ATLAS_W)) - Math.PI;
          let bx = cosLat * Math.sin(lon);
          let by = by0;
          let bz = cosLat * Math.cos(lon);

          let sysBoost = 0;
          for (let c = 0; c < systems.length; c++) {
            const cyc = systems[c];
            const dx = bx - cyc.x;
            const dy = by - cyc.y;
            const dz = bz - cyc.z;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < cyc.radius * cyc.radius) {
              const t = 1 - Math.sqrt(d2) / cyc.radius;
              const ang = cyc.swirl * t * t;
              const ca = Math.cos(ang);
              const sa = Math.sin(ang);
              const kDotV = cyc.x * bx + cyc.y * by + cyc.z * bz;
              const cxvX = cyc.y * bz - cyc.z * by;
              const cxvY = cyc.z * bx - cyc.x * bz;
              const cxvZ = cyc.x * by - cyc.y * bx;
              bx = bx * ca + cxvX * sa + cyc.x * kDotV * (1 - ca);
              by = by * ca + cxvY * sa + cyc.y * kDotV * (1 - ca);
              bz = bz * ca + cxvZ * sa + cyc.z * kDotV * (1 - ca);
              sysBoost += t * t * cyc.strength * 0.22;
            }
          }

          const w1 = this.noise3(bx * 2.5 * scale + ox, by * 5.0 * scale + oy, bz * 2.5 * scale + oz) - 0.5;
          const w2 = this.noise3(bx * 4.8 * scale - oy, by * 7.8 * scale + oz, bz * 4.8 * scale - ox) - 0.5;
          const fx = bx * 4.1 * scale + w1 * 0.92 + w2 * 0.30 + ox;
          const fy = by * 7.4 * scale + w1 * 0.36 - w2 * 0.16 + oy;
          const fz = bz * 4.1 * scale - w1 * 0.84 + w2 * 0.26 + oz;

          const macro = this.noise3(fx, fy, fz);
          const wisp = this.noise3(fx * 2.1 - 2.3, fy * 3.0 + 1.8, fz * 2.1 + 3.4);
          const silk = this.noise3(fx * 4.6 + 3.7, fy * 6.8 - 1.9, fz * 4.6 - 2.5);

          const density = (macro * 0.54 + wisp * 0.30 + silk * 0.16) * belt + sysBoost;
          const idx = py * ATLAS_W + px;
          if (density > thr) {
            const t = clamp((density - thr) * invSpan, 0, 1);
            const core = t * t * (3 - 2 * t);
            out[idx] = Math.round(clamp(core * (0.58 + 0.42 * silk), 0, 1) * 255);
          } else {
            out[idx] = 0;
          }
        }
        yield;
      }
      return;
    }

    if (isAbyssal) {
      // SenKosh-distinct atmospheric cloud layer: long sweeping streaks, muted silver-gray
      // banks, and two subtle broad open-ocean spirals using SenKosh's own deterministic seed!
      const thr = 0.64 - coverage * 0.34;
      const invSpan = 1 / 0.28;
      const elong = clamp(style.cloudElongation ?? 2.18, 0.8, 2.8);
      const sx = (2.1 * scale) / elong;
      const sy = 5.8 * scale * Math.sqrt(elong * 0.72);
      const ox = 11.7;
      const oy = -7.3;
      const oz = 19.4;

      // Two gentle broad open-ocean spirals (completely distinct coordinates from WebXReader).
      const spirals: readonly Cyclone[] = [
        { x: 0.42, y: -0.22, z: 0.88, radius: 0.48, swirl: 1.55, strength: 0.48 },
        { x: -0.68, y: 0.16, z: -0.71, radius: 0.44, swirl: -1.35, strength: 0.42 },
      ];

      for (let py = 0; py < ATLAS_H; py++) {
        const lat = HALF_PI - (py + 0.5) * (Math.PI / ATLAS_H);
        const cosLat = Math.cos(lat);
        const by0 = Math.sin(lat);

        for (let px = 0; px < ATLAS_W; px++) {
          const lon = ((px + 0.5) * (TWO_PI / ATLAS_W)) - Math.PI;
          let bx = cosLat * Math.sin(lon);
          let by = by0;
          let bz = cosLat * Math.cos(lon);

          let swirlBoost = 0;
          for (let c = 0; c < spirals.length; c++) {
            const sp = spirals[c];
            const dx = bx - sp.x;
            const dy = by - sp.y;
            const dz = bz - sp.z;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < sp.radius * sp.radius) {
              const t = 1 - Math.sqrt(d2) / sp.radius;
              const fade = t * t * (3 - 2 * t);
              const ang = sp.swirl * fade;
              const ca = Math.cos(ang);
              const sa = Math.sin(ang);
              const kDotV = sp.x * bx + sp.y * by + sp.z * bz;
              const cxvX = sp.y * bz - sp.z * by;
              const cxvY = sp.z * bx - sp.x * bz;
              const cxvZ = sp.x * by - sp.y * bx;
              bx = bx * ca + cxvX * sa + sp.x * kDotV * (1 - ca);
              by = by * ca + cxvY * sa + sp.y * kDotV * (1 - ca);
              bz = bz * ca + cxvZ * sa + sp.z * kDotV * (1 - ca);
              swirlBoost += fade * sp.strength * 0.14;
            }
          }

          // Long sweeping flow warp
          const w1 = this.noise3(bx * sx + ox, by * sy + oy, bz * sx + oz) - 0.5;
          const w2 = this.noise3(bx * sx * 2.1 - oy, by * sy * 1.9 + oz, bz * sx * 2.1 - ox) - 0.5;

          const fx = bx * (2.8 * scale / Math.sqrt(elong)) + w1 * 1.25 + w2 * 0.32 + ox;
          const fy = by * (7.8 * scale * Math.sqrt(elong * 0.68)) + w1 * 0.34 - w2 * 0.14 + oy;
          const fz = bz * (2.8 * scale / Math.sqrt(elong)) - w1 * 1.1 + w2 * 0.28 + oz;

          // Broad diffuse atmospheric banks
          const bank = this.noise3(fx * 0.85, fy * 0.72, fz * 0.85);
          // Thin elongated wispy streaks
          const streakField = this.noise3(fx * 1.65 + 4.1, fy * 2.85 - 2.3, fz * 1.65 + 1.9);
          const streak = Math.pow(clamp(streakField * 1.08, 0, 1), 1.45) * clamp(0.45 + 0.55 * streakInt, 0.2, 1.5);
          // Delicate fine cirrus filament shimmer
          const veil = this.noise3(fx * 3.8 - 2.7, fy * 5.6 + 3.9, fz * 3.8 - 1.4);

          const density = bank * 0.42 + streak * 0.40 + veil * 0.18 + swirlBoost;
          const idx = py * ATLAS_W + px;
          if (density > thr) {
            const t = clamp((density - thr) * invSpan, 0, 1);
            const soft = t * t * (3 - 2 * t);
            const shaped = soft * (0.48 + 0.52 * (0.55 * veil + 0.45 * streakField));
            out[idx] = Math.round(clamp(shaped, 0, 1) * 255);
          } else {
            out[idx] = 0;
          }
        }
        yield;
      }
      return;
    }

    const thr = 0.62 - coverage * 0.31;
    const invSpan = 1 / 0.22;
    const cyclones = this.cyclones;

    for (let py = 0; py < ATLAS_H; py++) {
      const lat = HALF_PI - (py + 0.5) * (Math.PI / ATLAS_H);
      const absLat = Math.abs(lat);
      const cosLat = Math.cos(lat);
      const by0 = Math.sin(lat);

      // Latitude weather-belt envelope: slightly richer in ITCZ & mid-latitude storm tracks, clearer in subtropics.
      const beltBoost =
        0.84 +
        0.16 * Math.cos((absLat - 0.8) * 3.1) -
        0.11 * Math.exp(-Math.pow((absLat - 0.44) / 0.16, 2));

      for (let px = 0; px < ATLAS_W; px++) {
        const lon = ((px + 0.5) * (TWO_PI / ATLAS_W)) - Math.PI;
        let bx = cosLat * Math.sin(lon);
        let by = by0;
        let bz = cosLat * Math.cos(lon);

        // Apply localized tangent-plane vortex curl for realistic broad weather systems.
        let cycloneBoost = 0;
        for (let c = 0; c < cyclones.length; c++) {
          const cyc = cyclones[c];
          const dx = bx - cyc.x;
          const dy = by - cyc.y;
          const dz = bz - cyc.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          const r2 = cyc.radius * cyc.radius;
          if (d2 < r2) {
            const t = 1 - Math.sqrt(d2) / cyc.radius;
            const ang = cyc.swirl * t * t;
            const ca = Math.cos(ang);
            const sa = Math.sin(ang);
            // Rodrigues rotation around cyclone axis (cyc.x, cyc.y, cyc.z).
            const kDotV = cyc.x * bx + cyc.y * by + cyc.z * bz;
            const cxvX = cyc.y * bz - cyc.z * by;
            const cxvY = cyc.z * bx - cyc.x * bz;
            const cxvZ = cyc.x * by - cyc.y * bx;
            bx = bx * ca + cxvX * sa + cyc.x * kDotV * (1 - ca);
            by = by * ca + cxvY * sa + cyc.y * kDotV * (1 - ca);
            bz = bz * ca + cxvZ * sa + cyc.z * kDotV * (1 - ca);
            cycloneBoost += t * t * cyc.strength * 0.19;
          }
        }

        // Anisotropic Coriolis zonal stretching + optional elongation for sweeping oceanic cloud bands.
        const elong = clamp(style.cloudElongation ?? 1.0, 0.8, 2.5);
        const sx = (2.6 * scale) / elong;
        const sy = 5.4 * scale * Math.sqrt(elong);
        const w1 = this.noise3(bx * sx + 3.2, by * sy - 1.4, bz * sx + 2.1) - 0.5;
        const w2 = this.noise3(bx * sx * 1.9 - 2.6, by * sy * 1.8 + 4.3, bz * sx * 1.9 - 1.2) - 0.5;

        const fx = bx * 4.2 * scale + w1 * 0.95 + w2 * 0.34;
        const fy = by * 8.2 * scale + w1 * 0.38 - w2 * 0.18;
        const fz = bz * 4.2 * scale - w1 * 0.85 + w2 * 0.28;

        const macro = this.noise3(fx, fy, fz);
        const wisp = this.noise3(fx * 2.2 - 1.9, fy * 3.1 + 3.1, fz * 2.2 + 2.4);
        // Fine anisotropic silky cirrus detail (avoids ridged spider-web loops over oceans).
        const silk = this.noise3(fx * 4.8 + 5.2, fy * 7.6 - 2.3, fz * 4.8 - 1.7);

        const density = (macro * 0.56 + wisp * 0.28 + silk * 0.16) * beltBoost + cycloneBoost * 1.18;
        const idx = py * ATLAS_W + px;
        if (density > thr) {
          const t = clamp((density - thr) * invSpan, 0, 1);
          // Soft wispy outer feathering with crisp bright cloud cores along weather fronts.
          const core = t * t * (3 - 2 * t);
          const shaped = core * (0.62 + 0.38 * silk);
          out[idx] = Math.round(clamp(shaped, 0, 1) * 255);
        } else {
          out[idx] = 0;
        }
      }
      yield;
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

  destroy(): void {
    this.atlasJob?.work.return(undefined);
    this.viewportJob?.work.return();
    this.atlasJob = null;
    this.atlasRequest = null;
    this.viewportJob = null;
    this.viewportRequest = null;
    this.atlases.clear();
    this.atlasBytes = 0;
    this.tiles.clear();
    this.lastLevelByBody.clear();
    this.lastVisibleTiles = [];
    for (const b of [this.oceanBlit, this.landBlit, this.cloudBlit, this.emissiveBlit]) {
      if (b) releaseCanvas(b.canvas);
    }
    releaseViewport(this.vpFast);
    releaseViewport(this.vpFine);
    this.oceanBlit = null;
    this.landBlit = null;
    this.cloudBlit = null;
    this.emissiveBlit = null;
    this.vpActive = null;
    this.vpFast = null;
    this.vpFine = null;
    this.pendingWorkFlag = false;
  }
}

function fitAspect(vw: number, vh: number, maxW: number, maxH: number, quantum = 1): { w: number; h: number } {
  const scale = Math.min(1, maxW / vw, maxH / vh);
  return {
    w: Math.max(32, Math.round(vw * scale / quantum) * quantum),
    h: Math.max(32, Math.round(vh * scale / quantum) * quantum),
  };
}

function releaseCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

function releaseViewport(vp: ViewportBuffers | null): void {
  if (!vp) return;
  for (const canvas of [vp.oceanCanvas, vp.landCanvas, vp.cloudCanvas, vp.emissiveCanvas]) releaseCanvas(canvas);
}

function ensureVpBuffers(
  cur: ViewportBuffers | null, w: number, h: number, rect: ViewportRect, clouds: boolean, emission: boolean,
  fast = false,
): ViewportBuffers {
  if (cur && (cur.cloudCanvas !== null) === clouds && (cur.emissiveCanvas !== null) === emission &&
      (fast || (cur.w === w && cur.h === h))) {
    cur.rect = rect;
    cur.w = w;
    cur.h = h;
    return cur;
  }
  releaseViewport(cur);
  const width = fast ? VP_FAST_MAX_W + 8 : w;
  const height = fast ? VP_FAST_MAX_H + 8 : h;
  const make = (): [HTMLCanvasElement, CanvasRenderingContext2D, ImageData] => {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('Unable to create viewport surface buffer.');
    return [c, ctx, ctx.createImageData(width, height)];
  };
  const [oc, octx, oimg] = make();
  const [lc, lctx, limg] = make();
  const [cc, cctx, cimg] = clouds ? make() : [null, null, null];
  const [ec, ectx, eimg] = emission ? make() : [null, null, null];
  return {
    oceanCanvas: oc, oceanCtx: octx, oceanImg: oimg,
    landCanvas: lc, landCtx: lctx, landImg: limg,
    cloudCanvas: cc, cloudCtx: cctx, cloudImg: cimg,
    emissiveCanvas: ec, emissiveCtx: ectx, emissiveImg: eimg,
    slopeRow: new Float32Array(width), columns: new Float64Array(width),
    w, h, rect,
  };
}

function uploadViewportRows(vp: ViewportBuffers, first: number, end: number): void {
  const rows = end - first;
  vp.oceanCtx.putImageData(vp.oceanImg, 0, 0, 0, first, vp.w, rows);
  vp.landCtx.putImageData(vp.landImg, 0, 0, 0, first, vp.w, rows);
  if (vp.cloudCtx && vp.cloudImg) vp.cloudCtx.putImageData(vp.cloudImg, 0, 0, 0, first, vp.w, rows);
  if (vp.emissiveCtx && vp.emissiveImg) vp.emissiveCtx.putImageData(vp.emissiveImg, 0, 0, 0, first, vp.w, rows);
}

type RGB = readonly [number, number, number];

function makeCyclone(
  rng: () => number,
  latMag: number,
  radius: number,
  swirl: number,
  strength: number,
): Cyclone {
  const lon = rng() * TWO_PI - Math.PI;
  const lat = (rng() < 0.5 ? -1 : 1) * latMag;
  const cl = Math.cos(lat);
  return {
    x: cl * Math.sin(lon),
    y: Math.sin(lat),
    z: cl * Math.cos(lon),
    radius,
    swirl: lat >= 0 ? swirl : -swirl,
    strength,
  };
}

function rotKey(m: Mat3, size: number): string {
  const q = size >= BLIT_HIGH ? 240 : 120;
  return `${size}|${Math.round(m.m00 * q)},${Math.round(m.m02 * q)},${Math.round(m.m11 * q)},${Math.round(m.m20 * q)},${Math.round(m.m22 * q)}`;
}

/**
 * Builds an exact signed coastal distance field (radians on S²) by rasterizing
 * unmodified vector land & inlandWater polygons onto a 256×128 equirectangular grid
 * and running a wrap-around latitude-weighted two-pass Chamfer distance transform.
 */
function* buildSphericalCoastSdf(
  land: readonly PreparedPolygon[],
): Generator<void, Float32Array> {
  const c = document.createElement('canvas');
  c.width = SDF_W;
  c.height = SDF_H;
  // The mask is read exactly once on the CPU. Keep it off the GPU so completing
  // the path commands cannot block the rendering thread on a readback.
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const total = SDF_W * SDF_H;
  const mask = new Uint8Array(total);

  try {
    if (ctx) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, SDF_W, SDF_H);

      // Fill primary land white, rasterizing each polygon cleanly with polar-wrap support!
      ctx.fillStyle = '#fff';
      yield* drawUnwrappedPolys(ctx, land, SDF_W, SDF_H);

      // Carve inland lakes black only for exact coastline awareness? Keep inland lakes
      // treated as interior land for ocean shelf distance so turquoise coastal ocean shelves
      // do not flood inside continents around lakes!
      const px = ctx.getImageData(0, 0, SDF_W, SDF_H).data;
      for (let i = 0; i < total; i++) {
        mask[i] = px[i * 4] > 127 ? 1 : 0;
      }
    }
  } finally {
    c.width = 0;
    c.height = 0;
  }
  yield;

  // Approximate distance in radians: dy = π / SDF_H, dx = (2π / SDF_W) * cos(lat).
  const dy = Math.PI / SDF_H;
  const dxBase = TWO_PI / SDF_W;
  const distOut = new Float32Array(total);
  const distIn = new Float32Array(total);
  const INF = 10;

  for (let i = 0; i < total; i++) {
    distOut[i] = mask[i] ? 0 : INF;
    distIn[i] = mask[i] ? INF : 0;
  }

  // Forward pass (with horizontal longitude wrap-around).
  for (let y = 0; y < SDF_H; y++) {
    const lat = HALF_PI - (y + 0.5) * dy;
    const dx = Math.max(0.002, dxBase * Math.cos(lat));
    const diag = Math.hypot(dx, dy);
    const row = y * SDF_W;
    const rowN = y > 0 ? (y - 1) * SDF_W : -1;

    for (let x = 0; x < SDF_W; x++) {
      const i = row + x;
      const xW = x === 0 ? SDF_W - 1 : x - 1;
      const xE = x === SDF_W - 1 ? 0 : x + 1;

      let d0 = distOut[i];
      let d1 = distIn[i];
      if (d0 > 0) {
        const w = distOut[row + xW] + dx;
        if (w < d0) d0 = w;
        if (rowN >= 0) {
          const n = distOut[rowN + x] + dy;
          const nw = distOut[rowN + xW] + diag;
          const ne = distOut[rowN + xE] + diag;
          if (n < d0) d0 = n;
          if (nw < d0) d0 = nw;
          if (ne < d0) d0 = ne;
        }
        distOut[i] = d0;
      }
      if (d1 > 0) {
        const w = distIn[row + xW] + dx;
        if (w < d1) d1 = w;
        if (rowN >= 0) {
          const n = distIn[rowN + x] + dy;
          const nw = distIn[rowN + xW] + diag;
          const ne = distIn[rowN + xE] + diag;
          if (n < d1) d1 = n;
          if (nw < d1) d1 = nw;
          if (ne < d1) d1 = ne;
        }
        distIn[i] = d1;
      }
    }
    yield;
  }

  // Backward pass (with horizontal longitude wrap-around).
  for (let y = SDF_H - 1; y >= 0; y--) {
    const lat = HALF_PI - (y + 0.5) * dy;
    const dx = Math.max(0.002, dxBase * Math.cos(lat));
    const diag = Math.hypot(dx, dy);
    const row = y * SDF_W;
    const rowS = y < SDF_H - 1 ? (y + 1) * SDF_W : -1;

    for (let x = SDF_W - 1; x >= 0; x--) {
      const i = row + x;
      const xW = x === 0 ? SDF_W - 1 : x - 1;
      const xE = x === SDF_W - 1 ? 0 : x + 1;

      let d0 = distOut[i];
      let d1 = distIn[i];
      if (d0 > 0) {
        const e = distOut[row + xE] + dx;
        if (e < d0) d0 = e;
        if (rowS >= 0) {
          const s = distOut[rowS + x] + dy;
          const sw = distOut[rowS + xW] + diag;
          const se = distOut[rowS + xE] + diag;
          if (s < d0) d0 = s;
          if (sw < d0) d0 = sw;
          if (se < d0) d0 = se;
        }
        distOut[i] = d0;
      }
      if (d1 > 0) {
        const e = distIn[row + xE] + dx;
        if (e < d1) d1 = e;
        if (rowS >= 0) {
          const s = distIn[rowS + x] + dy;
          const sw = distIn[rowS + xW] + diag;
          const se = distIn[rowS + xE] + diag;
          if (s < d1) d1 = s;
          if (sw < d1) d1 = sw;
          if (se < d1) d1 = se;
        }
        distIn[i] = d1;
      }
    }
    yield;
  }

  // Second horizontal wrap relaxation pass fixes seam crossings cleanly in O(W*H).
  for (let y = 0; y < SDF_H; y++) {
    const lat = HALF_PI - (y + 0.5) * dy;
    const dx = Math.max(0.002, dxBase * Math.cos(lat));
    const row = y * SDF_W;
    for (let x = 0; x < SDF_W; x++) {
      const i = row + x;
      const xW = x === 0 ? SDF_W - 1 : x - 1;
      if (distOut[row + xW] + dx < distOut[i]) distOut[i] = distOut[row + xW] + dx;
      if (distIn[row + xW] + dx < distIn[i]) distIn[i] = distIn[row + xW] + dx;
    }
    for (let x = SDF_W - 1; x >= 0; x--) {
      const i = row + x;
      const xE = x === SDF_W - 1 ? 0 : x + 1;
      if (distOut[row + xE] + dx < distOut[i]) distOut[i] = distOut[row + xE] + dx;
      if (distIn[row + xE] + dx < distIn[i]) distIn[i] = distIn[row + xE] + dx;
    }
    yield;
  }

  const sdf = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    sdf[i] = mask[i] ? distIn[i] : -distOut[i];
  }
  return sdf;
}

/** Projects unit-sphere polygons into unwrapped equirectangular coords with ±W wrap copies. */
function* drawUnwrappedPolys(
  ctx: CanvasRenderingContext2D,
  polys: readonly PreparedPolygon[],
  width: number,
  height: number,
): Generator<void, void> {
  for (let p = 0; p < polys.length; p++) {
    const poly = polys[p];
    const count = poly.count;
    if (count < 3) continue;

    // Extract unwrapped pixel x/y once per polygon and measure net longitude winding.
    const xs = new Float32Array(count);
    const ys = new Float32Array(count);
    const startLon = Math.atan2(poly.x[0], poly.z[0]);
    let prevLon = startLon;
    let dLonSum = 0;
    let sumY = poly.y[0];
    xs[0] = (prevLon + Math.PI) * INV_TWO_PI * width;
    ys[0] = (HALF_PI - Math.asin(clamp(poly.y[0], -1, 1))) * INV_PI * height;
    let minX = xs[0];
    let maxX = xs[0];

    for (let i = 1; i < count; i++) {
      let lon = Math.atan2(poly.x[i], poly.z[i]);
      let d = lon - prevLon;
      while (d > Math.PI) d -= TWO_PI;
      while (d < -Math.PI) d += TWO_PI;
      dLonSum += d;
      lon = prevLon + d;
      prevLon = lon;
      sumY += poly.y[i];
      const px = (lon + Math.PI) * INV_TWO_PI * width;
      const py = (HALF_PI - Math.asin(clamp(poly.y[i], -1, 1))) * INV_PI * height;
      xs[i] = px;
      ys[i] = py;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
    }

    // Include closing edge back to vertex 0 to detect pole-enclosing continents (e.g., Nordvik Shard poly 0).
    let dClose = startLon - prevLon;
    while (dClose > Math.PI) dClose -= TWO_PI;
    while (dClose < -Math.PI) dClose += TWO_PI;
    dLonSum += dClose;

    const wrapsPole = Math.abs(dLonSum) > Math.PI;
    const poleY = sumY >= 0 ? 0 : height;
    const endX = xs[count - 1] + dClose * INV_TWO_PI * width;
    if (wrapsPole) {
      if (endX < minX) minX = endX;
      if (endX > maxX) maxX = endX;
    }

    const startShift = Math.floor(-maxX / width);
    const endShift = Math.ceil((width - minX) / width);

    ctx.beginPath();
    for (let s = startShift; s <= endShift; s++) {
      const off = s * width;
      ctx.moveTo(xs[0] + off, ys[0]);
      for (let i = 1; i < count; i++) {
        ctx.lineTo(xs[i] + off, ys[i]);
      }
      if (wrapsPole) {
        // Close pole-enclosing contour along the enclosed polar edge so it NEVER slashes a chord!
        ctx.lineTo(endX + off, ys[0]);
        ctx.lineTo(endX + off, poleY);
        ctx.lineTo(xs[0] + off, poleY);
      }
      ctx.closePath();
    }
    ctx.fill();
    yield;
  }
}

function sampleSdfBilinear(sdf: Float32Array, u: number, v: number): number {
  const fx = u * SDF_W - 0.5;
  const fy = v * SDF_H - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;

  const ix0 = ((x0 % SDF_W) + SDF_W) % SDF_W;
  const ix1 = ix0 === SDF_W - 1 ? 0 : ix0 + 1;
  const iy0 = y0 < 0 ? 0 : y0 >= SDF_H ? SDF_H - 1 : y0;
  const iy1 = iy0 === SDF_H - 1 ? iy0 : iy0 + 1;

  const row0 = iy0 * SDF_W;
  const row1 = iy1 * SDF_W;
  return (
    sdf[row0 + ix0] * (1 - tx) * (1 - ty) +
    sdf[row0 + ix1] * tx * (1 - ty) +
    sdf[row1 + ix0] * (1 - tx) * ty +
    sdf[row1 + ix1] * tx * ty
  );
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0 || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

function parseHex(hex: string): RGB {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
      : clean;
  const num = parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}
