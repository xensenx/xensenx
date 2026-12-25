# Canonical dictionary preparation

Open English WordNet 2026+ and independently maintained custom vocabulary form the canonical dictionary outside the Vite `public/` directory. The browser-serving generator publishes versioned assets under `public/assets/dictionary/`; production deployment continues to use the project's existing `dist/` output. The website is source-available under its existing PolyForm Internal Use License, with independently licensed lexical data.

## Reproduce and validate

Run from the project root with Python 3.14 and Node.js 22.18 or later. The implementation was developed using Python 3.14.7, Unicode 16.0.0 and Node.js 24. Identical inputs, pipeline version, Unicode tables and zlib version produce identical output.

```powershell
python scripts/preprocess-wordnet.py
python scripts/preprocess-wordnet.py --check
python scripts/build-dictionary-runtime.py
python scripts/build-dictionary-runtime.py --check
node --test scripts/test-dictionary.mjs
npm run build
node scripts/test-dictionary-browser.mjs
```

The script verifies the archive SHA-256 and ZIP CRC, reads JSON members directly, validates the source schema and references, and compares the resulting lexical records and indexes against the inputs. It writes validated output in temporary storage, publishes the four data files and writes the manifest last. Its checksum inventory detects an incomplete update. `--check` regenerates temporary data and checks all five existing files by SHA-256 without changing them. Processing time is printed to the console and excluded from the reproducible manifest.

The targeted browser smoke test uses an installed Chromium browser and a temporary profile to serve the built site over a loopback HTTP server. The default browser path is Chrome on Windows; set `DICTIONARY_BROWSER_PATH` for another Chromium executable. Add `--live` to the browser command to include a real public-word FreeDictionaryAPI.com request. Editable-content and failure tests use controlled responses; the contact validation test never sends a message.

The original archive remains in the project root. The pipeline uses `source.json` for release identity, the official asset URLs, checksum, expected source counts and license URLs. For a future release, review its schema, update the archive and pinned metadata, preserve the custom IDs and repeat the two commands. Update licensing documents and the format version when applicable. The pipeline rejects unknown record fields and failed references rather than silently omitting data.

Within `dictionary/`, the Git ignore rules cover `processed/` and temporary `.preprocess-*` directories. The archive, custom vocabulary, preparation script, documentation and notices can be tracked normally. The canonical output is reproducible locally and can be regenerated from these inputs. Keep the archive, canonical dataset and temporary files outside `public/` and out of the browser bundle.

## Canonical files

| File | Contents |
|---|---|
| `processed/lexicon.json` | Object keyed by original, case-sensitive headword. Each value is an array of lexical entries with complete, enriched senses. |
| `processed/synsets.json` | Complete original synset records keyed by their stable IDs, including members, original definitions and examples, ILI, Wikidata, source information and semantic relations. |
| `processed/frames.json` | Verb frame definitions keyed by the original frame identifiers. |
| `processed/lookup-index.json` | Three independent normalized-key indexes for headwords, explicit forms and custom aliases. |
| `processed/manifest.json` | Format version, input hashes, provenance, output hashes and measured size, coverage and integrity statistics. It also includes representative lookup results. |

The word-oriented records duplicate synset definitions/examples deliberately, so later preparation may retrieve a complete sense from its lexical entry. Synsets retain all original metadata for analysis and future processing. This is a canonical format, with no browser partitioning or storage policy yet.

For this release, the manifest counts 120,585 original synset definition strings and 50,168 original synset example records. Expanding shared synsets produces 212,738 WordNet definition occurrences and 104,981 WordNet example occurrences across senses, prior to adding custom entries. These are different counting units. The generated counts do not represent newly authored WordNet definitions or examples.

### Lexical entry and sense schema

This is an excerpt for `write`. It shows one of its original senses and only the relevant metadata. The actual output includes every sense and all its metadata.

```json
{
  "write": [
    {
      "id": "wn:write:v",
      "origin": "wordnet",
      "sourceKey": "v",
      "partOfSpeech": "v",
      "forms": ["written", "wrote"],
      "pronunciations": [{"value": "ɹaɪt"}],
      "senses": [
        {
          "id": "write%2:36:00::",
          "synsetId": "01702148-v",
          "partOfSpeech": "v",
          "definitions": ["produce a literary work"],
          "examples": ["She composed a poem", "He wrote four novels"],
          "synonyms": ["compose", "pen", "indite"],
          "antonyms": [],
          "metadata": {
            "derivation": ["writer%1:18:00::", "writing%1:04:02::"],
            "subcat": ["vtai"]
          }
        }
      ]
    }
  ]
}
```

