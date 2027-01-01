import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createLogger } = require("../server/log.cjs");

test("redacts secrets and rotates a shared log, keeping five old files", () => {
  const dir = fs.mkdtempSync(path.join(process.env.LIMELAB_TEST_TMP || os.tmpdir(), "limelab-log-"));
  try {
    const file = path.join(dir, "limelab.log");
    const logger = createLogger(file, { maxBytes: 300, keep: 5 });
    logger.write("info", "test", 'token=abc123 {"password":"hunter2"} Bearer xyz987 person@example.com');
    const first = fs.readFileSync(file, "utf8");
    for (const secret of ["abc123", "hunter2", "xyz987", "person@example.com"]) assert.ok(!first.includes(secret));
    for (let i = 0; i < 40; i++) logger.write("info", "test", "entry " + i + " " + "x".repeat(100));
    const names = fs.readdirSync(dir).sort();
    assert.deepEqual(names, ["limelab.log", "limelab.log.1", "limelab.log.2", "limelab.log.3", "limelab.log.4", "limelab.log.5"]);
    assert.match(fs.readFileSync(file, "utf8"), /entry 39/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
