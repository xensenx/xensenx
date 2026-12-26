import { clamp, createSeededRng } from './orbit-math.js';
import type { PlanetOverviewStyle } from './types.js';

export interface CraterDef {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly r: number; // angular radius (radians on S², ≈ chord)
  readonly rOuter: number; // r * 1.48 outer ejecta/rim fade
  readonly rOuterSq: number;
  readonly depth: number;
  readonly rim: number;
  readonly wear: number; // 0 fresh crisp .. 1 ancient weathered
  readonly centralPeak: number;
  readonly hasLavaVent: boolean;
  readonly tier: 0 | 1; // 0 = macro/regional (baked in L0 + sharpened), 1 = fine close-up (L1/L2)
}

export type Noise3Fn = (x: number, y: number, z: number) => number;
type RGB = readonly [number, number, number];

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;

/**
 * Generates a deterministic spherical catalog of impact craters (zero decals,
 * zero polar distortion, zero overlap artifacts) across three natural size tiers:
 *   - 12 large ancient basins (tier 0)
 *   - 44 medium regional craters (tier 0)
 *   - 124 smaller fresh/weathered close-up craters (tier 1)
 */
export function buildCraterCatalog(seed: number): CraterDef[] {
  const rng = createSeededRng(seed ^ 0x51a7c3d);
  const craters: CraterDef[] = [];

  const pushRandom = (
    count: number,
    rMin: number,
    rMax: number,
    wearMin: number,
    wearMax: number,
    lavaChance: number,
    tier: 0 | 1,
  ) => {
    for (let i = 0; i < count; i++) {
      // Uniform distribution on S²
      const u = rng() * 2 - 1;
      const theta = rng() * TWO_PI;
      const sq = Math.sqrt(Math.max(0, 1 - u * u));
      const x = sq * Math.cos(theta);
      const y = u;
      const z = sq * Math.sin(theta);

      // Power-law bias toward smaller craters
      const r = rMin + Math.pow(rng(), 1.65) * (rMax - rMin);
      const rOuter = r * 1.48;
      const wear = wearMin + rng() * (wearMax - wearMin);
      const depth = (0.34 + (1 - wear) * 0.28) * clamp(r / 0.08, 0.45, 1.25);
      const rim = (0.22 + (1 - wear) * 0.22) * clamp(r / 0.08, 0.5, 1.25);
      const centralPeak = r > 0.055 && rng() < 0.55 ? 0.14 + rng() * 0.12 : 0;
      const hasLavaVent = r > 0.045 && rng() < lavaChance;

      craters.push({
        x, y, z, r, rOuter,
        rOuterSq: rOuter * rOuter,
        depth, rim, wear, centralPeak, hasLavaVent, tier,
      });
    }
  };

  pushRandom(12, 0.095, 0.175, 0.45, 0.85, 0.25, 0);
  pushRandom(44, 0.042, 0.092, 0.15, 0.65, 0.14, 0);
  pushRandom(124, 0.013, 0.039, 0.05, 0.55, 0.0, 1);

  return craters;
}

/**
 * Evaluates combined height delta, rim freshness ejecta weight, and localized
 * caldera lava vent mask from a subset of spherical craters at point (bx, by, bz).
 */
