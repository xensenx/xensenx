import { clamp } from './orbit-math.js';
import type { PlanetOverviewStyle } from './types.js';

export type Noise3Fn = (x: number, y: number, z: number) => number;
type RGB = readonly [number, number, number];

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;

export interface AlienBakeTarget {
  readonly atlasW: number;
  readonly atlasH: number;
  readonly elevBase: Float32Array;
  readonly ridgeBase: Float32Array;
  readonly moistNoise: Float32Array;
  readonly tempNoise: Float32Array;
  readonly bathyNoise: Float32Array;
  readonly shelfNoise: Float32Array;
  readonly coastSdf: Float32Array;
  readonly oceanRgb: Uint8Array;
  readonly landRgb: Uint8Array;
  readonly slopeX: Int8Array;
  readonly slopeY: Int8Array;
}

interface OceanGyre {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  readonly swirl: number;
}

// Deterministic large-scale oceanic gyres pulling crimson blooms into sweeping current plumes.
const OCEAN_GYRES: readonly OceanGyre[] = [
  { x: 0.34, y: -0.26, z: 0.90, radius: 0.62, swirl: 2.35 },
  { x: -0.58, y: 0.24, z: 0.78, radius: 0.56, swirl: -2.15 },
  { x: 0.52, y: 0.28, z: -0.81, radius: 0.58, swirl: 1.95 },
  { x: -0.24, y: -0.34, z: -0.91, radius: 0.52, swirl: -2.05 },
];

/**
 * Bakes the L0 512×256 VectorQuo alien terrestrial atlas strictly preserving Sirene Scatter's
 * exact coastal SDF:
 *
 *   - oceanRgb -> clean, deep blue-green oceans (#12353F deep .. #235560 open .. #477E7A
 *                 coastal shallows) interrupted by vast, flowing crimson marine blooms /
 *                 red tides (#873D49 diffuse .. #A72D40 dense .. #571F2C concentrated).
 *                 Blooms are strictly confined to water, advected by spherical gyres and
 *                 multi-stage flow warping, with ~65–72% unaffected blue-green ocean.
 *   - landRgb  -> natural, non-heatmap continents: rich dark-green forests (#274A31) and
 *                 lowlands (#3A613B), gray-brown mountain ranges (#55514D / #685D54), and
 *                 restrained reddish mineral pockets (#7D413B). Zero yellow/rainbow ramp.
 */
