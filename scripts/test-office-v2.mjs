import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { root, startServer } from "./test-helpers.mjs";
import "../public/roles.js";
import "../public/map.js";

const Roles = globalThis.BotWorldRoles;
const MapLoader = globalThis.BotWorldMap;
const readMap = (name) => JSON.parse(fs.readFileSync(path.join(root, "maps", name + ".ldtk"), "utf8"));
const source = ["roles.js", "map.js", "sprites.js", "office.js"].map((name) => fs.readFileSync(path.join(root, "public", name), "utf8")).join("\n");
const atlas = JSON.parse(fs.readFileSync(path.join(root, "public", "office", "atlas.json"), "utf8"));
const RIDING = ["riding", "wait-elevator", "to-elevator"];

// The office on a hand-cranked clock. draw records every drawImage; badTiles makes the tileset fail to load.
async function openOffice({ seed = 1, project = null, name = "office-v2", draw = false, badTiles = false, window = [1280, 900] } = {}) {
  let clock = 0;
  let next = null;
  let random = seed;
  const images = [];
  const drawn = [];
  const gradient = { addColorStop() {} };
  const contextFor = (canvas) => new Proxy({}, {
    get: (target, key) => {
      if (key in target) return target[key];
      if (key === "getImageData") return () => ({ data: new Uint8ClampedArray(16) });
      if (key === "drawImage") return (...args) => { drawn.push({ canvas, args }); };
      return () => gradient;
    },
    set: (target, key, value) => { target[key] = value; return true; },
  });
  const makeCanvas = () => {
    const canvas = {
      parentElement: { clientWidth: window[0], clientHeight: window[1] }, style: {}, width: 0, height: 0,
      addEventListener() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }),
    };
    const context = draw ? contextFor(canvas) : null;
    canvas.getContext = () => context;
    return canvas;
  };
  const canvas = makeCanvas();
  const sandbox = {
    console: { ...console, warn() {}, error() {} }, URLSearchParams,
    location: { search: "?map=" + name },
    performance: { now: () => clock },
    requestAnimationFrame: (run) => { next = run; return 1; },
    cancelAnimationFrame: () => {},
    document: { hidden: false, addEventListener() {}, createElement: makeCanvas },
    fetch: async (url) => ({
      ok: true, status: 200,
      json: async () => (String(url).startsWith("/api/map") ? { name, ok: true, project, levels: {} } : String(url) === "/api/art" ? { files: [] } : atlas),
    }),
    Image: class {
      set src(value) {
        this.url = value;
        images.push(value);
        queueMicrotask(() => (badTiles && value.includes("/api/map/tiles") ? this.onerror(new Error("missing")) : this.onload()));
      }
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
  const sync = (names, staff = {}) => office.sync({ models: names.map((model) => ({ name: model })), staff });
  return { office, run, sync, images, drawn, canvas, sandbox };
}

const staffFor = (layout) => Object.fromEntries(layout.desks.map((desk, i) => ["m" + i, { desk: desk.id, name: "m" + i }]));

test("office-v2 has seven floors, a basement, and every desk the old office had", () => {
  const layout = MapLoader.read(readMap("office-v2"));
  assert.deepEqual(layout.warnings, []);
  assert.deepEqual([layout.worldW, layout.worldH], [928, 472]);
  assert.deepEqual(layout.floors.map((floor) => floor.id), ["servers", "lobby", "engineering", "research", "testing", "library", "rooftop"]);
  assert.ok(layout.floors.every((floor) => floor.floorH === (["servers", "rooftop"].includes(floor.id) ? 56 : 72) && floor.top % 8 === 0));
  assert.equal(layout.entry, 1, "bots come and go through the lobby, not the basement");
  assert.equal(layout.desks.length, 23);
  const ids = layout.desks.map((desk) => desk.id);
  for (const desk of MapLoader.builtin().desks) assert.ok(ids.includes(desk.id), desk.id + " is still there, so nobody loses a desk");
  // Desks stay inside their wing and don't stand in each other.
  for (const desk of layout.desks) {
    assert.ok((desk.x >= 32 && desk.x + 48 <= 432) || (desk.x >= 496 && desk.x + 48 <= 896), desk.id + " is inside a wing");
    for (const other of layout.desks) if (other !== desk && other.floor === desk.floor) assert.ok(Math.abs(other.x - desk.x) >= 68, desk.id + " and " + other.id);
  }
  for (const list of Object.values(layout.dressing)) for (const [sprite] of list) assert.ok(atlas.frames[sprite], sprite + " is in the atlas");
});

test("office-v2's tiles all come from its tileset, and its animations stay inside it", () => {
  const project = readMap("office-v2");
  const [set] = project.defs.tilesets;
  const png = fs.readFileSync(path.resolve(root, "maps", set.relPath));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [set.pxWid, set.pxHei], "the picture is the size the map says");
  const layout = MapLoader.read(project);
  assert.deepEqual(layout.tiles.map((layer) => layer.name), ["Background", "Walls", "Floors", "Signs", "Props", "FrontProps"], "back to front");
  assert.equal(layout.tiles.find((layer) => layer.name === "Props").offsetY, 3);
  let moving = 0;
  for (const layer of layout.tiles) {
    for (const tile of layer.tiles) {
      assert.equal(tile.t, (tile.src[1] / 16) * 16 + tile.src[0] / 16);
      assert.ok(tile.src[0] + 16 <= set.pxWid && tile.src[1] + 16 <= set.pxHei);
      assert.ok(tile.px[0] >= 0 && tile.px[0] < 928 && tile.px[1] >= 0 && tile.px[1] < 472);
      const anim = layer.anims[tile.t];
      if (!anim) continue;
      moving += 1;
      assert.ok(tile.src[0] + (anim.frames - 1) * anim.step * 16 + 16 <= set.pxWid, "last frame is on the sheet");
    }
  }
  assert.ok(moving > 40, "server racks and screens move");
  // No holes: every floor has wall and floor tiles right across both wings and the shaft.
  const covered = (name, x, y) => layout.tiles.find((layer) => layer.name === name).tiles.some((tile) => x >= tile.px[0] && x < tile.px[0] + 16 && y >= tile.px[1] && y < tile.px[1] + 16);
  for (const floor of layout.floors) {
    for (let x = 16; x < 912; x += 8) assert.ok(covered("Floors", x, floor.bottom - 16) || covered("Walls", x, floor.bottom - 16), floor.id + " floor at " + x);
    if (floor.id !== "rooftop") for (let x = 16; x < 912; x += 8) for (let y = floor.top; y < floor.bottom - 16; y += 8) assert.ok(covered("Walls", x, y), floor.id + " wall at " + x + "," + y);
  }
});

