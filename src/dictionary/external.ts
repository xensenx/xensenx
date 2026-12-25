import { externalQuery } from './normalize';
import { object, text, strings, readJson, type Entry, type Example, type Match, type Sense, type Pronunciation } from './model';

const ENDPOINT = 'https://freedictionaryapi.com/api/v1/entries/en/';
const TIMEOUT = 8000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const CACHE_LIMIT = 24;
const CACHE_TTL = 10 * 60 * 1000;
export const EXTERNAL_LICENSE = 'https://creativecommons.org/licenses/by-sa/4.0/';

export type ExternalResult =
  | { kind: 'found'; matches: Match[]; sourceUrl: string }
  | { kind: 'missing' }
  | { kind: 'rate-limit'; retryAt: number };
type Pending = { controller: AbortController; promise: Promise<ExternalResult>; users: number };

function invalid(): never { throw new Error('Invalid external dictionary response'); }

function list(value: unknown): unknown[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : invalid();
}

function words(value: unknown): string[] {
  if (value === undefined) return [];
  return strings(value) ? value : invalid();
}

function etymology(value: unknown): string[] {
  return typeof value === 'string' ? (value.trim() ? [value] : []) : words(value);
}

function safeSource(value: unknown, hasEntries: boolean): string {
  if (!text(value)) return invalid();
  const url = new URL(value);
  if (url.origin !== 'https://en.wiktionary.org' || url.username || url.password || (hasEntries && !url.pathname.startsWith('/wiki/'))) return invalid();
  return url.href;
}

function externalSenses(value: unknown, pos: string, entryId: string, depth = 0): Sense[] {
  if (depth > 24) return invalid();
  return list(value).flatMap((raw, index) => {
    if (!object(raw) || typeof raw.definition !== 'string') return invalid();
    const id = `${entryId}:${index}`;
    const examples: Example[] = [...words(raw.examples)];
    for (const quote of list(raw.quotes)) {
      if (!object(quote) || !text(quote.text)) return invalid();
      if (quote.reference !== undefined && typeof quote.reference !== 'string') return invalid();
      examples.push(text(quote.reference) ? { text: quote.text, source: quote.reference } : quote.text);
    }
    const current: Sense = {
      id, partOfSpeech: pos, definitions: raw.definition.trim() ? [raw.definition] : [], examples,
      synonyms: words(raw.synonyms), antonyms: words(raw.antonyms).map(headword => ({ headword })),
      tags: words(raw.tags), depth,
    };
    const children = externalSenses(raw.subsenses, pos, id, depth + 1);
    return current.definitions.length ? [current, ...children] : children;
  });
}

export function parseExternal(value: unknown): ExternalResult {
  if (!object(value) || !text(value.word) || !Array.isArray(value.entries) || !object(value.source) || !object(value.source.license)) return invalid();
  if (value.source.license.name !== 'CC BY-SA 4.0' || value.source.license.url !== EXTERNAL_LICENSE) return invalid();
  const sourceUrl = safeSource(value.source.url, value.entries.length > 0);
  const entries: Entry[] = [];
  for (const [index, raw] of value.entries.entries()) {
    if (!object(raw) || !object(raw.language) || !['en', 'eng'].includes(String(raw.language.code)) || !text(raw.partOfSpeech)) return invalid();
    const id = `external:${index}`;
    const pronunciations: Pronunciation[] = list(raw.pronunciations).map(item => {
      if (!object(item) || !text(item.type) || !text(item.text)) return invalid();
      return { value: item.text, type: item.type, tags: words(item.tags) };
    });
    const senses = externalSenses(raw.senses, raw.partOfSpeech, id);
    const synonyms = words(raw.synonyms);
    const antonyms = words(raw.antonyms);
    const entryEtymology = etymology(raw.etymology);
    if (senses.length) entries.push({
      id, headword: value.word, origin: 'wiktionary', partOfSpeech: raw.partOfSpeech, pronunciations, senses,
      synonyms, antonyms, etymology: entryEtymology,
    });
  }
  return entries.length ? { kind: 'found', matches: entries.map(entry => ({ entry, kind: 'external' })), sourceUrl } : { kind: 'missing' };
}

