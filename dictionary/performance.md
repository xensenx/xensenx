# Dictionary preview performance

## Measurement procedure

Run the benchmark against a commit-specific Cloudflare Pages preview and save the JSON locally. Use the same Chrome version, host, network path and parameters for comparisons. The harness sets a CDP profile of 110 ms added latency, 8 Mbps download and 2 Mbps upload. This models a constrained mobile connection on top of the host's real path to Cloudflare. Origin response latency and CPU speed reflect the test host and its connection.

```powershell
node scripts/benchmark-dictionary.mjs https://285ddb82.xensenx.pages.dev baseline.json
node scripts/benchmark-dictionary.mjs https://COMMIT.xensenx.pages.dev updated.json
```

The harness records browser-clock time from completed selection to the first animation frame with a visible definition. It also records panel visibility, URLs, response headers, cache and status information, JavaScript requests, request waterfalls, body sizes and JSON parsing. It uses fresh, isolated browser contexts for the session-cold group and allows a lookup once the markup is selectable. Subsequent groups measure an initialized engine, immediate repeats, and new documents with the original HTTP cache. Selection marks include debounce, rendering and any opacity transition. Timings below use nearest-rank percentiles. The test injects its sample as public page text without changing published content. The sample includes 54 exact candidates and 12 inflections, plus external probes.

## Original preview

Measured on Chromium over the actual preview using the throttling settings above. The exact sample reached 80 distinct partitions across exact and morphological lookups. `café` went to Wiktionary and was excluded from local metrics.

| State | Samples | Min | Median | P95 | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
| Fresh browser context, local results | 11 | 1,336 ms | 1,746 ms | 9,737 ms | 9,737 ms |
| Initialized engine, exact and uncached | 49 | 288 ms | 842 ms | 4,004 ms | 9,067 ms |
| Initialized engine, exact and morphological with a network miss | 61 | 288 ms | 917 ms | 4,004 ms | 9,067 ms |
| Morphological sample | 12 | 803 ms | 1,139 ms | 4,164 ms | 4,164 ms |
| New document with populated HTTP cache | 11 | 258 ms | 276 ms | 434 ms | 434 ms |
| Parsed-memory hits | 52 | 173 ms | 184 ms | 188 ms | 189 ms |
| External probes including the local stage | 5 | 1,013 ms | 1,457 ms | 2,268 ms | 2,268 ms |

- The exact lookup started its first dictionary request at a median of 122 ms with an initialized engine. Source inspection identified the 120 ms selection debounce. The panel reached 50% opacity around 184 ms and settled around 350 ms on parsed-cache hits.
- A completely cold lookup of `computer` took 1,848 ms. Its three partition requests started at 666, 1,434 and 1,434 ms after selection. The latter two tested speculative stems. The benchmark captured JavaScript requests before and during lookup. Across the 11 local cold samples, first dictionary fetch began at a median of 666 ms. Qwik startup and JavaScript transfer contributed to this delay.
- Baseline partition responses used Brotli and `Cache-Control: public, max-age=0, must-revalidate`. The median encoded body for exact lookups was 31,497 bytes. The median request-to-first-byte delay in that group was 607 ms. The repeat-document sample saw 15 HTTP 304 responses for 11 local lookups. On cold navigations, median DNS, connection including TLS, and TLS timings were 11, 306 and 192 ms.
- Instrumented JSON parses were sub-millisecond at the median and about 1.5 ms at P95. A separate CPU probe across 60 original and 60 optimized partitions measured median JSON parse time of 0.471 ms and 0.084 ms, schema validation of 0.077 ms and 0.011 ms, placement validation of 0.101 ms and 0.018 ms, and regular candidate generation of 0.001 ms on both versions. The long delays occurred around asset and chunk fetching.
- The generator pins all routing parameters in the JavaScript. The extra requests in the baseline resolved lexical candidates.

## Implementation decisions

- The new version moves exact, explicit and alias resolution into the selected partition. The full dictionary remains available for arbitrary lookups. Unindexed inflections may fetch their candidate bases in parallel after the first miss.
- Versioned immutable HTTP responses allow cache reuse across documents. The parsed cache stays bounded. The browser performs no persistent query or external-result storage and it downloads dictionary data on demand.
- The panel opens without an entrance animation. The selection watcher runs at pointer release and briefly coalesces keyboard and touch selection events. Definitions render in the panel's own component.
- Extracting and packing exact entries for words on the original About Me page produced about 127 KiB gzip and covered 9 of the 53 local exact words in the benchmark. A whole-site pack was about 460 KiB gzip and covered 19 of 53. These estimates exclude inflection targets and use text from the static output. The shards serve broader input with a smaller per-lookup transfer. They also avoid an idle download that could contend with the page or consume mobile data.

## Phase 5 predictive preparation

The Phase 4 comparison point is commit `9cb2d1adce0f35c2933a3190c5ca288b7c2a6e44`, preview `https://13760023.xensenx.pages.dev`. The format-2 authoritative shards and data version remain unchanged.

The static build automatically extracts candidates from public page content, resolves indexed keys and productive morphology against the checked-in shards, and writes shared content-addressed packs into `dist/assets/dictionary/<version>/predictive/`. Each normalized key belongs to one pack. Related lexical entries retain their original identifiers and notices. Records proving the absence of a productive form or candidate base preserve the existing lookup precedence. The browser accepts these records only with the matching data version and validates their structure and relation targets. Missing, rejected and unavailable acceleration resources fall through to the authoritative lookup.

