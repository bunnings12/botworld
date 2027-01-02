import express from "express";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import "./public/store-sync.js";
import "./public/map.js";
import "./public/roles.js";
import { createTasks } from "./server/tasks.js";
import { GROUNDING_RULES, TASK_TEMPERATURE } from "./server/grounding.js";
import { createLibrary } from "./server/library.js";
import { createGpuQueue } from "./server/gpu-queue.js";
import { createUniversity } from "./server/university.js";
import { createResearchDrills } from "./server/research-drill.js";
import { createHardResearchDrills } from "./server/hard-research-drill.js";
import { createHardResearchDrills2 } from "./server/hard-research-drill-2.js";
import { createNewsroom } from "./server/newsroom.js";
import { JOURNALIST_TIMEOUT_MS, journalistTimeoutError } from "./server/journalist.js";
import { createSecurityGuard } from "./server/security-guard.js";
import { createBriefing } from "./server/briefing.js";
import { createCommandCenter } from "./server/command.js";
import { installConsoleLogging, logEvent, recentLogs } from "./server/log.js";
import { createTokenUsage } from "./server/token-usage.js";
import { calculate, runWithCalculator, findCalcRequests, createCalcLog } from "./server/calculator.js";
import { configureSandbox, formatCodeAppendix } from "./server/sandbox.js";
import { configureReferenceTools, formatLookupAppendix, lookupDictionary, lookupNotes } from "./server/reference-tools.js";
installConsoleLogging();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 47380;
const HOST = "127.0.0.1";
const OLLAMA_BASE = (process.env.OLLAMA_HOST || "http://127.0.0.1:11434").replace(/\/$/, "");
const DATA_DIR = process.env.BOTWORLD_DATA_DIR || path.join(__dirname, "data");
const STORE_PATH = path.join(DATA_DIR, "store.json");
const PORT_PATH = path.join(DATA_DIR, "port.txt");
const LOG_PATH = path.join(DATA_DIR, "botworld.log");
const OPEN_BROWSER = process.argv.includes("--open");
const DESKTOP = process.env.LIMELAB_DESKTOP === "1";
const WATCH_CLIENT = !DESKTOP && process.argv.includes("--watch-client");
let shuttingDown = false;

function shutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  logEvent("info", "server", "Shutting down: " + reason);
  try { tasks.stop(); } catch (error) { logEvent("error", "server", error); }
  try { gpuQueue.markInterrupted(); } catch {}
  setTimeout(() => process.exit(0), 150);
}
const WRITE_LOG = process.argv.includes("--log");
// Edge slows timers in minimised windows to about one a minute, so silence only counts after two.
const CLIENT_TIMEOUT_MS = Number(process.env.BOTWORLD_CLIENT_TIMEOUT_MS) || 120000;
const STARTUP_GRACE_MS = Number(process.env.BOTWORLD_STARTUP_GRACE_MS) || 60000;
// A closed window says so. This pause lets a reload, or a second window, check in first.
const MODEL_NAME = /^[a-z0-9][\w.:/@-]{0,199}$/i;
const CLOSE_GRACE_MS = Number(process.env.BOTWORLD_CLOSE_GRACE_MS) || 5000;
// Opt-in only. Default stays the current atlas so existing installs look the same.
const ART_PACK = process.env.BOTWORLD_ART === "v2" ? "v2" : "v1";
const WATCH_EVERY_MS = 1000;

const app = express();
app.disable("x-powered-by");

let boundPort = PORT;

// Names this server may be called by. Anything else is DNS rebinding or a stray proxy.
function allowedHosts() {
  const names = ["127.0.0.1", "localhost"];
  if (!["0.0.0.0", "::", ...names].includes(HOST)) names.push(HOST.includes(":") ? `[${HOST}]` : HOST.toLowerCase());
  const hosts = new Set(names.map((name) => `${name}:${boundPort}`));
  if (boundPort === 80) for (const name of names) hosts.add(name);
  return hosts;
}

// Only BotWorld's own page (or a local tool that sends no browser headers) may use the API.
// This runs before the body parser, so a blocked request never gets as far as the store.
function guardApi(req, res, next) {
  const host = String(req.headers.host || "").toLowerCase();
  if (!allowedHosts().has(host)) {
    res.status(403).json({ error: "Unknown host name. Open LimeLab from its own window.", code: "BAD_HOST" });
    return;
  }
  const { origin } = req.headers;
  const site = req.headers["sec-fetch-site"];
  if ((origin !== undefined && origin !== `http://${host}`) || (site && site !== "same-origin" && site !== "none")) {
    res.status(403).json({ error: "Cross-site request blocked.", code: "CROSS_SITE" });
    return;
  }
  const reads = req.method === "GET" || req.method === "HEAD";
  if (!reads && !/^application\/json\s*(;|$)/i.test(req.headers["content-type"] || "")) {
    res.status(415).json({ error: "Expected application/json.", code: "NOT_JSON" });
    return;
  }
  next();
}

// Model replies are cleaned before display. This is the second lock: no outside scripts, images or connections.
app.use((_req, res, next) => {
  res.setHeader("Content-Security-Policy", [
    "default-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
  ].join("; "));
  res.setHeader("X-Content-Type-Options", "nosniff");
  next();
});
app.use("/api", guardApi);
app.use(express.json({ limit: "40mb" }));

const clients = new Map(); // window id -> time of its last heartbeat
const readyClients = new Map();
const departed = new Map(); // window id -> time it said goodbye
let quietSince = Date.now(); // when the last window went away, or the server started
let quietLimit = STARTUP_GRACE_MS;

function clientId(req) {
  return String(req.body?.client || "window").slice(0, 80);
}

// Someone is opening a window: give it time to load instead of shutting down under it.
function expectWindow() {
  if (clients.size) return;
  quietSince = Date.now();
  quietLimit = STARTUP_GRACE_MS;
}

function ollamaUrl(pathname) {
  return `${OLLAMA_BASE}${pathname}`;
}

