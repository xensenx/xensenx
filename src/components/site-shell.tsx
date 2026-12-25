import { component$, $, Slot, useSignal, useVisibleTask$, type Signal } from '@builder.io/qwik';
import { DictionaryPanel } from './dictionary-panel';

type DialogKind = 'about' | 'email' | undefined;

const EMAIL = 'hello@xensenx.dev';
const WORK_TAB_KEY = 'xsn_work_tab';

function updatePostCards(root: HTMLElement, query: string, category: string) {
  let visible = 0;
  for (const card of root.querySelectorAll<HTMLElement>('#posts-grid .card')) {
    const matchesQuery = `${card.dataset.title || ''} ${card.dataset.desc || ''}`.toLowerCase().includes(query);
    const matchesCategory = category === 'all' || card.dataset.category === category;
    const show = matchesQuery && matchesCategory;
    card.hidden = !show;
    if (show) visible += 1;
  }
  const emptyMessage = root.querySelector<HTMLElement>('#posts-empty');
  if (emptyMessage) emptyMessage.hidden = visible > 0;
}

function activateWorkTab(root: HTMLElement, tabId: string) {
  try { sessionStorage.setItem(WORK_TAB_KEY, tabId); } catch { /* Tab state is a convenience. */ }
  for (const tab of root.querySelectorAll<HTMLButtonElement>('.work-tab')) {
    const active = tab.dataset.tab === tabId;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  }
  for (const panel of root.querySelectorAll<HTMLElement>('.work-tab-panel')) {
    const active = panel.id === `tab-${tabId}`;
    panel.hidden = !active;
    panel.classList.toggle('hidden', !active);
  }
  updateWorkTabIndicator(root);
}

function updateWorkTabIndicator(root: HTMLElement) {
  const selectedTab = root.querySelector<HTMLButtonElement>('.work-tab.active');
  const tabList = root.querySelector<HTMLElement>('.work-tabs');
  if (selectedTab && tabList) {
    tabList.style.setProperty('--work-tab-left', `${selectedTab.offsetLeft - tabList.clientLeft}px`);
    tabList.style.setProperty('--work-tab-width', `${selectedTab.offsetWidth}px`);
  }
}

export const SiteHeader = component$((props: { active: string; dictionaryRequest: Signal<number> }) => (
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
              props.dictionaryRequest.value++;
            }}>dictionary</button>
          </nav>
        </details>
        <nav class="site-nav" aria-label="Main navigation">
          <a href="/" aria-current={props.active === 'home' ? 'page' : undefined}>mind</a>
          <a href="/posts/" aria-current={props.active === 'posts' ? 'page' : undefined}>posts</a>
          <a href="/work/" aria-current={props.active === 'work' ? 'page' : undefined}>work</a>
          <a href="/contact/" aria-current={props.active === 'contact' ? 'page' : undefined}>contact</a>
        </nav>
      </div>
    </header>
    <details class="mobile-nav-dropdown" onKeyDown$={(event) => {
      const menu = (event.target as HTMLElement).closest<HTMLDetailsElement>('.mobile-nav-dropdown');
      if (!menu) return;
      if (event.key === 'Escape') {
        menu.open = false;
        menu.querySelector('summary')?.focus();
      }
      if (menu.open && event.key === 'Tab') {
        const focusable = [...menu.querySelectorAll<HTMLElement>('.mobile-nav-trigger, .mobile-nav-link')];
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    }}>
      <summary class="mobile-nav-trigger" aria-label="Toggle main navigation" aria-controls="mobile-page-nav">
        <span class="mobile-nav-bars" aria-hidden="true"><i></i><i></i><i></i></span>
      </summary>
      <button class="mobile-nav-scrim" type="button" aria-label="Close navigation" onClick$={(event) => {
        const menu = (event.target as HTMLElement).closest<HTMLDetailsElement>('.mobile-nav-dropdown');
        if (menu) {
          menu.open = false;
          menu.querySelector('summary')?.focus();
        }
      }} />
      <nav id="mobile-page-nav" class="mobile-nav-panel" aria-label="Mobile navigation">
        <div class="mobile-nav-heading"><span class="eyebrow">navigate</span></div>
        <a class="mobile-nav-link" href="/" aria-current={props.active === 'home' ? 'page' : undefined}>mind</a>
        <a class="mobile-nav-link" href="/posts/" aria-current={props.active === 'posts' ? 'page' : undefined}>posts</a>
        <a class="mobile-nav-link" href="/work/" aria-current={props.active === 'work' ? 'page' : undefined}>work</a>
        <a class="mobile-nav-link" href="/contact/" aria-current={props.active === 'contact' ? 'page' : undefined}>contact</a>
      </nav>
    </details>
  </>
));