WordNet sense and synset identifiers are retained exactly. The lexical entry ID is derived from `wn:` followed by the percent-encoded exact headword, `:`, then the source POS/homonym key (for example, `n-1`). The source separates adjective satellites (`s`) at the synset/sense level while using adjective (`a`) lexical entries. Synonyms are exact co-members of a sense's synset with the exact headword omitted. Case-distinct members are retained. Explicit antonyms carry `senseId`, resolved `headword`, `entryId`, `partOfSpeech` and `synsetId`. Definitions and examples retain source ordering and strings verbatim, including example objects containing `text` and `source`. All other sense fields are retained in `metadata`.

Alternative spellings can occur as separately indexed headwords in shared synsets, and explicit form strings can also encode spelling variants. The source does not uniformly label form types or synonym subtypes. Preserve the original forms and sense-specific spelling/domain relationships without assigning every co-member an alternate-spelling label. The source JSON's `exemplifies` sense relation contains 6,678 synset IDs and 16 legacy sense-key references. Both target types resolve and are kept unchanged.

### Normalization contract

`normalize()` in the pipeline defines the precise contract:

1. Normalize text to Unicode NFC.
2. Map U+2018, U+2019, U+02BC and U+FF07 to the straight apostrophe. Map U+2010 and U+2011 to ASCII hyphen.
3. Map U+2012, U+2013 and U+2014 to ASCII hyphen only when immediately between word characters (Python Unicode `\w`). Spaced sentence dashes and mathematical minus signs are preserved.
4. Trim and collapse runs of Unicode whitespace (Python `str.split()` semantics) to a single ordinary space.
5. Apply Unicode case folding and NFC again.

Original headwords and lexical text are never normalized in place. This contract retains digits, accents, punctuation and spaces. It accepts multiword expressions. The browser uses the generated Unicode case-fold table and Python-compatible whitespace normalization in `src/dictionary/normalize.ts`.

A normalized key maps to all original spellings. For example, `sen` maps to `Sen` (custom pen name) and `sen` (WordNet currency sense). Likewise `post` retains `Post` and `post`. Source entries appear before custom entries within an identical original spelling; source POS/homonym keys and stable custom IDs determine their ordering. At lookup time, prefer literal case-sensitive matches, then the remaining normalized matches, and offer alias and explicit-form candidates with their relationship labels. Always preserve independent meanings and all candidates in each group. Custom entries add senses; they cannot overwrite WordNet records or identifiers.

Explicit forms and aliases map to lists of `{surface, headword, entryId}` objects, keeping the exact form and target lexical entry. `wrote` maps to the verb `write`, whereas `written` and `running` also have independent entries. Ambiguous forms keep every candidate. Regular forms such as `posts`, `models`, `recognises` and `digitized` resolve using the runtime POS-aware morphology resolver. The canonical data retains the relevant base entries (`post`, `model`, `recognise`, `digitize`); regular candidates are validated at lookup time and distinctly labelled.

## Custom vocabulary

Edit `custom-vocabulary.json`. `schemaVersion` is `1` and `entries` is a list. The following fields are validated:

| Field | Required | Meaning |
|---|---|---|
| `id` | Yes | Stable unique `custom:<slug>` lexical ID. |
| `headword` | Yes | Original spelling and capitalization. |
| `partOfSpeech` | Yes | `n`, `v`, `a`, `s` or `r`. |
| `properNoun` | No | Boolean proper-name indicator. |
| `forms` | No | Explicitly supplied inflected forms. |
| `aliases` | No | Equivalent lookup expressions or abbreviations. |
| `pronunciations` | No | List of `{value, variety?}` pronunciation objects. |
| `senses` | Yes | Nonempty list of separately identified meanings. |

Each sense requires `id` (the lexical ID followed by `:<sense-slug>`), a nonempty `definitions` string array and a nonempty `sources` string array. Optional `examples` accepts strings or `{text, source}` objects, `synonyms` accepts strings, and `antonyms` accepts `{headword, senseId?}` objects. If `senseId` is supplied, it must resolve to the stated headword in WordNet or custom vocabulary. A text-only antonym has no manufactured identifier. Custom senses use `synsetId: null` and retain their source provenance.

The initial vocabulary adds the absent terms OCR, vectorization, cybersecurity, self-taught, xensenx, WebXReader, VectorQuo, Secure Smart Sync, Goblect and Digital Document Reconstruction, plus a separate proper-name sense for Sen. DDR is an alias for the project-specific Digital Document Reconstruction meaning and OCR is indexed under its full expansion too. `vectorisation` and `cyber security` are spelling aliases. The graphical sense of vectorization is supported by the site's VectorQuo research note. The `self-taught` entry includes person and acquired-skill senses. WordNet's `self-educated` has a related meaning and remains independently available.

The project descriptions for WebXReader and Goblect use their official project repository/site. Goblect is described as the current client-side security and cryptography toolkit. Neither Gob-Goblet nor Gob-Goblect is a dictionary alias. The official site gives the IPA for xensenx (`ˈsɛnˌsɛn`); other brand pronunciations and the pen name's pronunciation have been left absent for author review. Sen Kosh is deliberately absent. DDR's other possible expansions and vectorization's non-graphics meanings remain possible future custom additions.

