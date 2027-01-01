window.BotWorldStaff = () => state.staff;
window.BotWorldOfficeSync = () => syncOffice();

const SUGGESTED_PROMPTS = [
  { title: "Research a topic", detail: "Give me a clear briefing on how mixture-of-experts models work." },
  { title: "Write a small script", detail: "Write a Python script that renames photos by date taken." },
  { title: "Plan a test", detail: "Help me design a short test plan for a local chat app." },
  { title: "Debug with me", detail: "I will paste an error next. Ask questions before guessing." },
];

const SUGGESTED_MODELS = [
  "llama3.2",
  "llama3.1:8b",
  "qwen2.5:7b",
  "qwen2.5:14b",
  "qwen2.5-coder:7b",
  "gemma3:4b",
  "llava",
  "llama3.2-vision",
];

// Good first hires for each floor, offered when a vacant desk is clicked.
const HIRES_BY_FLOOR = {
  lobby: ["llama3.2", "gemma3:4b"],
  engineering: ["qwen2.5-coder:7b", "deepseek-coder:6.7b", "codellama:7b"],
  research: ["llava", "deepseek-r1:8b", "gemma2:9b"],
  testing: ["mistral", "llama3.1:8b", "phi3"],
  rooftop: ["gemma3:4b", "phi3"],
};
const { FLOORS, assignStaff, addLibrarian, LIBRARIAN, addCompanyRoles, COMPANY_ROLE_IDS } = window.BotWorldRoles;
const isVirtualBot = (name) => name === LIBRARIAN || COMPANY_ROLE_IDS.includes(name);

const state = {
  ollamaOk: false,
  ollamaVersion: null,
  models: [],
  modelInfo: {},
  staff: {},
  hireFor: null,
  running: [],
  conversations: [],
  bots: {},
  activeId: null,
  lastModel: null,
  view: "lobby",
  selectedBot: null,
  generating: false,
  streamChatId: null,
  abort: null,
  attachments: [],
  renameId: null,
  editingBot: null,
  gpu: "Local GPU",
  liveTok: 0,
  streamStarted: 0,
  streamTokens: 0,
};

const els = {
  app: document.getElementById("app"),
  status: document.getElementById("ollama-status"),
  gpu: document.getElementById("gpu-status"),
  lobby: document.getElementById("lobby-view"),
  chatView: document.getElementById("chat-view"),
  officeCanvas: document.getElementById("office-canvas"),
  archive: document.getElementById("archive"),
  railBot: document.getElementById("rail-bot"),
  chatList: document.getElementById("chat-list"),
  chatTitle: document.getElementById("chat-title"),
  chatKicker: document.getElementById("chat-kicker"),
  liveMeter: document.getElementById("live-meter"),
  banner: document.getElementById("banner"),
  notice: document.getElementById("notice"),
  empty: document.getElementById("empty-state"),
  emptyBot: document.getElementById("empty-bot"),
  emptyTitle: document.getElementById("empty-title"),
  suggestions: document.getElementById("suggestions"),
  messages: document.getElementById("messages"),
  thread: document.getElementById("thread"),
  prompt: document.getElementById("prompt"),
  sendBtn: document.getElementById("send-btn"),
  stopBtn: document.getElementById("stop-btn"),
  regenBtn: document.getElementById("regen-btn"),
  attachBtn: document.getElementById("attach-btn"),
  fileInput: document.getElementById("file-input"),
  attachments: document.getElementById("attachments"),
  settings: document.getElementById("settings-panel"),
  systemPrompt: document.getElementById("system-prompt"),
  temperature: document.getElementById("temperature"),
  tempValue: document.getElementById("temp-value"),
  numCtx: document.getElementById("num-ctx"),
  modelsDialog: document.getElementById("models-dialog"),
  modelTable: document.getElementById("model-table"),
  pullName: document.getElementById("pull-name"),
  pullBtn: document.getElementById("pull-btn"),
  pullSuggestions: document.getElementById("pull-suggestions"),
  pullProgress: document.getElementById("pull-progress"),
  pullStatus: document.getElementById("pull-status"),
  pullBar: document.getElementById("pull-bar"),
  renameDialog: document.getElementById("rename-dialog"),
  renameInput: document.getElementById("rename-input"),
  botDialog: document.getElementById("bot-dialog"),
  botName: document.getElementById("bot-name"),
  botRole: document.getElementById("bot-role"),
  botTag: document.getElementById("bot-tag"),
  botDept: document.getElementById("bot-dept"),
  botShell: document.getElementById("bot-shell"),
  botAccessory: document.getElementById("bot-accessory"),
  botPersonality: document.getElementById("bot-personality"),
  botUsePersonality: document.getElementById("bot-use-personality"),
  botPreview: document.getElementById("bot-preview"),
  hireLead: document.getElementById("hire-lead"),
  officeTip: document.getElementById("office-tip"),
  roster: document.getElementById("roster"),
  rosterList: document.getElementById("roster-list"),
  teamBtn: document.getElementById("team-btn"),
  toast: document.getElementById("toast"),
};

window.marked?.setOptions({ gfm: true, breaks: true });

function uid() {
  return crypto.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function now() {
  return new Date().toISOString();
}

function activeChat() {
  return state.conversations.find((chat) => chat.id === state.activeId) || null;
}

function formatBytes(bytes) {
  if (!bytes && bytes !== 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function formatTime(iso) {
  try {
    return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  } catch {
    return "";
  }
}

function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.remove("hidden");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => els.toast.classList.add("hidden"), 2600);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function detectGpu() {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    const raw = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || "") : "";
    if (!raw || /llvmpipe|swiftshader|softpipe/i.test(raw)) return "Local GPU";
    const match = raw.match(/(RTX\s*\d+\s*\w*|GTX\s*\d+\s*\w*|RX\s*\d+\s*\w*|Arc\s*\w+|Apple M\d\w*|Intel[^,\]]+)/i);
    return (match ? match[0] : raw).replace(/\s+/g, " ").slice(0, 28);
  } catch {
    return "Local GPU";
  }
}

// Everyone's name, role, floor, desk and look. New findings are saved, so nobody changes seats later.
function updateStaff() {
  if (!state.models.some((model) => model.name === LIBRARIAN)) state.models.push({ name: LIBRARIAN, details: {} });
  for (const id of COMPANY_ROLE_IDS) if (!state.models.some((model) => model.name === id)) state.models.push({ name: id, details: {} });
  const { staff, changes: found } = assignStaff({ models: state.models.filter((model) => !isVirtualBot(model.name)), infos: state.modelInfo, bots: state.bots });
  addLibrarian(staff);
  addCompanyRoles(staff);
  state.staff = staff;
  if (!saved || !Object.keys(found).length) return;
  Object.assign(state.bots, found);
  persist();
}

function botProfile(modelName) {
  if (state.staff[modelName]) return state.staff[modelName];
  // Let go, or not loaded yet: described on its own, with nothing saved.
  return assignStaff({ models: [{ name: modelName || "bot" }], bots: state.bots }).staff[modelName || "bot"];
}

