import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import crypto from "node:crypto";
import { root, startServer, tempDir } from "./test-helpers.mjs";
import "../public/roles.js";
import "../public/map.js";

const Roles = globalThis.BotWorldRoles;
const MapLoader = globalThis.BotWorldMap;
const readMap = (name) => JSON.parse(fs.readFileSync(path.join(root, "maps", `${name}.ldtk`), "utf8"));
const source = ["roles.js", "map.js", "sprites.js", "office.js"].map((name) => fs.readFileSync(path.join(root, "public", name), "utf8")).join("\n");
const atlas = JSON.parse(fs.readFileSync(path.join(root, "public", "office", "atlas.json"), "utf8"));

const stable = (value) => JSON.stringify(value, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));

// The office with a chosen /api/map answer.
async function openOffice({ seed = 1, map = null, draw = false } = {}) {
  let clock = 0;
  let next = null;
  let random = seed;
  const gradient = { addColorStop() {} };
  const calls = { count: 0, hash: crypto.createHash("sha1") };
  const context = new Proxy({}, {
    get: (target, key) => {
      if (key in target) return target[key];
      if (key === "getImageData") return () => ({ data: new Uint8ClampedArray(16) });
      return (...args) => { calls.count += 1; calls.hash.update(JSON.stringify([key, ...args.map((a) => (typeof a === "number" ? Math.round(a * 1000) / 1000 : typeof a === "object" ? "obj" : a))])); return gradient; };
    },
    set: (target, key, value) => { target[key] = value; return true; },
  });
  const makeCanvas = () => ({
    parentElement: { clientWidth: 1280, clientHeight: 720 },
    style: {},
    listeners: {},
    addEventListener(name, run) { this.listeners[name] = run; },
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    getContext: () => context,
    width: 0,
    height: 0,
  });
  const canvas = makeCanvas();
  const sandbox = {
    console: { ...console, warn() {}, error() {} },
    performance: { now: () => clock },
    requestAnimationFrame: (run) => { next = run; return 1; },
    cancelAnimationFrame: () => {},
    document: { hidden: false, addEventListener() {}, createElement: makeCanvas },
    fetch: async (url) => {
      if (String(url).startsWith("/api/map")) {
        if (!map) return { ok: false, status: 404, json: async () => null };
        return { ok: true, status: 200, json: async () => map };
      }
      return { ok: true, status: 200, json: async () => (String(url) === "/api/art" ? { files: [] } : atlas) };
    },
    Image: class {
      set src(_value) { queueMicrotask(() => this.onload()); }
    },
    addEventListener() {},
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext("Math", sandbox).random = () => {
    random = (random * 16807) % 2147483647;
    return random / 2147483647;
  };
  vm.runInContext(source, sandbox);
  const office = sandbox.BotWorldOffice;
  await office.mount(canvas, () => {}, {});
  const run = (seconds, each) => {
    for (let t = 0; t < seconds; t += 0.04) {
      clock += 40;
      next(clock);
      each?.(office.snapshot());
    }
  };
  const sync = (list, staff = {}, generating = null) => office.sync({ models: list.map((name) => ({ name })), staff, generating });
  return { office, run, sync, calls, sandbox };
}

test("office-default.ldtk reproduces the built-in office exactly", () => {
  const fromMap = MapLoader.read(readMap("office-default"));
  const builtin = MapLoader.builtin();
  assert.deepEqual(fromMap.warnings, []);
  for (const key of Object.keys(builtin)) {
    if (key === "source") continue;
    assert.equal(stable(fromMap[key]), stable(builtin[key]), `${key} matches`);
  }
  assert.equal(fromMap.floors.length, 5);
  assert.equal(fromMap.desks.length, 20);
});

test("the default map draws and moves exactly like the built-in office", async () => {
  const models = Array.from({ length: 12 }, (_, i) => `m${i}`);
  const a = await openOffice({ seed: 3, draw: true });
  const b = await openOffice({ seed: 3, draw: true, map: { name: "office-default", ok: true, project: readMap("office-default"), levels: {} } });
  assert.equal(b.office.mapStatus().loaded, true);
  a.sync(models);
  b.sync(models);
  a.run(120);
  b.run(120);
  assert.equal(stable(a.office.snapshot()), stable(b.office.snapshot()));
  assert.ok(a.calls.count > 1000, "drawing happened");
  assert.equal(a.calls.count, b.calls.count, "same number of draw calls");
  assert.equal(a.calls.hash.digest("hex"), b.calls.hash.digest("hex"), "same drawing");
  Roles.useMap(null);
});

test("levels saved in separate files are read too", () => {
  const project = readMap("office-default");
  const level = project.levels[0];
  const external = { "office-default/Office.ldtkl": { layerInstances: level.layerInstances } };
  project.externalLevels = true;
  project.levels[0] = { ...level, layerInstances: null, externalRelPath: "office-default/Office.ldtkl" };
  const layout = MapLoader.read(project, external);
  assert.equal(layout.desks.length, 20);
  assert.throws(() => MapLoader.read(project, {}), /separate file/);
});

test("broken or empty maps are refused with a plain message", () => {
  assert.throws(() => MapLoader.read(null), /isn't an LDtk project/);
  assert.throws(() => MapLoader.read({ levels: [] }), /no levels/);
  assert.throws(() => MapLoader.read({ levels: [{ pxWid: 256, pxHei: 256, layerInstances: [] }] }), /no layers|no Floor/);
  const project = readMap("office-default");
  const markers = project.levels[0].layerInstances.find((layer) => layer.__identifier === "Markers");
  markers.entityInstances = markers.entityInstances.filter((entity) => entity.__identifier !== "Desk");
  assert.throws(() => MapLoader.read(project), /no Desk/);
});

test("the 6-floor test map loads with its own floors and desks", () => {
  const layout = MapLoader.read(readMap("test-6floors"));
  assert.deepEqual(layout.warnings, []);
  assert.deepEqual(layout.floors.map((floor) => floor.id), ["lobby", "engineering", "research", "testing", "library", "rooftop"]);
  assert.equal(layout.desks.length, 18);
  assert.deepEqual(layout.floors.map((floor) => floor.bottom), [358, 305, 252, 199, 146, 93]);
  Roles.useMap(layout);
  assert.equal(Roles.FLOORS.length, 6);
  assert.equal(Roles.DESK_IDS.length, 18);
  assert.equal(Roles.floorOf("library-1"), "library");
  Roles.useMap(null);
  assert.equal(Roles.FLOORS.length, 5);
  assert.equal(Roles.DESK_IDS.length, 20);
});

test("saved desks that the map no longer has are reassigned, and missing floors don't strand anyone", () => {
  const layout = MapLoader.read(readMap("test-6floors"));
  Roles.useMap(layout);
  try {
    const models = ["a", "b", "c", "d", "e"].map((name) => ({ name }));
    // engineering-5 existed in the old office (6 desks) but not in this map (4).
    const bots = {
      a: { dept: "engineering", desk: "engineering-5" },
      b: { dept: "lobby", desk: "lobby-1" },
      c: { dept: "library", desk: "library-0" },
    };
    const { staff } = Roles.assignStaff({ models, bots });
    const desks = Object.values(staff).map((person) => person.desk);
    assert.ok(desks.every((desk) => Roles.DESK_IDS.includes(desk)), `every desk exists: ${desks}`);
    assert.equal(new Set(desks).size, desks.length, "no two bots share a desk");
    assert.notEqual(staff.a.desk, "engineering-5");
    assert.equal(staff.b.desk, "lobby-1", "a saved desk that still exists stays");
    assert.equal(staff.c.dept, "library");

    // A map without Engineering: its bots go to a floor that exists.
    const small = { ...layout, floors: layout.floors.filter((floor) => floor.id !== "engineering"), desks: layout.desks.filter((desk) => desk.dept !== "engineering") };
    Roles.useMap(small);
    const moved = Roles.assignStaff({ models, bots: { a: { dept: "engineering", desk: "engineering-0" } } }).staff;
    for (const person of Object.values(moved)) {
      assert.ok(Roles.FLOORS.some((floor) => floor.id === person.dept), `${person.model} is on a floor of the map`);
      assert.ok(Roles.DESK_IDS.includes(person.desk));
    }
  } finally {
    Roles.useMap(null);
  }
});

test("on the 6-floor map bots sit at its desks and ride the lift to every floor", async () => {
  const layout = MapLoader.read(readMap("test-6floors"));
  const sim = await openOffice({ seed: 5, map: { name: "test-6floors", ok: true, project: readMap("test-6floors"), levels: {} } });
  assert.equal(sim.office.mapStatus().loaded, true);
  const models = Array.from({ length: 18 }, (_, i) => `m${i}`);
  const staff = {};
  layout.desks.forEach((desk, i) => { staff[`m${i}`] = { desk: desk.id, name: `m${i}` }; });
  sim.sync(models, staff);
  sim.run(1);
  const snap = sim.office.snapshot();
  assert.deepEqual([...snap.floors], ["LOBBY", "ENGINEERING", "RESEARCH", "TESTING", "LIBRARY", "ROOFTOP"]);
  assert.equal(snap.desks.length, 18);
  for (const bot of snap.bots) {
    const desk = layout.desks.find((item) => item.id === bot.desk);
    assert.equal(bot.floor, desk.floor, `${bot.model} is on its desk's floor`);
    assert.equal(bot.x, desk.x + 14, `${bot.model} sits at its desk`);
  }

  // Let them wander for a while: every floor gets visited, riders stay inside the lift, and nobody leaves the building.
  const visited = new Set();
  const rode = new Set();
  let riders = 0;
  sim.run(900, (state) => {
    for (const bot of state.bots) {
      visited.add(bot.floor);
      assert.ok(bot.floor >= 0 && bot.floor < 6, `floor ${bot.floor}`);
      assert.ok(bot.x > -30 && bot.x < 640, `x ${bot.x}`);
      const floor = layout.floors[bot.floor];
      if (bot.state === "riding") {
        riders += 1;
        rode.add(bot.floor);
        assert.ok(Math.abs(bot.x - (layout.lift.x + layout.lift.w / 2)) < 0.01, "rider is in the lift");
      } else if (bot.state === "desk" || bot.state === "think") {
        assert.ok(Math.abs(bot.y - (floor.bottom - 18)) < 0.01, `seated y ${bot.y} on floor ${bot.floor}`);
      } else if (bot.state !== "exit") {
        // A bot that has just turned towards the lift can still be at its seat height for that one frame.
        const onLane = [floor.backY, floor.frontY].some((lane) => Math.abs(bot.y - lane) < 0.01);
        assert.ok(onLane, `${bot.state} y ${bot.y} not on a lane of floor ${bot.floor}`);
      }
    }
  });
  assert.equal(visited.size, 6, `visited floors: ${[...visited]}`);
  assert.ok(riders > 0, "bots used the lift");

  // Leavers get out through the lobby.
  sim.sync(models.slice(0, 17), staff);
  let gone = false;
  for (let t = 0; t < 60 && !gone; t += 0.5) {
    sim.run(0.5);
    gone = !sim.office.snapshot().bots.some((bot) => bot.model === "m17");
  }
  assert.ok(gone, "a removed bot left");
  Roles.useMap(null);
});

test("a map that can't be used falls back to the built-in office with a warning", async () => {
  const broken = readMap("office-default");
  broken.levels[0].layerInstances = [];
  const sim = await openOffice({ map: { name: "broken", ok: true, project: broken, levels: {} } });
  const status = sim.office.mapStatus();
  assert.equal(status.loaded, false);
  assert.match(status.warning, /broken couldn't be used/);
  sim.sync(["m0"]);
  assert.equal(sim.office.snapshot().desks.length, 20);

  const missing = await openOffice({ map: { name: "nope", ok: false, warning: "nope.ldtk was not found, so the built-in office is shown.", project: null } });
  assert.match(missing.office.mapStatus().warning, /not found/);
  Roles.useMap(null);
});

test("the server picks the map from the address, BOTWORLD_MAP, maps/selected.txt, then the default", async () => {
  const server = await startServer();
  try {
    const get = async (q = "") => (await server.send("GET", `/api/map${q}`)).data;
    const picked = path.join(root, "maps", "selected.txt");
    assert.equal((await get()).name, fs.existsSync(picked) ? fs.readFileSync(picked, "utf8").trim() : "office-default");
    assert.equal((await get()).ok, true);
    assert.equal((await get("?map=office-default")).ok, true, "the old office is still there");
    assert.equal((await get("?map=test-6floors")).name, "test-6floors");
    const missing = await get("?map=nope");
    assert.equal(missing.ok, false);
    assert.match(missing.warning, /not found/);
    const sneaky = await get("?map=..%2Fserver");
    assert.equal(sneaky.project, null);
  } finally {
    await server.stop();
  }
  const env = await startServer({ env: { BOTWORLD_MAP: "test-6floors" } });
  try {
    assert.equal((await env.send("GET", "/api/map")).data.name, "test-6floors");
    assert.equal((await env.send("GET", "/api/map?map=office-default")).data.name, "office-default", "the address wins");
  } finally {
    await env.stop();
  }
});
