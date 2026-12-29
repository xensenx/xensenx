import type { Plugin } from 'vite';

// Qwik City 1.20 has no public route-data transport or stale-work guard. Keep the
// compatibility changes in the build, and fail on source drift during upgrades.
export function qwikStaticNavigation(build: string): Plugin {
  let production = false;
  let transformed = false;
  return {
    name: 'xensenx-qwik-static-navigation',
    enforce: 'pre',
    configResolved(config) { production = config.command === 'build' && !config.build.ssr; },
    transform(source, id) {
      if (!id.replaceAll('\\', '/').endsWith('/@builder.io/qwik-city/lib/index.qwik.mjs')) return;
      let code = source.replaceAll('\r\n', '\n');
      code = 'import { waitForRouteElement } from "/src/navigation/rendered-route.ts";\n' + code;
      const edit = (before: string, after: string) => {
        const start = code.indexOf(before);
        if (start < 0 || code.indexOf(before, start + before.length) !== -1) {
          this.error(`Qwik City navigation adapter needs review near ${before.split('\n')[0]}`);
        }
        code = code.slice(0, start) + after + code.slice(start + before.length);
      };

      // Own anchor interception once, including native fragment behavior.
      edit('document.addEventListener("click", win[initAnchors]);', '');
      const start = code.indexOf('            document.addEventListener("click", (event) => {');
      const end = code.indexOf('            document.removeEventListener("click", win._qCityInitAnchors);', start);
      if (start < 0 || end < 0) this.error('Qwik City anchor compatibility block changed');
      code = code.slice(0, start) + code.slice(end);
      edit('        _qCityScroll: newScrollState()','        _qCityScroll: newScrollState(),\n        xsnPrevious: !replaceState || win.history.state?.xsnPrevious === true');
      edit('    scroller.scrollTo(scrollState.x, scrollState.y);', '    if (!hashScroll(toUrl2, fromUrl) || scrollState.x || scrollState.y) {\n      scroller.scrollTo({ left: scrollState.x, top: scrollState.y, behavior: "instant" });\n    }');
      edit('      scroller.scrollTo(0, 0);', '      scroller.scrollTo({ left: 0, top: 0, behavior: "instant" });');
      edit('  const elmId = toUrl2.hash.slice(1);', '  let elmId = toUrl2.hash.slice(1);\n  try { elmId = decodeURIComponent(elmId); } catch {}');
      edit('  if (elm) {\n    elm.scrollIntoView();', '  if (elm) {\n    elm.scrollIntoView({ behavior: "instant" });');

      if (production) {
        code = `import { assertCurrentDeployment, readStaticRouteData, routePath, DocumentNavigationRequired } from "/src/navigation/route-data.ts";\n${code}`;
        edit('const loadClientData = async (url, element, opts) => {', `const loadClientData = async (url, element, opts) => {
  if (isBrowser && !opts?.action) {
    assertCurrentDeployment();
    if (opts?.preloadRouteBundles !== false) preloadRouteBundles(url.pathname, 0.8);
    const text = await readStaticRouteData(url, opts?.isPrefetch);
    let data;
    try { data = _deserializeData(text, element); }
    catch { throw new DocumentNavigationRequired(); }
    if (!data || data.href !== routePath(url.pathname)) throw new DocumentNavigationRequired();
    return { ...data, href: toPath(url) };
  }`);
      } else {
        code = 'class DocumentNavigationRequired extends Error {}\n' + code;
      }

      edit('    if (!forceReload && isSamePath(dest, lastDest)) {', '    if (!forceReload && !routeLocation.isNavigating && isSamePath(dest, lastDest)) {');
      edit(`    if (isBrowser) {
      loadClientData(dest, _getContextElement());
      loadRoute(qwikCity.routes, qwikCity.menus, qwikCity.cacheModules, dest.pathname);
    }
    actionState.value = void 0;`, `    navResolver.r?.();
    navResolver.r = void 0;
    actionState.value = void 0;`);
      edit('      const navigation = track(routeInternal);', `      const navigation = track(routeInternal);
      const navId = internalState.navCount;
      const popScroll = isBrowser && navigation.type === "popstate" ? getScrollHistory() : void 0;`);
      edit(`        const pageData = clientPageData = await loadClientData(trackUrl, elm, {
          action,
          clearCache: true
        });`, `        const failed = (error) => {
          if (navId !== internalState.navCount) return;
          routeInternal.untrackedValue = { type: navType, dest: routeLocation.url };
          routeLocation.isNavigating = false;
          navResolver.r?.();
          navResolver.r = void 0;
          document.dispatchEvent(new CustomEvent("xsn-navigation-failed", {
            detail: { url: trackUrl.href, native: error instanceof DocumentNavigationRequired, type: navType }
          }));
        };
        try {
          [clientPageData, loadedRoute] = await Promise.all([
            loadClientData(trackUrl, elm, { action, clearCache: true }),
            loadRoutePromise.catch(() => { throw new DocumentNavigationRequired(); })
          ]);
        } catch (error) {
          failed(error);
          return;
        }
        if (navId !== internalState.navCount) return;
        const pageData = clientPageData;`);
      edit(`          loadedRoute = await loadRoutePromise;
        } catch (e) {
          console.error(e);
          window.location.href = newHref;
          return;
        }`, `          if (!loadedRoute || !isSamePath(newURL, new URL(navigation.dest, location))) {
            loadedRoute = await loadRoutePromise;
          }${production ? '\n          // The release check may finish while the destination modules load.\n          assertCurrentDeployment();' : ''}
        } catch {
          failed(new DocumentNavigationRequired());
          return;
        }
        if (navId !== internalState.navCount) return;`);
      edit('          if (props.viewTransition !== false) {', '          if (props.viewTransition !== false && !matchMedia("(prefers-reduced-motion: reduce)").matches) {');
      edit('            win.addEventListener("popstate", () => {', '            win.addEventListener("popstate", () => {\n              internalState.navCount++;');
      edit('            scrollState = getScrollHistory();', '            scrollState = popScroll;');
      edit('          _waitUntilRendered(elm).then(() => {', `          _waitUntilRendered(elm).then(async () => {
            const current = () => navId === internalState.navCount && isSamePath(new URL(location.href), trackUrl);
            if (!current()) return;
            const rendered = await waitForRouteElement(trackUrl.pathname);
            if (!current()) return;
            if (!rendered) {
              location.replace(trackUrl.href);
              return;
            }
            if (scrollState && (scroller.scrollLeft !== scrollState.x || scroller.scrollTop !== scrollState.y)) {
              restoreScroll(navType, trackUrl, prevUrl, scroller, scrollState);
            }`);
      edit('            navResolver.r?.();\n          });', '            navResolver.r?.();\n            navResolver.r = void 0;\n          });');
      transformed = true;
      return code;
    },
    buildEnd(error) {
      if (production && !error && !transformed) this.error(`Static route adapter was not applied for ${build}`);
    },
  };
}
