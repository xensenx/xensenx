// Targeted smoke test of the built static site using an installed Chromium browser.
// No browser automation dependency or external contact submission is required.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, 'dist');
const browser = process.env.DICTIONARY_BROWSER_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const profile = await mkdtemp(path.join(tmpdir(), 'xensenx-dictionary-browser-'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.otf': 'font/otf', '.png': 'image/png', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg' };
const server = createServer(async (req, res) => {
  try {
    let filename = path.resolve(dist, '.' + decodeURIComponent(new URL(req.url, 'http://localhost').pathname));
    if (filename !== dist && !filename.startsWith(dist + path.sep)) throw new Error('Outside build');
    if ((await stat(filename)).isDirectory()) filename = path.join(filename, 'index.html');
    res.writeHead(200, { 'Content-Type': mime[path.extname(filename)] || 'application/octet-stream' });
    res.end(await readFile(filename));
  } catch { res.writeHead(404); res.end('Not found'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const site = `http://127.0.0.1:${server.address().port}`;
const child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--window-size=1100,900', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
let socket;
const commands = new Map();
let id = 0;
const externalRequests = [];
const localRequests = [];
const contactRequests = [];
const exceptions = [];
let mockApi = false;

async function waitFor(fn, label, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const result = await fn();
    if (result) return result;
    await delay(80);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const command = ++id;
    commands.set(command, { resolve, reject });
    socket.send(JSON.stringify({ id: command, method, params }));
  });
}

async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ' ' + result.exceptionDetails.exception?.description);
  return result.result.value;
}

async function waitPanel(text) {
  await waitFor(() => evaluate(`document.querySelector('.dict-panel.is-open')?.innerText.includes(${JSON.stringify(text)}) === true`), text);
  return evaluate('document.querySelector(".dict-panel").innerText');
}

async function navigate(route) {
  await cdp('Page.navigate', { url: site + route });
  await waitFor(() => evaluate(`location.pathname === ${JSON.stringify(route)} && document.readyState === 'complete' && !!document.querySelector('.dict-panel')`).catch(() => false), route);
  // Give the resumable document-ready listener time to attach.
  await delay(450);
}

async function selectPageWord(word) {
  const encoded = JSON.stringify(word);
  await evaluate(`(() => { const root=document.querySelector('.page-content'); const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT); let node; while(node=walker.nextNode()){const i=node.data.indexOf(${encoded});if(i>=0){const range=document.createRange();range.setStart(node,i);range.setEnd(node,i+${encoded}.length);const selection=getSelection();selection.removeAllRanges();selection.addRange(range);return true;}}throw Error('word not found');})()`);
}

async function mouseSelectWord(word) {
  const encoded = JSON.stringify(word);
  const point = await evaluate(`(() => {const walker=document.createTreeWalker(document.querySelector('.page-content'),NodeFilter.SHOW_TEXT);let node;while(node=walker.nextNode()){const i=node.data.indexOf(${encoded});if(i>=0){node.parentElement.scrollIntoView({block:'center'});const range=document.createRange();range.setStart(node,i);range.setEnd(node,i+${encoded}.length);const r=range.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};}}throw Error('word not found');})()`);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 2 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 2 });
  await waitFor(() => evaluate(`getSelection().toString()===${encoded}`), `mouse selection ${word}`);
}

