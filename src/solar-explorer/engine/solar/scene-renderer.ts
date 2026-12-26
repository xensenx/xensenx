import { OrthographicProjector } from '../globe/projection.js';
import type { PreparedPolygon } from '../globe/types.js';
import { computeBodyToCameraMatrix, computeEllipticalPosition } from './astronomy.js';
import type { CameraFrameBasis, CameraProjectionPoint, SpatialCamera } from './camera.js';
import { PlanetLightingShader } from './lighting.js';
import type { PlanetLodSet } from './lod.js';
import { clamp, mulMat3Vec3, normalizeVec3, TWO_PI } from './orbit-math.js';
import { DEFAULT_SURFACE_DETAIL, PlanetSurfaceRenderer } from './planet-surface.js';
import { StarRenderer } from './star-renderer.js';
import type {
  BodyTuningOverride,
  CelestialBodyConfig,
  CelestialBodyState,
  LightingConfig,
  LodConfig,
  OrbitPathConfig,
  PlanetOverviewStyle,
  ProjectedBody,
  SolarSystemConfig,
  StarVisualConfig,
  SurfaceDetailConfig,
  Vec3,
} from './types.js';

interface LabelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface PlacedLabel {
  readonly id: string;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly rect: LabelRect;
  readonly isStar: boolean;
  readonly emphasized: boolean;
  readonly alpha: number;
}

const ORBIT_SEGMENTS = 144;

/**
 * Unified pure Canvas 2D renderer for the entire xensenx solar system.
 *
 * Overview, continuous camera travel, and close individual exploration all share
 * the exact same 3D perspective camera, `OrthographicProjector` vector engine,
 * `PlanetLightingShader`, and `StarRenderer` — guaranteeing seamless visual,
 * rotational, and illumination continuity at every distance.
 */
export class SceneRenderer {
  private readonly starRenderer: StarRenderer;
  private readonly lightingShader: PlanetLightingShader;
  private readonly surfaceRenderer: PlanetSurfaceRenderer;
  private projector: OrthographicProjector;
  private projectorCap = 512;

  private readonly projScratch: CameraProjectionPoint = {
    screenX: 0,
    screenY: 0,
    depth: 0,
    dist: 0,
  };
  private lastProjected: ProjectedBody[] = [];
  private lastLabels: PlacedLabel[] = [];
  private readonly orbits = new Map<string, { key: string; points: Vec3[]; screen: Float64Array }>();

  constructor(
    starRenderer: StarRenderer,
    lightingShader: PlanetLightingShader,
    surfaceRenderer: PlanetSurfaceRenderer,
  ) {
    this.starRenderer = starRenderer;
    this.lightingShader = lightingShader;
    this.surfaceRenderer = surfaceRenderer;
    this.projector = new OrthographicProjector(this.projectorCap);
  }

  get projectedBodies(): readonly ProjectedBody[] {
    return this.lastProjected;
  }

