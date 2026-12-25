#!/usr/bin/env python3
"""Generate complete, versioned browser dictionary partitions from canonical data."""

import argparse
import hashlib
import json
from pathlib import Path
import time
import unicodedata
import zlib


ROOT = Path(__file__).resolve().parent.parent
DICTIONARY = ROOT / "dictionary"
CANONICAL = DICTIONARY / "processed"
PUBLIC = ROOT / "public" / "assets" / "dictionary"
GENERATED = ROOT / "src" / "dictionary" / "generated.ts"
REPORT = DICTIONARY / "runtime-report.json"
TARGET_BYTES = 192 * 1024
FORMAT_VERSION = 1
LICENSE_FILES = ("ATTRIBUTION.md", "LICENSE.md", "WNDB_License.txt", "CC-BY-4.0.txt")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def encode(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode("utf-8")


def digest(data):
    return hashlib.sha256(data).hexdigest()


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
    all_entries = set()
    indexed_words = set()
    for normalized, headwords in index["headwords"].items():
        entries = []
        for word in headwords:
            require(word not in indexed_words, f"Duplicate indexed headword: {word}")
            indexed_words.add(word)
            for entry in lexicon[word]:
                require(entry["id"] not in all_entries, f"Duplicate entry {entry['id']}")
                all_entries.add(entry["id"])
                record = browser_entry(word, entry)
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

    # Serialize each record once, then select the smallest uniform power-of-two
    # partition count that meets the byte target. The key hash is stable in JS.
    encoded = {key: encode(key).rstrip(b"\n") + b":" + encode(value).rstrip(b"\n") for key, value in sorted(records.items())}
    count = 256
    while True:
        sizes = [3] * count
        for key, value in encoded.items():
            sizes[bucket_for(key, count)] += len(value) + 1
        if max(sizes) <= TARGET_BYTES:
            break
        count *= 2
        require(count <= 8192, "Partition byte target cannot be met within the Pages file budget")
    buckets = [[] for _ in range(count)]
    for key, value in encoded.items():
        buckets[bucket_for(key, count)].append(value)

    license_data = {name: (DICTIONARY / "licenses" / name).read_bytes() for name in LICENSE_FILES}
    casefold = {chr(i): chr(i).casefold() for i in range(0x110000) if chr(i) != chr(i).casefold()}
    version = digest(encode({"format": FORMAT_VERSION, "canonical": digest(manifest_bytes), "generator": digest(Path(__file__).read_bytes()),
                             "licenses": {name: digest(value) for name, value in license_data.items()}, "casefold": casefold}))[:16]
    destination = PUBLIC / version
    max_bytes = 0
    files = {}
    seen_keys = set()
    for number, bucket in enumerate(buckets):
        name = f"{number:04d}.json"
        data = b"{" + b",".join(bucket) + b"}\n"
        decoded = json.loads(data)
        require(all(bucket_for(key, count) == number and records[key] == value for key, value in decoded.items()), f"Invalid partition {name}")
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
              "counts": {**counts, "normalizedHeadwordKeys": len(index["headwords"]), "lookupKeys": len(records)},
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