function isOllamaDown(error) {
  const code = error?.cause?.code || error?.code;
  return (
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "EHOSTUNREACH" ||
    code === "ETIMEDOUT" ||
    error?.name === "AbortError" ||
    /fetch failed|ECONNREFUSED|network/i.test(String(error?.message || error))
  );
}

function sendOllamaDown(res) {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.status(503).json({
    error: "Ollama is not running",
    code: "OLLAMA_DOWN",
    hint: "Start Ollama, then try again. On Windows it usually sits in the system tray after you open the Ollama app.",
  });
}

async function ollamaFetch(pathname, options = {}) {
  return fetch(ollamaUrl(pathname), options);
}

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function defaultStore() {
  return {
    version: 2,
    rev: 0,
    activeId: null,
    lastModel: null,
    view: "lobby",
    bots: {},
    conversations: [],
  };
}

function normalizeConversation(chat) {
  if (!chat || typeof chat !== "object") return null;
  return {
    id: chat.id || `chat-${randomUUID()}`,
    title: chat.title || "New chat",
    titleLocked: Boolean(chat.titleLocked),
    createdAt: chat.createdAt || new Date().toISOString(),
    updatedAt: chat.updatedAt || chat.createdAt || new Date().toISOString(),
    model: chat.model || "",
    systemPrompt: chat.systemPrompt || "",
    temperature: Number.isFinite(Number(chat.temperature)) ? Number(chat.temperature) : 0.7,
    numCtx: Number(chat.numCtx) || 4096,
    messages: Array.isArray(chat.messages) ? chat.messages : [],
  };
}

function hasUniqueIds(conversations) {
  const chats = conversations.filter((chat) => chat && typeof chat === "object");
  return chats.every((chat) => chat.id) && new Set(chats.map((chat) => chat.id)).size === chats.length;
}

function migrateStore(parsed) {
  const base = defaultStore();
  const conversations = Array.isArray(parsed?.conversations)
    ? parsed.conversations.map(normalizeConversation).filter(Boolean)
    : [];
  const seen = new Set();
  for (const chat of conversations) {
    if (seen.has(chat.id)) chat.id = `chat-${randomUUID()}`;
    seen.add(chat.id);
  }
  const bots = parsed?.bots && typeof parsed.bots === "object" && !Array.isArray(parsed.bots) ? parsed.bots : {};
  return {
    ...base,
    rev: Number.isSafeInteger(parsed?.rev) && parsed.rev > 0 ? parsed.rev : 0,
    activeId: parsed?.activeId ?? null,
    lastModel: parsed?.lastModel ?? null,
    view: parsed?.view === "chat" ? "chat" : "lobby",
    bots,
    conversations,
  };
}

let knownRev = null;

function isStoreShape(parsed) {
  return Boolean(parsed) && typeof parsed === "object" && !Array.isArray(parsed)
    && (Array.isArray(parsed.conversations) || (parsed.conversations === undefined && parsed.version !== 2));
}

// Copies store.json aside before anything replaces it. Reuses an identical earlier copy, so
// reopening BotWorld with the same damaged file doesn't fill the folder.
function backupStoreFile(raw, label) {
  const prefix = `store.json.${label}-`;
  for (const name of fs.readdirSync(DATA_DIR)) {
    if (!name.startsWith(prefix) || !name.endsWith(".bak")) continue;
    const existing = path.join(DATA_DIR, name);
    if (fs.statSync(existing).size === raw.length && fs.readFileSync(existing).equals(raw)) return existing;
  }
  const stamp = new Date().toISOString().slice(0, 23).replace(/[:.]/g, "-");
  const backup = path.join(DATA_DIR, `${prefix}${stamp}.bak`);
  fs.writeFileSync(backup, raw, { flag: "wx" });
  if (!fs.readFileSync(backup).equals(raw)) throw new Error("the backup copy did not match the original");
  return backup;
}

// Returns { store, recovered?, backup?, migrated? }. A damaged file is copied aside first and reported,
// never treated as an ordinary empty office. If the copy can't be made this throws, so the original stays put.
function readStore() {
  ensureDataDir();
  let raw;
  try {
    raw = fs.readFileSync(STORE_PATH);
  } catch (error) {
    if (error.code !== "ENOENT") throw error; // locked or unreadable is not the same as empty
    const store = defaultStore();
    writeStore(store);
    return { store };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, ""));
    if (Array.isArray(parsed)) parsed = { conversations: parsed };
    if (!isStoreShape(parsed)) throw new Error("it is not a LimeLab chat file");
  } catch (error) {
    const backup = backupStoreFile(raw, "corrupt");
    console.error(`store.json could not be read (${error.message}). Kept a copy at ${backup}`);
    return { store: defaultStore(), recovered: false, backup };
  }

  const store = migrateStore(parsed);
  if (parsed.version === 2 && parsed.bots && hasUniqueIds(parsed.conversations)) return { store };
  const backup = backupStoreFile(raw, "old-format");
  writeStore(store);
  console.log(`Updated an older store.json. The original is at ${backup}`);
  return { store, migrated: true, backup };
}

