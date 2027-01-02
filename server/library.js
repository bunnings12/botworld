// The library: reads the configured library folder (PDF, EPUB, MD, TXT), cuts the text into passages, embeds them with a
// local Ollama embedding model and keeps the index in data/library-index. Only new or changed files are redone.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import zlib from "node:zlib";

const TEXT_EXT = new Set([".pdf", ".epub", ".md", ".txt", ".markdown"]);
const SKIP_DIRS = new Set(["_index", "reference images", "dictionaries"]);

// ---------- text extraction ----------

let pdfjs = null;
async function loadPdfjs() {
  if (!pdfjs) pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjs;
}

export async function pdfPages(buffer) {
  const lib = await loadPdfjs();
  const task = lib.getDocument({ data: new Uint8Array(buffer), disableFontFace: true, isEvalSupported: false, useSystemFonts: false, verbosity: 0 });
  const doc = await task.promise;
  const pages = [];
  try {
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items) {
        if (typeof item.str !== "string") continue;
        text += item.str;
        text += item.hasEOL ? "\n" : " ";
      }
      pages.push({ page: n, text: tidy(text) });
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return pages;
}

function tidy(text) {
  return String(text).replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function htmlToText(html) {
  return tidy(String(html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/?(p|div|br|h[1-6]|li|tr|section|article|blockquote)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))));
}

// Minimal ZIP reader (EPUB is a zip). Uses the central directory.
function unzip(buffer) {
  const files = new Map();
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 66000); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const count = buffer.readUInt16LE(eocd + 10);
  let at = buffer.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n += 1) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(at + 10);
    const compressed = buffer.readUInt32LE(at + 20);
    const nameLen = buffer.readUInt16LE(at + 28);
    const extraLen = buffer.readUInt16LE(at + 30);
    const commentLen = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLen);
    const lNameLen = buffer.readUInt16LE(local + 26);
    const lExtraLen = buffer.readUInt16LE(local + 28);
    const start = local + 30 + lNameLen + lExtraLen;
    const data = buffer.subarray(start, start + compressed);
    files.set(name, () => (method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data)));
    at += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

export function epubPages(buffer) {
  const files = unzip(buffer);
  const read = (name) => { const get = files.get(name); return get ? get().toString("utf8") : null; };
  const container = read("META-INF/container.xml") || "";
  const opfPath = container.match(/full-path="([^"]+)"/)?.[1];
  let order = [];
  if (opfPath) {
    const opf = read(opfPath) || "";
    const base = path.posix.dirname(opfPath);
    const items = new Map();
    for (const m of opf.matchAll(/<item\b[^>]*>/g)) {
      const id = m[0].match(/\bid="([^"]+)"/)?.[1];
      const href = m[0].match(/\bhref="([^"]+)"/)?.[1];
      if (id && href) items.set(id, decodeURIComponent(href));
    }
    for (const m of opf.matchAll(/<itemref\b[^>]*>/g)) {
      const idref = m[0].match(/\bidref="([^"]+)"/)?.[1];
      const href = items.get(idref);
      if (href) order.push(base === "." ? href : path.posix.join(base, href));
    }
  }
  if (!order.length) order = [...files.keys()].filter((name) => /\.(x?html?|htm)$/i.test(name)).sort();
  return order.map((name, i) => ({ page: i + 1, section: true, text: htmlToText(read(name.split("#")[0]) || "") }));
}

export async function extractPages(file) {
  const ext = path.extname(file).toLowerCase();
  const buffer = fs.readFileSync(file);
  if (ext === ".pdf") return pdfPages(buffer);
  if (ext === ".epub") return epubPages(buffer);
  return [{ page: null, text: tidy(buffer.toString("utf8").replace(/^\uFEFF/, "")) }];
}

// ---------- chunking ----------