test("the map's tiles are drawn: scenery behind the bots, front pieces over them", async () => {
  const sim = await openOffice({ project: readMap("office-v2"), draw: true });
  assert.equal(sim.office.mapStatus().tiles, true);
  const asked = sim.images.filter((url) => url.startsWith("/api/map/tiles"));
  assert.deepEqual(asked, ["/api/map/tiles?map=office-v2&file=..%2Fpublic%2Foffice%2Ftiles-v2.png"]);
  sim.sync(["m0"]);
  sim.run(0.04);
  sim.drawn.length = 0;
  sim.run(0.04);
  const frame = sim.drawn.filter((item) => item.canvas === sim.canvas);
  // World-sized pictures drawn at 0,0: sky, walls, room, front, then the light layer.
  const at = frame.flatMap((item, i) => (item.args.length === 3 && item.args[0].width === 928 && item.args[0].height === 472 ? [i] : []));
  assert.equal(at.length, 5);
  const desks = frame.findIndex((item) => item.args[3] === atlas.frames.desk_vacant.w && item.args[1] === atlas.frames.desk_vacant.x);
  assert.ok(desks > at[2] && desks < at[3], "desks are over the room and under the front pieces");
  const tiles = () => sim.drawn.filter((item) => item.canvas === sim.canvas && item.args[0].url?.includes("tiles-v2")).map((item) => item.args.slice(1, 3).join()).join(" ");
  const before = tiles();
  sim.drawn.length = 0;
  sim.run(0.4);
  assert.notEqual(tiles().slice(-before.length), before, "the racks blink");
  assert.ok(!frame.some((item) => item.args[1] === atlas.frames.tile_wall.x && item.args[2] === atlas.frames.tile_wall.y), "the built-in walls are not drawn as well");
});

