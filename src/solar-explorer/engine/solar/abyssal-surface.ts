import { clamp } from './orbit-math.js';
import type { PlanetOverviewStyle } from './types.js';

export type Noise3Fn = (x: number, y: number, z: number) => number;
type RGB = readonly [number, number, number];

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;

export interface AbyssalBakeTarget {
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

/**
 * Bakes the L0 512×256 SenKosh deep petrol-teal ocean & matte geological mountain atlas,
 * strictly preserving Nordvik Shard's exact coastal SDF (including the pole-enclosing
 * northern continent now fixed in `buildSphericalCoastSdf`):
 *
 *   - oceanRgb -> deep, pristine, intimidating petrol-teal water (#082B35 deepest ..
 *                 #0B3943 deep open ocean .. #12515B primary material) with very
 *                 restrained coastal shallows (#286C73) and barely perceptible optical
 *                 depth variation (zero black stains, zero tropical turquoise).
 *   - landRgb  -> ancient, matte charcoal basalt & slate geology (#171D20 deep valleys ..
 *                 #242A2C dark rocky lowlands .. #353D40 slopes .. #485255 exposed ridges ..
 *                 #5C6669 high-altitude rock .. #707A7C subtle mineral faces).
 *                 Structured hierarchically: broad calm plains -> long sweeping major
 *                 mountain ranges -> secondary systems & plateaus -> deep separating valleys.
 *                 Restrained normals ensure matte stone — NEVER crumpled metallic foil!
 */
export function* bakeAbyssalAtlas(
  t: AbyssalBakeTarget,
  style: PlanetOverviewStyle,
  noise3: Noise3Fn,
  sampleSdf: (u: number, v: number) => number,
): Generator<void, void> {
  const { atlasW: W, atlasH: H } = t;
  const total = W * H;

  // Deep petrol-teal ocean palette
  const primaryTeal = parseHex(style.oceanColor); // #12515B
  const shallowTeal = parseHex(style.shallowOceanColor ?? '#286C73'); // #286C73
  const deeperTeal: RGB = [13, 64, 74]; // #0D404A
  const abyssalTeal: RGB = [9, 46, 56]; // #092E38

  // Matte dark geological rock palette (zero metallic sheen / zero snow)
  const geoShadow = parseHex(style.lowlandColor ?? '#171D20'); // #171D20
  const lowRock = parseHex(style.landColor); // #242A2C
  const slopeRock = parseHex(style.highlandColor ?? '#353D40'); // #353D40
  const ridgeRock: RGB = [72, 82, 85]; // #485255
  const highRock = parseHex(style.polarIceColor ?? '#5C6669'); // #5C6669
  const mineralFace = parseHex(style.mineralColor ?? '#707A7C'); // #707A7C

  const oBright = clamp(style.oceanBrightness ?? 0.94, 0.6, 1.4);
  const depthContrast = clamp(style.oceanDepthContrast ?? 0.92, 0, 1.5);
  const darkCov = clamp(style.darkOceanCoverage ?? 0.52, 0, 1);
  const depthSoft = clamp(style.oceanDepthSoftness ?? 0.92, 0.2, 1.6);
  const clarity = clamp(style.waterClarity ?? 0.24, 0, 1);
  const subVis = clamp(style.submergedVisibility ?? 0.14, 0, 1);
  const curInt = clamp(style.oceanCurrentIntensity ?? 0.40, 0, 1.5);
  const shelfInt = clamp(style.coastalShelfIntensity ?? 0.34, 0, 1.5);
  const bWidth = clamp(style.boundaryWidth ?? 0.036, 0.012, 0.12);

  const detail = clamp(style.terrainDetail ?? 1.0, 0, 1.5);
  const rangeScale = clamp(style.mountainRangeScale ?? 1.0, 0.5, 1.8);
  const mtnElev = clamp(style.mountainElevation ?? 0.96, 0.2, 1.8);
  const mtnBright = clamp(style.mountainBrightness ?? 0.96, 0.6, 1.4);
  const ridgeSharp = clamp(style.mountainRidgeSharpness ?? 0.82, 0.3, 1.8);
  const valleyDepth = clamp(style.valleyDepth ?? 0.82, 0, 1.6);
  const gShadow = clamp(style.geologicalShadow ?? 0.68, 0, 1.5);
  const plateauCov = clamp(style.plateauCoverage ?? 0.46, 0, 1);
  const cliffInt = clamp(style.coastalCliffIntensity ?? 0.88, 0, 1.6);
  const erosion = clamp(style.erosionIntensity ?? 0.74, 0, 1.5);
  const contRelief = clamp(style.continentalRelief ?? 0.88, 0.2, 1.8);
  const contrast = clamp(style.terrainContrast ?? 0.96, 0.4, 1.8);

  const landMask = new Uint8Array(total);
  const landElev = new Float32Array(total);

  // Smooth-folded ridge shaping eliminates mathematical V-notches and foil-like crinkles.
  const eps = 0.095;
  const softFold = (n: number): number => {
    const d = n * 2 - 1;
    const a = Math.sqrt(d * d + eps * eps) - eps;
    return clamp(1 - a / (1 - eps), 0, 1);
  };

  for (let py = 0; py < H; py++) {
    const lat = HALF_PI - (py + 0.5) * (Math.PI / H);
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
      const mineralMask = t.moistNoise[idx];

      // =========================================================================
      // 1. DEEP PETROL-TEAL OCEAN WITH BROAD DARKER OPEN-OCEAN EXPANSES
      //    Preserves primary #12515B while introducing smooth #0D404A & #092E38 regions
      //    (zero black patches, zero sharp borders, zero underwater silhouettes!)
      // =========================================================================
      const offshoreDist = Math.max(0, -sdf);

      // Very broad, smooth geographical depth basins (never stain-like noise!)
      const b1 = noise3(bx * 1.45 + 2.3, by * 1.45 - 1.1, bz * 1.45 + 3.7);
      const b2 = noise3(bx * 2.75 - 1.8, by * 2.75 + 2.2, bz * 2.75 - 0.9);
      const opticalField = b1 * 0.72 + b2 * 0.28;

      // Selective dark-ocean mask controlled by coverage & transition softness
      const distLift = clamp(1 - Math.exp(-offshoreDist / 0.20), 0, 1);
      const depthCenter = 0.34 + darkCov * 0.36;
      const halfSpan = 0.14 + depthSoft * 0.26;
      const basinMask =
        smoothstep(depthCenter - halfSpan, depthCenter + halfSpan, 1 - opticalField) *
        (0.32 + 0.68 * distLift);
      const deepMix = clamp(basinMask * depthContrast, 0, 1);

      let orR = lerp(primaryTeal[0], deeperTeal[0], clamp(deepMix * 1.05, 0, 1));
      let orG = lerp(primaryTeal[1], deeperTeal[1], clamp(deepMix * 1.05, 0, 1));
      let orB = lerp(primaryTeal[2], deeperTeal[2], clamp(deepMix * 1.05, 0, 1));

      // Core of the broadest deep basins descends smoothly into abyssal #092E38 (never black!)
      const abyssMix = smoothstep(0.46, 0.98, deepMix) * clamp(0.65 + 0.35 * depthContrast, 0, 1);
      orR = lerp(orR, abyssalTeal[0], abyssMix * 0.92);
      orG = lerp(orG, abyssalTeal[1], abyssMix * 0.92);
      orB = lerp(orB, abyssalTeal[2], abyssMix * 0.92);

      // Barely perceptible deep-water bathymetry variation (no conspicuous underwater shapes!)
      if (subVis > 0.01) {
        const subN = softFold(noise3(bx * 3.2 + 3.4, by * 3.2 - 1.9, bz * 3.2 + 0.7));
        const subMix = clamp(
          (subN * 0.6 + bathy * 0.4 - 0.38) * subVis * (0.25 + 0.35 * clarity) * 0.22,
          0,
          0.12,
        );
        orR = lerp(orR, shallowTeal[0] * 0.72, subMix);
        orG = lerp(orG, shallowTeal[1] * 0.78, subMix);
        orB = lerp(orB, shallowTeal[2] * 0.80, subMix);
      }

      // Gentle sweeping open-ocean current drift (very restrained petrol sheen!)
      if (curInt > 0.01) {
        const cwx = noise3(bx * 1.8 + 4.3, by * 2.8 - 1.2, bz * 1.8 + 1.7) - 0.5;
        const curBand = noise3(bx * 2.5 + cwx * 0.75, by * 5.2 + cwx * 0.35, bz * 2.5 - cwx * 0.65);
        const curMix =
          smoothstep(0.56, 0.86, curBand) *
          smoothstep(0.03, 0.14, offshoreDist) *
          0.11 *
          curInt;
        orR = lerp(orR, shallowTeal[0] * 0.90, clamp(curMix, 0, 0.14));
        orG = lerp(orG, shallowTeal[1] * 0.92, clamp(curMix, 0, 0.14));
        orB = lerp(orB, shallowTeal[2] * 0.94, clamp(curMix, 0, 0.14));
      }

      // Restrained, narrow coastal shallows (#286C73) — no bright turquoise outline!
      if (shelfInt > 0.01 && sdf <= 0.01) {
        const localShelfW = Math.max(0.010, bWidth * (0.42 + 0.75 * shelfNoise));
        const shelfT =
          Math.exp(-offshoreDist / localShelfW) *
          smoothstep(localShelfW * 3.0, localShelfW * 0.3, offshoreDist) *
          (0.45 + 0.55 * bathy);
        const shMix = clamp(shelfT * shelfInt * 0.78, 0, 0.48);
        orR = lerp(orR, shallowTeal[0], shMix);
        orG = lerp(orG, shallowTeal[1], shMix);
        orB = lerp(orB, shallowTeal[2], shMix);
      }

      t.oceanRgb[o3] = clamp(Math.round(orR * oBright), 0, 255);
      t.oceanRgb[o3 + 1] = clamp(Math.round(orG * oBright), 0, 255);
      t.oceanRgb[o3 + 2] = clamp(Math.round(orB * oBright), 0, 255);

      // =========================================================================
      // 2. ANCIENT MATTE GEOLOGICAL CONTINENTS (WebXReader-class relief + matte charcoal rock)
      //    Uses SenKosh's own domain-warped tectonic seed with crisp ridges & deep valleys.
      // =========================================================================
      const fS = 1 / rangeScale;
      const wx = noise3(bx * 2.8 * fS + 1.4, by * 2.8 * fS - 2.1, bz * 2.8 * fS + 3.5) - 0.5;
      const wy = noise3(bx * 2.8 * fS - 2.7, by * 2.8 * fS + 1.3, bz * 2.8 * fS - 1.8) - 0.5;
      const wz = noise3(bx * 2.8 * fS + 2.1, by * 2.8 * fS + 3.1, bz * 2.8 * fS - 0.7) - 0.5;
      const pxw = bx + wx * 0.38;
      const pyw = by + wy * 0.38;
      const pzw = bz + wz * 0.38;

      // Broad lowland plains vs sweeping interconnected tectonic mountain belts (preserves calm lowlands!)
      const beltNoise = noise3(pxw * 2.2 * fS - 3.1, pyw * 2.2 * fS + 1.7, pzw * 2.2 * fS + 2.9);
      const mtnBelt = smoothstep(0.24, 0.68, beltNoise);

      // Crisp geological ridgelines (WebXReader-class sharpness with tiny eps=0.025, no math spikes!)
      const foldSharp = (n: number): number => {
        const d = n * 2 - 1;
        const a = Math.sqrt(d * d + 0.025 * 0.025) - 0.025;
        return clamp(1 - a / 0.975, 0, 1);
      };
      const rExp = 1.65 + ridgeSharp * 0.95;
      const rMajor = Math.pow(
        foldSharp(noise3(pxw * 4.2 * fS + 4.1, pyw * 4.2 * fS - 1.6, pzw * 4.2 * fS + 2.3)),
        rExp,
      );
      const rSecond = Math.pow(
        foldSharp(noise3(pxw * 9.6 * fS - 2.8, pyw * 9.6 * fS + 3.2, pzw * 9.6 * fS - 1.5)),
        rExp * 0.88,
      );
      const rMinor = Math.pow(
        foldSharp(noise3(bx * 21.0 + 1.9, by * 21.0 - 4.2, bz * 21.0 + 0.8)),
        1.5,
      );
      const ridgeChain = rMajor * 0.54 + rSecond * 0.30 + rMinor * 0.16;

      // Elevated rocky plateaus with natural stepped escarpments
      const platSrc = noise3(pxw * 3.4 * fS + 6.2, pyw * 3.4 * fS - 3.4, pzw * 3.4 * fS + 1.1);
      const platMask = smoothstep(0.64 - plateauCov * 0.36, 0.80 - plateauCov * 0.36, platSrc);
      const plateauStep = platMask * (0.20 + 0.08 * smoothstep(0.25, 0.75, eBase));

      // Steep coastal rock escarpment profile
      const inlandDist = Math.max(0, sdf);
      const coastRamp = 1 - Math.exp(-inlandDist / Math.max(0.015, 0.062 - cliffInt * 0.024));
      const cliffRise = lerp(
        0.56 + 0.44 * coastRamp,
        0.46 + 0.54 * smoothstep(0, 0.032, inlandDist),
        clamp(cliffInt * 0.65, 0, 1),
      );

      // Deep separating valleys & secondary slope erosion ravines
      const valN = foldSharp(noise3(pxw * 5.8 * fS - 1.5, pyw * 5.8 * fS + 4.3, pzw * 5.8 * fS - 2.6));
      const valleyCut = Math.pow(1 - valN, 2.0) * valleyDepth * (0.16 + 0.30 * mtnBelt);
      const gulN = foldSharp(noise3(bx * 14.5 + 3.1, by * 14.5 - 2.4, bz * 14.5 + 5.2));
      const gullyCut = Math.pow(1 - gulN, 2.1) * erosion * 0.085 * mtnBelt;

      const elevRaw =
        0.14 +
        (eBase - 0.45) * 0.24 * detail +
        plateauStep * 0.78 * mtnElev +
        ridgeChain * (0.18 + 0.90 * mtnBelt) * mtnElev * contRelief * detail -
        valleyCut -
        gullyCut;
      const elev = clamp(elevRaw * cliffRise, 0, 1);

      landMask[idx] = sdf >= -0.006 ? 1 : 0;
      landElev[idx] = elev;

      // Matte charcoal & weathered slate color ramp (diffuse only — NO metallic glare!)
      const slopeT = smoothstep(0.16, 0.44, elev);
      const ridgeT = smoothstep(0.38, 0.66, elev + ridgeChain * 0.20);
      const highT = smoothstep(0.60, 0.88, elev + rMajor * 0.16);

      let lr = lerp(lowRock[0], slopeRock[0], slopeT);
      let lg = lerp(lowRock[1], slopeRock[1], slopeT);
      let lb = lerp(lowRock[2], slopeRock[2], slopeT);

      lr = lerp(lr, ridgeRock[0], ridgeT * 0.88);
      lg = lerp(lg, ridgeRock[1], ridgeT * 0.88);
      lb = lerp(lb, ridgeRock[2], ridgeT * 0.88);

      lr = lerp(lr, highRock[0], highT * 0.84);
      lg = lerp(lg, highRock[1], highT * 0.84);
      lb = lerp(lb, highRock[2], highT * 0.84);

      // Restrained matte mineral exposure strictly on highest peaks (#707A7C max!)
      const minMix = clamp(
        smoothstep(0.68, 0.95, elev + rMajor * 0.22) * (0.16 + 0.34 * mineralMask) * mtnBelt,
        0,
        0.34,
      );
      lr = lerp(lr, mineralFace[0], minMix);
      lg = lerp(lg, mineralFace[1], minMix);
      lb = lerp(lb, mineralFace[2], minMix);

      // Grounded valley shadows & erosion chute AO (#171D20 matte charcoal!)
      const aoT =
        (smoothstep(0.26, 0.05, elev) * 0.46 +
          clamp(valleyCut * 1.6 + gullyCut * 1.4, 0, 0.62) * 0.58) *
        gShadow;
      const aoDark = clamp(aoT, 0, 0.54);
      lr = lerp(lr, geoShadow[0], aoDark);
      lg = lerp(lg, geoShadow[1], aoDark);
      lb = lerp(lb, geoShadow[2], aoDark);

      const lMicro = (eBase - 0.5) * 0.14 * contrast;
      t.landRgb[o3] = clamp(Math.round(lr * (1 + lMicro) * mtnBright), 0, 255);
      t.landRgb[o3 + 1] = clamp(Math.round(lg * (1 + lMicro) * mtnBright), 0, 255);
      t.landRgb[o3 + 2] = clamp(Math.round(lb * (1 + lMicro) * mtnBright), 0, 255);
    }
    yield;
  }

  // Compute crisp WebXReader-class elevation-derived normals strictly on land!
  const sxArr = t.slopeX;
  const syArr = t.slopeY;
  const slopeGain = 13.8 * contRelief * (0.65 + 0.35 * mtnElev);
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

      const hW = landMask[iW] ? landElev[iW] : cH * 0.92;
      const hE = landMask[iE] ? landElev[iE] : cH * 0.92;
      const hN = landMask[iN] ? landElev[iN] : cH * 0.92;
      const hS = landMask[iS] ? landElev[iS] : cH * 0.92;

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