export function chunkPages(pages, { size = 1100, overlap = 150 } = {}) {
  const chunks = [];
  for (const { page, text, section } of pages) {
    if (!text || text.replace(/\s/g, "").length < 40) continue;
    let start = 0;
    while (start < text.length) {
      let end = Math.min(text.length, start + size);
      if (end < text.length) {
        const slice = text.slice(start, end);
        const cut = Math.max(slice.lastIndexOf("\n"), slice.lastIndexOf(". "));
        if (cut > size * 0.5) end = start + cut + 1;
      }
      const piece = text.slice(start, end).trim();
      if (piece.length >= 40) chunks.push({ page, section: Boolean(section), text: piece });
      if (end >= text.length) break;
      start = Math.max(end - overlap, start + 1);
    }
  }
  return chunks;
}

// ---------- index ----------

function listFiles(root) {
  const out = [];
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name.toLowerCase()) && !entry.name.startsWith(".")) walk(full);
      } else if (TEXT_EXT.has(path.extname(entry.name).toLowerCase())) out.push(full);
    }
  };
  walk(root);
  // Many books are saved twice or three times (PDF, EPUB and a .txt copy). Index one copy only,
  // preferring the PDF because it keeps page numbers for citations, then the EPUB.
  const stem = (f) => f.slice(0, -path.extname(f).length).toLowerCase();
  const rank = { ".pdf": 3, ".epub": 2 };
  const best = new Map();
  for (const f of out) {
    const r = rank[path.extname(f).toLowerCase()] || 1;
    if (!best.has(stem(f)) || r > best.get(stem(f))) best.set(stem(f), r);
  }
  return out.filter((f) => (rank[path.extname(f).toLowerCase()] || 1) === best.get(stem(f))).sort();
}

function hashFile(file) {
  return createHash("sha1").update(fs.readFileSync(file)).digest("hex");
}

