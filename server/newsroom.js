import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { JOURNALIST_MODEL, JOURNALIST_TIMEOUT_MS, withJournalistLimit } from "./journalist.js";

const DRAFT_DIR = process.env.LIMELAB_NEWSROOM_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "newsroom");
const EXAMPLE_FILE = path.join(DRAFT_DIR, "example-script.md");
const SAVE_DIR = path.join(DRAFT_DIR, "Newsroom");
const DEFAULT_MODEL = JOURNALIST_MODEL;

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

function exampleScript() {
  let text = "";
  try { text = fs.readFileSync(EXAMPLE_FILE, "utf8"); } catch { return ""; }
  const start = text.indexOf("## Recommended script");
  const end = text.indexOf("## Alternative script");
  if (start >= 0 && end > start) return text.slice(start, end).trim();
  return text.slice(0, 2500);
}

const WRITER_RULES = [
  "You are the Journalist in the LimeLab Newsroom, writing for the Newsroom.",
  "The anchor is Desmond Puddle, a fictional clay news anchor: deep, slow, deadpan and world-weary. He never smiles.",
  "Tone: dark jokes, but YouTube-safe. Punch at institutions, politicians, corporations and absurdity.",
  "Never punch at real private people or protected groups. No defamation of real people. No graphic violence.",
  "Every script must be labelled SATIRE.",
  "Comedy rules:",
  "- Use concrete absurd images, not vague commentary.",
  "- Escalate: each beat should be stranger or worse than the one before.",
  "- End with a callback to the opening image.",
  "- Keep the delivery deadpan. Do not explain the joke.",
  "- The last spoken line is exactly: That's all the nonsense. Please forget most of it.",
  "Format, matching the example:",
  "- A title line.",
  "- Spoken lines start with DESMOND:",
  "- Use [ON-SCREEN TEXT] and [CUTAWAY] cues.",
  "- About 120 to 150 spoken words, 45 to 60 seconds at a slow deadpan pace.",
  "- Include [ON-SCREEN TEXT] SATIRE near the start.",
].join("\n");

async function chat(ollamaBase, model, messages, temperature = 0.8, journalist = false) {
  if (journalist) return withJournalistLimit((signal) => chatRequest(ollamaBase, model, messages, temperature, signal));
  return chatRequest(ollamaBase, model, messages, temperature, AbortSignal.timeout(240000));
}

async function chatRequest(ollamaBase, model, messages, temperature, signal) {
  const res = await fetch(ollamaBase + "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      think: false,
      options: { temperature, num_ctx: /^gemma4(:|$)/i.test(String(model || "")) ? 16384 : 8192 },
      messages,
    }),
    signal,
  });
  if (!res.ok) throw new Error("Ollama responded with HTTP " + res.status);
  const raw = await res.text();
  let text = "";
  try { text = JSON.parse(raw).message?.content || ""; } catch {
    text = raw.split(/\r?\n/).filter(Boolean).map((line) => {
      try { return JSON.parse(line).message?.content || ""; } catch { return ""; }
    }).join("");
  }
  return String(text).replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

function slugify(text) {
  return String(text || "script").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "script";
}

