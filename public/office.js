/* Living pixel office. Composited back to front on a 640x360 world. */
(function () {
  // The office layout: the built-in one, or the one read from an LDtk map (public/map.js).
  let MAP = window.BotWorldMap.builtin();
  let WORLD_W = MAP.worldW;
  let WORLD_H = MAP.worldH;
  let ELEV_X = MAP.lift.x;
  let ELEV_W = MAP.lift.w;

  const C = {
    ink: "#070b14",
    navy: "#0d1524",
    wall: "#152033",
    panel: "#1e2d44",
    edge: "#314560",
    lime: "#b6f25c",
    limeDim: "#7bcf3a",
    cyan: "#3ee0d0",
    cyanDim: "#1aa89c",
    lamp: "#ffb15a",
    lampDim: "#e0893a",
    cream: "#f3e6c8",
    wood: "#8c5c38",
    woodDark: "#5a3a24",
    white: "#f4f7f2",
    shell: "#a8b4be",
  };

  const { FLOORS } = window.BotWorldRoles;
  let FLOOR_DEFS = FLOORS.map((floor) => ({ ...floor, kind: floor.id }));
  const SEAT = 14; // where a bot sits, from the left edge of its desk

  // For a bot the page hasn't described yet.
  const PLAIN_LOOKS = ["white", "lime", "cyan", "orange", "cream", "grey", "navy", "wood"];
  const PLAIN_COLORS = { white: "#d6dee4", lime: "#b6f25c", cyan: "#3ee0d0", orange: "#ffb15a", cream: "#f3e6c8", grey: "#a8b4be", navy: "#4a6280", wood: "#8c5c38" };
  const SMALL_TALK = ["ping", "brb", "on it", "coffee?", "nice"];

  const office = {
    canvas: null,
    ctx: null,
    atlas: null,
    meta: null,
    ready: false,
    models: [],
    bots: new Map(),
    floors: [],
    desks: [],
    elevator: { floor: 0, y: 0, target: 0, door: 1, rider: null, queue: [], phase: "idle" },
    time: 0,
    last: 0,
    raf: 0,
    scale: 2,
    ox: 0,
    oy: 0,
    generating: null,
    jobs: {}, // model -> { status: "working" | "done" | "failed", title }
    jobSeen: {},
    liveTok: 0,
    onSelect: null,
    stars: [],
    art: null,
    staff: {},
    hover: null,
    tags: [],
    onHover: null,
    onVacant: null,
    sparkles: [],
    wasGenerating: null,
    seeded: false,
    lights: null,
    tiles: null, // the map's own tile art, when it has some and it loaded
  };

  const { hashString } = window.BotWorldRoles;

  function frame(name) {
    return office.meta?.frames?.[name] || null;
  }

  function drawSprite(ctx, name, x, y) {
    office.art?.draw(ctx, name, x, y);
  }

  // Stands something on the floor, on the line just in front of the wall.
  function stand(ctx, floor, name, x, lower = 0) {
    const item = frame(name);
    if (item) drawSprite(ctx, name, x, floor.bottom - 13 - item.h + lower);
  }

  function pixelText(ctx, value, x, y, color, font = "ui") {
    if (office.art?.canSpell(value, font)) {
      office.art.text(ctx, value, x, y, color, font);
      return;
    }
    ctx.font = font === "ui" ? "7px Outfit, sans-serif" : "5px Outfit, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = color;
    ctx.fillText(value, x, y + 6);
  }

  function textWidth(value, font = "ui") {
    if (office.art?.canSpell(value, font)) return office.art.textWidth(value, font);
    return Math.ceil([...value].length * (font === "ui" ? 4.4 : 3.4));
  }





  function defaultLook(model) {
    const hash = hashString(model);
    return { shell: PLAIN_LOOKS[hash % PLAIN_LOOKS.length], top: "sprout", face: "happy_cyan", accessory: "none", lead: false, sizeClass: "m", sizeLabel: "", color: "#d6dee4" };
  }

  function describe(bot) {
    const person = office.staff[bot.model];
    bot.look = person?.look || defaultLook(bot.model);
    bot.name = person?.name || String(bot.model);
    bot.shortName = person?.shortName || bot.name;
    bot.plate = person?.plate || "";
    bot.chatter = person?.chatter || SMALL_TALK;
  }

  function say(bot, words, seconds) {
    bot.bubble = words;
    bot.bubbleTime = seconds;
  }

  const seatX = (desk) => desk.x + SEAT;
  const small = () => MAP.bots === "small";
  // Where a bot walks when it is going somewhere: small ones go behind the desks.
  const aisle = () => (small() ? "back" : "front");
  const seatY = (desk) => desk.y - (small() ? 11 : 8); // small bots sit a little higher, to see over the desk
  const botArt = (bot, pose, expr) => office.art[small() ? "smallBot" : "bot"](bot.look, pose, expr, bot.leaving ? "box" : "");
  const ownerOf = (desk) => [...office.bots.values()].find((bot) => bot.desk === desk && !bot.leaving);

  function botAnim(bot) {
    if (bot.anim === "walk_l" || bot.anim === "walk_r") return bot.facing < 0 ? "walk_l" : "walk_r";
    return bot.anim;
  }



  function drawPlainBot(ctx, bot) {
    const x = Math.round(bot.x);
    const y = Math.round(bot.y);
    rect(ctx, x - 7, y - 30, 14, 12, PLAIN_COLORS[bot.look.shell]);
    rect(ctx, x - 5, y - 27, 10, 5, C.ink);
    rect(ctx, x - 3, y - 26, 2, 2, C.cyan);
    rect(ctx, x + 1, y - 26, 2, 2, C.cyan);
    rect(ctx, x - 6, y - 17, 12, 13, PLAIN_COLORS[bot.look.shell]);
    rect(ctx, x - 5, y - 4, 3, 4, C.shell);
    rect(ctx, x + 2, y - 4, 3, 4, C.shell);
  }

  function botPose(bot) {
    const anim = botAnim(bot);
    const count = { idle: 4, walk_r: 6, walk_l: 6, sit: 4, think: 4, carry: 4, ride: 2, wave: 4 }[anim] || 4;
    return `${anim}_${Math.floor(bot.animTime * (anim === "idle" || anim === "sit" ? 4 : 8)) % count}`;
  }

  function drawBot(ctx, bot) {
    if (!office.art) {
      drawPlainBot(ctx, bot);
      return;
    }
    let expr = "idle";
    if (office.generating === bot.model) expr = Math.floor(office.time * 5) % 3 ? "talk" : "idle";
    else if (bot.anim === "think" || bot.state === "think") expr = "think";
    else if ((office.time + bot.phase * 0.7) % 3.6 < 0.16) expr = "blink";
    const made = botArt(bot, botPose(bot), expr);
    // A shadow where the feet meet the floor.
    if (small() && !["desk", "think", "riding"].includes(bot.state)) rect(ctx, Math.round(bot.x) - 7, Math.round(bot.y), 14, 2, "rgba(7,11,20,0.5)");
    ctx.drawImage(made.canvas, Math.round(bot.x) + made.x, Math.round(bot.y) + made.y);
  }

  // Every floor of the map, always. The building used to change height with the model count, which
  // reset the elevator and stranded whoever was riding or waiting.
  function layout() {
    FLOOR_DEFS = FLOORS.map((floor) => ({ ...floor, kind: floor.id }));
    office.floors = MAP.floors.map((floor) => ({ ...floor }));
    office.desks = MAP.desks.map((desk) => ({ ...desk }));
    office.elevator.floor = MAP.entry;
    office.elevator.y = floorAt(MAP.entry).frontY;
  }

  function floorAt(index) {
    return office.floors[index] || office.floors[0];
  }

  // The desk the page has on file, or for an undescribed bot the first one nobody has.
  function deskFor(model) {
    const wanted = office.staff[model]?.desk;
    const listed = wanted && office.desks.find((desk) => desk.id === wanted);
    if (listed) return listed;
    const current = office.bots.get(model)?.desk;
    if (current) return current;
    return office.desks.find((desk) => !ownerOf(desk)) || office.desks[office.desks.length - 1];
  }

  function onLeft(x) {
    return x < ELEV_X + ELEV_W / 2;
  }

  function landingX(bot, slot = 0) {
    const left = bot.boardLeft ?? bot.exitLeft ?? onLeft(bot.desk?.x ?? bot.x);
    // A very long queue bunches up at the end of the wing instead of going through the wall.
    const gap = small() ? 28 : 16; // room for their name tags
    return left ? Math.max(MAP.limits.leftMin, MAP.landings.left - slot * gap) : Math.min(MAP.limits.rightMax, MAP.landings.right + slot * gap);
  }

  function sameSideTarget(bot, x) {
    if (onLeft(bot.x)) return Math.max(MAP.limits.leftMin, Math.min(x, MAP.limits.leftMax));
    return Math.min(MAP.limits.rightMax, Math.max(x, MAP.limits.rightMin));
  }

  // A bot whose model was removed: down to the lobby, then out of the left door. Safe to call in any state.
  function startLeaving(bot) {
    bot.leaving = true;
    bot.carry = false;
    if (bot.state === "riding" || bot.state === "wait-elevator") {
      bot.next = "exit";
      bot.destFloor = MAP.entry;
      bot.exitLeft = true;
    } else if (bot.floor === MAP.entry && onLeft(bot.x)) {
      walkOut(bot);
    } else {
      rideTo(bot, MAP.entry, "exit");
    }
  }

  function walkOut(bot) {
    bot.state = "exit";
    bot.next = null;
    bot.lane = "front";
    bot.targetX = MAP.exitX;
  }

  // The model came back before its bot was out of the door.
  function stopLeaving(bot) {
    bot.leaving = false;
    if (bot.state === "riding" || bot.state === "wait-elevator") {
      bot.next = "arrive-exit";
      bot.destFloor = bot.desk.floor;
      bot.exitLeft = onLeft(bot.desk.x);
    } else {
      bot.state = "return";
      bot.lane = aisle();
      bot.targetX = seatX(bot.desk);
    }
  }

  function rideTo(bot, floor, next) {
    // Heading for the lift again, so an older place in the queue no longer counts.
    office.elevator.queue = office.elevator.queue.filter((item) => item !== bot);
    bot.state = "to-elevator";
    bot.next = next;
    bot.destFloor = floor;
    bot.boardLeft = onLeft(bot.x);
    bot.exitLeft = next === "exit" || (next === "visit" ? bot.boardLeft : onLeft(bot.desk?.x ?? bot.x));
    bot.lane = aisle();
    bot.targetX = landingX(bot);
  }

  function ensureBot(model, arriving) {
    let bot = office.bots.get(model);
    const desk = deskFor(model);
    const hash = hashString(model);
    if (!bot) {
      bot = {
        model,
        phase: hash % 10,
        x: arriving ? landingX({ desk, x: desk.x }) : seatX(desk),
        y: arriving ? floorAt(MAP.entry).frontY : seatY(desk),
        floor: arriving ? MAP.entry : desk.floor,
        desk,
        anim: arriving ? "idle" : "sit",
        animTime: 0,
        state: arriving ? "arrive" : "desk",
        facing: 1,
        timer: 2 + (hash % 50) / 10,
        targetX: seatX(desk),
        lane: "front",
        bubble: "",
        bubbleTime: 0,
      };
      office.bots.set(model, bot);
      describe(bot);
      if (arriving) {
        rideTo(bot, desk.floor, "arrive-exit");
        bot.isNew = true;
        say(bot, "hi, I'm new!", 5);
      }
    } else {
      describe(bot);
      const moved = bot.desk !== desk;
      bot.desk = desk;
      if (bot.leaving) stopLeaving(bot);
      // Given another desk: get up and walk there.
      if (moved && (bot.state === "desk" || bot.state === "think")) {
        bot.state = "return";
        bot.lane = aisle();
        bot.targetX = seatX(desk);
      }
      if (bot.state === "desk" && office.generating !== model) {
        bot.floor = desk.floor;
        bot.x = seatX(desk);
        bot.y = seatY(desk);
        bot.lane = "front";
      }
    }
    return bot;
  }

  function sparkle(bot) {
    for (let i = 0; i < 6; i += 1) {
      office.sparkles.push({ x: bot.x + (i - 3) * 4, y: bot.y - (small() ? 20 : 30) - (i % 3) * 3, life: 0.7, frame: i % 4 });
    }
  }

  function shortTitle(title) {
    const text = String(title || "").replace(/\s+/g, " ").trim();
    return text.length > 22 ? `${text.slice(0, 21)}…` : text;
  }

  // Tasks being worked on: the bot sits at its desk with a "Working on" bubble, then says "Finished".
  function syncJobs(list) {
    const jobs = {};
    for (const job of list) if (job?.bot) jobs[job.bot] = job;
    for (const [model, job] of Object.entries(jobs)) {
      const before = office.jobSeen[model];
      const bot = office.bots.get(model);
      if (job.status === "working") {
        if (bot && (bot.bubbleTime <= 0 || !/^Working on/.test(bot.bubble))) say(bot, `Working on: ${shortTitle(job.title)}`, 4);
      } else if (before?.status === "working" && before.title === job.title && bot) {
        say(bot, job.status === "done" ? "Finished!" : "That didn't work", 5);
        if (job.status === "done") sparkle(bot);
      }
    }
    office.jobs = jobs;
    office.jobSeen = Object.fromEntries(Object.entries(jobs).map(([model, job]) => [model, { status: job.status, title: job.title }]));
  }

  function sync(payload) {
    const models = payload.models || [];
    office.generating = payload.generating || null;
    office.liveTok = payload.liveTok || 0;
    syncJobs(payload.jobs || []);
    office.staff = payload.staff || {};
    if (office.wasGenerating && !office.generating) {
      const bot = office.bots.get(office.wasGenerating);
      if (bot) {
        sparkle(bot);
      }
    }
    office.wasGenerating = office.generating;
    if (!office.floors.length) layout();
    const previous = new Set(office.bots.keys());
    const placed = office.seeded;
    models.forEach((model) => {
      const name = model.name || model;
      ensureBot(name, placed && !previous.has(name));
      previous.delete(name);
    });
    if (models.length) office.seeded = true;
    office.models = models;
    resize();
    for (const gone of previous) {
      const bot = office.bots.get(gone);
      if (bot && !bot.leaving) startLeaving(bot);
    }
  }

  // Where a bot walks for coffee: the walkTo of the coffee spot on its wing, on its floor.
  function coffeeWalkTo(bot) {
    const left = onLeft(bot.x);
    const spots = MAP.coffee[bot.floor] || [];
    const spot = spots.find((item) => (item.side === "left") === left);
    return spot ? spot.walkTo : left ? 250 : 388;
  }

  // No coffee on this wing: the nearest spot in the building, or null when this wing has one (or nobody has).
  function coffeeElsewhere(bot) {
    const side = onLeft(bot.x) ? "left" : "right";
    if ((MAP.coffee[bot.floor] || []).some((spot) => spot.side === side)) return null;
    let best = null;
    MAP.coffee.forEach((spots, floor) => {
      for (const spot of spots) {
        const far = Math.abs(floor - bot.floor);
        if (far && (!best || far < best.far)) best = { floor, spot, far };
      }
    });
    return best;
  }

  // How much further the lift travels than in the five-floor office. A taller building gets a faster lift.
  function liftPace() {
    return Math.max(1, (office.floors[0].frontY - office.floors[office.floors.length - 1].frontY) / 256);
  }

  function chooseIdle(bot) {
    const roll = Math.random();
    // In a tall building nobody joins a busy lift queue just for a visit or a coffee.
    const packed = liftPace() > 1 && office.elevator.queue.length > 1;
    const trip = roll < 0.32 ? false : roll < 0.52 ? Boolean(coffeeElsewhere(bot)) : roll < 0.74;
    if (roll < 0.32 || (packed && trip)) {
      bot.state = "wander";
      bot.lane = "back";
      bot.targetX = onLeft(bot.x)
        ? MAP.limits.leftMin + 4 + Math.random() * (MAP.limits.leftMax - MAP.limits.leftMin - 28)
        : MAP.limits.rightMin + 14 + Math.random() * (MAP.limits.rightMax - MAP.limits.rightMin - 24);
    } else if (roll < 0.52) {
      const away = coffeeElsewhere(bot);
      if (away) {
        rideTo(bot, away.floor, "coffee");
        bot.exitLeft = away.spot.side === "left";
        return;
      }
      bot.state = "coffee";
      bot.lane = "back";
      bot.targetX = sameSideTarget(bot, coffeeWalkTo(bot));
    } else if (roll < 0.74 && office.floors.length > 1) {
      let dest = Math.floor(Math.random() * office.floors.length);
      if (dest === bot.floor) dest = (dest + 1) % office.floors.length;
      rideTo(bot, dest, "visit");
    } else {
      bot.state = "think";
      bot.anim = "think";
      bot.timer = 1.6;
    }
  }

  function updateBot(bot, dt) {
    bot.animTime += dt;
    if (bot.bubbleTime > 0) bot.bubbleTime -= dt;
    const floor = floorAt(bot.floor);
    const busy = (office.generating === bot.model || office.jobs[bot.model]?.status === "working") && !bot.leaving;
    // Leavers step along, so the whole trip from any desk takes about 15 seconds.
    const speed = (bot.leaving ? 64 : 32) * (WORLD_W > 800 ? 1.25 : 1); // a little brisker in a wide building

    if (busy) {
      if (bot.state === "riding" || bot.state === "wait-elevator" || bot.state === "to-elevator") {
        bot.next = "arrive-exit";
        if (bot.state !== "riding") bot.destFloor = bot.desk.floor;
      } else if (bot.floor !== bot.desk.floor) {
        rideTo(bot, bot.desk.floor, "arrive-exit");
      } else if (bot.state !== "desk") {
        bot.state = "return";
        bot.lane = aisle();
        bot.targetX = seatX(bot.desk);
      }
      if (bot.state === "desk") {
        bot.anim = "sit";
        bot.floor = bot.desk.floor;
        bot.x = seatX(bot.desk);
        bot.y = seatY(bot.desk);
        bot.lane = "seat";
        return;
      }
    }

    if (bot.state === "desk") {
      bot.anim = "sit";
      bot.timer -= dt;
      if (bot.timer <= 0 && !busy) chooseIdle(bot);
      return;
    }
    if (bot.state === "think") {
      bot.anim = "think";
      bot.timer -= dt;
      if (bot.timer <= 0) {
        bot.state = "desk";
        bot.timer = 2 + Math.random() * 3;
      }
      return;
    }
    if (bot.state === "wave" || bot.state === "chat") {
      bot.anim = bot.state === "wave" ? "wave" : "idle";
      bot.timer -= dt;
      if (bot.timer <= 0) {
        bot.state = "return";
        bot.lane = aisle();
        bot.targetX = seatX(bot.desk);
      }
      return;
    }
    if (bot.state === "coffee-wait") {
      bot.anim = "idle";
      bot.timer -= dt;
      if (bot.timer <= 0) {
        bot.carry = true;
        if (bot.floor !== bot.desk.floor) {
          rideTo(bot, bot.desk.floor, "arrive-exit");
          return;
        }
        bot.state = "return";
        bot.lane = aisle();
        bot.targetX = seatX(bot.desk);
      }
      return;
    }
    if (bot.state === "riding" || bot.state === "wait-elevator") {
      bot.anim = bot.state === "riding" ? "ride" : "idle";
      if (bot.state === "riding") {
        bot.x = ELEV_X + ELEV_W / 2;
        bot.y = office.elevator.y;
        bot.floor = office.elevator.floor;
      } else {
        bot.lane = "front";
        bot.y = floorAt(bot.floor).frontY;
      }
      return;
    }

    // Before the generic walking code, which would snap the bot to its target and never let it out.
    if (bot.state === "exit") {
      bot.y = small() ? floor.backY : floor.frontY;
      if (small()) bot.lane = "back";
      bot.facing = -1;
      bot.anim = "walk_l";
      bot.x -= speed * dt;
      if (bot.x <= bot.targetX) office.bots.delete(bot.model);
      return;
    }

    if (bot.targetX != null && onLeft(bot.x) !== onLeft(bot.targetX) && bot.state !== "riding") {
      rideTo(bot, bot.floor, "arrive-exit");
      return;
    }
    const dx = bot.targetX - bot.x;
    if (small()) {
      // Small bots walk behind the desks, so nobody stands in front of a name plate, and step forward by the lift.
      const byLift = Math.abs(bot.x - (ELEV_X + ELEV_W / 2)) < ELEV_W / 2 + 40;
      bot.lane = byLift && ["to-elevator", "return", "arrive-exit"].includes(bot.state) ? "front" : "back";
      const laneY = bot.lane === "back" ? floor.backY : floor.frontY;
      bot.y += Math.max(-24 * dt, Math.min(24 * dt, laneY - bot.y));
    } else bot.y = bot.lane === "back" ? floor.backY : floor.frontY;
    if (Math.abs(dx) > 1.2) {
      bot.facing = dx > 0 ? 1 : -1;
      bot.anim = bot.carry ? "carry" : bot.facing > 0 ? "walk_r" : "walk_l";
      bot.x += Math.sign(dx) * Math.min(speed * dt, Math.abs(dx)); // never step past the target
      return;
    }
    bot.x = bot.targetX;

    if (bot.state === "to-elevator") {
      const { queue } = office.elevator;
      const slot = queue.filter((item) => item !== bot && item.floor === bot.floor).length;
      bot.x = landingX(bot, slot);
      bot.targetX = bot.x;
      if (!queue.includes(bot)) queue.push(bot);
      bot.state = "wait-elevator";
      bot.anim = "idle";
      bot.lane = "front";
      return;
    }
    if (bot.state === "wander") {
      bot.state = "wave";
      bot.timer = 1.1;
      if (Math.random() < 0.4 && !office.generating) say(bot, bot.chatter[Math.floor(Math.random() * bot.chatter.length)], 2.2);
      return;
    }
    if (bot.state === "coffee") {
      bot.state = "coffee-wait";
      bot.timer = 1.5;
      return;
    }
    if (bot.state === "visit") {
      const other = [...office.bots.values()].find((item) => item !== bot && item.floor === bot.floor && item.state === "desk");
      bot.state = "chat";
      bot.timer = 2;
      if (!office.generating) {
        say(bot, bot.chatter[Math.floor(Math.random() * bot.chatter.length)], 1.9);
        if (other) say(other, "hey", 1.7);
      }
      return;
    }
    if (bot.state === "return" || bot.state === "arrive-exit") {
      if (bot.floor !== bot.desk.floor) {
        rideTo(bot, bot.desk.floor, "arrive-exit");
        return;
      }
      bot.state = "desk";
      bot.anim = "sit";
      bot.carry = false;
      bot.lane = "front";
      bot.y = seatY(bot.desk);
      bot.x = seatX(bot.desk);
      bot.timer = 3 + Math.random() * 4;
      if (bot.isNew) {
        bot.isNew = false;
        sparkle(bot);
        say(bot, "hello team!", 2.5);
      }
    }
  }

  function updateElevator(dt) {
    const elev = office.elevator;
    if (!office.floors.length) return;
    const speed = (elev.rider?.leaving || elev.queue.some((bot) => bot.leaving) ? 92 : 46) * liftPace();
    if (elev.phase === "idle") {
      elev.door = Math.min(1, elev.door + dt * 2.2);
      const next = elev.queue.find((bot) => bot.leaving) || elev.queue.find((bot) => bot.floor === elev.floor) || elev.queue[0];
      if (!next) return;
      if (next.floor !== elev.floor) {
        elev.target = next.floor;
        elev.phase = "close-empty";
        return;
      }
      if (elev.door < 1) return;
      elev.queue = elev.queue.filter((bot) => bot !== next);
      elev.rider = next;
      next.state = "riding";
      next.x = ELEV_X + ELEV_W / 2;
      next.y = elev.y;
      elev.phase = "close";
      return;
    }
    if (elev.phase === "close" || elev.phase === "close-empty") {
      elev.door = Math.max(0, elev.door - dt * 2.6);
      if (elev.door <= 0) {
        if (elev.phase === "close-empty") {
          elev.phase = "move-empty";
        } else {
          elev.target = elev.rider.destFloor;
          elev.phase = "move";
        }
      }
      return;
    }
    if (elev.phase === "move" || elev.phase === "move-empty") {
      const destY = floorAt(elev.target).frontY;
      const dy = destY - elev.y;
      if (Math.abs(dy) > 1) {
        elev.y += Math.sign(dy) * Math.min(speed * dt, Math.abs(dy));
        if (elev.rider) elev.rider.y = elev.y;
        return;
      }
      elev.y = destY;
      elev.floor = elev.target;
      elev.phase = elev.phase === "move-empty" ? "open-empty" : "open";
      return;
    }
    if (elev.phase === "open-empty") {
      elev.door = Math.min(1, elev.door + dt * 2.6);
      if (elev.door >= 1) elev.phase = "idle";
      return;
    }
    if (elev.phase === "open") {
      elev.door = Math.min(1, elev.door + dt * 2.6);
      if (elev.door < 1) return;
      const rider = elev.rider;
      if (rider?.leaving && elev.floor !== MAP.entry) {
        elev.phase = "close"; // let go mid-ride: carry on down to the lobby
        return;
      }
      if (rider) {
        rider.floor = elev.floor;
        rider.y = floorAt(rider.floor).frontY;
        rider.boardLeft = rider.exitLeft ?? onLeft(rider.desk.x);
        rider.x = landingX(rider);
        rider.boardLeft = null;
        rider.lane = "front";
        const next = rider.next || "return";
        if (next === "visit") {
          rider.state = "visit";
          const side = rider.exitLeft ? -1 : 1;
          rider.targetX = sameSideTarget(rider, rider.x + side * 42);
          rider.lane = "back";
        } else if (next === "coffee") {
          rider.state = "coffee";
          rider.lane = "back";
          rider.targetX = sameSideTarget(rider, coffeeWalkTo(rider));
        } else if (next === "exit") {
          walkOut(rider);
        } else {
          rider.state = "return";
          rider.targetX = rider.desk.x + 18;
        }
        elev.rider = null;
      }
      elev.phase = "idle";
    }
  }

  function rect(ctx, x, y, w, h, color) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  function drawCity(ctx, x, y, w, h, scroll, dim) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    const far = Math.floor(office.time * 2 + scroll) % 48;
    const near = Math.floor(office.time * 4 + scroll * 1.6) % 36;
    const base = y + h;
    for (let i = -1; i < 16; i += 1) {
      const bx = x + i * 48 - far;
      const bh = 18 + ((i * 13 + scroll) % 22);
      rect(ctx, bx, base - bh - 8, 30, bh + 10, dim ? "#0c1422" : "#0a1220");
    }
    for (let i = -1; i < 20; i += 1) {
      const bx = x + i * 36 - near;
      const bh = 14 + ((i * 17 + scroll) % 20);
      rect(ctx, bx, base - bh, 22, bh + 4, dim ? "#121b2c" : "#10192a");
      for (let row = 0; row < 3; row += 1) {
        const lit = Math.floor(office.time * 0.7 + i * 3 + row + scroll) % 5 !== 0;
        if (!lit) continue;
        const wy = base - bh + 3 + row * 5;
        if (wy < y + 1 || wy > y + h - 3) continue;
        rect(ctx, bx + 3, wy, 3, 3, (i + row) % 3 === 0 ? C.lamp : C.cyanDim);
        rect(ctx, bx + 12, wy, 3, 3, (i + row) % 2 === 0 ? C.lampDim : "#1a3048");
      }
    }
    ctx.restore();
  }

  // ---- the map's own tiles ----
  /* Layers with tiles are painted once into world-sized pictures: "sky" (Background), "walls" (Walls), "front"
     (FrontProps, over the bots) and "room" (every other layer). Animated tiles are drawn on top, frame by frame. */
  async function loadTiles() {
    office.tiles = null;
    if (!MAP.tiles.length) return;
    const asked = wantedMap();
    const files = [...new Set(MAP.tiles.map((layer) => layer.tileset).filter(Boolean))];
    const pictures = new Map(await Promise.all(files.map((file) => new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve([file, img]);
      img.onerror = () => reject(new Error(`tileset ${file} is missing or damaged`));
      const query = new URLSearchParams(asked ? { map: asked, file } : { file });
      img.src = `/api/map/tiles?${query}`;
    }))));
    const groups = {};
    for (const layer of MAP.tiles) {
      const img = pictures.get(layer.tileset);
      if (!img) continue;
      const name = { Background: "sky", Walls: "walls", FrontProps: "front" }[layer.name] || "room";
      const group = groups[name] || (groups[name] = { canvas: document.createElement("canvas"), moving: [] });
      if (!group.ctx) {
        group.canvas.width = WORLD_W;
        group.canvas.height = WORLD_H;
        group.ctx = group.canvas.getContext("2d");
        if (group.ctx) group.ctx.imageSmoothingEnabled = false;
      }
      for (const tile of layer.tiles) {
        const item = { img, size: layer.size, sx: tile.src[0], sy: tile.src[1], x: tile.px[0] + layer.offsetX, y: tile.px[1] + layer.offsetY, flip: tile.f || 0, alpha: (tile.a ?? 1) * layer.opacity };
        const anim = layer.anims[tile.t];
        if (anim) group.moving.push({ ...item, ...anim });
        else if (group.ctx) drawTile(group.ctx, item, 0);
      }
    }
    const has = (name) => MAP.tiles.some((layer) => layer.name === name);
    // Walls and floors both drawn in the map take the place of the built-in building.
    office.tiles = { groups, sky: has("Background"), shell: has("Walls") && has("Floors") };
  }

  function drawTile(ctx, item, frameIndex) {
    const { img, size, x, y, flip } = item;
    const sx = item.sx + frameIndex * (item.step || 0) * size;
    ctx.globalAlpha = item.alpha;
    if (flip) {
      ctx.save();
      ctx.translate(x + (flip & 1 ? size : 0), y + (flip & 2 ? size : 0));
      ctx.scale(flip & 1 ? -1 : 1, flip & 2 ? -1 : 1);
      ctx.drawImage(img, sx, item.sy, size, size, 0, 0, size, size);
      ctx.restore();
    } else ctx.drawImage(img, sx, item.sy, size, size, x, y, size, size);
    ctx.globalAlpha = 1;
  }

  function drawTiles(ctx, name) {
    const group = office.tiles?.groups[name];
    if (!group) return;
    ctx.drawImage(group.canvas, 0, 0);
    for (const item of group.moving) drawTile(ctx, item, Math.floor(office.time * item.fps) % item.frames);
  }

  // The building from the map's tiles: walls, the city behind the glass, then floors, signs and furniture.
  function drawTileShell(ctx) {
    drawTiles(ctx, "walls");
    for (const pane of MAP.glass) {
      drawCity(ctx, pane.x, pane.y, pane.w, pane.h, pane.floor * 9 + pane.x, true);
      rect(ctx, pane.x + Math.round(pane.w / 3) - 1, pane.y, 1, pane.h, C.panel);
      rect(ctx, pane.x + Math.round((pane.w * 2) / 3), pane.y, 1, pane.h, C.panel);
    }
    drawTiles(ctx, "room");
    for (const floor of office.floors) {
      for (const lx of MAP.lamps[floor.index] || []) {
        rect(ctx, lx, floor.top + 3, 12, 2, C.lamp);
        rect(ctx, lx + 4, floor.top + 5, 4, 2, C.cream);
      }
      const lit = Math.floor(office.time * 3 + floor.index) % 4;
      rect(ctx, ELEV_X + 11, floor.top + 12 + lit * 6, 2, 3, C.lime);
    }
  }

  function drawSky(ctx) {
    if (office.tiles?.sky) {
      rect(ctx, 0, 0, WORLD_W, WORLD_H, "#050814");
      drawStars(ctx);
      drawTiles(ctx, "sky");
      return;
    }
    rect(ctx, 0, 0, WORLD_W, WORLD_H, "#050814");
    rect(ctx, 0, 0, WORLD_W, 28, "#04060e");
    drawStars(ctx);
    rect(ctx, 548, 6, 10, 10, "#f3e6c8");
    rect(ctx, 552, 6, 6, 10, "#050814");
    rect(ctx, 546, 8, 2, 6, "#f3e6c8");
    drawCity(ctx, 0, 8, WORLD_W, 40, 0, false);
  }

  function drawStars(ctx) {
    for (const star of office.stars) {
      const twinkle = 0.25 + 0.75 * Math.abs(Math.sin(office.time * star.s + star.p));
      ctx.fillStyle = star.z > 1 ? `rgba(182,242,92,${(twinkle * 0.8).toFixed(2)})` : `rgba(244,247,242,${twinkle.toFixed(2)})`;
      ctx.fillRect(star.x, star.y, star.z, star.z);
    }
  }

  function drawWindow(ctx, floor, wx) {
    const top = floor.top + 12;
    const height = Math.max(22, Math.min(36, floor.floorH - 36));
    rect(ctx, wx - 2, top - 2, 40, height + 4, C.edge);
    rect(ctx, wx, top, 36, height, "#071018");
    drawCity(ctx, wx, top, 36, height, floor.index * 9 + wx, true);
    rect(ctx, wx + 17, top, 2, height, C.panel);
    rect(ctx, wx, top + Math.floor(height / 2), 36, 2, C.panel);
    const blink = Math.floor(office.time * 1.4 + floor.index + wx) % 6;
    if (blink !== 0) rect(ctx, wx + 4, top + 4, 2, 2, blink % 2 ? C.lamp : C.cyan);
  }

  function drawShell(ctx) {
    if (!office.floors.length) return;
    if (office.tiles?.shell) {
      drawTileShell(ctx);
      return;
    }
    const top = office.floors[office.floors.length - 1].top;
    rect(ctx, 8, top - 8, WORLD_W - 16, 8, C.edge);
    rect(ctx, 10, top - 6, WORLD_W - 20, 3, C.panel);
    for (const floor of office.floors) {
      const wall = floor.kind === "rooftop" ? "#1a3048" : floor.kind === "lobby" ? "#243044" : floor.kind === "testing" ? "#1a2838" : "#1c2c42";
      rect(ctx, 16, floor.top, WORLD_W - 32, floor.bottom - floor.top, wall);
      for (let y = floor.top + 4; y < floor.bottom - 18; y += 16) {
        for (let x = 16; x < WORLD_W - 16; x += 16) {
          if (x > ELEV_X - 16 && x < ELEV_X + ELEV_W) continue;
          drawSprite(ctx, "tile_wall", x, y);
        }
      }
      rect(ctx, 16, floor.top, WORLD_W - 32, 3, "#314560");
      for (const wx of MAP.windows[floor.index] || []) drawWindow(ctx, floor, wx);
      for (const lx of MAP.lamps[floor.index] || []) {
        rect(ctx, lx, floor.top + 3, 12, 2, C.lamp);
        rect(ctx, lx + 4, floor.top + 5, 4, 2, C.cream);
      }
      const floorTile = floor.kind === "lobby" ? "tile_lobby" : "tile_floor";
      for (let x = 16; x < WORLD_W - 16; x += 16) {
        if (x > ELEV_X - 16 && x < ELEV_X + ELEV_W) continue;
        drawSprite(ctx, floorTile, x, floor.bottom - 16);
      }
      rect(ctx, ELEV_X, floor.top, ELEV_W, floor.bottom - floor.top, "#101820");
      rect(ctx, ELEV_X + 2, floor.top, 3, floor.bottom - floor.top, "#4a6280");
      rect(ctx, ELEV_X + ELEV_W - 5, floor.top, 3, floor.bottom - floor.top, "#4a6280");
      rect(ctx, ELEV_X + 15, floor.top, 2, floor.bottom - floor.top, C.lamp);
      rect(ctx, ELEV_X + 27, floor.top, 2, floor.bottom - floor.top, "#3a2a1c");
      rect(ctx, ELEV_X + 8, floor.bottom - 28, 16, 22, "#1a2838");
      const lit = Math.floor(office.time * 3 + floor.index) % 4;
      rect(ctx, ELEV_X + 6, floor.top + 8 + lit * 6, 3, 3, C.lime);
    }
    rect(ctx, 8, top - 8, 8, WORLD_H - top + 8, C.panel);
    rect(ctx, WORLD_W - 16, top - 8, 8, WORLD_H - top + 8, C.panel);
    rect(ctx, 8, WORLD_H - 4, WORLD_W - 16, 4, C.edge);
    // A map with only some tiles (say, furniture) has them drawn over the built-in building.
    drawTiles(ctx, "walls");
    drawTiles(ctx, "room");
  }

  function drawBackProps(ctx) {
    const steam = `steam_${Math.floor(office.time * 6) % 4}`;
    for (const floor of office.floors) {
      for (const [name, x, lower] of MAP.dressing[floor.kind] || []) stand(ctx, floor, name, x, lower);
      for (const { x, lower = 0 } of MAP.coffee[floor.index] || []) {
        stand(ctx, floor, "coffee", x, lower);
        drawSprite(ctx, steam, x + 6, floor.bottom - 55 + lower);
      }
      // Blinking lights, wherever the map put the server wall and the test bench.
      const standing = (name) => (MAP.dressing[floor.kind] || []).find((item) => item[0] === name)?.[1];
      const servers = standing("prop_server_wall");
      const bench = standing("floor_testing");
      if (servers != null) {
        for (let i = 0; i < 4; i += 1) {
          if (Math.floor(office.time * 5 + i * 1.7) % 3) rect(ctx, servers + 13 + (i % 2) * 21, floor.bottom - 50 + i * 6, 2, 1, i % 2 ? C.lime : C.cyan);
        }
      } else if (bench != null) {
        const lit = Math.floor(office.time * 1.5) % 3;
        for (let i = 0; i < 3; i += 1) if (i !== lit) rect(ctx, bench + 33, floor.bottom - 55 + i * 4, 5, 3, ["#5a3a24", "#2e6236", "#152033"][i]);
      }
    }
  }


  function drawNewsroom(ctx) {
    const floor = office.floors.find((item) => item.id === "newsroom");
    if (!floor) return;
    const deskX = 168;
    const deskY = floor.bottom - 28;
    rect(ctx, deskX, deskY, 78, 16, "#6b3f22");
    rect(ctx, deskX + 2, deskY + 2, 74, 5, "#c48a45");
    rect(ctx, deskX + 6, deskY + 9, 18, 6, "#3a2416");
    rect(ctx, deskX + 52, deskY + 9, 18, 6, "#3a2416");
    rect(ctx, deskX + 28, deskY - 10, 22, 10, "#1b2a36");
    rect(ctx, deskX + 30, deskY - 8, 18, 6, "#3ee0d0");
    const signX = 620;
    const signY = floor.top + 16;
    rect(ctx, signX, signY, 54, 16, "#2a0d0d");
    rect(ctx, signX + 2, signY + 2, 50, 12, "#b42323");
    pixelText(ctx, "ON AIR", signX + 8, signY + 5, "#ffe9a8");
  }

  // A sign beside the lift on both wings, hung from the ceiling.
  function drawSigns(ctx) {
    for (const floor of office.floors) {
      for (const sign of MAP.signs[floor.index] || []) {
        // A floor's own sign picture when the text is its usual label; otherwise the text on a plain plate.
        if (office.art && sign.text === floor.label && office.art.has(`sign_${floor.kind}`)) drawSprite(ctx, `sign_${floor.kind}`, sign.x, sign.y);
        else {
          if (office.tiles) for (const chain of [10, 61]) rect(ctx, sign.x + chain, sign.y, 1, 3, C.shell);
          rect(ctx, sign.x + 1, sign.y + 3, 70, 13, C.ink);
          rect(ctx, sign.x + 2, sign.y + 4, 68, 11, floor.color);
          rect(ctx, sign.x + 3, sign.y + 5, 66, 9, C.navy);
          pixelText(ctx, sign.text, sign.x + 36 - Math.floor(textWidth(sign.text) / 2), sign.y + 6, floor.color);
        }
      }
    }
  }

  const SCREENS = { engineering: "code", research: "graph", testing: "check", lobby: "idle", rooftop: "idle", servers: "code", library: "idle" };

  function monitorName(desk) {
    const owner = ownerOf(desk);
    if (!owner) return "screen_vacant";
    if (office.generating === owner.model) return Math.floor(office.time * 6) % 2 ? "screen_code" : `screen_${SCREENS[desk.dept] || "idle"}`;
    return owner.state === "desk" || owner.state === "think" ? `screen_${SCREENS[desk.dept] || "idle"}` : "screen_off";
  }

  function drawDeskBacks(ctx) {
    for (const desk of office.desks) {
      const screen = monitorName(desk);
      drawSprite(ctx, "chair_back", desk.x + (screen === "screen_vacant" ? 8 : 4), desk.y - (screen === "screen_vacant" ? 28 : 34));
      drawSprite(ctx, screen, desk.x + 28, desk.y - 34);
      if (screen !== "screen_vacant" && screen !== "screen_off" && Math.floor(office.time * 10 + desk.x) % 5 === 0) {
        rect(ctx, desk.x + 32, desk.y - 27, 8, 1, C.lime);
      }
    }
  }

  const DESK_ITEMS = {
    engineering: ["wrench", "duck", "mug"],
    research: ["books", "globe", "mug"],
    testing: ["flask", "bug", "mug"],
    lobby: ["bell", "cactus", "mug"],
    rooftop: ["cactus", "books", "mug"],
    library: ["books", "globe", "mug"],
    servers: ["wrench", "cactus", "mug"],
  };

  function drawDeskFronts(ctx) {
    for (const desk of office.desks) {
      const owner = ownerOf(desk);
      const top = desk.y - 16;
      if (!office.art) {
        rect(ctx, desk.x, top, 48, 20, owner ? C.wood : C.woodDark);
        continue;
      }
      if (!owner) {
        drawSprite(ctx, "desk_vacant", desk.x, top);
        continue;
      }
      drawSprite(ctx, "desk_occupied", desk.x, top);
      const things = DESK_ITEMS[desk.dept] || DESK_ITEMS.lobby;
      drawSprite(ctx, `item_${owner.look.lead ? "trophy" : things[hashString(owner.model) % things.length]}`, desk.x - 1, top - 7);
      if (!owner.plate) continue;
      let plate = owner.plate;
      while (textWidth(plate, "tiny") > 40) plate = plate.slice(0, -1).trimEnd();
      const width = textWidth(plate, "tiny");
      const left = desk.x + 24 - Math.ceil(width / 2);
      rect(ctx, left - 3, top + 7, width + 6, 9, C.ink);
      rect(ctx, left - 2, top + 8, width + 4, 7, FLOOR_DEFS[desk.floor].color);
      pixelText(ctx, plate, left, top + 9, C.ink, "tiny");
    }
  }

  function visibleBots(lane) {
    return [...office.bots.values()]
      .filter((bot) => {
        if (bot.state === "riding") return false;
        if (lane === "seat") return bot.state === "desk" || bot.state === "think";
        if (bot.state === "desk" || bot.state === "think") return false;
        return bot.lane === lane;
      })
      .sort((a, b) => a.y - b.y || a.x - b.x);
  }

  function drawBotLane(ctx, lane) {
    for (const bot of visibleBots(lane)) drawBot(ctx, bot);
  }

  function drawElevator(ctx) {
    const elev = office.elevator;
    if (!office.floors.length) return;
    const carTop = Math.round(elev.y - 46);
    const car = frame("elevator_car");
    if (car) ctx.drawImage(office.atlas, car.x, car.y, car.w, car.h, ELEV_X + 4, carTop, ELEV_W - 8, 44);
    if (elev.rider) {
      const riderY = elev.rider.y;
      elev.rider.y = elev.y - 4;
      drawBot(ctx, elev.rider);
      elev.rider.y = riderY;
    }
    const doorW = 24;
    const slide = Math.round(elev.door * doorW);
    const door = frame("elevator_door");
    ctx.save();
    if (office.tiles?.shell) { // the doors slide into the shaft wall instead of standing beside it
      ctx.beginPath();
      ctx.rect(ELEV_X, 0, ELEV_W, WORLD_H);
      ctx.clip();
    }
    const leftX = ELEV_X + 4 - slide;
    const rightX = ELEV_X + ELEV_W - 4 - doorW + slide;
    // Solid panels close the transparent margin in the door sprite, so a shut car hides the rider.
    rect(ctx, leftX, carTop, doorW, 48, C.shell);
    rect(ctx, rightX, carTop, doorW, 48, C.shell);
    if (door) {
      ctx.drawImage(office.atlas, door.x, door.y, door.w, door.h, leftX, carTop, doorW, 46);
      ctx.save();
      ctx.translate(rightX + doorW, carTop);
      ctx.scale(-1, 1);
      ctx.drawImage(office.atlas, door.x, door.y, door.w, door.h, 0, 0, doorW, 46);
      ctx.restore();
    }
    ctx.restore();
    rect(ctx, ELEV_X, carTop - 4, ELEV_W, 4, C.edge);
    rect(ctx, ELEV_X, carTop, 4, 48, C.panel);
    rect(ctx, ELEV_X + ELEV_W - 4, carTop, 4, 48, C.panel);
    rect(ctx, ELEV_X + 4, carTop + 44, ELEV_W - 8, 4, C.edge);
    const plateY = Math.max(0, carTop - 14); // an open roof has no room above the car
    drawSprite(ctx, "indicator", ELEV_X + 21, plateY);
    rect(ctx, ELEV_X + 24, plateY + 2, 8, 7, C.ink);
    // Counted from the street floor, with basements below it.
    const level = elev.floor < MAP.entry ? "B" : String(elev.floor - MAP.entry + 1);
    pixelText(ctx, level, ELEV_X + 27, plateY + 3, elev.phase === "move" || elev.phase === "move-empty" ? C.lime : C.lamp, "tiny");
  }

  function drawSlabs(ctx) {
    if (office.tiles?.shell) return; // part of the floor tiles
    for (const floor of office.floors) {
      rect(ctx, 8, floor.bottom - 6, ELEV_X - 8, 6, C.edge);
      rect(ctx, ELEV_X + ELEV_W, floor.bottom - 6, WORLD_W - 8 - (ELEV_X + ELEV_W), 6, C.edge);
      rect(ctx, 8, floor.bottom - 2, ELEV_X - 8, 2, C.panel);
      rect(ctx, ELEV_X + ELEV_W, floor.bottom - 2, WORLD_W - 8 - (ELEV_X + ELEV_W), 2, C.panel);
      rect(ctx, 18, floor.top + 1, WORLD_W - 36, 1, "#24344c");
    }
  }

  function rebuildLights() {
    if (!office.lights) {
      office.lights = document.createElement("canvas");
      office.lights.width = WORLD_W;
      office.lights.height = WORLD_H;
    }
    const light = office.lights.getContext("2d");
    light.setTransform(1, 0, 0, 1, 0, 0);
    light.clearRect(0, 0, WORLD_W, WORLD_H);
    light.globalCompositeOperation = "lighter";
    for (const desk of office.desks) {
      if (!ownerOf(desk)) continue; // nobody home, lamp off
      const lamp = light.createRadialGradient(desk.x + 24, desk.y - 22, 2, desk.x + 24, desk.y - 14, 28);
      lamp.addColorStop(0, "rgba(255,177,90,0.2)");
      lamp.addColorStop(1, "rgba(255,177,90,0)");
      light.fillStyle = lamp;
      light.fillRect(desk.x - 8, desk.y - 48, 64, 50);
      if (monitorName(desk) !== "screen_off") {
        const screen = light.createRadialGradient(desk.x + 38, desk.y - 26, 1, desk.x + 38, desk.y - 26, 18);
        screen.addColorStop(0, "rgba(62,224,208,0.24)");
        screen.addColorStop(1, "rgba(62,224,208,0)");
        light.fillStyle = screen;
        light.fillRect(desk.x + 18, desk.y - 46, 40, 40);
      }
    }
    for (const floor of office.floors) {
      for (const lx of (MAP.lamps[floor.index] || []).map((x) => x + 6)) {
        const lamp = light.createRadialGradient(lx, floor.top + 8, 1, lx, floor.top + 18, 26);
        lamp.addColorStop(0, "rgba(255,177,90,0.32)");
        lamp.addColorStop(1, "rgba(255,177,90,0)");
        light.fillStyle = lamp;
        light.fillRect(lx - 26, floor.top, 52, 42);
      }
    }
    office.lightBuilt = office.time;
    office.lightSig = office.desks.map((desk) => (ownerOf(desk) ? monitorName(desk) !== "screen_off" : "")).join("|") + office.floors.length;
  }

  function drawLights(ctx) {
    const sig = office.desks.map((desk) => (ownerOf(desk) ? monitorName(desk) !== "screen_off" : "")).join("|") + office.floors.length;
    if (!office.lights || office.lightSig !== sig) rebuildLights();
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "rgba(7, 11, 20, 0.12)";
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    ctx.globalCompositeOperation = "lighter";
    ctx.drawImage(office.lights, 0, 0);
    const car = ctx.createRadialGradient(ELEV_X + 28, office.elevator.y - 18, 2, ELEV_X + 28, office.elevator.y - 12, 26);
    car.addColorStop(0, "rgba(62,224,208,0.2)");
    car.addColorStop(1, "rgba(62,224,208,0)");
    ctx.fillStyle = car;
    ctx.fillRect(ELEV_X - 8, office.elevator.y - 48, 64, 52);
    ctx.restore();
  }

  const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

  /* Finds a place for every tag so that none covers another, or a floor sign. Each tag says where its bot is
     (x, top) and its wordings from longest to shortest. A tag keeps its last place while that still works. */
  function placeTags(items, blocked = []) {
    const placed = [];
    const order = [...items].sort((a, b) => (b.rank || 0) - (a.rank || 0) || a.x - b.x || (a.id < b.id ? -1 : 1));
    for (const item of order) {
      const spots = [];
      // Beside its bot in full, then shorter, then one or two steps up. Any higher and it would seem to
      // belong to someone on the next floor.
      for (const lift of [0, 1, 2]) {
        item.sizes.forEach((_size, wording) => {
          for (const nudge of [0, -4, 4, -8, 8, -13, 13, -18, 18]) spots.push({ wording, nudge, lift });
        });
      }
      if (item.spot && item.sizes[item.spot.wording]) spots.unshift(...spots.filter((spot) => spot.lift === 0 && spot.wording === 0 && spot.nudge === 0), item.spot);
      for (const spot of spots) {
        const size = item.sizes[spot.wording];
        // Would be on the floor above. The lowest step always counts: there the tag slides down over the bot's hat.
        if (item.minY != null && spot.lift && item.top - size.h - spot.lift * 12 < item.minY) continue;
        const box = {
          id: item.id,
          wording: spot.wording,
          spot,
          x: Math.max(18, Math.min(WORLD_W - 18 - size.w, Math.round(item.x - size.w / 2) + spot.nudge)),
          y: Math.max(item.minY ?? 1, item.top - size.h - spot.lift * 12),
          w: size.w,
          h: size.h,
        };
        const roomy = { x: box.x - 1, y: box.y, w: box.w + 2, h: box.h };
        if (placed.some((other) => overlaps(roomy, other)) || blocked.some((other) => overlaps(box, other))) continue;
        placed.push(box);
        break;
      }
    }
    return placed; // a tag with nowhere to go is left out; hovering still shows it
  }

  const shared = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

  /* The same job in the office with small bots, where there is more on the walls. Every place that is free of signs
     and other tags gets a price, and the cheapest wins: sliding sideways, a shorter name, stepping up one row, and
     above all covering a poster, a screen or somebody's face. A tag never leaves its own floor. */
  function placeSmallTags(items, blocked, soft) {
    // In a crowd the first names would take all the room. Whoever is left without a tag gets its neighbours to
    // shorten theirs, then the round starts again.
    const least = new Map();
    let placed = [];
    for (let round = 0; round < 6; round += 1) {
      placed = placeRound(items, blocked, soft, least, Math.max(0, round - 1) * 12);
      const left = items.filter((item) => !placed.some((box) => box.id === item.id));
      if (!left.length) break;
      for (const item of items) {
        if (left.some((other) => Math.abs(other.x - item.x) < 90 && Math.abs(other.top - item.top) < 30)) least.set(item.id, Math.min(item.sizes.length - 1, (least.get(item.id) || 0) + 1));
      }
    }
    return placed;
  }

  function placeRound(items, blocked, soft, least, extra) {
    const placed = [];
    const order = [...items].sort((a, b) => (b.rank || 0) - (a.rank || 0) || a.x - b.x || (a.id < b.id ? -1 : 1));
    for (const item of order) {
      let best = null;
      // Only what a tag here could reach.
      const wide = Math.max(...item.sizes.map((size) => size.w)) + 6 + extra;
      const close = (area) => area.x < item.x + wide && area.x + area.w > item.x - wide && area.y < Math.max(item.top + 8, (item.minY ?? 0) + 22) && area.y + area.h > item.top - 36;
      const around = soft.filter((area) => area.id !== item.id && close(area));
      const near = [...blocked, ...placed].filter(close);
      item.sizes.forEach((size, wording) => {
        if (wording < (least.get(item.id) || 0)) return;
        const reach = Math.floor(size.w / 2) + 2 + extra; // its end still touches the bot's middle, or nearly when it's packed
        for (const lift of [0, -0.5, 1]) { // in place, half a step down over the hat, or one row up
          const y = Math.max(item.minY ?? 1, item.top - size.h - lift * 12);
          if (lift > 0 && y > item.top - size.h - 6) continue; // no headroom for a second row
          for (let step = 0; step * 3 <= reach * 2; step += 1) {
            const nudge = (step % 2 ? 3 : -3) * Math.ceil(step / 2); // 0, 3, -3, 6, -6 ...
            const was = item.spot;
            let price = Math.abs(nudge) * 0.5 + wording * 7 + Math.abs(lift) * 9;
            if (Math.abs(nudge) > reach || (best && price - 5 >= best.price)) break; // only dearer from here on
            const box = { id: item.id, wording, spot: { wording, nudge, lift }, x: Math.max(18, Math.min(WORLD_W - 18 - size.w, Math.round(item.x - size.w / 2) + nudge)), y, w: size.w, h: size.h };
            const roomy = { x: box.x - 1, y, w: box.w + 2, h: box.h };
            if (near.some((other) => overlaps(other.id ? roomy : box, other))) continue;
            if (was && was.wording === wording && was.lift === lift) price -= Math.abs(was.nudge - nudge) < 4 ? 5 : 2; // stay put when it's a close call
            if (best && price >= best.price) continue;
            for (const area of around) price += shared(box, area) * (area.weight ?? 0.25);
            if (!best || price < best.price) best = { price, box };
          }
        }
      });
      if (best) placed.push(best.box);
    }
    return placed;
  }

  function headTop(bot) {
    if (!office.art) return bot.y - 31;
    // The first frame of the pose, so tags don't bob along with the head.
    const made = botArt(bot, `${botAnim(bot)}_0`, "idle");
    return Math.round(bot.y) - made.top;
  }

  // The highest a small bot's tag or speech may go: just under its own ceiling, or the edge of the view.
  const ceilingOf = (bot) => Math.max(floorAt(bot.floor).top + 2, Math.ceil(MAP.trim / 2) + 1);

  function drawTags(ctx) {
    const bots = [...office.bots.values()].filter((bot) => bot.state !== "riding" || office.elevator.door > 0.72);
    const signs = office.floors.flatMap((floor) => (MAP.signs[floor.index] || []).map((sign) => ({ x: sign.x + 1, y: sign.y + 3, w: 70, h: 13 })));
    const items = bots.map((bot) => {
      const first = bot.shortName.split(" ")[0];
      const words = [bot.name, bot.shortName, first.length > 2 ? first : bot.shortName].map((name) => (name.length > 22 ? `${name.slice(0, 20)}..` : name));
      const rate = office.generating === bot.model;
      return {
        id: bot.model,
        x: Math.round(bot.x),
        top: headTop(bot) - 1,
        rank: rate ? 3 : office.hover?.model === bot.model ? 2 : 0,
        sizes: [...new Set(words)].map((word) => ({ word, w: Math.max(textWidth(word), rate ? 40 : 0) + 7, h: rate ? 20 : 11 })),
        spot: bot.tagSpot,
        minY: small() && bot.state !== "riding" ? ceilingOf(bot) : null,
      };
    });
    const soft = !small() ? [] : [
      ...MAP.keepClear,
      ...(MAP.glass || []).map((pane) => ({ ...pane, weight: 0.03 })),
      ...bots.map((bot) => ({ id: bot.model, x: Math.round(bot.x) - 8, y: headTop(bot) + 5, w: 16, h: 11 })),
    ];
    const placed = small() ? placeSmallTags(items, signs, soft) : placeTags(items, signs);
    office.tags = placed;
    for (const bot of bots) bot.tagSpot = null;
    for (const box of placed) {
      const bot = office.bots.get(box.id);
      bot.tagSpot = box.spot;
      const item = items.find((entry) => entry.id === box.id);
      const { word } = item.sizes[box.wording];
      const active = item.rank > 0;
      if (office.art) office.art.plate(ctx, active ? "tag_name_plate_active" : "tag_name_plate", box.x, box.y, box.w, box.h);
      else rect(ctx, box.x, box.y, box.w, box.h, "rgba(7,11,20,0.75)");
      pixelText(ctx, word, box.x + Math.round((box.w - textWidth(word)) / 2), box.y + 2, C.white);
      if (office.generating === bot.model) {
        const rate = `${office.liveTok || 0} tok/s`;
        const left = box.x + Math.round((box.w - textWidth(rate) - 8) / 2);
        const dots = Math.floor(office.time * 4) % 3;
        for (let i = 0; i < 3; i += 1) rect(ctx, left, box.y + 12 + i * 2, 2, 1, i <= dots ? C.cyan : C.edge);
        pixelText(ctx, rate, left + 5, box.y + 11, C.lime);
      }
    }
    // Speech goes last, wherever it fits beside or above the tags.
    const taken = [...placed, ...signs];
    for (const bot of bots) {
      if (!(bot.bubbleTime > 0) || !bot.bubble || (office.generating === bot.model && office.jobs[bot.model]?.status !== "working")) continue;
      const w = textWidth(bot.bubble) + 7;
      const tag = placed.find((box) => box.id === bot.model);
      const x = Math.round(bot.x);
      const top = headTop(bot);
      const spots = [[x + 13, top + 4], [x - 13 - w, top + 4], [x - Math.floor(w / 2), (tag ? tag.y : top) - 12], [x + 13, top + 14], [x - 13 - w, top + 14]];
      const faces = soft.filter((area) => area.id && area.id !== bot.model);
      const clear = (box) => !faces.some((face) => overlaps(box, face));
      const boxes = spots.map(([bx, by]) => ({ x: bx, y: by, w, h: 11 }));
      const spot = [...boxes.filter(clear), ...boxes.filter((box) => !clear(box))].find((box) => (!small() || box.y >= ceilingOf(bot)) && box.x > 16 && box.x + w < WORLD_W - 16 && !taken.some((other) => overlaps(box, other)));
      if (!spot) continue;
      taken.push(spot);
      rect(ctx, spot.x + 1, spot.y, w - 2, 11, C.white);
      rect(ctx, spot.x, spot.y + 1, w, 9, C.white);
      if (spot.x > x) rect(ctx, spot.x - 2, spot.y + 5, 2, 2, C.white);
      else if (spot.x + w < x) rect(ctx, spot.x + w, spot.y + 5, 2, 2, C.white);
      pixelText(ctx, bot.bubble, spot.x + 4, spot.y + 2, C.ink);
    }
  }

  function drawUi(ctx) {
    const desk = office.hover?.desk && office.desks.find((item) => item.id === office.hover.desk);
    if (desk && !ownerOf(desk)) {
      rect(ctx, desk.x - 1, desk.y - 17, 50, 1, C.lime);
      rect(ctx, desk.x - 1, desk.y + 4, 50, 1, C.lime);
      rect(ctx, desk.x - 1, desk.y - 17, 1, 22, C.lime);
      rect(ctx, desk.x + 48, desk.y - 17, 1, 22, C.lime);
    }
    drawTags(ctx);
    for (const spark of office.sparkles) drawSprite(ctx, `spark_${spark.frame}`, spark.x, spark.y);
    if (!office.models.length) {
      const words = "No bots yet. Hire one to open a desk.";
      const w = textWidth(words) + 16;
      const middle = WORLD_W / 2;
      const line = Math.round(WORLD_H / 2) - 8;
      rect(ctx, middle - w / 2, line, w, 20, "rgba(7,11,20,0.9)");
      pixelText(ctx, words, middle + 8 - Math.floor(w / 2), line + 6, C.lime);
    }
  }


  // The old map's outside strips (world x 0-16 and 912-928: night towers, a lamp, a tree, an awning and
  // earth) are cleared so the backdrop meets the building's outer walls directly.
  function backdropOn() {
    const img = office.backdrop;
    return office.mapName === "office-v2" && !!img && img.complete && img.naturalWidth > 0;
  }

  function clearEdgeStrips(ctx) {
    if (!backdropOn()) return;
    ctx.clearRect(0, 0, 16, WORLD_H);
    ctx.clearRect(WORLD_W - 16, 0, 16, WORLD_H);
    // clearRect also wiped the backdrop, so paint it back into the two strips only.
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    ctx.rect(office.ox, office.oy, 16 * office.scale, WORLD_H * office.scale);
    ctx.rect(office.ox + (WORLD_W - 16) * office.scale, office.oy, 16 * office.scale, WORLD_H * office.scale);
    ctx.clip();
    drawBackdrop(ctx);
    ctx.restore();
  }

  // Subtle night grade over the building only: cooler blue at the roof, warmer near the street lamps.
  // Drawn under the light glows, signs, name tags and bubbles. Turn it off with ?grade=0.
  function gradeOn() {
    try {
      if (new URLSearchParams(location.search || "").get("grade") === "0") return false;
    } catch { /* tests run without a window location */ }
    return true;
  }

  function drawGrade(ctx) {
    if (!backdropOn() || !gradeOn()) return;
    const street = (office.floors.find((f) => f.kind === "lobby") || office.floors[0]).bottom;
    const g = ctx.createLinearGradient(0, 0, 0, street);
    g.addColorStop(0, "rgba(38, 78, 150, 0.13)");
    g.addColorStop(0.7, "rgba(60, 70, 120, 0.05)");
    g.addColorStop(1, "rgba(214, 132, 62, 0.11)");
    ctx.save();
    ctx.fillStyle = g;
    ctx.fillRect(16, 0, WORLD_W - 32, street);
    const below = ctx.createLinearGradient(0, street, 0, WORLD_H);
    below.addColorStop(0, "rgba(150, 92, 48, 0.08)");
    below.addColorStop(1, "rgba(40, 30, 30, 0.06)");
    ctx.fillStyle = below;
    ctx.fillRect(16, street, WORLD_W - 32, WORLD_H - street);
    ctx.restore();
  }

  // The lift pit below the basement: brick-lined shaft, guide rails, cables, buffers and a service lamp,
  // drawn under the building so it sits in the backdrop's soil.
  function drawLiftPit(ctx) {
    if (office.mapName !== "office-v2" || !office.tiles?.shell) return;
    const x = ELEV_X;
    const w = ELEV_W;
    const top = WORLD_H;
    const bottom = WORLD_H + 62;
    const brickTone = ["#6E4A3C", "#835A48", "#55382E"];
    ctx.save();
    // dark pit interior
    rect(ctx, x, top, w, bottom - top, "#120E10");
    // side walls in brick
    for (const wx of [x, x + w - 6]) {
      let row = 0;
      for (let y = top; y < bottom - 6; y += 3, row++) {
        rect(ctx, wx, y, 6, 3, "#312522");
        const off = row % 2 ? 3 : 0;
        for (let bx = wx - off; bx < wx + 6; bx += 7) {
          const x0 = Math.max(wx, bx);
          const x1 = Math.min(wx + 6, bx + 6);
          if (x1 > x0 && y + 1 < bottom - 6) rect(ctx, x0, y, x1 - x0, Math.min(2, bottom - 6 - y), brickTone[(row * 3 + bx) % 3 === 0 ? 1 : (row + bx) % 3 === 1 ? 2 : 0]);
        }
      }
    }
    // guide rails and cables
    rect(ctx, x + 12, top, 2, bottom - top - 12, "#6A625A");
    rect(ctx, x + 12, top, 1, bottom - top - 12, "#8C8278");
    rect(ctx, x + w - 14, top, 2, bottom - top - 12, "#6A625A");
    rect(ctx, x + 26, top, 1, bottom - top - 16, "#8C5C38");
    rect(ctx, x + 29, top, 1, bottom - top - 16, "#5A3A24");
    // buffers
    for (const bx of [x + 17, x + w - 23]) {
      rect(ctx, bx, bottom - 18, 6, 8, "#4A443E");
      rect(ctx, bx + 1, bottom - 18, 4, 2, "#8C8278");
      rect(ctx, bx - 1, bottom - 10, 8, 3, "#312522");
    }
    // backdrop pipes: the left pipe already meets the shaft wall; carry the right one across to it
    const pipe = (px, py, pw, ph, joint) => {
      rect(ctx, px, py, pw, ph, "#494E58");
      rect(ctx, px, py, pw, 1, "#62676E");
      rect(ctx, px, py + 1, pw, 1, "#61615A");
      rect(ctx, px, py + ph - 1, pw, 1, "#2C3A48");
      for (let j = joint; j < px + pw - 2; j += 22) {
        rect(ctx, j, py - 1, 2, ph + 2, "#3E4652");
        rect(ctx, j, py - 1, 1, ph + 2, "#6E7270");
      }
    };
    pipe(x + w, WORLD_H + 44, 64, 3, x + w + 14);
    rect(ctx, x + w, WORLD_H + 43, 3, 5, "#3A4048");  // flange where it meets the brick
    rect(ctx, x + w, WORLD_H + 43, 1, 5, "#6A6E6C");
    // pit floor
    rect(ctx, x, bottom - 7, w, 7, "#4A443E");
    rect(ctx, x, bottom - 7, w, 1, "#8C8278");
    rect(ctx, x, bottom - 1, w, 1, "#312522");
    // service lamp
    const glow = ctx.createRadialGradient(x + w - 10, top + 8, 1, x + w - 10, top + 8, 12);
    glow.addColorStop(0, "rgba(255, 177, 90, 0.45)");
    glow.addColorStop(1, "rgba(255, 177, 90, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(x + w - 22, top, 20, 22);
    rect(ctx, x + w - 11, top + 4, 3, 2, "#6A625A");
    rect(ctx, x + w - 12, top + 6, 5, 4, "#FFB15A");
    rect(ctx, x + w - 11, top + 7, 3, 2, "#F3E6C8");
    ctx.restore();
  }

  // Hand-built street beside the building, on the building's own pixel grid, covering the backdrop's
  // street and soil so the ground line no longer depends on the painted backdrop.
  // Lobby floor tile is world y 400-415; its slab lip is 409. Basement top is 416.
  const STREET = { lip: 409, path: 410, kerbTop: 413, kerbFace: 414, gutter: 415, soil: 416 };
  function drawStreet(ctx) {
    if (!backdropOn()) return;
    const s = office.scale;
    const left = Math.floor(-office.ox / s) - 1;
    const right = Math.ceil((office.canvas.width - office.ox) / s) + 1;
    const bottom = Math.ceil((office.canvas.height - office.oy) / s) + 1;
    const S = STREET;
    ctx.save();
    for (const [x0, x1] of [[left, 16], [WORLD_W - 16, right]]) {
      const w = x1 - x0;
      if (w <= 0) continue;
      // Same rows and tones as the lobby slab edge on the outer brick column, so the slab carries on.
      rect(ctx, x0, S.lip, w, 2, "#857468");
      rect(ctx, x0, S.path, w, 2, "#695C4F");
      rect(ctx, x0, S.path + 2, w, 2, "#504539");
      rect(ctx, x0, S.path + 4, w, 2, "#675B4F");
      for (let x = x0 + (((x0 % 16) + 16) % 16); x < x1; x += 16) rect(ctx, x, S.path + 2, 1, 2, "#473E34");
      rect(ctx, x0, S.kerbTop, w, 1, "#8A8174");
      rect(ctx, x0, S.kerbFace, w, 2, "#4A4742");
      rect(ctx, x0, S.gutter, w, 1, "#232A36");
      rect(ctx, x0, S.soil, w, bottom - S.soil, "#3A2C26");
      for (let y = S.soil; y < bottom; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const k = ((x * 7 + y * 13) ^ (x * 3 - y * 5)) & 15;
          if (k === 0) rect(ctx, x, y, 1, 1, "#4C3A30");
          else if (k === 5) rect(ctx, x, y, 1, 1, "#2E2320");
          else if (k === 9 && y > S.soil + 2) rect(ctx, x, y, 2, 1, "#45332B");
        }
      }
      rect(ctx, x0, S.soil, w, 1, "#4A382E");
      const py = S.soil + 22;
      if (py + 6 < bottom) {
        rect(ctx, x0, py, w, 5, "#2C3A48");
        rect(ctx, x0, py, w, 1, "#4C6272");
        rect(ctx, x0, py + 1, w, 1, "#3C5060");
        rect(ctx, x0, py + 4, w, 1, "#1C2630");
        for (let x = x0 + (((x0 % 24) + 24) % 24); x < x1; x += 24) {
          rect(ctx, x, py - 1, 2, 7, "#344656");
          rect(ctx, x, py - 1, 1, 7, "#56707E");
        }
      }
    }
    ctx.restore();
  }

  // Night-city backdrop behind the seven-floor office (office-v2 only). The picture is 1720x650 world
  // pixels, and the building's top-left corner sits at (396, 89) in it, so it follows the building's
  // scale and position. The middle of the picture holds a faint copy of the building, hidden behind the
  // real one. Past the edges, only the outer strips are repeated (mirrored), so that copy never shows:
  // sky above, soil below, and the side strips left and right.
  const BACKDROP = { w: 1720, h: 650, bx: 396, by: 95, band: 80, side: 380 };
  function drawBackdrop(ctx) {
    const img = office.backdrop;
    if (office.mapName !== "office-v2" || !img || !img.complete || !img.naturalWidth) return;
    const s = office.scale;
    const { w, h, band, side } = BACKDROP;
    const x0 = office.ox - BACKDROP.bx * s;
    const y0 = office.oy - BACKDROP.by * s;
    const W = office.canvas.width;
    const H = office.canvas.height;
    ctx.imageSmoothingEnabled = false;
    // Draw a source rectangle, mirrored if asked, at a destination in canvas pixels.
    const put = (sx, sy, sw, sh, dx, dy, flipX, flipY) => {
      if (dx >= W || dy >= H || dx + sw * s <= 0 || dy + sh * s <= 0) return;
      if (!flipX && !flipY) {
        ctx.drawImage(img, sx, sy, sw, sh, dx, dy, sw * s, sh * s);
        return;
      }
      ctx.save();
      ctx.translate(dx + (flipX ? sw * s : 0), dy + (flipY ? sh * s : 0));
      ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw * s, sh * s);
      ctx.restore();
    };
    put(0, 0, w, h, x0, y0, false, false);
    // Above and below: repeat the top sky band / bottom soil band, mirrored every other time.
    for (let k = 0; y0 - k * band * s > 0; k++) {
      put(0, 0, w, band, x0, y0 - (k + 1) * band * s, false, k % 2 === 0);
    }
    const y1 = y0 + h * s;
    for (let k = 0; y1 + k * band * s < H; k++) {
      put(0, h - band, w, band, x0, y1 + k * band * s, false, k % 2 === 0);
    }
    // Left and right: repeat the outer side strips across the full height, including the bands above.
    for (let k = 0; x0 - k * side * s > 0; k++) {
      const dx = x0 - (k + 1) * side * s;
      put(0, 0, side, h, dx, y0, k % 2 === 0, false);
      for (let m = 0; y0 - m * band * s > 0; m++) put(0, 0, side, band, dx, y0 - (m + 1) * band * s, k % 2 === 0, m % 2 === 0);
      for (let m = 0; y1 + m * band * s < H; m++) put(0, h - band, side, band, dx, y1 + m * band * s, k % 2 === 0, m % 2 === 0);
    }
    const x1 = x0 + w * s;
    for (let k = 0; x1 + k * side * s < W; k++) {
      const dx = x1 + k * side * s;
      put(w - side, 0, side, h, dx, y0, k % 2 === 0, false);
      for (let m = 0; y0 - m * band * s > 0; m++) put(w - side, 0, side, band, dx, y0 - (m + 1) * band * s, k % 2 === 0, m % 2 === 0);
      for (let m = 0; y1 + m * band * s < H; m++) put(w - side, h - band, side, band, dx, y1 + m * band * s, k % 2 === 0, m % 2 === 0);
    }
  }

  // A dedicated guard station in the lobby; it does not take another bot's desk.
  let securityAttention = 0;
  let securityCheckedAt = 0;
  let securityFetching = false;
  function refreshSecurityGuard() {
    if (securityFetching || Date.now() - securityCheckedAt < 5000) return;
    securityFetching = true;
    securityCheckedAt = Date.now();
    fetch("/api/security").then((r) => r.ok ? r.json() : null).then((data) => {
      if (data) securityAttention = Number(data.attention) || 0;
    }).catch(() => {}).finally(() => { securityFetching = false; });
  }

  function securityGuardSpot() {
    const floor = office.floors.find((item) => item.id === "lobby" || item.kind === "lobby");
    if (!floor) return null;
    // The open space beside the right-hand lobby desk on the main map.
    const desk = office.desks.find((d) => d.id === "lobby-1");
    const x = MAP.source !== undefined && desk && desk.x === 580 ? 665 : (desk ? desk.x + 76 : 665);
    const y = desk ? desk.y : floor.bottom - 10;
    return { x, y, floor };
  }

  function drawSecurityGuard(ctx) {
    const spot = securityGuardSpot();
    if (!spot) return;
    refreshSecurityGuard();
    const { x, y } = spot;
    const r = (dx, dy, w, h, color) => rect(ctx, x + dx, y + dy, w, h, color);
    const ink = "#070b14";
    const bob = Math.floor(office.time * 1.2) % 4 === 3 ? 1 : 0;
    const p = (dx, dy, w, h, color) => r(dx, dy + bob, w, h, color);

    r(-27, -1, 55, 3, "rgba(7,11,20,0.45)");
    // Antenna and security cap.
    p(-1, -39, 2, 3, ink);
    p(-1, -40, 2, 1, securityAttention ? "#ffb15a" : "#3ee0d0");
    p(-8, -37, 16, 2, ink);
    p(-10, -35, 20, 5, ink);
    p(-8, -36, 16, 5, "#284c78");
    p(-7, -36, 13, 1, "#4c78a6");
    p(-8, -31, 16, 1, "#14253d");
    p(-1, -35, 3, 3, "#ffcf66");
    p(-10, -30, 22, 2, ink);
    p(-8, -30, 18, 1, "#1c2d44");
    // Robot head, matching the other office bots.
    p(-10, -28, 20, 11, ink);
    p(-12, -26, 2, 6, ink);
    p(10, -26, 2, 6, ink);
    p(-11, -25, 1, 4, "#4c78a6");
    p(10, -25, 1, 4, "#4c78a6");
    p(-9, -28, 18, 9, "#315d8c");
    p(-8, -28, 15, 1, "#5785ad");
    p(-7, -26, 14, 6, "#0d1524");
    const blink = office.time % 4 < 0.16;
    p(-5, blink ? -23 : -24, 2, blink ? 1 : 2, "#3ee0d0");
    p(3, blink ? -23 : -24, 2, blink ? 1 : 2, "#3ee0d0");
    p(-1, -21, 3, 1, "#1aa89c");
    // Uniform and arms.
    p(-3, -17, 6, 2, ink);
    p(-9, -16, 18, 10, ink);
    p(-12, -15, 4, 8, ink);
    p(9, -15, 4, 8, ink);
    p(-11, -14, 2, 5, "#315d8c");
    p(9, -14, 2, 5, "#315d8c");
    p(-11, -9, 2, 2, "#a8b4be");
    p(9, -9, 2, 2, "#a8b4be");
    p(-8, -15, 16, 8, "#24466f");
    p(-7, -15, 4, 1, "#ffcf66");
    p(3, -15, 4, 1, "#ffcf66");
    p(-1, -15, 2, 6, "#0d1524");
    p(3, -12, 3, 3, "#ffcf66");
    p(4, -9, 1, 1, "#e0893a");

    // Monitor on the right of the counter.
    r(9, -20, 15, 11, ink);
    r(10, -19, 13, 8, "#193b43");
    r(11, -18, 5, 3, "#3ee0d0");
    r(17, -18, 5, 3, "#1aa89c");
    r(11, -14, 5, 2, "#1aa89c");
    r(17, -14, 5, 2, securityAttention ? "#ffb15a" : "#3ee0d0");
    r(15, -9, 3, 2, ink);
    // Front counter.
    r(-27, -8, 54, 2, ink);
    r(-28, -7, 56, 3, ink);
    r(-27, -7, 54, 1, "#c48a45");
    r(-27, -6, 54, 1, "#8c5c38");
    r(-25, -4, 50, 7, ink);
    r(-24, -4, 48, 6, "#1e3553");
    r(-24, -4, 48, 1, "#315d8c");
    r(-23, 3, 5, 1, ink);
    r(19, 3, 5, 1, ink);
    // Small shield on the counter front.
    r(-3, -4, 6, 4, "#ffcf66");
    r(-2, 0, 4, 1, "#ffcf66");
    r(-1, -3, 2, 2, "#1e3553");
    // Visitor book and bell on the left.
    r(-23, -10, 11, 3, ink);
    r(-22, -10, 4, 2, "#f3e6c8");
    r(-17, -10, 4, 2, "#f3e6c8");
  }

  function drawSecurityGuardLabel(ctx) {
    const spot = securityGuardSpot();
    if (!spot) return;
    const { x, y } = spot;
    const label = "Security Guard";
    const w = Math.max(62, textWidth(label) + 8);
    const lx = x - Math.floor(w / 2);
    const ly = y - 54;
    if (office.art) office.art.plate(ctx, office.hover?.security ? "tag_name_plate_active" : "tag_name_plate", lx, ly, w, 11);
    else rect(ctx, lx, ly, w, 11, "rgba(7,11,20,0.85)");
    pixelText(ctx, label, x - Math.floor(textWidth(label) / 2), ly + 2, C.white);
    if (securityAttention > 0) {
      const words = "!" + (securityAttention > 9 ? "9+" : String(securityAttention));
      const bw = Math.max(12, textWidth(words) + 6);
      const bx = x + 13;
      const by = y - 40;
      rect(ctx, bx + 1, by, bw - 2, 12, "#070b14");
      rect(ctx, bx, by + 1, bw, 10, "#070b14");
      rect(ctx, bx + 1, by + 1, bw - 2, 10, "#ff6b5e");
      rect(ctx, bx + 1, by + 10, 3, 3, "#070b14");
      pixelText(ctx, words, bx + Math.floor((bw - textWidth(words)) / 2), by + 2, "#070b14");
    }
  }

  function render() {
    const ctx = office.ctx;
    if (!ctx || !office.ready || !office.floors.length) return;
    ctx.imageSmoothingEnabled = false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, office.canvas.width, office.canvas.height);
    drawBackdrop(ctx);
    ctx.save();
    ctx.translate(office.ox, office.oy);
    ctx.scale(office.scale, office.scale);

    // 1 sky, 2 shell, 3 back props, 4 desk backs
    drawSky(ctx);
    drawShell(ctx);
    drawBackProps(ctx);
    drawDeskBacks(ctx);
    // 5 bots on the back lane, behind furniture fronts
    drawBotLane(ctx, "back");
    drawBotLane(ctx, "seat");
    // 6 desk fronts, chairs, front-lane bots
    drawDeskFronts(ctx);
    drawBotLane(ctx, "front");
    drawSecurityGuard(ctx);
    // 7 elevator over the rider
    drawElevator(ctx);
    // 8 floor slabs
    drawSlabs(ctx);
    drawTiles(ctx, "front");
    // 9 lighting, then the signs, which light themselves
    drawGrade(ctx);
    drawLights(ctx);
    drawSigns(ctx);
    drawNewsroom(ctx);
    drawSecurityGuardLabel(ctx);
    // 10 UI
    drawUi(ctx);
    clearEdgeStrips(ctx);
    drawStreet(ctx);
    drawLiftPit(ctx);
    ctx.restore();
  }

  function resize() {
    if (!office.canvas) return;
    const parent = office.canvas.parentElement;
    const width = Math.max(1, parent.clientWidth);
    const height = Math.max(1, parent.clientHeight);
    const world = `${WORLD_W}x${WORLD_H}`; // a map read after the first resize can change it
    if (office.canvas.width === width && office.canvas.height === height && office.fitted === world) return; // setting a size clears the canvas
    office.fitted = world;
    office.canvas.width = width;
    office.canvas.height = height;
    office.scale = Math.max(1, Math.floor(Math.min(width / WORLD_W, height / (WORLD_H - MAP.trim))));
    office.ox = Math.floor((width - WORLD_W * office.scale) / 2);
    office.oy = Math.floor((height - WORLD_H * office.scale) / 2);
  }

  function tick(now) {
    if (document.hidden) {
      office.raf = 0;
      return;
    }
    office.raf = requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - office.last) / 1000 || 0.016);
    office.last = now;
    office.time += dt;
    for (const bot of [...office.bots.values()]) updateBot(bot, dt);
    updateElevator(dt);
    office.sparkles = office.sparkles.filter((spark) => {
      spark.life -= dt;
      spark.y -= dt * 8;
      spark.frame = Math.floor(office.time * 10) % 4;
      return spark.life > 0;
    });
    render();
  }

  function worldPoint(event) {
    const rectBox = office.canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rectBox.left - office.ox) / office.scale,
      y: (event.clientY - rectBox.top - office.oy) / office.scale,
    };
  }

  function hit(point) {
    const guard = securityGuardSpot();
    if (guard && point.x >= guard.x - 34 && point.x <= guard.x + 34 && point.y >= guard.y - 55 && point.y <= guard.y + 4) return { security: true };
    const reach = small() ? 11 : 16;
    for (const bot of office.bots.values()) {
      if (bot.leaving) continue;
      if (point.x >= bot.x - reach && point.x <= bot.x + reach && point.y >= bot.y - (small() ? 28 : 40) && point.y <= bot.y + 2) return { model: bot.model };
    }
    for (const box of office.tags) {
      if (point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h && !office.bots.get(box.id)?.leaving) return { model: box.id };
    }
    for (const desk of office.desks) {
      if (point.x >= desk.x && point.x <= desk.x + 48 && point.y >= desk.y - 42 && point.y <= desk.y + 4) {
        const owner = ownerOf(desk);
        return owner ? { model: owner.model } : { desk: desk.id, dept: desk.dept };
      }
    }
    return null;
  }

  // Which map: ?map=<name> in the address, else the server's choice (BOTWORLD_MAP or maps/selected.txt),
  // else maps/office-default.ldtk. If the map can't be read, the built-in office is used and a warning is shown.
  function wantedMap() {
    try {
      const asked = new URLSearchParams(location.search || "").get("map");
      if (asked) return asked;
    } catch { /* tests run office.js without a window location */ }
    return "";
  }

  async function loadMap() {
    office.mapWarning = null;
    office.mapName = null;
    let answer;
    try {
      const asked = wantedMap();
      answer = await fetch(`/api/map${asked ? `?map=${encodeURIComponent(asked)}` : ""}`).then(async (res) => {
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.warning || `HTTP ${res.status}`);
        return body;
      });
    } catch (error) {
      // No server route (or no server): the built-in office is the same as the default map.
      if (!/HTTP 404/.test(error.message)) console.warn("Office map could not be fetched:", error.message);
      return;
    }
    office.mapName = answer?.name || null;
    if (answer?.warning) {
      office.mapWarning = answer.warning;
      console.warn(`Office map: ${answer.warning}`);
    }
    if (!answer?.project) return;
    try {
      const layout = window.BotWorldMap.read(answer.project, answer.levels || {});
      MAP = layout;
      WORLD_W = MAP.worldW;
      WORLD_H = MAP.worldH;
      ELEV_X = MAP.lift.x;
      ELEV_W = MAP.lift.w;
      window.BotWorldRoles.useMap(layout);
      office.mapLoaded = true;
      for (const warning of layout.warnings) console.warn(`Office map ${answer.name}: ${warning}`);
      if (layout.warnings.length && !office.mapWarning) office.mapWarning = `${answer.name}: ${layout.warnings.join("; ")}`;
    } catch (error) {
      office.mapWarning = `${answer.name} couldn't be used (${error.message}), so the built-in office is shown.`;
      console.warn(`Office map: ${office.mapWarning}`);
    }
  }

  // Without the art the office is drawn as plain shapes, so bots and chats still work.
  async function load() {
    await loadMap();
    if (office.mapName === "office-v2" && typeof Image === "function") {
      office.backdrop = new Image();
      office.backdrop.onload = () => {};
      office.backdrop.src = "backdrop.png";
    }
    try {
      await loadArt();
    } catch (error) {
      console.error("Office art did not load:", error);
      office.atlas = null;
      office.meta = null;
      office.art = null;
    }
    try {
      await loadTiles();
    } catch (error) {
      office.tiles = null;
      if (!office.mapWarning) office.mapWarning = `${office.mapName}: ${error.message}, so the built-in art is shown.`;
      console.warn(`Office map: ${error.message}`);
    }
    office.ready = true;
    office.stars = Array.from({ length: 56 }, (_, i) => ({
      x: (i * 53) % WORLD_W,
      y: 3 + ((i * 17) % 32),
      z: i % 6 === 0 ? 2 : 1,
      s: 0.8 + (i % 5) * 0.35,
      p: i * 0.7,
    }));
    layout();
  }

  // v2 art is opt-in: ?art=v2 in the window, or BOTWORLD_ART=v2 on the server. Default stays v1.
  async function artFolder() {
    // The seven-floor office uses the night-restyled v2 sprite atlas (desks, chairs, monitors, lamps,
    // sofa, plants, arcade, coffee, signs). The old office keeps whichever pack it had.
    if (office.mapName === "office-v2") return "office/v2-night";
    try {
      if (typeof location !== "undefined" && new URLSearchParams(location.search || "").get("art") === "v2") return "office/v2";
    } catch { /* tests run office.js without a window location */ }
    try {
      const info = await fetch("/api/app").then((res) => (res.ok ? res.json() : null));
      if (info?.art === "v2") return "office/v2";
    } catch { /* the built-in atlas is enough */ }
    return "office";
  }

  async function loadArt() {
    const folder = await artFolder();
    const [image, meta] = await Promise.all([
      new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("atlas.png is missing or damaged"));
        img.src = `${folder}/atlas.png`;
      }),
      fetch(`${folder}/atlas.json`).then((res) => {
        if (!res.ok) throw new Error(`atlas.json: HTTP ${res.status}`);
        return res.json();
      }),
    ]);
    office.atlas = image;
    office.meta = meta;
    office.art = window.BotWorldSprites.create(image, meta);
    await loadSwaps();
  }

  // Optional: pictures in assets/gemini named after an atlas frame replace that frame.
  async function loadSwaps() {
    try {
      const { files } = await fetch("/api/art").then((res) => res.json());
      await Promise.all((files || []).filter((name) => office.art.has(name)).map((name) => new Promise((resolve) => {
        const img = new Image();
        img.onload = () => { office.art.replace(name, img); resolve(); };
        img.onerror = resolve;
        img.src = `/art/${encodeURIComponent(name)}.png`;
      })));
    } catch { /* the built-in art is complete without them */ }
  }

  async function mount(canvas, onSelect, { onHover, onVacant } = {}) {
    office.canvas = canvas;
    office.ctx = canvas.getContext("2d");
    office.onSelect = onSelect;
    office.onHover = onHover;
    office.onVacant = onVacant;
    await load();
    resize();
    window.addEventListener("resize", resize);
    canvas.addEventListener("click", (event) => {
      const found = hit(worldPoint(event));
      if (found?.security) {
        if (window.parent !== window) window.parent.postMessage({ type: "limelab:open-security" }, location.origin);
        else location.href = "/security.html";
      } else if (found?.model) office.onSelect?.(found.model);
      else if (found?.desk) office.onVacant?.(found);
    });
    canvas.addEventListener("mousemove", (event) => {
      office.hover = hit(worldPoint(event));
      canvas.style.cursor = office.hover ? "pointer" : "default";
      office.onHover?.(office.hover, event);
    });
    canvas.addEventListener("mouseleave", (event) => {
      office.hover = null;
      office.onHover?.(null, event);
    });
    office.last = performance.now();
    cancelAnimationFrame(office.raf);
    office.raf = requestAnimationFrame(tick);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden || office.raf) return;
      office.last = performance.now();
      office.raf = requestAnimationFrame(tick);
    });
    return { plain: !office.atlas };
  }

  function snapshot() {
    return {
      elevator: { ...office.elevator, queue: office.elevator.queue.map((bot) => bot.model) },
      bots: [...office.bots.values()].map((bot) => ({
        model: bot.model,
        state: bot.state,
        leaving: Boolean(bot.leaving),
        lane: bot.lane,
        floor: bot.floor,
        x: bot.x,
        y: bot.y,
        anim: bot.anim,
        name: bot.name,
        look: bot.look,
        desk: bot.desk.id,
      })),
      desks: office.desks.map((desk) => ({ id: desk.id, x: desk.x, y: desk.y, floor: desk.floor, vacant: !ownerOf(desk) })),
      tags: office.tags.map((box) => ({ ...box })),
      floors: office.floors.map((floor) => floor.label),
    };
  }

  // The office draws its own portraits, so the chat shows the same bot.
  function portrait(look, options) {
    return office.art ? office.art.portrait(look, options) : null;
  }

  function deskScene(look, plate, options) {
    return office.art ? office.art.deskScene(look, plate, options) : null;
  }

  // Lights up one bot's name from outside the canvas, for the team list.
  function point(model) {
    office.hover = model ? { model } : null;
  }

  window.BotWorldOffice = { mapStatus: () => ({ name: office.mapName, loaded: Boolean(office.mapLoaded), tiles: Boolean(office.tiles), warning: office.mapWarning, source: MAP.source }), mount, sync, resize, view: () => ({ scale: office.scale, ox: office.ox, oy: office.oy }), snapshot, securityGuardSpot, placeTags, portrait, deskScene, point };
})();
