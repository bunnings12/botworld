// Tasks: jobs Liam hands to the bots. Kept in data/tasks.json, results saved to tasks-out/.
// One task runs at a time (the graphics card fits one chat model), and one task per bot at a time.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import "../public/roles.js";
import { GROUNDING_RULES, TASK_TEMPERATURE, verifyAnswer, markUnverified, retryMessage, checkNotFound } from "./grounding.js";
import { automaticChecks, chooseReviewModel, parseReviewVerdict, combineVerdict, reviewPrompt } from "./reviewer.js";
import { createJournalistBudget, journalistTimeoutError } from "./journalist.js";
import { runWithCalculator, formatCalcAppendix } from "./calculator.js";
import { formatCodeAppendix } from "./sandbox.js";
import { formatLookupAppendix } from "./reference-tools.js";

const Roles = globalThis.BotWorldRoles;

// Company roles (approved 27 Dec 2026). A title prefix names the role; checked before PREFIX_DEPT.
const ROLE_PREFIX = [
  [/^(cad test|cad tester|cad check)\s*:/i, "role:cad-tester"],
  [/^(cad|cad build|cad builder)\s*:/i, "role:cad-builder"],
  [/^(review|qa review)\s*:/i, "role:reviewer"],
  [/^(web|web scout)\s*:/i, "role:web-scout"],
];
export function routeRole(title) {
  for (const [test, role] of ROLE_PREFIX) if (test.test(String(title || "").trim())) return role;
  return null;
}

const PREFIX_DEPT = [
  [/^(test|testing|qa)\s*:/i, "testing"],
  // "Check:" is a maths / engineering / verification check for the Lead Engineer (as in round 3), not a Testing-floor job.
  [/^check\s*:/i, "engineering"],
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
const DEFAULT_CAD_ROOT = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), "workshop", "cad");

// A "Check:" job is a CAD check only when it says so (mentions CAD / CadQuery / workshop\cad), or when a CAD job
// folder for it already exists in workshop/cad (directly, or named by a "Job: <name>" line in the details).
export function isCadCheck(title, details = "", cadRoot = DEFAULT_CAD_ROOT) {
  const clean = String(title || "").trim();
  if (/^(cad test|cad tester|cad check)\s*:/i.test(clean)) return true;
  if (!/^check\s*:/i.test(clean)) return false;
  if (/\bcad\b|cadquery|workshop[\\/]+cad/i.test(`${clean}\n${details || ""}`)) return true;
  if (!cadRoot) return false;
  const named = /^\s*job\s*:\s*(.+)$/im.exec(details || "");
  const folder = path.join(cadRoot, slug(named ? named[1] : clean));
  try { return fs.existsSync(folder) && fs.statSync(folder).isDirectory(); } catch { return false; }
}

