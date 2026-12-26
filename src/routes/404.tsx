import { component$ } from '@builder.io/qwik';
import { PageView } from '../components/site-shell';

export default component$(() => <PageView path="/404" missing />);

export const head = {
  title: 'Page not found — xensenx',
  meta: [{ name: 'robots', content: 'noindex' }],
};
