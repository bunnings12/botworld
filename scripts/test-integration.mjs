import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { freePort, tempDir } from "./test-helpers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
// Own ports and a throwaway data folder, so tests can run while BotWorld is open and never touch real chats.
const appPort = await freePort();
const mockPort = await freePort();
const dataDir = tempDir();
const APP = `http://127.0.0.1:${appPort}`;
const MOCK = `http://127.0.0.1:${mockPort}`;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(url, attempts = 40) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status === 503) return res;
    } catch {
      // retry
    }
    await wait(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function start(command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    cwd: root,
    env: { ...process.env, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => process.stdout.write(chunk));
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  return child;
}

async function readNdjson(res) {
  const text = await res.text();
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const mock = start("node", ["scripts/mock-ollama.mjs"], { MOCK_OLLAMA_PORT: String(mockPort) });
const app = start("node", ["server.js"], { PORT: String(appPort), OLLAMA_HOST: MOCK, BOTWORLD_DATA_DIR: dataDir });

let failed = false;
try {
  await waitFor(`${MOCK}/api/version`);
  await waitFor(`${APP}/`);
  let health = null;
  for (let i = 0; i < 30; i += 1) {
    health = await fetch(`${APP}/api/health`).then((res) => res.json());
    if (health.ok) break;
    await wait(150);
  }
  if (!health?.ok) throw new Error(`health not ok: ${JSON.stringify(health)}`);

  const tags = await fetch(`${APP}/api/ollama/tags`).then((res) => res.json());
  if (!tags.models?.length) throw new Error("expected mock models");

  const chatRes = await fetch(`${APP}/api/ollama/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "llama3.2:latest",
      stream: true,
      messages: [{ role: "user", content: "Say hello" }],
    }),
  });
  if (!chatRes.ok) throw new Error(`chat failed: ${chatRes.status}`);
  const events = await readNdjson(chatRes);
  const text = events.map((event) => event.message?.content || "").join("");
  if (!text.includes("Hello, Ollama") && !text.includes("local reply")) {
    throw new Error(`unexpected chat text: ${text}`);
  }
  if (!events.at(-1)?.done) throw new Error("chat stream did not finish");

  const pullRes = await fetch(`${APP}/api/ollama/pull`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "tiny-test", stream: true }),
  });
  const pullEvents = await readNdjson(pullRes);
  if (pullEvents.at(-1)?.status !== "success") throw new Error("pull did not succeed");

  const afterPull = await fetch(`${APP}/api/ollama/tags`).then((res) => res.json());
  if (!afterPull.models.some((model) => model.name.startsWith("tiny-test"))) {
    throw new Error("pulled model missing from tags");
  }

  const del = await fetch(`${APP}/api/ollama/delete`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "tiny-test:latest" }),
  });
  if (!del.ok) throw new Error(`delete failed: ${del.status}`);

  const storePut = await fetch(`${APP}/api/store`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      rev: 0,
      activeId: "chat-1",
      lastModel: "llama3.2:latest",
      conversations: [{ id: "chat-1", title: "Saved", messages: [] }],
    }),
  });
  if (!storePut.ok) throw new Error("store put failed");
  const store = await fetch(`${APP}/api/store`).then((res) => res.json());
  if (store.conversations[0]?.title !== "Saved") throw new Error("store did not persist");

  const legacyPath = path.join(dataDir, "store.json");
  fs.writeFileSync(legacyPath, JSON.stringify({
    version: 1,
    activeId: "old-chat",
    lastModel: "llama3.2:latest",
    conversations: [{
      id: "old-chat",
      title: "Older chat",
      model: "llama3.2:latest",
      messages: [{ id: "m1", role: "user", content: "Keep me" }],
    }],
  }, null, 2));
  const migrated = await fetch(`${APP}/api/store`).then((res) => res.json());
  if (migrated.version !== 2) throw new Error("store was not migrated");
  if (migrated.conversations[0]?.messages?.[0]?.content !== "Keep me") {
    throw new Error("legacy conversation was lost");
  }

  const page = await fetch(`${APP}/`).then((res) => res.text());
  if (!page.includes("BotWorld V1.2")) throw new Error("UI did not load");
  if (!page.includes("office-canvas") || !page.includes("office.js")) throw new Error("office lobby missing");
  const atlas = await fetch(`${APP}/office/atlas.png`);
  if (!atlas.ok) throw new Error("office atlas missing");
  const atlasMeta = await fetch(`${APP}/office/atlas.json`).then((res) => res.json());
  if (!atlasMeta.frames?.desk_front || !atlasMeta.frames?.visor_0_idle) throw new Error("office atlas incomplete");
  for (const name of ["body_walk_r_0", "body_sit_0", "body_ride_0", "antenna_idle_0", "elevator_door", "elevator_car", "monitor_code"]) {
    if (!atlasMeta.frames?.[name]) throw new Error(`office atlas missing ${name}`);
  }
  const officeJs = await fetch(`${APP}/office.js`).then((res) => res.text());
  if (!officeJs.includes("drawElevator") || !officeJs.includes("drawLights")) throw new Error("office renderer missing");

  const appInfo = await fetch(`${APP}/api/app`).then((res) => res.json());
  if (appInfo.name !== "BotWorld V1.2") throw new Error("app info missing");
  const beat = await fetch(`${APP}/api/heartbeat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  if (!beat.ok) throw new Error("heartbeat failed");

  console.log("Integration checks passed.");
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  mock.kill("SIGTERM");
  app.kill("SIGTERM");
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  process.exit(failed ? 1 : 0);
}