function writeStore(store) {
  ensureDataDir();
  const tmp = `${STORE_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(migrateStore(store), null, 2));
  fs.renameSync(tmp, STORE_PATH);
  knownRev = { rev: store.rev || 0, file: storeStamp() };
}

// Left behind if BotWorld was killed in the middle of a save. The real file was never touched.
function removeStaleTemps() {
  for (const name of fs.readdirSync(DATA_DIR)) {
    if (!/^store\.json\.\d+\.tmp$/.test(name)) continue;
    const file = path.join(DATA_DIR, name);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > 60000) fs.unlinkSync(file);
    } catch { /* another copy may be using it */ }
  }
}

function storeStamp() {
  const { size, mtimeMs } = fs.statSync(STORE_PATH);
  return `${size}-${mtimeMs}`;
}

// The revision on disk. Reads the whole file only if something else has changed it since our last write.
function storedRev() {
  try {
    if (knownRev?.file === storeStamp()) return knownRev.rev;
  } catch { /* missing or unreadable: readStore deals with it */ }
  return readStore().store.rev;
}

function setupLog() {
  // Installed at startup by server/log.js.
}

function pipeWebStream(webStream, res) {
  const reader = webStream.getReader();
  const pump = () =>
    reader.read().then(({ done, value }) => {
      if (done) {
        res.end();
        return;
      }
      if (!res.write(Buffer.from(value))) {
        res.once("drain", pump);
        return;
      }
      pump();
    });
  return pump().catch((error) => {
    if (!res.headersSent) {
      res.status(502).json({ error: error.message || "Stream failed" });
    } else {
      res.end();
    }
  });
}

async function proxyJson(req, res, pathname, method = req.method) {
  try {
    const upstream = await ollamaFetch(pathname, {
      method,
      headers: { "Content-Type": "application/json" },
      body: method === "GET" || method === "HEAD" ? undefined : JSON.stringify(req.body ?? {}),
    });
    const text = await upstream.text();
    res.status(upstream.status);
    const contentType = upstream.headers.get("content-type");
    if (contentType) res.setHeader("Content-Type", contentType);
    res.send(text);
  } catch (error) {
    if (isOllamaDown(error)) return sendOllamaDown(res);
    res.status(502).json({ error: error.message || "Could not reach Ollama" });
  }
}

async function proxyJournalistStream(req, res) {
  if (res.destroyed) return;
  const controller = new AbortController();
  let reader = null;
  let timedOut = false;
  let closed = false;
  let rejectStop;
  const stopped = new Promise((_resolve, reject) => { rejectStop = reject; });
  stopped.catch(() => {});
  const onClose = () => {
    if (!res.writableEnded) {
      closed = true;
      rejectStop(new Error("The chat window closed."));
      controller.abort();
    }
  };
  res.on("close", onClose);
  const timer = setTimeout(() => {
    timedOut = true;
    rejectStop(journalistTimeoutError());
    controller.abort();
  }, JOURNALIST_TIMEOUT_MS);
  const sendError = (status, message, code) => {
    if (res.destroyed || res.writableEnded) return;
    if (!res.headersSent) res.status(status).json({ error: message, ...(code ? { code } : {}) });
    else res.end(JSON.stringify({ error: message, ...(code ? { code } : {}) }) + "\n");
  };
  let active = true;
  try {
    await Promise.race([stopped, (async () => {
      const { limelabRole, ...body } = req.body;
      if (/^gemma4(:|$)/i.test(String(body.model || ""))) {
        body.think = false;
        body.options = { ...(body.options || {}), num_ctx: Math.max(Number(body.options?.num_ctx) || 0, 16384) };
      }
      const upstream = await ollamaFetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!active || controller.signal.aborted) {
        upstream.body?.cancel().catch(() => {});
        return;
      }
      if (!upstream.ok) {
        const errorText = await upstream.text();
        if (!active) return;
        let message = "Ollama responded with HTTP " + upstream.status;
        try { message = JSON.parse(errorText).error || message; } catch { /* use the HTTP status */ }
        throw new Error(message);
      }
      res.status(upstream.status);
      res.setHeader("Content-Type", upstream.headers.get("content-type") || "application/x-ndjson");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("X-Accel-Buffering", "no");
      if (!upstream.body) { res.end(); return; }
      reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      while (true) {
        const { done, value } = await reader.read();
        if (!active || controller.signal.aborted) return;
        pending += done ? decoder.decode() : decoder.decode(value, { stream: true });
        // Forward complete lines so a timeout message cannot be joined to a partial JSON line.
        const index = pending.lastIndexOf("\n");
        let output = "";
        if (done) { output = pending; pending = ""; }
        else if (index >= 0) { output = pending.slice(0, index + 1); pending = pending.slice(index + 1); }
        if (output && !res.write(output)) {
          await new Promise((resolve) => {
            const finish = () => { res.off("drain", finish); res.off("close", finish); resolve(); };
            res.once("drain", finish);
            res.once("close", finish);
          });
          if (!active || controller.signal.aborted) return;
        }
        if (done) { res.end(); return; }
      }
    })()]);
  } catch (error) {
    active = false;
    if (closed) {
      // The client has already gone away.
    } else if (timedOut) {
      sendError(504, journalistTimeoutError().message, "JOURNALIST_TIMEOUT");
    } else if (!res.headersSent && isOllamaDown(error)) {
      sendOllamaDown(res);
    } else {
      sendError(502, error.message || "Could not reach Ollama");
    }
  } finally {
    active = false;
    clearTimeout(timer);
    res.off("close", onClose);
    controller.abort();
    if (reader) reader.cancel().catch(() => {});
  }
}

async function proxyStream(req, res, pathname) {
  if (pathname === "/api/chat" && req.body?.limelabRole === "role:journalist") return proxyJournalistStream(req, res);
  const abort = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) abort.abort();
  };
  res.on("close", onClose);

  try {
    const upstream = await ollamaFetch(pathname, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req.body ?? {}),
      signal: abort.signal,
    });

    res.status(upstream.status);
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "application/x-ndjson");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");

    if (!upstream.body) {
      const text = await upstream.text();
      res.end(text);
      return;
    }

    await pipeWebStream(upstream.body, res);
  } catch (error) {
    if (abort.signal.aborted) {
      if (!res.headersSent) res.status(499).end();
      else res.end();
      return;
    }
    if (isOllamaDown(error)) return sendOllamaDown(res);
    if (!res.headersSent) {
      res.status(502).json({ error: error.message || "Could not reach Ollama" });
    } else {
      res.end();
    }
  } finally {
    res.off("close", onClose);
  }
}

app.get("/api/app", (req, res) => {
  if (req.query.check !== "1") expectWindow();
  res.json({
    readyWindows: [...clients.keys()].filter(id => readyClients.has(id)).length,
    name: "LimeLab",
    watchClient: WATCH_CLIENT,
    port: boundPort,
    windows: clients.size,
    art: ART_PACK,
  });
});

app.post("/api/heartbeat", (req, res) => {
  const id = clientId(req);
  // A heartbeat can overtake the goodbye that was sent after it. Don't let it revive a closed window.
  if (Date.now() - (departed.get(id) || 0) > 1000) {
    if (!clients.has(id)) logEvent("info", "window", "Window checked in:", id);
    clients.set(id, Date.now());
    if (req.body?.ready === true && !readyClients.has(id)) {
      readyClients.set(id, Date.now());
      logEvent("info", "window", "Office page ready:", id);
    }
  }
  res.json({ ok: true });
});

app.get("/api/limelab", (_req, res) => {
  res.json({
    app: "limelab", name: "LimeLab", pid: process.pid, port: boundPort, windows: clients.size,
    readyWindows: [...clients.keys()].filter(id => readyClients.has(id)).length
  });
});

app.get("/api/limelab/logs", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ lines: recentLogs(200) });
});

app.post("/api/quit", (req, res) => {
  res.json({ ok: true });
  if (req.body?.reason === "window-closed") {
    logEvent("info", "window", "Window closed or reloaded:", clientId(req));
    // Sent on every close and reload.
    departed.set(clientId(req), Date.now());
    readyClients.delete(clientId(req));
    if (clients.delete(clientId(req)) && !clients.size) {
      quietSince = Date.now();
      quietLimit = CLOSE_GRACE_MS;
    }
    return;
  }
  console.log("Quit requested from the app.");
  if (DESKTOP && process.connected) {
    sendDesktop({ type: "limelab:request-quit" });
    return;
  }
  shutdown("quit requested from the app");
});

app.get("/api/health", async (_req, res) => {
  try {
    const [versionRes, tagsRes] = await Promise.all([
      ollamaFetch("/api/version"),
      ollamaFetch("/api/tags"),
    ]);
    if (!versionRes.ok) {
      res.status(502).json({
      app: "limelab",
        ok: false,
        code: "OLLAMA_ERROR",
        error: `Ollama responded with HTTP ${versionRes.status}`,
      });
      return;
    }
    const version = await versionRes.json();
    const tags = tagsRes.ok ? await tagsRes.json() : { models: [] };
    res.json({
      app: "limelab",
      ok: true,
      version: version.version || null,
      modelCount: Array.isArray(tags.models) ? tags.models.length : 0,
      ollama: OLLAMA_BASE,
    });
  } catch (error) {
    if (isOllamaDown(error)) {
      res.status(503).json({
      app: "limelab",
        ok: false,
        code: "OLLAMA_DOWN",
        error: "Ollama is not running",
        hint: "Start Ollama, then try again. On Windows it usually sits in the system tray after you open the Ollama app.",
      });
      return;
    }
    res.status(502).json({
      app: "limelab", ok: false, code: "OLLAMA_ERROR", error: error.message });
  }
});

app.get("/api/ollama/tags", (req, res) => proxyJson(req, res, "/api/tags", "GET"));
app.get("/api/ollama/ps", (req, res) => proxyJson(req, res, "/api/ps", "GET"));
app.get("/api/ollama/version", (req, res) => proxyJson(req, res, "/api/version", "GET"));
app.post("/api/ollama/show", (req, res) => proxyJson(req, res, "/api/show", "POST"));
// Office chat with the calculator. The reply is buffered so that "CALC: <expression>" lines can be
// worked out by the server before the bot writes its final answer. The reply is then sent back in the
// same shape Ollama would use (streamed newline-delimited JSON, or one JSON object).
async function chatWithCalculator(req, res) {
  const body = { ...(req.body ?? {}) };
  const model = String(body.model || "");
  const wantsStream = body.stream !== false;
  const abort = new AbortController();
  const onClose = () => { if (!res.writableEnded) abort.abort(); };
  res.on("close", onClose);
  let last = null;
  try {
    const out = await runWithCalculator({
      messages: Array.isArray(body.messages) ? body.messages : [],
      context: { where: "chat", model },
      logCalc: calcLog,
      signal: abort.signal,
      call: async (messages) => {
        const noThink = body.think === undefined && /^(gemma4|qwen3\.5)(:|$)/i.test(model) ? { think: false } : {};
        const upstream = await ollamaFetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, ...noThink, messages, stream: false }),
          signal: abort.signal,
        });
        if (!upstream.ok) throw Object.assign(new Error("Ollama responded with HTTP " + upstream.status), { status: upstream.status });
        last = await upstream.json();
        return String(last.message?.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      },
    });
    let content = out.text;
    if (out.calcs.length) content += "\n\n**Calculator working**\n" + out.calcs.map((c) => c.n + ". " + c.working.replace(/\n/g, "\n   ")).join("\n");
    content += formatCodeAppendix(out.codeRuns);
    content += formatLookupAppendix(out.lookups);
    const final = { ...(last || {}), model: last?.model || model, created_at: last?.created_at || new Date().toISOString(), message: { role: "assistant", content }, done: true };
    if (wantsStream) {
      res.status(200);
      res.setHeader("Content-Type", "application/x-ndjson");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.end(JSON.stringify(final) + "\n");
    } else {
      res.status(200).json(final);
    }
  } catch (error) {
    if (abort.signal.aborted) { if (!res.headersSent) res.status(499).end(); return; }
    if (isOllamaDown(error)) return sendOllamaDown(res);
    if (!res.headersSent) res.status(error.status || 502).json({ error: error.message || "Could not reach Ollama" });
    else res.end();
  } finally {
    res.off("close", onClose);
  }
}

app.post("/api/ollama/chat", (req, res) => gpuQueue.run("chat", "office chat" + (req.body?.model ? " with " + String(req.body.model).slice(0, 60) : ""), () => {
  const b = req.body || {};
  const plain = b.limelabRole === "role:journalist" || b.tools || b.format || b.calc === false || !Array.isArray(b.messages);
  return plain ? proxyStream(req, res, "/api/chat") : chatWithCalculator(req, res);
}));

app.get("/api/dictionary", (req, res) => res.json(lookupDictionary(String(req.query.word || ""))));
app.get("/api/reference-notes", (req, res) => res.json(lookupNotes(String(req.query.q || ""))));

// Direct calculator, for checking it and for Liam to use: POST { expression } or GET ?expression=
function calculatorReply(req, res) {
  const expression = String((req.body && req.body.expression) ?? req.query.expression ?? "");
  const result = calculate(expression);
  calcLog({ where: "direct", expression: result.expression, ok: result.ok, result: result.result, working: result.working, error: result.error });
  res.json(result);
}
app.post("/api/calculator", calculatorReply);
app.get("/api/calculator", calculatorReply);
function checkModelName(req, res, next) {
  const names = [req.body?.model, req.body?.name].filter((name) => name !== undefined);
  if (names.length && names.every((name) => typeof name === "string" && MODEL_NAME.test(name))) {
    next();
    return;
  }
  res.status(400).json({ error: "That doesn't look like a model name. Try something like llama3.2 or qwen2.5:7b.", code: "BAD_MODEL_NAME" });
}

app.post("/api/ollama/pull", checkModelName, (req, res) => proxyStream(req, res, "/api/pull"));
app.delete("/api/ollama/delete", checkModelName, (req, res) => proxyJson(req, res, "/api/delete", "DELETE"));

function storeFailed(res, error) {
  console.error(`Chat file problem: ${error.message}`);
  res.status(500).json({ error: `The chat file in ${DATA_DIR} could not be used: ${error.message}`, code: "STORE_FAILED" });
}

app.get("/api/store", (_req, res) => {
  try {
    const { store, ...notes } = readStore();
    res.json({ ...store, ...notes });
  } catch (error) {
    storeFailed(res, error);
  }
});

app.put("/api/store", (req, res) => {
  const body = req.body;
  if (!body || typeof body !== "object" || !Array.isArray(body.conversations)) {
    res.status(400).json({ error: "The save had no chat list, so nothing was written.", code: "BAD_STORE" });
    return;
  }
  try {
    // storedRev() also copies a damaged file aside before it is replaced.
    const rev = storedRev();
    if (body.rev !== rev) {
      // Another window saved first. Send its version back, so this one can merge and try again.
      res.status(409).json({ error: "Another LimeLab window saved newer chats.", code: "STALE", ...readStore() });
      return;
    }
    writeStore({
      version: 2,
      rev: rev + 1,
      activeId: body.activeId ?? null,
      lastModel: body.lastModel ?? null,
      view: body.view === "chat" ? "chat" : "lobby",
      bots: body.bots && typeof body.bots === "object" ? body.bots : {},
      conversations: body.conversations,
    });
    res.json({ ok: true, rev: rev + 1 });
  } catch (error) {
    storeFailed(res, error);
  }
});

// Last-moment saves from a closing window: just the changes, because browsers cap those at 64 KB.
app.post("/api/store/changes", (req, res) => {
  const change = req.body;
  if (!Array.isArray(change?.chats) || !Array.isArray(change.removed)) {
    res.status(400).json({ error: "The save had no list of changes, so nothing was written.", code: "BAD_STORE" });
    return;
  }
  try {
    const { store } = readStore();
    writeStore({ ...globalThis.BotWorldStore.applyChanges(store, change, randomUUID), rev: store.rev + 1 });
    res.json({ ok: true, rev: store.rev + 1 });
  } catch (error) {
    storeFailed(res, error);
  }
});


// ---- Tasks: jobs handed to the bots (see server/tasks.js) ----
const TASKS_OUT = process.env.BOTWORLD_TASKS_OUT || path.join(__dirname, "tasks-out");
const TASKS_IN = process.env.BOTWORLD_TASKS_IN || path.join(__dirname, "tasks-in");
const TASK_TIMEOUT_MS = Number(process.env.BOTWORLD_TASK_TIMEOUT_MS) || 10 * 60 * 1000;
const modelInfos = new Map();

async function currentStaff() {
  const res = await ollamaFetch("/api/tags");
  if (!res.ok) throw new Error(`Ollama responded with HTTP ${res.status}`);
  const models = (await res.json()).models || [];
  const infos = {};
  for (const item of models) {
    const name = item.name || item.model;
    const known = modelInfos.get(name);
    if (known && known.digest === item.digest) { infos[name] = known.info; continue; }
    try {
      const shown = await ollamaFetch("/api/show", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: name }) });
      if (shown.ok) {
        const info = await shown.json();
        infos[name] = { capabilities: info.capabilities, family: info.details?.family, parameter_size: info.details?.parameter_size };
        modelInfos.set(name, { digest: item.digest, info: infos[name] });
      }
    } catch { /* the name will have to do */ }
  }
  let bots = {};
  try { bots = readStore().store.bots || {}; } catch { /* no saved team yet */ }
  const { staff } = globalThis.BotWorldRoles.assignStaff({ models, infos, bots });
  globalThis.BotWorldRoles.addLibrarian(staff);
  globalThis.BotWorldRoles.addCompanyRoles(staff);
  const installed = new Set(models.map((item) => item.name || item.model).filter(Boolean));
  for (const person of Object.values(staff)) person.installed = true;
  for (const [model, saved] of Object.entries(bots)) {
    if (!model || installed.has(model) || model === "librarian:botworld" || staff[model]) continue;
    staff[model] = {
      model,
      name: (saved && saved.name) || model,
      role: "Not installed",
      dept: (saved && saved.dept) || "",
      floorTitle: "",
      kind: "missing",
      installed: false,
      enabled: false,
    };
  }
  return staff;
}

const gpuQueue = createGpuQueue({
  dataDir: DATA_DIR,
  cooldownMs: process.env.BOTWORLD_TASK_COOLDOWN_MS === undefined ? 75000 : Number(process.env.BOTWORLD_TASK_COOLDOWN_MS),
  log: (message) => console.log(message),
});

// Token counter: record Ollama's final stats for every model call LimeLab makes.
const tokenUsage = createTokenUsage({
  dataDir: DATA_DIR,
  ollamaBase: OLLAMA_BASE,
  getJob: () => gpuQueue.currentJob(),
  log: (message) => console.log(message),
});
tokenUsage.install();
tokenUsage.mount(app);

const sandboxDataDir = process.platform === "win32" && !process.env.BOTWORLD_DATA_DIR && fs.existsSync("D:\\Apps\\LimeLab")
  ? "D:\\Apps\\LimeLab\\data" : DATA_DIR;
configureSandbox({ dataDir: sandboxDataDir });
const calcLog = createCalcLog({ dataDir: DATA_DIR, log: (m) => console.log(m) });
const tasks = createTasks({
  queue: gpuQueue,
  dataDir: DATA_DIR,
  outDir: TASKS_OUT,
  inDir: TASKS_IN,
  ollamaBase: OLLAMA_BASE,
  timeoutMs: TASK_TIMEOUT_MS,
  cooldownMs: process.env.BOTWORLD_TASK_COOLDOWN_MS === undefined ? 75000 : Number(process.env.BOTWORLD_TASK_COOLDOWN_MS),
  logDir: path.join(__dirname, "logs"),
  getStaff: currentStaff,
  contextFor: async (task) => {
    if (!library || !library.stats().chunks) return null;
    const context = await library.contextForTask(task);
    if (context?.sources?.length) task.sources = context.sources;
    return context;
  },
  calculator: { logCalc: (entry) => calcLog(entry) },
});


app.get("/api/tasks", (req, res) => {
  if (req.query.limit !== undefined || req.query.offset !== undefined || req.query.page !== undefined) {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 20));
    const pageNo = Math.max(1, Number(req.query.page) || 1);
    const offset = req.query.offset !== undefined ? Number(req.query.offset) || 0 : (pageNo - 1) * limit;
    res.json({ ...tasks.page({ offset, limit, status: String(req.query.status || "") }), outDir: TASKS_OUT });
    return;
  }
  res.json({ tasks: tasks.list(), outDir: TASKS_OUT, queue: gpuQueue.status() });
});

app.post("/api/tasks", async (req, res) => {
  try {
    res.status(201).json({ task: tasks.add(req.body || {}) });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/api/tasks/:id/again", (req, res) => {
  const task = tasks.again(req.params.id);
  if (!task) { res.status(404).json({ error: "That task is gone." }); return; }
  res.json({ task });
});

app.delete("/api/tasks/:id", (req, res) => {
  if (!tasks.remove(req.params.id)) { res.status(404).json({ error: "That task is gone." }); return; }
  res.json({ ok: true });
});

app.get("/api/staff", async (_req, res) => {
  try { const { ...staff } = await currentStaff(); res.json({ staff }); } catch (error) { res.status(503).json({ error: error.message }); }
});


// ---- Command Center (routes brought over from Bot Labs) ----
const commandCenter = createCommandCenter({ tasks, queue: gpuQueue, getStaff: currentStaff, ollamaBase: OLLAMA_BASE, log: (m) => console.log(m), calculator: { logCalc: (entry) => calcLog(entry) } });
commandCenter.mount(app);
const university = createUniversity({ dataDir: DATA_DIR, libraryIndexDir: process.env.BOTWORLD_LIBRARY_INDEX || path.join(DATA_DIR, "library-index"), ollamaBase: OLLAMA_BASE, queue: gpuQueue, tasks, log: (m) => console.log(m) });
university.mount(app);
const researchDrills = createResearchDrills({ dataDir: DATA_DIR, libraryIndexDir: process.env.BOTWORLD_LIBRARY_INDEX || path.join(DATA_DIR, "library-index"), ollamaBase: OLLAMA_BASE, queue: gpuQueue, tasks, log: (m) => console.log(m) });
researchDrills.mount(app);
const hardResearchDrills = createHardResearchDrills({ dataDir: DATA_DIR, libraryIndexDir: process.env.BOTWORLD_LIBRARY_INDEX || path.join(DATA_DIR, "library-index"), libraryDir: process.env.BOTWORLD_LIBRARY_DIR || path.join(DATA_DIR, "library"), queue: gpuQueue, tasks, log: (m) => console.log(m) });
hardResearchDrills.mount(app);
const hardResearchDrills2 = createHardResearchDrills2({ dataDir: DATA_DIR, libraryIndexDir: process.env.BOTWORLD_LIBRARY_INDEX || path.join(DATA_DIR, "library-index"), libraryDir: process.env.BOTWORLD_LIBRARY_DIR || path.join(DATA_DIR, "library"), ollamaBase: OLLAMA_BASE, queue: gpuQueue, tasks, log: (m) => console.log(m), logCalc: (entry) => calcLog(entry) });
hardResearchDrills2.mount(app);
const newsroom = createNewsroom({ dataDir: DATA_DIR, queue: gpuQueue, ollamaBase: OLLAMA_BASE, log: (m) => console.log(m) });
newsroom.mount(app);
const securityGuard = createSecurityGuard({ dataDir: DATA_DIR, queue: gpuQueue, tasks, ollamaBase: OLLAMA_BASE, log: (m) => console.log(m) });
securityGuard.mount(app);
const briefing = createBriefing({ dataDir: DATA_DIR, queue: gpuQueue, tasks, ollamaBase: OLLAMA_BASE, log: (m) => console.log(m) });
briefing.mount(app);

// ---- Library and the Librarian (see server/library.js) ----
const LIBRARY_DIR = process.env.BOTWORLD_LIBRARY_DIR || path.join(__dirname, "data", "library");
const LIBRARY_INDEX = process.env.BOTWORLD_LIBRARY_INDEX || path.join(DATA_DIR, "library-index");
let library = null;
configureReferenceTools({ libraryDir: LIBRARY_DIR, dataDir: DATA_DIR });
library = createLibrary({ libraryDir: LIBRARY_DIR, indexDir: LIBRARY_INDEX, ollamaBase: OLLAMA_BASE, embedModel: process.env.BOTWORLD_EMBED_MODEL || "", schedule: (kind, label, fn) => gpuQueue.run(kind, label, fn) });
if (process.env.BOTWORLD_LIBRARY_AUTOINDEX !== "0") setTimeout(() => { library.reindex().catch(() => {}); }, 3000);

app.get("/api/library", (_req, res) => {
  res.json(library.stats());
});

app.post("/api/library/reindex", (req, res) => {
  library.reindex({ force: Boolean(req.body?.force) }).catch(() => {});
  res.json({ started: true, ...library.stats() });
});

app.get("/api/library/search", async (req, res) => {
  try {
    res.json({ hits: await gpuQueue.run("library", "library search", () => library.search(String(req.query.q || ""), { k: Number(req.query.k) || 6 })) });
  } catch (error) {
    res.status(503).json({ error: error.message });
  }
});

async function librarianModel() {
  const res = await ollamaFetch("/api/tags");
  const names = ((await res.json()).models || []).map((m) => m.name || m.model).filter((n) => !/embed/i.test(n));
  return names.includes("qwen2.5:14b") ? "qwen2.5:14b" : names[0];
}

// Answers as newline-delimited JSON, the same shape as Ollama's streamed chat, so the page can read it the same way.
async function librarianAsk(req, res) {
  const messages = Array.isArray(req.body?.messages) ? req.body.messages : [];
  const question = [...messages].reverse().find((m) => m.role === "user")?.content || "";
  res.setHeader("Content-Type", "application/x-ndjson");
  const line = (obj) => res.write(`${JSON.stringify(obj)}\n`);
  try {
    if (!question.trim()) { line({ message: { role: "assistant", content: "Ask me something about the library." }, done: true }); res.end(); return; }
    const stats = library.stats();
    let hits = [];
    if (stats.chunks) hits = await library.search(question, { k: 6 });
    const sources = hits.map((hit, n) => `[${n + 1}] ${hit.label}`);
    if (!hits.length) {
      const why = !stats.chunks
        ? (stats.running ? "The library is still being indexed. Try again in a few minutes." : `The library index is empty${stats.lastError ? ` (${stats.lastError})` : ""}. Press Re-index library in the Tasks panel.`)
        : "I couldn't find anything in the library about that.";
      line({ message: { role: "assistant", content: why }, done: true });
      res.end();
      return;
    }
    const model = await librarianModel();
    if (!model) throw new Error("No chat model is installed in Ollama.");
    const system = [
      "You are the Librarian in BotWorld, Liam's local office of AI bots. You answer questions using only the library passages below.",
      "Answer plainly and briefly. After each fact, cite the passage number like [1]. If the passages don't answer the question, say \"Not found in the library\".",
      GROUNDING_RULES,
      `Library passages:\n\n${library.passages(hits)}`,
    ].join("\n\n");
    const history = messages.filter((m) => m.role === "user" || m.role === "assistant").slice(-6);
    const upstream = await ollamaFetch("/api/chat", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, stream: true, messages: [{ role: "system", content: system }, ...history], options: { num_ctx: 8192, temperature: TASK_TEMPERATURE } }),
    });
    if (!upstream.ok) throw new Error(`Ollama responded with HTTP ${upstream.status}`);
    const reader = upstream.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
    line({ message: { role: "assistant", content: `\n\n**Sources**\n${sources.map((s) => `- ${s}`).join("\n")}` }, done: true });
    res.end();
  } catch (error) {
    const down = isOllamaDown(error);
    line({ error: down ? "Ollama isn't running, so the Librarian can't answer yet." : error.message, done: true });
    res.end();
  }
}

app.post("/api/library/ask", (req, res) => gpuQueue.run("librarian", "Librarian question", () => librarianAsk(req, res)));

// Office maps (LDtk files) live in maps/. Which one: ?map=<name> in the window, then BOTWORLD_MAP,
// then the name written in maps/selected.txt, then office-default. BOTWORLD_MAP may also be a full path
// to an .ldtk file anywhere on this PC.
const MAPS_DIR = path.join(__dirname, "maps");
const MAP_NAME = /^[\w][\w .()-]{0,80}$/;

function chosenMap(asked) {
  if (asked) return { choice: String(asked), from: "the address" };
  if (process.env.BOTWORLD_MAP) return { choice: process.env.BOTWORLD_MAP, from: "BOTWORLD_MAP" };
  try {
    const saved = fs.readFileSync(path.join(MAPS_DIR, "selected.txt"), "utf8").trim();
    if (saved) return { choice: saved, from: "maps/selected.txt" };
  } catch { /* no saved choice */ }
  return { choice: "office-default", from: "default" };
}

function mapFile(choice) {
  const full = path.isAbsolute(choice) || /^[a-z]:[\\/]/i.test(choice);
  if (full) return choice.toLowerCase().endsWith(".ldtk") ? choice : `${choice}.ldtk`;
  const name = choice.replace(/\.ldtk$/i, "");
  if (!MAP_NAME.test(name)) return null;
  return path.join(MAPS_DIR, `${name}.ldtk`);
}

app.get("/api/map", (req, res) => {
  const { choice, from } = chosenMap(typeof req.query.map === "string" ? req.query.map.trim() : "");
  const file = mapFile(choice);
  const label = path.basename(choice).replace(/\.ldtk$/i, "");
  const problem = (warning) => {
    console.error(`Office map: ${warning}`);
    res.json({ name: label, ok: false, warning, project: null });
  };
  if (!file) return problem(`"${choice}" (from ${from}) isn't a map name, so the built-in office is shown.`);
  let project;
  try {
    project = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    const why = error.code === "ENOENT" ? "was not found" : `could not be read (${error.message})`;
    // The default map missing is normal for an older install: the built-in office is the same.
    if (error.code === "ENOENT" && from === "default") return res.json({ name: label, ok: false, warning: null, project: null });
    return problem(`${label}.ldtk ${why}, so the built-in office is shown.`);
  }
  // Projects saved with "Save levels to separate files": read the first level's file beside the project.
  const levels = {};
  const first = project?.levels?.[0];
  if (first && !first.layerInstances && typeof first.externalRelPath === "string") {
    const levelPath = path.resolve(path.dirname(file), first.externalRelPath);
    const inside = levelPath.startsWith(path.dirname(path.resolve(file)) + path.sep);
    try {
      if (!inside || !/\.ldtkl$/i.test(levelPath)) throw new Error("level file outside the map's folder");
      levels[first.externalRelPath] = JSON.parse(fs.readFileSync(levelPath, "utf8"));
    } catch { /* the loader reports it */ }
  }
  try {
    const layout = globalThis.BotWorldMap.read(project, levels);
    for (const warning of layout.warnings) console.warn(`Office map ${label}: ${warning}`);
    res.json({ name: label, ok: true, warning: null, project, levels });
  } catch (error) {
    problem(`${label}.ldtk couldn't be used (${error.message}), so the built-in office is shown.`);
  }
});