## Browser assets and lookup

`scripts/build-dictionary-runtime.py` verifies all canonical file hashes and generates compact JSON partitions using the FNV-1a 32-bit hash of normalized UTF-8 keys. It starts with 4,096 partitions and enforces a 64 KiB decoded limit. Each partition contains its headword records and the full lexical entries needed to resolve its explicit forms, aliases and known regular forms of indexed words. Entries referenced by several records in a partition are included once. The generator uses the browser's morphology rules to identify compatible base entries. Full definitions, pronunciations, examples, synonyms and sense-specific antonyms survive projection. Canonical-only semantic metadata remains outside `public/`. The static build uses the checked-in assets. `runtime-report.json` inventories their contents, checksums and compression measurements. `src/dictionary/generated.ts` pins the version, partition count and Unicode case-fold table.

Versioned, same-origin partitions use a one-year immutable browser cache and a 48-partition parsed LRU. The runtime validates bounded JSON responses and deduplicates simultaneous requests. Each request times out after eight seconds. A superseded selection stops additional local requests while any shared download finishes. Unindexed regular inflections can require a second group of parallel requests for compatible base entries. The panel displays available results while any other candidates finish. Exact spelling and capitalization rank first, and site vocabulary and the local grammar supplement receive priority among equivalent matches. The panel identifies derived base words and provides all senses in expandable lexical groups.

`grammar-vocabulary.json` provides selected high-frequency grammatical senses absent from WordNet, including senses of words such as `it` with capitalized WordNet homographs. These glosses are adapted from English Wiktionary under CC BY-SA 4.0. Each result links to its entry and license, and the runtime report counts the supplement separately from the canonical corpus. See [Wikimedia’s terms of use](https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use).

## External fallback, privacy and licensing

Local custom vocabulary and WordNet take precedence. If the local search completes without any definitions, FreeDictionaryAPI.com is the sole external fallback. The [official API documentation](https://freedictionaryapi.com/) and [OpenAPI specification](https://freedictionaryapi.com/api/v1/openapi.json) specify `GET https://freedictionaryapi.com/api/v1/entries/en/{word}`, no authentication, CORS, 1,000 requests per hour per IP resetting hourly UTC, and HTTP 429 when exceeded. Live public test queries on 25 December 2026 confirmed the CORS response for xensenx.dev and 200 responses with empty `entries` for absent words. Its schema provides senses, nested subsenses, pronunciation variants, examples, attributed quotations, and entry- or sense-specific synonyms and antonyms. Etymology is not currently documented; the panel displays an etymology only when the service supplies it in a supported format. Requests use encoded path segments, omit credentials and referrers, and reject redirects.

The API serves Wiktionary data under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); each successful external result visibly links to both its returned Wiktionary source and FreeDictionaryAPI.com, identifies the license and indicates adaptation for display. External data remains separate from WordNet and the site's PolyForm license. Successful external responses are retained only in a bounded, in-memory 24-entry cache for ten minutes. The client rejects non-JSON or malformed responses and responses larger than 1 MiB, treats 200 empty entries/404 as missing, handles 429 using Retry-After when available or the next UTC hour, and uses an eight-second timeout. Abandoned external subscriptions abort the network request when no subscriber remains. External lookups try the selected capitalization first; only a confirmed miss triggers a lowercase retry. This preserves distinct Wiktionary senses such as `Polish` and `polish` while resolving words capitalized at the start of a sentence. The editable-selection consent covers this casing-only retry.

Automatic external fallback is available for selections of public lexical text and explicit manual searches. A manual search launched from the xensenx menu uses the same dictionary panel and discloses the third-party request before submission. Selections in user-editable content require explicit approval, including resubmission or editing in the lookup field while that panel is open. Contact identity fields, password/email/phone/URL-like content and selections crossing editable boundaries are ineligible for external lookup. The service receives only short lexical queries. Local lookup remains available in the contact editor.

## Data safety

- JSON lexical content is untrusted display text even after schema validation. It is read with a strict JSON parser and no executable members are accepted from the ZIP. Do not interpret definitions/examples as HTML, interpolate them into script tags, or execute link-like text; use text rendering and the site's existing safe event mechanisms.
- Local runtime data covers the complete dictionary, including arbitrary selected text and multiword expressions. See [the preview performance baseline](performance.md) for the benchmark procedure.
- Preserve `licenses/ATTRIBUTION.md`, `licenses/LICENSE.md`, `licenses/WNDB_License.txt` and `licenses/CC-BY-4.0.txt` beside any published dictionary representation. See [attribution](licenses/ATTRIBUTION.md) for the source and adaptations. The website license remains separate.
