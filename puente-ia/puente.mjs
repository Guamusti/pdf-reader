#!/usr/bin/env node
// Puente de IA de Paper Reader: usa TU suscripción de ChatGPT, Claude o Google
// en lugar de una clave de API.
//
// Cómo funciona: escucha solo en este ordenador y, por cada pregunta, ejecuta
// la herramienta oficial sin modificar (codex, claude o agy), que ya tiene tu
// sesión iniciada. El puente no lee, copia ni guarda credenciales.
//
// Seguridad: el texto de un PDF no es de fiar (puede traer instrucciones
// escondidas), así que las herramientas arrancan sin acceso a archivos,
// comandos ni web. Si aun así alguna intenta usar una herramienta, se corta.
//
// Uso:  node puente.mjs [--puerto 8765] [--movil] [--origen https://mi-web]
import http from "node:http";
import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";

const ORIGINS = ["https://guamusti.github.io", "https://pdf-reader-beta-orcin.vercel.app"];
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const MAX_BODY = 24 * 1024 * 1024;
const MAX_ACTIVE = 3;
const TIMEOUT_MS = 180_000;
const MODELS_TTL_MS = 5 * 60_000;

// Las pruebas lo cambian por herramientas de mentira.
export const launcher = { spawn };
function userError(message, status = 502) {
  return Object.assign(new Error(message), { status });
}

// ---- Procesos ----
// Sin las claves de API del entorno: si las hubiera, las herramientas podrían
// cobrar por uso en vez de gastar la suscripción.
export function cleanEnv(source = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(source)) {
    if (/^(CLAUDE_CONFIG_DIR|CODEX_HOME)$/i.test(key)) env[key] = value;
    else if (!/^(ANTHROPIC|CLAUDE|OPENAI|CODEX|GEMINI|GOOGLE_(API|GENAI|CLOUD|APPLICATION))/i.test(key)) env[key] = value;
  }
  return env;
}
// Ruta del ejecutable real. En Windows no se usan los .cmd: harían falta una
// consola y sus reglas de comillas.
function findBinary(name) {
  const windows = process.platform === "win32";
  for (const dir of (process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
    const candidates = windows
      ? [path.join(dir, `${name}.exe`), ...(name === "claude" ? [path.join(dir, "node_modules/@anthropic-ai/claude-code/bin/claude.exe")] : [])]
      : [path.join(dir, name)];
    const found = candidates.find((file) => existsSync(file));
    if (found) return found;
  }
  return null;
}
// Lanza una herramienta y entrega cada línea JSON de su salida.
function run(file, args, { cwd, signal, onLine, onStart }) {
  return new Promise((resolve, reject) => {
    const child = launcher.spawn(file, args, { cwd, env: cleanEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stderr = "";
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      child.kill();
      if (error) reject(error);
      else resolve(value);
    };
    const abort = () => finish(Object.assign(new Error("Cancelado"), { name: "AbortError" }));
    const timer = setTimeout(() => finish(userError("La respuesta ha tardado demasiado y se ha cancelado.", 504)), TIMEOUT_MS);
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort);
    child.on("error", (error) => finish(error));
    child.stdin.on("error", () => {});
    child.stderr.on("data", (data) => (stderr = (stderr + data).slice(-4000)));
    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      if (settled) return;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      try {
        onLine(event, finish);
      } catch (error) {
        finish(error);
      }
    });
    child.on("close", (code) => finish(code ? userError(`La herramienta se ha cerrado con un error (${code}). ${stderr.trim().split("\n").pop() || ""}`.trim()) : null));
    onStart?.(child, finish);
  });
}
function toolBlocked(name) {
  return userError(`Respuesta cortada por seguridad: el modelo ha intentado usar la herramienta «${name}».`);
}

// ---- Mensajes ----
// Reúne el chat en formato OpenAI en instrucciones, texto e imágenes.
export function flattenMessages(messages) {
  if (!Array.isArray(messages) || !messages.length) throw userError("Faltan los mensajes.", 400);
  const system = [];
  const turns = [];
  const images = [];
  for (const { role, content } of messages) {
    const parts = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
    const text = parts.filter((part) => part.type === "text").map((part) => String(part.text)).join("\n");
    for (const part of parts) {
      if (part.type !== "image_url") continue;
      const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(part.image_url?.url || "");
      if (!match) throw userError("Imagen no válida: solo se admiten PNG, JPEG, WebP o GIF incrustados.", 400);
      images.push({ url: match[0], mediaType: match[1], data: match[2] });
    }
    if (role === "system") system.push(text);
    else if (text) turns.push({ role, text });
  }
  const prompt = turns.length === 1 ? turns[0].text : turns.map((turn) => `${turn.role === "assistant" ? "Asistente" : "Usuario"}: ${turn.text}`).join("\n\n");
  if (!prompt && !images.length) throw userError("Faltan los mensajes.", 400);
  return { system: system.join("\n\n") || "Eres un asistente de lectura. Responde en español.", prompt, images };
}

