import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { createRoomServer, LIMITS, MONTHLY } from "../api/_salas/nucleo.js";
import { memoryStore, memoryFiles, redisStore } from "../api/_salas/almacen.js";
import { newRoomKeys, roomLink, parseRoomLink, roomSecrets, createRoom, roomInfo, downloadRoomFile, closeRoom, RoomConnection, mergeText, mergeMark, validMark, PART_SIZE } from "../salas.js";

// Con REDIS_URL se prueba también el almacén de verdad (en CI, un Redis local).
// En Vercel cada persona puede caer en una instancia distinta: aquí, por turnos.
let store, files, server, api, origin;
const instances = [];
const realFetch = globalThis.fetch;
// Cada pasada, una dirección distinta: el límite diario se guarda en Redis.
const ip = `prueba-${Math.random()}`;
before(async () => {
  files = memoryFiles();
  if (process.env.REDIS_URL) {
    const { Redis } = await import("ioredis");
    store = redisStore(() => new Redis(process.env.REDIS_URL));
  } else store = memoryStore();
  server = createRoomServer({ store, files });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  api = `${origin}/api/sala`;
  instances.push({ api, server, store });
  if (process.env.REDIS_URL) {
    const { Redis } = await import("ioredis");
    const other = redisStore(() => new Redis(process.env.REDIS_URL));
    const second = createRoomServer({ store: other, files });
    await new Promise((resolve) => second.listen(0, "127.0.0.1", resolve));
    instances.push({ api: `http://127.0.0.1:${second.address().port}/api/sala`, server: second, store: other });
  }
  globalThis.fetch = (url, options = {}) => realFetch(url, { ...options, headers: { Origin: origin, "x-real-ip": ip, ...options.headers } });
  globalThis.WebSocket = class extends WebSocket {
    constructor(url) {
      super(url, { origin: url.origin.replace("ws", "http") });
    }
  };
});
after(() => {
  globalThis.fetch = realFetch;
  for (const instance of instances) {
    instance.server.closeAllConnections();
    instance.server.close();
    instance.store.close?.();
  }
});

const note = (id, text, extra = {}) => ({ id, page: 1, type: "sticky", color: "yellow", x: 0.5, y: 0.5, note: text, text: "", rects: [], createdAt: 1, ...extra });
const until = async (check, what) => {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`No llegó a ocurrir: ${what}`);
};
async function newRoom(bytes = new Uint8Array([1, 2, 3])) {
  const keys = newRoomKeys();
  await createRoom(api, keys, { bytes, meta: { name: "apuntes.pdf" } });
  return keys;
}
function person(keys, name, marks = [], state = {}) {
  const place = instances[(person.turn = (person.turn || 0) + 1) % instances.length].api;
  const me = { marks, page: 1, notices: [] };
  me.state = { ...keys, since: 0, items: {}, private: [], ...state };
  me.open = () => {
    me.room = new RoomConnection(place, me.state, {
      getMarks: () => structuredClone(me.marks),
      setMarks: (next) => (me.marks = next),
      save() {},
      name: () => name,
      page: () => me.page,
      pages: () => 10,
      onNotice: (text) => me.notices.push(text),
      onStatus: (status) => (me.status = status),
    });
    return me.room.start();
  };
  me.set = (next) => {
    me.marks = next;
    me.room.changed();
  };
  me.note = (id) => me.marks.find((mark) => mark.id === id)?.note;
  me.online = () => until(() => me.status === "online" && !me.room.inFlight && !me.room.hasPending(), `${name} en línea`);
  return me;
}
const viewer = ({ id, v }) => ({ id, v, e: "" });

test("el enlace lleva las claves y el de solo ver no permite editar", async () => {
  const keys = newRoomKeys();
  const edit = parseRoomLink(roomLink("https://x.app/", keys, true));
  const view = parseRoomLink(`Mira: ${roomLink("https://x.app/", keys, false)}`);
  assert.deepEqual(edit, { id: keys.id, v: keys.v, e: keys.e });
  assert.deepEqual(view, { id: keys.id, v: keys.v, e: "" });
  assert.equal(parseRoomLink("https://x.app/#sala=abc.def"), null);
  assert.equal((await roomSecrets(view)).editar, "");
});