export const SiteFooter = component$(() => (
  <footer class="site-footer">
    <div class="footer-inner">
      <span>© {new Date().getFullYear()} Sen</span>
      <nav aria-label="Footer navigation">
        <a href="/about-site/">About</a>
        <a href="/privacy/">Privacy</a>
        <a href="/sitemap/">Sitemap</a>
        <a href="https://github.com/xensenx" target="_blank" rel="noopener noreferrer">GitHub</a>
        <a href="https://ko-fi.com/xensenx" target="_blank" rel="noopener noreferrer">Ko-fi</a>
      </nav>
    </div>
  </footer>
));

const ContactDialog = component$((props: { kind: Signal<DialogKind>; copied: Signal<boolean> }) => {
  const close = $(() => {
    props.kind.value = undefined;
    props.copied.value = false;
  });
  const copyEmail = $(async () => {
    try {
      await navigator.clipboard.writeText(EMAIL);
      props.copied.value = true;
    } catch {
      props.copied.value = false;
    }
  });

  if (!props.kind.value) return null;
  const about = props.kind.value === 'about';
  return (
    <div class="dialog-backdrop is-open" role="presentation" onClick$={(event) => { if ((event.target as HTMLElement).classList.contains('dialog-backdrop')) close(); }}>
      <section class="contact-dialog-panel contact-dialog" role="dialog" aria-modal="true" aria-labelledby="contact-dialog-title">
        <div class="dialog-heading">
          <div><p class="eyebrow">{about ? 'Say hello' : 'Direct contact'}</p><h2 id="contact-dialog-title">{about ? 'Let’s talk.' : 'Mail directly.'}</h2></div>
          <button class="icon-button" type="button" aria-label="Close" onClick$={close}>×</button>
        </div>
        <p>{about ? 'Have an idea, a question, or just want to connect? I’m happy to hear from you.' : EMAIL}</p>
        <div class="dialog-actions">
          <a class="button button-primary" href={`mailto:${EMAIL}`}>Open mail app <span aria-hidden="true">↗</span></a>
          <button class="button" type="button" onClick$={copyEmail}>{props.copied.value ? 'Copied' : 'Copy email'}</button>
        </div>
      </section>
    </div>
  );
});

