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
        <button type="button" class="solar-action" data-solar-close autofocus onClick$={(_, button) => {
          button.closest('dialog')?.close();
          open.value = false;
        }}>← Work</button>
        <button type="button" class="solar-action solar-action-icon" data-solar-system hidden aria-label="Return to full solar system view" title="Re-center solar system">
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
            <circle cx="12" cy="12" r="6.5" />
            <path d="M12 2v4 M12 18v4 M2 12h4 M18 12h4" />
            <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
          </svg>
        </button>
        <span class="solar-explorer-title" data-solar-title aria-live="polite"></span>
      </div>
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
      <button class="button solar-explorer-entry" type="button" data-solar-open aria-haspopup="dialog" aria-label="Explore solar system" title="Explore solar system" onClick$={() => { open.value = true; }}>
        <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3">
          <circle cx="12" cy="12" r="9.5" />
          <circle cx="12" cy="12" r="5.5" />
          <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
          <circle cx="12" cy="6.5" r="1.5" fill="currentColor" stroke="none" />
          <circle cx="18.7" cy="18.7" r="1.8" fill="currentColor" stroke="none" />
        </svg>
      </button>
      {open.value && <SolarExplorerDialog open={open} />}
    </>
  );
});
