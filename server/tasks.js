// Tasks: jobs Lime hands to the bots. Kept in data/tasks.json, results saved to tasks-out/.
// One task runs at a time (the graphics card fits one chat model), and one task per bot at a time.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import "../public/roles.js";

const Roles = globalThis.BotWorldRoles;

const PREFIX_DEPT = [
  [/^(test|testing|qa|check)\s*:/i, "testing"],
  [/^(research|study|find out|compare)\s*:/i, "research"],
  [/^(engineering|engineer|build|code|design|fix)\s*:/i, "engineering"],
  [/^(lobby|reception|general|help)\s*:/i, "lobby"],
  [/^(library|librarian|find|look up|search)\s*:/i, "librarian"],
];

const KEYWORDS = [
  [/\b(test|tests|testing|qa|check|verify|bug|bugs|edge cases?)\b/i, "testing"],
  [/\b(code|coding|build|implement|program|script|function|refactor|debug|fix|design a|blueprint)\b/i, "engineering"],
  [/\b(research|investigate|summari[sz]e|compare|explain|study|review the literature|sources?)\b/i, "research"],
  [/\b(library|book|books|manual|manuals)\b/i, "research"],
];

export function routeDepartment(title, details = "") {
  for (const [test, dept] of PREFIX_DEPT) if (test.test(title.trim())) return { dept, why: "title prefix" };
  const text = `${title}\n${details}`;
  for (const [test, dept] of KEYWORDS) if (test.test(text)) return { dept, why: "keywords" };
  return { dept: null, why: "no match" };
}

// Picks the bot for a task. staff: assignStaff().staff. busy: Set of models already working.
export function pickBot({ staff, wanted, title, details, busy = new Set() }) {
  const people = Object.values(staff);
  if (!people.length) return { error: "There are no bots to do the job. Hire one first." };
  if (wanted && wanted !== "auto") {
    const person = staff[wanted];
    if (!person) return { error: `${wanted} isn't one of the bots.` };
    return { bot: person.model, dept: person.dept, why: "picked by hand" };
  }
  const route = routeDepartment(title, details);
  const free = (list) => list.find((person) => !busy.has(person.model)) || list[0];
  if (route.dept === "librarian") {
    const lib = people.filter((person) => person.librarian);
    if (lib.length) return { bot: lib[0].model, dept: lib[0].dept, why: "library request" };
  }
  if (route.dept && route.dept !== "librarian") {
    const onFloor = people.filter((person) => person.dept === route.dept && !person.librarian && person.kind !== "embedding");
    if (onFloor.length) {
      const lead = onFloor.find((person) => person.lead);
      return { bot: (lead && !busy.has(lead.model) ? lead : free(onFloor)).model, dept: route.dept, why: route.why };
    }
  }
  const workers = people.filter((person) => !person.librarian && person.kind !== "embedding");
  const chosen = free(workers.length ? workers : people);
  return { bot: chosen.model, dept: chosen.dept, why: route.dept ? `${route.dept} has nobody, so ${chosen.name}` : "first free bot" };
}