// ---- Claude (Claude Code) ----
const claude = {
  id: "claude",
  name: "Claude",
  binary: "claude",
  install: "Instala Claude Code (npm install -g @anthropic-ai/claude-code), ejecuta «claude» e inicia sesión con tu cuenta.",
  async models(file, cwd) {
    let output = "";
    await new Promise((resolve, reject) => {
      const child = spawn(file, ["auth", "status"], { cwd, env: cleanEnv(), windowsHide: true, stdio: ["ignore", "pipe", "ignore"], timeout: 20_000 });
      child.stdout.on("data", (data) => (output += data));
      child.on("error", reject);
      child.on("close", resolve);
    });
    let status = {};
    try {
      status = JSON.parse(output);
    } catch {}
    if (!status.loggedIn) throw userError("Sin sesión: ejecuta «claude» y entra con tu cuenta.");
    if (status.authMethod !== "claude.ai") throw userError("Claude Code está usando una clave de API, no la suscripción. Ejecuta «claude auth login» y entra con tu cuenta.");
    return [
      ["sonnet", "Claude Sonnet"],
      ["opus", "Claude Opus"],
      ["haiku", "Claude Haiku (rápido)"],
    ].map(([id, name]) => ({ id, name, vision: true }));
  },
  chat({ file, cwd, model, system, prompt, images, signal, onText }) {
    const args = ["-p", "--model", model, "--effort", "low", "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands", "--no-session-persistence", "--system-prompt", system, "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose"];
    return run(file, args, {
      cwd,
      signal,
      onStart(child) {
        const content = [...images.map((image) => ({ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } })), { type: "text", text: prompt || "Describe la imagen." }];
        child.stdin.end(`${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`);
      },
      onLine(event, finish) {
        if (event.type === "system" && event.subtype === "init") {
          if (event.tools?.length || event.mcp_servers?.length) throw toolBlocked(event.tools?.[0] || "MCP");
          if (event.apiKeySource && event.apiKeySource !== "none") throw userError("Claude Code iba a usar una clave de API en vez de tu suscripción. Se ha cancelado.");
        } else if (event.type === "stream_event") {
          const { type, delta, content_block: block } = event.event || {};
          if (type === "content_block_start" && /tool_use/.test(block?.type || "")) throw toolBlocked(block.name);
          if (type === "content_block_delta" && delta?.type === "text_delta") onText(delta.text);
        } else if (event.type === "result") {
          finish(event.is_error ? userError(`Claude: ${event.result || event.subtype}`) : null);
        }
      },
    });
  },
};

