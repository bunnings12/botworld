import http from "node:http";

const PORT = Number(process.env.MOCK_OLLAMA_PORT) || 11434;
const HOST = "127.0.0.1";

function mockModel(name, size, family, parameterSize, quantization) {
  return {
    name,
    model: name,
    modified_at: new Date().toISOString(),
    size,
    digest: `mock-${name}`,
    details: {
      parent_model: "",
      format: "gguf",
      family,
      families: [family],
      parameter_size: parameterSize,
      quantization_level: quantization,
    },
  };
}

// MOCK_OLLAMA_SET picks who is installed: the default five, "variety", "two" or "crowd".
const SETS = {};
const standard = [
  mockModel("llama3.2:latest", 2019393189, "llama", "3.2B", "Q4_K_M"),
  mockModel("qwen2.5:latest", 4683075271, "qwen2", "7.6B", "Q4_K_M"),
  mockModel("qwen2.5:14b", 8988124069, "qwen2", "14.8B", "Q4_K_M"),
  mockModel("qwen2.5-coder:7b", 4683075271, "qwen2", "7.6B", "Q4_K_M"),
  mockModel("llava:latest", 4733363377, "llava", "7B", "Q4_0"),
];

SETS.variety = [
  mockModel("qwen2.5:14b", 8988124069, "qwen2", "14.8B", "Q4_K_M"),
  mockModel("llama3.2:latest", 2019393189, "llama", "3.2B", "Q4_K_M"),
  mockModel("mistral:latest", 4372824384, "llama", "7.2B", "Q4_K_M"),
  mockModel("gemma2:9b", 5443152417, "gemma2", "9.2B", "Q4_0"),
  mockModel("llava:latest", 4733363377, "llama", "7B", "Q4_0"),
];
SETS.two = [
  mockModel("qwen2.5:latest", 4683075271, "qwen2", "7.6B", "Q4_K_M"),
  mockModel("qwen2.5:14b", 8988124069, "qwen2", "14.8B", "Q4_K_M"),
];
SETS.crowd = [
  ...SETS.variety,
  mockModel("qwen2.5:latest", 4683075271, "qwen2", "7.6B", "Q4_K_M"),
  mockModel("qwen2.5-coder:7b", 4683075271, "qwen2", "7.6B", "Q4_K_M"),
  mockModel("deepseek-r1:8b", 5225376047, "qwen2", "8.2B", "Q4_K_M"),
  mockModel("phi3:latest", 2176178913, "phi3", "3.8B", "Q4_0"),
  mockModel("granite3.1-dense:8b", 4996000000, "granite", "8.2B", "Q4_K_M"),
  mockModel("nomic-embed-text:latest", 274302450, "nomic-bert", "137M", "F16"),
  mockModel("codestral:22b", 12569170041, "llama", "22.2B", "Q4_0"),
];
const models = SETS[process.env.MOCK_OLLAMA_SET] || standard;

function capabilitiesOf(name) {
  if (/embed/.test(name)) return ["embedding"];
  const list = ["completion"];
  if (/llava|vision/i.test(name)) list.push("vision");
  if (/qwen|llama3|mistral/.test(name)) list.push("tools");
  if (/r1/.test(name)) list.push("thinking");
  return list;
}

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function writeNdjson(res, objects, delayMs = 40) {
  res.writeHead(200, {
    "Content-Type": "application/x-ndjson",
    "Cache-Control": "no-cache",
  });
  let i = 0;
  const tick = () => {
    if (i >= objects.length) {
      res.end();
      return;
    }
    res.write(`${JSON.stringify(objects[i])}\n`);
    i += 1;
    setTimeout(tick, delayMs);
  };
  tick();
}

