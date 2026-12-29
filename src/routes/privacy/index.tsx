import { component$ } from '@builder.io/qwik';
import { PageView } from '../../components/site-shell';
import { sitePageHead } from '../../content/site-page-head';

export default component$(() => (
  <PageView path="/privacy/">
    <main class="document-page">
      <h1 class="document-title">Privacy Policy</h1>
      <p class="document-meta">Last updated: December 25, 2026</p>
      <p>Your privacy matters. xensenx.dev is designed to be a personal space for writing, projects, and ideas without unnecessary tracking or data collection.</p>
      <h2>1. Website Visits</h2>
      <p>This website uses Cloudflare Web Analytics to measure visits and page performance. Cloudflare may receive information such as the pages visited, the referring site, browser and device details, and page-load timing. I do not use advertising trackers or behavioral profiling tools.</p>
      <p>The website itself does not require you to create an account or provide personal information to browse its content.</p>
      <p>The website is statically hosted. Its hosting and network infrastructure may generate standard technical logs, such as IP addresses and request information, for purposes including delivering content, maintaining security, and preventing abuse. I do not use these logs to build visitor profiles.</p>
      <h2>2. Cookies and Local Storage</h2>
      <p>This website does not use advertising or analytics cookies.</p>
      <p>This website does not store site preferences in your browser's local storage. It uses session storage in the current tab to remember navigation, scroll position, and the selected Work tab.</p>
      <p>Your browser may cache website resources, including dictionary data, between visits to improve loading times and reduce repeated network requests.</p>
      <h2>3. Dictionary</h2>
      <p>This website provides a built-in dictionary that allows you to look up words and expressions.</p>
      <h3>Local Lookups</h3>
      <p>Dictionary lookups are primarily performed using lexical data hosted alongside the website. The processing of selected words and retrieval of definitions from this data take place within your browser.</p>
      <p>Your browser may request dictionary resources from the website's hosting infrastructure. Local lookups do not transmit your selected text to an external dictionary provider.</p>
      <p>To make definitions available more quickly, the dictionary may identify words and expressions in visible public website content and request shared local dictionary resources in the background. This preparation excludes form fields, editable content, and manual search text. Background requests are made only to the website's hosting infrastructure.</p>
      <h3>External Lookups</h3>
      <p>When a definition is unavailable in the local dictionary, the website may request it from FreeDictionaryAPI.com, a third-party dictionary service.</p>
      <p>External lookups may occur automatically when you select a word or expression from publicly available website content.</p>
      <p>Manual dictionary searches may also use this service when a local definition is unavailable.</p>
      <p>If you select text within an editable area of the website, such as the message field of the contact form, your explicit consent is required before the selected text is transmitted to the external dictionary service. This also applies if you edit or resubmit that selection in the dictionary panel while it remains open.</p>
      <p>Only the lexical query necessary to perform the lookup is transmitted by the dictionary feature. The dictionary may retry that query in lowercase if the original capitalization returns no definition. Surrounding text, contact-form identity fields, and unrelated form contents are not included in the lookup request.</p>
      <p>As with other external network requests, the dictionary service may receive standard technical information, including your IP address and HTTP request information.</p>
      <p>Information received by the external dictionary service may be subject to its own data-handling and retention practices.</p>
      <p>I do not collect dictionary search histories or use dictionary lookups to track visitors or build behavioral profiles.</p>
      <h2>4. Contact Form</h2>
      <p>If you contact me through the website's contact form, I collect the information you choose to submit, which may include:</p>
      <ul>
        <li>Your name.</li>
        <li>Your email address.</li>
        <li>Your message subject.</li>
        <li>Your message and its contents.</li>
      </ul>
      <p>This information is used to read, respond to, and manage your inquiry.</p>
      <p>The contact form is powered by Web3Forms, a third-party service that processes submissions on my behalf. Web3Forms may retain your submission. I can view and export submissions available in its dashboard.</p>
      <p>Email notifications are delivered to my designated contact address through the configured email-routing service.</p>
      <p>I do not use contact-form submissions for advertising, sell them, or use them to build behavioral profiles.</p>
      <p>Please avoid including sensitive personal information that is not necessary for your inquiry.</p>
      <h2>5. Data Retention</h2>
      <p>Contact-form submissions are subject to the retention settings and data-handling practices of Web3Forms.</p>
      <p>The period for which a submission remains visible in the dashboard may differ from the period for which the underlying data is retained.</p>
      <p>I may export submissions when necessary to manage or respond to inquiries. Exported copies may remain in my possession after the original dashboard record is deleted.</p>
      <p>I retain submitted information only for as long as reasonably necessary to manage the inquiry and any relevant follow-up, subject to applicable obligations.</p>
      <p>Dictionary resources may remain cached in your browser to improve lookup performance. The dictionary temporarily keeps recent lookup results in browser memory and does not save a search history in browser storage. I do not maintain a database of individual visitors' dictionary searches.</p>
      <p>External dictionary requests are subject to the data-handling and retention practices of the external service provider.</p>
      <h2>6. Third-Party Services</h2>
      <p>This website relies on third-party services for certain functions, including:</p>
      <ul>
        <li><a href="https://web3forms.com/" target="_blank" rel="noopener noreferrer">Web3Forms</a> for processing contact-form submissions.</li>
        <li><a href="https://freedictionaryapi.com/" target="_blank" rel="noopener noreferrer">FreeDictionaryAPI.com</a> for retrieving dictionary definitions unavailable locally.</li>
        <li><a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">Cloudflare</a> for hosting, network infrastructure, and website analytics.</li>
        <li>Email-delivery and routing infrastructure for delivering contact-form notifications.</li>
      </ul>
      <p>These services process information as necessary to provide their respective functions and may handle data under their own privacy policies and retention practices.</p>
      <p>For further information, consult the privacy policies of the relevant service providers, where available, including the <a href="https://web3forms.com/privacy" target="_blank" rel="noopener noreferrer">Web3Forms Privacy Policy</a>.</p>
      <h2>7. Your Privacy Requests</h2>
      <p>If you have submitted information through the contact form and would like to ask about it, request a correction, or request deletion, you can contact me at:<br /><a href="mailto:xensenx.dev@gmail.com">xensenx.dev@gmail.com</a></p>
      <p>I will review reasonable requests and respond as appropriate, subject to applicable legal obligations and any necessary retention requirements.</p>
      <h2>8. Changes to This Policy</h2>
      <p>This policy may be updated when the website's features, third-party services, or data-handling practices change. The date above indicates the most recent revision.</p>
      <h2>9. Contact</h2>
      <p>For questions about this privacy policy or the handling of information submitted through the website, contact:<br /><a href="mailto:xensenx.dev@gmail.com">xensenx.dev@gmail.com</a></p>
    </main>
  </PageView>
));

export const head = sitePageHead(
  '/privacy/',
  "Privacy Policy - xensenx",
  "Privacy policy for xensenx.dev. A personal space for writing, projects, and ideas without unnecessary tracking or data collection.",
);