// ---- ChatGPT (Codex, protocolo app-server) ----
const CODEX_OFF = ["shell_tool", "unified_exec", "code_mode_host", "apps", "plugins", "remote_plugin", "hooks", "multi_agent", "browser_use", "computer_use", "in_app_browser", "image_generation", "view_image", "goals", "memories", "tool_suggest", "skill_mcp_dependency_install", "sleep_tool", "workspace_dependencies"];
const CODEX_SAFE_ITEMS = new Set(["userMessage", "agentMessage", "reasoning"]);
function codexSession(file, cwd, signal, { onNotice, work }) {
  const pending = new Map();
  let id = 0;
  const args = ["app-server", ...CODEX_OFF.flatMap((feature) => ["--disable", feature]), "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0"];
  return run(file, args, {
    cwd,
    signal,
    onStart(child, finish) {
      const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
      const request = (method, params) =>
        new Promise((resolve, reject) => {
          pending.set(++id, { resolve, reject });
          send({ id, method, params });
        });
      (async () => {
        await request("initialize", { clientInfo: { name: "paper-reader", title: "Paper Reader", version: "1" }, capabilities: null });
        send({ method: "initialized" });
        const { account } = await request("account/read", {});
        if (!account) throw userError("Sin sesión: ejecuta «codex login» y entra con tu cuenta de ChatGPT.");
        if (account.type !== "chatgpt") throw userError("Codex está usando una clave de API, no la suscripción. Ejecuta «codex login» y elige ChatGPT.");
        await work(request, finish);
      })().catch(finish);
    },
    onLine(message, finish) {
      if (message.method === undefined) {
        const waiting = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) waiting?.reject(userError(`ChatGPT: ${message.error.message}`));
        else waiting?.resolve(message.result);
      } else if (message.id !== undefined) {
        // El servidor solo pregunta para pedir permisos o ejecutar algo.
        throw toolBlocked(message.method);
      } else onNotice?.(message, finish);
    },
  });
}
const chatgpt = {
  id: "chatgpt",
  name: "ChatGPT",
  binary: "codex",
  install: "Instala Codex (npm install -g @openai/codex) y ejecuta «codex login» con tu cuenta de ChatGPT.",
  models(file, cwd) {
    return codexSession(file, cwd, null, {
      async work(request, finish) {
        const { data } = await request("model/list", {});
        const visible = data.filter((model) => !model.hidden).sort((a, b) => b.isDefault - a.isDefault);
        finish(null, visible.map((model) => ({ id: model.model, name: model.displayName, vision: !model.inputModalities || model.inputModalities.includes("image") })));
      },
    });
  },
  chat({ file, cwd, model, system, prompt, images, signal, onText }) {
    return codexSession(file, cwd, signal, {
      async work(request) {
        // Los MCP del usuario se apagan uno a uno: vaciar la tabla no los quita.
        const { config } = await request("config/read", { cwd });
        const off = Object.fromEntries(Object.keys(config?.mcp_servers || {}).map((name) => [`mcp_servers.${name}.enabled`, false]));
        const { thread } = await request("thread/start", { model, cwd, sandbox: "read-only", approvalPolicy: "never", ephemeral: true, baseInstructions: system, config: off });
        const input = [...images.map((image) => ({ type: "image", url: image.url })), { type: "text", text: prompt || "Describe la imagen.", text_elements: [] }];
        await request("turn/start", { threadId: thread.id, effort: "low", input });
      },
      onNotice({ method, params }, finish) {
        if (method === "item/agentMessage/delta") onText(params.delta);
        else if (method === "item/started" && !CODEX_SAFE_ITEMS.has(params.item?.type)) throw toolBlocked(params.item?.type);
        else if (method === "mcpServer/startupStatus/updated" && params.status === "ready") throw toolBlocked(`MCP ${params.name}`);
        else if (method === "turn/completed") {
          const { status, error } = params.turn;
          finish(status === "completed" ? null : userError(`ChatGPT: ${error?.message || status}`));
        }
      },
    });
  },
};

