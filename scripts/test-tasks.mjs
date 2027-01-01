import http from "node:http";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { root, tempDir, freePort, until, startServer, wait } from "./test-helpers.mjs";
import { routeDepartment, pickBot, slug, isCadCheck } from "../server/tasks.js";

const staff = {
  "coder:7b": { model: "coder:7b", name: "Coder", dept: "engineering", kind: "coder", lead: false },
  "big:14b": { model: "big:14b", name: "Big", dept: "engineering", kind: "general", lead: true },
  "think:8b": { model: "think:8b", name: "Think", dept: "research", kind: "thinking" },
  "test:7b": { model: "test:7b", name: "Tester", dept: "testing", kind: "general" },
  "embed:latest": { model: "embed:latest", name: "Embed", dept: "rooftop", kind: "embedding" },
};

test("routing: title prefix wins, then keywords, then nobody in particular", () => {
  assert.equal(routeDepartment("Test: write a python script").dept, "testing");
  assert.equal(routeDepartment("Research: how to test").dept, "research");
  assert.equal(routeDepartment("Build: a shelf").dept, "engineering");
  assert.equal(routeDepartment("Find: sand filters").dept, "librarian");
  assert.equal(routeDepartment("Library: workshop tools").dept, "librarian");
  assert.equal(routeDepartment("Check the app", "look for bugs").dept, "testing");
  assert.equal(routeDepartment("Rename photos", "write a script").dept, "engineering");
  assert.equal(routeDepartment("Hello there").dept, null);
});

