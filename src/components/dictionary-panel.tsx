import { component$, noSerialize, useContext, useSignal, useVisibleTask$, type NoSerialize, type Signal } from '@builder.io/qwik';
import { createDictionaryController, getSessionLocal, type DictionaryController, type PanelState } from '../dictionary/controller';
import { watchSelection } from '../dictionary/selection';
import { EXTERNAL_LICENSE } from '../dictionary/model';
import { lexicalQuery } from '../dictionary/normalize';
import { DictionaryOpenContext } from '../dictionary/open-request';
import type { Match, Sense } from '../dictionary/model';

const parts: Record<string, string> = { n: 'Noun', v: 'Verb', a: 'Adjective', s: 'Adjective', r: 'Adverb' };
const relation: Record<Match['kind'], string> = { exact: '', alias: 'Alias', explicit: 'Inflected form', regular: 'Possible base word', external: '' };

function partOfSpeech(pos: string) { return Object.hasOwn(parts, pos) ? parts[pos] : pos; }

function senseView(sense: Sense, index: number) {
  return <section class="dict-def" key={sense.id} style={{ paddingInlineStart: `${Math.min(sense.depth || 0, 4) * 8}px` }}>
    <span class="dict-pos">{index + 1}. {partOfSpeech(sense.partOfSpeech)}</span>
    {sense.tags?.length ? <p class="dict-ex">{sense.tags.join(', ')}</p> : null}
    {sense.definitions.map((definition, index) => <p class="dict-deftext" key={index}>{definition}</p>)}
    {sense.examples.map((example, index) => (
      <p class="dict-ex" key={index}>“{typeof example === 'string' ? example : example.text}”{typeof example === 'object' && <span class="dict-example-source"> — {example.source}</span>}</p>
    ))}
    {sense.synonyms.length > 0 && <p class="dict-section"><span class="dict-label">Synonyms</span>{sense.synonyms.join(', ')}</p>}
    {sense.antonyms.length > 0 && <p class="dict-section"><span class="dict-label">Antonyms</span>{sense.antonyms.map(item => item.headword).join(', ')}</p>}
  </section>;
}

function entryView(match: Match) {
  const entry = match.entry;
  return (
    <details class="dict-entry" key={entry.id} open>
      <summary class="dict-entry-title">
        <span class="dict-entry-word">{entry.headword}</span> <span class="dict-pos">{partOfSpeech(entry.partOfSpeech)}</span>
        <span class="dict-source">{entry.origin === 'custom' ? 'Site vocabulary' : entry.origin === 'wordnet' ? 'WordNet' : entry.origin === 'grammar' ? 'Wiktionary · local vocabulary' : 'Wiktionary'}{relation[match.kind] ? ` · ${relation[match.kind]}` : ''}</span>
      </summary>
      {entry.pronunciations.map((pronunciation, index) => (
        <p class="dict-section dict-pronunciation" key={index}><span class="dict-label">{pronunciation.type || 'Pronunciation'}</span>{pronunciation.value}{pronunciation.variety || pronunciation.tags?.length ? ` (${[pronunciation.variety, ...(pronunciation.tags || [])].filter(Boolean).join(', ')})` : ''}</p>
      ))}
      {entry.etymology?.map((description, index) => <p class="dict-section" key={index}><span class="dict-label">Etymology</span>{description}</p>)}
      {entry.senses.map(senseView)}
      {entry.synonyms?.length ? <p class="dict-section"><span class="dict-label">Entry synonyms</span>{entry.synonyms.join(', ')}</p> : null}
      {entry.antonyms?.length ? <p class="dict-section"><span class="dict-label">Entry antonyms</span>{entry.antonyms.join(', ')}</p> : null}
      {entry.origin === 'grammar' && entry.sourceUrl && <p class="dict-attribution">
        Adapted from the <a href={entry.sourceUrl} target="_blank" rel="noopener noreferrer">Wiktionary entry</a> · <a href={EXTERNAL_LICENSE} target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a>
      </p>}
    </details>
  );
}

