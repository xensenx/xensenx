import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const bundled = await build({ stdin: { contents: `export * from './src/dictionary/local'; export * from './src/dictionary/predictive';
  export * from './src/dictionary/vocabulary'; export * from './src/dictionary/generated'; export * from './src/dictionary/normalize';`, resolveDir: process.cwd() },
  bundle: true, write: false, platform: 'node', format: 'esm' });
const { LocalDictionary, DATA_VERSION, DICTIONARY_ASSETS, BUCKET_COUNT, PACK_BYTES, parsePlan, vocabulary, bucketFor, PrefetchBudget } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].contents).toString('base64')}`);
const dist = path.resolve('dist');
const assets = path.join(dist, 'assets', 'dictionary', DATA_VERSION);
const base = path.join('public', 'assets', 'dictionary', DATA_VERSION);
const packDir = path.join(assets, 'predictive');
const response = data => new Response(data, { headers: { 'Content-Type': 'application/json' } });
const fetchAsset = async url => response(await readFile(path.join(dist, String(url).slice(1))));
const aboutPlan = parsePlan(JSON.parse(await readFile(path.join(dist, 'assets/dictionary-plans/about-me/index.json'), 'utf8')));

test('generated predictive assets have canonical records, complete related entries and genuine absent keys', async () => {
  const seen = new Set();
  const shards = new Map();
  async function shard(key) {
    const number = bucketFor(key);
    if (!shards.has(number)) shards.set(number, JSON.parse(await readFile(path.join(base, `${String(number).padStart(4, '0')}.json`), 'utf8')));
    return shards.get(number);
  }
  for (const filename of (await readdir(packDir)).filter(name => name.endsWith('.json'))) {
    const bytes = await readFile(path.join(packDir, filename));
    assert.ok(bytes.length <= PACK_BYTES);
    assert.equal(filename, `${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}.json`);
    const pack = JSON.parse(bytes);
    assert.equal(pack.version, DATA_VERSION);
    for (const [key, record] of Object.entries(pack.records)) {
      const original = await shard(key);
      assert.deepEqual(record, original.records[key], key);
      for (const id of [...(record.aliases || []), ...(record.forms || [])].map(ref => ref.entryId).concat(record.regular || [])) {
        assert.deepEqual(pack.related[id], original.related[id], id);
      }
      assert.ok(!seen.has(key));
      seen.add(key);
    }
    for (const key of pack.missing) {
      assert.ok(!Object.hasOwn((await shard(key)).records, key));
      assert.ok(!seen.has(key));
      seen.add(key);
    }
  }
  assert.ok(seen.size > 0);
  for (const plan of aboutPlan) {
    const content = await readFile(path.join(packDir, `${plan.id}.json`));
    const pack = JSON.parse(content);
    assert.equal(plan.bytes, content.length);
    assert.ok(plan.keys.every(key => Object.hasOwn(pack.records, key) || pack.missing.includes(key)));
  }
  console.log(`Verified ${seen.size} distinct predictive keys against ${shards.size} authoritative shards.`);
});

test('prefetch equivalence, pending reuse, subscriber cancellation and corrupt-pack recovery', async () => {
  const canonical = new LocalDictionary(fetchAsset);
  let requests = 0;
  const prefetched = new LocalDictionary(async url => { requests++; return fetchAsset(url); });
  for (const pack of aboutPlan) await prefetched.prefetchPack(pack, new AbortController().signal);
  const initial = requests;
  for (const word of ['computer', 'vectorization', 'science', 'models', 'information technology', 'and', 'Sen']) {
    assert.deepEqual(await prefetched.lookup(word), await canonical.lookup(word), word);
  }
  assert.equal(requests, initial, 'Visible vocabulary reads only parsed packs');
  const plan = aboutPlan.find(item => item.keys.includes('computer'));
  assert.ok(plan);
  const held = Promise.withResolvers();
  let starts = 0;
  let aborted = false;
  const shared = new LocalDictionary(async (url, options) => {
    starts++;
    options.signal.addEventListener('abort', () => { aborted = true; });
    await held.promise;
    return fetchAsset(url);
  });
  const background = new AbortController();
  const preparation = shared.prefetchPack(plan, background.signal);
  const explicit = shared.lookup('computer');
  await Promise.resolve();
  background.abort();
  await assert.rejects(preparation);
  assert.equal(aborted, false);
  held.resolve();
  assert.ok((await explicit).matches.length);
  assert.equal(starts, 1);
  const broken = new LocalDictionary(async url => String(url).includes('/predictive/') ? response(JSON.stringify({ version: 'old', records: {}, related: {}, missing: ['computer'] })) : fetchAsset(url));
  await assert.rejects(broken.prefetchPack(plan, new AbortController().signal));
  assert.deepEqual(await broken.lookup('computer'), await canonical.lookup('computer'));
  assert.throws(() => parsePlan({ version: 'old', packs: [plan] }));
  const stalled = Promise.withResolvers();
  let rescued = 0;
  const racing = new LocalDictionary(async url => {
    if (String(url).includes('/predictive/')) await stalled.promise;
    else rescued++;
    return fetchAsset(url);
  });
  const backgroundLoad = racing.prefetchPack(plan, new AbortController().signal);
  try {
    assert.ok((await racing.lookup('computer')).matches.length);
    assert.equal(rescued, 1, 'A stalled predictive request cannot block foreground lookup');
  } finally { stalled.resolve(); await backgroundLoad; }
});

test('pack and shard eviction remains bounded under prolonged navigation, with disconnected cache hits', async () => {
  let offline = false;
  const local = new LocalDictionary(async url => {
    if (offline) throw new Error('offline');
    return fetchAsset(url);
  });
  const names = (await readdir(packDir)).filter(name => name.endsWith('.json'));
  for (const name of names) {
    const bytes = await readFile(path.join(packDir, name));
    const pack = JSON.parse(bytes);
    await local.prefetchPack({ id: name.slice(0, -5), bytes: bytes.length, keys: [...Object.keys(pack.records), ...pack.missing] }, new AbortController().signal);
  }
  assert.ok(local.packs.size <= 32);
  assert.equal(local.pendingPacks.size, 0);
  assert.equal(local.pendingKeys.size, 0);
  for (let i = 0; i < 100; i++) await local.prefetchBucket(i % BUCKET_COUNT, new AbortController().signal);
  assert.equal(local.cache.size, 48);
  await local.lookup('science');
  offline = true;
  assert.ok((await local.lookup('science')).matches.length);
  assert.equal((await local.lookup('xylophonicallyunlikely')).incomplete, true);
  offline = false;
  assert.ok((await local.lookup('xylophone')).matches.length);
});

test('bounded session budget and Unicode phrase discovery', () => {
  const budget = new PrefetchBudget(0);
  for (let index = 0; index < 64; index++) assert.ok(budget.take(65536, 0));
  for (let index = 0; index < 50; index++) assert.equal(budget.take(65536, 0), false);
  assert.equal(budget.take(65536, 4000), true);
  const keys = [...vocabulary('Polish polish Straẞe self‑taught ice cream “résumé” went')].map(item => item.key);
  for (const key of ['polish', 'strasse', 'self-taught', 'ice cream', 'résumé', 'went']) assert.ok(keys.includes(key));
});

test('automatic generation scales to 300 synthetic overlapping/disjoint documents and 100,000 words', async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), 'xensenx-predictive-fixture-'));
  try {
    const words = ['astronomy', 'chemistry', 'botany', 'physics', 'geology', 'linguistics', 'music', 'painting'];
    const distinct = new Set();
    for (let number = 0; distinct.size < 300; number++) {
      const shard = JSON.parse(await readFile(path.join(base, `${String(number).padStart(4, '0')}.json`), 'utf8'));
      for (const [key, record] of Object.entries(shard.records)) if (/^[a-z]{5,20}$/.test(key) && record.entries?.length &&
        !['hippopotamus', 'quokka', 'aardvark', 'platypus', ...words].includes(key)) distinct.add(key);
    }
    const lexical = [...distinct];
    for (let index = 0; index < 300; index++) {
      const directory = path.join(fixture, `page-${index}`);
      await mkdir(directory, { recursive: true });
      const content = index === 299 ? 'science computer ice cream '.repeat(25000) : `science computer ${words[index % words.length]} ${lexical[index]}`;
      await writeFile(path.join(directory, 'index.html'), `<main class="page-content"><p>${content}</p><form><textarea>hippopotamus</textarea><input value="quokka"></form><div contenteditable>aardvark</div><p hidden>platypus</p></main>`);
    }
    const child = spawn(process.execPath, ['scripts/build-dictionary-predictive.mjs', fixture], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const [code] = await once(child, 'exit');
    assert.equal(code, 0, stderr);
    const result = JSON.parse(stdout);
    assert.equal(result.documents.length, 300);
    assert.ok(result.keys >= 300 && result.packs <= 310, `Shared packs: ${result.packs}, keys: ${result.keys}`);
    const first = parsePlan(JSON.parse(await readFile(path.join(fixture, 'assets/dictionary-plans/page-0/index.json'), 'utf8')));
    const second = parsePlan(JSON.parse(await readFile(path.join(fixture, 'assets/dictionary-plans/page-1/index.json'), 'utf8')));
    assert.equal(first.find(pack => pack.keys.includes('science')).id, second.find(pack => pack.keys.includes('science')).id);
    for (const name of await readdir(path.join(fixture, 'assets/dictionary', DATA_VERSION, 'predictive'))) {
      if (!name.endsWith('.json')) continue;
      const pack = JSON.parse(await readFile(path.join(fixture, 'assets/dictionary', DATA_VERSION, 'predictive', name)));
      for (const key of ['hippopotamus', 'quokka', 'aardvark', 'platypus']) assert.ok(!Object.hasOwn(pack.records, key));
    }
    console.log(`Synthetic build: ${result.documents.length} routes, ${result.packs} shared packs, ${result.keys} keys.`);
  } finally {
    assert.ok(path.resolve(fixture).startsWith(path.resolve(tmpdir()) + path.sep));
    await rm(fixture, { recursive: true, force: true });
  }
});
