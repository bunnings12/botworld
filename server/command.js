
// Command Center routes, brought over from Bot Labs and served by the one LimeLab server.
// Tasks come from the same saved task list the office uses. The crew list is the office's real roster.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import os from "node:os";
import { promisify } from "node:util";
import { withJournalistLimit } from "./journalist.js";

const execFileAsync = promisify(execFile);
const POWER_CAP_W = 130;

export function createCommandCenter({ tasks, queue, getStaff, ollamaBase, log = () => {} }) {
  const OLLAMA = ollamaBase;
  const HEARTH = "http://127.0.0.1:4850";
  const SOUTHERN_PULSE_DEFAULT = "http://127.0.0.1:4800";
  let SOUTHERN_PULSE = SOUTHERN_PULSE_DEFAULT;
  let southernPulsePort = 4800;
  let discovering = null;
  let lastDiscovery = 0;
  const PORT_FILES = [
    process.env.SOUTHERN_PULSE_PORT_FILE,
  ].filter(Boolean);
  const REPORT_PATHS = [
    process.env.SOUTHERN_PULSE_REPORTS_FILE,
  ].filter(Boolean);

  const sparkHistory = [];
  let lastGpu = null;
  let lastGpuAt = 0;
  const runtimeErrors = [];

  function noteError(message) {
    if (!runtimeErrors.includes(message)) runtimeErrors.unshift(message);
    if (runtimeErrors.length > 8) runtimeErrors.pop();
  }
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

  async function fetchJson(url, timeoutMs = 1400) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) return null;
      return await res.json();
    } catch { return null; }
    finally { clearTimeout(timer); }
  }
  async function ping(url, timeoutMs = 1200) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      return res.ok || res.status < 500;
    } catch { return false; }
    finally { clearTimeout(timer); }
  }

  async function looksLikeSouthernPulse(port) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1200);
    try {
      const res = await fetch("http://127.0.0.1:" + port + "/", { signal: ctrl.signal });
      return res.ok || res.status < 500;
    } catch { return false; }
    finally { clearTimeout(timer); }
  }

  async function discoverSouthernPulse() {
    if (discovering) return discovering;
    if (Date.now() - lastDiscovery < 4000) return;
    discovering = (async () => {
      const candidates = [];
      for (const file of PORT_FILES) {
        try {
          const port = Number((await readFile(file, "utf8")).trim());
          if (Number.isInteger(port) && port > 0) candidates.push(port);
        } catch {}
      }
      candidates.push(4800, 4810);
      for (const port of [...new Set(candidates)]) {
        if (await looksLikeSouthernPulse(port)) {
          southernPulsePort = port;
          SOUTHERN_PULSE = "http://127.0.0.1:" + port;
          lastDiscovery = Date.now();
          return;
        }
      }
      southernPulsePort = 4800;
      SOUTHERN_PULSE = SOUTHERN_PULSE_DEFAULT;
      lastDiscovery = Date.now();
    })().finally(() => { discovering = null; });
    return discovering;
  }

  async function readNvidia() {
    try {
      const { stdout } = await execFileAsync("nvidia-smi", [
        "--query-gpu=name,temperature.gpu,memory.used,memory.total,power.draw,utilization.gpu",
        "--format=csv,noheader,nounits",
      ], { timeout: 2500, windowsHide: true });
      const line = stdout.trim().split(/\r?\n/)[0];
      if (!line) return null;
      const parts = line.split(",").map((p) => p.trim());
      if (parts.length < 6) return null;
      const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
      return {
        name: parts[0] || "NVIDIA GPU",
        tempC: num(parts[1]),
        vramUsedMb: num(parts[2]),
        vramTotalMb: num(parts[3]),
        powerW: num(parts[4]),
        powerCapW: POWER_CAP_W,
        utilPct: num(parts[5]),
      };
    } catch { return null; }
  }

  // Real CPU use: compare processor times between two samples.
  let lastCpu = null;
  function cpuTimes() {
    let idle = 0, total = 0;
    for (const cpu of os.cpus()) {
      idle += cpu.times.idle;
      for (const v of Object.values(cpu.times)) total += v;
    }
    return { idle, total };
  }
  async function cpuPercent() {
    let before = lastCpu;
    const now = cpuTimes();
    if (!before || Date.now() - before.at > 60000) {
      before = { ...now, at: Date.now() };
      await new Promise((r) => setTimeout(r, 200));
    }
    const after = cpuTimes();
    lastCpu = { ...after, at: Date.now() };
    const total = after.total - before.total;
    const idle = after.idle - before.idle;
    if (total <= 0) return null;
    return clamp(Math.round((1 - idle / total) * 100), 0, 100);
  }

  async function getTelemetry() {
    const [gpu, cpuPct] = await Promise.all([readNvidia(), cpuPercent()]);
    const total = os.totalmem();
    const free = os.freemem();
    const ram = {
      ramUsedGb: Number(((total - free) / 1024 ** 3).toFixed(1)),
      ramTotalGb: Number((total / 1024 ** 3).toFixed(1)),
    };
    let gpuView;
    let stale = false;
    if (gpu) {
      lastGpu = gpu;
      lastGpuAt = Date.now();
      gpuView = { ...gpu, stale: false };
      sparkHistory.push(gpu.utilPct ?? 0);
      if (sparkHistory.length > 36) sparkHistory.shift();
    } else {
      stale = true;
      noteError("nvidia-smi did not answer. The GPU reading is unavailable" + (lastGpu ? " (the last reading is marked stale)." : "."));
      gpuView = lastGpu
        ? { ...lastGpu, name: String(lastGpu.name || "GPU").replace(/ \(stale\)$/, "") + " (stale)", stale: true, readAt: new Date(lastGpuAt).toISOString() }
        : { name: "GPU reading unavailable (stale)", tempC: null, vramUsedMb: null, vramTotalMb: null, powerW: null, powerCapW: POWER_CAP_W, utilPct: null, stale: true };
    }
    const vramPct = gpuView.vramTotalMb ? (gpuView.vramUsedMb / gpuView.vramTotalMb) * 100 : 0;
    const powerPct = gpuView.powerW ? (gpuView.powerW / POWER_CAP_W) * 100 : 0;
    const health = gpu && gpu.tempC != null
      ? clamp(Math.round(100 - Math.max(0, gpu.tempC - 70) * 1.4 - Math.max(0, powerPct - 90) * 0.4 - Math.max(0, vramPct - 90) * 0.3), 40, 99)
      : null;
    return {
      sample: false,
      stale,
      health,
      cpuPct,
      cpuMeasured: cpuPct != null,
      ...ram,
      gpu: gpuView,
      sparkline: sparkHistory.length ? [...sparkHistory] : [],
      hostname: os.hostname(),
      queue: queue.status(),
    };
  }

  const STATUS_MAP = { queued: "queued", working: "running", done: "done", review: "review", failed: "failed" };
  function labTask(task) {
    return {
      id: task.id,
      title: task.title,
      botId: task.botName || (task.wanted && task.wanted !== "auto" ? task.wanted : "auto"),
      status: STATUS_MAP[task.status] || task.status,
      stage: task.review?.verdict ? ((task.stage || "") + " · Reviewer: " + task.review.verdict) : task.stage,
      reviewVerdict: task.review?.verdict || null,
      progress: typeof task.progress === "number" ? task.progress : 0,
      source: task.source === "command-center" ? "bot-labs" : "botworld",
      updatedAt: task.finished || task.stageAt || task.started || task.created || "",
    };
  }

  function getTasks(query = {}) {
    const limit = query.limit === undefined ? 200 : query.limit;
    const result = tasks.page({ offset: query.offset, limit, status: query.status || "" });
    return { sample: false, tasks: result.tasks.map(labTask), total: result.total, offset: result.offset, limit: result.limit, counts: result.counts };
  }

  async function roster() {
    let staff = {};
    let ollamaOk = true;
    try { staff = await getStaff(); } catch { ollamaOk = false; }
    const loaded = ((await fetchJson(OLLAMA + "/api/ps"))?.models || []).map((m) => String(m.name || m.model || ""));
    const working = tasks.list().filter((t) => t.status === "working");
    const people = Object.values(staff).map((person) => {
      const job = working.find((t) => t.bot === person.model);
      const isModel = !person.companyRole && !person.librarian && person.kind !== "embedding";
      const offline = !ollamaOk || person.installed === false || (person.companyRole && person.enabled === false);
      return {
        id: person.model,
        name: person.name,
        role: person.role || "",
        dept: person.dept || "",
        floor: person.floorTitle || "",
        model: person.companyRole || person.librarian ? (person.preferredModel || "") : person.model,
        status: offline ? "offline" : job ? "busy" : "idle",
        loaded: loaded.includes(person.model),
        currentTask: job ? job.title : null,
        progress: job ? (job.progress || 0) : 0,
        stage: job ? job.stage : null,
        isModel,
        installed: person.installed !== false,
      };
    });
    return { sample: false, ollamaOk, crew: people };
  }

  async function getServices() {
    await discoverSouthernPulse();
    const [ollama, pulse, hearth] = await Promise.all([
      ping(OLLAMA + "/api/tags"),
      looksLikeSouthernPulse(southernPulsePort),
      ping(HEARTH),
    ]);
    const tags = ollama ? await fetchJson(OLLAMA + "/api/tags") : null;
    const ps = ollama ? await fetchJson(OLLAMA + "/api/ps") : null;
    const models = (tags?.models || []).map((m) => String(m.name || "")).filter(Boolean);
    const loaded = (ps?.models || []).map((m) => String(m.name || "")).filter(Boolean);
    return [
      { id: "ollama", name: "Ollama", url: OLLAMA, online: ollama, detail: ollama ? (loaded.length ? "Loaded: " + loaded.join(", ") : "Ready") + " Â· " + models.length + " models" : "Ollama is not responding", models, loaded },
      { id: "southern-pulse", name: "LimeMaps", url: SOUTHERN_PULSE, online: pulse, detail: pulse ? "Live on port " + southernPulsePort : "LimeMaps is not responding on ports 4800 or 4810" },
      { id: "hearth", name: "Hearth", url: HEARTH, online: hearth, detail: hearth ? "Live on port 4850" : "Hearth is not responding on port 4850" },
    ];
  }

  function scrub(value) {
    return String(value ?? "")
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted]")
      .replace(/\b(?:\+?\d[\d\s().-]{7,}\d)\b/g, "[redacted]")
      .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[redacted]")
      .replace(/\b(?:device|user[- ]?agent|ip address)\b[^\n]{0,80}/gi, "[redacted]")
      .slice(0, 280);
  }

  async function getReports() {
    // The private LimeMaps integration is not included in this public copy.
    return { sample: false, reports: [], available: false };
  }

  function getActivity() {
    const items = tasks.list().slice(0, 12).map((task) => ({
      id: "act-" + task.id,
      at: task.finished || task.stageAt || task.started || task.created || "",
      botId: task.bot || "system",
      text: task.title + " Â· " + (task.stage || task.status),
    }));
    return { sample: false, items };
  }

  async function getRuntime() {
    const services = await getServices();
    const online = (id) => Boolean(services.find((s) => s.id === id)?.online);
    return {
      mode: "liampc",
      hostname: os.hostname(),
      platform: process.platform,
      live: { gpu: Boolean(lastGpu) && Date.now() - lastGpuAt < 15000, ollama: online("ollama"), southernPulse: online("southern-pulse"), hearth: online("hearth"), tasksFile: true, reports: false },
      errors: [...runtimeErrors],
    };
  }

  async function snapshot(query) {
    const [telemetry, services, crew, reports, runtime] = await Promise.all([getTelemetry(), getServices(), roster(), getReports(), getRuntime()]);
    return {
      telemetry, services, crew,
      tasks: getTasks(query),
      reports,
      activity: getActivity(),
      runtime,
      urls: { OLLAMA, SOUTHERN_PULSE, HEARTH },
      sample: false,
    };
  }

  function mount(app) {
    const wrap = (fn) => async (req, res) => {
      try { await fn(req, res); }
      catch (error) {
        log("Command Center request failed: " + error.message);
        if (!res.headersSent) res.status(error.status || 500).json({ error: error.message });
      }
    };
    app.get("/api/command/bootstrap", wrap(async (req, res) => res.json(await snapshot(req.query))));
    app.get("/api/command/runtime", wrap(async (_req, res) => res.json(await getRuntime())));
    app.get("/api/command/telemetry", wrap(async (_req, res) => res.json(await getTelemetry())));
    app.get("/api/command/crew", wrap(async (_req, res) => res.json(await roster())));
    app.get("/api/command/services", wrap(async (_req, res) => res.json({ services: await getServices(), urls: { OLLAMA, SOUTHERN_PULSE, HEARTH } })));
    app.get("/api/command/debug-reports", wrap(async (_req, res) => res.json(await getReports())));
    app.get("/api/command/activity", wrap(async (_req, res) => res.json(getActivity())));
    app.get("/api/command/queue", (_req, res) => res.json(queue.status()));
    app.get("/api/command/tasks", (req, res) => res.json(getTasks(req.query)));
    app.get("/api/queue", (_req, res) => res.json(queue.status()));

    app.post("/api/command/tasks", (req, res) => {
      try {
        const bot = req.body?.bot && req.body.bot !== "auto" ? req.body.bot : (req.body?.botId && req.body.botId !== "crew" ? req.body.botId : "auto");
        const task = tasks.add({ title: req.body?.title, details: req.body?.details || "", bot, source: "command-center" });
        res.status(201).json(labTask(task));
      } catch (error) {
        res.status(error.status || 500).json({ error: error.message || "The task could not be saved." });
      }
    });

    app.patch("/api/command/tasks/:id", (req, res) => {
      try {
        const wanted = req.body?.status === "running" ? "queued" : req.body?.status;
        const task = tasks.patch(String(req.params.id), { status: wanted });
        if (!task) { res.status(404).json({ error: "That task is not in the task list." }); return; }
        res.json(labTask(task));
      } catch (error) {
        res.status(error.status || 500).json({ error: error.message });
      }
    });

    app.get("/api/command/stream", wrap(async (req, res) => {
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.flushHeaders?.();
      let closed = false;
      let timer = null;
      const tick = async () => {
        if (closed) return;
        try { res.write("data: " + JSON.stringify(await snapshot({})) + "\n\n"); }
        catch { res.write("event: error\ndata: {\"error\":\"stream interrupted\"}\n\n"); }
        if (!closed) timer = setTimeout(tick, 2000);
      };
      req.on("close", () => { closed = true; clearTimeout(timer); });
      await tick();
    }));

    // Crew chat goes through the same queue as tasks.
    app.post("/api/command/chat", wrap(async (req, res) => {
      const botId = String(req.body?.botId || "").trim();
      const prompt = String(req.body?.prompt || "").trim();
      if (!botId || !prompt) { res.status(400).json({ error: "Pick a bot and write a short message." }); return; }
      let staff = {};
      try { staff = await getStaff(); } catch {}
      const person = staff[botId] || Object.values(staff).find((p) => p.name === botId);
      const tags = await fetchJson(OLLAMA + "/api/tags", 1800);
      if (!tags) { res.status(503).json({ sample: false, error: "Ollama isn't running, so the bot can't answer.", text: "Ollama isn't running, so I can't answer yet." }); return; }
      const names = (tags.models || []).map((m) => String(m.name || m.model || ""));
      const isJournalist = person?.model === "role:journalist";
      let model = person && !person.companyRole && !person.librarian ? person.model : null;
      if (isJournalist) model = [person.preferredModel, person.fallbackModel].find((name) => name && names.includes(name)) || null;
      if (!model || !names.includes(model)) model = names.includes("qwen2.5:14b") ? "qwen2.5:14b" : names.find((n) => !/embed/i.test(n));
      if (!model) { res.status(503).json({ error: "No chat model is installed in Ollama." }); return; }
      const reply = await queue.run("chat", "Command Center chat with " + (person?.name || botId), async () => {
        if (isJournalist) {
          return withJournalistLimit(async (signal) => {
            const upstream = await fetch(OLLAMA + "/api/chat", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal,
              body: JSON.stringify({
                model, stream: false,
                ...(/^gemma4(:|$)/i.test(String(model || "")) ? { think: false, options: { num_ctx: 16384 } } : {}),
                messages: [
                  { role: "system", content: "You are " + person.name + (person.role ? ", the " + person.role : "") + " in LimeLab, Liam's local office of AI bots. Speak clearly and briefly." },
                  { role: "user", content: prompt.slice(0, 4000) },
                ],
              }),
            });
            if (!upstream.ok) throw new Error("Ollama responded with HTTP " + upstream.status);
            const raw = await upstream.text();
            let text = "";
            try {
              const data = JSON.parse(raw);
              text = String(data.message?.content || data.response || "");
            } catch {
              for (const line of raw.split("\n")) {
                if (!line.trim()) continue;
                try { text += JSON.parse(line).message?.content || ""; } catch { /* skip a broken line */ }
              }
            }
            return text;
          });
        }
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5 * 60 * 1000);
        try {
          const upstream = await fetch(OLLAMA + "/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: ctrl.signal,
            body: JSON.stringify({
              model, stream: false,
              messages: [
                { role: "system", content: "You are " + (person?.name || "a bot") + (person?.role ? ", the " + person.role : "") + " in LimeLab, Liam's local office of AI bots. Speak clearly and briefly." },
                { role: "user", content: prompt.slice(0, 4000) },
              ],
            }),
          });
          if (!upstream.ok) throw new Error("Ollama responded with HTTP " + upstream.status);
          const raw = await upstream.text();
          let text = "";
          try {
            const data = JSON.parse(raw);
            text = String(data.message?.content || data.response || "");
          } catch {
            for (const line of raw.split(/\r?\n/)) {
              if (!line.trim()) continue;
              try { text += String(JSON.parse(line).message?.content || ""); } catch { /* skip a broken line */ }
            }
          }
          return text;
        } finally { clearTimeout(timer); }
      });
      res.json({ sample: false, text: reply || "The reply was empty.", model });
    }));
  }

  return { mount, getTelemetry, roster };
}


