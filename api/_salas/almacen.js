// Almacenes de «Leer juntos»: Redis y Vercel Blob en producción; en memoria
// para las pruebas y el desarrollo local.
import { EventEmitter } from "node:events";

const MAX_ITEMS = 5000;
const MAX_ITEMS_SIZE = 20 * 1024 * 1024;

// ---- Memoria ----
export function memoryStore() {
  const rooms = new Map();
  const hits = new Map();
  const bus = new EventEmitter().setMaxListeners(0);
  let total = 0;
  return {
    async create(id, fields, caduca, maxTotal) {
      if (rooms.has(id)) return "exists";
      if (total + fields.bytes > maxTotal) return "full";
      total += fields.bytes;
      rooms.set(id, { fields: { ...fields, caduca }, parts: new Map(), items: new Map(), seq: 0, size: 0 });
      return "ok";
    },
    get: async (id) => (rooms.has(id) ? { ...rooms.get(id).fields } : null),
    async set(id, fields, caduca) {
      const room = rooms.get(id);
      if (room) Object.assign(room.fields, fields, { caduca });
    },
    async remove(id, bytes) {
      if (rooms.delete(id)) total -= bytes;
    },
    expired: async (now) => [...rooms].filter(([, room]) => room.fields.caduca < now).map(([id]) => id),
    async addPart(id, n, size) {
      const { parts } = rooms.get(id);
      parts.set(n, size);
      return [...parts.values()].reduce((sum, value) => sum + value, 0);
    },
    parts: async (id) => rooms.get(id)?.parts.size || 0,
    async add(name, amount) {
      hits.set(name, (hits.get(name) || 0) + amount);
      return hits.get(name);
    },
    async apply(id, ops) {
      const room = rooms.get(id);
      const ok = [];
      const conflicts = [];
      if (!room) return { ok, conflicts, full: false, gone: true };
      let full = false;
      for (const [item, base, cipher] of ops) {
        const current = room.items.get(item);
        const growth = (cipher?.length || 0) - (current?.cipher?.length || 0);
        if ((current?.seq || 0) !== base) conflicts.push([item, current?.seq || 0, current?.cipher ?? null]);
        else if ((!current && room.items.size >= MAX_ITEMS) || (growth > 0 && room.size + growth > MAX_ITEMS_SIZE)) full = true;
        else {
          room.seq++;
          room.size += growth;
          room.items.set(item, { seq: room.seq, cipher });
          ok.push([item, room.seq, cipher]);
        }
      }
      return { ok, conflicts, full, gone: false };
    },
    async since(id, seq) {
      const room = rooms.get(id);
      if (!room) return { items: [], seq: 0 };
      const items = [...room.items].filter(([, item]) => item.seq > seq).sort((a, b) => a[1].seq - b[1].seq).map(([item, { seq, cipher }]) => [item, seq, cipher]);
      return { items, seq: room.seq };
    },
    async publish(id, text) {
      setImmediate(() => bus.emit(id, text));
    },
    async subscribe(id, listener) {
      bus.on(id, listener);
      return () => bus.off(id, listener);
    },
  };
}
export function memoryFiles() {
  const files = new Map();
  return {
    put: async (path, body) => void files.set(path, body),
    get: async (path) => files.get(path) || null,
    remove: async (paths) => paths.forEach((path) => files.delete(path)),
    size: () => files.size,
  };
}

