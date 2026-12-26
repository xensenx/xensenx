import { clamp } from './orbit-math.js';
import type { LightingConfig, Vec3 } from './types.js';

const MAP_SIZE = 88;
const INV_HALF = 1 / (MAP_SIZE * 0.5);

/**
 * Shared, lightweight analytic spherical illumination renderer.
 *
 * Uses a single tiny reusable offscreen canvas (88×88 = ~31 KB total RAM)
 * to compute exact Lambertian diffuse shading + soft K-type orange-dwarf twilight
 * terminator + night-side ambient floor across ANY phase (new, crescent, quarter,
 * gibbous, full) with ZERO seams and ZERO full-resolution pixel loops.
 *
 * For stationary frames this does literally zero pixel work.
 * Bilinear Canvas 2D upscaling makes the smooth spherical light field look razor clean
 * at any zoom level, identical across overview, travel, and individual exploration.
 */
export class PlanetLightingShader {
  private readonly shadowCanvas: HTMLCanvasElement;
  private readonly shadowCtx: CanvasRenderingContext2D;
  private readonly shadowData: ImageData;

  private readonly highlightCanvas: HTMLCanvasElement;
  private readonly highlightCtx: CanvasRenderingContext2D;
  private readonly highlightData: ImageData;

  private readonly nxArr: Float32Array;
  private readonly nyArr: Float32Array;
  private readonly nzArr: Float32Array;
  private readonly maskArr: Uint8Array;

  constructor() {
    this.shadowCanvas = document.createElement('canvas');
    this.shadowCanvas.width = MAP_SIZE;
    this.shadowCanvas.height = MAP_SIZE;
    const sctx = this.shadowCanvas.getContext('2d');
    if (!sctx) throw new Error('Unable to create lighting shadow canvas.');
    this.shadowCtx = sctx;
    this.shadowData = sctx.createImageData(MAP_SIZE, MAP_SIZE);

    this.highlightCanvas = document.createElement('canvas');
    this.highlightCanvas.width = MAP_SIZE;
    this.highlightCanvas.height = MAP_SIZE;
    const hctx = this.highlightCanvas.getContext('2d');
    if (!hctx) throw new Error('Unable to create lighting highlight canvas.');
    this.highlightCtx = hctx;
    this.highlightData = hctx.createImageData(MAP_SIZE, MAP_SIZE);

    // Precompute unit sphere normals once (never recomputed per frame).
    const total = MAP_SIZE * MAP_SIZE;
    this.nxArr = new Float32Array(total);
    this.nyArr = new Float32Array(total);
    this.nzArr = new Float32Array(total);
    this.maskArr = new Uint8Array(total);

    for (let py = 0; py < MAP_SIZE; py++) {
      const ny = 1 - (py + 0.5) * INV_HALF;
      for (let px = 0; px < MAP_SIZE; px++) {
        const nx = (px + 0.5) * INV_HALF - 1;
        const r2 = nx * nx + ny * ny;
        const idx = py * MAP_SIZE + px;
        if (r2 <= 1.06) {
          const clampedR2 = r2 > 1 ? 1 : r2;
          const invLen = r2 > 1 ? 1 / Math.sqrt(r2) : 1;
          this.nxArr[idx] = nx * invLen;
          this.nyArr[idx] = ny * invLen;
          this.nzArr[idx] = Math.sqrt(Math.max(0, 1 - clampedR2));
          this.maskArr[idx] = 1;
        }
      }
    }
  }

