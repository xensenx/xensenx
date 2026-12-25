import { DATA_VERSION, MAX_PARTITION_BYTES } from './generated';
import type { LocalDictionary } from './local';
import { readJson, object } from './model';
import { bucketFor, normalize } from './normalize';
import { regularCandidates } from './morphology';
import { vocabulary, planPath, PACK_BYTES, PLAN_BYTES, PLAN_PACK_LIMIT, PACK_ID, type PackPlan } from './vocabulary';

const EXCLUDED = 'form,input,textarea,select,button,nav,script,style,template,noscript,svg,canvas,iframe,object,[contenteditable],[hidden],[inert],[aria-hidden="true"],[data-private],[data-dictionary-private],#dictionary-panel';
const ROUTE_BYTES = 1024 * 1024 + PLAN_BYTES;
const ROUTE_REQUESTS = 28;
const FALLBACK_REQUESTS = 6;
const SESSION_BYTES = 4 * 1024 * 1024;
const SESSION_REFILL = 16 * 1024; // decoded bytes per second
const SCAN_LIMIT = 16000;
const NODE_LIMIT = 32000;
const ROOT_LIMIT = 32;
const QUEUE_LIMIT = 32;

type Connection = EventTarget & { saveData?: boolean; effectiveType?: string; downlink?: number; rtt?: number };
type NetworkNavigator = Navigator & { connection?: Connection; deviceMemory?: number };

export class PrefetchBudget {
  private remaining = SESSION_BYTES;
  private updated: number;
  constructor(now = Date.now()) { this.updated = now; }
  take(bytes: number, now = Date.now()): boolean {
    this.remaining = Math.min(SESSION_BYTES, this.remaining + Math.max(0, now - this.updated) / 1000 * SESSION_REFILL);
    this.updated = now;
    if (bytes > this.remaining) return false;
    this.remaining -= bytes;
    return true;
  }
}

const sessionBudget = new PrefetchBudget();
const sessionPlans = new Map<string, PackPlan[]>();

export function parsePlan(value: unknown): PackPlan[] {
  if (!object(value) || value.version !== DATA_VERSION || !Array.isArray(value.packs) || value.packs.length > PLAN_PACK_LIMIT) throw new Error('Invalid dictionary plan');
  const ids = new Set<string>();
  const keys = new Set<string>();
  for (const pack of value.packs) {
    if (!object(pack) || typeof pack.id !== 'string' || !PACK_ID.test(pack.id) || ids.has(pack.id) ||
      typeof pack.bytes !== 'number' || !Number.isInteger(pack.bytes) || pack.bytes <= 0 || pack.bytes > PACK_BYTES ||
      !Array.isArray(pack.keys) || new Set(pack.keys).size !== pack.keys.length ||
      !pack.keys.every(key => typeof key === 'string' && key.length <= 200 && normalize(key) === key && !keys.has(key))) {
      throw new Error('Invalid predictive pack plan');
    }
    ids.add(pack.id);
    for (const key of pack.keys) keys.add(key);
  }
  return value.packs as PackPlan[];
}

function eligible(node: Node, root: HTMLElement): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  if (!element || !root.contains(element) || element.closest(EXCLUDED) || (element instanceof HTMLElement && element.isContentEditable)) return false;
  if (typeof element.checkVisibility === 'function') return element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true });
  const style = getComputedStyle(element);
  return style.visibility === 'visible' && style.display !== 'none' && element.getClientRects().length > 0;
}

function* textNodes(node: Node, root: HTMLElement): Generator<Text | undefined> {
  let current: Node | null = node;
  while (current) {
    const visible = eligible(current, root);
    yield visible && current instanceof Text ? current : undefined;
    if (visible && current.firstChild) current = current.firstChild;
    else {
      while (current && current !== node && !current.nextSibling) current = current.parentNode;
      if (!current || current === node) return;
      current = current.nextSibling;
    }
  }
}

type Work = { pack: PackPlan; source: Text } | { bucket: number; source: Text };

