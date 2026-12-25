export type Candidate = { key: string; partsOfSpeech: string[] };

export function regularCandidates(key: string): Candidate[] {
  const prefix = key.slice(0, key.lastIndexOf(' ') + 1);
  const word = key.slice(prefix.length);
  if (!/^[a-z]+(?:-[a-z]+)*$/.test(word) || word.length < 4) return [];
  const candidates = new Map<string, Set<string>>();
  const add = (base: string, pos: string[]) => {
    if (base.length < 3 || base === word) return;
    const id = prefix + base;
    const categories = candidates.get(id) || new Set<string>();
    pos.forEach(category => categories.add(category));
    candidates.set(id, categories);
  };
  const undouble = (base: string) => /([^aeiou])\1$/.test(base) ? base.slice(0, -1) : base;
  if (word.endsWith('ies')) add(word.slice(0, -3) + 'y', ['n', 'v']);
  if (word.endsWith('ves')) {
    add(word.slice(0, -3) + 'f', ['n']);
    add(word.slice(0, -3) + 'fe', ['n']);
  }
  if (/(?:s|x|z|ch|sh|o)es$/.test(word)) add(word.slice(0, -2), ['n', 'v']);
  if (word.endsWith('s') && !/(?:ss|us|is)$/.test(word)) add(word.slice(0, -1), ['n', 'v']);
  if (word.endsWith('ied')) add(word.slice(0, -3) + 'y', ['v']);
  if (word.endsWith('ed')) {
    const stem = word.slice(0, -2);
    add(stem, ['v']);
    add(stem + 'e', ['v']);
    add(undouble(stem), ['v']);
  }
  if (word.endsWith('ing')) {
    const stem = word.slice(0, -3);
    add(stem, ['v']);
    add(stem + 'e', ['v']);
    add(undouble(stem), ['v']);
    if (word.endsWith('ying')) add(word.slice(0, -4) + 'ie', ['v']);
  }
  for (const suffix of ['er', 'est']) {
    if (!word.endsWith(suffix)) continue;
    const stem = word.slice(0, -suffix.length);
    add(stem, ['a']);
    add(stem + 'e', ['a']);
    add(undouble(stem), ['a']);
    if (stem.endsWith('i')) add(stem.slice(0, -1) + 'y', ['a']);
  }
  return [...candidates].map(([candidate, pos]) => ({ key: candidate, partsOfSpeech: [...pos] }));
}
