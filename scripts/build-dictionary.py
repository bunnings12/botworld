
#!/usr/bin/env python3
"""Build LimeLabs' offline dictionary index from Open English WordNet JSON."""
import argparse, json, os, re, zipfile, collections, shutil

SHARDS = 256
POS = {"n": "noun", "v": "verb", "a": "adjective", "s": "adjective", "r": "adverb"}

def norm(s):
    return re.sub(r"\s+", " ", str(s).replace("_", " ").replace("\u2019", "'")).strip().lower()

def shard(s):
    h = 2166136261
    for b in s.encode("utf-8"):
        h = ((h ^ b) * 16777619) & 0xffffffff
    return format(h % SHARDS, "02x")

def build(source, out, princeton=None):
    z = zipfile.ZipFile(source)
    entries = {}
    synsets = {}
    for name in z.namelist():
        if not name.endswith(".json"):
            continue
        base = os.path.basename(name)
        if base == "frames.json":
            continue
        data = json.loads(z.read(name))
        if base.startswith("entries-"):
            entries.update(data)
        else:
            synsets.update(data)
    senses_by_id = {}
    for word, poses in entries.items():
        for pos, entry in poses.items():
            for sense in entry.get("sense", []):
                senses_by_id[sense["id"]] = word

    buckets = [{"words": {}, "forms": {}} for _ in range(SHARDS)]
    def bucket(key):
        return buckets[int(shard(key), 16)]

    def add_form(form, lemma, pos):
        form, lemma = norm(form), norm(lemma)
        if not form or form == lemma:
            return
        arr = bucket(form)["forms"].setdefault(form, [])
        pair = [lemma, pos]
        if pair not in arr:
            arr.append(pair)

    count_senses = 0
    for word, poses in entries.items():
        key = norm(word)
        rec = bucket(key)["words"].setdefault(key, {"word": word, "senses": []})
        for rawpos, entry in poses.items():
            pos = POS.get(rawpos.split("-")[0], rawpos)
            for form in entry.get("form", []):
                add_form(form, key, pos)
            for sense in entry.get("sense", []):
                ss = synsets.get(sense.get("synset"))
                if not ss:
                    continue
                members = ss.get("members", [])
                synonyms = [m for m in members if norm(m) != key]
                # Keep other British/American spelling variants, but not duplicates of this word.
                synonyms = list(dict.fromkeys(synonyms))
                related = []
                if not synonyms and rawpos.startswith("a"):
                    for sid in ss.get("similar", [])[:3]:
                        related.extend(synsets.get(sid, {}).get("members", [])[:2])
                antonyms = [senses_by_id[a] for a in sense.get("antonym", []) if a in senses_by_id]
                examples = []
                for ex in sense.get("example", []) + ss.get("example", []):
                    if isinstance(ex, dict):
                        ex = ex.get("text", "")
                    if isinstance(ex, str) and ex and ex not in examples:
                        examples.append(ex)
                examples = examples[:2]
                item = [pos, "; ".join(ss.get("definition", [])), synonyms[:8], examples]
                if antonyms or related:
                    item.append({"antonyms": list(dict.fromkeys(antonyms))[:4], "related": list(dict.fromkeys(related))[:4]})
                if item not in rec["senses"]:
                    rec["senses"].append(item)
                    count_senses += 1

    if princeton:
        with zipfile.ZipFile(princeton) as p:
            for kind, pos in [("noun", "noun"), ("verb", "verb"), ("adj", "adjective"), ("adv", "adverb")]:
                for line in p.read("wordnet/" + kind + ".exc").decode("utf-8").splitlines():
                    parts = line.split()
                    if len(parts) >= 2:
                        for lemma in parts[1:]:
                            b = bucket(norm(lemma))["words"]
                            if norm(lemma) in b:
                                add_form(parts[0], lemma, pos)

    os.makedirs(out, exist_ok=True)
    words = []
    forms = 0
    for i, b in enumerate(buckets):
        with open(os.path.join(out, format(i, "02x") + ".json"), "w", encoding="utf-8") as f:
            json.dump(b, f, ensure_ascii=False, separators=(",", ":"))
        words.extend(b["words"].keys())
        forms += len(b["forms"])
    with open(os.path.join(out, "words.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(sorted(words)))
    meta = {"source": "Open English WordNet 2026", "url": "https://github.com/globalwordnet/english-wordnet/releases/tag/2026-edition",
            "license": "CC BY 4.0 and Princeton WordNet License", "shards": SHARDS,
            "words": len(words), "senses": count_senses, "inflections": forms}
    with open(os.path.join(out, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)
    print(json.dumps(meta))

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("source")
    ap.add_argument("out")
    ap.add_argument("--princeton", help="Optional Princeton WordNet 3.0 zip for additional irregular forms")
    a = ap.parse_args()
    build(a.source, a.out, a.princeton)
