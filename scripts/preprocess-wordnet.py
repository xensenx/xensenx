#!/usr/bin/env python3
"""Prepare the canonical dictionary from the pinned WordNet ZIP and custom vocabulary."""

import argparse
from collections import Counter, defaultdict
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import tempfile
import time
import unicodedata
from urllib.parse import quote
import zipfile
import zlib


ROOT = Path(__file__).resolve().parent.parent
DICTIONARY = ROOT / "dictionary"
OUTPUT = DICTIONARY / "processed"
FORMAT_VERSION = 1
POS = {"n", "v", "a", "s", "r"}
ENTRY_KEY = re.compile(r"[nvar](?:-[1-9][0-9]*)?\Z")
SYNSET_ID = re.compile(r"[0-9]{8}-[nvars]\Z")
SENSE_RELATIONS = {
    "agent", "also", "antonym", "body_part", "by_means_of", "derivation",
    "destination", "event", "instrument", "location", "material", "participle",
    "pertainym", "property", "result", "similar", "state", "undergoer", "uses", "vehicle",
}
SYNSET_RELATIONS = {
    "also", "attribute", "causes", "domain_region", "domain_topic", "entails",
    "exemplifies", "hypernym", "instance_hypernym", "mero_member", "mero_part",
    "mero_substance", "similar",
}
LEXICAL_FILES = {"lexicon.json", "synsets.json", "frames.json", "lookup-index.json", "manifest.json"}
REPRESENTATIVE = (
    "post", "posts", "science", "year", "running", "written", "write", "wrote",
    "model", "models", "computer", "encryption", "artificial intelligence", "recognises",
    "digitized", "OCR", "vectorization", "self-taught", "Sen", "xensenx", "DDR",
    "WebXReader", "Goblect", "Secure Smart Sync", "VectorQuo", "cybersecurity",
    "Digital Document Reconstruction",
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def normalize(text):
    """NFC, apostrophe equivalents, internal dashes, whitespace and Unicode casefold."""
    text = unicodedata.normalize("NFC", text)
    text = text.translate(str.maketrans("\u2018\u2019\u02bc\uff07\u2010\u2011", "''''--"))
    text = re.sub(r"(?<=\w)[\u2012\u2013\u2014](?=\w)", "-", text)
    return unicodedata.normalize("NFC", " ".join(text.split()).casefold())


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"Duplicate JSON key: {key!r}")
        result[key] = value
    return result


def invalid_constant(value):
    raise ValueError(f"Invalid JSON constant: {value}")


def read_json(stream):
    return json.load(stream, object_pairs_hook=unique_object, parse_constant=invalid_constant)


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def fields(record, required, optional, context):
    require(isinstance(record, dict), f"Expected object: {context}")
    require(required <= record.keys(), f"Missing fields in {context}: {required - record.keys()}")
    require(record.keys() <= required | optional, f"Unexpected fields in {context}: {record.keys() - required - optional}")


def text_value(value, context):
    require(isinstance(value, str) and bool(value.strip()), f"Expected nonempty text: {context}")
    require("\0" not in value, f"NUL character in {context}")


def text_list(values, context, nonempty=False):
    require(isinstance(values, list), f"Expected list: {context}")
    if nonempty:
        require(bool(values), f"Expected nonempty list: {context}")
    for value in values:
        text_value(value, context)


def check_examples(values, context):
    require(isinstance(values, list), f"Invalid examples: {context}")
    for example in values:
        if isinstance(example, str):
            text_value(example, context)
        else:
            fields(example, {"text", "source"}, set(), context)
            text_value(example["text"], context)
            text_value(example["source"], context)


def check_pronunciations(values, context):
    require(isinstance(values, list), f"Invalid pronunciations: {context}")
    for pronunciation in values:
        fields(pronunciation, {"value"}, {"variety"}, context)
        for value in pronunciation.values():
            text_value(value, context)


