/* Draws bots, pixel text and plates from the atlas. A bot is a recipe of layers (shell, head top, face,
   accessory, badge), put together once per pose and then reused. */
(function () {
  const PAD = 4; // spare rows above the head, for hops and tall hats

  // Bigger models get a bigger body by repeating whole rows and columns, so every pixel stays square.
  const REPEAT = {
    s: { cols: { 9: 0, 22: 0 }, rows: { 26: 0, 33: 0, 34: 0 } },
    m: { cols: {}, rows: {} },
    l: { cols: { 9: 3, 22: 3 }, rows: { 10: 2, 26: 2, 27: 2, 33: 2 } },
    xl: { cols: { 9: 4, 22: 4 }, rows: { 10: 3, 26: 3, 27: 2, 33: 2 } },
  };

  const spread = (count, repeat, shift = 0) => {
    const out = [];
    for (let i = 0; i < count; i += 1) for (let n = repeat[i - shift] ?? 1; n > 0; n -= 1) out.push(i);
    return out;
  };

  /* Small bots, about two thirds the size, for maps that ask for them. Whole rows and columns of the big bot are
     left out, so every pixel stays square and sharp, and the face is painted afresh because its eyes are too fine to
     thin out. Row numbers are in the 40-row pose. */
  const SMALL = {
    cols: [1, 3, 5, 6, 8, 9, 10, 12, 13, 15, 16, 18, 19, 21, 22, 23, 25, 26, 28, 30],
    top: [-2, 0, 2, 3, 5, 6],
    head: [7, 8, 9, 11, 12, 13, 14, 16, 18, 19],
    body: [20, 21, 23, 25, 27, 29],
    legs: [31, 33, 35, 37, 38],
    // Bigger models are a little taller and wider here too.
    grow: { s: { body: [27], legs: [33] }, m: {}, l: { wide: 1, body: [24] }, xl: { wide: 1, body: [24, 26], legs: [32] } },
  };
  // Eyes and mouth on a visor 8 wide and 6 high. "o" is lit.
  const SMALL_FACES = {
    happy: ["", ".oo..oo.", ".oo..oo.", "", "...oo..."],
    smile: ["", ".oo..oo.", ".o....o.", "", "..o..o..", "...oo..."],
    focused: ["", ".o....o.", ".oo..oo.", "", "...oo..."],
    sleepy: ["", "", ".oo..oo.", "", "...oo..."],
    deep: ["", "..o..o..", ".oo..oo.", "", "..oooo.."],
    code: ["", ".o......", "..o.....", ".o......", "....ooo."],
    bars: ["", "...o....", "...o.o..", ".o.o.o..", ".o.o.o.o"],
  };
  const SMALL_EYES = { blink: ["", "", ".oo..oo."], think: [".oo..oo.", ".oo..oo."] };

  function create(atlas, meta) {
    const frames = meta.frames;
    const cache = new Map();
    const words = new Map();
    const swaps = new Map(); // single pictures dropped into assets/gemini, by frame name

    function draw(ctx, name, x, y, w, h) {
      const item = frames[name];
      if (!item) return false;
      const swap = swaps.get(name);
      if (swap) ctx.drawImage(swap, Math.round(x), Math.round(y), w || item.w, h || item.h);
      else ctx.drawImage(atlas, item.x, item.y, item.w, item.h, Math.round(x), Math.round(y), w || item.w, h || item.h);
      return true;
    }

    function surface(w, h) {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (ctx) ctx.imageSmoothingEnabled = false;
      return { canvas, ctx };
    }

    function textWidth(text, font = "ui") {
      const glyphs = meta.fonts[font];
      let width = -1;
      for (const char of text) width += (glyphs[char] || glyphs["?"] || glyphs["-"]).w + 1;
      return Math.max(0, width);
    }

    // Every word is painted once per colour, then stamped.
    function text(ctx, value, x, y, color, font = "ui") {
      const key = `${font}|${color}|${value}`;
      let item = words.get(key);
      if (!item) {
        if (words.size > 600) words.clear();
        const glyphs = meta.fonts[font];
        const { canvas, ctx: paint } = surface(Math.max(1, textWidth(value, font)), 8);
        paint.fillStyle = color;
        let at = 0;
        for (const char of value) {
          const glyph = glyphs[char] || glyphs["?"] || glyphs["-"];
          glyph.rows.forEach((row, dy) => {
            for (let dx = 0; dx < row.length; dx += 1) if (row[dx] === "#") paint.fillRect(at + dx, dy, 1, 1);
          });
          at += glyph.w + 1;
        }
        item = canvas;
        words.set(key, item);
      }
      ctx.drawImage(item, Math.round(x), Math.round(y));
    }

    const canSpell = (value, font = "ui") => [...value].every((char) => meta.fonts[font][char]);

    // A plate of any size from the small sprite: corners as they are, the middle stretched.
    function plate(ctx, name, x, y, w, h) {
      const item = frames[name];
      if (!item) return;
      const c = 3;
      const source = swaps.get(name) || atlas;
      const [ox, oy] = swaps.has(name) ? [0, 0] : [item.x, item.y];
      const xs = [[0, c, 0, c], [c, item.w - 2 * c, c, w - 2 * c], [item.w - c, c, w - c, c]];
      const ys = [[0, c, 0, c], [c, item.h - 2 * c, c, h - 2 * c], [item.h - c, c, h - c, c]];
      for (const [sx, sw, dx, dw] of xs) for (const [sy, sh, dy, dh] of ys) ctx.drawImage(source, ox + sx, oy + sy, sw, sh, x + dx, y + dy, dw, dh);
    }

    // The bot as one small picture. x and y are where its top-left corner goes, relative to its feet.
    function bot(look, pose, expr, extra = "") {
      const key = `${look.shell}|${look.top}|${look.face}|${look.accessory}|${look.lead}|${look.sizeClass}|${look.sizeLabel}|${look.color}|${pose}|${expr}|${extra}`;
      const known = cache.get(key);
      if (known) return known;
      if (cache.size > 4000) cache.clear();
      const [dx, dy] = meta.rig[pose] || [0, 0];
      const warm = ["orange", "wood"].includes(look.shell); // an orange hat would vanish on these
      const cape = look.shell === "cyan" ? "" : "_cyan";
      const base = surface(32, 40 + PAD);
      const layer = (name) => draw(base.ctx, name, dx, dy + PAD);
      if (look.lead) layer(`acc_cape${cape}`);
      draw(base.ctx, `shell_${look.shell}_${pose}`, 0, PAD);
      layer(`top_${look.top}`);
      layer(`face_${look.face}_${expr}`) || layer(`face_happy_cyan_${expr}`);
      if (look.lead) layer(`acc_collar${cape}`);
      if (look.accessory !== "none") layer(look.accessory === "hardhat" && warm ? "acc_hardhat_white" : `acc_${look.accessory}`);
      if (extra) layer(`acc_${extra}`);

      const repeat = REPEAT[look.sizeClass] || REPEAT.m;
      const cols = spread(32, repeat.cols, dx);
      const rows = spread(40 + PAD, repeat.rows, PAD + dy);
      const wide = surface(cols.length, 40 + PAD);
      cols.forEach((from, to) => wide.ctx.drawImage(base.canvas, from, 0, 1, 40 + PAD, to, 0, 1, 40 + PAD));
      const full = surface(cols.length, rows.length);
      rows.forEach((from, to) => full.ctx.drawImage(wide.canvas, 0, from, cols.length, 1, 0, to, cols.length, 1));

      // The staff card: the floor's colour, with the model's size on it. It is never stretched.
      if (!extra && !pose.startsWith("carry")) {
        const label = look.sizeLabel || "AI";
        const w = textWidth(label, "tiny") + 4;
        const middle = Math.round(cols.length / 2) + dx;
        const neck = rows.indexOf(20 + PAD + dy);
        const x = middle - Math.floor(w / 2);
        const y = neck + (look.accessory === "bowtie" ? 4 : 2);
        full.ctx.fillStyle = look.color;
        for (const [sx, sy] of [[-4, 0], [-3, 1], [3, 0], [2, 1]]) full.ctx.fillRect(middle + sx, neck + sy, 1, 1);
        full.ctx.fillStyle = "#070b14";
        full.ctx.fillRect(x - 1, y, w + 2, 9);
        full.ctx.fillStyle = look.color;
        full.ctx.fillRect(x, y + 1, w, 7);
        text(full.ctx, label, x + 2, y + 2, "#070b14", "tiny");
      }
      const made = { canvas: full.canvas, x: -Math.round(cols.length / 2), y: -(rows.length - 2), top: rows.length - 2 - rows.indexOf(PAD) - dy };
      cache.set(key, made);
      return made;
    }

    function smallFace(ctx, look, expr, x, y) {
      const [style, tint] = String(look.face || "happy_cyan").split("_");
      const color = { cyan: "#3ee0d0", lamp: "#ffb15a", lime: "#b6f25c" }[tint] || "#3ee0d0";
      ctx.fillStyle = "#070b14";
      ctx.fillRect(x, y, 8, 6);
      ctx.fillStyle = "#1e2d44";
      ctx.fillRect(x, y, 2, 1);
      if (style === "lens") {
        const paint = (tone, ...boxes) => { ctx.fillStyle = tone; for (const box of boxes) ctx.fillRect(x + box[0], y + box[1], box[2], box[3]); };
        paint("#a8b4be", [2, 0, 4, 6], [1, 1, 6, 4]);
        paint("#070b14", [2, 1, 4, 4]);
        if (expr === "blink") paint(color, [2, 3, 4, 1]);
        else {
          const up = expr === "think" ? 1 : 0;
          paint(color, [3, 2 - up, 2, 2]);
          paint("#f4f7f2", [3, 2 - up, 1, 1]);
        }
        return;
      }
      let rows = SMALL_FACES[style] || SMALL_FACES.happy;
      if (SMALL_EYES[expr] && !["code", "bars"].includes(style)) rows = [...SMALL_EYES[expr], "", ...(expr === "blink" ? ["...oo..."] : [])];
      else if (expr === "blink") rows = ["", "", "", "", rows[4]];
      ctx.fillStyle = color;
      rows.forEach((row, dy) => [...row].forEach((bit, dx) => { if (bit === "o") ctx.fillRect(x + dx, y + dy, 1, 1); }));
      if (expr === "talk" && style !== "bars") ctx.fillRect(x + 3, y + 3, 2, 2);
      if (look.accessory === "glasses") {
        ctx.fillStyle = "#f3e6c8";
        for (const [dx, dy, w, h] of [[0, 0, 8, 1], [0, 3, 3, 1], [5, 3, 3, 1], [0, 1, 1, 2], [7, 1, 1, 2], [3, 1, 2, 1]]) ctx.fillRect(x + dx, y + dy, w, h);
      }
    }

    // The same bot at about two thirds of the size, feet on the ground in every pose.
    function smallBot(look, pose, expr, extra = "") {
      const key = `small|${look.shell}|${look.top}|${look.face}|${look.accessory}|${look.lead}|${look.sizeClass}|${look.color}|${pose}|${expr}|${extra}`;
      const known = cache.get(key);
      if (known) return known;
      if (cache.size > 4000) cache.clear();
      const [dx, dy] = meta.rig[pose] || [0, 0];
      const warm = ["orange", "wood"].includes(look.shell);
      const cape = look.shell === "cyan" ? "" : "_cyan";
      const base = surface(32, 40 + PAD);
      const layer = (name) => draw(base.ctx, name, 0, dy + PAD);
      if (look.lead) layer(`acc_cape${cape}`);
      draw(base.ctx, `shell_${look.shell}_${pose}`, 0, PAD);
      layer(`top_${look.top}`);
      if (look.lead) layer(`acc_collar${cape}`);
      if (!["none", "glasses", "bowtie"].includes(look.accessory)) layer(look.accessory === "hardhat" && warm ? "acc_hardhat_white" : `acc_${look.accessory}`);
      if (extra) layer(`acc_${extra}`);

      const grow = SMALL.grow[look.sizeClass] || {};
      // A size s bot leaves these rows out; the others repeat rows near them.
      const part = (name) => (look.sizeClass === "s" ? SMALL[name].filter((row) => !grow[name]?.includes(row)) : [...SMALL[name], ...(grow[name] || [])].sort((a, b) => a - b));
      const cols = SMALL.cols.flatMap((col) => (grow.wide && (col === 9 || col === 22) ? [col, col] : [col]));
      const head = [...SMALL.top, ...SMALL.head].map((row) => row + dy);
      const body = part("body");
      const legs = pose.startsWith("sit") ? [31, 33, 35, 36] : part("legs");
      // The hop: one row more or less of body, so the head moves and the feet stay put.
      const trunk = body.map((row) => row + dy);
      if (dy < 0) trunk.push(body[body.length - 1]);
      if (dy > 0) trunk.pop();
      const rows = [...head, ...trunk, ...legs].map((row) => row + PAD);
      const wide = surface(cols.length, 40 + PAD);
      cols.forEach((from, to) => wide.ctx.drawImage(base.canvas, from, 0, 1, 40 + PAD, to, 0, 1, 40 + PAD));
      const full = surface(cols.length, rows.length);
      rows.forEach((from, to) => { if (from >= 0 && from < 40 + PAD) full.ctx.drawImage(wide.canvas, 0, from, cols.length, 1, 0, to, cols.length, 1); });
      const middle = cols.length / 2;
      const visor = SMALL.top.length + 3;
      smallFace(full.ctx, look, expr, middle - 4 + dx, visor);
      const chest = visor + 9;
      if (!extra && !pose.startsWith("carry")) {
        // The staff card in the floor's colour. There's no room for the size: the name tag has it.
        full.ctx.fillStyle = "#070b14";
        full.ctx.fillRect(middle - 3, chest - 1, 6, 4);
        full.ctx.fillStyle = look.color;
        full.ctx.fillRect(middle - 2, chest, 4, 2);
      }
      if (look.accessory === "bowtie") {
        full.ctx.fillStyle = "#ffb15a";
        full.ctx.fillRect(middle - 3, chest - 2, 2, 2);
        full.ctx.fillRect(middle + 1, chest - 2, 2, 2);
        full.ctx.fillStyle = "#e0893a";
        full.ctx.fillRect(middle - 1, chest - 2, 2, 1);
      }
      const made = { canvas: full.canvas, x: -middle, y: -(rows.length - 1), top: rows.length - 1 };
      cache.set(key, made);
      return made;
    }

    // Head and shoulders for the chat, so the portrait is the same bot as in the office.
    function portrait(look, { thinking = false, blink = false } = {}) {
      const made = bot(look, "idle_0", thinking ? "talk" : blink ? "blink" : "idle");
      const { canvas, ctx } = surface(40, 40);
      ctx.fillStyle = "#152033";
      ctx.fillRect(0, 0, 40, 40);
      ctx.fillStyle = "#1e2d44";
      for (let y = 7; y < 40; y += 8) ctx.fillRect(0, y, 40, 1);
      for (let y = 0; y < 5; y += 1) for (let x = 0; x < 3; x += 1) ctx.fillRect(x * 16 + (y % 2) * 8 + 4, y * 8, 1, 7);
      ctx.fillStyle = look.color;
      ctx.fillRect(0, 38, 40, 2);
      ctx.drawImage(made.canvas, 20 + made.x, look.sizeClass === "l" || look.sizeClass === "xl" ? 0 : 1);
      ctx.fillStyle = look.color;
      ctx.fillRect(0, 38, 40, 2);
      return canvas;
    }

    // A bot at its desk, for the top of a new chat.
    function deskScene(look, plate, { thinking = false } = {}) {
      const { canvas, ctx } = surface(144, 58);
      const fill = (color, x, y, w, h) => { ctx.fillStyle = color; ctx.fillRect(x, y, w, h); };
      fill("#1c2c42", 0, 0, 144, 58);
      for (let y = 4; y < 46; y += 16) for (let x = 0; x < 144; x += 16) draw(ctx, "tile_wall", x, y);
      for (let x = 0; x < 144; x += 16) draw(ctx, "tile_floor", x, 46);
      fill("#314560", 0, 0, 144, 2);
      const props = { engineering: "floor_engineering", research: "floor_research", testing: "floor_testing", lobby: "prop_arcade", rooftop: "prop_telescope" };
      const prop = props[look.dept] || "plant";
      draw(ctx, prop, 4, 53 - frames[prop].h);
      draw(ctx, `sign_${look.dept || "lobby"}`, 73, 1);
      draw(ctx, "plant", 122, 29);
      draw(ctx, "chair_back", 54, 14);
      draw(ctx, thinking ? "screen_code" : "screen_idle", 78, 18);
      const made = bot(look, "sit_0", thinking ? "talk" : "idle");
      ctx.drawImage(made.canvas, 65 + made.x, 45 + made.y);
      draw(ctx, "desk_occupied", 50, 36);
      draw(ctx, look.lead ? "item_trophy" : "item_mug", 50, 29);
      const w = textWidth(plate, "tiny");
      if (plate && canSpell(plate, "tiny") && w <= 42) {
        fill("#070b14", 71 - Math.ceil(w / 2), 43, w + 6, 9);
        fill(look.color, 72 - Math.ceil(w / 2), 44, w + 4, 7);
        text(ctx, plate, 74 - Math.ceil(w / 2), 45, "#070b14", "tiny");
      }
      return canvas;
    }

    // Swaps in a finished picture for one frame. Flat magenta becomes see-through.
    function replace(name, image) {
      const item = frames[name];
      if (!item) return false;
      const { canvas, ctx } = surface(item.w, item.h);
      ctx.drawImage(image, 0, 0, image.width, image.height, 0, 0, item.w, item.h);
      const data = ctx.getImageData(0, 0, item.w, item.h);
      for (let i = 0; i < data.data.length; i += 4) {
        if (data.data[i] > 200 && data.data[i + 1] < 70 && data.data[i + 2] > 200) data.data[i + 3] = 0;
      }
      ctx.putImageData(data, 0, 0);
      swaps.set(name, canvas);
      cache.clear();
      return true;
    }

    return { draw, text, textWidth, canSpell, plate, bot, smallBot, portrait, deskScene, replace, surface, has: (name) => Boolean(frames[name]) };
  }

  globalThis.BotWorldSprites = { create, REPEAT };
})();