export function evalCraters(
  bx: number,
  by: number,
  bz: number,
  craters: readonly CraterDef[],
  density: number,
  sizeScale: number,
  tierFilter: 0 | 1 | -1,
  out: { h: number; rim: number; lava: number },
): void {
  out.h = 0;
  out.rim = 0;
  out.lava = 0;
  if (density < 0.02) return;

  const activeMax = Math.ceil(craters.length * clamp(density, 0, 1.5));
  const invScale = 1 / clamp(sizeScale, 0.5, 1.8);
  const invScaleSq = invScale * invScale;

  for (let i = 0; i < craters.length; i++) {
    const c = craters[i];
    if (tierFilter !== -1 && c.tier !== tierFilter) continue;
    // Scale density cleanly while keeping large basins present first.
    if (i >= activeMax) continue;

    const dx = bx - c.x;
    const dy = by - c.y;
    const dz = bz - c.z;
    const d2 = (dx * dx + dy * dy + dz * dz) * invScaleSq;
    if (d2 >= c.rOuterSq) continue;

    const d = Math.sqrt(d2);
    const t = d / c.r; // 0 center .. 1 rim crest .. 1.48 outer fade

    if (t < 1.0) {
      // Sunken parabolic bowl transitioning sharply into raised rim lip.
      const bowl = -(1 - t * t) * c.depth;
      const rimPeak = Math.exp(-Math.pow((t - 0.96) / 0.14, 2)) * c.rim;
      const peak = c.centralPeak > 0 && t < 0.34 ? Math.cos((t / 0.34) * HALF_PI) * c.centralPeak : 0;
      out.h += bowl + rimPeak + peak;
      out.rim += rimPeak * (1 - c.wear * 0.55);

      if (c.hasLavaVent && t < 0.34) {
        const lt = 1 - t / 0.34;
        out.lava = Math.max(out.lava, lt * lt * 0.95);
      }
    } else {
      // Smooth outer ejecta slope fading cleanly into surrounding basalt.
      const et = clamp((t - 1.0) / 0.48, 0, 1);
      const ejecta = (1 - et) * (1 - et) * c.rim * 0.72;
      out.h += ejecta;
      out.rim += ejecta * 0.65 * (1 - c.wear * 0.5);
    }
  }
}

export interface VolcanicBakeTarget {
  readonly atlasW: number;
  readonly atlasH: number;
  readonly elevBase: Float32Array;
  readonly ridgeBase: Float32Array;
  readonly moistNoise: Float32Array; // reused as mineral-belt mask
  readonly tempNoise: Float32Array; // reused as regional activity mask
  readonly bathyNoise: Float32Array; // reused as basin lava/ash noise
  readonly shelfNoise: Float32Array; // reused as fracture network noise
  readonly coastSdf: Float32Array;
  readonly oceanRgb: Uint8Array;
  readonly landRgb: Uint8Array;
  readonly emissiveRgb: Uint8Array;
  readonly slopeX: Int8Array;
  readonly slopeY: Int8Array;
}

/**
 * Bakes the L0 512×256 volcanic geological atlas using Maris Fracture's exact
 * coastal SDF:
 *   - oceanRgb  -> dark ancient solidified basalt lava basins (#201C20 / #302D30)
 *                  with fractured mineral escarpment rims & rare hairline lava seams
 *   - landRgb   -> rugged volcanic highlands (#51413B), shield domes, oxidized copper/rust
 *                  deposits (#9C6244), sparse sulfur vents (#B39A58), & impact craters
 *   - emissiveRgb -> localized molten fissures, vents & rare caldera lakes (#E87328 -> #FFC85E)
 */
