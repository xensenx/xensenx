import { DATA_VERSION, MAX_PARTITION_BYTES } from './generated';
import { bucketFor, queryVariants, normalize, spellingVariants } from './normalize';
import { regularCandidates } from './morphology';
import { parsePartition, readJson, type Match, type Partition } from './model';

export const DICTIONARY_ASSETS = `/assets/dictionary/${DATA_VERSION}`;
const CACHE_LIMIT = 48;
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
        if (!Object.keys(partition.records).every(key => bucketFor(key) === number)) throw new Error('Dictionary partition index mismatch');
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

  private async record(key: string) {
    const partition = await this.partition(bucketFor(key));
    return Object.hasOwn(partition.records, key) ? { record: partition.records[key], related: partition.related } : undefined;
  }

  async lookup(query: string, signal?: AbortSignal, onPartial?: (matches: Match[]) => void): Promise<{ matches: Match[]; incomplete: boolean }> {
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
    const found = records.findIndex(Boolean);
    const selected = found >= 0 ? records[found] : undefined;
    const lookupKey = found >= 0 ? variants[found] : variants.at(-1);
    const literal = spellingVariants(query).find(spelling => normalize(spelling) === lookupKey);
    const rank = (match: Match) => [
      match.kind === 'exact' && spellingVariants(match.entry.headword)[0] === literal ? 0 : 1,
      match.entry.origin === 'custom' ? 0 : match.entry.origin === 'grammar' ? 1 : 2,
      { exact: 0, alias: 1, explicit: 2, regular: 3, external: 4 }[match.kind],
    ];
    const sorted = () => [...matches.values()].sort((a, b) => {
      const ar = rank(a), br = rank(b);
      return ar[0] - br[0] || ar[1] - br[1] || ar[2] - br[2] || (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0);
    });
    if (selected) {
      const { record, related } = selected;
      for (const entry of record.entries || []) matches.set(entry.id, { entry, kind: 'exact' });
      const addRelated = (id: string, kind: 'alias' | 'explicit' | 'regular', headword?: string) => {
        const entry = Object.hasOwn(related, id) ? related[id] : undefined;
        if (!entry || (headword !== undefined && entry.headword !== headword)) { incomplete = true; return; }
        if (!matches.has(entry.id)) matches.set(entry.id, { entry, kind });
      };
      for (const ref of record.aliases || []) addRelated(ref.entryId, 'alias', ref.headword);
      for (const ref of record.forms || []) addRelated(ref.entryId, 'explicit', ref.headword);
      for (const id of record.regular || []) addRelated(id, 'regular');
    } else if (lookupKey) {
      // An unindexed spelling can still be a productive inflection. Check
      // its possible bases in parallel and keep only compatible lexical entries.
      const candidates = regularCandidates(lookupKey);
      let remaining = candidates.length;
      await Promise.all(candidates.map(async candidate => {
        const base = await safeRecord(candidate.key);
        signal?.throwIfAborted();
        const previous = matches.size;
        for (const entry of base?.record.entries || []) {
          if (candidate.partsOfSpeech.includes(entry.partOfSpeech) && !matches.has(entry.id)) matches.set(entry.id, { entry, kind: 'regular' });
        }
        remaining--;
        if (remaining && matches.size > previous) onPartial?.(sorted());
      }));
    }
    return { matches: sorted(), incomplete };
  }
}
