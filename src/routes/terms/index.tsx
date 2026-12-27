import { component$ } from '@builder.io/qwik';
import { PageView } from '../../components/site-shell';
import { sitePageHead } from '../../content/site-page-head';

export default component$(() => (
  <PageView path="/terms/">
    <main class="document-page">
      <h1 class="document-title">Terms of Use</h1>
      <p class="document-meta"><strong>Last updated:</strong> December 27, 2026</p>
      <p>These Terms of Use govern access to and use of this website, its content, and its associated functionality. By using this website, you agree to these terms to the extent permitted by applicable law.</p>

      <h2>1. Purpose of the website</h2>
      <p>This website is an independently maintained personal platform for publishing writings, documenting projects and research, sharing ideas, and providing interactive tools and resources.</p>
      <p>The website and its features are provided without charge unless explicitly stated otherwise.</p>

      <h2>2. Intellectual property and original works</h2>
      <p>Unless explicitly stated otherwise, all original writings, essays, poems, literary works, research publications, illustrations, artwork, and visual identity assets published on this website are protected by copyright. All rights are reserved.</p>
      <p>Public accessibility does not constitute permission to reproduce, republish, translate, adapt, redistribute, or commercially exploit these works.</p>
      <p>You may read, reference, and link to published works. Quotations, criticism, reviews, and other uses permitted under applicable copyright law remain unaffected by these terms.</p>
      <p>Any use beyond what is permitted by applicable law or an explicitly granted license requires prior permission from the respective rights holder.</p>

      <h2>3. Source code and licensing</h2>
      <p>The website's original source code is made available under the PolyForm Internal Use License 1.0.0, subject to its applicable terms and limitations.</p>
      <p>The availability of the source code does not extend that license to original literary works, published content, artwork, branding, or other separately protected materials merely because they are stored within, embedded in, or distributed alongside the source code.</p>
      <p>Third-party software, fonts, dictionary data, and other resources retain their respective licenses.</p>
      <p>Where a separate license explicitly applies to a particular work or resource, that license governs its use. Refer to the <a href="/licenses/">Licenses page</a> for further information.</p>

      <h2>4. Acceptable use</h2>
      <p>You may use this website and its functionality for lawful purposes.</p>
      <p>You must not:</p>
      <ul>
        <li>Deliberately disrupt, damage, or interfere with the website or its infrastructure.</li>
        <li>Introduce malicious scripts, code, files, or other harmful payloads.</li>
        <li>Attempt to gain unauthorized access to systems, services, or information.</li>
        <li>Abuse automated requests in a manner that disrupts availability or places unreasonable demands on infrastructure.</li>
        <li>Use the website to facilitate fraud, impersonation, harassment, or other unlawful activities.</li>
        <li>Circumvent technical restrictions or security measures for malicious purposes.</li>
      </ul>
      <p>Good-faith security research and responsible vulnerability reporting are welcomed, provided they respect privacy, applicable law, and the availability and integrity of the website.</p>

      <h2>5. Dictionary and interactive resources</h2>
      <p>The dictionary and other interactive resources are provided for informational, educational, and general reference purposes.</p>
      <p>Although reasonable efforts are made to maintain their accuracy and reliability, definitions, classifications, calculations, and other information may contain errors or omissions.</p>
      <p>The availability of these resources does not constitute a guarantee of accuracy, completeness, or suitability for any particular purpose.</p>

      <h2>6. Contact and correspondence</h2>
      <p>The contact functionality is intended for genuine correspondence.</p>
      <p>It must not be used to distribute spam, malicious content, deceptive messages, unsolicited bulk communications, or abusive material.</p>
      <p>Submitting a message does not establish a contractual relationship or guarantee a response.</p>
      <p>Correspondence is handled in accordance with the website's <a href="/privacy/">Privacy Policy</a>.</p>

      <h2>7. External websites and projects</h2>
      <p>This website may contain links to external websites, software repositories, publications, and independently operated services.</p>
      <p>External resources are subject to their own terms, licenses, and privacy practices. Their inclusion does not constitute a guarantee of their accuracy, security, or continued availability.</p>
      <p>Projects referenced on this website may be governed by separate terms and licenses.</p>

      <h2>8. Availability and changes</h2>
      <p>This website is independently maintained. Its content, functionality, and services may be updated, modified, suspended, or discontinued without prior notice.</p>
      <p>Continuous availability, uninterrupted operation, and compatibility with every device or browser are not guaranteed.</p>

      <h2>9. Disclaimer and limitation of liability</h2>
      <p>The website, its content, and its functionality are provided on an “as is” and “as available” basis.</p>
      <p>To the extent permitted by applicable law, the website's owner shall not be liable for losses or damages arising from the use of, inability to use, or reliance upon the website or its resources.</p>
      <p>Nothing in these terms excludes or restricts rights or liabilities that cannot lawfully be excluded or restricted.</p>

      <h2>10. Changes to these terms</h2>
      <p>These terms may be revised to reflect changes in the website, its functionality, or applicable legal requirements.</p>
      <p>The latest version will remain available on this page, together with its revision date.</p>

      <h2>11. Contact</h2>
      <p>For questions regarding these terms, intellectual property permissions, or responsible vulnerability disclosures, use the website's <a href="/contact/">Contact page</a> or write to <a href="mailto:xensenx.dev@gmail.com">xensenx.dev@gmail.com</a>.</p>
    </main>
  </PageView>
));

export const head = sitePageHead(
  '/terms/',
  'Terms of Use - xensenx',
  'Terms governing use of xensenx.dev, original works and source code licensing, interactive resources, and correspondence.',
);