def read_source(config):
    archive_name = config["archive"]
    require(Path(archive_name).name == archive_name, "Archive must be a filename in the project root")
    archive_path = ROOT / archive_name
    digest = sha256(archive_path)
    require(digest == config["sha256"], f"Archive SHA-256 mismatch: {digest}")
    print(f"Verified archive SHA-256: {digest}", flush=True)

    entries, synsets, frames = {}, {}, {}
    with zipfile.ZipFile(archive_path) as archive:
        infos = archive.infolist()
        seen_paths = set()
        json_files = 0
        for info in infos:
            name = info.filename
            path = PurePosixPath(name)
            mode = info.external_attr >> 16
            require(not path.is_absolute() and ".." not in path.parts and "\\" not in name and ":" not in name,
                    f"Unsafe ZIP path: {name}")
            require(name.casefold() not in seen_paths, f"Duplicate ZIP path: {name}")
            seen_paths.add(name.casefold())
            require(not info.flag_bits & 1, f"Encrypted ZIP member: {name}")
            if info.is_dir():
                require(stat.S_IFMT(mode) in (0, stat.S_IFDIR) and name in ("src/", "src/yaml/"), f"Unexpected directory: {name}")
                continue
            require(stat.S_IFMT(mode) in (0, stat.S_IFREG) and not mode & 0o111, f"Unexpected ZIP file type: {name}")
            require(path.parent == PurePosixPath("src/yaml") and path.suffix == ".json", f"Unexpected ZIP file: {name}")
            with archive.open(info) as stream:
                data = read_json(stream)
            require(isinstance(data, dict), f"Expected a JSON object in {name}")
            json_files += 1
            if re.fullmatch(r"entries-[a-z0-9]+\.json", path.name):
                target = entries
            elif path.name == "frames.json":
                target = frames
            else:
                require(re.fullmatch(r"(?:noun|verb|adj|adv)\.[a-zA-Z_]+\.json", path.name), f"Unknown JSON file: {name}")
                target = synsets
            require(target.keys().isdisjoint(data), f"Duplicate record across ZIP files: {name}")
            target.update(data)
        require(archive.testzip() is None, "ZIP CRC check failed")
        archive_stats = {
            "archiveBytes": archive_path.stat().st_size,
            "compressedPayloadBytes": sum(info.compress_size for info in infos),
            "uncompressedBytes": sum(info.file_size for info in infos),
            "jsonFiles": json_files,
            "directoryEntries": sum(info.is_dir() for info in infos),
        }
    return entries, synsets, frames, archive_stats


def entry_id(word, key):
    # The source has sense and synset IDs, but uses (headword, POS/homonym key) for lexical entries.
    return f"wn:{quote(word, safe='')}:{key}"


def sense_target(word, identifier, pos, synset):
    return {"headword": word, "entryId": identifier, "partOfSpeech": pos, "synsetId": synset}