const pictures = new Map();

function pictureOf(key, paint) {
  if (!pictures.has(key)) {
    if (pictures.size > 200) pictures.clear();
    const canvas = paint();
    if (!canvas) return "botworld.png"; // the artwork didn't load
    pictures.set(key, canvas.toDataURL());
  }
  return pictures.get(key);
}

// The same bot as in the office, head and shoulders.
function avatarHtml(modelName, { thinking = false, size = 108 } = {}) {
  const { look } = botProfile(modelName);
  const src = pictureOf(`${JSON.stringify(look)}|${thinking}`, () => window.BotWorldOffice.portrait(look, { thinking }));
  return `<img class="bot-pic${thinking ? " busy" : ""}" src="${src}" width="${size}" height="${size}" alt="" />`;
}

function deskScene(modelName, { thinking = false } = {}) {
  const { look, plate } = botProfile(modelName);
  const src = pictureOf(`desk|${JSON.stringify(look)}|${plate}|${thinking}`, () => window.BotWorldOffice.deskScene(look, plate, { thinking }));
  return `<img class="desk-scene" src="${src}" alt="" />`;
}

function renderMarkdown(text) {
  // Without both libraries, plain text is the safe way to show a reply.
  if (!window.marked || !window.DOMPurify) return `<p>${escapeHtml(text || "").replaceAll("\n", "<br>")}</p>`;
  const raw = marked.parse(text || "");
  const clean = DOMPurify.sanitize(raw, { USE_PROFILES: { html: true } });
  const wrap = document.createElement("div");
  wrap.innerHTML = clean;
  wrap.querySelectorAll("pre code").forEach((block) => {
    const pre = block.parentElement;
    const lang = [...block.classList].find((name) => name.startsWith("language-"))?.slice(9) || "code";
    try { hljs.highlightElement(block); } catch { /* keep plain code */ }
    const box = document.createElement("div");
    box.className = "code-wrap";
    const head = document.createElement("div");
    head.className = "code-head";
    head.innerHTML = `<span>${escapeHtml(lang)}</span>`;
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "copy-code";
    copy.textContent = "Copy";
    head.appendChild(copy);
    pre.replaceWith(box);
    box.append(head, pre);
  });
  wrap.querySelectorAll("a").forEach((link) => {
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  });
  return wrap.innerHTML;
}

function chatsForBot(modelName) {
  return state.conversations.filter((chat) => (chat.model || "") === modelName);
}

function createConversation(modelName = state.selectedBot || state.lastModel || state.models[0]?.name || "") {
  const chat = {
    id: uid(),
    title: "New chat",
    titleLocked: false,
    createdAt: now(),
    updatedAt: now(),
    model: modelName,
    systemPrompt: "",
    temperature: 0.7,
    numCtx: 4096,
    messages: [],
  };
  state.conversations.unshift(chat);
  state.activeId = chat.id;
  state.selectedBot = modelName;
  state.lastModel = modelName;
  state.view = "chat";
  persist();
  render();
  els.prompt.focus();
  return chat;
}

function ensureChat() {
  if (!activeChat()) createConversation();
  return activeChat();
}

const { cleanChat, snapshot, changes, merge } = window.BotWorldStore;
let saved = null; // what the server has; null until the chats have loaded
let savedRev = 0; // the server's revision number for it
let persistTimer = null;
let saving = null;
let saveAgain = false;
let saveFailed = false;

function persist() {
  if (!saved || closed) return; // never write over chats this window hasn't seen
  clearTimeout(persistTimer);
  persistTimer = setTimeout(saveNow, 180);
}

// One save at a time. A change made during a save goes out in the next one.
async function saveNow() {
  clearTimeout(persistTimer);
  persistTimer = null;
  if (!saved || closed) return;
  if (saving) {
    saveAgain = true;
    await saving;
    return;
  }
  saving = (async () => {
    do {
      saveAgain = false;
      await saveOnce();
    } while (saveAgain && !saveFailed);
  })();
  try { await saving; } finally { saving = null; }
}

// Another window saved since this one last looked: join both sets of changes, then save the result.
function joinNewerStore({ store, recovered, backup }) {
  // A lower revision means the file was replaced or lost, which is no reason to drop chats from here.
  const replaced = recovered === false || store.rev < savedRev;
  const joined = merge({
    saved: replaced ? snapshot([], {}) : saved,
    mine: state.conversations,
    theirs: store.conversations,
    mineBots: state.bots,
    theirBots: store.bots,
    busyId: state.streamChatId,
    newId: uid,
  });
  state.conversations = joined.conversations;
  state.bots = joined.bots;
  saved = snapshot(store.conversations, store.bots);
  savedRev = store.rev;
  if (state.activeId && !activeChat()) {
    state.activeId = null;
    state.view = "lobby";
  }
  if (recovered === false) {
    showNotice("The chat file on disk was damaged", `The chats open in this window have been saved again. The damaged file is kept at ${backup}`);
  }
  updateStaff();
  render();
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    toast("Could not copy. Click the window and try again.");
    return false;
  }
}

async function saveOnce(triesLeft = 5) {
  const sent = snapshot(state.conversations, state.bots);
  try {
    const res = await fetch("/api/store", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rev: savedRev,
        activeId: state.activeId,
        lastModel: state.lastModel,
        view: state.view,
        bots: state.bots,
        conversations: state.conversations.map(cleanChat),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 409 && data.store && triesLeft > 0) {
      joinNewerStore(data);
      await saveOnce(triesLeft - 1);
      return;
    }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    saved = sent;
    savedRev = data.rev;
    saveFailed = false;
  } catch (error) {
    console.error("Save failed:", error);
    if (!saveFailed) toast("Could not save the office to disk. Trying again shortly.");
    saveFailed = true;
    clearTimeout(persistTimer);
    persistTimer = setTimeout(saveNow, 5000);
  }
}

// The window is closing: send what hasn't been confirmed. keepalive requests outlive the page but
// share a 64 KB allowance, so very large chats go separately as a best effort.
function flushOnClose() {
  if (!saved || closed) return;
  const change = changes(saved, state.conversations, state.bots);
  if (!persistTimer && !saving && !change.chats.length && !change.removed.length && !Object.keys(change.bots).length) return;
  const send = (chats, rest = { removed: [] }) => {
    const body = new Blob([JSON.stringify({ activeId: state.activeId, lastModel: state.lastModel, ...rest, chats })], { type: "application/json" });
    fetch("/api/store/changes", { method: "POST", body, keepalive: body.size < 60000 }).catch(() => {});
  };
  const small = [];
  const large = [];
  let room = 50000;
  for (const chat of change.chats) {
    const { size } = new Blob([JSON.stringify(chat)]);
    if (size <= room) {
      room -= size;
      small.push(chat);
    } else {
      large.push(chat);
    }
  }
  send(small, { removed: change.removed, bots: change.bots });
  for (const chat of large) send([chat]);
}

