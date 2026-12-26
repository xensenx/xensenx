import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function filesUnder(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const path = `${directory}/${entry.name}`;
      return entry.isDirectory() ? filesUnder(path) : [path];
    });
}

export function siteBuildVersion() {
  const hash = createHash('sha256');
  const files = [
    ...filesUnder('src'), ...filesUnder('adapters'), ...filesUnder('build-tools'),
    'package.json', 'package-lock.json', 'vite.config.ts', 'tsconfig.json',
    'public/_headers', 'public/_redirects',
    'scripts/site-build-version.mjs', 'scripts/publish-route-data.mjs',
  ];
  hash.update(`${process.env.CF_PAGES_COMMIT_SHA ?? ''}\0${process.versions.node}\0`);
  for (const filename of files.sort()) {
    const content = readFileSync(join(process.cwd(), filename));
    hash.update(`${filename}\0${content.length}\0`).update(content);
  }
  return hash.digest('hex').slice(0, 32);
}
