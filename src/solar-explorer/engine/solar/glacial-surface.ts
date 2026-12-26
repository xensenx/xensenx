import { clamp } from './orbit-math.js';
import type { PlanetOverviewStyle } from './types.js';

export type Noise3Fn = (x: number, y: number, z: number) => number;
type RGB = readonly [number, number, number];

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;

export interface GlacialBakeTarget {
  readonly atlasW: number;
  readonly atlasH: number;
  readonly elevBase: Float32Array;
  readonly ridgeBase: Float32Array;
  readonly moistNoise: Float32Array; // reused as glacier/ice-sheet thickness mask
  readonly tempNoise: Float32Array; // reused as fracture-stress zone mask
  readonly bathyNoise: Float32Array; // reused as sea-ice thickness / basin depth
  readonly shelfNoise: Float32Array; // reused as coastal ice-shelf width noise
  readonly coastSdf: Float32Array;
  readonly oceanRgb: Uint8Array;
  readonly landRgb: Uint8Array;
  readonly slopeX: Int8Array;
  readonly slopeY: Int8Array;
}

/**
 * Bakes the L0 512×256 glacial planetary atlas strictly preserving Draken Spine's
 * coastal SDF:
 *   - oceanRgb -> deep frozen blue oceans (#142E46), dense compacted glacial ice (#427F9E),
 *                 irregular fractured ice sheets & pressure ridges (#83BACD), narrow dark
 *                 non-emissive fissures. Substantially smoother than continents!
 *   - landRgb  -> exposed dark slate crystalline rock (#566B7A), high-relief snow-covered
 *                 glacial mountains (#B0C9D8 -> #E3EFF4), dense blue valley glaciers (#427F9E).
 */
