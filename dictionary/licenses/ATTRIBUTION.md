# Dictionary data attribution

The canonical dictionary includes Open English WordNet 2026+ (`2026-edition`), derived from Princeton WordNet and developed by the Open English WordNet team.

- Open English WordNet team, copyright 2019–present and 2026 edition. [Project](https://github.com/globalwordnet/english-wordnet) · [2026 release](https://github.com/globalwordnet/english-wordnet/releases/tag/2026-edition) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- Princeton University, WordNet 3.1, copyright 2011. [Princeton WordNet license](https://wordnet.princeton.edu/license-and-commercial-use)

The upstream release license and WordNet notice are preserved verbatim as `LICENSE.md` and `WNDB_License.txt` in this directory. `CC-BY-4.0.txt` is the official Creative Commons legal code. The source URLs are pinned in `../source.json` and their SHA-256 hashes are recorded in the processed manifest.

Suggested citation for the upstream resource: John P. McCrae, Alexandre Rademaker, Francis Bond, Ewa Rudnicka and Christiane Fellbaum (2019), *English WordNet 2019 – An Open-Source WordNet for English*, Global WordNet Conference 2019. The processed data specifically uses the 2026+ release.

## Modifications

The xensenx preprocessing pipeline consolidates the JSON files, preserves spelling and sense order, derives lexical entry identifiers and Unicode lookup keys, resolves each sense's synset and antonym targets, expands definitions and attributed examples into word-oriented records, removes the exact queried headword from its synonym list, and indexes explicitly supplied forms. Original synsets, other sense relationships and verb frames are retained. Independently maintained custom vocabulary is marked with `origin: "custom"` and has its own sources. WordNet-derived records have `origin: "wordnet"`.

When browser assets are prepared, distribute this attribution and the three license documents alongside those assets, retain the original notices and disclaimers, and indicate that the dataset has been adapted. Do not apply restrictive website license terms to the WordNet-derived data. The website's root `LICENSE` governs its own material separately. Custom vocabulary and its referenced project descriptions are distinct from the WordNet release. The site owner can establish the custom vocabulary's distribution terms before publication.
