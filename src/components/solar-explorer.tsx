import { component$, useSignal, useStyles$, useVisibleTask$, type Signal } from '@builder.io/qwik';
import styles from './solar-explorer.css?inline';

const SolarExplorerDialog = component$(({ open }: { open: Signal<boolean> }) => {
  const dialog = useSignal<HTMLDialogElement>();
  useStyles$(styles);

  // This component exists only after an explicit open action. All browser
  // resources are local to this task, outside resumable/serializable state.
  useVisibleTask$(({ cleanup }) => {
    const element = dialog.value;
    if (!element || !element.isConnected || !open.value) return;
    const abort = new AbortController();
    let destroy: (() => void) | undefined;
    const onClose = () => {
      abort.abort();
      open.value = false;
    };
    const onCancel = () => abort.abort();
    element.addEventListener('close', onClose);
    element.addEventListener('cancel', onCancel);
    cleanup(() => {
      element.removeEventListener('close', onClose);
      element.removeEventListener('cancel', onCancel);
      abort.abort();
      destroy?.();
      if (element.open) element.close();
    });
    element.showModal();
    // Qwik's prefetch graph explicitly excludes this activation-only module.
    void import('../solar-explorer/runtime').then(({ mountSolarExplorer }) => {
      if (abort.signal.aborted || !element.isConnected || !element.open) return;
      destroy = mountSolarExplorer(element, abort.signal);
    }).catch(error => {
      if (abort.signal.aborted || !element.isConnected || !element.open) return;
      const status = element.querySelector<HTMLElement>('[data-solar-status]');
      if (status) {
        status.hidden = false;
        status.textContent = 'The solar system could not load. Close and reopen the explorer to retry.';
      }
      console.error('Solar explorer initialization failed', error);
    });
  }, { strategy: 'document-ready' });

  return (
    <dialog ref={dialog} class="solar-explorer-dialog" aria-label="Solar system explorer" data-dictionary-private>
      <canvas id="solar-canvas" tabIndex={0} aria-label="Interactive solar system. Drag to orbit, scroll to zoom, or use arrow keys to move. Use the celestial body buttons to focus."></canvas>
      <div class="solar-explorer-header">
        <button type="button" class="solar-action" data-solar-system hidden aria-label="Return to full solar system view">← System</button>
        <span class="solar-explorer-title" data-solar-title aria-live="polite"></span>
      </div>
      <button type="button" class="solar-action solar-explorer-close" data-solar-close autofocus onClick$={(_, button) => {
        button.closest('dialog')?.close();
        open.value = false;
      }}>← Work</button>
      <p class="solar-explorer-status" data-solar-status role="status">Loading solar system…</p>
      <nav class="solar-body-nav" data-solar-bodies aria-label="Celestial bodies"></nav>
      {import.meta.env.DEV && <div data-solar-dev />}
    </dialog>
  );
});

export const SolarExplorerEntry = component$(() => {
  const open = useSignal(false);
  return (
    <>
      <button class="button solar-explorer-entry" type="button" data-solar-open aria-haspopup="dialog" onClick$={() => { open.value = true; }}>
        Explore solar system <span aria-hidden="true">↗</span>
      </button>
      {open.value && <SolarExplorerDialog open={open} />}
    </>
  );
});