def validate_source(entries, synsets, frames):
    sense_index = {}
    memberships = set()
    for frame, template in frames.items():
        text_value(frame, "frame ID")
        text_value(template, frame)
    for synset_id, synset in synsets.items():
        require(SYNSET_ID.fullmatch(synset_id), f"Invalid synset ID: {synset_id}")
        fields(synset, {"definition", "members", "partOfSpeech"},
               SYNSET_RELATIONS | {"example", "ili", "source", "wikidata"}, synset_id)
        require(synset["partOfSpeech"] == synset_id[-1], f"POS mismatch: {synset_id}")
        text_list(synset["definition"], synset_id, nonempty=True)
        text_list(synset["members"], synset_id, nonempty=True)
        require(len(set(synset["members"])) == len(synset["members"]), f"Duplicate synset member: {synset_id}")
        check_examples(synset.get("example", []), synset_id)
        for name in SYNSET_RELATIONS & synset.keys():
            text_list(synset[name], f"{synset_id}.{name}")
            require(all(target in synsets for target in synset[name]), f"Unresolved synset relation: {synset_id}.{name}")
        for name in {"ili", "source"} & synset.keys():
            text_value(synset[name], f"{synset_id}.{name}")
        if "wikidata" in synset:
            wikidata = synset["wikidata"]
            text_list(wikidata if isinstance(wikidata, list) else [wikidata], f"{synset_id}.wikidata")

    for word, lexical_entries in entries.items():
        text_value(word, "headword")
        require(bool(normalize(word)), f"Empty normalized headword: {word!r}")
        require(isinstance(lexical_entries, dict) and bool(lexical_entries), f"Invalid lexical entries: {word}")
        for key, entry in lexical_entries.items():
            require(ENTRY_KEY.fullmatch(key), f"Invalid lexical key: {word}/{key}")
            fields(entry, {"sense"}, {"form", "pronunciation"}, f"{word}/{key}")
            text_list(entry.get("form", []), f"{word}/{key}.form")
            check_pronunciations(entry.get("pronunciation", []), f"{word}/{key}")
            require(isinstance(entry["sense"], list) and bool(entry["sense"]), f"Empty senses: {word}/{key}")
            identifier = entry_id(word, key)
            for sense in entry["sense"]:
                fields(sense, {"id", "synset"}, SENSE_RELATIONS | {"exemplifies", "adjposition", "sent", "subcat"}, identifier)
                sense_id = sense["id"]
                text_value(sense_id, identifier)
                require(sense_id not in sense_index, f"Duplicate sense ID: {sense_id}")
                synset_id = sense["synset"]
                require(synset_id in synsets, f"Unresolved sense synset: {sense_id}")
                synset = synsets[synset_id]
                pos = synset["partOfSpeech"]
                require(key[0] == pos or (key[0] == "a" and pos == "s"), f"Lexical POS mismatch: {sense_id}")
                require(word in synset["members"], f"Sense absent from synset members: {sense_id}")
                memberships.add((synset_id, word))
                sense_index[sense_id] = sense_target(word, identifier, pos, synset_id)
                for name in (SENSE_RELATIONS | {"exemplifies", "sent", "subcat"}) & sense.keys():
                    text_list(sense[name], f"{sense_id}.{name}")
                if "adjposition" in sense:
                    text_value(sense["adjposition"], sense_id)

    for lexical_entries in entries.values():
        for entry in lexical_entries.values():
            for sense in entry["sense"]:
                for name in SENSE_RELATIONS & sense.keys():
                    require(all(target in sense_index for target in sense[name]), f"Unresolved sense relation: {sense['id']}.{name}")
                # The 2026 JSON export contains both synset and legacy sense-key targets.
                require(all(target in synsets or target in sense_index for target in sense.get("exemplifies", [])), f"Unresolved exemplifies: {sense['id']}")
                require(all(frame in frames for frame in sense.get("subcat", [])), f"Unresolved frame: {sense['id']}")
    for synset_id, synset in synsets.items():
        require(all((synset_id, word) in memberships for word in synset["members"]), f"Member without sense: {synset_id}")
    return sense_index


def resolve_antonym(sense_id, sense_index):
    require(sense_id in sense_index, f"Unresolved antonym: {sense_id}")
    return {"senseId": sense_id, **sense_index[sense_id]}


def wordnet_lexicon(entries, synsets, sense_index):
    lexicon = {}
    for word, lexical_entries in entries.items():
        result = []
        for key, source_entry in sorted(lexical_entries.items()):
            senses = []
            for source_sense in source_entry["sense"]:
                synset_id = source_sense["synset"]
                synset = synsets[synset_id]
                senses.append({
                    "id": source_sense["id"],
                    "synsetId": synset_id,
                    "partOfSpeech": synset["partOfSpeech"],
                    "definitions": synset["definition"],
                    "examples": synset.get("example", []),
                    "synonyms": [member for member in synset["members"] if member != word],
                    "antonyms": [resolve_antonym(target, sense_index) for target in source_sense.get("antonym", [])],
                    "metadata": {name: value for name, value in source_sense.items() if name not in {"id", "synset", "antonym"}},
                })
            result.append({
                "id": entry_id(word, key), "origin": "wordnet", "sourceKey": key, "partOfSpeech": key[0],
                "forms": source_entry.get("form", []), "pronunciations": source_entry.get("pronunciation", []),
                "senses": senses,
            })
        lexicon[word] = result
    return lexicon


