/* Reads a BotWorld map from an LDtk project (.ldtk, LDtk 1.5.3 JSON) and turns it into the office layout.
   Shared by the page, the server and the tests; no DOM code.

   The map uses the layers and entities from docs/MAP-BLUEPRINT.md:
     Markers (entities): Floor, Desk, Lift, LiftStop, LiftLanding, BotSpawn, Exit, Prop, CoffeeSpot,
                         RoomLabel, Lamp, Window, KeepClear (wall art that name tags should step around)
     Walkable (IntGrid): 1 = front lane, 2 = back lane, 3 = lift shaft (only used when a Floor has no lane fields)
   Anything the map leaves out falls back to the built-in office rules, so a small map still works.
   read() throws an Error with a plain message when the file can't be used at all. */
(function () {
  // The built-in office, as public/office.js and public/roles.js define it.
  const BUILTIN_FLOORS = [
    { id: "lobby", label: "LOBBY", title: "Lobby", desks: 2, color: "#f3e6c8" },
    { id: "engineering", label: "ENGINEERING", title: "Engineering", desks: 6, color: "#ffb15a" },
    { id: "research", label: "RESEARCH", title: "Research", desks: 6, color: "#3ee0d0" },
    { id: "testing", label: "TESTING", title: "Testing", desks: 4, color: "#b6f25c" },
    { id: "rooftop", label: "ROOFTOP", title: "Rooftop", desks: 2, color: "#d6dee4" },
  ];
  const BUILTIN_DRESSING = {
    lobby: [["reception", 102], ["prop_arcade", 170], ["plant", 206], ["plant", 398], ["sofa", 494], ["prop_planter", 548], ["plant", 604]],
    engineering: [["floor_engineering", 184], ["prop_toolbox", 232], ["prop_toolbox", 396], ["prop_server_wall", 578]],
    research: [["floor_research", 183], ["prop_globe", 234], ["plant", 398], ["prop_bookshelf", 580], ["plant", 608]],
    testing: [["prop_checklist", 140], ["floor_testing", 180], ["prop_cone", 236], ["prop_cone", 398], ["server", 536], ["server", 560], ["prop_checklist", 588]],
    rooftop: [["sofa", 96], ["prop_telescope", 150], ["prop_planter", 186], ["plant", 232], ["plant", 398], ["prop_planter", 492], ["sofa", 540], ["plant", 598]],
  };
  const PALETTE_FLOORS = ["#f3e6c8", "#ffb15a", "#3ee0d0", "#b6f25c", "#d6dee4", "#a8b4be"];

  function builtin() {
    const worldW = 640;
    const worldH = 360;
    const elevX = 292;
    const elevW = 56;
    const floorH = Math.floor((worldH - 36 - 4) / BUILTIN_FLOORS.length);
    const floors = BUILTIN_FLOORS.map((def, i) => {
      const bottom = worldH - 2 - i * floorH;
      const top = bottom - floorH;
      return { ...def, kind: def.id, index: i, top, bottom, floorH, backY: bottom - 18, frontY: bottom - 7 };
    });
    const desks = [];
    BUILTIN_FLOORS.forEach((def, i) => {
      const leftCount = Math.ceil(def.desks / 2);
      for (let d = 0; d < def.desks; d += 1) {
        const leftSide = d < leftCount;
        const slot = leftSide ? d : d - leftCount;
        const x = leftSide ? 32 + slot * 50 : 426 + slot * 50;
        desks.push({ id: `${def.id}-${d}`, dept: def.id, floor: i, x, y: floors[i].bottom - 10 });
      }
    });
    const dressing = {};
    for (const floor of floors) dressing[floor.id] = (BUILTIN_DRESSING[floor.id] || []).map(([name, x]) => [name, x]);
    return {
      source: "builtin",
      worldW, worldH,
      lift: { x: elevX, w: elevW },
      floors, desks, dressing,
      coffee: floors.map(() => [{ x: 266, side: "left", walkTo: 250 }, { x: 354, side: "right", walkTo: 388 }]),
      signs: floors.map((floor) => [elevX - 76, elevX + elevW + 4].map((x) => ({ x, y: floor.top + 3, text: floor.label }))),
      lamps: floors.map(() => [72, 190, 440, 580]),
      windows: floors.map((floor) => (floor.index % 2 ? [84, 476] : [134, 526])),
      landings: { left: elevX - 22, right: elevX + elevW + 22 },
      limits: { leftMin: 36, leftMax: elevX - 28, rightMin: elevX + elevW + 28, rightMax: worldW - 40 },
      exitX: -20,
      entry: 0, // the floor bots arrive on and leave from
      keepClear: [],
      bots: "normal", // or "small", about two thirds the size
      trim: 0, // world rows that may fall off the top and bottom edge when that lets a bigger zoom fit
      tiles: [],
      warnings: [],
    };
  }

  const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  const str = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);

  function fieldsOf(entity) {
    const out = {};
    for (const field of entity.fieldInstances || []) out[field.__identifier] = field.__value;
    return out;
  }

  // Top-left corner of an entity, whatever its pivot.
  function topLeft(entity) {
    const pivot = entity.__pivot || [0, 0];
    return [entity.px[0] - (pivot[0] || 0) * entity.width, entity.px[1] - (pivot[1] || 0) * entity.height];
  }

  function fail(message) {
    throw new Error(message);
  }

  /* project: the parsed .ldtk JSON.
     external: optional { "<externalRelPath>": parsed level JSON } for projects saved with separate level files. */
  function read(project, external = {}) {
    const warnings = [];
    if (!project || typeof project !== "object") fail("the map isn't an LDtk project");
    if (!Array.isArray(project.levels)) fail("the map has no levels list");
    let level = project.levels[0];
    if (!level) fail("the map has no levels");
    if (!level.layerInstances && level.externalRelPath) {
      level = { ...level, ...(external[level.externalRelPath] || {}) };
      if (!level.layerInstances) fail(`the level is saved in a separate file (${level.externalRelPath}) that couldn't be read`);
    }
    const layers = level.layerInstances || [];
    if (!layers.length) fail("the level has no layers");
    const worldW = num(level.pxWid) || 640;
    const worldH = num(level.pxHei) || 360;

    const entities = [];
    for (const layer of layers) for (const entity of layer.entityInstances || []) entities.push(entity);
    const of = (name) => entities.filter((entity) => entity.__identifier === name);
    const base = builtin();

    // ---- floors ----
    const floorEntities = of("Floor");
    if (!floorEntities.length) fail("the map has no Floor entities");
    let floors = floorEntities.map((entity, order) => {
      const f = fieldsOf(entity);
      const [x, y] = topLeft(entity);
      const id = str(f.id) || `floor${order}`;
      return {
        id, x, top: y, height: entity.height,
        index: num(f.index),
        label: str(f.label), title: str(f.title), color: str(f.color),
        backLane: num(f.backLane), frontLane: num(f.frontLane),
      };
    });
    // index 0 is the bottom floor. Without index, the lowest Floor on screen is the bottom one.
    floors.sort((a, b) => (a.index != null && b.index != null ? a.index - b.index : b.top - a.top));
    const seen = new Set();
    floors = floors.filter((floor) => {
      if (seen.has(floor.id)) {
        warnings.push(`two Floor entities share the id "${floor.id}"; the second one is ignored`);
        return false;
      }
      seen.add(floor.id);
      return true;
    });
    const labels = of("RoomLabel");
    floors.forEach((floor, i) => {
      floor.index = i;
      floor.bottom = floor.top + floor.height;
      floor.floorH = floor.height;
      const label = labels.find((entity) => str(fieldsOf(entity).floor) === floor.id && str(fieldsOf(entity).text));
      floor.label = floor.label || (label && str(fieldsOf(label).text)) || floor.id.toUpperCase();
      floor.title = floor.title || floor.label.charAt(0) + floor.label.slice(1).toLowerCase();
      floor.color = floor.color || PALETTE_FLOORS[i % PALETTE_FLOORS.length];
      floor.kind = floor.id;
    });
    const floorIndex = (name) => floors.findIndex((floor) => floor.id === name);
    // Which floor a point or a "floor" field belongs to.
    const floorOfEntity = (entity) => {
      const named = fieldsOf(entity).floor;
      if (typeof named === "string" && named.trim()) {
        const byId = floorIndex(named.trim());
        if (byId >= 0) return byId;
      } else if (Number.isInteger(named) && named >= 0 && named < floors.length) {
        return named;
      }
      const [, y] = topLeft(entity);
      const middle = y + entity.height / 2;
      const inside = floors.findIndex((floor) => middle >= floor.top && middle <= floor.bottom + 1);
      if (inside >= 0) return inside;
      let best = 0;
      floors.forEach((floor, i) => {
        if (Math.abs(middle - floor.bottom) < Math.abs(middle - floors[best].bottom)) best = i;
      });
      return best;
    };

    // ---- lift ----
    const liftEntity = of("Lift")[0];
    const lift = liftEntity ? { x: topLeft(liftEntity)[0], w: liftEntity.width } : { x: base.lift.x, w: base.lift.w };
    if (!liftEntity) warnings.push("no Lift entity; using the built-in lift position");
    if (of("Lift").length > 1) warnings.push("more than one Lift entity; using the first");
    const centre = lift.x + lift.w / 2;

    // ---- lanes ----
    const walk = layers.find((layer) => layer.__identifier === "Walkable" && layer.__type === "IntGrid");
    const gridLane = (floor, value) => {
      if (!walk || !Array.isArray(walk.intGridCsv)) return null;
      const g = walk.__gridSize || 16;
      const rows = {};
      walk.intGridCsv.forEach((cell, i) => {
        if (cell !== value) return;
        const y = Math.floor(i / walk.__cWid) * g + g / 2;
        if (y >= floor.top && y <= floor.bottom) rows[y] = (rows[y] || 0) + 1;
      });
      const best = Object.entries(rows).sort((a, b) => b[1] - a[1])[0];
      return best ? Number(best[0]) : null;
    };
    for (const floor of floors) {
      floor.backY = floor.backLane != null ? floor.bottom - floor.backLane : gridLane(floor, 2) ?? floor.bottom - 18;
      floor.frontY = floor.frontLane != null ? floor.bottom - floor.frontLane : gridLane(floor, 1) ?? floor.bottom - 7;
      delete floor.x;
      delete floor.height;
      delete floor.backLane;
      delete floor.frontLane;
    }

    // ---- desks ----
    const deskEntities = of("Desk");
    const desks = [];
    const ids = new Set();
    const perFloorCount = floors.map(() => 0);
    const sortedDesks = deskEntities.map((entity) => ({ entity, floor: floorOfEntity(entity), x: topLeft(entity)[0], y: topLeft(entity)[1] }))
      .sort((a, b) => a.floor - b.floor || a.x - b.x);
    for (const { entity, floor, x, y } of sortedDesks) {
      const id = str(fieldsOf(entity).id) || `${floors[floor].id}-${perFloorCount[floor]}`;
      perFloorCount[floor] += 1;
      if (ids.has(id)) {
        warnings.push(`two Desk entities share the id "${id}"; the second one is ignored`);
        continue;
      }
      ids.add(id);
      // The office measures a desk from its standing line, 16 px below the top of the 20 px desk front.
      desks.push({ id, dept: floors[floor].id, floor, x, y: y + 16 });
    }
    if (!desks.length) fail("the map has no Desk entities");

    // ---- landings, limits, exit ----
    const landings = { left: lift.x - 22, right: lift.x + lift.w + 22 };
    for (const entity of of("LiftLanding")) {
      const side = str(fieldsOf(entity).side);
      const x = entity.px[0];
      if (side === "Left" || (!side && x < centre)) landings.left = x;
      else landings.right = x;
    }
    const limits = {
      leftMin: 36,
      leftMax: lift.x - 28,
      rightMin: lift.x + lift.w + 28,
      rightMax: worldW - 40,
    };
    const exit = of("Exit")[0];
    const exitX = exit ? exit.px[0] : -20;
    // The street floor: where BotSpawn (or Exit) is, else the lobby, else the bottom floor.
    const door = of("BotSpawn")[0] || exit;
    const entry = door ? floorOfEntity(door) : Math.max(0, floorIndex("lobby"));

    // ---- decorations ----
    const props = of("Prop");
    const dressing = {};
    for (const floor of floors) dressing[floor.id] = [];
    if (props.length) {
      for (const entity of props) {
        const sprite = str(fieldsOf(entity).sprite);
        if (!sprite) {
          warnings.push("a Prop entity has no sprite name; skipped");
          continue;
        }
        // Props stand 13 px above the floor's bottom edge, unless the map moved them up or down.
        const floor = floors[floorOfEntity(entity)];
        const [x, y] = topLeft(entity);
        const lower = y + entity.height - (floor.bottom - 13);
        dressing[floor.id].push(lower ? [sprite, x, lower] : [sprite, x]);
      }
    } else {
      for (const floor of floors) dressing[floor.id] = (BUILTIN_DRESSING[floor.id] || []).map(([name, x]) => [name, x]);
    }

    const coffeeEntities = of("CoffeeSpot");
    const coffee = floors.map(() => []);
    if (coffeeEntities.length) {
      for (const entity of coffeeEntities) {
        const f = fieldsOf(entity);
        const [x, y] = topLeft(entity);
        const floor = floorOfEntity(entity);
        const lower = y + entity.height - (floors[floor].bottom - 13);
        const side = f.side === "Left" ? "left" : f.side === "Right" ? "right" : x + entity.width / 2 < centre ? "left" : "right";
        coffee[floor].push({ x, side, walkTo: num(f.walkTo) ?? (side === "left" ? 250 : 388), ...(lower ? { lower } : {}) });
      }
    } else {
      floors.forEach((_, i) => { coffee[i] = [{ x: 266, side: "left", walkTo: 250 }, { x: 354, side: "right", walkTo: 388 }]; });
    }

    const signs = floors.map(() => []);
    if (labels.length) {
      for (const entity of labels) {
        const [x, y] = topLeft(entity);
        const floor = floorOfEntity(entity);
        signs[floor].push({ x, y, text: str(fieldsOf(entity).text) || floors[floor].label });
      }
    } else {
      floors.forEach((floor, i) => { signs[i] = [lift.x - 76, lift.x + lift.w + 4].map((x) => ({ x, y: floor.top + 3, text: floor.label })); });
    }

    const lampEntities = of("Lamp");
    const lamps = floors.map(() => []);
    if (lampEntities.length) {
      for (const entity of lampEntities) lamps[floorOfEntity(entity)].push(topLeft(entity)[0]);
    } else {
      floors.forEach((_, i) => { lamps[i] = [72, 190, 440, 580]; });
    }

    const windowEntities = of("Window");
    const windows = floors.map(() => []);
    if (windowEntities.length) {
      for (const entity of windowEntities) windows[floorOfEntity(entity)].push(topLeft(entity)[0]);
    } else {
      floors.forEach((floor, i) => { windows[i] = floor.index % 2 ? [84, 476] : [134, 526]; });
    }

    // The glass of each window, for maps that draw the frames with their own tiles.
    const glass = windowEntities.map((entity) => ({ floor: floorOfEntity(entity), x: topLeft(entity)[0], y: topLeft(entity)[1], w: entity.width, h: entity.height }));

    const keepClear = of("KeepClear").map((entity) => ({ floor: floorOfEntity(entity), x: topLeft(entity)[0], y: topLeft(entity)[1], w: entity.width, h: entity.height }));

    // Tile layers with tiles, back to front, for drawing the map's own art. A tile whose custom data in LDtk says
    // "anim <frames> <fps> <step>" plays that many frames, each one <step> tiles further right in the tileset.
    const tilesets = new Map((project.defs?.tilesets || []).map((set) => [set.uid, set]));
    const anims = (uid) => Object.fromEntries((tilesets.get(uid)?.customData || []).flatMap(({ tileId, data }) => {
      const found = /^\s*anim\s+(\d+)\s+([\d.]+)(?:\s+(\d+))?/.exec(data || "");
      return found && Number(found[1]) > 1 ? [[tileId, { frames: Number(found[1]), fps: Number(found[2]), step: Number(found[3] || 1) }]] : [];
    }));
    const tiles = layers.filter((layer) => layer.__type === "Tiles" && layer.visible !== false && (layer.gridTiles || []).length)
      .map((layer) => ({ name: layer.__identifier, tileset: layer.__tilesetRelPath, size: tilesets.get(layer.__tilesetDefUid)?.tileGridSize || layer.__gridSize, opacity: num(layer.__opacity) ?? 1, offsetX: layer.__pxTotalOffsetX || 0, offsetY: layer.__pxTotalOffsetY || 0, anims: anims(layer.__tilesetDefUid), tiles: layer.gridTiles }))
      .reverse();

    const settings = fieldsOf(level);
    return {
      bots: settings.botSize === "small" ? "small" : "normal", trim: Math.max(0, num(settings.edgeTrim) ?? 0),
      source: "ldtk", worldW, worldH, lift,
      floors: floors.map((floor) => ({ id: floor.id, label: floor.label, title: floor.title, color: floor.color, kind: floor.kind, index: floor.index, top: floor.top, bottom: floor.bottom, floorH: floor.floorH, backY: floor.backY, frontY: floor.frontY, desks: desks.filter((desk) => desk.floor === floor.index).length })),
      desks, dressing, coffee, signs, lamps, windows, landings, limits, exitX, entry, glass, keepClear, tiles, warnings,
    };
  }

  globalThis.BotWorldMap = { read, builtin };
})();
