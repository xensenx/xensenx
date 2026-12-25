// Generate shared, content-addressed acceleration packs from the static build.
// The canonical shards remain the source of truth; these files are disposable.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readdir, readFile, mkdir, writeFile, unlink } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { parseEntities } from 'parse-entities';

const dist = path.resolve(process.argv[2] || 'dist');
const bundled = await build({ stdin: { contents: `export * from './src/dictionary/vocabulary';
  export * from './src/dictionary/morphology'; export * from './src/dictionary/generated';`, resolveDir: process.cwd() },
  bundle: true, write: false, platform: 'node', format: 'esm' });
const { vocabulary, regularCandidates, DATA_VERSION, BUCKET_COUNT, PACK_BYTES, PLAN_BYTES, PLAN_PACK_LIMIT } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].contents).toString('base64')}`);
const base = path.join(dist, 'assets', 'dictionary', DATA_VERSION);
const canonical = path.resolve('public', 'assets', 'dictionary', DATA_VERSION);
const encoder = value => Buffer.from(JSON.stringify(value));
const hash = data => createHash('sha256').update(data).digest('hex').slice(0, 32);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const excluded = new Set('script style template noscript form input textarea select option button svg canvas iframe object nav'.split(' '));

// The input is Qwik's generated HTML. Track complete tag boundaries and ancestor
// exclusions; attributes, scripts and Qwik's serialized state are never vocabulary.
function* publicText(html) {
  const stack = [];
  const tokens = /<!--[\s\S]*?-->|<![^>]*>|<\/?[a-z][\w:-]*(?:"[^"]*"|'[^']*'|[^'">])*>|[^<]+|</gi;
  for (const match of html.matchAll(tokens)) {
    const token = match[0];
    const current = stack.at(-1);
    if (!token.startsWith('<')) {
      if (current?.content && !current.excluded) yield parseEntities(token);
      continue;
    }
    const tag = /^<(\/?)([\w:-]+)/.exec(token);
    if (!tag) continue;
    const name = tag[2].toLowerCase();
    if (tag[1]) {
      const index = stack.findLastIndex(item => item.name === name);
      if (index >= 0) stack.length = index;
      continue;
    }
    if (voidTags.has(name)) continue;
    const attributes = new Map();
    for (const item of token.slice(tag[0].length, -1).matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      attributes.set(item[1].toLowerCase(), item[2] ?? item[3] ?? item[4] ?? '');
    }
    const classes = (attributes.get('class') || '').split(/\s+/);
    stack.push({ name, content: current?.content || classes.includes('page-content') || classes.includes('page-not-found'),
      excluded: current?.excluded || excluded.has(name) || attributes.has('hidden') || attributes.has('inert') ||
        attributes.has('contenteditable') || attributes.has('data-private') || attributes.has('data-dictionary-private') ||
        attributes.get('aria-hidden') === 'true' || /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attributes.get('style') || '') });
  }
}

async function* pages(directory) {
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => compare(a.name, b.name))) {
    if (entry.isDirectory() && (directory !== dist || !['assets', 'build'].includes(entry.name))) yield* pages(path.join(directory, entry.name));
    else if (entry.isFile() && entry.name === 'index.html') yield path.join(directory, entry.name);
  }
}

async function fileCount(directory) {
  let count = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (filename === path.join(base, 'predictive') || filename === path.join(dist, 'assets', 'dictionary-plans')) continue;
    count += entry.isDirectory() ? await fileCount(filename) : 1;
  }
  return count;
}

// The lookup map is bounded by the authoritative dataset. Resolve each page as
// it is read, so millions of unrelated candidate phrases across a large site
// do not accumulate in a global set.
const records = new Map();
for (let number = 0; number < BUCKET_COUNT; number++) {
  const shard = JSON.parse(await readFile(path.join(canonical, `${String(number).padStart(4, '0')}.json`), 'utf8'));
  for (const [key, record] of Object.entries(shard.records)) {
    records.set(key, { record, related: shard.related });
  }
}

const documents = [];
const use = new Map();
for await (const filename of pages(dist)) {
  const candidates = new Map();
  let scanned = 0;
  for (const text of publicText(await readFile(filename, 'utf8'))) {
    for (const { key, single } of vocabulary(text)) {
      if (!candidates.has(key) || single) candidates.set(key, single);
      if (++scanned >= 64000 || candidates.size >= 8192) break;
    }
    if (scanned >= 64000 || candidates.size >= 8192) break;
  }
  const document = { route: path.relative(dist, path.dirname(filename)).split(path.sep).join('/'),
    candidates: candidates.size, singles: [...candidates.values()].filter(Boolean).length, localSingles: 0,
    keys: new Set(), resolved: new Map() };
  for (const [key, single] of candidates) {
    let required = [key];
    if (!records.has(key)) {
      const bases = regularCandidates(key);
      if (!bases.some(base => records.get(base.key)?.record.entries?.some(entry => base.partsOfSpeech.includes(entry.partOfSpeech)))) continue;
      // The absence of an indexed form is significant. Include every candidate,
      // even absent bases, to preserve complete productive-morphology resolution.
      required = [key, ...bases.map(base => base.key)];
    }
    document.resolved.set(key, required);
    if (single) document.localSingles++;
    for (const item of required) {
      if (document.keys.has(item)) continue;
      document.keys.add(item);
      let usage = use.get(item);
      if (!usage) use.set(item, usage = { pages: [] });
      usage.pages.push(document.route);
    }
  }
  documents.push(document);
}
for (const key of records.keys()) if (!use.has(key)) records.delete(key);

// Group identical route memberships first. Then merge groups only when the
// extra bytes delivered to non-overlapping routes justify the saved requests.
// Candidate bins are indexed by route and the search is bounded even if the
// site contains thousands of documents or most of the canonical vocabulary.
const keys = [...use.keys()].sort(compare);
const memberships = new Map();
for (const key of keys) {
  const routes = use.get(key).pages;
  const signature = JSON.stringify(routes);
  let group = memberships.get(signature);
  if (!group) memberships.set(signature, group = { routes, keys: [] });
  group.keys.push(key);
}
const empty = () => ({ version: DATA_VERSION, records: Object.create(null), related: Object.create(null), missing: [] });
function append(payload, key) {
  const value = records.get(key);
  if (value) {
    payload.records[key] = value.record;
    const ids = [...(value.record.forms || []), ...(value.record.aliases || [])].map(ref => ref.entryId).concat(value.record.regular || []);
    for (const id of ids) payload.related[id] = value.related[id];
  } else payload.missing.push(key);
}
const groups = [];
for (const group of memberships.values()) {
  let payload = empty();
  let included = [];
  for (const key of group.keys) {
    const single = empty();
    append(single, key);
    const bytes = encoder(single).length;
    if (bytes > PACK_BYTES) continue; // Ordinary lookup retains oversized records.
    if (included.length && encoder(payload).length + bytes > PACK_BYTES) {
      groups.push({ routes: group.routes, keys: included, bytes: encoder(payload).length });
      payload = empty();
      included = [];
    }
    append(payload, key);
    included.push(key);
  }
  if (included.length) groups.push({ routes: group.routes, keys: included, bytes: encoder(payload).length });
}
groups.sort((a, b) => b.bytes - a.bytes || compare(a.keys[0], b.keys[0]));
const bins = [];
const routeBins = new Map();
const routeWeights = new Map(documents.map(document => [document.route, Math.max(1, Math.min(4, 300 / Math.max(1, document.resolved.size)))]));
for (const group of groups) {
  const candidates = new Set();
  const sampled = [...group.routes].sort((a, b) => (routeBins.get(a)?.length || 0) - (routeBins.get(b)?.length || 0) || compare(a, b)).slice(0, 4);
  for (const route of sampled) for (const bin of routeBins.get(route) || []) candidates.add(bin);
  let best;
  let bestCost = 24 * 1024;
  const groupWeight = group.routes.reduce((sum, route) => sum + routeWeights.get(route), 0);
  for (const bin of candidates) {
    if (bin.bytes + group.bytes > PACK_BYTES) continue;
    let overlap = 0, overlapWeight = 0;
    for (const route of group.routes) if (bin.routes.has(route)) { overlap++; overlapWeight += routeWeights.get(route); }
    if (!overlap) continue;
    const extra = group.bytes * (bin.weight - overlapWeight) + bin.bytes * (groupWeight - overlapWeight);
    const cost = extra / overlap;
    if (cost < bestCost) { best = bin; bestCost = cost; }
  }
  if (!best) {
    best = { routes: new Set(), keys: [], bytes: 0, weight: 0 };
    bins.push(best);
  }
  best.keys.push(...group.keys);
  best.bytes += group.bytes;
  for (const route of group.routes) {
    if (best.routes.has(route)) continue;
    best.routes.add(route);
    best.weight += routeWeights.get(route);
    let list = routeBins.get(route);
    if (!list) routeBins.set(route, list = []);
    list.push(best);
    if (list.length > 32) list.shift();
  }
}
// Enforce a separate acceleration-file budget. The static site and complete
// on-demand dictionary remain deployable even if generated coverage is partial.
bins.sort((a, b) => b.routes.size - a.routes.size || b.keys.length - a.keys.length || compare(a.keys[0], b.keys[0]));
const packs = [];
const keyPack = new Map();
const fileBudget = Math.max(0, 20_000 - await fileCount(dist) - documents.length - 1);
const folder = path.join(base, 'predictive');
await mkdir(folder, { recursive: true });
// A repeated generation in the same dist directory removes only old generated
// content-addressed files. The canonical dictionary and build remain untouched.
const oldPacks = new Set((await readdir(folder)).filter(name => /^[a-f0-9]{32}\.json$/.test(name)));
for (const bin of bins.slice(0, Math.min(2048, fileBudget))) {
  const payload = empty();
  const pendingKeys = bin.keys.sort(compare);
  for (const key of pendingKeys) append(payload, key);
  const data = encoder(payload);
  const id = hash(data);
  if (data.length > PACK_BYTES) throw new Error('Predictive pack exceeds byte limit');
  const pack = { id, bytes: data.length, gzip: gzipSync(data).length, keys: pendingKeys };
  packs.push(pack);
  for (const key of pendingKeys) keyPack.set(key, pack);
  await writeFile(path.join(folder, `${id}.json`), data);
  oldPacks.delete(`${id}.json`);
}
for (const name of oldPacks) await unlink(path.join(folder, name));
await writeFile(path.join(folder, 'NOTICE.md'), `# Predictive dictionary packs\n\n` +
  `These files are content-addressed subsets of dictionary data version ${DATA_VERSION}. Records and source identifiers are preserved from the canonical browser projection.\n\n` +
  `Open English WordNet and Princeton WordNet: see [attribution](../ATTRIBUTION.md), [upstream license](../LICENSE.md), [WordNet notice](../WNDB_License.txt) and [CC BY 4.0](../CC-BY-4.0.txt).\n\n` +
  `Grammar entries contain paraphrased material adapted from English Wiktionary under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Each grammar entry retains its Wiktionary source URL. Custom site vocabulary remains identified separately.\n`);

