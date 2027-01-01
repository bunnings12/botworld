import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const STUDY_PRIORITY = 10;
const PRIORITY_STUDY = 5; // Research Skills: ahead of other study, behind real tasks (priority 0).

function studyPriority(record) {
  return record.priority === PRIORITY_STUDY ? PRIORITY_STUDY : STUDY_PRIORITY;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

function norm(file) {
  return String(file || "").replace(/\\/g, "/").toLowerCase();
}

function citationOf(chunk) {
  const name = String(chunk.file || "").split(/[\\/]/).join("/");
  if (chunk.page == null) return name;
  return name + ", " + (chunk.section ? "section" : "p.") + " " + chunk.page;
}

export function createUniversity({ dataDir, libraryIndexDir, ollamaBase, queue, tasks, log = () => {} }) {
  const packsFile = path.join(dataDir, "study-packs.json");
  const academicsFile = path.join(dataDir, "academics.json");
  let packs = readJson(packsFile, { packs: [] }).packs || [];
  let academics = readJson(academicsFile, { records: [] });
  if (!Array.isArray(academics.records)) academics.records = [];
  let active = null;
  const deferred = [];
  // Started when the server starts, outside any queue job, so a deferred study rejoins the real queue.
  const deferTimer = setInterval(() => {
    if (!deferred.length || taskWaiting()) return;
    const next = deferred.shift();
    queue.run("study", "Study: " + next.pack.name, next.run, { priority: studyPriority(next.record) }).catch((error) => {
      next.record.status = "failed";
      next.record.error = error.message;
      saveAcademics();
    });
  }, 1500);
  deferTimer.unref?.();

  function savePacks() { writeJson(packsFile, { packs }); }
  function saveAcademics() { writeJson(academicsFile, academics); }

  function loadChunks() {
    const index = readJson(path.join(libraryIndexDir, "index.json"), { chunks: [] });
    return Array.isArray(index.chunks) ? index.chunks : [];
  }

  function packFiles(pack, chunks) {
    const prefixes = (pack.prefixes || []).map(norm);
    const files = new Set();
    for (const chunk of chunks) {
      const file = norm(chunk.file);
      if (prefixes.some((prefix) => file.startsWith(prefix) || file.includes(prefix))) files.add(chunk.file);
    }
    return [...files];
  }

  function publicPack(pack, chunks) {
    const files = packFiles(pack, chunks);
    const passages = chunks.filter((chunk) => files.includes(chunk.file)).length;
    return { ...pack, files, fileCount: files.length, passages };
  }

  function listPacks() {
    const chunks = loadChunks();
    return packs.map((pack) => publicPack(pack, chunks));
  }

  function createPack({ name, description = "", prefixes = [] }) {
    name = String(name || "").trim().slice(0, 80);
    if (!name) throw Object.assign(new Error("Give the study pack a name."), { status: 400 });
    const clean = (Array.isArray(prefixes) ? prefixes : String(prefixes).split(/\n/)).map((item) => String(item).trim()).filter(Boolean);
    if (!clean.length) throw Object.assign(new Error("Choose at least one library folder or file."), { status: 400 });
    const pack = { id: randomUUID(), name, description: String(description || "").trim().slice(0, 300), prefixes: clean, createdAt: new Date().toISOString() };
    const chunks = loadChunks();
    if (!packFiles(pack, chunks).length) throw Object.assign(new Error("No indexed library files match that pack."), { status: 400 });
    packs.push(pack);
    savePacks();
    return publicPack(pack, chunks);
  }

  function taskWaiting() {
    const list = tasks.list ? tasks.list() : [];
    return list.some((task) => task.status === "queued" || task.status === "working");
  }

  function passageKey(chunk) {
    return citationOf(chunk);
  }

  function botKey(record) {
    return String(record.bot || record.model || record.botName || "");
  }

  function hashSlot(text) {
    let h = 2166136261;
    for (const ch of String(text || "")) {
      h ^= ch.charCodeAt(0);
      h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % 1000) / 1000;
  }

  function studiedPassages(packId, bot) {
    const mine = new Set();
    const others = new Set();
    const fileMine = new Map();
    let sessions = 0;
    for (const rec of academics.records) {
      if (rec.packId !== packId || !Array.isArray(rec.passages) || !rec.passages.length) continue;
      const same = botKey(rec) === String(bot || "");
      if (same) sessions += 1;
      for (const citation of rec.passages) {
        if (same) mine.add(citation);
        else others.add(citation);
      }
    }
    return { mine, others, sessions };
  }

  function looksLikeFrontMatter(text) {
    const head = text.slice(0, 700);
    if (/gutenberg|library stamp|digitized by/i.test(text)) return true;
    if (/\b(preface|foreword|acknowledgements|acknowledgments)\b/i.test(head)) return true;
    if (/creative commons|all rights reserved|licensed under|this work is licensed|\blicen[cs]e\b/i.test(head) && /copyright|licen[cs]e|permission|redistribut/i.test(head)) return true;
    if (/\bcopyright\b/i.test(head) && /all rights reserved|permission|published by|isbn/i.test(head)) return true;
    return false;
  }

  function pickPassages(pack, chunks, count = 3, record = {}) {
    const files = packFiles(pack, chunks);
    const contentsPages = new Set();
    for (const chunk of chunks) {
      if (!files.includes(chunk.file) || chunk.page == null) continue;
      const text = String(chunk.text || "");
      const leaders = (text.match(/\.\s+\d{2,3}\b/g) || []).length;
      const numbered = (text.match(/\b\d{2,3}\.\s+[A-Za-z]/g) || []).length;
      const indexHeading = /(^|\n)\s*index\s*(\n|$)/i.test(text);
      if (/\bcontents\b/i.test(text) || indexHeading || leaders >= 6 || numbered >= 8) contentsPages.add(chunk.file + "#" + chunk.page);
    }
    const byPage = new Map();
    for (const chunk of chunks) {
      const text = String(chunk.text || "").trim();
      if (!files.includes(chunk.file) || text.length < 500 || chunk.page == null) continue;
      if (/index\.md$/i.test(String(chunk.file))) continue;
      if (looksLikeFrontMatter(text)) continue;
      if (contentsPages.has(chunk.file + "#" + chunk.page)) continue;
      const key = chunk.file + "#" + chunk.page;
      const prev = byPage.get(key);
      if (!prev || text.length > String(prev.text || "").trim().length) byPage.set(key, chunk);
    }
    const byFile = new Map();
    for (const chunk of byPage.values()) {
      if (!byFile.has(chunk.file)) byFile.set(chunk.file, []);
      byFile.get(chunk.file).push(chunk);
    }
    for (const pages of byFile.values()) pages.sort((a, b) => Number(a.page) - Number(b.page));

    const bot = botKey(record);
    const history = studiedPassages(pack.id, bot);
    const slot = hashSlot(bot + "|" + pack.id);
    const fileNames = [...byFile.keys()].sort((a, b) => String(a).localeCompare(String(b)));
    if (!fileNames.length) return [];

    function fileScore(file) {
      const pages = byFile.get(file);
      let mine = 0;
      let others = 0;
      for (const chunk of pages) {
        const key = passageKey(chunk);
        if (history.mine.has(key)) mine += 1;
        else if (history.others.has(key)) others += 1;
      }
      const unstudied = pages.some((chunk) => !history.mine.has(passageKey(chunk)));
      return { mine, others, unstudied };
    }

    const ranked = fileNames.map((file, index) => {
      const score = fileScore(file);
      const rotated = (index / fileNames.length - slot - history.sessions * 0.17 + 4) % 1;
      return { file, ...score, rotated };
    }).sort((a, b) => {
      if (a.unstudied !== b.unstudied) return a.unstudied ? -1 : 1;
      if (a.mine !== b.mine) return a.mine - b.mine;
      if (a.others !== b.others) return a.others - b.others;
      return a.rotated - b.rotated;
    });

    function choosePage(file, allowStudied) {
      const pages = byFile.get(file);
      const open = pages.filter((chunk) => allowStudied || !history.mine.has(passageKey(chunk)));
      if (!open.length) return null;
      const fresh = open.filter((chunk) => !history.others.has(passageKey(chunk)));
      const pool = fresh.length ? fresh : open;
      const fraction = (slot + history.sessions * 0.38196601125) % 1;
      const target = fraction * (pages.length - 1);
      let best = pool[0];
      let bestDist = Infinity;
      for (const chunk of pool) {
        const pos = pages.indexOf(chunk);
        const dist = Math.abs(pos - target);
        if (dist < bestDist) { best = chunk; bestDist = dist; }
      }
      return best;
    }

    const chosen = [];
    const used = new Set();
    for (const allowStudied of [false, true]) {
      for (const item of ranked) {
        if (chosen.length >= count) break;
        if (used.has(item.file)) continue;
        const page = choosePage(item.file, allowStudied);
        if (!page) continue;
        used.add(item.file);
        chosen.push(page);
      }
    }
    return chosen;
  }

  async function askModel(model, passages) {
    const sources = passages.map((chunk, i) => "[" + (i + 1) + "] " + citationOf(chunk) + "\n" + String(chunk.text).slice(0, 1400)).join("\n\n");
    const prompt = [
      "You are studying library passages for LimeLab.",
      "Write exactly one short study note for each passage.",
      "Each note must be one or two sentences.",
      "Start each note with the passage number in square brackets, like [1], and then copy that passage citation exactly, also in square brackets.",
      "Example: [1] A short note about the passage. [Books/Example.pdf, p. 4]",
      "Do not write a note that has no citation. Do not invent files or pages.",
      "Use only these passages:",
      sources,
    ].join("\n\n");
    const res = await fetch(ollamaBase + "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, stream: false, options: { temperature: 0.2 }, messages: [{ role: "user", content: prompt }], ...(/^(gemma4|qwen3\.5)(:|$)/i.test(String(model || "")) ? { think: false } : {}) }),
      signal: AbortSignal.timeout(180000),
    });
    if (!res.ok) throw new Error("Ollama responded with HTTP " + res.status);
    const raw = await res.text();
    let text = "";
    try { text = JSON.parse(raw).message?.content || ""; } catch {
      text = raw.split(/\r?\n/).filter(Boolean).map((line) => { try { return JSON.parse(line).message?.content || ""; } catch { return ""; } }).join("");
    }
    return String(text).replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  }

  function citedNotes(answer, passages) {
    const allowed = passages.map((chunk) => ({ citation: citationOf(chunk), file: String(chunk.file).split(/[\\/]/).join("/"), page: chunk.page, section: Boolean(chunk.section) }));
    const notes = [];
    for (const line of String(answer || "").split(/\r?\n/)) {
      const clean = line.replace(/^\s*[-*\d.)]+\s*/, "").trim();
      if (!clean) continue;
      let hit = allowed.find((item) => clean.includes(item.citation));
      if (!hit) {
        const marker = clean.match(/^\[(\d+)\]/) || clean.match(/\[(\d+)\]\s*$/);
        if (marker) hit = allowed[Number(marker[1]) - 1];
      }
      if (!hit) continue;
      let text = clean.replace(/^\[\d+\]\s*/, "").trim();
      if (!text.includes(hit.citation)) text = text + " [" + hit.citation + "]";
      notes.push({ text, file: hit.file, page: hit.page, citation: hit.citation });
    }
    return notes;
  }

  async function runStudy(record, pack) {
    const chunks = loadChunks();
    const passages = pickPassages(pack, chunks, 3, record);
    if (!passages.length) throw new Error("This pack has no readable passages.");
    record.passages = passages.map((chunk) => citationOf(chunk));
    const answer = await askModel(record.model, passages);
    const notes = citedNotes(answer, passages);
    record.rawAnswer = answer.slice(0, 4000);
    record.notes = notes;
    record.finishedAt = new Date().toISOString();
    if (!notes.length) {
      record.status = "failed";
      record.error = "The bot did not cite a real file and page, so no notes were kept.";
    } else {
      record.status = "studied";
      record.error = null;
    }
    saveAcademics();
    log("Study finished: " + record.botName + " / " + pack.name + " / " + record.status + " / " + notes.length + " cited notes");
  }

  function makeRun(record, pack) {
    const run = async () => {
      if (taskWaiting()) {
        record.status = "queued";
        record.error = "A real task is waiting, so study is waiting.";
        saveAcademics();
        if (queue.skipCooldown) queue.skipCooldown();
        // Leave the queue job's async context, otherwise the retry would run immediately and skip the queue.
        deferred.push({ record, pack, run });
        return;
      }
      record.status = "studying";
      record.startedAt = new Date().toISOString();
      active = record.id;
      saveAcademics();
      try { await runStudy(record, pack); }
      catch (error) {
        record.status = "failed";
        record.error = error.message;
        record.finishedAt = new Date().toISOString();
        saveAcademics();
      } finally { active = null; }
    };
    return run;
  }

  function startStudy({ packId, bot, botName, model, front = false }) {
    const pack = packs.find((item) => item.id === packId);
    if (!pack) throw Object.assign(new Error("That study pack was not found."), { status: 404 });
    model = String(model || "qwen2.5:14b");
    const record = {
      id: randomUUID(),
      packId: pack.id,
      packName: pack.name,
      bot: String(bot || model),
      botName: String(botName || bot || model),
      model,
      status: "queued",
      queuedAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      notes: [],
      passages: [],
      error: null,
    };
    if (front === true) record.priority = PRIORITY_STUDY;
    academics.records.unshift(record);
    saveAcademics();
    const run = makeRun(record, pack);
    queue.run("study", "Study: " + pack.name, run, { priority: studyPriority(record) }).catch((error) => {
      record.status = "failed";
      record.error = error.message;
      saveAcademics();
    });
    return record;
  }

  // Performance tuning 31 Dec 2026: study sessions left "queued" (or interrupted while "studying") in
  // academics.json are put back on the queue when the server starts, so a restart does not lose them.
  // They are grouped by model to avoid reloading a model for every session.
  function restoreQueuedStudy() {
    const pending = academics.records.filter((rec) => rec.status === "queued" || rec.status === "studying");
    if (!pending.length) return;
    const modelOrder = [];
    for (const rec of [...pending].sort((a, b) => String(a.queuedAt).localeCompare(String(b.queuedAt)))) {
      if (!modelOrder.includes(rec.model)) modelOrder.push(rec.model);
    }
    pending.sort((a, b) => modelOrder.indexOf(a.model) - modelOrder.indexOf(b.model) || String(a.queuedAt).localeCompare(String(b.queuedAt)));
    let restored = 0;
    for (const record of pending) {
      const pack = packs.find((item) => item.id === record.packId);
      if (!pack) continue;
      record.status = "queued";
      record.startedAt = null;
      queue.run("study", "Study: " + pack.name, makeRun(record, pack), { priority: studyPriority(record) }).catch((error) => {
        record.status = "failed";
        record.error = error.message;
        saveAcademics();
      });
      restored += 1;
    }
    saveAcademics();
    log("Study queue restored after start: " + restored + " sessions, grouped by model");
  }
  setTimeout(restoreQueuedStudy, 3000).unref?.();

  function snapshot() {
    const records = academics.records;
    const bots = {};
    for (const record of records) {
      const key = record.botName || record.bot;
      if (!bots[key]) bots[key] = { bot: key, model: record.model, studied: 0, notes: 0, lastStudiedAt: null, packs: [] };
      if (record.status === "studied") {
        bots[key].studied += 1;
        bots[key].notes += (record.notes || []).length;
        if (!bots[key].lastStudiedAt || record.finishedAt > bots[key].lastStudiedAt) bots[key].lastStudiedAt = record.finishedAt;
        if (!bots[key].packs.includes(record.packName)) bots[key].packs.push(record.packName);
      }
    }
    return {
      packs: listPacks(),
      records,
      bots: Object.values(bots),
      active,
      queue: queue.status(),
    };
  }

  function mount(app) {
    app.get("/api/school", (_req, res) => res.json(snapshot()));
    app.get("/api/school/reviewer", (_req, res) => {
      res.json(readJson(path.join(dataDir, "reviewer-results.json"), { summary: { text: "No Reviewer test results yet." }, cases: [] }));
    });
    app.post("/api/school/packs", (req, res) => {
      try { res.status(201).json({ pack: createPack(req.body || {}) }); }
      catch (error) { res.status(error.status || 500).json({ error: error.message }); }
    });
    app.post("/api/school/study", (req, res) => {
      try { res.status(202).json({ record: startStudy(req.body || {}) }); }
      catch (error) { res.status(error.status || 500).json({ error: error.message }); }
    });
  }

  return { mount, snapshot, createPack, startStudy, listPacks };
}
