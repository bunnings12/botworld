import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { root } from "./test-helpers.mjs";

const read = (name) => fs.readFileSync(path.join(root, name), "utf8");

test("every write the page makes passes the server's JSON check", () => {
  const app = read("public/app.js");
  const writes = [...app.matchAll(/method: "(?:POST|PUT|DELETE)"[\s\S]{0,200}/g)].map((match) => match[0]);
  assert.ok(writes.length >= 6);
  for (const write of writes) assert.match(write, /"Content-Type": "application\/json"|body, keepalive/, write);
  assert.equal(app.match(/type: "application\/json"/g).length, 2, "both messages sent while closing are JSON");
});

test("the page loads its scripts in a working order, with none inline", () => {
  const page = read("public/index.html");
  const scripts = [...page.matchAll(/<script([^>]*)>([^<]*)</g)];
  assert.ok(scripts.every(([, attributes, body]) => attributes.includes("src=") && !body.trim()), "the page policy blocks inline scripts");
  assert.ok(page.indexOf("roles.js") < page.indexOf("sprites.js") && page.indexOf("sprites.js") < page.indexOf("office.js"));
  assert.ok(page.indexOf("office.js") < page.indexOf("store-sync.js") && page.indexOf("store-sync.js") < page.indexOf("app.js"));
});

test("the launcher and server agree on the app's name and ports", () => {
  const launcher = read("scripts/launch.ps1");
  const server = read("server.js");
  assert.ok(launcher.includes('$AppName = "BotWorld V1.2"') && server.includes('name: "LimeLab"'));
  assert.ok(launcher.includes("$FirstPort = 47380") && server.includes("|| 47380"));
});


