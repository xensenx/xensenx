declare const __SITE_BUILD__: string;

const MAX_ENTRIES = 32;
const MAX_PENDING = 4;
const MAX_BYTES = 64 * 1024;
const MAX_INLINE_BYTES = 16 * 1024;
const VERSION_INTERVAL = 5 * 60_000;
const RETRY_INTERVAL = 30_000;

const ready = new Map<string, string>();
const pending = new Map<string, { controller: AbortController; promise: Promise<string> }>();
let retainedBytes = 0;
let checkAfter = Date.now() + VERSION_INTERVAL;
let checking: Promise<void> | undefined;
let deploymentChanged = false;
type RouteModules = { shared: string[]; routes: Record<string, string[]> };
let catalog: { complete: boolean; routes: Record<string, string>; modules?: RouteModules } | null | undefined;

export class DocumentNavigationRequired extends Error {}

async function checkDeployment() {
  if (deploymentChanged) throw new DocumentNavigationRequired();
  if (checking) return checking;
  if (Date.now() < checkAfter || !navigator.onLine) return;
  checking = (async () => {
    try {
      const response = await fetch('/site-version.json', {
        cache: 'no-cache', redirect: 'error', signal: AbortSignal.timeout(3500),
      });
      if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
        const { build } = await response.json();
        if (typeof build === 'string' && build !== __SITE_BUILD__) {
          deploymentChanged = true;
          ready.clear();
          retainedBytes = 0;
          for (const { controller } of pending.values()) controller.abort();
          throw new DocumentNavigationRequired();
        }
        if (build === __SITE_BUILD__) {
          checkAfter = Date.now() + VERSION_INTERVAL;
          return;
        }
      }
    } catch (error) {
      if (error instanceof DocumentNavigationRequired) throw error;
    }
    // An unavailable marker cannot make matching, build-scoped data incompatible.
    checkAfter = Date.now() + RETRY_INTERVAL;
  })().finally(() => { checking = undefined; });
  return checking;
}

export const routePath = (pathname: string) => pathname.endsWith('/') ? pathname : `${pathname}/`;

function documentCatalog() {
  if (catalog !== undefined) return catalog;
  const script = document.getElementById('xsn-static-route-data');
  const text = script?.textContent;
  if (!text || text.length > MAX_INLINE_BYTES) return catalog = null;
  let parsed;
  try { parsed = JSON.parse(text); } catch { return catalog = null; }
  if (typeof parsed?.build !== 'string') return catalog = null;
  if (parsed.build !== __SITE_BUILD__) {
    deploymentChanged = true;
    throw new DocumentNavigationRequired();
  }
  if (typeof parsed.complete !== 'boolean' || !parsed.routes || Array.isArray(parsed.routes) ||
      typeof parsed.routes !== 'object' || Object.values(parsed.routes).some(value => typeof value !== 'string')) return catalog = null;
  return catalog = { complete: parsed.complete, routes: parsed.routes, modules: parsed.modules };
}

export function routeModuleFiles(path: string): string[] | undefined {
  let modules;
  try { modules = documentCatalog()?.modules; }
  catch (error) {
    // The router's data transport will handle a mismatched document release.
    if (error instanceof DocumentNavigationRequired) return;
    throw error;
  }
  if (!Array.isArray(modules?.shared) || !modules.routes || !Object.hasOwn(modules.routes, path)) return;
  const files = modules.routes[path];
  if (!Array.isArray(files)) return;
  const plan = [...modules.shared, ...files];
  if (plan.every(file => typeof file === 'string' && /^q-[\w-]+\.js$/.test(file))) return plan;
}

export async function readStaticRouteData(url: URL, speculative = false): Promise<string> {
  if (url.origin !== location.origin || deploymentChanged) throw new DocumentNavigationRequired();
  if (!speculative) await checkDeployment();
  const path = routePath(url.pathname);
  const embedded = documentCatalog();
  if (embedded && Object.hasOwn(embedded.routes, path)) return embedded.routes[path];
  if (embedded?.complete) throw new DocumentNavigationRequired();
  const cached = ready.get(path);
  if (cached !== undefined) {
    ready.delete(path);
    ready.set(path, cached);
    return cached;
  }
  const existing = pending.get(path);
  if (existing) return existing.promise;
  if (pending.size >= MAX_PENDING) {
    if (speculative) throw new Error('Navigation requests are in progress');
    const oldest = pending.keys().next().value!;
    pending.get(oldest)!.controller.abort();
    pending.delete(oldest);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  const promise = (async () => {
    const response = await fetch(`/route-data/${__SITE_BUILD__}${path}q-data.json`, {
      cache: 'force-cache', redirect: 'error', signal: controller.signal,
      priority: speculative ? 'low' : 'high',
    });
    if (response.status === 404 || response.status === 410) throw new DocumentNavigationRequired();
    if (!response.ok) throw new Error(`Route request failed (${response.status})`);
    if (!response.headers.get('content-type')?.includes('application/json')) throw new DocumentNavigationRequired();
    const data = await response.text();
    // UTF-16 storage is bounded even if a future static route includes non-ASCII text.
    const bytes = data.length * 2;
    if (bytes <= MAX_BYTES && !deploymentChanged) {
      while (ready.size >= MAX_ENTRIES || retainedBytes + bytes > MAX_BYTES) {
        const oldest = ready.keys().next().value!;
        retainedBytes -= ready.get(oldest)!.length * 2;
        ready.delete(oldest);
      }
      ready.set(path, data);
      retainedBytes += bytes;
    }
    return data;
  })().finally(() => {
    clearTimeout(timeout);
    if (pending.get(path)?.controller === controller) pending.delete(path);
  });
  pending.set(path, { controller, promise });
  return promise;
}
