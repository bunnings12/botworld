import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { tempDir, freePort, until, startServer } from "./test-helpers.mjs";
import { chunkPages, epubPages } from "../server/library.js";
import "../public/roles.js";

// A tiny but valid one-page PDF with a line of text.
function tinyPdf(text) {
  const stream = `BT /F1 18 Tf 40 700 Td (${text}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

// Stored (uncompressed) zip, enough for an EPUB.
function storedZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const data = Buffer.from(text);
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(nameBuf.length, 28); cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}

// Fake Ollama: embeddings are keyword counts, chat echoes the system prompt's passages marker.
async function fakeOllama() {
  const port = await freePort();
  const vocab = ["filter", "sand", "water", "workshop", "saw", "tools", "login", "edge"];
  const calls = { embed: 0, chat: [] };
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const data = body ? JSON.parse(body) : {};
    const send = (obj) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(obj)); };
    if (req.url === "/api/tags") return send({ models: [{ name: "qwen2.5:14b", digest: "a" }, { name: "qwen2.5:latest", digest: "b" }, { name: "mxbai-embed-large:latest", digest: "c" }] });
    if (req.url === "/api/show") return send({ details: {}, capabilities: /embed/.test(data.model) ? ["embedding"] : ["completion"] });
    if (req.url === "/api/version") return send({ version: "fake" });
    if (req.url === "/api/ps") return send({ models: [] });
    if (req.url === "/api/embed") {
      calls.embed += 1;
      const inputs = Array.isArray(data.input) ? data.input : [data.input];
      return send({ embeddings: inputs.map((text) => [...vocab.map((w) => (text.toLowerCase().match(new RegExp(w, "g")) || []).length), 0.01]) });
    }
    if (req.url === "/api/chat") {
      calls.chat.push(data);
      const sys = data.messages.find((m) => m.role === "system")?.content || "";
      const content = `Answer based on library: ${/Library passages/.test(sys) ? "yes" : "no"}. Cited [1].`;
      if (data.stream === false) return send({ message: { role: "assistant", content }, done: true });
      res.setHeader("Content-Type", "application/x-ndjson");
      res.write(`${JSON.stringify({ message: { role: "assistant", content }, done: false })}\n`);
      return res.end(`${JSON.stringify({ message: { role: "assistant", content: "" }, done: true })}\n`);
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return { port, calls, stop: () => server.close() };
}

test("chunking keeps page numbers and splits long pages", () => {
  const chunks = chunkPages([{ page: 3, text: `${"Slow sand filters clean water. ".repeat(120)}` }, { page: 4, text: "tiny" }]);
  assert.ok(chunks.length >= 3);
  assert.ok(chunks.every((c) => c.page === 3));
});

test("EPUB text comes out in reading order", () => {
  const epub = storedZip([
    ["META-INF/container.xml", '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'],
    ["OEBPS/content.opf", '<package><manifest><item id="b" href="b.xhtml"/><item id="a" href="a.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>'],
    ["OEBPS/b.xhtml", "<html><body><p>Second chapter about the bandsaw.</p></body></html>"],
    ["OEBPS/a.xhtml", "<html><body><h1>First</h1><p>Chapter about water &amp; sand.</p></body></html>"],
  ]);
  const pages = epubPages(epub);
  assert.equal(pages.length, 2);
  assert.match(pages[0].text, /water & sand/);
  assert.match(pages[1].text, /bandsaw/);
});

test("the Librarian is always on the Research floor", () => {
  const R = globalThis.BotWorldRoles;
  const { staff } = R.assignStaff({ models: ["qwen2.5:latest", "qwen2.5:14b"] });
  R.addLibrarian(staff);
  const lib = staff[R.LIBRARIAN];
  assert.equal(lib.dept, "research");
  assert.ok(lib.desk);
  assert.ok(!Object.values(staff).some((p) => p !== lib && p.desk === lib.desk), "librarian has its own desk");
});

test("library: index, incremental re-index, search, Librarian chat, task sources", async () => {
  const fake = await fakeOllama();
  const libDir = tempDir();
  fs.mkdirSync(path.join(libDir, "Books"), { recursive: true });
  fs.mkdirSync(path.join(libDir, "Workshop"), { recursive: true });
  fs.mkdirSync(path.join(libDir, "_Index"), { recursive: true });
  fs.writeFileSync(path.join(libDir, "Books", "filters.pdf"), tinyPdf("A slow sand filter cleans water as it passes down through sand."));
  fs.writeFileSync(path.join(libDir, "Workshop", "Workshop-Profile.md"), "# Workshop\n\nTools in the workshop: a DeWalt table saw, a drill press and a Ryobi bandsaw for cutting timber.");
  fs.writeFileSync(path.join(libDir, "_Index", "notes.txt"), "This index note about sand should not be indexed at all.");
  const dataDir = tempDir();
  const env = { OLLAMA_HOST: `http://127.0.0.1:${fake.port}`, BOTWORLD_LIBRARY_DIR: libDir, BOTWORLD_TASKS_OUT: path.join(tempDir(), "out"), BOTWORLD_TASKS_IN: path.join(tempDir(), "in") };
  let server = await startServer({ dataDir, env });
  try {
    await until(async () => { const s = (await server.send("GET", "/api/library")).data; return !s.running && s.files === 2 && s.chunks > 0; }, "first index", 20000);
    let s = (await server.send("GET", "/api/library")).data;
    assert.equal(s.files, 2, "_Index folder skipped");
    assert.equal(s.indexed, 2, JSON.stringify(s.unreadable));
    assert.equal(s.model, "mxbai-embed-large:latest");
    const firstChunks = s.chunks;

    const water = (await server.send("GET", "/api/library/search?q=slow%20sand%20filter%20water")).data.hits;
    assert.match(water[0].label, /Books\/filters\.pdf, p\. 1/);
    const shop = (await server.send("GET", "/api/library/search?q=what%20tools%20are%20in%20my%20workshop%20saw")).data.hits;
    assert.match(shop[0].label, /Workshop-Profile\.md$/);

    // Librarian chat.
    const ask = await server.json("POST", "/api/library/ask", { messages: [{ role: "user", content: "How does a slow sand filter clean water?" }] });
    assert.equal(ask.status, 200);
    assert.match(ask.text, /library: yes/);
    assert.match(ask.text, /\*\*Sources\*\*/);
    assert.match(ask.text, /filters\.pdf, p\. 1/);

    // Staff includes the Librarian.
    const staff = (await server.send("GET", "/api/staff")).data.staff;
    assert.equal(staff["librarian:botworld"].dept, "research");

    // Find: task goes to the Librarian and carries sources.
    const t = await server.json("POST", "/api/tasks", { title: "Find: workshop tools", details: "Which saws are there?" });
    await until(async () => ["done", "failed", "review"].includes((await server.send("GET", "/api/tasks")).data.tasks[0].status), "task", 60000);
    const task = (await server.send("GET", "/api/tasks")).data.tasks.find((x) => x.id === t.data.task.id);
    assert.ok(["done", "review"].includes(task.status), task.status + ": " + task.error);
    assert.equal(task.bot, "librarian:botworld");
    assert.equal(task.model, "qwen2.5:14b");
    assert.ok(task.sources.length >= 1);
    assert.match(task.result, /\*\*Sources\*\*/);
    assert.match(fs.readFileSync(task.file, "utf8"), /## Library sources/);

    // Restart: nothing changed, so nothing is embedded again.
    await server.stop();
    const embedsBefore = fake.calls.embed;
    server = await startServer({ dataDir, env });
    await until(async () => { const st = (await server.send("GET", "/api/library")).data; return st.lastRun && !st.running; }, "startup index", 20000);
    s = (await server.send("GET", "/api/library")).data;
    assert.equal(s.chunks, firstChunks);
    assert.equal(fake.calls.embed, embedsBefore, "unchanged files are not embedded again");
    assert.equal(s.added, 0);

    // Add a file: only it is indexed.
    fs.writeFileSync(path.join(libDir, "Books", "extra.txt"), "Edge cases for a login form include an empty password field and a locked account.");
    await server.json("POST", "/api/library/reindex", {});
    await until(async () => { const st = (await server.send("GET", "/api/library")).data; return !st.running && st.files === 3; }, "incremental", 20000);
    s = (await server.send("GET", "/api/library")).data;
    assert.equal(s.added, 1);
    assert.ok(s.chunks > firstChunks);

    // Remove a file: its passages go.
    fs.unlinkSync(path.join(libDir, "Books", "extra.txt"));
    await server.json("POST", "/api/library/reindex", {});
    await until(async () => { const st = (await server.send("GET", "/api/library")).data; return !st.running && st.files === 2; }, "removal", 20000);
    s = (await server.send("GET", "/api/library")).data;
    assert.equal(s.removed, 1);
    assert.equal(s.chunks, firstChunks);
  } finally {
    await server.stop();
    fake.stop();
  }
});
