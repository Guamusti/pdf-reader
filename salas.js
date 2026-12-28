// ---- «Leer juntos»: varias personas en el mismo PDF ----
// La clave de cifrado sale del enlace (la parte tras «#», que el navegador no
// envía nunca al servidor): el servidor guarda y reparte, pero no puede leer.
//
// Cada marca es un elemento con versión. Se compara lo que hay en el documento
// con lo último acordado con los demás (`items`): la diferencia es lo que falta
// por enviar, así que lo hecho sin conexión sale solo al volver. Si dos
// personas cambian lo mismo, se combinan los campos y el texto.
import { toBase64, fromBase64, randomBytes, sha256Hex } from "./storage.js?v=2";

export const PART_SIZE = 3.5 * 1024 * 1024;
export const MAX_ROOM_FILE = 59 * 1024 * 1024;
const MAX_CIPHER = 390_000;
export const MAX_CHAT_TEXT = 2000;
const CHAT_KEPT = 500; // mensajes que se guardan en el dispositivo
const isChat = (id) => id.startsWith("chat:");
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const toUrl = (bytes) => toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromUrl = (text) => fromBase64(text.replace(/-/g, "+").replace(/_/g, "/"));

// ---- Enlaces y claves ----
// #sala=<sala>.<secreto de lectura>[.<secreto de edición>]
export function newRoomKeys() {
  return { id: toUrl(randomBytes(16)), v: toUrl(randomBytes(32)), e: toUrl(randomBytes(16)), o: toUrl(randomBytes(16)) };
}
export function roomLink(base, { id, v, e }, canEdit) {
  return `${base}#sala=${id}.${v}${canEdit && e ? `.${e}` : ""}`;
}
export function parseRoomLink(text) {
  const match = String(text || "").match(/#sala=([\w-]{22})\.([\w-]{43})(?:\.([\w-]{22}))?(?![\w.-])/);
  return match ? { id: match[1], v: match[2], e: match[3] || "" } : null;
}
export async function roomSecrets({ v, e, o }) {
  const token = (secret, purpose) => sha256Hex(`paper-reader:${purpose}:${secret}`);
  const material = await crypto.subtle.importKey("raw", fromUrl(v), "HKDF", false, ["deriveKey"]);
  const cipher = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode("paper-reader:cifrado") }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  return { cipher, ver: await token(v, "ver"), editar: e ? await token(e, "editar") : "", dueno: o ? await token(o, "dueno") : "" };
}
// `context` ata cada dato a su sitio: el servidor no puede cambiar una marca
// por otra ni una página del archivo por otra sin que se note.
export async function seal(key, data, context) {
  const iv = randomBytes(12);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(context) }, key, data));
  const out = new Uint8Array(12 + cipher.length);
  out.set(iv);
  out.set(cipher, 12);
  return out;
}
export async function unseal(key, bytes, context) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: encoder.encode(context) }, key, bytes.subarray(12)));
}
const sealJson = async (key, value, context) => toBase64(await seal(key, encoder.encode(JSON.stringify(value)), context));
const unsealJson = async (key, text, context) => JSON.parse(decoder.decode(await unseal(key, fromBase64(text), context)));