def add_custom(lexicon, custom, sense_index):
    fields(custom, {"schemaVersion", "entries"}, set(), "custom vocabulary")
    require(type(custom["schemaVersion"]) is int and custom["schemaVersion"] == 1, "Unsupported custom schema")
    require(isinstance(custom["entries"], list), "Custom entries must be a list")
    entry_ids = set()
    for entry in custom["entries"]:
        fields(entry, {"id", "headword", "partOfSpeech", "senses"},
               {"aliases", "forms", "pronunciations", "properNoun"}, "custom entry")
        identifier, word, pos = entry["id"], entry["headword"], entry["partOfSpeech"]
        text_value(identifier, "custom entry ID")
        text_value(word, identifier)
        require(re.fullmatch(r"custom:[a-z0-9][a-z0-9-]*", identifier), f"Invalid custom entry ID: {identifier}")
        require(identifier not in entry_ids, f"Duplicate custom entry ID: {identifier}")
        entry_ids.add(identifier)
        require(pos in POS and bool(normalize(word)), f"Invalid custom entry: {identifier}")
        require(type(entry.get("properNoun", False)) is bool, f"Invalid properNoun flag: {identifier}")
        text_list(entry.get("aliases", []), identifier)
        text_list(entry.get("forms", []), identifier)
        check_pronunciations(entry.get("pronunciations", []), identifier)
        require(isinstance(entry["senses"], list) and bool(entry["senses"]), f"No senses: {identifier}")
        for sense in entry["senses"]:
            fields(sense, {"id", "definitions", "sources"}, {"examples", "synonyms", "antonyms"}, identifier)
            sense_id = sense["id"]
            text_value(sense_id, identifier)
            require(sense_id.startswith(identifier + ":") and re.fullmatch(r"[a-z0-9][a-z0-9-]*", sense_id[len(identifier) + 1:]), f"Invalid custom sense ID: {sense_id}")
            require(sense_id not in sense_index, f"Duplicate sense ID: {sense_id}")
            sense_index[sense_id] = sense_target(word, identifier, pos, None)
            text_list(sense["definitions"], sense_id, nonempty=True)
            text_list(sense["sources"], sense_id, nonempty=True)
            text_list(sense.get("synonyms", []), sense_id)
            check_examples(sense.get("examples", []), sense_id)
            require(isinstance(sense.get("antonyms", []), list), f"Invalid custom antonyms: {sense_id}")
            for antonym in sense.get("antonyms", []):
                fields(antonym, {"headword"}, {"senseId"}, sense_id)
                text_value(antonym["headword"], sense_id)
                if "senseId" in antonym:
                    text_value(antonym["senseId"], sense_id)

    # Register every custom sense before resolving links between custom entries.
    for entry in sorted(custom["entries"], key=lambda item: item["id"]):
        word = entry["headword"]
        senses = []
        for source_sense in entry["senses"]:
            antonyms = []
            for antonym in source_sense.get("antonyms", []):
                if "senseId" in antonym:
                    target = resolve_antonym(antonym["senseId"], sense_index)
                    require(target["headword"] == antonym["headword"], f"Custom antonym headword mismatch: {antonym}")
                    antonyms.append(target)
                else:
                    antonyms.append(antonym)
            senses.append({
                "id": source_sense["id"], "synsetId": None, "partOfSpeech": entry["partOfSpeech"],
                "definitions": source_sense["definitions"], "examples": source_sense.get("examples", []),
                "synonyms": list(dict.fromkeys(term for term in source_sense.get("synonyms", []) if term != word)),
                "antonyms": antonyms, "sources": source_sense["sources"],
            })
        lexicon.setdefault(word, []).append({
            "id": entry["id"], "origin": "custom", "partOfSpeech": entry["partOfSpeech"],
            "properNoun": entry.get("properNoun", False), "aliases": entry.get("aliases", []),
            "forms": entry.get("forms", []), "pronunciations": entry.get("pronunciations", []), "senses": senses,
        })


def build_index(lexicon):
    headwords = defaultdict(list)
    forms = defaultdict(list)
    aliases = defaultdict(list)
    for word, entries in sorted(lexicon.items()):
        headwords[normalize(word)].append(word)
        for entry in entries:
            for source_field, index in (("forms", forms), ("aliases", aliases)):
                for surface in entry.get(source_field, []):
                    key = normalize(surface)
                    require(bool(key), f"Empty normalized {source_field}: {entry['id']}")
                    mapping = {"surface": surface, "headword": word, "entryId": entry["id"]}
                    if mapping not in index[key]:
                        index[key].append(mapping)
    return {"headwords": dict(headwords), "forms": dict(forms), "aliases": dict(aliases)}


