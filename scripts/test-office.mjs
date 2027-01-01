import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { root } from "./test-helpers.mjs";
import "../public/roles.js";

const source = ["roles.js", "map.js", "sprites.js", "office.js"].map((name) => fs.readFileSync(path.join(root, "public", name), "utf8")).join("\n");
const atlas = JSON.parse(fs.readFileSync(path.join(root, "public", "office", "atlas.json"), "utf8"));

// Runs the real office.js with a fake canvas and a hand-cranked clock.
async function openOffice({ seed = 1, art = true, draw = false } = {}) {
  let clock = 0;
  let next = null;
  let random = seed;
  const resizes = { count: 0 };
  const gradient = { addColorStop() {} };
  const context = new Proxy({}, {
    get: (target, key) => {
      if (key in target) return target[key];
      if (key === "getImageData") return () => ({ data: new Uint8ClampedArray(16) });
      return () => gradient;
    },
  });
  const makeCanvas = () => ({
    parentElement: { clientWidth: 1280, clientHeight: 720 },
    style: {},
    listeners: {},
    addEventListener(name, run) { this.listeners[name] = run; },
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    getContext: () => (draw ? context : null), // drawing every frame would make long simulations slow
    get width() { return this.w; },
    set width(value) { this.w = value; resizes.count += 1; },
  });
  const canvas = makeCanvas();
  const sandbox = {
    console,
    performance: { now: () => clock },
    requestAnimationFrame: (run) => { next = run; return 1; },
    cancelAnimationFrame: () => {},
    document: { hidden: false, addEventListener() {}, createElement: makeCanvas },
    fetch: async () => ({ ok: art, status: art ? 200 : 404, json: async () => atlas }),
    Image: class {
      set src(_value) { queueMicrotask(() => (art ? this.onload() : this.onerror(new Error("missing")))); }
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
  let picked = null;
  let vacancy = null;
  const { plain } = await office.mount(canvas, (model) => { picked = model; }, { onVacant: (desk) => { vacancy = desk; } });
  const run = (seconds, each) => {
    for (let t = 0; t < seconds; t += 0.04) {
      clock += 40;
      next(clock);
      each?.(office.snapshot());
    }
  };
  const sync = (names, generating = null) => office.sync({ models: names.map((name) => ({ name })), generating });
  const click = (x, y) => {
    picked = null;
    canvas.listeners.click({ clientX: x * 2, clientY: y * 2 });
    return picked;
  };
  const bot = (name) => office.snapshot().bots.find((item) => item.model === name);
  return { office, plain, run, sync, click, bot, resizes, get vacancy() { return vacancy; }, get time() { return clock / 1000; } };
}

const names = (count) => Array.from({ length: count }, (_, i) => `m${i}`);

test("a removed model's bot leaves from any desk", async () => {
  // 0 and 1 are the lobby's left and right desks; the rest cover both sides of every floor.
  const everyone = names(20);
  let slowest = 0;
  for (const fired of everyone) {
    const sim = await openOffice({ seed: 7 });
    sim.sync(everyone);
    sim.run(0.5);
    const rest = everyone.filter((name) => name !== fired);
    const start = sim.time;
    let nextSync = 0;
    while (sim.bot(fired) && sim.time - start < 40) {
      // The app syncs again on every health check, which used to restart the exit.
      if (sim.time >= nextSync) { sim.sync(rest); nextSync = sim.time + 1; }
      sim.run(0.2);
    }
    assert.equal(sim.bot(fired), undefined, `${fired} left`);
    slowest = Math.max(slowest, sim.time - start);
    sim.run(20);
    assert.equal(sim.bot(fired), undefined, `${fired} stayed away`);
    assert.equal(sim.office.snapshot().bots.length, 19);
  }
  assert.ok(slowest <= 17, `slowest exit took ${slowest.toFixed(1)} s`);
});

test("a bot can be let go in the middle of anything", async () => {
  const seen = new Set();
  for (let seed = 1; seed <= 60; seed += 1) {
    const sim = await openOffice({ seed });
    sim.sync(names(5));
    sim.run(4 + seed * 0.7);
    seen.add(sim.bot("m4").state);
    sim.sync(names(4));
    sim.run(45, () => {});
    assert.equal(sim.bot("m4"), undefined, `seed ${seed}`);
  }
  for (const state of ["desk", "riding", "wait-elevator", "to-elevator"]) assert.ok(seen.has(state), `covered ${state}: ${[...seen]}`);
});

test("a leaving bot can't be clicked, and comes back if its model does", async () => {
  const sim = await openOffice();
  sim.sync(names(3));
  sim.run(0.5);
  const seat = sim.bot("m2");
  assert.equal(sim.click(seat.x, seat.y - 10), "m2");
  sim.sync(names(2));
  const leaver = sim.bot("m2");
  assert.equal(leaver.leaving, true);
  assert.equal(sim.click(leaver.x, leaver.y - 10), null);
  sim.run(3);
  sim.sync(names(3));
  assert.equal(sim.bot("m2").leaving, false);
  let home = false;
  sim.run(60, () => { home = home || sim.bot("m2").state === "desk"; });
  assert.ok(home, "back at the desk");
});

test("no bot is queued twice, and only waiting bots are queued", async () => {
  for (let seed = 1; seed <= 10; seed += 1) {
    const sim = await openOffice({ seed });
    const check = ({ elevator, bots }) => {
      assert.equal(new Set(elevator.queue).size, elevator.queue.length, `queue: ${elevator.queue}`);
      const waiting = bots.filter((bot) => bot.state === "wait-elevator").map((bot) => bot.model).sort();
      assert.equal([...elevator.queue].sort().join(), waiting.join());
    };
    sim.sync(names(12));
    sim.run(20, check);
    for (let left = 11; left >= 7; left -= 1) {
      for (let i = 0; i < 6; i += 1) {
        sim.sync(names(left), i % 2 ? "m1" : null);
        sim.run(1, check);
      }
    }
    sim.run(60, check);
    assert.equal(sim.office.snapshot().bots.length, 7);
  }
});

test("changing the number of models never strands a rider or a waiting bot", async () => {
  const caught = new Set();
  for (let seed = 1; seed <= 40; seed += 1) {
    const sim = await openOffice({ seed });
    sim.sync(names(7));
    // Wait for someone to be in or at the elevator, then change the model count under them.
    const wanted = seed % 2 ? "riding" : "wait-elevator";
    for (let i = 0; i < 900 && !sim.office.snapshot().bots.slice(0, 6).some((bot) => bot.state === wanted); i += 1) sim.run(0.1);
    const stuck = sim.office.snapshot().bots.slice(0, 6).find((bot) => bot.state === wanted);
    if (!stuck) continue;
    caught.add(wanted);
    const floors = sim.office.snapshot().floors.join();
    for (const count of [6, 2, 7, 1, 6]) {
      sim.sync(names(6).slice(0, count).concat(count < 6 ? [stuck.model] : []).filter((name, i, all) => all.indexOf(name) === i));
      sim.run(0.5);
      assert.equal(sim.office.snapshot().floors.join(), floors);
    }
    let since = 0;
    let longest = 0;
    let home = false;
    sim.run(90, ({ bots, elevator }) => {
      const bot = bots.find((item) => item.model === stuck.model);
      home = home || bot.state === "desk";
      since = ["riding", "wait-elevator"].includes(bot.state) ? since + 0.04 : 0;
      longest = Math.max(longest, since);
      assert.equal(bots.filter((item) => item.state === "riding").length, elevator.rider ? 1 : 0);
    });
    assert.ok(home, `${stuck.model} got back to its desk (seed ${seed})`);
    assert.ok(longest < 60, `${stuck.model} was stuck for ${longest.toFixed(0)} s`);
  }
  assert.equal(caught.size, 2, "tried both riding and waiting");
});

test("the office still opens without its art, and draws either way", async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    for (const art of [true, false]) {
      const sim = await openOffice({ art, draw: true });
      assert.equal(sim.plain, !art);
      sim.sync(names(3), "m1");
      sim.run(1);
      assert.equal(sim.bot("m1").state, "desk");
      const { x, y } = sim.bot("m0");
      assert.equal(sim.click(x, y - 10), "m0");
    }
  } finally {
    console.error = quiet;
  }
});