// ---- Gemini (Antigravity CLI) ----
// Un agente propio sin herramientas y, además, reglas que lo deniegan todo.
const AGY_AGENT = `---
name: lector
description: Responde preguntas sobre un texto, sin herramientas.
tools: []
excludeDefaultComponents: true
mainAgent: true
subagent: false
commandExecutionPolicy: off
---
Eres un asistente de lectura. Sigue las instrucciones del mensaje y responde directamente.
`;
const AGY_SETTINGS = JSON.stringify({ permissions: { deny: ["command", "read_file", "write_file", "read_url", "execute_url", "download_url", "mcp"].map((action) => `${action}(*)`) } });
const gemini = {
  id: "gemini",
  name: "Gemini",
  binary: "agy",
  install: "Instala Antigravity CLI (antigravity.google) y ejecuta «agy login» con tu cuenta de Google.",
  async models(file, cwd) {
    let output = "";
    await new Promise((resolve, reject) => {
      const child = spawn(file, ["models"], { cwd, env: cleanEnv(), windowsHide: true, stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 });
      child.stdout.on("data", (data) => (output += data));
      child.on("error", reject);
      child.on("close", resolve);
    });
    const models = parseAgyModels(output);
    if (!models.length) throw userError("Sin sesión: ejecuta «agy login» y entra con tu cuenta de Google.");
    return models;
  },
  async chat({ file, cwd, model, system, prompt, images, signal, onText }) {
    if (images.length) throw userError("Gemini no admite recortes por suscripción: su herramienta solo acepta texto. Elige un modelo de ChatGPT o Claude para las imágenes.", 400);
    const dir = path.join(cwd, ".agents", "agents");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "lector.md"), AGY_AGENT);
    let conversation = "";
    try {
      await run(file, ["-p", "", "--agent", "lector", "--settings", AGY_SETTINGS, "--sandbox", "--disable-slash-commands", "--model", model, "--input-format", "stream-json", "--output-format", "stream-json"], {
        cwd,
        signal,
        onStart(child) {
          child.stdin.end(`${JSON.stringify({ event: "user", message: { content: `${system}\n\n${prompt}` } })}\n`);
        },
        onLine(event, finish) {
          conversation ||= event.conversation_id || "";
          if (event.event === "init" && event.init?.agent !== "lector") throw userError("Antigravity no ha cargado el agente sin herramientas. Se ha cancelado por seguridad.");
          const step = event.step_update;
          if (step?.step_type === "tool") throw toolBlocked(step.tool_name);
          if (step?.step_type === "agent_response" && step.text_delta) onText(step.text_delta);
          if (event.event === "result") finish(event.result?.status === "SUCCESS" ? null : userError(`Gemini: ${event.result?.error?.message || event.result?.status || "error"}`));
        },
      });
    } finally {
      // Antigravity guarda cada conversación; esta no le sirve a nadie.
      if (/^[0-9a-f-]{36}$/.test(conversation)) spawn(file, ["conversations", "clean", "--yes", conversation], { env: cleanEnv(), windowsHide: true, stdio: "ignore" }).on("error", () => {});
    }
  },
};
export function parseAgyModels(output) {
  return [...output.matchAll(/^(gemini-(?!pro-orchestrator)[\w.-]+)\s+(.+?)\s*$/gm)].map(([, id, name]) => ({ id, name, vision: false }));
}

export const PROVIDERS = [chatgpt, claude, gemini];

