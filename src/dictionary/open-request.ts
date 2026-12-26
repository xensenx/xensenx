import { createContextId, type Signal } from '@builder.io/qwik';

export const DictionaryOpenContext = createContextId<{
  request: Signal<number>;
  handled: Signal<number>;
}>('xsn.dictionary.open');
