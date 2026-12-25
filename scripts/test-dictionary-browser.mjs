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
    const page = document.querySelector('.privacy-page');
    return { sections: [...page.querySelectorAll('h2,h3')].map(node => node.textContent),
      email: [...page.querySelectorAll('a[href^="mailto:"]')].map(link => link.href), text: page.innerText };
  })()`);
  assert.ok(policy.sections.includes('3. Dictionary') && policy.sections.includes('Local Lookups') && policy.sections.includes('External Lookups'));
  assert.deepEqual(policy.email, ['mailto:xensenx.dev@gmail.com', 'mailto:xensenx.dev@gmail.com']);
  assert.match(policy.text, /Cloudflare Web Analytics/);
  assert.match(policy.text, /session storage/);
  assert.match(policy.text, /manual dictionary searches/i);
  assert.match(policy.text, /your explicit consent is required/);
  console.log('Privacy page dictionary, consent, storage and contact disclosures passed.');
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
