import { BUCKET_COUNT, CASE_FOLD } from './generated';

// Python str.split() whitespace and Unicode case folding from the pinned dataset.
const whitespace = /[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/gu;
const edgePunctuation = /^[\p{Ps}\p{Pi}\p{Pf}\p{Pe}"'.,!?;:…]+|[\p{Ps}\p{Pi}\p{Pf}\p{Pe}"'.,!?;:…]+$/gu;

export function cleanSpacing(value: string): string {
  return value.replace(whitespace, ' ').replace(/^ | $/g, '');
}

function spelling(value: string): string {
  return cleanSpacing(value.normalize('NFC')
    .replace(/[\u2018\u2019\u02bc\uff07]/gu, "'")
    .replace(/[\u2010\u2011]/gu, '-')
    .replace(/(?<=[\p{L}\p{N}_])[\u2012\u2013\u2014](?=[\p{L}\p{N}_])/gu, '-'));
}

export function normalize(value: string): string {
  const formatted = spelling(value);
  return Array.from(formatted, character => Object.hasOwn(CASE_FOLD, character) ? CASE_FOLD[character] : character).join('').normalize('NFC');
}

export function spellingVariants(value: string): string[] {
  const raw = spelling(value);
  return [...new Set([raw, cleanSpacing(raw.replace(edgePunctuation, ''))].filter(Boolean))];
}

export function queryVariants(value: string): string[] {
  return [...new Set(spellingVariants(value).map(normalize))];
}

export function lexicalQuery(value: string): string | undefined {
  const selected = cleanSpacing(value);
  if (selected.length > 200 || !/[\p{L}\p{N}]/u.test(selected) || /[\x00-\x08\x0e-\x1b\x7f]/u.test(selected)) return;
  return selected;
}

// External requests accept only short lexical queries. Never send addresses,
// URLs, phone numbers, sentence punctuation or surrounding context.
export function externalQuery(value: string): string | undefined {
  const candidate = spellingVariants(value).at(-1);
  if (candidate && candidate.length <= 80 && candidate.split(' ').length <= 6 && /^[\p{L}\p{M}]+(?:[' -][\p{L}\p{M}]+)*$/u.test(candidate)) return candidate;
}

export function bucketFor(key: string): number {
  let hash = 2166136261;
  for (const byte of new TextEncoder().encode(key)) hash = Math.imul(hash ^ byte, 16777619);
  return (hash >>> 0) & (BUCKET_COUNT - 1);
}
