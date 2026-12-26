export function waitForRouteElement(pathname: string): true | Promise<boolean> {
  const normalize = (path: string) => path.replace(/\/$/, '');
  const path = normalize(pathname);
  const matches = () => {
    const rendered = document.querySelector('[data-site-path]')?.getAttribute('data-site-path');
    return rendered != null && normalize(rendered) === path;
  };
  if (matches()) return true;
  // The router can finish an earlier rendering pass while a skipped transition
  // still owns the DOM. Wait for the actual page before restoring its scroll.
  return new Promise(resolve => {
    const finish = (visible: boolean) => {
      clearTimeout(timeout);
      observer.disconnect();
      resolve(visible);
    };
    const observer = new MutationObserver(() => {
      if (matches()) finish(true);
      else if (normalize(location.pathname) !== path) finish(false);
    });
    const timeout = setTimeout(() => finish(false), 4500);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-site-path'] });
  });
}