test("picking: by department, lead first, hand-picked bot, never an embedding model", () => {
  assert.equal(pickBot({ staff, wanted: "auto", title: "Test: login" }).bot, "test:7b");
  assert.equal(pickBot({ staff, wanted: "auto", title: "Write code for a parser" }).bot, "big:14b");
  assert.equal(pickBot({ staff, wanted: "auto", title: "Research: tides" }).bot, "think:8b");
  assert.equal(pickBot({ staff, wanted: "test:7b", title: "Write code" }).bot, "test:7b");
  assert.match(pickBot({ staff, wanted: "ghost", title: "x" }).error, /isn't one of the bots/);
  assert.notEqual(pickBot({ staff, wanted: "auto", title: "Hello" }).bot, "embed:latest");
  const lib = { ...staff, "librarian:botworld": { model: "librarian:botworld", name: "Librarian", dept: "research", librarian: true } };
  assert.equal(pickBot({ staff: lib, wanted: "auto", title: "Find: biosand filters" }).bot, "librarian:botworld");
});

const companyStaff = {
  ...staff,
  "role:cad-tester": { model: "role:cad-tester", name: "CAD Tester", dept: "testing", kind: "role", companyRole: true, lead: false },
  "role:reviewer": { model: "role:reviewer", name: "Reviewer", dept: "testing", kind: "role", companyRole: true, lead: false },
  "role:cad-builder": { model: "role:cad-builder", name: "CAD Builder", dept: "engineering", kind: "role", companyRole: true, lead: false },
};

test("Check: routing: a general check goes to the Lead Engineer, a CAD check goes to the CAD Tester", () => {
  const cadRoot = tempDir();
  // General maths / verification checks (round 6 fault: these went to the CAD Tester on the Testing floor).
  assert.equal(routeDepartment("Check: filter sizing maths").dept, "engineering");
  const maths = pickBot({ staff: companyStaff, wanted: "auto", title: "Check: filter sizing maths", details: "Check the slow sand filter area and output.", cadRoot });
  assert.equal(maths.bot, "big:14b");
  assert.equal(maths.dept, "engineering");
  const verify = pickBot({ staff: companyStaff, wanted: "auto", title: "Check: verify the pump head calculation", cadRoot });
  assert.equal(verify.bot, "big:14b");
  // Other Testing prefixes are unchanged.
  assert.equal(routeDepartment("Test: login").dept, "testing");
  assert.equal(pickBot({ staff: companyStaff, wanted: "auto", title: "QA: login", cadRoot }).dept, "testing");

  // CAD checks: explicit CAD prefixes, a "Check:" that mentions CAD, and a "Check:" whose CAD job folder exists.
  for (const title of ["CAD Test: bracket", "CAD Check: bracket"]) {
    assert.equal(pickBot({ staff: companyStaff, wanted: "auto", title, cadRoot }).bot, "role:cad-tester");
  }
  const mentions = pickBot({ staff: companyStaff, wanted: "auto", title: "Check: CAD bracket", details: "Run the checker.", cadRoot });
  assert.equal(mentions.bot, "role:cad-tester");
  assert.equal(isCadCheck("Check: bracket", "Look in workshop\\cad\\bracket", cadRoot), true);
  fs.mkdirSync(path.join(cadRoot, "bracket"), { recursive: true });
  assert.equal(pickBot({ staff: companyStaff, wanted: "auto", title: "Check: bracket", cadRoot }).bot, "role:cad-tester");
  fs.mkdirSync(path.join(cadRoot, "lid"), { recursive: true });
  assert.equal(pickBot({ staff: companyStaff, wanted: "auto", title: "Check: the lid", details: "Job: lid", cadRoot }).bot, "role:cad-tester");
  // A "Job:" line alone, with no CAD folder, does not make it a CAD check.
  assert.equal(pickBot({ staff: companyStaff, wanted: "auto", title: "Check: the pump", details: "Job: pump", cadRoot }).bot, "big:14b");
  // Hand-picked bot still wins.
  assert.equal(pickBot({ staff: companyStaff, wanted: "test:7b", title: "Check: filter sizing maths", cadRoot }).bot, "test:7b");
});
test("slug is file-name safe", () => {
  assert.equal(slug("Test: Edge cases / login!"), "edge-cases-login");
  assert.equal(slug("???"), "task");
});

async function startMock() {
  const port = await freePort();
  const child = spawn(process.execPath, ["scripts/mock-ollama.mjs"], { cwd: root, env: { ...process.env, MOCK_OLLAMA_PORT: String(port), MOCK_OLLAMA_SET: "crowd" }, stdio: "ignore" });
  await until(async () => { try { return (await fetch(`http://127.0.0.1:${port}/api/tags`)).ok; } catch { return false; } }, "mock ollama");
  return { port, stop: () => child.kill("SIGKILL") };
}

async function tasksOf(server) {
  return (await server.send("GET", "/api/tasks")).data.tasks;
}

test("tasks: queued, worked by the right bot, saved to disk and to tasks-out; again, delete, tasks-in", async () => {
  const mock = await startMock();
  const dataDir = tempDir();
  const outDir = path.join(tempDir(), "tasks-out");
  const inDir = path.join(tempDir(), "tasks-in");
  const server = await startServer({ dataDir, env: { OLLAMA_HOST: `http://127.0.0.1:${mock.port}`, BOTWORLD_TASKS_OUT: outDir, BOTWORLD_TASKS_IN: inDir } });
  try {
    const staffRes = await server.send("GET", "/api/staff");
    assert.equal(staffRes.status, 200);
    const team = staffRes.data.staff;

    const bad = await server.json("POST", "/api/tasks", { title: "  " });
    assert.equal(bad.status, 400);

    const a = await server.json("POST", "/api/tasks", { title: "Test: list edge cases for a login form", details: "Keep it short." });
    assert.equal(a.status, 201);
    assert.equal(a.data.task.status, "queued");
    const b = await server.json("POST", "/api/tasks", { title: "Research: why is the sky blue" });

    await until(async () => (await tasksOf(server)).every((t) => t.status === "done" || t.status === "failed" || t.status === "review") && (await tasksOf(server)).length === 2, "both tasks finish", 60000);
    const list = await tasksOf(server);
    for (const task of list) {
      // Since the review gate (27 Dec 2026) a finished job is "done" only if the Reviewer passed it, otherwise "review".
      assert.ok(["done", "review"].includes(task.status), task.status + ": " + task.error);
      assert.ok(task.review, "review recorded");
      assert.ok(task.result.length > 0);
      assert.ok(fs.existsSync(task.file), "result file saved");
      assert.equal(path.dirname(task.file), outDir);
    }
    const testing = list.find((t) => t.title.startsWith("Test:"));
    assert.equal(team[testing.bot].dept, "testing", `Test: went to ${testing.bot} on ${team[testing.bot]?.dept}`);
    const research = list.find((t) => t.title.startsWith("Research:"));
    assert.equal(team[research.bot].dept, "research", `Research: went to ${research.bot}`);
    assert.match(path.basename(testing.file), /^\d{4}-\d{2}-\d{2}-\d{4}-list-edge-cases-for-a-login-form\.md$/);
    const saved = fs.readFileSync(testing.file, "utf8");
    assert.match(saved, /^# Test: list edge cases/);
    assert.match(saved, /## Result/);

    // Lead engineer uses qwen2.5:14b here only because this mock Ollama has no gemma4:12b (fallback).
    const c = await server.json("POST", "/api/tasks", { title: "Write code for a CSV parser" });
    await until(async () => ["done", "review"].includes((await tasksOf(server)).find((t) => t.id === c.data.task.id)?.status), "code task", 60000);
    const code = (await tasksOf(server)).find((t) => t.id === c.data.task.id);
    if (team[code.bot]?.lead) assert.equal(code.model, "qwen2.5:14b");

    // Persisted on disk.
    const onDisk = JSON.parse(fs.readFileSync(path.join(dataDir, "tasks.json"), "utf8"));
    assert.equal(onDisk.tasks.length, 3);

    // Do again.
    const again = await server.json("POST", `/api/tasks/${testing.id}/again`, {});
    assert.equal(again.status, 200);
    await until(async () => { const t = (await tasksOf(server)).find((x) => x.id === testing.id); return ["done", "review"].includes(t.status) && t.runs === 2; }, "rerun", 60000);
    assert.equal(fs.readdirSync(outDir).length, 4);

    // tasks-in drop folder.
    fs.writeFileSync(path.join(inDir, "note.md"), "# Dropped job\nFrom a file.\n");
    await until(async () => (await tasksOf(server)).some((t) => t.title === "Dropped job" && ["done", "review"].includes(t.status)), "dropped task", 60000);
    const dropped = (await tasksOf(server)).find((t) => t.title === "Dropped job");
    assert.equal(dropped.details, "From a file.");
    assert.equal(fs.readdirSync(inDir).filter((n) => n.endsWith(".md")).length, 0);

    // Delete.
    const del = await server.json("DELETE", `/api/tasks/${b.data.task.id}`, {});
    assert.equal(del.status, 200);
    assert.ok(!(await tasksOf(server)).some((t) => t.id === b.data.task.id));
    assert.equal((await server.json("DELETE", "/api/tasks/nope", {})).status, 404);
  } finally {
    await server.stop();
    mock.stop();
  }
});

test("tasks: Ollama down marks the task failed with a helpful message", async () => {
  const dataDir = tempDir();
  const server = await startServer({ dataDir, env: { BOTWORLD_TASKS_OUT: path.join(tempDir(), "out"), BOTWORLD_TASKS_IN: path.join(tempDir(), "in") } });
  try {
    const a = await server.json("POST", "/api/tasks", { title: "Anything" });
    await until(async () => (await tasksOf(server))[0]?.status === "failed", "failure", 15000);
    const [task] = await tasksOf(server);
    assert.equal(task.id, a.data.task.id);
    assert.match(task.error, /Ollama isn't running/);
  } finally {
    await server.stop();
  }
});

test("tasks survive a restart", async () => {
  const dataDir = tempDir();
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "tasks.json"), JSON.stringify({ version: 1, tasks: [{ id: "t1", title: "Old job", details: "", wanted: "auto", status: "done", result: "Done before.", bot: null, created: new Date().toISOString() }] }));
  const server = await startServer({ dataDir, env: { BOTWORLD_TASKS_OUT: path.join(tempDir(), "out"), BOTWORLD_TASKS_IN: path.join(tempDir(), "in") } });
  try {
    const list = await tasksOf(server);
    assert.equal(list.length, 1);
    assert.equal(list[0].result, "Done before.");
  } finally {
    await server.stop();
  }
});

// Fake Ollama that records every chat request, so the model and its settings can be checked.
async function recordingOllama(names) {
  const port = await freePort();
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const data = body ? JSON.parse(body) : {};
    const send = (obj) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(obj)); };
    if (req.url === "/api/tags") return send({ models: names.map((name) => ({ name, digest: name })) });
    if (req.url === "/api/show") return send({ details: {}, capabilities: /embed/.test(data.model) ? ["embedding"] : ["completion"] });
    if (req.url === "/api/version") return send({ version: "fake" });
    if (req.url === "/api/ps") return send({ models: [] });
    if (req.url === "/api/chat") {
      calls.push(data);
      const system = data.messages?.find((m) => m.role === "system")?.content || "";
      const content = /You are the Reviewer/.test(system) ? "VERDICT: PASS\n\nNo problems." : "A short finished answer.";
      return send({ message: { role: "assistant", content }, done: true });
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return { port, calls, stop: () => new Promise((resolve) => server.close(resolve)) };
}

async function runJobs(names, jobs) {
  const fake = await recordingOllama(names);
  const server = await startServer({ dataDir: tempDir(), env: { OLLAMA_HOST: "http://127.0.0.1:" + fake.port, BOTWORLD_TASKS_OUT: path.join(tempDir(), "out"), BOTWORLD_TASKS_IN: path.join(tempDir(), "in"), BOTWORLD_REVIEW_GATE: "0" } });
  try {
    const ids = [];
    for (const title of jobs) ids.push((await server.json("POST", "/api/tasks", { title, details: "Keep it short." })).data.task.id);
    await until(async () => { const list = (await server.send("GET", "/api/tasks")).data.tasks; return ids.every((id) => ["done", "review", "failed"].includes(list.find((t) => t.id === id)?.status)); }, "jobs finish", 60000);
    const list = (await server.send("GET", "/api/tasks")).data.tasks;
    return { tasks: ids.map((id) => list.find((t) => t.id === id)), calls: fake.calls, staff: (await server.send("GET", "/api/staff")).data.staff };
  } finally {
    await server.stop();
    await fake.stop();
  }
}

test("models: Research, Engineering, Check and Lead Engineer jobs use gemma4:12b at 16k with thinking off", async () => {
  const jobs = ["Research: tides", "Engineering: maintenance checklist", "Check: filter sizing maths", "Build: a shelf"];
  const run = await runJobs(["qwen2.5:14b", "qwen2.5:latest", "gemma4:12b"], jobs);
  for (const task of run.tasks) {
    assert.ok(["done", "review"].includes(task.status), task.title + ": " + task.status + " " + task.error);
    assert.equal(task.model, "gemma4:12b", task.title + " used " + task.model + " (bot " + task.bot + ")");
  }
  const check = run.tasks.find((t) => t.title.startsWith("Check:"));
  assert.equal(run.staff[check.bot]?.lead, true, "general Check: went to the Lead Engineer");
  const gemmaCalls = run.calls.filter((c) => c.model === "gemma4:12b");
  assert.ok(gemmaCalls.length >= jobs.length, "gemma calls recorded");
  for (const call of gemmaCalls) {
    assert.equal(call.options?.num_ctx, 16384);
    assert.equal(call.think, false);
  }
});

test("models: without gemma4:12b, those jobs fall back to qwen2.5:14b", async () => {
  const run = await runJobs(["qwen2.5:14b", "qwen2.5:latest"], ["Research: tides", "Engineering: maintenance checklist", "Check: filter sizing maths"]);
  for (const task of run.tasks) {
    assert.ok(["done", "review"].includes(task.status), task.title + ": " + task.status + " " + task.error);
    assert.equal(task.model, "qwen2.5:14b", task.title + " used " + task.model);
  }
  for (const call of run.calls) assert.equal(call.options?.num_ctx, 8192);
});