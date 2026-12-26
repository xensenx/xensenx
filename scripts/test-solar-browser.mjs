import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSurfaceFixture } from './solar-performance-fixture.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const output = process.env.SOLAR_TEST_OUTPUT || path.join(root, '.freebuff', 'solar-phase1');
await mkdir(output, { recursive: true });
const baseline = process.argv.includes('--baseline');
const phase2Benchmark = process.argv.includes('--phase2-benchmark');
const phase4Benchmark = process.argv.includes('--phase4-benchmark');
const preview = process.env.SOLAR_PREVIEW_URL?.replace(/\/$/, '');
const dist = path.resolve(process.env.SOLAR_TEST_DIST || path.join(root, 'dist'));
const fixture = process.env.SOLAR_TEST_FIXTURE_DIR && path.resolve(process.env.SOLAR_TEST_FIXTURE_DIR);
const manifest = preview
  ? await fetch(preview+'/q-manifest.json').then(response => {
      assert.ok(response.ok, 'preview manifest is available');
      return response.json();
    })
  : JSON.parse(await readFile(path.join(dist, 'q-manifest.json'), 'utf8'));
const solarChunks = new Set(Object.entries(manifest.bundles).filter(([, bundle]) =>
  bundle.origins?.some(origin => origin.replaceAll('\\', '/').startsWith('src/solar-explorer/'))
).map(([name]) => name));
const mime = { '.html':'text/html', '.js':'application/javascript', '.json':'application/json', '.css':'text/css', '.svg':'image/svg+xml', '.ttf':'font/ttf', '.otf':'font/otf', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.ico':'image/x-icon', '.avif':'image/avif' };
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (fixture && url.pathname === '/__surface/') {
      res.writeHead(200, { 'Content-Type': mime['.html'] });
      res.end('<!doctype html><style>html,body{margin:0}canvas{display:block;width:100vw;height:100vh}</style><canvas id="solar-canvas"></canvas>');
      return;
    }
    const engine = fixture && url.pathname.startsWith('/__surface/');
    const directory = engine ? fixture : dist;
    const requestPath = engine ? url.pathname.slice('/__surface'.length) : url.pathname;
    let filename = path.resolve(directory, '.' + decodeURIComponent(requestPath));
    if (filename !== directory && !filename.startsWith(directory + path.sep)) throw new Error('Outside build');
    if ((await stat(filename)).isDirectory()) filename = path.join(filename, 'index.html');
    const immutable = /^\/(build|route-data|assets\/dictionary|assets\/delivery)\//.test(url.pathname);
    res.writeHead(200, { 'Content-Type': mime[path.extname(filename)] || 'application/octet-stream', 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' });
    res.end(await readFile(filename));
  } catch { res.writeHead(404); res.end('Not found'); }
});
if (!preview) await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const site = preview || 'http://127.0.0.1:' + server.address().port;
const profile = await mkdtemp(path.join(tmpdir(), 'xensenx-solar-browser-'));
const chrome = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const localOnly = preview ? [] : ['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'];
const child = spawn(chrome, ['--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync',...localOnly,'--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'], {windowsHide:true,stdio:'ignore'});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let socket, id = 0, pausedRequest, target;
const pending = new Map(), requests = new Map(), errors = [];
const report = { baseline, site, solarChunks: [...solarChunks], pages: [], scenarios: [], errors };
const save = () => writeFile(path.join(output, baseline?'before.json':'after.json'), JSON.stringify(report,null,2));
async function waitFor(fn, label, timeout=15000) {
  const end=Date.now()+timeout;
  while(Date.now()<end){try{const value=await fn();if(value)return value;}catch{}await sleep(75)}
  throw new Error('Timed out waiting for '+label);
}
function cdp(method,params={}) { return new Promise((resolve,reject)=>{ const key=++id; pending.set(key,{resolve,reject}); socket.send(JSON.stringify({id:key,method,params})); }); }
async function evaluate(expression) { const result=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true}); if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result.value; }
const isSolar = url => solarChunks.has(new URL(url).pathname.split('/').at(-1));
const summary = () => {const list=[...requests.values()];return {requests:list.length,encodedBytes:list.reduce((n,r)=>n+(r.bytes||0),0),solarRequests:list.filter(r=>isSolar(r.url)),local:list.filter(r=>r.url.startsWith(site)).map(r=>({path:new URL(r.url).pathname,bytes:r.bytes,status:r.status,cache:r.cache})),external:list.filter(r=>!r.url.startsWith(site)).map(r=>r.url)};};
async function navigate(route, clear=true) { if(clear)await cdp('Network.clearBrowserCache');requests.clear();await cdp('Page.navigate',{url:site+route});await waitFor(()=>evaluate('document.readyState==="complete" && document.documentElement.hasAttribute("data-site-navigation")'),'site navigation ready'); }
async function page(route) { await navigate(route);await sleep(4500);const snapshot=await evaluate('({canvas:!!document.querySelector("#solar-canvas"),title:document.title,paint:performance.getEntriesByType("paint").map(e=>({name:e.name,start:e.startTime})),nav:performance.getEntriesByType("navigation")[0]?.duration})');const result={route,...summary(),...snapshot};report.pages.push(result);assert.equal(snapshot.canvas,false);assert.equal(result.solarRequests.length,0,'unexpected solar request before activation: '+route);console.log(route,result.requests,result.encodedBytes,'solar',result.solarRequests.length);await save(); }
async function click(selector) { const point=await evaluate('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');if(!e)throw new Error("Missing element");e.scrollIntoView({block:"center",behavior:"instant"});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1}); }
async function listenerCounts(expression) {
  const remote=await cdp('Runtime.evaluate',{expression});
  const id=remote.result.objectId; if(!id)return {};
  const result=await cdp('DOMDebugger.getEventListeners',{objectId:id});
  await cdp('Runtime.releaseObject',{objectId:id});
  return result.listeners.reduce((counts,listener)=>{counts[listener.type]=(counts[listener.type]||0)+1;return counts},{});
}
const metrics=async()=>Object.fromEntries((await cdp('Performance.getMetrics')).metrics.map(x=>[x.name,x.value]));
try {
  const port=await waitFor(async()=>Number((await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]),'Chrome');
  target=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.type==='page');
  socket=new WebSocket(target.webSocketDebuggerUrl);await once(socket,'open');
  socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(new Error(JSON.stringify(m.error))):p.resolve(m.result)}}else if(m.method==='Fetch.requestPaused'){pausedRequest=m.params;}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);else if(m.method==='Network.requestWillBeSent')requests.set(m.params.requestId,{url:m.params.request.url});else if(m.method==='Network.responseReceived')Object.assign(requests.get(m.params.requestId)||{},{status:m.params.response.status,cache:m.params.response.fromDiskCache});else if(m.method==='Network.loadingFinished')Object.assign(requests.get(m.params.requestId)||{},{bytes:m.params.encodedDataLength});});
  await Promise.all(['Page','Runtime','Network','Performance'].map(key=>cdp(key+'.enable')));
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{const audit=window.__solarTest={draws:0,frames:[],long:[],first:null};const fill=CanvasRenderingContext2D.prototype.fillRect;CanvasRenderingContext2D.prototype.fillRect=function(...a){if(this.canvas.id==='solar-canvas'){audit.draws++;audit.first??=performance.now()}return fill.apply(this,a)};const raf=requestAnimationFrame.bind(window);window.requestAnimationFrame=cb=>raf(t=>{const count=audit.draws,start=performance.now();try{cb(t)}finally{if(audit.draws>count)audit.frames.push({t,d:performance.now()-start})}});new PerformanceObserver(l=>audit.long.push(...l.getEntries().map(e=>({t:e.startTime,d:e.duration})))).observe({type:'longtask',buffered:true})})()`});
  if (phase4Benchmark) await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const a=__solarTest; a.inputs=[];a.latency=[];a.handlers=[];a.canvases=[];
    const create=document.createElement.bind(document);
    document.createElement=(tag,...args)=>{const el=create(tag,...args);if(tag==='canvas')a.canvases.push(new WeakRef(el));return el};
    const seen=new WeakMap();
    for(const type of ['wheel','pointermove']){
      document.addEventListener(type,e=>{if(e.target.id==='solar-canvas'&&(type==='wheel'||e.buttons===1)){a.inputs.push({time:e.timeStamp,type});seen.set(e,performance.now())}},{capture:true,passive:true});
      window.addEventListener(type,e=>{if(seen.has(e))a.handlers.push({type,ms:performance.now()-seen.get(e)})},{passive:true});
    }
    const raf=requestAnimationFrame.bind(window);
    window.requestAnimationFrame=cb=>raf(t=>{const count=a.draws;cb(t);if(a.draws>count){const end=performance.now();for(const input of a.inputs.splice(0))a.latency.push({type:input.type,ms:end-input.time})}});
  })()`});
  if (!phase2Benchmark && !phase4Benchmark && !fixture) for(const route of preview ? ['/work/'] : ['/','/about-me/','/work/'])await page(route);
  if (fixture) {
    await runSurfaceFixture({ cdp, evaluate, site, output, report, save, metrics, waitFor });
  } else if(!baseline) {
    // Solar interaction scenarios are below, exercised only on the integrated build.
    await runExplorer();
  }
  assert.deepEqual(errors,[]);
  await save();
} catch(error) {report.failure=String(error.stack||error);await save();throw error;} finally {
  if(socket?.readyState===WebSocket.OPEN){try{await cdp('Browser.close')}catch{}socket.close()}
  if(child.exitCode===null)child.kill();if(server.listening)server.close();
}