// A map's tileset pictures. LDtk stores their path relative to the map; only PNGs in public/, or in the map's
// own folder, are handed out.
app.get("/api/map/tiles", (req, res) => {
  const text = (value) => (typeof value === "string" ? value.trim() : "");
  const map = mapFile(chosenMap(text(req.query.map)).choice);
  const wanted = text(req.query.file);
  if (!map || !/\.png$/i.test(wanted)) return res.status(400).json({ error: "That isn't a map tileset." });
  const folder = path.dirname(path.resolve(map));
  const file = path.resolve(folder, wanted);
  const allowed = [folder, path.join(__dirname, "public")].some((dir) => file.startsWith(dir + path.sep));
  if (!allowed || !fs.existsSync(file)) return res.status(404).json({ error: "The map's tileset was not found." });
  return res.sendFile(file, { dotfiles: "allow" });
});

// Optional replacement art: assets/gemini/<atlas frame name>.png takes the place of that frame.
const ART_DIR = path.join(__dirname, "assets", "gemini");
app.get("/api/art", (_req, res) => {
  let files = [];
  try {
    files = fs.readdirSync(ART_DIR).filter((name) => /^[a-z0-9_]+\.png$/i.test(name)).map((name) => name.slice(0, -4));
  } catch { /* no folder, no replacements */ }
  res.json({ files });
});
app.use("/art", express.static(ART_DIR, { fallthrough: false }));