async function click(selector) {
  await delay(250);
  const point = await evaluate(`(() => {const e=document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({block:'center',behavior:'instant'}); const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
}

async function selectEditor(word, prefix = '', suffix = '') {
  await evaluate(`(() => { const editor=document.querySelector('#mc-body');editor.focus();editor.textContent=${JSON.stringify(prefix + word + suffix)};editor.dispatchEvent(new InputEvent('input',{bubbles:true}));const range=document.createRange();range.setStart(editor.firstChild,${prefix.length});range.setEnd(editor.firstChild,${prefix.length + word.length});getSelection().removeAllRanges();getSelection().addRange(range);})()`);
}

async function submitDictionaryWord(word) {
  await evaluate('document.querySelector("#dict-query").select()');
  await cdp('Input.insertText', { text: word });
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
}

try {
  const port = await waitFor(async () => {
    try { return Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); } catch { return false; }
  }, 'Chromium DevTools');
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const pending = commands.get(message.id);
      commands.delete(message.id);
      if (pending) message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result);
    } else if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    else if (message.method === 'Network.requestWillBeSent') {
      const url = message.params.request.url;
      if (url.includes('/assets/dictionary/') && url.endsWith('.json')) localRequests.push(url);
      if (url.startsWith('https://freedictionaryapi.com/api/v1/entries/en/')) externalRequests.push(url);
      if (url.startsWith('https://api.web3forms.com/')) contactRequests.push(url);
    } else if (message.method === 'Fetch.requestPaused') {
      const requestId = message.params.requestId;
      if (message.params.request.url.startsWith('https://api.web3forms.com/')) {
        void cdp('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(error => exceptions.push(error.message));
      } else if (mockApi) {
        const word = decodeURIComponent(new URL(message.params.request.url).pathname.split('/').at(-1));
        const body = { word, entries: [{ language: { code: 'en', name: 'English' }, partOfSpeech: 'noun', pronunciations: [], senses: [{ definition: 'Test-only external definition' }], synonyms: [], antonyms: [] }], source: { url: `https://en.wiktionary.org/wiki/${word}`, license: { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' } } };
        void cdp('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: site }], body: Buffer.from(JSON.stringify(body)).toString('base64') }).catch(error => exceptions.push(error.message));
      } else void cdp('Fetch.continueRequest', { requestId }).catch(error => exceptions.push(error.message));
    }
  });
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
  await navigate('/about-me/');
  const start = performance.now();
  await mouseSelectWord('vectorization');
  await waitPanel('pixel-based imagery');
  const cold = performance.now() - start;
  assert.equal(externalRequests.length, 0);
  await click('#dict-close');
  await evaluate('getSelection().removeAllRanges()');
  await delay(180);
  const warmStart = performance.now();
  await selectPageWord('vectorization');
  await waitPanel('pixel-based imagery');
  console.log(`Local browser selection → result (loopback, sampling includes debounce): cold ${cold.toFixed(0)} ms, warm ${(performance.now() - warmStart).toFixed(0)} ms`);
  console.log(`Runtime local partition requests after cold and repeat lookup: ${localRequests.length}`);
  await click('#dict-close');
  await evaluate('getSelection().removeAllRanges()');
  await delay(150);
  await evaluate(`document.querySelector('.page-content').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch'}))`);
  await selectPageWord('science');
  await delay(180);
  assert.equal(await evaluate('!!document.querySelector(".dict-panel.is-open")'), false);
  await evaluate(`document.querySelector('.page-content').dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerType:'touch'}))`);
  await waitPanel('particular branch of scientific knowledge');
  console.log('Simulated native touch-selection cancellation/release passed.');
  await navigate('/contact/');
  await evaluate(`(() => { const editor=document.querySelector('#mc-body');editor.focus();editor.textContent='running';editor.dispatchEvent(new InputEvent('input',{bubbles:true}));const range=document.createRange();range.setStart(editor.firstChild,7);range.collapse(true);getSelection().removeAllRanges();getSelection().addRange(range);})()`);
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', modifiers: 10, windowsVirtualKeyCode: 37 });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', modifiers: 10, windowsVirtualKeyCode: 37 });
  await waitFor(() => evaluate('getSelection().toString() === "running"'), 'keyboard selection');
  await waitPanel('Inflected form');
  assert.equal(await evaluate('document.querySelector("#mc-body").innerText'), 'running');
  await click('#dict-close');
  await waitFor(() => evaluate('!document.querySelector(".dict-panel.is-open")'), 'panel close before reselect');
  await evaluate('getSelection().removeAllRanges()');
  await selectEditor('running');
  await waitPanel('Inflected form');
  await click('.mc-tool[data-cmd="bold"]');
  assert.equal(await evaluate('document.querySelector("#mc-body").textContent'), 'running');
  await waitFor(() => evaluate('!!document.querySelector("#mc-body b, #mc-body strong, #mc-body span[style*=font-weight]")'), 'existing bold formatting', 3000);
  console.log('Keyboard selection, editable local lookup and existing rich-text bold formatting passed.');

  mockApi = true;
  await cdp('Fetch.enable', { patterns: [{ urlPattern: 'https://freedictionaryapi.com/api/v1/entries/en/*' }, { urlPattern: 'https://api.web3forms.com/*' }] });
  await evaluate(`document.querySelector("#mc-name").value="Illustrative Name";
    document.querySelector("#mc-email").value="illustrative@example.invalid";
    document.querySelector("#mc-subject").value="Unrelated subject"`);
  await selectEditor('zzyxprivatetestterm', 'Surrounding private text ', ' remains local');
  await waitPanel('Allow external lookup');
  assert.equal(externalRequests.length, 0, 'Editable selection must not trigger external request before consent');
  await evaluate('document.querySelector("#dict-query").form.requestSubmit()');
  await delay(200);
  await waitPanel('Allow external lookup');
  assert.equal(externalRequests.length, 0, 'Submitting an editor selection through the search field still requires consent');
  await click('.dict-panel .dict-action');
  await waitPanel('Test-only external definition');
  assert.equal(externalRequests.length, 1);
  assert.equal(decodeURIComponent(new URL(externalRequests[0]).pathname.split('/').at(-1)), 'zzyxprivatetestterm');
  assert.match(await evaluate('document.querySelector(".dict-panel").innerText'), /CC BY-SA 4\.0/);
  assert.equal(await evaluate('document.querySelector("#mc-body").innerText'), 'Surrounding private text zzyxprivatetestterm remains local');
  console.log('Editable consent, query-only transmission, source attribution and preserved editor text passed.');
  await click('#dict-close');
  await evaluate('getSelection().removeAllRanges(); document.querySelector("#mc-name").value="zzyxprivateperson";document.querySelector("#mc-name").focus();document.querySelector("#mc-name").select()');
  await waitPanel('No local definition found.');
  await evaluate('document.querySelector("#dict-query").form.requestSubmit()');
  await delay(200);
  await waitPanel('No local definition found.');
  assert.equal(externalRequests.length, 1);
  assert.equal(await evaluate('!!document.querySelector(".dict-panel .dict-action")'), false);
  console.log('Contact identity field did not offer or invoke external lookup.');
  await click('#dict-close');
  await waitFor(() => evaluate('!document.querySelector(".dict-panel.is-open")'), 'panel close before email selection');
  await evaluate('document.querySelector("#mc-email").focus(); document.querySelector("#mc-email").select()');
  await delay(200);
  assert.equal(externalRequests.length, 1, 'The email identity field may not trigger an external lookup');
  assert.equal(await evaluate('!!document.querySelector(".dict-panel .dict-action")'), false);
  await evaluate('document.querySelector("#mc-name").value="";document.querySelector("#mc-email").value=""');
  await click('#mc-send-btn');
  try {
    await waitFor(() => evaluate('document.querySelector("#mc-status").innerText.includes("Please enter your name")'), 'contact form validation', 3000);
  } catch (error) {
    console.log('Contact validation diagnostic', await evaluate(`({path:location.pathname,hasQuery:!!location.search,status:document.querySelector('#mc-status')?.innerText,active:document.activeElement?.id,sendDisabled:document.querySelector('#mc-send-btn')?.disabled})`));
    throw error;
  }
  assert.equal(contactRequests.length, 0);
  console.log('Existing contact form validation passed without sending a message.');

  await navigate('/about-me/');
  await evaluate(`document.querySelector('.page-content').insertAdjacentText('beforeend',' zzyxpublictestterm')`);
  await selectPageWord('zzyxpublictestterm');
  await waitPanel('Test-only external definition');
  assert.equal(externalRequests.length, 2);
  console.log('Automatic public fallback passed using a controlled API response.');
  await click('#dict-close');
  await waitFor(() => evaluate('!document.querySelector(".dict-panel.is-open")'), 'panel close before menu');
  await evaluate('getSelection().removeAllRanges()');
  await click('.site-brand-trigger');
  await click('[data-dictionary-open]');
  await waitFor(() => evaluate('document.activeElement?.id === "dict-query"'), 'manual dictionary focus');
  assert.match(await evaluate('document.querySelector("#dict-search-privacy").textContent'), /FreeDictionaryAPI\.com/);
  await click('.dict-help-button');
  await waitFor(() => evaluate('document.querySelector(".dict-help-button").getAttribute("aria-expanded") === "true" && getComputedStyle(document.querySelector("#dict-search-privacy")).visibility === "visible"'), 'dictionary privacy information visible');
  await click('#dict-query');
  await waitFor(() => evaluate('document.querySelector(".dict-help-button").getAttribute("aria-expanded") === "false"'), 'dictionary help dismissed on search focus');
  for (const [word, definition] of [['vectorization', 'pixel-based imagery'], ['and', 'phrases or clauses']]) {
    await submitDictionaryWord(word);
    await waitPanel(definition);
  }
  assert.equal(externalRequests.length, 2, 'Common conjunctions use the local supplement');
  assert.match(await evaluate('document.querySelector(".dict-attribution a")?.href'), /en\.wiktionary\.org\/wiki\/and#English/);
  await submitDictionaryWord('zzyxmanualtestterm');
  await waitPanel('Test-only external definition');
  assert.equal(externalRequests.length, 3);
  assert.equal(decodeURIComponent(new URL(externalRequests.at(-1)).pathname.split('/').at(-1)), 'zzyxmanualtestterm');
  console.log('Dropdown focus, keyboard submission, editing a lookup, grammar attribution and manual fallback passed.');
  if (process.argv.includes('--live')) {
    mockApi = false;
    await cdp('Fetch.disable');
    await click('#dict-close');
    await evaluate('getSelection().removeAllRanges();document.querySelector(".page-content").insertAdjacentText("beforeend"," electroencephalographically")');
    await delay(150);
    await selectPageWord('electroencephalographically');
    await waitPanel('By means of electroencephalography.');
    assert.equal(externalRequests.length, 4);
    console.log('Live public fallback over the real browser CORS request passed.');
    await navigate('/contact/');
    await selectEditor('Electroencephalographically', 'Surrounding test text ', ' is local');
    await waitPanel('Allow external lookup');
    assert.equal(externalRequests.length, 4, 'No capitalization retry without editable consent');
    await click('.dict-panel .dict-action');
    await waitPanel('By means of electroencephalography.');
    assert.deepEqual(externalRequests.slice(4).map(url => decodeURIComponent(new URL(url).pathname.split('/').at(-1))), ['Electroencephalographically', 'electroencephalographically']);
    assert.equal(await evaluate('document.querySelector("#mc-body").innerText'), 'Surrounding test text Electroencephalographically is local');
    console.log('Live capitalized contact-editor lookup passed after consent and lowercase retry.');
  }
  await navigate('/privacy/');
  const policy = await evaluate(`(() => {
    const page = document.querySelector('main.document-page');
    return { sections: [...page.querySelectorAll('h2,h3')].map(node => node.textContent),
      email: [...page.querySelectorAll('a[href^="mailto:"]')].map(link => link.href), text: page.innerText };
  })()`);
  assert.ok(policy.sections.includes('3. Dictionary') && policy.sections.includes('Local Lookups') && policy.sections.includes('External Lookups'));
  assert.deepEqual(policy.email, ['mailto:xensenx.dev@gmail.com', 'mailto:xensenx.dev@gmail.com']);
  assert.match(policy.text, /Cloudflare Web Analytics/);
  assert.match(policy.text, /session storage/);
  assert.match(policy.text, /manual dictionary searches/i);
  assert.match(policy.text, /your explicit consent is required/);
  assert.match(policy.text, /visible public website content/);
  console.log('Privacy page dictionary, consent, storage and contact disclosures passed.');

  await navigate('/about-me/');
  const plan = JSON.parse(await readFile(path.join(dist, 'assets/dictionary-plans/about-me/index.json'), 'utf8'));
  const prepared = plan.packs.find(pack => pack.keys.includes('computer'));
  assert.ok(prepared);
  await waitFor(() => evaluate(`performance.getEntriesByType('resource').some(entry => entry.name.includes('/predictive/${prepared.id}.json') && entry.responseEnd > 0)`), 'actual page vocabulary pack');
  const beforePrepared = localRequests.length;
  await selectPageWord('computer');
  await waitPanel('WordNet');
  assert.ok(!localRequests.slice(beforePrepared).some(url => /\/\d{4}\.json$/.test(url)), 'Prefetched page word needs no authoritative shard request');
  console.log('Actual Qwik page preparation serves a visible word from parsed shared data.');

  // A standalone, unpublished browser fixture runs the same scheduler against
  // controlled latency and data. Qwik integration is exercised above.
  await cdp('Page.navigate', { url: site + '/_dictionary-fixture' });
  await waitFor(() => evaluate('location.pathname === "/_dictionary-fixture" && document.readyState === "complete"'), 'synthetic fixture');
  const fixture = await build({ stdin: { contents: `export * from './src/dictionary/predictive'; export * from './src/dictionary/local';
    export * from './src/dictionary/normalize';`, resolveDir: root }, bundle: true, write: false, format: 'iife', globalName: 'Fixture', platform: 'browser' });
  await evaluate(`${fixture.outputFiles[0].text}\ntrue`);
  const stress = await evaluate(`(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const requests = [], failures = [];
    let concurrent = 0, peak = 0, offline = false, fail = false;
    const connection = Object.assign(new EventTarget(), { effectiveType: '4g', downlink: 8, rtt: 110, saveData: false });
    Object.defineProperty(navigator, 'connection', { configurable: true, value: connection });
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => !offline });
    const fetcher = async (url, options) => {
      requests.push(String(url));
      concurrent++; peak = Math.max(peak, concurrent);
      try {
        await new Promise((resolve, reject) => {
          const abort = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); };
          const timer = setTimeout(() => { options.signal.removeEventListener('abort', abort); resolve(); }, 65);
          options.signal.addEventListener('abort', abort, { once: true });
          if (options.signal.aborted) abort();
        });
        if (offline || fail) throw Error('controlled network failure');
        if (String(url).includes('dictionary-plans')) return new Response('', { status: 404 });
        return new Response(JSON.stringify({ records: {}, related: {} }), { headers: { 'Content-Type': 'application/json' } });
      } finally { concurrent--; }
    };
    window.fetch = fetcher;
    const local = new Fixture.LocalDictionary(fetcher);
    let root, stop;
    const route = (name, html) => {
      stop?.(); root?.remove(); root = document.createElement('main'); root.innerHTML = html; document.body.append(root);
      stop = Fixture.watchPrefetch(root, local, '/' + name + '/');
    };
    route('private', '<p>science</p><form><textarea>hippopotamus</textarea><input type="hidden" value="quokka"></form><div contenteditable>aardvark</div><p hidden>platypus</p><p data-private>crocodile</p>');
    await sleep(900);
    const privateBuckets = ['hippopotamus','quokka','aardvark','platypus','crocodile'].map(word => '/' + String(Fixture.bucketFor(word)).padStart(4,'0') + '.json');
    if (requests.some(url => privateBuckets.some(bucket => url.endsWith(bucket)))) failures.push('private vocabulary request');
    const before = requests.length;
    root.insertAdjacentHTML('beforeend', '<p>newlyintroducedpublicword</p>');
    await sleep(500);
    if (!requests.slice(before).some(url => url.endsWith('/' + String(Fixture.bucketFor('newlyintroducedpublicword')).padStart(4,'0') + '.json'))) failures.push('dynamic content not discovered');
    const removed = requests.length;
    const transient = document.createElement('p'); transient.textContent = 'transientremovedword'; root.append(transient); transient.remove();
    await sleep(250);
    if (requests.length !== removed) failures.push('removed node scheduled');
    route('large', '<p>' + 'science computer ice cream '.repeat(25000) + '</p>');
    await sleep(1500);
    const afterLarge = requests.length;
    for (let index = 0; index < 50; index++) { route('rapid-' + index, '<p>unique' + index + ' common words</p>'); await sleep(4); }
    await sleep(900);
    const rapid = requests.slice(afterLarge);
    if (rapid.some(url => url.includes('/rapid-') && !url.includes('/rapid-49/'))) failures.push('obsolete route request');
    for (let index = 0; index < 5; index++) { route('active-' + index, '<p>activeword' + index + '</p>'); await sleep(230); }
    stop(); await sleep(150);
    if (concurrent !== 0) failures.push('abandoned active route remained subscribed');
    route('navigation-intent', '<p>photosynthesis</p><a href="/next-document/">next</a>');
    for (let index = 0; index < 100 && !concurrent; index++) await sleep(10);
    if (!concurrent) failures.push('navigation intent fixture did not start a request');
    const link = root.querySelector('a'); link.addEventListener('click', event => event.preventDefault());
    const beforeIntent = requests.length;
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    await sleep(300);
    if (requests.length !== beforeIntent || concurrent !== 0) failures.push('navigation intent did not release background work');
    const previousVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    const beforeHidden = requests.length;
    route('hidden', '<p>habitat</p>'); await sleep(450);
    if (requests.length !== beforeHidden) failures.push('hidden page work');
    if (previousVisibility) Object.defineProperty(document, 'visibilityState', previousVisibility);
    else delete document.visibilityState;
    document.dispatchEvent(new Event('visibilitychange')); await sleep(450);
    const beforeOffline = requests.length;
    offline = true; window.dispatchEvent(new Event('offline'));
    route('offline', '<p>electrochemical</p>'); await sleep(350);
    if (requests.length !== beforeOffline) failures.push('offline background request');
    offline = false; window.dispatchEvent(new Event('online')); await sleep(650);
    if (!requests.slice(beforeOffline).some(url => url.includes('/offline/'))) failures.push('online recovery');
    connection.saveData = true; connection.dispatchEvent(new Event('change'));
    const beforeSaver = requests.length;
    route('data-saver', '<p>photosynthesis</p>'); await sleep(450);
    if (requests.length !== beforeSaver) failures.push('data saver ignored');
    connection.saveData = false; connection.dispatchEvent(new Event('change')); await sleep(600);
    fail = true; route('failed', '<p>symbiosis</p>'); await sleep(1000);
    const afterFailure = requests.length; await sleep(700);
    if (requests.length !== afterFailure) failures.push('automatic retry loop');
    stop(); root.remove();
    if (requests.some(url => url.includes('freedictionaryapi'))) failures.push('background external request');
    if (peak > 2 || concurrent !== 0) failures.push('background concurrency');
    return { failures, peak, requests: requests.length, rapid: rapid.length, large: afterLarge - removed, parsedShards: local.cache.size };
  })()`);
  assert.deepEqual(stress.failures, [], JSON.stringify(stress));
  console.log('Synthetic browser scheduler stress passed', stress);
  assert.deepEqual(exceptions, [], 'Browser JavaScript exceptions');
  console.log('Built-site browser smoke test passed.');
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    try { socket.send(JSON.stringify({ id: ++id, method: 'Browser.close' })); } catch { /* browser already closed */ }
    socket.close();
  }
  if (child.exitCode === null) await Promise.race([once(child, 'exit').catch(() => {}), delay(2000)]);
  if (child.exitCode === null) child.kill();
  server.close();
  if (path.resolve(profile).startsWith(path.resolve(tmpdir()) + path.sep)) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
