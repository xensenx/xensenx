import { component$, useContextProvider, useSignal } from '@builder.io/qwik';
import { QwikCityProvider, RouterOutlet } from '@builder.io/qwik-city';
import { RouterHead } from './components/router-head';
import { SiteHeader } from './components/site-header';
import { SiteNavigation } from './components/site-navigation';
import { siteIcons } from './content/delivery-images.generated';
import { DictionaryOpenContext } from './dictionary/open-request';
import './css/style.css';

const SiteLayout = component$(() => {
  const request = useSignal(0);
  const handled = useSignal(0);
  useContextProvider(DictionaryOpenContext, { request, handled });

  return (
    <div class="site-shell">
      <SiteHeader />
      <RouterOutlet />
    </div>
  );
});

export default component$(() => (
  <QwikCityProvider viewTransition={false}>
    <head>
      <meta charSet="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
      <meta name="color-scheme" content="dark" />
      <link rel="icon" type="image/svg+xml" href="/assets/site_icons/Site_icon.svg" />
      <link rel="icon" type="image/x-icon" href={siteIcons.favicon} sizes="16x16 32x32 48x48" />
      <link rel="apple-touch-icon" href={siteIcons.touch} sizes="180x180" />
      <link rel="preload" href="/assets/fonts/Berylium%20Rg.otf" as="font" type="font/otf" crossOrigin="anonymous" />
      <link rel="preload" href="/assets/fonts/LiberationSerif-Regular.ttf" as="font" type="font/ttf" crossOrigin="anonymous" />
      <RouterHead />
    </head>
    <body lang="en">
      <SiteNavigation />
      <SiteLayout />
    </body>
  </QwikCityProvider>
));
