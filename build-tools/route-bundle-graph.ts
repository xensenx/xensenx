import type { BundleGraphAdder, QwikVitePlugin } from '@builder.io/qwik/optimizer';
import type { Plugin } from 'vite';
import type { GetManualChunk } from 'rollup';

const pageBundle = /^src\/routes\/(.*?)index\.tsx(?:_[^/]+\.js)?$/;
const sharedComponents = new Set([
  'components/site-header.tsx',
  'components/site-shell.tsx',
  'components/dictionary-panel.tsx',
  'components/router-head.tsx',
]);

// Keep the entry and render symbol for each route together. Tasks and event
// handlers retain Qwik's normal segmentation, as do the dictionary and engine.
const criticalRenderChunk: GetManualChunk = (id, { getModuleInfo }) => {
  const source = id.replaceAll('\\', '/');
  const segment = getModuleInfo(id)?.meta.segment;
  const route = /\/src\/routes\/(.*?)index\.tsx(?:_[^/]+\.js)?$/.exec(source);
  if (route && (source.endsWith('index.tsx') || segment?.ctxName === 'component$')) {
    return `site-page/${route[1] || '(index)'}`;
  }
  if (/\/src\/(?:components\/site-image\.tsx|content\/delivery-images\.generated\.ts)$/.test(source)) {
    return 'site-images';
  }
  if (segment?.ctxName === 'component$' && (
    /\/src\/components\/(?:site-header|router-head)\.tsx_/.test(source) ||
    /\/qwik-city\/lib\/index\.qwik\.mjs_RouterOutlet_component_/.test(source)
  )) return 'site-route-chrome';
};

// Only route entry and render modules are on the critical path. The optimizer
// still schedules event handlers, animations and dictionary work separately.
const routeBundles: BundleGraphAdder = (manifest) => {
  const graph: ReturnType<BundleGraphAdder> = {};
  const shared = Object.entries(manifest.symbols)
    .filter(([, symbol]) => symbol.ctxName === 'component$' &&
      (sharedComponents.has(symbol.origin.replaceAll('\\', '/')) ||
       symbol.displayName === 'index.qwik.mjs_RouterOutlet_component'))
    .map(([symbol]) => manifest.mapping[symbol]);
  for (const [filename, bundle] of Object.entries(manifest.bundles)) {
    const match = bundle.origins?.map(origin => pageBundle.exec(origin.replaceAll('\\', '/'))).find(Boolean);
    if (!match) continue;
    if (!bundle.origins?.some(origin => /^src\/routes\/.*index\.tsx$/.test(origin.replaceAll('\\', '/'))) &&
        !bundle.symbols?.some(symbol => manifest.symbols[symbol]?.ctxName === 'component$')) continue;
    const route = match[1] || '/';
    const entry = graph[`site-route:${route}`] ??= { imports: [...new Set(shared)] };
    entry.imports!.push(filename);
  }
  // The explorer is an explicit opt-in. Qwik normally includes dynamic
  // imports in its speculative preload graph, even though import() itself
  // executes only on activation. Remove the edges to the isolated runtime
  // from non-explorer bundles, preserving the real Rollup import graph.
  const activationOnly = new Set(Object.entries(manifest.bundles)
    .filter(([, bundle]) => bundle.origins?.some(origin =>
      origin.replaceAll('\\', '/').startsWith('src/solar-explorer/')))
    .map(([filename]) => filename));
  for (const [filename, bundle] of Object.entries(manifest.bundles)) {
    if (activationOnly.has(filename)) {
      if (bundle.origins?.some(origin => {
        const normalized = origin.replaceAll('\\', '/');
        return normalized.startsWith('src/') && !normalized.startsWith('src/solar-explorer/');
      })) throw new Error(`Solar explorer shares a site bundle: ${filename}`);
      continue;
    }
    if (bundle.imports?.some(dependency => activationOnly.has(dependency))) {
      throw new Error(`Site bundle statically imports the solar explorer: ${filename}`);
    }
    if (bundle.dynamicImports?.some(dependency => activationOnly.has(dependency))) {
      graph[filename] = {
        ...bundle,
        dynamicImports: bundle.dynamicImports.filter(dependency => !activationOnly.has(dependency)),
      };
    }
  }
  return graph;
};

export function siteRouteBundleGraph(): Plugin {
  return {
    name: 'xensenx-route-bundle-graph',
    apply: 'build',
    config(config) {
      if (config.build?.ssr) return;
      return { build: { rollupOptions: { output: {
        manualChunks: criticalRenderChunk,
      } } } };
    },
    configResolved(config) {
      const optimizer = config.plugins.find(plugin => plugin.name === 'vite-plugin-qwik') as QwikVitePlugin | undefined;
      if (!config.build.ssr && !optimizer?.api?.registerBundleGraphAdder) throw new Error('Qwik bundle graph API is unavailable');
      if (!config.build.ssr) optimizer?.api.registerBundleGraphAdder(routeBundles);
    },
  };
}
