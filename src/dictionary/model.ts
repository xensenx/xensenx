export type Pronunciation = { value: string; variety?: string; type?: string; tags?: string[] };
export const EXTERNAL_LICENSE = 'https://creativecommons.org/licenses/by-sa/4.0/';
export type Example = string | { text: string; source: string };
export type Antonym = { headword: string; senseId?: string };
export type Sense = {
  id: string;
  partOfSpeech: string;
  definitions: string[];
  examples: Example[];
  synonyms: string[];
  antonyms: Antonym[];
  sources?: string[];
  tags?: string[];
  depth?: number;
};
export type Entry = {
  id: string;
  headword: string;
  origin: 'wordnet' | 'custom' | 'wiktionary' | 'grammar';
  partOfSpeech: string;
  pronunciations: Pronunciation[];
  senses: Sense[];
  synonyms?: string[];
  antonyms?: string[];
  etymology?: string[];
  sourceUrl?: string;
};
export type Match = { entry: Entry; kind: 'exact' | 'alias' | 'explicit' | 'regular' | 'external' };
export type Reference = { surface: string; headword: string; entryId: string };
export type LookupRecord = { entries?: Entry[]; forms?: Reference[]; aliases?: Reference[]; regular?: string[] };
export type Partition = { records: Record<string, LookupRecord>; related: Record<string, Entry> };

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(text);
}

function optionalStrings(value: unknown) {
  return value === undefined || strings(value);
}

function example(value: unknown): value is Example {
  return text(value) || (object(value) && text(value.text) && text(value.source));
}

function pronunciation(value: unknown): value is Pronunciation {
  return object(value) && text(value.value) && (value.variety === undefined || text(value.variety));
}

function antonym(value: unknown): value is Antonym {
  return object(value) && text(value.headword) && (value.senseId === undefined || text(value.senseId));
}

function sense(value: unknown): value is Sense {
  return object(value) && text(value.id) && text(value.partOfSpeech) && strings(value.definitions) &&
    value.definitions.length > 0 && Array.isArray(value.examples) && value.examples.every(example) &&
    strings(value.synonyms) && Array.isArray(value.antonyms) && value.antonyms.every(antonym) && optionalStrings(value.sources);
}

function localEntry(value: unknown): value is Entry {
  return object(value) && text(value.id) && text(value.headword) &&
    (value.origin === 'wordnet' || value.origin === 'custom' ||
      (value.origin === 'grammar' && /^[A-Za-z]+$/.test(value.headword) &&
        value.sourceUrl === `https://en.wiktionary.org/wiki/${value.headword}#English`)) && text(value.partOfSpeech) &&
    Array.isArray(value.pronunciations) && value.pronunciations.every(pronunciation) &&
    Array.isArray(value.senses) && value.senses.length > 0 && value.senses.every(sense);
}

function reference(value: unknown): value is Reference {
  return object(value) && text(value.surface) && text(value.headword) && text(value.entryId);
}

function record(value: unknown): value is LookupRecord {
  return object(value) && (value.entries !== undefined || value.forms !== undefined || value.aliases !== undefined) &&
    (value.entries === undefined || (Array.isArray(value.entries) && value.entries.every(localEntry))) &&
    (value.forms === undefined || (Array.isArray(value.forms) && value.forms.every(reference))) &&
    (value.aliases === undefined || (Array.isArray(value.aliases) && value.aliases.every(reference))) &&
    optionalStrings(value.regular);
}

export function parsePartition(value: unknown): Partition {
  if (!object(value) || !object(value.records) || !object(value.related) ||
    !Object.values(value.records).every(record) ||
    !Object.entries(value.related).every(([id, entry]) => localEntry(entry) && entry.id === id)) {
    throw new Error('Invalid dictionary partition');
  }
  return value as Partition;
}

export async function readJson(response: Response, limit: number): Promise<unknown> {
  const type = response.headers.get('content-type') || '';
  if (!/^application\/(?:json|[^;\s]+\+json)(?:\s*;|$)/i.test(type)) {
    await response.body?.cancel();
    throw new Error('Expected JSON dictionary data');
  }
  // Content-Length can describe compressed bytes; also limit the decoded stream.
  if (Number(response.headers.get('content-length') || 0) > limit) {
    await response.body?.cancel();
    throw new Error('Dictionary response too large');
  }
  if (!response.body) throw new Error('Empty dictionary response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let json = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new Error('Dictionary response too large'); }
      json += decoder.decode(value, { stream: true });
    }
    json += decoder.decode();
    return JSON.parse(json) as unknown;
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}