Route plans describe which shared packs can help with a document's vocabulary. The browser requests a pack only when incremental discovery encounters an eligible public candidate. Two- and three-word phrases are considered alongside individual words, and Unicode normalization and morphology use the existing engine. Forms, inputs, editable regions, hidden elements, the dictionary panel and explicitly marked private regions are excluded. Dynamic content is discovered through a bounded mutation observer. The initial traversal is limited to 16,000 lexical candidates and 32,000 DOM nodes per route. Documents can exceed these limits and still use on-demand lookup anywhere.

Packing by page membership avoids copying the same key into independent route bundles. The generator first groups identical memberships, then merges groups when the weighted cost of extra bytes is justified by a saved request. Smaller documents receive a higher overfetch penalty. Packs are limited to 64 KiB decoded, plans to 32 KiB and 32 pack references. Generation is deterministic, with a 2,048-pack ceiling and a check against the available portion of the Cloudflare Pages Free plan file allowance. Large or unrepresented vocabularies can use the existing shards. The build requires the project's existing Node toolchain and checked-in dictionary assets.

The scheduler waits until the document load event and an idle scheduling opportunity. It uses up to two low-priority background requests on suitable connections and one on slower connections. It stops launching speculative requests while an explicit lookup is active, and pauses or aborts its own subscriptions when hidden, offline or restricted by data-saving preferences. Same-origin navigation intent releases speculative subscriptions before the router retrieves the next document. A route can reserve up to 1 MiB of lexical data plus a 32 KiB plan, with a total limit of 28 requests and at most six fallback shard requests. A per-tab 4 MiB token bucket replenishes at 16 KiB per second. Three consecutive background failures suspend further work until a network-policy change or another route. Every route releases its scheduler, listeners and pending subscriptions on exit.

The parsed cache contains up to 48 authoritative shards and 32 shared packs, with separate LRU eviction and a key-to-pack index cleaned on eviction. Up to eight small route plans are retained in browser memory. The combined maximum serialized payload for the two lexical caches is about 3.74 MiB, before parsed-object overhead. All static dictionary data uses the existing versioned immutable HTTP cache rule. Route plans revalidate between documents. Actual heap usage and cache reuse are measured separately. No query history or private input is persisted. A foreground lookup shares an in-flight resource, with an authoritative-shard race after a 200 ms stall on a predictive pack. External dictionary code is initialized only if an authorized lookup reaches the external fallback.

The original page pack estimates were useful transfer baselines, but broad benchmark-word coverage does not describe page reading. The generator now reports distinct single-word candidates, locally resolved singles and phrases, complete resolution coverage, pack count, decoded size and gzip estimates for each automatically discovered document. Shared packs trade some overfetch for deduplication across routes. The scheduler deliberately bounds full-page coverage on large documents and constrained connections.

Offline evaluation of the final static build used complete resolution candidates, including the extra keys needed for unindexed inflections. Gzip figures in the table exclude the small plan and use the same compression tool for each approach.

| Page | Locally resolved queries | Required normalized keys | Existing shards | Shard gzip | Independent bundle gzip | Shared packs | Shared pack gzip |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Home | 79 | 82 | 81 | 426,036 B | 30,846 B | 5 | 52,098 B |
| About Me | 380 | 429 | 409 | 2,193,515 B | 179,707 B | 24 | 267,437 B |

All generated plans collectively reference 60 unique packs containing 2,039 distinct lookup keys. The unique pack bodies total 2,812,789 decoded bytes and 717,453 gzip bytes. Independent bundles for the equivalent planned keys total 1,210,510 gzip bytes across the 14 routes. Fetching every shared pack independently on every route would transfer 1,984,386 gzip bytes. Reuse depends on the parsed and HTTP caches surviving navigation. Shared key packing substantially reduces the request and transfer cost of preparing the authoritative shards, and independent bundles would be cheaper for a first isolated page visit. The selected approach limits identifier duplication and supports progressive shared caching. Some related entry payloads still appear in multiple packs (2,530 occurrences for 2,378 lexical identifiers).

Run the targeted Phase 5 measurement and route navigation measurement against the verified preview. The optional slow network profile adds 300 ms latency, 1.5 Mbps download and 500 Kbps upload. These are CDP simulations on top of the real network connection.

```powershell
node scripts/benchmark-dictionary.mjs <preview-url> phase5.json predictive
node scripts/benchmark-dictionary.mjs <preview-url> navigation.json navigation
node scripts/benchmark-dictionary.mjs <preview-url> active.json active
$env:DICTIONARY_DISABLE_PREFETCH = '1'
node scripts/benchmark-dictionary.mjs <preview-url> navigation-control.json navigation
Remove-Item Env:DICTIONARY_DISABLE_PREFETCH
$env:DICTIONARY_NETWORK_PROFILE = 'slow'
node scripts/benchmark-dictionary.mjs <preview-url> slow.json predictive
Remove-Item Env:DICTIONARY_NETWORK_PROFILE
```

Validation commands include `npx tsc --noEmit`, `python scripts/build-dictionary-runtime.py --check`, `node scripts/test-dictionary.mjs`, `npm run build`, `node scripts/test-dictionary-predictive.mjs`, and `node scripts/test-dictionary-browser.mjs --live`. The predictive tests compare each generated key and relation with the authoritative partition, verify subscriber cancellation and eviction, and create temporary fixtures with hundreds of pages and a 100,000-word document. The browser smoke suite exercises the real panel and a separate synthetic scheduler fixture. The fixtures are never emitted as website pages.
