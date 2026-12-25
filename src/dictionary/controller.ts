import { LocalDictionary } from './local';
import type { ExternalDictionary } from './external';
import { externalQuery, lexicalQuery } from './normalize';
import type { Match } from './model';

export type SelectionQuery = { text: string; editable: boolean; externalAllowed: boolean };
export type PanelState = {
  status: 'closed' | 'ready' | 'local-loading' | 'local' | 'consent' | 'external-loading' | 'external' | 'empty' | 'local-error' | 'external-error' | 'rate-limit';
  query: string;
  matches?: Match[];
  pendingBases?: boolean;
  incomplete?: boolean;
  externalQuery?: string;
  sourceUrl?: string;
  retryAt?: number;
};

let sessionLocal: LocalDictionary | undefined;
let sessionExternal: Promise<ExternalDictionary> | undefined;

const lazyExternal: Pick<ExternalDictionary, 'lookup'> = {
  async lookup(query, signal) {
    sessionExternal ??= import('./external').then(({ ExternalDictionary }) => new ExternalDictionary()).catch(error => {
      sessionExternal = undefined;
      throw error;
    });
    const external = await sessionExternal;
    signal.throwIfAborted();
    return external.lookup(query, signal);
  },
};

export function getSessionLocal(): LocalDictionary {
  return sessionLocal ??= new LocalDictionary();
}

// Called by the browser-only Qwik task. Route changes reuse the bounded caches,
// but each controller owns its own consent, selection and cancellation state.
export function createDictionaryController(update: (state: PanelState) => void): DictionaryController {
  return new DictionaryController(update, getSessionLocal(), lazyExternal);
}

export class DictionaryController {
  private generation = 0;
  private abort?: AbortController;
  private selection?: SelectionQuery;
  private state: PanelState = { status: 'closed', query: '' };

  constructor(private update: (state: PanelState) => void,
    private local = new LocalDictionary(), private external = lazyExternal) {}

  get isClosed() { return this.state.status === 'closed'; }

  private publish(state: PanelState) {
    this.state = state;
    this.update(state);
  }

  private next() {
    this.abort?.abort();
    this.abort = undefined;
    return ++this.generation;
  }

  close() {
    this.next();
    this.selection = undefined;
    this.publish({ status: 'closed', query: '' });
  }

  open() {
    if (this.state.status === 'closed') this.publish({ status: 'ready', query: '' });
  }

  async submit(text: string) {
    const query = lexicalQuery(text);
    if (!query) return;
    // A lookup derived from an editable selection keeps that selection's restrictions
    // for the lifetime of the panel, even if the search field is edited.
    const fromEditor = this.selection?.editable ? this.selection : undefined;
    await this.select({ text: query, editable: !!fromEditor, externalAllowed: fromEditor?.externalAllowed ?? true });
  }

  async select(selection: SelectionQuery) {
    const generation = this.next();
    this.selection = selection;
    const query = selection.text;
    this.abort = new AbortController();
    this.publish({ status: 'local-loading', query });
    try {
      const result = await this.local.lookup(query, this.abort.signal, matches => {
        if (generation === this.generation) this.publish({ status: 'local', query, matches, pendingBases: true });
      });
      if (generation !== this.generation) return;
      if (result.matches.length) {
        this.publish({ status: 'local', query, matches: result.matches, incomplete: result.incomplete });
        return;
      }
      if (result.incomplete) { this.publish({ status: 'local-error', query }); return; }
      const external = selection.externalAllowed ? externalQuery(query) : undefined;
      if (!external) { this.publish({ status: 'empty', query }); return; }
      if (selection.editable) { this.publish({ status: 'consent', query, externalQuery: external }); return; }
      await this.searchExternal(generation, query, external);
    } catch {
      if (generation === this.generation) this.publish({ status: 'local-error', query });
    }
  }

  async consent() {
    if (this.state.status !== 'consent' || !this.selection?.editable || !this.selection.externalAllowed || !this.state.externalQuery) return;
    await this.searchExternal(this.generation, this.state.query, this.state.externalQuery);
  }

  async retry() {
    if (!this.selection) return;
    // Revalidate locally. Editable queries always require fresh consent after a failure.
    await this.select(this.selection);
  }

  private async searchExternal(generation: number, query: string, selected: string) {
    if (generation !== this.generation) return;
    this.abort = new AbortController();
    this.publish({ status: 'external-loading', query, externalQuery: selected });
    const finish = this.local.beginInteraction();
    try {
      const result = await this.external.lookup(selected, this.abort.signal);
      if (generation !== this.generation) return;
      if (result.kind === 'found') this.publish({ status: 'external', query, matches: result.matches, sourceUrl: result.sourceUrl });
      else if (result.kind === 'rate-limit') this.publish({ status: 'rate-limit', query, retryAt: result.retryAt });
      else this.publish({ status: 'empty', query, externalQuery: selected });
    } catch {
      if (generation === this.generation) this.publish({ status: 'external-error', query });
    } finally { finish(); }
  }
}