// ---- Validar lo que llega de otros ----
const TYPES = new Set(["highlight", "underline", "wavy", "strike", "note", "pen", "box", "arrow", "sticky", "text", "signature"]);
const COLORS = new Set(["yellow", "green", "blue", "pink", "orange", "purple", "red", "black", "navy"]);
const number = (value, min, max) => (typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : undefined);
const list = (value, max) => (Array.isArray(value) ? value.slice(0, max) : []);
export function validMark(id, raw, pages = Infinity) {
  if (!/^[\w.:-]{1,80}$/.test(id) || !raw || typeof raw !== "object" || !TYPES.has(raw.type)) return null;
  if (!Number.isInteger(raw.page) || raw.page < 1 || raw.page > pages) return null;
  const mark = { id, page: raw.page, type: raw.type, rects: [] };
  for (const rect of list(raw.rects, 500)) {
    const box = { x: number(rect?.x, 0, 1), y: number(rect?.y, 0, 1), w: number(rect?.w, 0, 1), h: number(rect?.h, 0, 1) };
    if (Object.values(box).every((value) => value !== undefined)) mark.rects.push(box);
  }
  const points = list(raw.points, 20_000).map((point) => ({ x: number(point?.x, 0, 1), y: number(point?.y, 0, 1) })).filter((point) => point.x !== undefined && point.y !== undefined);
  if (points.length) mark.points = points;
  if (raw.type === "signature")
    mark.strokes = list(raw.strokes, 500).map((stroke) => list(stroke, 5000).map((point) => [number(point?.[0], -1, 2), number(point?.[1], -1, 2)]).filter((point) => point.every((value) => value !== undefined))).filter((stroke) => stroke.length);
  if (raw.type === "sticky") {
    const pinned = typeof raw.x === "number" && typeof raw.y === "number";
    mark.x = pinned ? number(raw.x, 0, 1) ?? null : null;
    mark.y = pinned ? number(raw.y, 0, 1) ?? null : null;
  } else if (!mark.rects.length && points.length < 2) return null;
  if (COLORS.has(raw.color)) mark.color = raw.color;
  for (const [name, min, max] of [["opacity", 0.05, 1], ["width", 0.2, 40], ["size", 0.001, 0.5], ["pageHeight", 1, 20_000], ["createdAt", 0, 1e14], ["updatedAt", 0, 1e14]]) {
    const value = number(raw[name], min, max);
    if (value !== undefined) mark[name] = value;
  }
  if (typeof raw.text === "string") mark.text = raw.text.slice(0, 5000);
  if (typeof raw.note === "string") mark.note = raw.note.slice(0, 20_000);
  if (typeof raw.author === "string" && raw.author.trim()) mark.author = raw.author.trim().slice(0, 40);
  if (typeof raw.sourceId === "string") mark.sourceId = raw.sourceId.slice(0, 200);
  const strokes = list(raw.ink?.strokes, 2000).map((stroke) => ({
    t: stroke?.t === "highlight" ? "highlight" : "pen",
    c: /^#[0-9a-f]{6}$/i.test(stroke?.c) ? stroke.c : "#1c1c1e",
    w: number(stroke?.w, 0.5, 40) ?? 2.6,
    p: list(stroke?.p, 5000).map((point) => [number(point?.[0], -10, 10) ?? 0, number(point?.[1], -10, 10) ?? 0, number(point?.[2], 0, 1) ?? 0]),
  })).filter((stroke) => stroke.p.length);
  if (strokes.length) mark.ink = { h: number(raw.ink.h, 0.2, 6) ?? 0.5, strokes };
  return mark;
}

export function validChat(id, raw, pages = Infinity) {
  if (!/^chat:[\w-]{1,40}$/.test(id) || !raw || typeof raw !== "object" || typeof raw.x !== "string" || !raw.x.trim()) return null;
  return {
    id,
    n: (typeof raw.n === "string" && raw.n.trim().slice(0, 40)) || "Alguien",
    x: raw.x.trim().slice(0, MAX_CHAT_TEXT),
    p: Number.isInteger(raw.p) && raw.p >= 1 && raw.p <= pages ? raw.p : 0,
    at: number(raw.at, 0, 1e14) ?? 0,
    by: typeof raw.by === "string" ? raw.by.slice(0, 24) : "",
  };
}

