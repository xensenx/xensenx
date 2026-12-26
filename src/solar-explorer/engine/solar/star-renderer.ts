import { clamp, createSeededRng, TWO_PI } from './orbit-math.js';
import type { Mat3, StarVisualConfig } from './types.js';

interface SpotMember {
  /** Offset in local tangent plane of the active group (chord units). */
  readonly ox: number;
  readonly oy: number;
  /** Anisotropic elliptical semi-axes & orientation angle for natural asymmetry. */
  readonly rx: number;
  readonly ry: number;
  readonly cosRot: number;
  readonly sinRot: number;
  /** Darkness weight (0.35..0.95). */
  readonly strength: number;
  /** Radial filament frequency & seed phase for striated penumbra. */
  readonly filFreq: number;
  readonly filPhase: number;
}

interface SpotGroup {
  /** Unit normal anchor on star body-fixed sphere. */
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  /** Local orthonormal tangent frame (u, v) for exact spherical foreshortening. */
  readonly ux: number;
  readonly uy: number;
  readonly uz: number;
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  /** Bounding cosine dot threshold for ultra-fast early culling. */
  readonly boundCos: number;
  readonly members: readonly SpotMember[];
}

interface SpherePlage {
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly radius: number;
  readonly intensity: number;
}

interface SphereProminence {
  /** Two footpoint unit vectors in body-fixed sphere frame forming a magnetic arch loop. */
  readonly ax: number;
  readonly ay: number;
  readonly az: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  /** Peak arch altitude as fraction of star radius (0.06..0.16). */
  readonly height: number;
  /** Opacity/strength multiplier. */
  readonly strength: number;
  /** Angular thickness scalar. */
  readonly width: number;
}

interface CoronaLobe {
  /** Anchor direction in body-fixed frame (equatorial streamers & subtle polar plumes). */
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  /** Radial reach factor relative to coronaExtent. */
  readonly reach: number;
  /** Angular spread perpendicular to lobe axis. */
  readonly spread: number;
  /** Brightness weight. */
  readonly alpha: number;
}

interface LodBuffer {
  readonly size: number;
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly img: ImageData;
  readonly nx: Float32Array;
  readonly ny: Float32Array;
  readonly nz: Float32Array;
  readonly mask: Uint8Array;
  lastKey: string;
}

function createLodBuffer(size: number): LodBuffer {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error(`Unable to allocate star LOD canvas (${size}x${size}).`);
  }
  const img = ctx.createImageData(size, size);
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
      if (r2 <= 1.025) {
        const inv = r2 > 1 ? 1 / Math.sqrt(r2) : 1;
        nx[idx] = x * inv;
        ny[idx] = y * inv;
        nz[idx] = r2 > 1 ? 0 : Math.sqrt(1 - r2);
        mask[idx] = 1;
      }
    }
  }

  return { size, canvas, ctx, img, nx, ny, nz, mask, lastKey: '' };
}

/**
 * High-craft pure Canvas 2D K-type orange dwarf star renderer (`xensenx`).
 *
 * Key techniques:
 *  - Physical incandescent blackbody-inspired color ramp featuring blazing near-white
 *    regions, golden-yellow granules, amber/orange cooler lanes, and ember starspots.
 *  - Multiscale domain-warped cellular granulation (power-shaped ridged lattice creating
 *    broad bright domed cells + narrow dark branching intergranular lanes — no cloud blobs!).
 *  - Deterministic 3D spherical starspot pairs, bright facular plages, coronal streamer
 *    lobes, and delicate limb plasma prominence arches rigidly anchored to the star's sphere.
 *  - Strict Eddington-style quadratic limb darkening (self-luminous, zero night hemisphere).
 *  - Seamless 3-tier distance LOD: distant analytic disc -> 128×128 -> 256×256 cached buffers.
 *  - Zero per-frame allocations; zero rebuilds when stationary.
 */
export class StarRenderer {
  private readonly perm = new Uint8Array(512);
  private readonly spots: readonly SpotGroup[];
  private readonly plages: readonly SpherePlage[];
  private readonly prominences: readonly SphereProminence[];
  private readonly coronaLobes: readonly CoronaLobe[];

  // Lazily allocated reusable LOD photosphere buffers (saves memory when star is tiny/distant).
  private midBuf: LodBuffer | null = null; // 128x128
  private highBuf: LodBuffer | null = null; // 256x256

  // Scratch vectors to avoid per-frame object allocations in prominence/corona loops.
  private readonly vecTmp = { x: 0, y: 0, z: 0 };

  constructor(seed: number) {
    const rng = createSeededRng(seed ^ 0x4b747970);

    // Build permutation hash table for fast 3D value noise.
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];