async function loadStore() {
  const res = await fetch("/api/store");
  const store = await res.json();
  if (!res.ok) throw new Error(store.error || `Chats could not be loaded (${res.status})`);
  if (store.recovered === false) {
    showNotice("Your saved chats could not be read", `The chat file is damaged, so LimeLab opened with an empty office. Nothing was thrown away: the damaged file is kept at ${store.backup}`);
  } else if (store.migrated) {
    showNotice("Your chats were updated to the current format", `The original file is kept at ${store.backup}`);
  }
  state.conversations = Array.isArray(store.conversations) ? store.conversations : [];
  state.bots = store.bots && typeof store.bots === "object" ? store.bots : {};
  state.activeId = store.activeId;
  state.lastModel = store.lastModel;
  state.view = "lobby";
  for (const chat of state.conversations) {
    if (!chat.model && state.lastModel) chat.model = state.lastModel;
    for (const message of chat.messages) {
      delete message.streaming; // nothing is streaming in a window that has just opened
      if (message.role === "assistant" && !message.content && !message.thinking && !message.error) message.error = "This reply was interrupted.";
    }
  }
  if (state.activeId && activeChat()) state.selectedBot = activeChat().model || state.lastModel;
  saved = snapshot(state.conversations, state.bots);
  savedRev = store.rev || 0;
}

async function refreshHealth() {
  try {
    const res = await fetch("/api/health");
    const data = await res.json();
    state.ollamaOk = Boolean(data.ok);
    state.ollamaVersion = data.version || null;
    if (state.ollamaOk) {
      els.status.textContent = `Ollama ${data.version} · ${data.modelCount} bot${data.modelCount === 1 ? "" : "s"}`;
      els.status.className = "pill ok";
      hideBanner();
      await refreshModels();
      await refreshRunning();
    } else {
      showOllamaDown(data);
    }
  } catch {
    showOllamaDown({
      hint: "Start Ollama, then click Retry. On Windows, open the Ollama app and wait until the tray icon appears.",
    });
  }
  render();
}

async function refreshRunning() {
  try {
    const res = await fetch("/api/ollama/ps");
    if (!res.ok) return;
    const data = await res.json();
    state.running = Array.isArray(data.models) ? data.models.map((item) => item.name || item.model) : [];
  } catch {
    state.running = [];
  }
}

function showOllamaDown(data = {}) {
  state.ollamaOk = false;
  els.status.textContent = "Ollama is not running";
  els.status.className = "pill down";
  els.banner.classList.remove("hidden");
  els.banner.innerHTML = `
    <div>
      <strong>Ollama isn't running</strong>
      <p>${escapeHtml(data.hint || "Start Ollama on this PC, then retry. LimeLab talks to Ollama at localhost:11434.")}</p>
    </div>
    <button class="btn btn-primary" id="retry-ollama" type="button">Retry</button>
  `;
  document.getElementById("retry-ollama")?.addEventListener("click", () => refreshHealth());
}

// Problems with BotWorld itself. Kept apart from the Ollama banner, so a healthy Ollama can't hide them.
function showNotice(title, detail, actionLabel = "Dismiss", action = () => els.notice.classList.add("hidden")) {
  els.notice.innerHTML = `
    <div>
      <strong>${escapeHtml(title)}</strong>
      <p>${escapeHtml(detail)}</p>
    </div>
    <button class="btn btn-ghost" type="button">${escapeHtml(actionLabel)}</button>
  `;
  els.notice.querySelector("button").addEventListener("click", action);
  els.notice.classList.remove("hidden");
}

function hideBanner() {
  els.banner.classList.add("hidden");
  els.banner.innerHTML = "";
}

async function refreshModels() {
  const res = await fetch("/api/ollama/tags");
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    if (data.code === "OLLAMA_DOWN") showOllamaDown(data);
    return;
  }
  const data = await res.json();
  const models = Array.isArray(data.models) ? data.models : [];
  // Meet everyone before seating them, so a slow answer can't put a bot on the wrong floor.
  await Promise.all(models.map((model) => loadModelInfo(model.name, model.digest)));
  for (const name of Object.keys(state.modelInfo)) if (!models.some((model) => model.name === name)) delete state.modelInfo[name];
  state.models = models;
  updateStaff();
  if (!state.lastModel && state.models[0]) state.lastModel = state.models[0].name;
}

// What Ollama says a model can do. Asked once per model; if it won't say, the name has to do.
async function loadModelInfo(name, digest = "") {
  const known = state.modelInfo[name];
  if (known && known.digest === digest && (known.capabilities || known.tries >= 3)) return;
  const tries = known?.digest === digest ? known.tries + 1 : 1;
  const info = { digest, tries };
  try {
    const res = await fetch("/api/ollama/show", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: name }),
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const data = await res.json();
      info.capabilities = Array.isArray(data.capabilities) ? data.capabilities : [];
      if (data.details?.family) info.family = data.details.family;
      if (data.details?.parameter_size) info.parameter_size = data.details.parameter_size;
    }
  } catch { /* the name rules still apply */ }
  state.modelInfo[name] = info;
}

function currentModel() {
  return activeChat()?.model || state.selectedBot || state.lastModel || "";
}

// True when we know the installed models and this isn't one of them.
function isLetGo(modelName) {
  if (!state.ollamaOk || !modelName) return false;
  return !state.models.some((model) => model.name === modelName || model.name === `${modelName}:latest`);
}

function botStatus(modelName) {
  if (state.generating && currentModel() === modelName) return "thinking";
  if (state.running.includes(modelName)) return "warm";
  return "idle";
}

function openBot(modelName) {
  window.BotWorldOffice.point(null);
  state.selectedBot = modelName;
  state.lastModel = modelName;
  const existing = chatsForBot(modelName)[0];
  if (existing) state.activeId = existing.id;
  else createConversation(modelName);
  state.view = "chat";
  persist();
  render();
  els.prompt.focus();
}

window.LimeLabOpenBot = openBot;
window.LimeLabFirstChatBot = () => {
  const models = (state.models || []).map((m) => m.name).filter((name) => name && !/embed|rerank/i.test(name) && name !== 'librarian:botworld');
  return models.includes('qwen2.5:14b') ? 'qwen2.5:14b' : (models[0] || null);
};

function showLobby() {
  state.view = "lobby";
  persist();
  render();
}

function syncOffice() {
  window.BotWorldOffice?.sync({
    models: state.models,
    generating: state.generating ? currentModel() : null,
    liveTok: state.liveTok,
    staff: state.staff,
    jobs: window.BotWorldTaskJobs ? window.BotWorldTaskJobs() : [],
  });
}

function chatCount(modelName) {
  return state.conversations.filter((chat) => chat.model === modelName && chat.messages.length).length;
}