app.use("/vendor/marked", express.static(path.join(__dirname, "node_modules/marked")));
app.use("/vendor/dompurify", express.static(path.join(__dirname, "node_modules/dompurify")));
app.use("/vendor/highlight", express.static(path.join(__dirname, "node_modules/@highlightjs/cdn-assets")));
app.use((req, _res, next) => {
  if (req.path === "/" || req.path === "/index.html") expectWindow();
  next();
});
app.get("/", (_req, res) => res.sendFile(path.join(__dirname, "public/shell.html")));
app.use(express.static(path.join(__dirname, "public")));

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public/index.html"));
});

// Readable JSON errors for the page, instead of Express's HTML error page.
app.use((error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const status = error.status || 500;
  if (status >= 500) console.error(error);
  const messages = {
    "entity.parse.failed": "That request wasn't valid JSON.",
    "entity.too.large": "That is too large for LimeLab to handle in one go (40 MB limit).",
  };
  res.status(status).json({ error: messages[error.type] || error.message || "Something went wrong.", code: "BAD_REQUEST" });
});

function openBrowser(url) {
  const platform = process.platform;
  if (platform === "win32") {
    spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    return;
  }
  const command = platform === "darwin" ? "open" : "xdg-open";
  spawn(command, [url], { detached: true, stdio: "ignore" }).unref();
}

