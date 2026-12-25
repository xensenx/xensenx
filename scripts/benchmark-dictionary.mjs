// Measure the deployed panel with Chromium and no automation dependencies.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [origin, out, mode = 'selection'] = process.argv.slice(2);
if (!origin || !out || !['selection', 'manual', 'predictive', 'navigation', 'active'].includes(mode)) {
  throw new Error('Usage: node scripts/benchmark-dictionary.mjs ORIGIN OUTPUT.json [selection|manual|predictive|navigation|active]');
}
const profile = await mkdtemp(path.join(tmpdir(), 'xensenx-dictionary-benchmark-'));
const browser = process.env.DICTIONARY_BROWSER_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
  '--window-size=1100,900', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
{ windowsHide: true, stdio: 'ignore' });
const slow = process.env.DICTIONARY_NETWORK_PROFILE === 'slow';
const prefetchDisabled = process.env.DICTIONARY_DISABLE_PREFETCH === '1';
const settings = slow ? { latency: 300, downloadThroughput: 1_500_000 / 8, uploadThroughput: 500_000 / 8, connectionType: 'cellular3g' } :
  { latency: 110, downloadThroughput: 8_000_000 / 8, uploadThroughput: 2_000_000 / 8, connectionType: 'cellular4g' };
const exact = ['computer', 'vectorization', 'language', 'signal', 'music', 'river', 'book', 'forest', 'mouse',
  'pixel', 'water', 'paint', 'red', 'quiet', 'clear', 'bright', 'soft', 'rapid', 'quickly', 'slowly', 'often',
  'inside', 'write', 'run', 'think', 'build', 'observe', 'create', 'read', 'draw', 'drive', 'look', 'cloud',
  'earth', 'storm', 'snow', 'wind', 'light', 'dark', 'time', 'work', 'salt', 'cat', 'dog', 'tree', 'window',
  'café', 'Polish', 'polish', 'ice cream', 'credit card', 'New York', 'high school', 'mother-in-law'];
const morphology = ['mice', 'went', 'written', 'geese', 'children', 'walked', 'jumping', 'brighter', 'quickest',
  'tries', 'chopped', 'dancing'];
const cold = ['computer', 'vectorization', 'quiet', 'rapid', 'café', 'ice cream', 'Polish', 'river', 'look',
  'writing', 'went', 'quickest'];