  /**
   * Composites physically consistent illumination (daylight warmth, twilight band,
   * night hemisphere with configurable ambient floor, and subtle sunlit atmospheric rim)
   * over an already-drawn planet sphere disk. Caller is responsible for clipping to the disk.
   */
  apply(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    sunDirCamera: Vec3,
    config: LightingConfig,
    atmosphereTint: string,
    options: {
      nightAmbientOverride?: number;
      atmosphereDensity?: number;
      reflectivity?: number;
      highlightScale?: number;
    } = {},
  ): void {
    const sx = sunDirCamera.x;
    const sy = sunDirCamera.y;
    const sz = sunDirCamera.z;

    const softness = clamp(config.terminatorSoftness, 0.04, 0.55);
    const ambient = clamp(options.nightAmbientOverride ?? config.nightAmbient, 0, 0.65);
    const intensity = clamp(config.sunIntensity, 0.3, 1.8);
    const maxShadowAlpha = clamp(1 - ambient, 0.25, 0.94);
    const refl = clamp(options.reflectivity ?? 0, 0, 1);
    const atmoDens = clamp(options.atmosphereDensity ?? 0.45, 0, 1);
    const hiScale = clamp(options.highlightScale ?? 1.0, 0, 1.5);

    // Half-vector H = normalize(L + V) with V = (0, 0, 1) for broad subtle surface reflectivity sheen.
    let hx = sx;
    let hy = sy;
    let hz = sz + 1;
    const hLen = Math.hypot(hx, hy, hz) || 1;
    hx /= hLen;
    hy /= hLen;
    hz /= hLen;

    const sBytes = this.shadowData.data;
    const hBytes = this.highlightData.data;
    const nxArr = this.nxArr;
    const nyArr = this.nyArr;
    const nzArr = this.nzArr;
    const maskArr = this.maskArr;
    const total = MAP_SIZE * MAP_SIZE;

    const edgeLow = -softness * 0.9;
    const edgeHigh = softness * 1.15;
    const invSpan = 1 / Math.max(0.02, edgeHigh - edgeLow);

    for (let i = 0; i < total; i++) {
      const o = i * 4;
      if (!maskArr[i]) {
        sBytes[o + 3] = 0;
        hBytes[o + 3] = 0;
        continue;
      }

      const nx = nxArr[i];
      const ny = nyArr[i];
      const nz = nzArr[i];
      const ndl = nx * sx + ny * sy + nz * sz;

      // Smoothstep terminator factor (0 = full night, 1 = full daylight).
      const u = clamp((ndl - edgeLow) * invSpan, 0, 1);
      const dayFactor = u * u * (3 - 2 * u);

      // Gentle Lambertian curvature + subtle limb falloff on the lit hemisphere.
      const lambert = ndl > 0 ? Math.pow(ndl, 0.65) : 0;
      const limbShade = 0.72 + 0.28 * Math.pow(nz, 0.5);
      const litStrength = dayFactor * (0.55 + 0.45 * lambert) * limbShade;

      // Shadow layer: deep cool space slate on night hemisphere.
      const darkFactor = clamp(1 - litStrength * Math.min(1.08, intensity), 0, 1);
      const shadowAlpha = Math.round(darkFactor * maxShadowAlpha * 255);
      sBytes[o] = 5;
      sBytes[o + 1] = 8;
      sBytes[o + 2] = 15;
      sBytes[o + 3] = shadowAlpha;

      // Highlight + restrained warm K-type twilight scatter + subtle broad ocean specular sheen.
      const twilightBell = Math.exp(-(ndl * ndl) / (softness * softness * 0.72 + 0.004));
      const warmSun = Math.max(0, ndl) * 0.13 * intensity * hiScale;
      const twilight = twilightBell * 0.055 * Math.min(1.15, intensity);
      const spec =
        refl > 0.01 && ndl > 0.05
          ? Math.pow(Math.max(0, nx * hx + ny * hy + nz * hz), 14) * refl * 0.24 * dayFactor
          : 0;

      const hAlpha = clamp((warmSun + twilight + spec) * (0.72 + 0.28 * nz), 0, 0.36);
      if (hAlpha > 0.004) {
        const twRatio = twilight / Math.max(0.001, warmSun + twilight + spec);
        const spRatio = spec / Math.max(0.001, warmSun + twilight + spec);
        // Subtle warm dusk tint blended smoothly from sunlit pale gold + cool specular highlight.
        hBytes[o] = Math.round(255 - spRatio * 18);
        hBytes[o + 1] = Math.round(236 - twRatio * 48 + spRatio * 12);
        hBytes[o + 2] = Math.round(202 - twRatio * 74 + spRatio * 46);
        hBytes[o + 3] = Math.round(hAlpha * 255);
      } else {
        hBytes[o + 3] = 0;
      }
    }

    this.shadowCtx.putImageData(this.shadowData, 0, 0);
    this.highlightCtx.putImageData(this.highlightData, 0, 0);

    const size = radius * 2.02;
    const x0 = cx - radius * 1.01;
    const y0 = cy - radius * 1.01;

    // Draw smoothly upscaled shadow + warm sunlight/twilight passes.
    ctx.drawImage(this.shadowCanvas, x0, y0, size, size);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(this.highlightCanvas, x0, y0, size, size);
    ctx.restore();

    // Subtle inner atmospheric limb scattering haze (stronger on sunward hemisphere, fades on night side).
    if (atmoDens > 0.02 && radius >= 14) {
      const hx2 = cx + sx * radius * 0.24;
      const hy2 = cy - sy * radius * 0.24;
      const hazeAlpha = clamp(atmoDens * 0.36, 0, 0.38);
      const hg = ctx.createRadialGradient(hx2, hy2, radius * 0.62, cx, cy, radius * 1.01);
      hg.addColorStop(0, 'rgba(0, 0, 0, 0)');
      hg.addColorStop(0.68, 'rgba(0, 0, 0, 0)');
      hg.addColorStop(1, atmosphereTint);
      ctx.save();
      ctx.globalAlpha *= hazeAlpha;
      ctx.fillStyle = hg;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Subtle sunlit atmospheric rim crescent facing the central star.
    const planarLen = Math.hypot(sx, sy);
    if (config.limbGlow > 0.01 && planarLen > 0.05 && sz > -0.92) {
      const sunAngle = Math.atan2(-sy, sx);
      const vis = clamp((sz + 0.92) / 1.1, 0, 1) * clamp(planarLen * 1.2, 0, 1);
      const span = 0.72 + 0.55 * Math.max(0, sz);
      ctx.save();
      ctx.globalAlpha *= clamp(config.limbGlow * vis * (0.45 + 0.65 * atmoDens), 0, 0.62);
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(0.5, radius - 0.55), sunAngle - span, sunAngle + span);
      ctx.strokeStyle = atmosphereTint;
      ctx.lineWidth = clamp(radius * 0.048, 0.85, 3.8);
      ctx.stroke();
      ctx.restore();
    }
  }

  destroy(): void {
    this.shadowCanvas.width = 0;
    this.shadowCanvas.height = 0;
    this.highlightCanvas.width = 0;
    this.highlightCanvas.height = 0;
  }
}
