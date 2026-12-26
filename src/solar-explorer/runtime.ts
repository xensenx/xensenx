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
  let selectedId: string | null | undefined;
  const isActive = () => !disposed && !signal.aborted && dialog.isConnected && dialog.open;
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
    if (!isActive()) return;
    if (selectedId !== snapshot.selectedBodyId) {
      selectedId = snapshot.selectedBodyId;
      title.textContent = config.bodies.find(body => body.id === selectedId)?.name ?? '';
      for (const button of buttons) button.setAttribute('aria-current', String(button.dataset.bodyId === selectedId));
    }
    if (system.hidden !== snapshot.atOverview) system.hidden = snapshot.atOverview;
    const failedNames = snapshot.failedBodyIds.map(id => config.bodies.find(body => body.id === id)?.name ?? id);
    const message = snapshot.failedBodyIds.length > 0
      ? `Could not load geography for ${failedNames.join(', ')}. Select the affected body to retry, or reload Work.`
      : snapshot.loadingCount > 0 ? 'Loading planetary geography…' : '';
    if (status.textContent !== message) status.textContent = message;
    if (status.hidden !== !message) status.hidden = !message;
    const ready = String(!message);
    if (dialog.dataset.solarReady !== ready) dialog.dataset.solarReady = ready;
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
  if (!isActive()) {
    dispose();
    return dispose;
  }

  try {
    controller = createSolarSystem(canvas, {
      config,
      initialOverrides,
      onStateChange: sync,
      async loadPlanetWorld(body, loadSignal) {
        loadSignal.throwIfAborted();
        if (!isActive()) throw new DOMException('Explorer closed', 'AbortError');
        const loader = worldLoaders[body.id];
        if (!loader) throw new Error(`Missing geography for ${body.id}`);
        const module = await loader();
        loadSignal.throwIfAborted();
        if (!isActive()) throw new DOMException('Explorer closed', 'AbortError');
        return module.WORLD_DATA;
      },
    });
    system.addEventListener('click', () => controller?.fitSystem(), { signal: listeners.signal });
    dialog.addEventListener('keydown', event => {
      if (event.repeat || event.ctrlKey || event.altKey || event.metaKey ||
          (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.matches('input, select, textarea')))) return;
      if (event.key === 'r' || event.key === 'R') controller?.fitSystem();
    }, { signal: listeners.signal });
    if (import.meta.env.DEV) {
      const host = dialog.querySelector<HTMLElement>('[data-solar-dev]')!;
      void import('./dev/inspector').then(({ mountDevInspector }) => {
        if (isActive() && controller) {
          inspector = mountDevInspector(host, controller);
          inspector.sync(controller.getState());
        }
      }).catch(error => {
        if (isActive()) console.error('Solar inspector initialization failed', error);
      });
    }
  } catch (error) {
    dispose();
    throw error;
  }
  return dispose;
}
