import { DATA_VERSION, MAX_PARTITION_BYTES } from './generated';
import { bucketFor, queryVariants, normalize, spellingVariants } from './normalize';
import { regularCandidates } from './morphology';
import { parsePartition, readJson, type Match, type Partition } from './model';
import { PACK_BYTES, PACK_ID, type PackPlan } from './vocabulary';

export const DICTIONARY_ASSETS = `/assets/dictionary/${DATA_VERSION}`;
const CACHE_LIMIT = 48;
const TIMEOUT = 8000;
const PACK_CACHE_LIMIT = 32;
const FOREGROUND_WAIT = 200;
type Pack = Partition & { missing: string[] };
type Pending<T> = { promise: Promise<T>; controller: AbortController; users: number };
type RecordData = { record: Partition['records'][string]; related: Partition['related'] };

export class LocalDictionary {
  private cache = new Map<number, Partition>();
  private pending = new Map<number, Pending<Partition>>();
  private packs = new Map<string, Pack>();
  private packKeys = new Map<string, string>();
  private pendingPacks = new Map<string, Pending<Pack>>();
  private pendingKeys = new Map<string, string>();
  private interactive = 0;

  constructor(private fetcher: typeof fetch = fetch) {}

  get busy() { return this.interactive > 0; }
  beginInteraction() {
    this.interactive++;
    return () => { this.interactive--; };
  }
  hasBucket(number: number) { return this.cache.has(number); }
  hasPack(id: string) { return this.packs.has(id); }
  hasKey(key: string) { return this.hasBucket(bucketFor(key)) || this.packKeys.has(key); }

