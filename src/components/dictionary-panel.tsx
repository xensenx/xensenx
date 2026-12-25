import { component$, noSerialize, useContext, useSignal, useVisibleTask$, type NoSerialize, type Signal } from '@builder.io/qwik';
import { createDictionaryController, getSessionLocal, type DictionaryController, type PanelState } from '../dictionary/controller';
import { watchSelection } from '../dictionary/selection';
import { DICTIONARY_ASSETS } from '../dictionary/local';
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
  const state = useSignal<PanelState>({ status: 'closed', query: '' });
  const controller = useSignal<NoSerialize<DictionaryController>>();

  useVisibleTask$(({ track, cleanup }) => {
    const path = track(() => props.path);
    const root = track(() => props.pageRoot.value);
    const instance = createDictionaryController(value => {
      state.value = value;
      if (value.status === 'local-loading' && panel.value) panel.value.scrollTop = 0;
    });
    controller.value = noSerialize(instance);
    state.value = { status: 'closed', query: '' };
    cleanup(watchSelection(() => props.pageRoot.value?.closest<HTMLElement>('.site-shell') ?? undefined, () => panel.value, instance));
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
    observer.observe(element, { childList: true, attributes: true, attributeFilter: ['class'] });
    cleanup(() => observer.disconnect());
  }, { strategy: 'document-ready' });

  const result = state.value;
  const open = result.status !== 'closed';
  const retry = result.status === 'local-error' || result.status === 'external-error' || result.status === 'rate-limit' || result.incomplete;
  return (
    <aside id="dictionary-panel" ref={panel} class={open ? 'dict-panel is-open' : 'dict-panel'} role="dialog" aria-hidden={!open} aria-label={result.query ? `Definition of ${result.query}` : 'Dictionary'}>
      {open && <>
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
          <label class="dict-label" for="dict-query">Word or phrase</label>
          <div class="dict-search-controls">
            <input id="dict-query" type="search" value={result.query} maxLength={200} required
              autoComplete="off" spellcheck={false} aria-describedby="dict-search-privacy" onInput$={(_, field) => field.setCustomValidity('')} />
            <button class="button" type="submit">Look up</button>
          </div>
          <p id="dict-search-privacy">If no local definition is available, manual searches may send the query to FreeDictionaryAPI.com.</p>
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
        {result.matches?.some(match => match.entry.origin === 'wordnet') && <p class="dict-attribution">
          Open English WordNet 2026+ · Princeton WordNet · <a href={`${DICTIONARY_ASSETS}/ATTRIBUTION.md`} target="_blank" rel="noopener noreferrer">Attribution and licenses</a> · <a href={`${DICTIONARY_ASSETS}/WNDB_License.txt`} target="_blank" rel="noopener noreferrer">WordNet license</a> · <a href={`${DICTIONARY_ASSETS}/CC-BY-4.0.txt`} target="_blank" rel="noopener noreferrer">CC BY 4.0</a>
        </p>}
        {result.status === 'external' && result.sourceUrl && <p class="dict-attribution">
          <a href={result.sourceUrl} target="_blank" rel="noopener noreferrer">Wiktionary</a> via <a href="https://freedictionaryapi.com/" target="_blank" rel="noopener noreferrer">FreeDictionaryAPI.com</a> · <a href={EXTERNAL_LICENSE} target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a> · Adapted for display.
        </p>}
      </>}
    </aside>
  );
});
