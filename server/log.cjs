const fs = require("node:fs");
const path = require("node:path");
const util = require("node:util");

const FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Pacific/Auckland", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "short"
});

function timestamp() {
  const p = Object.fromEntries(FORMAT.formatToParts(new Date()).map(x => [x.type, x.value]));
  return p.year + "-" + p.month + "-" + p.day + " " + p.hour + ":" + p.minute + ":" + p.second + " " + p.timeZoneName;
}

function redact(value) {
  return String(value)
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+\/-]+=*/gi, "$1[redacted]")
    .replace(/((?:["']?)(?:[A-Za-z0-9_-]*(?:token|password|passwd|secret|api[_-]?key|authorization|cookie))(?:["']?)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}&]+)/gi, "$1[redacted]")
    .replace(/(https?:\/\/)[^\s\/@:]+:[^\s\/@]+@/gi, "$1[redacted]@")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted email]");
}

function format(args) {
  return util.format(...args.map(a => a instanceof Error ? (a.stack || a.message) : a));
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function createLogger(file, options = {}) {
  const maxBytes = options.maxBytes || 10 * 1024 * 1024;
  const keep = options.keep || 5;
  const lock = file + ".lock";

  function write(level, component, ...args) {
    let fd = null;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      let message = redact(format(args)).trim().replace(/\r?\n/g, "\n    ");
      if (!message.trim()) return;
      if (message.length > 20000) message = message.slice(0, 20000) + " [truncated]";
      const clean = s => String(s).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 30);
      const line = "[" + timestamp() + "] [" + clean(level).toUpperCase() + "] [" + clean(component) + "] " + message + "\n";

      // Only one process writes or rotates this log at a time.
      for (let i = 0; i < 100; i++) {
        try { fd = fs.openSync(lock, "wx"); break; }
        catch (e) {
          if (e.code !== "EEXIST" && e.code !== "EPERM" && e.code !== "EACCES") throw e;
          try {
            if (Date.now() - fs.statSync(lock).mtimeMs > 10000) fs.unlinkSync(lock);
          } catch {}
          sleep(5);
        }
      }
      if (fd === null) throw new Error("Log file is busy");
      let size = 0;
      try { size = fs.statSync(file).size; } catch (e) { if (e.code !== "ENOENT") throw e; }
      if (size && size + Buffer.byteLength(line) > maxBytes) {
        try { fs.unlinkSync(file + "." + keep); } catch (e) { if (e.code !== "ENOENT") throw e; }
        for (let i = keep - 1; i >= 1; i--) {
          if (fs.existsSync(file + "." + i)) fs.renameSync(file + "." + i, file + "." + (i + 1));
        }
        fs.renameSync(file, file + ".1");
      }
      fs.appendFileSync(file, line, "utf8");
    } catch (e) {
      try { process.stderr.write("Could not write log: " + e.message + "\n"); } catch {}
    } finally {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
        try { fs.unlinkSync(lock); } catch {}
      }
    }
  }
  return { file, write };
}

module.exports = { createLogger, redact };
