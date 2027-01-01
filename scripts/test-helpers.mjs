import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "botworld-test-"));
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

export async function until(check, what, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await wait(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

// Starts a real server on its own port with its own data folder, away from the user's chats.
export async function startServer({ dataDir = tempDir(), args = [], env = {} } = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, ["server.js", ...args], {
    cwd: root,
    env: { ...process.env, PORT: String(port), BOTWORLD_DATA_DIR: dataDir, OLLAMA_HOST: "http://127.0.0.1:9", BOTWORLD_TASK_COOLDOWN_MS: "0", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const server = { port, dataDir, child, output: "", exited: false, url: `http://127.0.0.1:${port}` };
  child.stdout.on("data", (chunk) => { server.output += chunk; });
  child.stderr.on("data", (chunk) => { server.output += chunk; });
  child.on("exit", () => { server.exited = true; });
  server.storePath = path.join(dataDir, "store.json");
  server.stop = async () => {
    child.kill("SIGKILL");
    await until(() => server.exited, "server exit");
  };
  server.send = (method, pathname, { headers = {}, body } = {}) => request(port, method, pathname, headers, body);
  server.json = (method, pathname, body) => server.send(method, pathname, {
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  await until(async () => {
    if (server.exited) throw new Error(`server exited early: ${server.output}`);
    try { return (await server.send("GET", "/api/app")).status === 200; } catch { return false; }
  }, "server start");
  return server;
}

// Plain http, because fetch() won't let a test set Host or Origin freely.
function request(port, method, pathname, headers, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: pathname, headers, agent: false }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => {
        let data = null;
        try { data = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, data });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}
