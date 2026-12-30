// ---- «Leer juntos»: servidor ----
// Guarda y reparte datos que no puede leer: el PDF, su nombre, las marcas y los
// nombres de la gente llegan cifrados con una clave que solo está en el enlace.
// Lo único que ve es el número de sala, tamaños, momentos y la huella de los
// permisos (ver, editar, dueño).
//
// Cada marca es un elemento con número de versión. Un cambio dice sobre qué
// versión se hizo: si entretanto ha cambiado, se rechaza y se devuelve la
// actual, y el cliente combina las dos. Así nadie pisa a nadie.
import http from "node:http";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { WebSocketServer } from "ws";

const MB = 1024 * 1024;
const HOUR = 3600_000;
export const LIMITS = {
  part: 3.5 * MB + 28,
  room: 60 * MB,
  total: 700 * MB,
  roomsPerDay: 20,
  opsPerMessage: 100,
  message: 1 * MB,
  item: 400_000,
  chat: 16_000,
  presence: 2000,
  connections: 30,
  uploadHours: 1,
  days: 60,
};
// Topes al mes, por debajo de lo que incluye el plan gratuito (que se comparte
// con los demás proyectos de la cuenta): al llegar, «Leer juntos» se para solo
// hasta el mes siguiente, antes de que Vercel o Upstash corten nada.
export const MONTHLY = {
  minutos: 100 * 60, // con alguien conectado; cada hora gasta 2 de los 360 GB-h
  subidas: 1500, // partes de PDF; Blob incluye 2000 operaciones avanzadas
  bajadas: 2000, // partes de PDF, de 3,5 MB como mucho: 7 de los 10 GB de Blob
  ordenes: 300_000, // Redis incluye 500.000
};
const MONTH_OVER = "«Leer juntos» ha llegado al máximo gratuito de este mes";
const ORIGINS = new Set([
  "https://guamusti.github.io",
  "https://pdf-reader-beta-orcin.vercel.app",
  "http://tauri.localhost",
  "https://tauri.localhost",
  "tauri://localhost",
]);
const ROOM_ID = /^[\w-]{22}$/;
const HASH = /^[0-9a-f]{64}$/;
const ITEM_ID = /^[\w.:-]{1,80}$/;
// Los mensajes del chat son elementos «chat:…»: se añaden y ya no cambian, y
// también puede escribirlos quien entró con el enlace de solo ver.
const isChat = (id) => typeof id === "string" && id.startsWith("chat:");
const CIPHER = /^[A-Za-z0-9+/]+=*$/;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const sha256 = (text) => createHash("sha256").update(String(text)).digest("hex");
const sameHash = (a, b) => HASH.test(a) && HASH.test(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const expiry = (days = LIMITS.days) => Date.now() + days * 24 * HOUR;
const filePath = (room, n) => `salas/${room}/${n}`;

function roleOf(room, token) {
  const hash = sha256(token || "");
  if (sameHash(room.dueno, hash)) return "dueno";
  if (sameHash(room.editar, hash)) return "editar";
  if (sameHash(room.ver, hash)) return "ver";
  return null;
}
function allowedOrigin(request) {
  const { origin, host } = request.headers;
  if (!origin) return false;
  if (ORIGINS.has(origin)) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
async function readBody(request, limit) {
  if (Number(request.headers["content-length"]) > limit) throw new HttpError(413, "Demasiado grande");
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "Demasiado grande");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function createRoomServer({ store, files }) {
  const ready = Boolean(store && files);
  // ---- Gasto del mes ----
  const spend = (what, amount = 1) => store.add(`mes:${new Date().toISOString().slice(0, 7)}:${what}`, amount, 40 * 86_400);
  async function charge(what) {
    if ((await spend(what)) > MONTHLY[what]) throw new HttpError(429, MONTH_OVER);
  }
  let orders = 0;
  let clock = null;
  // Cuenta un minuto si hay alguien conectado; al pasarse, desconecta a todos.
  async function tick() {
    const count = orders;
    orders = 0;
    const [minutes, total] = await Promise.all([spend("minutos"), spend("ordenes", count + 8)]);
    if (minutes <= MONTHLY.minutos && total <= MONTHLY.ordenes) return true;
    for (const { members } of live.values()) for (const member of members) member.socket.close(4429, "mes");
    return false;
  }
  function startClock() {
    if (clock) return clock.first;
    const timer = setInterval(() => {
      if (!live.size) {
        clearInterval(timer);
        clock = null;
      } else tick().catch((error) => console.error("Leer juntos:", error));
    }, 60_000);
    timer.unref?.();
    clock = { first: tick() };
    // Si no se pudo contar, el siguiente en entrar lo intenta de nuevo.
    clock.first.catch(() => {
      clearInterval(timer);
      clock = null;
    });
    return clock.first;
  }

  // ---- HTTP ----
  async function dropRoom(id, room) {
    // Primero la sala (deja de ser accesible) y luego sus archivos.
    await store.remove(id, Number(room?.bytes) || 0);
    await files.remove(Array.from({ length: Number(room?.partes) || 0 }, (_, n) => filePath(id, n)));
  }
  async function cleanUp() {
    for (const id of await store.expired(Date.now())) await dropRoom(id, await store.get(id));
  }
  async function authorize(request, params, roles) {
    const id = params.get("sala") || "";
    const room = ROOM_ID.test(id) ? await store.get(id) : null;
    if (!room || Number(room.caduca) < Date.now()) throw new HttpError(404, "Esta sesión ya no existe");
    const role = roleOf(room, (request.headers.authorization || "").replace(/^Bearer /, ""));
    if (!role) throw new HttpError(403, "El enlace no es válido");
    if (!roles.includes(role)) throw new HttpError(403, "No tienes permiso para esto");
    return { id, room, role };
  }
  const actions = {
    // La app solo ofrece «Leer juntos» si el servidor está activado.
    "GET estado": () => ({ activo: ready }),
    async "POST crear"(request) {
      let data;
      try {
        data = JSON.parse(await readBody(request, 16_000));
      } catch (error) {
        throw error instanceof HttpError ? error : new HttpError(400, "Petición no válida");
      }
      const { id, ver, editar, dueno, meta, partes, bytes } = data || {};
      if (!ROOM_ID.test(id) || ![ver, editar, dueno].every((hash) => HASH.test(hash)) || typeof meta !== "string" || meta.length > 8000 || !CIPHER.test(meta)) throw new HttpError(400, "Petición no válida");
      if (!Number.isInteger(bytes) || bytes < 1 || !Number.isInteger(partes) || partes < 1 || partes > Math.ceil(LIMITS.room / LIMITS.part) + 1) throw new HttpError(400, "Petición no válida");
      if (bytes > LIMITS.room) throw new HttpError(413, "El PDF es demasiado grande para leerlo juntos (máximo 60 MB)");
      const ip = request.headers["x-real-ip"] || request.socket?.remoteAddress || "";
      if ((await store.add(`ip:${sha256(ip).slice(0, 24)}`, 1, 86_400)) > LIMITS.roomsPerDay) throw new HttpError(429, "Has creado demasiadas sesiones hoy. Prueba mañana.");
      await cleanUp();
      // Sin terminar de subir, la sala caduca en una hora.
      const result = await store.create(id, { ver, editar, dueno, meta, partes, bytes, lista: 0 }, Date.now() + LIMITS.uploadHours * HOUR, LIMITS.total);
      if (result === "full") throw new HttpError(507, "No queda espacio en el servidor. Cierra alguna sesión que ya no uses.");
      if (result !== "ok") throw new HttpError(409, "La sesión ya existe");
      return { ok: true };
    },
    async "POST parte"(request, params) {
      const { id, room } = await authorize(request, params, ["dueno"]);
      const n = Number(params.get("n"));
      if (Number(room.lista) || !Number.isInteger(n) || n < 0 || n >= Number(room.partes)) throw new HttpError(400, "Petición no válida");
      const body = await readBody(request, LIMITS.part);
      if (!body.length) throw new HttpError(400, "Parte vacía");
      if ((await store.addPart(id, n, body.length)) > Number(room.bytes)) throw new HttpError(413, "El archivo no coincide con lo anunciado");
      await charge("subidas");
      await files.put(filePath(id, n), body);
      return { ok: true };
    },
    async "POST lista"(request, params) {
      const { id, room } = await authorize(request, params, ["dueno"]);
      if ((await store.parts(id)) !== Number(room.partes)) throw new HttpError(409, "Faltan partes del PDF");
      await store.set(id, { lista: 1 }, expiry());
      return { ok: true };
    },
    async "GET info"(request, params) {
      const { room, role } = await authorize(request, params, ["ver", "editar", "dueno"]);
      if (!Number(room.lista)) throw new HttpError(404, "La sesión aún se está preparando");
      return { meta: room.meta, partes: Number(room.partes), bytes: Number(room.bytes), permiso: role };
    },
    async "GET parte"(request, params) {
      const { id, room } = await authorize(request, params, ["ver", "editar", "dueno"]);
      const n = Number(params.get("n"));
      if (!Number(room.lista) || !Number.isInteger(n) || n < 0 || n >= Number(room.partes)) throw new HttpError(404, "No encontrado");
      await charge("bajadas");
      const body = await files.get(filePath(id, n));
      if (!body) throw new HttpError(404, "No encontrado");
      return body;
    },
    async "POST cerrar"(request, params) {
      const { id, room } = await authorize(request, params, ["dueno"]);
      await store.publish(id, JSON.stringify({ t: "cerrada" }));
      await dropRoom(id, room);
      return { ok: true };
    },
    // Tarea diaria de Vercel: solo borra lo ya caducado.
    async "GET limpiar"() {
      await cleanUp();
      return { ok: true };
    },
  };
  async function onRequest(request, response) {
    const params = new URL(request.url, "http://sala").searchParams;
    const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    if (allowedOrigin(request)) Object.assign(headers, { "Access-Control-Allow-Origin": request.headers.origin, Vary: "Origin" });
    const send = (status, body) => {
      const binary = Buffer.isBuffer(body);
      response.writeHead(status, { ...headers, "Content-Type": binary ? "application/octet-stream" : "application/json; charset=utf-8" });
      response.end(binary ? body : JSON.stringify(body));
    };
    if (request.method === "OPTIONS") {
      response.writeHead(204, { ...headers, "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Max-Age": "86400" });
      return response.end();
    }
    try {
      const action = actions[`${request.method} ${params.get("a")}`];
      if (!action) throw new HttpError(404, "No encontrado");
      if (!ready && params.get("a") !== "estado") throw new HttpError(503, "«Leer juntos» aún no está activado en este servidor");
      if (request.method === "POST" && !allowedOrigin(request)) throw new HttpError(403, "Origen no permitido");
      send(200, await action(request, params));
    } catch (error) {
      if (!(error instanceof HttpError)) console.error("Leer juntos:", error);
      send(error.status || 500, { error: error instanceof HttpError ? error.message : "El servidor no ha podido responder" });
    }
  }

  // ---- En vivo ----
  // Conexiones de esta instancia por sala; entre instancias reparte el almacén.
  const live = new Map();
  async function join(id, connection) {
    let room = live.get(id);
    if (!room) {
      room = { members: new Set() };
      live.set(id, room);
      room.ready = store.subscribe(id, (text) => {
        const message = JSON.parse(text);
        for (const member of room.members) {
          if (message.de && message.de === member.id) continue;
          if (message.t === "cerrada") member.socket.close(4404, "cerrada");
          else member.socket.send(text);
        }
      });
    }
    if (room.members.size >= LIMITS.connections) return false;
    room.members.add(connection);
    await room.ready;
    return true;
  }
  async function leave(id, connection) {
    const room = live.get(id);
    if (!room?.members.delete(connection)) return;
    if (!room.members.size) {
      live.delete(id);
      room.ready.then((stop) => stop()).catch(() => {});
    }
    await store.publish(id, JSON.stringify({ t: "sale", de: connection.id }));
  }
  function onSocket(socket, request) {
    if (!ready) return socket.close(1013, "sin activar");
    const roomId = new URL(request.url, "http://sala").searchParams.get("sala") || "";
    const connection = { id: randomUUID(), socket, role: null };
    const send = (message) => socket.readyState === 1 && socket.send(JSON.stringify(message));
    const greetTimer = setTimeout(() => !connection.role && socket.close(4403, "sin permiso"), 8000);
    let budget = 60;
    let refill = Date.now();
    let chain = Promise.resolve();

    async function sendSince(seq) {
      const { items, seq: last } = await store.since(roomId, seq);
      // En tandas: la primera vez puede haber miles de marcas.
      let batch = [];
      let size = 0;
      for (const item of items) {
        batch.push(item);
        size += item[2]?.length || 0;
        if (size > 500_000 || batch.length >= 500) {
          send({ t: "marcas", items: batch, mas: true });
          batch = [];
          size = 0;
        }
      }
      send({ t: "marcas", items: batch, hasta: last });
    }
    async function handle(message) {
      // Órdenes de Redis, por lo alto: cada una dentro de un script cuenta.
      orders += message.t === "cambios" ? 5 + 9 * (Array.isArray(message.ops) ? Math.min(message.ops.length, LIMITS.opsPerMessage) : 0) : message.t === "hola" ? 12 : message.t === "p" ? 1 : 3;
      if (!connection.role) {
        const room = message.t === "hola" && ROOM_ID.test(roomId) ? await store.get(roomId) : null;
        if (message.t === "hola" && (!room || !Number(room.lista) || Number(room.caduca) < Date.now())) return socket.close(4404, "cerrada");
        const role = room && roleOf(room, message.permiso);
        if (!role) return socket.close(4403, "sin permiso");
        if (!(await startClock())) return socket.close(4429, "mes");
        // Suscribirse antes de leer: nada se pierde entre una cosa y la otra.
        if (!(await join(roomId, connection))) return socket.close(4429, "llena");
        connection.role = role;
        clearTimeout(greetTimer);
        if (socket.readyState !== 1) return leave(roomId, connection);
        await store.set(roomId, {}, expiry());
        send({ t: "hola", permiso: role });
        return sendSince(Math.max(0, Number(message.desde) || 0));
      }
      if (message.t === "desde") return sendSince(Math.max(0, Number(message.desde) || 0));
      if (message.t === "p") {
        if (typeof message.c !== "string" || message.c.length > LIMITS.presence || !CIPHER.test(message.c)) return;
        return store.publish(roomId, JSON.stringify({ t: "p", c: message.c, de: connection.id }));
      }
      if (message.t === "cambios") {
        const ops = message.ops;
        const reader = connection.role === "ver";
        const valid = Array.isArray(ops) && !(reader && ops.some((op) => !isChat(op?.[0]))) && ops.length <= LIMITS.opsPerMessage && ops.every((op) => Array.isArray(op) && ITEM_ID.test(op[0]) && Number.isInteger(op[1]) && op[1] >= 0 && (op[2] === null || (typeof op[2] === "string" && op[2].length <= LIMITS.item && CIPHER.test(op[2]))) && (!isChat(op[0]) || (op[1] === 0 && op[2]?.length <= LIMITS.chat)));
        if (!valid) return send({ t: "error", error: reader ? "Solo puedes ver" : "Cambio no válido" });
        const { ok, conflicts, full, gone } = await store.apply(roomId, ops);
        if (gone) return socket.close(4404, "cerrada");
        send({ t: "ok", ok: ok.map(([id, seq]) => [id, seq]), choques: conflicts, ...(full ? { llena: true } : {}) });
        if (ok.length) await store.publish(roomId, JSON.stringify({ t: "marcas", items: ok, de: connection.id }));
      }
    }
    socket.on("message", (data, binary) => {
      const now = Date.now();
      budget = Math.min(60, budget + ((now - refill) / 1000) * 10);
      refill = now;
      if (binary || --budget < 0) return socket.close(4429, "demasiados mensajes");
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return socket.close(4400, "mensaje no válido");
      }
      if (!message || typeof message !== "object") return socket.close(4400, "mensaje no válido");
      chain = chain.then(() => handle(message)).catch((error) => {
        console.error("Leer juntos:", error);
        socket.close(1011, "error");
      });
    });
    socket.on("close", () => {
      clearTimeout(greetTimer);
      chain.then(() => leave(roomId, connection)).catch((error) => console.error("Leer juntos:", error));
    });
    socket.on("error", () => {});
  }

  const server = http.createServer(onRequest);
  const sockets = new WebSocketServer({ server, maxPayload: LIMITS.message, verifyClient: ({ req }) => allowedOrigin(req) });
  sockets.on("connection", onSocket);
  return server;
}