def validate_output(entries, synsets, custom, lexicon, index, sense_index):
    seen_entries, seen_senses = set(), set()
    source_entry_count = source_sense_count = 0
    custom_by_id = {entry["id"]: entry for entry in custom["entries"]}
    for word, records in lexicon.items():
        require(word in index["headwords"].get(normalize(word), []), f"Headword not indexed: {word}")
        for entry in records:
            identifier = entry["id"]
            require(identifier not in seen_entries, f"Duplicate output entry: {identifier}")
            seen_entries.add(identifier)
            if entry["origin"] == "wordnet":
                source_entry = entries[word][entry["sourceKey"]]
                require(identifier == entry_id(word, entry["sourceKey"]), f"Unexpected entry ID: {identifier}")
                require(entry["partOfSpeech"] == entry["sourceKey"][0], f"Entry POS changed: {identifier}")
                source_senses = source_entry["sense"]
                forms, pronunciations = source_entry.get("form", []), source_entry.get("pronunciation", [])
                source_entry_count += 1
                source_sense_count += len(source_senses)
            else:
                source_entry = custom_by_id[identifier]
                require(word == source_entry["headword"] and entry["partOfSpeech"] == source_entry["partOfSpeech"], f"Custom entry changed: {identifier}")
                require(entry["aliases"] == source_entry.get("aliases", []), f"Custom aliases changed: {identifier}")
                require(entry["properNoun"] == source_entry.get("properNoun", False), f"Custom properNoun flag changed: {identifier}")
                source_senses = source_entry["senses"]
                forms, pronunciations = source_entry.get("forms", []), source_entry.get("pronunciations", [])
            require(entry["forms"] == forms and entry["pronunciations"] == pronunciations, f"Entry metadata changed: {identifier}")
            require([sense["id"] for sense in entry["senses"]] == [sense["id"] for sense in source_senses], f"Sense order/count changed: {identifier}")
            for sense, source_sense in zip(entry["senses"], source_senses):
                sense_id = sense["id"]
                require(sense_id not in seen_senses, f"Duplicate output sense: {sense_id}")
                seen_senses.add(sense_id)
                if entry["origin"] == "wordnet":
                    synset = synsets[source_sense["synset"]]
                    require(sense["synsetId"] == source_sense["synset"] and sense["partOfSpeech"] == synset["partOfSpeech"], f"Synset/POS changed: {sense_id}")
                    require(sense["definitions"] == synset["definition"] and sense["examples"] == synset.get("example", []), f"Definition/example changed: {sense_id}")
                    require(sense["synonyms"] == [member for member in synset["members"] if member != word], f"Incorrect synonyms: {sense_id}")
                    require([item["senseId"] for item in sense["antonyms"]] == source_sense.get("antonym", []), f"Antonym IDs changed: {sense_id}")
                    require(sense["metadata"] == {name: value for name, value in source_sense.items() if name not in {"id", "synset", "antonym"}}, f"Sense metadata changed: {sense_id}")
                else:
                    require(sense["synsetId"] is None and sense["partOfSpeech"] == source_entry["partOfSpeech"], f"Invalid custom sense: {sense_id}")
                    require(sense["definitions"] == source_sense["definitions"] and sense["examples"] == source_sense.get("examples", []) and sense["sources"] == source_sense["sources"], f"Custom content changed: {sense_id}")
                    require(sense["synonyms"] == list(dict.fromkeys(term for term in source_sense.get("synonyms", []) if term != word)), f"Custom synonyms changed: {sense_id}")
                    expected = [resolve_antonym(item["senseId"], sense_index) if "senseId" in item else item for item in source_sense.get("antonyms", [])]
                    require(sense["antonyms"] == expected, f"Custom antonyms changed: {sense_id}")
                for antonym in sense["antonyms"]:
                    if "senseId" in antonym:
                        require(antonym == resolve_antonym(antonym["senseId"], sense_index), f"Incorrect antonym target: {sense_id}")
            for field, index_name in (("forms", "forms"), ("aliases", "aliases")):
                for surface in entry.get(field, []):
                    require({"surface": surface, "headword": word, "entryId": identifier} in index[index_name][normalize(surface)], f"Unindexed {field}: {identifier}")

    require(source_entry_count == sum(len(records) for records in entries.values()), "WordNet lexical entry accounting failed")
    require(source_sense_count == sum(len(entry["sense"]) for records in entries.values() for entry in records.values()), "WordNet sense accounting failed")
    require(seen_senses == sense_index.keys(), "Output sense accounting failed")
    require(seen_entries == {entry_id(word, key) for word, records in entries.items() for key in records} | custom_by_id.keys(), "Output entry accounting failed")
    require(lexicon.keys() == entries.keys() | {entry["headword"] for entry in custom["entries"]}, "Output headword accounting failed")
    require(sum(len(words) for words in index["headwords"].values()) == len(lexicon), "Headword index cardinality mismatch")
    for normalized, words in index["headwords"].items():
        require(len(words) == len(set(words)) and all(word in lexicon and normalize(word) == normalized for word in words), f"Invalid headword index bucket: {normalized}")
    for field, index_name in (("forms", "forms"), ("aliases", "aliases")):
        for normalized, mappings in index[index_name].items():
            require(len(mappings) == len({(mapping["surface"], mapping["entryId"]) for mapping in mappings}), f"Duplicate index mapping: {normalized}")
            for mapping in mappings:
                require(normalize(mapping["surface"]) == normalized, f"Incorrect normalized {field} key: {normalized}")
                require(any(entry["id"] == mapping["entryId"] and mapping["surface"] in entry.get(field, []) for entry in lexicon.get(mapping["headword"], [])), f"Invalid {field} mapping: {mapping}")
    require([normalize(word) for word in (" SELF\u2013TAUGHT ", "self\u2011taught", "SELF-TAUGHT")] == ["self-taught"] * 3, "Dash normalization failed")
    require(normalize("DON\u2019T") == "don't" and normalize("  Artificial\u00a0 INTELLIGENCE\t") == "artificial intelligence", "Apostrophe/whitespace normalization failed")
    require(normalize("cafe\u0301") == normalize("CAFÉ"), "NFC normalization failed")
    require(normalize("3\u22122") == "3\u22122" and normalize("a — b") == "a — b", "Non-hyphen punctuation changed")