const statistics = [];
for (const document of documents) {
  const counts = new Map();
  for (const key of document.keys) {
    const pack = keyPack.get(key);
    if (!pack) continue;
    counts.set(pack, (counts.get(pack) || 0) + 1);
  }
  const ordered = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || compare(a.id, b.id));
  const selected = [];
  for (const pack of ordered.slice(0, PLAN_PACK_LIMIT)) {
    const item = { id: pack.id, bytes: pack.bytes, keys: pack.keys.filter(key => document.keys.has(key)) };
    selected.push(item);
    if (encoder({ version: DATA_VERSION, packs: selected }).length > PLAN_BYTES) { selected.pop(); break; }
  }
  const plan = encoder({ version: DATA_VERSION, packs: selected });
  const destination = path.join(dist, 'assets', 'dictionary-plans', document.route);
  if (fileBudget > 0) {
    await mkdir(destination, { recursive: true });
    await writeFile(path.join(destination, 'index.json'), plan);
  }
  const ids = new Set(selected.map(pack => pack.id));
  statistics.push({ route: document.route || '/', candidates: document.candidates, local: document.resolved.size,
    singles: document.singles, localSingles: document.localSingles,
    covered: [...document.resolved.values()].filter(required => required.every(key => ids.has(keyPack.get(key)?.id))).length,
    packs: selected.length, decoded: selected.reduce((sum, pack) => sum + pack.bytes, 0),
    gzip: ordered.filter(pack => ids.has(pack.id)).reduce((sum, pack) => sum + pack.gzip, 0) + gzipSync(plan).length });
}
console.log(JSON.stringify({ version: DATA_VERSION, packs: packs.length, keys: keys.length,
  decoded: packs.reduce((sum, pack) => sum + pack.bytes, 0), gzip: packs.reduce((sum, pack) => sum + pack.gzip, 0), documents: statistics }, null, 2));
