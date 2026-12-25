import { lexicalQuery, queryVariants } from './normalize';

// Shared by the static pack builder and the incremental browser scanner.
// Bounded adjacent phrases capture common compounds without a Cartesian search.
export function* vocabulary(text: string): Generator<{ key: string; single: boolean }> {
  const words = /[\p{L}\p{N}\p{M}]+(?:['\u2018\u2019\u02bc\uff07\-\u2010-\u2014.][\p{L}\p{N}\p{M}]+)*(?:[+#]+)?/gu;
  let previous: string[] = [];
  let end = 0;
  for (const match of text.matchAll(words)) {
    if (!/^\s*$/u.test(text.slice(end, match.index))) previous = [];
    const word = match[0];
    end = match.index + word.length;
    if (!lexicalQuery(word)) { previous = []; continue; }
    for (const key of queryVariants(word)) yield { key, single: true };
    // Preserve meaningful abbreviation punctuation and contractions at a word's
    // edge. Ordinary sentence punctuation does not multiply speculative keys.
    if (word.includes('.') && text[end] === '.') {
      for (const key of queryVariants(`${word}.`)) yield { key, single: true };
    }
    if (/['\u2018\u2019\u02bc\uff07]/u.test(text[match.index - 1] || '')) {
      for (const key of queryVariants(text[match.index - 1] + word)) yield { key, single: true };
    }
    for (let size = 1; size <= previous.length; size++) {
      const phrase = [...previous.slice(-size), word].join(' ');
      if (lexicalQuery(phrase)) for (const key of queryVariants(phrase)) yield { key, single: false };
    }
    previous = [...previous.slice(-1), word];
  }
}

export const PACK_BYTES = 64 * 1024;
export const PLAN_BYTES = 32 * 1024;
export const PLAN_PACK_LIMIT = 32;
export const PACK_ID = /^[a-f0-9]{32}$/;
export type PackPlan = { id: string; bytes: number; keys: string[] };

export function planPath(pathname: string): string {
  return `/assets/dictionary-plans/${pathname.split('/').filter(Boolean).join('/')}${pathname === '/' ? '' : '/'}index.json`;
}