export const DictionaryPanel = component$((props: { pageRoot: Signal<HTMLElement | undefined>; path: string }) => {
  const panel = useSignal<HTMLElement>();
  const { request: openRequest, handled: handledOpen } = useContext(DictionaryOpenContext);
  const displayed = useSignal<PanelState>();
  const isOpen = useSignal(false);
  const selecting = useSignal(false);
  const controller = useSignal<NoSerialize<DictionaryController>>();
  const searchHelp = useSignal<'hover' | 'focus' | 'pinned'>();
  const helpButton = useSignal<HTMLButtonElement>();
  const helpTooltip = useSignal<HTMLDivElement>();

  useVisibleTask$(({ track, cleanup }) => {
    const path = track(() => props.path);
    const root = track(() => props.pageRoot.value);
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const instance = createDictionaryController(value => {
      isOpen.value = value.status !== 'closed';
      if (value.status === 'closed') {
        searchHelp.value = undefined;
        if (!selecting.value && reducedMotion.matches) displayed.value = undefined;
        return;
      }
      displayed.value = value;
      if (value.status === 'local-loading' && panel.value) panel.value.scrollTop = 0;
    });
    controller.value = noSerialize(instance);
    displayed.value = undefined;
    isOpen.value = false;
    selecting.value = false;
    searchHelp.value = undefined;
    cleanup(watchSelection(
      () => props.pageRoot.value?.closest<HTMLElement>('.site-shell') ?? undefined,
      () => panel.value,
      instance,
      active => {
        // Keep the last definition visible while an outside press becomes a selection.
        if (active) {
          if (isOpen.value) selecting.value = true;
        } else {
          selecting.value = false;
          if (!isOpen.value && reducedMotion.matches) displayed.value = undefined;
        }
      },
    ));
    if (!root) return;
    let cancelled = false;
    let stop: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      timer = setTimeout(() => {
        void import('../dictionary/predictive').then(({ watchPrefetch }) => {
          if (!cancelled && root.isConnected) stop = watchPrefetch(root, getSessionLocal(), path);
        }).catch(() => { /* Lookup remains available if the optional chunk fails. */ });
      }, 150);
    };
    if (document.readyState === 'complete') start();
    else window.addEventListener('load', start, { once: true });
    cleanup(() => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener('load', start);
      stop?.();
    });
  }, { strategy: 'document-ready' });

  useVisibleTask$(({ track, cleanup }) => {
    const request = track(() => openRequest.value);
    const instance = track(() => controller.value);
    const element = track(() => panel.value);
    if (request === handledOpen.value || !instance || !element) return;
    handledOpen.value = request;
    instance.open();
    const focus = () => {
      const field = element.querySelector<HTMLInputElement>('#dict-query');
      if (!field || !element.classList.contains('is-open')) return false;
      field.focus({ preventScroll: true });
      field.select();
      return document.activeElement === field;
    };
    if (focus()) return;
    const observer = new MutationObserver(() => { if (focus()) observer.disconnect(); });
    observer.observe(element, { childList: true, attributes: true, attributeFilter: ['class', 'inert'] });
    cleanup(() => observer.disconnect());
  }, { strategy: 'document-ready' });

  useVisibleTask$(({ track, cleanup }) => {
    const active = track(() => searchHelp.value);
    const trigger = track(() => helpButton.value);
    const tooltip = track(() => helpTooltip.value);
    if (!active || !trigger || !tooltip) return;

    const viewport = window.visualViewport;
    const position = () => {
      const gutter = 8;
      const gap = 6;
      const leftEdge = (viewport?.offsetLeft ?? 0) + gutter;
      const topEdge = (viewport?.offsetTop ?? 0) + gutter;
      const rightEdge = leftEdge + (viewport?.width ?? document.documentElement.clientWidth) - 2 * gutter;
      const bottomEdge = topEdge + (viewport?.height ?? window.innerHeight) - 2 * gutter;
      const anchor = trigger.getBoundingClientRect();
      const panelBounds = panel.value?.getBoundingClientRect();
      if (anchor.bottom <= Math.max(topEdge, panelBounds?.top ?? topEdge) ||
          anchor.top >= Math.min(bottomEdge, panelBounds?.bottom ?? bottomEdge)) {
        tooltip.style.visibility = 'hidden';
        return;
      }

      tooltip.style.maxWidth = `${Math.max(0, rightEdge - leftEdge)}px`;
      tooltip.style.maxHeight = `${Math.max(0, bottomEdge - topEdge)}px`;
      const { width, height } = tooltip.getBoundingClientRect();
      const above = anchor.top - height - gap;
      const below = above < topEdge;
      const top = Math.max(topEdge, Math.min(below ? anchor.bottom + gap : above, bottomEdge - height));
      const left = Math.max(leftEdge, Math.min(anchor.left + (anchor.width - width) / 2, rightEdge - width));
      tooltip.style.top = `${top}px`;
      tooltip.style.left = `${left}px`;
      tooltip.toggleAttribute('data-below', below);
      tooltip.style.visibility = 'visible';
    };

    position();
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    panel.value?.addEventListener('transitionend', position, options);
    window.addEventListener('resize', position, options);
    window.addEventListener('scroll', position, { ...options, capture: true });
    viewport?.addEventListener('resize', position, options);
    viewport?.addEventListener('scroll', position, options);
    const layout = new ResizeObserver(position);
    if (panel.value) layout.observe(panel.value);
    layout.observe(tooltip);
    cleanup(() => {
      listeners.abort();
      layout.disconnect();
      tooltip.style.visibility = 'hidden';
    });
  }, { strategy: 'document-ready' });

  const result = displayed.value;
  const open = isOpen.value;
  const visible = open || (selecting.value && Boolean(result));
  const retry = result && (result.status === 'local-error' || result.status === 'external-error' || result.status === 'rate-limit' || result.incomplete);
  return (<>
    <aside id="dictionary-panel" ref={panel} class={visible ? 'dict-panel is-open' : 'dict-panel'} role="dialog" aria-hidden={!open} inert={!open}
      aria-label={result?.query ? `Definition of ${result.query}` : 'Dictionary'}
      onTransitionEnd$={(event, element) => {
        if (event.target === element && event.propertyName === 'opacity' && !isOpen.value && !selecting.value &&
            Number(getComputedStyle(element).opacity) === 0) displayed.value = undefined;
      }}>
      {result && <>
        <div class="dict-heading">
          <span class="dict-word">{result.query || 'Dictionary'}</span>
          <button id="dict-close" class="icon-button" type="button" aria-label="Close dictionary" onClick$={() => controller.value?.close()}>×</button>
        </div>
        <form class="dict-search" preventdefault:submit onSubmit$={(_, form) => {
          const field = form.querySelector('input');
          if (!field) return;
          if (!lexicalQuery(field.value)) {
            field.setCustomValidity('Enter a word or short phrase.');
            field.reportValidity();
            return;
          }
          return controller.value?.submit(field.value);
        }}>
          <div class="dict-search-label">
            <label class="dict-label" for="dict-query">Word or phrase</label>
            <button ref={helpButton} class="dict-help-button" type="button" aria-label="Dictionary search information"
              aria-controls="dict-search-privacy" aria-describedby="dict-search-privacy" aria-expanded={Boolean(searchHelp.value)}
              onPointerEnter$={(event) => {
                if (event.pointerType === 'mouse' && !searchHelp.value) searchHelp.value = 'hover';
              }}
              onPointerLeave$={(event) => {
                if (searchHelp.value === 'hover' && !helpTooltip.value?.contains(event.relatedTarget as Node | null)) {
                  searchHelp.value = undefined;
                }
              }}
              onFocus$={(_, button) => {
                if (button.matches(':focus-visible')) searchHelp.value = 'focus';
              }}
              onBlur$={() => { searchHelp.value = undefined; }}
              onClick$={(_, button) => {
                button.focus({ preventScroll: true });
                searchHelp.value = searchHelp.value === 'pinned' ? undefined : 'pinned';
              }}>
              <span aria-hidden="true">i</span>
            </button>
          </div>
          <div class="dict-search-controls" onFocusin$={() => { searchHelp.value = undefined; }}>
            <input id="dict-query" type="search" value={result.query} maxLength={200} required
              autoComplete="off" spellcheck={false} aria-describedby="dict-search-privacy" onInput$={(_, field) => field.setCustomValidity('')} />
            <button class="button" type="submit">Look up</button>
          </div>
        </form>
        {result.status === 'local-loading' && <p class="dict-loading" role="status">Looking up…</p>}
        {result.status === 'consent' && <div class="dict-section" role="status">
          <p class="dict-empty">No local definition found.</p>
          <p>Search FreeDictionaryAPI.com for “{result.externalQuery}”? This sends only that selection to the third-party dictionary service, with a lowercase retry if needed.</p>
          <button type="button" class="button dict-action" onClick$={() => controller.value?.consent()}>Allow external lookup</button>
        </div>}
        {result.status === 'external-loading' && <p class="dict-loading" role="status">Looking up “{result.externalQuery}” on FreeDictionaryAPI.com…</p>}
        {result.status === 'empty' && <p class="dict-empty" role="status">{result.externalQuery ? 'No definition found locally or on FreeDictionaryAPI.com.' : 'No local definition found.'}</p>}
        {result.status === 'local-error' && <p class="dict-empty" role="status">The local dictionary could not be loaded. Please try again.</p>}
        {result.status === 'external-error' && <p class="dict-empty" role="status">FreeDictionaryAPI.com is unavailable or returned an invalid response. Please try again later.</p>}
        {result.status === 'rate-limit' && <p class="dict-empty" role="status">FreeDictionaryAPI.com has reached its request limit. Try again{result.retryAt ? ` after ${new Date(result.retryAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ' later'}.</p>}
        {result.matches?.map(entryView)}
        {result.pendingBases && <p class="dict-loading" role="status">Checking other possible base words…</p>}
        {result.incomplete && <p class="dict-empty" role="status">Some local dictionary data could not be loaded.</p>}
        {retry && <button type="button" class="button dict-action" onClick$={() => controller.value?.retry()}>Try again</button>}
        {result.status === 'external' && result.sourceUrl && <p class="dict-attribution">
          <a href={result.sourceUrl} target="_blank" rel="noopener noreferrer">Wiktionary</a> via <a href="https://freedictionaryapi.com/" target="_blank" rel="noopener noreferrer">Free Dictionary API</a> · <a href={EXTERNAL_LICENSE} target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a> · Adapted for display.
        </p>}
      </>}
    </aside>
    {open && <div id="dict-search-privacy" ref={helpTooltip} class="dict-search-help" role="tooltip" hidden={!searchHelp.value}
      onPointerLeave$={(event) => {
        if (searchHelp.value === 'hover' && !helpButton.value?.contains(event.relatedTarget as Node | null)) {
          searchHelp.value = undefined;
        }
      }}>
      <span>If no local definition is available, manual searches may send the query to FreeDictionaryAPI.com.</span>
    </div>}
  </>);
});
