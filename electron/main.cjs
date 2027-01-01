const { app, BrowserWindow, Tray, Menu, dialog, shell } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const readline = require("node:readline");

const ROOT = path.resolve(__dirname, "..");
const DATA = path.resolve(process.env.BOTWORLD_DATA_DIR || path.join(ROOT, "data"));
const LOG_FILE = path.resolve(process.env.LIMELAB_LOG_FILE || path.join(ROOT, "logs", "limelab.log"));
const { createLogger } = require(path.join(ROOT, "server", "log.cjs"));
const logger = createLogger(LOG_FILE);
const log = (level, ...args) => logger.write(level, "desktop", ...args);

const profile = path.join(DATA, "desktop-profile");
fs.mkdirSync(profile, { recursive: true });
app.setName("LimeLab");
app.setPath("userData", profile);
app.setPath("sessionData", profile);
app.setPath("crashDumps", path.join(profile, "crashes"));
app.setAppUserModelId("nz.liampc.limelab");

const PORT = Number(process.env.PORT || 47380);
let mainWindow = null;
let tray = null;
let serverProc = null;
let quitting = false;
let stopped = false;
let startupComplete = false;
let checkingQuit = false;
let quitApproved = false;
let statusSequence = 0;
let quitFromPage = false;

process.on("uncaughtExceptionMonitor", (error, origin) => log("error", origin + ":", error));

function restoreWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function checkPort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(PORT, "127.0.0.1", () => probe.close(resolve));
  });
}

function getIdentity() {
  return new Promise(resolve => {
    const req = http.get({ host: "127.0.0.1", port: PORT, path: "/api/limelab", timeout: 1000 }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => {
        try { resolve(res.statusCode === 200 ? JSON.parse(body) : null); }
        catch { resolve(null); }
      });
    });
    req.on("timeout", () => { req.destroy(); resolve(null); });
    req.on("error", () => resolve(null));
  });
}

function within(promise, ms, fallback) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise(resolve => { timer = setTimeout(() => resolve(fallback), ms); })
  ]);
}

function alive(child) {
  return Boolean(child && child.exitCode === null && child.signalCode === null);
}

function sendToServer(message) {
  if (!alive(serverProc) || !serverProc.connected) return false;
  try {
    serverProc.send(message, error => { if (error) log("warn", "Could not message server:", error.message); });
    return true;
  } catch (error) {
    log("warn", "Could not message server:", error.message);
    return false;
  }
}

function serverStatus() {
  const child = serverProc;
  const request = ++statusSequence;
  return new Promise(resolve => {
    if (!alive(child)) return resolve(null);
    const done = value => {
      clearTimeout(timer);
      child.removeListener("message", listener);
      child.removeListener("exit", exited);
      resolve(value);
    };
    const listener = message => {
      if (message && message.type === "limelab:status" && message.request === request) done(message);
    };
    const exited = () => done(null);
    const timer = setTimeout(() => done(null), 3000);
    child.on("message", listener);
    child.once("exit", exited);
    if (!sendToServer({ type: "limelab:status", request })) done(null);
  });
}

function openLogPage() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    restoreWindow();
    mainWindow.loadURL("http://127.0.0.1:" + PORT + "/limelab-logs.html")
      .catch(error => log("error", "Could not open log viewer:", error.message));
  }
}

