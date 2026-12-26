import { createSolarSystem, DEFAULT_SOLAR_CONFIG } from './engine/solar/index.js';
import type { SolarSystemController, SolarSystemStateSnapshot, SolarTuningOverrides } from './engine/solar/types.js';
import type { WorldData } from './engine/globe/types.js';

// The standalone engine accepts a world loader. Literal imports make the five
// datasets explicit, individually chunkable dependencies of this explorer.
const worldLoaders: Record<string, () => Promise<{ WORLD_DATA: WorldData }>> = {
  goblect: () => import('./engine/globe/candidates-v2/maris-fracture.js'),
  'secure-smart-sync': () => import('./engine/globe/candidates-v2/draken-spine.js'),
  senkosh: () => import('./engine/globe/candidates-v2/nordvik-shard.js'),
  vectorquo: () => import('./engine/globe/candidates-v2/sirene-scatter.js'),
  webxreader: () => import('./engine/globe/candidates-v2/caldera-strait.js'),
};

type Inspector = { sync(snapshot: SolarSystemStateSnapshot): void; destroy(): void };

export function mountSolarExplorer(dialog: HTMLDialogElement, signal: AbortSignal): () => void {
  const canvas = dialog.querySelector<HTMLCanvasElement>('#solar-canvas')!;
  const nav = dialog.querySelector<HTMLElement>('[data-solar-bodies]')!;
  const title = dialog.querySelector<HTMLElement>('[data-solar-title]')!;
  const system = dialog.querySelector<HTMLButtonElement>('[data-solar-system]')!;
  const status = dialog.querySelector<HTMLElement>('[data-solar-status]')!;
  const listeners = new AbortController();
  const config = DEFAULT_SOLAR_CONFIG;
  const initialOverrides: SolarTuningOverrides = {};
  // Preserve the development timestamp and axis controls without exposing
  // inspector controls or a global controller in the production application.
  if (import.meta.env.DEV) {
    const params = new URLSearchParams(window.location.search);
    const timestamp = params.get('t');
    if (timestamp !== null) {
      const parsed = Date.parse(timestamp);
      if (Number.isFinite(parsed)) initialOverrides.simulatedUtcMs = parsed;
    }
    if (params.get('axis') === '1') initialOverrides.showAxisIndicator = true;
  }

  let controller: SolarSystemController | undefined;
  let inspector: Inspector | undefined;
  let disposed = false;
  let failed = false;
  const buttons = config.bodies.map(body => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'solar-body-button';
    button.dataset.bodyId = body.id;
    button.dataset.kind = body.kind;
    button.textContent = body.name;
    button.addEventListener('click', () => controller?.focusBody(body.id), { signal: listeners.signal });
    nav.appendChild(button);
    return button;
  });

  function sync(snapshot: SolarSystemStateSnapshot) {
    if (disposed || signal.aborted) return;
    const selected = config.bodies.find(body => body.id === snapshot.selectedBodyId);
    title.textContent = selected?.name ?? '';
    const nearOverview = snapshot.camera.distanceFromOrigin >= 95 && snapshot.camera.distanceFromOrigin <= 210;
    system.hidden = !selected && nearOverview;
    for (const button of buttons) button.setAttribute('aria-current', String(button.dataset.bodyId === snapshot.selectedBodyId));
    if (controller && !failed) {
      status.hidden = snapshot.loadingCount === 0;
      if (!status.hidden) status.textContent = 'Loading planetary geography…';
      dialog.dataset.solarReady = String(snapshot.loadingCount === 0);
    }
    inspector?.sync(snapshot);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    listeners.abort();
    signal.removeEventListener('abort', dispose);
    inspector?.destroy();
    inspector = undefined;
    controller?.destroy();
    controller = undefined;
    canvas.width = 0;
    canvas.height = 0;
    nav.replaceChildren();
    delete dialog.dataset.solarReady;
  }

  signal.addEventListener('abort', dispose, { once: true });
  if (signal.aborted) {
    dispose();
    return dispose;
  }

  try {
    controller = createSolarSystem(canvas, {
      config,
      initialOverrides,
      onStateChange: sync,
      async loadPlanetWorld(body) {
        if (signal.aborted) throw new DOMException('Explorer closed', 'AbortError');
        try {
          const loader = worldLoaders[body.id];
          if (!loader) throw new Error('Missing geography for '+body.id);
          const module = await loader();
          if (signal.aborted) throw new DOMException('Explorer closed', 'AbortError');
          return module.WORLD_DATA;
        } catch (error) {
          if (!disposed && !signal.aborted) {
            failed = true;
            status.hidden = false;
            status.textContent = 'A planetary map could not load. Close and reopen the explorer to retry.';
          }
          throw error;
        }
      },
    });
    sync(controller.getState());
    system.addEventListener('click', () => controller?.fitSystem(), { signal: listeners.signal });
    dialog.addEventListener('keydown', event => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === 'r' || event.key === 'R') controller?.fitSystem();
    }, { signal: listeners.signal });
    if (import.meta.env.DEV) {
      const host = dialog.querySelector<HTMLElement>('[data-solar-dev]')!;
      void import('./dev/inspector').then(({ mountDevInspector }) => {
        if (!disposed && !signal.aborted && controller) {
          inspector = mountDevInspector(host, controller);
          inspector.sync(controller.getState());
        }
      }).catch(error => {
        if (!disposed && !signal.aborted) console.error('Solar inspector initialization failed', error);
      });
    }
  } catch (error) {
    dispose();
    throw error;
  }
  return dispose;
}