export function* bakeVolcanicAtlas(
  t: VolcanicBakeTarget,
  style: PlanetOverviewStyle,
  craters: readonly CraterDef[],
  noise3: Noise3Fn,
  sampleSdf: (u: number, v: number) => number,
): Generator<void, void> {
  const { atlasW: W, atlasH: H } = t;
  const total = W * H;

  const basinDark = parseHex(style.oceanColor); // #19181D deep obsidian basins
  const basinPlains = parseHex(style.shallowOceanColor ?? '#29252A'); // solidified volcanic plains
  const contBasalt = parseHex(style.landColor); // #48403D continental basalt
  const highland = parseHex(style.highlandColor ?? '#665249'); // rocky highlands
  const mineral = parseHex(style.mineralColor ?? '#9C6244'); // copper/rust
  const sulfur = parseHex(style.sulfurColor ?? '#B39A58'); // sulfur
  const lavaBase = parseHex(style.lavaColor ?? '#E87328'); // active orange lava

  const lavaCool: RGB = [Math.round(lavaBase[0] * 0.62), Math.round(lavaBase[1] * 0.28), Math.round(lavaBase[2] * 0.14)];
  const lavaHot: RGB = [255, Math.min(255, Math.round(lavaBase[1] * 1.56 + 44)), Math.min(255, Math.round(lavaBase[2] * 2.3 + 48))];

  const detail = clamp(style.terrainDetail ?? 1.0, 0, 1.5);
  const mtnDens = clamp(style.mountainDensity ?? 0.92, 0, 1.5);
  const mtnInt = clamp(style.mountainIntensity ?? 1.12, 0, 1.5);
  const contRelief = clamp(style.continentalRelief ?? 1.12, 0.2, 1.8);
  const contrast = clamp(style.terrainContrast ?? 1.2, 0.4, 1.8);
  const minCov = clamp(style.mineralCoverage ?? 0.56, 0, 1);
  const bRough = clamp(style.basinRoughness ?? 0.22, 0, 1);
  const bMin = clamp(style.basinMineral ?? 0.22, 0, 1);
  const bWidth = clamp(style.boundaryWidth ?? 0.032, 0.008, 0.12);
  const craterDens = clamp(style.craterDensity ?? 0.95, 0, 1.5);
  const craterSz = clamp(style.craterSize ?? 1.0, 0.5, 1.8);
  const fracInt = clamp(style.fractureIntensity ?? 0.95, 0, 1.5);
  const actInt = clamp(style.volcanicActivity ?? 0.78, 0, 1.5);
  const lavaCov = clamp(style.lavaCoverage ?? 0.30, 0, 1);
  const lavaEm = clamp(style.lavaEmissive ?? 0.92, 0, 1.5);

  const heightMap = new Float32Array(total);
  const crOut = { h: 0, rim: 0, lava: 0 };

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
      const sdf = sampleSdf(u, v); // <0 obsidian basin, >0 volcanic continent

      const eBase = t.elevBase[idx]; // 0..1 broad elevation
      const rBase = t.ridgeBase[idx]; // 0..1 ridge chains
      const mineralBelt = t.moistNoise[idx]; // 0..1 oxidized region mask
      const actZone = clamp(t.tempNoise[idx] + 0.5, 0, 1); // 0..1 tectonic activity belt
      const basinTex = t.bathyNoise[idx];
      const fracBase = t.shelfNoise[idx]; // raw noise for tectonic cracks

      // Sharp narrow canyon fractures using inverse ridged noise (deep dark geological rifts!)
      const f1 = 1 - Math.abs(noise3(bx * 5.2 + 2.4, by * 5.2 - 1.9, bz * 5.2 + 3.1) * 2 - 1);
      const f2 = 1 - Math.abs(noise3(bx * 11.4 - 3.6, by * 11.4 + 2.8, bz * 11.4 - 1.5) * 2 - 1);
      const crackRaw = Math.pow(f1, 4.8) * 0.72 + Math.pow(f2, 5.4) * 0.28;
      const fractureMask = clamp(crackRaw * (0.45 + 1.05 * fracInt) * (0.4 + 0.9 * actZone), 0, 1);

      // Regional contrast: smooth ancient plains vs rugged fractured volcanic belts
      const rugged = smoothstep(0.28, 0.72, actZone);
      const ridgeH = Math.pow(clamp(rBase * (0.65 + 0.5 * mtnDens), 0, 1.3), 1.08) * (0.42 + 0.72 * rugged);

      // Evaluate macro & medium spherical impact craters (full on continents; faint buried ghosts on basins!)
      evalCraters(bx, by, bz, craters, craterDens, craterSz, 0, crOut);

      // Distinct height scales: smooth flat obsidian basin floor vs high rugged volcanic landmass
      const elevLand = clamp(
        0.34 +
          (eBase - 0.45) * 0.34 * detail * contRelief +
          ridgeH * 0.46 * mtnInt * detail * contRelief -
          fractureMask * 0.24 * contRelief +
          crOut.h * 0.48 * contRelief,
        0,
        1,
      );
      const flowWave = (basinTex - 0.5) * 0.14 * bRough;
      const elevBasin = clamp(0.08 + flowWave + crOut.h * 0.08 * bRough, 0, 0.3);
      heightMap[idx] = sdf >= 0 ? elevLand + 0.22 : elevBasin;

      // --- 1. SMOOTH DARK OBSIDIAN VOLCANIC BASINS (oceanRgb) ---
      const bMix = smoothstep(0.28, 0.76, basinTex);
      let br = lerp(basinDark[0], basinPlains[0], bMix);
      let bg = lerp(basinDark[1], basinPlains[1], bMix);
      let bb = lerp(basinDark[2], basinPlains[2], bMix);

      // Restrained cool-slate solidified lava flow bands (NO continental crags or copper wash!)
      const flowBand = smoothstep(0.54, 0.86, Math.abs(basinTex * 2 - 1));
      br = lerp(br, basinPlains[0] * 1.12, flowBand * 0.22);
      bg = lerp(bg, basinPlains[1] * 1.10, flowBand * 0.22);
      bb = lerp(bb, basinPlains[2] * 1.18, flowBand * 0.22);

      // Subtle dusty mineral tint strictly near fractured continental boundary escarpments
      const offshoreDist = Math.max(0, -sdf);
      const scarp = sdf > 0.01 ? 0 : Math.pow(clamp(1 - offshoreDist / Math.max(0.012, bWidth * (0.75 + 0.5 * fracBase)), 0, 1), 2.1);
      const bMinT = clamp(scarp * bMin * 1.15 + smoothstep(0.68, 0.94, mineralBelt) * bMin * 0.35, 0, 0.42);
      br = lerp(br, mineral[0] * 0.76, bMinT * 0.48);
      bg = lerp(bg, mineral[1] * 0.72, bMinT * 0.48);
      bb = lerp(bb, mineral[2] * 0.68, bMinT * 0.48);

      // Faint buried ancient crater rim ghosts only
      const ghostRim = crOut.rim * 10 * bRough;
      t.oceanRgb[o3] = clamp(Math.round(br + ghostRim), 0, 255);
      t.oceanRgb[o3 + 1] = clamp(Math.round(bg + ghostRim * 0.9), 0, 255);
      t.oceanRgb[o3 + 2] = clamp(Math.round(bb + ghostRim * 0.95), 0, 255);

      // --- 2. RUGGED ELEVATED VOLCANIC CONTINENTS (landRgb) ---
      const highT = smoothstep(0.32, 0.64, elevLand);
      const crestT = smoothstep(0.56, 0.88, elevLand + ridgeH * 0.24);
      const darkTrough = smoothstep(0.45, 0.15, elevLand);

      let lr = lerp(contBasalt[0], highland[0], highT);
      let lg = lerp(contBasalt[1], highland[1], highT);
      let lb = lerp(contBasalt[2], highland[2], highT);

      // Slightly darker basalt valleys for sculptural relief inside continents
      lr = lerp(lr, contBasalt[0] * 0.82, darkTrough * 0.55);
      lg = lerp(lg, contBasalt[1] * 0.82, darkTrough * 0.55);
      lb = lerp(lb, contBasalt[2] * 0.82, darkTrough * 0.55);

      // Lighter sunlit rocky crests
      lr = lerp(lr, highland[0] * 1.24, crestT * 0.58);
      lg = lerp(lg, highland[1] * 1.20, crestT * 0.58);
      lb = lerp(lb, highland[2] * 1.15, crestT * 0.58);

      // Copper & iron oxidized mineral deposits along ridges, scarps & crater rims
      const oxRaw =
        smoothstep(0.34, 0.72, mineralBelt * 0.76 + fracBase * 0.26 + Math.max(0, crOut.rim) * 0.9) *
        (0.46 + 0.54 * smoothstep(0.24, 0.68, elevLand));
      const oxMix = clamp(oxRaw * minCov * 1.28, 0, 0.82);
      lr = lerp(lr, mineral[0], oxMix);
      lg = lerp(lg, mineral[1], oxMix);
      lb = lerp(lb, mineral[2], oxMix);

      // Sparse sulfur-rich fumarole pockets inside active volcanic belts
      const sulfRaw =
        smoothstep(0.56, 0.84, (1 - mineralBelt) * 0.44 + actZone * 0.48 + fracBase * 0.26) *
        smoothstep(0.40, 0.78, actZone);
      const sulfMix = clamp(sulfRaw * minCov * 0.80 * (0.55 + 0.45 * actInt), 0, 0.64);
      lr = lerp(lr, sulfur[0], sulfMix);
      lg = lerp(lg, sulfur[1], sulfMix);
      lb = lerp(lb, sulfur[2], sulfMix);

      // Deep shadowed fractures + crisp fresh rock on crater rims
      const lMicro = (eBase - 0.5) * 0.16 * contrast;
      const lFracDark = 1 - fractureMask * 0.48;
      lr = lr * (1 + lMicro) * lFracDark + crOut.rim * 38;
      lg = lg * (1 + lMicro) * lFracDark + crOut.rim * 29;
      lb = lb * (1 + lMicro) * lFracDark + crOut.rim * 22;

      t.landRgb[o3] = clamp(Math.round(lr), 0, 255);
      t.landRgb[o3 + 1] = clamp(Math.round(lg), 0, 255);
      t.landRgb[o3 + 2] = clamp(Math.round(lb), 0, 255);

      // --- 3. CONSTRAINED EMISSIVE LAVA (caldera lakes + continental rifts + boundary activity!) ---
      let lava = 0;
      if (actInt > 0.02 && lavaCov > 0.02 && lavaEm > 0.02) {
        // Keep lava strictly on continents & narrow boundary zones — never flooding open basins!
        const geoMask = smoothstep(-0.028, 0.014, sdf);
        const zoneFade = smoothstep(0.58, 0.84, actZone);
        const fissureLava = smoothstep(0.76, 0.98, f1) * zoneFade * geoMask * 0.26;
        // Soft localized lava lakes inside selected active continental craters (brighter hot core, darker cooling rim!)
        const ventLava = sdf > -0.008 ? Math.pow(crOut.lava, 1.55) * (0.48 + 0.52 * smoothstep(0.32, 0.72, actZone)) : 0;
        lava = clamp(Math.max(fissureLava, ventLava) * actInt * lavaEm, 0, 0.95);
      }

      if (lava > 0.02) {
        const hot = smoothstep(0.45, 0.94, lava);
        const er = lava < 0.48 ? lerp(lavaCool[0], lavaBase[0], lava / 0.48) : lerp(lavaBase[0], lavaHot[0], hot);
        const eg = lava < 0.48 ? lerp(lavaCool[1], lavaBase[1], lava / 0.48) : lerp(lavaBase[1], lavaHot[1], hot);
        const eb = lava < 0.48 ? lerp(lavaCool[2], lavaBase[2], lava / 0.48) : lerp(lavaBase[2], lavaHot[2], hot);
        const gain = clamp(lava * 1.15, 0, 1);
        t.emissiveRgb[o3] = Math.round(er * gain);
        t.emissiveRgb[o3 + 1] = Math.round(eg * gain);
        t.emissiveRgb[o3 + 2] = Math.round(eb * gain);
      } else {
        t.emissiveRgb[o3] = 0;
        t.emissiveRgb[o3 + 1] = 0;
        t.emissiveRgb[o3 + 2] = 0;
      }
    }
    yield;
  }

  // Compute crisp elevation slopes once per bake (feeds directional sun relief across ridges & craters!)
  const sxArr = t.slopeX;
  const syArr = t.slopeY;
  for (let py = 0; py < H; py++) {
    const pyN = py > 0 ? py - 1 : 0;
    const pyS = py < H - 1 ? py + 1 : H - 1;
    for (let px = 0; px < W; px++) {
      const pxW = px === 0 ? W - 1 : px - 1;
      const pxE = px === W - 1 ? 0 : px + 1;
      const dx = (heightMap[py * W + pxE] - heightMap[py * W + pxW]) * 11.2;
      const dy = (heightMap[pyN * W + px] - heightMap[pyS * W + px]) * 11.2;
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
