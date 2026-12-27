import { component$, useVisibleTask$ } from '@builder.io/qwik';
import { useNavigate } from '@builder.io/qwik-city';
import { p as preload } from '@builder.io/qwik/preloader';
import { readStaticRouteData, refreshDeployment, routeModuleFiles, routePath } from '../navigation/route-data';

type Connection = { saveData?: boolean; effectiveType?: string };
type FailedNavigation = CustomEvent<{ url: string; native: boolean; type: string }>;

function pageLink(target: EventTarget | null) {
  const anchor = target instanceof Element ? target.closest<HTMLAnchorElement>('a[href]') : null;
  if (!anchor || anchor.hasAttribute('data-native') || anchor.hasAttribute('download')) return;
  const baseTarget = document.querySelector('base[target]')?.getAttribute('target');
  if ((anchor.target || baseTarget || '_self').toLowerCase() !== '_self') return;
  const url = new URL(anchor.href);
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== location.origin || url.username || url.password) return;
  if (url.pathname.replace(/\/+$/, '').split('/').at(-1)?.includes('.') || /^\/(assets|build|route-data)(\/|$)/.test(url.pathname)) return;
  return { anchor, url };
}

const samePage = (url: URL) => url.pathname === location.pathname && url.search === location.search;

export function prepareModules(url: URL, probability: number) {
  const path = routePath(url.pathname);
  // Direct file names let Qwik prepare the selected render closure even when
  // its asynchronously fetched bundle graph has not expanded the route alias.
  preload(routeModuleFiles(path) ?? `site-route:${path === '/' ? path : path.slice(1)}`, probability);
}

function canGoBack() {
  if (history.state?.xsnPrevious === true) return true;
  if (!document.referrer || history.length < 2) return false;
  return new URL(document.referrer).origin === location.origin;
}

function dismissMenu(menu: HTMLDetailsElement | null, restoreFocus = false) {
  if (!menu?.open) return;
  menu.open = false;
  if (restoreFocus) menu.querySelector('summary')?.focus({ preventScroll: true });
}