// The team list beside the office: everyone by floor, whatever they are up to.
function renderRoster() {
  els.teamBtn.setAttribute("aria-expanded", String(!els.roster.classList.contains("hidden")));
  if (els.roster.classList.contains("hidden")) return;
  const scroll = els.rosterList.scrollTop;
  els.rosterList.innerHTML = state.models.length ? "" : `<p class="roster-empty">Nobody yet. Hire a bot to get started.</p>`;
  for (const floor of FLOORS) {
    const team = state.models.map((model) => state.staff[model.name]).filter((person) => person?.dept === floor.id);
    if (!team.length) continue;
    const heading = document.createElement("h3");
    heading.textContent = floor.title;
    heading.style.setProperty("--floor", floor.color);
    els.rosterList.appendChild(heading);
    for (const person of team) {
      const status = { thinking: "Replying", warm: "Awake", idle: "Resting" }[botStatus(person.model)];
      const chats = chatCount(person.model);
      const row = document.createElement("div");
      row.className = "roster-row";
      row.title = window.LimeLabModelLabels ? window.LimeLabModelLabels.bot(person) : "";
      row.innerHTML = `
        <button class="roster-open" type="button">
          ${avatarHtml(person.model, { size: 48 })}
          <span>
            <strong>${escapeHtml(person.name)}</strong>
            <em>${escapeHtml(person.role)} · ${status}</em>
            <small>${chats} chat${chats === 1 ? "" : "s"} · ${escapeHtml(person.model)}</small>
          </span>
        </button>
        <button class="icon-btn roster-edit" type="button" title="Edit bot" aria-label="Edit ${escapeHtml(person.name)}">✎</button>
      `;
      row.querySelector(".roster-open").addEventListener("click", () => openBot(person.model));
      if (person.librarian || person.companyRole) row.querySelector(".roster-edit").remove();
      else row.querySelector(".roster-edit").addEventListener("click", () => openBotEditor(person.model));
      row.addEventListener("mouseenter", () => window.BotWorldOffice.point(person.model));
      row.addEventListener("mouseleave", () => window.BotWorldOffice.point(null));
      els.rosterList.appendChild(row);
    }
  }
  els.rosterList.scrollTop = scroll;
}

// The card by the pointer: full name and raw model tag, or an offer to fill an empty desk.
function showOfficeTip(found, event) {
  const tip = els.officeTip;
  tip.classList.toggle("hidden", !found);
  if (!found) return;
  if (found.model) {
    const person = botProfile(found.model);
    tip.innerHTML = `<strong>${escapeHtml(person.name)}</strong><span>${escapeHtml(person.role)} · ${escapeHtml(person.floorTitle)}</span><code>${escapeHtml(found.model)}</code>`;
  } else {
    const floor = FLOORS.find((item) => item.id === found.dept);
    tip.innerHTML = `<strong>Vacant desk</strong><span>${escapeHtml(floor.title)} · click to hire a bot for it</span>`;
  }
  const box = els.lobby.getBoundingClientRect();
  const x = event.clientX - box.left + 16;
  const y = event.clientY - box.top + 18;
  tip.style.left = `${Math.max(8, Math.min(x, box.width - tip.offsetWidth - 8))}px`;
  tip.style.top = `${y + tip.offsetHeight > box.height - 8 ? y - tip.offsetHeight - 30 : y}px`;
}

function renderLobby() {
  syncOffice();
  renderRoster();
  const installed = new Set(state.models.map((model) => model.name));
  const archived = state.conversations.filter((chat) => chat.model && !installed.has(chat.model) && chat.messages.length);
  els.archive.classList.toggle("hidden", !archived.length);
  els.archive.innerHTML = archived.length
    ? `<h2>Chats from bots no longer on the floor</h2><div class="archive-list">${archived.map((chat) => `<button class="chip" data-id="${escapeHtml(chat.id)}" type="button">${escapeHtml(chat.title)}</button>`).join("")}</div>`
    : "";
  els.archive.querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => {
      const chat = state.conversations.find((item) => item.id === button.dataset.id);
      if (!chat) return;
      state.activeId = chat.id;
      state.selectedBot = chat.model;
      state.view = "chat";
      persist();
      render();
    });
  });
}

function renderRail() {
  const modelName = currentModel();
  const profile = botProfile(modelName);
  const status = botStatus(modelName);
  els.railBot.innerHTML = `
    ${avatarHtml(modelName, { thinking: status === "thinking", size: 92 })}
    <strong>${escapeHtml(profile.name)}</strong>
    <span>${escapeHtml(profile.role)} · ${escapeHtml(profile.floorTitle)}</span>
    <button class="btn btn-ghost" id="edit-bot-btn" type="button">Edit bot</button>
  `;
  document.getElementById("edit-bot-btn")?.addEventListener("click", () => openBotEditor(modelName));

  const chats = chatsForBot(modelName);
  els.chatList.innerHTML = "";
  if (!chats.length) {
    els.chatList.innerHTML = `<div class="chat-meta" style="padding:8px">No chats yet</div>`;
    return;
  }
  for (const chat of chats) {
    const item = document.createElement("div");
    item.className = `chat-item${chat.id === state.activeId ? " active" : ""}`;
    item.innerHTML = `
      <button class="chat-open" type="button">
        <div class="chat-title">${escapeHtml(chat.title || "New chat")}</div>
        <div class="chat-meta">${escapeHtml(formatTime(chat.updatedAt))}</div>
      </button>
      <div class="chat-actions">
        <button class="icon-btn rename" type="button" title="Rename">✎</button>
        <button class="icon-btn delete" type="button" title="Delete">🗑</button>
      </div>
    `;
    item.querySelector(".chat-open").addEventListener("click", () => {
      state.activeId = chat.id;
      persist();
      render();
    });
    item.querySelector(".rename").addEventListener("click", (event) => {
      event.stopPropagation();
      openRename(chat.id);
    });
    item.querySelector(".delete").addEventListener("click", (event) => {
      event.stopPropagation();
      deleteChat(chat.id);
    });
    els.chatList.appendChild(item);
  }
}

function renderMessages() {
  const chat = activeChat();
  const profile = botProfile(chat?.model || currentModel());
  const hasMessages = Boolean(chat?.messages?.length);
  els.empty.classList.toggle("hidden", hasMessages);
  els.emptyBot.innerHTML = deskScene(chat?.model || currentModel(), { thinking: state.generating });
  els.emptyTitle.textContent = `${profile.name} is at the desk`;
  els.chatTitle.textContent = chat?.title || "New chat";
  els.chatKicker.textContent = `${profile.name} · ${profile.role}`;

  // Rows that haven't changed stay in the page, so text selections and scrolling survive a redraw.
  const rows = new Map([...els.messages.children].map((row) => [row._message, row]));
  const wanted = (chat?.messages || []).map((message) => {
    const row = rows.get(message) || createMessageRow(message);
    updateMessageRow(row, chat, profile);
    return row;
  });
  const keep = new Set(wanted);
  for (const row of [...els.messages.children]) if (!keep.has(row)) row.remove();
  wanted.forEach((row, index) => {
    if (els.messages.children[index] !== row) els.messages.insertBefore(row, els.messages.children[index] || null);
  });
}

