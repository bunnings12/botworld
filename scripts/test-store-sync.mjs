import assert from "node:assert/strict";
import { test } from "node:test";
import "../public/store-sync.js";

const { snapshot, changes, applyChanges, merge, cleanChat } = globalThis.BotWorldStore;
const say = (id, content = id) => ({ id, role: "user", content });
const chat = (id, messages = [], extra = {}) => cleanChat({
  id, title: id, titleLocked: false, createdAt: "c", updatedAt: "u", model: "m", systemPrompt: "", temperature: 0.7, numCtx: 4096, messages, ...extra,
});
const copy = (value) => structuredClone(value);
let made = 0;
const newId = () => `copy-${(made += 1)}`;
const ids = (chats) => chats.map((item) => item.id).sort();

test("a rename is sent without the messages", () => {
  const before = [chat("a", [say("1", "x".repeat(100000))]), chat("b")];
  const saved = snapshot(before, {});
  const after = copy(before);
  after[0].title = "Renamed";
  const change = changes(saved, after, { m: { name: "Bo" } });
  assert.equal(change.chats.length, 1);
  assert.ok(JSON.stringify(change).length < 1000);
  const store = applyChanges({ conversations: before, bots: { other: { name: "Al" } }, lastModel: "m" }, change, newId);
  assert.equal(store.conversations[0].title, "Renamed");
  assert.equal(store.conversations[0].messages.length, 1);
  assert.deepEqual(store.bots, { other: { name: "Al" }, m: { name: "Bo" } });
});

test("a streaming flag is never saved or counted as a change", () => {
  const plain = chat("a", [say("1")]);
  const live = copy(plain);
  live.messages[0].streaming = true;
  assert.equal(changes(snapshot([plain], {}), [live], {}).chats.length, 0);
});

test("closing changes: new, deleted, and edited in another window", () => {
  const start = [chat("a", [say("1")]), chat("gone"), chat("busy", [], { updatedAt: "old" })];
  const saved = snapshot(start, {});
  const mine = [chat("new", [say("n")]), chat("a", [say("1"), say("2")])];
  const change = { ...changes(saved, mine, {}), activeId: "new" };
  const stored = [chat("a", [say("1"), say("theirs")]), chat("gone"), chat("busy", [say("b")], { updatedAt: "newer" })];
  const store = applyChanges({ conversations: stored, bots: {} }, change, newId);
  assert.ok(!store.conversations.some((item) => item.id === "gone"), "deleted here, untouched there");
  assert.ok(store.conversations.some((item) => item.id === "busy"), "deleted here, but changed there, so kept");
  assert.ok(store.conversations.some((item) => item.id === "new"));
  assert.deepEqual(store.conversations.find((item) => item.id === "a").messages.map((item) => item.id), ["1", "2"]);
  assert.deepEqual(store.conversations.find((item) => item.title === "a (other window)").messages.map((item) => item.id), ["1", "theirs"]);
});

test("merging two windows keeps every chat", () => {
  const start = [chat("same"), chat("mine", [say("1")]), chat("theirs", [say("1")]), chat("both", [say("1")]), chat("deletedHere"), chat("deletedThere"), chat("fields")];
  const saved = snapshot(start, { m: { name: "Old" } });
  const mine = copy(start).filter((item) => item.id !== "deletedHere");
  const theirs = copy(start).filter((item) => item.id !== "deletedThere");
  const pick = (list, id) => list.find((item) => item.id === id);
  mine.push(chat("newHere"));
  theirs.push(chat("newThere"));
  pick(mine, "mine").messages.push(say("2"));
  pick(theirs, "theirs").messages.push(say("2"));
  pick(mine, "both").messages.push(say("m"));
  pick(theirs, "both").messages.push(say("t"));
  pick(mine, "fields").title = "My title";
  pick(theirs, "fields").temperature = 1.5;
  const live = pick(mine, "mine");

  const result = merge({ saved, mine, theirs, mineBots: { m: { name: "Old" } }, theirBots: { m: { name: "New" }, x: { name: "X" } }, newId });
  const get = (id) => pick(result.conversations, id);
  const extra = result.conversations.filter((item) => item.id.startsWith("copy-"));
  assert.deepEqual(ids(result.conversations.filter((item) => !extra.includes(item))), ["both", "fields", "mine", "newHere", "newThere", "same", "theirs"]);
  assert.equal(get("mine"), live, "same object, so a streaming reply keeps writing to it");
  assert.equal(get("mine").messages.length, 2);
  assert.equal(get("theirs").messages.length, 2);
  assert.equal(get("fields").title, "My title");
  assert.equal(get("fields").temperature, 1.5);
  assert.equal(extra.length, 1);
  assert.deepEqual(extra[0].messages.map((item) => item.id), ["1", "t"]);
  assert.deepEqual(get("both").messages.map((item) => item.id), ["1", "m"]);
  assert.deepEqual(result.bots, { m: { name: "New" }, x: { name: "X" } });
});

test("an emptied or replaced file never deletes what a window still holds", () => {
  const mine = [chat("a", [say("1")]), chat("b")];
  const result = merge({ saved: snapshot([], {}), mine, theirs: [], mineBots: { m: { name: "Bo" } }, theirBots: {}, newId });
  assert.deepEqual(ids(result.conversations), ["a", "b"]);
  assert.deepEqual(result.bots, { m: { name: "Bo" } });
});

test("a reply in progress is kept even if the other window changed the chat", () => {
  const start = [chat("a", [say("1")])];
  const saved = snapshot(start, {});
  const mine = copy(start);
  const { messages } = mine[0];
  const theirs = copy(start);
  theirs[0].messages.push(say("t"));
  const result = merge({ saved, mine, theirs, mineBots: {}, theirBots: {}, busyId: "a", newId });
  assert.equal(result.conversations[0].messages, messages);
  assert.equal(result.conversations.length, 2);
});