test("without its tileset the map still opens, with the built-in art and a warning", async () => {
  const sim = await openOffice({ project: readMap("office-v2"), draw: true, badTiles: true });
  const status = sim.office.mapStatus();
  assert.equal(status.loaded, true);
  assert.equal(status.tiles, false);
  assert.match(status.warning, /tiles-v2\.png is missing/);
  sim.sync(["m0"]);
  sim.drawn.length = 0;
  sim.run(0.04);
  assert.ok(sim.drawn.some((item) => item.args[1] === atlas.frames.tile_wall.x && item.args[2] === atlas.frames.tile_wall.y), "built-in walls");
  assert.equal(sim.office.snapshot().desks.length, 23);
});

test("a map without tiles asks for none, and one with only furniture keeps the built-in building", async () => {
  const plain = await openOffice({ project: readMap("office-default"), name: "office-default", draw: true });
  assert.equal(plain.office.mapStatus().tiles, false);
  assert.ok(!plain.images.some((url) => url.includes("/api/map/tiles")));

  const project = readMap("office-v2");
  for (const layer of project.levels[0].layerInstances) if (!["Props", "Markers", "Walkable"].includes(layer.__identifier)) layer.gridTiles = [];
  const sim = await openOffice({ project, draw: true });
  sim.sync(["m0"]);
  sim.drawn.length = 0;
  sim.run(0.04);
  const frame = sim.drawn.filter((item) => item.canvas === sim.canvas);
  const wall = frame.findIndex((item) => item.args[1] === atlas.frames.tile_wall.x && item.args[2] === atlas.frames.tile_wall.y);
  const room = frame.findIndex((item) => item.args.length === 3 && item.args[0].height === 472);
  assert.ok(wall >= 0 && room > wall, "furniture tiles are over the built-in walls");
});

test("new bots come in at the lobby and ride to a desk on every floor, then leave by the street door", async () => {
  const layout = MapLoader.read(readMap("office-v2"));
  const sim = await openOffice({ seed: 7, project: readMap("office-v2") });
  const staff = staffFor(layout);
  const names = Object.keys(staff);
  sim.sync(names.slice(0, 1), staff);
  sim.run(0.2);
  sim.sync(names, staff);
  const waiting = sim.office.snapshot().bots.filter((bot) => bot.model !== "m0");
  assert.ok(waiting.every((bot) => bot.floor === 1), "everyone new starts in the lobby");
  const seated = new Set();
  const rode = new Set();
  sim.run(1500, (state) => {
    for (const bot of state.bots) {
      const floor = layout.floors[bot.floor];
      assert.ok(bot.x > 32 && bot.x < 896, bot.model + " is inside the building at " + bot.x);
      if (bot.state === "riding") {
        rode.add(bot.floor);
        assert.ok(Math.abs(bot.x - 464) < 0.01);
      } else if (bot.state === "desk") {
        const desk = layout.desks.find((item) => item.id === bot.desk);
        assert.equal(bot.floor, desk.floor);
        seated.add(bot.desk);
      } else if (!RIDING.includes(bot.state)) {
        // A bot that has just stood up is still at its seat for that one frame.
        // Between the two walking lines while it steps forward or back.
        assert.ok(Math.abs(bot.y - (floor.bottom - 21)) < 0.01 || (bot.y >= floor.bottom - 22 && bot.y <= floor.frontY), bot.state + " on a lane");
      }
    }
  });
  assert.equal(seated.size, 23, "every desk was reached: missing " + layout.desks.filter((desk) => !seated.has(desk.id)).map((desk) => desk.id));
  assert.equal(rode.size, 7, "the lift served every floor");

  sim.sync(names.slice(1), staff); // m0 sits in the basement
  let door = false;
  for (let t = 0; t < 90 && sim.office.snapshot().bots.length > 22; t += 0.2) {
    sim.run(0.2);
    const bot = sim.office.snapshot().bots.find((item) => item.model === "m0");
    if (bot?.state === "exit") {
      door = true;
      assert.equal(bot.floor, 1, "out through the lobby");
      assert.ok(bot.y >= layout.floors[1].backY && bot.y <= layout.floors[1].frontY);
    }
  }
  assert.ok(door && sim.office.snapshot().bots.length === 22, "the basement bot left");
});

