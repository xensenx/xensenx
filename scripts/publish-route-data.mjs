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

// These are the exact validated SSG responses, delivered with the document.
// Keep the release-scoped files as a bounded fallback if the catalog grows.
const catalog = (payloads, complete) => JSON.stringify({
  build, complete, routes: Object.fromEntries(payloads),
}).replaceAll('<', '\\u003c');
const completeCatalog = catalog(staticPayloads, true);
const inlineAll = Buffer.byteLength(completeCatalog) <= maxInlineBytes;

async function embedCatalog(file, path) {
  const html = await readFile(file, 'utf8');
  const payloads = staticPayloads.has(path) ? [[path, staticPayloads.get(path)]] : [];
  const data = inlineAll ? completeCatalog : catalog(payloads, false);
  if (Buffer.byteLength(data) > maxInlineBytes) return;
  if (!html.includes('</body>')) throw new Error(`Static document has no body: ${file}`);
  const script = `<script id="xsn-static-route-data" type="application/json">${data}</script>`;
  await writeFile(file, html.replace('</body>', () => `${script}</body>`));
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
console.log(`Published ${routes.length} static route payloads for ${build}; ${inlineAll ? `${Buffer.byteLength(completeCatalog)} byte inline catalog` : 'per-document inline payloads'}`);