    // 1. Deterministic active-belt starspot groups (irregular main spot + scattered satellite pores).
    const spots: SpotGroup[] = [];
    const groupCount = 5;
    for (let i = 0; i < groupCount; i++) {
      const lon = (i / groupCount) * TWO_PI + (rng() - 0.5) * 0.85;
      const hemi = i % 2 === 0 ? 1 : -1;
      const lat = hemi * (0.16 + rng() * 0.28);
      const cl = Math.cos(lat);
      const bx = cl * Math.sin(lon);
      const by = Math.sin(lat);
      const bz = cl * Math.cos(lon);

      // Build orthonormal local tangent frame (u = east-west, v = north-south).
      let ux = bz;
      const uy = 0;
      let uz = -bx;
      const uLen = Math.hypot(ux, uz) || 1;
      ux /= uLen;
      uz /= uLen;
      const vx = by * uz - bz * uy;
      const vy = bz * ux - bx * uz;
      const vz = bx * uy - by * ux;

      // Primary asymmetric spot (moderate scale — never dominant holes).
      const mainR = 0.034 + rng() * 0.022;
      const mainAspect = 0.56 + rng() * 0.36;
      const mainRot = rng() * TWO_PI;
      const members: SpotMember[] = [
        {
          ox: 0,
          oy: 0,
          rx: mainR,
          ry: mainR * mainAspect,
          cosRot: Math.cos(mainRot),
          sinRot: Math.sin(mainRot),
          strength: 0.72 + rng() * 0.2,
          filFreq: 15 + Math.floor(rng() * 10),
          filPhase: rng() * TWO_PI,
        },
      ];

      // Irregular cluster of 2–4 smaller trailing/satellite spots & pores.
      const subCount = 2 + Math.floor(rng() * 3);
      let maxExtent = mainR * 2.5;
      for (let m = 0; m < subCount; m++) {
        const ang = (rng() - 0.5) * 2.6 + (m % 2 === 0 ? 0 : Math.PI);
        const dist = mainR * (1.25 + rng() * 2.35);
        const ox = Math.cos(ang) * dist;
        const oy = Math.sin(ang) * dist * 0.65;
        const sr = mainR * (0.28 + rng() * 0.44);
        const sAsp = 0.52 + rng() * 0.4;
        const sRot = rng() * TWO_PI;
        members.push({
          ox,
          oy,
          rx: sr,
          ry: sr * sAsp,
          cosRot: Math.cos(sRot),
          sinRot: Math.sin(sRot),
          strength: 0.36 + rng() * 0.36,
          filFreq: 10 + Math.floor(rng() * 9),
          filPhase: rng() * TWO_PI,
        });
        const ext = Math.hypot(ox, oy) + sr * 2.5;
        if (ext > maxExtent) maxExtent = ext;
      }

      const boundCos = Math.cos(Math.min(1.1, maxExtent * 1.4 + 0.04));
      spots.push({ bx, by, bz, ux, uy, uz, vx, vy, vz, boundCos, members });
    }
    this.spots = spots;

    // 2. Irregular near-white luminous faculae / active plage regions spread naturally across the sphere.
    // Ensures blazing warm-white regions appear naturally everywhere — NOT one central hotspot!
    const plages: SpherePlage[] = [];
    for (let i = 0; i < 18; i++) {
      const u = rng() * 1.68 - 0.84;
      const lon = rng() * TWO_PI;
      const s = Math.sqrt(Math.max(0, 1 - u * u));
      plages.push({
        bx: s * Math.cos(lon),
        by: u,
        bz: s * Math.sin(lon),
        radius: 0.24 + rng() * 0.34,
        intensity: 0.55 + rng() * 0.55,
      });
    }
    this.plages = plages;

    // 3. Restrained magnetic plasma prominence arches anchored near active spot regions.
    const prominences: SphereProminence[] = [];
    for (let i = 0; i < 5; i++) {
      const s = spots[i % spots.length];
      const lat0 = Math.asin(clamp(s.by, -0.95, 0.95));
      const lon0 = Math.atan2(s.bx, s.bz);
      const spanLon = (0.14 + rng() * 0.14) * (rng() > 0.5 ? 1 : -1);
      const spanLat = (rng() - 0.5) * 0.16;

      const c0 = Math.cos(lat0);
      const lat1 = clamp(lat0 + spanLat, -1.1, 1.1);
      const c1 = Math.cos(lat1);
      prominences.push({
        ax: c0 * Math.sin(lon0),
        ay: Math.sin(lat0),
        az: c0 * Math.cos(lon0),
        bx: c1 * Math.sin(lon0 + spanLon),
        by: Math.sin(lat1),
        bz: c1 * Math.cos(lon0 + spanLon),
        height: 0.065 + rng() * 0.085,
        strength: 0.55 + rng() * 0.45,
        width: 0.75 + rng() * 0.7,
      });
    }
    this.prominences = prominences;

