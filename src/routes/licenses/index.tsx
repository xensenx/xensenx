import { component$ } from '@builder.io/qwik';
import { PageView } from '../../components/site-shell';
import { sitePageHead } from '../../content/site-page-head';
import { DATA_VERSION } from '../../dictionary/generated';
import { EXTERNAL_LICENSE } from '../../dictionary/model';

const wordNetNotices = `/assets/dictionary/${DATA_VERSION}`;
const notice = '/assets/licenses';

export default component$(() => (
  <PageView path="/licenses/">
    <main class="document-page">
      <h1 class="document-title">Licenses</h1>
      <p>License terms and credits for xensenx.dev, its source code, original content, fonts, dictionary data, software, and third-party assets.</p>

      <section aria-labelledby="site-source">
        <h2 id="site-source">Website source code</h2>
        <p>Copyright © 2026 Sen. The original website source code is source-available under the <a href={`${notice}/xensenx.txt`}>PolyForm Internal Use License 1.0.0</a> (<a href="https://polyformproject.org/licenses/internal-use/1.0.0">official source</a>). The license grant applies only to the original website source code covered by that license. Third-party components and data retain their respective licenses.</p>
      </section>

      <section aria-labelledby="original-content">
        <h2 id="original-content">Original content and creative works</h2>
        <p>Unless explicitly stated otherwise, original writings, essays, poems, literary works, research publications, artwork, illustrations, and visual identity assets are protected by copyright. All rights are reserved.</p>
        <p>The PolyForm Internal Use License applicable to the website's original source code does not extend to these materials merely because they are published alongside, stored within, or embedded in the source code.</p>
        <p>Visual identity assets expressly distributed under the <a href="/posts/visual-identity-license-v1/">Visual Identity License</a> or another applicable license are governed by those terms.</p>
        <p>Separately licensed works and third-party materials retain their respective licenses. Uses permitted under applicable copyright law remain unaffected.</p>
        <p><a href="/terms/">Refer to the Terms of Use for further information.</a></p>
      </section>

      <section aria-labelledby="fonts">
        <h2 id="fonts">Fonts</h2>
        <ul>
          <li><strong>Berylium and Sexsmith</strong> by Raymond Larabie. The embedded font notices record a 2024 release under <a href="https://creativecommons.org/publicdomain/zero/1.0/legalcode">CC0 1.0 Universal</a>.</li>
          <li><strong>Instrument Serif</strong> © 2022 The Instrument Serif Project Authors. <a href={`${notice}/instrument-serif.txt`}>SIL Open Font License 1.1 and copyright notice</a>.</li>
          <li><strong>Zarathustra</strong> © 2016 Lorène Ceccon. <a href={`${notice}/zarathustra.txt`}>SIL Open Font License 1.1 and copyright notice</a>.</li>
          <li><strong>Charis SIL</strong> © 1997–2022 SIL International. <a href={`${notice}/charis-sil.txt`}>SIL Open Font License 1.1 and copyright notice</a>.</li>
          <li><strong>Perspicacious</strong> © 2018 Sharvanna Kenny. The <a href="https://www.dafont.com/perspicacious.font">author’s DaFont listing</a> marks the family as 100% free. The supplied archive contains font files only, and explicit webfont redistribution terms remain unverified.</li>
          <li><strong>ZT Nature</strong> © 2025 Khairunnas for Zelowtype. The supplied font metadata describes a separate webfont license. See the <a href="https://zelowtype.com/zt-nature/">foundry’s ZT Nature page</a> for the current distribution.</li>
          <li><strong>Liberation Serif 1.04</strong>, digitized data © 2007 Ascender Corporation. Liberation is a Red Hat trademark. See the <a href="https://fedoraproject.org/wiki/Licensing:LiberationFontLicense">Liberation font notice and exceptions</a> and the <a href="https://www.gnu.org/licenses/old-licenses/gpl-2.0.html">GNU General Public License version 2</a>.</li>
        </ul>
      </section>

      <section aria-labelledby="dictionary">
        <h2 id="dictionary">Dictionary data and services</h2>
        <h3>Open English WordNet and Princeton WordNet</h3>
        <p>The local dictionary adapts <a href="https://github.com/globalwordnet/english-wordnet/releases/tag/2026-edition">Open English WordNet 2026+</a>, © 2019–present Open English WordNet team, derived from Princeton WordNet 3.1, © 2011 Princeton University. The site reorganizes the release into lookup records and adds browser indexes.</p>
        <ul>
          <li><a href={`${wordNetNotices}/ATTRIBUTION.md`} download>Full attribution, citation, and description of changes</a></li>
          <li><a href={`${wordNetNotices}/LICENSE.md`} download>Open English WordNet release license</a></li>
          <li><a href={`${wordNetNotices}/WNDB_License.txt`}>Princeton WordNet license and copyright notice</a></li>
          <li><a href={`${wordNetNotices}/CC-BY-4.0.txt`}>Creative Commons Attribution 4.0 International legal code</a></li>
        </ul>

        <h3>Wiktionary and Free Dictionary API</h3>
        <p>Selected local grammar definitions are adapted from <a href="https://en.wiktionary.org/">English Wiktionary</a> contributors. External lookups use <a href="https://freedictionaryapi.com/">FreeDictionaryAPI.com</a>, which structures Wiktionary data. Wiktionary-derived definitions are available under <a href={EXTERNAL_LICENSE}>CC BY-SA 4.0</a>. The panel links to the original entry and license for those results.</p>
      </section>

      <section aria-labelledby="software">
        <h2 id="software">Third-party software</h2>
        <ul>
          <li><strong>Qwik and Qwik City</strong> © 2024 QwikDev and © 2021 BuilderIO. <a href={`${notice}/qwik.txt`}>MIT license and copyright notices</a>.</li>
          <li><strong>Vite</strong>, a build tool, © 2019–present VoidZero Inc. and Vite contributors. <a href="https://github.com/vitejs/vite/blob/v6.4.6/packages/vite/LICENSE.md">MIT license and bundled dependency notices</a>.</li>
          <li><strong>TypeScript</strong>, a development tool by Microsoft. <a href="https://github.com/microsoft/TypeScript/blob/v5.9.3/LICENSE.txt">Apache License 2.0</a> and <a href="https://github.com/microsoft/TypeScript/blob/v5.9.3/ThirdPartyNoticeText.txt">third-party notices</a>.</li>
        </ul>
      </section>

      <section aria-labelledby="assets">
        <h2 id="assets">Third-party assets</h2>
        <ul>
          <li><strong>Cat icon</strong> from the <a href="https://github.com/480-Design/Solar-Icon-Set">Solar Icon Set</a> by Damir Tuarshe and 480 Design, distributed via SVG Repo under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.</li>
          <li><strong>Sitemap icon</strong> from <a href="https://iconset.io/icons/dazzleui/sitemap">Dazzle-UI Linear Icons</a> by Dazzle UI, distributed via <a href="https://www.svgrepo.com/author/Dazzle%20UI/">SVG Repo under its CC Attribution listing</a>.</li>
        </ul>
      </section>
    </main>
  </PageView>
));

export const head = sitePageHead(
  '/licenses/',
  'Licenses — xensenx',
  'Website source code license, original content rights, and third-party notices for fonts, dictionary data, software, and assets.',
);
