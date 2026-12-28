// Servidor estático mínimo de la raíz del repositorio para las pruebas.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createRoomServer, LIMITS } from "../../api/_salas/nucleo.js";
import { memoryStore, memoryFiles } from "../../api/_salas/almacen.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const types = { ".wasm": "application/wasm", ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };

// «Leer juntos»: el mismo servidor que en Vercel, con los datos en memoria.
LIMITS.roomsPerDay = Infinity;
const rooms = createRoomServer({ store: memoryStore(), files: memoryFiles() });

http
  .createServer(async (request, response) => {
    if (request.url.startsWith("/api/sala")) return rooms.emit("request", request, response);
    // También bajo /pdf-reader/, como la publica GitHub Pages.
    const path = decodeURIComponent(new URL(request.url, "http://x").pathname).replace(/^\/pdf-reader(?=\/)/, "");
    const file = normalize(join(root, path === "/" ? "index.html" : path));
    if (!file.startsWith(root) || file.includes("node_modules")) return response.writeHead(403).end();
    try {
      const body = await readFile(file);
      response.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
      response.end(body);
    } catch {
      response.writeHead(404).end("No encontrado");
    }
  })
  .on("upgrade", (...args) => rooms.emit("upgrade", ...args))
  .listen(Number(process.env.PORT || 8791));