export function slug(text) {
  return String(text).toLowerCase().replace(/^[a-z ]+:\s*/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "task";
}

function stamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}`;
}

export function createTasks({
  dataDir, outDir, inDir, ollamaBase, timeoutMs = 10 * 60 * 1000, log = console.log,
  getStaff, contextFor = async () => null, onChange = () => {}, tickMs = 1500,
}) {
  const file = path.join(dataDir, "tasks.json");
  let tasks = [];
  let running = null; // { id, controller }
  let timer = null;
  let stopped = false;

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      tasks = Array.isArray(parsed.tasks) ? parsed.tasks : [];
    } catch (error) {
      if (error.code !== "ENOENT") {
        const kept = `${file}.damaged-${Date.now()}`;
        try { fs.copyFileSync(file, kept); } catch { /* nothing to keep */ }
        log(`tasks.json could not be read (${error.message}). Kept a copy at ${kept}`);
      }
      tasks = [];
    }
    // A task that was running when BotWorld stopped goes back in the queue.
    for (const task of tasks) if (task.status === "working") { task.status = "queued"; task.bot = task.bot || null; }
  }

  function save() {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, tasks }, null, 2));
    fs.renameSync(tmp, file);
    onChange();
  }

  function list() {
    return tasks.map((task) => ({ ...task }));
  }

  function add({ title, details = "", bot = "auto", source = "panel" }) {
    title = String(title || "").trim().slice(0, 120);
    details = String(details || "").trim().slice(0, 8000);
    if (!title) throw Object.assign(new Error("Give the task a title."), { status: 400 });
    const task = {
      id: randomUUID(), title, details, wanted: bot && bot !== "auto" ? String(bot) : "auto",
      status: "queued", bot: null, botName: null, model: null, dept: null, why: null,
      result: "", error: null, sources: [], created: new Date().toISOString(), started: null, finished: null,
      file: null, source, runs: 0,
    };
    tasks.unshift(task);
    save();
    schedule(50);
    return { ...task };
  }

  function again(id) {
    const task = tasks.find((item) => item.id === id);
    if (!task) return null;
    if (task.status === "working" || task.status === "queued") return { ...task };
    Object.assign(task, { status: "queued", result: "", error: null, started: null, finished: null, sources: [] });
    save();
    schedule(50);
    return { ...task };
  }

  function remove(id) {
    const index = tasks.findIndex((item) => item.id === id);
    if (index < 0) return false;
    if (running?.id === id) running.controller.abort("deleted");
    tasks.splice(index, 1);
    save();
    return true;
  }

  async function installedModels() {
    const res = await fetch(`${ollamaBase}/api/tags`);
    if (!res.ok) throw new Error(`Ollama responded with HTTP ${res.status}`);
    const data = await res.json();
    return (data.models || []).map((item) => item.name || item.model);
  }

  function writeResult(task, person) {
    fs.mkdirSync(outDir, { recursive: true });
    const base = `${stamp(new Date(task.finished))}-${slug(task.title)}`;
    let target = path.join(outDir, `${base}.md`);
    for (let n = 2; fs.existsSync(target); n += 1) target = path.join(outDir, `${base}-${n}.md`);
    const lines = [
      `# ${task.title}`, "",
      `- Bot: ${task.botName || task.bot}${person?.role ? ` (${person.role})` : ""}`,
      `- Model: ${task.model}`,
      `- Given: ${new Date(task.created).toLocaleString("en-NZ")}`,
      `- Finished: ${new Date(task.finished).toLocaleString("en-NZ")}`,
      `- Status: ${task.status}`, "",
    ];
    if (task.details) lines.push("## Task", "", task.details, "");
    lines.push("## Result", "", task.status === "done" ? task.result : `Failed: ${task.error}`, "");
    if (task.sources?.length) {
      lines.push("## Library sources", "");
      for (const source of task.sources) lines.push(`- ${source.label}`);
      lines.push("");
    }
    fs.writeFileSync(target, lines.join("\n"));
    return target;
  }

  async function runTask(task) {
    const controller = new AbortController();
    running = { id: task.id, controller };
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort("timeout"); }, timeoutMs);
    let person = null;
    try {
      const staff = await getStaff();
      const busy = new Set();
      const pick = pickBot({ staff, wanted: task.wanted, title: task.title, details: task.details, busy });
      if (pick.error) throw new Error(pick.error);
      person = staff[pick.bot];
      const installed = await installedModels();
      let model = person.model.startsWith("librarian:") ? null : person.model;
      if (person.lead && installed.includes("qwen2.5:14b")) model = "qwen2.5:14b";
      if (!model || !installed.includes(model)) {
        model = person.librarian ? (installed.includes("qwen2.5:14b") ? "qwen2.5:14b" : installed.find((name) => !/embed/i.test(name))) : model;
      }
      if (!model || !installed.includes(model)) throw new Error(`${person.name}'s model (${person.model}) isn't installed in Ollama.`);
      Object.assign(task, { status: "working", bot: person.model, botName: person.name, model, dept: person.dept, why: pick.why, started: new Date().toISOString(), runs: (task.runs || 0) + 1 });
      save();

      let context = null;
      try { context = await contextFor(task); } catch (error) { log(`Library lookup for task failed: ${error.message}`); }
      task.sources = context?.sources || [];

      const system = [
        `You are ${person.name}, the ${person.role || "bot"} in BotWorld, Lime's local office of AI bots. ${person.personality || ""}`.trim(),
        "Lime has given you a task. Do the job itself and give the finished result, clearly laid out in Markdown. Be practical and concise. If something is uncertain, say so.",
        context?.text ? `Passages from Lime's library that may help. Use them where relevant, and cite them like [file, p. N].\n\n${context.text}` : "",
      ].filter(Boolean).join("\n\n");
      const prompt = task.details ? `${task.title}\n\n${task.details}` : task.title;
      const res = await fetch(`${ollamaBase}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, stream: false, messages: [{ role: "system", content: system }, { role: "user", content: prompt }], options: { num_ctx: 8192 } }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`Ollama responded with HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const raw = await res.text();
      let data;
      try { data = JSON.parse(raw); } catch {
        // A streamed reply (one JSON object per line): join the pieces.
        data = { message: { content: raw.split(/\r?\n/).filter(Boolean).map((line) => { try { return JSON.parse(line).message?.content || ""; } catch { return ""; } }).join("") } };
      }
      const text = String(data?.message?.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      if (!text) throw new Error("The bot sent back an empty answer.");
      // Some models wrap the whole answer in a ```markdown fence. Unwrap it.
      const wrapped = text.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
      task.result = wrapped && (wrapped[1].match(/^```/gm) || []).length === 0 ? wrapped[1].trim() : text;
      if (task.sources?.length && !/\*\*Sources\*\*/.test(task.result)) {
        task.result += `\n\n**Sources**\n${task.sources.map((source, n) => `- [${n + 1}] ${source.label}`).join("\n")}`;
      }
      task.status = "done";
    } catch (error) {
      if (!tasks.includes(task)) return; // deleted while running
      task.status = "failed";
      const code = error?.cause?.code || error?.code;
      if (timedOut) task.error = `Timed out after ${Math.round(timeoutMs / 60000)} minutes.`;
      else if (controller.signal.aborted) { task.status = "queued"; task.error = null; }
      else if (code === "ECONNREFUSED" || /fetch failed/i.test(error.message)) task.error = "Ollama isn't running. Start Ollama, then press Do again.";
      else task.error = error.message;
    } finally {
      clearTimeout(timeout);
      running = null;
    }
    if (!tasks.includes(task)) return;
    if (task.status === "done" || task.status === "failed") {
      task.finished = new Date().toISOString();
      try { task.file = writeResult(task, person); } catch (error) { log(`Could not save the task result: ${error.message}`); }
    }
    save();
  }

  // tasks-in: drop a .txt or .md file to give a job. First line is the title, the rest the details.
  function readInbox() {
    if (!inDir) return;
    let names = [];
    try { names = fs.readdirSync(inDir).filter((name) => /\.(txt|md)$/i.test(name)); } catch { return; }
    for (const name of names) {
      const full = path.join(inDir, name);
      try {
        const text = fs.readFileSync(full, "utf8").replace(/^\uFEFF/, "").trim();
        const [first, ...rest] = text.split(/\r?\n/);
        const title = (first || name.replace(/\.(txt|md)$/i, "")).replace(/^#+\s*/, "").trim();
        add({ title, details: rest.join("\n").trim(), bot: "auto", source: `tasks-in/${name}` });
        const done = path.join(inDir, "taken");
        fs.mkdirSync(done, { recursive: true });
        fs.renameSync(full, path.join(done, `${Date.now()}-${name}`));
        log(`Task taken from tasks-in: ${title}`);
      } catch (error) {
        log(`Could not read tasks-in/${name}: ${error.message}`);
      }
    }
  }

  async function tick() {
    if (stopped) return;
    readInbox();
    if (!running) {
      const next = [...tasks].reverse().find((task) => task.status === "queued");
      if (next) await runTask(next);
    }
    schedule(tickMs);
  }

  function schedule(ms) {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => { tick().catch((error) => { log(`Task runner: ${error.message}`); schedule(tickMs); }); }, ms);
  }

  load();
  if (inDir) fs.mkdirSync(inDir, { recursive: true });
  schedule(500);

  return {
    list, add, again, remove,
    working: () => tasks.filter((task) => task.status === "working").map((task) => ({ bot: task.bot, title: task.title })),
    stop: () => { stopped = true; clearTimeout(timer); running?.controller.abort("stop"); },
  };
}
