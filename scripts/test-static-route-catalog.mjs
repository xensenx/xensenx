import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const { build } = JSON.parse(await readFile(join(dist, 'site-version.json'), 'utf8'));
const routeDirectory = join(dist, 'route-data', build);
const files = (await readdir(routeDirectory, { recursive: true })).filter(file => file.endsWith('q-data.json'));
const routes = new Map();
const manifest = JSON.parse(await readFile(join(dist, 'q-manifest.json'), 'utf8'));
const graphText = await readFile(join(dist, manifest.bundleGraphAsset), 'utf8');
const graph = JSON.parse(graphText);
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

for (const file of files) {
  const path = dirname(file) === '.' ? '/' : `/${dirname(file).replaceAll('\\', '/')}/`;
  routes.set(path, await readFile(join(routeDirectory, file), 'utf8'));
}

test('each static document embeds matching validated route data and current links', async () => {
  assert.ok(routes.has('/'));
  const documents = [...routes.keys()].map(path => [path, join(dist, path, 'index.html')]);
  documents.push(['', join(dist, '404.html')]);

  for (const [route, file] of documents) {
    const html = await readFile(file, 'utf8');
    assert.ok(html.includes(`fetch("/${manifest.bundleGraphAsset}")`));
    const match = html.match(/<script id="xsn-static-route-data" type="application\/json">([^<]+)<\/script>/);
    assert.ok(match, `catalog missing from ${file}`);
    assert.ok(Buffer.byteLength(match[1]) <= 16 * 1024);
    const embedded = JSON.parse(match[1]);
    assert.equal(embedded.build, build);
    if (embedded.complete) assert.deepEqual(embedded.routes, Object.fromEntries(routes));
    else assert.deepEqual(embedded.routes, routes.has(route) ? { [route]: routes.get(route) } : {});

    const section = route.split('/')[1];
    const expected = route === '/' ? '/' : ['posts', 'work', 'contact'].includes(section) ? `/${section}/` : undefined;
    const links = [...html.matchAll(/<a\s[^>]*aria-current="page"[^>]*>/g)].map(match => match[0]);
    assert.equal(links.length, expected ? 2 : 0, `SSR current link count for ${file}`);
    assert.ok(links.every(link => link.includes(`href="${expected}"`)));
  }
});

test('route entry and render chunks are co-located without prefetching the solar engine', () => {
  const bundles = Object.entries(manifest.bundles);
  const origins = bundle => bundle.origins?.map(origin => origin.replaceAll('\\', '/')) ?? [];
  const engine = new Set(bundles.filter(([, bundle]) =>
    origins(bundle).some(origin => origin.startsWith('src/solar-explorer/'))).map(([file]) => file));
  assert.ok(engine.size);

  for (const route of routes.keys()) {
    const source = `routes/${route === '/' ? '' : route.slice(1)}index.tsx`;
    const entry = bundles.find(([, bundle]) => origins(bundle).includes(`src/${source}`))?.[0];
    assert.ok(entry, `missing route entry for ${route}`);
    const renderSymbols = Object.entries(manifest.symbols).filter(([, symbol]) =>
      symbol.origin.replaceAll('\\', '/') === source && symbol.ctxName === 'component$');
    assert.ok(renderSymbols.length && renderSymbols.every(([symbol]) => manifest.mapping[symbol] === entry));

    const alias = `site-route:${route === '/' ? route : route.slice(1)}`;
    assert.ok(edges.get(alias)?.includes(entry));
    const visited = new Set();
    const visit = name => {
      if (visited.has(name)) return;
      visited.add(name);
      assert.ok(!engine.has(name), `route preloads activation-only module: ${route} ${name}`);
      for (const dependency of edges.get(name) ?? []) visit(dependency);
    };
    visit(alias);
  }
});

test('document module plan contains only the static render closure of each selected route', async () => {
  const html = await readFile(join(dist, 'index.html'), 'utf8');
  const match = html.match(/<script id="xsn-static-route-data" type="application\/json">([^<]+)<\/script>/);
  const { modules } = JSON.parse(match[1]);
  assert.ok(modules?.shared.length);
  for (const route of routes.keys()) {
    const closure = new Set();
    const visit = file => {
      if (closure.has(file)) return;
      closure.add(file);
      for (const dependency of manifest.bundles[file].imports ?? []) visit(dependency);
    };
    for (const file of edges.get(`site-route:${route === '/' ? route : route.slice(1)}`)) visit(file);
    const plan = [...modules.shared, ...modules.routes[route]];
    assert.equal(new Set(plan).size, plan.length);
    assert.deepEqual(new Set(plan), closure);
  }
});