  /** Draws one complete frame from the perspective of `camera`. */
  draw(
    ctx: CanvasRenderingContext2D,
    config: SolarSystemConfig,
    states: readonly CelestialBodyState[],
    camera: SpatialCamera,
    basis: CameraFrameBasis,
    width: number,
    height: number,
    lodCache: ReadonlyMap<string, PlanetLodSet>,
    options: {
      focusedId: string | null;
      hoveredId: string | null;
      lighting: LightingConfig;
      star: StarVisualConfig;
      orbitPaths: OrbitPathConfig;
      lod: LodConfig;
      showAxisIndicator: boolean;
      orbitFadeScale: number;
      bodyOverrides?: Record<string, BodyTuningOverride>;
      surfaceDetail?: SurfaceDetailConfig;
      moving?: boolean;
      prepareBodyId?: string;
    },
  ): ProjectedBody[] {
    this.surfaceRenderer.beginFrame(Boolean(options.moving));
    // 1. Project every celestial body through the active 3D camera.
    const bodies: ProjectedBody[] = new Array(config.bodies.length);
    let maxVertsNeeded = this.projectorCap;

    for (let i = 0; i < config.bodies.length; i++) {
      const cfg = config.bodies[i];
      const state = states[i];
      const visibleFront = camera.project(basis, state.orbitalPosition, this.projScratch);
      const radiusPx = visibleFront
        ? camera.sphereScreenRadius(basis, state.relativeRadius, this.projScratch.dist)
        : 0;

      const pad = cfg.kind === 'star' ? radiusPx * 3.4 : radiusPx + 8;
      const inViewport =
        visibleFront &&
        radiusPx > 0.25 &&
        this.projScratch.screenX + pad >= 0 &&
        this.projScratch.screenX - pad <= width &&
        this.projScratch.screenY + pad >= 0 &&
        this.projScratch.screenY - pad <= height;

      const sunRaw =
        cfg.kind === 'star'
          ? { x: 0, y: 0, z: 0 }
          : mulMat3Vec3(basis.worldToCam, state.sunDirectionWorld);
      const sunDirCamera =
        cfg.kind === 'star' ? sunRaw : normalizeVec3(sunRaw.x, sunRaw.y, sunRaw.z);

      let lodTier: 0 | 1 | 2 = 0;
      if (cfg.kind === 'planet' && lodCache.has(cfg.id)) {
        if (radiusPx >= options.lod.highThresholdPx) {
          lodTier = 2;
        } else if (radiusPx >= options.lod.midThresholdPx) {
          lodTier = 1;
        }
        const set = lodCache.get(cfg.id)!;
        if (lodTier === 2 && set.high.maxVertexCount > maxVertsNeeded) {
          maxVertsNeeded = set.high.maxVertexCount;
        } else if (lodTier === 1 && set.mid.maxVertexCount > maxVertsNeeded) {
          maxVertsNeeded = set.mid.maxVertexCount;
        }
      }

      bodies[i] = {
        config: cfg,
        state,
        screenX: this.projScratch.screenX,
        screenY: this.projScratch.screenY,
        radiusPx,
        depth: this.projScratch.depth,
        cameraDist: this.projScratch.dist,
        sunDirCamera,
        inViewport,
        lodTier,
      };
    }

    if (maxVertsNeeded > this.projectorCap) {
      this.projectorCap = maxVertsNeeded;
      this.projector = new OrthographicProjector(this.projectorCap);
    }

    this.lastProjected = bodies;
    const emphasizedId = options.hoveredId ?? options.focusedId;

    // 2. Draw orbital paths behind the nearest celestial bodies (split back/front relative to star depth).
    const starProj = bodies.find((b) => b.config.kind === 'star') ?? null;
    const starDepth = starProj ? starProj.depth : 1e9;
    const effectiveOrbitAlpha = options.orbitPaths.visible
      ? options.orbitPaths.opacity * options.orbitFadeScale
      : 0;

    if (effectiveOrbitAlpha > 0.004) {
      this.projectOrbits(bodies, camera, basis);
      this.drawEllipticalOrbits(
        ctx,
        bodies,
        starDepth,
        emphasizedId,
        effectiveOrbitAlpha,
        'back',
      );
    }

    // 3. Depth-sort all visible bodies farthest -> closest (exact painter's occlusion!).
    const sorted = bodies
      .filter((b) => b.inViewport)
      .sort((a, b) => b.cameraDist - a.cameraDist);
    const viewportBody = sorted.reduce<ProjectedBody | undefined>((best, body) =>
      body.config.kind === 'planet' && lodCache.has(body.config.id) && (!best || body.radiusPx > best.radiusPx) ? body : best,
    undefined);

    const approaching = bodies.find(body => body.config.id === options.prepareBodyId && body.config.kind === 'planet');
    if (approaching) {
      const lod = lodCache.get(approaching.config.id);
      const visual = options.bodyOverrides?.[approaching.config.id]?.visual;
      const style = visual ? { ...approaching.config.overviewStyle, ...visual } : approaching.config.overviewStyle;
      if (lod && style.hasDetailedSurface) {
        this.surfaceRenderer.prepare(approaching.config.id, lod.high, style, approaching.state.sunDirectionBody, Infinity);
      }
    }

    let frontOrbitsDrawn = false;

    for (let i = 0; i < sorted.length; i++) {
      const b = sorted[i];

      // Draw front halves of orbits right after passing behind-star bodies and the star itself.
      if (!frontOrbitsDrawn && b.depth < starDepth - 0.1) {
        if (effectiveOrbitAlpha > 0.004) {
          this.drawEllipticalOrbits(
            ctx,
            bodies,
            starDepth,
            emphasizedId,
            effectiveOrbitAlpha,
            'front',
          );
        }
        frontOrbitsDrawn = true;
      }

      if (b.config.kind === 'star') {
        const starBodyToCam = computeBodyToCameraMatrix(b.state.bodyToWorld, basis.worldToCam);
        const evolutionTimeDays = b.state.timestampUtcMs / 86_400_000;
        this.starRenderer.draw(
          ctx,
          b.screenX,
          b.screenY,
          b.radiusPx,
          options.star,
          starBodyToCam,
          {
            hovered: b.config.id === options.hoveredId && b.radiusPx < Math.min(width, height) * 0.25,
            evolutionTimeDays,
          },
        );
      } else {
        const visOv = options.bodyOverrides?.[b.config.id]?.visual;
        const effectiveStyle: PlanetOverviewStyle = visOv
          ? { ...b.config.overviewStyle, ...visOv }
          : b.config.overviewStyle;
        this.drawPlanet(
          ctx,
          b,
          basis,
          width,
          height,
          lodCache.get(b.config.id) ?? null,
          options.lighting,
          effectiveStyle,
          b.config.id === options.hoveredId && b.radiusPx < Math.min(width, height) * 0.22,
          options.showAxisIndicator && b.config.id === options.focusedId && b.radiusPx > 46,
          options.surfaceDetail ?? DEFAULT_SURFACE_DETAIL,
          b === viewportBody,
          b.config.id === options.focusedId,
        );
      }
    }

    if (!frontOrbitsDrawn && effectiveOrbitAlpha > 0.004) {
      this.drawEllipticalOrbits(
        ctx,
        bodies,
        starDepth,
        emphasizedId,
        effectiveOrbitAlpha,
        'front',
      );
    }

    // 4. Restrained, non-overlapping labels (fade naturally during close body exploration).
    this.lastLabels = this.layoutAndDrawLabels(
      ctx,
      bodies,
      starProj,
      width,
      height,
      emphasizedId,
      options.orbitFadeScale,
    );

    return bodies;
  }