const external = ['and', 'the', 'electroencephalographically', 'doomscrolling', 'enshittification'];
const rows = [];
const pageLoads = [];
const predictiveSnapshots = [];
let socket;
let id = 0;
const pending = new Map();
const networks = new Map();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(read, label) {
  for (let count = 0; count < 200; count++) {
    const value = await read().catch(() => undefined);
    if (value) return value;
    await delay(40);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function cdp(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
}

async function evaluate(sessionId, expression) {
  const reply = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
  return reply.result.value;
}

// Runs in the page. Resource Timing supplies Chrome's decoded and encoded body
// sizes. The CDP stream separately captures headers and connection information.
function installTiming() {
  const original = window.fetch;
  window.dictionaryFetches = [];
  window.fetch = function (...args) {
    const url = typeof args[0] === 'string' ? args[0] : args[0]?.url;
    if (url?.includes('/assets/dictionary/') || url?.includes('/assets/dictionary-plans/') || url?.includes('freedictionaryapi.com')) {
      const entry = { url, start: performance.now() };
      window.dictionaryFetches.push(entry);
      args[1]?.signal?.addEventListener('abort', () => { entry.aborted = performance.now(); }, { once: true });
    }
    return original.apply(this, args);
  };
  performance.setResourceTimingBufferSize(1500);
  const parse = JSON.parse;
  window.dictionaryParses = [];
  JSON.parse = function (value, ...rest) {
    if (typeof value !== 'string' || value.length < 2000 || !value.startsWith('{"')) return parse.call(this, value, ...rest);
    const start = performance.now();
    const result = parse.call(this, value, ...rest);
    window.dictionaryParses.push({ start, ms: performance.now() - start, chars: value.length });
    return result;
  };
}

function measure(word, inputMode) {
  const panel = document.querySelector('.dict-panel');
  return new Promise(resolve => {
    let open, definition, settled, result;
    function frame() {
      const at = performance.now() - start;
      const style = getComputedStyle(panel);
      if (style.visibility === 'visible' && +style.opacity >= 0.5 && panel.getBoundingClientRect().left < innerWidth) {
        open ??= at;
        if (+style.opacity >= 0.99 && panel.getAnimations().length === 0) settled ??= at;
        const body = panel.querySelector('.dict-deftext');
        const error = panel.querySelector('.dict-empty');
        if (body || error) {
          definition ??= at;
          result ??= { text: (body || error).textContent, source: panel.querySelector('.dict-source')?.textContent };
        }
      }
      if ((definition !== undefined && settled !== undefined) || at > 11000) {
        resolve({ start, open, definition, settled, result,
          fetches: window.dictionaryFetches.filter(f => f.start >= start - 1),
          parses: window.dictionaryParses.filter(p => p.start >= start),
          resources: performance.getEntriesByType('resource').filter(e => e.startTime >= start - 1).map(e => e.toJSON()) });
        return;
      }
      requestAnimationFrame(frame);
    }
    let start;
    if (inputMode === 'manual') {
      const input = document.querySelector('#dict-query');
      input.value = word;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      start = performance.now();
      input.form.requestSubmit();
    } else if (inputMode === 'page') {
      const walker = document.createTreeWalker(document.querySelector('.page-content'), NodeFilter.SHOW_TEXT);
      let node;
      let position = -1;
      while ((node = walker.nextNode())) {
        position = node.data.indexOf(word);
        if (position >= 0 && node.parentElement.checkVisibility()) break;
      }
      if (!node) throw new Error('Page word not found: ' + word);
      const range = document.createRange();
      range.setStart(node, position);
      range.setEnd(node, position + word.length);
      start = performance.now();
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    } else {
      let target = document.querySelector('#dictionary-benchmark-word');
      if (!target) {
        target = document.createElement('span');
        target.id = 'dictionary-benchmark-word';
        document.querySelector('.page-content').prepend(target);
      }
      target.textContent = word;
      const range = document.createRange();
      range.selectNodeContents(target);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      start = performance.now();
    }
    requestAnimationFrame(frame);
  });
}

async function openPage(context) {
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank', browserContextId: context });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  networks.set(sessionId, new Map());
  await cdp('Page.enable', {}, sessionId);
  await cdp('Network.enable', {}, sessionId);
  await cdp('Network.emulateNetworkConditions', { offline: false, ...settings }, sessionId);
  const policyOverride = prefetchDisabled ? `;if(navigator.connection)Object.defineProperty(navigator.connection,'saveData',{value:true,configurable:true})` : '';
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${installTiming})()${policyOverride}` }, sessionId);
  await cdp('Page.navigate', { url: new URL('/about-me/', origin).href }, sessionId);
  await waitFor(() => evaluate(sessionId, '!!document.querySelector(".dict-panel") && document.readyState !== "loading"'), 'dictionary markup');
  return { targetId, sessionId };
}

async function sample(page, word, group, input = 'selection') {
  const { sessionId } = page;
  if (input === 'manual') {
    const visible = await evaluate(sessionId, '!!document.querySelector("#dict-query")');
    if (!visible) {
      await evaluate(sessionId, 'document.querySelector("[data-dictionary-open]").click()');
      await waitFor(() => evaluate(sessionId, '!!document.querySelector("#dict-query")'), 'manual lookup');
    }
  }
  const oldRequests = new Set(networks.get(sessionId).keys());
  const row = await evaluate(sessionId, `(${measure})(${JSON.stringify(word)}, ${JSON.stringify(input)})`);
  row.network = [...networks.get(sessionId).entries()].filter(([key, value]) => !oldRequests.has(key) &&
    /\/assets\/dictionary\/|\/assets\/dictionary-plans\/|\/build\/|freedictionaryapi\.com/.test(value.url)).map(([, value]) => value);
  rows.push({ word, group, ...row });
  console.log(group, word, row.definition?.toFixed(0) ?? 'timeout', row.result?.source ?? row.result?.text?.slice(0, 55), row.fetches.length);
  await evaluate(sessionId, `getSelection().removeAllRanges(); document.querySelector('#dict-close')?.click(); true`);
  await waitFor(() => evaluate(sessionId, '!document.querySelector(".dict-panel.is-open")'), 'panel close').catch(() => undefined);
  await delay(235);
}

try {
  const port = await waitFor(async () => Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]), 'DevTools');
  const info = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  socket = new WebSocket(info.webSocketDebuggerUrl);
  await once(socket, 'open');
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const command = pending.get(message.id);
      pending.delete(message.id);
      message.error ? command.reject(new Error(message.error.message)) : command.resolve(message.result);
      return;
    }
    const { method, params, sessionId } = message;
    const requests = networks.get(sessionId);
    if (!requests || !params?.requestId) return;
    if (method === 'Network.requestWillBeSent') requests.set(params.requestId, { url: params.request.url, start: params.timestamp });
    const request = requests.get(params.requestId);
    if (!request) return;
    if (method === 'Network.requestServedFromCache') request.cache = true;
    if (method === 'Network.responseReceived') {
      const { status, headers, protocol, timing, connectionReused, fromDiskCache } = params.response;
      const wanted = ['cache-control', 'cf-cache-status', 'cf-ray', 'age', 'content-encoding', 'content-length', 'server-timing'];
      Object.assign(request, { status, headers: Object.fromEntries(Object.entries(headers).filter(([key]) => wanted.includes(key.toLowerCase()))),
        protocol, timing, connectionReused, fromDiskCache });
    }
    if (method === 'Network.responseReceivedExtraInfo') request.networkStatus = params.statusCode;
    if (method === 'Network.loadingFinished') Object.assign(request, { end: params.timestamp, encodedDataLength: params.encodedDataLength });
    if (method === 'Network.loadingFailed') Object.assign(request, { end: params.timestamp, canceled: params.canceled, error: params.errorText });
  });
  if (mode === 'active') {
    const overlaps = [];
    for (const word of ['river', 'salt', 'mouse', 'window', 'storm', 'snow', 'wind', 'quiet', 'credit card']) {
      const { browserContextId } = await cdp('Target.createBrowserContext', { disposeOnDetach: true });
      try {
        const page = await openPage(browserContextId);
        await waitFor(() => evaluate(page.sessionId, `window.dictionaryFetches.some(f => f.url.includes('/predictive/') && !f.aborted && !performance.getEntriesByType('resource').some(r => r.name.endsWith(f.url) && r.startTime >= f.start - 10))`), 'in-flight predictive resource');
        await sample(page, word, 'active-prefetch');
        const row = rows.at(-1);
        overlaps.push(await evaluate(page.sessionId, `({ word: ${JSON.stringify(word)}, start: ${row.start},
          active: window.dictionaryFetches.filter(f => f.url.includes('/predictive/') && f.start <= ${row.start} && (!f.aborted || f.aborted >= ${row.start}) && !performance.getEntriesByType('resource').some(r => r.name.endsWith(f.url) && r.responseEnd < ${row.start})),
          resources: performance.getEntriesByType('resource').filter(r => r.name.includes('/predictive/')).map(r => r.toJSON()) })`));
      } finally { await cdp('Target.disposeBrowserContext', { browserContextId }); }
    }
    await writeFile(out, JSON.stringify({ origin, mode, settings, browser: info.Browser, rows, overlaps }, null, 2));
  } else if (mode === 'predictive') {
    const words = ['computer', 'vectorization', 'science', 'student', 'applications', 'models', 'practical', 'information technology', 'computer science', 'writing style', 'leisure time', 'Sen'];
    for (const word of (slow ? cold.slice(0, 3) : cold.slice(0, 6))) {
      const { browserContextId } = await cdp('Target.createBrowserContext', { disposeOnDetach: true });
      try {
        const page = await openPage(browserContextId);
        await sample(page, word, 'session-cold');
        const timing = await evaluate(page.sessionId, `({ navigation: performance.getEntriesByType('navigation')[0].toJSON(), page: performance.getEntriesByType('resource').filter(e => e.startTime < ${rows.at(-1).start}).map(e => e.toJSON()), paint: performance.getEntriesByType('paint').map(e => e.toJSON()) })`);
        pageLoads.push({ word, ...timing });
      } finally { await cdp('Target.disposeBrowserContext', { browserContextId }); }
    }
    const { browserContextId } = await cdp('Target.createBrowserContext', { disposeOnDetach: true });
    const page = await openPage(browserContextId);
    await cdp('Performance.enable', {}, page.sessionId);
    const snapshot = async label => {
      const timing = await evaluate(page.sessionId, `({ at: performance.now(), navigation: performance.getEntriesByType('navigation')[0].toJSON(),
        resources: performance.getEntriesByType('resource').filter(e => /dictionary/.test(e.name)).map(e => e.toJSON()),
        fetches: window.dictionaryFetches, heap: performance.memory?.usedJSHeapSize })`);
      const metrics = await cdp('Performance.getMetrics', {}, page.sessionId);
      predictiveSnapshots.push({ label, ...timing, metrics: metrics.metrics });
    };
    await snapshot('selectable');
    await delay(1000);
    await snapshot('first-second');
    // If a pack request is active, time an unrelated lookup while it is still
    // downloading. The short timeout also makes this usable on Phase 4.
    for (let attempt = 0; attempt < 20; attempt++) {
      if (await evaluate(page.sessionId, `window.dictionaryFetches.some(f => f.url.includes('/predictive/') && !f.aborted && !performance.getEntriesByType('resource').some(r => r.name.endsWith(f.url) && r.startTime >= f.start - 10))`)) break;
      await delay(100);
    }
    await sample(page, 'forest', 'during-background');
    for (const [label, wait] of [['early', 1000], ['middle', 2000], ['late', 4000], ['settled', 5000]]) {
      await delay(wait);
      await snapshot(label);
    }
    await cdp('HeapProfiler.collectGarbage', {}, page.sessionId);
    await snapshot('prepared-heap');
    for (const word of (slow ? words.slice(0, 6) : words)) await sample(page, word, 'page-vocabulary', 'page');
    for (const word of (slow ? ['river', 'salt', 'mouse'] : ['river', 'salt', 'mouse', 'forest', 'window', 'storm', 'snow', 'wind', 'quiet', 'credit card'])) {
      await sample(page, word, 'arbitrary');
      await sample(page, word, 'memory-repeat');
    }
    for (const word of ['xylophone', 'geese', 'ice cream']) await sample(page, word, 'manual', 'manual');
    await snapshot('after-lookups');
    const second = await openPage(browserContextId);
    await sample(second, 'lexicon', 'warmup');
    for (const word of ['river', 'salt', 'mouse']) await sample(second, word, 'http-repeat');
    await cdp('Target.closeTarget', { targetId: second.targetId });
    await cdp('Target.activateTarget', { targetId: page.targetId });
    await cdp('Network.emulateNetworkConditions', { offline: true, ...settings }, page.sessionId);
    await sample(page, 'river', 'offline-cached');
    await cdp('Network.emulateNetworkConditions', { offline: false, ...settings }, page.sessionId);
    await sample(page, 'telescope', 'restored');
    await cdp('Target.disposeBrowserContext', { browserContextId });
    await writeFile(out, JSON.stringify({ origin, mode, settings, browser: info.Browser, pageLoads, predictiveSnapshots, rows }, null, 2));
  } else if (mode === 'navigation') {
    const { browserContextId } = await cdp('Target.createBrowserContext', { disposeOnDetach: true });
    const page = await openPage(browserContextId);
    await sample(page, 'computer', 'navigation-warmup', 'page');
    const transitions = [];
    for (let turn = 0; turn < 3; turn++) {
      for (const [pathname, selector] of [['/work/', '.work-tab'], ['/', '#main-page'], ['/about-me/', '.about-body']]) {
        await delay(450);
        const before = await evaluate(page.sessionId, `({ origin: performance.timeOrigin, at: performance.now(), pending: window.dictionaryFetches.filter(f=>f.url.includes('/predictive/')&&!f.aborted&&!performance.getEntriesByType('resource').some(r=>r.name.endsWith(f.url)&&r.startTime>=f.start-10)).length })`);
        const inFlight = [...networks.get(page.sessionId).values()].filter(request => request.url.includes('/predictive/') && !request.end);
        const start = performance.now();
        const point = await evaluate(page.sessionId, `(() => {const link=[...document.querySelectorAll('a[href="${pathname}"]')].find(a=>a.checkVisibility());
          if(!link)return null; link.scrollIntoView({block:'center',behavior:'instant'});const r=link.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
        if (!point) throw new Error(`No visible navigation link for ${pathname}`);
        await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 }, page.sessionId);
        await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 }, page.sessionId);
        await waitFor(() => evaluate(page.sessionId, `location.pathname === ${JSON.stringify(pathname)} && !!document.querySelector(${JSON.stringify(selector)})`), 'route transition');
        const after = await evaluate(page.sessionId, `({ origin: performance.timeOrigin, routeResources: performance.getEntriesByType('resource').filter(r=>r.startTime>=${before.at}&&r.name.includes('q-data.json')).map(r=>r.toJSON()) })`);
        transitions.push({ pathname, ms: performance.now() - start, sameDocument: before.origin === after.origin, pendingPredictiveRequests: before.pending, canceledPredictiveRequests: inFlight.filter(request => request.canceled).length, routeResources: after.routeResources });
      }
      await sample(page, 'computer', 'return-to-page', 'page');
    }
    await cdp('Target.disposeBrowserContext', { browserContextId });
    await writeFile(out, JSON.stringify({ origin, mode, settings, browser: info.Browser, prefetchDisabled, transitions, rows }, null, 2));
  } else {
  for (const word of cold) {
    const { browserContextId } = await cdp('Target.createBrowserContext', { disposeOnDetach: true });
    try {
      const page = await openPage(browserContextId);
      await sample(page, word, 'session-cold', mode);
      const timing = await evaluate(page.sessionId, `({ navigation: performance.getEntriesByType('navigation')[0].toJSON(),
        page: performance.getEntriesByType('resource').filter(e => e.startTime < ${rows.at(-1).start}).map(e => e.toJSON()),
        paint: performance.getEntriesByType('paint').map(e => e.toJSON()) })`);
      pageLoads.push({ word, ...timing });
    } finally { await cdp('Target.disposeBrowserContext', { browserContextId }); }
  }
  const { browserContextId } = await cdp('Target.createBrowserContext', { disposeOnDetach: true });
  const warm = await openPage(browserContextId);
  await sample(warm, 'lexicon', 'warmup', mode);
  for (const [group, words] of [['exact', exact], ['morphology', morphology], ['fallback-probe', external]]) {
    for (const word of words) {
      await sample(warm, word, group, mode);
      if (group === 'exact') await sample(warm, word, 'memory-repeat', mode);
    }
  }
  for (const word of ['computer', 'river', 'quiet', 'mouse', 'cloud', 'read', 'light', 'dark', 'café', 'ice cream', 'high school', 'vectorization']) {
    const page = await openPage(browserContextId);
    await sample(page, 'lexicon', 'warmup', mode);
    await sample(page, word, 'http-repeat', mode);
    await cdp('Target.closeTarget', { targetId: page.targetId });
  }
  await cdp('Target.disposeBrowserContext', { browserContextId });
  await writeFile(out, JSON.stringify({ origin, mode, settings, browser: info.Browser, pageLoads, rows }, null, 2));
  }
} finally {
  socket?.close();
  if (child.exitCode === null) {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
