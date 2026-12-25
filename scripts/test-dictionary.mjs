// Targeted runtime tests using the project's existing Vite/esbuild dependency.
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const bundled = await build({
  stdin: {
    contents: `export * from './src/dictionary/local'; export * from './src/dictionary/normalize';
      export * from './src/dictionary/model'; export * from './src/dictionary/external';
      export * from './src/dictionary/controller'; export * from './src/dictionary/generated'; export * from './src/dictionary/morphology';`,
    resolveDir: root,
  },
  bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
});
const { LocalDictionary, ExternalDictionary, DictionaryController, parseExternal, parsePartition,
  readJson, normalize, bucketFor, externalQuery, regularCandidates, DICTIONARY_ASSETS, BUCKET_COUNT } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].contents).toString('base64')}`
);

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json', ...headers },
});
const asset = async url => {
  assert.ok(String(url).startsWith(DICTIONARY_ASSETS + '/'));
  return new Response(await readFile(path.join(root, 'public', String(url).slice(1))), { headers: { 'content-type': 'application/json' } });
};
const source = { url: 'https://en.wiktionary.org/wiki/lexicaltest', license: { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' } };
const fixture = {
  word: 'electroencephalographically', source,
  entries: [{ language: { code: 'en', name: 'English' }, partOfSpeech: 'adverb', pronunciations: [{ type: 'ipa', text: '/test/', tags: ['UK'] }],
    senses: [{ definition: 'Test fixture definition', tags: ['technical'], examples: ['Example'], quotes: [{ text: 'Quote', reference: 'Source' }], synonyms: ['alternate'], antonyms: ['opposite'], subsenses: [{ definition: 'More specific meaning' }] }],
    synonyms: ['entry-wide'], antonyms: [], etymology: 'Test fixture origin' }],
};
const unknown = 'electroencephalographically';
const selection = (text, editable = false, externalAllowed = true) => ({ text, editable, externalAllowed });

test('all canonical normalized keys, forms and aliases use the identical JavaScript contract and correct partition', async () => {
  const canonical = JSON.parse(await readFile(path.join(root, 'dictionary/processed/lookup-index.json'), 'utf8'));
  const grammar = JSON.parse(await readFile(path.join(root, 'dictionary/grammar-vocabulary.json'), 'utf8'));
  const seen = new Set();
  const entries = new Map();
  const precomputed = new Map();
  for (let bucket = 0; bucket < BUCKET_COUNT; bucket++) {
    const p = parsePartition(await (await asset(`${DICTIONARY_ASSETS}/${String(bucket).padStart(4, '0')}.json`)).json());
    for (const [key, record] of Object.entries(p.records)) {
      assert.equal(bucketFor(key), bucket);
      assert.ok(!seen.has(key));
      seen.add(key);
      const lexical = (record.entries || []).filter(entry => entry.origin !== 'grammar');
      const words = [...new Set(lexical.map(entry => entry.headword))];
      entries.set(key, lexical.map(({ id, partOfSpeech }) => ({ id, partOfSpeech })));
      assert.deepEqual(words, Object.hasOwn(canonical.headwords, key) ? canonical.headwords[key] : []);
      for (const word of words) assert.equal(normalize(word), key);
      for (const field of ['forms', 'aliases']) {
        assert.deepEqual(record[field] || [], Object.hasOwn(canonical[field], key) ? canonical[field][key] : []);
        for (const mapping of record[field] || []) {
          assert.equal(normalize(mapping.surface), key);
          assert.equal(p.related[mapping.entryId].headword, mapping.headword);
        }
      }
      for (const id of record.regular || []) assert.equal(p.related[id].id, id);
      if (!record.forms?.length && !record.aliases?.length) precomputed.set(key, record.regular || []);
    }
  }
  assert.deepEqual(seen, new Set([...Object.values(canonical).flatMap(Object.keys), ...grammar.entries.map(entry => normalize(entry.word))]));
  for (const [key, actual] of precomputed) {
    const expected = regularCandidates(key).flatMap(({ key: base, partsOfSpeech }) =>
      (entries.get(base) || []).filter(entry => partsOfSpeech.includes(entry.partOfSpeech)).map(entry => entry.id));
    assert.deepEqual(actual, expected, key);
  }
  assert.equal(normalize(' SELF–TAUGHT\u00a0 '), 'self-taught');
  assert.equal(normalize('DON’T'), "don't");
  assert.equal(normalize('Straße'), 'strasse');
});

test('local coverage, case ranking, punctuation, and noun/verb/adjective morphology', async () => {
  const dictionary = new LocalDictionary(asset);
  const checks = [
    ['posts', 'post', 'regular'], ['models', 'model', 'regular'], ['recognises', 'recognise', 'regular'],
    ['digitized', 'digitize', 'regular'], ['wrote', 'write', 'explicit'], ['running', 'running', 'exact'],
    ['running', 'run', 'explicit'], ['written', 'written', 'exact'], ['written', 'write', 'explicit'],
    ['artificial intelligence', 'artificial intelligence', 'exact'], ['“science,”', 'science', 'exact'],
    ['happiest', 'happy', 'explicit'], ['taller', 'tall', 'regular'], ['OCR', 'OCR', 'exact'], ['DDR', 'Digital Document Reconstruction', 'alias'],
    ['self‑taught', 'self-taught', 'exact'], ['Goblect', 'Goblect', 'exact'],
  ];
  for (const [query, headword, kind] of checks) {
    const result = await dictionary.lookup(query);
    assert.equal(result.incomplete, false, query);
    assert.ok(result.matches.some(match => match.entry.headword === headword && match.kind === kind), `${query} → ${headword} (${kind})`);
  }
  const upper = await dictionary.lookup('Sen');
  assert.equal(upper.matches[0].entry.origin, 'custom');
  assert.ok(upper.matches.some(m => m.entry.headword === 'sen' && m.entry.origin === 'wordnet'));
  assert.equal((await dictionary.lookup('sen')).matches[0].entry.origin, 'wordnet');
  assert.equal((await dictionary.lookup('sen,')).matches[0].entry.origin, 'wordnet');
  assert.equal((await dictionary.lookup('science')).matches[0].entry.senses.length, 2);
  assert.equal((await dictionary.lookup(unknown)).matches.length, 0);
  assert.equal((await dictionary.lookup('Gob-Goblect')).matches.length, 0);
  const grammar = (await dictionary.lookup('and')).matches[0].entry;
  assert.equal(grammar.origin, 'grammar');
  assert.equal(grammar.sourceUrl, 'https://en.wiktionary.org/wiki/and#English');
  assert.equal((await dictionary.lookup('IT')).matches[0].entry.origin, 'wordnet');
  assert.equal((await dictionary.lookup('it')).matches[0].entry.origin, 'grammar');
});

test('local requests deduplicate, cache, bound memory and recover after failure', async () => {
  let requests = 0;
  const dictionary = new LocalDictionary(async url => { requests++; return asset(url); });
  await Promise.all([dictionary.lookup('science'), dictionary.lookup('science')]);
  await dictionary.lookup('science');
  assert.equal(requests, 1);
  const buckets = new Set();
  for (let i = 0; buckets.size < 54; i++) {
    const query = `nonwordtest${i}`;
    const bucket = bucketFor(query);
    if (!buckets.has(bucket)) { buckets.add(bucket); await dictionary.lookup(query); }
  }
  assert.equal(dictionary.cache.size, 48);
  for (const word of ['computer', 'wrote', 'DDR']) {
    let count = 0;
    const cold = new LocalDictionary(async url => { count++; return asset(url); });
    assert.ok((await cold.lookup(word)).matches.length > 0);
    assert.equal(count, 1, word);
  }
  let failures = 0;
  const transient = new LocalDictionary(async url => ++failures === 1 ? json({}, 503) : asset(url));
  assert.equal((await transient.lookup('science')).incomplete, true);
  assert.equal((await transient.lookup('science')).matches[0].entry.headword, 'science');
  assert.equal(failures, 2);
  assert.throws(() => parsePartition({ records: { science: { entries: [{ id: '<script>' }] } }, related: {} }));
  await assert.rejects(readJson(json({ word: 'too large' }), 4));
});

test('a valid regular base renders while an unrelated candidate is still loading', async () => {
  const held = Promise.withResolvers();
  const partial = Promise.withResolvers();
  const slow = `${String(bucketFor('brighte')).padStart(4, '0')}.json`;
  const local = new LocalDictionary(async url => {
    if (String(url).endsWith(slow)) await held.promise;
    return asset(url);
  });
  await local.lookup('bright');
  const updates = [];
  const controller = new DictionaryController(state => {
    updates.push(state);
    if (state.pendingBases) partial.resolve(state);
  }, local);
  const timeout = setTimeout(held.resolve, 1500);
  const finished = controller.select(selection('brighter'));
  try {
    const first = await Promise.race([partial.promise, finished.then(() => assert.fail('No definition rendered before the held candidate finished'))]);
    assert.ok(first.matches.some(match => match.entry.headword === 'bright' && match.kind === 'regular'));
  } finally {
    clearTimeout(timeout);
    held.resolve();
    await finished;
  }
  assert.equal(updates.at(-1).status, 'local');
  assert.equal(updates.at(-1).pendingBases, undefined);
  assert.deepEqual(updates.at(-1).matches, updates.find(state => state.pendingBases).matches);
});

test('external schema, attribution, missing responses, rate limits and transient errors', async () => {
  const parsed = parseExternal(fixture);
  assert.equal(parsed.kind, 'found');
  assert.equal(parsed.matches[0].entry.senses.length, 2);
  assert.equal(parsed.matches[0].entry.senses[0].examples[1].source, 'Source');
  assert.equal(parsed.matches[0].entry.etymology[0], 'Test fixture origin');
  assert.equal(parseExternal({ ...fixture, entries: [] }).kind, 'missing');
  assert.throws(() => parseExternal({ ...fixture, source: { ...source, url: 'javascript:alert(1)' } }));
  assert.throws(() => parseExternal({ ...fixture, entries: [{ language: { code: 'en' }, partOfSpeech: 'noun', senses: [{ definition: {} }] }] }));
  let requests = 0;
  const signal = new AbortController().signal;
  const external = new ExternalDictionary(async (url, options) => {
    requests++;
    assert.equal(url, `https://freedictionaryapi.com/api/v1/entries/en/${unknown}`);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.redirect, 'error');
    return json(fixture);
  });
  await Promise.all([external.lookup(unknown, signal), external.lookup(unknown, signal)]);
  await external.lookup(unknown, signal);
  assert.equal(requests, 1);
  const rateLimited = new ExternalDictionary(async () => { requests++; return json({}, 429, { 'retry-after': '120' }); });
  assert.equal((await rateLimited.lookup(unknown, signal)).kind, 'rate-limit');
  assert.equal((await rateLimited.lookup('anotherword', signal)).kind, 'rate-limit');
  assert.equal(requests, 2);
  let failed = 0;
  const temporary = new ExternalDictionary(async () => ++failed === 1 ? json({}, 503) : json(fixture));
  await assert.rejects(temporary.lookup(unknown, signal));
  assert.equal((await temporary.lookup(unknown, signal)).kind, 'found');
  assert.equal(failed, 2);
  assert.equal((await new ExternalDictionary(async () => json({}, 404)).lookup(unknown, signal)).kind, 'missing');
  assert.equal(externalQuery('name@example.com'), undefined);
  assert.equal(externalQuery('https://example.com'), undefined);
  assert.equal(externalQuery('+91 1234567890'), undefined);
});

