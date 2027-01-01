// Token usage counter (2 Jan 2027).
// Watches every call LimeLab makes to Ollama's /api/chat, /api/generate and /api/embed by wrapping
// the global fetch, and appends Ollama's final stats to data/token-usage.jsonl.
// It never changes a response and never throws into a job: any logging problem is swallowed.
import fs from "node:fs";
import path from "node:path";

const TRACKED = new Set(["/api/chat", "/api/generate", "/api/embed", "/api/embeddings"]);
const MAX_BYTES = 20 * 1024 * 1024; // roll the log into daily totals past this size

export function createTokenUsage({ dataDir, ollamaBase, getJob = () => null, log = () => {} }) {
  const file = path.join(dataDir, "token-usage.jsonl");
  const rollupFile = path.join(dataDir, "token-usage-rollup.json");
  const sinceFile = path.join(dataDir, "token-usage-since.json");
  let ollamaOrigin = "";
  try { ollamaOrigin = new URL(ollamaBase).origin; } catch { ollamaOrigin = "http://127.0.0.1:11434"; }

  function readJson(p, fallback) {
    try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return fallback; }
  }
  function writeJson(p, value) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = p + "." + process.pid + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(value), "utf8");
    fs.renameSync(tmp, p);
  }

  // "Counting since" is the moment counting was switched on, kept across restarts.
  let since = readJson(sinceFile, null)?.since || null;
  if (!since) {
    since = new Date().toISOString();
    try { writeJson(sinceFile, { since }); } catch (error) { log("Token counter: could not save start time: " + error.message); }
  }

  function jobInfo() {
    let job = null;
    try { job = getJob(); } catch { job = null; }
    const kind = String(job?.kind || "");
    const label = String(job?.label || "");
    let type = "other";
    if (/grading/i.test(label)) type = "grading";
    else if (/drill/i.test(label)) type = "drill";
    else if (kind === "study") type = "study";
    else if (kind === "chat" || kind === "librarian") type = "chat";
    else if (kind === "briefing") type = "briefing";
    else if (kind === "security") type = "security";
    else if (kind === "task" || kind === "review") type = "task";
    else if (kind === "library" || kind === "indexing") type = "library";
    else if (kind === "newsroom") type = "newsroom";
    else if (kind) type = kind;
    return { type, label: label.slice(0, 80) };
  }

  function num(v) { return Number.isFinite(v) ? v : 0; }

  function rollIfBig() {
    let size = 0;
    try { size = fs.statSync(file).size; } catch { return; }
    if (size < MAX_BYTES) return;
    const rollup = readJson(rollupFile, { days: {} });
    const keep = [];
    const cutoff = Date.now() - 2 * 86400000;
    for (const rec of readRecords(false)) {
      if (new Date(rec.t).getTime() >= cutoff) { keep.push(rec); continue; }
      addToRollup(rollup, rec);
    }
    writeJson(rollupFile, rollup);
    const tmp = file + ".roll.tmp";
    fs.writeFileSync(tmp, keep.map((r) => JSON.stringify(r)).join("\n") + (keep.length ? "\n" : ""), "utf8");
    fs.renameSync(tmp, file);
  }

  function record(entry) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.appendFileSync(file, JSON.stringify(entry) + "\n", "utf8");
      rollIfBig();
    } catch (error) {
      try { log("Token counter: could not save a record: " + error.message); } catch {}
    }
  }

  function fromFinal(obj, model, endpoint, job, startedAt) {
    if (!obj || typeof obj !== "object") return;
    const read = num(obj.prompt_eval_count);
    const gen = num(obj.eval_count);
    if (!read && !gen && !obj.done) return;
    record({
      t: new Date().toISOString(),
      model: String(obj.model || model || "unknown"),
      endpoint,
      kind: job.type,
      label: job.label,
      read,
      gen,
      total_duration: num(obj.total_duration),
      load_duration: num(obj.load_duration),
      prompt_eval_duration: num(obj.prompt_eval_duration),
      eval_duration: num(obj.eval_duration),
      ms: Date.now() - startedAt,
    });
  }

  function parseFinal(text) {
    const trimmed = String(text || "").trim();
    if (!trimmed) return null;
    try { return JSON.parse(trimmed); } catch { /* streamed: one JSON object per line */ }
    const lines = trimmed.split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const obj = JSON.parse(lines[i]);
        if (obj && obj.done) return obj;
      } catch { /* skip a broken line */ }
    }
    return null;
  }

  async function watch(response, model, endpoint, job, startedAt) {
    try {
      if (!response || !response.ok) return;
      const text = await response.text();
      fromFinal(parseFinal(text), model, endpoint, job, startedAt);
    } catch { /* aborted or unreadable: nothing to count */ }
  }

  function targetOf(input, init) {
    try {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
      if (!raw) return null;
      const url = new URL(raw, ollamaOrigin);
      if (url.origin !== ollamaOrigin || !TRACKED.has(url.pathname)) return null;
      const method = String(init?.method || (typeof input === "object" && input?.method) || "GET").toUpperCase();
      if (method !== "POST") return null;
      return url.pathname;
    } catch { return null; }
  }

  function modelOf(init) {
    try {
      if (typeof init?.body === "string") return String(JSON.parse(init.body).model || "");
    } catch {}
    return "";
  }

  const originalFetch = globalThis.fetch;
  function install() {
    if (globalThis.fetch.__limelabTokens) return;
    const wrapped = async function fetch(input, init) {
      const endpoint = targetOf(input, init);
      if (!endpoint) return originalFetch.call(this, input, init);
      const job = jobInfo();
      const model = modelOf(init);
      const startedAt = Date.now();
      const response = await originalFetch.call(this, input, init);
      try {
        if (response.ok && response.body) {
          const copy = response.clone();
          watch(copy, model, endpoint, job, startedAt);
        }
      } catch { /* never disturb the caller */ }
      return response;
    };
    wrapped.__limelabTokens = true;
    globalThis.fetch = wrapped;
  }

  function readRecords(includeRollup = true) {
    const out = [];
    try {
      for (const line of fs.readFileSync(file, "utf8").split("\n")) {
        if (!line.trim()) continue;
        try { out.push(JSON.parse(line)); } catch { /* skip a damaged line */ }
      }
    } catch (error) {
      if (error.code !== "ENOENT") { try { log("Token counter: could not read log: " + error.message); } catch {} }
    }
    return out;
  }

  function blank() { return { calls: 0, read: 0, gen: 0, evalNs: 0, promptNs: 0, loadNs: 0, totalNs: 0 }; }
  function add(acc, rec) {
    acc.calls += rec.calls ?? 1;
    acc.read += num(rec.read);
    acc.gen += num(rec.gen);
    acc.evalNs += num(rec.eval_duration ?? rec.evalNs);
    acc.promptNs += num(rec.prompt_eval_duration ?? rec.promptNs);
    acc.loadNs += num(rec.load_duration ?? rec.loadNs);
    acc.totalNs += num(rec.total_duration ?? rec.totalNs);
  }
  function finish(acc) {
    const tps = acc.evalNs > 0 ? acc.gen / (acc.evalNs / 1e9) : 0;
    const readTps = acc.promptNs > 0 ? acc.read / (acc.promptNs / 1e9) : 0;
    return { ...acc, total: acc.read + acc.gen, tokensPerSecond: Math.round(tps * 10) / 10, readTokensPerSecond: Math.round(readTps * 10) / 10 };
  }
  function addToRollup(rollup, rec) {
    const day = localDay(rec.t);
    const key = day + "|" + rec.model + "|" + rec.kind;
    const slot = rollup.days[key] || (rollup.days[key] = { day, model: rec.model, kind: rec.kind, ...blank() });
    add(slot, rec);
  }
  function localDay(iso) {
    const d = new Date(iso);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function localHour(iso) {
    const d = new Date(iso);
    return localDay(iso) + " " + String(d.getHours()).padStart(2, "0") + ":00";
  }

  function summary(range = "all") {
    let records = readRecords();
    const today = localDay(new Date().toISOString());
    const rolled = range === "today" ? [] : Object.values(readJson(rollupFile, { days: {} }).days || {});
    if (range === "today") records = records.filter((rec) => localDay(rec.t) === today);
    const rollup = readJson(rollupFile, { days: {} });
    const totals = blank();
    const byModel = new Map();
    const byKind = new Map();
    const byDay = new Map();
    const bump = (map, key, rec, extra = {}) => {
      const slot = map.get(key) || { key, ...extra, ...blank() };
      add(slot, rec);
      map.set(key, slot);
    };
    for (const rec of records) {
      add(totals, rec);
      bump(byModel, rec.model, rec, { model: rec.model });
      bump(byKind, rec.kind, rec, { kind: rec.kind });
      bump(byDay, localDay(rec.t), rec, { day: localDay(rec.t) });
    }
    for (const rec of rolled) {
      add(totals, rec);
      bump(byModel, rec.model, rec, { model: rec.model });
      bump(byKind, rec.kind, rec, { kind: rec.kind });
      bump(byDay, rec.day, rec, { day: rec.day });
    }
    // Hourly timeline for the last 48 hours.
    const hours = new Map();
    const sinceMs = Date.now() - 48 * 3600000;
    for (const rec of records) {
      if (new Date(rec.t).getTime() < sinceMs) continue;
      bump(hours, localHour(rec.t), rec, { hour: localHour(rec.t) });
    }
    const list = (map) => [...map.values()].map((s) => { const { key, ...rest } = s; return finish(rest); });
    const first = records.length ? records[0].t : null;
    return {
      since,
      firstRecordAt: first,
      totals: finish(totals),
      byModel: list(byModel).sort((a, b) => b.total - a.total),
      byKind: list(byKind).sort((a, b) => b.total - a.total),
      byDay: list(byDay).sort((a, b) => a.day.localeCompare(b.day)),
      byHour: list(hours).sort((a, b) => a.hour.localeCompare(b.hour)),
      recent: records.slice(-40).reverse().map((r) => ({
        t: r.t, model: r.model, kind: r.kind, label: r.label, read: r.read, gen: r.gen,
        tokensPerSecond: r.eval_duration > 0 ? Math.round((r.gen / (r.eval_duration / 1e9)) * 10) / 10 : 0,
        seconds: Math.round((r.total_duration || 0) / 1e8) / 10,
        loadSeconds: Math.round((r.load_duration || 0) / 1e8) / 10,
      })),
    };
  }

  function mount(app) {
    app.get("/api/tokens", (_req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const range = _req.query.range === "today" ? "today" : "all";
      try { res.json({ range, ...summary(range) }); }
      catch (error) { res.status(500).json({ error: "Could not read token usage: " + error.message }); }
    });
  }

  return { install, summary, mount, record, file };
}
