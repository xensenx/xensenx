import type { DocumentHeadValue } from '@builder.io/qwik-city';

export function sitePageHead(path: string, title: string, description: string): DocumentHeadValue {
  const canonical = `https://xensenx.dev${path}`;
  return {
    title,
    meta: [
      { name: 'description', content: description },
      { name: 'theme-color', content: '#0D1117' },
      { property: 'og:title', content: title },
      { property: 'og:description', content: description },
      { property: 'og:url', content: canonical },
      { property: 'og:site_name', content: 'xensenx' },
    ],
    links: [{ rel: 'canonical', href: canonical }],
  };
}