test('external capitalization retries only confirmed misses and preserves proper-name senses', async () => {
  const requests = [];
  const upper = unknown[0].toUpperCase() + unknown.slice(1);
  const external = new ExternalDictionary(async url => {
    const word = decodeURIComponent(new URL(url).pathname.split('/').at(-1));
    requests.push(word);
    if (word === upper) return json({ ...fixture, word, entries: [], source: { ...source, url: 'https://en.wiktionary.org' } });
    if (word === unknown) return json(fixture);
    if (word === 'Polish' || word === 'polish') return json({ ...fixture, word, source: { ...source, url: `https://en.wiktionary.org/wiki/${word}` } });
    if (word === 'Missing') return json({}, 404);
    if (word === 'missing') return json({ ...fixture, word, entries: [] });
    if (word === 'Failure') return json({}, 503);
    return json({}, 429);
  });
  const signal = new AbortController().signal;
  const result = await external.lookup(upper, signal);
  assert.equal(result.kind, 'found');
  assert.equal(result.matches[0].entry.headword, unknown);
  assert.deepEqual(requests, [upper, unknown]);
  await external.lookup(upper, signal);
  await external.lookup(unknown, signal);
  assert.deepEqual(requests, [upper, unknown]);
  assert.equal((await external.lookup('Polish', signal)).matches[0].entry.headword, 'Polish');
  assert.equal((await external.lookup('polish', signal)).matches[0].entry.headword, 'polish');
  assert.equal((await external.lookup('Missing', signal)).kind, 'missing');
  await assert.rejects(external.lookup('Failure', signal));
  assert.equal((await external.lookup('Limited', signal)).kind, 'rate-limit');
  assert.deepEqual(requests, [upper, unknown, 'Polish', 'polish', 'Missing', 'missing', 'Failure', 'Limited']);
});

