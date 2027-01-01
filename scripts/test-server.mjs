import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { startServer, tempDir, until, wait } from "./test-helpers.mjs";

const JSON_TYPE = { "Content-Type": "application/json" };
const chat = (id, title = id, extra = {}) => ({ id, title, model: "m", messages: [], ...extra });
const titles = (store) => store.conversations.map((item) => item.title).sort();

test("other websites cannot read, wipe or quit", async (t) => {
  const app = await startServer();
  t.after(() => app.stop());
  const own = `http://127.0.0.1:${app.port}`;
  const save = JSON.stringify({ rev: 0, conversations: [chat("keep", "Keep")] });
  assert.equal((await app.send("PUT", "/api/store", { headers: { ...JSON_TYPE, Origin: own, "Sec-Fetch-Site": "same-origin" }, body: save })).status, 200, "own page can save");

  const evil = { Origin: "https://evil.example" };
  const empty = JSON.stringify({ rev: 1, conversations: [] });
  const attacks = [
    ["PUT", "/api/store", { ...evil, "Content-Type": "text/plain" }, "{}", 403],
    ["PUT", "/api/store", { ...evil, ...JSON_TYPE }, empty, 403],
    ["PUT", "/api/store", { Origin: "null", ...JSON_TYPE }, empty, 403],
    ["PUT", "/api/store", { Origin: `http://localhost:${app.port + 1}`, ...JSON_TYPE }, empty, 403],
    ["PUT", "/api/store", { "Sec-Fetch-Site": "cross-site", ...JSON_TYPE }, empty, 403],
    ["PUT", "/api/store", { "Content-Type": "text/plain" }, empty, 415],
    ["PUT", "/api/store", {}, undefined, 415],
    ["PUT", "/api/store", JSON_TYPE, "{}", 400],
    ["PUT", "/api/store", JSON_TYPE, "{bad", 400],
    ["POST", "/api/quit", { ...evil, "Content-Type": "application/x-www-form-urlencoded" }, "a=1", 403],
    ["POST", "/api/quit", { "Content-Type": "text/plain" }, "", 415],
    ["DELETE", "/api/ollama/delete", { ...evil, ...JSON_TYPE }, '{"model":"m"}', 403],
    ["GET", "/api/store", { Host: `evil.example:${app.port}` }, undefined, 403],
    ["GET", "/api/store", { Host: "127.0.0.1" }, undefined, 403],
    ["PUT", "/api/store", { Host: `evil.example:${app.port}`, Origin: `http://evil.example:${app.port}`, ...JSON_TYPE }, empty, 403],
    ["GET", "/api/store", { "Sec-Fetch-Site": "same-site" }, undefined, 403],
  ];
  for (const [method, url, headers, body, expected] of attacks) {
    const res = await app.send(method, url, { headers, body }).catch((error) => { throw new Error(`${method} ${url} ${JSON.stringify(headers)}: ${error.message}`); });
    assert.equal(res.status, expected, `${method} ${url} ${JSON.stringify(headers)}`);
  }
  await wait(300);
  assert.equal(app.exited, false, "server is still running");
  assert.deepEqual(titles(JSON.parse(fs.readFileSync(app.storePath, "utf8"))), ["Keep"]);

  const viaLocalhost = await app.send("GET", "/api/store", { headers: { Host: `localhost:${app.port}`, Origin: `http://localhost:${app.port}` } });
  assert.deepEqual(titles(viaLocalhost.data), ["Keep"]);

  await app.send("POST", "/api/quit", { headers: { ...JSON_TYPE, Origin: own }, body: "{}" });
  await until(() => app.exited, "own Quit button");
});

const backups = (app, label) => fs.readdirSync(app.dataDir).filter((name) => name.startsWith(`store.json.${label}-`));

test("the server records its real port", async (t) => {
  const app = await startServer();
  t.after(() => app.stop());
  assert.equal(fs.readFileSync(path.join(app.dataDir, "port.txt"), "utf8").trim(), String(app.port));
  const { data } = await app.send("GET", "/api/app");
  assert.equal(data.name, "LimeLab");
  assert.equal(data.port, app.port);
});

