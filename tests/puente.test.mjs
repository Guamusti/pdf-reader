import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { PassThrough } from "node:stream";
import test from "node:test";
import { PROVIDERS, cleanEnv, createBridge, flattenMessages, launcher, parseAgyModels } from "../puente-ia/puente.mjs";

const ORIGIN = "https://guamusti.github.io";
const fake = { id: "falso", name: "Falso", binary: "x", install: "Instálalo.", models: async () => [{ id: "uno", name: "Uno", vision: true }], async chat({ prompt, onText }) { onText("Hola "); onText(prompt); } };

async function withBridge(options, use) {
  const server = createBridge({ providers: [fake], locate: () => "x", ...options });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const call = (path, { method = "GET", headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const request = http.request({ port: server.address().port, host: "127.0.0.1", path, method, headers: { Origin: ORIGIN, ...headers } }, (response) => {
        let text = "";
        response.on("data", (data) => (text += data));
        response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, text }));
      });
      request.on("error", reject);
      request.end(body && JSON.stringify(body));
    });
  const ask = (model, content = "¿qué?") => call("/v1/chat/completions", { method: "POST", body: { model, messages: [{ role: "user", content }] } });
  try {
    await use(call, ask);
  } finally {
    server.close();
  }
}
// Herramienta de mentira: escribe estas líneas JSON y espera a que la cierren.
async function withTool(lines, use) {
  const original = launcher.spawn;
  const calls = [];
  launcher.spawn = (file, args, options) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), killed: false, kill() { this.killed = true; } });
    calls.push({ args, options, child });
    for (const line of lines) child.stdout.write(`${JSON.stringify(line)}\n`);
    return child;
  };
  try {
    await withBridge({ providers: PROVIDERS }, (call, ask) => use(ask, calls));
  } finally {
    launcher.spawn = original;
  }
}

test("solo responde a Paper Reader y a localhost", () =>
  withBridge({}, async (call) => {
    assert.equal((await call("/v1/models")).status, 200);
    assert.equal((await call("/v1/models", { headers: { Origin: "http://localhost:3000" } })).status, 200);
    for (const Origin of ["https://otra.com", "https://guamusti.github.io.otra.com", "http://localhost.otra.com", "null", ""]) {
      const reply = await call("/v1/models", { headers: { Origin } });
      assert.equal(reply.status, 403, Origin);
      assert.equal(reply.headers["access-control-allow-origin"], undefined);
    }
  }));

test("desde fuera del ordenador exige modo móvil y clave", async () => {
  await withBridge({}, async (call) => assert.equal((await call("/v1/models", { headers: { Host: "pc.red.ts.net" } })).status, 403));
  await withBridge({ key: "clave-larga" }, async (call) => {
    const from = (Authorization) => call("/v1/models", { headers: { Host: "pc.red.ts.net", ...(Authorization && { Authorization }) } });
    assert.equal((await from()).status, 401);
    assert.equal((await from("Bearer otra")).status, 401);
    assert.equal((await from("Bearer clave-larga")).status, 200);
  });
});

test("lista los modelos y responde por partes", () =>
  withBridge({}, async (call, ask) => {
    assert.equal(JSON.parse((await call("/v1/models")).text).data[0].id, "falso/uno");
    const reply = await ask("falso/uno");
    assert.match(reply.headers["content-type"], /event-stream/);
    assert.equal(reply.text.match(/data: \{/g).length, 2);
    assert.match(reply.text, /\[DONE\]/);
    for (const model of ["falso/--version", "otro/uno", "uno", ""]) assert.equal((await ask(model)).status, 404, model);
  }));

test("Claude arranca sin herramientas y se corta si intenta usar una", async () => {
  await withTool([{ type: "system", subtype: "init", tools: [], mcp_servers: [], apiKeySource: "none" }, { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Vale" } } }, { type: "result", is_error: false }], async (ask, calls) => {
    assert.match((await ask("claude/sonnet")).text, /Vale/);
    assert.equal(calls[0].args[calls[0].args.indexOf("--tools") + 1], "");
    assert.ok(calls[0].args.includes("--strict-mcp-config"));
    assert.ok(calls[0].child.killed);
  });
  await withTool([{ type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", name: "Bash" } } }], async (ask, calls) => {
    const reply = await ask("claude/sonnet");
    assert.equal(reply.status, 502);
    assert.match(reply.text, /seguridad.*Bash/);
    assert.ok(calls[0].child.killed);
  });
  await withTool([{ type: "system", subtype: "init", tools: [], apiKeySource: "ANTHROPIC_API_KEY" }], async (ask) => assert.match((await ask("claude/sonnet")).text, /clave de API/));
});

test("ChatGPT y Gemini se cortan si intentan usar una herramienta", async () => {
  await withTool([{ method: "item/started", params: { item: { type: "commandExecution" } } }], async (ask) => assert.match((await ask("chatgpt/gpt")).text, /seguridad.*commandExecution/));
  await withTool([{ id: 9, method: "item/commandExecution/requestApproval", params: {} }], async (ask) => assert.match((await ask("chatgpt/gpt")).text, /seguridad/));
  await withTool([{ event: "init", init: { agent: "lector" } }, { event: "step_update", step_update: { step_type: "tool", tool_name: "run_command" } }], async (ask) => assert.match((await ask("gemini/gemini-4")).text, /seguridad.*run_command/));
  await withTool([{ event: "init", init: {} }], async (ask) => assert.match((await ask("gemini/gemini-4")).text, /agente sin herramientas/));
});

test("quita las claves de API del entorno", () => {
  assert.deepEqual(cleanEnv({ PATH: "p", ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "b", GEMINI_API_KEY: "c", GOOGLE_API_KEY: "d", CODEX_API_KEY: "e", CLAUDECODE: "1", CODEX_HOME: "h", CLAUDE_CONFIG_DIR: "k" }), { PATH: "p", CODEX_HOME: "h", CLAUDE_CONFIG_DIR: "k" });
});

test("reúne mensajes e imágenes y filtra modelos", () => {
  const url = "data:image/png;base64,AAAA";
  const flat = flattenMessages([{ role: "system", content: "S" }, { role: "user", content: [{ type: "text", text: "T" }, { type: "image_url", image_url: { url } }] }]);
  assert.deepEqual([flat.system, flat.prompt, flat.images[0].mediaType], ["S", "T", "image/png"]);
  assert.throws(() => flattenMessages([{ role: "user", content: [{ type: "image_url", image_url: { url: "https://x.com/a.png" } }] }]), /no válida/);
  assert.deepEqual(parseAgyModels("Fetching…\ngemini-4-low\tGemini (Low)\ngemini-pro-orchestrator\tOrquestador\nclaude-opus\tClaude\n").map((model) => model.id), ["gemini-4-low"]);
});