let verification = 0;
async function verifyOfficeLoad() {
  const current = ++verification;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (let attempt = 1; attempt <= 2; attempt++) {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (current !== verification || quitting || !mainWindow || mainWindow.isDestroyed()) return;
      const id = await getIdentity();
      if (id && id.app === "limelab" && serverProc && id.pid === serverProc.pid && id.readyWindows > 0) {
        log("info", "Desktop verified that the office loaded", { attempt });
        return;
      }
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.webContents.getURL().endsWith("/limelab-logs.html")) return;
      await pause(500);
    }
    if (current !== verification || quitting || !mainWindow || mainWindow.isDestroyed()) return;
    if (attempt === 1) {
      log("warn", "Office did not report that it loaded; reloading once");
      mainWindow.loadURL("http://127.0.0.1:" + PORT + "/").catch(error => log("error", error.message));
    }
  }
  log("error", "Office did not report that it loaded after retrying; server remains running");
  dialog.showMessageBox(mainWindow, {
    type: "warning", title: "LimeLab",
    message: "The office hasn't finished loading.",
    detail: "LimeLab is still running. You can reload the office or check the log.",
    buttons: ["Reload office", "View log", "Keep waiting"],
    defaultId: 0, cancelId: 2
  }).then(({ response }) => {
    if (quitting || !mainWindow || mainWindow.isDestroyed()) return;
    if (response === 0) {
      mainWindow.loadURL("http://127.0.0.1:" + PORT + "/").catch(error => log("error", error.message));
      verifyOfficeLoad();
    } else if (response === 1) openLogPage();
  }).catch(error => log("error", error));
}

async function startServer() {
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error("Invalid LimeLab port: " + PORT);
  await checkPort().catch(error => {
    throw new Error("Port " + PORT + " is unavailable (" + error.code + "). Close the app using that port, then open LimeLab again.");
  });
  const entry = process.env.LIMELAB_TEST_SERVER || path.join(ROOT, "server.js");
  const onRequestedPort = process.env.LIMELAB_NODE || process.execPath;
  const env = {
    ...process.env,
    PORT: String(PORT),
    HOST: "127.0.0.1",
    BOTWORLD_DATA_DIR: DATA,
    LIMELAB_LOG_FILE: LOG_FILE,
    LIMELAB_DESKTOP: "1"
  };
  if (!process.env.LIMELAB_NODE) env.ELECTRON_RUN_AS_NODE = "1";
  else delete env.ELECTRON_RUN_AS_NODE;

  log("info", "Starting server on 127.0.0.1:" + PORT);
  const child = spawn(onRequestedPort, [entry, "--log"], {
    cwd: ROOT, env, windowsHide: true, detached: true, stdio: ["ignore", "pipe", "pipe", "ipc"]
  });
  serverProc = child;
  let spawnError = null;
  child.on("error", error => { spawnError = error; log("error", "Could not start server:", error); });

  child.on("message", message => {
    if (message && message.type === "limelab:request-quit") {
      if (quitting || checkingQuit) { restoreWindow(); return; }
      quitFromPage = true;
      log("info", "Quit requested in the office");
      try { app.quit(); } finally { quitFromPage = false; }
    }
  });

  // The server writes its console output itself. Capture any remaining process output.
  for (const [stream, level] of [[child.stdout, "info"], [child.stderr, "error"]]) {
    readline.createInterface({ input: stream }).on("line", text => {
      if (text.trim()) logger.write(level, "server-output", text);
    });
  }
  child.on("exit", (code, signal) => {
    log(quitting || code === 0 ? "info" : "error", "Server process ended", { pid: child.pid, code, signal });
    if (!quitting && startupComplete) {
      quitting = true;
      if (mainWindow && !mainWindow.isDestroyed()) {
        dialog.showErrorBox("LimeLab stopped", "The local LimeLab server stopped. Details are in " + LOG_FILE);
      }
      stopped = true;
      app.quit();
    }
  });

  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (spawnError) throw spawnError;
    if (child.exitCode !== null) throw new Error("LimeLab server exited during startup (code " + child.exitCode + ").");
    const id = await getIdentity();
    if (id && id.app === "limelab" && id.pid === child.pid) {
      log("info", "Server ready", { pid: child.pid, port: PORT });
      return;
    }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error("LimeLab server did not become ready within 60 seconds.");
}

