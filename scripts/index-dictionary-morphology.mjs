// Build an exact-record morphology index using the same rules as live lookups.
import { readFileSync } from 'node:fs';
import { regularCandidates } from '../src/dictionary/morphology.ts';

const entries = JSON.parse(readFileSync(0, 'utf8'));
const resolutions = {};
for (const key of Object.keys(entries)) {
  const targets = regularCandidates(key).flatMap(({ key: base, partsOfSpeech }) =>
    (Object.hasOwn(entries, base) ? entries[base] : []).filter(([, pos]) => partsOfSpeech.includes(pos)).map(([id]) => id),
  );
  if (targets.length) resolutions[key] = targets;
}
process.stdout.write(JSON.stringify(resolutions));