export function createLibrary({ libraryDir, indexDir, ollamaBase, embedModel = "", log = console.log, schedule = null }) {
  // Library indexing and searches use the shared GPU queue when one is given.
  const queued = (kind, label, fn) => schedule ? schedule(kind, label, fn) : fn();
  const metaPath = path.join(indexDir, "index.json");
  const vecPath = path.join(indexDir, "vectors.bin");
  let meta = { version: 1, model: null, dim: 0, files: {}, chunks: [] };
  let vectors = new Float32Array(0);
  let status = { running: false, phase: "idle", done: 0, total: 0, current: null, lastRun: null, lastError: null, added: 0, updated: 0, removed: 0 };
  let chosenModel = embedModel || null;

  function load() {
    try {
      meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      const raw = fs.readFileSync(vecPath);
      vectors = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
      if (vectors.length !== meta.chunks.length * meta.dim) throw new Error("index and vectors disagree");
    } catch (error) {
      if (error.code !== "ENOENT") log(`Library index could not be read (${error.message}); it will be rebuilt.`);
      meta = { version: 1, model: null, dim: 0, files: {}, chunks: [] };
      vectors = new Float32Array(0);
    }
  }

  function save() {
    fs.mkdirSync(indexDir, { recursive: true });
    fs.writeFileSync(`${vecPath}.tmp`, Buffer.from(vectors.buffer, vectors.byteOffset, vectors.byteLength));
    fs.renameSync(`${vecPath}.tmp`, vecPath);
    fs.writeFileSync(`${metaPath}.tmp`, JSON.stringify(meta));
    fs.renameSync(`${metaPath}.tmp`, metaPath);
  }

  async function pickEmbedModel() {
    if (chosenModel) return chosenModel;
    const res = await fetch(`${ollamaBase}/api/tags`);
    const names = ((await res.json()).models || []).map((m) => m.name || m.model);
    chosenModel = names.find((n) => /^mxbai-embed-large/.test(n)) || names.find((n) => /^nomic-embed-text/.test(n)) || names.find((n) => /embed/i.test(n)) || null;
    if (!chosenModel) throw new Error("No embedding model is installed in Ollama (mxbai-embed-large or nomic-embed-text).");
    return chosenModel;
  }

  async function embed(texts) {
    return queued("library", "library lookup", () => embedNow(texts));
  }

  async function embedNow(texts) {
    const model = await pickEmbedModel();
    const res = await fetch(`${ollamaBase}/api/embed`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, input: texts, keep_alive: "2m" }),
    });
    if (!res.ok) throw new Error(`Embedding failed: HTTP ${res.status} ${(await res.text()).slice(0, 160)}`);
    const data = await res.json();
    return data.embeddings.map((vec) => {
      const norm = Math.hypot(...vec) || 1;
      return vec.map((v) => v / norm);
    });
  }

  function rebuildVectors(keepChunks, keepVectors) {
    meta.chunks = keepChunks;
    const dim = meta.dim;
    const next = new Float32Array(keepChunks.length * dim);
    keepVectors.forEach((vec, i) => next.set(vec, i * dim));
    vectors = next;
  }

  function vectorAt(i) {
    return vectors.subarray(i * meta.dim, (i + 1) * meta.dim);
  }

  async function reindex(options = {}) {
    if (status.running) return stats();
    status = { ...status, running: true, phase: "waiting for its turn" };
    try {
      return await queued("indexing", "library indexing", () => reindexNow(options));
    } finally {
      if (status.phase === "waiting for its turn") status = { ...status, running: false, phase: "idle" };
    }
  }

  async function reindexNow({ force = false } = {}) {
    if (!libraryDir || !fs.existsSync(libraryDir)) {
      status = { ...status, running: false, phase: "idle", lastError: `Library folder not found: ${libraryDir}` };
      return stats();
    }
    status = { ...status, running: true, phase: "scanning", done: 0, total: 0, current: null, lastError: null, added: 0, updated: 0, removed: 0 };
    const started = Date.now();
    try {
      const model = await pickEmbedModel();
      if (force || (meta.model && meta.model !== model)) {
        meta = { version: 1, model, dim: 0, files: {}, chunks: [] };
        vectors = new Float32Array(0);
      }
      meta.model = model;
      const files = listFiles(libraryDir);
      const present = new Set(files.map((f) => path.relative(libraryDir, f)));
      // Drop files that are gone or changed.
      const drop = new Set();
      for (const rel of Object.keys(meta.files)) {
        if (!present.has(rel)) { drop.add(rel); status.removed += 1; }
      }
      const todo = [];
      for (const full of files) {
        const rel = path.relative(libraryDir, full);
        const st = fs.statSync(full);
        const known = meta.files[rel];
        if (known && known.size === st.size && known.mtime === st.mtimeMs) continue;
        const hash = hashFile(full);
        if (known && known.hash === hash) { known.size = st.size; known.mtime = st.mtimeMs; continue; }
        if (known) { drop.add(rel); status.updated += 1; } else status.added += 1;
        todo.push({ full, rel, size: st.size, mtime: st.mtimeMs, hash });
      }
      if (drop.size) {
        const keep = [];
        const keepVecs = [];
        meta.chunks.forEach((chunk, i) => { if (!drop.has(chunk.file)) { keep.push(chunk); keepVecs.push(Float32Array.from(vectorAt(i))); } });
        for (const rel of drop) delete meta.files[rel];
        rebuildVectors(keep, keepVecs);
      }
      status.total = todo.length;
      status.phase = "indexing";
      for (const item of todo) {
        status.current = item.rel;
        try {
          const pages = await extractPages(item.full);
          const chunks = chunkPages(pages);
          const embedded = [];
          for (let i = 0; i < chunks.length; i += 16) embedded.push(...await embed(chunks.slice(i, i + 16).map((c) => c.text)));
          if (embedded.length) {
            if (!meta.dim) meta.dim = embedded[0].length;
            const old = meta.chunks.slice();
            const oldVecs = old.map((_, i) => vectorAt(i));
            const add = chunks.map((c) => ({ file: item.rel, page: c.page, section: c.section, text: c.text }));
            rebuildVectors([...old, ...add], [...oldVecs.map((v) => Float32Array.from(v)), ...embedded.map((v) => Float32Array.from(v))]);
          }
          const chars = pages.reduce((sum, p) => sum + p.text.length, 0);
          meta.files[item.rel] = { size: item.size, mtime: item.mtime, hash: item.hash, pages: pages.length, chunks: chunks.length, chars, indexed: new Date().toISOString(), error: chunks.length ? null : "no readable text (scanned images?)" };
        } catch (error) {
          meta.files[item.rel] = { size: item.size, mtime: item.mtime, hash: item.hash, pages: 0, chunks: 0, chars: 0, indexed: new Date().toISOString(), error: error.message.slice(0, 200) };
          log(`Library: could not index ${item.rel}: ${error.message}`);
        }
        status.done += 1;
        if (status.done % 5 === 0) save();
      }
      meta.updated = new Date().toISOString();
      save();
      status.lastRun = meta.updated;
      const s = stats();
      log(`Library index: ${s.files} files, ${s.chunks} passages (${status.added} new, ${status.updated} changed, ${status.removed} removed) in ${Math.round((Date.now() - started) / 1000)} s`);
    } catch (error) {
      status.lastError = error?.cause?.code === "ECONNREFUSED" || /fetch failed/.test(error.message) ? "Ollama isn't running, so the library can't be indexed yet." : error.message;
      log(`Library index: ${status.lastError}`);
    } finally {
      status.running = false;
      status.phase = "idle";
      status.current = null;
    }
    return stats();
  }

  function stats() {
    const files = Object.entries(meta.files);
    return {
      libraryDir, indexDir, model: meta.model,
      files: files.length,
      fileList: files.map(([file, f]) => ({ file, chunks: f.chunks || 0, pages: f.pages || 0, error: f.error || null })),
      indexed: files.filter(([, f]) => f.chunks > 0).length,
      unreadable: files.filter(([, f]) => !f.chunks).map(([rel, f]) => ({ file: rel, reason: f.error })),
      chunks: meta.chunks.length,
      pages: files.reduce((sum, [, f]) => sum + (f.pages || 0), 0),
      updated: meta.updated || null,
      ...status,
    };
  }

  async function search(query, { k = 6, perFile = 2 } = {}) {
    if (!meta.chunks.length) return [];
    const [q] = await embed([query]);
    const dim = meta.dim;
    const scored = meta.chunks.map((chunk, i) => {
      let dot = 0;
      const base = i * dim;
      for (let d = 0; d < dim; d += 1) dot += vectors[base + d] * q[d];
      return { i, score: dot };
    }).sort((a, b) => b.score - a.score);
    // Words from the question give a small boost when they appear in the passage.
    const words = [...new Set(String(query).toLowerCase().match(/[a-z][a-z-]{3,}/g) || [])].filter((w) => !STOP.has(w));
    const top = scored.slice(0, 40).map(({ i, score }) => {
      const text = meta.chunks[i].text.toLowerCase();
      const hits = words.filter((w) => text.includes(w)).length;
      return { i, score: score + (words.length ? 0.04 * (hits / words.length) : 0) };
    }).sort((a, b) => b.score - a.score);
    const perFileCount = new Map();
    const out = [];
    const distinctiveSearch = distinctiveTerms(terms(query));
    const cosineOf = new Map(scored.map(({ i, score }) => [i, score]));
    for (const { i, score } of top) {
      if (!isRelevant(i, cosineOf.get(i) ?? score, distinctiveSearch)) continue;
      const chunk = meta.chunks[i];
      const n = perFileCount.get(chunk.file) || 0;
      if (n >= perFile) continue;
      perFileCount.set(chunk.file, n + 1);
      out.push({ ...chunk, score: Number(score.toFixed(4)), label: cite(chunk) });
      if (out.length >= k) break;
    }
    return out;
  }

  function cite(chunk) {
    const name = chunk.file.split(/[\\/]/).join("/");
    if (chunk.page == null) return name;
    return `${name}, ${chunk.section ? "section" : "p."} ${chunk.page}`;
  }

  function passages(hits) {
    return hits.map((hit, n) => `[${n + 1}] ${hit.label}\n${hit.text}`).join("\n\n");
  }

  // Documents the task names by title ("PRACTICA rope pump", "WHO Technical Note 9", "battery datasheet")
  // are added even when the similarity search misses them, so the bot can quote them instead of guessing.
  const NAME_STOP = new Set(["the", "and", "for", "pdf", "txt", "manual", "notes", "sheet", "product", "datasheet", "data", "report", "handbook", "guide", "standard", "chapter", "technical", "disaster", "relief", "with", "from", "added", "today", "library", "new", "documents", "reference", "revised", "nov", "full", "summary", "page", "series", "parts", "part", "water", "how", "work", "works", "africa", "emergencies", "wash", "note", "low"]);
  const norm = (t) => String(t || "").toLowerCase();
  function namedFiles(task) {
    const text = norm(task.title + "\n" + (task.details || ""));
    const words = new Set(text.split(/[^a-z0-9]+/).filter(Boolean));
    const numbers = new Set(text.match(/\b\d+\b/g) || []);
    const files = [...new Set(meta.chunks.map((c) => c.file))];
    const scored = [];
    for (const file of files) {
      if (/INDEX\.md$/i.test(file)) continue;
      const base = file.split(/[\\/]/).pop().replace(/\.[a-z]+$/i, "");
      const fw = [...new Set(norm(base).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !NAME_STOP.has(w) && !/^\d+$/.test(w)))];
      if (!fw.length) continue;
      const hit = fw.filter((w) => words.has(w));
      const tn = base.match(/technical note\s+(\d+)/i);
      const byNumber = tn && /technical notes?/i.test(text) && new RegExp("(^|[^0-9])" + tn[1] + "([^0-9]|$)").test(text) && hit.length >= 1;
      if (hit.length < Math.min(2, fw.length) && !byNumber) continue;
      const fn = (norm(base).match(/\b\d+\b/g) || []).filter((n) => n.length <= 2);
      if (fn.length && !tn && !fn.some((n) => numbers.has(n))) continue;
      scored.push({ file, score: hit.length / fw.length + hit.length * 0.1 + (byNumber ? 1 : 0) });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, 16).map((x) => x.file);
  }

  // ---- Hybrid keyword (BM25) scoring, built once per index state ----
  const BM_STOP = new Set([...STOP, "relief", "pod", "lime", "using", "each", "then", "say", "cite", "sources", "source", "page", "pages", "numbers", "number", "library", "task", "should", "would", "could", "also", "any", "all", "are", "was", "were", "been", "has", "had", "not", "but", "its", "into", "than", "them", "they", "these", "those", "what", "which"]);
  const stem = (w) => w.replace(/(ations?|ings?|edly|ies)$/, "").replace(/(es|s)$/, "").slice(0, 7);
  function terms(text) {
    return (String(text || "").toLowerCase().match(/[a-z][a-z-]{2,}|\d+(?:\.\d+)?/g) || []).filter((w) => !BM_STOP.has(w)).map(stem);
  }
  let bm = null;
  let bmKey = "";
  function bm25Index() {
    const key = meta.chunks.length + ":" + (meta.updated || "");
    if (bm && bmKey === key) return bm;
    const docs = meta.chunks.map((c) => {
      const tf = new Map();
      for (const t of terms(c.text)) tf.set(t, (tf.get(t) || 0) + 1);
      return tf;
    });
    const df = new Map();
    let total = 0;
    for (const tf of docs) {
      total += [...tf.values()].reduce((a, b) => a + b, 0);
      for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
    }
    bm = { docs, df, avg: total / Math.max(1, docs.length), n: docs.length };
    bmKey = key;
    return bm;
  }
  function bm25Scores(queryTerms) {
    const { docs, df, avg, n } = bm25Index();
    const k1 = 1.4;
    const b = 0.75;
    const out = new Float64Array(n);
    const qt = [...new Set(queryTerms)];
    for (let i = 0; i < n; i += 1) {
      const tf = docs[i];
      let len = 0;
      for (const v of tf.values()) len += v;
      let s = 0;
      for (const t of qt) {
        const f = tf.get(t);
        if (!f) continue;
        const d = df.get(t) || 0;
        const idf = Math.log(1 + (n - d + 0.5) / (d + 0.5));
        s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * (len / avg)));
      }
      out[i] = s;
    }
    return out;
  }

  // Key phrases and words from the task, plus a few related terms, so pages that use the source's wording are found.
  const EXPAND = [
    [/supply categor|categor/i, ["categories", "population", "medium", "small", "large", "people"]],
    [/population|people|person/i, ["population", "people"]],
    [/power outage|outage|power/i, ["electricity", "power", "outages", "generators", "generator"]],
    [/generator/i, ["generators", "generator", "backup"]],
    [/communication/i, ["telecommunications", "communications", "cell"]],
    [/drinking water|potable/i, ["potable", "drinking", "water"]],
    [/temperature|cold|winter/i, ["temperature"]],
    [/chlorin/i, ["chlorine"]],
    [/pump/i, ["pump", "head", "lift"]],
  ];
  function queryTermsFor(task) {
    const text = task.title.replace(/^[a-z ]+:\s*/i, "") + "\n" + (task.details || "");
    const out = terms(text);
    for (const [re, extra] of EXPAND) if (re.test(text)) out.push(...extra.map(stem));
    return out;
  }

  async function embedScores(query) {
    const [q] = await embed([query]);
    const dim = meta.dim;
    const out = new Float64Array(meta.chunks.length);
    for (let i = 0; i < meta.chunks.length; i += 1) {
      let dot = 0;
      const base = i * dim;
      for (let d = 0; d < dim; d += 1) dot += vectors[base + d] * q[d];
      out[i] = dot;
    }
    return out;
  }

  const chunkKey = (c) => c.file + "#" + c.text.replace(/\s+/g, " ").trim();

  // Adds the next chunk of the same file after a chosen chunk, when room allows, so a passage cut mid-page is completed.
  function withNeighbour(i, chosen, limitPerFile, counts) {
    const c = meta.chunks[i];
    const next = meta.chunks[i + 1];
    if (!next || next.file !== c.file) return null;
    if ((counts.get(c.file) || 0) >= limitPerFile) return null;
    if (chosen.has(chunkKey(next))) return null;
    return i + 1;
  }


  // ---- Relevance cutoff (28 Dec 2026) ----
  // Reciprocal-rank fusion always has a top 14, even when nothing in the library is about the question.
  // Some earlier jobs were padded with biosand, pump and solar passages that way.
  // A passage is kept only when it shares a distinctive query word (a word that is not common filler)
  // or its embedding similarity is very high. If nothing qualifies, fewer passages (or none) are returned.
  const COMMON = new Set(["and", "for", "how", "the", "bot", "labs", "lab", "use", "used", "using", "make", "made", "good", "best", "new", "old", "one", "two", "way", "ways", "can", "get", "got", "need", "want", "work", "job", "top", "see", "per", "via", "not", "but", "its", "our", "you", "are", "was", "were", "has", "had", "been", "will", "would", "could", "should", "also", "any", "all", "may", "into", "than", "them", "they", "these", "those", "research", "check", "engineering", "test", "review", "find", "write", "build"]);
  const MIN_COSINE = 0.42;
  const STRONG_COSINE = 0.72;
  function distinctiveTerms(queryTerms) {
    const { df, n } = bm25Index();
    const out = [];
    for (const t of new Set(queryTerms)) {
      if (t.length < 3 || COMMON.has(t) || /^\d/.test(t)) continue;
      const d = df.get(t) || 0;
      // Words that appear in more than 12% of passages are too common to prove relevance.
      if (n >= 50 && d / n > 0.12) continue;
      out.push(t);
    }
    return out;
  }
  function chunkHasTerm(i, term) {
    const text = meta.chunks[i].text.toLowerCase();
    // Match the stem as a prefix of a word, the same way BM25 stems the passage.
    return text.includes(term);
  }
  function termHits(i, distinctive) {
    return distinctive.filter((t) => chunkHasTerm(i, t)).length;
  }
  function isRelevant(i, cosine, distinctive) {
    const hits = termHits(i, distinctive);
    // Two distinctive words, or one distinctive word with a solid embedding match.
    // One weak word ("mobile" in a Powerwall manual, "toaster" in a farm caption) is not enough.
    if (hits >= 2 && cosine >= 0.55) return true;
    if (hits >= 1 && cosine >= 0.62) return true;
    return false;
  }

  async function contextForTask(task, k = 5) {
    if (!meta.chunks.length) return null;
    const query = (task.title.replace(/^[a-z ]+:\s*/i, "") + "\n" + (task.details || "")).trim();
    const named = namedFiles(task);
    // A named-document task asks for a summary of several listed documents (e.g. "Library: summarise ...").
    const namedDocumentTask = named.length >= 4 && /^\s*library\b|summar/i.test(task.title);
    const qt = queryTermsFor(task);
    const bmScores = bm25Scores(qt);
    const emScores = await embedScores(query);
    const order = (arr, filter) => [...arr.keys()].filter((i) => !filter || filter(i)).sort((a, b) => arr[b] - arr[a]);

    const chosen = new Set();
    const counts = new Map();
    const out = [];
    const add = (i, limit) => {
      const c = meta.chunks[i];
      const key = chunkKey(c);
      if (chosen.has(key)) return false;
      if ((counts.get(c.file) || 0) >= limit) return false;
      chosen.add(key);
      counts.set(c.file, (counts.get(c.file) || 0) + 1);
      out.push({ ...c, score: Number((emScores[i] || 0).toFixed(4)), label: cite(c) });
      return true;
    };

    // Within one document, BM25 over that document's own chunks, ignoring words that are just its title,
    // so the pages about the question win over the cover and contents pages.
    const withinFile = (file, n) => {
      const ids = [];
      meta.chunks.forEach((c, i) => { if (c.file === file) ids.push(i); });
      const nameWords = new Set(terms(file));
      const use = [...new Set(qt.filter((t) => !nameWords.has(t)))];
      const df = new Map();
      const tfs = ids.map((i) => { const tf = new Map(); for (const t of terms(meta.chunks[i].text)) tf.set(t, (tf.get(t) || 0) + 1); return tf; });
      for (const tf of tfs) for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
      const lens = tfs.map((tf) => [...tf.values()].reduce((a, b) => a + b, 0));
      const avg = lens.reduce((a, b) => a + b, 0) / Math.max(1, lens.length);
      const scored = tfs.map((tf, j) => {
        let s = 0;
        for (const t of use) {
          const f = tf.get(t);
          if (!f) continue;
          const d = df.get(t) || 0;
          s += Math.log(1 + (tfs.length - d + 0.5) / (d + 0.5)) * (f * 2.4) / (f + 1.4 * (0.25 + 0.75 * (lens[j] / avg)));
        }
        return { i: ids[j], s };
      }).sort((a, b) => b.s - a.s);
      const picks = [];
      for (const { i } of scored) {
        if (picks.length >= n) break;
        // Skip a chunk on a page already picked, so the pages differ.
        if (picks.some((p) => meta.chunks[p].page === meta.chunks[i].page && meta.chunks[p].page != null)) continue;
        picks.push(i);
      }
      return picks;
    };

    let budget = 26000; // characters of passage text, to stay inside the model's context
    const addB = (i, limit) => {
      if (budget - meta.chunks[i].text.length < 0) return false;
      const ok = add(i, limit);
      if (ok) budget -= meta.chunks[i].text.length;
      return ok;
    };

    if (namedDocumentTask) {
      // Named-document task (e.g. the Library summary): every named document gets its own labelled passages.
      for (const file of named) {
        const [pick] = withinFile(file, 1);
        if (pick == null) continue;
        addB(pick, 1);
      }
    } else {
      // Documents the task names come first, with their best pages for the question.
      const distinctiveNamed = distinctiveTerms(qt);
      for (const [n, file] of named.entries()) {
        // The document the task is mainly about gets its best 4 pages; other named documents get their best page.
        const lim = n === 0 ? 9 : 3;
        for (const i of withinFile(file, n === 0 ? 5 : 1)) {
          // A filename match alone is not enough: "low-risk" used to pull in Low's drawing book.
          if (!isRelevant(i, emScores[i], distinctiveNamed) && !/Projects[\\/]/i.test(file)) continue;
          addB(i, lim);
          // The next chunk often finishes the same page, so keep it even when the page number matches.
          const nb = withNeighbour(i, chosen, lim, counts);
          if (nb != null && (isRelevant(nb, emScores[nb], distinctiveNamed) || /Projects[\\/]/i.test(nb.file))) addB(nb, lim);
        }
      }
      // Hybrid: reciprocal rank fusion of embedding and BM25 candidates, with a per-document quota.
      const candidates = new Set([...order(emScores).slice(0, 60), ...order(bmScores).slice(0, 60)]);
      const rank = (arr) => { const r = new Map(); order(arr).forEach((i, n) => r.set(i, n)); return r; };
      const er = rank(emScores);
      const br = rank(bmScores);
      const distinctive = distinctiveTerms(qt);
      const fused = [...candidates].map((i) => ({
        i,
        s: 1 / (60 + er.get(i)) + 1.3 / (60 + br.get(i)),
      })).filter(({ i }) => !/INDEX\.md$/i.test(meta.chunks[i].file))
        .filter(({ i }) => isRelevant(i, emScores[i], distinctive))
        .sort((a, b) => b.s - a.s);
      const quota = named.length ? 2 : 3;
      for (const { i } of fused) {
        if (out.length >= 14) break;
        if (chosen.has(chunkKey(meta.chunks[i]))) continue;
        if (!addB(i, quota)) continue;
        if (out.length < 14) {
          const nb = withNeighbour(i, chosen, quota, counts);
          if (nb != null && meta.chunks[nb].page !== meta.chunks[i].page && isRelevant(nb, emScores[nb], distinctive)) addB(nb, quota);
        }
      }
    }
    if (!out.length) return null;
    // Group passages by document and label each document, so the bot can see which documents it has.
    const files = [...new Set(out.map((h) => h.file))];
    const grouped = [];
    for (const f of files) for (const h of out) if (h.file === f) grouped.push(h);
    const indexOf = new Map(grouped.map((h, n) => [h, n + 1]));
    const blocks = files.map((f, d) => {
      const items = grouped.filter((h) => h.file === f);
      return "DOCUMENT " + String.fromCharCode(65 + d) + ": " + f.split(/[\\/]/).join("/") + "\n" + items.map((h) => "[" + indexOf.get(h) + "] " + h.label + "\n" + h.text).join("\n\n");
    });
    return {
      text: "Documents supplied (" + files.length + "): " + files.map((f, d) => String.fromCharCode(65 + d) + " = " + f.split(/[\\/]/).pop()).join("; ") + "\n\n" + blocks.join("\n\n"),
      sources: grouped.map((hit) => ({ label: hit.label, file: hit.file, page: hit.page, score: hit.score })),
      passages: grouped.map((hit) => ({ label: hit.label, file: hit.file, page: hit.page, text: hit.text })),
      documents: files.map((f) => f.split(/[\\/]/).join("/")),
      namedDocumentTask: namedDocumentTask,
    };
  }

  load();
  return { reindex, stats, search, passages, contextForTask, cite };
}

const STOP = new Set(["what", "which", "where", "when", "does", "have", "with", "from", "that", "this", "your", "about", "there", "their", "into", "library", "find", "please", "tell", "give", "list", "some"]);

