#!/usr/bin/env python3
"""Generate complete, versioned browser dictionary partitions from canonical data."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import time
import unicodedata
from urllib.parse import quote
import zlib


ROOT = Path(__file__).resolve().parent.parent
DICTIONARY = ROOT / "dictionary"
CANONICAL = DICTIONARY / "processed"
PUBLIC = ROOT / "public" / "assets" / "dictionary"
GENERATED = ROOT / "src" / "dictionary" / "generated.ts"
REPORT = DICTIONARY / "runtime-report.json"
TARGET_BYTES = 64 * 1024
FORMAT_VERSION = 2
MORPHOLOGY_INDEX = ROOT / "scripts" / "index-dictionary-morphology.mjs"
MORPHOLOGY_RULES = ROOT / "src" / "dictionary" / "morphology.ts"
LICENSE_FILES = ("ATTRIBUTION.md", "LICENSE.md", "WNDB_License.txt", "CC-BY-4.0.txt")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def encode(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode("utf-8")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def source_digest(path):
    # Source identity should survive the platform's Git line-ending conversion.
    return digest(path.read_text(encoding="utf-8").encode("utf-8"))


def read_verified(path, expected):
    data = path.read_bytes()
    require(digest(data) == expected, f"Checksum mismatch: {path}")
    return data


def bucket_for(word, count):
    value = 2166136261
    for byte in word.encode("utf-8"):
        value = ((value ^ byte) * 16777619) & 0xffffffff
    return value & (count - 1)


def browser_entry(word, entry):
    senses = []
    for sense in entry["senses"]:
        record = {name: sense[name] for name in ("id", "partOfSpeech", "definitions", "examples", "synonyms")}
        record["antonyms"] = [
            {name: target[name] for name in ("headword", "senseId") if name in target}
            for target in sense["antonyms"]
        ]
        if sense.get("sources"):
            record["sources"] = sense["sources"]
        senses.append(record)
    return {"id": entry["id"], "headword": word, "origin": entry["origin"],
            "partOfSpeech": entry["partOfSpeech"], "pronunciations": entry["pronunciations"], "senses": senses}


def add_grammar(records, payload):
    data = json.loads(payload)
    attribution = data["attribution"]
    require(attribution["licenseUrl"] == "https://creativecommons.org/licenses/by-sa/4.0/", "Invalid grammar license")
    require(attribution["sourceEntryTemplate"] == "https://en.wiktionary.org/wiki/{word}#English", "Invalid grammar source")
    ids = set()
    for item in data["entries"]:
        word = item["word"]
        pos = item["partOfSpeech"]
        require(word.isascii() and word.isalpha(), f"Invalid grammar headword: {word}")
        require(pos in ("Article", "Conjunction", "Determiner", "Particle", "Preposition", "Pronoun"), f"Invalid grammar part of speech: {pos}")
        definitions = item["definitions"]
        require(isinstance(definitions, list) and definitions and all(isinstance(value, str) and value.strip() for value in definitions),
                f"Invalid grammar definitions: {word}")
        key = word.casefold()
        entry_id = f"grammar:{key}:{pos.lower()}"
        require(entry_id not in ids, f"Duplicate grammar entry: {entry_id}")
        ids.add(entry_id)
        entry = {"id": entry_id, "headword": word, "partOfSpeech": pos, "origin": "grammar", "pronunciations": [],
                 "sourceUrl": attribution["sourceEntryTemplate"].format(word=quote(word)),
                 "senses": [{"id": f"{entry_id}:{number}", "partOfSpeech": pos, "definitions": [definition],
                             "examples": [], "synonyms": [], "antonyms": []}
                            for number, definition in enumerate(definitions, 1)]}
        records.setdefault(key, {}).setdefault("entries", []).append(entry)
    return {"headwords": len({item["word"] for item in data["entries"]}), "entries": len(ids),
            "senses": sum(len(item["definitions"]) for item in data["entries"])}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Verify existing runtime outputs against a deterministic regeneration")
    args = parser.parse_args()
    started = time.perf_counter()
    manifest_bytes = (CANONICAL / "manifest.json").read_bytes()
    manifest = json.loads(manifest_bytes)
    require(manifest["formatVersion"] == 1, "Unsupported canonical format")
    require(manifest["statistics"]["unresolvedReferences"] == 0, "Canonical references are unresolved")
    require(manifest["unicodeVersion"] == unicodedata.unidata_version, "Use the canonical preprocessing Unicode version")
    source = manifest["source"]
    require(source == json.loads((DICTIONARY / "source.json").read_bytes()), "Canonical source manifest is stale")
    read_verified(ROOT / source["archive"], source["sha256"])
    read_verified(DICTIONARY / "custom-vocabulary.json", manifest["customVocabularySha256"])
    for name in ("synsets.json", "frames.json"):
        read_verified(CANONICAL / name, manifest["files"][name]["sha256"])
    lexicon = json.loads(read_verified(CANONICAL / "lexicon.json", manifest["files"]["lexicon.json"]["sha256"]))
    index = json.loads(read_verified(CANONICAL / "lookup-index.json", manifest["files"]["lookup-index.json"]["sha256"]))
    require(not any(alias in index["aliases"] for alias in ("gob-goblet", "gob-goblect", "sen kosh")), "Prohibited custom alias")
    require("sen kosh" not in index["headwords"], "Provisional name must not be present")

    records = {}
    counts = {"headwords": 0, "lexicalEntries": 0, "senses": 0, "definitions": 0, "examples": 0,
              "synonyms": 0, "antonyms": 0, "pronunciations": 0, "forms": 0, "aliases": 0}
    all_entries = {}
    indexed_words = set()
    for normalized, headwords in index["headwords"].items():
        entries = []
        for word in headwords:
            require(word not in indexed_words, f"Duplicate indexed headword: {word}")
            indexed_words.add(word)
            for entry in lexicon[word]:
                require(entry["id"] not in all_entries, f"Duplicate entry {entry['id']}")
                record = browser_entry(word, entry)
                all_entries[entry["id"]] = record
                entries.append(record)
                counts["lexicalEntries"] += 1
                counts["pronunciations"] += len(record["pronunciations"])
                for sense in record["senses"]:
                    counts["senses"] += 1
                    for field in ("definitions", "examples", "synonyms", "antonyms"):
                        counts[field] += len(sense[field])
        records[normalized] = {"entries": entries}
    require(indexed_words == lexicon.keys(), "Headword coverage mismatch")
    counts["headwords"] = len(indexed_words)
    for field in ("forms", "aliases"):
        for normalized, mappings in index[field].items():
            for mapping in mappings:
                require(mapping["entryId"] in all_entries and any(entry["id"] == mapping["entryId"] for entry in lexicon[mapping["headword"]]), f"Invalid {field} target {mapping}")
            records.setdefault(normalized, {})[field] = mappings
            counts[field] += len(mappings)
    canonical = manifest["statistics"]["total"]
    expected = {"headwords": canonical["headwords"], "lexicalEntries": canonical["lexicalEntries"], "senses": canonical["senses"],
                "definitions": canonical["definitionOccurrences"], "examples": canonical["exampleOccurrences"],
                "synonyms": canonical["synonymRelationships"], "antonyms": canonical["antonymRelationships"],
                "pronunciations": canonical["pronunciationValues"], "forms": manifest["statistics"]["indexes"]["formMappings"],
                "aliases": manifest["statistics"]["indexes"]["aliasMappings"]}
    require(counts == expected, f"Runtime content accounting mismatch: {counts} != {expected}")

    # Exact words need no speculative stem fetches. Only compatible bases are
    # attached, with source-declared aliases/forms taking priority as before.
    stems = {key: [[entry["id"], entry["partOfSpeech"]] for entry in record.get("entries", [])]
             for key, record in records.items()}
    resolved = json.loads(subprocess.run(["node", str(MORPHOLOGY_INDEX)], input=encode(stems),
                                         stdout=subprocess.PIPE, check=True).stdout)
    grammar_data = (DICTIONARY / "grammar-vocabulary.json").read_bytes()
    grammar_counts = add_grammar(records, grammar_data)
    targets = {}
    for key, record in records.items():
        references = [item["entryId"] for field in ("aliases", "forms") for item in record.get(field, [])]
        if not references and key in resolved:
            record["regular"] = resolved[key]
            references.extend(record["regular"])
        if references:
            targets[key] = tuple(dict.fromkeys(references))

    # Small partitions bound individual transfers. Within a partition keep one
    # full copy per referenced entry, so aliases and irregular forms need one fetch.
    def pair(key, value):
        return encode(key).rstrip(b"\n") + b":" + encode(value).rstrip(b"\n")

    encoded = {key: pair(key, value) for key, value in sorted(records.items())}
    encoded_targets = {entry_id: pair(entry_id, all_entries[entry_id])
                       for entry_id in {item for ids in targets.values() for item in ids}}
    count = 4096
    while True:
        buckets = [[] for _ in range(count)]
        related = [set() for _ in range(count)]
        for key, value in encoded.items():
            number = bucket_for(key, count)
            buckets[number].append(value)
            related[number].update(targets.get(key, ()))
        asset_data = [
            b'{"records":{' + b",".join(bucket) + b'},"related":{' +
            b",".join(encoded_targets[item] for item in sorted(related[number])) + b"}}\n"
            for number, bucket in enumerate(buckets)
        ]
        if max(map(len, asset_data)) <= TARGET_BYTES:
            break
        count *= 2
        require(count <= 8192, "Partition byte target cannot be met within the Pages file budget")
    license_data = {name: (DICTIONARY / "licenses" / name).read_bytes() for name in LICENSE_FILES}
    casefold = {chr(i): chr(i).casefold() for i in range(0x110000) if chr(i) != chr(i).casefold()}
    version = digest(encode({"format": FORMAT_VERSION, "canonical": digest(manifest_bytes), "generator": source_digest(Path(__file__)),
                             "licenses": {name: digest(value) for name, value in license_data.items()}, "casefold": casefold,
                             "grammar": digest(grammar_data), "regularIndex": source_digest(MORPHOLOGY_INDEX),
                             "regularRules": source_digest(MORPHOLOGY_RULES)}))[:16]
    destination = PUBLIC / version
    max_bytes = 0
    files = {}
    seen_keys = set()
    for number, data in enumerate(asset_data):
        name = f"{number:04d}.json"
        payload = json.loads(data)
        decoded = payload["records"]
        require(all(bucket_for(key, count) == number and records[key] == value for key, value in decoded.items()), f"Invalid partition {name}")
        require(payload["related"] == {item: all_entries[item] for key in decoded for item in targets.get(key, ())},
                f"Invalid related entries in {name}")
        require(seen_keys.isdisjoint(decoded), f"Duplicate keys in {name}")
        seen_keys.update(decoded)
        max_bytes = max(max_bytes, len(data))
        files[name] = data
    require(seen_keys == records.keys(), "Runtime partition key coverage mismatch")
    require(max_bytes <= TARGET_BYTES, "Partition size exceeds target")
    files.update(license_data)
    generated = (f"// Generated by scripts/build-dictionary-runtime.py; do not edit.\n"
                 f"export const DATA_VERSION = '{version}';\nexport const BUCKET_COUNT = {count};\n"
                 f"export const MAX_PARTITION_BYTES = {max_bytes};\n"
                 f"export const CASE_FOLD: Record<string, string> = {json.dumps(casefold, ensure_ascii=True, sort_keys=True, separators=(',', ':'))};\n").encode("utf-8")
    sizes = sorted(len(files[f"{number:04d}.json"]) for number in range(count))
    def gzip_size(data):
        compressor = zlib.compressobj(level=6, wbits=31)
        return len(compressor.compress(data)) + len(compressor.flush())
    report = {"formatVersion": FORMAT_VERSION, "version": version, "sourceManifestSha256": digest(manifest_bytes),
              "counts": {**counts, "normalizedHeadwordKeys": len(index["headwords"]),
                         "canonicalLookupKeys": len(set().union(*(value.keys() for value in index.values()))), "lookupKeys": len(records)},
              "grammar": grammar_counts, "inlineRelatedEntries": sum(map(len, related)),
              "partitions": {"count": count, "targetBytes": TARGET_BYTES, "minBytes": sizes[0], "medianBytes": sizes[count // 2],
                             "p90Bytes": sizes[int(count * .9) - 1], "maxBytes": max_bytes, "totalBytes": sum(sizes),
                             "gzipLevel6Bytes": sum(gzip_size(files[f"{number:04d}.json"]) for number in range(count))},
              "licenseBytes": sum(len(data) for data in license_data.values()), "generatedModuleBytes": len(generated),
              "assetCount": len(files), "files": {name: {"bytes": len(value), "sha256": digest(value)} for name, value in files.items()}}
    report_bytes = encode(report)
    if args.check:
        require(destination.is_dir() and {path.name for path in destination.iterdir()} == files.keys(), "Unexpected runtime file set")
        for name, data in files.items():
            read_verified(destination / name, digest(data))
        read_verified(GENERATED, digest(generated))
        read_verified(REPORT, digest(report_bytes))
        print("Runtime regeneration and all file checksums match.")
    else:
        # Version directories are immutable. A new data version publishes a new directory;
        # only switch the generated module after all resources exist.
        destination.mkdir(parents=True, exist_ok=True)
        require(not any(path.name not in files for path in destination.iterdir()), "Unexpected files in runtime version directory")
        for name, data in files.items():
            (destination / name).write_bytes(data)
        GENERATED.parent.mkdir(parents=True, exist_ok=True)
        GENERATED.write_bytes(generated)
        REPORT.write_bytes(report_bytes)
    print(json.dumps({key: value for key, value in report.items() if key != "files"}, indent=2))
    print(f"Completed in {time.perf_counter() - started:.2f} seconds.")


if __name__ == "__main__":
    main()