  private request<K, T>(pending: Map<K, Pending<T>>, key: K, signal: AbortSignal | undefined,
    load: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    let shared = pending.get(key);
    if (!shared) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), TIMEOUT);
      const promise = Promise.resolve().then(() => load(controller.signal)).finally(() => {
        clearTimeout(timeout);
        if (pending.get(key)?.controller === controller) pending.delete(key);
      });
      shared = { promise, controller, users: 0 };
      pending.set(key, shared);
    }
    const request = shared;
    request.users++;
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const release = () => {
        if (done) return false;
        done = true;
        signal?.removeEventListener('abort', abort);
        if (--request.users === 0 && pending.get(key) === request && signal?.aborted) {
          pending.delete(key);
          request.controller.abort();
        }
        return true;
      };
      const abort = () => { if (release()) reject(signal?.reason); };
      signal?.addEventListener('abort', abort, { once: true });
      request.promise.then(value => { if (release()) resolve(value); }, error => { if (release()) reject(error); });
      if (signal?.aborted) abort();
    });
  }

  private async asset(path: string, limit: number, signal: AbortSignal, background: boolean) {
    const fetcher = this.fetcher;
    const response = await fetcher(`${DICTIONARY_ASSETS}/${path}`, {
      cache: 'default', credentials: 'omit', redirect: 'error', signal,
      priority: background ? 'low' : 'high',
    });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`Local dictionary HTTP ${response.status}`); }
    const value = await readJson(response, limit);
    signal.throwIfAborted();
    return value;
  }

  private partition(number: number, signal?: AbortSignal, background = false): Promise<Partition> {
    const cached = this.cache.get(number);
    if (cached) {
      this.cache.delete(number);
      this.cache.set(number, cached);
      return Promise.resolve(cached);
    }
    return this.request(this.pending, number, signal, async sharedSignal => {
      const partition = parsePartition(await this.asset(`${String(number).padStart(4, '0')}.json`, MAX_PARTITION_BYTES, sharedSignal, background));
      if (!Object.keys(partition.records).every(key => bucketFor(key) === number)) throw new Error('Dictionary partition index mismatch');
      this.cache.set(number, partition);
      while (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!);
      return partition;
    });
  }

  async prefetchBucket(number: number, signal: AbortSignal) { await this.partition(number, signal, true); }

  async prefetchPack(plan: PackPlan, signal: AbortSignal) {
    if (!PACK_ID.test(plan.id) || this.packs.has(plan.id)) return;
    for (const key of plan.keys) this.pendingKeys.set(key, plan.id);
    try { await this.loadPack(plan.id, signal, plan.bytes); }
    finally {
      if (!this.pendingPacks.has(plan.id)) this.clearPendingKeys(plan.id);
    }
  }

  private clearPendingKeys(id: string) {
    for (const [key, pack] of this.pendingKeys) if (pack === id) this.pendingKeys.delete(key);
  }

  private loadPack(id: string, signal?: AbortSignal, limit = PACK_BYTES): Promise<Pack> {
    return this.request(this.pendingPacks, id, signal, async sharedSignal => {
      const raw = await this.asset(`predictive/${id}.json`, Math.min(limit, PACK_BYTES), sharedSignal, true) as { version?: string; missing?: unknown };
      const partition = parsePartition(raw);
      if (raw.version !== DATA_VERSION || !Array.isArray(raw.missing) || !raw.missing.every(key =>
        typeof key === 'string' && key.length <= 200 && normalize(key) === key && !Object.hasOwn(partition.records, key)) ||
        !Object.entries(partition.records).every(([key, record]) => key.length <= 200 && normalize(key) === key &&
          (record.entries || []).every(entry => normalize(entry.headword) === key) &&
          [...(record.aliases || []), ...(record.forms || [])].every(ref => normalize(ref.surface) === key &&
            Object.hasOwn(partition.related, ref.entryId) && partition.related[ref.entryId].headword === ref.headword) &&
          (record.regular || []).every(entryId => Object.hasOwn(partition.related, entryId)))) throw new Error('Invalid predictive pack');
      const pack: Pack = { ...partition, missing: raw.missing };
      this.packs.set(id, pack);
      for (const key of [...Object.keys(pack.records), ...pack.missing]) this.packKeys.set(key, id);
      while (this.packs.size > PACK_CACHE_LIMIT) {
        const oldest = this.packs.keys().next().value!;
        const evicted = this.packs.get(oldest)!;
        for (const key of [...Object.keys(evicted.records), ...evicted.missing]) if (this.packKeys.get(key) === oldest) this.packKeys.delete(key);
        this.packs.delete(oldest);
      }
      return pack;
    }).finally(() => { if (!this.pendingPacks.has(id)) this.clearPendingKeys(id); });
  }

  private async record(key: string, signal?: AbortSignal): Promise<RecordData | undefined> {
    const number = bucketFor(key);
    const extract = (partition: Partition) => Object.hasOwn(partition.records, key) ? { record: partition.records[key], related: partition.related } : undefined;
    if (this.cache.has(number)) return extract(await this.partition(number, signal));
    const id = this.packKeys.get(key);
    if (id) {
      const pack = this.packs.get(id)!;
      this.packs.delete(id);
      this.packs.set(id, pack);
      return extract(pack);
    }
    const pending = this.pendingKeys.get(key);
    if (pending && this.pendingPacks.has(pending)) {
      // Usually the partially downloaded pack wins. If a low-priority request
      // stalls, allow the normal small shard to race it at foreground priority.
      const packAbort = new AbortController();
      const shardAbort = new AbortController();
      const abort = () => { packAbort.abort(); shardAbort.abort(); };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const prepared = this.loadPack(pending, packAbort.signal).then(pack => {
        if (!Object.hasOwn(pack.records, key) && !pack.missing.includes(key)) throw new Error('Predictive record unavailable');
        return { value: extract(pack) };
      });
      try {
        const first = await Promise.race([prepared.catch(() => undefined), new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), FOREGROUND_WAIT); })]);
        if (first) return first.value;
        signal?.throwIfAborted();
        const authoritative = this.partition(number, shardAbort.signal).then(extract);
        return await Promise.any([prepared.then(result => result.value), authoritative]);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        abort();
      }
    }
    return extract(await this.partition(number, signal));
  }

  async lookup(query: string, signal?: AbortSignal, onPartial?: (matches: Match[]) => void): Promise<{ matches: Match[]; incomplete: boolean }> {
    const finish = this.beginInteraction();
    try { return await this.resolve(query, signal, onPartial); }
    finally { finish(); }
  }

  private async resolve(query: string, signal?: AbortSignal, onPartial?: (matches: Match[]) => void): Promise<{ matches: Match[]; incomplete: boolean }> {
    const variants = queryVariants(query);
    const matches = new Map<string, Match>();
    let incomplete = false;
    const safeRecord = async (key: string) => {
      signal?.throwIfAborted();
      try { return await this.record(key, signal); }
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
