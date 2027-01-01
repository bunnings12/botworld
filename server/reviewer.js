// Stricter Reviewer: automatic checks first, then a different local model.
import { spawnSync } from "node:child_process";
import { verifyAnswer, checkNotFound } from "./grounding.js";

const UNIT = String.raw`(?:L\/h|L\/min|L\/s|L\/day|m\/h|m3|m³|mm|cm|km|m|kWh|kW|W|NTU|mg\/L|ppm|°\s?C|%|hours?|minutes?|V|A|kg|bar|psi)`;
const FIGURE_UNIT = new RegExp(String.raw`(?<![\w.\/-])(\d+(?:\.\d+)?)\s*(` + UNIT + String.raw`)(?![\w\/])`, "gi");

function normUnit(unit) {
  return String(unit || "").toLowerCase().replace(/\s+/g, "").replace("³", "3");
}

function unitsFor(text, value) {
  const found = new Set();
  const re = new RegExp(FIGURE_UNIT.source, "gi");
  for (const m of String(text || "").matchAll(re)) {
    if (String(Number(m[1])) === String(Number(value))) found.add(normUnit(m[2]));
  }
  return found;
}

export function automaticChecks({ answer = "", brief = "", passages = [], cad = null, codeExpected = false } = {}) {
  const reasons = [];
  const text = String(answer || "").trim();
  if (!text) reasons.push("Format: the answer is empty.");
  const fences = text.match(/^```/gm) || [];
  if (fences.length % 2 === 1) reasons.push("Format: a code block is not closed.");

  const sourceText = passages.map((p) => p.text || "").join("\n") + "\n" + brief;
  const calc = /(\d+(?:\.\d+)?)(?:\s*[A-Za-z/%°]+)?\s*([+\-*/x×÷])\s*(\d+(?:\.\d+)?)(?:\s*[A-Za-z/%°]+)?\s*=\s*(\d+(?:\.\d+)?)/g;
  for (const m of text.matchAll(calc)) {
    const a = Number(m[1]);
    const b = Number(m[3]);
    const got = Number(m[4]);
    const op = m[2];
    let expect = null;
    if (op === "+") expect = a + b;
    else if (op === "-") expect = a - b;
    else if (op === "*" || op === "x" || op === "×") expect = a * b;
    else if ((op === "/" || op === "÷") && b !== 0) expect = a / b;
    if (expect != null && Math.abs(expect - got) > Math.max(0.02, Math.abs(expect) * 0.01)) {
      reasons.push("Calculation: " + m[0].trim() + " is wrong; it should be " + Number(expect.toFixed(4)) + ".");
    }
  }

  for (const m of text.matchAll(FIGURE_UNIT)) {
    const value = m[1];
    const unit = normUnit(m[2]);
    const sourceUnits = unitsFor(sourceText, value);
    if (!sourceUnits.size) continue;
    if (sourceUnits.has(unit)) continue;
    if (/\(calc\)/i.test(text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40))) continue;
    reasons.push("Units: " + value + " " + m[2] + " does not match the source unit " + [...sourceUnits].join(", ") + ".");
  }

  if (passages.length) {
    const issues = [...verifyAnswer(text, { passages, taskText: brief }), ...checkNotFound(text, passages)];
    for (const issue of issues) reasons.push("Citation: " + issue.reason + ".");
  } else {
    const cited = [...text.matchAll(/\[[^\]]*\.(?:pdf|txt|md|epub)[^\]]*\]/gi)];
    if (cited.length) reasons.push("Citation: the answer cites a library file, but no library passages were supplied.");
  }

  const blocks = [...text.matchAll(/```(?:python|py)\s*\n([\s\S]*?)```/gi)].map((m) => m[1]);
  if (codeExpected && !blocks.length && !/cadquery/i.test(text)) reasons.push("Code: the brief asked for code, but the answer has no Python code block.");
  for (const code of blocks) {
    const checked = spawnSync("python", ["-c", "import ast,sys; ast.parse(sys.stdin.read())"], { input: code, encoding: "utf8", windowsHide: true, timeout: 15000 });
    if (checked.status !== 0) reasons.push("Code: Python syntax error. " + String(checked.stderr || "").split(/\r?\n/).filter(Boolean).slice(-1)[0]);
  }
  if (cad && cad.verdict && cad.verdict !== "PASS") reasons.push("CAD: the CAD check verdict is " + cad.verdict + ".");

  return { ok: reasons.length === 0, reasons };
}

export function chooseReviewModel(writer, installed = []) {
  const usable = installed.filter((name) => !/embed|rerank/i.test(name));
  const preferred = ["gemma4:12b", "qwen2.5:14b", "qwen3.5:9b", "qwen2.5:latest", "mag-mell:12b"];
  const different = preferred.find((name) => usable.includes(name) && name !== writer) || usable.find((name) => name !== writer);
  return different || null;
}

export function parseReviewVerdict(text) {
  const m = /verdict\s*[:\-]\s*\**\s*(pass|fail|needs\s*liam|rework|escalate)/i.exec(text || "");
  if (!m) return "needs Liam";
  const word = m[1].toLowerCase().replace(/\s+/g, " ");
  if (word === "pass") return "pass";
  if (word === "fail" || word === "rework") return "fail";
  return "needs Liam";
}

export function combineVerdict(auto, modelVerdict) {
  if (!auto.ok) return "fail";
  if (modelVerdict === "fail") return "fail";
  if (modelVerdict === "pass") return "pass";
  return "needs Liam";
}

export function reviewPrompt({ brief, answer, passages, auto, writer }) {
  const sources = passages.length
    ? passages.map((p, i) => "[" + (i + 1) + "] " + (p.label || p.file || "") + "\n" + String(p.text || "").slice(0, 900)).join("\n\n")
    : "No library passages were supplied.";
  return [
    "You are the Reviewer. Check the answer against the brief and the supplied passages only.",
    "The automatic checks already passed.",
    "Reply with exactly one first line: VERDICT: PASS, VERDICT: FAIL, or VERDICT: NEEDS LIAM.",
    "Use FAIL only for a clear mistake: wrong units, bad maths, a citation that is not in the supplied passages, or an answer that contradicts the brief.",
    "Use NEEDS LIAM only when you cannot tell.",
    "Do not fail an answer just because it is short.",
    "Then give short reasons.",
    "Writer model: " + (writer || "unknown"),
    "Brief:\n" + brief,
    "Automatic checks: " + (auto.reasons.join(" ") || "none"),
    "Supplied passages:\n" + sources,
    "Answer:\n" + answer,
  ].join("\n\n");
}