function createMessageRow(message) {
  const row = document.createElement("article");
  row.className = `msg ${message.role}`;
  row._message = message;
  row._shown = {};
  row.innerHTML = `
    <div class="avatar-slot">${message.role === "user" ? `<div class="avatar-you">You</div>` : ""}</div>
    <div class="bubble">
      <div class="role">
        <span class="who"></span>
        <span class="typing-dots hidden"><i></i><i></i><i></i></span>
        <div class="msg-actions"><button type="button" class="copy-msg">Copy</button></div>
      </div>
      <div class="msg-images"></div>
      <div class="thinking-slot"></div>
      <div class="content"></div>
    </div>
  `;
  const images = row.querySelector(".msg-images");
  for (const image of message.images || []) {
    const img = document.createElement("img");
    img.src = image.dataUrl;
    img.alt = image.name || "attachment";
    images.appendChild(img);
  }
  return row;
}

function updateMessageRow(row, chat, profile) {
  const message = row._message;
  const shown = row._shown;
  const next = {
    who: message.role === "user" ? "You" : profile.name,
    avatar: message.role === "user" ? "" : `${chat.model}|${JSON.stringify(profile.look)}|${Boolean(message.streaming)}`,
    streaming: Boolean(message.streaming),
    thinking: message.thinking || "",
    content: message.content || "",
    error: message.error || "",
  };
  if (shown.who !== next.who) row.querySelector(".who").textContent = next.who;
  if (next.avatar && shown.avatar !== next.avatar) {
    row.querySelector(".avatar-slot").innerHTML = avatarHtml(chat.model, { thinking: next.streaming, size: 42 });
  }
  if (shown.streaming !== next.streaming) row.querySelector(".typing-dots").classList.toggle("hidden", !next.streaming);
  if (next.thinking !== (shown.thinking || "")) {
    const slot = row.querySelector(".thinking-slot");
    if (!slot.firstChild) slot.innerHTML = `<details class="thinking" open><summary>Thinking</summary><pre></pre></details>`;
    slot.querySelector("pre").textContent = next.thinking;
  }
  if (shown.content !== next.content || shown.error !== next.error || shown.streaming !== next.streaming) {
    const content = row.querySelector(".content");
    if (next.error) content.innerHTML = `<div class="error-text">${escapeHtml(next.error)}</div>`;
    else if (message.role !== "assistant") content.innerHTML = `<p>${escapeHtml(next.content).replaceAll("\n", "<br>")}</p>`;
    else patchChildren(content, renderMarkdown(next.content) + (next.streaming ? `<span class="cursor"></span>` : ""));
  }
  row._shown = next;
}

// Replaces only the blocks that differ. While a reply streams that is just the last one,
// so finished paragraphs and code blocks can be selected and copied.
function patchChildren(parent, html) {
  const fresh = document.createElement("template");
  fresh.innerHTML = html;
  const nodes = [...fresh.content.childNodes];
  let same = 0;
  while (same < nodes.length && parent.childNodes[same]?.isEqualNode(nodes[same])) same += 1;
  while (parent.childNodes.length > same) parent.lastChild.remove();
  parent.append(...nodes.slice(same));
}

let streamFrame = 0;

// At most one redraw per screen frame, however fast the tokens arrive.
function scheduleStreamRender(chat, message) {
  if (streamFrame) return;
  streamFrame = requestAnimationFrame(() => {
    streamFrame = 0;
    renderComposerState();
    syncOffice();
    if (state.view !== "chat" || state.activeId !== chat.id) return;
    const stick = isNearBottom();
    const row = [...els.messages.children].find((item) => item._message === message);
    if (row) updateMessageRow(row, chat, botProfile(chat.model));
    if (stick) scrollToBottom();
  });
}

function renderAttachments() {
  els.attachments.innerHTML = "";
  state.attachments.forEach((file, index) => {
    const chip = document.createElement("div");
    chip.className = "attach-chip";
    chip.innerHTML = `<img alt=""><button type="button" aria-label="Remove image">×</button>`;
    chip.querySelector("img").src = file.dataUrl;
    chip.querySelector("button").addEventListener("click", () => {
      state.attachments.splice(index, 1);
      renderAttachments();
    });
    els.attachments.appendChild(chip);
  });
}

function renderSettings() {
  const chat = activeChat();
  if (!chat) return;
  els.systemPrompt.value = chat.systemPrompt || "";
  els.temperature.value = String(chat.temperature ?? 0.7);
  els.tempValue.textContent = Number(chat.temperature ?? 0.7).toFixed(1);
  els.numCtx.value = String(chat.numCtx || 4096);
}

function renderComposerState() {
  const canSend = state.ollamaOk && Boolean(currentModel()) && !state.generating;
  els.sendBtn.disabled = !canSend;
  els.prompt.disabled = !state.ollamaOk || state.view !== "chat";
  els.prompt.placeholder = isLetGo(currentModel()) ? "This bot was let go. Hire it again to continue this chat." : "Message this bot…";
  els.regenBtn.disabled = state.generating || !activeChat()?.messages?.some((msg) => msg.role === "assistant" || msg.role === "user");
  els.stopBtn.classList.toggle("hidden", !state.generating);
  els.sendBtn.classList.toggle("hidden", state.generating);
  els.attachBtn.disabled = !state.ollamaOk;
  els.liveMeter.classList.toggle("hidden", !state.generating);
  els.liveMeter.textContent = `${state.liveTok || 0} tok/s`;
}

function renderSuggestions() {
  els.suggestions.innerHTML = "";
  for (const item of SUGGESTED_PROMPTS) {
    const button = document.createElement("button");
    button.className = "suggestion";
    button.type = "button";
    button.innerHTML = `${escapeHtml(item.title)}<small>${escapeHtml(item.detail)}</small>`;
    button.addEventListener("click", () => {
      els.prompt.value = item.detail;
      autosize();
      els.prompt.focus();
    });
    els.suggestions.appendChild(button);
  }
}

function renderHireSuggestions(names) {
  els.pullSuggestions.innerHTML = "";
  for (const name of names) {
    const chip = document.createElement("button");
    chip.className = "chip";
    chip.type = "button";
    chip.textContent = name;
    chip.addEventListener("click", () => {
      els.pullName.value = name;
      els.pullName.focus();
    });
    els.pullSuggestions.appendChild(chip);
  }
}