export const SiteNavigation = component$(() => {
  const navigate = useNavigate();

  useVisibleTask$(({ cleanup }) => {
    const status = document.getElementById('site-navigation-status');
    if (!status) return;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    const connection = (navigator as Navigator & { connection?: Connection }).connection;
    const brandMenu = document.querySelector<HTMLDetailsElement>('.site-brand-dropdown');
    const mobileMenu = document.querySelector<HTMLDetailsElement>('.mobile-nav-dropdown');
    const mobileViewport = matchMedia('(max-width: 760px)');
    let pending: { anchor: HTMLAnchorElement; href: string } | undefined;
    let preparation: ReturnType<typeof setTimeout> | undefined;
    let preparing = false;
    let routerReady = false;
    void navigate.resolve().then(() => {
      if (listeners.signal.aborted) return;
      routerReady = true;
      document.documentElement.setAttribute('data-site-navigation', '');
    }, () => { /* Native links remain available when the router cannot start. */ });

    const cancelPreparation = () => clearTimeout(preparation);
    const clearPending = () => {
      pending?.anchor.removeAttribute('data-navigation-pending');
      pending = undefined;
    };
    const dismissMenus = () => {
      dismissMenu(brandMenu);
      dismissMenu(mobileMenu);
    };
    const dismissOutsideBrand = (event: Event) => {
      if (event.target instanceof Node && !brandMenu?.contains(event.target)) dismissMenu(brandMenu);
    };
    const onFailure = (event: Event) => {
      const { url: href, native, type } = (event as FailedNavigation).detail;
      const url = new URL(href);
      if (url.origin !== location.origin) return;
      if ((native && navigator.onLine) || type === 'popstate') {
        if (type === 'popstate') location.replace(url.href);
        else location.assign(url.href);
        return;
      }
      status.textContent = 'Couldn’t open the page. Check your connection and try again.';
      clearPending();
    };
    const onPop = () => {
      dismissMenu(brandMenu, brandMenu?.contains(document.activeElement));
      dismissMenu(mobileMenu, mobileMenu?.contains(document.activeElement));
      cancelPreparation();
      clearPending();
      status.textContent = '';
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') {
        dismissMenu(brandMenu, true);
        dismissMenu(mobileMenu, true);
      }
      if (event.key !== 'Tab' || !mobileMenu?.open) return;
      const first = mobileMenu.querySelector<HTMLElement>('summary');
      const links = mobileMenu.querySelectorAll<HTMLElement>('.mobile-nav-link');
      const last = links[links.length - 1];
      if (event.shiftKey && event.target === first && last) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && event.target === last && first) {
        event.preventDefault();
        first.focus();
      }
    };
    const onClick = (event: MouseEvent) => {
      dismissOutsideBrand(event);
      if (event.target instanceof Element && event.target.closest('.mobile-nav-scrim')) {
        dismissMenu(mobileMenu, true);
        return;
      }
      if (!routerReady || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = pageLink(event.target);
      if (!link) return;
      const { anchor, url } = link;
      cancelPreparation();
      if (anchor.hasAttribute('data-site-back') && canGoBack()) {
        event.preventDefault();
        history.back();
        return;
      }
      if (samePage(url) && !pending) {
        if (!url.hash && !url.href.endsWith('#') && url.href === location.href) {
          event.preventDefault();
          dismissMenu(anchor.closest<HTMLDetailsElement>('details'), true);
        }
        return;
      }
      event.preventDefault();
      if (pending?.href === url.href) return;
      clearPending();
      status.textContent = '';
      anchor.setAttribute('data-navigation-pending', '');
      const intent = { anchor, href: url.href };
      pending = intent;
      if (import.meta.env.PROD) prepareModules(url, 1);
      // Qwik resolves the current navigation after the destination DOM has rendered.
      void navigate(url.href).then(() => {
        if (pending !== intent) return;
        clearPending();
        const actual = new URL(location.href);
        const normalize = (pathname: string) => pathname.replace(/\/$/, '');
        if (normalize(actual.pathname) !== normalize(url.pathname) || actual.search !== url.search) return;
        const menu = anchor.closest<HTMLDetailsElement>('details');
        dismissMenus();
        if (event.detail === 0 || !anchor.isConnected || menu) {
          const fragment = actual.hash.slice(1);
          let target: HTMLElement | null = null;
          try { target = fragment ? document.getElementById(decodeURIComponent(fragment)) : null; } catch { /* Malformed fragment. */ }
          target ??= document.querySelector<HTMLElement>('[data-navigation-content]');
          if (target && !target.hasAttribute('tabindex')) target.tabIndex = -1;
          target?.focus({ preventScroll: true });
        }
      }).catch(() => {
        if (pending !== intent) return;
        clearPending();
        status.textContent = 'Couldn’t open the page. Check your connection and try again.';
      });
    };

    const prepare = (event: Event) => {
      if (!import.meta.env.PROD || !routerReady || !event.isTrusted || pending || preparing || document.hidden || document.readyState !== 'complete' ||
          connection?.saveData || /^(slow-2g|2g|3g)$/.test(connection?.effectiveType ?? '') || !navigator.onLine) return;
      const link = pageLink(event.target);
      if (!link || samePage(link.url) || link.anchor.hasAttribute('data-site-back')) return;
      if (event instanceof PointerEvent && event.pointerType !== 'mouse') return;
      if (event instanceof MouseEvent && event.relatedTarget instanceof Node && link.anchor.contains(event.relatedTarget)) return;
      cancelPreparation();
      preparation = setTimeout(() => {
        if (pending || document.hidden || preparing) return;
        preparing = true;
        prepareModules(link.url, 0.8);
        void readStaticRouteData(link.url, true).catch(() => {}).finally(() => { preparing = false; });
      }, 90);
    };
    const stopPreparation = (event: MouseEvent) => {
      const link = pageLink(event.target);
      if (link && !(event.relatedTarget instanceof Node && link.anchor.contains(event.relatedTarget))) cancelPreparation();
    };

    document.addEventListener('click', onClick, options);
    document.addEventListener('keydown', onKeyDown, options);
    document.addEventListener('focusin', dismissOutsideBrand, options);
    document.addEventListener('focusin', prepare, options);
    document.addEventListener('focusout', cancelPreparation, options);
    document.addEventListener('pointerover', prepare, options);
    document.addEventListener('pointerout', stopPreparation, options);
    document.addEventListener('visibilitychange', cancelPreparation, options);
    document.addEventListener('xsn-navigation-failed', onFailure, options);
    window.addEventListener('popstate', onPop, options);
    if (import.meta.env.PROD) {
      const refresh = () => { void refreshDeployment(); };
      document.addEventListener('visibilitychange', refresh, options);
      window.addEventListener('focus', refresh, options);
      window.addEventListener('online', refresh, options);
    }
    mobileViewport.addEventListener('change', dismissMenus, options);
    cleanup(() => {
      listeners.abort();
      cancelPreparation();
      clearPending();
      document.documentElement.removeAttribute('data-site-navigation');
    });
  }, { strategy: 'document-ready' });

  return <div id="site-navigation-status" role="status" />;
});