def lexical_statistics(lexicon, origin=None):
    counts = Counter()
    headwords, normalized, form_keys, pronunciation_words, synonym_words, antonym_words, example_words = set(), set(), set(), set(), set(), set(), set()
    parts_of_speech = Counter()
    for word, entries in lexicon.items():
        for entry in entries:
            if origin is not None and entry["origin"] != origin:
                continue
            headwords.add(word)
            normalized.add(normalize(word))
            counts["lexicalEntries"] += 1
            counts["formRecords"] += len(entry["forms"])
            form_keys.update(normalize(form) for form in entry["forms"])
            if entry["pronunciations"]:
                pronunciation_words.add(word)
                counts["entriesWithPronunciation"] += 1
                counts["pronunciationValues"] += len(entry["pronunciations"])
            for sense in entry["senses"]:
                counts["senses"] += 1
                parts_of_speech[sense["partOfSpeech"]] += 1
                counts["definitionOccurrences"] += len(sense["definitions"])
                counts["exampleOccurrences"] += len(sense["examples"])
                counts["attributedExampleOccurrences"] += sum(isinstance(example, dict) for example in sense["examples"])
                counts["synonymRelationships"] += len(sense["synonyms"])
                counts["antonymRelationships"] += len(sense["antonyms"])
                if sense["synonyms"]:
                    synonym_words.add(normalize(word))
                if sense["antonyms"]:
                    antonym_words.add(normalize(word))
                if sense["examples"]:
                    example_words.add(normalize(word))
    counts.update({"headwords": len(headwords), "normalizedHeadwords": len(normalized),
                   "multiwordHeadwords": sum(any(char.isspace() for char in word) for word in headwords),
                   "hyphenatedHeadwords": sum("-" in normalize(word) for word in headwords),
                   "headwordsWithPronunciation": len(pronunciation_words), "normalizedFormKeys": len(form_keys),
                   "normalizedHeadwordsWithSynonyms": len(synonym_words), "normalizedHeadwordsWithAntonyms": len(antonym_words),
                   "normalizedHeadwordsWithExamples": len(example_words)})
    result = dict(counts)
    result["sensesByPartOfSpeech"] = dict(parts_of_speech)
    return result