test("a damaged store.json is kept and reported", async (t) => {
  for (const damaged of ["{broken", "", "null", '"text"', '{"version":2,"conversations":{}}']) {
    const dataDir = tempDir();
    fs.writeFileSync(path.join(dataDir, "store.json"), damaged);
    const app = await startServer({ dataDir });
    t.after(() => app.stop());
    for (let i = 0; i < 2; i += 1) {
      const { data } = await app.send("GET", "/api/store");
      assert.equal(data.recovered, false, damaged);
      assert.equal(fs.readFileSync(data.backup, "utf8"), damaged);
      assert.equal(fs.readFileSync(app.storePath, "utf8"), damaged, "reading leaves the original alone");
    }
    const saved = await app.json("PUT", "/api/store", { rev: 0, conversations: [chat("new")] });
    assert.equal(saved.status, 200);
    const [kept, ...extra] = backups(app, "corrupt");
    assert.equal(extra.length, 0, "one copy only");
    assert.equal(fs.readFileSync(path.join(dataDir, kept), "utf8"), damaged);
    const { data } = await app.send("GET", "/api/store");
    assert.equal(data.recovered, undefined);
    assert.deepEqual(titles(data), ["new"]);
  }
});

test("damage while running is backed up by the next save", async (t) => {
  const app = await startServer();
  t.after(() => app.stop());
  await app.send("GET", "/api/store");
  fs.writeFileSync(app.storePath, "{cut off");
  await app.json("PUT", "/api/store", { rev: 0, conversations: [chat("later")] });
  assert.equal(fs.readFileSync(path.join(app.dataDir, backups(app, "corrupt")[0]), "utf8"), "{cut off");
});

test("a file that can't be read is an error, not an empty office", async (t) => {
  const app = await startServer();
  t.after(() => app.stop());
  fs.rmSync(app.storePath, { force: true });
  fs.mkdirSync(app.storePath);
  assert.equal((await app.send("GET", "/api/store")).status, 500);
  assert.equal((await app.json("PUT", "/api/store", { rev: 0, conversations: [] })).status, 500);
});

test("older chat files migrate with a backup", async (t) => {
  const old = { id: "o", title: "Old", messages: [{ role: "user", content: "Keep me" }] };
  const shapes = [[old], { version: 1, conversations: [old] }, { conversations: [old] }];
  for (const shape of shapes) {
    const dataDir = tempDir();
    const raw = `${shape === shapes[2] ? "\uFEFF" : ""}${JSON.stringify(shape)}`;
    fs.writeFileSync(path.join(dataDir, "store.json"), raw);
    const app = await startServer({ dataDir });
    t.after(() => app.stop());
    const { data } = await app.send("GET", "/api/store");
    assert.equal(data.migrated, true);
    assert.equal(data.conversations[0].messages[0].content, "Keep me");
    assert.equal(fs.readFileSync(data.backup, "utf8"), raw);
    const again = await app.send("GET", "/api/store");
    assert.equal(again.data.migrated, undefined);
    assert.equal(again.data.conversations[0].messages[0].content, "Keep me");
  }
});

test("the server outlives a quiet window but not a closed one", async (t) => {
  const env = { BOTWORLD_CLIENT_TIMEOUT_MS: "4000", BOTWORLD_CLOSE_GRACE_MS: "1500" };
  const beat = (app, client) => app.json("POST", "/api/heartbeat", { client });
  const close = (app, client) => app.json("POST", "/api/quit", { client, reason: "window-closed" });
  const start = async (args = ["--watch-client"]) => {
    const app = await startServer({ args, env });
    t.after(() => app.stop());
    return app;
  };
  const [closing, reloading, two, silent, unwatched] = await Promise.all([start(), start(), start(), start(), start([])]);
  await Promise.all([
    (async () => {
      await beat(closing, "a");
      assert.equal((await closing.send("GET", "/api/app")).data.windows, 1);
      await close(closing, "a");
      await until(() => closing.exited, "exit after the last window closed", 4000);
    })(),
    (async () => {
      await beat(reloading, "a");
      await close(reloading, "a");
      await reloading.send("GET", "/");
      await beat(reloading, "b");
      await wait(3000);
      assert.equal(reloading.exited, false, "a reload keeps it running");
    })(),
    (async () => {
      await beat(two, "a");
      await beat(two, "b");
      await close(two, "a");
      await wait(3000);
      assert.equal(two.exited, false, "the other window keeps it running");
      await close(two, "b");
      await until(() => two.exited, "exit after both closed", 4000);
    })(),
    (async () => {
      await beat(silent, "a");
      await wait(2500);
      assert.equal(silent.exited, false, "a quiet window is still a window");
      await until(() => silent.exited, "exit after a long silence", 5000);
    })(),
    (async () => {
      await beat(unwatched, "a");
      await close(unwatched, "a");
      await wait(3000);
      assert.equal(unwatched.exited, false, "npm start ignores closed windows");
    })(),
  ]);
});