function renderModelTable() {
  els.modelTable.innerHTML = "";
  if (!state.models.length) {
    els.modelTable.innerHTML = `<div class="model-row"><div></div><div><div class="name">No bots yet</div><div class="meta">Hire one above. A 7B or 8B model is a good fit for 12 GB of VRAM.</div></div></div>`;
    return;
  }
  for (const model of state.models) {
    const profile = botProfile(model.name);
    const row = document.createElement("div");
    row.className = "model-row";
    row.innerHTML = `
      ${avatarHtml(model.name, { size: 42 })}
      <div>
        <div class="name">${escapeHtml(profile.name)}</div>
        <div class="meta">${escapeHtml(profile.role)} · ${escapeHtml(model.name)} · ${escapeHtml([model.details?.parameter_size, formatBytes(model.size)].filter(Boolean).join(" · "))}</div>
      </div>
      <button class="btn btn-ghost delete-model" type="button">Let go</button>
    `;
    if (COMPANY_ROLE_IDS.includes(model.name)) row.querySelector(".delete-model").remove();
    else row.querySelector(".delete-model").addEventListener("click", () => deleteModel(model.name));
    els.modelTable.appendChild(row);
  }
}

function render() {
  const inChat = state.view === "chat";
  els.lobby.classList.remove("hidden");
  els.chatView.classList.toggle("hidden", !inChat);
  els.gpu.textContent = state.gpu;
  renderLobby();
  if (inChat) {
    renderRail();
    renderMessages();
    renderAttachments();
    renderSettings();
  }
  renderComposerState();
  renderModelTable();
}

function autosize() {
  els.prompt.style.height = "auto";
  els.prompt.style.height = `${Math.min(els.prompt.scrollHeight, 180)}px`;
}

function scrollToBottom() {
  els.thread.scrollTop = els.thread.scrollHeight;
}

// Someone reading further up shouldn't be pulled back down by each new token.
function isNearBottom() {
  return els.thread.scrollHeight - els.thread.scrollTop - els.thread.clientHeight < 80;
}

// vacancy: the empty desk that was clicked, if the new bot should sit there.
function openHire(vacancy = null) {
  state.hireFor = vacancy?.desk ? vacancy : null;
  const floor = FLOORS.find((item) => item.id === state.hireFor?.dept);
  els.hireLead.innerHTML = floor
    ? `This desk is in <strong>${escapeHtml(floor.title)}</strong>. Whoever you hire now will sit here.`
    : `Pull a model by name and a new bot walks in. Try <code>llama3.2</code> or <code>qwen2.5:7b</code>.`;
  renderHireSuggestions(floor ? HIRES_BY_FLOOR[floor.id] : SUGGESTED_MODELS);
  renderModelTable();
  els.modelsDialog.showModal();
}

function openRename(id) {
  const chat = state.conversations.find((item) => item.id === id);
  if (!chat) return;
  state.renameId = id;
  els.renameInput.value = chat.title || "";
  els.renameDialog.showModal();
  els.renameInput.focus();
}

function openBotEditor(modelName) {
  const person = botProfile(modelName);
  const record = state.bots[modelName] || {};
  state.editingBot = modelName;
  // What it would be with nothing chosen by hand.
  const { name: _name, role: _role, dept: _dept, ...rest } = record;
  const plain = assignStaff({ models: state.models.length ? state.models : [{ name: modelName }], infos: state.modelInfo, bots: { ...state.bots, [modelName]: rest } }).staff[modelName] || person;
  state.editingPlain = plain;
  els.botTag.textContent = modelName;
  els.botName.value = person.name;
  els.botRole.value = person.role === plain.role ? "" : person.role;
  els.botRole.placeholder = `Automatic: ${plain.role}`;
  els.botDept.innerHTML = [`<option value="">Automatic: ${escapeHtml(plain.floorTitle)}</option>`]
    .concat(FLOORS.filter((floor) => floor.desks > 0).map((floor) => `<option value="${floor.id}">${escapeHtml(floor.title)}</option>`)).join("");
  els.botDept.value = person.manualDept || "";
  els.botShell.value = record.shell || "";
  els.botAccessory.value = record.accessory || "";
  els.botPersonality.value = person.personality;
  els.botUsePersonality.checked = person.usePersonality;
  renderBotPreview();
  els.botDialog.showModal();
  els.botName.focus();
}

// The record the form describes. Anything left on automatic isn't stored.
function editedBot() {
  const record = { ...state.bots[state.editingBot] };
  const plain = state.editingPlain;
  const set = (field, value) => { if (value) record[field] = value; else delete record[field]; };
  const name = els.botName.value.trim();
  const role = els.botRole.value.trim();
  set("name", name === plain.name ? "" : name);
  set("role", role === plain.role ? "" : role);
  set("dept", els.botDept.value);
  set("shell", els.botShell.value);
  set("accessory", els.botAccessory.value);
  const personality = els.botPersonality.value.trim();
  set("personality", personality === botProfile(state.editingBot).personality && !record.personality ? "" : personality);
  set("usePersonality", els.botUsePersonality.checked);
  return record;
}

function renderBotPreview() {
  const model = state.editingBot;
  const team = state.models.some((item) => item.name === model) ? state.models : [{ name: model }];
  const person = assignStaff({ models: team, infos: state.modelInfo, bots: { ...state.bots, [model]: editedBot() } }).staff[model];
  const src = pictureOf(JSON.stringify(person.look), () => window.BotWorldOffice.portrait(person.look, {}));
  els.botPreview.innerHTML = `<img class="bot-pic" src="${src}" width="96" height="96" alt="" /><span>${escapeHtml(person.role)} · ${escapeHtml(person.floorTitle)}</span>`;
}

function deleteChat(id) {
  const chat = state.conversations.find((item) => item.id === id);
  if (!chat) return;
  if (!confirm(`Delete “${chat.title}”? This cannot be undone.`)) return;
  state.conversations = state.conversations.filter((item) => item.id !== id);
  const remaining = chatsForBot(chat.model);
  state.activeId = remaining[0]?.id || null;
  if (!state.activeId) state.view = "lobby";
  persist();
  render();
}

async function deleteModel(name) {
  if (!confirm(`Let ${botProfile(name).name} go? ${name} will be removed from Ollama.`)) return;
  const res = await fetch("/api/ollama/delete", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: name }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    toast(data.error || `Could not delete ${name}`);
    if (data.code === "OLLAMA_DOWN") showOllamaDown(data);
    return;
  }
  toast(`Let ${name} go`);
  delete state.modelInfo[name];
  await refreshModels();
  render();
}

async function readNdjson(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      onEvent(JSON.parse(trimmed));
    }
  }
  if (buffer.trim()) onEvent(JSON.parse(buffer.trim()));
}

function toOllamaMessages(chat) {
  const messages = [];
  const person = botProfile(chat.model);
  // The personality is a light touch and only goes in when switched on; the chat's own instructions come last.
  const system = [person.usePersonality ? `Your manner: ${person.personality}` : "", chat.systemPrompt?.trim()].filter(Boolean).join("\n\n");
  if (system) messages.push({ role: "system", content: system });
  for (const message of chat.messages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    if (message.error && !message.content) continue;
    const payload = { role: message.role, content: message.content || "" };
    if (message.images?.length) payload.images = message.images.map((image) => image.base64);
    messages.push(payload);
  }
  return messages;
}

function updateLiveRate() {
  const elapsed = (Date.now() - state.streamStarted) / 1000;
  state.liveTok = elapsed > 0 ? Math.max(1, Math.round(state.streamTokens / elapsed)) : 0;
}

