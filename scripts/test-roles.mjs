import assert from "node:assert/strict";
import { test } from "node:test";
import "../public/roles.js";

const { assignStaff, detectKind, friendlyName, sizeClass, sizeLabel, sizeOf, DESK_IDS, floorOf } = globalThis.BotWorldRoles;

const model = (name, parameter_size = "") => ({ name, details: { parameter_size } });
const QWEN7 = model("qwen2.5:latest", "7.6B");
const QWEN14 = model("qwen2.5:14b", "14.8B");
const TEAM = [QWEN14, model("llama3.2:latest", "3.2B"), model("mistral:latest", "7.2B"), model("gemma2:9b", "9.2B"), model("llava:latest", "7B")];

// Keeps the saved records between launches, as the app does.
function office(bots = {}) {
  const store = structuredClone(bots);
  return {
    store,
    open(models, infos = {}) {
      const { staff, changes } = assignStaff({ models, infos, bots: store });
      Object.assign(store, changes);
      return staff;
    },
  };
}
const desks = (staff) => Object.fromEntries(Object.values(staff).map((person) => [person.model, person.desk]));

test("Ollama's capabilities decide what a model is, then its name", () => {
  const kind = (name, capabilities) => detectKind(name, { capabilities });
  assert.equal(kind("mystery:7b", ["completion", "vision"]), "vision");
  assert.equal(kind("mystery:7b", ["embedding"]), "embedding");
  assert.equal(kind("mystery:7b", ["completion", "thinking"]), "thinking");
  assert.equal(kind("qwen2.5:14b", ["completion", "tools"]), "general");
  for (const [name, expected] of [["llava", "vision"], ["qwen2.5vl:7b", "vision"], ["qwen2.5-coder:7b", "coder"], ["codestral:22b", "coder"], ["deepseek-r1:8b", "thinking"],
    ["nomic-embed-text", "embedding"], ["llama3.2:3b", "small"], ["mistral", "general"]]) assert.equal(detectKind(name), expected, name);
});

test("with just the two Qwens, the 14B leads Engineering and the 7B is in Research", () => {
  for (const models of [[QWEN7, QWEN14], [QWEN14, QWEN7]]) {
    const staff = office().open(models);
    const lead = staff["qwen2.5:14b"];
    assert.deepEqual([lead.dept, lead.role, lead.lead, lead.look.accessory], ["engineering", "Lead Engineer", true, "hardhat"]);
    const other = staff["qwen2.5:latest"];
    assert.deepEqual([other.dept, other.role, other.lead, other.look.accessory], ["research", "Researcher", false, "glasses"]);
    assert.deepEqual([lead.name, other.name], ["Qwen 2.5 14B", "Qwen 2.5 7B"]);
  }
});

test("a mixed team fills every department, and no two bots look alike", () => {
  const staff = office().open(TEAM);
  const dept = (name) => staff[name].dept;
  assert.equal(dept("qwen2.5:14b"), "engineering");
  assert.equal(dept("llama3.2:latest"), "lobby");
  assert.equal(dept("llava:latest"), "research");
  assert.equal(new Set(["mistral:latest", "gemma2:9b"].map(dept)).size, 2);
  assert.ok(["mistral:latest", "gemma2:9b"].some((name) => dept(name) === "testing"));
  const people = Object.values(staff);
  assert.equal(new Set(people.map((person) => person.look.shell)).size, 5);
  assert.equal(new Set(people.map((person) => person.look.top)).size, 5);
  assert.equal(staff["llava:latest"].look.face, "lens_cyan");
  for (const person of people) assert.equal(floorOf(person.desk), person.dept);
});

test("hiring or letting go never moves anyone else", () => {
  const extras = [model("qwen2.5-coder:7b"), model("deepseek-r1:8b"), model("aaa-first:7b"), model("llama3.1:70b"), model("phi3:latest", "3.8B"), model("nomic-embed-text:latest", "137M")];
  const place = office();
  let seen = desks(place.open([QWEN7, QWEN14]));
  const models = [QWEN7, QWEN14];
  for (const extra of extras) {
    models.unshift(extra); // Ollama lists the newest first
    const now = desks(place.open(models));
    for (const [name, desk] of Object.entries(seen)) assert.equal(now[name], desk, `${name} kept its desk when ${extra.name} was hired`);
    seen = now;
  }
  assert.equal(new Set(Object.values(seen)).size, models.length, "one bot to a desk");
  while (models.length > 1) {
    models.splice(1, 1);
    const now = desks(place.open(models));
    for (const [name, desk] of Object.entries(now)) assert.equal(desk, seen[name], `${name} kept its desk`);
  }
  // The lead comes back to the same chair.
  assert.equal(desks(place.open([QWEN7, QWEN14]))["qwen2.5:14b"], seen["qwen2.5:14b"]);
  // Nothing left to save once everyone is seated.
  assert.deepEqual(assignStaff({ models: [QWEN7, QWEN14], bots: place.store }).changes, {});
});