function chatReply(body) {
  const lastUser = [...(body.messages || [])].reverse().find((msg) => msg.role === "user");
  const prompt = lastUser?.content || "hello";
  const hasImage = Boolean(lastUser?.images?.length);
  const text = hasImage
    ? `I can see the attached image.\n\nYou asked: **${prompt || "describe this"}**\n\nThis mock vision reply is only for local testing.`
    : [
        `Here is a local reply to **${prompt}**.`,
        "",
        "BotWorld can render Markdown, lists, and code:",
        "",
        "- Streaming tokens",
        "- Syntax highlighting",
        "- A copy button on each block",
        "",
        "```python",
        "def greet(name: str) -> str:",
        "    return f\"Hello, {name}!\"",
        "",
        "print(greet(\"Ollama\"))",
        "```",
        "",
        "Everything stays on this computer.",
      ].join("\n");

  const chunks = [];
  const parts = text.split(/(\s+)/);
  for (const part of parts) {
    chunks.push({
      model: body.model,
      created_at: new Date().toISOString(),
      message: { role: "assistant", content: part },
      done: false,
    });
  }
  chunks.push({
    model: body.model,
    created_at: new Date().toISOString(),
    message: { role: "assistant", content: "" },
    done: true,
    done_reason: "stop",
    total_duration: 120000000,
    eval_count: parts.length,
    eval_duration: 80000000,
  });
  return chunks;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);

  try {
    if (req.method === "GET" && url.pathname === "/api/version") {
      return sendJson(res, 200, { version: process.env.MOCK_OLLAMA_VERSION || "0.40.25-mock" });
    }
    if (req.method === "GET" && url.pathname === "/api/tags") {
      return sendJson(res, 200, { models });
    }
    if (req.method === "GET" && url.pathname === "/api/ps") {
      return sendJson(res, 200, { models: [] });
    }
    if (req.method === "POST" && url.pathname === "/api/show") {
      const body = await readBody(req);
      const name = body.model || "";
      return sendJson(res, 200, {
        details: models.find((model) => model.name === name)?.details || {},
        capabilities: capabilitiesOf(name),
      });
    }
    if (req.method === "POST" && url.pathname === "/api/chat") {
      const body = await readBody(req);
      if (!models.some((model) => model.name === body.model || model.name.startsWith(`${body.model}:`))) {
        return sendJson(res, 404, { error: `model '${body.model}' not found` });
      }
      return writeNdjson(res, chatReply(body), 18);
    }
    if (req.method === "POST" && url.pathname === "/api/pull") {
      const body = await readBody(req);
      const name = body.model || body.name;
      if (!name) return sendJson(res, 400, { error: "model is required" });
      const total = 8_000_000;
      const events = [
        { status: "pulling manifest" },
        { status: "pulling digest", digest: "sha256:mock", total, completed: 2_000_000 },
        { status: "pulling digest", digest: "sha256:mock", total, completed: 5_500_000 },
        { status: "pulling digest", digest: "sha256:mock", total, completed: total },
        { status: "verifying sha256 digest" },
        { status: "writing manifest" },
        { status: "success" },
      ];
      const tag = name.includes(":") ? name : `${name}:latest`;
      if (!models.some((model) => model.name === tag)) {
        models.push({
          name: tag,
          model: tag,
          modified_at: new Date().toISOString(),
          size: total,
          digest: "pulledmock",
          details: {
            format: "gguf",
            family: "mock",
            families: ["mock"],
            parameter_size: "1B",
            quantization_level: "Q4_K_M",
          },
        });
      }
      return writeNdjson(res, events, 80);
    }
    if (req.method === "DELETE" && url.pathname === "/api/delete") {
      const body = await readBody(req);
      const name = body.model || body.name;
      const index = models.findIndex((model) => model.name === name || model.name === `${name}:latest`);
      if (index === -1) return sendJson(res, 404, { error: `model '${name}' not found` });
      models.splice(index, 1);
      res.writeHead(200);
      return res.end();
    }
    sendJson(res, 404, { error: "not found" });
  } catch (error) {
    sendJson(res, 500, { error: error.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Mock Ollama listening on http://${HOST}:${PORT}`);
});