async function sendMessage({ regenerate = false } = {}) {
  if (state.generating) return;
  const chat = ensureChat();
  if (!state.ollamaOk) {
    showOllamaDown();
    return;
  }
  let model = currentModel();
  const journalistChat = model === "role:journalist";
  if (COMPANY_ROLE_IDS.includes(model)) {
    // Company roles are not Ollama models: chat goes to the role's model, or its fallback.
    const person = botProfile(model);
    const installed = state.models.map((item) => item.name);
    const use = [person.preferredModel, person.fallbackModel].find((name) => name && installed.includes(name));
    if (person.enabled === false || !use) {
      toast(person.enabled === false ? `${person.name} is disabled until the web gateway is built.` : `${person.name}'s model is not installed yet.`);
      return;
    }
    model = use;
  }
  if (!model) {
    toast("Hire a bot first.");
    openHire();
    return;
  }
  if (isLetGo(model)) {
    toast(`${botProfile(model).name} was let go. Hire it again to continue this chat.`);
    els.pullName.value = model;
    openHire();
    return;
  }

  if (regenerate) {
    while (chat.messages.length && chat.messages[chat.messages.length - 1].role === "assistant") chat.messages.pop();
    if (!chat.messages.length) return;
  } else {
    const text = els.prompt.value.trim();
    if (!text && !state.attachments.length) return;
    chat.messages.push({
      id: uid(),
      role: "user",
      content: text,
      images: state.attachments.map((file) => ({ ...file })),
    });
    if (!chat.titleLocked && chat.title === "New chat") chat.title = (text || "Image chat").slice(0, 48);
    els.prompt.value = "";
    state.attachments = [];
    autosize();
    renderAttachments();
  }

  const assistant = { id: uid(), role: "assistant", content: "", thinking: "", streaming: true };
  chat.messages.push(assistant);
  chat.model = model;
  chat.updatedAt = now();
  state.lastModel = model;
  state.selectedBot = model;
  state.generating = true;
  state.streamChatId = chat.id;
  state.streamStarted = Date.now();
  state.streamTokens = 0;
  state.liveTok = 0;
  state.abort = new AbortController();
  saveNow(); // straight away, so a closed window can't lose the question
  render();
  scrollToBottom();

  try {
    const res = await fetch(model === LIBRARIAN ? "/api/library/ask" : "/api/ollama/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: state.abort.signal,
      body: JSON.stringify(model === LIBRARIAN ? {
        messages: chat.messages.filter((msg) => msg.id !== assistant.id && (msg.role === "user" || msg.role === "assistant") && !msg.error).map((msg) => ({ role: msg.role, content: msg.content || "" })),
      } : {
        model,
        ...(journalistChat ? { limelabRole: "role:journalist" } : {}),
        stream: true,
        messages: toOllamaMessages({ ...chat, messages: chat.messages.filter((msg) => msg.id !== assistant.id) }),
        options: {
          temperature: Number(chat.temperature ?? 0.7),
          num_ctx: Number(chat.numCtx || 4096),
        },
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data.code === "OLLAMA_DOWN") showOllamaDown(data);
      throw new Error(data.error || `Chat failed (${res.status})`);
    }
    await readNdjson(res, (event) => {
      if (event.error) throw new Error(event.error);
      if (event.message?.thinking) assistant.thinking += event.message.thinking;
      if (event.message?.content) assistant.content += event.message.content;
      if (event.message?.content || event.message?.thinking) {
        state.streamTokens += 1; // Ollama sends one token per line; the final count below is its own
        updateLiveRate();
      }
      if (event.done && event.eval_count && event.eval_duration) {
        state.liveTok = Math.max(1, Math.round(event.eval_count / (event.eval_duration / 1e9)));
      }
      scheduleStreamRender(chat, assistant);
    });
  } catch (error) {
    if (error.name === "AbortError") {
      if (!assistant.content && !assistant.thinking) assistant.content = "Stopped.";
    } else {
      assistant.error = error.message || "The bot could not finish this reply.";
    }
  } finally {
    cancelAnimationFrame(streamFrame);
    streamFrame = 0;
    const stick = isNearBottom();
    assistant.streaming = false;
    state.generating = false;
    state.streamChatId = null;
    state.abort = null;
    chat.updatedAt = now();
    saveNow();
    render();
    if (stick) scrollToBottom();
    els.prompt.focus({ preventScroll: true });
  }
}

function stopGeneration() {
  state.abort?.abort();
}

async function pullModel() {
  const name = els.pullName.value.trim();
  if (!name) {
    toast("Enter a model name first.");
    return;
  }
  if (!state.ollamaOk) {
    showOllamaDown();
    return;
  }
  const vacancy = state.hireFor;
  els.pullBtn.disabled = true;
  els.pullProgress.classList.remove("hidden");
  els.pullStatus.textContent = `Hiring ${name}…`;
  els.pullBar.style.width = "4%";

  try {
    const res = await fetch("/api/ollama/pull", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: name, stream: true }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data.code === "OLLAMA_DOWN") showOllamaDown(data);
      throw new Error(data.error || "Pull failed");
    }
    await readNdjson(res, (event) => {
      if (event.error) throw new Error(event.error);
      const status = event.status || "Working…";
      els.pullStatus.textContent = status;
      if (event.total) {
        const pct = Math.max(4, Math.min(100, Math.round(((event.completed || 0) / event.total) * 100)));
        els.pullBar.style.width = `${pct}%`;
        els.pullStatus.textContent = `${status} · ${formatBytes(event.completed || 0)} / ${formatBytes(event.total)}`;
      } else if (status === "success") {
        els.pullBar.style.width = "100%";
      }
    });
    if (vacancy) {
      const model = name.split("/").pop().includes(":") ? name : `${name}:latest`;
      if (!state.models.some((item) => item.name === model)) state.bots[model] = { ...state.bots[model], dept: vacancy.dept, desk: vacancy.desk };
      state.hireFor = null;
    }
    toast(`Hired ${name}`);
    els.pullName.value = "";
    await refreshHealth();
  } catch (error) {
    els.pullStatus.textContent = error.message || "Pull failed";
    toast(error.message || "Pull failed");
  } finally {
    els.pullBtn.disabled = false;
  }
}

