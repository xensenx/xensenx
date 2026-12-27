import { component$ } from '@builder.io/qwik';
import { PageView } from '../../components/site-shell';
import { sitePageHead } from '../../content/site-page-head';

export default component$(() => (
  <PageView path="/about-site/">
    <main class="document-page">
      <h1 class="document-title">About the site</h1>
      <p class="document-meta">A personal portfolio by Sen</p>
      <div class="article-divider"></div>
      <p><strong>xensenx.dev</strong> was first published on 26 August 2026 as a personal portfolio by Sen, an independent online developer who goes by the username <strong>xensenx</strong> on GitHub.</p>
      <p>It is an independently built personal website that brings together writing, software projects, technical research, and evolving ideas within a cohesive digital environment. It functions simultaneously as a personal archive, a record of ongoing work, and an experimental space for building small tools and interactive experiences.</p>
      <p>This website's original source code is source-available under the <a href="/licenses/#site-source"><strong>PolyForm Internal Use License 1.0.0</strong></a>. Please read the license terms before using the source code. Original content and separately licensed works are described on the <a href="/licenses/#original-content">Licenses page</a>. Dictionary data is distributed under its respective third-party licenses.</p>
      <p>For site navigation, refer to the <a href="/sitemap/" class="highlight-link">Sitemap</a>.</p>
    </main>
  </PageView>
));

export const head = sitePageHead(
  '/about-site/',
  "About - xensenx",
  "About xensenx.",
);