test("small bots: about two thirds the size, feet inside the floor, and only on maps that ask", async () => {
  const layout = MapLoader.read(readMap("office-v2"));
  assert.equal(layout.bots, "small");
  assert.equal(MapLoader.read(readMap("office-default")).bots, "normal");
  for (const floor of layout.floors) {
    // The floor's surface is its top 10 px of the last 16; feet reach one row below the lane.
    for (const lane of [floor.backY, floor.frontY]) assert.ok(lane + 1 > floor.bottom - 16 && lane + 1 <= floor.bottom - 6, floor.id + " lane " + lane);
  }
  const sim = await openOffice({ project: readMap("office-v2"), draw: true });
  const made = sim.sandbox.BotWorldSprites.create({}, atlas);
  const look = { shell: "lime", top: "qwen", face: "happy_cyan", accessory: "hardhat", lead: false, sizeClass: "m", sizeLabel: "7B", color: "#fff" };
  // Same feet line and height in every pose; one row for the hop.
  const heights = ["idle_0", "idle_1", "idle_3", "walk_l_1", "walk_r_3", "wave_1", "carry_1", "ride_1"].map((pose) => made.smallBot(look, pose, "idle"));
  for (const bot of heights) {
    assert.equal(bot.y + bot.canvas.height, 1, "feet end one row below the bot's own line");
    assert.ok(Math.abs(bot.canvas.height - 27) <= 1, "height " + bot.canvas.height);
  }
  const big = made.bot(look, "idle_0", "idle").canvas;
  assert.ok(heights[0].canvas.height / (big.height - 4) < 0.7 && heights[0].canvas.width / big.width < 0.7);
});

test("furniture stands on one line, whatever blank rows its picture has", () => {
  const layout = MapLoader.read(readMap("office-v2"));
  // Blank rows under the feet, measured from the atlas picture.
  const blank = { coffee: 3, sofa: 2, prop_cone: 2, prop_telescope: 1, prop_arcade: 0, plant: 0 };
  for (const [floor, list] of Object.entries(layout.dressing)) for (const [sprite, , lower = 0] of list) if (sprite in blank) assert.equal(lower, blank[sprite], sprite + " on " + floor);
  for (const spots of layout.coffee) for (const spot of spots) assert.equal(spot.lower, 3);
});

