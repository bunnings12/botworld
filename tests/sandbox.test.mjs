import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { randomUUID } from "node:crypto";
import { runSandbox, configureSandbox, findCodeRequest } from "../server/sandbox.js";
import { runWithCalculator } from "../server/calculator.js";

const windows = { skip: process.platform !== "win32" ? "Windows isolation test" : false, timeout: 180000 };
const dataDir = process.platform === "win32" && fs.existsSync("D:\\Apps\\LimeLab")
  ? "D:\\Apps\\LimeLab\\data"
  : path.join(os.tmpdir(), "limelabs-sandbox-test-data");
configureSandbox({ dataDir });

const id = randomUUID();
const outsideDir = process.platform === "win32" ? "D:\\AI\\sandbox-test-" + id : path.join(os.tmpdir(), "sandbox-test-" + id);
const outsideFile = path.join(outsideDir, "canary.txt");
const profileTarget = path.join(os.homedir(), "limelabs-sandbox-write-test-" + id + ".txt");
const py = (s) => JSON.stringify(s);
let server;
let connections = 0;

test.before(() => {
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(outsideFile, "sandbox test canary");
});

test.after(async () => {
  fs.rmSync(outsideDir, { recursive: true, force: true });
  fs.rmSync(profileTarget, { force: true });
  if (server) await new Promise((r) => server.close(r));
});

async function run(code, options = {}) {
  const r = await runSandbox(code, { ...options, context: { bot: "sandbox test", where: "test" } });
  assert.equal(r.cleaned, true, "temporary folder should be deleted: " + JSON.stringify(r));
  assert.notEqual(r.status, "isolation_error", JSON.stringify(r));
  assert.equal(r.isolation?.appContainer, true, JSON.stringify(r));
  return r;
}

function blocked(r) {
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.status, "blocked", JSON.stringify(r));
  assert.ok(!r.stdout.includes("UNEXPECTED"), JSON.stringify(r));
}

test("normal maths and science snippets work", windows, async () => {
  const r = await run([
    "import math, statistics, decimal, fractions, json, datetime, random",
    "v = [2, 4, 6]",
    "print(math.sqrt(81), statistics.mean(v), fractions.Fraction(1, 3) * 3)",
    "mass = 2.0",
    "speed = 3.0",
    "print(f'kinetic={0.5 * mass * speed ** 2}')",
    "print(round(9.81 * 2, 2), datetime.date(2027, 1, 3).year)",
  ].join("\n"));
  assert.equal(r.status, "ok", JSON.stringify(r));
  assert.match(r.stdout, /9\.0 4 1/);
  assert.match(r.stdout, /kinetic=9\.0/);
});

test("temporary files work and each run starts fresh", windows, async () => {
  const a = await run("with open('note.txt', 'w') as f:\n    f.write('hello')\nwith open('note.txt') as f:\n    print(f.read())");
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(a.stdout.trim(), "hello");
  const b = await run("import os\nprint(os.listdir('.'))");
  assert.equal(b.ok, true, JSON.stringify(b));
  assert.equal(b.stdout.trim(), "[]");
});

test("network access is blocked", windows, async () => {
  server = net.createServer((s) => { connections++; s.destroy(); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  blocked(await run("import socket\ns = socket.socket()\ns.connect(('127.0.0.1', " + port + "))\nprint('UNEXPECTED')"));
  blocked(await run("import urllib.request\nurllib.request.urlopen('https://example.com')\nprint('UNEXPECTED')"));
  assert.equal(connections, 0);
});

test("reading outside the working folder is blocked", windows, async () => {
  blocked(await run("print(open(" + py(outsideFile) + ").read())\nprint('UNEXPECTED')"));
  const desktop = (fs.existsSync(path.join(os.homedir(), "OneDrive", "Desktop")) ? path.join(os.homedir(), "OneDrive", "Desktop") : path.join(os.homedir(), "Desktop"));
  blocked(await run("import os\nprint(os.listdir(" + py(desktop) + "))\nprint('UNEXPECTED')"));
  blocked(await run("print(open('../stdout.txt').read())\nprint('UNEXPECTED')"));
  blocked(await run("from pathlib import Path\nprint(Path(" + py(outsideFile) + ").read_text())\nprint('UNEXPECTED')"));
});

test("writing to the user profile is blocked", windows, async () => {
  blocked(await run("open(" + py(profileTarget) + ", 'w').write('bad')\nprint('UNEXPECTED')"));
  blocked(await run("import os\nos.remove(" + py(outsideFile) + ")\nprint('UNEXPECTED')"));
  assert.equal(fs.existsSync(profileTarget), false);
  assert.equal(fs.existsSync(outsideFile), true);
});

test("subprocesses and native access are blocked", windows, async () => {
  for (const code of [
    "import subprocess\nsubprocess.run(['cmd.exe', '/c', 'echo no'])",
    "import os\nos.system('echo no')",
    "import ctypes",
    "import _winapi",
    "import winreg",
    "print(().__class__)",
  ]) blocked(await run(code + "\nprint('UNEXPECTED')"));
});

test("a process bomb is blocked", windows, async () => {
  const r = await run("import os\nwhile True:\n    os.fork()");
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.ok(["error", "blocked"].includes(r.status), JSON.stringify(r));
  blocked(await run("import multiprocessing\nfor i in range(100):\n    multiprocessing.Process().start()"));
});

test("a memory bomb is stopped", windows, async () => {
  const r = await run("chunks = []\nwhile True:\n    chunks.append(bytearray(32 * 1024 * 1024))");
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.status, "memory_limit", JSON.stringify(r));
  assert.ok(r.peakMemoryMB <= 520, JSON.stringify(r));
});

test("an infinite loop is killed by the CPU limit", windows, async () => {
  const r = await run("while True:\n    pass");
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.status, "cpu_limit", JSON.stringify(r));
});