test('external subscribers share requests and cancel only the abandoned subscription', async () => {
  let release, requests = 0;
  let aborted = false;
  const external = new ExternalDictionary((url, options) => new Promise((resolve, reject) => {
    requests++;
    release = () => resolve(json(fixture));
    options.signal.addEventListener('abort', () => { aborted = true; reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
  }));
  const a = new AbortController(), b = new AbortController();
  const first = external.lookup(unknown, a.signal), second = external.lookup(unknown, b.signal);
  a.abort();
  await assert.rejects(first);
  assert.equal(aborted, false);
  release();
  assert.equal((await second).kind, 'found');
  assert.equal(requests, 1);
  const c = new AbortController();
  const third = external.lookup('otherword', c.signal);
  c.abort();
  await assert.rejects(third);
  assert.equal(aborted, true);
});

test('hung local and external requests time out without poisoning later requests', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hung = (url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new DOMException('Timeout', 'AbortError')), { once: true });
  });
  let localAttempts = 0;
  const local = new LocalDictionary((url, options) => ++localAttempts === 1 ? hung(url, options) : asset(url));
  const first = local.lookup('science');
  await Promise.resolve();
  t.mock.timers.tick(8001);
  assert.equal((await first).incomplete, true);
  assert.equal((await local.lookup('science')).matches[0].entry.headword, 'science');
  let externalAttempts = 0;
  const external = new ExternalDictionary((url, options) => ++externalAttempts === 1 ? hung(url, options) : Promise.resolve(json(fixture)));
  const signal = new AbortController().signal;
  const timed = external.lookup(unknown, signal);
  t.mock.timers.tick(8001);
  await assert.rejects(timed);
  assert.equal((await external.lookup(unknown, signal)).kind, 'found');
});