test("el PDF viaja cifrado por partes y llega igual", async () => {
  const bytes = new Uint8Array(PART_SIZE + 1000).map((_, i) => i % 251);
  const keys = await newRoom(bytes);
  const stored = await files.get(`salas/${keys.id}/1`);
  assert.equal(stored.length, 1000 + 28);
  assert.notDeepEqual([...stored.subarray(12, 40)], [...bytes.subarray(PART_SIZE, PART_SIZE + 28)]);
  const room = await store.get(keys.id);
  for (const secret of [keys.v, keys.e, keys.o, "apuntes"]) assert.ok(!JSON.stringify(room).includes(secret));
  const info = await roomInfo(api, viewer(keys));
  assert.deepEqual([info.meta.name, info.partes, info.permiso], ["apuntes.pdf", 2, "ver"]);
  const copy = new Uint8Array(await (await downloadRoomFile(api, viewer(keys), 2)).arrayBuffer());
  assert.ok(Buffer.from(copy).equals(Buffer.from(bytes)));
});

test("permisos: ni enlace falso, ni cerrar o subir sin ser quien la creó, ni otros orígenes", async () => {
  const keys = await newRoom();
  await assert.rejects(roomInfo(api, { ...viewer(keys), v: newRoomKeys().v }), /no es válido/);
  await assert.rejects(roomInfo(api, viewer(newRoomKeys())), /ya no existe/);
  await assert.rejects(closeRoom(api, { ...keys, o: keys.e }), /no es válido/);
  const { editar } = await roomSecrets(keys);
  const as = (action, token, headers = {}) => fetch(`${api}?a=${action}&sala=${keys.id}&n=0`, { method: "POST", body: "x", headers: { Authorization: `Bearer ${token}`, ...headers } });
  assert.equal((await as("cerrar", editar)).status, 403);
  assert.equal((await as("parte", editar)).status, 403);
  assert.equal((await as("cerrar", (await roomSecrets(keys)).dueno, { Origin: "https://otra.web" })).status, 403);
  const foreign = new WebSocket(`${api.replace("http", "ws")}?sala=${keys.id}`, { origin: "https://otra.web" });
  await assert.rejects(new Promise((resolve, reject) => foreign.on("open", resolve).on("error", reject)), /401/);
  assert.equal((await fetch(`${api}?a=crear`, { method: "POST", body: "{" })).status, 400);
});

test("marcas en vivo, borrado, presencia y despedida", async () => {
  const keys = await newRoom();
  const ana = person(keys, "Ana", [note("a", "hola")]);
  const luis = person(keys, "Luis");
  await ana.open();
  await luis.open();
  await until(() => luis.note("a") === "hola", "Luis recibe la nota de Ana");
  luis.set([...luis.marks, note("b", "qué tal")]);
  await until(() => ana.note("b") === "qué tal", "Ana recibe la de Luis");
  ana.page = 7;
  await until(() => [...luis.room.people.values()][0]?.page === 7, "Luis ve la página de Ana");
  assert.equal([...luis.room.people.values()][0].name, "Ana");
  ana.set(ana.marks.filter((mark) => mark.id !== "b"));
  await until(() => !luis.note("b"), "el borrado llega");
  ana.room.stop();
  await until(() => luis.room.people.size === 0, "Ana desaparece al salir");
  luis.room.stop();
});

test("lo hecho sin conexión por dos personas se combina sin perder nada", async () => {
  const keys = await newRoom();
  const ana = person(keys, "Ana", [note("n", "Tema uno. Tema dos.")]);
  const luis = person(keys, "Luis");
  await ana.open();
  await luis.open();
  await until(() => luis.note("n"), "la nota llega");
  await ana.online();
  ana.room.stop();
  luis.room.stop();
  ana.marks = [note("n", "Tema UNO. Tema dos."), note("solo-ana", "A")];
  luis.marks = [note("n", "Tema uno. Tema dos. Tema tres.", { color: "blue" }), note("solo-luis", "L")];
  await ana.open();
  await ana.online();
  await luis.open();
  await luis.online();
  await until(() => ana.note("solo-luis") && luis.note("solo-ana") && ana.note("n") === luis.note("n"), "se igualan");
  assert.equal(ana.note("n"), "Tema UNO. Tema dos. Tema tres.");
  assert.equal(ana.marks.find((mark) => mark.id === "n").color, "blue");
  ana.room.stop();
  luis.room.stop();
});

test("escribir a la vez en la misma nota converge y conserva lo de los dos", async () => {
  const keys = await newRoom();
  const ana = person(keys, "Ana", [note("n", "[]")]);
  const luis = person(keys, "Luis");
  await ana.open();
  await luis.open();
  await until(() => luis.note("n"), "la nota llega");
  for (let i = 0; i < 12; i++) {
    const type = (who, text) => who.set(who.marks.map((mark) => (mark.id === "n" ? { ...mark, note: text(mark.note), updatedAt: Date.now() } : mark)));
    type(ana, (text) => `a${i}${text}`);
    type(luis, (text) => `${text}l${i}`);
    if (i % 3 === 0) await new Promise((resolve) => setTimeout(resolve, 400));
  }
  await until(async () => ana.note("n") === luis.note("n") && !ana.room.hasPending() && !luis.room.hasPending(), "convergen");
  for (let i = 0; i < 12; i++) for (const piece of [`a${i}`, `l${i}`]) assert.equal(ana.note("n").split(new RegExp(`${piece}(?!\\d)`)).length, 2, `${piece} una vez en ${ana.note("n")}`);
  ana.room.stop();
  luis.room.stop();
});

