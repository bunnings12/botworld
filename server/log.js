import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createLogger, redact } = require("./log.cjs");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const LOG_FILE = process.env.LIMELAB_LOG_FILE || path.join(root, "logs", "limelab.log");
const logger = createLogger(LOG_FILE);
export const logEvent = (level, component, ...args) => logger.write(level, component, ...args);

let installed = false;
export function installConsoleLogging() {
  if (installed) return;
  installed = true;
  const piped = process.env.LIMELAB_DESKTOP === "1";
  for (const [method, level] of [["log", "info"], ["info", "info"], ["warn", "warn"], ["error", "error"], ["debug", "debug"]]) {
    const original = console[method].bind(console);
    console[method] = (...args) => {
      logEvent(level, "server", ...args);
      // The desktop shell already receives these entries through the log file.
      if (!piped) original(...args);
    };
  }
  process.on("uncaughtExceptionMonitor", (error, origin) => logEvent("error", "server", origin + ":", error));
  process.on("warning", warning => logEvent("warn", "server", warning));
  process.on("exit", code => logEvent("info", "server", "Server exited with code " + code));
}

export function recentLogs(limit = 200) {
  if (!fs.existsSync(LOG_FILE)) return [];
  const fd = fs.openSync(LOG_FILE, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, 128 * 1024);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString("utf8").split(/\r?\n/).filter(Boolean);
    if (size > length) lines.shift();
    return lines.slice(-limit).map(redact);
  } finally { fs.closeSync(fd); }
}
