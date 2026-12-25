import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { siteBuildVersion } from './site-build-version.mjs';

const build = siteBuildVersion();
const dist = 'dist';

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

// The transport intentionally shares each static payload across query strings.
// Require the current Qwik shape and fail the build if a route adopts loaders or actions.
for (const file of routes) {
  const payload = JSON.parse(await readFile(join(dist, file), 'utf8'));
  const objects = payload._objs;
  const entry = objects?.[Number(payload._entry)];
  const expected = dirname(file) === '.' ? '/' : `/${dirname(file).replaceAll('\\', '/')}/`;
  const action = objects?.[Number(entry?.action)];
  const loaders = objects?.[Number(entry?.loaders)];
  if (objects?.[Number(entry?.href)] !== expected || !loaders || Object.keys(loaders).length || action !== '\u0001') {
    throw new Error(`Route data for ${expected} needs an explicit caching strategy`);
  }
}

for (const file of routes) {
  const destination = join(dist, 'route-data', build, file);
  await mkdir(dirname(destination), { recursive: true });
  await rename(join(dist, file), destination);
}
await writeFile(join(dist, 'site-version.json'), `${JSON.stringify({ build })}\n`);
console.log(`Published ${routes.length} static route payloads for ${build}`);
