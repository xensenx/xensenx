export interface WorldMeta {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly generation?: 1 | 2;
  readonly smoothing?: string;
  readonly seed: number;
  readonly method: string;
  readonly icosphereLevel: number;
  readonly landCoveragePct: number;
  readonly landmassCount: number;
  readonly tinyIslandCount?: number;
  readonly inlandWaterCount: number;
  readonly largestLakePct?: number;
  readonly lakeIslandCount: number;
  readonly vertexCount: number;
  readonly masterVertexCount: number;
  readonly simplifyTolDeg: number;
  readonly initialLonDeg: number;
  readonly initialLatDeg: number;
  readonly hemisphereCoveragePct: Readonly<Record<string, number>>;
  readonly generationMs: number;
}

/**
 * Multi-layer spherical world dataset.
 * All rings are interleaved [lonDeg, latDeg, ...] oriented CCW when viewed
 * from outside the sphere so the horizon clipper handles every layer identically.
 */
export interface WorldData {
  readonly meta: WorldMeta;
  readonly land: readonly (readonly number[])[];
  readonly inlandWater: readonly (readonly number[])[];
  readonly lakeIslands: readonly (readonly number[])[];
}

export interface PreparedWorld {
  readonly meta: WorldMeta;
  readonly land: PreparedPolygon[];
  readonly inlandWater: PreparedPolygon[];
  readonly lakeIslands: PreparedPolygon[];
  readonly maxVertexCount: number;
}

export interface GlobeTheme {
  /** Background color behind the globe sphere (outside the horizon). */
  background: string;
  /** Base fill color of the visible ocean hemisphere and inland seas/lakes. */
  ocean: string;
  /** Fill color of continental and island landmasses. */
  land: string;
  /** Optional subtle coastline stroke color (set to null/empty to disable). */
  coastline: string | null;
  /** Coastline stroke width in CSS pixels (used when coastline is non-null). */
  coastlineWidth: number;
  /** Subtle off-center highlight wash for spherical curvature (null to disable). */
  shadingHighlight: string | null;
  /** Subtle limb-darkening shadow toward the horizon edge (null to disable). */
  shadingShadow: string | null;
  /** Subtle outer boundary stroke color of the sphere horizon. */
  boundary: string | null;
  /** Outer boundary stroke width in CSS pixels. */
  boundaryWidth: number;
}

export interface GlobeView {
  /** Center longitude in radians. Positive rotates east into view. */
  lon: number;
  /** Center latitude in radians. Positive tilts north into view. */
  lat: number;
}

export interface GlobeOptions {
  /** Optional custom world dataset (defaults to bundled original world). */
  world?: WorldData;
  /** Initial view longitude in degrees (defaults to world.meta.initialLonDeg). */
  initialLonDeg?: number;
  /** Initial view latitude in degrees (defaults to world.meta.initialLatDeg). */
  initialLatDeg?: number;
  /** Initial zoom factor relative to base sphere fit (default: 1). */
  initialZoom?: number;
  /** Minimum allowed zoom factor (default: 0.85). */
  minZoom?: number;
  /** Maximum allowed zoom factor (default: 6). */
  maxZoom?: number;
  /** Maximum latitude clamp in degrees to keep poles comfortable (default: 82). */
  maxLatDeg?: number;
  /** Fraction of the smaller canvas dimension occupied by globe diameter at zoom 1 (default: 0.80). */
  radiusRatio?: number;
  /** Maximum devicePixelRatio cap to protect low-end GPUs/memory (default: 2). */
  maxDpr?: number;
  /** Enable mouse/touch dragging, wheel zoom, pinch zoom, and inertia (default: true). */
  interactive?: boolean;
  /** Inertia deceleration time constant in seconds (default: 0.34). Higher = longer glide. */
  inertiaDecaySeconds?: number;
  /** Wheel zoom smoothing time constant in seconds (default: 0.09). */
  zoomDecaySeconds?: number;
  /** Mouse wheel zoom sensitivity factor (default: 0.0014). */
  zoomSensitivity?: number;
  /** Angular speed below which inertia stops completely, in rad/s (default: 0.004). */
  stopThresholdRadPerSec?: number;
  /** Respect prefers-reduced-motion: reduce (default: true). */
  respectReducedMotion?: boolean;
  /** Visual styling overrides; merged with the minimalist dark default theme. */
  theme?: Partial<GlobeTheme>;
}

export interface PreparedPolygon {
  /** Number of vertices in the closed spherical ring. */
  readonly count: number;
  /** Precomputed unit-sphere X coordinates (east-west). */
  readonly x: Float32Array;
  /** Precomputed unit-sphere Y coordinates (north-south). */
  readonly y: Float32Array;
  /** Precomputed unit-sphere Z coordinates (front-back at lon=0, lat=0). */
  readonly z: Float32Array;
  /** Spherical bounding cap center on unit sphere. */
  readonly capX: number;
  readonly capY: number;
  readonly capZ: number;
  /** sin(angularRadius) of the spherical bounding cap for O(1) cull/accept. */
  readonly capSinRadius: number;
  /** Conservative 3D chord radius 2*sin(angularRadius/2) for exact viewport culling. */
  readonly capChordRadius: number;
}

export interface GlobeController {
  /** Set current view center in degrees and trigger a redraw. */
  setView(lonDeg: number, latDeg: number): void;
  /** Get current view center in degrees. */
  getView(): { lonDeg: number; latDeg: number };
  /** Set current zoom factor (clamped to [minZoom, maxZoom]) and trigger a redraw. */
  setZoom(zoom: number): void;
  /** Get current zoom factor. */
  getZoom(): number;
  /** Swap the displayed spherical world dataset and trigger a redraw. */
  setWorld(world: WorldData, recenter?: boolean): void;
  /** Update one or more theme colors/widths and trigger a redraw. */
  setTheme(partial: Partial<GlobeTheme>): void;
  /** Manually recalculate canvas dimensions and DPR. */
  resize(): void;
  /** Request a single rendered frame on the next animation frame. */
  render(): void;
  /** Stop animation loops, disconnect observers, and remove all listeners. */
  destroy(): void;
}
