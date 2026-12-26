import type { GlobeTheme } from '../globe/types.js';

/** 3D vector in right-handed heliocentric ecliptic coordinates (+X right, +Y ecliptic north, +Z front). */
export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Unit quaternion representing rotation [x, y, z, w]. */
export interface Quat {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

/** Row-major 3x3 orthonormal rotation matrix. */
export interface Mat3 {
  readonly m00: number;
  readonly m01: number;
  readonly m02: number;
  readonly m10: number;
  readonly m11: number;
  readonly m12: number;
  readonly m20: number;
  readonly m21: number;
  readonly m22: number;
}

export type CelestialKind = 'star' | 'planet';

export type TravelEasing = 'cubic-out' | 'quint-in-out' | 'expo-out';

/** Shared configuration-driven visual identity profile for any planet. */
export interface PlanetOverviewStyle {
  readonly litColor: string;
  readonly midColor: string;
  readonly darkColor: string;
  readonly rimColor: string;
  readonly landColor: string;
  readonly oceanColor: string;
  readonly atmosphereTint: string;
  /** Shallow coastal water hex (optional; defaults to oceanColor). */
  readonly shallowOceanColor?: string;
  /** Temperate interior plains / grassland hex. */
  readonly plainsColor?: string;
  /** Elevated rocky highland terrain hex. */
  readonly highlandColor?: string;
  /** Vegetated coastal/valley lowland terrain hex. */
  readonly lowlandColor?: string;
  /** Latitude-dependent polar ice cap & high-peak snow hex. */
  readonly polarIceColor?: string;
  /** Polar ice coverage strength (0..1). */
  readonly polarIceCoverage?: number;
  /** Elevation threshold where mountain peaks turn snowy (0.3..1). */
  readonly snowElevation?: number;
  /** Vegetation lushness/coverage factor (0..1). */
  readonly vegetationCoverage?: number;
  /** Mountain range chain density (0..1.5). */
  readonly mountainDensity?: number;
  /** Mountain range relief & shading intensity (0..1.5). */
  readonly mountainIntensity?: number;
  /** Overall terrain biome & relief contrast (0.4..1.8). */
  readonly terrainContrast?: number;
  /** Coastal shelf width multiplier (0.2..2.2). */
  readonly coastalShelfWidth?: number;
  /** Coastal shelf turquoise blend intensity (0..1.5). */
  readonly coastalShelfIntensity?: number;
  /** Deep-ocean bathymetry depth variation (0..1.5). */
  readonly oceanDepthVariation?: number;
  /** Atmospheric hue hex (e.g. #8CAEFF for WebXReader). */
  readonly atmosphereColor?: string;
  /** Atmospheric limb scattering density (0..1). */
  readonly atmosphereDensity?: number;
  /** Subtle planetary visibility glow intensity (0..2). */
  readonly glowIntensity?: number;
  /** Subtle planetary visibility glow reach multiplier (0.5..2.5). */
  readonly glowExtent?: number;
  /** Per-planet night-side visibility floor override (0..0.6). */
  readonly nightVisibility?: number;
  /** Subtle broad ocean specular sheen facing the star (0..1). */
  readonly surfaceReflectivity?: number;
  /** Strength of coordinate-locked procedural terrain & ocean depth variation (0..1.5). */
  readonly terrainDetail?: number;
  /** Sparse procedural cloud opacity (0 = disabled). */
  readonly cloudOpacity?: number;
  /** Cloud coverage fraction (0..1). */
  readonly cloudCoverage?: number;
  /** Cloud structure spatial scale multiplier (0.5..2.0). */
  readonly cloudScale?: number;
  /** Relative cloud drift period in days (0 = static on surface). */
  readonly cloudDriftDays?: number;
  /** Optional scale multiplier on additive sunlight wash so rich terrestrial colors stay saturated. */
  readonly sunHighlightScale?: number;
  /** Shared surface generator profile ('oceanic' | 'volcanic' | 'glacial' | 'abyssal' | 'alien'). */
  readonly surfaceProfile?: 'oceanic' | 'volcanic' | 'glacial' | 'abyssal' | 'alien';
  /** Reddish mineral plateau & desert coverage on alien profile (0..1, default 0.52). */
  readonly alienMineralCoverage?: number;
  /** Oxidized copper/rust mineral deposit hex (volcanic profile). */
  readonly mineralColor?: string;
  /** Sulfur-rich volcanic deposit hex (volcanic profile). */
  readonly sulfurColor?: string;
  /** Active emissive lava hex (volcanic profile). */
  readonly lavaColor?: string;
  /** Mineral & sulfur deposit coverage (0..1). */
  readonly mineralCoverage?: number;
  /** Impact crater density multiplier (0..1.5). */
  readonly craterDensity?: number;
  /** Impact crater size scale multiplier (0.5..1.8). */
  readonly craterSize?: number;
  /** Deep tectonic/geological fracture intensity (0..1.5). */
  readonly fractureIntensity?: number;
  /** Overall volcanic activity & fissure strength (0..1.5). */
  readonly volcanicActivity?: number;
  /** Active lava surface coverage (0..1, keep low for restrained realism). */
  readonly lavaCoverage?: number;
  /** Localized emissive lava intensity visible on the night hemisphere (0..1.5). */
  readonly lavaEmissive?: number;
  /** Volcanic basin surface roughness multiplier (0=glassy smooth .. 1=rough, default 0.22). */
  readonly basinRoughness?: number;
  /** Subtle glassy obsidian specular reflectivity on volcanic basins (0..1, default 0.42). */
  readonly basinReflectivity?: number;
  /** Continental volcanic terrain relief multiplier (0..1.5, default 1.08). */
  readonly continentalRelief?: number;
  /** Mineral variation strength inside solidified basins (0..1, default 0.22). */
  readonly basinMineral?: number;
  /** Geographical boundary transition width in radians (0.01..0.12, default 0.032). */
  readonly boundaryWidth?: number;
  /** Fresh snow accumulation coverage on glacial continents (0..1, default 0.56). */
  readonly snowCoverage?: number;
  /** Dense blue glacier valley & shelf coverage (0..1, default 0.52). */
  readonly glacierCoverage?: number;
  /** Non-emissive ice fracture & pressure-ridge density (0..1.5, default 0.92). */
  readonly iceFractureDensity?: number;
  /** Ice fracture pattern spatial scale (0.5..2.0, default 1.0). */
  readonly iceFractureScale?: number;
  /** Frozen ocean ice surface roughness (0=glassy .. 1=rough, default 0.28). */
  readonly oceanIceRoughness?: number;
  /** Restrained crystalline ice reflectivity (0..1, default 0.44). */
  readonly iceReflectivity?: number;
  /** Abyssal ocean near-black depth factor (0..1.5, default 0.95). */
  readonly abyssalDarkness?: number;
  /** Apparent ocean water clarity controlling depth fade (0..1, default 0.52). */
  readonly waterClarity?: number;
  /** Submerged ridge/plateau visibility through shallow-to-mid teal water (0..1, default 0.62). */
  readonly submergedVisibility?: number;
  /** Deep ocean trench density multiplier (0..1.5, default 0.9). */
  readonly oceanTrenchDensity?: number;
  /** Sweeping ocean current ribbon intensity (0..1.5, default 0.72). */
  readonly oceanCurrentIntensity?: number;
  /** Monumental directional wave front spatial scale (0.5..2.0, default 1.0). */
  readonly waveScale?: number;
  /** Wave front envelope density (0..1.5, default 0.78). */
  readonly waveDensity?: number;
  /** Wave shading relief amplitude (0..1.5, default 0.72). */
  readonly waveAmplitude?: number;
  /** Slow deterministic UTC wave drift speed (0 = static, default 0.35). */
  readonly waveSpeed?: number;
  /** Continental weathering / erosion intensity (0..1.5, default 0.9). */
  readonly erosionIntensity?: number;
  /** Continental rock surface roughness (0..1.5, default 0.92). */
  readonly continentalRoughness?: number;
  /** Ocean brightness multiplier for abyssal profile (0.6..1.4, default 1.0). */
  readonly oceanBrightness?: number;
  /** Gentle teal ocean depth contrast (0..1.5, default 0.56). */
  readonly oceanDepthContrast?: number;
  /** Apparent water surface smoothness suppressing fine ripple clutter (0..1, default 0.82). */
  readonly waterSmoothness?: number;
  /** High-altitude continental mountain elevation multiplier (0.2..1.8, default 1.18). */
  readonly mountainElevation?: number;
  /** Mountain ridgeline sharpness factor (0.3..1.8, default 1.12). */
  readonly mountainRidgeSharpness?: number;
  /** Incised valley & ravine depth / AO strength (0..1.6, default 1.05). */
  readonly valleyDepth?: number;
  /** Elevated rocky plateau coverage (0..1, default 0.52). */
  readonly plateauCoverage?: number;
  /** Coastal cliff escarpment intensity (0..1.6, default 0.92). */
  readonly coastalCliffIntensity?: number;
  /** Matte mountain material brightness multiplier (0.6..1.4, default 0.94). */
  readonly mountainBrightness?: number;
  /** Major continental mountain range spatial scale (0.5..1.8, default 1.0). */
  readonly mountainRangeScale?: number;
  /** Fine close-range geological detail intensity (0..1.5, default 0.62). */
  readonly fineGeoIntensity?: number;
  /** Geological valley shadow & local AO strength (0..1.5, default 0.72). */
  readonly geologicalShadow?: number;
  /** Atmospheric haze intensity multiplier (0..1.5, default 0.68). */
  readonly hazeIntensity?: number;
  /** Longitudinal stretching factor for elongated atmospheric cloud bands (0.8..2.5, default 1.65). */
  readonly cloudElongation?: number;
  /** Optional cloud tint hex (default cool-white #ECF3FC). */
  readonly cloudColor?: string;
  /** Wispy cloud streak emphasis multiplier (0..2, default 0 for terrestrial clouds). */
  readonly cloudStreakIntensity?: number;
  /** Broad darker open-ocean region coverage (0..1, default 0.50). */
  readonly darkOceanCoverage?: number;
  /** Smoothness of transitions between primary and deeper ocean regions (0.2..1.6, default 0.90). */
  readonly oceanDepthSoftness?: number;
  /** Maximum adaptive surface detail level (0 planetary, 1 regional, 2 close). */
  readonly maxDetailLevel?: 0 | 1 | 2;
  /** Regional terrain detail multiplier (0..1.5). */
  readonly regionalDetail?: number;
  /** Close-range fine terrain detail multiplier (0..1.5). */
  readonly fineDetail?: number;
  /** Enables full close-up procedural terrain/bathymetry/clouds when zoomed close. */
  readonly hasDetailedSurface?: boolean;
}

export interface SurfaceDetailConfig {
  /** Max adaptive surface detail level (0 = planetary atlas, 1 = regional tiles, 2 = close tiles). */
  readonly maxLevel: 0 | 1 | 2;
  /** Projected sphere radius (CSS px) to activate Level 1 (regional detail). */
  readonly regionalThresholdPx: number;
  /** Projected sphere radius (CSS px) to activate Level 2 (close detail). */
  readonly closeThresholdPx: number;
  /** LRU cache memory budget in megabytes (1..16). */
  readonly cacheBudgetMB: number;
  /** Optional developer overlay displaying active cube-sphere detail tiles. */
  readonly showTiles: boolean;
  /** Optional developer-only raw land/water/inlandWater geographical inspection mode. */
  readonly showGeoMask?: boolean;
}

export interface SurfaceDetailDiag {
  readonly activeLevel: 0 | 1 | 2;
  readonly visibleTiles: number;
  readonly cachedTiles: number;
  readonly cacheMemoryKB: number;
  readonly cacheBudgetKB: number;
  readonly pendingTiles: number;
  readonly refineStage: 'base' | 'regional' | 'fine';
  readonly refineProgressPct: number;
  readonly lastTileGenMs: number;
  readonly lastRefineMs: number;
  readonly blitSize: string;
}

export type PlanetVisualOverride = Partial<
  Pick<
    PlanetOverviewStyle,
    | 'landColor'
    | 'lowlandColor'
    | 'plainsColor'
    | 'highlandColor'
    | 'polarIceColor'
    | 'oceanColor'
    | 'shallowOceanColor'
    | 'atmosphereColor'
    | 'atmosphereDensity'
    | 'glowIntensity'
    | 'glowExtent'
    | 'nightVisibility'
    | 'surfaceReflectivity'
    | 'terrainDetail'
    | 'regionalDetail'
    | 'fineDetail'
    | 'vegetationCoverage'
    | 'mountainDensity'
    | 'mountainIntensity'
    | 'terrainContrast'
    | 'coastalShelfWidth'
    | 'coastalShelfIntensity'
    | 'oceanDepthVariation'
    | 'polarIceCoverage'
    | 'snowElevation'
    | 'cloudOpacity'
    | 'cloudCoverage'
    | 'cloudScale'
    | 'cloudDriftDays'
    | 'mineralColor'
    | 'sulfurColor'
    | 'lavaColor'
    | 'mineralCoverage'
    | 'craterDensity'
    | 'craterSize'
    | 'fractureIntensity'
    | 'volcanicActivity'
    | 'lavaCoverage'
    | 'lavaEmissive'
    | 'basinRoughness'
    | 'basinReflectivity'
    | 'continentalRelief'
    | 'basinMineral'
    | 'boundaryWidth'
    | 'snowCoverage'
    | 'glacierCoverage'
    | 'iceFractureDensity'
    | 'iceFractureScale'
    | 'oceanIceRoughness'
    | 'iceReflectivity'
    | 'abyssalDarkness'
    | 'waterClarity'
    | 'submergedVisibility'
    | 'oceanTrenchDensity'
    | 'oceanCurrentIntensity'
    | 'waveScale'
    | 'waveDensity'
    | 'waveAmplitude'
    | 'waveSpeed'
    | 'erosionIntensity'
    | 'continentalRoughness'
    | 'oceanBrightness'
    | 'oceanDepthContrast'
    | 'waterSmoothness'
    | 'mountainElevation'
    | 'mountainRidgeSharpness'
    | 'valleyDepth'
    | 'plateauCoverage'
    | 'coastalCliffIntensity'
    | 'mountainBrightness'
    | 'mountainRangeScale'
    | 'fineGeoIntensity'
    | 'geologicalShadow'
    | 'hazeIntensity'
    | 'cloudElongation'
    | 'cloudColor'
    | 'cloudStreakIntensity'
    | 'darkOceanCoverage'
    | 'oceanDepthSoftness'
    | 'alienMineralCoverage'
  >
>;

export interface StarVisualConfig {
  readonly coreColor: string;
  readonly midColor: string;
  readonly limbColor: string;
  readonly coronaColor: string;
  /** Photosphere brightness multiplier (default 1.0). */
  readonly brightness: number;
  /** Color temperature warmth shift (-1 cooler orange-red .. 0 neutral K-type .. +1 hotter golden-white). */
  readonly colorTemp: number;
  /** Photospheric tonal contrast multiplier (default 1.0). */
  readonly contrast: number;
  /** Cellular granulation intensity multiplier (default 1.0). */
  readonly granulation: number;
  /** Eddington-like quadratic limb-darkening strength (default 1.0). */
  readonly limbDarkening: number;
  /** Coronal brightness/intensity multiplier (default 1.0). */
  readonly coronaIntensity: number;
  /** Coronal spatial reach/extent multiplier (default 1.0). */
  readonly coronaExtent: number;
  /** Sunspot, facular & prominence activity multiplier (default 1.0). */
  readonly activity: number;
  /** Surface evolution rate multiplier (0 = purely static texture on sphere, >0 = subtle slow drift with UTC time). */
  readonly evolutionSpeed: number;
  /** Independent stellar rotation period in seconds. */
  readonly rotationPeriodSeconds: number;
  readonly axialTiltDeg: number;
  readonly axialAzimuthDeg: number;
  readonly initialSpinPhaseDeg: number;
}

export interface LightingConfig {
  /** Sunlight brightness multiplier on the lit hemisphere (default 1.0). */
  readonly sunIntensity: number;
  /** Subtle ambient illumination on the night side so geography remains legible (0..0.6). */
  readonly nightAmbient: number;
  /** Twilight/terminator softness width around N·L = 0 (0.04..0.55). */
  readonly terminatorSoftness: number;
  /** Subtle warm atmosphere rim strength on sunlit limb (0..1). */
  readonly limbGlow: number;
}

export interface StarfieldConfig {
  /** Fraction of pre-generated stars to render (0..1). */
  readonly density: number;
  /** Overall brightness multiplier (0..2). */
  readonly brightness: number;
  /** Subtle Milky Way-inspired galactic band visibility (0..1.5, default 0.72). */
  readonly galacticVisibility?: number;
  /** Galactic band angular width multiplier (0.5..1.8, default 1.0). */
  readonly galacticWidth?: number;
  /** Distant galaxies, star clusters & faint nebular wisps visibility (0..1.5, default 0.75). */
  readonly distantObjectsVisibility?: number;
}

export interface OrbitPathConfig {
  readonly visible: boolean;
  /** Base opacity for unselected orbital paths (0..0.5). */
  readonly opacity: number;
}

export interface LodConfig {
  /** Screen radius (CSS px) below which simplified sphere disc (LOD 0) is drawn. */
  readonly midThresholdPx: number;
  /** Screen radius (CSS px) at/above which full unmodified vector dataset (LOD 2) is drawn. */
  readonly highThresholdPx: number;
}

export interface TravelConfig {
  /** Camera travel duration in milliseconds. */
  readonly durationMs: number;
  readonly easing: TravelEasing;
}

/**
 * Static configuration for a single celestial body with genuine Keplerian orbital elements.
 */
export interface CelestialBodyConfig {
  readonly id: string;
  readonly name: string;
  readonly kind: CelestialKind;
  readonly datasetId: string | null;
  readonly datasetModulePath: string | null;
  /** 0 for star, 1..5 innermost to outermost. */
  readonly orbitalOrder: number;
  /** Relative visual radius (VectorQuo = 1.00, xensenx = 2.80). */
  readonly relativeRadius: number;
  /** Semi-major axis `a` in system units (0 for star). */
  readonly semiMajorAxis: number;
  /** Orbital eccentricity `e` in [0, 0.5) (0 for star). */
  readonly eccentricity: number;
  /** Orbital inclination `i` in degrees relative to ecliptic XZ plane. */
  readonly orbitalInclinationDeg: number;
  /** Longitude of ascending node `Ω` in degrees. */
  readonly ascendingNodeDeg: number;
  /** Argument of periapsis `ω` in degrees. */
  readonly argumentOfPeriapsisDeg: number;
  /** Orbital period `T` in seconds (0 for star). */
  readonly orbitalPeriodSeconds: number;
  /** Initial mean anomaly `M0` at referenceEpochUtcMs (radians). */
  readonly initialOrbitalPhaseRad: number;
  /** Axial spin period in seconds (86400s = 24h for planets). */
  readonly rotationPeriodSeconds: number;
  /** Initial axial spin phase at referenceEpochUtcMs (radians). */
  readonly initialSpinPhaseRad: number;
  /** Axial tilt (obliquity) in degrees relative to ecliptic north. */
  readonly axialTiltDeg: number;
  /** Azimuth of the spin axis tilt in degrees. */
  readonly axialAzimuthDeg: number;
  readonly overviewStyle: PlanetOverviewStyle;
  readonly globeTheme?: Partial<GlobeTheme>;
}

export interface CameraDefaultConfig {
  readonly azimuthDeg: number;
  readonly elevationDeg: number;
  readonly distance: number;
  readonly fovDeg: number;
}

export interface SolarSystemConfig {
  readonly background: string;
  readonly referenceEpochUtcMs: number;
  readonly seed: number;
  readonly defaultCamera: CameraDefaultConfig;
  readonly star: StarVisualConfig;
  readonly lighting: LightingConfig;
  readonly starfield: StarfieldConfig;
  readonly orbitPaths: OrbitPathConfig;
  readonly lod: LodConfig;
  readonly travel: TravelConfig;
  readonly bodies: readonly CelestialBodyConfig[];
}

export type NavigationMode = 'free' | 'tracking' | 'travel';

export type PivotSource = 'system' | 'tracked' | 'free';

/**
 * Independent 3D world-space camera state with decoupled rotation pivot.
 * `pivot` governs orbital drag rotation ONLY — never restricts pointer-directed zoom destination.
 */
export interface Camera3DState {
  position: Vec3;
  /** Unit quaternion mapping camera-local (+X right, +Y up, +Z back) to world space. */
  orientation: Quat;
  /** World-space rotation pivot (independent from zoom target). */
  pivot: Vec3;
  /** Vertical field of view in degrees. */
  fovDeg: number;
}

export interface PointerNavDiagnostics {
  readonly screenX: number;
  readonly screenY: number;
  readonly rayDir: Vec3;
  readonly hitSource: 'body' | 'ecliptic' | 'fallback';
  readonly hitBodyId: string | null;
  readonly refDepth: number;
  readonly lastStepDist: number;
}

export interface BodyTuningOverride {
  relativeRadius?: number;
  semiMajorAxis?: number;
  eccentricity?: number;
  orbitalInclinationDeg?: number;
  ascendingNodeDeg?: number;
  argumentOfPeriapsisDeg?: number;
  orbitalPeriodSeconds?: number;
  initialOrbitalPhaseRad?: number;
  initialSpinPhaseRad?: number;
  axialTiltDeg?: number;
  axialAzimuthDeg?: number;
  visual?: PlanetVisualOverride;
}

export interface SolarTuningOverrides {
  bodies?: Record<string, BodyTuningOverride>;
  lighting?: Partial<LightingConfig>;
  star?: Partial<
    Pick<
      StarVisualConfig,
      | 'brightness'
      | 'colorTemp'
      | 'contrast'
      | 'granulation'
      | 'limbDarkening'
      | 'coronaIntensity'
      | 'coronaExtent'
      | 'activity'
      | 'evolutionSpeed'
      | 'rotationPeriodSeconds'
    >
  >;
  starfield?: Partial<StarfieldConfig>;
  orbitPaths?: Partial<OrbitPathConfig>;
  lod?: Partial<LodConfig>;
  travel?: Partial<TravelConfig>;
  surfaceDetail?: Partial<SurfaceDetailConfig>;
  rotationSensitivity?: number;
  panSensitivity?: number;
  zoomSensitivity?: number;
  scaleAdaptation?: number;
  inertiaDecaySeconds?: number;
  showNavGizmos?: boolean;
  showAxisIndicator?: boolean;
  simulatedUtcMs?: number | null;
}

/** Complete Keplerian + rotational state of one body at a given UTC timestamp. */
export interface CelestialBodyState {
  readonly id: string;
  readonly kind: CelestialKind;
  readonly timestampUtcMs: number;
  readonly relativeRadius: number;
  readonly semiMajorAxis: number;
  readonly eccentricity: number;
  readonly orbitalInclinationRad: number;
  readonly ascendingNodeRad: number;
  readonly argumentOfPeriapsisRad: number;
  readonly orbitalPeriodSeconds: number;
  readonly axialTiltRad: number;
  readonly axialAzimuthRad: number;
  /** Mean anomaly M in [0, 2π). */
  readonly meanAnomalyRad: number;
  /** Eccentric anomaly E in [0, 2π). */
  readonly eccentricAnomalyRad: number;
  /** True anomaly ν in [0, 2π). */
  readonly trueAnomalyRad: number;
  /** Current heliocentric distance r = a(1 - e cos E). */
  readonly heliocentricDistance: number;
  /** Heliocentric world-space position (star sits at exact focus 0,0,0). */
  readonly orbitalPosition: Vec3;
  /** Planetary axial rotation phase in [0, 2π). */
  readonly spinPhaseRad: number;
  /** Rotation matrix mapping body-fixed unit sphere coords to heliocentric world space. */
  readonly bodyToWorld: Mat3;
  /** Unit vector from body center toward the star (0,0,0) in world space. */
  readonly sunDirectionWorld: Vec3;
  /** Unit vector toward the star in the planet's rotating body-fixed geographical frame. */
  readonly sunDirectionBody: Vec3;
  /** Unit vector pointing toward the body's geographic North pole in world space. */
  readonly northPoleWorld: Vec3;
}

export interface ProjectedBody {
  readonly config: CelestialBodyConfig;
  readonly state: CelestialBodyState;
  readonly screenX: number;
  readonly screenY: number;
  readonly radiusPx: number;
  /** Distance along camera forward axis (+ = in front of camera). */
  readonly depth: number;
  /** True Euclidean distance from camera position to body center. */
  readonly cameraDist: number;
  /** Direction toward the star in camera view space (+x right, +y up, +z toward viewer). */
  readonly sunDirCamera: Vec3;
  /** True when the body's sphere is visible inside viewport bounds. */
  readonly inViewport: boolean;
  /** Active LOD tier used to draw this body (0 disc, 1 simplified, 2 full). */
  readonly lodTier: 0 | 1 | 2;
}

export interface SolarSystemStateSnapshot {
  readonly navigationMode: NavigationMode;
  readonly pivotSource: PivotSource;
  readonly selectedBodyId: string | null;
  readonly trackedBodyId: string | null;
  readonly focusedBodyId: string | null;
  readonly transition: { readonly kind: 'focus'; readonly bodyId: string } | { readonly kind: 'overview' } | null;
  readonly atOverview: boolean;
  readonly hoveredBodyId: string | null;
  readonly isTraveling: boolean;
  readonly distanceToSelected: number | null;
  readonly distanceToPivot: number;
  readonly timestampUtcMs: number;
  readonly isSimulatedTime: boolean;
  readonly camera: {
    readonly position: Vec3;
    readonly pivot: Vec3;
    readonly distanceFromOrigin: number;
    readonly fovDeg: number;
    readonly azimuthDeg: number;
    readonly elevationDeg: number;
  };
  readonly lastFrameMs: number;
  readonly pointerDiag: PointerNavDiagnostics | null;
  readonly surfaceDiag: SurfaceDetailDiag | null;
  readonly bodies: readonly CelestialBodyState[];
  readonly loadingCount: number;
  readonly failedBodyIds: readonly string[];
}

export interface SolarSystemOptions {
  readonly config?: SolarSystemConfig;
  readonly maxDpr?: number;
  readonly respectReducedMotion?: boolean;
  readonly initialOverrides?: SolarTuningOverrides;
  readonly onStateChange?: (snapshot: SolarSystemStateSnapshot) => void;
  readonly onBodySelect?: (body: CelestialBodyConfig | null) => void;
  readonly loadPlanetWorld?: (body: CelestialBodyConfig, signal: AbortSignal) => Promise<import('../globe/types.js').WorldData>;
}

export interface SolarSystemController {
  /** Select a celestial body and optionally start a smooth guided camera journey toward it. */
  focusBody(id: string, options?: { track?: boolean }): void;
  /** Select a body without moving the camera (or clear selection with null). */
  selectBody(id: string | null): void;
  /** Explicitly engage or disengage body-relative orbit/tracking mode. */
  setTracking(bodyId: string | null): void;
  /** Smoothly fly back to the spacious system overview (free navigation mode). */
  fitSystem(): void;
  /** Immediately reset camera pose to defaults (free navigation mode). */
  resetCamera(): void;
  /** Directly position/orient the free camera (for dev controls & tests). */
  setCameraView(partial: {
    position?: Vec3;
    azimuthDeg?: number;
    elevationDeg?: number;
    distance?: number;
    fovDeg?: number;
  }): void;
  /** Apply dev tuning overrides and redraw immediately. */
  setOverrides(overrides: SolarTuningOverrides): void;
  /** Return a clone of active dev tuning overrides. */
  getOverrides(): SolarTuningOverrides;
  /** Reset all dev tuning overrides to configured defaults. */
  resetOverrides(): void;
  /** Export full merged configuration snapshot as clean JSON string. */
  exportConfigJson(): string;
  /** Return current UI/camera/astronomical state snapshot. */
  getState(): SolarSystemStateSnapshot;
  /** Return current sun direction in camera view space for a given body. */
  getSunDirectionCamera(bodyId: string): Vec3 | null;
  /** Resize canvas backing store to match container and DPR cap. */
  resize(): void;
  /** Request a single rendered frame on demand. */
  render(): void;
  /** Cancel loops, disconnect observers, release buffers & listeners. */
  destroy(): void;
}