export const PageView = component$((props: { path: string; missing?: boolean }) => {
  const dialogKind = useSignal<DialogKind>();
  const emailCopied = useSignal(false);
  const pageRoot = useSignal<HTMLElement>();
  const dictionaryRequest = useSignal(0);
  const postCategory = useSignal('all');
  useVisibleTask$(({ track, cleanup }) => {
    const path = track(() => props.path);
    const root = track(() => pageRoot.value);
    if (path.replace(/\/$/, '') !== '/work' || !root) return;
    const tabList = root.querySelector<HTMLElement>('.work-tabs');
    if (!tabList) return;
    let tab = 'projects';
    try {
      const saved = sessionStorage.getItem(WORK_TAB_KEY);
      if (saved && ['projects', 'research', 'future'].includes(saved)) tab = saved;
    } catch { /* Tab state is a convenience. */ }
    activateWorkTab(root, tab);
    const observer = new ResizeObserver(() => updateWorkTabIndicator(root));
    observer.observe(tabList);
    cleanup(() => observer.disconnect());
  }, { strategy: 'document-ready' });

  if (props.missing) {
    return (
      <div class="site-shell" data-site-path={props.path}>
        <SiteHeader active="" dictionaryRequest={dictionaryRequest} />
        <a class="page-back-button" href="/" data-site-back>← back</a>
        <main class="page-not-found" ref={pageRoot} data-navigation-content tabIndex={-1}><p class="eyebrow">404</p><h1>That page isn’t here.</h1><a class="button button-primary" href="/">Return home</a></main>
        <SiteFooter />
        <DictionaryPanel pageRoot={pageRoot} path={props.path} openRequest={dictionaryRequest} />
      </div>
    );
  }

  const route = props.path.replace(/^\/+|\/+$/g, '');
  const active = route.split('/')[0] || 'home';
  const isArticle = route.startsWith('posts/') || route.startsWith('research/');
  const showBackButton = route !== '' && !['posts', 'work', 'contact'].includes(route);

  return (
    <div
      class="site-shell"
      data-site-path={props.path}
      onClick$={(event) => {
        const target = event.target;
        if (target instanceof Element && !target.closest('.site-brand-dropdown, a[href]')) {
          document.querySelector<HTMLDetailsElement>('.site-brand-dropdown[open]')?.removeAttribute('open');
        }
      }}
      onKeyDown$={(event) => {
        if (event.key === 'Escape') {
          dialogKind.value = undefined;
          const menu = document.querySelector<HTMLDetailsElement>('.site-brand-dropdown');
          if (menu) menu.open = false;
        }
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          const form = (event.target as HTMLElement).closest<HTMLFormElement>('#contact-form');
          if (form) { event.preventDefault(); form.requestSubmit(); }
        }
      }}
    >
      <SiteHeader active={active} dictionaryRequest={dictionaryRequest} />
      <div
        class="interaction-layer"
        onInput$={(event) => {
          const target = event.target as HTMLInputElement;
          const root = pageRoot.value;
          if (!root) return;
          if (target.id === 'posts-search') updatePostCards(root, target.value.trim().toLowerCase(), postCategory.value);
          if (target.id === 'mc-body') {
            target.classList.toggle('empty', target.innerText.trim() === '');
            target.classList.remove('mc-body-error');
          }
          if (target.id === 'mc-name' || target.id === 'mc-email') root.querySelector('#mc-from-row')?.classList.remove('mc-row-error');
          if (target.id === 'mc-subject') root.querySelector('#mc-subject-row')?.classList.remove('mc-row-error');
          const status = root.querySelector<HTMLElement>('#mc-status');
          if (status?.classList.contains('mc-status-error')) { status.classList.remove('mc-status-error'); status.textContent = ''; }
        }}
        onMouseDown$={(event) => { if ((event.target as HTMLElement).closest('.mc-tool')) event.preventDefault(); }}
        onClick$={async (event) => {
          const root = pageRoot.value;
          const target = event.target as HTMLElement;
          if (!root || !target) return;

          const filter = target.closest<HTMLButtonElement>('.filter-btn');
          if (filter) {
            postCategory.value = filter.dataset.filter || 'all';
            for (const button of root.querySelectorAll('.filter-btn')) button.classList.toggle('active', button === filter);
            const search = root.querySelector<HTMLInputElement>('#posts-search')?.value.trim().toLowerCase() || '';
            updatePostCards(root, search, postCategory.value);
          }

          const workTab = target.closest<HTMLButtonElement>('.work-tab');
          if (workTab?.dataset.tab) activateWorkTab(root, workTab.dataset.tab);

          const editorTool = target.closest<HTMLButtonElement>('.mc-tool');
          if (editorTool) {
            const editor = root.querySelector<HTMLElement>('#mc-body');
            const command = editorTool.dataset.cmd || '';
            if (editor && ['bold', 'italic', 'underline', 'insertUnorderedList', 'insertOrderedList', 'removeFormat'].includes(command)) {
              editor.focus();
              document.execCommand(command, false);
              editor.classList.toggle('empty', editor.innerText.trim() === '');
            }
          }

          if (target.closest('#talk-btn')) dialogKind.value = 'about';
          if (target.closest('#direct-mail-btn')) dialogKind.value = 'email';
          if (target.closest('#direct-mail-copy')) {
            try { await navigator.clipboard.writeText(EMAIL); emailCopied.value = true; }
            catch { emailCopied.value = false; }
          }
          if (target.closest('#about-modal-close') || target.closest('#direct-mail-close')) dialogKind.value = undefined;

          if (target.closest('#vil-copy-btn')) {
            const license = root.querySelector('#vil-license-text')?.textContent || '';
            const button = root.querySelector<HTMLButtonElement>('#vil-copy-btn');
            try {
              await navigator.clipboard.writeText(license);
              if (button) { button.textContent = 'Copied'; window.setTimeout(() => { if (button) button.textContent = 'Copy'; }, 1800); }
            } catch {
              if (button) button.textContent = 'Copy unavailable';
            }
          }

          if (target.closest('#mc-reset-btn')) {
            const form = root.querySelector<HTMLFormElement>('#contact-form');
            const success = root.querySelector<HTMLElement>('#mc-success-card');
            if (form && success) {
              form.reset();
              form.dataset.submitting = 'false';
              form.setAttribute('aria-busy', 'false');
              const send = root.querySelector<HTMLButtonElement>('#mc-send-btn');
              if (send) send.disabled = false;
              const sendText = send?.querySelector<HTMLElement>('.mc-send-text');
              if (sendText) sendText.textContent = 'Send message';
              form.hidden = false;
              form.classList.remove('is-hidden');
              success.hidden = true;
              success.setAttribute('aria-hidden', 'true');
              success.classList.remove('is-visible');
              const editor = root.querySelector<HTMLElement>('#mc-body');
              editor?.replaceChildren();
              editor?.classList.add('empty');
              editor?.classList.remove('mc-body-error');
              root.querySelector<HTMLElement>('#mc-from-row')?.classList.remove('mc-row-error');
              root.querySelector<HTMLElement>('#mc-subject-row')?.classList.remove('mc-row-error');
              const status = root.querySelector<HTMLElement>('#mc-status');
              if (status) { status.textContent = ''; status.classList.remove('mc-status-error'); }
              root.querySelector<HTMLInputElement>('#mc-name')?.focus();
            }
          }
        }}
        onSubmit$={async (event) => {
          const form = event.target as HTMLFormElement;
          if (form.id !== 'contact-form') return;
          event.preventDefault();
          const root = pageRoot.value;
          const nameInput = root?.querySelector<HTMLInputElement>('#mc-name');
          const emailInput = root?.querySelector<HTMLInputElement>('#mc-email');
          const subjectInput = root?.querySelector<HTMLInputElement>('#mc-subject');
          const editor = root?.querySelector<HTMLElement>('#mc-body');
          const status = root?.querySelector<HTMLElement>('#mc-status');
          const send = root?.querySelector<HTMLButtonElement>('#mc-send-btn');
          const sendText = send?.querySelector<HTMLElement>('.mc-send-text');
          const success = root?.querySelector<HTMLElement>('#mc-success-card');
          const fromRow = root?.querySelector<HTMLElement>('#mc-from-row');
          const subjectRow = root?.querySelector<HTMLElement>('#mc-subject-row');
          if (!nameInput || !emailInput || !subjectInput || !editor || !status || !send || !sendText || !success || !fromRow || !subjectRow) return;
          if (form.dataset.submitting === 'true') return;

          fromRow.classList.remove('mc-row-error');
          subjectRow.classList.remove('mc-row-error');
          editor.classList.remove('mc-body-error');
          status.classList.remove('mc-status-error');
          const name = nameInput.value.trim();
          const email = emailInput.value.trim();
          const subject = subjectInput.value.trim();
          const message = editor.innerText.replace(/\u00a0/g, ' ').trim();
          const fail = (messageText: string, focus?: HTMLElement) => {
            status.textContent = messageText;
            status.classList.add('mc-status-error');
            focus?.focus();
          };
          if (!name) { fromRow.classList.add('mc-row-error'); fail('Please enter your name.', nameInput); return; }
          if (!email || !emailInput.checkValidity()) { fromRow.classList.add('mc-row-error'); fail('Please enter a valid email address.', emailInput); return; }
          if (!subject) { subjectRow.classList.add('mc-row-error'); fail('Please add a subject.', subjectInput); return; }
          if (!message) { editor.classList.add('mc-body-error'); fail('Please write a message before sending.', editor); return; }
          if (root?.querySelector<HTMLInputElement>('#mc-website')?.value.trim()) { fail('Your message could not be submitted.'); return; }
          if (!['xensenx.dev', 'www.xensenx.dev'].includes(window.location.hostname)) {
            fail('The contact form is available on xensenx.dev. You can email hello@xensenx.dev directly.');
            return;
          }

          const accessKey = form.querySelector<HTMLInputElement>('[name="access_key"]')?.value || '';
          form.dataset.submitting = 'true';
          send.disabled = true;
          sendText.textContent = 'Sending…';
          form.setAttribute('aria-busy', 'true');
          status.textContent = 'Sending your message…';
          try {
            const response = await fetch('https://api.web3forms.com/submit', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              body: JSON.stringify({ access_key: accessKey, subject: `${subject} — [sent from xensenx.dev]`, from_name: name, name, email, replyto: email, message: `${message}\n\n— sent from xensenx.dev`, botcheck: '' }),
            });
            const result = await response.json() as { success?: boolean; message?: unknown };
            if (!response.ok || result.success !== true) throw new Error(typeof result.message === 'string' ? result.message : `Submission failed (${response.status}).`);
            form.dataset.submitting = 'false';
            form.setAttribute('aria-busy', 'false');
            form.hidden = true;
            success.hidden = false;
            success.setAttribute('aria-hidden', 'false');
            success.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
          } catch (error) {
            form.dataset.submitting = 'false';
            form.setAttribute('aria-busy', 'false');
            send.disabled = false;
            sendText.textContent = 'Send message';
            fail(`We couldn’t confirm the submission. Please try again or email ${EMAIL}. ${error instanceof Error ? error.message : ''}`);
          }
        }}
      >
        <div class={isArticle ? 'page-content page-content-article' : 'page-content'} ref={pageRoot} data-navigation-content tabIndex={-1}>
          {showBackButton && <a class="page-back-button" href={isArticle ? (active === 'posts' ? '/posts/' : '/work/') : '/'} data-site-back>← back</a>}
          <Slot />
        </div>
        <SiteFooter />
        <ContactDialog kind={dialogKind} copied={emailCopied} />
        <DictionaryPanel pageRoot={pageRoot} path={props.path} openRequest={dictionaryRequest} />
      </div>
    </div>
  );
});