// ---- Servidor ----
function sameSecret(a, b) {
  const hash = (value) => createHash("sha256").update(String(value)).digest();
  return timingSafeEqual(hash(a), hash(b));
}
// `key` solo existe en modo móvil: sin ella no se atiende a nadie de fuera.
export function createBridge({ providers = PROVIDERS, origins = [], key = "", locate = findBinary } = {}) {
  const allowed = new Set([...ORIGINS, ...origins]);
  let active = 0;
  let cache = null;

  async function inspect() {
    if (cache && Date.now() - cache.at < MODELS_TTL_MS) return cache.value;
    const cwd = mkdtempSync(path.join(tmpdir(), "paper-reader-"));
    try {
      const value = await Promise.all(
        providers.map(async (provider) => {
          const file = locate(provider.binary);
          if (!file) return { id: provider.id, name: provider.name, ok: false, reason: provider.install, models: [] };
          try {
            return { id: provider.id, name: provider.name, ok: true, models: await provider.models(file, cwd) };
          } catch (error) {
            return { id: provider.id, name: provider.name, ok: false, reason: error.message, models: [] };
          }
        }),
      );
      // Si algo falta, se vuelve a mirar en la siguiente consulta.
      cache = value.every((provider) => provider.ok) ? { at: Date.now(), value } : null;
      return value;
    } finally {
      removeDir(cwd);
    }
  }

  async function chat(request, response, headers) {
    const body = await readJson(request);
    const [, providerId, model] = /^(\w+)\/([\w.-]+)$/.exec(body.model || "") || [];
    const provider = providers.find((item) => item.id === providerId);
    if (!provider || model.startsWith("-")) throw userError("Modelo desconocido. Elige uno de la lista.", 404);
    const file = locate(provider.binary);
    if (!file) throw userError(provider.install);
    const input = flattenMessages(body.messages);
    if (active >= MAX_ACTIVE) throw userError("Hay demasiadas preguntas a la vez. Espera a que termine alguna.", 429);
    active++;
    const cwd = mkdtempSync(path.join(tmpdir(), "paper-reader-"));
    const controller = new AbortController();
    response.on("close", () => controller.abort());
    const event = (data) => response.write(`data: ${JSON.stringify(data)}\n\n`);
    try {
      await provider.chat({
        ...input,
        file,
        cwd,
        model,
        signal: controller.signal,
        onText(text) {
          if (!text || response.destroyed) return;
          // Las cabeceras esperan al primer texto para poder dar un error claro.
          if (!response.headersSent) response.writeHead(200, { ...headers, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" });
          event({ choices: [{ index: 0, delta: { content: text } }] });
        },
      });
      if (!response.headersSent) throw userError("El modelo no ha devuelto ninguna respuesta.");
      response.end("data: [DONE]\n\n");
    } catch (error) {
      if (controller.signal.aborted) return;
      if (!response.headersSent) throw error;
      event({ error: { message: error.message } });
      response.end();
    } finally {
      active--;
      removeDir(cwd);
    }
  }

  return http.createServer(async (request, response) => {
    const origin = request.headers.origin || "";
    const headers = { Vary: "Origin" };
    const reply = (status, data) => response.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(JSON.stringify(data));
    try {
      // Cualquier web abierta en el navegador puede llamar a localhost: solo se
      // responde a Paper Reader.
      if (!allowed.has(origin) && !LOCAL_ORIGIN.test(origin)) return reply(403, { error: { message: "Origen no permitido." } });
      Object.assign(headers, {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Headers": "authorization, content-type",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Private-Network": "true",
        "Access-Control-Max-Age": "600",
      });
      if (request.method === "OPTIONS") return response.writeHead(204, headers).end();
      const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(request.headers.host || "");
      if (!local) {
        const given = (request.headers.authorization || "").replace(/^Bearer\s+/i, "");
        if (!key) return reply(403, { error: { message: "Para usar el puente desde otro dispositivo, arráncalo con --movil." } });
        if (!sameSecret(given, key)) return reply(401, { error: { message: "Clave del puente incorrecta." } });
      }
      const route = `${request.method} ${request.url.split("?")[0]}`;
      if (route === "GET /v1/models") {
        const status = await inspect();
        return reply(200, {
          object: "list",
          data: status.flatMap((provider) => provider.models.map((model) => ({ id: `${provider.id}/${model.id}`, object: "model", owned_by: provider.id, name: model.name, vision: model.vision }))),
          providers: status.map(({ models, ...provider }) => provider),
        });
      }
      if (route === "POST /v1/chat/completions") return await chat(request, response, headers);
      reply(404, { error: { message: "No existe." } });
    } catch (error) {
      if (response.headersSent) response.end();
      else reply(error.status || 500, { error: { message: error.message } });
    }
  });
}
function removeDir(dir) {
  // En Windows la carpeta sigue ocupada un instante tras cerrar el proceso.
  const remove = () => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {}
  };
  setTimeout(remove, 1500).unref();
}
async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw userError("La petición es demasiado grande.", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) || {};
  } catch {
    throw userError("Petición no válida.", 400);
  }
}
function mobileKey() {
  const dir = path.join(homedir(), ".paper-reader");
  const file = path.join(dir, "clave-puente.txt");
  if (existsSync(file)) {
    const saved = readFileSync(file, "utf8").trim();
    if (saved.length >= 24) return saved;
  }
  const key = randomBytes(24).toString("base64url");
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `${key}\n`, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {}
  return key;
}

function main() {
  const args = process.argv.slice(2);
  const values = (name) => args.flatMap((arg, index) => (arg === name && args[index + 1] ? [args[index + 1]] : []));
  const port = Number(values("--puerto")[0]) || 8765;
  const key = args.includes("--movil") ? mobileKey() : "";
  const server = createBridge({ origins: values("--origen").map((origin) => origin.replace(/\/+$/, "")), key });
  server.on("error", (error) => {
    console.error(error.code === "EADDRINUSE" ? `El puerto ${port} está ocupado: quizá el puente ya está abierto. Prueba con --puerto ${port + 1}.` : error.message);
    process.exit(1);
  });
  // Solo en este ordenador; nunca se abre a la red.
  server.listen(port, "127.0.0.1", () => {
    console.log(`Puente de IA de Paper Reader en http://localhost:${port}\n`);
    for (const provider of PROVIDERS) console.log(`  ${findBinary(provider.binary) ? "✔" : "·"} ${provider.name}${findBinary(provider.binary) ? "" : ` — ${provider.install}`}`);
    console.log("\nEn Paper Reader: Asistente → motor de IA → «Tu suscripción».");
    if (key) console.log(`\nModo móvil. Clave: ${key}\nPublica el puerto con HTTPS en tu red privada, por ejemplo: tailscale serve ${port}`);
    console.log("\nDeja esta ventana abierta. Ctrl+C para cerrar.");
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
