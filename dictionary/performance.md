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