// One scheduler per route. The bounded plan cache, session budget and dictionary
// caches survive navigation; queued DOM work and listeners belong to this route.
export function watchPrefetch(root: HTMLElement, local: LocalDictionary, pathname: string): () => void {
  const navigatorInfo = navigator as NetworkNavigator;
  const connection = navigatorInfo.connection;
  const roots: { node: Node; dynamic: boolean }[] = [{ node: root, dynamic: false }];
  const seen = new Set<string>();
  const queued = new Set<string>();
  const attempted = new Set<string>();
  const packs: Work[] = [];
  const shards: Work[] = [];
  const byKey = new Map<string, PackPlan>();
  let walker: Generator<Text | undefined> | undefined;
  let dynamic = false;
  let tokens: Generator<{ key: string; single: boolean }> | undefined;
  let source: Text | undefined;
  const active = new Set<AbortController>();
  let stopped = false;
  let navigating = false;
  let planStarted = false;
  let planLoading = false;
  let budgetExhausted = false;
  let loaded = document.readyState === 'complete';
  let requests = 0, bytes = 0, fallback = 0, scanned = 0, visited = 0, failures = 0;
  let pauseUntil = performance.now() + 180;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idle: number | undefined;

  const limited = () => connection?.saveData || ['slow-2g', '2g'].includes(connection?.effectiveType || '') ||
    (connection?.downlink !== undefined && connection.downlink < 0.7) || (connection?.rtt !== undefined && connection.rtt > 800) ||
    (navigatorInfo.deviceMemory !== undefined && navigatorInfo.deviceMemory < 2);
  const available = () => loaded && !stopped && !navigating && root.isConnected && document.visibilityState === 'visible' && navigator.onLine && !limited();
  const routeLimit = () => connection?.effectiveType === '3g' ? ROUTE_BYTES / 3 : ROUTE_BYTES;
  const concurrency = () => connection?.effectiveType === '3g' || (connection?.downlink !== undefined && connection.downlink < 2) ? 1 : 2;
  const taskId = (work: Work) => 'pack' in work ? work.pack.id : `shard:${work.bucket}`;
  const cached = (work: Work) => 'pack' in work ? local.hasPack(work.pack.id) : local.hasBucket(work.bucket);

  function cancelScheduled() {
    clearTimeout(timer);
    timer = undefined;
    if (idle !== undefined) window.cancelIdleCallback?.(idle);
    idle = undefined;
  }

  function schedule(delay = 40) {
    if (!available() || active.size >= concurrency() || planLoading || budgetExhausted || failures >= 3 || timer !== undefined || idle !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (typeof window.requestIdleCallback === 'function') idle = window.requestIdleCallback(() => { idle = undefined; tick(); }, { timeout: 700 });
      else tick();
    }, delay);
  }

  function reserve(size: number) {
    if (requests >= ROUTE_REQUESTS || bytes + size > routeLimit()) return false;
    if (!sessionBudget.take(size)) { budgetExhausted = true; return false; }
    requests++;
    bytes += size;
    return true;
  }

  function run(task: (controller: AbortController) => Promise<void>) {
    const controller = new AbortController();
    active.add(controller);
    void task(controller).then(() => { failures = 0; }, () => {
      if (!controller.signal.aborted) failures++;
    }).finally(() => {
      active.delete(controller);
      schedule();
    });
  }

  function plan() {
    planStarted = true;
    const existing = sessionPlans.get(pathname);
    if (existing) {
      sessionPlans.delete(pathname);
      sessionPlans.set(pathname, existing);
      for (const entry of existing) for (const key of entry.keys) byKey.set(key, entry);
      return;
    }
    if (!reserve(PLAN_BYTES)) return;
    planLoading = true;
    run(async controller => {
      const signal = controller.signal;
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(planPath(pathname), { signal, credentials: 'omit', redirect: 'error', priority: 'low', referrerPolicy: 'no-referrer' });
        if (!response.ok) { await response.body?.cancel(); return; }
        const entries = parsePlan(await readJson(response, PLAN_BYTES));
        signal.throwIfAborted();
        sessionPlans.set(pathname, entries);
        while (sessionPlans.size > 8) sessionPlans.delete(sessionPlans.keys().next().value!);
        for (const entry of entries) for (const key of entry.keys) byKey.set(key, entry);
      } finally { clearTimeout(timeout); planLoading = false; }
    });
  }

  function enqueue(work: Work, queue: Work[]) {
    const id = taskId(work);
    if (cached(work) || queued.has(id) || attempted.has(id) || queue.length >= QUEUE_LIMIT) return;
    queued.add(id);
    queue.push(work);
  }

  function discover() {
    const deadline = performance.now() + 4;
    // Cap both candidate and DOM traversal work per idle slice. The text iterator
    // itself is lazy even when a document contains one enormous text node.
    for (let count = 0; count < 128 && scanned < SCAN_LIMIT && visited < NODE_LIMIT && performance.now() < deadline; count++) {
      if (!tokens) {
        if (!walker) {
          const next = roots.shift();
          if (!next) return;
          walker = textNodes(next.node, root);
          dynamic = next.dynamic;
        }
        const next = walker.next();
        visited++;
        if (next.done) { walker = undefined; continue; }
        if (!next.value) continue;
        source = next.value;
        tokens = vocabulary(source.data);
      }
      if (!source || !eligible(source, root)) { tokens = undefined; continue; }
      const next = tokens.next();
      if (next.done) { tokens = undefined; continue; }
      scanned++;
      const { key, single } = next.value;
      if (seen.has(key)) continue;
      seen.add(key);
      const pack = byKey.get(key);
      if (pack) {
        if (!local.hasKey(key)) enqueue({ pack, source }, packs);
        for (const base of regularCandidates(key)) {
          const related = byKey.get(base.key);
          if (related && !local.hasKey(base.key)) enqueue({ pack: related, source }, packs);
        }
      } else if (single && (dynamic || !byKey.size) && fallback + shards.length < FALLBACK_REQUESTS && !local.hasKey(key)) {
        enqueue({ bucket: bucketFor(key), source }, shards);
      }
    }
  }

  function tick() {
    if (!available() || active.size >= concurrency() || planLoading || failures >= 3) return;
    if (local.busy || performance.now() < pauseUntil) { schedule(150); return; }
    if (requests >= ROUTE_REQUESTS || bytes >= routeLimit()) return;
    if (!planStarted) { plan(); if (!planLoading) schedule(); return; }
    discover();
    packs.sort((a, b) => ('pack' in b ? b.pack.keys.length / b.pack.bytes : 0) - ('pack' in a ? a.pack.keys.length / a.pack.bytes : 0));
    let work: Work | undefined;
    while ((work = packs.shift() || (!byKey.size || scanned >= SCAN_LIMIT || visited >= NODE_LIMIT || (!roots.length && !walker && !tokens) ? shards.shift() : undefined))) {
      const id = taskId(work);
      queued.delete(id);
      if (cached(work) || !eligible(work.source, root)) continue;
      if (!reserve('pack' in work ? work.pack.bytes : MAX_PARTITION_BYTES)) continue;
      attempted.add(id);
      if ('pack' in work) {
        const pack = work.pack;
        run(controller => local.prefetchPack(pack, controller.signal));
      } else {
        fallback++;
        const bucket = work.bucket;
        run(controller => local.prefetchBucket(bucket, controller.signal));
      }
      schedule(10);
      return;
    }
    if (scanned < SCAN_LIMIT && visited < NODE_LIMIT && (roots.length || walker || tokens)) schedule();
  }

  function enqueueRoot(node: Node) {
    if (roots.length < ROOT_LIMIT && eligible(node, root) && !roots.some(parent => parent.node.contains(node))) roots.push({ node, dynamic: true });
  }
  const observer = new MutationObserver(records => {
    if (scanned >= SCAN_LIMIT || visited >= NODE_LIMIT || requests >= ROUTE_REQUESTS) return;
    let remaining = ROOT_LIMIT;
    for (const record of records.slice(0, ROOT_LIMIT)) {
      if (remaining <= 0) break;
      if (record.type === 'childList') {
        for (let index = 0; index < record.addedNodes.length && remaining > 0; index++, remaining--) enqueueRoot(record.addedNodes[index]);
      } else { enqueueRoot(record.target); remaining--; }
    }
    schedule();
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ['hidden', 'aria-hidden', 'inert', 'contenteditable', 'style', 'class', 'data-private', 'data-dictionary-private'] });

  const onLoad = () => { loaded = true; pauseUntil = performance.now() + 180; schedule(); };
  const onPolicy = (event: Event) => {
    if (!available()) { cancelScheduled(); for (const controller of active) controller.abort(); }
    else {
      if (event.type === 'online' || event.type === 'change') failures = 0;
      schedule();
    }
  };
  const onInteraction = () => {
    pauseUntil = performance.now() + 350;
    // A cancelled navigation can leave the current document in place. A new
    // interaction permits preparation to resume on that document.
    if (navigating) { navigating = false; schedule(350); }
  };
  const onNavigate = (event: MouseEvent) => {
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
    if (!anchor || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
      anchor.hasAttribute('download') || (anchor.target && anchor.target !== '_self')) return;
    const destination = new URL(anchor.href, location.href);
    if (destination.origin !== location.origin || (destination.pathname === location.pathname && destination.search === location.search)) return;
    pauseForNavigation();
  };
  const pauseForNavigation = () => {
    // Capture the navigation intent before the router begins fetching its data.
    // Only speculative subscriptions are released; foreground consumers retain
    // an in-flight resource through the dictionary's subscriber-aware pool.
    navigating = true;
    cancelScheduled();
    for (const controller of active) controller.abort();
  };
  const onPopState = () => {
    if (location.pathname.replace(/\/+$/, '') !== pathname.replace(/\/+$/, '')) pauseForNavigation();
  };
  window.addEventListener('load', onLoad, { once: true });
  window.addEventListener('online', onPolicy);
  window.addEventListener('offline', onPolicy);
  document.addEventListener('visibilitychange', onPolicy);
  connection?.addEventListener('change', onPolicy);
  document.addEventListener('pointerdown', onInteraction, true);
  document.addEventListener('keydown', onInteraction, true);
  document.addEventListener('click', onNavigate, true);
  window.addEventListener('popstate', onPopState);
  schedule();
  return () => {
    stopped = true;
    cancelScheduled();
    for (const controller of active) controller.abort();
    observer.disconnect();
    window.removeEventListener('load', onLoad);
    window.removeEventListener('online', onPolicy);
    window.removeEventListener('offline', onPolicy);
    document.removeEventListener('visibilitychange', onPolicy);
    connection?.removeEventListener('change', onPolicy);
    document.removeEventListener('pointerdown', onInteraction, true);
    document.removeEventListener('keydown', onInteraction, true);
    document.removeEventListener('click', onNavigate, true);
    window.removeEventListener('popstate', onPopState);
  };
}