function retryTime(response: Response): number {
  const now = Date.now();
  const retry = response.headers.get('retry-after');
  const parsed = retry && /^\d+$/.test(retry) ? now + Number(retry) * 1000 : retry ? Date.parse(retry) : NaN;
  return Number.isFinite(parsed) && parsed > now ? Math.min(parsed, now + 3600000) : (Math.floor(now / 3600000) + 1) * 3600000;
}

export class ExternalDictionary {
  private cache = new Map<string, { result: ExternalResult; expires: number }>();
  private pending = new Map<string, Pending>();
  private rateLimitedUntil = 0;

  constructor(private fetcher: typeof fetch = fetch) {}

  private async requestOnce(query: string, signal: AbortSignal): Promise<ExternalResult> {
    const segment = encodeURIComponent(query).replace(/'/g, '%27');
    const fetcher = this.fetcher;
    const response = await fetcher(ENDPOINT + segment, {
      signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
    });
    if (response.status === 429) {
      this.rateLimitedUntil = retryTime(response);
      await response.body?.cancel();
      return { kind: 'rate-limit', retryAt: this.rateLimitedUntil };
    }
    if (response.status === 404) { await response.body?.cancel(); return { kind: 'missing' }; }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`External dictionary HTTP ${response.status}`); }
    return parseExternal(await readJson(response, MAX_RESPONSE_BYTES));
  }

  private async request(query: string, controller: AbortController): Promise<ExternalResult> {
    const timeout = setTimeout(() => controller.abort(), TIMEOUT);
    try {
      // Wiktionary distinguishes case-sensitive headwords. Only retry lowercase
      // after an actual miss, sharing its in-flight request/cache if available.
      let result = await this.requestOnce(query, controller.signal);
      const lowercase = query.toLowerCase().normalize('NFC');
      if (result.kind === 'missing' && lowercase !== query) {
        controller.signal.throwIfAborted();
        result = await this.lookup(lowercase, controller.signal);
      }
      if (result.kind === 'found' && !controller.signal.aborted) {
        this.cache.set(query, { result, expires: Date.now() + CACHE_TTL });
        while (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!);
      }
      return result;
    } finally {
      clearTimeout(timeout);
    }
  }

  lookup(value: string, signal: AbortSignal): Promise<ExternalResult> {
    const query = externalQuery(value);
    if (!query) return Promise.resolve({ kind: 'missing' });
    if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
    const cached = this.cache.get(query);
    if (cached) {
      this.cache.delete(query);
      if (cached.expires > Date.now()) {
        this.cache.set(query, cached);
        return Promise.resolve(cached.result);
      }
    }
    if (this.rateLimitedUntil > Date.now()) return Promise.resolve({ kind: 'rate-limit', retryAt: this.rateLimitedUntil });
    let pending = this.pending.get(query);
    if (!pending) {
      const controller = new AbortController();
      const promise = this.request(query, controller).finally(() => {
        if (this.pending.get(query)?.controller === controller) this.pending.delete(query);
      });
      pending = { controller, promise, users: 0 };
      this.pending.set(query, pending);
    }
    const shared = pending;
    shared.users++;
    return new Promise<ExternalResult>((resolve, reject) => {
      let finished = false;
      const release = () => {
        if (finished) return false;
        finished = true;
        signal.removeEventListener('abort', abort);
        if (--shared.users === 0 && this.pending.get(query) === shared) {
          this.pending.delete(query);
          shared.controller.abort();
        }
        return true;
      };
      const abort = () => { if (release()) reject(new DOMException('Aborted', 'AbortError')); };
      signal.addEventListener('abort', abort, { once: true });
      shared.promise.then(result => { if (release()) resolve(result); }, error => { if (release()) reject(error); });
      if (signal.aborted) abort();
    });
  }
}