function createWindow() {
  const url = "http://127.0.0.1:" + PORT + "/";
  mainWindow = new BrowserWindow({
    width: 1600, height: 960, minWidth: 1000, minHeight: 650,
    title: "LimeLab", backgroundColor: "#171713", show: false,
    icon: path.join(__dirname, "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.on("ready-to-show", () => { mainWindow.maximize(); mainWindow.show(); });
  mainWindow.on("page-title-updated", event => { event.preventDefault(); });
  mainWindow.on("close", event => {
    if (!quitting) {
      event.preventDefault();
      mainWindow.hide();
      log("info", "Window hidden to tray");
    }
  });
  mainWindow.on("show", () => log("info", "Window shown"));
  const wc = mainWindow.webContents;
  let retries = 0;
  wc.on("did-finish-load", () => {
    retries = 0;
    log("info", "Page loaded", wc.getURL());
  });
  wc.on("did-fail-load", (_event, code, description, validatedURL, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    log("error", "Page failed to load", { code, description, url: validatedURL });
    if (retries < 2 && !quitting) {
      retries++;
      setTimeout(() => { if (!quitting && !mainWindow.isDestroyed()) mainWindow.loadURL(url).catch(() => {}); }, 1000);
    }
  });
  wc.on("render-process-gone", (_event, details) => {
    log("error", "Window renderer stopped", details);
    if (!quitting && details.reason !== "clean-exit") {
      setTimeout(() => { if (!quitting && !mainWindow.isDestroyed()) wc.reload(); }, 1000);
    }
  });
  wc.on("preload-error", (_event, file, error) => log("error", "Preload failed:", file, error));
  wc.on("unresponsive", () => log("warn", "Window became unresponsive"));
  wc.on("console-message", (...args) => {
    const details = args[0];
    let level, message;
    if (details && typeof details.message === "string") {
      level = details.level; message = details.message;
    } else {
      level = args[1]; message = args[2];
    }
    if (level === "error" || level === 3) log("error", "Page:", message);
    else if (level === "warning" || level === 2) log("warn", "Page:", message);
  });
  wc.setWindowOpenHandler(({ url: target }) => {
    log("info", "Blocked new window", target);
    return { action: "deny" };
  });
  wc.on("will-navigate", (event, target) => {
    try {
      if (new URL(target).origin === new URL(url).origin) return;
    } catch {}
    event.preventDefault();
    log("warn", "Blocked navigation outside LimeLab", target);
  });
  mainWindow.loadURL(url).catch(error => log("error", "Could not load page:", error.message));
  verifyOfficeLoad();
}

function createTray() {
  tray = new Tray(path.join(__dirname, "tray.png"));
  tray.setToolTip("LimeLab");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open LimeLab", click: restoreWindow },
    { label: "View log", click: openLogPage },
    { label: "Open log file", click: () => shell.openPath(LOG_FILE) },
    { type: "separator" },
    { label: "Quit LimeLab", click: () => requestQuit() }
  ]));
  tray.on("click", restoreWindow);
}

function requestQuit() {
  log("info", "Quit requested");
  app.quit();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  log("info", "LimeLab is already running; opening the existing window");
  app.quit();
} else {
  app.on("second-instance", restoreWindow);
  app.whenReady().then(async () => {
    try {
      log("info", "LimeLab starting", { pid: process.pid });
      await startServer();
      createWindow();
      createTray();
      startupComplete = true;
    } catch (error) {
      log("error", "LimeLab could not start:", error);
      dialog.showErrorBox("LimeLab could not start", String(error.message || error) + "\n\nLog: " + LOG_FILE);
      app.quit();
    }
  });
}

function showQuitDialog(options) {
  restoreWindow();
  return mainWindow && !mainWindow.isDestroyed()
    ? dialog.showMessageBox(mainWindow, { title: "Quit LimeLab", ...options })
    : dialog.showMessageBox({ title: "Quit LimeLab", ...options });
}