  /** Hit-tests pointer against visible projected bodies (closest first) and active labels. */
  hitTest(x: number, y: number): CelestialBodyConfig | null {
    const visible = this.lastProjected
      .filter((b) => b.inViewport)
      .sort((a, b) => a.cameraDist - b.cameraDist);

    for (let i = 0; i < visible.length; i++) {
      const b = visible[i];
      const hitR =
        b.config.kind === 'star'
          ? Math.max(22, b.radiusPx * 1.02)
          : Math.max(22, b.radiusPx + 8);
      const dx = x - b.screenX;
      const dy = y - b.screenY;
      if (dx * dx + dy * dy <= hitR * hitR) {
        return b.config;
      }
    }

    for (let i = 0; i < this.lastLabels.length; i++) {
      const lbl = this.lastLabels[i];
      if (lbl.alpha < 0.2) continue;
      const r = lbl.rect;
      if (x >= r.x - 5 && x <= r.x + r.w + 5 && y >= r.y - 3 && y <= r.y + r.h + 3) {
        const match = this.lastProjected.find((b) => b.config.id === lbl.id);
        if (match) return match.config;
      }
    }

    return null;
  }

  private drawEllipticalOrbits(
    ctx: CanvasRenderingContext2D,
    bodies: readonly ProjectedBody[],
    starDepth: number,
    emphasizedId: string | null,
    baseOpacity: number,
    pass: 'back' | 'front',
  ): void {
    const isFront = pass === 'front';

    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (b.config.kind === 'star' || b.state.semiMajorAxis <= 0) continue;

      const screen = this.orbits.get(b.config.id)?.screen;
      if (!screen) continue;
      const isEmphasized = b.config.id === emphasizedId;
      const alpha = isEmphasized
        ? Math.min(0.45, baseOpacity * (isFront ? 2.5 : 1.75))
        : baseOpacity * (isFront ? 1.0 : 0.62);

      if (alpha < 0.005) continue;

      ctx.beginPath();
      let drawing = false;
      for (let k = 0; k < screen.length; k += 3) {
        const depth = screen[k + 2];
        if (Number.isNaN(depth)) {
          drawing = false;
          continue;
        }
        const matchesPass = isFront ? depth < starDepth : depth >= starDepth;
        if (matchesPass) {
          if (!drawing) {
            ctx.moveTo(screen[k], screen[k + 1]);
            drawing = true;
          } else {
            ctx.lineTo(screen[k], screen[k + 1]);
          }
        } else {
          drawing = false;
        }
      }

      ctx.strokeStyle = `rgba(190, 206, 226, ${alpha.toFixed(3)})`;
      ctx.lineWidth = isEmphasized ? 1.05 : 0.72;
      ctx.stroke();
    }
  }

  private projectOrbits(bodies: readonly ProjectedBody[], camera: SpatialCamera, basis: CameraFrameBasis): void {
    for (const body of bodies) {
      const s = body.state;
      if (body.config.kind === 'star' || s.semiMajorAxis <= 0) continue;
      const key = `${s.semiMajorAxis}|${s.eccentricity}|${s.orbitalInclinationRad}|${s.ascendingNodeRad}|${s.argumentOfPeriapsisRad}`;
      let orbit = this.orbits.get(body.config.id);
      if (orbit?.key !== key) {
        const points = Array.from({ length: ORBIT_SEGMENTS + 1 }, (_, i) => computeEllipticalPosition(
          s.semiMajorAxis, s.eccentricity, (i / ORBIT_SEGMENTS) * TWO_PI,
          s.orbitalInclinationRad, s.ascendingNodeRad, s.argumentOfPeriapsisRad,
        ));
        orbit = { key, points, screen: new Float64Array(points.length * 3) };
        this.orbits.set(body.config.id, orbit);
      }
      for (let i = 0; i < orbit.points.length; i++) {
        const visible = camera.project(basis, orbit.points[i], this.projScratch);
        orbit.screen[i * 3] = this.projScratch.screenX;
        orbit.screen[i * 3 + 1] = this.projScratch.screenY;
        orbit.screen[i * 3 + 2] = visible ? this.projScratch.depth : NaN;
      }
    }
  }

  private drawPlanet(
    ctx: CanvasRenderingContext2D,
    body: ProjectedBody,
    basis: CameraFrameBasis,
    viewW: number,
    viewH: number,
    lodSet: PlanetLodSet | null,
    lighting: LightingConfig,
    style: PlanetOverviewStyle,
    hovered: boolean,
    showAxis: boolean,
    surfaceDetail: SurfaceDetailConfig,
    viewportBody: boolean,
    focused: boolean,
  ): void {
    const { screenX: cx, screenY: cy, radiusPx: r, state, sunDirCamera, lodTier } = body;
    const atmoHex = style.atmosphereColor ?? '#9BB4D8';
    const [ar, ag, ab] = parseHexRgb(atmoHex);
    const glowInt = clamp(style.glowIntensity ?? 0.65, 0, 2);
    const glowExt = clamp(style.glowExtent ?? 1.0, 0.4, 2.5);
    const atmoDens = clamp(style.atmosphereDensity ?? 0.45, 0, 1);

    // Developer-only raw land-water classification inspection mode (zero terrain, lighting, or glow!)
    if (surfaceDetail.showGeoMask && lodSet) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TWO_PI);
      ctx.save();
      ctx.clip();
      ctx.fillStyle = '#18202B';
      ctx.fillRect(cx - r - 1, cy - r - 1, (r + 1) * 2, (r + 1) * 2);
      const bodyToCam = computeBodyToCameraMatrix(state.bodyToWorld, basis.worldToCam);
      this.projector.setMatrix(
        bodyToCam.m00, bodyToCam.m01, bodyToCam.m02,
        bodyToCam.m10, bodyToCam.m11, bodyToCam.m12,
        bodyToCam.m20, bodyToCam.m21, bodyToCam.m22,
      );
      const world = lodSet.high;
      this.drawGeoLayer(ctx, world.land, '#9A8C80', cx, cy, r, viewW, viewH, false);
      if (world.inlandWater.length > 0) {
        this.drawGeoLayer(ctx, world.inlandWater, '#18202B', cx, cy, r, viewW, viewH, false);
      }
      if (world.lakeIslands.length > 0) {
        this.drawGeoLayer(ctx, world.lakeIslands, '#9A8C80', cx, cy, r, viewW, viewH, false);
      }
      ctx.restore();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TWO_PI);
      ctx.strokeStyle = 'rgba(200, 210, 224, 0.45)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
      return;
    }

    ctx.save();

    // 1. Subtle planetary atmospheric glow (improves visibility against #0D1016 without looking like a star).
    if (glowInt > 0.01) {
      const distScale = r < 10 ? 1.8 + 0.9 * glowExt : 1.0 + 0.34 * glowExt;
      const outerR = Math.max(r + 4.5, r * distScale);
      const sunBoost = sunDirCamera.z > 0 ? 1.0 : 0.8;
      // Offset glow gently toward sunward limb so atmosphere remains physically motivated.
      const gx = cx + sunDirCamera.x * Math.min(r * 0.22, 12);
      const gy = cy - sunDirCamera.y * Math.min(r * 0.22, 12);

      // Keep overview distant planets subtly legible yet restrained relative to xensenx.
      const distantBoost = r < 8 ? 1.35 : r < 22 ? 1.08 : 0.82;
      const baseAlpha = clamp(0.18 * glowInt * distantBoost * sunBoost, 0, 0.34);

      const gg = ctx.createRadialGradient(gx, gy, Math.max(0, r * 0.78), cx, cy, outerR);
      gg.addColorStop(0, `rgba(${ar}, ${ag}, ${ab}, ${baseAlpha.toFixed(3)})`);
      gg.addColorStop(0.45, `rgba(${ar}, ${ag}, ${ab}, ${(baseAlpha * 0.42).toFixed(3)})`);
      gg.addColorStop(1, `rgba(${ar}, ${ag}, ${ab}, 0)`);
      ctx.fillStyle = gg;
      ctx.beginPath();
      ctx.arc(cx, cy, outerR, 0, TWO_PI);
      ctx.fill();
    }

    // Optional hover highlight ring when browsing from distance.
    if (hovered) {
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(10, r + 5.5), 0, TWO_PI);
      ctx.strokeStyle = `rgba(${ar}, ${ag}, ${ab}, 0.54)`;
      ctx.lineWidth = 1.05;
      ctx.stroke();
    }

    // Clip all surface layers strictly to the planet sphere disk.
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TWO_PI);
    ctx.save();
    ctx.clip();

    // Base unlit ocean albedo.
    ctx.fillStyle = style.oceanColor;
    ctx.fillRect(cx - r - 1, cy - r - 1, (r + 1) * 2, (r + 1) * 2);

    const bodyToCam = computeBodyToCameraMatrix(state.bodyToWorld, basis.worldToCam);
    const detailedClose = Boolean(style.hasDetailedSurface) && lodSet !== null && r >= 18 && lodTier >= 1;
    const atlas = detailedClose
      ? this.surfaceRenderer.prepare(body.config.id, lodSet.high, style, state.sunDirectionBody, focused ? 10000 + r : r)
      : null;

    const driftDays = style.cloudDriftDays ?? 18;
    const driftRad =
      driftDays > 0 ? ((state.timestampUtcMs / 86_400_000) / driftDays) * TWO_PI : 0;

    // Activate viewport-aligned multiscale tile cache for regional & close exploration.
    const useViewportDetail = atlas && viewportBody
      ? this.surfaceRenderer.prepareViewportSurface(
          body.config.id,
          atlas,
          style,
          surfaceDetail,
          cx,
          cy,
          r,
          viewW,
          viewH,
          bodyToCam,
          sunDirCamera,
          driftRad,
        )
      : false;

    // 2. Subtle body-fixed deep-ocean bathymetry & geography-derived coastal shelves.
    if (atlas) {
      if (useViewportDetail) {
        this.surfaceRenderer.drawViewportOcean(ctx);
      } else {
        this.surfaceRenderer.drawOceanDetail(ctx, cx, cy, r, bodyToCam, atlas, style, driftRad);
      }
    }

    // 3. Vector geography layers (LOD 1 simplified / LOD 2 complete unmodified).
    if (lodSet && lodTier >= 1) {
      const world = lodTier === 2 ? lodSet.high : lodSet.mid;
      this.projector.setMatrix(
        bodyToCam.m00,
        bodyToCam.m01,
        bodyToCam.m02,
        bodyToCam.m10,
        bodyToCam.m11,
        bodyToCam.m12,
        bodyToCam.m20,
        bodyToCam.m21,
        bodyToCam.m22,
      );

      // Fallback vector coastal shelf only when no SDF atlas is active.
      if (!atlas && style.shallowOceanColor && r >= 18) {
        this.drawCoastalShelf(ctx, world.land, style.shallowOceanColor, cx, cy, r, viewW, viewH);
      }

      const drawCoastline = lodTier === 2 && r >= 38;
      // Draw primary land polygons + clipped cached terrestrial biomes, mountains & polar ice.
      const hasLand = this.buildGeoPath(ctx, world.land, cx, cy, r, viewW, viewH);
      if (hasLand) {
        ctx.fillStyle = style.landColor;
        ctx.fill();
        if (atlas) {
          ctx.save();
          ctx.clip();
          if (useViewportDetail) {
            this.surfaceRenderer.drawViewportLand(ctx);
          } else {
            this.surfaceRenderer.drawLandDetail(ctx, cx, cy, r, bodyToCam, atlas, style, driftRad);
          }
          ctx.restore();
        }
        if (drawCoastline) {
          ctx.strokeStyle = atlas ? 'rgba(22, 42, 54, 0.24)' : 'rgba(214, 228, 242, 0.16)';
          ctx.lineWidth = atlas ? 0.65 : 0.55;
          ctx.stroke();
        }
      }

      if (world.inlandWater.length > 0) {
        const isVolc = style.surfaceProfile === 'volcanic';
        const isGlac = style.surfaceProfile === 'glacial';
        const isAbys = style.surfaceProfile === 'abyssal';
        const isAlien = style.surfaceProfile === 'alien';
        const lakeColor = atlas
          ? (isVolc ? '#251F22' : isGlac ? '#1C4B68' : isAbys ? '#135159' : isAlien ? '#1B4752' : '#1F5370')
          : style.oceanColor;
        const rimColor = isVolc
          ? (style.mineralColor ?? '#9C6244')
          : isGlac
          ? (style.plainsColor ?? '#83BACD')
          : isAbys
          ? undefined
          : style.shallowOceanColor;
        if (rimColor && r >= 34) {
          this.drawCoastalShelf(
            ctx,
            world.inlandWater,
            rimColor,
            cx,
            cy,
            r,
            viewW,
            viewH,
            atlas ? 0.38 : 0.5,
          );
        }
        this.drawGeoLayer(
          ctx,
          world.inlandWater,
          lakeColor,
          cx,
          cy,
          r,
          viewW,
          viewH,
          drawCoastline,
        );
      }

      if (lodTier === 2 && world.lakeIslands.length > 0) {
        const hasLi = this.buildGeoPath(ctx, world.lakeIslands, cx, cy, r, viewW, viewH);
        if (hasLi) {
          ctx.fillStyle = style.landColor;
          ctx.fill();
          if (atlas) {
            ctx.save();
            ctx.clip();
            if (useViewportDetail) {
              this.surfaceRenderer.drawViewportLand(ctx);
            } else {
              this.surfaceRenderer.drawLandDetail(ctx, cx, cy, r, bodyToCam, atlas, style, driftRad);
            }
            ctx.restore();
          }
          if (drawCoastline) {
            ctx.strokeStyle = atlas ? 'rgba(22, 42, 54, 0.24)' : 'rgba(214, 228, 242, 0.16)';
            ctx.lineWidth = 0.55;
            ctx.stroke();
          }
        }
      }
    }

    // 4. Optional sparse filamentary drifting clouds (shaded naturally by the sun pass right below).
    if (atlas && (style.cloudOpacity ?? 0) > 0.015) {
      if (useViewportDetail) {
        this.surfaceRenderer.drawViewportClouds(ctx, style);
      } else {
        this.surfaceRenderer.drawClouds(ctx, cx, cy, r, bodyToCam, atlas, style, driftRad);
      }
    }

    // 5. Unified analytic directional illumination + atmospheric limb scattering + ocean glint.
    const atmoTintRgba = `rgba(${ar}, ${ag}, ${ab}, ${(0.42 + 0.36 * atmoDens).toFixed(3)})`;
    this.lightingShader.apply(ctx, cx, cy, r, sunDirCamera, lighting, atmoTintRgba, {
      nightAmbientOverride: style.nightVisibility,
      atmosphereDensity: atmoDens,
      reflectivity: style.surfaceReflectivity,
      highlightScale: style.sunHighlightScale,
    });

    // 5b. Localized emissive volcanic lava (fissures, caldera vents) visible softly on night side!
    if (atlas && style.surfaceProfile === 'volcanic') {
      const pulse = 0.92 + 0.08 * Math.sin((state.timestampUtcMs / 86_400_000) * TWO_PI * 16);
      if (useViewportDetail) {
        this.surfaceRenderer.drawViewportEmissive(ctx, pulse, style);
      } else {
        this.surfaceRenderer.drawEmissiveDetail(ctx, cx, cy, r, bodyToCam, atlas, style, driftRad, pulse);
      }
    }

    // Optional developer overlay showing active cube-sphere detail tiles
    if (surfaceDetail.showTiles && useViewportDetail) {
      this.surfaceRenderer.drawTileOverlay(ctx, body.config.id, cx, cy, r, bodyToCam);
    }

    ctx.restore(); // end sphere clip

    // 6. Subtle tinted horizon edge so night hemispheres remain cleanly separated from #0D1016.
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TWO_PI);
    const rimAlpha = hovered ? 0.62 : r < 14 ? 0.44 : 0.28 + 0.12 * atmoDens;
    ctx.strokeStyle = `rgba(${ar}, ${ag}, ${ab}, ${rimAlpha.toFixed(3)})`;
    ctx.lineWidth = hovered ? 1.15 : r > 40 ? 1.0 : 0.78;
    ctx.stroke();

    if (showAxis) {
      this.drawPolarAxisIndicator(ctx, cx, cy, r, state.northPoleWorld, basis);
    }

    ctx.restore();
  }

  private buildGeoPath(
    ctx: CanvasRenderingContext2D,
    polys: readonly PreparedPolygon[],
    cx: number,
    cy: number,
    radius: number,
    viewW: number,
    viewH: number,
  ): boolean {
    ctx.beginPath();
    let hasGeo = false;
    for (let i = 0; i < polys.length; i++) {
      if (this.projector.appendPolygonPath(ctx, polys[i], cx, cy, radius, viewW, viewH)) {
        hasGeo = true;
      }
    }
    return hasGeo;
  }

  /** Renders subtle layered shallow coastal water shelves around vector coastlines. */
  private drawCoastalShelf(
    ctx: CanvasRenderingContext2D,
    polys: readonly PreparedPolygon[],
    color: string,
    cx: number,
    cy: number,
    radius: number,
    viewW: number,
    viewH: number,
    scale = 1,
  ): void {
    const hasGeo = this.buildGeoPath(ctx, polys, cx, cy, radius, viewW, viewH);
    if (!hasGeo) return;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    const baseW = clamp(radius * 0.042 * scale, 1.4, 15);
    ctx.globalAlpha = 0.26;
    ctx.lineWidth = baseW;
    ctx.stroke();
    ctx.globalAlpha = 0.34;
    ctx.lineWidth = baseW * 0.45;
    ctx.stroke();
    ctx.restore();
  }

  private drawGeoLayer(
    ctx: CanvasRenderingContext2D,
    polys: readonly PreparedPolygon[],
    fillColor: string,
    cx: number,
    cy: number,
    radius: number,
    viewW: number,
    viewH: number,
    drawCoastline: boolean,
  ): void {
    ctx.beginPath();
    let hasGeo = false;
    for (let i = 0; i < polys.length; i++) {
      if (this.projector.appendPolygonPath(ctx, polys[i], cx, cy, radius, viewW, viewH)) {
        hasGeo = true;
      }
    }
    if (!hasGeo) return;
    ctx.fillStyle = fillColor;
    ctx.fill();
    if (drawCoastline) {
      ctx.strokeStyle = 'rgba(206, 218, 234, 0.16)';
      ctx.lineWidth = 0.55;
      ctx.stroke();
    }
  }

  /** Draws subtle North/South spin-axis tick stems without adding intrusive grids. */
  private drawPolarAxisIndicator(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    northPoleWorld: Vec3,
    basis: CameraFrameBasis,
  ): void {
    const pCam = mulMat3Vec3(basis.worldToCam, northPoleWorld);
    const dx = pCam.x;
    const dy = -pCam.y;
    const len2d = Math.hypot(dx, dy);
    if (len2d < 0.08) return;

    const rInner = radius * 1.03;
    const rOuter = radius * 1.17;
    const ux = dx / len2d;
    const uy = dy / len2d;

    ctx.save();
    ctx.strokeStyle = 'rgba(198, 214, 234, 0.36)';
    ctx.lineWidth = 1;
    // North stem
    ctx.beginPath();
    ctx.moveTo(cx + ux * rInner, cy + uy * rInner);
    ctx.lineTo(cx + ux * rOuter, cy + uy * rOuter);
    ctx.stroke();
    // South stem
    ctx.beginPath();
    ctx.moveTo(cx - ux * rInner, cy - uy * rInner);
    ctx.lineTo(cx - ux * rOuter, cy - uy * rOuter);
    ctx.stroke();

    // Subtle 'N' / 'S' glyph
    ctx.font = '500 10px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(210, 224, 240, 0.62)';
    const labelR = radius * 1.23;
    ctx.fillText('N', cx + ux * labelR, cy + uy * labelR);
    ctx.fillStyle = 'rgba(180, 196, 216, 0.42)';
    ctx.fillText('S', cx - ux * labelR, cy - uy * labelR);
    ctx.restore();
  }

  private layoutAndDrawLabels(
    ctx: CanvasRenderingContext2D,
    bodies: readonly ProjectedBody[],
    starBody: ProjectedBody | null,
    width: number,
    height: number,
    emphasizedId: string | null,
    fadeScale: number,
  ): PlacedLabel[] {
    if (fadeScale < 0.04) return [];

    const isCompact = width < 560;
    const baseFontSize = isCompact ? 10 : 11.2;
    const starFontSize = isCompact ? 11 : 12.2;
    const marginX = isCompact ? 8 : 14;
    const marginY = isCompact ? 10 : 14;

    const placed: PlacedLabel[] = [];
    const occupied: LabelRect[] = [];

    if (starBody && starBody.inViewport) {
      const sp = starBody.radiusPx * (isCompact ? 1.08 : 1.22);
      occupied.push({
        x: starBody.screenX - sp,
        y: starBody.screenY - sp,
        w: sp * 2,
        h: sp * 2,
      });
    }

    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (!b.inViewport || b.config.kind === 'star') continue;
      occupied.push({
        x: b.screenX - b.radiusPx - 3,
        y: b.screenY - b.radiusPx - 3,
        w: (b.radiusPx + 3) * 2,
        h: (b.radiusPx + 3) * 2,
      });
    }

    const order = bodies
      .filter((b) => b.inViewport)
      .sort((a, b) => {
        if (a.config.kind === 'star') return -1;
        if (b.config.kind === 'star') return 1;
        if (a.config.id === emphasizedId) return -1;
        if (b.config.id === emphasizedId) return 1;
        return a.cameraDist - b.cameraDist;
      });

    for (let i = 0; i < order.length; i++) {
      const b = order[i];
      // Fade label out cleanly once a planet fills a large part of the screen.
      const sizeFade = clamp(1 - (b.radiusPx - 85) / 110, 0, 1);
      const alpha = fadeScale * sizeFade;
      if (alpha < 0.04) continue;

      const isStar = b.config.kind === 'star';
      const emphasized = b.config.id === emphasizedId;
      const fontSize = isStar ? starFontSize : baseFontSize;
      const fontWeight = isStar || emphasized ? '600' : '500';
      ctx.font = `${fontWeight} ${fontSize}px ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;

      const text = b.config.name;
      const w = Math.ceil(ctx.measureText(text).width);
      const h = Math.ceil(fontSize + 3);

      const gap = isStar ? (isCompact ? 10 : 16) : isCompact ? 8 : 12;
      const cands = [
        { cx: b.screenX, by: b.screenY + b.radiusPx + gap + fontSize * 0.7 },
        { cx: b.screenX, by: b.screenY - b.radiusPx - gap * 0.7 },
        { cx: b.screenX + b.radiusPx + w * 0.5 + 7, by: b.screenY + fontSize * 0.35 },
        { cx: b.screenX - b.radiusPx - w * 0.5 - 7, by: b.screenY + fontSize * 0.35 },
        { cx: b.screenX, by: b.screenY + b.radiusPx + gap + fontSize * 2.1 },
        { cx: b.screenX, by: b.screenY - b.radiusPx - gap * 0.7 - fontSize * 1.4 },
        { cx: b.screenX, by: b.screenY - b.radiusPx - gap * 0.7 - fontSize * 2.8 },
      ];

      let chosenRect: LabelRect | null = null;
      let chosenX = b.screenX;
      let chosenY = cands[0].by;

      for (let c = 0; c < cands.length; c++) {
        const minCx = marginX + w * 0.5;
        const maxCx = Math.max(minCx, width - marginX - w * 0.5);
        const cx = clamp(cands[c].cx, minCx, maxCx);
        const by = clamp(cands[c].by, marginY + fontSize, height - marginY);
        const rect: LabelRect = { x: cx - w * 0.5, y: by - fontSize, w, h };
        if (!overlapsAny(rect, occupied)) {
          chosenRect = rect;
          chosenX = cx;
          chosenY = by;
          break;
        }
      }

      if (!chosenRect) {
        // Pick whichever candidate clears the star disk vertically instead of landing on top of it.
        const fallbackIdx = starBody && b.screenY < starBody.screenY ? 5 : 4;
        const fb = cands[fallbackIdx];
        const minCx = marginX + w * 0.5;
        const maxCx = Math.max(minCx, width - marginX - w * 0.5);
        chosenX = clamp(fb.cx, minCx, maxCx);
        chosenY = clamp(fb.by, marginY + fontSize, height - marginY);
        chosenRect = { x: chosenX - w * 0.5, y: chosenY - fontSize, w, h };
      }

      occupied.push(chosenRect);
      placed.push({ id: b.config.id, text, x: chosenX, y: chosenY, rect: chosenRect, isStar, emphasized, alpha });
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.shadowColor = 'rgba(6, 8, 12, 0.94)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 1;

    for (let i = 0; i < placed.length; i++) {
      const lbl = placed[i];
      const fontSize = lbl.isStar ? starFontSize : baseFontSize;
      const fontWeight = lbl.isStar || lbl.emphasized ? '600' : '500';
      ctx.font = `${fontWeight} ${fontSize}px ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;

      if (lbl.isStar) {
        ctx.fillStyle = `rgba(250, 218, 162, ${((lbl.emphasized ? 0.98 : 0.86) * lbl.alpha).toFixed(3)})`;
      } else if (lbl.emphasized) {
        ctx.fillStyle = `rgba(240, 246, 255, ${(0.98 * lbl.alpha).toFixed(3)})`;
      } else {
        ctx.fillStyle = `rgba(202, 214, 230, ${(0.76 * lbl.alpha).toFixed(3)})`;
      }
      ctx.fillText(lbl.text, lbl.x, lbl.y);
    }

    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    return placed;
  }
}

function overlapsAny(rect: LabelRect, others: readonly LabelRect[]): boolean {
  const padX = 5;
  const padY = 3;
  for (let i = 0; i < others.length; i++) {
    const o = others[i];
    if (
      rect.x - padX < o.x + o.w &&
      rect.x + rect.w + padX > o.x &&
      rect.y - padY < o.y + o.h &&
      rect.y + rect.h + padY > o.y
    ) {
      return true;
    }
  }
  return false;
}

function parseHexRgb(hex: string): readonly [number, number, number] {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
      : clean;
  const num = parseInt(full, 16);
  if (!Number.isFinite(num)) return [160, 185, 220];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}
