import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import {
  configureReferenceTools, lookupDictionary, lookupNotes, findLookupRequests, MAX_LOOKUPS,
} from "../server/reference-tools.js";
import { runWithCalculator } from "../server/calculator.js";

const libraryDir = process.env.BOTWORLD_LIBRARY_DIR || path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "data", "library");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "limelabs-reference-"));
configureReferenceTools({ libraryDir, dataDir: temp });
const installed = fs.existsSync(path.join(libraryDir, "Dictionaries", "index", "meta.json")) &&
  fs.existsSync(path.join(libraryDir, "Reference Notes"));
const needsLibrary = { skip: installed ? false : "Offline dictionary and reference notes are not installed" };

const originalFetch = globalThis.fetch;
let networkCalls = 0;
globalThis.fetch = async () => { networkCalls++; throw new Error("Network access is not allowed in offline lookup tests"); };
test.after(() => {
  globalThis.fetch = originalFetch;
  fs.rmSync(temp, { recursive: true, force: true });
});

test("dictionary returns meanings, parts of speech, synonyms and examples", needsLibrary, () => {
  const r = lookupDictionary("happy");
  assert.equal(r.ok, true, r.text);
  assert.match(r.text, /\(adjective\)/);
  assert.match(r.text, /Synonyms:/);
  assert.match(r.text, /Examples:/);
  assert.match(lookupDictionary('"LIGHT"').text, /\(noun\)/);
  assert.match(lookupDictionary("run (verb)").text, /\(verb\)/);
});

test("dictionary handles plurals and other inflections", needsLibrary, () => {
  for (const [query, expected] of [
    ["children", "child"], ["geese", "goose"], ["batteries", "battery"],
    ["boxes", "box"], ["running", "run"], ["stopped", "stop"],
    ["went", "go"], ["happier", "happy"], ["making", "make"], ["knives", "knife"],
  ]) {
    const r = lookupDictionary(query);
    assert.equal(r.ok, true, query + ": " + r.text);
    assert.ok(r.matches.map((m) => m.toLowerCase()).includes(expected), query + ": " + JSON.stringify(r.matches));
  }
});

test("dictionary suggests spellings for misspelt words", needsLibrary, () => {
  for (const [query, expected] of [["recieve", "receive"], ["resilent", "resilient"], ["dictionery", "dictionary"]]) {
    const r = lookupDictionary(query);
    assert.equal(r.ok, false);
    assert.ok(r.suggestions.includes(expected), query + ": " + r.text);
  }
  assert.equal(lookupDictionary("").ok, false);
  assert.doesNotThrow(() => lookupDictionary("__proto__"));
  assert.doesNotThrow(() => lookupDictionary("constructor"));
});

test("reference notes cover all requested topics and cite sources", needsLibrary, () => {
  for (const [query, expected] of [
    ["SI base units", /candela/],
    ["SI prefixes", /quetta/],
    ["gallons", /3\.785412/],
    ["temperature conversions", /273\.15/],
    ["Boltzmann constant", /1\.380649e-23/],
    ["Ohm's law", /V = I/],
    ["battery capacity", /Ah/],
    ["solar panel sizing", /peak sun hours/i],
    ["how much water people need", /15 litres/],
    ["kinetic energy", /kinetic energy/i],
    ["quadratic equation", /sqrt/],
  ]) {
    const r = lookupNotes(query);
    assert.equal(r.ok, true, query + ": " + r.text);
    assert.match(r.text, expected, query + ":\n" + r.text);
    assert.match(r.text, /Sources?:/, query);
  }
});

test("periodic table lookup finds elements by name, symbol and number", needsLibrary, () => {
  for (const q of ["iron", "iron element", "Fe", "atomic number 26"]) {
    const r = lookupNotes(q);
    assert.match(r.text, /\| 26 \| Fe \| Iron \|/, q + ": " + r.text);
  }
  assert.match(lookupNotes("technetium").text, /Technetium/);
  const table = fs.readFileSync(path.join(libraryDir, "Reference Notes", "04 Periodic table.md"), "utf8");
  assert.equal(table.split(/\r?\n/).filter((l) => /^\| \d+ \|/.test(l)).length, 118);
});

test("parser recognises tool lines and ignores ordinary prose", () => {
  const tick = String.fromCharCode(96);
  const found = findLookupRequests(["DICT: happy", "**DEFINE:** light", "- REF: battery", tick + "NOTES: solar" + tick].join("\n"));
  assert.deepEqual(found.map((r) => [r.tool, r.query]), [
    ["DICT", "happy"], ["DEFINE", "light"], ["REF", "battery"], ["REF", "solar"],
  ].map(([t, q]) => [t === "DEFINE" ? "DICT" : t, q]));
  assert.deepEqual(findLookupRequests("You can use DICT: happy to find a meaning.\nNotes: nothing to do here."), []);
});

test("bot loop handles dictionary, notes, calculator and Python together", needsLibrary, async () => {
  const answers = ["DICT: happy\nREF: battery capacity", "CALC: 12 * 100", "RUN_PY: print(1200)\nEND_PY", "The final answer."];
  const seen = [];
  let n = 0;
  const out = await runWithCalculator({
    messages: [{ role: "system", content: "You are a test bot." }, { role: "user", content: "Test" }],
    runCode: async () => ({ ok: true, status: "ok", exitCode: 0, stdout: "1200", stderr: "" }),
    call: async (messages) => {
      seen.push(messages.map((m) => m.content).join("\n"));
      return answers[n++];
    },
  });
  assert.equal(out.text, "The final answer.");
  assert.equal(out.lookups.length, 2);
  assert.equal(out.calcs[0].result, "1200");
  assert.equal(out.codeRuns.length, 1);
  assert.match(seen[0], /DICT: <word>/);
  assert.match(seen[0], /CALC: <expression>/);
  assert.match(seen[0], /RUN_PY:/);
  assert.match(seen[1], /Dictionary \(happy\)/);
  assert.match(seen[1], /Reference notes \(battery capacity\)/);
});

test("bot loop limits repeated lookups", needsLibrary, async () => {
  let calls = 0;
  const out = await runWithCalculator({
    messages: [],
    call: async () => {
      calls++;
      return calls < 10 ? "DICT: word" + calls : "Done.";
    },
  });
  assert.equal(out.lookups.length, MAX_LOOKUPS);
  assert.ok(calls <= 12);
});

test("missing library files return a helpful message", () => {
  configureReferenceTools({ libraryDir: path.join(temp, "missing") });
  try {
    assert.equal(lookupDictionary("happy").ok, false);
    assert.match(lookupNotes("solar").text, /could not be read/);
  } finally {
    configureReferenceTools({ libraryDir });
  }
});

test("lookups did not use the network", () => {
  assert.equal(networkCalls, 0);
});