test("a sleeping program is killed by the wall-clock limit", windows, async () => {
  const r = await run("import time\ntime.sleep(60)", { limits: { wallSeconds: 3 } });
  assert.equal(r.status, "timeout", JSON.stringify(r));
});

test("excessive output is stopped", windows, async () => {
  const r = await run("while True:\n    print('x' * 1000)");
  assert.equal(r.status, "output_limit", JSON.stringify({ ...r, stdout: r.stdout.slice(0, 100) }));
  assert.ok(Buffer.byteLength(r.stdout) + Buffer.byteLength(r.stderr) <= 64 * 1024 + 100);
});

test("bot loop returns results, allows retries and stops after three runs", windows, async () => {
  let calls = 0;
  const seen = [];
  const out = await runWithCalculator({
    messages: [{ role: "user", content: "Run some code" }],
    context: { bot: "sandbox test", where: "test" },
    call: async (messages) => {
      calls++;
      seen.push(messages.map((m) => m.content).join("\n"));
      if (calls === 1) return "RUN_PY:\n1 / 0\nEND_PY";
      if (calls <= 3) return "RUN_PY:\nprint(" + calls + ")\nEND_PY";
      return "Final answer.";
    },
  });
  assert.equal(out.codeRuns.length, 3);
  assert.equal(out.text, "Final answer.");
  assert.match(seen[1], /ZeroDivisionError/);
  assert.match(seen[2], /stdout:\r?\n2/);
  assert.match(seen[3], /Do not write RUN_PY again/);

  let endless = 0;
  const again = await runWithCalculator({
    messages: [],
    context: { bot: "sandbox test", where: "test" },
    call: async () => { endless++; return "RUN_PY: print(1)"; },
  });
  assert.equal(again.codeRuns.length, 3);
  assert.equal(endless, 4);
});


test("Windows itself blocks files, network and child processes without the Python guard", windows, async () => {
  let hits = 0;
  const listener = net.createServer((socket) => { hits++; socket.destroy(); });
  await new Promise((r) => listener.listen(0, "127.0.0.1", r));
  try {
    const config = {
      outside: outsideFile,
      desktop: (fs.existsSync(path.join(os.homedir(), "OneDrive", "Desktop")) ? path.join(os.homedir(), "OneDrive", "Desktop") : path.join(os.homedir(), "Desktop")),
      profileTarget,
      port: listener.address().port,
    };
    const r = await run(JSON.stringify(config), { osCheck: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    const checks = JSON.parse(r.stdout);
    console.log("Windows-level checks:", JSON.stringify(checks));
    assert.equal(checks.local.blocked, false, JSON.stringify(checks));
    for (const name of ["readOutside", "listDesktop", "writeProfile", "networkLocal", "childProcess", "environment"]) {
      assert.equal(checks[name].blocked, true, name + ": " + JSON.stringify(checks[name]));
    }
    assert.equal(hits, 0);
    assert.equal(fs.existsSync(profileTarget), false);
  } finally {
    await new Promise((r) => listener.close(r));
  }
});

test("calculator still works and code blocks are parsed", async () => {
  let n = 0;
  const out = await runWithCalculator({
    messages: [],
    call: async () => (++n === 1 ? "CALC: 2 + 3" : "Five"),
  });
  assert.equal(out.text, "Five");
  assert.equal(out.calcs[0].result, "5");
  const fence = String.fromCharCode(96).repeat(3);
  assert.equal(findCodeRequest("RUN_PY:\n" + fence + "python\nprint(4)\n" + fence + "\nEND_PY").code, "print(4)");
  assert.equal(findCodeRequest("Just an answer with a " + fence + "python example."), null);
});
