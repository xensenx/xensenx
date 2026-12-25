import { DATA_VERSION, MAX_PARTITION_BYTES } from './generated';
import { bucketFor, queryVariants, normalize, spellingVariants } from './normalize';
import { regularCandidates } from './morphology';
import { parsePartition, readJson, type LookupRecord, type Match, type Partition, type Reference } from './model';

export const DICTIONARY_ASSETS = `/assets/dictionary/${DATA_VERSION}`;
const CACHE_LIMIT = 20;
const TIMEOUT = 8000;

export class LocalDictionary {
  private cache = new Map<number, Partition>();
  private pending = new Map<number, Promise<Partition>>();

  constructor(private fetcher: typeof fetch = fetch) {}

  private partition(number: number): Promise<Partition> {
    const cached = this.cache.get(number);
    if (cached) {
      this.cache.delete(number);
      this.cache.set(number, cached);
      return Promise.resolve(cached);
    }
    const pending = this.pending.get(number);
    if (pending) return pending;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TIMEOUT);
    const request = Promise.resolve().then(async () => {
      try {
        const fetcher = this.fetcher;
        const response = await fetcher(`${DICTIONARY_ASSETS}/${String(number).padStart(4, '0')}.json`, {
          cache: 'default', credentials: 'omit', redirect: 'error', signal: controller.signal,
        });
        if (!response.ok) { await response.body?.cancel(); throw new Error(`Local dictionary HTTP ${response.status}`); }
        const partition = parsePartition(await readJson(response, MAX_PARTITION_BYTES));
        if (!Object.keys(partition).every(key => bucketFor(key) === number)) throw new Error('Dictionary partition index mismatch');
        this.cache.set(number, partition);
        while (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!);
        return partition;
      } finally {
        clearTimeout(timeout);
        this.pending.delete(number);
      }
    });
    this.pending.set(number, request);
    return request;
  }

  private async record(key: string): Promise<LookupRecord | undefined> {
    const partition = await this.partition(bucketFor(key));
    return Object.hasOwn(partition, key) ? partition[key] : undefined;
  }

  async lookup(query: string, signal?: AbortSignal): Promise<{ matches: Match[]; incomplete: boolean }> {
    const variants = queryVariants(query);
    const matches = new Map<string, Match>();
    let incomplete = false;
    const safeRecord = async (key: string) => {
      signal?.throwIfAborted();
      try { return await this.record(key); }
      catch { incomplete = true; return undefined; }
    };
    const records = await Promise.all(variants.map(safeRecord));
    signal?.throwIfAborted();
    const found = records.findIndex(record => record && (record.entries?.length || record.aliases?.length || record.forms?.length));
    const selected = found >= 0 ? records[found] : undefined;
    const lookupKey = found >= 0 ? variants[found] : variants.at(-1);
    for (const entry of selected?.entries || []) matches.set(entry.id, { entry, kind: 'exact' });

    const resolve = async (refs: Reference[], kind: 'explicit' | 'alias') => {
      await Promise.all(refs.map(async ref => {
        const key = queryVariants(ref.headword)[0];
        const target = await safeRecord(key);
        const entry = target?.entries?.find(item => item.id === ref.entryId && item.headword === ref.headword);
        if (!entry) { incomplete = true; return; }
        if (!matches.has(entry.id)) matches.set(entry.id, { entry, kind });
      }));
    };
    await resolve(selected?.aliases || [], 'alias');
    signal?.throwIfAborted();
    await resolve(selected?.forms || [], 'explicit');
    signal?.throwIfAborted();

    // Source-declared forms are authoritative. For regular forms, accept only
    // real base lexical entries with a compatible part of speech.
    if (lookupKey && !selected?.forms?.length && !selected?.aliases?.length) {
      const candidates = regularCandidates(lookupKey);
      const resolved = await Promise.all(candidates.map(async candidate => ({ candidate, record: await safeRecord(candidate.key) })));
      signal?.throwIfAborted();
      for (const { candidate, record } of resolved) {
        for (const entry of record?.entries || []) {
          if (candidate.partsOfSpeech.includes(entry.partOfSpeech) && !matches.has(entry.id)) matches.set(entry.id, { entry, kind: 'regular' });
        }
      }
    }
    const literal = spellingVariants(query).find(spelling => normalize(spelling) === lookupKey);
    const rank = (match: Match) => [
      match.kind === 'exact' && spellingVariants(match.entry.headword)[0] === literal ? 0 : 1,
      match.entry.origin === 'custom' ? 0 : 1,
      { exact: 0, alias: 1, explicit: 2, regular: 3, external: 4 }[match.kind],
    ];
    const sorted = [...matches.values()].sort((a, b) => {
      const ar = rank(a), br = rank(b);
      return ar[0] - br[0] || ar[1] - br[1] || ar[2] - br[2] || (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0);
    });
    return { matches: sorted, incomplete };
  }
}