test("syncing does not resize the canvas", async () => {
  const sim = await openOffice();
  const before = sim.resizes.count;
  for (let i = 0; i < 20; i += 1) sim.sync(names(3), "m1");
  assert.equal(sim.resizes.count, before);
});

const { assignStaff } = globalThis.BotWorldRoles;
const TEAM = ["qwen2.5:14b", "llama3.2:3b", "mistral:7b", "gemma2:9b", "llava:7b"].map((name) => ({ name }));
const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

test("name tags never overlap, while bots wander for ten minutes", async () => {
  for (const count of [5, 12]) {
    const sim = await openOffice({ seed: 5, draw: true });
    const models = [...TEAM, ...["qwen2.5:7b", "qwen2.5-coder:7b", "deepseek-r1:8b", "phi3", "granite3.1-dense:8b", "nomic-embed-text", "codestral:22b"].map((name) => ({ name }))].slice(0, count);
    const { staff } = assignStaff({ models });
    sim.office.sync({ models, staff });
    let shown = 0;
    let wanted = 0;
    sim.run(count === 5 ? 600 : 120, ({ tags, bots, elevator }) => {
      for (let i = 0; i < tags.length; i += 1) for (let j = i + 1; j < tags.length; j += 1) assert.ok(!overlap(tags[i], tags[j]), `${tags[i].id} covers ${tags[j].id}`);
      shown += tags.length;
      wanted += bots.filter((bot) => bot.state !== "riding" || elevator.door > 0.72).length;
    });
    assert.ok(shown / wanted > (count === 5 ? 0.99 : 0.9), `${count} bots: ${(100 * shown / wanted).toFixed(1)}% of tags found a place`);
  }
});