test('controller privacy, precedence, superseded local results and external failures', async () => {
  const states = [];
  let requests = 0;
  const external = new ExternalDictionary(async url => {
    requests++;
    assert.equal(url, `https://freedictionaryapi.com/api/v1/entries/en/${unknown}`);
    return json(fixture);
  });
  const controller = new DictionaryController(state => states.push(state), new LocalDictionary(asset), external);
  await controller.select(selection('science'));
  assert.equal(states.at(-1).status, 'local');
  assert.equal(requests, 0);
  await controller.select(selection(unknown, true));
  assert.equal(states.at(-1).status, 'consent');
  assert.equal(requests, 0);
  await controller.consent();
  assert.equal(states.at(-1).status, 'external');
  assert.equal(requests, 1);
  await controller.select(selection(unknown, true, false));
  assert.equal(states.at(-1).status, 'empty');
  assert.equal(requests, 1);
  const failing = new DictionaryController(state => states.push(state), new LocalDictionary(asset), new ExternalDictionary(async () => json({}, 503)));
  await failing.select(selection(unknown));
  assert.equal(states.at(-1).status, 'external-error');
  await failing.select(selection('science'));
  assert.equal(states.at(-1).status, 'local');
  const incomplete = new DictionaryController(state => states.push(state), new LocalDictionary(async () => json({}, 503)), external);
  await incomplete.select(selection('science'));
  assert.equal(states.at(-1).status, 'local-error');
  let unblock;
  const delayed = new LocalDictionary(async url => {
    if (String(url).endsWith(`${String(bucketFor('science')).padStart(4, '0')}.json`)) await new Promise(resolve => { unblock = resolve; });
    return asset(url);
  });
  const stale = new DictionaryController(state => states.push(state), delayed, external);
  const first = stale.select(selection('science'));
  await Promise.resolve();
  await stale.select(selection('year'));
  unblock();
  await first;
  assert.equal(states.at(-1).query, 'year');
  let started;
  const initiated = new Promise(resolve => { started = resolve; });
  const outstanding = new ExternalDictionary((url, options) => new Promise((resolve, reject) => {
    started();
    options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  }));
  const superseded = new DictionaryController(state => states.push(state), new LocalDictionary(asset), outstanding);
  const externalLookup = superseded.select(selection(unknown));
  await initiated;
  await superseded.select(selection('science'));
  await externalLookup;
  assert.equal(states.at(-1).query, 'science');
  assert.equal(states.at(-1).status, 'local');
  controller.close();
  assert.equal(states.at(-1).status, 'closed');
});