// ---- Combinar cambios ----
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().filter((name) => value[name] !== undefined).map((name) => [name, stable(value[name])]));
  return value;
}
export const same = (a, b) => JSON.stringify(stable(a) ?? null) === JSON.stringify(stable(b) ?? null);
// Tramo cambiado de `base` a `next`: [inicio, fin en base, texto nuevo].
function change(base, next) {
  let start = 0;
  while (start < base.length && start < next.length && base[start] === next[start]) start++;
  let end = 0;
  while (end < base.length - start && end < next.length - start && base[base.length - 1 - end] === next[next.length - 1 - end]) end++;
  return [start, base.length - end, next.slice(start, next.length - end)];
}
// Une dos ediciones del mismo texto sin perder ninguna.
export function mergeText(base, mine, theirs) {
  if (mine === theirs || mine === base) return theirs;
  if (theirs === base) return mine;
  const [ms, me, mt] = change(base, mine);
  const [ts, te, tt] = change(base, theirs);
  if (me < ts || (me === ts && ms !== ts)) return base.slice(0, ms) + mt + base.slice(me, ts) + tt + base.slice(te);
  if (te < ms || (te === ms && ms !== ts)) return base.slice(0, ts) + tt + base.slice(te, ms) + mt + base.slice(me);
  // Los dos tocaron el mismo trozo.
  if (theirs.includes(mine)) return theirs;
  if (mine.includes(theirs)) return mine;
  const start = Math.min(ms, ts), end = Math.max(me, te);
  const theirPart = base.slice(start, ts) + tt + base.slice(te, end);
  const myPart = base.slice(start, ms) + mt + base.slice(me, end);
  return base.slice(0, start) + theirPart + (/\s$/.test(theirPart) || /^\s/.test(myPart) || !theirPart || !myPart ? "" : " ") + myPart + base.slice(end);
}
export function mergeMark(base, mine, theirs) {
  const newer = (Number(mine.updatedAt) || 0) > (Number(theirs.updatedAt) || 0) ? mine : theirs;
  const out = {};
  for (const name of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
    let value;
    if (same(mine[name], theirs[name])) value = theirs[name];
    else if (base && same(mine[name], base[name])) value = theirs[name];
    else if (base && same(theirs[name], base[name])) value = mine[name];
    else if (name === "note" || name === "text") value = mergeText(String(base?.[name] || ""), String(mine[name] || ""), String(theirs[name] || ""));
    else value = newer[name];
    if (value !== undefined) out[name] = value;
  }
  return out;
}
export function noteIsEmpty(mark) {
  return mark.type === "sticky" && !String(mark.note || "").trim() && !mark.ink?.strokes?.length;
}

// ---- Peticiones ----
export class RoomError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.status = status;
  }
}
async function call(api, method, params, token, body) {
  let response;
  try {
    response = await fetch(`${api}?${new URLSearchParams(params)}`, { method, body, cache: "no-store", headers: token ? { Authorization: `Bearer ${token}` } : {} });
  } catch {
    throw new RoomError("No hay conexión con el servidor de «Leer juntos»");
  }
  if (!response.ok) throw new RoomError((await response.json().catch(() => null))?.error || "El servidor no ha podido responder", response.status);
  return response;
}
// Crea la sala y sube el PDF cifrado por partes.
export async function createRoom(api, keys, { bytes, meta }, onProgress) {
  const secrets = await roomSecrets(keys);
  const count = Math.ceil(bytes.length / PART_SIZE);
  const hashes = Object.fromEntries(await Promise.all(["ver", "editar", "dueno"].map(async (role) => [role, await sha256Hex(secrets[role])])));
  await call(api, "POST", { a: "crear" }, "", JSON.stringify({ id: keys.id, ...hashes, meta: await sealJson(secrets.cipher, meta, `${keys.id}|datos`), partes: count, bytes: bytes.length + count * 28 }));
  try {
    for (let n = 0; n < count; n++) {
      onProgress?.(n / count);
      const part = await seal(secrets.cipher, bytes.subarray(n * PART_SIZE, (n + 1) * PART_SIZE), `${keys.id}|parte|${n}|${count}`);
      await call(api, "POST", { a: "parte", sala: keys.id, n }, secrets.dueno, part);
    }
    await call(api, "POST", { a: "lista", sala: keys.id }, secrets.dueno);
  } catch (error) {
    call(api, "POST", { a: "cerrar", sala: keys.id }, secrets.dueno).catch(() => {});
    throw error;
  }
}
export async function roomInfo(api, keys) {
  const secrets = await roomSecrets(keys);
  const info = await (await call(api, "GET", { a: "info", sala: keys.id }, secrets.editar || secrets.ver)).json();
  return { ...info, meta: await unsealJson(secrets.cipher, info.meta, `${keys.id}|datos`) };
}
export async function downloadRoomFile(api, keys, count, onProgress) {
  const secrets = await roomSecrets(keys);
  const parts = [];
  for (let n = 0; n < count; n++) {
    onProgress?.(n / count);
    const response = await call(api, "GET", { a: "parte", sala: keys.id, n }, secrets.ver);
    parts.push(await unseal(secrets.cipher, new Uint8Array(await response.arrayBuffer()), `${keys.id}|parte|${n}|${count}`));
  }
  return new Blob(parts, { type: "application/pdf" });
}
export async function closeRoom(api, keys) {
  await call(api, "POST", { a: "cerrar", sala: keys.id }, (await roomSecrets(keys)).dueno);
}

