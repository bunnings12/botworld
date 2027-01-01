import fs from "node:fs";
import { automaticChecks, chooseReviewModel, parseReviewVerdict, combineVerdict, reviewPrompt } from "../server/reviewer.js";

const set = JSON.parse(fs.readFileSync(new URL("./reviewer-set.json", import.meta.url), "utf8"));
const installed = ["gemma4:12b", "qwen2.5:14b", "qwen3.5:9b"];
const writer = "qwen2.5:14b";
const reviewer = chooseReviewModel(writer, installed);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ask(prompt) {
  const res = await fetch("http://127.0.0.1:11434/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: reviewer, stream: false, think: false, options: { temperature: 0.1, num_ctx: 8192 }, messages: [{ role: "user", content: prompt }] }),
  });
  const data = await res.json();
  return String(data.message?.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

const cases = [];
let modelCalls = 0;
for (const item of set.cases) {
  const auto = automaticChecks({ answer: item.answer, brief: item.brief, passages: set.passages, codeExpected: /python/i.test(item.brief) });
  let verdict = "fail";
  let notes = auto.reasons.join(" ");
  let model = null;
  if (auto.ok) {
    if (modelCalls) await sleep(75000);
    modelCalls++;
    model = reviewer;
    notes = await ask(reviewPrompt({ brief: item.brief, answer: item.answer, passages: set.passages, auto, writer }));
    verdict = combineVerdict(auto, parseReviewVerdict(notes));
  }
  const expected = item.kind === "good" ? "pass" : "fail";
  cases.push({ id: item.id, kind: item.kind, expected, verdict, reasons: auto.reasons, notes: String(notes).slice(0, 500), model, automaticOk: auto.ok });
  console.log(item.id, expected, verdict, model || "automatic");
}
const mistakes = cases.filter((c) => c.kind === "mistake");
const good = cases.filter((c) => c.kind === "good");
const summary = {
  mistakes: mistakes.length,
  caught: mistakes.filter((c) => c.verdict === "fail").length,
  missed: mistakes.filter((c) => c.verdict !== "fail").length,
  good: good.length,
  falseReject: good.filter((c) => c.verdict === "fail").length,
  goodNeedsLiam: good.filter((c) => c.verdict === "needs Liam").length,
  reviewer,
  writer,
};
summary.text = "Caught " + summary.caught + " of " + summary.mistakes + " planted mistakes. Missed " + summary.missed + ". False rejections: " + summary.falseReject + " of " + summary.good + " good answers. Good answers sent to Liam: " + summary.goodNeedsLiam + ". Reviewer model: " + reviewer + ", writer: " + writer + ".";
const out = { summary, cases, at: new Date().toISOString() };
fs.writeFileSync(new URL("./reviewer-results.json", import.meta.url), JSON.stringify(out, null, 2));
console.log(summary.text);