test("tags shorten, then stack, when bots stand together", async () => {
  const { office } = await openOffice();
  const tag = (id, x) => ({ id, x, top: 100, sizes: [{ w: 60, h: 11 }, { w: 40, h: 11 }] });
  assert.deepEqual([...office.placeTags([tag("a", 100)])].map(({ x, y, w }) => [x, y, w]), [[70, 89, 60]]);
  const close = office.placeTags([tag("a", 100), tag("b", 150)]);
  assert.equal(close.length, 2);
  assert.equal(close[0].y, close[1].y, "side by side");
  const same = office.placeTags([tag("a", 100), tag("b", 100), tag("c", 100)]);
  assert.equal(same.length, 3);
  assert.equal(new Set(same.map((box) => box.y)).size, 3, "stacked");
});

test("bots sit at the desk they were given, and walk to a new one", async () => {
  const sim = await openOffice();
  const bots = {};
  const show = (models) => {
    const { staff, changes } = assignStaff({ models, bots });
    Object.assign(bots, changes);
    sim.office.sync({ models, staff });
    return staff;
  };
  const staff = show(TEAM);
  for (const { name } of TEAM) assert.equal(sim.bot(name).desk, staff[name].desk);
  const before = sim.office.snapshot().bots.map((bot) => bot.desk).join();
  show([{ name: "aaa:7b" }, ...TEAM]);
  assert.equal(sim.office.snapshot().bots.slice(0, 5).map((bot) => bot.desk).join(), before);
  show(TEAM);
  assert.equal(sim.office.snapshot().bots.slice(0, 5).map((bot) => bot.desk).join(), before);

  bots["mistral:7b"].dept = "rooftop";
  show(TEAM);
  let home = false;
  sim.run(90, ({ bots: all, desks }) => {
    const bot = all.find((item) => item.model === "mistral:7b");
    const desk = desks.find((item) => item.id === bot.desk);
    home = home || (bot.state === "desk" && bot.floor === 4 && Math.abs(bot.x - desk.x - 14) < 1);
  });
  assert.ok(home, "took the lift to its new desk");
});

test("an empty desk offers itself for hire", async () => {
  const sim = await openOffice();
  sim.sync(["m0"]);
  const empty = sim.office.snapshot().desks.find((desk) => desk.vacant);
  assert.equal(sim.click(empty.x + 30, empty.y - 5), null);
  assert.equal(sim.vacancy.desk, empty.id);
});

test("every look and floor piece is in the atlas", () => {
  const { SHELLS, ACCESSORIES, FACES, FLOORS } = globalThis.BotWorldRoles;
  const poses = Object.keys(atlas.rig);
  const names = [...SHELLS.flatMap((shell) => poses.map((pose) => `shell_${shell}_${pose}`)),
    ...ACCESSORIES.filter((name) => name !== "none").map((name) => `acc_${name}`),
    ...[...FACES, "lens_cyan", "code_lime", "deep_lamp", "bars_cyan"].flatMap((face) => ["idle", "blink", "think", "talk"].map((expr) => `face_${face}_${expr}`)),
    ...["qwen", "llama", "mistral", "gemma", "phi", "deepseek", "vision", "sprout"].map((top) => `top_${top}`),
    ...FLOORS.flatMap(({ id }) => [`sign_${id}`]), "acc_cape", "acc_cape_cyan", "acc_collar", "acc_collar_cyan", "acc_hardhat_white", "acc_box", "desk_occupied", "desk_vacant", "tag_name_plate", "tag_name_plate_active",
    ...[...source.matchAll(/\["((?:prop|floor)_\w+|sofa|plant|server|reception)", \d+\]/g)].map((match) => match[1])];
  for (const name of names) assert.ok(atlas.frames[name], name);
});
