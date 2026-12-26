import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

const bodies = ['goblect','secure-smart-sync','senkosh','vectorquo','webxreader','xensenx'];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// This is injected only on the loopback test page serving the emitted engine.
async function installFixture() {
  const classes = [
    ['planet-surface', 'PlanetSurfaceRenderer', ['prepare','createAtlas','bakeBiomes','applyHillshade','bakeClouds','rasterizeViewportRows','collectVisibleTiles','syncBlits']],
    ['surface-tiles', 'SurfaceTileCache', ['buildTile']],
    ['starfield', 'SphericalStarfield', ['draw','bakeGalacticAtlas']],
    ['scene-renderer', 'SceneRenderer', ['draw','drawEllipticalOrbits','projectOrbits']],
  ];
  const refs = {};
  const canvases = [];
  const create = document.createElement.bind(document);
  document.createElement = (name, ...args) => {
    const element = create(name, ...args);
    if (name === 'canvas') canvases.push(new WeakRef(element));
    return element;
  };
  const calls = {};
  function sample(name, start) { (calls[name] ??= []).push(performance.now() - start); }
  const readback = CanvasRenderingContext2D.prototype.getImageData;
  CanvasRenderingContext2D.prototype.getImageData = function(...args) {
    const start = performance.now();
    try { return readback.apply(this, args); }
    finally { if (this.canvas.width === 256 && this.canvas.height === 128) sample('coast mask readback', start); }
  };
  for (const [module, name, methods] of classes) {
    const type = (await import('/__surface/solar/'+module+'.js'))[name];
    for (const method of methods) {
      const original = type.prototype[method];
      if (!original) continue;
      type.prototype[method] = function(...args) {
        refs[module] = new WeakRef(this);
        const start = performance.now();
        const result = original.apply(this, args);
        if (result && typeof result.next === 'function') {
          const next = result.next.bind(result);
          result.next = (...parameters) => {
            const unitStart = performance.now();
            try { return next(...parameters); }
            finally { sample(name+'.'+method+'.unit', unitStart); }
          };
        } else sample(name+'.'+method, start);
        return result;
      };
    }
  }

  const { createSolarSystem } = await import('/__surface/solar/solar-system.js');
  const canvas = document.querySelector('canvas');
  let controller;
  window.__fixture = {
    mount() {
      controller = createSolarSystem(canvas, {
        initialOverrides: { simulatedUtcMs: 1798286400000, travel: { durationMs: 0 } },
      });
    },
    destroy() { controller.destroy(); controller = null; canvas.width = 0; canvas.height = 0; },
    ready() { return controller.getState().loadingCount === 0; },
    takeCalls() {
      const result = { ...calls };
      for (const key of Object.keys(calls)) delete calls[key];
      return result;
    },
    memory() {
      const surface = refs['planet-surface']?.deref();
      const arrays = new Set();
      let atlasBytes = 0;
      for (const atlas of surface?.atlases.values() ?? []) {
        for (const value of Object.values(atlas)) {
          if (!ArrayBuffer.isView(value) || arrays.has(value.buffer)) continue;
          arrays.add(value.buffer);
          atlasBytes += value.byteLength;
        }
      }
      const canvasBytes = canvases.reduce((total, ref) => {
        const c = ref.deref();
        return total + (c ? c.width * c.height * 4 : 0);
      }, canvas.width * canvas.height * 4);
      const oldTileBytes = [...(surface?.tileCaches?.values() ?? [])].reduce((total, cache) => total + cache.memoryKB * 1024, 0);
      return { atlasBytes, canvasBytes, tileBytes: surface?.resourceUsage?.tileBytes ?? oldTileBytes };
    },
    pose() {
      const state = controller.getState();
      return { position: state.camera.position, pivot: state.camera.pivot, fov: state.camera.fovDeg };
    },
    focus(body) { controller.focusBody(body); },
    closeUp() {
      const { position, pivot } = this.pose();
      controller.setCameraView({ position: {
        x: pivot.x + (position.x - pivot.x) * 0.42,
        y: pivot.y + (position.y - pivot.y) * 0.42,
        z: pivot.z + (position.z - pivot.z) * 0.42,
      } });
    },
  };
}

