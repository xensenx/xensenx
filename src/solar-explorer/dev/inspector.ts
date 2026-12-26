import {
  DEFAULT_SOLAR_CONFIG,
  SOLAR_REFERENCE_EPOCH_UTC_MS,
} from '../engine/solar/index.js';
import { DEG_TO_RAD, RAD_TO_DEG, SECONDS_PER_DAY } from '../engine/solar/orbit-math.js';
import type {
  SolarSystemController,
  BodyTuningOverride,
  CelestialBodyConfig,
  PlanetVisualOverride,
  SolarSystemStateSnapshot,
  SolarTuningOverrides,
  TravelEasing,
} from '../engine/solar/types.js';

import markup from './inspector.html?raw';
import styles from './inspector.css?raw';

export function mountDevInspector(root: HTMLElement, solar: SolarSystemController) {
  root.innerHTML = markup;
  const style = document.createElement('style');
  style.textContent = styles;
  root.appendChild(style);
  const el = <T extends HTMLElement>(id: string): T | null => root.querySelector<T>('#' + id);
  let disposed = false;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  const devToggle = el<HTMLButtonElement>('dev-toggle');
  const devClose = el<HTMLButtonElement>('dev-close');
  const devPanel = el('dev-panel');
  const devSelectBody = el<HTMLSelectElement>('dev-select-body');
  const devBtnFit = el<HTMLButtonElement>('dev-btn-fit');
  const devBtnTravel = el<HTMLButtonElement>('dev-btn-travel');
  const devBtnResetAll = el<HTMLButtonElement>('dev-btn-reset-all');
  const devBtnResetCam = el<HTMLButtonElement>('dev-btn-reset-cam');
  const devBtnCopyJson = el<HTMLButtonElement>('dev-btn-copy-json');
  const devBtnDlJson = el<HTMLButtonElement>('dev-btn-dl-json');

  const devTravelMs = el<HTMLInputElement>('dev-travel-ms');
  const devTravelMsVal = el('dev-travel-ms-val');
  const devTravelEase = el<HTMLSelectElement>('dev-travel-ease');

  const devCamAz = el<HTMLInputElement>('dev-cam-az');
  const devCamAzVal = el('dev-cam-az-val');
  const devCamEl = el<HTMLInputElement>('dev-cam-el');
  const devCamElVal = el('dev-cam-el-val');
  const devCamDist = el<HTMLInputElement>('dev-cam-dist');
  const devCamDistVal = el('dev-cam-dist-val');
  const devCamFov = el<HTMLInputElement>('dev-cam-fov');
  const devCamFovVal = el('dev-cam-fov-val');
  const devRotSens = el<HTMLInputElement>('dev-rot-sens');
  const devRotSensVal = el('dev-rot-sens-val');
  const devPanSens = el<HTMLInputElement>('dev-pan-sens');
  const devPanSensVal = el('dev-pan-sens-val');
  const devZoomSens = el<HTMLInputElement>('dev-zoom-sens');
  const devZoomSensVal = el('dev-zoom-sens-val');
  const devScaleAdapt = el<HTMLInputElement>('dev-scale-adapt');
  const devScaleAdaptVal = el('dev-scale-adapt-val');
  const devNavInertia = el<HTMLInputElement>('dev-nav-inertia');
  const devNavInertiaVal = el('dev-nav-inertia-val');
  const devNavGizmos = el<HTMLInputElement>('dev-nav-gizmos');
  const devExpFree = el<HTMLInputElement>('dev-exp-free');

  const devLightSun = el<HTMLInputElement>('dev-light-sun');
  const devLightSunVal = el('dev-light-sun-val');
  const devLightAmb = el<HTMLInputElement>('dev-light-amb');
  const devLightAmbVal = el('dev-light-amb-val');
  const devLightSoft = el<HTMLInputElement>('dev-light-soft');
  const devLightSoftVal = el('dev-light-soft-val');
  const devLightLimb = el<HTMLInputElement>('dev-light-limb');
  const devLightLimbVal = el('dev-light-limb-val');

  const devStarBright = el<HTMLInputElement>('dev-star-bright');
  const devStarBrightVal = el('dev-star-bright-val');
  const devStarTemp = el<HTMLInputElement>('dev-star-temp');
  const devStarTempVal = el('dev-star-temp-val');
  const devStarContrast = el<HTMLInputElement>('dev-star-contrast');
  const devStarContrastVal = el('dev-star-contrast-val');
  const devStarGran = el<HTMLInputElement>('dev-star-gran');
  const devStarGranVal = el('dev-star-gran-val');
  const devStarLd = el<HTMLInputElement>('dev-star-ld');
  const devStarLdVal = el('dev-star-ld-val');
  const devStarCInt = el<HTMLInputElement>('dev-star-cint');
  const devStarCIntVal = el('dev-star-cint-val');
  const devStarCExt = el<HTMLInputElement>('dev-star-cext');
  const devStarCExtVal = el('dev-star-cext-val');
  const devStarAct = el<HTMLInputElement>('dev-star-act');
  const devStarActVal = el('dev-star-act-val');
  const devStarRot = el<HTMLInputElement>('dev-star-rot');
  const devStarRotVal = el('dev-star-rot-val');
  const devStarEvo = el<HTMLInputElement>('dev-star-evo');
  const devStarEvoVal = el('dev-star-evo-val');
  const devBtnResetStar = el<HTMLButtonElement>('dev-btn-reset-star');
  const devOrbitVis = el<HTMLInputElement>('dev-orbit-vis');
  const devOrbitOp = el<HTMLInputElement>('dev-orbit-op');
  const devOrbitOpVal = el('dev-orbit-op-val');
  const devSfDens = el<HTMLInputElement>('dev-sf-dens');
  const devSfDensVal = el('dev-sf-dens-val');
  const devSfBright = el<HTMLInputElement>('dev-sf-bright');
  const devSfBrightVal = el('dev-sf-bright-val');
  const devSfGalV = el<HTMLInputElement>('dev-sf-galv');
  const devSfGalVVal = el('dev-sf-galv-val');
  const devSfGalW = el<HTMLInputElement>('dev-sf-galw');
  const devSfGalWVal = el('dev-sf-galw-val');
  const devSfDist = el<HTMLInputElement>('dev-sf-dist');
  const devSfDistVal = el('dev-sf-dist-val');

  const devSimToggle = el<HTMLInputElement>('dev-sim-toggle');
  const devSimDate = el<HTMLInputElement>('dev-sim-date');
  const devDayOffset = el<HTMLInputElement>('dev-day-offset');
  const devDayOffsetVal = el('dev-day-offset-val');
  const devHourOffset = el<HTMLInputElement>('dev-hour-offset');
  const devHourOffsetVal = el('dev-hour-offset-val');

  const devBodyTitle = el('dev-body-title');
  const devAxisVis = el<HTMLInputElement>('dev-axis-vis');
  const devOrbitFields = el('dev-orbit-fields');
  const devBodyRadius = el<HTMLInputElement>('dev-body-radius');
  const devBodyRadiusVal = el('dev-body-radius-val');
  const devBodyA = el<HTMLInputElement>('dev-body-a');
  const devBodyAVal = el('dev-body-a-val');
  const devBodyE = el<HTMLInputElement>('dev-body-e');
  const devBodyEVal = el('dev-body-e-val');
  const devBodyInc = el<HTMLInputElement>('dev-body-inc');
  const devBodyIncVal = el('dev-body-inc-val');
  const devBodyNode = el<HTMLInputElement>('dev-body-node');
  const devBodyNodeVal = el('dev-body-node-val');
  const devBodyArgp = el<HTMLInputElement>('dev-body-argp');
  const devBodyArgpVal = el('dev-body-argp-val');
  const devBodyPeriod = el<HTMLInputElement>('dev-body-period');
  const devBodyPeriodVal = el('dev-body-period-val');
  const devBodyPhase = el<HTMLInputElement>('dev-body-phase');
  const devBodyPhaseVal = el('dev-body-phase-val');
  const devBodySpin = el<HTMLInputElement>('dev-body-spin');
  const devBodySpinVal = el('dev-body-spin-val');
  const devBodyTilt = el<HTMLInputElement>('dev-body-tilt');
  const devBodyTiltVal = el('dev-body-tilt-val');

  const devVisualFields = el('dev-visual-fields');
  const devVisLand = el<HTMLInputElement>('dev-vis-land');
  const devVisLowland = el<HTMLInputElement>('dev-vis-lowland');
  const devVisPlains = el<HTMLInputElement>('dev-vis-plains');
  const devVisHighland = el<HTMLInputElement>('dev-vis-highland');
  const devVisIceCol = el<HTMLInputElement>('dev-vis-icecol');
  const devVisOcean = el<HTMLInputElement>('dev-vis-ocean');
  const devVisShallow = el<HTMLInputElement>('dev-vis-shallow');
  const devVisAtmo = el<HTMLInputElement>('dev-vis-atmo');
  const devVisGlowI = el<HTMLInputElement>('dev-vis-glowi');
  const devVisGlowIVal = el('dev-vis-glowi-val');
  const devVisGlowE = el<HTMLInputElement>('dev-vis-glowe');
  const devVisGlowEVal = el('dev-vis-glowe-val');
  const devVisAtmoD = el<HTMLInputElement>('dev-vis-atmod');
  const devVisAtmoDVal = el('dev-vis-atmod-val');
  const devVisNight = el<HTMLInputElement>('dev-vis-night');
  const devVisNightVal = el('dev-vis-night-val');
  const devVisRefl = el<HTMLInputElement>('dev-vis-refl');
  const devVisReflVal = el('dev-vis-refl-val');
  const devVisVeg = el<HTMLInputElement>('dev-vis-veg');
  const devVisVegVal = el('dev-vis-veg-val');
  const devVisMtnD = el<HTMLInputElement>('dev-vis-mtnd');
  const devVisMtnDVal = el('dev-vis-mtnd-val');
  const devVisMtnI = el<HTMLInputElement>('dev-vis-mtni');
  const devVisMtnIVal = el('dev-vis-mtni-val');
  const devVisTCon = el<HTMLInputElement>('dev-vis-tcon');
  const devVisTConVal = el('dev-vis-tcon-val');
  const devVisTerrain = el<HTMLInputElement>('dev-vis-terrain');
  const devVisTerrainVal = el('dev-vis-terrain-val');
  const devVisShelfW = el<HTMLInputElement>('dev-vis-shelfw');
  const devVisShelfWVal = el('dev-vis-shelfw-val');
  const devVisShelfI = el<HTMLInputElement>('dev-vis-shelfi');
  const devVisShelfIVal = el('dev-vis-shelfi-val');
  const devVisODepth = el<HTMLInputElement>('dev-vis-odepth');
  const devVisODepthVal = el('dev-vis-odepth-val');
  const devVisIce = el<HTMLInputElement>('dev-vis-ice');
  const devVisIceVal = el('dev-vis-ice-val');
  const devVisSnowE = el<HTMLInputElement>('dev-vis-snowe');
  const devVisSnowEVal = el('dev-vis-snowe-val');
  const devVisCOp = el<HTMLInputElement>('dev-vis-cop');
  const devVisCOpVal = el('dev-vis-cop-val');
  const devVisCCov = el<HTMLInputElement>('dev-vis-ccov');
  const devVisCCovVal = el('dev-vis-ccov-val');
  const devVisCScale = el<HTMLInputElement>('dev-vis-cscale');
  const devVisCScaleVal = el('dev-vis-cscale-val');
  const devVisCDrift = el<HTMLInputElement>('dev-vis-cdrift');
  const devVisCDriftVal = el('dev-vis-cdrift-val');
  const devVolcanicFields = el('dev-volcanic-fields');
  const devVisMineral = el<HTMLInputElement>('dev-vis-mineral');
  const devVisSulfur = el<HTMLInputElement>('dev-vis-sulfur');
  const devVisLava = el<HTMLInputElement>('dev-vis-lava');
  const devVisMinCov = el<HTMLInputElement>('dev-vis-mincov');
  const devVisMinCovVal = el('dev-vis-mincov-val');
  const devVisCraterD = el<HTMLInputElement>('dev-vis-craterd');
  const devVisCraterDVal = el('dev-vis-craterd-val');
  const devVisCraterS = el<HTMLInputElement>('dev-vis-craters');
  const devVisCraterSVal = el('dev-vis-craters-val');
  const devVisFrac = el<HTMLInputElement>('dev-vis-frac');
  const devVisFracVal = el('dev-vis-frac-val');
  const devVisVAct = el<HTMLInputElement>('dev-vis-vact');
  const devVisVActVal = el('dev-vis-vact-val');
  const devVisLavaC = el<HTMLInputElement>('dev-vis-lavac');
  const devVisLavaCVal = el('dev-vis-lavac-val');
  const devVisLavaE = el<HTMLInputElement>('dev-vis-lavae');
  const devVisLavaEVal = el('dev-vis-lavae-val');
  const devVisBRough = el<HTMLInputElement>('dev-vis-brough');
  const devVisBRoughVal = el('dev-vis-brough-val');
  const devVisBRefl = el<HTMLInputElement>('dev-vis-brefl');
  const devVisBReflVal = el('dev-vis-brefl-val');
  const devVisCRelief = el<HTMLInputElement>('dev-vis-crelief');
  const devVisCReliefVal = el('dev-vis-crelief-val');
  const devVisBMin = el<HTMLInputElement>('dev-vis-bmin');
  const devVisBMinVal = el('dev-vis-bmin-val');
  const devVisBWidth = el<HTMLInputElement>('dev-vis-bwidth');
  const devVisBWidthVal = el('dev-vis-bwidth-val');
  const devSdGeoMask = el<HTMLInputElement>('dev-sd-geomask');
  const devGlacialFields = el('dev-glacial-fields');
  const devVisSnowCov = el<HTMLInputElement>('dev-vis-snowcov');
  const devVisSnowCovVal = el('dev-vis-snowcov-val');
  const devVisGlacCov = el<HTMLInputElement>('dev-vis-glaccov');
  const devVisGlacCovVal = el('dev-vis-glaccov-val');
  const devVisIFracD = el<HTMLInputElement>('dev-vis-ifracd');
  const devVisIFracDVal = el('dev-vis-ifracd-val');
  const devVisIFracS = el<HTMLInputElement>('dev-vis-ifracs');
  const devVisIFracSVal = el('dev-vis-ifracs-val');
  const devVisOIR = el<HTMLInputElement>('dev-vis-oir');
  const devVisOIRVal = el('dev-vis-oir-val');
  const devVisIR = el<HTMLInputElement>('dev-vis-ir');
  const devVisIRVal = el('dev-vis-ir-val');
  const devVisGCRelief = el<HTMLInputElement>('dev-vis-gcrelief');
  const devVisGCReliefVal = el('dev-vis-gcrelief-val');
  const devAbyssalFields = el('dev-abyssal-fields');
  const devVisOBright = el<HTMLInputElement>('dev-vis-obright');
  const devVisOBrightVal = el('dev-vis-obright-val');
  const devVisAbyss = el<HTMLInputElement>('dev-vis-abyss');
  const devVisAbyssVal = el('dev-vis-abyss-val');
  const devVisDarkCov = el<HTMLInputElement>('dev-vis-darkcov');
  const devVisDarkCovVal = el('dev-vis-darkcov-val');
  const devVisDSoft = el<HTMLInputElement>('dev-vis-dsoft');
  const devVisDSoftVal = el('dev-vis-dsoft-val');
  const devVisClarity = el<HTMLInputElement>('dev-vis-clarity');
  const devVisClarityVal = el('dev-vis-clarity-val');
  const devVisSubVis = el<HTMLInputElement>('dev-vis-subvis');
  const devVisSubVisVal = el('dev-vis-subvis-val');
  const devVisWSmooth = el<HTMLInputElement>('dev-vis-wsmooth');
  const devVisWSmoothVal = el('dev-vis-wsmooth-val');
  const devVisCurr = el<HTMLInputElement>('dev-vis-curr');
  const devVisCurrVal = el('dev-vis-curr-val');
  const devVisWScale = el<HTMLInputElement>('dev-vis-wscale');
  const devVisWScaleVal = el('dev-vis-wscale-val');
  const devVisWDens = el<HTMLInputElement>('dev-vis-wdens');
  const devVisWDensVal = el('dev-vis-wdens-val');
  const devVisWAmp = el<HTMLInputElement>('dev-vis-wamp');
  const devVisWAmpVal = el('dev-vis-wamp-val');
  const devVisWSpd = el<HTMLInputElement>('dev-vis-wspd');
  const devVisWSpdVal = el('dev-vis-wspd-val');
  const devVisMBright = el<HTMLInputElement>('dev-vis-mbright');
  const devVisMBrightVal = el('dev-vis-mbright-val');
  const devVisMRScale = el<HTMLInputElement>('dev-vis-mrscale');
  const devVisMRScaleVal = el('dev-vis-mrscale-val');
  const devVisMElev = el<HTMLInputElement>('dev-vis-melev');
  const devVisMElevVal = el('dev-vis-melev-val');
  const devVisMRSharp = el<HTMLInputElement>('dev-vis-mrsharp');
  const devVisMRSharpVal = el('dev-vis-mrsharp-val');
  const devVisVDepth = el<HTMLInputElement>('dev-vis-vdepth');
  const devVisVDepthVal = el('dev-vis-vdepth-val');
  const devVisGShad = el<HTMLInputElement>('dev-vis-gshad');
  const devVisGShadVal = el('dev-vis-gshad-val');
  const devVisPlat = el<HTMLInputElement>('dev-vis-plat');
  const devVisPlatVal = el('dev-vis-plat-val');
  const devVisCCliff = el<HTMLInputElement>('dev-vis-ccliff');
  const devVisCCliffVal = el('dev-vis-ccliff-val');
  const devVisEros = el<HTMLInputElement>('dev-vis-eros');
  const devVisErosVal = el('dev-vis-eros-val');
  const devVisFGeo = el<HTMLInputElement>('dev-vis-fgeo');
  const devVisFGeoVal = el('dev-vis-fgeo-val');
  const devVisACRel = el<HTMLInputElement>('dev-vis-acrel');
  const devVisACRelVal = el('dev-vis-acrel-val');
  const devVisCRough = el<HTMLInputElement>('dev-vis-crough');
  const devVisCRoughVal = el('dev-vis-crough-val');
  const devVisCElong = el<HTMLInputElement>('dev-vis-celong');
  const devVisCElongVal = el('dev-vis-celong-val');
  const devVisCCol = el<HTMLInputElement>('dev-vis-ccol');
  const devVisCStreak = el<HTMLInputElement>('dev-vis-cstreak');
  const devVisCStreakVal = el('dev-vis-cstreak-val');
  const devBtnResetVis = el<HTMLButtonElement>('dev-btn-reset-vis');

  const devSdMaxLvl = el<HTMLSelectElement>('dev-sd-maxlvl');
  const devSdReg = el<HTMLInputElement>('dev-sd-reg');
  const devSdRegVal = el('dev-sd-reg-val');
  const devSdFine = el<HTMLInputElement>('dev-sd-fine');
  const devSdFineVal = el('dev-sd-fine-val');
  const devSdRt = el<HTMLInputElement>('dev-sd-rt');
  const devSdRtVal = el('dev-sd-rt-val');
  const devSdCt = el<HTMLInputElement>('dev-sd-ct');
  const devSdCtVal = el('dev-sd-ct-val');
  const devSdBudget = el<HTMLInputElement>('dev-sd-budget');
  const devSdBudgetVal = el('dev-sd-budget-val');
  const devSdTiles = el<HTMLInputElement>('dev-sd-tiles');

  const devLodMid = el<HTMLInputElement>('dev-lod-mid');
  const devLodMidVal = el('dev-lod-mid-val');
  const devLodHigh = el<HTMLInputElement>('dev-lod-high');
  const devLodHighVal = el('dev-lod-high-val');
  const devReadout = el('dev-readout');

  const config = DEFAULT_SOLAR_CONFIG;
  let selectedDevBodyId = config.bodies[5]?.id ?? config.bodies[0].id; // Default to WebXReader in dev panel
  function getBodyConfig(id: string): CelestialBodyConfig {
    return config.bodies.find((b) => b.id === id) ?? config.bodies[0];
  }

  function populateDevSelect(): void {
    if (!devSelectBody) return;
    devSelectBody.innerHTML = '';
    for (const body of config.bodies) {
      const opt = document.createElement('option');
      opt.value = body.id;
      opt.textContent =
        body.kind === 'star' ? `${body.name} (Star)` : `${body.orbitalOrder}. ${body.name}`;
      if (body.id === selectedDevBodyId) opt.selected = true;
      devSelectBody.appendChild(opt);
    }
  }

  function toDatetimeLocalUtc(utcMs: number): string {
    const d = new Date(utcMs);
    const pad = (n: number): string => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  }

  function syncDevControls(snap: SolarSystemStateSnapshot): void {
    const ov = solar.getOverrides();

    const tMs = ov.travel?.durationMs ?? config.travel.durationMs;
    if (devTravelMs) devTravelMs.value = String(tMs);
    if (devTravelMsVal) devTravelMsVal.textContent = String(tMs);
    if (devTravelEase) devTravelEase.value = ov.travel?.easing ?? config.travel.easing;

    if (devCamAz) devCamAz.value = String(Math.round(snap.camera.azimuthDeg));
    if (devCamAzVal) devCamAzVal.textContent = `${Math.round(snap.camera.azimuthDeg)}°`;
    if (devCamEl) devCamEl.value = String(Math.round(snap.camera.elevationDeg));
    if (devCamElVal) devCamElVal.textContent = `${Math.round(snap.camera.elevationDeg)}°`;
    if (devCamDist) devCamDist.value = snap.camera.distanceFromOrigin.toFixed(1);
    if (devCamDistVal) devCamDistVal.textContent = snap.camera.distanceFromOrigin.toFixed(1);
    if (devCamFov) devCamFov.value = String(Math.round(snap.camera.fovDeg));
    if (devCamFovVal) devCamFovVal.textContent = `${Math.round(snap.camera.fovDeg)}°`;

    const rSens = ov.rotationSensitivity ?? 1.0;
    const pSens = ov.panSensitivity ?? 1.0;
    const zSens = ov.zoomSensitivity ?? 1.0;
    const sAdapt = ov.scaleAdaptation ?? 1.0;
    const nIn = ov.inertiaDecaySeconds ?? 0.26;
    if (devRotSens) devRotSens.value = String(rSens);
    if (devRotSensVal) devRotSensVal.textContent = `${rSens.toFixed(2)}×`;
    if (devPanSens) devPanSens.value = String(pSens);
    if (devPanSensVal) devPanSensVal.textContent = `${pSens.toFixed(2)}×`;
    if (devZoomSens) devZoomSens.value = String(zSens);
    if (devZoomSensVal) devZoomSensVal.textContent = `${zSens.toFixed(2)}×`;
    if (devScaleAdapt) devScaleAdapt.value = String(sAdapt);
    if (devScaleAdaptVal) devScaleAdaptVal.textContent = sAdapt.toFixed(2);
    if (devNavInertia) devNavInertia.value = String(nIn);
    if (devNavInertiaVal) devNavInertiaVal.textContent = nIn.toFixed(2);
    if (devNavGizmos) devNavGizmos.checked = Boolean(ov.showNavGizmos);
    if (devExpFree) devExpFree.checked = Boolean(ov.experimentalFreeCamera);

    const sunI = ov.lighting?.sunIntensity ?? config.lighting.sunIntensity;
    const amb = ov.lighting?.nightAmbient ?? config.lighting.nightAmbient;
    const soft = ov.lighting?.terminatorSoftness ?? config.lighting.terminatorSoftness;
    const limb = ov.lighting?.limbGlow ?? config.lighting.limbGlow;
    if (devLightSun) devLightSun.value = String(sunI);
    if (devLightSunVal) devLightSunVal.textContent = sunI.toFixed(2);
    if (devLightAmb) devLightAmb.value = String(amb);
    if (devLightAmbVal) devLightAmbVal.textContent = amb.toFixed(2);
    if (devLightSoft) devLightSoft.value = String(soft);
    if (devLightSoftVal) devLightSoftVal.textContent = soft.toFixed(2);
    if (devLightLimb) devLightLimb.value = String(limb);
    if (devLightLimbVal) devLightLimbVal.textContent = limb.toFixed(2);

    const sb = ov.star?.brightness ?? config.star.brightness;
    const sTemp = ov.star?.colorTemp ?? config.star.colorTemp;
    const sCon = ov.star?.contrast ?? config.star.contrast;
    const sg = ov.star?.granulation ?? config.star.granulation;
    const sLd = ov.star?.limbDarkening ?? config.star.limbDarkening;
    const sCi = ov.star?.coronaIntensity ?? config.star.coronaIntensity;
    const sCe = ov.star?.coronaExtent ?? config.star.coronaExtent;
    const sAct = ov.star?.activity ?? config.star.activity;
    const sRotDays = (ov.star?.rotationPeriodSeconds ?? config.star.rotationPeriodSeconds) / SECONDS_PER_DAY;
    const sEvo = ov.star?.evolutionSpeed ?? config.star.evolutionSpeed;

    if (devStarBright) devStarBright.value = String(sb);
    if (devStarBrightVal) devStarBrightVal.textContent = sb.toFixed(2);
    if (devStarTemp) devStarTemp.value = String(sTemp);
    if (devStarTempVal) devStarTempVal.textContent = sTemp.toFixed(2);
    if (devStarContrast) devStarContrast.value = String(sCon);
    if (devStarContrastVal) devStarContrastVal.textContent = sCon.toFixed(2);
    if (devStarGran) devStarGran.value = String(sg);
    if (devStarGranVal) devStarGranVal.textContent = sg.toFixed(2);
    if (devStarLd) devStarLd.value = String(sLd);
    if (devStarLdVal) devStarLdVal.textContent = sLd.toFixed(2);
    if (devStarCInt) devStarCInt.value = String(sCi);
    if (devStarCIntVal) devStarCIntVal.textContent = sCi.toFixed(2);
    if (devStarCExt) devStarCExt.value = String(sCe);
    if (devStarCExtVal) devStarCExtVal.textContent = sCe.toFixed(2);
    if (devStarAct) devStarAct.value = String(sAct);
    if (devStarActVal) devStarActVal.textContent = sAct.toFixed(2);
    if (devStarRot) devStarRot.value = sRotDays.toFixed(1);
    if (devStarRotVal) devStarRotVal.textContent = `${sRotDays.toFixed(1)}d`;
    if (devStarEvo) devStarEvo.value = String(sEvo);
    if (devStarEvoVal) devStarEvoVal.textContent = sEvo.toFixed(2);

    const oVis = ov.orbitPaths?.visible ?? config.orbitPaths.visible;
    const oOp = ov.orbitPaths?.opacity ?? config.orbitPaths.opacity;
    if (devOrbitVis) devOrbitVis.checked = oVis;
    if (devOrbitOp) devOrbitOp.value = String(oOp);
    if (devOrbitOpVal) devOrbitOpVal.textContent = oOp.toFixed(2);

    const sfD = ov.starfield?.density ?? config.starfield.density;
    const sfB = ov.starfield?.brightness ?? config.starfield.brightness;
    const sfGv = ov.starfield?.galacticVisibility ?? config.starfield.galacticVisibility ?? 0.72;
    const sfGw = ov.starfield?.galacticWidth ?? config.starfield.galacticWidth ?? 1.0;
    const sfDo = ov.starfield?.distantObjectsVisibility ?? config.starfield.distantObjectsVisibility ?? 0.75;
    if (devSfDens) devSfDens.value = String(sfD);
    if (devSfDensVal) devSfDensVal.textContent = sfD.toFixed(2);
    if (devSfBright) devSfBright.value = String(sfB);
    if (devSfBrightVal) devSfBrightVal.textContent = sfB.toFixed(2);
    if (devSfGalV) devSfGalV.value = String(sfGv);
    if (devSfGalVVal) devSfGalVVal.textContent = sfGv.toFixed(2);
    if (devSfGalW) devSfGalW.value = String(sfGw);
    if (devSfGalWVal) devSfGalWVal.textContent = sfGw.toFixed(2);
    if (devSfDist) devSfDist.value = String(sfDo);
    if (devSfDistVal) devSfDistVal.textContent = sfDo.toFixed(2);

    const simActive = ov.simulatedUtcMs != null;
    if (devSimToggle) devSimToggle.checked = simActive;
    if (devSimDate) {
      devSimDate.value = toDatetimeLocalUtc(snap.timestampUtcMs);
      devSimDate.disabled = !simActive;
    }
    const totalDays = (snap.timestampUtcMs - SOLAR_REFERENCE_EPOCH_UTC_MS) / (SECONDS_PER_DAY * 1000);
    const wholeDays = Math.floor(totalDays);
    const hours = (totalDays - wholeDays) * 24;
    if (devDayOffset) devDayOffset.value = String(Math.max(-365, Math.min(730, wholeDays)));
    if (devDayOffsetVal) devDayOffsetVal.textContent = `${wholeDays}d`;
    if (devHourOffset) devHourOffset.value = String(hours);
    if (devHourOffsetVal) devHourOffsetVal.textContent = `${hours.toFixed(1)}h`;

    if (snap.focusedBodyId) selectedDevBodyId = snap.focusedBodyId;
    if (devSelectBody) devSelectBody.value = selectedDevBodyId;
    if (devAxisVis) devAxisVis.checked = Boolean(ov.showAxisIndicator);

    const cfg = getBodyConfig(selectedDevBodyId);
    const bov = ov.bodies?.[cfg.id];
    const st = snap.bodies.find((b) => b.id === cfg.id);

    if (devBodyTitle) {
      devBodyTitle.textContent = cfg.kind === 'star' ? `${cfg.name} (Star)` : `${cfg.name} (${cfg.datasetId})`;
    }
    if (devOrbitFields) devOrbitFields.hidden = cfg.kind === 'star';

    const rPct = Math.round((bov?.relativeRadius ?? cfg.relativeRadius) * 100);
    if (devBodyRadius) devBodyRadius.value = String(rPct);
    if (devBodyRadiusVal) devBodyRadiusVal.textContent = `${rPct}%`;

    const a = bov?.semiMajorAxis ?? cfg.semiMajorAxis;
    const e = bov?.eccentricity ?? cfg.eccentricity;
    const inc = bov?.orbitalInclinationDeg ?? cfg.orbitalInclinationDeg;
    const node = bov?.ascendingNodeDeg ?? cfg.ascendingNodeDeg;
    const argp = bov?.argumentOfPeriapsisDeg ?? cfg.argumentOfPeriapsisDeg;
    const pDays = Math.round((bov?.orbitalPeriodSeconds ?? cfg.orbitalPeriodSeconds) / SECONDS_PER_DAY);
    const m0 = Math.round((bov?.initialOrbitalPhaseRad ?? cfg.initialOrbitalPhaseRad) * RAD_TO_DEG);
    const sp0 = Math.round((bov?.initialSpinPhaseRad ?? cfg.initialSpinPhaseRad) * RAD_TO_DEG);
    const tilt = bov?.axialTiltDeg ?? cfg.axialTiltDeg;

    if (devBodyA) devBodyA.value = String(a);
    if (devBodyAVal) devBodyAVal.textContent = a.toFixed(1);
    if (devBodyE) devBodyE.value = String(e);
    if (devBodyEVal) devBodyEVal.textContent = e.toFixed(2);
    if (devBodyInc) devBodyInc.value = String(inc);
    if (devBodyIncVal) devBodyIncVal.textContent = `${inc.toFixed(1)}°`;
    if (devBodyNode) devBodyNode.value = String(node);
    if (devBodyNodeVal) devBodyNodeVal.textContent = `${Math.round(node)}°`;
    if (devBodyArgp) devBodyArgp.value = String(argp);
    if (devBodyArgpVal) devBodyArgpVal.textContent = `${Math.round(argp)}°`;
    if (devBodyPeriod) devBodyPeriod.value = String(pDays);
    if (devBodyPeriodVal) devBodyPeriodVal.textContent = `${pDays}d`;
    if (devBodyPhase) devBodyPhase.value = String(m0);
    if (devBodyPhaseVal) devBodyPhaseVal.textContent = `${m0}°`;
    if (devBodySpin) devBodySpin.value = String(sp0);
    if (devBodySpinVal) devBodySpinVal.textContent = `${sp0}°`;
    if (devBodyTilt) devBodyTilt.value = String(tilt);
    if (devBodyTiltVal) devBodyTiltVal.textContent = `${tilt.toFixed(1)}°`;

    if (devVisualFields) {
      devVisualFields.hidden = cfg.kind === 'star';
      if (cfg.kind === 'planet') {
        const vs = { ...cfg.overviewStyle, ...(bov?.visual ?? {}) };
        if (devVisLand) devVisLand.value = vs.landColor;
        if (devVisLowland) devVisLowland.value = vs.lowlandColor ?? '#647E68';
        if (devVisPlains) devVisPlains.value = vs.plainsColor ?? '#929C79';
        if (devVisHighland) devVisHighland.value = vs.highlandColor ?? '#8B8175';
        if (devVisIceCol) devVisIceCol.value = vs.polarIceColor ?? '#DCE8EF';
        if (devVisOcean) devVisOcean.value = vs.oceanColor;
        if (devVisShallow) devVisShallow.value = vs.shallowOceanColor ?? '#397F91';
        if (devVisAtmo) devVisAtmo.value = vs.atmosphereColor ?? '#8CAEFF';
        const gi = vs.glowIntensity ?? 0.7;
        const ge = vs.glowExtent ?? 1.0;
        const ad = vs.atmosphereDensity ?? 0.45;
        const nv = vs.nightVisibility ?? 0.24;
        const rf = vs.surfaceReflectivity ?? 0.14;
        const vg = vs.vegetationCoverage ?? 0.64;
        const md = vs.mountainDensity ?? 0.85;
        const mi = vs.mountainIntensity ?? 0.92;
        const tc = vs.terrainContrast ?? 1.05;
        const td = vs.terrainDetail ?? 0;
        const sw = vs.coastalShelfWidth ?? 1.0;
        const si = vs.coastalShelfIntensity ?? 0.82;
        const od = vs.oceanDepthVariation ?? 0.85;
        const ic = vs.polarIceCoverage ?? 0;
        const se = vs.snowElevation ?? 0.72;
        const co = vs.cloudOpacity ?? 0;
        const cc = vs.cloudCoverage ?? 0;
        const cs = vs.cloudScale ?? 1.0;
        const cd = vs.cloudDriftDays ?? 18;
        if (devVisGlowI) devVisGlowI.value = String(gi);
        if (devVisGlowIVal) devVisGlowIVal.textContent = gi.toFixed(2);
        if (devVisGlowE) devVisGlowE.value = String(ge);
        if (devVisGlowEVal) devVisGlowEVal.textContent = ge.toFixed(2);
        if (devVisAtmoD) devVisAtmoD.value = String(ad);
        if (devVisAtmoDVal) devVisAtmoDVal.textContent = ad.toFixed(2);
        if (devVisNight) devVisNight.value = String(nv);
        if (devVisNightVal) devVisNightVal.textContent = nv.toFixed(2);
        if (devVisRefl) devVisRefl.value = String(rf);
        if (devVisReflVal) devVisReflVal.textContent = rf.toFixed(2);
        if (devVisVeg) devVisVeg.value = String(vg);
        if (devVisVegVal) devVisVegVal.textContent = vg.toFixed(2);
        if (devVisMtnD) devVisMtnD.value = String(md);
        if (devVisMtnDVal) devVisMtnDVal.textContent = md.toFixed(2);
        if (devVisMtnI) devVisMtnI.value = String(mi);
        if (devVisMtnIVal) devVisMtnIVal.textContent = mi.toFixed(2);
        if (devVisTCon) devVisTCon.value = String(tc);
        if (devVisTConVal) devVisTConVal.textContent = tc.toFixed(2);
        if (devVisTerrain) devVisTerrain.value = String(td);
        if (devVisTerrainVal) devVisTerrainVal.textContent = td.toFixed(2);
        if (devVisShelfW) devVisShelfW.value = String(sw);
        if (devVisShelfWVal) devVisShelfWVal.textContent = sw.toFixed(2);
        if (devVisShelfI) devVisShelfI.value = String(si);
        if (devVisShelfIVal) devVisShelfIVal.textContent = si.toFixed(2);
        if (devVisODepth) devVisODepth.value = String(od);
        if (devVisODepthVal) devVisODepthVal.textContent = od.toFixed(2);
        if (devVisIce) devVisIce.value = String(ic);
        if (devVisIceVal) devVisIceVal.textContent = ic.toFixed(2);
        if (devVisSnowE) devVisSnowE.value = String(se);
        if (devVisSnowEVal) devVisSnowEVal.textContent = se.toFixed(2);
        if (devVisCOp) devVisCOp.value = String(co);
        if (devVisCOpVal) devVisCOpVal.textContent = co.toFixed(2);
        if (devVisCCov) devVisCCov.value = String(cc);
        if (devVisCCovVal) devVisCCovVal.textContent = cc.toFixed(2);
        if (devVisCScale) devVisCScale.value = String(cs);
        if (devVisCScaleVal) devVisCScaleVal.textContent = cs.toFixed(2);
        if (devVisCDrift) devVisCDrift.value = String(cd);
        if (devVisCDriftVal) devVisCDriftVal.textContent = `${Math.round(cd)}d`;
        if (devVolcanicFields) {
          const isVolc = vs.surfaceProfile === 'volcanic';
          devVolcanicFields.hidden = !isVolc;
          if (isVolc) {
            if (devVisMineral) devVisMineral.value = vs.mineralColor ?? '#9C6244';
            if (devVisSulfur) devVisSulfur.value = vs.sulfurColor ?? '#B39A58';
            if (devVisLava) devVisLava.value = vs.lavaColor ?? '#E87328';
            const mc = vs.mineralCoverage ?? 0.52;
            const crd = vs.craterDensity ?? 0.92;
            const crs = vs.craterSize ?? 1.0;
            const fr = vs.fractureIntensity ?? 0.95;
            const va = vs.volcanicActivity ?? 0.82;
            const lc = vs.lavaCoverage ?? 0.34;
            const le = vs.lavaEmissive ?? 0.92;
            if (devVisMinCov) devVisMinCov.value = String(mc);
            if (devVisMinCovVal) devVisMinCovVal.textContent = mc.toFixed(2);
            if (devVisCraterD) devVisCraterD.value = String(crd);
            if (devVisCraterDVal) devVisCraterDVal.textContent = crd.toFixed(2);
            if (devVisCraterS) devVisCraterS.value = String(crs);
            if (devVisCraterSVal) devVisCraterSVal.textContent = crs.toFixed(2);
            if (devVisFrac) devVisFrac.value = String(fr);
            if (devVisFracVal) devVisFracVal.textContent = fr.toFixed(2);
            if (devVisVAct) devVisVAct.value = String(va);
            if (devVisVActVal) devVisVActVal.textContent = va.toFixed(2);
            if (devVisLavaC) devVisLavaC.value = String(lc);
            if (devVisLavaCVal) devVisLavaCVal.textContent = lc.toFixed(2);
            if (devVisLavaE) devVisLavaE.value = String(le);
            if (devVisLavaEVal) devVisLavaEVal.textContent = le.toFixed(2);
            const brg = vs.basinRoughness ?? 0.22;
            const brf = vs.basinReflectivity ?? 0.48;
            const crl = vs.continentalRelief ?? 1.12;
            const bmn = vs.basinMineral ?? 0.22;
            const bwd = vs.boundaryWidth ?? 0.032;
            if (devVisBRough) devVisBRough.value = String(brg);
            if (devVisBRoughVal) devVisBRoughVal.textContent = brg.toFixed(2);
            if (devVisBRefl) devVisBRefl.value = String(brf);
            if (devVisBReflVal) devVisBReflVal.textContent = brf.toFixed(2);
            if (devVisCRelief) devVisCRelief.value = String(crl);
            if (devVisCReliefVal) devVisCReliefVal.textContent = crl.toFixed(2);
            if (devVisBMin) devVisBMin.value = String(bmn);
            if (devVisBMinVal) devVisBMinVal.textContent = bmn.toFixed(2);
            if (devVisBWidth) devVisBWidth.value = String(bwd);
            if (devVisBWidthVal) devVisBWidthVal.textContent = bwd.toFixed(3);
            if (devSdGeoMask) devSdGeoMask.checked = Boolean(ov.surfaceDetail?.showGeoMask);
          }
        }
        if (devGlacialFields) {
          const isGlac = vs.surfaceProfile === 'glacial';
          devGlacialFields.hidden = !isGlac;
          if (isGlac) {
            const sc = vs.snowCoverage ?? 0.56;
            const gc = vs.glacierCoverage ?? 0.54;
            const ifd = vs.iceFractureDensity ?? 0.95;
            const ifs = vs.iceFractureScale ?? 1.0;
            const oir = vs.oceanIceRoughness ?? 0.28;
            const ir = vs.iceReflectivity ?? 0.44;
            const gcr = vs.continentalRelief ?? 1.14;
            if (devVisSnowCov) devVisSnowCov.value = String(sc);
            if (devVisSnowCovVal) devVisSnowCovVal.textContent = sc.toFixed(2);
            if (devVisGlacCov) devVisGlacCov.value = String(gc);
            if (devVisGlacCovVal) devVisGlacCovVal.textContent = gc.toFixed(2);
            if (devVisIFracD) devVisIFracD.value = String(ifd);
            if (devVisIFracDVal) devVisIFracDVal.textContent = ifd.toFixed(2);
            if (devVisIFracS) devVisIFracS.value = String(ifs);
            if (devVisIFracSVal) devVisIFracSVal.textContent = ifs.toFixed(2);
            if (devVisOIR) devVisOIR.value = String(oir);
            if (devVisOIRVal) devVisOIRVal.textContent = oir.toFixed(2);
            if (devVisIR) devVisIR.value = String(ir);
            if (devVisIRVal) devVisIRVal.textContent = ir.toFixed(2);
            if (devVisGCRelief) devVisGCRelief.value = String(gcr);
            if (devVisGCReliefVal) devVisGCReliefVal.textContent = gcr.toFixed(2);
          }
        }
        if (devAbyssalFields) {
          const isAbys = vs.surfaceProfile === 'abyssal';
          devAbyssalFields.hidden = !isAbys;
          if (isAbys) {
            const ob = vs.oceanBrightness ?? 0.96;
            const dc = vs.oceanDepthContrast ?? 0.92;
            const dk = vs.darkOceanCoverage ?? 0.52;
            const ds = vs.oceanDepthSoftness ?? 0.92;
            const csk = vs.cloudStreakIntensity ?? 1.24;
            const cl = vs.waterClarity ?? 0.24;
            const sv = vs.submergedVisibility ?? 0.14;
            const sm = vs.waterSmoothness ?? 0.86;
            const cu = vs.oceanCurrentIntensity ?? 0.40;
            const ws = vs.waveScale ?? 0.90;
            const wd = vs.waveDensity ?? 0.68;
            const wa = vs.waveAmplitude ?? 0.48;
            const wp = vs.waveSpeed ?? 0.28;
            const mb = vs.mountainBrightness ?? 0.96;
            const ms = vs.mountainRangeScale ?? 1.0;
            const me = vs.mountainElevation ?? 0.96;
            const mr = vs.mountainRidgeSharpness ?? 0.82;
            const vd = vs.valleyDepth ?? 0.82;
            const gs = vs.geologicalShadow ?? 0.68;
            const pl = vs.plateauCoverage ?? 0.46;
            const cc = vs.coastalCliffIntensity ?? 0.88;
            const er = vs.erosionIntensity ?? 0.74;
            const fg = vs.fineGeoIntensity ?? 0.58;
            const ar = vs.continentalRelief ?? 0.88;
            const cr = vs.continentalRoughness ?? 0.76;
            const ce = vs.cloudElongation ?? 1.78;
            if (devVisOBright) devVisOBright.value = String(ob);
            if (devVisOBrightVal) devVisOBrightVal.textContent = ob.toFixed(2);
            if (devVisAbyss) devVisAbyss.value = String(dc);
            if (devVisAbyssVal) devVisAbyssVal.textContent = dc.toFixed(2);
            if (devVisDarkCov) devVisDarkCov.value = String(dk);
            if (devVisDarkCovVal) devVisDarkCovVal.textContent = dk.toFixed(2);
            if (devVisDSoft) devVisDSoft.value = String(ds);
            if (devVisDSoftVal) devVisDSoftVal.textContent = ds.toFixed(2);
            if (devVisClarity) devVisClarity.value = String(cl);
            if (devVisClarityVal) devVisClarityVal.textContent = cl.toFixed(2);
            if (devVisSubVis) devVisSubVis.value = String(sv);
            if (devVisSubVisVal) devVisSubVisVal.textContent = sv.toFixed(2);
            if (devVisWSmooth) devVisWSmooth.value = String(sm);
            if (devVisWSmoothVal) devVisWSmoothVal.textContent = sm.toFixed(2);
            if (devVisCurr) devVisCurr.value = String(cu);
            if (devVisCurrVal) devVisCurrVal.textContent = cu.toFixed(2);
            if (devVisWScale) devVisWScale.value = String(ws);
            if (devVisWScaleVal) devVisWScaleVal.textContent = ws.toFixed(2);
            if (devVisWDens) devVisWDens.value = String(wd);
            if (devVisWDensVal) devVisWDensVal.textContent = wd.toFixed(2);
            if (devVisWAmp) devVisWAmp.value = String(wa);
            if (devVisWAmpVal) devVisWAmpVal.textContent = wa.toFixed(2);
            if (devVisWSpd) devVisWSpd.value = String(wp);
            if (devVisWSpdVal) devVisWSpdVal.textContent = wp.toFixed(2);
            if (devVisMBright) devVisMBright.value = String(mb);
            if (devVisMBrightVal) devVisMBrightVal.textContent = mb.toFixed(2);
            if (devVisMRScale) devVisMRScale.value = String(ms);
            if (devVisMRScaleVal) devVisMRScaleVal.textContent = ms.toFixed(2);
            if (devVisMElev) devVisMElev.value = String(me);
            if (devVisMElevVal) devVisMElevVal.textContent = me.toFixed(2);
            if (devVisMRSharp) devVisMRSharp.value = String(mr);
            if (devVisMRSharpVal) devVisMRSharpVal.textContent = mr.toFixed(2);
            if (devVisVDepth) devVisVDepth.value = String(vd);
            if (devVisVDepthVal) devVisVDepthVal.textContent = vd.toFixed(2);
            if (devVisGShad) devVisGShad.value = String(gs);
            if (devVisGShadVal) devVisGShadVal.textContent = gs.toFixed(2);
            if (devVisPlat) devVisPlat.value = String(pl);
            if (devVisPlatVal) devVisPlatVal.textContent = pl.toFixed(2);
            if (devVisCCliff) devVisCCliff.value = String(cc);
            if (devVisCCliffVal) devVisCCliffVal.textContent = cc.toFixed(2);
            if (devVisEros) devVisEros.value = String(er);
            if (devVisErosVal) devVisErosVal.textContent = er.toFixed(2);
            if (devVisFGeo) devVisFGeo.value = String(fg);
            if (devVisFGeoVal) devVisFGeoVal.textContent = fg.toFixed(2);
            if (devVisACRel) devVisACRel.value = String(ar);
            if (devVisACRelVal) devVisACRelVal.textContent = ar.toFixed(2);
            if (devVisCRough) devVisCRough.value = String(cr);
            if (devVisCRoughVal) devVisCRoughVal.textContent = cr.toFixed(2);
            if (devVisCElong) devVisCElong.value = String(ce);
            if (devVisCElongVal) devVisCElongVal.textContent = ce.toFixed(2);
            if (devVisCCol) devVisCCol.value = vs.cloudColor ?? '#A6B2B7';
            if (devVisCStreak) devVisCStreak.value = String(csk);
            if (devVisCStreakVal) devVisCStreakVal.textContent = csk.toFixed(2);
          }
        }
      }
    }

    const sd = ov.surfaceDetail ?? {};
    const sdMax = sd.maxLevel ?? 2;
    const sdRt = sd.regionalThresholdPx ?? 210;
    const sdCt = sd.closeThresholdPx ?? 480;
    const sdB = sd.cacheBudgetMB ?? 6;
    const sdT = Boolean(sd.showTiles);
    if (devSdMaxLvl) devSdMaxLvl.value = String(sdMax);
    if (devSdRt) devSdRt.value = String(sdRt);
    if (devSdRtVal) devSdRtVal.textContent = String(sdRt);
    if (devSdCt) devSdCt.value = String(sdCt);
    if (devSdCtVal) devSdCtVal.textContent = String(sdCt);
    if (devSdBudget) devSdBudget.value = String(sdB);
    if (devSdBudgetVal) devSdBudgetVal.textContent = String(sdB);
    if (devSdTiles) devSdTiles.checked = sdT;
    const bodyVis = ov.bodies?.[selectedDevBodyId]?.visual;
    const baseVis = getBodyConfig(selectedDevBodyId).overviewStyle;
    const regVal = bodyVis?.regionalDetail ?? baseVis.regionalDetail ?? 1.0;
    const fineVal = bodyVis?.fineDetail ?? baseVis.fineDetail ?? 1.0;
    if (devSdReg) devSdReg.value = String(regVal);
    if (devSdRegVal) devSdRegVal.textContent = regVal.toFixed(2);
    if (devSdFine) devSdFine.value = String(fineVal);
    if (devSdFineVal) devSdFineVal.textContent = fineVal.toFixed(2);

    const lm = ov.lod?.midThresholdPx ?? config.lod.midThresholdPx;
    const lh = ov.lod?.highThresholdPx ?? config.lod.highThresholdPx;
    if (devLodMid) devLodMid.value = String(lm);
    if (devLodMidVal) devLodMidVal.textContent = lm.toFixed(1);
    if (devLodHigh) devLodHigh.value = String(lh);
    if (devLodHighVal) devLodHighVal.textContent = String(Math.round(lh));

    if (devReadout && st) {
      const p = snap.camera.position;
      const pv = snap.camera.pivot;
      const sunCam = solar.getSunDirectionCamera(cfg.id);
      const pd = snap.pointerDiag;
      const lines = [
        `mode: ${snap.navigationMode}  pivotSrc: ${snap.pivotSource}  ${snap.lastFrameMs.toFixed(2)}ms`,
        `pos: [${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}]`,
        `piv: [${pv.x.toFixed(1)}, ${pv.y.toFixed(1)}, ${pv.z.toFixed(1)}] d=${snap.distanceToPivot.toFixed(1)}`,
        `sel: ${snap.selectedBodyId ?? 'none'}  trk: ${snap.trackedBodyId ?? 'none'}`,
        `distSel: ${snap.distanceToSelected !== null ? snap.distanceToSelected.toFixed(2) : '-'}`,
        `ori: az=${snap.camera.azimuthDeg.toFixed(1)}° el=${snap.camera.elevationDeg.toFixed(1)}° fov=${snap.camera.fovDeg.toFixed(0)}°`,
        `UTC: ${new Date(snap.timestampUtcMs).toISOString().slice(0, 19)}Z${snap.isSimulatedTime ? ' (sim)' : ''}`,
        `body: ${cfg.name} a=${st.semiMajorAxis.toFixed(1)} e=${st.eccentricity.toFixed(2)} r=${st.heliocentricDistance.toFixed(2)}`,
      ];
      if (pd) {
        lines.push(
          `ptr: ${pd.hitSource}${pd.hitBodyId ? `(${pd.hitBodyId})` : ''} d=${pd.refDepth.toFixed(1)} step=${pd.lastStepDist.toFixed(2)}`,
        );
      }
      if (sunCam && cfg.kind === 'planet') {
        lines.push(`sunCam: [${sunCam.x.toFixed(2)}, ${sunCam.y.toFixed(2)}, ${sunCam.z.toFixed(2)}]`);
      }
      if (snap.surfaceDiag) {
        const sd = snap.surfaceDiag;
        lines.push(
          `surf: L${sd.activeLevel} (${sd.refineStage} ${sd.refineProgressPct}%) ${sd.blitSize}`,
          `tiles: vis=${sd.visibleTiles} cache=${sd.cachedTiles} (${sd.cacheMemoryKB}/${sd.cacheBudgetKB}KB) pend=${sd.pendingTiles}`,
          `cost: tile=${sd.lastTileGenMs.toFixed(2)}ms refine=${sd.lastRefineMs.toFixed(2)}ms`,
        );
      }
      devReadout.textContent = lines.join('\n');
    }
  }

  function patchOverrides(mutate: (ov: SolarTuningOverrides) => void): void {
    const ov = solar.getOverrides();
    mutate(ov);
    solar.setOverrides(ov);
  }

  function patchBody(patch: BodyTuningOverride): void {
    patchOverrides((ov) => {
      ov.bodies = { ...(ov.bodies ?? {}) };
      ov.bodies[selectedDevBodyId] = { ...(ov.bodies[selectedDevBodyId] ?? {}), ...patch };
    });
  }

  function patchVisual(patch: PlanetVisualOverride): void {
    patchOverrides((ov) => {
      ov.bodies = { ...(ov.bodies ?? {}) };
      const cur = ov.bodies[selectedDevBodyId] ?? {};
      ov.bodies[selectedDevBodyId] = { ...cur, visual: { ...(cur.visual ?? {}), ...patch } };
    });
  }

  function setDevOpen(open: boolean): void {
    if (!devPanel || !devToggle) return;
    devPanel.hidden = !open;
    devToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) syncDevControls(solar.getState());
  }

  // Event bindings
  devExpFree?.addEventListener('change', () =>
    patchOverrides((ov) => { ov.experimentalFreeCamera = devExpFree.checked; }),
  );
  devRotSens?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.rotationSensitivity = Number(devRotSens.value); }),
  );
  devPanSens?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.panSensitivity = Number(devPanSens.value); }),
  );
  devZoomSens?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.zoomSensitivity = Number(devZoomSens.value); }),
  );
  devScaleAdapt?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.scaleAdaptation = Number(devScaleAdapt.value); }),
  );
  devNavInertia?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.inertiaDecaySeconds = Number(devNavInertia.value); }),
  );
  devNavGizmos?.addEventListener('change', () =>
    patchOverrides((ov) => { ov.showNavGizmos = devNavGizmos.checked; }),
  );
  devToggle?.addEventListener('click', () => setDevOpen(Boolean(devPanel?.hidden)));
  devClose?.addEventListener('click', () => setDevOpen(false));
  devSelectBody?.addEventListener('change', () => {
    selectedDevBodyId = devSelectBody.value;
    syncDevControls(solar.getState());
  });
  devBtnFit?.addEventListener('click', () => solar.fitSystem());
  devBtnTravel?.addEventListener('click', () => solar.focusBody(selectedDevBodyId));
  devBtnResetCam?.addEventListener('click', () => solar.resetCamera());
  devBtnResetAll?.addEventListener('click', () => solar.resetOverrides());

  devTravelMs?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.travel = { ...(ov.travel ?? {}), durationMs: Number(devTravelMs.value) }; }),
  );
  devTravelEase?.addEventListener('change', () =>
    patchOverrides((ov) => { ov.travel = { ...(ov.travel ?? {}), easing: devTravelEase.value as TravelEasing }; }),
  );

  devCamAz?.addEventListener('input', () => solar.setCameraView({ azimuthDeg: Number(devCamAz.value) }));
  devCamEl?.addEventListener('input', () => solar.setCameraView({ elevationDeg: Number(devCamEl.value) }));
  devCamDist?.addEventListener('input', () => solar.setCameraView({ distance: Number(devCamDist.value) }));
  devCamFov?.addEventListener('input', () => solar.setCameraView({ fovDeg: Number(devCamFov.value) }));

  devLightSun?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.lighting = { ...(ov.lighting ?? {}), sunIntensity: Number(devLightSun.value) }; }),
  );
  devLightAmb?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.lighting = { ...(ov.lighting ?? {}), nightAmbient: Number(devLightAmb.value) }; }),
  );
  devLightSoft?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.lighting = { ...(ov.lighting ?? {}), terminatorSoftness: Number(devLightSoft.value) }; }),
  );
  devLightLimb?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.lighting = { ...(ov.lighting ?? {}), limbGlow: Number(devLightLimb.value) }; }),
  );

  devStarBright?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.star = { ...(ov.star ?? {}), brightness: Number(devStarBright.value) }; }),
  );
  devStarTemp?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.star = { ...(ov.star ?? {}), colorTemp: Number(devStarTemp.value) }; }),
  );
  devStarContrast?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.star = { ...(ov.star ?? {}), contrast: Number(devStarContrast.value) }; }),
  );
  devStarGran?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.star = { ...(ov.star ?? {}), granulation: Number(devStarGran.value) }; }),
  );
  devStarLd?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.star = { ...(ov.star ?? {}), limbDarkening: Number(devStarLd.value) }; }),
  );
  devStarCInt?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.star = { ...(ov.star ?? {}), coronaIntensity: Number(devStarCInt.value) }; }),
  );
  devStarCExt?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.star = { ...(ov.star ?? {}), coronaExtent: Number(devStarCExt.value) }; }),
  );
  devStarAct?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.star = { ...(ov.star ?? {}), activity: Number(devStarAct.value) }; }),
  );
  devStarRot?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.star = { ...(ov.star ?? {}), rotationPeriodSeconds: Number(devStarRot.value) * SECONDS_PER_DAY }; }),
  );
  devStarEvo?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.star = { ...(ov.star ?? {}), evolutionSpeed: Number(devStarEvo.value) }; }),
  );
  devBtnResetStar?.addEventListener('click', () =>
    patchOverrides((ov) => { delete ov.star; }),
  );

  devOrbitVis?.addEventListener('change', () =>
    patchOverrides((ov) => { ov.orbitPaths = { ...(ov.orbitPaths ?? {}), visible: devOrbitVis.checked }; }),
  );
  devOrbitOp?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.orbitPaths = { ...(ov.orbitPaths ?? {}), opacity: Number(devOrbitOp.value) }; }),
  );

  devSfDens?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.starfield = { ...(ov.starfield ?? {}), density: Number(devSfDens.value) }; }),
  );
  devSfBright?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.starfield = { ...(ov.starfield ?? {}), brightness: Number(devSfBright.value) }; }),
  );
  devSfGalV?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.starfield = { ...(ov.starfield ?? {}), galacticVisibility: Number(devSfGalV.value) }; }),
  );
  devSfGalW?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.starfield = { ...(ov.starfield ?? {}), galacticWidth: Number(devSfGalW.value) }; }),
  );
  devSfDist?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.starfield = { ...(ov.starfield ?? {}), distantObjectsVisibility: Number(devSfDist.value) }; }),
  );

  devSimToggle?.addEventListener('change', () =>
    patchOverrides((ov) => { ov.simulatedUtcMs = devSimToggle.checked ? solar.getState().timestampUtcMs : null; }),
  );
  devSimDate?.addEventListener('change', () => {
    const parsed = Date.parse(`${devSimDate.value}Z`);
    if (Number.isFinite(parsed)) patchOverrides((ov) => { ov.simulatedUtcMs = parsed; });
  });
  const applyDayHour = (): void => {
    const days = Number(devDayOffset?.value ?? 0);
    const hours = Number(devHourOffset?.value ?? 0);
    patchOverrides((ov) => {
      ov.simulatedUtcMs = SOLAR_REFERENCE_EPOCH_UTC_MS + (days * 24 + hours) * 3600 * 1000;
    });
  };
  devDayOffset?.addEventListener('input', applyDayHour);
  devHourOffset?.addEventListener('input', applyDayHour);

  devAxisVis?.addEventListener('change', () =>
    patchOverrides((ov) => { ov.showAxisIndicator = devAxisVis.checked; }),
  );
  devBodyRadius?.addEventListener('input', () => patchBody({ relativeRadius: Number(devBodyRadius.value) / 100 }));
  devBodyA?.addEventListener('input', () => patchBody({ semiMajorAxis: Number(devBodyA.value) }));
  devBodyE?.addEventListener('input', () => patchBody({ eccentricity: Number(devBodyE.value) }));
  devBodyInc?.addEventListener('input', () => patchBody({ orbitalInclinationDeg: Number(devBodyInc.value) }));
  devBodyNode?.addEventListener('input', () => patchBody({ ascendingNodeDeg: Number(devBodyNode.value) }));
  devBodyArgp?.addEventListener('input', () => patchBody({ argumentOfPeriapsisDeg: Number(devBodyArgp.value) }));
  devBodyPeriod?.addEventListener('input', () => patchBody({ orbitalPeriodSeconds: Number(devBodyPeriod.value) * SECONDS_PER_DAY }));
  devBodyPhase?.addEventListener('input', () => patchBody({ initialOrbitalPhaseRad: Number(devBodyPhase.value) * DEG_TO_RAD }));
  devBodySpin?.addEventListener('input', () => patchBody({ initialSpinPhaseRad: Number(devBodySpin.value) * DEG_TO_RAD }));
  devBodyTilt?.addEventListener('input', () => patchBody({ axialTiltDeg: Number(devBodyTilt.value) }));

  devVisLand?.addEventListener('input', () => patchVisual({ landColor: devVisLand.value }));
  devVisLowland?.addEventListener('input', () => patchVisual({ lowlandColor: devVisLowland.value }));
  devVisPlains?.addEventListener('input', () => patchVisual({ plainsColor: devVisPlains.value }));
  devVisHighland?.addEventListener('input', () => patchVisual({ highlandColor: devVisHighland.value }));
  devVisIceCol?.addEventListener('input', () => patchVisual({ polarIceColor: devVisIceCol.value }));
  devVisOcean?.addEventListener('input', () => patchVisual({ oceanColor: devVisOcean.value }));
  devVisShallow?.addEventListener('input', () => patchVisual({ shallowOceanColor: devVisShallow.value }));
  devVisAtmo?.addEventListener('input', () => patchVisual({ atmosphereColor: devVisAtmo.value }));
  devVisGlowI?.addEventListener('input', () => patchVisual({ glowIntensity: Number(devVisGlowI.value) }));
  devVisGlowE?.addEventListener('input', () => patchVisual({ glowExtent: Number(devVisGlowE.value) }));
  devVisAtmoD?.addEventListener('input', () => patchVisual({ atmosphereDensity: Number(devVisAtmoD.value) }));
  devVisNight?.addEventListener('input', () => patchVisual({ nightVisibility: Number(devVisNight.value) }));
  devVisRefl?.addEventListener('input', () => patchVisual({ surfaceReflectivity: Number(devVisRefl.value) }));
  devVisVeg?.addEventListener('input', () => patchVisual({ vegetationCoverage: Number(devVisVeg.value) }));
  devVisMtnD?.addEventListener('input', () => patchVisual({ mountainDensity: Number(devVisMtnD.value) }));
  devVisMtnI?.addEventListener('input', () => patchVisual({ mountainIntensity: Number(devVisMtnI.value) }));
  devVisTCon?.addEventListener('input', () => patchVisual({ terrainContrast: Number(devVisTCon.value) }));
  devVisTerrain?.addEventListener('input', () => patchVisual({ terrainDetail: Number(devVisTerrain.value) }));
  devVisShelfW?.addEventListener('input', () => patchVisual({ coastalShelfWidth: Number(devVisShelfW.value) }));
  devVisShelfI?.addEventListener('input', () => patchVisual({ coastalShelfIntensity: Number(devVisShelfI.value) }));
  devVisODepth?.addEventListener('input', () => patchVisual({ oceanDepthVariation: Number(devVisODepth.value) }));
  devVisIce?.addEventListener('input', () => patchVisual({ polarIceCoverage: Number(devVisIce.value) }));
  devVisSnowE?.addEventListener('input', () => patchVisual({ snowElevation: Number(devVisSnowE.value) }));
  devVisCOp?.addEventListener('input', () => patchVisual({ cloudOpacity: Number(devVisCOp.value) }));
  devVisCCov?.addEventListener('input', () => patchVisual({ cloudCoverage: Number(devVisCCov.value) }));
  devVisCScale?.addEventListener('input', () => patchVisual({ cloudScale: Number(devVisCScale.value) }));
  devVisCDrift?.addEventListener('input', () => patchVisual({ cloudDriftDays: Number(devVisCDrift.value) }));
  devVisMineral?.addEventListener('input', () => patchVisual({ mineralColor: devVisMineral.value }));
  devVisSulfur?.addEventListener('input', () => patchVisual({ sulfurColor: devVisSulfur.value }));
  devVisLava?.addEventListener('input', () => patchVisual({ lavaColor: devVisLava.value }));
  devVisMinCov?.addEventListener('input', () => patchVisual({ mineralCoverage: Number(devVisMinCov.value) }));
  devVisCraterD?.addEventListener('input', () => patchVisual({ craterDensity: Number(devVisCraterD.value) }));
  devVisCraterS?.addEventListener('input', () => patchVisual({ craterSize: Number(devVisCraterS.value) }));
  devVisFrac?.addEventListener('input', () => patchVisual({ fractureIntensity: Number(devVisFrac.value) }));
  devVisVAct?.addEventListener('input', () => patchVisual({ volcanicActivity: Number(devVisVAct.value) }));
  devVisLavaC?.addEventListener('input', () => patchVisual({ lavaCoverage: Number(devVisLavaC.value) }));
  devVisLavaE?.addEventListener('input', () => patchVisual({ lavaEmissive: Number(devVisLavaE.value) }));
  devVisBRough?.addEventListener('input', () => patchVisual({ basinRoughness: Number(devVisBRough.value) }));
  devVisBRefl?.addEventListener('input', () => patchVisual({ basinReflectivity: Number(devVisBRefl.value) }));
  devVisCRelief?.addEventListener('input', () => patchVisual({ continentalRelief: Number(devVisCRelief.value) }));
  devVisBMin?.addEventListener('input', () => patchVisual({ basinMineral: Number(devVisBMin.value) }));
  devVisBWidth?.addEventListener('input', () => patchVisual({ boundaryWidth: Number(devVisBWidth.value) }));
  devSdGeoMask?.addEventListener('change', () =>
    patchOverrides((ov) => { ov.surfaceDetail = { ...(ov.surfaceDetail ?? {}), showGeoMask: devSdGeoMask.checked }; }),
  );
  devVisSnowCov?.addEventListener('input', () => patchVisual({ snowCoverage: Number(devVisSnowCov.value) }));
  devVisGlacCov?.addEventListener('input', () => patchVisual({ glacierCoverage: Number(devVisGlacCov.value) }));
  devVisIFracD?.addEventListener('input', () => patchVisual({ iceFractureDensity: Number(devVisIFracD.value) }));
  devVisIFracS?.addEventListener('input', () => patchVisual({ iceFractureScale: Number(devVisIFracS.value) }));
  devVisOIR?.addEventListener('input', () => patchVisual({ oceanIceRoughness: Number(devVisOIR.value) }));
  devVisIR?.addEventListener('input', () => patchVisual({ iceReflectivity: Number(devVisIR.value) }));
  devVisGCRelief?.addEventListener('input', () => patchVisual({ continentalRelief: Number(devVisGCRelief.value) }));
  devVisOBright?.addEventListener('input', () => patchVisual({ oceanBrightness: Number(devVisOBright.value) }));
  devVisAbyss?.addEventListener('input', () => patchVisual({ oceanDepthContrast: Number(devVisAbyss.value) }));
  devVisDarkCov?.addEventListener('input', () => patchVisual({ darkOceanCoverage: Number(devVisDarkCov.value) }));
  devVisDSoft?.addEventListener('input', () => patchVisual({ oceanDepthSoftness: Number(devVisDSoft.value) }));
  devVisCCol?.addEventListener('input', () => patchVisual({ cloudColor: devVisCCol.value }));
  devVisCStreak?.addEventListener('input', () => patchVisual({ cloudStreakIntensity: Number(devVisCStreak.value) }));
  devVisClarity?.addEventListener('input', () => patchVisual({ waterClarity: Number(devVisClarity.value) }));
  devVisSubVis?.addEventListener('input', () => patchVisual({ submergedVisibility: Number(devVisSubVis.value) }));
  devVisWSmooth?.addEventListener('input', () => patchVisual({ waterSmoothness: Number(devVisWSmooth.value) }));
  devVisCurr?.addEventListener('input', () => patchVisual({ oceanCurrentIntensity: Number(devVisCurr.value) }));
  devVisWScale?.addEventListener('input', () => patchVisual({ waveScale: Number(devVisWScale.value) }));
  devVisWDens?.addEventListener('input', () => patchVisual({ waveDensity: Number(devVisWDens.value) }));
  devVisWAmp?.addEventListener('input', () => patchVisual({ waveAmplitude: Number(devVisWAmp.value) }));
  devVisWSpd?.addEventListener('input', () => patchVisual({ waveSpeed: Number(devVisWSpd.value) }));
  devVisMBright?.addEventListener('input', () => patchVisual({ mountainBrightness: Number(devVisMBright.value) }));
  devVisMRScale?.addEventListener('input', () => patchVisual({ mountainRangeScale: Number(devVisMRScale.value) }));
  devVisMElev?.addEventListener('input', () => patchVisual({ mountainElevation: Number(devVisMElev.value) }));
  devVisMRSharp?.addEventListener('input', () => patchVisual({ mountainRidgeSharpness: Number(devVisMRSharp.value) }));
  devVisVDepth?.addEventListener('input', () => patchVisual({ valleyDepth: Number(devVisVDepth.value) }));
  devVisGShad?.addEventListener('input', () => patchVisual({ geologicalShadow: Number(devVisGShad.value) }));
  devVisPlat?.addEventListener('input', () => patchVisual({ plateauCoverage: Number(devVisPlat.value) }));
  devVisCCliff?.addEventListener('input', () => patchVisual({ coastalCliffIntensity: Number(devVisCCliff.value) }));
  devVisEros?.addEventListener('input', () => patchVisual({ erosionIntensity: Number(devVisEros.value) }));
  devVisFGeo?.addEventListener('input', () => patchVisual({ fineGeoIntensity: Number(devVisFGeo.value) }));
  devVisACRel?.addEventListener('input', () => patchVisual({ continentalRelief: Number(devVisACRel.value) }));
  devVisCRough?.addEventListener('input', () => patchVisual({ continentalRoughness: Number(devVisCRough.value) }));
  devVisCElong?.addEventListener('input', () => patchVisual({ cloudElongation: Number(devVisCElong.value) }));
  devBtnResetVis?.addEventListener('click', () =>
    patchOverrides((ov) => {
      if (ov.bodies?.[selectedDevBodyId]?.visual) {
        delete ov.bodies[selectedDevBodyId].visual;
      }
    }),
  );

  devSdMaxLvl?.addEventListener('change', () =>
    patchOverrides((ov) => { ov.surfaceDetail = { ...(ov.surfaceDetail ?? {}), maxLevel: Number(devSdMaxLvl.value) as 0 | 1 | 2 }; }),
  );
  devSdReg?.addEventListener('input', () => patchVisual({ regionalDetail: Number(devSdReg.value) }));
  devSdFine?.addEventListener('input', () => patchVisual({ fineDetail: Number(devSdFine.value) }));
  devSdRt?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.surfaceDetail = { ...(ov.surfaceDetail ?? {}), regionalThresholdPx: Number(devSdRt.value) }; }),
  );
  devSdCt?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.surfaceDetail = { ...(ov.surfaceDetail ?? {}), closeThresholdPx: Number(devSdCt.value) }; }),
  );
  devSdBudget?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.surfaceDetail = { ...(ov.surfaceDetail ?? {}), cacheBudgetMB: Number(devSdBudget.value) }; }),
  );
  devSdTiles?.addEventListener('change', () =>
    patchOverrides((ov) => { ov.surfaceDetail = { ...(ov.surfaceDetail ?? {}), showTiles: devSdTiles.checked }; }),
  );

  devLodMid?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.lod = { ...(ov.lod ?? {}), midThresholdPx: Number(devLodMid.value) }; }),
  );
  devLodHigh?.addEventListener('input', () =>
    patchOverrides((ov) => { ov.lod = { ...(ov.lod ?? {}), highThresholdPx: Number(devLodHigh.value) }; }),
  );

  devBtnCopyJson?.addEventListener('click', () => {
    const json = solar.exportConfigJson();
    void navigator.clipboard?.writeText(json).then(() => {
      if (disposed) return;
      const old = devBtnCopyJson.textContent;
      devBtnCopyJson.textContent = 'Copied!';
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { devBtnCopyJson.textContent = old; }, 1200);
    }).catch(() => { /* Clipboard permission may be denied. */ });
  });

  devBtnDlJson?.addEventListener('click', () => {
    const json = solar.exportConfigJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'xensenx-solar-config.json';
    a.click();
    URL.revokeObjectURL(url);
  });


  populateDevSelect();
  return {
    sync(snapshot: SolarSystemStateSnapshot) {
      if (!disposed && devPanel && !devPanel.hidden) syncDevControls(snapshot);
    },
    destroy() {
      disposed = true;
      clearTimeout(copyTimer);
      root.replaceChildren();
    },
  };
}
