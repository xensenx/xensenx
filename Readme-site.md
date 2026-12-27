# xensenx.dev

This site is built with Qwik and Qwik City. Routes, page content, shared UI, and interactions are written in TypeScript/TSX. Page components live in `src/content/views/`; route metadata and static paths are in `src/content/site-pages.ts`.

## Development

Install dependencies with `npm install`, then start the Vite dev server with `npm run dev`.

`npm run build` creates the client bundle and runs Qwik City's static site adapter. The deployable files are written to `dist/` for Cloudflare Pages. Clean routes use trailing slashes; legacy `.html` addresses redirect through `public/_redirects`.

The global stylesheet defines the dark `#0D1117` palette. Qwik handles navigation, post search and filters, work tabs, contact dialogs and submission, license copying, and selection-based dictionary lookup. Images, fonts, and versioned browser dictionary assets are served from `public/assets/`. See [dictionary preparation and runtime documentation](dictionary/README.md) for the WordNet pipeline, FreeDictionaryAPI.com fallback, privacy rules and data licenses. The site is source-available under the PolyForm Internal Use License.

## Static routes and navigation

Add public pages under `src/routes/` using Qwik City’s file-based routing. Use `PageView` for the shared shell and `sitePageHead` for metadata. Ordinary same-origin page anchors work with the browser before Qwik starts. Once the router is ready, one synchronous click listener routes eligible links through Qwik. Use native `download` and `target` attributes where appropriate. Add `data-native` to same-origin clean URLs that serve a resource or require browser-controlled navigation. Same-page fragments retain native behavior. The back control uses browser history and falls back to the section’s index on direct entry.

`npm run build` validates the static route responses emitted by Qwik City and embeds their exact serialized data in a non-executing JSON catalog in each HTML document. The catalog is coupled to the client build fingerprint, including the initial SSR route, so supported navigation can use the existing deserialize path without an independent route-data request. The current 14 responses total about 1.6 KiB and their catalog is about 2.3 KiB before compression. A 16 KiB inline budget limits document growth. If the full catalog exceeds that budget, the publisher embeds the current document's response when possible and retains the release-scoped request fallback.

Public route data is also published to `/route-data/<build>/<route>/q-data.json` for the fallback, with mutable copies removed. HTML and `/site-version.json` retain revalidation. A tab uses a bounded fallback cache of 32 entries and 64 KiB, up to four in-flight requests, and the browser’s HTTP cache. The next foreground navigation after five minutes can check the release marker before navigating, including catalog hits. A different release opens the destination document. Temporary marker failures allow matching data and retry on later navigation. There is no timer-driven version polling or persistent application cache. Static payloads exclude user-entered data, and query strings stay on the document URL.

Qwik City 1.20 provides neither a public route-data transport nor a stale-work guard at its asynchronous commit point. Browser freshness alone cannot override its explicit revalidation requests. `build-tools/qwik-static-navigation.ts` adapts the Vite build with checked source anchors and leaves installed packages intact. The post-build publisher checks the emitted static payload shape and requires an explicit cache strategy before a route adopts loaders or actions. When upgrading Qwik, review the adapter against the new router and rerun build, history, interruption, and old-tab compatibility tests. The Qwik bundle graph uses each route’s entry and render modules. Module and route-data preparation follows pointer or keyboard intent, with one speculative route at a time and connection and visibility checks.

## Delivery images

Keep the highest-quality source artwork separately and retain the existing originals in `public/assets/Blog_banners/`. Add a source and its encoding choices to `scripts/build-delivery-images.py`. Run `python scripts/build-delivery-images.py` with Pillow and review the generated `public/assets/delivery/` files and `src/content/delivery-images.generated.ts`. Commit the referenced outputs. Normal site builds use the committed bytes and require no Python image tooling. When artwork changes, review superseded generated files before pruning them and retain the source artwork.

Use `BannerImage` for article heroes, featured cards, and listing thumbnails. Its `sizes` values track the existing CSS, so update them alongside layout breakpoints. Keep explicit image dimensions and use the original source for each generation. Compare the result at the rendered sizes and retain a native-resolution original when it offers the best fidelity and transfer trade-off. Generated URLs include a hash of the encoded bytes, so they can receive long browser cache lifetimes.
