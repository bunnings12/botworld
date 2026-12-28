# BotWorld

A local pixel-art virtual office for AI models running in [Ollama](https://ollama.com) on a home PC. Each installed model gets a desk, a name, and a specialized role (research, engineering, review, and library reference lookup).

BotWorld proxies Ollama at `http://localhost:11434` through its own lightweight Node.js server (`server.js`), so everything stays 100% local with zero CORS tweaks or cloud API keys required.

## Highlights

- **Local-first multi-agent office:** Assign local Ollama models (e.g. `qwen2.5:14b`, `gemma4:12b`) to distinct roles with a live pixel-art office canvas (`public/office.js`, `public/sprites.js`).
- **Task & review pipeline:** Structured task queue (`server/tasks.js`, `public/tasks-ui.js`) for handing real briefs to local bots and reviewing outputs.
- **Local reference library:** Index and search local docs/reference material (`server/library.js`) to ground bot outputs.
- **Zero-config local proxy:** Built-in Express/Node server (`server.js`) with local JSON persistence (`public/store-sync.js`).

## Quick Start

### Requirements
- [Node.js LTS](https://nodejs.org)
- [Ollama](https://ollama.com/download) running locally on `http://localhost:11434` with at least one chat model pulled

### Run locally
```bash
git clone https://github.com/bunnings12/botworld.git
cd botworld
npm install
npm start
```

Then open `http://localhost:47380` (or the port printed in the console) in your browser.

## Project Structure

- `server.js` — Local HTTP server and Ollama API proxy
- `server/tasks.js` — Task queue and role execution helpers
- `server/library.js` — Local reference library indexing and lookup
- `public/` — Pixel-art virtual office UI, sprites, tile atlas, role definitions, and task dashboard

---

Built by **Liam** ([@BuiltByLime](https://x.com/BuiltByLime)) in Christchurch, New Zealand.