    // 4. Asymmetric equatorial coronal streamer lobes (volumetric in 3D space).
    const lobes: CoronaLobe[] = [];
    const lobeCount = 8;
    for (let i = 0; i < lobeCount; i++) {
      const lon = (i / lobeCount) * TWO_PI + (rng() - 0.5) * 0.35;
      const lat = (rng() - 0.5) * 0.52; // mostly equatorial helmet streamers
      const cl = Math.cos(lat);
      lobes.push({
        bx: cl * Math.sin(lon),
        by: Math.sin(lat),
        bz: cl * Math.cos(lon),
        reach: 1.55 + rng() * 1.45,
        spread: 0.42 + rng() * 0.45,
        alpha: 0.11 + rng() * 0.11,
      });
    }
    this.coronaLobes = lobes;
  }

  /**
   * Renders `xensenx` at `(cx, cy)` with projected photosphere radius `radius`.
   */
  draw(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    config: StarVisualConfig,
    bodyToCamera: Mat3,
    options: {
      hovered?: boolean;
      evolutionTimeDays?: number;
    } = {},
  ): void {
    if (radius <= 0.4) return;

    const brightness = clamp(config.brightness, 0.35, 1.8);
    const colorTemp = clamp(config.colorTemp, -1, 1);
    const contrast = clamp(config.contrast, 0.4, 1.8);
    const granulation = clamp(config.granulation, 0, 2.0);
    const limbDarkening = clamp(config.limbDarkening, 0, 1.5);
    const coronaIntensity = clamp(config.coronaIntensity, 0, 2.2);
    const coronaExtent = clamp(config.coronaExtent, 0.4, 2.2);
    const activity = clamp(config.activity, 0, 2.0);
    const evoPhase = (options.evolutionTimeDays ?? 0) * Math.max(0, config.evolutionSpeed) * 0.12;

    ctx.save();

    // 1. Multi-layered organic asymmetric corona (behind photosphere).
    if (coronaIntensity > 0.01 && coronaExtent > 0.05) {
      this.drawCorona(ctx, cx, cy, radius, bodyToCamera, brightness, coronaIntensity, coronaExtent, colorTemp);
    }

    // 2. Restrained magnetic plasma prominences peeking behind/over the limb.
    if (activity > 0.05 && radius >= 24) {
      this.drawProminences(ctx, cx, cy, radius, bodyToCamera, activity, brightness, colorTemp, 'back');
    }

    // 3. Distance-dependent photosphere LOD with seamless cross-fade.
    if (radius < 15) {
      this.drawDistantDisc(ctx, cx, cy, radius, brightness, colorTemp, limbDarkening);
    } else if (radius < 82) {
      if (!this.midBuf) this.midBuf = createLodBuffer(128);
      this.ensurePhotosphere(
        this.midBuf,
        bodyToCamera,
        brightness,
        colorTemp,
        contrast,
        granulation * 0.88,
        limbDarkening,
        activity,
        evoPhase,
        false,
      );
      this.blitPhotosphere(ctx, this.midBuf.canvas, cx, cy, radius);
    } else {
      if (!this.highBuf) this.highBuf = createLodBuffer(224);
      this.ensurePhotosphere(
        this.highBuf,
        bodyToCamera,
        brightness,
        colorTemp,
        contrast,
        granulation,
        limbDarkening,
        activity,
        evoPhase,
        true,
      );
      // Seamless blend from LOD 1 (128) -> LOD 2 (256) between 82 px and 115 px.
      if (radius < 115 && this.midBuf) {
        const blend = clamp((radius - 82) / 33, 0, 1);
        this.blitPhotosphere(ctx, this.midBuf.canvas, cx, cy, radius);
        ctx.save();
        ctx.globalAlpha *= blend;
        this.blitPhotosphere(ctx, this.highBuf.canvas, cx, cy, radius);
        ctx.restore();
      } else {
        this.blitPhotosphere(ctx, this.highBuf.canvas, cx, cy, radius);
      }
    }

    // 4. Soft chromospheric rim halo fading gently into corona (eliminates hard cutout edge!).
    if (radius >= 8 && coronaIntensity > 0.01) {
      const chromR = radius * (1.045 + 0.03 * Math.min(1.5, coronaExtent));
      const cg = ctx.createRadialGradient(cx, cy, radius * 0.92, cx, cy, chromR);
      const warmEdge = colorTemp > 0 ? '255, 228, 166' : '255, 192, 98';
      cg.addColorStop(0, `rgba(255, 246, 214, ${(clamp(0.24 * brightness * coronaIntensity, 0, 0.48)).toFixed(3)})`);
      cg.addColorStop(0.5, `rgba(${warmEdge}, ${(clamp(0.28 * coronaIntensity, 0, 0.52)).toFixed(3)})`);
      cg.addColorStop(1, `rgba(232, 102, 22, 0)`);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(cx, cy, chromR, 0, TWO_PI);
      ctx.fill();
      ctx.restore();
    }

    // 5. Delicate foreground limb prominence arches.
    if (activity > 0.05 && radius >= 38) {
      this.drawProminences(ctx, cx, cy, radius, bodyToCamera, activity, brightness, colorTemp, 'front');
    }

    // 6. Subtle hover ring when selecting the star from distance.
    if (options.hovered) {
      ctx.beginPath();
      ctx.arc(cx, cy, radius + Math.max(6, radius * 0.08), 0, TWO_PI);
      ctx.strokeStyle = 'rgba(255, 224, 166, 0.46)';
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }

    ctx.restore();
  }

  /** Fast crisp incandescent distant star (LOD 0: radius < 15 px). */
  private drawDistantDisc(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    brightness: number,
    colorTemp: number,
    limbDarkening: number,
  ): void {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 1.04);
    const core = this.sampleEmissionRgb(clamp(0.95 + 0.08 * brightness, 0, 1), colorTemp, brightness);
    const mid = this.sampleEmissionRgb(clamp(0.76 - 0.08 * limbDarkening, 0.3, 1), colorTemp, brightness);
    const edge = this.sampleEmissionRgb(clamp(0.46 - 0.14 * limbDarkening, 0.18, 0.9), colorTemp, brightness);
    g.addColorStop(0, core);
    g.addColorStop(0.54, mid);
    g.addColorStop(0.92, edge);
    g.addColorStop(1, 'rgba(218, 86, 18, 0.25)');
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.04, 0, TWO_PI);
    ctx.fillStyle = g;
    ctx.fill();
  }

  private blitPhotosphere(
    ctx: CanvasRenderingContext2D,
    source: HTMLCanvasElement,
    cx: number,
    cy: number,
    radius: number,
  ): void {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TWO_PI);
    ctx.clip();
    const s = radius * 2.02;
    ctx.drawImage(source, cx - radius * 1.01, cy - radius * 1.01, s, s);
    ctx.restore();
  }

  /**
   * Renders multi-layered, asymmetric volumetric corona (inner incandescent bloom +
   * broad radial envelope + 3D-rotated equatorial helmet streamer lobes).
   */
  private drawCorona(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    bodyToCamera: Mat3,
    brightness: number,
    coronaIntensity: number,
    coronaExtent: number,
    colorTemp: number,
  ): void {
    ctx.save();

    // Base smooth expansive outer halo fading seamlessly into #0D1016.
    const outerR = radius * (1.95 + 1.95 * coronaExtent);
    const baseAlpha = clamp((0.21 + 0.09 * brightness) * Math.min(1.5, coronaIntensity), 0, 0.54);
    const og = ctx.createRadialGradient(cx, cy, radius * 0.72, cx, cy, outerR);
    og.addColorStop(0, colorTemp > 0 ? `rgba(255, 240, 188, ${baseAlpha.toFixed(3)})` : `rgba(255, 224, 152, ${baseAlpha.toFixed(3)})`);
    og.addColorStop(0.22, `rgba(250, 156, 54, ${(baseAlpha * 0.58).toFixed(3)})`);
    og.addColorStop(0.56, `rgba(208, 86, 20, ${(baseAlpha * 0.16).toFixed(3)})`);
    og.addColorStop(1, 'rgba(13, 16, 22, 0)');
    ctx.fillStyle = og;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, TWO_PI);
    ctx.fill();

    // Asymmetric 3D coronal streamer lobes (rotate naturally with the star!).
    if (radius >= 10) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const lobes = this.coronaLobes;
      for (let i = 0; i < lobes.length; i++) {
        const l = lobes[i];
        const rx = bodyToCamera.m00 * l.bx + bodyToCamera.m01 * l.by + bodyToCamera.m02 * l.bz;
        const ry = bodyToCamera.m10 * l.bx + bodyToCamera.m11 * l.by + bodyToCamera.m12 * l.bz;
        const rz = bodyToCamera.m20 * l.bx + bodyToCamera.m21 * l.by + bodyToCamera.m22 * l.bz;
        const planar = Math.hypot(rx, ry);
        // Streamers appear strongest when projecting sideways near the limb (planar ≈ 1).
        if (planar < 0.28) continue;

        const angle = Math.atan2(-ry, rx);
        const reachPx = radius * (1.0 + (l.reach - 0.85) * coronaExtent * (0.45 + 0.55 * planar));
        const widthPx = radius * l.spread * (0.75 + 0.35 * coronaExtent);
        const vis = clamp((planar - 0.28) / 0.65, 0, 1) * clamp(1 - Math.abs(rz) * 0.55, 0.2, 1);
        const a = clamp(l.alpha * coronaIntensity * vis * (0.65 + 0.35 * brightness), 0, 0.26);
        if (a < 0.006) continue;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle);
        ctx.scale(1, Math.max(0.25, widthPx / Math.max(1, reachPx)));
        const lg = ctx.createRadialGradient(radius * 0.88, 0, 0, radius * 0.72, 0, reachPx);
        lg.addColorStop(0, `rgba(255, 224, 158, ${a.toFixed(3)})`);
        lg.addColorStop(0.35, `rgba(242, 134, 48, ${(a * 0.52).toFixed(3)})`);
        lg.addColorStop(1, 'rgba(180, 60, 14, 0)');
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.arc(radius * 0.72, 0, reachPx, 0, TWO_PI);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    }

    // Tight incandescent inner chromosphere bloom hugging the photosphere.
    const innerR = radius * (1.16 + 0.18 * coronaExtent);
    const innerA = clamp((0.44 + 0.16 * brightness) * Math.min(1.4, coronaIntensity), 0, 0.74);
    const ig = ctx.createRadialGradient(cx, cy, radius * 0.86, cx, cy, innerR);
    ig.addColorStop(0, `rgba(255, 250, 228, ${(innerA * 0.82).toFixed(3)})`);
    ig.addColorStop(0.36, `rgba(255, 198, 102, ${(innerA * 0.46).toFixed(3)})`);
    ig.addColorStop(1, 'rgba(232, 96, 20, 0)');
    ctx.fillStyle = ig;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, TWO_PI);
    ctx.fill();

    ctx.restore();
  }

  /**
   * Draws delicate magnetic plasma loops (solar prominences) anchored to true 3D
   * body-fixed coordinates so they sweep naturally across the horizon during rotation.
   */
  private drawProminences(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    bodyToCamera: Mat3,
    activity: number,
    brightness: number,
    colorTemp: number,
    pass: 'back' | 'front',
  ): void {
    const proms = this.prominences;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    for (let i = 0; i < proms.length; i++) {
      const p = proms[i];
      const az = bodyToCamera.m20 * p.ax + bodyToCamera.m21 * p.ay + bodyToCamera.m22 * p.az;
      const bz = bodyToCamera.m20 * p.bx + bodyToCamera.m21 * p.by + bodyToCamera.m22 * p.bz;
      const midZ = (az + bz) * 0.5;

      // Only draw limb-grazing loops (where they rise above the horizon cleanly).
      const isBack = midZ < 0;
      if ((pass === 'back') !== isBack) continue;
      if (Math.abs(midZ) > 0.52) continue;

      const ax = bodyToCamera.m00 * p.ax + bodyToCamera.m01 * p.ay + bodyToCamera.m02 * p.az;
      const ay = bodyToCamera.m10 * p.ax + bodyToCamera.m11 * p.ay + bodyToCamera.m12 * p.az;
      const bx = bodyToCamera.m00 * p.bx + bodyToCamera.m01 * p.by + bodyToCamera.m02 * p.bz;
      const by = bodyToCamera.m10 * p.bx + bodyToCamera.m11 * p.by + bodyToCamera.m12 * p.bz;

      // Midpoint normal raised outward to arch height above the limb.
      const mx = ax + bx;
      const my = ay + by;
      const mLen = Math.hypot(mx, my) || 1;
      const peakR = radius * (1 + p.height * (1.0 + 0.25 * Math.min(1.5, activity)));
      const ctrlX = cx + (mx / mLen) * peakR;
      const ctrlY = cy - (my / mLen) * peakR;

      const x0 = cx + ax * radius * 0.99;
      const y0 = cy - ay * radius * 0.99;
      const x1 = cx + bx * radius * 0.99;
      const y1 = cy - by * radius * 0.99;

      // Fade smoothly as the loop rotates away from the silhouette horizon.
      const limbVis = clamp(1 - Math.abs(midZ) / 0.52, 0, 1);
      const a = clamp(0.24 * p.strength * activity * limbVis * (0.65 + 0.35 * brightness), 0, 0.38);
      if (a < 0.014) continue;

      // Build soft gradient fading outward from bright footpoints to hazy upper plasma arc.
      const baseMidX = (x0 + x1) * 0.5;
      const baseMidY = (y0 + y1) * 0.5;
      const pg = ctx.createRadialGradient(baseMidX, baseMidY, radius * 0.01, ctrlX, ctrlY, radius * p.height * 1.45);
      if (colorTemp > 0.2) {
        pg.addColorStop(0, `rgba(255, 198, 108, ${(a * 0.85).toFixed(3)})`);
        pg.addColorStop(0.55, `rgba(255, 146, 56, ${(a * 0.42).toFixed(3)})`);
        pg.addColorStop(1, 'rgba(220, 82, 18, 0)');
      } else {
        pg.addColorStop(0, `rgba(255, 162, 72, ${(a * 0.88).toFixed(3)})`);
        pg.addColorStop(0.55, `rgba(244, 104, 34, ${(a * 0.42).toFixed(3)})`);
        pg.addColorStop(1, 'rgba(186, 54, 14, 0)');
      }

      // Soft asymmetric outer plasma veil (no crisp uniform wire outline).
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.bezierCurveTo(
        x0 + (ctrlX - baseMidX) * 0.85,
        y0 + (ctrlY - baseMidY) * 1.15,
        x1 + (ctrlX - baseMidX) * 1.1,
        y1 + (ctrlY - baseMidY) * 0.78,
        x1,
        y1,
      );
      ctx.strokeStyle = pg;
      ctx.lineWidth = Math.max(4.5, radius * 0.068 * p.width);
      ctx.stroke();

      // Subtle brighter inner core wisp.
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(ctrlX, ctrlY, x1, y1);
      ctx.strokeStyle = pg;
      ctx.lineWidth = Math.max(1.8, radius * 0.024 * p.width);
      ctx.stroke();
    }

    ctx.restore();
  }

  private ensurePhotosphere(
    buf: LodBuffer,
    bodyToCamera: Mat3,
    brightness: number,
    colorTemp: number,
    contrast: number,
    granulation: number,
    limbDarkening: number,
    activity: number,
    evoPhase: number,
    highDetail: boolean,
  ): void {
    // Camera-to-body matrix = transpose of bodyToCamera.
    const r00 = bodyToCamera.m00;
    const r01 = bodyToCamera.m10;
    const r02 = bodyToCamera.m20;
    const r10 = bodyToCamera.m01;
    const r11 = bodyToCamera.m11;
    const r12 = bodyToCamera.m21;
    const r20 = bodyToCamera.m02;
    const r21 = bodyToCamera.m12;
    const r22 = bodyToCamera.m22;

    // Quantize cache key (~0.35°) so micro-jitter skips full pixel rebuilds cleanly.
    const q = highDetail ? 180 : 100;
    const key =
      `${Math.round(r00 * q)},${Math.round(r01 * q)},${Math.round(r02 * q)},` +
      `${Math.round(r11 * q)},${Math.round(r20 * q)},${Math.round(r22 * q)}|` +
      `${brightness.toFixed(2)}|${colorTemp.toFixed(2)}|${contrast.toFixed(2)}|` +
      `${granulation.toFixed(2)}|${limbDarkening.toFixed(2)}|${activity.toFixed(2)}|` +
      `${Math.round(evoPhase * 40)}`;
    if (key === buf.lastKey) return;
    buf.lastKey = key;

    const bytes = buf.img.data;
    const nxArr = buf.nx;
    const nyArr = buf.ny;
    const nzArr = buf.nz;
    const maskArr = buf.mask;
    const total = buf.size * buf.size;

    const spots = this.spots;
    const plages = this.plages;
    const spotCount = spots.length;
    const plageCount = plages.length;

    // Eddington-like quadratic K-type limb darkening coefficients scaled by user control.
    const u1 = 0.44 * limbDarkening;
    const u2 = 0.24 * limbDarkening;

    // Precompute tiny deterministic drift offsets for subtle evolution.
    const evoX = Math.sin(evoPhase * 0.7) * 0.55;
    const evoY = Math.cos(evoPhase * 0.5) * 0.45;
    const evoZ = Math.sin(evoPhase * 0.9 + 1.3) * 0.5;

    // Temperature shift shifts warm/cool curve smoothly.
    const tempShift = colorTemp * 0.085;
    const brightBoost = 0.88 + 0.14 * brightness;

    for (let i = 0; i < total; i++) {
      const o = i * 4;
      if (!maskArr[i]) {
        bytes[o + 3] = 0;
        continue;
      }

      const cx = nxArr[i];
      const cy = nyArr[i];
      const cz = nzArr[i];

      // Transform camera-space sphere normal rigidly into star body-fixed coordinates.
      const bx = r00 * cx + r01 * cy + r02 * cz;
      const by = r10 * cx + r11 * cy + r12 * cz;
      const bz = r20 * cx + r21 * cy + r22 * cz;

      // 1. Self-luminous limb darkening (strictly centered on viewing axis μ = cz).
      const om = 1 - cz;
      const ld = clamp(1 - u1 * om - u2 * om * om, 0.24, 1);

      // 2. Organic multiscale photospheric granulation (irregular luminous cells, NOT continuous cracks).
      // Mild low-frequency warp breaks up any regular lattice rhythm.
      const warpX = this.noise3(bx * 4.6 + 3.2 + evoX * 0.3, by * 4.6 - 2.1, bz * 4.6 + 1.7) - 0.5;
      const warpY = this.noise3(bx * 4.6 - 1.9, by * 4.6 + 4.3 + evoY * 0.3, bz * 4.6 - 2.8) - 0.5;
      const wx = bx + warpX * 0.16;
      const wy = by + warpY * 0.16;
      const wz = bz + (warpX - warpY) * 0.1;

      // Broad supergranulation luminance variation (uneven glowing patches across the disc).
      const superG = this.noise3(wx * 3.9 + 1.1 + evoX * 0.2, wy * 3.9 - 3.4, wz * 3.9 + 2.7);
      // Modulator keeps intergranular lanes broken & varied rather than uniformly outlined.
      const laneMod = clamp((superG - 0.22) * 1.45, 0.25, 1);

      // Non-harmonic bright convective cells (domed peaks biased luminous, softer interrupted troughs).
      const n1 = this.noise3(wx * 9.3 + evoX, wy * 9.3 + evoY, wz * 9.3 + evoZ);
      const cellLarge = n1 * n1 * (3 - 2 * n1) - 0.44;

      const n2 = this.noise3(
        wx * 18.7 - 4.7 - evoZ * 0.85,
        wy * 18.7 + 2.3 + evoX * 0.75,
        wz * 18.7 + 6.1 - evoY * 0.75,
      );
      // Subtle inverted trough only where n2 dips low — avoids continuous crack outlines!
      const cellMed = (n2 * n2 * 1.35 - 0.42) * laneMod;

      let cellFine = 0;
      if (highDetail) {
        const n3 = this.noise3(wx * 33.4 + 2.9, wy * 33.4 - 5.2, wz * 33.4 + 1.4);
        const microCrack = n3 < 0.32 ? (n3 - 0.32) * 1.35 : (n3 - 0.32) * 0.42;
        cellFine = microCrack * (0.45 + 0.55 * laneMod);
      } else {
        cellFine = (n2 - 0.48) * 0.28;
      }

      // Bias positive peaks slightly stronger so luminous cells stand out without clipping the whole disc white.
      const granRaw = (superG - 0.48) * 0.48 + cellLarge * 0.4 + cellMed * 0.34 + cellFine * (highDetail ? 0.38 : 0.22);
      const granSignal = granRaw * granulation * (0.58 + 0.42 * cz);

      // 3. Irregular near-white luminous faculae / active plages spread naturally across the star.
      let faculaBoost = 0;
      for (let p = 0; p < plageCount; p++) {
        const pl = plages[p];
        if (bx * pl.bx + by * pl.by + bz * pl.bz < 0.84) continue;
        const dx = bx - pl.bx;
        const dy = by - pl.by;
        const dz = bz - pl.bz;
        const d2 = dx * dx + dy * dy + dz * dz;
        const r2 = pl.radius * pl.radius;
        if (d2 < r2) {
          const f = 1 - d2 / r2;
          // Break up plages organically with multiscale cells so bright regions look genuinely radiant.
          faculaBoost += f * f * pl.intensity * (0.58 + 0.85 * Math.max(0, cellLarge + 0.4));
        }
      }
      // Authentic slight facular brightening toward the limb (controlled so core retains granulation detail).
      faculaBoost *= (0.14 + 0.09 * om) * (0.75 + 0.35 * activity);

      // 4. Irregular, asymmetric sunspot clusters with striated filament penumbrae & zero artificial halos.
      let spotDip = 0;
      if (activity > 0.02) {
        for (let s = 0; s < spotCount; s++) {
          const g = spots[s];
          const dotG = bx * g.bx + by * g.by + bz * g.bz;
          if (dotG < g.boundCos) continue;

          // Project surface point into the group's local tangent plane (exact foreshortening near limb!).
          const rx = bx - g.bx;
          const ry = by - g.by;
          const rz = bz - g.bz;
          const tu = rx * g.ux + ry * g.uy + rz * g.uz;
          const tv = rx * g.vx + ry * g.vy + rz * g.vz;

          // Shared low-frequency organic edge warp for craggy, asymmetrical shapes.
          const edgeWarp = this.noise3(bx * 24.0 + 7.1, by * 24.0 - 3.3, bz * 24.0 + 5.7) - 0.5;
          const members = g.members;

          for (let m = 0; m < members.length; m++) {
            const mem = members[m];
            const du0 = tu - mem.ox;
            const dv0 = tv - mem.oy;
            // Rotate into member's anisotropic axis frame.
            const ru = du0 * mem.cosRot + dv0 * mem.sinRot;
            const rv = -du0 * mem.sinRot + dv0 * mem.cosRot;

            const nu = ru / mem.rx;
            const nv = rv / mem.ry;
            const ellDist = Math.sqrt(nu * nu + nv * nv);
            if (ellDist > 2.45) continue;

            // Asymmetrical boundary perturbation (eliminates circular outlines!).
            const ang = Math.atan2(nv, nu);
            const lobe =
              Math.sin(ang * 2 + mem.filPhase) * 0.14 +
              Math.cos(ang * 3 - mem.filPhase * 1.4) * 0.09 +
              edgeWarp * 0.42;
            const wDist = ellDist + lobe;

            if (wDist < 0.72) {
              // Dark irregular central umbra blending organically into penumbra.
              const umbraT = clamp(wDist / 0.72, 0, 1);
              const umbraDark = (1 - umbraT * umbraT * 0.32) * mem.strength * 0.62;
              if (umbraDark > spotDip) spotDip = umbraDark;
            } else if (wDist < 2.15) {
              // Striated filamentary penumbra fading imperceptibly into surrounding photosphere.
              const penT = clamp(1 - (wDist - 0.72) / 1.43, 0, 1);
              const fil =
                0.58 +
                0.42 * Math.sin(ang * mem.filFreq + edgeWarp * 7.5 + mem.filPhase) *
                  Math.cos(wDist * 5.2 + edgeWarp * 2.5);
              const penDark = penT * penT * (3 - 2 * penT) * (0.36 * fil) * mem.strength;
              if (penDark > spotDip) spotDip = penDark;
            }
          }
        }
        spotDip *= clamp(activity, 0, 1.5);
      }

      // 5. Combine radiant temperature index [0..1]: blazing near-white peaks over rich golden-orange cells.
      const baseTemp = 0.69 * ld + 0.12 * (brightness - 1);
      const rawDelta = granSignal * 0.68 + faculaBoost - spotDip;
      const temp = clamp(baseTemp + rawDelta * contrast + tempShift, 0, 1);

      // Map temperature through high-luminosity K-type emission ramp.
      this.writeEmissionPixel(bytes, o, temp, brightBoost, colorTemp);
    }

    buf.ctx.putImageData(buf.img, 0, 0);
  }

  /**
   * High-luminosity K-type orange dwarf emission curve:
   *   0.00 -> cool sunspot umbra (#3B1406) — dark by contrast, never a burnt black hole
   *   0.26 -> deep warm reddish-orange (#BD3E0D)
   *   0.46 -> vivid saturated orange (#F27618)
   *   0.64 -> bright golden-amber (#FFB93E)
   *   0.78 -> radiant warm-white gold (#FFE89E)
   *   0.90 -> blazing near-white (#FFF7DE)
   *   1.00 -> incandescent warm white (#FFFFF8)
   */
  private writeEmissionPixel(
    bytes: Uint8ClampedArray,
    o: number,
    t: number,
    brightBoost: number,
    colorTemp: number,
  ): void {
    let r: number;
    let g: number;
    let b: number;

    if (t < 0.24) {
      const k = t / 0.24;
      r = 62 + (189 - 62) * k;
      g = 22 + (62 - 22) * k;
      b = 7 + (13 - 7) * k;
    } else if (t < 0.46) {
      const k = (t - 0.24) / 0.22;
      r = 189 + (242 - 189) * k;
      g = 62 + (118 - 62) * k;
      b = 13 + (24 - 13) * k;
    } else if (t < 0.66) {
      const k = (t - 0.46) / 0.2;
      r = 242 + (255 - 242) * k;
      g = 118 + (188 - 118) * k;
      b = 24 + (72 - 24) * k;
    } else if (t < 0.8) {
      const k = (t - 0.66) / 0.14;
      r = 255;
      g = 188 + (234 - 188) * k;
      b = 72 + (168 - 72) * k;
    } else if (t < 0.91) {
      const k = (t - 0.8) / 0.11;
      r = 255;
      g = 234 + (248 - 234) * k;
      b = 168 + (222 - 168) * k;
    } else {
      const k = (t - 0.91) / 0.09;
      r = 255;
      g = 248 + (255 - 248) * k;
      b = 222 + (250 - 222) * k;
    }

    if (colorTemp !== 0) {
      g = clamp(g + colorTemp * 22 * (0.4 + 0.6 * t), 0, 255);
      b = clamp(b + colorTemp * 46 * t, 0, 255);
    }

    bytes[o] = clamp(Math.round(r * brightBoost), 0, 255);
    bytes[o + 1] = clamp(Math.round(g * brightBoost), 0, 255);
    bytes[o + 2] = clamp(Math.round(b * brightBoost), 0, 255);
    bytes[o + 3] = 255;
  }

  private sampleEmissionRgb(t: number, colorTemp: number, brightness: number): string {
    const tmp = new Uint8ClampedArray(4);
    this.writeEmissionPixel(tmp, 0, clamp(t, 0, 1), 0.9 + 0.16 * brightness, colorTemp);
    return `rgb(${tmp[0]}, ${tmp[1]}, ${tmp[2]})`;
  }

  /** Fast smooth 3D trilinear value noise on the unit sphere (zero allocations). */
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

    const c000 = p[aa] / 255;
    const c100 = p[ba] / 255;
    const c010 = p[ab] / 255;
    const c110 = p[bb] / 255;
    const c001 = p[aa + 1] / 255;
    const c101 = p[ba + 1] / 255;
    const c011 = p[ab + 1] / 255;
    const c111 = p[bb + 1] / 255;

    const x00 = c000 + u * (c100 - c000);
    const x10 = c010 + u * (c110 - c010);
    const x01 = c001 + u * (c101 - c001);
    const x11 = c011 + u * (c111 - c011);

    const y0 = x00 + v * (x10 - x00);
    const y1 = x01 + v * (x11 - x01);
    return y0 + w * (y1 - y0);
  }

  /** Helper exposing current star orientation vector transform (kept lightweight). */
  projectBodyPoint(bodyToCamera: Mat3, bx: number, by: number, bz: number): { x: number; y: number; z: number } {
    this.vecTmp.x = bodyToCamera.m00 * bx + bodyToCamera.m01 * by + bodyToCamera.m02 * bz;
    this.vecTmp.y = bodyToCamera.m10 * bx + bodyToCamera.m11 * by + bodyToCamera.m12 * bz;
    this.vecTmp.z = bodyToCamera.m20 * bx + bodyToCamera.m21 * by + bodyToCamera.m22 * bz;
    return this.vecTmp;
  }

  destroy(): void {
    if (this.midBuf) {
      this.midBuf.canvas.width = 0;
      this.midBuf.canvas.height = 0;
      this.midBuf = null;
    }
    if (this.highBuf) {
      this.highBuf.canvas.width = 0;
      this.highBuf.canvas.height = 0;
      this.highBuf = null;
    }
  }
}