function stats(samples) {
  const sorted = [...samples].sort((a,b)=>a-b);
  const at = q => +(sorted[Math.max(0, Math.ceil(q*sorted.length)-1)] ?? 0).toFixed(2);
  return { n: sorted.length, median: at(.5), p95: at(.95), p99: at(.99), max: at(1),
    total: +sorted.reduce((sum, x)=>sum+x, 0).toFixed(2) };
}

export async function runSurfaceFixture({ cdp, evaluate, site, output, report, save, metrics, waitFor }) {
  report.browser = await cdp('Browser.getVersion');
  report.fixedPoses = {};
  const idle = async () => {
    let prior = -1;
    let quietSince = performance.now();
    await waitFor(async () => {
      const draws = await evaluate('__solarTest.draws');
      if (draws !== prior) quietSince = performance.now();
      prior = draws;
      return performance.now() - quietSince >= 275;
    }, 'surface to settle', 20000);
  };
  const measure = async (label, action) => {
    await evaluate('__fixture.takeCalls(); __solarTest.frames=[]; __solarTest.long=[]');
    const started = performance.now();
    await action();
    await idle();
    const data = await evaluate('({calls:__fixture.takeCalls(),frames:__solarTest.frames,long:__solarTest.long})');
    const methods = Object.fromEntries(Object.entries(data.calls).map(([name, samples])=>[name,stats(samples)]));
    const row = { label, wallMs: Math.round(performance.now()-started), calls: methods, long: data.long,
      callback: stats(data.frames.map(frame=>frame.d)),
      interval: stats(data.frames.slice(1).map((frame,i)=>frame.t-data.frames[i].t)) };
    report.scenarios.push(row);
    console.log(label, row.wallMs, 'callback max',row.callback.max,'long',row.long.length);
    await save();
  };
  const memory = async () => {
    await cdp('HeapProfiler.collectGarbage');
    return { heap: (await metrics()).JSHeapUsedSize, ...await evaluate('__fixture.memory()') };
  };
  const capture = async id => {
    const encoded = await evaluate('document.querySelector("canvas").toDataURL().split(",")[1]');
    await writeFile(path.join(output,id+'.png'),Buffer.from(encoded,'base64'));
    report.fixedPoses[id] = await evaluate('__fixture.pose()');
  };

  for (const { label, width, height, scale, rate } of [
    {label:'desktop',width:1440,height:900,scale:1,rate:1},
    {label:'portrait 4x',width:800,height:1280,scale:2,rate:4},
  ]) {
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:scale,mobile:rate!==1});
    await cdp('Emulation.setCPUThrottlingRate',{rate});
    await cdp('Page.navigate',{url:site+'/__surface/'});
    await waitFor(()=>evaluate('!!document.querySelector("canvas") && document.readyState==="complete"'),'fixture page');
    await evaluate('('+installFixture.toString()+')()');
    await measure(label+' activation',async()=>{
      await evaluate('__fixture.mount()');
      await waitFor(()=>evaluate('__fixture.ready()'),'fixture geography');
    });
    if (rate === 1) await capture('overview');
    const selection = process.env.SOLAR_FIXTURE_PROBE ? ['goblect'] : rate === 1 ? bodies : ['goblect','senkosh'];
    for (const id of selection) {
      await measure(label+' first '+id,()=>evaluate('__fixture.focus('+JSON.stringify(id)+')'));
      if (rate === 1) await capture(id);
      if (id === 'goblect') {
        await measure(label+' close '+id,()=>evaluate('__fixture.closeUp()'));
        if (rate === 1) await capture('goblect-close');
        await measure(label+' warm '+id,()=>evaluate('__fixture.focus("goblect")'));
      }
    }
    report.memory ??= {};
    report.memory[label] = { before: await memory() };
    const draws = await evaluate('__solarTest.draws');
    await evaluate('__fixture.destroy()');
    await sleep(375);
    assert.equal(await evaluate('__solarTest.draws'), draws);
    report.memory[label].after = await memory();
    await save();
  }
}
