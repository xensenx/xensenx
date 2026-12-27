import { component$, useContext, useSignal, useVisibleTask$ } from '@builder.io/qwik';
import { useLocation } from '@builder.io/qwik-city';
import { DictionaryOpenContext } from '../dictionary/open-request';

const links = [
  { label: 'mind', href: '/' },
  { label: 'posts', href: '/posts/' },
  { label: 'work', href: '/work/' },
  { label: 'contact', href: '/contact/' },
];

export const SiteHeader = component$(() => {
  const location = useLocation();
  const { request } = useContext(DictionaryOpenContext);
  const navigation = useSignal<HTMLElement>();
  const section = location.url.pathname.split('/')[1];
  const active = section ? `/${section}/` : '/';
  // Resumed DOM already contains the SSR attributes. Use an explicit inactive
  // value so the first client diff also updates the previously current anchor.

  useVisibleTask$(({ cleanup }) => {
    const nav = navigation.value;
    if (!nav) return;
    const anchors = nav.querySelectorAll<HTMLAnchorElement>('a');
    const indicator = nav.querySelector<HTMLElement>('.site-nav-indicator');
    if (!indicator) return;

    const align = (animate: boolean) => {
      const current = nav.querySelector<HTMLAnchorElement>('a[aria-current="page"]');
      const box = current?.getBoundingClientRect();
      if (!box?.width) {
        nav.removeAttribute('data-indicator-active');
        return;
      }
      const offset = box.left - nav.getBoundingClientRect().left;
      const left = `${offset}px`;
      const scale = String(box.width);
      if (nav.style.getPropertyValue('--indicator-offset') !== left || nav.style.getPropertyValue('--indicator-scale') !== scale) {
        const visible = nav.hasAttribute('data-indicator-active') ||
          (nav.hasAttribute('data-indicator-ready') && Number(getComputedStyle(indicator).opacity) > 0);
        nav.toggleAttribute('data-indicator-slide', animate && visible);
        nav.style.setProperty('--indicator-offset', left);
        nav.style.setProperty('--indicator-scale', scale);
      }
      nav.setAttribute('data-indicator-ready', '');
      nav.setAttribute('data-indicator-active', '');
    };

    // ARIA tracks the committed page. Observe that update independently of link
    // sizes, which can change when fonts load or the viewport changes.
    const currentPage = new MutationObserver(() => align(true));
    const layout = new ResizeObserver(() => align(false));
    for (const anchor of anchors) {
      currentPage.observe(anchor, { attributes: true, attributeFilter: ['aria-current'] });
      layout.observe(anchor);
    }
    layout.observe(nav);
    align(false);
    cleanup(() => {
      currentPage.disconnect();
      layout.disconnect();
    });
  }, { strategy: 'document-ready' });

  return (
    <>
      <header class="site-header">
        <div class="site-nav-wrap">
          <details class="site-brand-dropdown">
            <summary class="site-brand-trigger" aria-label="Open xensenx menu">
              <span>xensenx</span><span class="site-brand-caret" aria-hidden="true">▾</span>
            </summary>
            <nav class="site-brand-menu" aria-label="Site menu">
              <a class="site-brand-menu-item" href="/about-site/">about site</a>
              <a class="site-brand-menu-item" href="/privacy/">privacy policy</a>
              <a class="site-brand-menu-item" href="/sitemap/">sitemap</a>
              <button class="site-brand-menu-item" type="button" data-dictionary-open aria-controls="dictionary-panel" onClick$={(_, button) => {
                const menu = button.closest('details');
                if (menu) menu.open = false;
                request.value++;
              }}>dictionary</button>
            </nav>
          </details>
          <nav class="site-nav" aria-label="Main navigation" ref={navigation}>
            {links.map(({ label, href }) => <a key={href} href={href} aria-current={active === href ? 'page' : 'false'}>{label}</a>)}
            <span class="site-nav-indicator" aria-hidden="true" />
          </nav>
        </div>
      </header>
      <details class="mobile-nav-dropdown">
        <summary class="mobile-nav-trigger" aria-label="Toggle main navigation" aria-controls="mobile-page-nav">
          <span class="mobile-nav-bars" aria-hidden="true"><i></i><i></i><i></i></span>
        </summary>
        <button class="mobile-nav-scrim" type="button" aria-label="Close navigation" tabIndex={-1} />
        <nav id="mobile-page-nav" class="mobile-nav-panel" aria-label="Mobile navigation">
          <div class="mobile-nav-heading"><span class="eyebrow">navigate</span></div>
          {links.map(({ label, href }) => <a key={href} class="mobile-nav-link" href={href} aria-current={active === href ? 'page' : 'false'}>{label}</a>)}
        </nav>
      </details>
    </>
  );
});