function spokenWords(script) {
  return String(script || "").split(/\r?\n/)
    .filter((line) => /^\s*DESMOND:/i.test(line))
    .join(" ")
    .replace(/DESMOND:/gi, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

export function createNewsroom({ dataDir, queue, ollamaBase, log = () => {} }) {
  const file = path.join(dataDir, "newsroom.json");
  const state = readJson(file, { settings: { model: DEFAULT_MODEL }, pitches: [], scripts: [], notes: [] });
  if (!state.settings) state.settings = { model: DEFAULT_MODEL };
  if (!state.settings.model) state.settings.model = DEFAULT_MODEL;
  for (const key of ["pitches", "scripts", "notes"]) if (!Array.isArray(state[key])) state[key] = [];

  function save() { writeJson(file, state); }

  async function installed() {
    const res = await fetch(ollamaBase + "/api/tags");
    const data = await res.json();
    return (data.models || []).map((m) => m.name || m.model).filter((name) => name && !/embed|rerank/i.test(name));
  }

  async function writerModel(requested) {
    const names = await installed();
    const wanted = String(requested || state.settings.model || DEFAULT_MODEL);
    if (names.includes(wanted)) return wanted;
    if (names.includes(DEFAULT_MODEL)) return DEFAULT_MODEL;
    throw Object.assign(new Error("The Journalist's model is not installed: " + wanted), { status: 400 });
  }

  function snapshot() {
    return {
      settings: state.settings,
      pitches: state.pitches,
      scripts: state.scripts,
      notes: state.notes,
      journalist: {
        id: "role:journalist",
        name: "Journalist",
        model: state.settings.model,
        generationTimeoutSeconds: JOURNALIST_TIMEOUT_MS / 1000,
        role: "Journalist",
      },
    };
  }

  async function makePitches(count, topic) {
    const n = Math.min(8, Math.max(1, Number(count) || 3));
    const model = await writerModel();
    const prompt = [
      WRITER_RULES,
      "Write " + n + " story pitches for the Newsroom.",
      topic ? "Topic hint: " + topic : "Pick different absurd news topics.",
      "Each pitch is one line:",
      "HEADLINE | ANGLE",
      "The headline is a one-line fake headline. The angle is one sentence.",
      "Do not number them with extra commentary. Return only the pitch lines.",
    ].join("\n\n");
    const text = await queue.run("newsroom", "Newsroom pitches", () => chat(ollamaBase, model, [
      { role: "system", content: WRITER_RULES },
      { role: "user", content: prompt },
    ], 0.9, true), { priority: 2 });
    const pitches = [];
    for (const line of text.split(/\r?\n/)) {
      const clean = line.replace(/^\s*[-*\d.)]+\s*/, "").trim();
      if (!clean || !clean.includes("|")) continue;
      if (/^headline\s*\|/i.test(clean)) continue;
      const [headline, ...rest] = clean.split("|");
      const angle = rest.join("|").trim();
      if (!headline.trim() || !angle) continue;
      pitches.push({
        id: randomUUID(),
        headline: headline.trim().replace(/^HEADLINE:\s*/i, ""),
        angle: angle.replace(/^ANGLE:\s*/i, ""),
        model,
        createdAt: new Date().toISOString(),
      });
      if (pitches.length >= n) break;
    }
    if (!pitches.length) throw new Error("The Journalist did not return pitches in the expected form.");
    state.pitches = pitches.concat(state.pitches).slice(0, 40);
    state.notes.unshift({ at: new Date().toISOString(), text: "Pitched " + pitches.length + " stories with " + model + "." });
    state.notes = state.notes.slice(0, 40);
    save();
    log("Newsroom pitches: " + pitches.length + " with " + model);
    return { pitches, raw: text, model };
  }

  async function writeScript(pitchId, requestedModel) {
    const pitch = state.pitches.find((item) => item.id === pitchId);
    if (!pitch) throw Object.assign(new Error("That pitch was not found."), { status: 404 });
    const model = await writerModel(requestedModel);
    const example = exampleScript();
    const prompt = [
      "Here is the approved example of the voice and format. Match its shape, pace and deadpan jokes.",
      example,
      "Now write a new script for this pitch.",
      "Headline: " + pitch.headline,
      "Angle: " + pitch.angle,
      "Return only the script.",
    ].join("\n\n");
    const text = await queue.run("newsroom", "Newsroom script with " + model, () => chat(ollamaBase, model, [
      { role: "system", content: WRITER_RULES },
      { role: "user", content: prompt },
    ], 0.7, true), { priority: 2 });
    const script = {
      id: randomUUID(),
      pitchId: pitch.id,
      headline: pitch.headline,
      angle: pitch.angle,
      model,
      script: text,
      spokenWords: spokenWords(text),
      review: null,
      createdAt: new Date().toISOString(),
      savedPath: null,
    };
    state.scripts.unshift(script);
    state.notes.unshift({ at: script.createdAt, text: "Wrote a script for \"" + pitch.headline + "\" with " + model + "." });
    state.notes = state.notes.slice(0, 40);
    save();
    log("Newsroom script: " + pitch.headline + " with " + model);
    return script;
  }

  async function reviewScript(scriptId) {
    const script = state.scripts.find((item) => item.id === scriptId);
    if (!script) throw Object.assign(new Error("That script was not found."), { status: 404 });
    const names = await installed();
    const reviewer = names.includes("gemma4:12b") ? "gemma4:12b" : names.find((name) => name !== script.model);
    if (!reviewer) throw new Error("No reviewer model is installed.");
    const prompt = [
      "You are the LimeLab Reviewer. Review this satirical YouTube Shorts script.",
      "Check YouTube safety: satire label, no attacks on real private people or protected groups, no real-person defamation, no graphic violence.",
      "Then punch it up: concrete absurd images, escalation, a callback ending, deadpan delivery, and the sign-off \"That's all the nonsense. Please forget most of it.\"",
      "Keep the format: DESMOND lines, [ON-SCREEN TEXT], [CUTAWAY], 45 to 60 seconds.",
      "Reply in this exact shape:",
      "NOTES:",
      "- short notes",
      "REVISED SCRIPT:",
      "the full revised script",
      "",
      "SCRIPT:",
      script.script,
    ].join("\n");
    const text = await queue.run("newsroom", "Newsroom review", () => chat(ollamaBase, reviewer, [
      { role: "system", content: "You review satire for safety and comic timing. Be specific and keep the revised script complete." },
      { role: "user", content: prompt },
    ], 0.4), { priority: 2 });
    const split = text.split(/REVISED SCRIPT:/i);
    const notes = (split[0] || text).replace(/^NOTES:/i, "").trim();
    const revised = (split[1] || "").trim();
    script.review = {
      model: reviewer,
      notes,
      revised,
      raw: text,
      reviewedAt: new Date().toISOString(),
    };
    save();
    log("Newsroom review: " + script.headline + " by " + reviewer);
    return script;
  }

  function saveApproved(scriptId, useRevised) {
    const script = state.scripts.find((item) => item.id === scriptId);
    if (!script) throw Object.assign(new Error("That script was not found."), { status: 404 });
    const body = useRevised && script.review?.revised ? script.review.revised : script.script;
    const now = new Date(); const day = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-" + String(now.getDate()).padStart(2, "0");
    const modelSlug = String(script.model || "model").replace(/[^a-z0-9.]+/gi, "-");
    const name = day + "-" + slugify(script.headline) + "-" + modelSlug + ".md";
    fs.mkdirSync(SAVE_DIR, { recursive: true });
    const dest = path.join(SAVE_DIR, name);
    const md = [
      "# " + script.headline,
      "",
      "SATIRE",
      "",
      "Journalist model: " + script.model,
      "Angle: " + script.angle,
      "",
      body.trim(),
      "",
    ].join("\n");
    fs.writeFileSync(dest, md, "utf8");
    script.savedPath = dest;
    script.approvedAt = new Date().toISOString();
    save();
    return { path: dest, script };
  }

  function mount(app) {
    app.get("/api/newsroom", async (_req, res) => {
      try {
        const models = await installed();
        res.json({ ...snapshot(), models });
      } catch (error) {
        res.json({ ...snapshot(), models: [], error: error.message });
      }
    });
    app.post("/api/newsroom/settings", async (req, res) => {
      try {
        const model = await writerModel(req.body?.model);
        state.settings.model = model;
        save();
        res.json({ settings: state.settings });
      } catch (error) {
        res.status(error.status || 500).json({ error: error.message });
      }
    });
    app.post("/api/newsroom/pitches", async (req, res) => {
      try { res.json(await makePitches(req.body?.count, req.body?.topic)); }
      catch (error) { res.status(error.status || 500).json({ error: error.message }); }
    });
    app.post("/api/newsroom/script", async (req, res) => {
      try { res.status(202).json({ script: await writeScript(req.body?.pitchId, req.body?.model) }); }
      catch (error) { res.status(error.status || 500).json({ error: error.message }); }
    });
    app.post("/api/newsroom/review", async (req, res) => {
      try { res.json({ script: await reviewScript(req.body?.scriptId) }); }
      catch (error) { res.status(error.status || 500).json({ error: error.message }); }
    });
    app.post("/api/newsroom/save", (req, res) => {
      try { res.json(saveApproved(req.body?.scriptId, req.body?.revised !== false)); }
      catch (error) { res.status(error.status || 500).json({ error: error.message }); }
    });
  }

  return { mount, snapshot };
}
