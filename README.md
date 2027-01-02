# LimeLab

A pixel-art virtual office for AI bots running locally with [Ollama](https://ollama.com). This started as BotWorld, and I later combined it with Bot Labs into LimeLab. I run it on my home PC with an RTX 3060. It's a work in progress.

Each model gets a desk, a name and a role, such as research, engineering, reviewing or looking things up in the library. The models run through a local Node.js server. Some features, like the news briefing, download public information from the internet.

## What's in it

- **One shared queue:** Everything that uses the graphics card goes through a single queue. One job runs at a time, followed by a 75 second cooldown. The cooldown is saved, so it carries over after a restart.
- **Calculator:** Bots can use a calculator built on [mathjs](https://mathjs.org) for formulas and unit conversions, such as kWh, watts, litres, cubic metres and days. The calculator returns the answer and the working, up to five calculations per answer, and each calculation is logged with the answer. It works in chat, tasks and Hard Research drill 2. In Hard Research drill 2, each run uses a new random answer seed, and each bot also gets its own relevant study notes and extra library passages as background.
- **School:** Bots can study from local reference material and practice with drills. The Research Skills pack covers fact-checking, choosing reliable sources and citing them. The Hard Research drill adds eight questions on combining sources, conflicting evidence, missing information, citation checks and false premises. It uses passages from the reference documents named in `server/hard-research-drill-data.json`, which need to be indexed in your local library. A separate Reviewer checks finished work.
- **Newsroom:** The Journalist pitches and writes stories. It defaults to `gemma4:12b` and has a strict 60 second limit shared across retries, not counting time spent waiting in the queue. The News Researcher puts together a local news briefing from free public feeds, covering news, weather and warnings, roads, earthquakes and events. Every briefing item links to its source. You can ask for a briefing whenever you want; the daily morning briefing is off by default. I have mine enabled at 07:30, and LimeLab needs to be running for the scheduled briefing to happen. The included feeds are set up for Christchurch and New Zealand, and you can change them in `server/briefing-feeds.json`.
- **Security Guard:** Reads the log and snapshot from a separate Windows install watcher and flags new or unusual installs for me to check. It only reads those files and explains what it finds. The watcher itself runs separately.
- **Local library:** Indexes local documents and reference material so the bots can answer with citations.

## Run locally

You'll need [Node.js](https://nodejs.org) 18 or later and [Ollama](https://ollama.com/download) running on `http://localhost:11434`, with at least one chat model pulled. I mostly use `qwen2.5:14b`. Pull `gemma4:12b` to use the Journalist's default model, or choose another installed model in the Newsroom.

```bash
git clone https://github.com/bunnings12/botworld.git
cd botworld
npm install
node server.js
```

Then open `http://localhost:47380`.

### Optional settings

| Environment variable | What it sets |
| --- | --- |
| `BOTWORLD_DATA_DIR` | Where LimeLab saves its data (default: `data/`) |
| `BOTWORLD_LIBRARY_DIR` | Folder of reference documents (default: `data/library/`) |
| `OLLAMA_HOST` | Ollama address |
| `LIMELAB_NEWSROOM_DIR` | Folder for Journalist drafts (default: `data/newsroom/`) |
| `LIMELAB_WATCHER_LOG` | Install watcher log (default: `data/install-watcher-log.txt`) |
| `LIMELAB_WATCHER_SNAPSHOT` | Install watcher snapshot (default: `data/install-watcher-snapshot.json`) |
| `BOTWORLD_CAD_PYTHON` | Python executable for CAD checks (default: `python`) |

Run the log tests with `npm test`.

## Project structure

- `server.js` and `server/` — Local server, queue, tasks, School, Newsroom, library and Security Guard
- `public/` — Pixel-art office and the other screens
- `electron/` — Windows desktop app wrapper
- `maps/` — Office maps
- `scripts/` and `tests/` — Build scripts, backups and tests

This is a cleaned-up copy of what I run at home. My chats, tasks, logs and private integrations aren't included, so the defaults point to folders inside the project.

---

Built by **Liam** ([@BuiltByLime](https://x.com/BuiltByLime)) in Christchurch, New Zealand.

## Python code sandbox

LimeLabs bots can write a RUN_PY: block, followed by Python code and a final END_PY line, alongside the existing CALC: tool. The result goes back to the bot, which can fix errors and run up to three times per answer.

On Windows, each run uses a low-integrity AppContainer with no network capabilities, a Windows Job Object and a separate copy of Python 3.12. Limits are 512 MB of memory, 10 seconds of CPU time, 20 seconds of wall time, one process and 64 KB of output. A Python audit hook and a restricted set of modules add another layer. Each run gets a temporary folder that is deleted afterwards. If Windows isolation cannot start, the code does not run.

Runs are logged to data/logs/sandbox.log. Run npm run test:sandbox on Windows to check the sandbox. The sandbox refuses to run on other operating systems.

To run Hard Research drill 2 with the sandbox, include "sandbox": true in the existing POST /api/school/hard-drills-2 request. The normal drill stays unchanged so earlier scores remain comparable.

Optional extra protection: run scripts/sandbox-firewall-setup.ps1 once as Administrator to add Windows Firewall rules for the sandbox copy of Python only.

This sandbox is not a virtual machine. Windows itself and some system files remain readable, and bugs in Windows or Python could still allow an escape.

## Offline dictionary and reference notes

Bots can write DICT: <word> (or DEFINE: <word>) to look up meanings, parts of speech, synonyms and examples. The dictionary handles plurals and other inflected forms and suggests similar spellings. Bots can write REF: <topic> (or NOTES: <topic>) to search local reference notes. Each answer allows up to five lookups, alongside CALC: and RUN_PY:.

These files are separate from the app and are not included in the public source:
- The library folder (data/library by default, or BOTWORLD_LIBRARY_DIR) contains a Dictionaries folder with the Open English WordNet 2026 archive, licences and the JSON index in its index subfolder. Additional irregular forms come from Princeton WordNet 3.0.
- Its Reference Notes folder holds Markdown notes with sources for SI units, conversions, constants, the periodic table, maths, physics, electricity, water and solar power.

Rebuild the dictionary index with:
python scripts/build-dictionary.py <english-wordnet-2026-json.zip> <output-index-folder> --princeton <wordnet.zip>

The library location can be changed with BOTWORLD_LIBRARY_DIR. Run npm run test:reference to test the lookup tools. Direct local lookups are available at /api/dictionary?word=happy and /api/reference-notes?q=solar.