// ---- Conexión ----
// `state` se guarda en el dispositivo: { id, v, e, o, since, items, private }.
//   items[id] = { s: versión, m: marca acordada (null si se borró) }
//   private   = marcas que se quedan solo aquí
//   chat      = mensajes recibidos, en orden: { id, s: versión, n, x, p, at, by }
//   outbox    = mensajes propios que aún no han llegado al servidor
//   me        = quién soy en esta sala (para distinguir mis mensajes)
// `host` es la app: { getMarks, setMarks(marks, changes), save, name, page, pages,
//   onStatus, onPeople, onNotice, onChat(nuevos, enVivo) }.
export class RoomConnection {
  constructor(api, state, host) {
    this.api = api;
    this.state = state;
    this.host = host;
    state.me ||= toUrl(randomBytes(9));
    state.outbox ||= [];
    // Sesión de antes de que hubiera chat: se pide todo otra vez, por si una
    // versión anterior ya pasó de largo algún mensaje.
    if (!state.chat) {
      state.chat = [];
      state.since = 0;
    }
    this.status = "connecting";
    this.people = new Map();
    this.canEdit = Boolean(state.e);
    this.chain = Promise.resolve();
    this.queue = [];
    this.inFlight = null;
    this.synced = false;
    this.delay = 1000;
    this.self = toUrl(randomBytes(6));
    this.paused = false;
    this.ended = false;
  }
  setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    this.host.onStatus?.(status);
  }
  async start() {
    this.secrets ||= await roomSecrets(this.state);
    this.connect();
    this.heartbeat = setInterval(() => {
      const stale = Date.now() - 100_000;
      for (const [id, person] of this.people) if (person.at < stale) this.removePerson(id);
      if (!this.socket) return;
      // Conexión muerta que aún no lo sabe (cambio de red, móvil dormido).
      if (Date.now() - this.heard > 95_000) {
        this.disconnect();
        return this.connect();
      }
      this.sendPresence();
      if (this.synced) this.send({ t: "desde", desde: this.state.since || 0 });
    }, 40_000);
    this.pageTimer = setInterval(() => this.host.page() !== this.sentPage && this.sendPresence(), 1200);
  }
  stop() {
    this.ended = true;
    clearInterval(this.heartbeat);
    clearInterval(this.pageTimer);
    this.disconnect();
  }
  disconnect() {
    clearTimeout(this.retry);
    clearTimeout(this.pushTimer);
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.dropped();
  }
  dropped() {
    this.synced = false;
    this.inFlight = null;
    this.queue = [];
    this.people.clear();
    this.host.onPeople?.();
  }
  // En segundo plano o sin tocar nada un rato, se suelta la conexión.
  pause() {
    if (this.paused || this.ended) return;
    this.paused = true;
    this.disconnect();
    this.setStatus("paused");
  }
  wake() {
    if (this.ended || (!this.paused && this.socket)) return;
    this.paused = false;
    this.delay = 1000;
    this.connect();
  }
  connect() {
    clearTimeout(this.retry);
    if (this.ended || this.paused || this.socket) return;
    this.setStatus("connecting");
    const url = new URL(this.api, globalThis.location?.href);
    url.protocol = url.protocol.replace("http", "ws");
    url.searchParams.set("sala", this.state.id);
    const socket = new WebSocket(url);
    this.socket = socket;
    socket.onopen = () => this.send({ t: "hola", permiso: this.secrets.editar || this.secrets.ver, desde: this.state.since || 0 });
    this.heard = Date.now();
    socket.onmessage = (event) => {
      this.heard = Date.now();
      this.chain = this.chain.then(() => (this.socket === socket ? this.receive(JSON.parse(event.data), socket) : null)).catch((error) => console.error("Leer juntos:", error));
    };
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.dropped();
      if (event.code === 4404 || event.code === 4403) {
        this.stop();
        return this.setStatus("closed");
      }
      // Tope gratuito del mes: no insistir; se vuelve a probar al volver a la app.
      if (event.code === 4429 && event.reason === "mes") return this.setStatus("quota");
      this.setStatus(event.code === 4429 && event.reason === "llena" ? "full" : "offline");
      this.retry = setTimeout(() => this.connect(), this.delay * (0.7 + Math.random() * 0.6));
      this.delay = Math.min(30_000, this.delay * 2);
    };
  }
  send(message) {
    if (this.socket?.readyState === 1) this.socket.send(JSON.stringify(message));
  }
  async sendPresence(ask = false) {
    if (!this.synced) return;
    this.sentPage = this.host.page();
    const c = await sealJson(this.secrets.cipher, { id: this.self, n: this.host.name(), p: this.sentPage, q: ask }, `${this.state.id}|presencia`);
    this.send({ t: "p", c });
  }
  removePerson(id) {
    const person = this.people.get(id);
    if (!this.people.delete(id)) return;
    this.host.onPeople?.({ left: person });
  }
  async receive(message, socket) {
    if (message.t === "hola") {
      this.canEdit = message.permiso !== "ver";
      return;
    }
    if (message.t === "p") {
      const data = await unsealJson(this.secrets.cipher, message.c, `${this.state.id}|presencia`).catch(() => null);
      if (!data || data.id === this.self || this.socket !== socket) return;
      const known = this.people.get(message.de);
      const person = { id: message.de, name: String(data.n || "Alguien").slice(0, 40), page: Math.max(1, Math.trunc(Number(data.p)) || 1), at: Date.now() };
      this.people.set(message.de, person);
      if (data.q) this.sendPresence();
      this.host.onPeople?.(known ? {} : { joined: person, asked: Boolean(data.q) });
      return;
    }
    if (message.t === "sale") return this.removePerson(message.de);
    if (message.t === "error") {
      this.inFlight = null;
      return this.host.onNotice?.(message.error);
    }
    // Con un envío a medias, lo de los demás espera a la respuesta: así se
    // sabe siempre sobre qué versión se está trabajando.
    if (message.t === "marcas" && this.inFlight) return void this.queue.push(message);
    if (message.t === "marcas") return this.receiveItems(message);
    if (message.t === "ok") {
      const sent = this.inFlight || new Map();
      const seqs = [];
      for (const [id, seq] of message.ok) {
        seqs.push(seq);
        if (isChat(id)) sent.has(id) && this.addChat({ ...sent.get(id), id, s: seq });
        else if (sent.has(id) && seq > (this.state.items[id]?.s || 0)) this.state.items[id] = { s: seq, m: sent.get(id) };
      }
      if (message.choques.length) await this.apply(message.choques);
      if (this.socket !== socket) return;
      this.inFlight = null;
      this.advance(seqs);
      this.host.save();
      const answered = new Set([...message.ok, ...message.choques].map(([id]) => id));
      if (message.llena)
        for (const id of sent.keys()) {
          if (answered.has(id)) continue;
          const mine = this.state.outbox.find((item) => item.id === id);
          if (mine) mine.failed = true;
          else this.setPrivate(id, true);
        }
      if (message.llena) this.host.onNotice?.("La sesión está llena: lo último se queda solo en este dispositivo");
      if ([...sent.keys()].some(isChat)) this.host.onChat?.([], true);
      const waiting = this.queue.splice(0);
      for (const item of waiting) await this.receiveItems(item);
      if (!message.llena) this.push();
    }
  }
  // Las versiones van seguidas: si falta alguna, se pide.
  advance(seqs) {
    if (!seqs.length) return;
    if (Math.min(...seqs) > (this.state.since || 0) + 1) return this.send({ t: "desde", desde: this.state.since || 0 });
    this.state.since = Math.max(this.state.since || 0, ...seqs);
  }
  async receiveItems(message) {
    await this.apply(message.items);
    if (message.hasta !== undefined) {
      this.state.since = Math.max(this.state.since || 0, message.hasta);
      this.delay = 1000;
      if (!this.synced) {
        this.synced = true;
        this.setStatus("online");
        this.sendPresence(true);
      }
    } else if (!message.mas) this.advance(message.items.map((item) => item[1]));
    this.host.save();
    this.push();
  }
  async apply(items) {
    const incoming = [];
    const messages = [];
    for (const [id, seq, cipher] of items) {
      if (isChat(id)) {
        const data = cipher && (await unsealJson(this.secrets.cipher, cipher, `${this.state.id}|marca|${id}`).catch(() => null));
        const message = validChat(id, data, this.host.pages());
        if (message && !this.ended && this.addChat({ ...message, s: seq }) && message.by !== this.state.me) messages.push(message);
        continue;
      }
      if (seq <= (this.state.items[id]?.s || 0)) continue;
      let theirs = null;
      if (cipher) {
        try {
          theirs = validMark(id, await unsealJson(this.secrets.cipher, cipher, `${this.state.id}|marca|${id}`), this.host.pages());
        } catch (error) {
          console.warn("Marca que no se puede leer", id, error);
        }
      }
      incoming.push([id, seq, theirs]);
    }
    if (this.ended) return;
    if (items.some(([id]) => isChat(id))) this.host.onChat?.(messages, this.synced);
    if (!incoming.length) return;
    const marks = new Map(this.host.getMarks().map((mark) => [mark.id, mark]));
    const changes = [];
    for (const [id, seq, theirs] of incoming) {
      const base = this.state.items[id]?.m || null;
      const mine = marks.get(id) || null;
      this.state.items[id] = { s: seq, m: theirs };
      let result = theirs;
      if (mine && this.canEdit && !(base && same(base, mine))) {
        if (theirs) result = mergeMark(base, mine, theirs);
        // Borrada por otro mientras aquí se cambiaba: gana lo escrito. Si no
        // había acuerdo previo (se vuelve a entrar), se queda como privada.
        else {
          result = mine;
          if (!base) this.setPrivate(id, true);
        }
      }
      if (theirs) this.setPrivate(id, false);
      if (same(result, mine)) continue;
      if (result) marks.set(id, result);
      else marks.delete(id);
      changes.push({ id, before: mine, after: result });
    }
    if (changes.length) this.host.setMarks([...marks.values()], changes);
  }
  // ---- Chat ----
  // Los mensajes viajan como un elemento más, cifrados igual, pero no cambian.
  addChat(message) {
    const { chat, outbox } = this.state;
    const waiting = outbox.findIndex((item) => item.id === message.id);
    if (waiting >= 0) outbox.splice(waiting, 1);
    if (chat.some((item) => item.id === message.id)) return false;
    chat.push(message);
    chat.sort((a, b) => a.s - b.s);
    if (chat.length > CHAT_KEPT) chat.splice(0, chat.length - CHAT_KEPT);
    return true;
  }
  sendChat(text) {
    const id = `chat:${Date.now().toString(36)}-${toUrl(randomBytes(6))}`;
    const message = validChat(id, { n: this.host.name(), x: text, p: this.host.page(), at: Date.now(), by: this.state.me });
    if (!message) return false;
    this.state.outbox.push(message);
    this.host.save();
    this.host.onChat?.([], true);
    this.push();
    return true;
  }
  setPrivate(id, on) {
    const list = this.state.private;
    const index = list.indexOf(id);
    if (on && index < 0) list.push(id);
    else if (!on && index >= 0) list.splice(index, 1);
  }
  // La app avisa de que algo ha cambiado; se agrupa y se envía.
  changed() {
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => this.push(), 350);
  }
  // Lo que hay aquí y los demás aún no tienen.
  pending() {
    const ops = [];
    const restore = [];
    const kept = new Set(this.state.private);
    const seen = new Set();
    for (const mark of this.host.getMarks()) {
      seen.add(mark.id);
      if (kept.has(mark.id)) continue;
      const known = this.state.items[mark.id];
      if (known?.m && same(known.m, mark)) continue;
      if (!known?.m && noteIsEmpty(mark)) continue;
      if (this.canEdit) ops.push([mark.id, known?.s || 0, mark]);
      else if (known?.m) restore.push({ id: mark.id, before: mark, after: known.m });
      else this.setPrivate(mark.id, true);
    }
    for (const [id, known] of Object.entries(this.state.items)) {
      if (!known.m || seen.has(id)) continue;
      if (this.canEdit) ops.push([id, known.s, null]);
      else restore.push({ id, before: null, after: known.m });
    }
    return { ops, restore };
  }
  async push() {
    clearTimeout(this.pushTimer);
    if (!this.synced || this.inFlight || this.ended) return;
    const { ops, restore } = this.pending();
    if (restore.length) {
      const marks = new Map(this.host.getMarks().map((mark) => [mark.id, mark]));
      for (const { id, after } of restore) marks.set(id, after);
      this.host.setMarks([...marks.values()], restore);
      this.host.onNotice?.("En esta sesión solo puedes ver las marcas de los demás; las tuyas se quedan en tu dispositivo");
    }
    for (const message of this.state.outbox) if (!message.failed) ops.push([message.id, 0, message]);
    if (!ops.length) return this.host.save();
    const socket = this.socket;
    const sent = new Map();
    this.inFlight = sent;
    const payload = [];
    let size = 0;
    for (const [id, base, mark] of ops) {
      if (payload.length >= 100 || size > 400_000) break;
      const cipher = mark ? await sealJson(this.secrets.cipher, mark, `${this.state.id}|marca|${id}`) : null;
      if (cipher?.length > MAX_CIPHER || !/^[\w.:-]{1,80}$/.test(id)) {
        this.setPrivate(id, true);
        this.host.onNotice?.("Una marca es demasiado grande para compartirla: se queda solo en este dispositivo");
        continue;
      }
      // Copia de lo enviado: la app puede seguir cambiando la marca.
      sent.set(id, mark && structuredClone(mark));
      payload.push([id, base, cipher]);
      size += cipher?.length || 0;
    }
    if (this.socket !== socket) return;
    if (!payload.length) return void (this.inFlight = null);
    this.send({ t: "cambios", ops: payload });
  }
  hasPending() {
    return this.state.outbox.length > 0 || (this.canEdit && this.pending().ops.length > 0);
  }
}
