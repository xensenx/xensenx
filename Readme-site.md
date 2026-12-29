# xensenx.dev

This site is built with Qwik and Qwik City. Routes, page content, shared UI, and interactions are written in TypeScript/TSX. Page components and static paths use file-based routing in `src/routes/`, and shared page metadata is defined through `src/content/site-page-head.ts`.

## Development

Install dependencies with `npm install`, then start the Vite dev server with `npm run dev`.

`npm run build` creates the client bundle and runs Qwik City's static site adapter. The deployable files are written to `dist/` for Cloudflare Pages. Clean routes use trailing slashes; legacy `.html` addresses redirect through `public/_redirects`.

The global stylesheet defines the dark `#0D1117` palette. Qwik handles navigation, post search and filters, work tabs, contact dialogs and submission, license copying, and selection-based dictionary lookup. Images, fonts, and versioned browser dictionary assets are served from `public/assets/`. See [dictionary preparation and runtime documentation](dictionary/README.md) for the WordNet pipeline, FreeDictionaryAPI.com fallback, privacy rules and data licenses. The original website source code is source-available under the [PolyForm Internal Use License 1.0.0](LICENSE). See the [copyright and licensing scope notice](LICENSING.md) for original content, visual identity assets, and third-party materials.

## Static routes and navigation

Add public pages under `src/routes/` using Qwik City’s file-based routing. Use `PageView` for the shared shell and `sitePageHead` for metadata. Ordinary same-origin page anchors work with the browser before Qwik starts. Once the router is ready, one synchronous click listener routes eligible links through Qwik. Use native `download` and `target` attributes where appropriate. Add `data-native` to same-origin clean URLs that serve a resource or require browser-controlled navigation. Same-page fragments retain native behavior. The back control uses browser history and falls back to the section’s index on direct entry.

`npm run build` validates the static route responses emitted by Qwik City and embeds their exact serialized data in a non-executing JSON catalog in each HTML document. The catalog is coupled to the client build fingerprint, including the initial SSR route, so supported navigation can use the existing deserialize path without an independent route-data request. A 16 KiB inline budget limits document growth. If the full catalog exceeds that budget, the publisher embeds the current document's response when possible and retains the release-scoped request fallback.

Public route data is also published to `/route-data/<build>/<route>/q-data.json` for the fallback, with mutable copies removed. HTML and `/site-version.json` retain revalidation. A tab uses a bounded fallback cache of 32 entries and 64 KiB, up to four in-flight requests, and the browser’s HTTP cache. A visible tab checks the release marker when overdue on visibility, focus, reconnect, or foreground navigation. Same-build route data in the document or memory is available while the check runs. A cold fallback can wait for the check before retrieving release-scoped data. A confirmed mismatch clears route data and sends the destination through native document navigation. Failed checks can retry on a later event. No timer polls the marker. Static payloads exclude user-entered data, and query strings stay on the document URL.

Qwik City 1.20 provides neither a public route-data transport nor a stale-work guard at its asynchronous commit point. Browser freshness alone cannot override its explicit revalidation requests. `build-tools/qwik-static-navigation.ts` adapts the Vite build with checked source anchors and leaves installed packages intact. The post-build publisher checks the emitted static payload shape and requires an explicit cache strategy before a route adopts loaders or actions. When upgrading Qwik, review the adapter against the new router and rerun build, history, interruption, and old-tab compatibility tests.

`build-tools/route-bundle-graph.ts` groups each route's entry with its render component, groups the shared header, RouterHead and RouterOutlet render symbols, and groups the image component with its generated delivery table. Event and task segments retain Qwik's normal strategy. The route aliases include mandatory shared render symbols. The document catalog contains the deduplicated static import closure of these aliases when it fits the inline budget. Pointer or keyboard intent can then hand the selected route's file names to Qwik's preloader before its external bundle graph arrives. Idle preload policy, connection checks, one speculative route at a time and solar engine activation-only boundaries still apply. The full graph keeps its existing external loading path to avoid competing with startup on constrained connections. Run `node --test scripts/test-static-route-catalog.mjs` after building to verify the catalog, grouped route entries, SSR active links, and solar prefetch exclusion.

## Delivery images

Keep the highest-quality banner sources in `artwork/blog-banners/`. Add each source and its encoding choices to `scripts/build-delivery-images.py`, then run `python scripts/build-delivery-images.py` with Pillow. Review the generated WebP files in `public/assets/delivery/` and `src/content/delivery-images.generated.ts`. Commit the referenced outputs. Normal site builds use the committed bytes and require no Python image tooling. When artwork changes, review superseded generated files before pruning them and retain the source artwork.

Use `BannerImage` for article heroes, featured cards, and listing thumbnails. Its `sizes` values track the existing CSS, so update them alongside layout breakpoints. Generated URLs include a hash of the encoded bytes, so they can receive long browser cache lifetimes.

### Blog banner specification

- Design square artwork at **1280 × 1280 px** in sRGB. Keep a lossless master as PNG or lossless WebP. Use the original artwork for each resize.
- Publish a 1280 px WebP master and 240, 360, 480, 640, and 840 px square WebP variants. The generator skips any smaller candidate that costs more bytes than a larger one.
- Use WebP quality **85** and method **6** for photographic or textured artwork. For flat graphics or fine lettering, use lossless WebP with method **6** and effort **100**. Export without private metadata and preserve the sRGB color profile as needed.
- Aim for **15–130 kB** for the master, with up to **180 kB** for detailed artwork. For 240–840 px variants, use **2–80 kB** as a typical range, with up to **145 kB** for unusually detailed variants.
- Keep essential artwork and embedded text at least **104 px** from every edge. Leave the bottom **576 px** free of essential text for the editorial title overlay. Allow **704 px** of lower clearance when a long title may wrap to three lines. The gradient affects most of the lower image, so use the upper-left or the band between **320 and 560 px** from the top for text that needs a lighter background.
- Reserve the upper-right **640 × 320 px** for the category tag’s footprint on narrow cards. On the 1280 px master, this is the area from **x = 640 to 1280** and **y = 0 to 320**, measured from the top-left.