test("solo ver: recibe todo, no cambia lo de otros y lo suyo se queda en su dispositivo", async () => {
  const keys = await newRoom();
  const ana = person(keys, "Ana", [note("a", "original")]);
  const eva = person(viewer(keys), "Eva");
  await ana.open();
  await eva.open();
  await until(() => eva.note("a"), "Eva ve la nota");
  eva.set([note("a", "cambiada"), note("mia", "privada")]);
  await until(() => eva.note("a") === "original", "se restaura");
  assert.equal(eva.note("mia"), "privada");
  assert.equal(eva.notices.length, 1);
  // Aunque se salte la app, el servidor tampoco se lo permite.
  eva.room.send({ t: "cambios", ops: [["a", 1, null]] });
  await until(() => eva.notices.includes("Solo puedes ver"), "el servidor lo rechaza");
  assert.equal(ana.note("a"), "original");
  assert.equal(ana.note("mia"), undefined);
  ana.room.stop();
  eva.room.stop();
});

test("las marcas privadas no salen y las notas vacías tampoco", async () => {
  const keys = await newRoom();
  const ana = person(keys, "Ana", [note("secreta", "no enviar"), note("vacia", ""), note("a", "sí")], { private: ["secreta"] });
  const luis = person(keys, "Luis");
  await ana.open();
  await luis.open();
  await until(() => luis.note("a"), "llega la compartida");
  await ana.online();
  assert.deepEqual(luis.marks.map((mark) => mark.id), ["a"]);
  ana.room.stop();
  luis.room.stop();
});

test("chat: llega en orden, también a quien entra tarde, y quien solo ve puede escribir pero no cambiar nada", async () => {
  const keys = await newRoom();
  const ana = person(keys, "Ana");
  const eva = person(viewer(keys), "Eva");
  await ana.open();
  await eva.open();
  await ana.online();
  await eva.online();
  const texts = (who) => who.state.chat.map((message) => `${message.n}: ${message.x}`);
  assert.equal(ana.room.sendChat("   "), false);
  ana.room.sendChat("hola <b>");
  await until(() => eva.state.chat.length === 1, "Eva lo lee");
  eva.room.sendChat("¿p. 4?");
  await until(() => ana.state.chat.length === 2, "Ana lee a Eva");
  assert.deepEqual(texts(ana), ["Ana: hola <b>", "Eva: ¿p. 4?"]);
  assert.notEqual(ana.state.chat[1].by, ana.state.me);
  await until(() => !eva.state.outbox.length && !ana.state.outbox.length, "nada pendiente");
  // El chat no se mezcla con las marcas.
  assert.deepEqual([ana.marks, eva.marks, eva.state.private], [[], [], []]);
  // Sin conexión se guarda y sale al volver, una sola vez.
  ana.room.stop();
  ana.room.sendChat("en el metro");
  assert.equal(ana.state.outbox.length, 1);
  await ana.open();
  await until(() => eva.state.chat.length === 3 && !ana.state.outbox.length, "sale al volver");
  // Un mensaje enviado no se puede cambiar ni borrar, ni siquiera editando.
  const { id, s } = ana.state.chat[0];
  for (const who of [eva, ana]) {
    who.room.send({ t: "cambios", ops: [[id, s, null]] });
    await until(() => who.notices.includes("Cambio no válido") || who.notices.includes("Solo puedes ver"), "se rechaza");
  }
  const luis = person(keys, "Luis");
  await luis.open();
  await luis.online();
  assert.deepEqual(texts(luis), ["Ana: hola <b>", "Eva: ¿p. 4?", "Ana: en el metro"]);
  for (const who of [ana, eva, luis]) who.room.stop();
});

test("cerrar la sesión echa a todos y borra el PDF", async () => {
  const keys = await newRoom();
  const luis = person(keys, "Luis");
  await luis.open();
  await luis.online();
  await closeRoom(api, keys);
  await until(() => luis.status === "closed", "Luis se entera");
  assert.equal(await files.get(`salas/${keys.id}/0`), null);
  await assert.rejects(roomInfo(api, keys), /ya no existe/);
});