async function addFiles(fileList) {
  const files = [...fileList].filter((file) => file.type.startsWith("image/"));
  for (const file of files) {
    const dataUrl = await readFile(file);
    state.attachments.push({ name: file.name, mime: file.type, dataUrl, base64: dataUrl.split(",")[1] });
  }
  renderAttachments();
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function bindEvents() {
  document.getElementById("home-btn").addEventListener("click", showLobby);
  document.getElementById("back-btn").addEventListener("click", showLobby);
  document.getElementById("hire-btn").addEventListener("click", () => openHire());
  document.getElementById("new-chat-btn").addEventListener("click", () => createConversation(currentModel()));
  document.getElementById("quit-btn").addEventListener("click", quitApp);
  document.getElementById("settings-btn").addEventListener("click", () => els.settings.classList.toggle("hidden"));
  document.getElementById("settings-close").addEventListener("click", () => els.settings.classList.add("hidden"));
  document.getElementById("composer").addEventListener("submit", (event) => {
    event.preventDefault();
    sendMessage();
  });
  els.stopBtn.addEventListener("click", stopGeneration);
  els.regenBtn.addEventListener("click", () => sendMessage({ regenerate: true }));
  els.attachBtn.addEventListener("click", () => els.fileInput.click());
  els.fileInput.addEventListener("change", () => {
    addFiles(els.fileInput.files);
    els.fileInput.value = "";
  });
  // One listener for every copy button, including the ones inside replies that are still streaming.
  els.messages.addEventListener("click", async (event) => {
    const button = event.target.closest("button");
    if (button?.classList.contains("copy-msg")) {
      if (await copyText(button.closest(".msg")._message.content || "")) toast("Copied message");
    } else if (button?.classList.contains("copy-code")) {
      if (!await copyText(button.closest(".code-wrap").querySelector("code")?.textContent || "")) return;
      button.textContent = "Copied";
      setTimeout(() => { button.textContent = "Copy"; }, 1200);
    }
  });
  els.prompt.addEventListener("input", autosize);
  els.prompt.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  });
  els.systemPrompt.addEventListener("input", () => {
    const chat = ensureChat();
    chat.systemPrompt = els.systemPrompt.value;
    persist();
  });
  els.temperature.addEventListener("input", () => {
    const chat = ensureChat();
    chat.temperature = Number(els.temperature.value);
    els.tempValue.textContent = chat.temperature.toFixed(1);
    persist();
  });
  els.numCtx.addEventListener("change", () => {
    const chat = ensureChat();
    chat.numCtx = Number(els.numCtx.value);
    persist();
  });
  els.pullBtn.addEventListener("click", pullModel);
  els.pullName.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      pullModel();
    }
  });
  document.getElementById("rename-form").addEventListener("submit", (event) => {
    const chat = state.conversations.find((item) => item.id === state.renameId);
    if (chat && event.submitter?.id === "rename-save") {
      const title = els.renameInput.value.trim();
      if (title) {
        chat.title = title;
        chat.titleLocked = true;
        persist();
        render();
      }
    }
  });
  document.getElementById("bot-form").addEventListener("submit", (event) => {
    if (event.submitter?.id !== "bot-save" || !state.editingBot) return;
    state.bots[state.editingBot] = editedBot();
    updateStaff();
    persist();
    render();
  });
  document.getElementById("bot-form").addEventListener("input", renderBotPreview);
  els.teamBtn.addEventListener("click", () => {
    els.roster.classList.toggle("hidden");
    if (state.view !== "lobby") showLobby();
    renderRoster();
  });
  document.getElementById("roster-close").addEventListener("click", () => {
    els.roster.classList.add("hidden");
    renderRoster();
  });
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "n") {
      event.preventDefault();
      if (state.view === "chat") createConversation(currentModel());
    }
    if (event.key === "Escape" && state.generating) stopGeneration();
  });
  // Browsers slow down timers in hidden windows, so check in as soon as this one is back.
  document.addEventListener("visibilitychange", () => { if (!document.hidden) heartbeat(); });
  window.addEventListener("pageshow", heartbeat);
  document.addEventListener("visibilitychange", () => { if (document.hidden && persistTimer) saveNow(); });
  window.addEventListener("pagehide", () => {
    flushOnClose();
    sayGoodbye();
  });
  document.addEventListener("paste", (event) => {
    const files = [...(event.clipboardData?.files || [])];
    if (files.some((file) => file.type.startsWith("image/"))) {
      event.preventDefault();
      addFiles(files);
    }
  });
  document.body.addEventListener("dragover", (event) => {
    event.preventDefault();
    document.body.classList.add("drop-target");
  });
  document.body.addEventListener("dragleave", () => document.body.classList.remove("drop-target"));
  document.body.addEventListener("drop", (event) => {
    event.preventDefault();
    document.body.classList.remove("drop-target");
    if (event.dataTransfer?.files?.length) addFiles(event.dataTransfer.files);
  });
}

// The server only accepts writes marked as JSON, which other websites can't send without permission.
function postJson(url, body = {}) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const windowId = uid();
let closed = false;
let officeReady = false;

async function heartbeat() {
  if (closed) return;
  try { await postJson("/api/heartbeat", { client: windowId, ready: officeReady }); } catch { /* closing */ }
}

// Lets the server stop promptly. It waits a moment first, so a reload or a second window keeps it running.
function sayGoodbye() {
  if (closed) return;
  const body = JSON.stringify({ reason: "window-closed", client: windowId });
  navigator.sendBeacon("/api/quit", new Blob([body], { type: "application/json" }));
}

window.LimeLabSaveBeforeQuit = async () => {
  await saveNow();
  if (saving) await saving;
  return !saveFailed;
};

async function quitApp() {
  if (window.limelabDesktop?.isDesktop) {
    await saveNow();
    if (saveFailed && !confirm("Your latest changes could not be saved. Quit anyway?")) return;
    try { await postJson("/api/quit"); } catch (error) { console.error(error); }
    return;
  }
  if (!confirm("Quit LimeLab? The local server will stop.")) return;
  await saveNow();
  if (saveFailed && !confirm("Your latest changes could not be saved. Quit anyway?")) return;
  closed = true;
  try { await postJson("/api/quit"); } catch { /* already stopped */ }
  document.title = "LimeLab is closed";
  document.getElementById("goodbye").classList.remove("hidden");
}

async function boot() {
  state.gpu = detectGpu();
  renderSuggestions();
  bindEvents();
  heartbeat();
  setInterval(heartbeat, 2000);
  await loadStore();
  const { plain } = await window.BotWorldOffice.mount(els.officeCanvas, openBot, { onHover: showOfficeTip, onVacant: openHire });
  if (plain && els.notice.classList.contains("hidden")) {
    showNotice("The office artwork didn't load", "LimeLab is showing a plain office. Chats work as usual.", "Reload", () => location.reload());
  }
  const map = window.BotWorldOffice.mapStatus?.();
  if (map?.warning && els.notice.classList.contains("hidden")) {
    showNotice("The office map couldn't be used", `${map.warning} Chats and bots work as usual.`);
  }
  render();
  officeReady = true;
  heartbeat();
  await refreshHealth();
  setInterval(() => {
    if (!state.generating) refreshHealth();
  }, 8000);
}

boot().catch((error) => {
  console.error(error);
  const offline = error instanceof TypeError && /fetch/i.test(error.message);
  const reason = offline ? "its local server isn't answering. Open LimeLab again from its shortcut." : error.message;
  showNotice(`LimeLab could not start: ${reason}`, "Your saved chats have not been touched.", "Try again", () => location.reload());
  els.status.textContent = "Not started";
  els.status.className = "pill down";
});