// ---- Redis ----
// Todo lo que lee y escribe a la vez va en un script: es atómico aunque haya
// varias instancias del servidor.
const CREATE = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 'exists' end
if tonumber(redis.call('GET', KEYS[2]) or '0') + tonumber(ARGV[2]) > tonumber(ARGV[3]) then return 'full' end
redis.call('INCRBY', KEYS[2], ARGV[2])
redis.call('ZADD', KEYS[3], ARGV[4], ARGV[1])
redis.call('HSET', KEYS[1], 'caduca', ARGV[4], unpack(ARGV, 5))
return 'ok'`;
const SET = `
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
redis.call('ZADD', KEYS[2], ARGV[2], ARGV[1])
redis.call('HSET', KEYS[1], 'caduca', ARGV[2], unpack(ARGV, 3))
return 1`;
const REMOVE = `
redis.call('ZREM', KEYS[3], ARGV[1])
if redis.call('DEL', KEYS[1]) == 1 then redis.call('DECRBY', KEYS[2], ARGV[2]) end
redis.call('DEL', KEYS[4], KEYS[5], KEYS[6], KEYS[7])
return 1`;
const ADD_PART = `
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
local total = 0
for _, size in ipairs(redis.call('HVALS', KEYS[1])) do total = total + tonumber(size) end
return total`;
// Los elementos se guardan como «versión:cifrado» (vacío si se borró).
const APPLY = `
if redis.call('EXISTS', KEYS[1]) == 0 then return {'gone'} end
local out = {''}
for i = 1, #ARGV, 3 do
  local id, base, cipher = ARGV[i], tonumber(ARGV[i + 1]), ARGV[i + 2]
  local current = redis.call('HGET', KEYS[2], id)
  local seq, old = 0, 0
  if current then
    local cut = string.find(current, ':', 1, true)
    seq = tonumber(string.sub(current, 1, cut - 1))
    old = #current - cut
  end
  local growth = #cipher - old
  if seq ~= base then
    out[#out + 1] = 'choque'; out[#out + 1] = id; out[#out + 1] = current or '0:'
  elseif (not current and redis.call('HLEN', KEYS[2]) >= ${MAX_ITEMS}) or (growth > 0 and tonumber(redis.call('HGET', KEYS[4], 'size') or '0') + growth > ${MAX_ITEMS_SIZE}) then
    out[1] = 'full'
  else
    local n = redis.call('HINCRBY', KEYS[4], 'seq', 1)
    redis.call('HINCRBY', KEYS[4], 'size', growth)
    redis.call('HSET', KEYS[2], id, n .. ':' .. cipher)
    redis.call('ZADD', KEYS[3], n, id)
    out[#out + 1] = 'ok'; out[#out + 1] = id; out[#out + 1] = tostring(n)
  end
end
return out`;
const SINCE = `
local ids = redis.call('ZRANGEBYSCORE', KEYS[2], '(' .. ARGV[1], '+inf')
local out = {redis.call('HGET', KEYS[3], 'seq') or '0'}
for _, id in ipairs(ids) do out[#out + 1] = id; out[#out + 1] = redis.call('HGET', KEYS[1], id) end
return out`;
const ADD = `
local n = redis.call('INCRBY', KEYS[1], ARGV[1])
if n == tonumber(ARGV[1]) then redis.call('EXPIRE', KEYS[1], ARGV[2]) end
return n`;

export function redisStore(connect) {
  const room = (id) => `pr:{${id}}`;
  const items = (id) => `pr:{${id}}:marcas`;
  const order = (id) => `pr:{${id}}:orden`;
  const count = (id) => `pr:{${id}}:cuenta`;
  const parts = (id) => `pr:{${id}}:partes`;
  const channel = (id) => `pr:{${id}}:canal`;
  const TOTAL = "pr:bytes";
  const ROOMS = "pr:salas";
  let commands = null;
  let listenerClient = null;
  const listeners = new Map();
  const db = () => (commands ||= connect());
  const run = (script, keys, ...args) => db().eval(script, keys.length, ...keys, ...args);
  const flat = (fields) => Object.entries(fields).flat().map(String);
  const split = (id, value) => {
    const cut = value.indexOf(":");
    return [id, Number(value.slice(0, cut)), value.slice(cut + 1) || null];
  };
  function subscriber() {
    if (!listenerClient) {
      listenerClient = connect();
      listenerClient.on("message", (name, text) => {
        for (const listener of listeners.get(name) || []) listener(text);
      });
    }
    return listenerClient;
  }
  return {
    create: (id, fields, caduca, maxTotal) => run(CREATE, [room(id), TOTAL, ROOMS], id, fields.bytes, maxTotal, caduca, ...flat(fields)),
    async get(id) {
      const fields = await db().hgetall(room(id));
      return fields?.ver ? fields : null;
    },
    set: (id, fields, caduca) => run(SET, [room(id), ROOMS], id, caduca, ...flat({ caduca, ...fields })),
    remove: (id, bytes) => run(REMOVE, [room(id), TOTAL, ROOMS, items(id), order(id), count(id), parts(id)], id, bytes),
    expired: (now) => db().zrangebyscore(ROOMS, "-inf", `(${now}`, "LIMIT", 0, 20),
    addPart: async (id, n, size) => Number(await run(ADD_PART, [parts(id)], n, size)),
    parts: (id) => db().hlen(parts(id)),
    // Contador que se borra solo a los `seconds` segundos.
    add: async (name, amount, seconds) => Number(await run(ADD, [`pr:${name}`], amount, seconds)),
    async apply(id, ops) {
      const reply = await run(APPLY, [room(id), items(id), order(id), count(id)], ...ops.flatMap(([item, base, cipher]) => [item, base, cipher ?? ""]));
      const ok = [];
      const conflicts = [];
      const sent = new Map(ops.map(([item, , cipher]) => [item, cipher]));
      for (let i = 1; i < reply.length; i += 3) {
        if (reply[i] === "ok") ok.push([reply[i + 1], Number(reply[i + 2]), sent.get(reply[i + 1])]);
        else conflicts.push(split(reply[i + 1], reply[i + 2]));
      }
      return { ok, conflicts, full: reply[0] === "full", gone: reply[0] === "gone" };
    },
    async since(id, seq) {
      const reply = await run(SINCE, [items(id), order(id), count(id)], seq);
      const out = [];
      for (let i = 1; i < reply.length; i += 2) out.push(split(reply[i], reply[i + 1]));
      return { items: out, seq: Number(reply[0]) };
    },
    publish: (id, text) => db().publish(channel(id), text),
    async subscribe(id, listener) {
      const name = channel(id);
      const set = listeners.get(name) || new Set();
      listeners.set(name, set.add(listener));
      if (set.size === 1) await subscriber().subscribe(name);
      return async () => {
        set.delete(listener);
        if (set.size) return;
        listeners.delete(name);
        await subscriber().unsubscribe(name);
      };
    },
    close: () => [commands, listenerClient].forEach((client) => client?.disconnect()),
  };
}

// ---- Vercel Blob (privado) ----
export function blobFiles() {
  const sdk = import("@vercel/blob");
  return {
    async put(path, body) {
      await (await sdk).put(path, body, { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/octet-stream" });
    },
    async get(path) {
      const result = await (await sdk).get(path, { access: "private" });
      return result?.stream ? Buffer.from(await new Response(result.stream).arrayBuffer()) : null;
    },
    async remove(paths) {
      if (paths.length) await (await sdk).del(paths);
    },
  };
}

// ---- Elección según el entorno ----
export function defaultStore() {
  const url = process.env.REDIS_URL || process.env.KV_URL;
  if (!url) {
    // En Vercel, cada instancia tendría su propia memoria: mejor sin activar.
    if (process.env.VERCEL) return null;
    return memoryStore();
  }
  const ready = import("ioredis");
  let Redis;
  return lazy(ready.then((module) => ((Redis = module.Redis), redisStore(() => {
    const client = new Redis(url, { maxRetriesPerRequest: 3 });
    client.on("error", (error) => console.error("Redis:", error.message));
    return client;
  }))));
}
function lazy(promise) {
  return new Proxy({}, { get: (_, name) => async (...args) => (await promise)[name](...args) });
}
export function defaultFiles() {
  if (!process.env.VERCEL) return memoryFiles();
  return process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID ? blobFiles() : null;
}