test("lo caducado se borra solo", async () => {
  const keys = await newRoom();
  await store.set(keys.id, {}, Date.now() - 1000);
  await assert.rejects(roomInfo(api, keys), /ya no existe/);
  assert.equal((await fetch(`${api}?a=limpiar`)).status, 200);
  assert.equal(await files.get(`salas/${keys.id}/0`), null);
  assert.equal(await store.get(keys.id), null);
});

test("límites: tamaño del PDF y salas por día", async () => {
  await assert.rejects(createRoom(api, newRoomKeys(), { bytes: { length: 61 * 1024 * 1024 }, meta: {} }), /demasiado grande/);
  let error = null;
  for (let i = 0; i <= LIMITS.roomsPerDay && !error; i++) await newRoom().catch((reason) => (error = reason));
  assert.match(error.message, /demasiadas sesiones/);
});

test("coste cero: al llegar al tope del mes se para solo y no insiste", async () => {
  const saved = { ...MONTHLY };
  const other = createRoomServer({ store: memoryStore(), files: memoryFiles() });
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  const place = `http://127.0.0.1:${other.address().port}/api/sala`;
  const headers = { Origin: new URL(place).origin };
  const shared = globalThis.fetch;
  globalThis.fetch = (url, options = {}) => realFetch(url, { ...options, headers: { ...options.headers, ...headers } });
  try {
    const keys = newRoomKeys();
    await createRoom(place, keys, { bytes: new Uint8Array([1]), meta: {} });
    MONTHLY.bajadas = 1;
    await downloadRoomFile(place, keys, 1);
    await assert.rejects(downloadRoomFile(place, keys, 1), /máximo gratuito/);
    MONTHLY.subidas = 1;
    await assert.rejects(createRoom(place, newRoomKeys(), { bytes: new Uint8Array([1]), meta: {} }), /máximo gratuito/);
    MONTHLY.minutos = 0;
    let status = "";
    const host = { getMarks: () => [], setMarks() {}, save() {}, name: () => "Ana", page: () => 1, pages: () => 1, onStatus: (value) => (status = value) };
    const connection = new RoomConnection(place, { ...keys, since: 0, items: {}, private: [] }, host);
    await connection.start();
    await until(() => status === "quota", "avisa del tope");
    await new Promise((resolve) => setTimeout(resolve, 1600));
    assert.equal(status, "quota");
    assert.equal(connection.socket, null);
    connection.stop();
  } finally {
    Object.assign(MONTHLY, saved);
    globalThis.fetch = shared;
    other.closeAllConnections();
    other.close();
  }
});

test("sin Redis o sin Blob, el servidor lo dice y no falla", async () => {
  const off = createRoomServer({ store: null, files: null });
  await new Promise((resolve) => off.listen(0, "127.0.0.1", resolve));
  const place = `http://127.0.0.1:${off.address().port}/api/sala`;
  assert.deepEqual(await (await realFetch(`${place}?a=estado`)).json(), { activo: false });
  assert.equal((await realFetch(`${place}?a=limpiar`)).status, 503);
  assert.deepEqual(await (await realFetch(`${api}?a=estado`)).json(), { activo: true });
  off.closeAllConnections();
  off.close();
});

test("combinar textos y campos", () => {
  assert.equal(mergeText("uno dos", "UNO dos", "uno DOS"), "UNO DOS");
  assert.equal(mergeText("", "mío", "suyo"), "suyo mío");
  assert.equal(mergeText("x", "x", "y"), "y");
  assert.equal(mergeText("ab", "aXb", "aXb"), "aXb");
  const merged = mergeMark({ color: "yellow", note: "a" }, { color: "blue", note: "a" }, { color: "yellow", note: "ab" });
  assert.deepEqual(merged, { color: "blue", note: "ab" });
});

test("lo que llega de otros se valida antes de usarlo", () => {
  const raw = { type: "highlight", page: 2, color: '"><img src=x onerror=alert(1)>', rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 5 }, { x: "1" }], width: "9<", note: 7, text: "t", extra: "<b>", __proto__: { malo: 1 } };
  assert.deepEqual(validMark("id-1", raw, 5), { id: "id-1", page: 2, type: "highlight", rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 1 }], text: "t" });
  assert.equal(validMark('x" onload="', raw, 5), null);
  assert.equal(validMark("a", { ...raw, page: 9 }, 5), null);
  assert.equal(validMark("a", { ...raw, type: "script" }, 5), null);
  assert.equal(validMark("a", note("a", "x", { ink: { h: 1, strokes: [{ c: "red;}", p: [[0, 0, 0]] }] } }), 5).ink.strokes[0].c, "#1c1c1e");
});
