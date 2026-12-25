import type { BundleGraphAdder, QwikVitePlugin } from '@builder.io/qwik/optimizer';
import type { Plugin } from 'vite';

const pageBundle = /^src\/routes\/(.*?)index\.tsx(?:_[^/]+\.js)?$/;
const sharedComponents = new Set([
  'components/site-header.tsx',
  'components/site-shell.tsx',
  'components/dictionary-panel.tsx',
]);

// Only route entry and render modules are on the critical path. The optimizer
// still schedules event handlers, animations and dictionary work separately.
const routeBundles: BundleGraphAdder = (manifest) => {
  const graph: ReturnType<BundleGraphAdder> = {};
  const shared = Object.entries(manifest.symbols)
    .filter(([, symbol]) => symbol.ctxName === 'component$' &&
      sharedComponents.has(symbol.origin.replaceAll('\\', '/')))
    .map(([symbol]) => manifest.mapping[symbol]);
  for (const [filename, bundle] of Object.entries(manifest.bundles)) {
    const match = bundle.origins?.map(origin => pageBundle.exec(origin.replaceAll('\\', '/'))).find(Boolean);
    if (!match) continue;
    const route = match[1] || '/';
    const entry = graph[`site-route:${route}`] ??= { imports: [...new Set(shared)] };
    entry.imports!.push(filename);
  }
  return graph;
};

export function siteRouteBundleGraph(): Plugin {
  return {
    name: 'xensenx-route-bundle-graph',
    apply: 'build',
    configResolved(config) {
      const optimizer = config.plugins.find(plugin => plugin.name === 'vite-plugin-qwik') as QwikVitePlugin | undefined;
      if (!config.build.ssr && !optimizer?.api?.registerBundleGraphAdder) throw new Error('Qwik bundle graph API is unavailable');
      if (!config.build.ssr) optimizer?.api.registerBundleGraphAdder(routeBundles);
    },
  };
}
