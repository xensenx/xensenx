import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { siteBuildVersion } from './site-build-version.mjs';

const build = siteBuildVersion();
const dist = 'dist';
const maxInlineBytes = 16 * 1024;

async function findRoutes(directory, path = '') {
  const entries = await readdir(directory, { withFileTypes: true });
  const routes = [];
  for (const entry of entries) {
    const relative = join(path, entry.name);
    if (entry.name === 'q-data.json') routes.push(relative);
    if (entry.isDirectory() && !['assets', 'build', 'route-data'].includes(entry.name)) {
      routes.push(...await findRoutes(join(directory, entry.name), relative));
    }
  }
  return routes;
}

const routes = await findRoutes(dist);
if (!routes.includes('q-data.json')) throw new Error('Qwik did not emit static route data');
const staticPayloads = new Map();

// The transport intentionally shares each static payload across query strings.
// Require the current Qwik shape and fail the build if a route adopts loaders or actions.
for (const file of routes) {
  const text = await readFile(join(dist, file), 'utf8');
  const payload = JSON.parse(text);
  const objects = payload._objs;
  const entry = objects?.[Number(payload._entry)];
  const expected = dirname(file) === '.' ? '/' : `/${dirname(file).replaceAll('\\', '/')}/`;
  const action = objects?.[Number(entry?.action)];
  const loaders = objects?.[Number(entry?.loaders)];
  if (objects?.[Number(entry?.href)] !== expected || !loaders || Object.keys(loaders).length || action !== '\u0001') {
    throw new Error(`Route data for ${expected} needs an explicit caching strategy`);
  }
  staticPayloads.set(expected, text);
}

// The full Qwik graph remains on its existing idle loading path. Include only
// the mandatory static closure of each route's render seeds, deduplicated across
// routes, so an explicit intent can prepare these files before graph expansion.
const manifest = JSON.parse(await readFile(join(dist, 'q-manifest.json'), 'utf8'));
const graph = JSON.parse(await readFile(join(dist, manifest.bundleGraphAsset), 'utf8'));
const edges = new Map();
for (let i = 0; i < graph.length;) {
  const name = graph[i++];
  const dependencies = [];
  while (typeof graph[i] === 'number') {
    const index = graph[i++];
    if (index >= 0) dependencies.push(graph[index]);
  }
  edges.set(name, dependencies);
}
const plans = new Map();
for (const path of staticPayloads.keys()) {
  const alias = `site-route:${path === '/' ? path : path.slice(1)}`;
  const seeds = edges.get(alias);
  if (!seeds?.length) throw new Error(`Missing Qwik route graph alias ${alias}`);
  const files = new Set();
  const visit = name => {
    if (files.has(name)) return;
    const bundle = manifest.bundles[name];
    if (!bundle) throw new Error(`Unknown render dependency ${name} for ${path}`);
    files.add(name);
    for (const dependency of bundle.imports ?? []) visit(dependency);
  };
  for (const name of seeds) visit(name);
  plans.set(path, files);
}
const common = [...plans.values()][0];
const shared = [...common].filter(file => [...plans.values()].every(plan => plan.has(file)));
const sharedSet = new Set(shared);
const routeModules = {
  shared,
  routes: Object.fromEntries([...plans].map(([path, files]) => [path, [...files].filter(file => !sharedSet.has(file))])),
};

// These are the exact validated SSG responses, delivered with the document.
// Prioritize the data catalog within the inline budget. The existing graph
// aliases and scoped data files remain available if the site grows.
const catalog = (payloads, complete, modules) => JSON.stringify({
  build, complete, routes: Object.fromEntries(payloads), modules,
}).replaceAll('<', '\\u003c');
const completeCatalog = catalog(staticPayloads, true);
const inlineAll = Buffer.byteLength(completeCatalog) <= maxInlineBytes;
const fullCatalogWithModules = catalog(staticPayloads, true, routeModules);

async function embedCatalog(file, path) {
  let html = await readFile(file, 'utf8');
  const payloads = staticPayloads.has(path) ? [[path, staticPayloads.get(path)]] : [];
  const withModules = inlineAll ? fullCatalogWithModules : catalog(payloads, false, routeModules);
  const data = Buffer.byteLength(withModules) <= maxInlineBytes ? withModules :
    inlineAll ? completeCatalog : catalog(payloads, false);
  if (Buffer.byteLength(data) <= maxInlineBytes) {
    if (!html.includes('</body>')) throw new Error(`Static document has no body: ${file}`);
    const script = `<script id="xsn-static-route-data" type="application/json">${data}</script>`;
    html = html.replace('</body>', () => `${script}</body>`);
  }
  await writeFile(file, html);
}

for (const file of routes) {
  const path = dirname(file) === '.' ? '/' : `/${dirname(file).replaceAll('\\', '/')}/`;
  await embedCatalog(join(dist, dirname(file), 'index.html'), path);
  const destination = join(dist, 'route-data', build, file);
  await mkdir(dirname(destination), { recursive: true });
  await rename(join(dist, file), destination);
}
await embedCatalog(join(dist, '404.html'), '');
await writeFile(join(dist, 'site-version.json'), `${JSON.stringify({ build })}\n`);
console.log(`Published ${routes.length} static route payloads for ${build}; ${inlineAll ? `${Buffer.byteLength(completeCatalog)} byte inline data catalog` : 'per-document inline payloads'}; ${Buffer.byteLength(fullCatalogWithModules)} bytes with critical module plan`);
