import { component$, useSignal, useVisibleTask$ } from '@builder.io/qwik';
import { initContactFlow } from '../../animations/contact-flow';
import { PageView } from '../../components/site-shell';
import { sitePageHead } from '../../content/site-page-head';

export default component$(() => {
  const visualization = useSignal<HTMLDivElement>();
  const canvas = useSignal<HTMLCanvasElement>();
  const composer = useSignal<HTMLFormElement>();

  useVisibleTask$(({ cleanup }) => {
    const host = visualization.value;
    const element = canvas.value;
    if (!host || !element) return;

    const desktop = window.matchMedia('(min-width: 1000px)');
    let dispose: (() => void) | undefined;
    const sync = () => {
      if (desktop.matches) {
        dispose ??= initContactFlow(host, element);
      } else if (dispose) {
        dispose();
        dispose = undefined;
        element.width = 0;
        element.height = 0;
      }
    };
    sync();
    desktop.addEventListener('change', sync);
    cleanup(() => {
      desktop.removeEventListener('change', sync);
      dispose?.();
    });
  }, { strategy: 'intersection-observer' });

  useVisibleTask$(({ cleanup }) => {
    const form = composer.value;
    const editor = form?.querySelector<HTMLElement>('#mc-body');
    const toolbar = form?.querySelector<HTMLElement>('.mc-toolbar');
    if (!editor || !toolbar) return;

    const tools = [...toolbar.querySelectorAll<HTMLButtonElement>('.mc-tool')];
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let savedRange: Range | undefined;

    const updateFormatting = () => {
      const selection = document.getSelection();
      const inEditor = selection?.rangeCount && editor.contains(selection.anchorNode) && editor.contains(selection.focusNode);
      if (inEditor) savedRange = selection.getRangeAt(0).cloneRange();
      for (const button of tools) {
        if (!button.hasAttribute('aria-pressed')) continue;
        const pressed = String(Boolean(inEditor && document.queryCommandState(button.dataset.cmd!)));
        if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
      }
    };

    toolbar.addEventListener('mousedown', event => {
      if (!(event.target as Element).closest('.mc-tool')) return;
      updateFormatting();
      event.preventDefault();
    }, options);
    toolbar.addEventListener('click', event => {
      const button = (event.target as Element).closest<HTMLButtonElement>('.mc-tool');
      if (!button || !tools.includes(button) || !button.dataset.cmd) return;
      if (document.activeElement !== editor) {
        editor.focus({ preventScroll: true });
        if (savedRange && editor.contains(savedRange.commonAncestorContainer)) {
          const selection = document.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(savedRange);
        }
      }
      document.execCommand(button.dataset.cmd, false);
      editor.classList.toggle('empty', editor.innerText.trim() === '');
      updateFormatting();
    }, options);
    document.addEventListener('selectionchange', updateFormatting, options);
    editor.addEventListener('input', updateFormatting, options);
    editor.addEventListener('keyup', updateFormatting, options);
    cleanup(() => listeners.abort());
  }, { strategy: 'document-ready' });

  return (
    <PageView path="/contact/">
    <main class="contact-page">
      <section class="contact-intro" aria-labelledby="contact-heading">
        <div class="contact-heading-line">
          <h1 class="contact-cta" id="contact-heading">Let's connect.</h1>
          <span class="contact-response-info">
            <button type="button" class="contact-response-trigger" aria-label="Response time information" aria-describedby="contact-response-tooltip">
              <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 11v5" />
                <circle cx="12" cy="8" r="0.9" fill="currentColor" stroke="none" />
              </svg>
            </button>
            <span class="contact-response-tooltip" id="contact-response-tooltip" role="tooltip">I do my best to reply to every message. Expect a response within 1–2 weeks.</span>
          </span>
        </div>
        <div class="contact-flow-visual" ref={visualization} aria-hidden="true">
          <canvas id="contact-flow-canvas" class="contact-flow-canvas" ref={canvas}></canvas>
        </div>
      </section>
      <div class="contact-compose">
        <form ref={composer} class="mail-composer" id="contact-form" aria-label="Contact form" noValidate={true} preventdefault:submit>
          <input type="hidden" name="access_key" value="e3484fe8-1916-4d0a-96d9-411246c55ce4" />
          <input type="hidden" name="subject" id="mc-subject-field" value="New message via xensenx.dev" />
          <input type="checkbox" name="botcheck" class="mc-honeypot" tabIndex={-1} autocomplete="off" aria-hidden="true" />
          <div class="mc-row mc-to-row">
            <span class="mc-label">To</span>
            <button type="button" class="mc-direct-mail-trigger" id="direct-mail-btn" aria-haspopup="dialog" aria-controls="direct-mail-modal">
              Mail directly
              <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <path d="m4 7 8 6 8-6" />
              </svg>
            </button>
          </div>
          <div class="mc-from-row" id="mc-from-row">
            <div class="mc-row">
              <label class="mc-label" htmlFor="mc-name">Name</label>
              <input class="mc-inline-input" type="text" id="mc-name" name="name" placeholder="Your name" autocomplete="name" maxLength={120} required={true} aria-label="Your name" />
            </div>
            <div class="mc-row">
              <label class="mc-label" htmlFor="mc-email">Email</label>
              <input class="mc-inline-input" type="email" id="mc-email" name="email" placeholder="your.email@example.com" autocomplete="email" maxLength={254} required={true} aria-label="Your email address" />
            </div>
          </div>
          <div class="mc-row mc-subject-row" id="mc-subject-row">
            <label class="mc-label" htmlFor="mc-subject">Subject</label>
            <input class="mc-inline-input" type="text" id="mc-subject" name="custom_subject" placeholder="What is this regarding?" maxLength={180} required={true} />
          </div>
          <div class="mc-body empty" id="mc-body" contentEditable="true" role="textbox" aria-multiline="true" aria-label="Message body" aria-describedby="mc-status" data-placeholder="Write your note here…"></div>
          <div class="mc-honeypot-wrap" aria-hidden="true">
            <label htmlFor="mc-website">Leave this field empty</label>
            <input id="mc-website" type="text" name="website" tabIndex={-1} autocomplete="off" />
          </div>
          <div class="mc-actions">
            <button type="submit" class="mc-send" id="mc-send-btn">
              <span class="mc-send-text">Send message</span>
              <span class="mc-send-arrow" aria-hidden="true">→</span>
            </button>
            <div class="mc-toolbar" role="toolbar" aria-label="Message formatting">
              <div class="mc-toolbar-group">
                <button type="button" class="mc-tool" data-cmd="bold" title="Bold (Ctrl+B)" aria-label="Bold" aria-pressed="false">
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4h6a4 4 0 0 1 0 8H7V4Zm0 8h7a4 4 0 0 1 0 8H7v-8Z" /></svg>
                </button>
                <button type="button" class="mc-tool" data-cmd="italic" title="Italic (Ctrl+I)" aria-label="Italic" aria-pressed="false">
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M11 4h8M5 20h8M15 4 9 20" /></svg>
                </button>
                <button type="button" class="mc-tool" data-cmd="underline" title="Underline (Ctrl+U)" aria-label="Underline" aria-pressed="false">
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 4v7a6 6 0 0 0 12 0V4M4 21h16" /></svg>
                </button>
              </div>
              <span class="mc-tool-sep" aria-hidden="true"></span>
              <div class="mc-toolbar-group">
                <button type="button" class="mc-tool" data-cmd="insertUnorderedList" title="Bulleted list" aria-label="Bulleted list" aria-pressed="false">
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M10 6h10M10 12h10M10 18h10" /><circle cx="4" cy="6" r="1" fill="currentColor" stroke="none" /><circle cx="4" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="4" cy="18" r="1" fill="currentColor" stroke="none" /></svg>
                </button>
                <button type="button" class="mc-tool" data-cmd="insertOrderedList" title="Numbered list" aria-label="Numbered list" aria-pressed="false">
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M11 6h9M11 12h9M11 18h9M3 5l2-1v6M3 10h4M3 14a2 2 0 1 1 4 0c0 1-4 3-4 5h4" /></svg>
                </button>
              </div>
              <span class="mc-tool-sep" aria-hidden="true"></span>
              <div class="mc-toolbar-group">
                <button type="button" class="mc-tool" data-cmd="removeFormat" title="Clear formatting" aria-label="Clear formatting">
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16M12 5 8 18M4 18h5M15 15l5 5M20 15l-5 5" /></svg>
                </button>
              </div>
            </div>
            <div class="mc-status-wrap">
              <span class="mc-status" id="mc-status" aria-live="polite" role="status"></span>
            </div>
          </div>
        </form>
        <section class="mc-success-card" id="mc-success-card" aria-live="polite" aria-hidden="true" aria-labelledby="mc-success-title" hidden={true}>
          <div class="mc-success-header">
            <div class="mc-success-badge">
              <span class="mc-success-icon" aria-hidden="true">✓</span>
              <span>Received</span>
            </div>
          </div>
          <h2 class="mc-success-title" id="mc-success-title" tabIndex={-1}>Message submitted</h2>
          <p class="mc-success-desc">Your message was accepted by the contact service. I read messages personally and will reply when I can.</p>
          <div class="mc-success-note">
            <span class="mc-note-tag">Attachments &amp; continuation</span>
            <p class="mc-note-text">If you need to send an attachment or continue the conversation, write directly to <a href="mailto:hello@xensenx.dev" class="mc-mail-link">hello@xensenx.dev</a>.</p>
          </div>
          <div class="mc-success-footer">
            <button type="button" class="mc-reset-btn" id="mc-reset-btn">
              <span>Send another message</span>
              <span class="mc-reset-arrow" aria-hidden="true">→</span>
            </button>
          </div>
        </section>
      </div>
    </main>
    </PageView>
  );
});

export const head = sitePageHead(
  '/contact/',
  "Contact - xensenx",
  "Get in touch with Sen — developer of xensenx.",
);