async function prepareQuit(fromPage) {
  checkingQuit = true;
  try {
    while (alive(serverProc)) {
      const status = await serverStatus();
      if (!status) {
        log("warn", "Server did not answer the quit status check");
        const result = await showQuitDialog({
          type: "warning",
          message: "The local server isn't answering.",
          detail: "If you quit, an unfinished task will be put back in the queue the next time LimeLab starts.",
          buttons: ["Quit LimeLab", "Cancel"], defaultId: 1, cancelId: 1
        });
        if (result.response !== 0) return;
        break;
      }
      if (!status.working) {
        if (fromPage) {
          const result = await showQuitDialog({
            type: "question",
            message: "Quit LimeLab?",
            detail: "The local server will stop.",
            buttons: ["Quit LimeLab", "Cancel"], defaultId: 1, cancelId: 1
          });
          if (result.response !== 0) return;
          sendToServer({ type: "limelab:pause-for-quit" });
          const again = await serverStatus();
          if (again && again.working) {
            fromPage = false;
            continue;
          }
        }
        break;
      }

      const result = await showQuitDialog({
        type: "question",
        message: "A task is still running.",
        detail: "LimeLab can finish this task and then quit, or save it to run again next time.",
        buttons: ["Finish current task and quit", "Save task for later and quit", "Cancel"],
        defaultId: 0, cancelId: 2
      });
      if (result.response === 2) {
        sendToServer({ type: "limelab:resume" });
        log("info", "Quit cancelled");
        return;
      }
      if (result.response === 1) {
        log("info", "Quitting and saving the current task for later");
        break;
      }
      sendToServer({ type: "limelab:pause-for-quit" });
      if (tray) tray.setToolTip("LimeLab - quitting after the current task");
      let missed = 0;
      while (alive(serverProc)) {
        const now = await serverStatus();
        if (now && !now.working) break;
        missed = now ? 0 : missed + 1;
        if (missed >= 3) {
          log("warn", "Lost contact while waiting for the current task");
          sendToServer({ type: "limelab:resume" });
          await dialog.showMessageBox({
            type: "warning", title: "LimeLab",
            message: "LimeLab couldn't check the current task and is still open.",
            detail: "Try quitting again. Details are in " + LOG_FILE
          });
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      break;
    }

    // Keep the queue from starting another task while the office saves.
    sendToServer({ type: "limelab:pause-for-quit" });
    if (mainWindow && !mainWindow.isDestroyed() && alive(serverProc)) {
      const wc = mainWindow.webContents;
      const saved = await within(wc.executeJavaScript(
        "typeof window.LimeLabSaveBeforeQuit === 'function' ? window.LimeLabSaveBeforeQuit() : true"
      ), 5000, false);
      if (!saved) {
        log("warn", "Could not confirm that the latest office changes were saved");
        const result = await showQuitDialog({
          type: "warning",
          message: "LimeLab couldn't confirm that your latest changes were saved.",
          buttons: ["Cancel", "Quit anyway"], defaultId: 0, cancelId: 0
        });
        if (result.response !== 1) {
          sendToServer({ type: "limelab:resume" });
          return;
        }
      } else {
        log("info", "Office changes saved before quitting");
      }
    }
    quitApproved = true;
    app.quit();
  } catch (error) {
    log("error", "Could not prepare to quit:", error);
    sendToServer({ type: "limelab:resume" });
  } finally {
    checkingQuit = false;
    if (tray && !quitting && !tray.isDestroyed()) tray.setToolTip("LimeLab");
  }
}

app.on("before-quit", event => {
  if (stopped || !serverProc || serverProc.exitCode !== null || serverProc.signalCode !== null) {
    quitting = true;
    return;
  }
  event.preventDefault();
  if (quitting) return;
  if (startupComplete && !quitApproved) {
    if (checkingQuit) restoreWindow();
    else prepareQuit(quitFromPage);
    return;
  }
  quitting = true;
  log("info", "Stopping server before quitting");
  const child = serverProc;
  const force = setTimeout(() => {
    log("warn", "Server did not stop in time; forcing it to stop");
    try { child.kill(); } catch {}
  }, 5000);
  child.once("exit", () => {
    clearTimeout(force);
    stopped = true;
    log("info", "LimeLab closed");
    app.quit();
  });
  if (!sendToServer({ type: "limelab:shutdown" })) {
    try { child.kill(); } catch {}
  }
});

app.on("window-all-closed", () => {
  // Keep the app in the tray until the user quits.
});