export function* bakeAlienAtlas(
  t: AlienBakeTarget,
  style: PlanetOverviewStyle,
  noise3: Noise3Fn,
  sampleSdf: (u: number, v: number) => number,
): Generator<void, void> {
  const { atlasW: W, atlasH: H } = t;
  const total = W * H;

  // Deep blue-green ocean palette
  const deepOcean = parseHex(style.oceanColor); // #12353F
  const openWater = parseHex(style.plainsColor ?? '#235560'); // #235560
  const shallowWater = parseHex(style.shallowOceanColor ?? '#477E7A'); // #477E7A
  const abyssOcean: RGB = [
    Math.round(deepOcean[0] * 0.78),
    Math.round(deepOcean[1] * 0.80),
    Math.round(deepOcean[2] * 0.84),
  ];

  // Biological crimson marine bloom (red tide) palette — strictly non-emissive!
  const bloomDiffuse: RGB = [135, 61, 73]; // #873D49
  const bloomDense: RGB = [167, 45, 64]; // #A72D40
  const bloomCore: RGB = [87, 31, 44]; // #571F2C

  // Natural non-heatmap continental palette (zero yellow!)
  const denseGreen = parseHex(style.lowlandColor ?? '#274A31'); // #274A31
  const lowlandGreen = parseHex(style.landColor); // #3A613B
  const mineralRed = parseHex(style.mineralColor ?? '#7D413B'); // #7D413B
  const grayRock = parseHex(style.highlandColor ?? '#55514D'); // #55514D
  const brownRock: RGB = [104, 93, 84]; // #685D54
  const darkRock: RGB = [66, 62, 59]; // #423E3B

  const vegCov = clamp(style.vegetationCoverage ?? 0.66, 0, 1);
  const minCov = clamp(style.alienMineralCoverage ?? 0.34, 0, 1);
  const mtnDens = clamp(style.mountainDensity ?? 0.96, 0, 1.5);
  const mtnInt = clamp(style.mountainIntensity ?? 1.10, 0, 1.5);
  const contrast = clamp(style.terrainContrast ?? 1.14, 0.4, 1.8);
  const shelfW = clamp(style.coastalShelfWidth ?? 0.92, 0.2, 2.2);
  const shelfInt = clamp(style.coastalShelfIntensity ?? 0.62, 0, 1.5);
  const oceanVar = clamp(style.oceanDepthVariation ?? 0.82, 0, 1.5);
  const detail = clamp(style.terrainDetail ?? 1.0, 0, 1.5);

  const landMask = new Uint8Array(total);
  const landElev = new Float32Array(total);

  // Distinct deterministic offsets for VectorQuo (Sirene Scatter)
  const ox = -14.3;
  const oy = 8.9;
  const oz = -6.2;

  const foldSharp = (n: number): number => {
    const d = n * 2 - 1;
    const a = Math.sqrt(d * d + 0.025 * 0.025) - 0.025;
    return clamp(1 - a / 0.975, 0, 1);
  };

  for (let py = 0; py < H; py++) {
    const lat = HALF_PI - (py + 0.5) * (Math.PI / H);
    const absLat = Math.abs(lat);
    const latNorm = absLat / HALF_PI;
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
      const sdf = sampleSdf(u, v); // <0 ocean, >0 land

      const eBase = t.elevBase[idx];
      const bathy = t.bathyNoise[idx];
      const shelfNoise = t.shelfNoise[idx];

      // =========================================================================
      // 1. DEEP BLUE-GREEN OCEAN + FLOWING CRIMSON MARINE BLOOMS (strictly water!)
      // =========================================================================
      const offshoreDist = Math.max(0, -sdf);
      const bBroad = noise3(bx * 1.9 + ox, by * 1.9 + oy, bz * 1.9 + oz);
      const bMid = noise3(bx * 4.0 - oy, by * 4.0 + oz, bz * 4.0 + ox);
      const smoothBathy = bBroad * 0.68 + bMid * 0.32;

      const distDepth = clamp(1 - Math.exp(-offshoreDist / 0.22), 0, 1);
      const openT = clamp((smoothBathy - 0.30) * 1.38 * oceanVar * (1 - distDepth * 0.32), 0, 1);
      const deepT = clamp(((0.48 - smoothBathy) * 1.2 + distDepth * 0.48) * oceanVar, 0, 1);

      let orR = lerp(deepOcean[0], openWater[0], openT * 0.85);
      let orG = lerp(deepOcean[1], openWater[1], openT * 0.85);
      let orB = lerp(deepOcean[2], openWater[2], openT * 0.85);

      orR = lerp(orR, abyssOcean[0], deepT * 0.46);
      orG = lerp(orG, abyssOcean[1], deepT * 0.46);
      orB = lerp(orB, abyssOcean[2], deepT * 0.46);

      // Compact natural coastal shallows (#477E7A)
      const maxShelf = Math.max(0.014, (0.042 + shelfNoise * 0.062) * shelfW);
      const shelfT =
        sdf > 0.012
          ? 0
          : Math.exp(-offshoreDist / maxShelf) *
            smoothstep(maxShelf * 3.0, maxShelf * 0.35, offshoreDist) *
            (0.55 + 0.45 * bathy);
      const shMix = clamp(shelfT * shelfInt * 0.72, 0, 0.68);
      orR = lerp(orR, shallowWater[0], shMix);
      orG = lerp(orG, shallowWater[1], shMix);
      orB = lerp(orB, shallowWater[2], shMix);

      // --- Crimson marine bloom advection (spherical gyres + directional flow warp!) ---
      if (sdf <= 0.016) {
        let fx = bx;
        let fy = by;
        let fz = bz;
        let gyreBoost = 0;
        for (let g = 0; g < OCEAN_GYRES.length; g++) {
          const gy = OCEAN_GYRES[g];
          const dx = fx - gy.x;
          const dy = fy - gy.y;
          const dz = fz - gy.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          const r2 = gy.radius * gy.radius;
          if (d2 < r2) {
            const tr = 1 - Math.sqrt(d2) / gy.radius;
            const fade = tr * tr * (3 - 2 * tr);
            const ang = gy.swirl * fade;
            const ca = Math.cos(ang);
            const sa = Math.sin(ang);
            const kDotV = gy.x * fx + gy.y * fy + gy.z * fz;
            const cxvX = gy.y * fz - gy.z * fy;
            const cxvY = gy.z * fx - gy.x * fz;
            const cxvZ = gy.x * fy - gy.y * fx;
            fx = fx * ca + cxvX * sa + gy.x * kDotV * (1 - ca);
            fy = fy * ca + cxvY * sa + gy.y * kDotV * (1 - ca);
            fz = fz * ca + cxvZ * sa + gy.z * kDotV * (1 - ca);
            gyreBoost += fade * 0.14;
          }
        }

        // Two-stage anisotropic current warp creating sweeping, wispy red-tide plumes!
        const w1x = noise3(fx * 2.4 + 3.1, fy * 4.2 - 1.7, fz * 2.4 + 5.2) - 0.5;
        const w1z = noise3(fx * 2.4 - 4.3, fy * 4.2 + 2.9, fz * 2.4 - 1.8) - 0.5;
        const ax = fx + w1x * 0.42;
        const ay = fy + (w1x - w1z) * 0.18;
        const az = fz + w1z * 0.42;

        const w2 = noise3(ax * 5.2 - 2.1, ay * 7.8 + 4.4, az * 5.2 + 1.3) - 0.5;
        const pxB = ax * 3.1 + w2 * 0.48 + 7.4;
        const pyB = ay * 5.4 - w2 * 0.24 - 3.6;
        const pzB = az * 3.1 - w2 * 0.44 + 2.9;

        // Broad patchiness envelope so ~65–72% of oceans stay pristine blue-green!
        const env = noise3(bx * 1.9 + 9.2, by * 2.4 - 4.1, bz * 1.9 + 6.7);
        const coastAccum = Math.exp(-offshoreDist / 0.14) * 0.18;
        const plumeMacro = noise3(pxB, pyB, pzB);
        const plumeStreak = Math.pow(noise3(pxB * 2.1 + 1.9, pyB * 3.2 - 2.5, pzB * 2.1 + 0.8), 1.15);
        const filament = foldSharp(noise3(pxB * 3.9 - 3.2, pyB * 5.4 + 1.7, pzB * 3.9 - 4.6));

        const rawBloom =
          (plumeMacro * 0.50 + plumeStreak * 0.34 + filament * 0.16) +
          gyreBoost +
          coastAccum +
          (env - 0.5) * 0.34;

        // Three-tier biological density ramp (diffuse #873D49 -> dense #A72D40 -> core #571F2C)
        const diffT = smoothstep(0.60, 0.78, rawBloom);
        if (diffT > 0.005) {
          const denseT = smoothstep(0.71, 0.88, rawBloom);
          const coreT = smoothstep(0.83, 0.98, rawBloom);
          let br = lerp(bloomDiffuse[0], bloomDense[0], denseT);
          let bg = lerp(bloomDiffuse[1], bloomDense[1], denseT);
          let bb = lerp(bloomDiffuse[2], bloomDense[2], denseT);
          br = lerp(br, bloomCore[0], coreT * 0.85);
          bg = lerp(bg, bloomCore[1], coreT * 0.85);
          bb = lerp(bb, bloomCore[2], coreT * 0.85);

          // Feathered biological integration (never painted solid or glowing!)
          const mixA = clamp(diffT * (0.68 + 0.24 * denseT), 0, 0.90);
          orR = lerp(orR, br, mixA);
          orG = lerp(orG, bg, mixA);
          orB = lerp(orB, bb, mixA);
        }
      }

      t.oceanRgb[o3] = clamp(Math.round(orR), 0, 255);
      t.oceanRgb[o3 + 1] = clamp(Math.round(orG), 0, 255);
      t.oceanRgb[o3 + 2] = clamp(Math.round(orB), 0, 255);

      // =========================================================================
      // 2. CONTINENTAL ELEVATION, COHERENT MOUNTAINS & NATURAL BIOMES (NO HEATMAP!)
      // =========================================================================
      const wx = noise3(bx * 2.9 + ox, by * 2.9 + oy, bz * 2.9 + oz) - 0.5;
      const wy = noise3(bx * 2.9 - oy, by * 2.9 + oz, bz * 2.9 - ox) - 0.5;
      const wz = noise3(bx * 2.9 + oz, by * 2.9 - ox, bz * 2.9 + oy) - 0.5;
      const pxw = bx + wx * 0.40;
      const pyw = by + wy * 0.40;
      const pzw = bz + wz * 0.40;

      const inlandDist = Math.max(0, sdf);
      const inlandRise = clamp(inlandDist / 0.16, 0, 1);

      const beltN = noise3(pxw * 2.3 + oz, pyw * 2.3 + ox, pzw * 2.3 + oy);
      const mtnBelt = smoothstep(0.24, 0.68, beltN);

      const r1 = Math.pow(foldSharp(noise3(pxw * 4.5 + ox, pyw * 4.5 - oz, pzw * 4.5 + oy)), 2.25);
      const r2 = Math.pow(foldSharp(noise3(pxw * 10.2 - oy, pyw * 10.2 + ox, pzw * 10.2 - oz)), 1.95);
      const r3 = Math.pow(foldSharp(noise3(bx * 22.0 + oz, by * 22.0 + oy, bz * 22.0 - ox)), 1.55);
      const ridgeStrength = (r1 * 0.54 + r2 * 0.30 + r3 * 0.16) * (0.68 + 0.48 * mtnDens);

      const platN = noise3(pxw * 3.1 - ox, pyw * 3.1 + oz, pzw * 3.1 - oy);
      const plateau = smoothstep(0.56, 0.74, platN) * 0.15;

      const elev = clamp(
        0.13 +
          inlandRise * 0.18 +
          plateau +
          (eBase - 0.45) * 0.28 * detail +
          ridgeStrength * (0.20 + 0.74 * mtnBelt) * mtnInt * detail,
        0,
        1,
      );
      landMask[idx] = sdf >= -0.008 ? 1 : 0;
      landElev[idx] = elev;

      // Biome suitability (separated cleanly from directional elevation shading!)
      const coastMoist = Math.exp(-inlandDist / 0.28);
      const beltMoist = 0.54 + 0.46 * Math.cos((latNorm - 0.26) * 4.2);
      const moisture = clamp(
        (coastMoist * 0.48 + beltMoist * 0.22 + t.moistNoise[idx] * 0.48) * (0.50 + 0.75 * vegCov),
        0,
        1,
      );

      // 1. Dominant rich dark-green vegetation & fertile green lowlands (ZERO yellow!)
      const forestT = smoothstep(0.36, 0.74, moisture);
      let lr = lerp(lowlandGreen[0], denseGreen[0], forestT);
      let lg = lerp(lowlandGreen[1], denseGreen[1], forestT);
      let lb = lerp(lowlandGreen[2], denseGreen[2], forestT);

      // 2. Natural gray & earthy brown mountain ranges (strictly on high slopes & ridges!)
      const rockT = clamp(
        Math.max(smoothstep(0.46, 0.72, elev), smoothstep(0.32, 0.74, ridgeStrength * mtnInt)),
        0,
        0.95,
      );
      const brownMix = smoothstep(0.32, 0.72, t.tempNoise[idx] + 0.5);
      let rkr = lerp(grayRock[0], brownRock[0], brownMix * 0.62);
      let rkg = lerp(grayRock[1], brownRock[1], brownMix * 0.62);
      let rkb = lerp(grayRock[2], brownRock[2], brownMix * 0.62);
      const peakDark = smoothstep(0.66, 0.94, elev);
      rkr = lerp(rkr, darkRock[0], peakDark * 0.38);
      rkg = lerp(rkg, darkRock[1], peakDark * 0.38);
      rkb = lerp(rkb, darkRock[2], peakDark * 0.38);
      lr = lerp(lr, rkr, rockT);
      lg = lerp(lg, rkg, rockT);
      lb = lerp(lb, rkb, rockT);

      // 3. Restrained reddish mineral deposits in coherent interior pockets (NOT global rainbow!)
      const minField =
        noise3(pxw * 2.6 + 6.4, pyw * 2.6 - 4.1, pzw * 2.6 + 9.1) * 0.74 +
        noise3(bx * 6.0 - 2.3, by * 6.0 + 3.8, bz * 6.0 - 5.2) * 0.26;
      const minPocket =
        smoothstep(0.64 - minCov * 0.28, 0.78 - minCov * 0.24, minField) *
        smoothstep(0.02, 0.14, inlandDist) *
        (0.55 + 0.45 * rockT);
      if (minPocket > 0.01) {
        const mm = clamp(minPocket * 0.72, 0, 0.68);
        lr = lerp(lr, mineralRed[0], mm);
        lg = lerp(lg, mineralRed[1], mm);
        lb = lerp(lb, mineralRed[2], mm);
      }

      const micro = (eBase - 0.5) * 0.14 * contrast;
      t.landRgb[o3] = clamp(Math.round(lr * (1 + micro)), 0, 255);
      t.landRgb[o3 + 1] = clamp(Math.round(lg * (1 + micro)), 0, 255);
      t.landRgb[o3 + 2] = clamp(Math.round(lb * (1 + micro)), 0, 255);
    }
    yield;
  }

  // Elevation-derived surface normals strictly on land (oceans stay silky smooth!).
  const sxArr = t.slopeX;
  const syArr = t.slopeY;
  const slopeGain = 13.0 * (0.72 + 0.28 * mtnInt);
  for (let py = 0; py < H; py++) {
    const pyN = py > 0 ? py - 1 : 0;
    const pyS = py < H - 1 ? py + 1 : H - 1;
    for (let px = 0; px < W; px++) {
      const idx = py * W + px;
      if (!landMask[idx]) {
        sxArr[idx] = 0;
        syArr[idx] = 0;
        continue;
      }
      const cH = landElev[idx];
      const pxW = px === 0 ? W - 1 : px - 1;
      const pxE = px === W - 1 ? 0 : px + 1;
      const iW = py * W + pxW;
      const iE = py * W + pxE;
      const iN = pyN * W + px;
      const iS = pyS * W + px;

      const hW = landMask[iW] ? landElev[iW] : cH * 0.90;
      const hE = landMask[iE] ? landElev[iE] : cH * 0.90;
      const hN = landMask[iN] ? landElev[iN] : cH * 0.90;
      const hS = landMask[iS] ? landElev[iS] : cH * 0.90;

      sxArr[idx] = Math.round(clamp((hE - hW) * slopeGain, -1, 1) * 120);
      syArr[idx] = Math.round(clamp((hN - hS) * slopeGain, -1, 1) * 120);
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