export function* bakeGlacialAtlas(
  t: GlacialBakeTarget,
  style: PlanetOverviewStyle,
  noise3: Noise3Fn,
  sampleSdf: (u: number, v: number) => number,
): Generator<void, void> {
  const { atlasW: W, atlasH: H } = t;
  const total = W * H;

  const deepIce = parseHex(style.oceanColor); // #142E46
  const denseGlacier = parseHex(style.shallowOceanColor ?? '#427F9E'); // #427F9E
  const fracturedIce = parseHex(style.plainsColor ?? '#83BACD'); // #83BACD
  const rock = parseHex(style.landColor); // #566B7A
  const mtnIce = parseHex(style.highlandColor ?? '#B0C9D8'); // #B0C9D8
  const snow = parseHex(style.polarIceColor ?? '#E3EFF4'); // #E3EFF4

  const darkFissure: RGB = [Math.round(deepIce[0] * 0.56), Math.round(deepIce[1] * 0.64), Math.round(deepIce[2] * 0.72)];
  const deepRock: RGB = [Math.round(rock[0] * 0.74), Math.round(rock[1] * 0.78), Math.round(rock[2] * 0.84)];

  const detail = clamp(style.terrainDetail ?? 1.0, 0, 1.5);
  const mtnDens = clamp(style.mountainDensity ?? 0.94, 0, 1.5);
  const mtnInt = clamp(style.mountainIntensity ?? 1.12, 0, 1.5);
  const contRelief = clamp(style.continentalRelief ?? 1.14, 0.2, 1.8);
  const contrast = clamp(style.terrainContrast ?? 1.16, 0.4, 1.8);
  const snowCov = clamp(style.snowCoverage ?? 0.56, 0, 1);
  const glacCov = clamp(style.glacierCoverage ?? 0.54, 0, 1);
  const fracDens = clamp(style.iceFractureDensity ?? 0.95, 0, 1.5);
  const fracScale = clamp(style.iceFractureScale ?? 1.0, 0.5, 2.0);
  const oRough = clamp(style.oceanIceRoughness ?? 0.28, 0, 1);
  const bWidth = clamp(style.boundaryWidth ?? 0.042, 0.01, 0.12);

  const heightMap = new Float32Array(total);

  for (let py = 0; py < H; py++) {
    const lat = HALF_PI - (py + 0.5) * (Math.PI / H);
    const absLat = Math.abs(lat) / HALF_PI; // 0 eq .. 1 pole
    const cosLat = Math.cos(lat);
    const by = Math.sin(lat);

    for (let px = 0; px < W; px++) {
      const lon = (px + 0.5) * (TWO_PI / W) - Math.PI;
      const bx = cosLat * Math.sin(lon);
      const bz = cosLat * Math.cos(lon);
      const idx = py * W + px;
      const o3 = idx * 3;
      const u = (px + 0.5) / W;
      const v = (py + 0.5) / H;
      const sdf = sampleSdf(u, v); // <0 frozen ocean, >0 glacial continent

      const eBase = t.elevBase[idx];
      const rBase = t.ridgeBase[idx];
      const iceThick = t.moistNoise[idx]; // 0..1 glacier / sheet thickness
      const stressZone = clamp(t.tempNoise[idx] + 0.5, 0, 1);
      const basinTex = t.bathyNoise[idx];
      const shelfNoise = t.shelfNoise[idx];

      // Domain-warped organic sea-ice fractures & pressure ridges (zero grids, non-emissive!)
      const wx = noise3(bx * 3.8 * fracScale + 1.2, by * 3.8 * fracScale - 2.1, bz * 3.8 * fracScale + 3.4) - 0.5;
      const wy = noise3(bx * 3.8 * fracScale - 2.9, by * 3.8 * fracScale + 1.7, bz * 3.8 * fracScale - 0.8) - 0.5;
      const fx = bx + wx * 0.22;
      const fy = by + wy * 0.22;
      const fz = bz + wx * 0.16;

      const fr1 = 1 - Math.abs(noise3(fx * 6.2 * fracScale + 4.1, fy * 6.2 * fracScale - 1.3, fz * 6.2 * fracScale + 2.7) * 2 - 1);
      const fr2 = 1 - Math.abs(noise3(fx * 13.4 * fracScale - 2.4, fy * 13.4 * fracScale + 3.6, fz * 13.4 * fracScale - 1.9) * 2 - 1);
      const fracLead = clamp(
        (Math.pow(fr1, 9.5) * 0.72 + Math.pow(fr2, 9.0) * 0.28) * (0.58 + 0.85 * fracDens) * (0.48 + 0.72 * stressZone),
        0,
        1,
      );

      // Distinct height scales: smooth frozen sea-ice basins vs rugged glaciated mountains!
      const ridgeH = Math.pow(clamp(rBase * (0.68 + 0.52 * mtnDens), 0, 1.3), 1.1);
      const elevLand = clamp(
        0.34 +
          (eBase - 0.45) * 0.34 * detail * contRelief +
          ridgeH * 0.48 * mtnInt * detail * contRelief,
        0,
        1,
      );
      const seaWave = (basinTex - 0.5) * 0.14 * oRough;
      const elevSea = clamp(0.08 + seaWave + fracLead * 0.06 * oRough, 0, 0.28);
      heightMap[idx] = sdf >= 0 ? elevLand + 0.22 : elevSea;

      // --- 1. FROZEN OCEANS (deep compacted navy ice + dense glacial shelves + pressure ridges) ---
      const thickMix = smoothstep(0.30, 0.78, basinTex * 0.65 + iceThick * 0.35 + absLat * 0.22);
      let orR = lerp(deepIce[0], denseGlacier[0], thickMix * 0.62);
      let orG = lerp(deepIce[1], denseGlacier[1], thickMix * 0.62);
      let orB = lerp(deepIce[2], denseGlacier[2], thickMix * 0.62);

      // Fractured coastal ice shelves hugging Draken Spine's meandering shoreline
      const offshoreDist = Math.max(0, -sdf);
      const shelfW = Math.max(0.015, bWidth * (0.65 + 0.9 * shelfNoise));
      const shelfT = sdf > 0.012 ? 0 : Math.pow(clamp(1 - offshoreDist / shelfW, 0, 1), 1.55);
      const shelfMix = clamp(shelfT * (0.45 + 0.45 * glacCov), 0, 0.85);
      orR = lerp(orR, fracturedIce[0], shelfMix * 0.68);
      orG = lerp(orG, fracturedIce[1], shelfMix * 0.68);
      orB = lerp(orB, fracturedIce[2], shelfMix * 0.68);

      // Delicate non-emissive fissures flanked by fine cyan-silver pressure-ridge lips
      const leadEdge = smoothstep(0.28, 0.62, fracLead) * (1 - smoothstep(0.72, 0.96, fracLead));
      const leadCore = smoothstep(0.68, 0.96, fracLead);
      orR = lerp(orR, fracturedIce[0], leadEdge * 0.36);
      orG = lerp(orG, fracturedIce[1], leadEdge * 0.36);
      orB = lerp(orB, fracturedIce[2], leadEdge * 0.36);
      orR = lerp(orR, darkFissure[0], leadCore * 0.34);
      orG = lerp(orG, darkFissure[1], leadCore * 0.34);
      orB = lerp(orB, darkFissure[2], leadCore * 0.34);

      // Subtle polar sea-ice brightening at extreme latitudes (keeps mid-lat oceans deep navy!)
      const polarSheet = smoothstep(0.74, 0.96, absLat + (iceThick - 0.5) * 0.14) * 0.48 * glacCov;
      orR = lerp(orR, fracturedIce[0], polarSheet);
      orG = lerp(orG, fracturedIce[1], polarSheet);
      orB = lerp(orB, fracturedIce[2], polarSheet);

      t.oceanRgb[o3] = clamp(Math.round(orR), 0, 255);
      t.oceanRgb[o3 + 1] = clamp(Math.round(orG), 0, 255);
      t.oceanRgb[o3 + 2] = clamp(Math.round(orB), 0, 255);

      // --- 2. GLACIAL CONTINENTS (exposed slate rock, dense blue glaciers, snow-covered mountains!) ---
      const valleyMask = smoothstep(0.50, 0.20, elevLand) * smoothstep(0.30, 0.72, iceThick);
      const slopeSteep = smoothstep(0.24, 0.68, ridgeH * mtnInt);
      const rockExpose = clamp(slopeSteep * (0.78 + 0.32 * (1 - snowCov)), 0, 1);

      // Start from dense glacial mountain ice-blue (#B0C9D8) -> valley glacier blue (#427F9E)
      let lr = lerp(mtnIce[0], denseGlacier[0], valleyMask * 0.80 * glacCov);
      let lg = lerp(mtnIce[1], denseGlacier[1], valleyMask * 0.80 * glacCov);
      let lb = lerp(mtnIce[2], denseGlacier[2], valleyMask * 0.80 * glacCov);

      // Expose crisp dark crystalline blue-slate rock along steep mountain ridges & escarpments!
      const rockR = lerp(rock[0], deepRock[0], smoothstep(0.45, 0.85, ridgeH));
      const rockG = lerp(rock[1], deepRock[1], smoothstep(0.45, 0.85, ridgeH));
      const rockB = lerp(rock[2], deepRock[2], smoothstep(0.45, 0.85, ridgeH));
      const rockMix = clamp(rockExpose * 0.94 + smoothstep(0.50, 0.22, iceThick) * 0.44, 0, 0.94);
      lr = lerp(lr, rockR, rockMix);
      lg = lerp(lg, rockG, rockMix);
      lb = lerp(lb, rockB, rockMix);

      // Irregular fresh snow accumulation on broad highlands, high ridges & higher latitudes
      const snowRaw =
        smoothstep(0.76 - snowCov * 0.50, 1.06 - snowCov * 0.38, elevLand * 0.60 + absLat * 0.40 + (eBase - 0.5) * 0.26) *
        (1 - valleyMask * 0.58) *
        (1 - rockExpose * 0.52);
      const snMix = clamp(snowRaw * 0.86, 0, 0.86);
      lr = lerp(lr, snow[0], snMix);
      lg = lerp(lg, snow[1], snMix);
      lb = lerp(lb, snow[2], snMix);

      // Restrained non-emissive glacial crevasses inside continental ice fields
      const crev = fracLead * smoothstep(0.28, 0.72, 1 - rockMix) * 0.36;
      const lMicro = (eBase - 0.5) * 0.14 * contrast;
      lr = (lr * (1 + lMicro)) * (1 - crev * 0.32) + crev * 14;
      lg = (lg * (1 + lMicro)) * (1 - crev * 0.24) + crev * 24;
      lb = (lb * (1 + lMicro)) * (1 - crev * 0.14) + crev * 32;

      t.landRgb[o3] = clamp(Math.round(lr), 0, 255);
      t.landRgb[o3 + 1] = clamp(Math.round(lg), 0, 255);
      t.landRgb[o3 + 2] = clamp(Math.round(lb), 0, 255);
    }
    yield;
  }

  // Compute crisp elevation slopes once per bake (gives cold sunlit crystalline relief!).
  const sxArr = t.slopeX;
  const syArr = t.slopeY;
  for (let py = 0; py < H; py++) {
    const pyN = py > 0 ? py - 1 : 0;
    const pyS = py < H - 1 ? py + 1 : H - 1;
    for (let px = 0; px < W; px++) {
      const pxW = px === 0 ? W - 1 : px - 1;
      const pxE = px === W - 1 ? 0 : px + 1;
      const dx = (heightMap[py * W + pxE] - heightMap[py * W + pxW]) * 10.6;
      const dy = (heightMap[pyN * W + px] - heightMap[pyS * W + px]) * 10.6;
      const idx = py * W + px;
      sxArr[idx] = Math.round(clamp(dx, -1, 1) * 120);
      syArr[idx] = Math.round(clamp(dy, -1, 1) * 120);
    }
    yield;
  }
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