test("name tags stay on their own floor, clear of signs and of each other", async () => {
  const layout = MapLoader.read(readMap("office-v2"));
  const sim = await openOffice({ seed: 11, project: readMap("office-v2"), draw: true });
  // Every desk taken, by bots with everyday names.
  const names = ["DeepSeek Coder 6.7B", "Qwen 2.5 14B", "Llama 3.2 3B", "Nomic Embed Text 137M", "Mistral 7B", "Code Llama 13B", "Phi 3 3.8B", "Gemma 2 9B"];
  const staff = Object.fromEntries(layout.desks.map((desk, i) => ["m" + i, { desk: desk.id, name: names[i % 8], shortName: names[i % 8].split(" ").slice(0, 2).join(" ") }]));
  sim.sync(Object.keys(staff), staff);
  let seen = 0;
  let missing = 0;
  let covering = 0;
  let plates = 0;
  let beside = 0;
  sim.run(120, (state) => {
    sim.drawn.length = 0;
    for (const bot of state.bots) {
      const tag = state.tags.find((box) => box.id === bot.model);
      if (bot.state === "riding" || bot.state === "exit") continue;
      seen += 1;
      if (!tag) { missing += 1; continue; }
      const floor = layout.floors[bot.floor];
      assert.ok(tag.y >= Math.max(5, floor.top + 2) && tag.y + tag.h <= floor.bottom, bot.model + " tag at " + tag.y + " on " + floor.id);
      for (const sign of layout.signs[bot.floor]) assert.ok(tag.x >= sign.x + 71 || tag.x + tag.w <= sign.x + 1 || tag.y >= sign.y + 16 || tag.y + tag.h <= sign.y + 3, "clear of the sign");
      if (tag.x > bot.x + 4 || tag.x + tag.w < bot.x - 4) beside += 1;
      assert.ok(tag.x <= bot.x + 52 && tag.x + tag.w >= bot.x - 52, "the tag is by its bot");
      const over = layout.keepClear.reduce((sum, area) => sum + Math.max(0, Math.min(tag.x + tag.w, area.x + area.w) - Math.max(tag.x, area.x)) * Math.max(0, Math.min(tag.y + tag.h, area.y + area.h) - Math.max(tag.y, area.y)), 0);
      if (over > 24) covering += 1;
      // Nobody stands in front of a desk's name plate.
      if (bot.lane === "front" && !["wait-elevator", "think"].includes(bot.state) && layout.desks.some((desk) => desk.floor === bot.floor && bot.x > desk.x - 4 && bot.x < desk.x + 52) && bot.state !== "desk") plates += 1;
    }
  });
  if (process.env.SHOW) console.log("NUM", (100 * missing / seen).toFixed(2), (100 * covering / seen).toFixed(2), plates, (100 * beside / seen).toFixed(2));
  assert.ok(missing / seen < 0.002, (100 * missing / seen).toFixed(2) + "% of tags had no room");
  assert.ok(covering / seen < 0.03, (100 * covering / seen).toFixed(1) + "% of tags covered a poster or screen");
  assert.ok(beside / seen < 0.03, "tags sit over their own bot");
  assert.equal(plates, 0);
});

test("the zoom may let a few edge rows go, so the building fits a maximised window at 2x", async () => {
  const sim = await openOffice({ project: readMap("office-v2"), window: [1920, 931] });
  assert.equal(sim.office.view().scale, 2);
  assert.ok(sim.office.view().oy >= -8, "at most four rows off the top");
  const less = await openOffice({ project: readMap("office-v2"), window: [1920, 920] });
  assert.equal(less.office.view().scale, 1);
});

test("a floor without coffee sends its bot to the nearest one, and home again with a cup", async () => {
  const layout = MapLoader.read(readMap("office-v2"));
  const sim = await openOffice({ seed: 3, project: readMap("office-v2") });
  sim.sync(["m0"], { m0: { desk: "servers-0", name: "m0" } });
  let fetched = false;
  let home = false;
  sim.run(600, (state) => {
    const [bot] = state.bots;
    if (bot.state === "coffee-wait") {
      assert.equal(bot.floor, 1, "the coffee bar is one floor up");
      assert.equal(bot.x, layout.coffee[1].find((spot) => spot.side === "left").walkTo);
      fetched = true;
    }
    if (fetched && bot.state === "desk" && bot.floor === 0) home = true;
  });
  assert.ok(fetched && home);
});