def lookup_summary(lexicon, index):
    summaries = {}
    for word in REPRESENTATIVE:
        key = normalize(word)
        exact = []
        for headword in index["headwords"].get(key, []):
            exact.extend({"headword": headword, "entryId": entry["id"], "origin": entry["origin"],
                          "partOfSpeech": entry["partOfSpeech"], "senses": len(entry["senses"])} for entry in lexicon[headword])
        summaries[word] = {"headwords": exact, "explicitForms": index["forms"].get(key, []), "aliases": index["aliases"].get(key, [])}
    return summaries


def file_statistics(path):
    digest = hashlib.sha256()
    compressor = zlib.compressobj(level=6, wbits=31)
    size = compressed_size = 0
    with path.open("rb") as stream:
        while block := stream.read(1024 * 1024):
            size += len(block)
            digest.update(block)
            compressed_size += len(compressor.compress(block))
    compressed_size += len(compressor.flush())
    return {"bytes": size, "sha256": digest.hexdigest(), "gzipLevel6Bytes": compressed_size}


def write_json(path, value):
    with path.open("w", encoding="utf-8", newline="\n") as stream:
        json.dump(value, stream, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
        stream.write("\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Regenerate in temporary storage and compare the complete output byte-for-byte")
    args = parser.parse_args()
    started = time.perf_counter()
    with (DICTIONARY / "source.json").open(encoding="utf-8") as stream:
        config = read_json(stream)
    entries, synsets, frames, archive_stats = read_source(config)
    sense_index = validate_source(entries, synsets, frames)
    source_counts = {"jsonFiles": archive_stats["jsonFiles"], "headwords": len(entries), "lexicalEntries": sum(len(records) for records in entries.values()), "senses": len(sense_index), "synsets": len(synsets)}
    require(source_counts == config["expectedCounts"], f"Pinned release count mismatch: {source_counts}")
    print(f"Validated source: {source_counts}", flush=True)
    custom_path = DICTIONARY / "custom-vocabulary.json"
    with custom_path.open(encoding="utf-8") as stream:
        custom = read_json(stream)
    lexicon = wordnet_lexicon(entries, synsets, sense_index)
    add_custom(lexicon, custom, sense_index)
    index = build_index(lexicon)
    validate_output(entries, synsets, custom, lexicon, index, sense_index)
    print("Validated all output entries, senses, metadata and lexical relations", flush=True)

    wordnet_stats = lexical_statistics(lexicon, "wordnet")
    custom_stats = lexical_statistics(lexicon, "custom")
    total_stats = lexical_statistics(lexicon)
    collision_groups = [words for words in index["headwords"].values() if len(words) > 1]
    source_collision_groups = defaultdict(list)
    for word in entries:
        source_collision_groups[normalize(word)].append(word)
    source_collisions = [words for words in source_collision_groups.values() if len(words) > 1]
    exemplifies_targets = Counter("synset" if target in synsets else "sense" for records in entries.values() for entry in records.values()
                                  for sense in entry["sense"] for target in sense.get("exemplifies", []))
    stats = {
        "wordnet": wordnet_stats, "custom": custom_stats, "total": total_stats,
        "synsets": {"count": len(synsets), "definitionStrings": sum(len(synset["definition"]) for synset in synsets.values()),
                    "withDefinitions": sum(bool(synset["definition"]) for synset in synsets.values()),
                    "withExamples": sum(bool(synset.get("example")) for synset in synsets.values()),
                    "examples": sum(len(synset.get("example", [])) for synset in synsets.values()),
                    "attributedExamples": sum(isinstance(example, dict) for synset in synsets.values() for example in synset.get("example", [])),
                    "memberships": sum(len(synset["members"]) for synset in synsets.values())},
        "indexes": {"headwordKeys": len(index["headwords"]), "formKeys": len(index["forms"]),
                    "formMappings": sum(len(mappings) for mappings in index["forms"].values()),
                    "formKeysWithMultipleEntries": sum(len({item["entryId"] for item in mappings}) > 1 for mappings in index["forms"].values()),
                    "formKeysAlsoHeadwords": len(index["forms"].keys() & index["headwords"].keys()),
                    "formOnlyKeys": len(index["forms"].keys() - index["headwords"].keys()),
                    "aliasKeys": len(index["aliases"]), "aliasMappings": sum(len(mappings) for mappings in index["aliases"].values()),
                    "wordnetCollisionGroups": len(source_collisions), "wordnetCollisionExtraHeadwords": sum(len(words) - 1 for words in source_collisions),
                    "collisionGroups": len(collision_groups), "collisionExtraHeadwords": sum(len(words) - 1 for words in collision_groups),
                    "collisionGroupsBeyondNfcCasefold": sum(len({unicodedata.normalize("NFC", word.casefold()) for word in words}) > 1 for words in collision_groups)},
        "verbFrames": len(frames), "unresolvedReferences": 0, "senseExemplifiesTargets": dict(exemplifies_targets),
        "wordnetSelfSynonymReferencesRemoved": source_counts["senses"],
    }

    # A manifest is deterministic. Wall-clock measurements are printed only.
    files = {"lexicon.json": lexicon, "synsets.json": synsets, "frames.json": frames, "lookup-index.json": index}
    licenses = {}
    for name, url in sorted(config["licenses"].items()):
        require(Path(name).name == name, f"Invalid license filename: {name}")
        licenses[name] = {"url": url, "sha256": sha256(DICTIONARY / "licenses" / name)}
    with tempfile.TemporaryDirectory(prefix=".preprocess-", dir=DICTIONARY) as temporary:
        staging = Path(temporary)
        measurements = {}
        for name, value in files.items():
            path = staging / name
            write_json(path, value)
            measurements[name] = file_statistics(path)
            print(f"Prepared {name}: {measurements[name]['bytes']:,} bytes", flush=True)
        manifest = {
            "formatVersion": FORMAT_VERSION, "source": config, "archive": archive_stats,
            "pipelineSha256": sha256(Path(__file__)), "customVocabularySha256": sha256(custom_path), "unicodeVersion": unicodedata.unidata_version,
            "gzipMeasurement": {"method": "gzip wrapper, zlib level 6; files compressed independently in memory", "zlibVersion": zlib.ZLIB_RUNTIME_VERSION},
            "licenses": licenses, "statistics": stats, "files": measurements,
            "representativeLookups": lookup_summary(lexicon, index),
        }
        write_json(staging / "manifest.json", manifest)
        if OUTPUT.exists():
            require(OUTPUT.is_dir() and not OUTPUT.is_symlink(), "Invalid processed directory")
            require(all(item.is_file() and not item.is_symlink() and item.name in LEXICAL_FILES for item in OUTPUT.iterdir()), "Unexpected files in processed directory; preserve them elsewhere before rerunning")
        if args.check:
            require(OUTPUT.is_dir() and {item.name for item in OUTPUT.iterdir()} == LEXICAL_FILES, "Processed file set is incomplete")
            for name in sorted(LEXICAL_FILES):
                require(sha256(staging / name) == sha256(OUTPUT / name), f"Determinism/integrity mismatch: {name}")
            print("Determinism check passed: all five output files match byte-for-byte", flush=True)
        else:
            OUTPUT.mkdir(exist_ok=True)
            # Publish verified files first and the manifest last, so its hashes detect a partial update.
            for name in [*files, "manifest.json"]:
                os.replace(staging / name, OUTPUT / name)
            print(f"Published canonical dataset in {OUTPUT}", flush=True)
        total_bytes = sum(path.stat().st_size for path in OUTPUT.iterdir())
        gzip_bytes = sum(item["gzipLevel6Bytes"] for item in measurements.values()) + file_statistics(OUTPUT / "manifest.json")["gzipLevel6Bytes"]
    print(f"Canonical bytes: {total_bytes:,}; measured individual gzip total: {gzip_bytes:,}", flush=True)
    print(f"Completed in {time.perf_counter() - started:.2f} seconds", flush=True)


if __name__ == "__main__":
    main()