test("a closing window can save just its changes", async (t) => {
  const app = await startServer();
  t.after(() => app.stop());
  await app.json("PUT", "/api/store", { rev: 0, conversations: [chat("a", "A", { messages: [{ id: "1", role: "user", content: "hi" }] }), chat("b", "B")] });
  const res = await app.json("POST", "/api/store/changes", { chats: [{ id: "a", title: "Renamed" }], removed: [], bots: { m: { name: "Bo" } }, activeId: "a" });
  assert.equal(res.status, 200);
  const { data } = await app.send("GET", "/api/store");
  assert.deepEqual(titles(data), ["B", "Renamed"]);
  assert.equal(data.conversations.find((item) => item.id === "a").messages[0].content, "hi");
  assert.equal(data.bots.m.name, "Bo");
  assert.equal((await app.json("POST", "/api/store/changes", {})).status, 400);
});

test("an out-of-date window can't overwrite newer chats", async (t) => {
  const app = await startServer();
  t.after(() => app.stop());
  const put = (rev, conversations) => app.json("PUT", "/api/store", { rev, conversations });
  const first = await put(0, [chat("a")]);
  assert.equal(first.data.rev, 1);
  for (const rev of [0, undefined, 5]) {
    const stale = await put(rev, [chat("b")]);
    assert.equal(stale.status, 409, `rev ${rev}`);
    assert.equal(stale.data.store.rev, 1);
    assert.deepEqual(titles(stale.data.store), ["a"]);
  }
  assert.equal((await put(1, [chat("a"), chat("b")])).data.rev, 2);
  assert.equal((await app.json("POST", "/api/store/changes", { chats: [], removed: [] })).data.rev, 3);
  assert.equal((await put(2, [])).status, 409);
  // A file restored by hand while the server runs is noticed too.
  fs.writeFileSync(app.storePath, JSON.stringify({ version: 2, bots: {}, conversations: [chat("restored")] }));
  const after = await put(3, []);
  assert.equal(after.status, 409);
  assert.deepEqual(titles(after.data.store), ["restored"]);
  fs.writeFileSync(app.storePath, "{broken");
  const broken = await put(3, [chat("a")]);
  assert.equal(broken.status, 409);
  assert.equal(broken.data.recovered, false);
  assert.ok(fs.existsSync(broken.data.backup));
});

test("small clean-ups: ids, model names, JSON errors, page policy, old temp files", async (t) => {
  const dataDir = tempDir();
  const noIds = [{ title: "one" }, { title: "two" }, chat("dup", "three"), chat("dup", "four")];
  fs.writeFileSync(path.join(dataDir, "store.json"), JSON.stringify({ version: 2, bots: {}, conversations: noIds }));
  const stale = path.join(dataDir, "store.json.123.tmp");
  const fresh = path.join(dataDir, "store.json.456.tmp");
  for (const file of [stale, fresh]) fs.writeFileSync(file, "half");
  fs.utimesSync(stale, 1, 1);
  const app = await startServer({ dataDir });
  t.after(() => app.stop());
  assert.equal(fs.existsSync(stale), false);
  assert.equal(fs.existsSync(fresh), true, "may belong to a save in progress");

  const [first, second] = [await app.send("GET", "/api/store"), await app.send("GET", "/api/store")];
  const found = first.data.conversations.map((item) => item.id);
  assert.equal(new Set(found).size, 4);
  assert.deepEqual(second.data.conversations.map((item) => item.id), found, "ids stay the same");
  assert.equal(second.data.backup, undefined);

  for (const model of ["../x y", "a?b", "", " llama", 5, null, undefined]) {
    assert.equal((await app.json("POST", "/api/ollama/pull", { model })).status, 400, `pull ${model}`);
    assert.equal((await app.json("DELETE", "/api/ollama/delete", { model })).status, 400, `delete ${model}`);
  }
  for (const model of ["llama3.2", "qwen2.5-coder:7b", "hf.co/bartowski/Some_Model-GGUF:Q4_K_M"]) {
    assert.equal((await app.json("POST", "/api/ollama/pull", { model })).data.code, "OLLAMA_DOWN", `${model} is passed on`);
  }
  const bad = await app.send("PUT", "/api/store", { headers: JSON_TYPE, body: "{bad" });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /JSON/);
  const page = await app.send("GET", "/");
  assert.match(page.headers["content-security-policy"], /default-src 'self'/);
});

test("replacement art is listed by name, and nothing outside its folder is served", async (t) => {
  const app = await startServer();
  t.after(() => app.stop());
  const { status, data } = await app.send("GET", "/api/art");
  assert.equal(status, 200);
  assert.ok(Array.isArray(data.files) && data.files.every((name) => /^[a-z0-9_]+$/i.test(name)));
  for (const url of ["/art/..%2f..%2fserver.js", "/art/%2e%2e/%2e%2e/package.json", "/art/missing.png"]) {
    const res = await app.send("GET", url);
    assert.ok(res.status >= 400, `${url}: ${res.status}`);
  }
});