function startWatchdog() {
  if (!WATCH_CLIENT) return;
  let lastCheck = Date.now();
  setInterval(() => {
    const now = Date.now();
    const slept = now - lastCheck - WATCH_EVERY_MS;
    lastCheck = now;
    if (slept > 5000) {
      // The PC was asleep, and so were the windows. Don't hold that time against them.
      for (const [id, beat] of clients) clients.set(id, beat + slept);
      quietSince += slept;
    }
    for (const [id, beat] of clients) {
      if (now - beat <= CLIENT_TIMEOUT_MS) continue;
      clients.delete(id);
      if (!clients.size) {
        quietSince = now;
        quietLimit = 0;
      }
    }
    if (!clients.size && now - quietSince >= quietLimit) {
      logEvent("warn", "server", "Shutdown: no window checked in", { waitedMs: now - quietSince, limitMs: quietLimit });
      console.log("No LimeLab window is open, shutting down.");
      process.exit(0);
    }
  }, WATCH_EVERY_MS);
}

setupLog();
ensureDataDir();
removeStaleTemps();
startWatchdog();

const server = http.createServer(app);
server.listen(PORT, HOST, () => {
  boundPort = server.address().port;
  // The launcher reads this to find a BotWorld that isn't on the usual port.
  try { fs.writeFileSync(PORT_PATH, `${boundPort}\n`); } catch (error) { console.error(`Could not write port.txt: ${error.message}`); }
  const url = `http://${HOST}:${boundPort}`;
  console.log("");
  console.log("  LimeLab is running");
  console.log(`  Open ${url}`);
  console.log(`  Talking to Ollama at ${OLLAMA_BASE}`);
  console.log("");
  if (OPEN_BROWSER) openBrowser(url);
});

function sendDesktop(message) {
  if (!process.connected) return;
  try { process.send(message, () => {}); } catch (error) { logEvent("warn", "server", "Could not message desktop app:", error.message); }
}

if (DESKTOP) {
  process.on("message", (message) => {
    if (!message) return;
    if (message.type === "limelab:shutdown") shutdown("desktop app quit");
    if (message.type === "limelab:status") {
      sendDesktop({
        type: "limelab:status",
        request: message.request,
        working: tasks.busy() ? 1 : 0,
        cooldownRemainingMs: tasks.cooldownRemaining()
      });
    }
    if (message.type === "limelab:pause-for-quit") {
      tasks.pauseForQuit(true);
      logEvent("info", "server", "Pausing new tasks while preparing to quit");
    }
    if (message.type === "limelab:resume") tasks.pauseForQuit(false);
  });
  process.on("disconnect", () => shutdown("desktop app disconnected"));
  if (!process.connected) setImmediate(() => shutdown("desktop app is not connected"));
}

server.on("error", (error) => {
  logEvent("error", "server", "Server error:", error);
  if (error.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use. LimeLab may already be open.`);
  } else {
    console.error(error);
  }
  process.exit(1);
});




