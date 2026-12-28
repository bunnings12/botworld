// The library: reads D:\Library (PDF, EPUB, MD, TXT), cuts the text into passages, embeds them with a
// local Ollama embedding model and keeps the index in data/library-index. Only new or changed files are redone.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import zlib from "node:zlib";

const TEXT_EXT = new Set([".pdf", ".epub", ".md", ".txt", ".markdown"]);
const SKIP_DIRS = new Set(["_index", "reference images"]);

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

export function createLibrary({ libraryDir, indexDir, ollamaBase, embedModel = "", log = console.log }) {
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

  async function reindex({ force = false } = {}) {
    if (status.running) return stats();
    if (!libraryDir || !fs.existsSync(libraryDir)) {
      status.lastError = `Library folder not found: ${libraryDir}`;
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
    for (const { i, score } of top) {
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

  async function contextForTask(task, k = 5) {
    const query = `${task.title.replace(/^[a-z ]+:\s*/i, "")}\n${task.details || ""}`.trim();
    const hits = await search(query, { k });
    if (!hits.length) return null;
    return { text: passages(hits), sources: hits.map((hit) => ({ label: hit.label, file: hit.file, page: hit.page, score: hit.score })) };
  }

  load();
  return { reindex, stats, search, passages, contextForTask, cite };
}

const STOP = new Set(["what", "which", "where", "when", "does", "have", "with", "from", "that", "this", "your", "about", "there", "their", "into", "library", "find", "please", "tell", "give", "list", "some"]);