export function pickBot({ staff, wanted, title, details, busy = new Set(), cadRoot = DEFAULT_CAD_ROOT }) {
  const people = Object.values(staff);
  if (!people.length) return { error: "There are no bots to do the job. Hire one first." };
  if (wanted && wanted !== "auto") {
    const person = staff[wanted];
    if (!person) return { error: `${wanted} isn't one of the bots.` };
    return { bot: person.model, dept: person.dept, why: "picked by hand" };
  }
  const roleId = routeRole(title);
  if (roleId && staff[roleId]) return { bot: roleId, dept: staff[roleId].dept, why: "title prefix" };
  const cleanTitle = String(title || "").trim();
  if (/^check\s*:/i.test(cleanTitle)) {
    if (isCadCheck(cleanTitle, details, cadRoot)) {
      const tester = staff["role:cad-tester"];
      if (tester) return { bot: tester.model, dept: tester.dept, why: "CAD check" };
    } else {
      // General check: the Lead Engineer, as in round 3. Never a company role such as the CAD Builder.
      const engineers = people.filter((person) => person.dept === "engineering" && !person.librarian && !person.companyRole && person.kind !== "embedding" && person.kind !== "reranker");
      const lead = engineers.find((person) => person.lead);
      if (lead || engineers.length) {
        const chosen = lead || engineers.find((person) => !busy.has(person.model)) || engineers[0];
        return { bot: chosen.model, dept: "engineering", why: "check job, Lead Engineer" };
      }
    }
  }
  const route = routeDepartment(title, details);
  const free = (list) => list.find((person) => !busy.has(person.model)) || list[0];
  if (route.dept === "librarian") {
    const lib = people.filter((person) => person.librarian);
    if (lib.length) return { bot: lib[0].model, dept: lib[0].dept, why: "library request" };
  }
  if (route.dept && route.dept !== "librarian") {
    const onFloor = people.filter((person) => person.dept === route.dept && !person.librarian && person.kind !== "embedding" && person.kind !== "reranker");
    if (onFloor.length) {
      const lead = onFloor.find((person) => person.lead);
      return { bot: (lead && !busy.has(lead.model) ? lead : free(onFloor)).model, dept: route.dept, why: route.why };
    }
  }
  const workers = people.filter((person) => !person.librarian && person.kind !== "embedding" && person.kind !== "reranker");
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
  logDir = dataDir, maxRetries = 2, cooldownMs = 75000, queue = null,
  rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  cadPython = process.env.BOTWORLD_CAD_PYTHON || "python",
  reviewGate = process.env.BOTWORLD_REVIEW_GATE !== "0", maxReviewRounds = 2,
  calculator = null,
}) {
  const cadRoot = path.join(rootDir, "workshop", "cad");
  const cadChecker = path.join(rootDir, "scripts", "cad_check.py");
  const file = path.join(dataDir, "tasks.json");
  let tasks = [];
  let running = null; // { id, controller }
  let timer = null;
  let stopped = false;
  let lastFinishedAt = 0; // cooldown between tasks, so the graphics card gets a rest
  let activeTask = null;
  let pausedForQuit = false;
  const cooldownFile = path.join(dataDir, "cooldown.json");

    // With a shared queue, the queue owns the saved cooldown for every kind of GPU job.
  function restoreCooldown(interrupted) {
    if (queue) { queue.load(interrupted); return; }
    try {
      const saved = JSON.parse(fs.readFileSync(cooldownFile, "utf8"));
      if (Number.isFinite(saved.lastFinishedAt)) lastFinishedAt = saved.lastFinishedAt;
      if (saved.active) interrupted = true;
    } catch (error) {
      if (error.code !== "ENOENT") log("Could not read saved cooldown: " + error.message);
    }
    if (interrupted) lastFinishedAt = Date.now();
    // A clock change must not extend the cooldown indefinitely.
    if (lastFinishedAt > Date.now()) lastFinishedAt = Date.now();
    const remaining = lastFinishedAt ? cooldownMs - (Date.now() - lastFinishedAt) : 0;
    if (remaining > 0) log("Restored cooldown: " + Math.ceil(remaining / 1000) + " s remaining");
  }

  function saveCooldown(active) {
    if (queue) return;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = cooldownFile + "." + process.pid + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify({ lastFinishedAt, active }), "utf8");
      fs.renameSync(tmp, cooldownFile);
    } catch (error) {
      log("Could not save cooldown: " + error.message);
    }
  }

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
    const interrupted = tasks.some(task => task.status === "working");
    restoreCooldown(interrupted);
    if (interrupted) log("Recovering tasks interrupted by an unexpected shutdown");
    if (interrupted) saveCooldown(false);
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

  const STAGE_FOR_STATUS = { queued: "queued", working: "working", done: "done", review: "waiting for review", failed: "failed" };
  function withStage(task) {
    const copy = { ...task };
    const expected = STAGE_FOR_STATUS[copy.status] || copy.status;
    if (!copy.stage || (copy.status !== "working" && copy.stage !== expected && !(copy.status === "queued" && copy.stage === "waiting for its turn"))) copy.stage = expected;
    if (typeof copy.progress !== "number") copy.progress = copy.status === "done" || copy.status === "review" ? 100 : 0;
    return copy;
  }

  function list() {
    return tasks.map(withStage);
  }

  // History paging: newest first, optionally filtered by status.
  function page({ offset = 0, limit = 20, status = "" } = {}) {
    const all = tasks.map(withStage);
    const filtered = status ? all.filter((task) => task.status === status) : all;
    offset = Math.max(0, Math.floor(Number(offset) || 0));
    limit = Math.min(200, Math.max(1, Math.floor(Number(limit) || 20)));
    const counts = {};
    for (const task of all) counts[task.status] = (counts[task.status] || 0) + 1;
    return { tasks: filtered.slice(offset, offset + limit), total: filtered.length, offset, limit, counts };
  }

  // Changes from the Command Center. A running task can't be changed from there.
  function patch(id, { status } = {}) {
    const task = tasks.find((item) => item.id === id);
    if (!task) return null;
    if (status === undefined) return withStage(task);
    if (task.status === "working" || activeTask === task) throw Object.assign(new Error("This task is running. Wait for it to finish before changing it."), { status: 409 });
    if (status === "queued") {
      if (task.status !== "queued") Object.assign(task, { status: "queued", stage: "queued", progress: 0, result: "", error: null, started: null, finished: null });
    } else if (status === "done") {
      Object.assign(task, { status: "done", stage: "done", progress: 100, finished: task.finished || new Date().toISOString() });
    } else {
      throw Object.assign(new Error("Only queued or done can be set from here."), { status: 400 });
    }
    save();
    schedule(50);
    return withStage(task);
  }

  function add({ title, details = "", bot = "auto", source = "panel" }) {
    title = String(title || "").trim().slice(0, 120);
    details = String(details || "").trim().slice(0, 8000);
    if (!title) throw Object.assign(new Error("Give the task a title."), { status: 400 });
    const task = {
      id: randomUUID(), title, details, wanted: bot && bot !== "auto" ? String(bot) : "auto",
      status: "queued", stage: "queued", progress: 0, bot: null, botName: null, model: null, dept: null, why: null,
      result: "", error: null, sources: [], created: new Date().toISOString(), started: null, finished: null,
      file: null, source, runs: 0,
    };
    tasks.unshift(task);
    try {
      save();
    } catch (error) {
      const index = tasks.indexOf(task);
      if (index !== -1) tasks.splice(index, 1);
      throw Object.assign(new Error("The task could not be saved: " + error.message), { status: 500 });
    }
    schedule(50);
    return { ...task };
  }

  function again(id) {
    const task = tasks.find((item) => item.id === id);
    if (!task) return null;
    if (task.status === "working" || task.status === "queued") return { ...task };
    Object.assign(task, { status: "queued", stage: "queued", progress: 0, result: "", error: null, started: null, finished: null, sources: [] });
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

  // Every claim that fails the grounding check goes to logs/unverified-claims.jsonl for review.
  function logClaims(task, issues, attempt, outcome) {
    if (!issues.length) return;
    try {
      fs.mkdirSync(logDir, { recursive: true });
      const now = new Date().toISOString();
      const rows = issues.map((issue) => JSON.stringify({
        time: now, taskId: task.id, task: task.title, bot: task.botName || task.bot, model: task.model,
        attempt, outcome, claim: issue.claim, citedSource: issue.cited, reason: issue.reason,
      }));
      fs.appendFileSync(path.join(logDir, "unverified-claims.jsonl"), `${rows.join("\n")}\n`);
    } catch (error) {
      log(`Could not write the unverified-claims log: ${error.message}`);
    }
  }

  // Calculator: the bot may write "CALC: <expression>" lines; the server works them out and asks again.
  async function ask(model, messages, signal) {
    if (!calculator) return askOnce(model, messages, signal);
    const out = await runWithCalculator({
      messages,
      call: (m) => askOnce(model, m, signal, { allowEmpty: true }),
      logCalc: calculator.logCalc,
      context: { where: "task", model, bot: model },
      signal,
    });
    const text = String(out.text || "").trim();
    if (!text) throw new Error("The bot sent back an empty answer.");
    return (out.calcs.length ? text + formatCalcAppendix(out.calcs) : text) + formatCodeAppendix(out.codeRuns) + formatLookupAppendix(out.lookups);
  }

  async function askOnce(model, messages, signal, { allowEmpty = false } = {}) {
    const res = await fetch(`${ollamaBase}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(chatRequest(model, messages)),
      signal,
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
    return wrapped && (wrapped[1].match(/^```/gm) || []).length === 0 ? wrapped[1].trim() : text;
  }

  // Round 6 (27 Dec 2026): gemma4:12b needs a 16,384-token context with thinking off; at 8,192 its thinking used up
  // the context and answers came back empty. Other models keep the round 3 settings (8,192, model default thinking).
  function chatRequest(model, messages) {
    const gemma = /^gemma4(:|$)/i.test(String(model || ""));
    const body = { model, stream: false, messages, options: { num_ctx: gemma ? 16384 : 8192, temperature: TASK_TEMPERATURE } };
    if (gemma) body.think = false;
    return body;
  }

  function roleModel(person, installed) {
    if (person.preferredModel && installed.includes(person.preferredModel)) return person.preferredModel;
    if (person.fallbackModel && installed.includes(person.fallbackModel)) return person.fallbackModel;
    return null;
  }

  function jobFolder(task) {
    // "Job: <name>" in the details lets a CAD Test point at the Builder's folder.
    const named = /^\s*job\s*:\s*(.+)$/im.exec(task.details || "");
    return path.join(cadRoot, slug(named ? named[1] : task.title));
  }

  function extractPython(text) {
    const fences = [...String(text || "").matchAll(/```(?:python|py|cadquery)?\s*\n([\s\S]*?)```/gi)].map((m) => m[1]);
    return fences.find((code) => /cadquery/.test(code)) || fences[0] || (/cadquery/.test(text || "") ? text : null);
  }

  // Saves the Builder's script into workshop/cad/<task>/. Never overwrites: a new version is saved instead.
  function saveCadScript(task) {
    const code = extractPython(task.result);
    const job = jobFolder(task);
    fs.mkdirSync(job, { recursive: true });
    fs.writeFileSync(path.join(job, "brief.md"), "# " + task.title + "\n\n" + (task.details || "") + "\n");
    if (!code) {
      task.cad = { job, script: null, note: "No Python code block found in the answer." };
      task.result += "\n\n**CAD Builder:** no Python code block was found, so no script was saved.";
      return job;
    }
    let target = path.join(job, "part.py");
    for (let n = 2; fs.existsSync(target); n += 1) target = path.join(job, "part-" + n + ".py");
    fs.writeFileSync(target, code.replace(/\s+$/, "") + "\n");
    const spec = parseSpec(task.details);
    if (spec && !fs.existsSync(path.join(job, "spec.json"))) fs.writeFileSync(path.join(job, "spec.json"), JSON.stringify(spec, null, 2));
    task.cad = { job, script: target };
    task.result += "\n\n**CAD Builder:** script saved to " + target + (spec ? "" : ". No size found in the brief, so add spec.json (bbox_mm) before the CAD Test.");
    return job;
  }

  // Reads "Size: 120 x 80 x 40 mm" (and "Tolerance: 0.5 mm") from the brief.
  function parseSpec(details) {
    const text = String(details || "");
    const size = /(?:size|bounding box|bbox|dimensions?)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*(mm)?/i.exec(text);
    if (!size) return null;
    const tol = /tolerance\s*[:=]?\s*(\d+(?:\.\d+)?)/i.exec(text);
    return { bbox_mm: [Number(size[1]), Number(size[2]), Number(size[3])], tolerance_mm: tol ? Number(tol[1]) : 0.5, source: "brief" };
  }

  function runCadCheck(task) {
    const job = jobFolder(task);
    return new Promise((resolve) => {
      if (!fs.existsSync(cadPython)) {
        resolve({ job, verdict: "FAIL", reportFile: null, markdown: "**Verdict: FAIL**\n\nThe CadQuery Python was not found at " + cadPython + "." });
        return;
      }
      const child = spawn(cadPython, [cadChecker, "--job", job, "--timeout", "120"], { windowsHide: true });
      let out = "";
      const timer = setTimeout(() => child.kill(), 180000);
      child.stdout.on("data", (chunk) => { out += chunk; });
      child.stderr.on("data", (chunk) => { out += chunk; });
      child.on("error", (error) => { clearTimeout(timer); resolve({ job, verdict: "FAIL", reportFile: null, markdown: "**Verdict: FAIL**\n\nCould not start the check: " + error.message }); });
      child.on("close", () => {
        clearTimeout(timer);
        let report = null;
        try { report = JSON.parse(fs.readFileSync(path.join(job, "report.json"), "utf8")); } catch { /* no report */ }
        let markdown = "";
        try { markdown = fs.readFileSync(path.join(job, "report.md"), "utf8"); } catch { markdown = "**Verdict: FAIL**\n\nThe check wrote no report.\n\n```\n" + out.slice(-1500) + "\n```"; }
        resolve({ job, verdict: report?.verdict || "FAIL", reportFile: report ? path.join(job, "report.md") : null, markdown });
      });
    });
  }

  function parseVerdict(text) {
    const m = /verdict\s*[:\-]\s*\**\s*(pass|rework|escalate)/i.exec(text || "");
    return m ? m[1].toUpperCase() : "UNCLEAR";
  }

  // Review gate: automatic checks first, then a different local model, queued separately so the 75 s cooldown applies.
  const pendingReviews = [];

  function finishReview(task, person, verdict, notes, model, auto) {
    task.review = {
      model: model || null,
      writer: task.model || null,
      verdict,
      rounds: 1,
      notes,
      automatic: auto,
      history: [{ verdict, model: model || null, notes }],
    };
    const label = verdict === "pass" ? "pass" : verdict === "fail" ? "fail" : "needs Liam";
    if (verdict === "pass") {
      task.status = "done";
      task.error = null;
    } else {
      task.status = "review";
      task.error = verdict === "fail" ? "Reviewer verdict: fail. " + notes : "Reviewer verdict: needs Liam. " + notes;
    }
    task.stage = verdict === "pass" ? "done" : "waiting for review";
    task.result = String(task.result || "").replace(/\n\n\*\*Reviewer \/ QA\*\*[\s\S]*$/, "");
    task.result += "\n\n**Reviewer / QA** (" + (model || "automatic checks") + "): " + label + (notes ? "\n\n" + notes : "");
    task.pendingReview = false;
    task.finished = new Date().toISOString();
    try { task.file = writeResult(task, person); } catch (error) { log("Could not save the task result: " + error.message); }
    save();
  }

  async function runQueuedReview(item) {
    const { task, person, installed, context, cadJob } = item;
    if (!tasks.includes(task)) return;
    setStage(task, "being checked by the Reviewer", 90);
    const passages = context?.passages || task.reviewPassages || [];
    const auto = automaticChecks({
      answer: task.result,
      brief: task.title + "\n" + (task.details || ""),
      passages,
      cad: task.cad || null,
      codeExpected: /python|code|cadquery/i.test(task.title + " " + (task.details || "")),
    });
    if (!auto.ok) {
      finishReview(task, person, "fail", auto.reasons.join(" "), null, auto);
      return;
    }
    const model = chooseReviewModel(task.model, installed || []);
    if (!model) {
      finishReview(task, person, "needs Liam", "No different local model is installed to review this answer.", null, auto);
      return;
    }
    let notes = "";
    let modelVerdict = "needs Liam";
    try {
      notes = await ask(model, [{ role: "user", content: reviewPrompt({ brief: task.title + "\n" + (task.details || ""), answer: task.result, passages, auto, writer: task.model }) }]);
      modelVerdict = parseReviewVerdict(notes);
    } catch (error) {
      notes = "The review could not run: " + error.message;
      modelVerdict = "needs Liam";
    }
    finishReview(task, person, combineVerdict(auto, modelVerdict), notes, model, auto);
  }

  function scheduleReviews() {
    const timer = setInterval(() => {
      if (!pendingReviews.length || !queue) return;
      const item = pendingReviews.shift();
      item.queued = true;
      queue.run("review", "Review: " + item.task.title, () => runQueuedReview(item), { priority: 0 }).catch((error) => {
        item.task.status = "review";
        item.task.error = "The review could not run: " + error.message;
        item.task.pendingReview = false;
        save();
      });
    }, 1000);
    timer.unref?.();
  }

  async function reviewAndFinish(task, person, installed, context, signal, cadJob) {
    setStage(task, "waiting for the Reviewer", 80);
    if (!reviewGate) {
      task.status = "done";
      return;
    }
    task.reviewPassages = context?.passages || [];
    task.pendingReview = true;
    task.status = "working";
    pendingReviews.push({ task, person, installed, context, cadJob });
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
      `- Status: ${task.status}`,
      ...(task.review ? [`- Review: ${task.review.verdict} (${task.review.model || "no model"})`] : []), "",
    ];
    if (task.details) lines.push("## Task", "", task.details, "");
    lines.push("## Result", "", task.status === "failed" ? `Failed: ${task.error}` : task.result, "");
    if (task.sources?.length) {
      lines.push("## Library sources", "");
      for (const source of task.sources) lines.push(`- ${source.label}`);
      lines.push("");
    }
    fs.writeFileSync(target, lines.join("\n"));
    return target;
  }

  async function runTask(task) {
    activeTask = task;
    try {
      if (queue) {
        setStage(task, "waiting for its turn", 5);
        await queue.run("task", task.title, () => {
          if (stopped || !tasks.includes(task) || task.status !== "queued") return;
          return runTaskBody(task);
        });
      } else {
        await runTaskBody(task);
      }
    } finally {
      activeTask = null;
    }
  }

  function setStage(task, stage, progress) {
    if (!tasks.includes(task)) return;
    task.stage = stage;
    task.progress = progress;
    task.stageAt = new Date().toISOString();
    try { save(); } catch (error) { log("Could not save task stage: " + error.message); }
  }

  async function runTaskBody(task) {
    log("Task started: " + task.id);
    saveCooldown(true);
    try {
      await runTaskInner(task);
    } finally {
      if (stopped && tasks.includes(task) && task.status === "working") {
        task.status = "queued";
        task.error = null;
        save();
      }
      activeTask = null;
      lastFinishedAt = Date.now();
      saveCooldown(false);
      log("Task ended: " + task.id + " status=" + task.status + "; cooldown " + Math.round(cooldownMs / 1000) + " s");
    }
  }

  async function runTaskInner(task) {
    const controller = new AbortController();
    running = { id: task.id, controller };
    let timedOut = false;
    let journalistBudget = null;
    const timeout = setTimeout(() => { timedOut = true; controller.abort("timeout"); }, timeoutMs);
    let person = null;
    try {
      const staff = await getStaff();
      const busy = new Set();
      const pick = pickBot({ staff, wanted: task.wanted, title: task.title, details: task.details, busy, cadRoot });
      if (pick.error) throw new Error(pick.error);
      person = staff[pick.bot];
      const installed = await installedModels();
      if (person.companyRole && person.enabled === false) {
        throw new Error(person.name + " is set up but disabled: it has no web access until the web gateway is built (see the company plan, section 6).");
      }
      let model = person.model.startsWith("librarian:") || person.companyRole ? null : person.model;
      if (person.companyRole) model = roleModel(person, installed);
      // 27 Dec 2026: the CAD Builder uses qwen2.5:14b (qwen3.5:9b crashed with 0xc0000409 stack buffer overrun).
      if (person.model === "role:cad-builder" && installed.includes("qwen2.5:14b")) model = "qwen2.5:14b";
      // The Lead Engineer uses gemma4:12b (round 6, 27 Dec 2026), with qwen2.5:14b as the fallback.
      if (person.lead) {
        if (installed.includes("gemma4:12b")) model = "gemma4:12b";
        else if (installed.includes("qwen2.5:14b")) model = "qwen2.5:14b";
      }
      if (!model || !installed.includes(model)) {
        model = person.librarian ? (installed.includes("qwen2.5:14b") ? "qwen2.5:14b" : installed.find((name) => !/embed/i.test(name))) : model;
      }
      if (person.model === "role:cad-tester" && (!model || !installed.includes(model))) model = "check script";
      if (!model || !installed.includes(model)) throw new Error(`${person.name}'s model (${person.companyRole ? person.preferredModel : person.model}) isn't installed in Ollama.`);
      // Research, checking and engineering jobs go to gemma4:12b (best in the round 6 trial, 27 Dec 2026),
      // with qwen2.5:14b as the fallback. Librarian and company-role jobs keep their own model choice.
      const gemmaJob = !person.companyRole && !person.librarian
        && (/^(research|check|engineering)\s*:/i.test(task.title) || person.dept === "research" || Boolean(person.lead));
      if (gemmaJob && installed.includes("gemma4:12b")) model = "gemma4:12b";
      else if (gemmaJob && installed.includes("qwen2.5:14b")) model = "qwen2.5:14b";
      Object.assign(task, { status: "working", stage: "choosing a bot", progress: 10, bot: person.model, botName: person.name, model, dept: person.dept, why: pick.why, started: new Date().toISOString(), runs: (task.runs || 0) + 1 });
      save();

      let context = null;
      setStage(task, person.model === "role:cad-tester" ? "running the CAD check" : "looking in the library", 25);
      try { context = person.model === "role:cad-tester" ? null : await contextFor(task); } catch (error) { log(`Library lookup for task failed: ${error.message}`); }
      if (person.model !== "role:cad-tester") setStage(task, "writing the answer", 45);
      let cadJob = null;
      if (person.model === "role:cad-tester") {
        // Deterministic: the fixed check script does the work, no model is asked.
        const checked = await runCadCheck(task);
        cadJob = checked.job;
        task.sources = [];
        task.cad = { job: checked.job, verdict: checked.verdict, report: checked.reportFile };
        task.result = checked.markdown;
        task.grounding = { attempts: 0, unverified: 0, firstPassUnverified: 0, note: "deterministic check script" };
        await reviewAndFinish(task, person, installed, null, controller.signal, cadJob);
        if (tasks.includes(task) && (task.status === "done" || task.status === "failed" || task.status === "review")) {
          task.finished = new Date().toISOString();
          try { task.file = writeResult(task, person); } catch (error) { log("Could not save the task result: " + error.message); }
          save();
        }
        return;
      }
      task.sources = context?.sources || [];

      const passages = context?.passages || [];
      const system = [
        `You are ${person.name}, the ${person.role || "bot"} in BotWorld, Liam's local office of AI bots. ${person.personality || ""}`.trim(),
        "Liam has given you a task. Do the job itself and give the finished result, clearly laid out in Markdown. Be practical and concise.",
        person.model === "role:cad-builder"
          ? "CAD BUILDER RULES: Write one complete CadQuery Python script in a single python code block. Use millimetres and Z up. Put every key dimension from the brief as a named parameter at the top, with a comment naming where it came from. The script must assign the finished part to a variable named result. Do not read or write files outside the job folder, and do not use the network. After the code block, list the parameters and their values. Dimensions come from the brief; if a needed dimension is missing, say so instead of inventing it."
          : person.model === "role:reviewer"
            ? "REVIEW RULES: The details name the job to review. First line exactly one of: VERDICT: PASS, VERDICT: REWORK, VERDICT: ESCALATE. Then list every problem found against the brief and sources."
            : "",
        GROUNDING_RULES,
        passages.length
          ? `Library passages supplied for this task, grouped by document:\n\n${context.text}`
          : "No library passages were found for this task. Say \"Not found in the library\" for anything that would need a source, and put any ideas of your own under \"My suggestion (unverified)\".",
      ].filter(Boolean).join("\n\n");
      let prompt = task.details ? `${task.title}\n\n${task.details}` : task.title;
      if (context?.documents?.length) {
        prompt += "\n\nDocuments supplied for this task (" + context.documents.length + "):\n" + context.documents.map((d) => "- " + d).join("\n") + "\nEvery document in this list is in the library. Do not say any of them was not found.";
        if (context.namedDocumentTask) prompt += "\nGo through this list in order and write one bullet for each document, saying what its supplied passages say, with the passage number and page. Only say \"Not found in the library\" for a document the task names that is not in this list.";
      }
      const taskText = prompt;
      const messages = [{ role: "system", content: system }, { role: "user", content: prompt }];
      if (person.model === "role:journalist") {
        clearTimeout(timeout);
        journalistBudget = createJournalistBudget(controller.signal);
      }
      const generateAnswer = (requestMessages) => journalistBudget
        ? journalistBudget.run((signal) => ask(model, requestMessages, signal))
        : ask(model, requestMessages, controller.signal);
      let answer = await generateAnswer(messages);
      const check = (text) => [...verifyAnswer(text, { passages, taskText }), ...checkNotFound(text, passages)];
      let issues = check(answer);
      const attempts = [{ answer, issues }];
      logClaims(task, issues, 1, issues.length ? "retrying" : "passed");
      for (let retry = 1; issues.length && retry <= maxRetries; retry += 1) {
        const feedback = [...messages, { role: "assistant", content: answer }, { role: "user", content: retryMessage(issues) }];
        let next;
        try { next = await generateAnswer(feedback); } catch (error) {
          if (controller.signal.aborted || journalistBudget?.expired()) throw error;
          log(`Grounding retry failed: ${error.message}`);
          break;
        }
        const nextIssues = check(next);
        attempts.push({ answer: next, issues: nextIssues });
        answer = next;
        issues = nextIssues;
        logClaims(task, issues, retry + 1, issues.length ? (retry < maxRetries ? "retrying" : "still failing") : "passed");
      }
      if (journalistBudget?.expired()) throw journalistTimeoutError();
      journalistBudget?.close();
      // Keep the attempt with the fewest unverified claims (the latest one on a tie).
      let best = attempts[0];
      for (const attempt of attempts) if (attempt.issues.length <= best.issues.length) best = attempt;
      task.grounding = { attempts: attempts.length, unverified: best.issues.length, firstPassUnverified: attempts[0].issues.length };
      if (best.issues.length) logClaims(task, best.issues, attempts.indexOf(best) + 1, "marked unverified in result");
      task.result = markUnverified(best.answer, best.issues);
      if (task.sources?.length && !/\*\*Sources\*\*/.test(task.result)) {
        task.result += `\n\n**Sources**\n${task.sources.map((source, n) => `- [${n + 1}] ${source.label}`).join("\n")}`;
      }
      if (person.model === "role:cad-builder") cadJob = saveCadScript(task);
      await reviewAndFinish(task, person, installed, context, controller.signal, cadJob);
    } catch (error) {
      if (!tasks.includes(task)) return; // deleted while running
      task.status = "failed";
      const code = error?.cause?.code || error?.code;
      if (journalistBudget?.expired()) task.error = journalistTimeoutError().message;
      else if (timedOut) task.error = `Timed out after ${Math.round(timeoutMs / 60000)} minutes.`;
      else if (controller.signal.aborted) { task.status = "queued"; task.error = null; task.stage = "queued"; task.progress = 0; }
      else if (code === "ECONNREFUSED" || /fetch failed/i.test(error.message)) task.error = "Ollama isn't running. Start Ollama, then press Do again.";
      else task.error = error.message;
    } finally {
      clearTimeout(timeout);
      journalistBudget?.close();
      running = null;
      lastFinishedAt = Date.now();
    }
    if (!tasks.includes(task)) return;
    if (task.status === "done" || task.status === "failed" || task.status === "review") {
      task.stage = task.status === "done" ? "done" : task.status === "failed" ? "failed" : "waiting for review";
      task.progress = task.status === "failed" ? (task.progress || 0) : 100;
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
    if (!running && !activeTask && !pausedForQuit) {
      const next = [...tasks].reverse().find((task) => task.status === "queued");
      const cooling = queue ? (queue.busy() || queue.cooldownRemaining() > 0) : (cooldownMs > 0 && lastFinishedAt && Date.now() - lastFinishedAt < cooldownMs);
      if (next && !cooling) await runTask(next);
    }
    schedule(tickMs);
  }

  function schedule(ms) {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => { tick().catch((error) => { log(`Task runner: ${error.message}`); schedule(tickMs); }); }, ms);
  }

  load();
  scheduleReviews();
  if (inDir) fs.mkdirSync(inDir, { recursive: true });
  schedule(500);

  return {
    list, page, patch, add, again, remove,
    working: () => tasks.filter((task) => task.status === "working").map((task) => ({ bot: task.bot, title: task.title })),
    cooldownRemaining: () => queue ? queue.cooldownRemaining() : (lastFinishedAt ? Math.max(0, cooldownMs - (Date.now() - lastFinishedAt)) : 0),
    busy: () => Boolean(activeTask || running),
    pauseForQuit: (pause) => { pausedForQuit = Boolean(pause); if (!pause) schedule(50); },
    stop: () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      if (activeTask) {
        if (tasks.includes(activeTask) && activeTask.status === "working") {
          activeTask.status = "queued";
          activeTask.error = null;
          save();
          log("Interrupted task saved for later: " + activeTask.id);
        }
        lastFinishedAt = Date.now();
        saveCooldown(false);
      }
      if (queue) queue.markInterrupted();
      running?.controller.abort("stop");
    },
  };
}
