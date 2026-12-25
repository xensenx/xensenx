// Measure the deployed panel with Chromium and no automation dependencies.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [origin, out, mode = 'selection'] = process.argv.slice(2);
if (!origin || !out || !['selection', 'manual'].includes(mode)) {
  throw new Error('Usage: node scripts/benchmark-dictionary.mjs ORIGIN OUTPUT.json [selection|manual]');
}
const profile = await mkdtemp(path.join(tmpdir(), 'xensenx-dictionary-benchmark-'));
const browser = process.env.DICTIONARY_BROWSER_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
  '--window-size=1100,900', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
{ windowsHide: true, stdio: 'ignore' });
const settings = { latency: 110, downloadThroughput: 8_000_000 / 8, uploadThroughput: 2_000_000 / 8, connectionType: 'cellular4g' };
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
    if (url?.includes('/assets/dictionary/') || url?.includes('freedictionaryapi.com')) {
      window.dictionaryFetches.push({ url, start: performance.now() });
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
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${installTiming})()` }, sessionId);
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
    /\/assets\/dictionary\/|\/build\/|freedictionaryapi\.com/.test(value.url)).map(([, value]) => value);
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
  });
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
} finally {
  socket?.close();
  if (child.exitCode === null) {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