test("the rooftop is a break area: no desks, and its old ones moved to Testing and Research", () => {
  const layout = MapLoader.read(readMap("office-v2"));
  const roof = layout.floors.findIndex((floor) => floor.id === "rooftop");
  assert.equal(layout.floors[roof].desks, 0);
  assert.deepEqual(Object.fromEntries(layout.desks.filter((desk) => desk.id.startsWith("rooftop")).map((desk) => [desk.id, desk.dept])), { "rooftop-0": "testing", "rooftop-1": "research" });
  Roles.useMap(layout);
  try {
    // As saved on a PC that ran the old office: an embedding model up on the roof, and a bot sent there by hand.
    const bots = { "mxbai-embed-large:latest": { auto: { dept: "rooftop", lead: false }, desk: "rooftop-1" }, "mistral:7b": { dept: "rooftop", desk: "rooftop-0" } };
    const { staff } = Roles.assignStaff({ models: Object.keys(bots).map((name) => ({ name })), bots });
    assert.equal(staff["mxbai-embed-large:latest"].dept, "library");
    assert.equal(Roles.floorOf(staff["mxbai-embed-large:latest"].desk), "library");
    assert.ok(layout.floors.find((floor) => floor.id === staff["mistral:7b"].dept).desks > 0);
    assert.equal(new Set(Object.values(staff).map((person) => person.desk)).size, 2);
  } finally {
    Roles.useMap(null);
  }
});

test("the Librarian and embedding models sit in the library when the map has one", () => {
  const models = ["qwen2.5:14b", "nomic-embed-text:latest", "llama3.1:8b"].map((name) => ({ name }));
  Roles.useMap(MapLoader.read(readMap("office-v2")));
  try {
    const { staff } = Roles.assignStaff({ models });
    Roles.addLibrarian(staff);
    assert.equal(staff["nomic-embed-text:latest"].dept, "library");
    assert.equal(staff["nomic-embed-text:latest"].role, "Librarian");
    const librarian = staff[Roles.LIBRARIAN];
    assert.equal(Roles.floorOf(librarian.desk), "library");
    assert.equal(librarian.floorTitle, "Library");
    assert.equal(staff["qwen2.5:14b"].dept, "engineering", "departments work as before");
    assert.equal(new Set(Object.values(staff).map((person) => person.desk)).size, 4);
    // Moving over from the old map keeps everyone's desk.
    const bots = { "llama3.1:8b": { auto: { dept: "research", lead: false }, desk: "research-3" }, "qwen2.5:14b": { auto: { dept: "engineering", lead: true }, desk: "engineering-5" } };
    const moved = Roles.assignStaff({ models, bots }).staff;
    assert.equal(moved["llama3.1:8b"].desk, "research-3");
    assert.equal(moved["qwen2.5:14b"].desk, "engineering-5");
  } finally {
    Roles.useMap(null);
  }
  const { staff } = Roles.assignStaff({ models });
  Roles.addLibrarian(staff);
  assert.equal(staff["nomic-embed-text:latest"].dept, "rooftop", "the old office is unchanged");
  assert.equal(staff[Roles.LIBRARIAN].dept, "research");
});

test("the server hands out a map's tileset and nothing else", async () => {
  const server = await startServer();
  try {
    assert.equal((await server.send("GET", "/api/map?map=office-v2")).data.ok, true);
    const get = (file, map = "office-v2") => server.send("GET", "/api/map/tiles?map=" + map + "&file=" + encodeURIComponent(file));
    const good = await get("../public/office/tiles-v2.png");
    assert.equal(good.status, 200);
    assert.equal(good.headers["content-type"], "image/png");
    assert.equal((await get("../server.js")).status, 400);
    assert.equal((await get("../assets/botworld.png")).status, 404, "outside public/ and maps/");
    assert.equal((await get("../../../../etc/x.png")).status, 404);
    assert.equal((await get("tiles.png", "..%2Fserver")).status, 400);
  } finally {
    await server.stop();
  }
});