async function runExplorer() {
  const ready = () => evaluate('document.querySelector(".solar-explorer-dialog[open]")?.dataset.solarReady === "true"');
  const canvasInfo = () => evaluate('(()=>{const c=document.querySelector("#solar-canvas");return c&&{width:c.width,height:c.height,css:[c.clientWidth,c.clientHeight]}})()');
  const open = async () => {
    const start=performance.now();
    const before=await evaluate('performance.now()');
    await click('[data-solar-open]');
    await waitFor(ready,'solar ready');
    return {wallMs:performance.now()-start,firstDrawMs:(await evaluate('__solarTest.first'))-before,canvas:await canvasInfo()};
  };
  const close = async (method='button') => {
    // Hold the previous canvas only long enough to check backing-store release.
    await evaluate('window.__closedCanvas=document.querySelector("#solar-canvas"); true');
    const listenersBefore=await listenerCounts('window.__closedCanvas');
    if(method==='escape')await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    else await click('[data-solar-close]');
    await waitFor(()=>evaluate('!document.querySelector(".solar-explorer-dialog")'),'dialog removed');
    const before=await evaluate('__solarTest.draws');await sleep(700);
    const afterward=await evaluate('({draws:__solarTest.draws,canvas:[__closedCanvas.width,__closedCanvas.height],focused:document.activeElement?.hasAttribute("data-solar-open")})');
    assert.equal(afterward.draws,before,'renderer draws after closing');
    assert.deepEqual(afterward.canvas,[0,0],'canvas backing survives cleanup');
    const listenersAfter=await listenerCounts('window.__closedCanvas');
    assert.deepEqual(listenersAfter,{},'canvas event listeners survive close');
    await evaluate('delete window.__closedCanvas');
    return {...afterward,listenersBefore,listenersAfter};
  };
  const select = id => click('[data-body-id="'+id+'"]');
  if (preview) {
    assert.equal(await evaluate('document.querySelectorAll("#tab-projects .project-card").length'), 3);
    report.activation = await open();
    assert.equal(summary().solarRequests.length, 6);
    assert.equal(await evaluate('document.querySelectorAll("[data-solar-bodies] button").length'), 6);
    assert.equal(await evaluate('!!document.querySelector("#dev-toggle")'), false);
    await select('goblect');
    await waitFor(()=>evaluate('document.querySelector("[data-solar-title]").textContent === "Goblect"'),'Goblect selected');
    await click('[data-solar-system]');
    await waitFor(()=>evaluate('document.querySelector("[data-solar-system]").hidden'),'overview restored');
    report.activatedSolarRequests = summary().solarRequests;
    report.closed = await close();
    assert.equal(await evaluate('document.querySelectorAll("#tab-projects .project-card").length'), 3);
    return;
  }
  const snapshot = async (name, prefix='integrated') => {
    const png=await evaluate('document.querySelector("#solar-canvas").toDataURL("image/png").split(",")[1]');
    await writeFile(path.join(output,prefix+'-'+name+'.png'),Buffer.from(png,'base64'));
  };
  const screen = async name => {
    const capture=await cdp('Page.captureScreenshot',{format:'png'});
    await writeFile(path.join(output,name+'.png'),Buffer.from(capture.data,'base64'));
  };
  const stat = values => {
    if(!values.length)return null;
    const sorted=values.slice().sort((a,b)=>a-b),p=q=>+sorted[Math.max(0,Math.ceil(q*sorted.length)-1)].toFixed(2);
    return {n:values.length,min:+sorted[0].toFixed(2),median:p(.5),p95:p(.95),p99:p(.99),max:+sorted.at(-1).toFixed(2)};
  };
  async function sample(label,duration,action) {
    await evaluate('__solarTest.frames=[];__solarTest.long=[]');
    if (phase4Benchmark) await evaluate('Object.assign(__solarTest,{inputs:[],latency:[],handlers:[]})');
    const before=await metrics(),start=performance.now();
    await action();await sleep(Math.max(0,duration-(performance.now()-start)));
    const after=await metrics(),data=await evaluate('({frames:__solarTest.frames,long:__solarTest.long})');
    const intervals=data.frames.slice(1).map((f,i)=>f.t-data.frames[i].t);
    const row={label,wallMs:performance.now()-start,frames:data.frames.length,interval:stat(intervals),callback:stat(data.frames.map(f=>f.d)),long:data.long,heapBefore:before.JSHeapUsedSize,heapAfter:after.JSHeapUsedSize,taskMs:(after.TaskDuration-before.TaskDuration)*1000,raw:data.frames};
    if (phase4Benchmark) {
      const timing=await evaluate('({latency:__solarTest.latency,handlers:__solarTest.handlers,pending:__solarTest.inputs.length})');
      row.inputToDraw=stat(timing.latency.map(input=>input.ms));
      row.inputDispatch=stat(timing.handlers.map(input=>input.ms));
      row.unrenderedInputs=timing.pending;
    }
    report.scenarios.push(row);console.log(label,row.frames,row.interval,row.callback,'long',row.long.length);await save();
  }
  async function drag(duration) {
    const start=performance.now(),x=720,y=405;
    await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
    while(performance.now()-start<duration){const t=(performance.now()-start)/1000;await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+Math.sin(t*2)*317,y:y+Math.sin(t)*108,button:'left',buttons:1});await sleep(16)}
    await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1});
  }
  async function wheel(count, delta, x=936, y=360) {
    for(let i=0;i<count;i++){await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',x,y,deltaX:0,deltaY:delta});await sleep(45)}
  }
  if (phase4Benchmark) {
    const profiles = [
      {label:'desktop',width:1440,height:900,deviceScaleFactor:1,mobile:false,rate:1},
      {label:'portrait 4x',width:800,height:1280,deviceScaleFactor:2,mobile:true,rate:4},
    ];
    report.profiles=profiles;
    report.browser=await cdp('Browser.getVersion');
    report.memory=[];
    report.activation=[];
    for (const {label,rate,...viewport} of profiles) {
      for (let run=1;run<=Number(process.env.SOLAR_BENCH_RUNS ?? 2);run++) {
        const tag=`${label} #${run}`;
        await cdp('Emulation.setDeviceMetricsOverride',viewport);
        await cdp('Emulation.setCPUThrottlingRate',{rate});
        await navigate('/work/');
        await evaluate('Date.now=()=>1798286400000;__solarTest.first=null');
        const memory=async stage=>{
          await cdp('HeapProfiler.collectGarbage');
          const heap=await metrics();
          const rgba=await evaluate(`__solarTest.canvases.reduce((n,ref)=>{const c=ref.deref();return n+(c?c.width*c.height*4:0)},0)`);
          report.memory.push({tag,stage,heapBytes:heap.JSHeapUsedSize,canvasRgbaBytes:rgba,mainCanvas:await canvasInfo()});
        };
        await memory('before');
        await sample(tag+' cold activation',700,async()=>{
          report.activation.push({tag,kind:'cold',...await open(),requests:summary().solarRequests});
        });
        const x=viewport.width/2,y=viewport.height/2;
        const orbit=async()=>{
          await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
          for(let i=1;i<=48;i++){
            await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+Math.sin(i/6)*160,y:y+Math.sin(i/11)*65,button:'left',buttons:1});
            await sleep(16);
          }
          await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1});
        };
        await sample(tag+' rapid overview',1650,orbit);
        await sample(tag+' cold Goblect approach',4600,()=>select('goblect'));
        await sample(tag+' continuous zoom in',2500,()=>wheel(28,-85,x,y));
        await sample(tag+' close orbit',2600,orbit);
        await sample(tag+' continuous zoom out',2500,()=>wheel(28,85,x,y));
        const bodies=['secure-smart-sync','senkosh','vectorquo','webxreader','xensenx','goblect'];
        await sample(tag+' first body circuit',0,async()=>{
          for(const id of bodies){await select(id);await sleep(2200)}
        });
        await memory('first circuit');
        await sample(tag+' warm body circuit',0,async()=>{
          for(const id of bodies){await select(id);await sleep(1800)}
        });
        await memory('warm circuit');
        await close();
        await memory('closed');
        requests.clear();
        await evaluate('__solarTest.first=null');
        await sample(tag+' cached-module activation',700,async()=>{
          report.activation.push({tag,kind:'cached modules',...await open(),requests:summary().solarRequests});
        });
        await close();
        await memory('closed after remount');
        await save();
      }
    }
    return;
  }
  if (phase2Benchmark) {
    const profiles = [
      { label: 'desktop', width: 1440, height: 900, deviceScaleFactor: 1, mobile: false, rate: 1 },
      { label: 'portrait 4x CPU', width: 800, height: 1280, deviceScaleFactor: 2, mobile: true, rate: 4 },
    ];
    report.profiles = profiles;
    report.browser = await cdp('Browser.getVersion');
    for (const { label, rate, ...viewport } of profiles) {
      await cdp('Emulation.setDeviceMetricsOverride', viewport);
      await cdp('Emulation.setCPUThrottlingRate', { rate });
      await navigate('/work/');
      await evaluate('Date.now=()=>1798286400000;__solarTest.first=null');
      await sample(label+' activation', 2500, open);
      const x = viewport.width / 2, y = viewport.height / 2;
      const orbit = async () => {
        await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
        for (let i = 1; i <= 60; i++) {
          await cdp('Input.dispatchMouseEvent', {
            type: 'mouseMoved', x: x + Math.sin(i / 10) * 140, y: y + Math.sin(i / 18) * 65, button: 'left', buttons: 1,
          });
          await sleep(20);
        }
        await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
      };
      await sample(label+' overview orbit', 2400, orbit);
      await sample(label+' first Goblect approach', 4400, () => select('goblect'));
      await sample(label+' warm Goblect orbit', 3200, orbit);
      await sample(label+' centered close zoom', 3200, () => wheel(12, -270, x, y));
      await sample(label+' close Goblect orbit', 3200, orbit);
      await close();
    }
    return;
  }
  // Work tab state and browser history must survive the optional modal.
  await click('[data-tab="research"]');
  await waitFor(()=>evaluate('document.querySelector("[data-tab=research]").getAttribute("aria-selected")==="true"'),'research tab');
  const historyBefore=await evaluate('({url:location.href,length:history.length})');
  await cdp('HeapProfiler.collectGarbage');
  const preMount=await metrics();
  // Fix UTC only inside this test session for comparison with the preserved source.
  await evaluate('Date.now=()=>1798286400000;__solarTest.first=null');
  requests.clear();
  report.activation={cold:await open()};
  await sleep(500);
  assert.equal(await evaluate('document.querySelectorAll("[data-solar-bodies] button").length'),6);
  assert.equal(await evaluate('!!document.querySelector("#dev-toggle")'),false,'dev inspector leaked into production');
  assert.deepEqual(report.activation.cold.canvas,{width:1440,height:900,css:[1440,900]});
  report.activation.cold.requests=summary();
  assert.equal(report.activation.cold.requests.solarRequests.length,6,'expected engine + five geography chunks');
  await snapshot('overview');await screen('integrated-overview-ui');
  await sample('desktop overview orbit',6500,()=>drag(5200));
  await sample('desktop first goblect selection',6500,()=>select('goblect'));await snapshot('goblect');
  await sample('desktop extended goblect orbit',32000,()=>drag(30000));
  await sample('desktop goblect max zoom',6500,()=>wheel(18,-280));await snapshot('goblect-max');
  await sample('desktop max zoom orbit',6500,()=>drag(5200));
  const ids=['secure-smart-sync','senkosh','vectorquo','webxreader','xensenx'];
  for(const id of ids){await select(id);await sleep(3800);await snapshot(id)}
  report.activation.afterExploration=summary();
  assert.equal(report.activation.afterExploration.solarRequests.length,6,'additional explorer request during travel');
  await select('goblect');
  report.closeDuringTravel=await close();
  assert.deepEqual(await evaluate('({url:location.href,length:history.length})'),historyBefore);
  assert.equal(await evaluate('document.querySelector("[data-tab=research]").getAttribute("aria-selected")'), 'true');
  report.activation.warm=[];
  for(let i=0;i<3;i++){await evaluate('__solarTest.first=null');const result=await open();const before=performance.now();const closed=await close(i===1?'escape':'button');report.activation.warm.push({...result,closeWallMs:performance.now()-before,closed});}
  await cdp('HeapProfiler.collectGarbage');
  const postMount=await metrics();
  report.lifecycle={preMountHeap:preMount.JSHeapUsedSize,afterRepeatedCloseHeap:postMount.JSHeapUsedSize,preMountListeners:preMount.JSEventListeners,afterRepeatedCloseListeners:postMount.JSEventListeners};
  await save();
  // Navigate through Qwik's existing links to create a same-document history entry.
  async function enterWork() {
    await navigate('/');
    await sleep(350);
    const origin=await evaluate('performance.timeOrigin');
    await click('.site-nav a[href="/work/"]');
    await waitFor(()=>evaluate('location.pathname==="/work/" && !!document.querySelector("[data-solar-open]")'),'SPA Work');
    assert.equal(await evaluate('performance.timeOrigin'),origin,'expected same-document navigation');
    assert.equal(summary().solarRequests.length,0,'SPA Work preloaded engine');
    await evaluate('Date.now=()=>1798286400000;__solarTest.first=null');
  }
  async function backDuring(label) {
    await evaluate('history.back()');
    await waitFor(()=>evaluate('location.pathname==="/" && !document.querySelector(".solar-explorer-dialog")'),'back during '+label);
    const before=await evaluate('__solarTest.draws');await sleep(700);
    assert.equal(await evaluate('__solarTest.draws'),before,'draw after route unmount: '+label);
    const after=await metrics();
    report.lifecycle[label]={drawsAfterRoute:before,heap:after.JSHeapUsedSize,listeners:after.JSEventListeners};
    await evaluate('history.forward()');
    await waitFor(()=>evaluate('location.pathname==="/work/" && !!document.querySelector("[data-solar-open]")'),'forward to Work');
    assert.equal(await evaluate('!!document.querySelector(".solar-explorer-dialog")'),false,'forward reopened explorer');
    await save();
  }
  // Block the runtime fetch on a cold document, then leave before it resolves.
  await enterWork();
  const runtimeName=Object.entries(manifest.bundles).find(([,b])=>b.origins?.some(o=>o.replaceAll('\\','/').endsWith('src/solar-explorer/runtime.ts')))?.[0];
  assert.ok(runtimeName,'missing runtime chunk');
  await cdp('Fetch.enable',{patterns:[{urlPattern:'*'+runtimeName,requestStage:'Request'}]});
  await click('[data-solar-open]');
  await waitFor(()=>pausedRequest,'paused engine request');
  await backDuring('initial-engine-import');
  await cdp('Fetch.continueRequest',{requestId:pausedRequest.requestId});pausedRequest=undefined;
  await cdp('Fetch.disable');await sleep(800);
  assert.equal(await evaluate('__solarTest.draws'),0,'renderer initialized after leaving during import');
  // Delay one geography import while the other bodies are loading.
  await enterWork();
  const datasetName=[...solarChunks].find(name=>name!==runtimeName);
  await cdp('Fetch.enable',{patterns:[{urlPattern:'*'+datasetName,requestStage:'Request'}]});
  await click('[data-solar-open]');
  await waitFor(()=>pausedRequest,'paused geography request');
  await backDuring('pending-geography');
  const afterDataset=await evaluate('__solarTest.draws');
  await cdp('Fetch.continueRequest',{requestId:pausedRequest.requestId});pausedRequest=undefined;
  await cdp('Fetch.disable');await sleep(800);
  assert.equal(await evaluate('__solarTest.draws'),afterDataset,'renderer resumed after leaving during geography import');
  // Closing the native dialog also invalidates an in-flight geography result.
  await enterWork();
  await cdp('Fetch.enable',{patterns:[{urlPattern:'*'+datasetName,requestStage:'Request'}]});
  await click('[data-solar-open]');
  await waitFor(()=>pausedRequest,'paused geography before modal close');
  await close();
  const closedDraws=await evaluate('__solarTest.draws');
  await cdp('Fetch.continueRequest',{requestId:pausedRequest.requestId});pausedRequest=undefined;
  await cdp('Fetch.disable');await sleep(500);
  assert.equal(await evaluate('__solarTest.draws'),closedDraws);
  await open();await close();
  // Failed geography leaves the explorer dismissible and a fresh page can recover.
  await enterWork();
  await cdp('Fetch.enable',{patterns:[{urlPattern:'*'+datasetName,requestStage:'Request'}]});
  await click('[data-solar-open]');
  await waitFor(()=>pausedRequest,'paused geography to fail');
  await cdp('Fetch.failRequest',{requestId:pausedRequest.requestId,errorReason:'Failed'});pausedRequest=undefined;
  await cdp('Fetch.disable');
  await waitFor(()=>evaluate('document.querySelector("[data-solar-status]")?.textContent.includes("Could not load geography")'),'geography failure status');
  await close();
  await enterWork();await open();await close();
  // Start each interaction on the Work route and leave through browser history.
  await enterWork();await open();await select('goblect');
  await backDuring('first-planet-travel-and-generation');
  await open();await select('goblect');await sleep(2500);
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x:720,y:405,button:'left',buttons:1,clickCount:1});
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:820,y:420,button:'left',buttons:1});
  await backDuring('active-planet-drag');
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:820,y:420,button:'left',buttons:0,clickCount:1});
  await open();await select('goblect');await sleep(2500);await wheel(3,-280);
  await backDuring('active-zoom');
  // Verify the integrated canvas obeys the existing visibility logic.
  await open();await select('goblect');
  const other=await cdp('Target.createTarget',{url:'about:blank'});
  await cdp('Target.activateTarget',{targetId:other.targetId});
  await waitFor(()=>evaluate('document.hidden'),'actual hidden tab');
  await sleep(150);const hiddenDraws=await evaluate('__solarTest.draws');await sleep(1200);
  assert.equal(await evaluate('__solarTest.draws'),hiddenDraws,'solar renders in hidden tab');
  await cdp('Target.activateTarget',{targetId:target.id});
  await cdp('Target.closeTarget',{targetId:other.targetId});
  await waitFor(()=>evaluate('!document.hidden'),'foreground');await sleep(1600);
  report.lifecycle.hidden={hiddenDraws,foregroundDraws:await evaluate('__solarTest.draws')};await close();
  // Emulated portrait device: verify sizing, body selection and a single touch drag.
  await cdp('Emulation.setDeviceMetricsOverride',{width:800,height:1280,deviceScaleFactor:2,mobile:true});
  await cdp('Emulation.setTouchEmulationEnabled',{enabled:true});
  await sleep(300);const mobile=await open();
  assert.deepEqual(mobile.canvas,{width:1600,height:2560,css:[800,1280]});
  assert.equal(await evaluate('document.querySelector("[data-solar-system]").hidden'),true,'portrait overview is showing a return button');
  await select('senkosh');await sleep(3200);await screen('integrated-tablet-senkosh');
  const mobileBefore=await evaluate('__solarTest.draws');
  await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:400,y:640}]});
  for(let i=0;i<10;i++){await cdp('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:400+i*8,y:640+i*3}]});await sleep(35)}
  await cdp('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await sleep(400);
  assert.ok(await evaluate('__solarTest.draws')>mobileBefore,'touch rotation did not render');
  report.mobile={canvas:mobile.canvas,drawsBefore:mobileBefore,drawsAfter:await evaluate('__solarTest.draws')};
  await select('goblect');await sleep(3600);
  const centerPixels = () => evaluate(`(()=>{
    const canvas=document.querySelector('#solar-canvas');
    const {data}=canvas.getContext('2d').getImageData(canvas.width/2-32,canvas.height/2-32,64,64);
    return data.reduce((hash,byte)=>Math.imul(hash^byte,16777619),2166136261)>>>0;
  })()`);
  const beforePinch=await centerPixels();
  const pinchPoints = spread => [{x:400-spread,y:640,id:1},{x:400+spread,y:640,id:2}];
  await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:pinchPoints(60)});
  for(let i=1;i<=12;i++){
    await cdp('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:pinchPoints(60+i*6)});
    await sleep(45);
  }
  await sleep(2100);
  const duringPinch=await centerPixels();
  assert.notEqual(duringPinch,beforePinch,'pinch did not change the focused body view');
  await cdp('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await sleep(2100);
  assert.equal(await centerPixels(),duringPinch,'releasing the pinch changed the settled view');
  await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:400,y:640,id:3}]});
  await cdp('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
  await sleep(1400);
  assert.equal(await centerPixels(),duringPinch,'touch cancellation changed the view');
  report.mobile.pinchHeldOnRelease=true;
  report.mobile.cancelPreservedView=true;
  await close();
  await cdp('Emulation.setTouchEmulationEnabled',{enabled:false});
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await save();
  // Matching fixed-time, full-size Canvas-only comparisons with preserved reference.
  const reference=process.env.SOLAR_REFERENCE_URL || 'http://127.0.0.1:4174/';
  await cdp('Page.navigate',{url:reference+'?t=2026-12-26T12%3A00%3A00Z'});
  await waitFor(()=>evaluate('window.__solar && __solar.getState().loadingCount===0'),'reference prototype');
  await sleep(500);await snapshot('overview','reference');
  for(const body of ['goblect',...ids]){await evaluate('__solar.focusBody('+JSON.stringify(body)+')');await sleep(3800);await snapshot(body,'reference')}
  async function compareImages(a, b) {
    if (a === b) return {exact:true,meanAbsoluteChannelDifference:0,differingPixels:0};
    const { result: { objectId } } = await cdp('Runtime.evaluate', { expression: 'globalThis' });
    try {
      const result = await cdp('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: `async function(a, b) {
          const image = async data => {
            const i = new Image();
            i.src = 'data:image/png;base64,' + data;
            await i.decode();
            const c = document.createElement('canvas');
            c.width = i.width;
            c.height = i.height;
            const ctx = c.getContext('2d');
            ctx.drawImage(i, 0, 0);
            return ctx.getImageData(0, 0, c.width, c.height);
          };
          const first = await image(a), second = await image(b);
          let changed = 0, sum = 0;
          for (let i = 0; i < first.data.length; i += 4) {
            let pixel = 0;
            for (let c = 0; c < 3; c++) pixel += Math.abs(first.data[i+c] - second.data[i+c]);
            if (pixel) changed++;
            sum += pixel;
          }
          return {exact:false,meanAbsoluteChannelDifference:sum/(first.width*first.height*3),differingPixels:changed,total:first.width*first.height};
        }`,
        arguments: [{ value: a }, { value: b }],
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    } finally {
      await cdp('Runtime.releaseObject', { objectId });
    }
  }
  report.parity=[];
  for(const name of ['overview','goblect',...ids]){
    const a=(await readFile(path.join(output,'integrated-'+name+'.png'))).toString('base64');
    const b=(await readFile(path.join(output,'reference-'+name+'.png'))).toString('base64');
    const diff = await compareImages(a, b);
    report.parity.push({name,...diff});console.log('parity',name,diff);
    assert.ok(diff.meanAbsoluteChannelDifference<1.5,'substantial visual difference: '+name);
  }
  await save();
}
