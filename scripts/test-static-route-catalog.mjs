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