test("someone hired back doesn't push out whoever took the desk", () => {
  const place = office();
  const first = desks(place.open([QWEN7, QWEN14]))["qwen2.5:latest"];
  place.open([QWEN14]);
  const taken = desks(place.open([QWEN14, model("deepseek-r1:8b")]))["deepseek-r1:8b"];
  assert.equal(taken, first);
  assert.equal("desk" in place.store["qwen2.5:latest"], false, "a desk is only on one record");
  const both = desks(place.open([QWEN14, model("deepseek-r1:8b"), QWEN7]));
  assert.equal(both["deepseek-r1:8b"], first);
  assert.equal(floorOf(both["qwen2.5:latest"]), "research");
});

test("a department picked by hand sticks, and Automatic puts it back", () => {
  const place = office();
  const before = place.open([QWEN7, QWEN14]);
  place.store["qwen2.5:latest"].dept = "testing";
  let staff = place.open([QWEN7, QWEN14]);
  assert.deepEqual([staff["qwen2.5:latest"].dept, staff["qwen2.5:latest"].role, floorOf(staff["qwen2.5:latest"].desk)], ["testing", "Tester", "testing"]);
  assert.equal(staff["qwen2.5:14b"].desk, before["qwen2.5:14b"].desk);
  staff = place.open([model("qwen2.5-coder:7b"), QWEN7, QWEN14]);
  assert.equal(staff["qwen2.5:latest"].dept, "testing");
  delete place.store["qwen2.5:latest"].dept;
  assert.equal(place.open([QWEN7, QWEN14])["qwen2.5:latest"].dept, "research");
});

test("names and roles saved by the older version carry over", () => {
  // The old editor stored its own defaults, which shouldn't count as a choice.
  const place = office({
    "qwen2.5:14b": { name: "Qwen 2.5 · 14B", role: "Researcher" },
    "qwen2.5:latest": { name: "Professor", role: "Head Tester" },
  });
  const staff = place.open([QWEN7, QWEN14]);
  assert.deepEqual([staff["qwen2.5:14b"].name, staff["qwen2.5:14b"].role], ["Qwen 2.5 14B", "Lead Engineer"]);
  const prof = staff["qwen2.5:latest"];
  assert.deepEqual([prof.name, prof.role, prof.dept, prof.look.accessory], ["Professor", "Head Tester", "testing", "clipboard"]);
  assert.equal(place.store["qwen2.5:latest"].name, "Professor");
});

test("a full floor spills over to the nearest one, and stays put", () => {
  const place = office();
  const coders = Array.from({ length: 8 }, (_, i) => model(`coder-${i}:7b`));
  const first = desks(place.open(coders));
  assert.equal(Object.values(first).filter((desk) => floorOf(desk) === "engineering").length, 6);
  assert.equal(new Set(Object.values(first)).size, 8);
  assert.deepEqual(desks(place.open([...coders].reverse())), first);
  const crowd = Array.from({ length: 25 }, (_, i) => model(`many-${i}:7b`));
  const seated = Object.values(desks(office().open(crowd))).filter(Boolean);
  assert.equal(new Set(seated).size, DESK_IDS.length, "every desk used once, the rest have none");
});

test("friendly names and sizes", () => {
  const cases = [
    [QWEN7, "Qwen 2.5 7B"], [QWEN14, "Qwen 2.5 14B"], [model("deepseek-r1:8b"), "DeepSeek R1 8B"], [model("llava:latest", "7B"), "LLaVA 7B"],
    [model("qwen2.5-coder:1.5b"), "Qwen 2.5 Coder 1.5B"], [model("hf.co/someone/Llama-3.2-3B-Instruct-GGUF:Q4_K_M"), "Llama 3.2 Instruct 3B"],
    [model("nomic-embed-text:latest", "137M"), "Nomic Embed Text 137M"], [model("phi4"), "Phi 4"],
  ];
  for (const [item, expected] of cases) assert.equal(friendlyName(item.name, item.details), expected);
  assert.deepEqual([2, 7.6, 14.8, 32].map(sizeClass), ["s", "m", "l", "xl"]);
  assert.deepEqual([0.137, 3.2, 14].map(sizeLabel), [".1B", "3B", "14B"]);
  assert.equal(sizeOf("phi4"), null);
  const twins = office().open([QWEN7, model("qwen2.5:7b", "7.6B")]);
  assert.equal(new Set(Object.values(twins).map((person) => person.name)).size, 2, "the same model twice still has two names");
});
