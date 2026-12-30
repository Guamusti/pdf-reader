import { pdfjsLib, loadPdfEngine, openPdfBlob, PdfPasswordCancelled } from "./pdf-engine.js?v=18";
import { motorElegido, elegirMotor } from "./linze.js?v=11";
import { esEscritorio, conectarEscritorio } from "./desktop.js?v=1";

let desktopBridge = null;
let desktopUpdateReady = false;
async function triggerDesktopUpdate() {
  try {
    await desktopBridge?.reiniciarParaActualizar();
  } catch {
    toast("No se pudo aplicar la actualización ahora; se aplicará al volver a abrir Paper Reader", 5000);
  }
}

import {
  openDatabase,
  KvStore,
  idbRequest,
  idbDone,
  contentId,
  isContentId,
  mergeValue,
  createBackupBlob,
  readBackupBlob,
  backupKind,
  encryptBackupBlob,
  decryptBackupBlob,
} from "./storage.js?v=2";
import { RoomConnection, RoomError, MAX_ROOM_FILE, newRoomKeys, roomLink, parseRoomLink, createRoom, roomInfo, downloadRoomFile, closeRoom, mergeText, noteIsEmpty, MAX_CHAT_TEXT } from "./salas.js?v=2";
import { folderSyncSupported, openSyncFolder, syncFolder } from "./sync.js?v=3";
import { openEpub, cleanChapter, chapterAnchor, resolvePath, mediaTypeFor } from "./epub.js?v=2";
import { isHtmlFile, decodeHtml, encodeHtml, htmlEncoding, htmlTitle, originalHtmlDocument, looksScriptRendered, FRAME_SANDBOX, validHtmlStorage } from "./html-doc.js?v=6";
import {
  buildLines,
  extractReferences,
  citationAt,
  findEntryForCitation,
  captionPattern,
  findDoi,
  findArxiv,
  toBibtex,
  toRis,
  bibKey,
  describeDestination,
  formatCitation,
  metaFromCsl,
  anchorScore,
  anchorProbe,
  STATEMENT_LABELS,
  extractStructure,
} from "./references.js?v=5";

const $ = (id) => document.getElementById(id);
const STORE = "pdfs";
// Notas, anotaciones, tarjetas, progreso y preferencias: caché síncrona sobre
// IndexedDB (ver storage.js). Se carga antes de cualquier lectura.
const kv = new KvStore();
// Versión de metadatos que afectan al árbol de biblioteca/carpetas (no se
// incrementa al cambiar de carpeta abierta o filtro visual).
let kvMetaVersion = 0;
const _kvSetItem = kv.setItem.bind(kv);
const _kvRemoveItem = kv.removeItem.bind(kv);
const isLibraryMetaKey = (k) =>
  k === "paper.folders" ||
  (typeof k === "string" &&
    k.startsWith("paper.") &&
    k !== "paper.library-folder" &&
    k !== "paper.library-filter" &&
    k !== "paper.library-sort" &&
    k !== "paper.library-view");
kv.setItem = (k, v) => {
  if (isLibraryMetaKey(k) && kv.getItem(k) !== String(v)) kvMetaVersion++;
  return _kvSetItem(k, v);
};
kv.removeItem = (k) => {
  if (isLibraryMetaKey(k) && kv.getItem(k) !== null) kvMetaVersion++;
  return _kvRemoveItem(k);
};
let db = null;
try {
  db = await openDatabase({
    onBlocked: () => showLoader(true, "Actualizando Paper Reader…", "Cierra las demás pestañas de Paper Reader para continuar"),
  });
  await kv.open(db);
  showLoader(false);
} catch (error) {
  console.error("No se pudo abrir el almacenamiento local", error);
  kv.mode = "local";
}
// Cambios hechos en otra pestaña: se refleja lo que afecta al documento abierto.
kv.onRemoteChange = (keys) => {
  if (keys.some(isLibraryMetaKey)) kvMetaVersion++;
  if (currentBook && keys.some((k) => k.startsWith(`paper.${currentBook.id}.`))) refreshCurrentDocumentData();
  if (room && keys.includes(key(room.bookId, "annotations"))) room.connection.changed();
};
kv.onError = (error) => {
  console.error("No se pudieron guardar los cambios", error);
  toast(error?.name === "QuotaExceededError" ? "No queda espacio para guardar los cambios. Libera espacio o elimina documentos." : "No se pudieron guardar los últimos cambios; se reintentará.", 6000);
};
let pdfDoc = null,
  markdownContent = "",
  currentBook = null,
  currentPage = 1,
  scale = 1.25,
  rotation = 0,
  pageColor = "paper",
  renderTask = null,
  isRotating = false,
  searchToken = 0,
  renderToken = 0,
  searchMatches = [],
  searchQuery = "",
  searchIndex = -1,
  annotationColor = "yellow",
  inkOpacity = Number(kv.getItem("paper.ink-opacity") || 0.82),
  inkWidth = Number(kv.getItem("paper.ink-width") || 3),
  annotationFilter = "all",
  inkTool = "highlight",
  markerMode = false,
  eraserMode = false,
  annotationSelectMode = false,
  selectedAnnotationId = null,
  reflowMode = false,
  captureStart = null,
  captureAppend = false,
  captureToBoard = false,
  localAiEngine = null,
  localAiLoading = null,
  localAiWorker = null,
  visionAiEngine = null,
  visionAiLoading = null,
  visionAiWorker = null,
  builtInAiSession = null,
  builtInVisionSession = null,
  aiSelection = "",
  aiAnswerRaw = "",
  aiAbortController = null,
  aiScope = "selection",
  aiMessages = [],
  aiSourcePages = [],
  documentContextIndex = null,
  documentContextIndexId = "",
  documentIndexLoading = null,
  thumbObserver = null,
  thumbQueue = [],
  thumbRunning = 0,
  thumbGeneration = 0,
  thumbRenderTasks = new Map(),
  lastThumbPage = 0,
  scrubFrame = 0,
  scrubTarget = 1,
  thumbScrubStart = null,
  thumbWasDragged = false;

let inkStroke = null;

let annotationUndo = [];
let annotationRedo = [];
let wheelZoomFrame = 0;
let wheelZoomDelta = 0;
let wheelZoomAnchor = null;
let pinchGesture = null;
let layoutRefitTimer = 0;
// Panel derecho acoplado (ver syncDock).
const dock = { on: false, width: 0, tab: "assistant" };
let readingSession = { bookId: "", page: 1, lastTick: 0, active: false };
let readingIdleTimer = 0;
let readingStatsRefreshTimer = 0;
let pageRenderPending = null;
let pageRenderActive = false;
let pageRenderRequestId = 0;
let navigationDirection = 1;
let prefetchHandle = 0;
const pageProxyCache = new Map();
const textContentCache = new Map();
let navBackStack = [];
let navForwardStack = [];
const DEFAULT_PDF_VIEW = "continuous";
let viewMode = DEFAULT_PDF_VIEW; // "single" | "double" | "continuous"
let continuousObserver = null;
let continuousRendered = new Set();
let continuousScrollFrame = 0;
let continuousResizeObserver = null;
let presentationMode = false;
let searchOptions = { caseSensitive: false, wholeWord: false, regex: false };
let searchScope = "document";
let searchRawQuery = "";
let searchRegex = null;
let searchSignature = "";
let preserveSearchOnOpen = false;
let librarySearchToken = 0;

const MIN_ZOOM = 0.35;
const MAX_ZOOM = 5;
const ZOOM_STEP = 0.15;
const READING_IDLE_MS = 75_000;
let lastReadingTouchAt = 0;
const DEFAULT_PAGE_READING_MS = 105_000;
const PAGE_CACHE_LIMIT = 12;
const TEXT_CACHE_LIMIT = 8;
const INK_TOOL_LABELS = {
  pen: "Pluma",
  highlight: "Marcador",
  underline: "Subrayador",
  wavy: "Subrayador ondulado",
  strike: "Tachado",
  box: "Recuadro",
  arrow: "Flecha",
  text: "Texto",
  signature: "Firma",
};
const DEFAULT_INK_STYLES = {
  pen: { color: "red", opacity: 0.88, width: 3 },
  highlight: { color: annotationColor, opacity: inkOpacity, width: inkWidth },
  underline: { color: "blue", opacity: 0.88, width: 2 },
  wavy: { color: "red", opacity: 0.88, width: 2 },
  strike: { color: "red", opacity: 0.88, width: 2 },
  box: { color: "orange", opacity: 0.88, width: 3 },
  arrow: { color: "green", opacity: 0.88, width: 3 },
  text: { color: "black", opacity: 1, width: 2 },
  signature: { color: "navy", opacity: 1, width: 2.2 },
};
const storedInkStyles = getJSON("paper.ink-tool-styles", {});
const inkToolStyles = Object.fromEntries(
  Object.entries(DEFAULT_INK_STYLES).map(([tool, defaults]) => [
    tool,
    { ...defaults, ...(storedInkStyles[tool] || {}) },
  ]),
);

function persistInkToolStyles() {
  setJSON("paper.ink-tool-styles", inkToolStyles);
}

function applyInkToolStyle(tool = inkTool) {
  const style = inkToolStyles[tool] || DEFAULT_INK_STYLES.highlight;
  annotationColor = style.color;
  inkOpacity = Number(style.opacity);
  inkWidth = Number(style.width);
  kv.setItem("paper.ink-opacity", String(inkOpacity));
  kv.setItem("paper.ink-width", String(inkWidth));
}

function updateCurrentInkToolStyle(patch) {
  inkToolStyles[inkTool] = { ...inkToolStyles[inkTool], ...patch };
  persistInkToolStyles();
  applyInkToolStyle();
}

// `action` ({ label, run }) añade un botón al aviso: deshacer un borrado, copiar
// de otra forma… Entonces dura lo suficiente para poder pulsarlo.
function toast(msg, duration = 1600, action = null) {
  const e = $("toast");
  e.textContent = msg;
  e.classList.toggle("has-action", Boolean(action));
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = action.label;
    button.onclick = () => {
      e.classList.remove("show", "has-action");
      action.run();
    };
    e.append(button);
    duration = Math.max(duration, 6000);
  }
  e.classList.add("show");
  clearTimeout(e.t);
  e.t = setTimeout(() => {
    e.classList.remove("show", "has-action");
    e.querySelector("button")?.remove();
  }, duration);
}
function showLoader(
  show,
  title = "Abriendo PDF…",
  text = "Preparando documento",
) {
  $("loader").classList.toggle("show", show);
  $("loaderTitle").textContent = title;
  $("loaderText").textContent = text;
}
function key(id, suffix) {
  return `paper.${id}.${suffix}`;
}
function getJSON(k, d) {
  const raw = kv.getItem(k);
  if (raw == null || raw === "") return d;
  try {
    return JSON.parse(raw);
  } catch {
    return d;
  }
}
function setJSON(k, v) {
  kv.setItem(k, JSON.stringify(v));
}
// El id de un documento es la huella SHA-256 de su contenido: renombrarlo o
// volver a descargarlo no separa el PDF de sus anotaciones. Sin WebCrypto (sitio
// sin HTTPS) se recurre al id antiguo por nombre, tamaño y fecha.
async function documentIdFor(buffer, file) {
  try {
    if (globalThis.crypto?.subtle) return await contentId(buffer);
  } catch (error) {
    console.warn("No se pudo calcular la huella del documento", error);
  }
  return `${file.name}:${file.size}:${file.lastModified}`;
}
function uniqueDocumentId(file) {
  return documentIdFor(new TextEncoder().encode(`${crypto.randomUUID?.() || Math.random()}:${Date.now()}`).buffer, file);
}
function documentKeys(id) {
  return kv.keys(`paper.${id}.`);
}
function bookOpenedAt(book) {
  if (!book) return 0;
  return Math.max(Number(book.openedAt) || 0, Number(kv.getItem(key(book.id, "opened-at"))) || 0);
}
function touchBookOpened(rec) {
  const now = Date.now();
  rec.openedAt = now;
  kv.setItem(key(rec.id, "opened-at"), String(now));
  return now;
}

const EMPTY_READING_STATS = Object.freeze({
  totalMs: 0,
  pageMs: Object.freeze({}),
  pageChars: Object.freeze({}),
  sessions: 0,
  lastReadAt: 0,
});
function getReadingStats(id) {
  const raw = kv.getItem(key(id, "reading-stats"));
  if (!raw) {
    return { totalMs: 0, pageMs: {}, pageChars: {}, sessions: 0, lastReadAt: 0 };
  }
  try {
    return JSON.parse(raw);
  } catch {
    return { totalMs: 0, pageMs: {}, pageChars: {}, sessions: 0, lastReadAt: 0 };
  }
}
const readingEstimateCache = new Map();
function saveReadingStats(id, stats) {
  readingEstimateCache.delete(id);
  setJSON(key(id, "reading-stats"), stats);
}
function flushReadingSession(pause = false) {
  if (!readingSession.active || !readingSession.bookId || !readingSession.lastTick) {
    if (pause) readingSession.active = false;
    return;
  }
  const now = Date.now();
  const elapsed = Math.max(0, Math.min(30_000, now - readingSession.lastTick));
  if (elapsed >= 250) {
    const stats = getReadingStats(readingSession.bookId);
    const page = String(readingSession.page || 1);
    stats.totalMs = Number(stats.totalMs || 0) + elapsed;
    stats.pageMs[page] = Number(stats.pageMs[page] || 0) + elapsed;
    stats.lastReadAt = now;
    saveReadingStats(readingSession.bookId, stats);
  }
  readingSession.lastTick = now;
  if (pause) readingSession.active = false;
}
function canTrackReading() {
  return Boolean(
    currentBook &&
    $("libraryPanel")?.hidden &&
    document.visibilityState === "visible" &&
    document.hasFocus(),
  );
}
function markReadingActivity() {
  if (!canTrackReading()) return;
  lastReadingTouchAt = Date.now();
  if (readingSession.bookId !== currentBook.id) {
    flushReadingSession(true);
    readingSession = { bookId: currentBook.id, page: currentPage, lastTick: Date.now(), active: true };
    const stats = getReadingStats(currentBook.id);
    stats.sessions = Number(stats.sessions || 0) + 1;
    stats.lastReadAt = Date.now();
    saveReadingStats(currentBook.id, stats);
  } else {
    flushReadingSession(false);
    readingSession.page = currentPage;
    readingSession.lastTick = Date.now();
    readingSession.active = true;
  }
  clearTimeout(readingIdleTimer);
  readingIdleTimer = setTimeout(() => flushReadingSession(true), READING_IDLE_MS);
}
function recordPageDensity(pageNumber, textContent) {
  if (!currentBook || !textContent?.items) return;
  const chars = textContent.items.reduce((sum, item) => sum + (item.str?.trim().length || 0), 0);
  if (!chars) return;
  const stats = getReadingStats(currentBook.id);
  if (Number(stats.pageChars?.[pageNumber]) === chars) return;
  stats.pageChars ||= {};
  stats.pageChars[pageNumber] = chars;
  saveReadingStats(currentBook.id, stats);
}
function formatReadingDuration(ms, compact = false) {
  const minutes = Math.max(0, Math.round(Number(ms || 0) / 60_000));
  if (minutes < 1) return compact ? "<1 min" : "menos de 1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return compact ? `${hours} h${rest ? ` ${rest} min` : ""}` : `${hours} h${rest ? ` ${rest} min` : ""}`;
}
function readingEstimate(book) {
  const rawStats = kv.getItem(key(book.id, "reading-stats")) || "";
  const pageRaw = kv.getItem(key(book.id, "page")) || "";
  const totalPages = Number(book.pages || 1);
  const cached = readingEstimateCache.get(book.id);
  if (cached && cached.rawStats === rawStats && cached.pageRaw === pageRaw && cached.totalPages === totalPages) {
    return cached.value;
  }
  const page = Math.max(1, Math.min(Number(pageRaw || 1), totalPages));
  let value;
  if (!rawStats) {
    const unreadTotal = Math.max(0, totalPages - page);
    const remainingMs = unreadTotal * DEFAULT_PAGE_READING_MS + (page < totalPages ? DEFAULT_PAGE_READING_MS * 0.45 : 0);
    value = {
      totalMs: 0,
      pageMs: EMPTY_READING_STATS.pageMs,
      pageChars: EMPTY_READING_STATS.pageChars,
      sessions: 0,
      lastReadAt: 0,
      page,
      progress: totalPages ? Math.round((page / totalPages) * 100) : 0,
      averagePageMs: DEFAULT_PAGE_READING_MS,
      averageChars: 1_900,
      remainingMs,
    };
  } else {
    let stats = EMPTY_READING_STATS;
    try {
      stats = JSON.parse(rawStats);
    } catch {
      stats = EMPTY_READING_STATS;
    }
    const pageTimes = Object.entries(stats.pageMs || {}).filter(([, ms]) => Number(ms) >= 5_000);
    const knownChars = Object.values(stats.pageChars || {}).map(Number).filter((v) => v > 0);
    const averageChars = knownChars.length ? knownChars.reduce((a, b) => a + b, 0) / knownChars.length : 1_900;
    const observedMs = pageTimes.reduce((sum, [, ms]) => sum + Number(ms), 0);
    const observedChars = pageTimes.reduce((sum, [p]) => sum + Number(stats.pageChars?.[p] || averageChars), 0);
    const msPerChar = observedChars > 0 && pageTimes.length
      ? Math.max(18, Math.min(220, observedMs / observedChars))
      : DEFAULT_PAGE_READING_MS / averageChars;
    const averagePageMs = pageTimes.length
      ? Math.max(30_000, Math.min(600_000, observedMs / pageTimes.length))
      : DEFAULT_PAGE_READING_MS;
    const unreadTotal = Math.max(0, totalPages - page);
    const defaultDensity = averageChars * msPerChar;
    const defaultPageEstimate = pageTimes.length ? Math.max(averagePageMs * 0.45, Math.min(averagePageMs * 2.2, defaultDensity)) : defaultDensity;
    let remainingMs = 0;
    let knownUnread = 0;
    for (const [pStr, rawChars] of Object.entries(stats.pageChars || {})) {
      const p = Number(pStr);
      const chars = Number(rawChars);
      if (!Number.isInteger(p) || p <= page || p > totalPages || !(chars > 0)) continue;
      knownUnread++;
      const densityEstimate = chars * msPerChar;
      remainingMs += pageTimes.length ? Math.max(averagePageMs * 0.45, Math.min(averagePageMs * 2.2, densityEstimate)) : densityEstimate;
    }
    remainingMs += Math.max(0, unreadTotal - knownUnread) * defaultPageEstimate;
    if (page < totalPages) remainingMs += averagePageMs * 0.45;
    value = {
      ...stats,
      page,
      progress: totalPages ? Math.round((page / totalPages) * 100) : 0,
      averagePageMs,
      averageChars,
      remainingMs,
    };
  }
  readingEstimateCache.set(book.id, { rawStats, pageRaw, totalPages, value });
  return value;
}

function openDb() {
  return db ? Promise.resolve(db) : Promise.reject(new Error("IndexedDB no está disponible"));
}
// Safari en navegación privada (y algunos iPad con poco espacio) no deja
// guardar archivos (Blob) en IndexedDB: la escritura falla sin error. En ese
// caso el archivo se guarda como bytes y al leerlo se vuelve a convertir en
// Blob, de modo que el resto de la app no nota la diferencia.
let blobStorageWorks = true;
function putRecord(record) {
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(record);
    } catch (error) {
      return reject(error);
    }
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error("No se pudo escribir en la base de datos"));
    tx.onabort = () => reject(tx.error || new Error("Escritura cancelada"));
  });
}
function putRecordsBatch(records) {
  if (!records.length) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      for (const record of records) store.put(record);
    } catch (error) {
      return reject(error);
    }
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error("No se pudo escribir el lote en la base de datos"));
    tx.onabort = () => reject(tx.error || new Error("Escritura por lote cancelada"));
  });
}
const BLOB_FIELDS = ["blob", "cover"];
async function asBytesRecord(record) {
  const out = { ...record };
  for (const field of BLOB_FIELDS) {
    const value = record?.[field];
    if (!(value instanceof Blob)) continue;
    delete out[field];
    out[`${field}Bytes`] = await value.arrayBuffer();
    out[`${field}Type`] = value.type || "application/octet-stream";
  }
  return out;
}
function withBlob(record) {
  if (!record) return record;
  for (const field of BLOB_FIELDS) {
    const bytes = record[`${field}Bytes`];
    if (!bytes || record[field]) continue;
    record[field] = new Blob([bytes], { type: record[`${field}Type`] || "application/octet-stream" });
    delete record[`${field}Bytes`];
    delete record[`${field}Type`];
  }
  return record;
}
const pendingDbPuts = new Map();
// Caché en memoria de los registros de la biblioteca: evita leer toda la store
// de IndexedDB en cada clic de subcarpeta, búsqueda, cambio de archivo o Ctrl+O.
let libraryCache = null; // Map<id, record> | null
let libraryCachePromise = null;
let libraryCacheVersion = 0;
function stripLinkedBlob(record) {
  if (record?.handle && record.blob) {
    const { blob, ...rest } = record;
    return rest;
  }
  return record;
}
async function dbPut(record) {
  // Un documento de una carpeta vinculada no se copia: se guarda su acceso
  // al archivo del ordenador y se lee de allí cada vez.
  record = stripLinkedBlob(record);
  if (blobStorageWorks) {
    try {
      await putRecord(record);
      if (libraryCache && record?.id) libraryCache.set(record.id, record);
      libraryCacheVersion++;
      return;
    } catch (error) {
      if (!BLOB_FIELDS.some((field) => record?.[field] instanceof Blob)) throw error;
      blobStorageWorks = false;
      console.warn("Este navegador no guarda archivos en IndexedDB; se guardan como bytes", error);
    }
  }
  await putRecord(await asBytesRecord(record));
  if (libraryCache && record?.id) libraryCache.set(record.id, record);
  libraryCacheVersion++;
}
async function dbPutMany(records) {
  if (!records?.length) return;
  const clean = records.map(stripLinkedBlob);
  if (blobStorageWorks) {
    try {
      await putRecordsBatch(clean);
      if (libraryCache) for (const r of clean) if (r?.id) libraryCache.set(r.id, r);
      libraryCacheVersion++;
      return;
    } catch (error) {
      if (!clean.some((r) => BLOB_FIELDS.some((f) => r?.[f] instanceof Blob))) throw error;
      blobStorageWorks = false;
      console.warn("Este navegador no guarda archivos en IndexedDB; se guardan como bytes", error);
    }
  }
  const converted = await Promise.all(clean.map(asBytesRecord));
  await putRecordsBatch(converted);
  if (libraryCache) for (const r of clean) if (r?.id) libraryCache.set(r.id, r);
  libraryCacheVersion++;
}
async function dbGet(id) {
  if (pendingDbPuts.has(id)) await pendingDbPuts.get(id).catch(() => {});
  let record;
  if (libraryCache?.has(id)) {
    record = { ...libraryCache.get(id) };
  } else {
    record = await new Promise((resolve, reject) => {
      const r = db.transaction(STORE).objectStore(STORE).get(id);
      r.onsuccess = () => resolve(withBlob(r.result));
      r.onerror = () => reject(r.error);
    });
    if (libraryCache && record?.id) {
      libraryCache.set(record.id, record);
      libraryCacheVersion++;
    }
  }
  // De una carpeta vinculada: el archivo se pide al ordenador (si hay permiso).
  if (record?.handle && !record.blob) record.blob = await linkedFile(record).catch(() => null);
  return record;
}
async function ensureLibraryCache(fresh = false) {
  if (pendingDbPuts.size) await Promise.allSettled(pendingDbPuts.values());
  if (!fresh && libraryCache) return libraryCache;
  if (!fresh && libraryCachePromise) {
    await libraryCachePromise;
    return libraryCache;
  }
  libraryCachePromise = new Promise((resolve, reject) => {
    const r = db.transaction(STORE).objectStore(STORE).getAll();
    r.onsuccess = () => {
      const list = (r.result || []).map(withBlob);
      const map = new Map();
      for (const rec of list) if (rec?.id) map.set(rec.id, rec);
      libraryCache = map;
      libraryCacheVersion++;
      resolve(map);
    };
    r.onerror = () => reject(r.error);
  });
  try {
    return await libraryCachePromise;
  } finally {
    libraryCachePromise = null;
  }
}
async function dbAllReadonly() {
  const map = await ensureLibraryCache(false);
  return [...map.values()];
}
async function dbAll({ fresh = false } = {}) {
  const map = await ensureLibraryCache(fresh);
  const out = new Array(map.size);
  let i = 0;
  for (const rec of map.values()) out[i++] = { ...rec };
  return out;
}
function dbDelete(id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => {
      libraryCache?.delete(id);
      libraryCacheVersion++;
      resolve();
    };
    tx.onerror = () => reject(tx.error);
  });
}
function dbDeleteMany(ids) {
  if (!ids?.length) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    for (const id of ids) store.delete(id);
    tx.oncomplete = () => {
      if (libraryCache) for (const id of ids) libraryCache.delete(id);
      libraryCacheVersion++;
      resolve();
    };
    tx.onerror = () => reject(tx.error);
  });
}

// Índice de texto por documento: el texto de cada página se extrae una vez y
// se guarda, así las búsquedas (en el documento o en toda la biblioteca), la
// paleta y la IA no vuelven a analizar el PDF.
const TEXT_INDEX_VERSION = 1;
function getTextIndex(id) {
  if (!db) return Promise.resolve(null);
  return idbRequest(db.transaction("texts").objectStore("texts").get(id))
    .then((record) => (record?.v === TEXT_INDEX_VERSION && Array.isArray(record.pages) ? record : null))
    .catch(() => null);
}
async function putTextIndex(id, pages) {
  if (!db) return;
  const tx = db.transaction("texts", "readwrite");
  tx.objectStore("texts").put({ id, v: TEXT_INDEX_VERSION, pages, builtAt: Date.now() });
  await idbDone(tx);
}
async function deleteTextIndex(id) {
  if (!db) return;
  const tx = db.transaction("texts", "readwrite");
  tx.objectStore("texts").delete(id);
  await idbDone(tx).catch(() => {});
}
async function extractDocumentText(doc, { onProgress, isCancelled } = {}) {
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    if (isCancelled?.()) return null;
    try {
      const content = await pageTextContent(doc, i);
      pages.push(content.items.map((item) => item.str).join(" "));
    } catch {
      pages.push("");
    }
    onProgress?.(i, doc.numPages);
    if (i % 8 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return pages;
}
// Texto del documento abierto. `pages` se va rellenando mientras se indexa
// (la paleta muestra resultados parciales) y `complete` indica que está entero.
let docText = { id: "", bookId: "", pages: [], done: 0, complete: false, checked: false, started: false, doc: null };
function currentDocPages() {
  return docText.id === currentBook?.id && docText.complete ? docText.pages : null;
}
async function loadCurrentDocText(rec, doc) {
  const state = { id: rec.id, bookId: rec.id, pages: new Array(doc.numPages).fill(null), done: 0, complete: false, checked: false, started: false, doc };
  docText = state;
  const stored = await getTextIndex(rec.id);
  if (docText !== state) return;
  state.checked = true;
  if (stored && stored.pages.length === doc.numPages) {
    state.pages = stored.pages;
    state.done = doc.numPages;
    state.complete = true;
    state.started = true;
    schedulePaletteRender();
    return;
  }
  // Se construye en segundo plano, sin competir con el primer render (salvo
  // que la paleta ya esté esperando resultados).
  if (!$("palette").hidden) buildDocText(state);
  else if ("requestIdleCallback" in window) requestIdleCallback(() => buildDocText(state), { timeout: 2000 });
  else setTimeout(() => buildDocText(state), 500);
}
// El motor PDF trabaja en un solo hilo: indexar el texto o hacer portadas a
// la vez que se dibuja una página la retrasa (en un plano pesado, segundos).
// Ese trabajo de fondo espera a que no haya ningún dibujo en curso.
let renderBusyUntil = 0;
function markRenderBusy(ms = 700) {
  renderBusyUntil = Math.max(renderBusyUntil, performance.now() + ms);
}
function renderIsBusy() {
  return Boolean(renderTask || pageRenderPending || contActive.size || contPending.size || detailTasks.size || thumbRenderTasks.size || pinchGesture) || performance.now() < renderBusyUntil;
}
function whenRenderIdle() {
  return new Promise((resolve) => {
    // Con la paleta de búsqueda abierta, el índice de texto no espera.
    const check = () => (renderIsBusy() && $("palette").hidden ? setTimeout(check, 250) : resolve());
    check();
  });
}
function buildDocText(state = docText) {
  if (!state.checked || state.started || !state.doc) return;
  state.started = true;
  const doc = state.doc;
  const structureLimit = Math.min(doc.numPages, 500);
  const wantStructure = structureState.id === state.id && !structureState.data && !hasStoredStructure(state.id, doc.numPages);
  let resolveStructure = null;
  if (wantStructure) {
    state.structurePromise = new Promise((resolve) => {
      resolveStructure = resolve;
    });
  }
  const finishStructure = (structurePages) => {
    if (!resolveStructure) return;
    const finish = resolveStructure;
    resolveStructure = null;
    if (!structurePages) return finish(null);
    const data = extractStructure(structurePages);
    if (structureState.id === state.id) structureState.data = data;
    setJSON(key(state.id, "structure"), { v: STRUCTURE_VERSION, pages: doc.numPages, ocr: ocrPageCount(state.id), data });
    finish(data);
  };
  (async () => {
    const structurePages = wantStructure ? [] : null;
    try {
      for (let i = 1; i <= doc.numPages; i++) {
        if (docText !== state || pdfDoc !== doc) {
          finishStructure(null);
          return;
        }
        // Si la paleta espera resultados se indexa sin pausas.
        if ($("palette").hidden) await whenRenderIdle();
        if (docText !== state || pdfDoc !== doc) {
          finishStructure(null);
          return;
        }
        const needLines = Boolean(structurePages && i <= structureLimit);
        try {
          if (state.pages[i - 1] !== null && !needLines) {
            state.done = i;
            if (i % 12 === 0 || i === doc.numPages) schedulePaletteRender();
            continue;
          }
          const { content, lines } = await backgroundPageText(doc, i, { withLines: needLines });
          if (state.pages[i - 1] === null) {
            const native = content.items.map((item) => item.str).join(" ");
            state.pages[i - 1] = native.trim() ? native : (getJSON(key(state.id, `ocr-${i}`), null)?.text || "").replace(/\n/g, " ");
          }
          if (needLines) {
            let pageLineList = lines || [];
            if (!pageLineList.length) pageLineList = (pageOcr(i, state.id)?.lines || []).map((words) => ({ text: words.map((word) => word[0]).join(" "), y: 0, size: 10 }));
            structurePages.push({ page: i, lines: pageLineList });
          }
        } catch {
          if (state.pages[i - 1] === null) state.pages[i - 1] = "";
          if (needLines) structurePages.push({ page: i, lines: [] });
        }
        state.done = i;
        if (needLines && i === structureLimit) finishStructure(structurePages);
        if (i % 12 === 0 || i === doc.numPages) schedulePaletteRender();
        if (i % 8 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
      }
      finishStructure(structurePages);
      state.complete = true;
      await putTextIndex(state.id, state.pages).catch((error) => console.warn("No se pudo guardar el índice de texto", error));
    } catch {
      finishStructure(null);
    }
  })();
}

function bookCustomTitle(id) {
  return id ? (kv.getItem(key(id, "custom-title")) || "").trim() : "";
}
function bookDisplayTitle(book) {
  if (!book) return "";
  return bookCustomTitle(book.id) || libraryDisplayName(book.title || book.name);
}
function isBookPinned(id) {
  return Boolean(id && kv.getItem(key(id, "pinned")) === "1");
}
async function renameBook(id) {
  const book = await dbGet(id);
  if (!book) return;
  const fallback = libraryDisplayName(book.title || book.name);
  const next = await askName({ title: "Renombrar documento", value: bookDisplayTitle(book), action: "Guardar" });
  if (!next) return;
  const trimmed = next.trim();
  if (!trimmed || trimmed === fallback) kv.removeItem(key(id, "custom-title"));
  else kv.setItem(key(id, "custom-title"), trimmed);
  if (currentBook?.id === id) {
    $("docTitle").textContent = bookCustomTitle(id) || (book.kind === "html" ? htmlState.title : book.kind === "epub" ? book.title || libraryDisplayName(book.name) : book.name);
  }
  toast(`Nombre guardado: «${trimmed || fallback}»`);
  renderLibrary();
  renderFolderFiles();
}
function toggleBookPinned(id) {
  const pinned = !isBookPinned(id);
  if (pinned) kv.setItem(key(id, "pinned"), "1");
  else kv.removeItem(key(id, "pinned"));
  toast(pinned ? "Documento fijado arriba" : "Quitado de fijados");
  renderLibrary();
  renderFolderFiles();
}
async function deleteBook(id) {
  if (isLinkedId(id)) return toast("Está en una carpeta vinculada: para quitarlo, bórralo o muévelo en tu ordenador (o desvincula la carpeta)", 4200);
  const book = await dbGet(id);
  if (!book) return;
  const marks = getJSON(key(id, "annotations"), []).length;
  const bookmarks = getJSON(key(id, book.kind === "html" ? "html-bookmarks" : "bookmarks"), []).length;
  const cards = getJSON(key(id, "cards"), []).length;
  const parts = [
    marks && `${marks} anotación${marks === 1 ? "" : "es"}`,
    bookmarks && `${bookmarks} marcador${bookmarks === 1 ? "" : "es"}`,
    cards && `${cards} tarjeta${cards === 1 ? "" : "s"}`,
  ].filter(Boolean);
  const text = parts.length
    ? `Se borrarán también ${parts.join(", ")} guardados en este navegador.`
    : "Se eliminará de la biblioteca en este navegador.";
  if (!(await confirmDialog({ title: `¿Eliminar «${bookDisplayTitle(book)}»?`, text, confirmLabel: "Eliminar", danger: true }))) return;
  if ("caches" in window) caches.open(SNAPSHOT_CACHE).then((cache) => cache.delete(snapshotUrl(id))).catch(() => {});
  await removeBook(id);
}
async function removeBook(id, { quiet = false } = {}) {
  await dbDelete(id);
  // Todo lo guardado para este documento: anotaciones, notas, tarjetas,
  // progreso, conversación con la IA, colores de página…
  for (const k of documentKeys(id)) kv.removeItem(k);
  if (room?.bookId === id) roomForget();
  kv.removeItem(roomKey(id));
  await deleteTextIndex(id);
  if (currentBook?.id === id) {
    resetRenderEngine();
    pdfDoc = null;
    currentBook = null;
    showEmpty();
  }
  await renderLibrary();
  if (!quiet) toast("Documento eliminado de la biblioteca");
}
// ---- Carpetas vinculadas del ordenador ----
// En Chrome y Edge de ordenador se puede dar acceso a una carpeta (por
// ejemplo «Universidad»): aparece en la biblioteca con todas sus subcarpetas
// y los PDF, EPUB, HTML y Markdown que contengan. Los archivos no se copian:
// se leen del disco al abrirlos, y lo que se añade, cambia o borra en el
// ordenador se refleja al actualizar. Notas y anotaciones se guardan aquí,
// como las de cualquier documento.
const LINKED_PREFIX = "lnk:";
const CODE_FILE_RE = /\.(tex|sty|cls|bib|py|pyw|c|h|cpp|cc|cxx|hpp|hh|java|cs|go|rs|js|mjs|cjs|jsx|ts|tsx|css|scss|json|ya?ml|xml|toml|ini|sql|sh|bash|zsh|ps1|csv|tsv|txt)$/i;
function codeExtensionBadge(name = "") {
  const ext = String(name || "").toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || "";
  return ext ? ext.slice(0, 4).toUpperCase() : "TXT";
}
function docFormatBadge(book) {
  if (!book) return "PDF";
  if (book.kind === "markdown") return "MD";
  if (book.kind === "epub") return "EPUB";
  if (book.kind === "html") return "HTML";
  if (book.kind === "code") return codeExtensionBadge(book.name);
  return book.xfa ? "FORM" : "PDF";
}
let codeEditorModPromise = null;
function loadCodeEditorModule() {
  return (codeEditorModPromise ||= import("./code-editor.js?v=2"));
}
function dbRecordForSave(rec) {
  if (!rec?.handle) return rec;
  const copy = { ...rec };
  delete copy.blob;
  return copy;
}
const LINKED_KINDS = [
  [/\.pdf$/i, "pdf"],
  [/\.epub$/i, "epub"],
  [/\.(md|markdown)$/i, "markdown"],
  [/\.(html?|xhtml)$/i, "html"],
  [CODE_FILE_RE, "code"],
];
const LINKED_MAX_FILES = 5000;
const LINKED_SKIP_DIR = /^(\.|node_modules$|\$recycle\.bin$|system volume information$|__macosx$|__pycache__$|venv$|\.venv$|build$|dist$|target$|out$|coverage$)/i;
const linkedRoots = new Map(); // id → { id, name, handle, folderId, folders: {ruta: idCarpeta}, scannedAt }
const linkedPermission = new Map(); // id raíz → "granted" | "prompt" | "denied"
const linkedPermissionCheckedAt = new Map(); // id raíz → timestamp
let linkedRootsVersion = 0;
function linkedFoldersSupported() {
  return typeof window.showDirectoryPicker === "function";
}
function isLinkedId(id) {
  return String(id || "").startsWith(LINKED_PREFIX);
}
function linkedKind(name) {
  return LINKED_KINDS.find(([pattern]) => pattern.test(name))?.[1] || null;
}
async function loadLinkedRoots() {
  if (!db) return;
  const saved = (await metaGet("linked-roots")) || [];
  linkedRoots.clear();
  for (const root of saved) if (root?.id && root.handle) linkedRoots.set(root.id, root);
  linkedRootsVersion++;
}
async function saveLinkedRoots() {
  await metaSet("linked-roots", [...linkedRoots.values()]);
}
async function linkedRootGranted(rootId, { interactive = false, force = false } = {}) {
  const root = linkedRoots.get(rootId);
  if (!root?.handle) return false;
  const now = Date.now();
  if (!interactive && !force && linkedPermission.get(rootId) === "granted" && now - (linkedPermissionCheckedAt.get(rootId) || 0) < 15_000) {
    return true;
  }
  let state = await root.handle.queryPermission?.({ mode: "read" }).catch(() => "denied") ?? "granted";
  if (state !== "granted" && interactive) state = await root.handle.requestPermission({ mode: "read" }).catch(() => "denied");
  linkedPermission.set(rootId, state);
  linkedPermissionCheckedAt.set(rootId, Date.now());
  return state === "granted";
}
async function linkedRootWritable(rootId, { interactive = true } = {}) {
  const root = linkedRoots.get(rootId);
  if (!root?.handle) return false;
  let state = await root.handle.queryPermission?.({ mode: "readwrite" }).catch(() => "denied") ?? "granted";
  if (state !== "granted" && interactive) state = await root.handle.requestPermission?.({ mode: "readwrite" }).catch(() => "denied");
  return state === "granted";
}
async function linkedDirectoryHandleForFolder(folderId) {
  const folder = folderById(folderId);
  if (!folder?.linked) return null;
  const root = linkedRoots.get(folder.linked);
  if (!root?.handle) return null;
  const relPath = Object.entries(root.folders || {}).find(([, id]) => id === folderId)?.[0] ?? "";
  let dir = root.handle;
  for (const part of relPath.split("/").filter(Boolean)) {
    dir = await dir.getDirectoryHandle(part, { create: false });
  }
  return { root, dir, relPath };
}
class LinkedAccessError extends Error {}
// El archivo (File) de un documento vinculado, o un error que explica por qué no.
async function linkedFile(record, { interactive = false } = {}) {
  const rootId = record.linked?.root;
  if (!(await linkedRootGranted(rootId, { interactive }))) {
    throw new LinkedAccessError(`Hace falta permiso para leer la carpeta «${linkedRoots.get(rootId)?.name || "vinculada"}»`);
  }
  try {
    return await record.handle.getFile();
  } catch (error) {
    throw new LinkedAccessError(`«${record.name}» ya no está en la carpeta del ordenador (¿se movió o se borró?)`);
  }
}
async function recordBlob(record) {
  if (record?.blob) return record.blob;
  if (!record?.handle) return (await dbGet(record?.id))?.blob || null;
  return linkedFile(record).catch(() => null);
}
// Recorre la carpeta en paralelo (hasta 8 subcarpetas a la vez):
// devuelve { files: [{ path, dir, name, kind, handle }], dirs: Set(rutas con documentos) }.
async function scanDirectory(handle, onProgress) {
  const files = [];
  const queue = [{ dir: handle, path: "" }];
  let lastReported = 0;
  const worker = async () => {
    while (queue.length && files.length < LINKED_MAX_FILES) {
      const { dir, path } = queue.shift();
      for await (const [name, entry] of dir.entries()) {
        if (files.length >= LINKED_MAX_FILES) return;
        if (entry.kind === "directory") {
          if (!LINKED_SKIP_DIR.test(name)) queue.push({ dir: entry, path: path ? `${path}/${name}` : name });
        } else {
          const kind = linkedKind(name);
          if (!kind || name.startsWith("~$") || name.startsWith(".")) continue;
          files.push({ path: path ? `${path}/${name}` : name, dir: path, name, kind, handle: entry });
          if (files.length - lastReported >= 40) {
            lastReported = files.length;
            onProgress?.(files.length);
          }
        }
      }
    }
  };
  await worker();
  if (queue.length && files.length < LINKED_MAX_FILES) {
    const runners = Array.from({ length: Math.min(8, queue.length) }, () => worker());
    await Promise.all(runners);
  }
  const dirs = new Set([""]);
  for (const file of files) {
    const parts = file.dir ? file.dir.split("/") : [];
    for (let i = 1; i <= parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  return { files, dirs, truncated: files.length >= LINKED_MAX_FILES };
}
// Crea o actualiza las carpetas de la biblioteca y los documentos de una raíz.
async function syncLinkedRoot(root, { quiet = false } = {}) {
  if (!(await linkedRootGranted(root.id, { force: true }))) return null;
  const { files, dirs, truncated } = await scanDirectory(root.handle, (count) => {
    if (!quiet) $("loaderText").textContent = `${count} documentos encontrados…`;
  });
  // Carpetas: una por subcarpeta que contenga documentos, con la misma forma.
  let folders = getJSON("paper.folders", []);
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  root.folders ||= {};
  const now = Date.now();
  let foldersChanged = false;
  const ensureFolder = (path) => {
    const existing = root.folders[path] && byId.get(root.folders[path]);
    if (existing) return existing.id;
    const name = path ? path.split("/").pop() : root.name;
    const parent = path ? ensureFolder(path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "") : "";
    const folder = { id: `f-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`, name, parent, linked: root.id, createdAt: now, updatedAt: now };
    folders.push(folder);
    byId.set(folder.id, folder);
    root.folders[path] = folder.id;
    foldersChanged = true;
    return folder.id;
  };
  [...dirs].sort((a, b) => a.split("/").length - b.split("/").length).forEach(ensureFolder);
  // Subcarpetas que ya no tienen documentos (o que se borraron) desaparecen.
  const removedFolderIds = new Set();
  for (const [path, id] of Object.entries(root.folders)) {
    if (dirs.has(path)) continue;
    removedFolderIds.add(id);
    delete root.folders[path];
    foldersChanged = true;
  }
  if (removedFolderIds.size) folders = folders.filter((folder) => !removedFolderIds.has(folder.id));
  root.folderId = root.folders[""];
  if (foldersChanged) saveLibraryFolders(folders);
  // Documentos: lectura paralela de metadatos y escritura en una sola transacción IndexedDB.
  const existing = new Map((await dbAll()).filter((record) => record.linked?.root === root.id).map((record) => [record.id, record]));
  let added = 0,
    updated = 0;
  const toPut = [];
  const toClearIndex = [];
  const BATCH = 16;
  for (let offset = 0; offset < files.length; offset += BATCH) {
    const slice = files.slice(offset, offset + BATCH);
    const metas = await Promise.all(
      slice.map((file) => file.handle.getFile().then((f) => ({ size: f.size, lastModified: f.lastModified })).catch(() => null)),
    );
    for (let j = 0; j < slice.length; j++) {
      const file = slice[j];
      const meta = metas[j];
      if (!meta) continue;
      const id = `${LINKED_PREFIX}${root.id}:${file.path}`;
      const old = existing.get(id);
      existing.delete(id);
      if (old && old.size === meta.size && old.lastModified === meta.lastModified) continue;
      const record = {
        ...(old || {}),
        id,
        name: file.name,
        kind: file.kind,
        handle: file.handle,
        linked: { root: root.id, path: file.path },
        size: meta.size,
        lastModified: meta.lastModified,
        addedAt: old?.addedAt || now,
        openedAt: old?.openedAt || 0,
        // Si el archivo ha cambiado, su portada y su número de páginas se rehacen.
        pages: old && old.lastModified === meta.lastModified ? old.pages : file.kind === "markdown" || file.kind === "html" || file.kind === "code" ? 1 : null,
        cover: old && old.lastModified === meta.lastModified ? old.cover : null,
        coverChecked: false,
      };
      if (old) {
        updated++;
        toClearIndex.push(id);
      } else {
        added++;
        setBookFolder(id, root.folders[file.dir] || root.folderId);
      }
      toPut.push(record);
    }
  }
  if (toClearIndex.length) await Promise.all(toClearIndex.map((id) => deleteTextIndex(id).catch(() => {})));
  if (toPut.length) await dbPutMany(toPut);
  // Lo que ya no está en el ordenador sale de la biblioteca; sus notas se
  // conservan por si el archivo vuelve.
  const removedIds = [...existing.keys()];
  if (removedIds.length) await dbDeleteMany(removedIds);
  root.scannedAt = Date.now();
  await saveLinkedRoots();
  return { added, updated, removed: removedIds.length, total: files.length, truncated };
}
async function linkComputerFolder() {
  if (!linkedFoldersSupported()) return toast("Vincular carpetas del ordenador solo funciona en Chrome o Edge de ordenador", 4200);
  let handle;
  try {
    handle = await window.showDirectoryPicker({ id: "paper-linked", mode: "read" });
  } catch (error) {
    if (error?.name !== "AbortError") toast("No se pudo abrir la carpeta");
    return;
  }
  for (const root of linkedRoots.values()) {
    if (await root.handle.isSameEntry?.(handle)) {
      toast(`«${handle.name}» ya está vinculada; se actualiza`);
      return refreshLinkedRoot(root.id);
    }
  }
  const root = { id: `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: handle.name, handle, folders: {}, scannedAt: 0 };
  linkedRoots.set(root.id, root);
  linkedRootsVersion++;
  linkedPermission.set(root.id, "granted");
  linkedPermissionCheckedAt.set(root.id, Date.now());
  showLoader(true, `Leyendo «${handle.name}»…`, "Buscando PDF, EPUB, HTML, Markdown y código en todas las subcarpetas");
  try {
    const result = await syncLinkedRoot(root);
    if (!result?.total) {
      toast(`«${handle.name}» no tiene documentos compatibles`);
    } else {
      toast(`«${handle.name}» vinculada: ${result.total} documento${result.total === 1 ? "" : "s"}${result.truncated ? ` (se han leído los primeros ${LINKED_MAX_FILES})` : ""}`, 3600);
    }
    if (!$("libraryPanel").hidden && root.folderId) openLibraryFolder(root.folderId);
    else renderLibrary();
  } catch (error) {
    console.error(error);
    linkedRoots.delete(root.id);
    linkedRootsVersion++;
    await saveLinkedRoots().catch(() => {});
    toast("No se pudo leer la carpeta");
  } finally {
    showLoader(false);
  }
}
async function refreshLinkedRoot(rootId, { quiet = false, interactive = true } = {}) {
  const root = linkedRoots.get(rootId);
  if (!root) return;
  if (!(await linkedRootGranted(rootId, { interactive, force: true }))) {
    if (!quiet) toast(`Sin permiso para leer «${root.name}»`);
    renderLibrary();
    return;
  }
  if (!quiet) showLoader(true, `Actualizando «${root.name}»…`, "Buscando documentos nuevos, cambiados o borrados");
  let changed = false;
  try {
    const result = await syncLinkedRoot(root, { quiet });
    changed = Boolean(result && (result.added || result.updated || result.removed));
    if (!quiet && result) {
      const parts = [result.added && `${result.added} nuevo${result.added === 1 ? "" : "s"}`, result.updated && `${result.updated} cambiado${result.updated === 1 ? "" : "s"}`, result.removed && `${result.removed} ya no está${result.removed === 1 ? "" : "n"}`].filter(Boolean);
      toast(parts.length ? `«${root.name}»: ${parts.join(", ")}` : `«${root.name}» está al día`);
    }
  } catch (error) {
    console.warn("No se pudo actualizar la carpeta vinculada", error);
    if (!quiet) toast(`No se pudo leer «${root.name}»`);
  } finally {
    if (!quiet) showLoader(false);
    if (changed || !quiet) {
      renderLibrary();
      renderFolderFiles();
    }
  }
}
// Al arrancar y al abrir la biblioteca, las carpetas con permiso se ponen al
// día en segundo plano (como mucho una vez por minuto).
async function refreshLinkedRoots({ quiet = true } = {}) {
  for (const root of linkedRoots.values()) {
    if (Date.now() - (root.scannedAt || 0) < 60_000) continue;
    if (await linkedRootGranted(root.id)) await refreshLinkedRoot(root.id, { quiet, interactive: false });
  }
}
async function unlinkComputerFolder(rootId) {
  const root = linkedRoots.get(rootId);
  if (!root) return;
  if (!confirm(`¿Quitar «${root.name}» de la biblioteca?\n\nLos archivos de tu ordenador no se tocan. Las notas y anotaciones se conservan por si la vuelves a vincular.`)) return;
  const records = (await dbAll()).filter((record) => record.linked?.root === rootId);
  await dbDeleteMany(records.map((record) => record.id));
  if (records.some((record) => record.id === currentBook?.id)) {
    resetRenderEngine();
    pdfDoc = null;
    currentBook = null;
    showEmpty();
  }
  saveLibraryFolders(getJSON("paper.folders", []).filter((folder) => folder.linked !== rootId));
  linkedRoots.delete(rootId);
  linkedRootsVersion++;
  linkedPermission.delete(rootId);
  linkedPermissionCheckedAt.delete(rootId);
  await saveLinkedRoots();
  if (libraryFolder && !folderById(libraryFolder)) openLibraryFolder("");
  else renderLibrary();
  toast(`«${root.name}» ya no está vinculada`);
}
// Ruta: con muchos niveles se abrevia («Biblioteca › … › ECO › Tema 1»); el
// «…» despliega los niveles ocultos.
function libraryCrumbs(path, crumb, folder) {
  const sep = '<span class="lib-crumb-sep" aria-hidden="true">›</span>';
  const all = [crumb("", "Biblioteca", !folder), ...path.map((item, index) => crumb(item.id, item.name, index === path.length - 1))];
  if (path.length <= 3) return all.join(sep);
  const hidden = path.slice(0, -2);
  return [all[0], `<button type="button" class="lib-crumb lib-crumb-more" data-crumbs-more="${escapeHtml(hidden.map((item) => item.id).join(","))}" title="${escapeHtml(hidden.map((item) => item.name).join(" › "))}" aria-label="Más carpetas: ${escapeHtml(hidden.map((item) => item.name).join(", "))}">…</button>`, ...all.slice(-2)].join(sep);
}
// Lado derecho de la ruta, dentro de una carpeta: en las del ordenador, su
// estado («En tu ordenador · hace 3 min», que al pulsarlo actualiza) y, en
// todas, «⋯» con lo que se puede hacer con la carpeta.
function linkedPathActions(folder, folders = libraryFolders()) {
  if (!folder) return "";
  const linked = folders.find((item) => item.id === folder)?.linked;
  const root = linked ? linkedRoots.get(linked) : null;
  const chip = root
    ? `<button type="button" class="lib-path-chip" data-link-refresh="${escapeHtml(root.id)}" title="Buscar documentos nuevos, cambiados o borrados en «${escapeHtml(root.name)}»">${iconSvg("link")}<span>En tu ordenador${root.scannedAt ? ` · ${escapeHtml(relativeTime(root.scannedAt))}` : ""}</span>${iconSvg("rotate")}</button>`
    : "";
  return `<span class="lib-path-actions">${chip}<button type="button" class="lib-path-more" data-folder-menu="${escapeHtml(folder)}" aria-label="Opciones de esta carpeta" title="Opciones de esta carpeta">${iconSvg("more")}<span>Carpeta</span></button></span>`;
}
// Elegir qué carpeta desvincular (si hay varias).
async function chooseUnlink() {
  const roots = [...linkedRoots.values()];
  if (!roots.length) return toast("No hay carpetas del ordenador vinculadas");
  const id = roots.length === 1 ? roots[0].id : await chooseOption({ title: "Desvincular carpeta", text: "Sale de la biblioteca; los archivos del ordenador no se tocan.", options: roots.map((root) => ({ id: root.id, label: root.name, hint: root.scannedAt ? `Actualizada ${relativeTime(root.scannedAt)}` : "" })) });
  if (id) unlinkComputerFolder(id);
}
// Raíces vinculadas que necesitan que se vuelva a dar permiso (aviso en la biblioteca).
function linkedRootsNeedingPermission() {
  return [...linkedRoots.values()].filter((root) => linkedPermission.get(root.id) && linkedPermission.get(root.id) !== "granted");
}
function renderLinkedNotice() {
  const notice = $("libraryNotice");
  if (!notice) return;
  const pending = linkedRootsNeedingPermission();
  notice.hidden = !pending.length;
  notice.innerHTML = pending.length
    ? `<span class="lib-notice-icon">${iconSvg("link")}</span><span class="lib-notice-text"><strong>${pending.length === 1 ? `«${escapeHtml(pending[0].name)}»` : `${pending.length} carpetas del ordenador`}</strong> ${pending.length === 1 ? "necesita" : "necesitan"} permiso para leerse de nuevo. El navegador lo pide al volver a abrir la app.</span>${pending.map((root) => `<button type="button" class="lib-notice-btn" data-link-grant="${escapeHtml(root.id)}">Dar acceso${pending.length > 1 ? ` a «${escapeHtml(root.name)}»` : ""}</button>`).join("")}`
    : "";
}

// ---- Migración: de ids por nombre a ids por contenido ----
// Las versiones anteriores identificaban cada PDF por nombre, tamaño y fecha.
// Al arrancar, cada documento antiguo pasa a su huella SHA-256 junto con todos
// sus datos. Si dos entradas resultan ser el mismo PDF, sus notas se combinan.
async function dbReplaceRecord(oldId, record) {
  const tx = db.transaction(STORE, "readwrite");
  const objects = tx.objectStore(STORE);
  objects.put(record);
  if (oldId !== record.id) objects.delete(oldId);
  await idbDone(tx);
}
function moveDocumentData(oldId, newId) {
  const oldPrefix = `paper.${oldId}.`,
    newPrefix = `paper.${newId}.`;
  const now = Date.now();
  const entries = [];
  for (const k of kv.keys(oldPrefix)) {
    const target = newPrefix + k.slice(oldPrefix.length);
    const incoming = kv.getItem(k);
    const existing = kv.getItem(target);
    entries.push([target, existing === null ? incoming : mergeValue(target, undefined, existing, incoming), now], [k, null, now]);
  }
  return kv.applyEntries(entries).length;
}
async function migrateLegacyDocumentIds() {
  if (!db || !globalThis.crypto?.subtle) return 0;
  // En bibliotecas ya migradas basta leer las claves, sin clonar todos los
  // registros con sus PDF y portadas en cada arranque.
  const ids = await idbRequest(db.transaction(STORE).objectStore(STORE).getAllKeys());
  const legacyIds = ids.filter((id) => !isContentId(id) && !isLinkedId(id));
  if (!legacyIds.length) return 0;
  const legacy = (await Promise.all(legacyIds.map(dbGet))).filter((record) => record?.blob);
  showLoader(true, "Actualizando la biblioteca…", "Identificando cada documento por su contenido");
  let migrated = 0;
  try {
    for (const [index, record] of legacy.entries()) {
      $("loaderText").textContent = `${record.name} · ${index + 1}/${legacy.length}`;
      try {
        const id = await contentId(await record.blob.arrayBuffer());
        const existing = await dbGet(id);
        // Primero los datos (una sola transacción) y después el registro: si
        // algo se interrumpe, la migración se repite sin perder nada.
        moveDocumentData(record.id, id);
        await kv.flush();
        const merged = existing
          ? { ...record, ...existing, id, addedAt: Math.min(existing.addedAt || Date.now(), record.addedAt || Date.now()), openedAt: Math.max(existing.openedAt || 0, record.openedAt || 0) }
          : { ...record, id, size: record.size || record.blob.size };
        await dbReplaceRecord(record.id, merged);
        await deleteTextIndex(record.id);
        migrated++;
      } catch (error) {
        console.warn("No se pudo actualizar el documento", record.name, error);
      }
    }
  } finally {
    showLoader(false);
  }
  return migrated;
}

// ---- Almacenamiento persistente ----
// Sin este permiso el navegador puede borrar la biblioteca cuando necesita
// espacio (Safari, además, a los 7 días sin uso si la app no está instalada).
let persistRequested = false;
async function requestPersistentStorage() {
  if (persistRequested || !navigator.storage?.persist) return false;
  persistRequested = true;
  try {
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}
async function storageStatus() {
  let persisted = false,
    estimate = null;
  try {
    persisted = Boolean(await navigator.storage?.persisted?.());
  } catch {}
  try {
    estimate = await navigator.storage?.estimate?.();
  } catch {}
  return { supported: Boolean(navigator.storage?.persist), persisted, usage: estimate?.usage || 0, quota: estimate?.quota || 0 };
}
function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(value < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(value / 1024 ** 3).toFixed(1)} GB`;
}

// ---- Copia de seguridad completa ----
// Un único archivo .paperbackup con la biblioteca (opcionalmente sin los PDFs),
// todas las notas, anotaciones, tarjetas y ajustes. Puede cifrarse con una
// contraseña. Restaurar combina: no borra nada de lo que ya tengas.
const DEVICE_ONLY_KEYS = /^paper\.(signature|split-doc|library-folder|notes-window|assistant-window|ink-position|assistant-bubble|tts-[\w-]+|notes-minimized|footer-minimized|design-version|last-backup-at|split-width|dock-[\w-]+|sidebar-[\w-]+|ai-profile|ai-server|ai-bridge|room\..+|ai-webllm-consent|ai-vision-consent|sync-[\w-]+|__[\w-]+)$/;
async function exportFullBackup({ includeFiles = true, passphrase = "" } = {}) {
  if (!db) return toast("El almacenamiento local no está disponible");
  await kv.flush().catch(() => {});
  showLoader(true, "Preparando la copia…", includeFiles ? "Documentos, notas y ajustes" : "Notas y ajustes");
  try {
    // Los documentos de carpetas vinculadas viven en el ordenador: no entran
    // en la copia (sus notas sí, con el resto de ajustes).
    const records = (await dbAll()).filter((record) => !record.handle);
    const files = [];
    const docs = records.map(({ blob, cover, ...meta }) => {
      const entry = { ...meta };
      if (includeFiles && blob) {
        entry.file = files.length;
        files.push(blob);
      }
      if (includeFiles && cover instanceof Blob) {
        entry.cover = files.length;
        files.push(cover);
      }
      return entry;
    });
    const values = {};
    for (const [k, entry] of Object.entries(kv.snapshot())) if (entry.v !== null && !DEVICE_ONLY_KEYS.test(k)) values[k] = entry.v;
    let blob = createBackupBlob(
      { schema: "paper-backup", version: 1, app: "Paper Reader", createdAt: new Date().toISOString(), includesFiles: includeFiles, docs, kv: values },
      files,
    );
    if (passphrase) {
      $("loaderText").textContent = "Cifrando la copia…";
      blob = await encryptBackupBlob(blob, passphrase);
    }
    const date = new Date().toISOString().slice(0, 10);
    downloadBlob(`paper-reader-${includeFiles ? "copia" : "notas"}-${date}.paperbackup`, blob);
    kv.setItem("paper.last-backup-at", String(Date.now()));
    toast(`Copia creada · ${docs.length} documento${docs.length === 1 ? "" : "s"} · ${formatBytes(blob.size)}`, 3200);
  } catch (error) {
    console.error("No se pudo crear la copia", error);
    toast("No se pudo crear la copia de seguridad", 3200);
  } finally {
    showLoader(false);
  }
}
async function restoreFullBackup(file, passphrase = "") {
  const kind = await backupKind(file);
  if (kind === "unknown") throw new Error("Este archivo no es una copia de Paper Reader");
  if (kind === "encrypted" && !passphrase) {
    const error = new Error("Esta copia está cifrada: escribe su contraseña");
    error.code = "needs-passphrase";
    throw error;
  }
  showLoader(true, "Restaurando la copia…", file.name);
  try {
    const source = kind === "encrypted" ? await decryptBackupBlob(file, passphrase) : file;
    const { manifest, file: fileAt } = await readBackupBlob(source);
    let added = 0,
      missing = 0;
    for (const doc of manifest.docs || []) {
      const { file: fileIndex, cover: coverIndex, ...meta } = doc;
      if (!meta.id || (await dbGet(meta.id))) continue;
      const data = fileIndex !== undefined ? fileAt(fileIndex) : null;
      if (!data) {
        missing++;
        continue;
      }
      $("loaderText").textContent = meta.name || "Documento";
      await dbPut({
        ...meta,
        blob: new Blob([await data.arrayBuffer()], { type: meta.kind === "markdown" ? "text/markdown" : meta.kind === "epub" ? "application/epub+zip" : meta.kind === "html" ? "text/html" : "application/pdf" }),
        cover: coverIndex !== undefined ? new Blob([await fileAt(coverIndex).arrayBuffer()], { type: "image/jpeg" }) : null,
      });
      added++;
    }
    // Notas y ajustes: se combinan con los actuales (unión de anotaciones,
    // tarjetas y marcadores; en lo demás se conserva lo que ya tienes).
    const local = kv.snapshot();
    const now = Date.now();
    const entries = [];
    for (const [k, value] of Object.entries(manifest.kv || {})) {
      if (DEVICE_ONLY_KEYS.test(k) || typeof value !== "string") continue;
      const current = local[k]?.v ?? null;
      const merged = current === null ? value : mergeValue(k, undefined, current, value, local[k]?.t || now, 0);
      if (merged !== current) entries.push([k, merged, now]);
    }
    const changed = kv.applyEntries(entries).length;
    await kv.flush();
    requestPersistentStorage();
    return { added, missing, changed, docs: (manifest.docs || []).length };
  } finally {
    showLoader(false);
  }
}
function downloadBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// ---- Ventana «Tus datos»: almacenamiento, copias y sincronización ----
let pendingRestoreFile = null;
async function renderDataPanel() {
  const body = $("dataBody");
  const [status, records] = await Promise.all([storageStatus(), dbAll().catch(() => [])]);
  const last = Number(kv.getItem("paper.last-backup-at")) || 0;
  const encrypt = $("backupEncrypt")?.checked || false;
  body.innerHTML = `<section class="data-card">
    <div class="data-card-head"><strong>Almacenamiento en este dispositivo</strong><span class="data-pill ${status.persisted ? "is-ok" : "is-warn"}">${status.persisted ? "Protegido" : "Sin proteger"}</span></div>
    <p>${records.length} documento${records.length === 1 ? "" : "s"} · ${formatBytes(status.usage)} en uso${status.quota ? ` de ${formatBytes(status.quota)} disponibles` : ""}${kv.mode === "local" ? " · <b>modo de reserva</b> (IndexedDB no disponible)" : ""}.</p>
    <p class="data-hint">${status.persisted ? "El navegador no borrará tu biblioteca para liberar espacio." : status.supported ? "El navegador podría borrar la biblioteca si se queda sin espacio. Protégela, instala la app o haz copias." : "Este navegador no permite proteger el almacenamiento: haz copias de seguridad de vez en cuando."}</p>
    ${!status.persisted && status.supported ? '<div class="data-actions"><button class="btn" data-data="persist">Proteger almacenamiento</button></div>' : ""}
  </section>
  <section class="data-card">
    <div class="data-card-head"><strong>Copia de seguridad</strong><span class="data-meta">${last ? `Última: ${relativeTime(last)}` : "Aún no has hecho ninguna"}</span></div>
    <p>Un solo archivo con todo: documentos, anotaciones, notas, tarjetas, progreso y ajustes.</p>
    <label class="data-check"><input type="checkbox" id="backupEncrypt"${encrypt ? " checked" : ""}> Cifrar con una contraseña</label>
    <input class="field data-pass" id="backupPassphrase" type="password" placeholder="Contraseña (mínimo 8 caracteres)" autocomplete="new-password"${encrypt ? "" : " hidden"}>
    <div class="data-actions"><button class="btn primary-action" data-data="backup-full">Copia completa</button><button class="btn" data-data="backup-notes">Solo notas y ajustes</button></div>
    <p class="data-hint">La copia «solo notas» ocupa muy poco: al volver a añadir los mismos PDFs, sus notas aparecen solas.</p>
  </section>
  <section class="data-card">
    <div class="data-card-head"><strong>Restaurar</strong></div>
    <p>Combina una copia con lo que ya tienes. No se borra nada: las anotaciones y tarjetas se suman y, si hay dos versiones de un ajuste, se conserva la tuya.</p>
    <input class="field data-pass" id="restorePassphrase" type="password" placeholder="Contraseña de la copia" autocomplete="current-password"${pendingRestoreFile ? "" : " hidden"}>
    <div class="data-actions"><label class="btn" for="restoreInput">Elegir copia…</label><input id="restoreInput" type="file" accept=".paperbackup,application/x-paper-backup,application/octet-stream" hidden>${pendingRestoreFile ? `<button class="btn primary-action" data-data="restore">Restaurar «${escapeHtml(pendingRestoreFile.name)}»</button>` : ""}</div>
  </section>
  ${syncSectionHtml()}`;
}
function openDataPanel() {
  $("dataPanel").hidden = false;
  renderDataPanel().then(() => $("dataPanel").querySelector(".study-card").focus());
}
function closeDataPanel() {
  $("dataPanel").hidden = true;
  pendingRestoreFile = null;
}
async function runRestore(file) {
  try {
    const result = await restoreFullBackup(file, $("restorePassphrase")?.value || "");
    pendingRestoreFile = null;
    const parts = [
      result.added ? `${result.added} documento${result.added === 1 ? "" : "s"} añadido${result.added === 1 ? "" : "s"}` : "",
      result.changed ? `${result.changed} dato${result.changed === 1 ? "" : "s"} combinado${result.changed === 1 ? "" : "s"}` : "",
      result.missing ? `${result.missing} sin PDF (sus notas aparecerán al añadirlo)` : "",
    ].filter(Boolean);
    toast(parts.length ? `Copia restaurada · ${parts.join(" · ")}` : "La copia no contenía nada nuevo", 4200);
    await renderLibrary();
    if (currentBook) await openStored(currentBook.id);
    else {
      const [latest] = (await dbAll()).sort((a, b) => bookOpenedAt(b) - bookOpenedAt(a));
      if (latest) await openStored(latest.id, { record: latest });
    }
  } catch (error) {
    if (error.code === "needs-passphrase") {
      pendingRestoreFile = file;
      toast(error.message, 3200);
    } else {
      console.error("No se pudo restaurar", error);
      toast(error.message || "No se pudo restaurar la copia", 3600);
      if (/contraseña/i.test(error.message)) pendingRestoreFile = file;
    }
  }
  if (!$("dataPanel").hidden) await renderDataPanel();
  if (pendingRestoreFile) $("restorePassphrase")?.focus();
}
function bindDataPanel() {

  $("closeData").onclick = closeDataPanel;
  const panel = $("dataPanel");
  panel.addEventListener("pointerdown", (event) => {
    if (event.target === panel) closeDataPanel();
  });
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      closeDataPanel();
    }
  });
  panel.addEventListener("change", (event) => {
    if (event.target.id === "backupEncrypt") {
      $("backupPassphrase").hidden = !event.target.checked;
      if (event.target.checked) $("backupPassphrase").focus();
    } else if (event.target.id === "restoreInput") {
      const [file] = event.target.files || [];
      event.target.value = "";
      if (file) runRestore(file);
    }
  });
  panel.addEventListener("click", async (event) => {
    const action = event.target.closest("[data-data]")?.dataset.data;
    if (!action) return;
    if (action === "persist") {
      persistRequested = false;
      const granted = await requestPersistentStorage();
      toast(granted ? "Almacenamiento protegido" : "El navegador no lo ha permitido. Instalar la app suele ayudar.", 3600);
      renderDataPanel();
    } else if (action === "backup-full" || action === "backup-notes") {
      const encrypt = $("backupEncrypt").checked;
      const passphrase = $("backupPassphrase").value;
      if (encrypt && passphrase.length < 8) {
        toast("La contraseña debe tener al menos 8 caracteres");
        $("backupPassphrase").focus();
        return;
      }
      await exportFullBackup({ includeFiles: action === "backup-full", passphrase: encrypt ? passphrase : "" });
      renderDataPanel();
    } else if (action === "restore" && pendingRestoreFile) {
      runRestore(pendingRestoreFile);
    } else {
      handleSyncAction(action);
    }
  });
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.id === "restorePassphrase" && pendingRestoreFile) runRestore(pendingRestoreFile);
    if (event.key === "Enter" && event.target.id === "syncPassphrase") handleSyncAction(syncState.needsPassphrase || pendingSyncRoot ? "sync-unlock" : "sync-setup");
  });
}

// ---- Sincronización entre dispositivos (ver sync.js) ----
const syncState = { configured: false, folderName: "", encrypted: false, needsPassphrase: false, permission: "", running: false, progress: "", lastSync: 0, lastSummary: null, error: "" };
let syncRoot = null,
  syncKey = null,
  pendingSyncRoot = null;
function metaGet(k) {
  if (!db) return Promise.resolve(null);
  return idbRequest(db.transaction("meta").objectStore("meta").get(k)).catch(() => null);
}
async function metaSet(k, value) {
  const tx = db.transaction("meta", "readwrite");
  tx.objectStore("meta").put(value, k);
  await idbDone(tx);
}
async function metaDelete(k) {
  const tx = db.transaction("meta", "readwrite");
  tx.objectStore("meta").delete(k);
  await idbDone(tx);
}
async function loadSyncConfig() {
  if (!db || !folderSyncSupported()) return;
  const config = await metaGet("sync-config");
  syncRoot = config?.root || null;
  syncState.configured = Boolean(syncRoot);
  if (!syncRoot) return;
  syncState.folderName = syncRoot.name;
  syncState.encrypted = Boolean(config.encrypted);
  syncKey = config.encrypted ? await metaGet("sync-key") : null;
  syncState.needsPassphrase = syncState.encrypted && !syncKey;
  syncState.lastSync = Number(kv.getItem("paper.sync-last")) || 0;
  syncState.permission = await syncRoot.queryPermission({ mode: "readwrite" }).catch(() => "denied");
}
const syncAdapter = {
  listDocs: async () => (await dbAll()).filter((record) => record.blob && !record.handle).map(({ blob, cover, ...meta }) => ({ ...meta, size: meta.size || blob.size })),
  readDoc: async (id) => (await dbGet(id))?.blob || null,
  addDoc: async (meta, blob) => {
    if (!(await dbGet(meta.id))) await dbPut({ ...meta, blob });
  },
  deleteDoc: (id) => removeBook(id, { quiet: true }),
  kvSnapshot: () => kv.snapshot(),
  applyKv: async (entries) => {
    kv.applyEntries(entries);
    await kv.flush();
  },
  loadBase: () => metaGet("sync-base"),
  saveBase: (base) => metaSet("sync-base", base),
  confirmDeletions: async (docs) =>
    confirm(`La sincronización eliminaría ${docs.length} documento${docs.length === 1 ? "" : "s"} de este dispositivo porque se borraron en otro:\n\n${docs.slice(0, 8).map((doc) => `• ${libraryDisplayName(doc.name)}`).join("\n")}${docs.length > 8 ? "\n…" : ""}\n\n¿Eliminarlos? (Cancelar los conserva y los vuelve a subir.)`),
  filterKey: (k) => k.startsWith("paper.") && !DEVICE_ONLY_KEYS.test(k),
};
function syncSummaryText(summary) {
  if (!summary) return "";
  const parts = [
    summary.uploaded && `${summary.uploaded} subido${summary.uploaded === 1 ? "" : "s"}`,
    summary.downloaded && `${summary.downloaded} recibido${summary.downloaded === 1 ? "" : "s"}`,
    summary.deletedLocal + summary.deletedRemote && `${summary.deletedLocal + summary.deletedRemote} eliminado${summary.deletedLocal + summary.deletedRemote === 1 ? "" : "s"}`,
    summary.notesIn && `${summary.notesIn} cambio${summary.notesIn === 1 ? "" : "s"} de notas recibido${summary.notesIn === 1 ? "" : "s"}`,
    summary.missing && `${summary.missing} documento${summary.missing === 1 ? "" : "s"} aún llegando desde la nube`,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Todo estaba al día";
}
function syncSectionHtml() {
  const head = (pill = "", pillClass = "") => `<div class="data-card-head"><strong>Sincronizar entre dispositivos</strong>${pill ? `<span class="data-pill ${pillClass}">${pill}</span>` : ""}</div>`;
  if (!folderSyncSupported())
    return `<section class="data-card">${head("No disponible aquí")}<p>La sincronización por carpeta necesita Chrome o Edge de escritorio. En este dispositivo puedes llevarte tus datos con «Copia completa» y «Restaurar».</p></section>`;
  const passField = `<input class="field data-pass" id="syncPassphrase" type="password" placeholder="Contraseña de sincronización" autocomplete="current-password">`;
  if (!syncState.configured && !pendingSyncRoot)
    return `<section class="data-card">${head()}<p>Elige una carpeta que tu nube ya sincronice (Dropbox, Google Drive, OneDrive, iCloud Drive…). Paper Reader guardará allí tu biblioteca y tus notas y las combinará con las de tus otros dispositivos. Nada pasa por servidores de Paper Reader.</p><label class="data-check"><input type="checkbox" id="syncEncrypt" checked> Cifrar de extremo a extremo (recomendado)</label>${passField.replace('autocomplete="current-password"', 'autocomplete="new-password"')}<div class="data-actions"><button class="btn primary-action" data-data="sync-setup">Elegir carpeta…</button></div><p class="data-hint">Usa la misma carpeta y la misma contraseña en todos tus dispositivos. Si la olvidas, no se puede recuperar.</p></section>`;
  if (syncState.needsPassphrase || pendingSyncRoot)
    return `<section class="data-card">${head("Bloqueada", "is-warn")}<p>La carpeta ${escapeHtml((pendingSyncRoot || syncRoot)?.name || "")} está cifrada. Escribe la contraseña de sincronización para usarla en este dispositivo.</p>${passField}<div class="data-actions"><button class="btn primary-action" data-data="sync-unlock">Desbloquear</button><button class="btn" data-data="sync-stop">Cancelar</button></div></section>`;
  const status = syncState.running
    ? escapeHtml(syncState.progress || "Sincronizando…")
    : syncState.error
      ? `<span class="data-error">${escapeHtml(syncState.error)}</span>`
      : syncState.lastSync
        ? `Última sincronización ${relativeTime(syncState.lastSync)}${syncState.lastSummary ? ` · ${escapeHtml(syncSummaryText(syncState.lastSummary))}` : ""}`
        : "Aún no se ha sincronizado";
  const permissionNote = syncState.permission !== "granted" ? '<p class="data-hint">El navegador necesita que vuelvas a autorizar el acceso a la carpeta: pulsa «Sincronizar ahora».</p>' : "";
  return `<section class="data-card">${head(syncState.running ? "Sincronizando…" : syncState.encrypted ? "Cifrada" : "Sin cifrar", syncState.running ? "" : syncState.encrypted ? "is-ok" : "")}<p>Carpeta <b>${escapeHtml(syncState.folderName)}</b> › Paper Reader. Se sincroniza al abrir la app y cada pocos minutos.</p><p class="data-status" id="syncStatus">${status}</p>${permissionNote}<div class="data-actions"><button class="btn primary-action" data-data="sync-now"${syncState.running ? " disabled" : ""}>Sincronizar ahora</button><button class="btn" data-data="sync-stop"${syncState.running ? " disabled" : ""}>Dejar de sincronizar</button></div></section>`;
}
function refreshDataPanel() {
  if (!$("dataPanel").hidden) renderDataPanel();
}
function refreshCurrentDocumentData() {
  if (!currentBook) return;
  renderAnnotations();
  renderAnnotationList();
  renderBookmarks();
  updateBookmarkButton();
  updateStudyLaunch();
  if (!$("notebookPanel").hidden && !$("notebookPanel").contains(document.activeElement)) renderNotebook();
}
async function runSync({ interactive = false } = {}) {
  if (syncState.running || !syncRoot || syncState.needsPassphrase) return null;
  let permission = await syncRoot.queryPermission({ mode: "readwrite" }).catch(() => "denied");
  if (permission !== "granted" && interactive) permission = await syncRoot.requestPermission({ mode: "readwrite" }).catch(() => "denied");
  syncState.permission = permission;
  if (permission !== "granted") {
    refreshDataPanel();
    if (interactive) toast("Sin permiso para usar la carpeta de sincronización", 3200);
    return null;
  }
  syncState.running = true;
  syncState.error = "";
  syncState.progress = "";
  refreshDataPanel();
  try {
    flushNotebook();
    await kv.flush();
    const dir = await syncRoot.getDirectoryHandle("Paper Reader", { create: true });
    const summary = await syncFolder({
      dir,
      key: syncKey,
      adapter: syncAdapter,
      onProgress: (text) => {
        syncState.progress = text;
        const status = $("syncStatus");
        if (status) status.textContent = text;
      },
    });
    syncState.lastSync = Date.now();
    syncState.lastSummary = summary;
    kv.setItem("paper.sync-last", String(syncState.lastSync));
    if (summary.downloaded || summary.deletedLocal || summary.uploaded) renderLibrary();
    if (summary.notesIn) refreshCurrentDocumentData();
    if (interactive) toast(`Sincronizado · ${syncSummaryText(summary)}`, 3600);
    return summary;
  } catch (error) {
    console.error("La sincronización falló", error);
    syncState.error = error?.name === "NotAllowedError" ? "El navegador ha retirado el permiso de la carpeta" : error.message || "La sincronización falló";
    if (interactive) toast(syncState.error, 4000);
    return null;
  } finally {
    syncState.running = false;
    refreshDataPanel();
  }
}
async function handleSyncAction(action) {
  const passphrase = $("syncPassphrase")?.value || "";
  if (action === "sync-setup") {
    const encrypt = $("syncEncrypt")?.checked;
    if (encrypt && passphrase.length < 8) {
      toast("Escribe una contraseña de al menos 8 caracteres");
      $("syncPassphrase")?.focus();
      return;
    }
    let root;
    try {
      root = await window.showDirectoryPicker({ id: "paper-sync", mode: "readwrite" });
    } catch {
      return;
    }
    await connectSyncFolder(root, encrypt ? passphrase : "", { wantedEncryption: encrypt });
  } else if (action === "sync-unlock") {
    const root = pendingSyncRoot || syncRoot;
    if (!root) return;
    if (!passphrase) return $("syncPassphrase")?.focus();
    await connectSyncFolder(root, passphrase);
  } else if (action === "sync-now") {
    await runSync({ interactive: true });
  } else if (action === "sync-stop") {
    if (syncState.configured && !confirm("¿Dejar de sincronizar este dispositivo? Tus datos locales y la carpeta se quedan como están.")) return;
    pendingSyncRoot = null;
    await Promise.all(["sync-config", "sync-key", "sync-base"].map((k) => metaDelete(k).catch(() => {})));
    Object.assign(syncState, { configured: false, folderName: "", encrypted: false, needsPassphrase: false, lastSummary: null, error: "" });
    syncRoot = null;
    syncKey = null;
    refreshDataPanel();
  }
}
async function connectSyncFolder(root, passphrase, { wantedEncryption = false } = {}) {
  try {
    const permission = root.requestPermission ? await root.requestPermission({ mode: "readwrite" }).catch(() => "denied") : "granted";
    if (permission !== "granted") throw new Error("Sin permiso para escribir en esa carpeta");
    const opened = await openSyncFolder(root, passphrase);
    const previous = await metaGet("sync-config");
    await metaSet("sync-config", { root, encrypted: opened.encrypted });
    if (opened.key) await metaSet("sync-key", opened.key);
    else await metaDelete("sync-key");
    // Otra carpeta = otro historial: sin base, la primera vez solo se suma.
    if (!previous?.root || !(await previous.root.isSameEntry?.(root))) await metaDelete("sync-base");
    pendingSyncRoot = null;
    await loadSyncConfig();
    if (wantedEncryption && !opened.encrypted && !opened.created) toast("Esa carpeta ya se usaba sin cifrar y se mantiene así", 4000);
    await runSync({ interactive: true });
  } catch (error) {
    if (error.code === "needs-passphrase" || error.code === "bad-passphrase") {
      pendingSyncRoot = root;
      toast(error.message, 3600);
    } else {
      console.error("No se pudo preparar la carpeta", error);
      toast(error.message || "No se pudo usar esa carpeta", 3600);
    }
    refreshDataPanel();
    if (pendingSyncRoot) requestAnimationFrame(() => $("syncPassphrase")?.focus());
  }
}
function startBackgroundSync() {
  loadSyncConfig()
    .then(() => {
      if (syncState.configured && syncState.permission === "granted") runSync();
    })
    .catch((error) => console.warn("No se pudo leer la configuración de sincronización", error));
  setInterval(() => {
    if (document.visibilityState === "visible" && syncState.configured && syncState.permission === "granted") runSync();
  }, 5 * 60_000);
}

// ---- Biblioteca -------------------------------------------------------------
let libraryFilter = kv.getItem("paper.library-filter") || "all";
// Portadas: una URL por documento que se reutiliza entre redibujados (antes
// se creaban nuevas en cada uno y la cuadrícula entera se sustituía).
const libraryCoverCache = new Map();
function libraryCoverUrl(book) {
  if (!(book.cover instanceof Blob)) return "";
  const cached = libraryCoverCache.get(book.id);
  if (cached && cached.size === book.cover.size && cached.type === book.cover.type) return cached.url;
  if (cached) URL.revokeObjectURL(cached.url);
  const url = URL.createObjectURL(book.cover);
  libraryCoverCache.set(book.id, { url, size: book.cover.size, type: book.cover.type });
  return url;
}
// Solo se toca el DOM si el contenido cambia: un redibujado entre el toque y
// el final del toque hacía que el clic se perdiera o cayera en otra tarjeta.
const renderedHtml = new WeakMap();
function setHtml(element, html) {
  if (renderedHtml.get(element) === html) return;
  renderedHtml.set(element, html);
  element.innerHTML = html;
}
let libraryCoverQueue = Promise.resolve();
const libraryCoverPending = new Set();
function libraryDisplayName(name) {
  const raw = String(name || "Documento");
  // Los archivos de código conservan su nombre exacto (simula_car.c): ahí el
  // guion bajo forma parte del nombre y la extensión dice qué es.
  if (/\.[a-z0-9]+$/i.test(raw) && !/\.(pdf|md|markdown|epub|html?|xhtml)$/i.test(raw)) return raw.trim();
  return raw.replace(/\.(pdf|md|markdown|epub|html?|xhtml)$/i, "").replace(/[_]+/g, " ").replace(/\s{2,}/g, " ").trim();
}
function relativeTime(timestamp) {
  if (!timestamp) return "";
  const minutes = Math.round((Date.now() - timestamp) / 60000);
  if (minutes < 1) return "ahora mismo";
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.round(hours / 24);
  if (days === 1) return "ayer";
  if (days < 7) return `hace ${days} días`;
  return new Date(timestamp).toLocaleDateString("es", { day: "numeric", month: "short", year: new Date(timestamp).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}
function libraryStatus(book, stats) {
  // Estar en la última página solo cuenta como terminado si hay algo más que
  // leer antes o si se ha leído un rato (un Markdown o un PDF de una página
  // salían «Terminados» nada más abrirlos).
  if (stats.progress >= 100 && (Number(book.pages) > 1 || Number(stats.totalMs || 0) >= 60_000)) return "done";
  if (stats.page <= 1 && Number(stats.totalMs || 0) < 5000) return "new";
  return "reading";
}
// Portada real: la primera página del PDF, guardada con el documento.
function canvasToCoverBlob(sourceCanvas) {
  if (!sourceCanvas?.width || !sourceCanvas.height) return Promise.resolve(null);
  const width = Math.min(360, sourceCanvas.width);
  const height = Math.max(1, Math.round((sourceCanvas.height / sourceCanvas.width) * width));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(sourceCanvas, 0, 0, width, height);
  return new Promise((resolve) =>
    canvas.toBlob(
      (blob) => {
        canvas.width = 0;
        canvas.height = 0;
        resolve(blob);
      },
      "image/jpeg",
      0.82,
    ),
  );
}
async function renderPdfCover(doc) {
  const page = await doc.getPage(1);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: 360 / base.width });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport, prioridad: "miniatura" }).promise;
  return new Promise((resolve) =>
    canvas.toBlob(
      (blob) => {
        canvas.width = 0;
        canvas.height = 0;
        resolve(blob);
      },
      "image/jpeg",
      0.82,
    ),
  );
}
async function ensureBookCover(rec, doc = null) {
  if (!rec || rec.kind === "markdown" || rec.kind === "html" || rec.cover || libraryCoverPending.has(rec.id)) return;
  if (rec.kind === "epub") return ensureEpubCover(rec);
  libraryCoverPending.add(rec.id);
  libraryCoverQueue = libraryCoverQueue.then(async () => {
    let own = null;
    try {
      if (!doc && $("libraryPanel").hidden) return;
      await whenRenderIdle();
      if (!doc && $("libraryPanel").hidden) return;
      const blob = doc ? null : await recordBlob(rec);
      if (!doc && !blob) return;
      const source = doc || (own = await openPdfBlob(blob));
      // Un formulario XFA no tiene página que fotografiar (se dibuja en HTML):
      // portada propia con su nombre.
      if (isXfaDocument(source)) {
        const fresh = (await dbGet(rec.id)) || rec;
        Object.assign(fresh, { xfa: true, cover: null, coverChecked: true });
        await dbPut(fresh);
        return;
      }
      let cover = null;
      if (doc === pdfDoc && currentBook?.id === rec.id) {
        const singleCanvas = $("pdfCanvas");
        const contCanvas = $("continuousView")?.children[0]?.querySelector("canvas");
        const existingCanvas =
          singleCanvas?.dataset.page === `${rec.id}:1` && singleCanvas.width > 0
            ? singleCanvas
            : contCanvas?.width > 0 && !$("continuousView").hidden && !contCanvas.closest(".cont-page")?.dataset.stale
              ? contCanvas
              : null;
        if (existingCanvas) cover = await canvasToCoverBlob(existingCanvas);
      }
      if (!cover) cover = await renderPdfCover(source);
      if (!cover) return;
      const fresh = (await dbGet(rec.id)) || rec;
      fresh.cover = cover;
      if (!fresh.pages) fresh.pages = source.numPages;
      await dbPut(fresh);
      if (currentBook?.id === rec.id) currentBook.cover = cover;
      const url = libraryCoverUrl({ id: rec.id, cover });
      document.querySelectorAll(`[data-cover-for="${CSS.escape(encodeURIComponent(rec.id))}"]`).forEach((holder) => {
        holder.classList.add("has-image");
        holder.querySelector("img")?.remove();
        holder.insertAdjacentHTML("afterbegin", `<img src="${url}" alt="" loading="lazy">`);
      });
    } catch (error) {
      console.warn("No se pudo generar la portada", error);
    } finally {
      own?.destroy?.();
      libraryCoverPending.delete(rec.id);
    }
  });
  return libraryCoverQueue;
}
async function ensureEpubCover(rec) {
  libraryCoverPending.add(rec.id);
  libraryCoverQueue = libraryCoverQueue.then(async () => {
    try {
      const cover = await epubCoverBlob(rec);
      const fresh = (await dbGet(rec.id)) || rec;
      // Sin imagen de portada se recuerda para no volver a intentarlo.
      fresh.cover = cover || null;
      fresh.coverChecked = true;
      await dbPut(fresh);
      if (!cover) return;
      if (currentBook?.id === rec.id) currentBook.cover = cover;
      const url = libraryCoverUrl({ id: rec.id, cover });
      document.querySelectorAll(`[data-cover-for="${CSS.escape(encodeURIComponent(rec.id))}"]`).forEach((holder) => {
        holder.classList.add("has-image");
        holder.querySelector("img")?.remove();
        holder.insertAdjacentHTML("afterbegin", `<img src="${url}" alt="" loading="lazy">`);
      });
    } catch (error) {
      console.warn("No se pudo leer la portada del EPUB", error);
    } finally {
      libraryCoverPending.delete(rec.id);
    }
  });
  return libraryCoverQueue;
}
function libraryCoverHtml(book, url, large = false) {
  const isMarkdown = book.kind === "markdown";
  const isCode = book.kind === "code";
  const name = bookDisplayTitle(book);
  const pinBadge = !large && isBookPinned(book.id) ? `<span class="lib-pin-badge" aria-hidden="true">${iconSvg("pin")}</span>` : "";
  return `<span class="lib-cover${isMarkdown ? " is-markdown" : ""}${isCode ? " is-code" : ""}${book.kind === "epub" ? " is-epub" : ""}${book.kind === "html" ? " is-html" : ""}${book.xfa ? " is-form" : ""}${url ? " has-image" : ""}${large ? " is-large" : ""}" data-cover-for="${encodeURIComponent(book.id)}">${
    url ? `<img src="${url}" alt="" loading="lazy">` : ""
  }<span class="lib-cover-fallback"><b>${escapeHtml(name.slice(0, 80))}</b></span><span class="lib-badge">${docFormatBadge(book)}</span>${pinBadge}</span>`;
}
// ---- Carpetas de la biblioteca ----
// `paper.folders` guarda la lista de carpetas ({ id, name, parent }) y cada
// documento su carpeta en `paper.<id>.folder`: así se copian y sincronizan con
// el resto de datos, y al borrar un documento su carpeta se olvida sola.
let libraryFolder = kv.getItem("paper.library-folder") || "";
let folderIndexCache = { raw: null, rootsVersion: -1, list: [], byId: new Map(), childrenByParent: new Map() };
function folderIndex() {
  const raw = kv.getItem("paper.folders") || "";
  if (folderIndexCache.raw === raw && folderIndexCache.rootsVersion === linkedRootsVersion) {
    return folderIndexCache;
  }
  let parsed = [];
  if (raw) {
    try {
      const value = JSON.parse(raw);
      if (Array.isArray(value)) parsed = value;
    } catch {}
  }
  const list = parsed.filter((folder) => folder?.id && folder.name && (!folder.linked || linkedRoots.has(folder.linked)));
  const byId = new Map();
  const childrenByParent = new Map();
  for (const folder of list) {
    byId.set(folder.id, folder);
    const parentKey = folder.parent || "";
    let arr = childrenByParent.get(parentKey);
    if (!arr) {
      arr = [];
      childrenByParent.set(parentKey, arr);
    }
    arr.push(folder);
  }
  for (const arr of childrenByParent.values()) {
    arr.sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base", numeric: true }));
  }
  folderIndexCache = { raw, rootsVersion: linkedRootsVersion, list, byId, childrenByParent };
  return folderIndexCache;
}
function libraryFolders() {
  // Las carpetas vinculadas a un ordenador solo se ven en ese dispositivo.
  return folderIndex().list;
}
function saveLibraryFolders(folders) {
  setJSON("paper.folders", folders);
}
function folderById(id) {
  return id ? folderIndex().byId.get(id) || null : null;
}
function bookFolder(id) {
  const folder = kv.getItem(key(id, "folder")) || "";
  return folder && folderIndex().byId.has(folder) ? folder : "";
}
function setBookFolder(id, folder) {
  if (folder) kv.setItem(key(id, "folder"), folder);
  else kv.removeItem(key(id, "folder"));
}
function folderChildren(parent, folders) {
  const idx = folderIndex();
  if (!folders || folders === idx.list) return idx.childrenByParent.get(parent || "") || [];
  return folders.filter((folder) => (folder.parent || "") === (parent || "")).sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base", numeric: true }));
}
// Carpeta y todas las que cuelgan de ella (BFS O(|subárbol|)).
function folderSubtree(id, folders) {
  const idx = folderIndex();
  if (!folders || folders === idx.list) {
    if (!id) return new Set(idx.byId.keys());
    const out = new Set([id]);
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop();
      const kids = idx.childrenByParent.get(cur);
      if (!kids) continue;
      for (const child of kids) {
        if (!out.has(child.id)) {
          out.add(child.id);
          stack.push(child.id);
        }
      }
    }
    return out;
  }
  const out = new Set(id ? [id] : folders.map((folder) => folder.id));
  if (!id) return out;
  let grown = true;
  while (grown) {
    grown = false;
    for (const folder of folders) if (folder.parent && out.has(folder.parent) && !out.has(folder.id)) out.add(folder.id), (grown = true);
  }
  return out;
}
function folderPath(id, folders) {
  const idx = folderIndex();
  const byId = !folders || folders === idx.list ? idx.byId : new Map(folders.map((f) => [f.id, f]));
  const path = [];
  const seen = new Set();
  for (let folder = byId.get(id); folder && !seen.has(folder.id); folder = byId.get(folder.parent)) {
    seen.add(folder.id);
    path.unshift(folder);
  }
  return path;
}
function currentLibraryFolder() {
  if (libraryFolder && !folderById(libraryFolder)) libraryFolder = "";
  return libraryFolder;
}
function openLibraryFolder(id) {
  libraryFolder = id && folderById(id) ? id : "";
  kv.setItem("paper.library-folder", libraryFolder);
  // Al entrar en una carpeta se ve su contenido, no un filtro anterior.
  if ($("librarySearch")) $("librarySearch").value = "";
  libraryFilter = "all";
  renderLibrary();
}
function uniqueFolderName(name, parent, except = "") {
  const taken = new Set(folderChildren(parent).filter((folder) => folder.id !== except).map((folder) => folder.name.toLocaleLowerCase()));
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLocaleLowerCase()); n++) candidate = `${name} (${n})`;
  return candidate;
}
function createFolder(name, parent = "") {
  const now = Date.now();
  const folder = { id: `f-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`, name: uniqueFolderName(name, parent), parent: parent || "", createdAt: now, updatedAt: now };
  saveLibraryFolders([...libraryFolders(), folder]);
  return folder;
}
function renameFolder(id, name) {
  saveLibraryFolders(libraryFolders().map((folder) => (folder.id === id ? { ...folder, name: uniqueFolderName(name, folder.parent, id), updatedAt: Date.now() } : folder)));
}
function moveFolder(id, parent) {
  if (folderSubtree(id).has(parent)) return false;
  saveLibraryFolders(libraryFolders().map((folder) => (folder.id === id ? { ...folder, parent: parent || "", name: uniqueFolderName(folder.name, parent, id), updatedAt: Date.now() } : folder)));
  return true;
}
// Al eliminar una carpeta no se borra ningún documento: su contenido
// (documentos y subcarpetas) pasa a la carpeta que la contenía.
async function deleteFolder(id) {
  const folder = folderById(id);
  if (!folder) return;
  const books = await dbAll();
  const inside = books.filter((book) => bookFolder(book.id) === id);
  const subfolders = folderChildren(id);
  const where = folder.parent ? `«${folderById(folder.parent)?.name}»` : "la biblioteca";
  const contents = [inside.length ? `${inside.length} documento${inside.length === 1 ? "" : "s"}` : "", subfolders.length ? `${subfolders.length} subcarpeta${subfolders.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" y ");
  if (contents && !confirm(`¿Eliminar la carpeta «${folder.name}»? Sus ${contents} pasan a ${where}; no se borra ningún documento.`)) return;
  inside.forEach((book) => setBookFolder(book.id, folder.parent));
  saveLibraryFolders(libraryFolders().filter((item) => item.id !== id).map((item) => (item.parent === id ? { ...item, parent: folder.parent || "", updatedAt: Date.now() } : item)));
  if (libraryFolder === id) libraryFolder = folder.parent || "";
  kv.setItem("paper.library-folder", libraryFolder);
  toast(`Carpeta «${folder.name}» eliminada`);
  renderLibrary();
}
// Pequeño diálogo para escribir un nombre (el prompt() nativo se ve fuera de
// lugar y en algunas vistas de iPad no aparece).
function askName({ title, value = "", action = "Crear", text = "", type = "text", placeholder = "", max = 80 }) {
  return new Promise((resolve) => {
    const host = $("libraryPanel").hidden ? document.body : $("libraryPanel");
    document.querySelector(".lib-dialog")?.remove();
    const dialog = document.createElement("form");
    dialog.className = "lib-dialog";
    dialog.innerHTML = `<div class="lib-dialog-card" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}"><strong>${escapeHtml(title)}</strong>${text ? `<p class="lib-dialog-text">${escapeHtml(text)}</p>` : ""}<input type="${type}" maxlength="${type === "password" ? 200 : max}" autocomplete="off" enterkeyhint="done" placeholder="${escapeHtml(placeholder)}" /><div class="lib-dialog-actions"><button type="button" data-dialog-cancel>Cancelar</button><button type="submit" class="is-primary">${escapeHtml(action)}</button></div></div>`;
    const input = dialog.querySelector("input");
    input.value = value;
    const finish = (result) => {
      dialog.remove();
      resolve(result);
    };
    dialog.addEventListener("submit", (event) => {
      event.preventDefault();
      const name = type === "password" ? input.value : input.value.replace(/\s+/g, " ").trim();
      if (name) finish(name);
      else input.focus();
    });
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog || event.target.closest("[data-dialog-cancel]")) finish(null);
    });
    dialog.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      finish(null);
    });
    host.append(dialog);
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  });
}
function confirmDialog({ title, text = "", confirmLabel = "Confirmar", cancelLabel = "Cancelar", danger = false }) {
  return new Promise((resolve) => {
    const host = $("libraryPanel").hidden ? document.body : $("libraryPanel");
    document.querySelector(".lib-dialog")?.remove();
    const dialog = document.createElement("div");
    dialog.className = "lib-dialog";
    dialog.innerHTML = `<div class="lib-dialog-card" role="alertdialog" aria-modal="true" aria-label="${escapeHtml(title)}"><strong>${escapeHtml(title)}</strong>${text ? `<p class="lib-dialog-text">${escapeHtml(text)}</p>` : ""}<div class="lib-dialog-actions"><button type="button" data-dialog-cancel>${escapeHtml(cancelLabel)}</button><button type="button" class="${danger ? "is-danger" : "is-primary"}" data-dialog-confirm>${escapeHtml(confirmLabel)}</button></div></div>`;
    let settled = false;
    const onKey = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("keydown", onKey, true);
      dialog.remove();
      resolve(result);
    };
    dialog.addEventListener("click", (event) => {
      if (event.target.closest("[data-dialog-confirm]")) finish(true);
      else if (event.target === dialog || event.target.closest("[data-dialog-cancel]")) finish(false);
    });
    window.addEventListener("keydown", onKey, true);
    host.append(dialog);
    requestAnimationFrame(() => {
      dialog.querySelector(danger ? "[data-dialog-cancel]" : "[data-dialog-confirm]")?.focus();
    });
  });
}
// Menú contextual de la biblioteca (mover, renombrar…), junto al botón.
function closeLibraryMenu() {
  $("libraryMenu")?.remove();
}
function openLibraryMenu(anchor, items) {
  closeLibraryMenu();
  const menu = document.createElement("div");
  menu.id = "libraryMenu";
  menu.className = "lib-menu";
  menu.setAttribute("role", "menu");
  menu.innerHTML = items
    .map((item, index) =>
      item.heading
        ? `<div class="lib-menu-heading">${escapeHtml(item.heading)}</div>`
        : `<button type="button" role="menuitem" data-menu-index="${index}"${item.disabled ? " disabled" : ""} class="${item.danger ? "is-danger" : ""}${item.checked ? " is-checked" : ""}" style="--depth:${item.depth || 0}">${item.icon ? iconSvg(item.icon) : ""}<span>${escapeHtml(item.label)}</span>${item.checked ? iconSvg("check") : ""}</button>`,
    )
    .join("");
  menu.addEventListener("click", (event) => {
    const button = event.target.closest("[data-menu-index]");
    if (!button) return;
    closeLibraryMenu();
    items[Number(button.dataset.menuIndex)].run?.();
  });
  $("libraryPanel").append(menu);
  const rect = anchor.getBoundingClientRect();
  const width = menu.offsetWidth,
    height = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width))}px`;
  menu.style.top = `${rect.bottom + 6 + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 6) : rect.bottom + 6}px`;
  menu.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
}
// Lista de destinos (biblioteca y carpetas, sangradas por nivel).
function folderTargets(checked, exclude = new Set()) {
  const folders = libraryFolders();
  const out = [];
  const walk = (parent, depth) => {
    for (const folder of folderChildren(parent, folders)) {
      if (exclude.has(folder.id)) continue;
      out.push({ id: folder.id, label: folder.name, depth });
      walk(folder.id, depth + 1);
    }
  };
  walk("", 1);
  return [{ id: "", label: "Biblioteca (sin carpeta)", depth: 0 }, ...out].map((target) => ({ ...target, checked: target.id === checked }));
}
async function openMoveBookMenu(anchor, id) {
  const book = await dbGet(id);
  if (!book) return;
  const current = bookFolder(id);
  const move = (folder) => {
    setBookFolder(id, folder);
    toast(folder ? `«${bookDisplayTitle(book)}» → ${folderPath(folder).map((f) => f.name).join(" › ")}` : `«${bookDisplayTitle(book)}» está ahora fuera de las carpetas`);
    renderLibrary();
  };
  const pinned = isBookPinned(id);
  // Abrir al lado: junto al documento que se está leyendo (vista dividida).
  const canSplit = Boolean(currentBook && window.innerWidth >= SPLIT_MIN_VIEWPORT);
  const sideBySide = canSplit
    ? [{ label: id === currentBook.id ? "Abrir también a la derecha" : "Abrir al lado del actual", icon: "split", run: () => {
        closeLibrary();
        openSplitView({ id, page: id === currentBook.id ? currentPage : savedPageOf(id) });
      } }]
    : [];
  // Unir con el PDF abierto: este documento a continuación del actual.
  const canMerge = !isTextBook(book) && pdfDoc && currentBook && !isTextBook(currentBook) && id !== currentBook.id;
  const merge = canMerge ? [{ label: "Unir a continuación del actual", icon: "merge", run: () => mergeBooks(currentBook.id, id).then(renderLibrary) }] : [];
  openLibraryMenu(anchor, [
    { label: pinned ? "Quitar fijado" : "Fijar arriba", icon: pinned ? "pinOff" : "pin", run: () => toggleBookPinned(id) },
    { label: "Compartir…", icon: "share", run: () => shareDocument(id) },
    { label: "Renombrar…", icon: "pen", run: () => renameBook(id) },
    ...sideBySide,
    ...merge,
    { heading: "Mover a" },
    ...folderTargets(current).map((target) => ({ label: target.label, icon: target.id ? "folder" : "library", depth: target.depth, checked: target.checked, run: () => target.id !== current && move(target.id) })),
    { label: "Nueva carpeta…", icon: "plus", run: async () => {
      const name = await askName({ title: "Nueva carpeta", action: "Crear y mover" });
      if (name) move(createFolder(name, currentLibraryFolder()).id);
    } },
  ]);
}
function openFolderMenu(anchor, id) {
  const folder = folderById(id);
  if (!folder) return;
  if (folder.linked) {
    const root = linkedRoots.get(folder.linked);
    const isRoot = root?.folderId === id;
    return openLibraryMenu(anchor, [
      { heading: isRoot ? "Carpeta de tu ordenador" : `Dentro de «${root?.name || "carpeta vinculada"}»` },
      { label: "Actualizar desde el ordenador", icon: "rotate", run: () => refreshLinkedRoot(folder.linked) },
      ...(isRoot
        ? [
            { label: "Renombrar en la biblioteca…", icon: "pen", run: async () => {
              const name = await askName({ title: "Nombre en la biblioteca", value: folder.name, action: "Guardar" });
              if (name && name !== folder.name) renameFolder(id, name), renderLibrary();
            } },
            { label: "Desvincular de la biblioteca", icon: "close", danger: true, run: () => unlinkComputerFolder(folder.linked) },
          ]
        : [{ label: `Desvincular «${root?.name || "carpeta"}»`, icon: "close", danger: true, run: () => unlinkComputerFolder(folder.linked) }]),
    ]);
  }
  openLibraryMenu(anchor, [
    { label: "Renombrar…", icon: "pen", run: async () => {
      const name = await askName({ title: "Renombrar carpeta", value: folder.name, action: "Guardar" });
      if (name && name !== folder.name) renameFolder(id, name), renderLibrary();
    } },
    { label: "Nueva subcarpeta…", icon: "plus", run: async () => {
      const name = await askName({ title: `Nueva carpeta en «${folder.name}»` });
      if (name) createFolder(name, id), renderLibrary();
    } },
    { heading: "Mover a" },
    ...folderTargets(folder.parent || "", folderSubtree(id)).map((target) => ({ label: target.label, icon: target.id ? "folder" : "library", depth: target.depth, checked: target.checked, run: () => {
      if (target.id !== (folder.parent || "") && moveFolder(id, target.id)) renderLibrary();
    } })),
    { label: "Eliminar carpeta", icon: "trash", danger: true, run: () => deleteFolder(id) },
  ]);
}
// Agregados de carpetas en una sola pasada O(N + F): evita O(K · N) al pintar
// subcarpetas dentro de una carpeta vinculada grande.
function computeFolderAggregates(books, fIdx, coverUrl) {
  const bookFolderMap = new Map();
  const directBooks = new Map();
  const directCount = new Map();
  const directThumbs = new Map();
  for (const book of books) {
    const raw = kv.getItem(key(book.id, "folder")) || "";
    const fid = raw && fIdx.byId.has(raw) ? raw : "";
    bookFolderMap.set(book.id, fid);
    let bucket = directBooks.get(fid);
    if (!bucket) {
      bucket = [];
      directBooks.set(fid, bucket);
    }
    bucket.push(book);
    if (!fid) continue;
    directCount.set(fid, (directCount.get(fid) || 0) + 1);
    const arr = directThumbs.get(fid);
    if (!arr || arr.length < 3) {
      const url = coverUrl(book);
      if (url) {
        if (arr) arr.push(url);
        else directThumbs.set(fid, [url]);
      }
    }
  }
  const totalCount = new Map();
  const thumbs = new Map();
  const visited = new Set();
  const computeNode = (fid) => {
    if (visited.has(fid)) return;
    visited.add(fid);
    let total = directCount.get(fid) || 0;
    const myThumbs = [...(directThumbs.get(fid) || [])];
    const kids = fIdx.childrenByParent.get(fid) || [];
    for (const child of kids) {
      computeNode(child.id);
      total += totalCount.get(child.id) || 0;
      if (myThumbs.length < 3) {
        for (const url of thumbs.get(child.id) || []) {
          myThumbs.push(url);
          if (myThumbs.length >= 3) break;
        }
      }
    }
    totalCount.set(fid, total);
    thumbs.set(fid, myThumbs);
  };
  for (const folder of fIdx.list) computeNode(folder.id);
  return { bookFolderMap, directBooks, directCount, totalCount, thumbs };
}
let librarySnapshotCache = null;
async function getLibrarySnapshot() {
  const books = await dbAllReadonly();
  if (
    librarySnapshotCache &&
    librarySnapshotCache.dbVer === libraryCacheVersion &&
    librarySnapshotCache.kvVer === kvMetaVersion &&
    librarySnapshotCache.rootsVer === linkedRootsVersion
  ) {
    return librarySnapshotCache;
  }
  const present = new Set(books.map((book) => book.id));
  for (const [id, entry] of libraryCoverCache) {
    if (!present.has(id)) {
      URL.revokeObjectURL(entry.url);
      libraryCoverCache.delete(id);
    }
  }
  const estimates = new Map();
  const status = new Map();
  const pinnedSet = new Set();
  let totalMs = 0;
  let remainingMs = 0;
  for (const book of books) {
    const est = readingEstimate(book);
    const st = libraryStatus(book, est);
    estimates.set(book.id, est);
    status.set(book.id, st);
    if (isBookPinned(book.id)) pinnedSet.add(book.id);
    totalMs += Number(est.totalMs || 0);
    if (st !== "done") remainingMs += Number(est.remainingMs || 0);
  }
  const fIdx = folderIndex();
  const agg = computeFolderAggregates(books, fIdx, libraryCoverUrl);
  librarySnapshotCache = {
    dbVer: libraryCacheVersion,
    kvVer: kvMetaVersion,
    rootsVer: linkedRootsVersion,
    books,
    estimates,
    status,
    pinnedSet,
    totalMs,
    remainingMs,
    fIdx,
    agg,
  };
  return librarySnapshotCache;
}
function folderTileHtml(folder, agg, fIdx) {
  const insideCount = agg.totalCount.get(folder.id) || 0;
  const direct = agg.directCount.get(folder.id) || 0;
  const subfolders = (fIdx.childrenByParent.get(folder.id) || []).length;
  const thumbs = (agg.thumbs.get(folder.id) || []).map((url) => `<img src="${url}" alt="" loading="lazy">`).join("");
  const meta = [insideCount ? `${insideCount} documento${insideCount === 1 ? "" : "s"}` : "", subfolders ? `${subfolders} carpeta${subfolders === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
  const linkedRoot = folder.linked ? linkedRoots.get(folder.linked) : null;
  const isLinkedRoot = linkedRoot && linkedRoot.folderId === folder.id;
  return `<article class="lib-folder${folder.linked ? " is-linked" : ""}" data-folder-drop="${escapeHtml(folder.id)}"><button class="lib-folder-open" data-folder-open="${escapeHtml(folder.id)}" title="${escapeHtml(folder.name)}"><span class="lib-folder-art"><span class="lib-folder-tab"></span><span class="lib-folder-body${thumbs ? " has-thumbs" : ""}">${thumbs ? `<span class="lib-folder-thumbs">${thumbs}</span>` : ""}<span class="lib-folder-icon">${iconSvg(folder.linked ? "link" : "folder")}</span></span></span><span class="lib-info"><strong class="lib-name">${escapeHtml(folder.name)}</strong><span class="lib-meta">${meta || "Vacía"}</span>${isLinkedRoot ? `<span class="lib-detail lib-linked-tag">${iconSvg("link")}En tu ordenador</span>` : direct && direct !== insideCount ? `<span class="lib-detail">${direct} aquí</span>` : ""}</span></button><button class="lib-more" data-folder-menu="${escapeHtml(folder.id)}" aria-label="Opciones de la carpeta ${escapeHtml(folder.name)}" title="Opciones de la carpeta">${iconSvg("more")}</button></article>`;
}
let libraryRenderToken = 0;
let librarySearchTimer = 0;
let libraryChunkFrame = 0;
let libraryCoverObserver = null;
let libraryCoverDebounce = 0;
const libraryCoverTargets = new WeakMap();
const LIBRARY_INITIAL_CHUNK = 48;
const LIBRARY_NEXT_CHUNK = 64;
function resetLibraryCoverObserver() {
  clearTimeout(libraryCoverDebounce);
  libraryCoverDebounce = 0;
  libraryCoverObserver?.disconnect();
  libraryCoverObserver = null;
}
function observePendingLibraryCovers(grid, bookById, token) {
  const panel = $("libraryPanel");
  if (!panel || panel.hidden || !("IntersectionObserver" in window)) return;
  const queued = [];
  if (!libraryCoverObserver) {
    libraryCoverObserver = new IntersectionObserver(
      (entries) => {
        if (token !== libraryRenderToken || panel.hidden) return;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const book = libraryCoverTargets.get(entry.target);
          libraryCoverObserver?.unobserve(entry.target);
          if (book && !book.cover && !book.coverChecked) queued.push(book);
        }
        if (queued.length && !libraryCoverDebounce) {
          libraryCoverDebounce = setTimeout(() => {
            libraryCoverDebounce = 0;
            if (token !== libraryRenderToken || panel.hidden) return;
            for (const book of queued.splice(0)) ensureBookCover(book);
          }, 220);
        }
      },
      { root: panel, rootMargin: "240px 0px" },
    );
  }
  grid.querySelectorAll(".lib-book[data-need-cover]").forEach((card) => {
    card.removeAttribute("data-need-cover");
    const book = bookById.get(decodeURIComponent(card.dataset.bookDrag || ""));
    if (!book) return;
    libraryCoverTargets.set(card, book);
    libraryCoverObserver.observe(card);
  });
}
async function renderLibrary({ checkPermissions = false } = {}) {
  const token = ++libraryRenderToken;
  clearTimeout(librarySearchTimer);
  cancelAnimationFrame(libraryChunkFrame);
  libraryChunkFrame = 0;
  // Al abrirse se vuelve a leer IndexedDB; no hace falta reconstruir cientos
  // de tarjetas ni generar portadas mientras el usuario está leyendo.
  if ($("libraryPanel").hidden) return;
  flushReadingSession(false);
  const snap = await getLibrarySnapshot();
  if (linkedRoots.size) {
    await Promise.all([...linkedRoots.keys()].map((id) => linkedRootGranted(id, { force: checkPermissions })));
  }
  if (token !== libraryRenderToken || $("libraryPanel").hidden) return;
  renderLinkedNotice();
  const { books, estimates, status, pinnedSet, totalMs, remainingMs, fIdx, agg } = snap;
  const coverUrl = libraryCoverUrl;
  const query = ($("librarySearch")?.value || "").trim().toLocaleLowerCase();
  const sort = $("librarySort")?.value || kv.getItem("paper.library-sort") || "recent";
  const view = kv.getItem("paper.library-view") || "grid";
  // Carpeta abierta: sin búsqueda ni filtro se ve su contenido (subcarpetas y
  // documentos); al buscar o filtrar, todo lo que cuelga de ella.
  const folders = fIdx.list;
  const folder = currentLibraryFolder();
  const browsing = !query && libraryFilter === "all";
  let scoped;
  if (!folder) {
    scoped = books;
  } else {
    const scope = folderSubtree(folder, folders);
    scoped = [];
    for (const fid of scope) {
      const list = agg.directBooks.get(fid);
      if (list) for (const b of list) scoped.push(b);
    }
  }
  const counts = { all: scoped.length, reading: 0, new: 0, done: 0, pinned: 0, markdown: 0, epub: 0, html: 0, code: 0 };
  for (const book of scoped) {
    counts[status.get(book.id)]++;
    if (pinnedSet.has(book.id)) counts.pinned++;
    if (book.kind === "markdown") counts.markdown++;
    else if (book.kind === "epub") counts.epub++;
    else if (book.kind === "html") counts.html++;
    else if (book.kind === "code") counts.code++;
  }
  if (libraryFilter !== "all" && !counts[libraryFilter]) libraryFilter = "all";
  const matchesFilter = (book) =>
    libraryFilter === "all" ||
    (libraryFilter === "pinned"
      ? pinnedSet.has(book.id)
      : libraryFilter === "markdown" || libraryFilter === "epub" || libraryFilter === "html" || libraryFilter === "code"
        ? book.kind === libraryFilter
        : status.get(book.id) === libraryFilter);
  const directCandidates = browsing ? [...(agg.directBooks.get(folder) || [])] : scoped;
  const visibleBooks = browsing
    ? directCandidates
    : directCandidates.filter((book) => {
        if (query) {
          const hay = `${bookCustomTitle(book.id)} ${book.title || ""} ${book.author || ""} ${book.name} ${libraryDisplayName(book.name)}`.toLocaleLowerCase();
          if (!hay.includes(query)) return false;
        }
        return matchesFilter(book);
      });
  const titleCache = sort === "name" ? new Map(visibleBooks.map((b) => [b.id, bookDisplayTitle(b)])) : null;
  const openedCache = sort === "recent" || sort === "added" ? new Map(visibleBooks.map((b) => [b.id, bookOpenedAt(b)])) : null;
  visibleBooks.sort((a, b) => {
    const pinDiff = Number(pinnedSet.has(b.id)) - Number(pinnedSet.has(a.id));
    if (pinDiff) return pinDiff;
    if (sort === "name") return titleCache.get(a.id).localeCompare(titleCache.get(b.id), "es", { sensitivity: "base", numeric: true });
    if (sort === "progress") return estimates.get(b.id).progress - estimates.get(a.id).progress;
    if (sort === "remaining") return estimates.get(a.id).remainingMs - estimates.get(b.id).remainingMs;
    if (sort === "added") return (b.addedAt || openedCache.get(b.id)) - (a.addedAt || openedCache.get(a.id));
    return openedCache.get(b.id) - openedCache.get(a.id);
  });
  $("librarySummary").textContent = books.length
    ? [`${books.length} documento${books.length === 1 ? "" : "s"}`, totalMs >= 60000 ? `${formatReadingDuration(totalMs, true)} leídos` : "", remainingMs >= 60000 ? `≈ ${formatReadingDuration(remainingMs, true)} por leer` : ""].filter(Boolean).join(" · ")
    : "Tus PDFs, privados y siempre a mano";
  // Continuar leyendo: el documento en curso más reciente.
  let resume = null;
  if (!query && libraryFilter === "all" && !folder) {
    let bestAt = -1;
    for (const book of books) {
      if (status.get(book.id) !== "reading") continue;
      const at = bookOpenedAt(book);
      if (at > bestAt) {
        bestAt = at;
        resume = book;
      }
    }
  }
  const continueBox = $("libraryContinue");
  if (resume) {
    const stats = estimates.get(resume.id);
    const resumeTitle = bookCustomTitle(resume.id) || libraryDisplayName(resume.name);
    continueBox.hidden = false;
    setHtml(continueBox, `<button class="lib-hero" data-id="${encodeURIComponent(resume.id)}">${libraryCoverHtml(resume, coverUrl(resume), true)}<span class="lib-hero-copy"><small>${currentBook?.id === resume.id ? "Abierto ahora" : `Continuar leyendo · ${relativeTime(bookOpenedAt(resume))}`}</small><strong title="${escapeHtml(resumeTitle)}">${escapeHtml(resumeTitle)}</strong><span>Página ${stats.page} de ${resume.pages || "—"} · ${stats.progress}% · ≈ ${formatReadingDuration(stats.remainingMs, true)} para terminar</span><i class="lib-progress"><b style="width:${stats.progress}%"></b></i><em class="lib-hero-cta">${currentBook?.id === resume.id ? "Volver a la lectura" : "Continuar"} ${iconSvg("chevronRight")}</em></span></button>`);
  } else {
    continueBox.hidden = true;
    setHtml(continueBox, "");
  }
  const filters = [
    ["all", "Todos"],
    ...(counts.pinned ? [["pinned", "Fijados"]] : []),
    ["reading", "Leyendo"],
    ["new", "Sin empezar"],
    ["done", "Terminados"],
    ...(counts.epub ? [["epub", "Libros"]] : []),
    ...(counts.markdown ? [["markdown", "Markdown"]] : []),
    ...(counts.html ? [["html", "HTML"]] : []),
    ...(counts.code ? [["code", "Código"]] : []),
  ];
  // Ruta de carpetas («Biblioteca › Álgebra › Grupos») y «Nueva carpeta».
  const path = folderPath(folder, folders);
  const crumb = (id, label, current) => `<button type="button" class="lib-crumb${current ? " is-current" : ""}" data-folder-open="${escapeHtml(id)}" data-folder-drop="${escapeHtml(id)}"${current ? ' aria-current="page"' : ""}>${id ? iconSvg("folder") : iconSvg("library")}<span>${escapeHtml(label)}</span></button>`;
  setHtml($("libraryPath"), books.length || folders.length
    ? `<nav class="lib-crumbs" aria-label="Carpetas">${libraryCrumbs(path, crumb, folder)}</nav>${linkedPathActions(folder, folders)}`
    : "");
  $("libraryPath").hidden = !(books.length || folders.length);
  setHtml($("libraryFilters"), books.length
    ? filters.filter(([id]) => id === "all" || counts[id]).map(([id, label]) => `<button type="button" role="radio" data-library-filter="${id}" aria-checked="${libraryFilter === id}">${label}<span>${counts[id]}</span></button>`).join("")
    : "");
  document.querySelectorAll("[data-library-view]").forEach((button) => button.setAttribute("aria-checked", String(button.dataset.libraryView === view)));
  $("librarySort").value = sort;
  $("libraryPanel").classList.toggle("is-empty", !books.length);
  const grid = $("library");
  grid.dataset.view = view;
  const folderTiles = browsing ? folderChildren(folder, folders).map((item) => folderTileHtml(item, agg, fIdx)).join("") : "";
  const iconPin = iconSvg("pin");
  const iconFolder = iconSvg("folder");
  const iconMore = iconSvg("more");
  const iconTrash = iconSvg("trash");
  const pathLabelCache = !browsing ? new Map() : null;
  const renderBookCard = (book) => {
    const stats = estimates.get(book.id);
    const state = status.get(book.id);
    const isCurrent = currentBook?.id === book.id;
    const pinned = pinnedSet.has(book.id);
    const displayTitle = titleCache ? titleCache.get(book.id) : bookDisplayTitle(book);
    const pinTag = pinned ? `<span class="lib-pin-tag" title="Fijado">${iconPin}</span>` : "";
    const pageInfo =
      book.kind === "markdown"
        ? "Markdown"
        : book.kind === "html"
          ? "HTML"
          : book.kind === "code"
            ? codeExtensionBadge(book.name)
            : book.kind === "epub"
              ? [book.author, book.pages ? `cap. ${stats.page} de ${book.pages}` : "EPUB"].filter(Boolean).join(" · ")
              : book.pages
                ? `p. ${stats.page} de ${book.pages}`
                : "PDF";
    const detail = state === "done" ? "Terminado" : state === "new" ? `Sin empezar · ≈ ${formatReadingDuration(stats.remainingMs, true)}` : `≈ ${formatReadingDuration(stats.remainingMs, true)} restantes`;
    const bf = agg.bookFolderMap.get(book.id);
    let where = "";
    if (!browsing && bf && bf !== folder) {
      let label = pathLabelCache.get(bf);
      if (label === undefined) {
        label = folderPath(bf, folders).map((item) => item.name).join(" › ");
        pathLabelCache.set(bf, label);
      }
      where = `<span class="lib-where">${iconFolder}${escapeHtml(label)}</span>`;
    }
    const needCover = book.kind !== "markdown" && book.kind !== "html" && book.kind !== "code" && !book.cover && !book.coverChecked;
    const enc = encodeURIComponent(book.id);
    const opened = openedCache ? openedCache.get(book.id) : bookOpenedAt(book);
    return `<article class="lib-book${isCurrent ? " is-current" : ""}${pinned ? " is-pinned" : ""} is-${state}" draggable="true" data-book-drag="${enc}"${needCover ? ' data-need-cover="1"' : ""}><button class="lib-open" data-id="${enc}" title="${escapeHtml(displayTitle)}">${libraryCoverHtml(book, coverUrl(book))}<span class="lib-info"><strong class="lib-name">${escapeHtml(displayTitle)}</strong>${where}<span class="lib-meta">${pinTag}${pageInfo}${state === "reading" ? ` · ${stats.progress}%` : ""}</span><span class="lib-detail">${isCurrent ? "Abierto ahora" : detail}</span><span class="lib-when">${relativeTime(opened)}</span><i class="lib-progress"><b style="width:${stats.progress}%"></b></i></span></button><button class="lib-move" data-move-book="${enc}" aria-label="Opciones de ${escapeHtml(displayTitle)}" title="Fijar, renombrar o mover a una carpeta">${iconMore}</button><button class="lib-remove" data-remove-book="${enc}" aria-label="Eliminar ${escapeHtml(displayTitle)}" title="Eliminar de la biblioteca">${iconTrash}</button></article>`;
  };
  resetLibraryCoverObserver();
  const bookById = new Map(visibleBooks.map((book) => [book.id, book]));
  if (!visibleBooks.length && !folderTiles) {
    setHtml(
      grid,
      folder && browsing
        ? `<div class="lib-empty"><span>${iconFolder}</span><strong>Carpeta vacía</strong><p>Añade un documento estando aquí o muévelo con el botón de carpeta de cada documento${window.matchMedia("(hover: hover)").matches ? " (o arrástralo hasta esta carpeta)" : ""}.</p></div>`
        : books.length
          ? `<div class="lib-empty"><strong>Nada por aquí</strong><p>${query ? `Ningún documento coincide con «${escapeHtml(query)}»${folder ? " en esta carpeta" : ""}.` : "No hay documentos con este filtro."}</p></div>`
          : `<div class="lib-empty is-first"><span>${iconSvg("library")}</span><strong>Tu biblioteca está vacía</strong><p>Añade un PDF, EPUB, HTML, Markdown o archivo de código para empezar. Se guardan solo en este dispositivo.</p><label class="lib-add" for="fileInput">${iconSvg("plus")}<span>Añadir documento</span></label></div>`,
    );
  } else if (visibleBooks.length <= LIBRARY_INITIAL_CHUNK) {
    setHtml(grid, folderTiles + visibleBooks.map(renderBookCard).join(""));
    observePendingLibraryCovers(grid, bookById, token);
  } else {
    // Carpetas grandes: primer bloque inmediato para responder en <16 ms y el
    // resto en micro-lotes por frame, cancelables si se navega a otra carpeta.
    renderedHtml.delete(grid);
    grid.innerHTML = folderTiles + visibleBooks.slice(0, LIBRARY_INITIAL_CHUNK).map(renderBookCard).join("");
    observePendingLibraryCovers(grid, bookById, token);
    let offset = LIBRARY_INITIAL_CHUNK;
    const pump = () => {
      if (token !== libraryRenderToken || $("libraryPanel").hidden) return;
      const chunk = visibleBooks.slice(offset, offset + LIBRARY_NEXT_CHUNK);
      if (!chunk.length) return;
      grid.insertAdjacentHTML("beforeend", chunk.map(renderBookCard).join(""));
      observePendingLibraryCovers(grid, bookById, token);
      offset += chunk.length;
      if (offset < visibleBooks.length) libraryChunkFrame = requestAnimationFrame(pump);
    };
    libraryChunkFrame = requestAnimationFrame(pump);
  }
  if (resume && !resume.cover && !resume.coverChecked) ensureBookCover(resume);
}
function openLibrary() {
  flushReadingSession(true);
  $("libraryPanel").hidden = false;
  document.body.classList.add("library-open");
  renderLibrary({ checkPermissions: true });
  refreshLinkedRoots({ quiet: true });
  requestAnimationFrame(() => (window.innerWidth > 700 ? $("librarySearch") : $("closeLibrary")).focus({ preventScroll: true }));
}
function closeLibrary() {
  cancelAnimationFrame(libraryChunkFrame);
  libraryChunkFrame = 0;
  resetLibraryCoverObserver();
  $("libraryPanel").hidden = true;
  document.body.classList.remove("library-open");
  markReadingActivity();
}
async function addFiles(files) {
  const list = [...(files || [])].filter(Boolean);
  if (!list.length) return;
  for (const [index, file] of list.entries()) await addFile(file, index === list.length - 1);
  if (list.length > 1) toast(`${list.length} documentos añadidos`);
}
function bindLibrary() {
  setIcon("closeLibrary", "close");
  // «Añadir ▾»: documentos, carpeta del ordenador o carpeta nueva.
  setIcon("libraryAddMore", "chevronDown");
  $("libraryAddMore").onclick = (event) => {
    event.stopPropagation();
    if ($("libraryMenu")) return closeLibraryMenu();
    const here = currentLibraryFolder();
    const inLinked = Boolean(folderById(here)?.linked);
    openLibraryMenu($("libraryAddMore"), [
      { heading: "Añadir a la biblioteca" },
      { label: "Documentos del ordenador…", icon: "file", run: () => $("fileInput").click() },
      { label: "Desde un enlace o arXiv…", icon: "link", run: openLinkImport },
      { label: "Nuevo documento…", icon: "pen", run: () => createNewTextDocument(here) },
      ...(linkedFoldersSupported() ? [{ label: "Vincular carpeta del ordenador…", icon: "link", run: linkComputerFolder }] : []),
      ...(inLinked
        ? []
        : [{ label: here ? `Nueva carpeta en «${folderById(here).name}»` : "Nueva carpeta", icon: "folder", run: async () => {
            const name = await askName({ title: here ? `Nueva carpeta en «${folderById(here).name}»` : "Nueva carpeta" });
            if (name) createFolder(name, here), renderLibrary();
          } }]),
    ]);
  };
  // Ajustes: tema de la app y copia de seguridad, en un solo menú.
  setIcon("librarySettingsBtn", "sliders");
  $("librarySettingsBtn").onclick = (event) => {
    event.stopPropagation();
    if ($("libraryMenu")) return closeLibraryMenu();
    openLibraryMenu($("librarySettingsBtn"), [
      { heading: "Tema de la app" },
      ...APP_THEMES.map(([id, label, icon]) => ({ label, icon, checked: !findPalette(themeChoice) && id === themeChoice, run: () => setTheme(id) })),
      { label: findPalette(themeChoice) ? `Tema de color: ${themeLabel()}` : "Temas de color…", icon: "palette", checked: Boolean(findPalette(themeChoice)), run: () => openThemeSheet({ section: "app" }) },
      { heading: "Motor de dibujo de los PDF" },
      ...DRAW_ENGINES.map(([id, label]) => ({ label, icon: "file", checked: id === motorElegido(), run: () => setDrawEngine(id) })),
      { heading: "Tus datos" },
      { label: "Copia de seguridad y sincronización", icon: "database", run: openDataPanel },
    ]);
  };
  $("libraryNotice").addEventListener("click", (event) => {
    const grant = event.target.closest("[data-link-grant]");
    if (grant) refreshLinkedRoot(grant.dataset.linkGrant, { interactive: true });
  });
  $("libraryAddIcon").innerHTML = iconSvg("plus");
  $("librarySearchIcon").innerHTML = iconSvg("search");
  document.querySelector('[data-library-view="grid"]').innerHTML = iconSvg("grid");
  document.querySelector('[data-library-view="list"]').innerHTML = '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg>';
  const sort = kv.getItem("paper.library-sort");
  if (sort) $("librarySort").value = sort;
  $("homeBtn").onclick = openLibrary;
  $("emptyLibraryBtn").onclick = openLibrary;
  if ($("sidebarEmpty")) $("sidebarEmpty").querySelector(".sidebar-empty-icon").innerHTML = iconSvg("library");
  document.querySelectorAll(".palette-input-icon").forEach((holder) => (holder.innerHTML = iconSvg("search")));
  bindLinkImport();
  $("closeLibrary").onclick = closeLibrary;
  $("librarySearch").addEventListener("input", () => {
    ++libraryRenderToken;
    clearTimeout(librarySearchTimer);
    librarySearchTimer = setTimeout(renderLibrary, 120);
  });
  $("librarySort").addEventListener("change", () => {
    kv.setItem("paper.library-sort", $("librarySort").value);
    renderLibrary();
  });
  const panel = $("libraryPanel");
  panel.addEventListener("click", (event) => {
    if (!event.target.closest("#libraryMenu")) closeLibraryMenu();
    const move = event.target.closest("[data-move-book]");
    if (move) return openMoveBookMenu(move, decodeURIComponent(move.dataset.moveBook));
    const crumbsMore = event.target.closest("[data-crumbs-more]");
    if (crumbsMore) {
      const ids = crumbsMore.dataset.crumbsMore.split(",");
      return openLibraryMenu(crumbsMore, ids.map((id, index) => ({ label: folderById(id)?.name || "", icon: "folder", depth: index, run: () => openLibraryFolder(id) })));
    }
    const linkRefresh = event.target.closest("[data-link-refresh]");
    if (linkRefresh) return refreshLinkedRoot(linkRefresh.dataset.linkRefresh);
    const linkUnlink = event.target.closest("[data-link-unlink]");
    if (linkUnlink) return unlinkComputerFolder(linkUnlink.dataset.linkUnlink);
    const folderMenu = event.target.closest("[data-folder-menu]");
    if (folderMenu) return openFolderMenu(folderMenu, folderMenu.dataset.folderMenu);
    const folderOpen = event.target.closest("[data-folder-open]");
    if (folderOpen) return openLibraryFolder(folderOpen.dataset.folderOpen);
    if (event.target.closest("[data-folder-new]")) {
      return askName({ title: currentLibraryFolder() ? `Nueva carpeta en «${folderById(currentLibraryFolder()).name}»` : "Nueva carpeta" }).then((name) => {
        if (name) createFolder(name, currentLibraryFolder()), renderLibrary();
      });
    }
    const remove = event.target.closest("[data-remove-book]");
    if (remove) return deleteBook(decodeURIComponent(remove.dataset.removeBook));
    const open = event.target.closest("[data-id]");
    if (open) {
      const id = decodeURIComponent(open.dataset.id);
      closeLibrary();
      openDocument(id);
      return;
    }
    const filter = event.target.closest("[data-library-filter]");
    if (filter) {
      libraryFilter = filter.dataset.libraryFilter;
      kv.setItem("paper.library-filter", libraryFilter);
      return renderLibrary();
    }
    const view = event.target.closest("[data-library-view]");
    if (view) {
      kv.setItem("paper.library-view", view.dataset.libraryView);
      return renderLibrary();
    }
  });
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && $("libraryMenu")) {
      event.stopPropagation();
      return closeLibraryMenu();
    }
    if (event.key !== "Escape" || !currentBook) return;
    if (event.target === $("librarySearch") && $("librarySearch").value) return;
    event.stopPropagation();
    closeLibrary();
  });
  // Arrastrar un documento hasta una carpeta (o a la ruta de arriba) lo mueve.
  let draggedBook = "";
  panel.addEventListener("dragstart", (event) => {
    const card = event.target.closest?.("[data-book-drag]");
    if (!card) return;
    draggedBook = decodeURIComponent(card.dataset.bookDrag);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-paper-book", draggedBook);
    card.classList.add("is-dragging");
  });
  panel.addEventListener("dragend", () => {
    draggedBook = "";
    panel.querySelectorAll(".is-dragging, .is-drop-target").forEach((node) => node.classList.remove("is-dragging", "is-drop-target"));
  });
  panel.addEventListener("dragover", (event) => {
    const target = draggedBook && event.target.closest?.("[data-folder-drop]");
    panel.querySelectorAll(".is-drop-target").forEach((node) => node !== target && node.classList.remove("is-drop-target"));
    if (!target) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    target.classList.add("is-drop-target");
  });
  panel.addEventListener("drop", async (event) => {
    const target = draggedBook && event.target.closest?.("[data-folder-drop]");
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    const id = draggedBook;
    draggedBook = "";
    const folder = target.dataset.folderDrop;
    if (bookFolder(id) === folder) return renderLibrary();
    setBookFolder(id, folder);
    const book = await dbGet(id);
    toast(`«${libraryDisplayName(book?.name)}» → ${folder ? folderPath(folder).map((item) => item.name).join(" › ") : "Biblioteca"}`);
    renderLibrary();
  });
  // Arrastrar archivos a cualquier parte de la aplicación.
  let dragDepth = 0;
  const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes("Files");
  window.addEventListener("dragenter", (event) => {
    if (!hasFiles(event)) return;
    dragDepth++;
    if (panel.hidden) openLibrary();
    $("libraryDrop").hidden = false;
  });
  window.addEventListener("dragover", (event) => {
    if (hasFiles(event)) event.preventDefault();
  });
  window.addEventListener("dragleave", (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $("libraryDrop").hidden = true;
  });
  window.addEventListener("drop", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    $("libraryDrop").hidden = true;
    addFiles(event.dataTransfer.files);
  });
}
const HTML_ESCAPE = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (ch) => HTML_ESCAPE[ch]);
}

async function addFile(file, open = true, { pages = null, folderId = null, initialMode = null, fresh = false } = {}) {
  if (!file) return;
  const isMarkdown = /\.(md|markdown)$/i.test(file.name) || file.type === "text/markdown";
  const isEpub = /\.epub$/i.test(file.name) || file.type === "application/epub+zip";
  const isHtml = !isMarkdown && !isEpub && isHtmlFile(file);
  const isCode = !isMarkdown && !isEpub && !isHtml && (CODE_FILE_RE.test(file.name) || file.type === "text/plain");
  if (
    !(
      file.type === "application/pdf" ||
      file.name.toLowerCase().endsWith(".pdf") ||
      isMarkdown ||
      isEpub ||
      isHtml ||
      isCode
    )
  )
    return toast("Selecciona un PDF, EPUB, HTML, Markdown o archivo de código/texto");
  if (!isMarkdown && !isEpub && !isHtml && !isCode) loadPdfEngine().catch(() => {});
  showLoader(true, `Guardando ${isEpub ? "libro" : isMarkdown ? "Markdown" : isHtml ? "HTML" : isCode ? "archivo" : "PDF"}…`, "Se queda solo en este dispositivo");
  try {
    // Los documentos se identifican por su contenido, pero uno recién creado
    // aún no tiene ninguno propio (todos los .py nacen vacíos) y uno editado ya
    // no tiene el del principio: en esos casos lleva un identificador único.
    let id = fresh ? await uniqueDocumentId(file) : await documentIdFor(await file.arrayBuffer(), file);
    let existing = await dbGet(id);
    if (existing?.blob && existing.name !== file.name && (isMarkdown || isHtml || isCode) && (await documentIdFor(await existing.blob.arrayBuffer(), file)) !== id) {
      id = await uniqueDocumentId(file);
      existing = await dbGet(id);
    }
    const kind = isEpub ? "epub" : isMarkdown ? "markdown" : isHtml ? "html" : isCode ? "code" : "pdf";
    const resolvedPages = isMarkdown || isHtml || isCode ? 1 : existing?.pages || pages || null;
    const reuseExisting = Boolean(existing?.blob && existing.name === file.name && existing.pages === resolvedPages);
    const record = reuseExisting
      ? existing
      : {
          ...existing,
          id,
          name: file.name,
          kind,
          blob: existing?.blob && existing.size === file.size ? existing.blob : file,
          size: file.size,
          addedAt: existing?.addedAt || Date.now(),
          openedAt: Date.now(),
          pages: resolvedPages,
        };
    touchBookOpened(record);
    let savePromise = null;
    if (!reuseExisting) {
      if (open && file.size >= 3 * 1024 * 1024) {
        savePromise = dbPut(record).catch((error) => {
          console.error("No se pudo guardar el documento", error);
          toast("No se pudo guardar el documento");
          throw error;
        });
        pendingDbPuts.set(id, savePromise);
        savePromise.finally(() => {
          if (pendingDbPuts.get(id) === savePromise) pendingDbPuts.delete(id);
        });
        savePromise.catch(() => {});
      } else {
        await dbPut(record);
      }
    }
    const targetFolder = folderId !== null ? folderId : !existing && !$("libraryPanel").hidden && currentLibraryFolder() ? currentLibraryFolder() : "";
    if (!existing && targetFolder) setBookFolder(id, targetFolder);
    if (existing) toast(existing.name === file.name ? "Ya estaba en tu biblioteca: se conservan sus notas" : `Es el mismo documento que «${libraryDisplayName(existing.name)}»: se conservan sus notas`, 3200);
    requestPersistentStorage();
    if (open) await openStored(id, { record, savePromise, initialMode });
    else {
      if (!isMarkdown && !isHtml && !isCode) ensureBookCover(record);
      if (!$("libraryPanel").hidden) renderLibrary();
    }
    return id;
  } catch (e) {
    console.error(e);
    toast("No se pudo guardar el documento");
  } finally {
    showLoader(false);
  }
}
// Documentos de texto (sin PDF debajo): Markdown, código/LaTeX/CSV, libros EPUB y HTML.
function isTextBook(book) {
  return book?.kind === "markdown" || book?.kind === "code" || book?.kind === "epub" || book?.kind === "html";
}
function markdownToHtml(source) {
  const lines = source.replace(/\r/g, "").split("\n");
  const html = [];
  let listOpen = false;
  const closeList = () => { if (listOpen) { html.push("</ul>"); listOpen = false; } };
  for (const line of lines) {
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    const item = line.match(/^[-*+]\s+(.+)$/);
    if (heading) {
      closeList();
      html.push(`<h${heading[1].length}>${escapeHtml(heading[2])}</h${heading[1].length}>`);
    } else if (item) {
      if (!listOpen) { html.push("<ul>"); listOpen = true; }
      html.push(`<li>${escapeHtml(item[1])}</li>`);
    } else if (line.trim()) {
      closeList();
      html.push(`<p>${escapeHtml(line).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`(.+?)`/g, "<code>$1</code>")}</p>`);
    } else closeList();
  }
  closeList();
  return html.join("") || "<p>Documento Markdown vacío.</p>";
}
// ---- Espacio de trabajo para Markdown, Código, LaTeX, CSV y texto ----
const codeWorkspace = { editor: null, mod: null, docId: "", kind: "", langId: "plain", active: false, outlineTimer: 0 };
function hydrateMathInElement(root) {
  if (!root) return;
  const nodes = root.querySelectorAll(".md-math, .md-math-block");
  if (!nodes.length) return;
  const renderAll = (katex) => {
    if (!katex) return;
    nodes.forEach((node) => {
      const tex = node.dataset.math;
      if (!tex || node.dataset.mathRendered) return;
      try {
        node.innerHTML = katex.renderToString(tex, {
          displayMode: node.classList.contains("md-math-block"),
          throwOnError: false,
          strict: "ignore",
          output: "htmlAndMathml",
        });
        node.dataset.mathRendered = "1";
      } catch {}
    });
  };
  if (globalThis.katex) renderAll(globalThis.katex);
  else loadKatex().then(renderAll);
}
function applyCodeOutline(source, langId, mod) {
  outlineGeneration++;
  outlineTree = [];
  activeOutlineId = "";
  outlineExpanded.clear();
  $("outlineTools").hidden = true;
  $("outlineFilter").value = "";
  const items = mod?.extractCodeOutline ? mod.extractCodeOutline(source, langId) : [];
  if (!items.length) {
    $("outlineFilterWrap").hidden = true;
    $("outlineList").innerHTML = '<span class="outline-empty">Sin secciones detectadas.</span>';
    return;
  }
  outlineTree = items.map((entry, idx) => ({
    id: String(idx + 1),
    title: entry.title,
    depth: Math.max(0, (entry.level || 1) - 1),
    line: entry.line,
    page: null,
    children: [],
  }));
  $("outlineFilterWrap").hidden = outlineTree.length < 12;
  renderOutlineTree();
}
function closeCodeWorkspace() {
  clearTimeout(codeWorkspace.outlineTimer);
  codeWorkspace.active = false;
  codeWorkspace.docId = "";
  codeWorkspace.kind = "";
  const host = $("codeWorkspace");
  if (host) host.hidden = true;
  document.body.classList.remove("is-code-doc", "is-md-doc");
  if ($("toolbarPage")) $("toolbarPage").hidden = false;
}
async function saveEditableDocument(nextText) {
  if (!currentBook || !(codeWorkspace.active || htmlDraftDirty())) return false;
  let text = String(nextText ?? codeWorkspace.editor?.getValue() ?? "");
  const isHtml = currentBook.kind === "html";
  // Se guarda siempre en UTF-8: si la página declaraba otra codificación, se
  // corrige la declaración para que las tildes se sigan leyendo bien.
  let payload = text;
  if (isHtml) {
    payload = encodeHtml(text, htmlState.encoding);
    const clean = payload.replace(/^\ufeff/, "");
    if (clean !== text) codeWorkspace.editor?.replaceValue((text = clean));
    if (htmlState.crlf) payload = payload.replace(/\r?\n/g, "\r\n");
  }
  try {
    if (currentBook.handle) {
      const rootId = currentBook.linked?.root;
      let granted = rootId ? await linkedRootWritable(rootId, { interactive: true }) : false;
      if (!granted && currentBook.handle.queryPermission) {
        let state = await currentBook.handle.queryPermission({ mode: "readwrite" }).catch(() => "denied");
        if (state !== "granted") state = await currentBook.handle.requestPermission?.({ mode: "readwrite" }).catch(() => "denied");
        granted = state === "granted";
      } else if (!granted && !currentBook.handle.queryPermission) {
        granted = true;
      }
      if (!granted) {
        toast("Hace falta permiso de escritura para guardar en tu ordenador");
        return false;
      }
      const writable = await currentBook.handle.createWritable();
      await writable.write(payload);
      await writable.close();
      const file = await currentBook.handle.getFile();
      currentBook.size = file.size;
      currentBook.lastModified = file.lastModified;
      currentBook.blob = file;
      if (isHtml) noteHtmlSaved(text, payload);
      await dbPut(dbRecordForSave(currentBook));
      if (!isHtml) markdownContent = text;
      codeWorkspace.editor?.markSaved(text);
      putTextIndex(currentBook.id, [isHtml ? htmlReadable(text).text : text]).catch(() => {});
      $("docMeta").textContent = `${codeWorkspace.kind === "markdown" ? "Markdown" : codeExtensionBadge(currentBook.name)} · guardado en el ordenador`;
      toast("Guardado en el ordenador");
      return true;
    }
    const nextFile = new File([payload], currentBook.name, {
      type: isHtml ? "text/html;charset=utf-8" : currentBook.blob?.type || (currentBook.kind === "markdown" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8"),
      lastModified: Date.now(),
    });
    currentBook.blob = nextFile;
    currentBook.size = nextFile.size;
    currentBook.lastModified = nextFile.lastModified;
    if (isHtml) noteHtmlSaved(text, payload);
    await dbPut(currentBook);
    if (!isHtml) markdownContent = text;
    codeWorkspace.editor?.markSaved(text);
    putTextIndex(currentBook.id, [isHtml ? htmlReadable(text).text : text]).catch(() => {});
    toast("Guardado en la biblioteca");
    return true;
  } catch (error) {
    console.error("No se pudo guardar el archivo", error);
    toast("No se pudo guardar el archivo");
    return false;
  }
}
async function directoryHasEntry(dir, name) {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch (error) {
    if (error?.name === "NotFoundError") return false;
    if (error?.name === "TypeMismatchError") return true;
    throw error;
  }
}
async function createNewTextDocument(folderId = "") {
  const folder = folderId ? folderById(folderId) : null;
  const rawName = await askName({
    title: folder ? `Nuevo archivo en «${folder.name}»` : "Nuevo documento",
    placeholder: "apuntes.md, main.py, tema.tex, datos.csv…",
    action: "Crear",
  });
  if (!rawName) return;
  let name = rawName.replace(/[\\/:*?"<>|]/g, "").trim();
  if (!name) return toast("Nombre de archivo no válido");
  if (!/\.[a-z0-9]+$/i.test(name)) name = `${name}.md`;
  const kind = /\.(md|markdown)$/i.test(name) ? "markdown" : /\.(html?|xhtml)$/i.test(name) ? "html" : "code";
  const stem = name.replace(/\.[^.]+$/, "");
  const initialContent =
    kind === "markdown"
      ? `# ${stem}\n\n`
      : /\.tex$/i.test(name)
        ? `% ${stem}\n\\section{Introducción}\n\n`
        : kind === "html"
          ? `<!doctype html>\n<html lang="es"><head><meta charset="utf-8"><title>${escapeHtml(stem)}</title></head><body><h1>${escapeHtml(stem)}</h1></body></html>\n`
          : "";
  try {
    if (folder?.linked) {
      if (!(await linkedRootWritable(folder.linked, { interactive: true }))) {
        return toast("Hace falta permiso de escritura para crear archivos en la carpeta vinculada");
      }
      const loc = await linkedDirectoryHandleForFolder(folderId);
      if (!loc) return toast("No se encontró la carpeta en el ordenador");
      const relPath = loc.relPath ? `${loc.relPath}/${name}` : name;
      const id = `${LINKED_PREFIX}${loc.root.id}:${relPath}`;
      // Nunca se escribe encima de un archivo que ya está en el ordenador.
      if (await directoryHasEntry(loc.dir, name)) {
        if (!(await dbGet(id))) {
          toast(`Ya existe «${name}» en esa carpeta: elige otro nombre`, 3200);
          return null;
        }
        closeLibrary();
        await openStored(id);
        toast(`«${name}» ya existía: se ha abierto sin cambiarlo`, 3200);
        return id;
      }
      const fileHandle = await loc.dir.getFileHandle(name, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(initialContent);
      await writable.close();
      const file = await fileHandle.getFile();
      const now = Date.now();
      const record = {
        id,
        name,
        kind,
        handle: fileHandle,
        linked: { root: loc.root.id, path: relPath },
        size: file.size,
        lastModified: file.lastModified,
        addedAt: now,
        openedAt: now,
        pages: 1,
        cover: null,
        coverChecked: false,
      };
      await dbPut(record);
      setBookFolder(id, folderId);
      closeLibrary();
      await openStored(id, { initialMode: kind === "markdown" ? "split" : "code" });
      renderFolderFiles();
      toast(`Archivo «${name}» creado en el ordenador`);
      return id;
    }
    const twin = (await dbAllReadonly()).find((book) => book.name === name && !book.linked && (bookFolder(book.id) || "") === (folderId || ""));
    if (twin) {
      closeLibrary();
      await openStored(twin.id);
      toast(`«${name}» ya existía: se ha abierto sin cambiarlo`, 3200);
      return twin.id;
    }
    const mime = kind === "markdown" ? "text/markdown;charset=utf-8" : kind === "html" ? "text/html;charset=utf-8" : "text/plain;charset=utf-8";
    const file = new File([initialContent], name, { type: mime, lastModified: Date.now() });
    closeLibrary();
    const id = await addFile(file, true, { folderId, fresh: true, initialMode: kind === "markdown" ? "split" : "code" });
    renderFolderFiles();
    toast(`Archivo «${name}» creado`);
    return id;
  } catch (error) {
    console.error("No se pudo crear el archivo", error);
    toast("No se pudo crear el archivo");
    return null;
  }
}
let folderFilesBound = false;
function bindFolderFiles() {
  if (folderFilesBound) return;
  folderFilesBound = true;
  $("folderNewFileBtn")?.addEventListener("click", () => {
    const folderId = currentBook ? bookFolder(currentBook.id) : "";
    createNewTextDocument(folderId);
  });
  $("folderFilesList")?.addEventListener("click", (event) => {
    const splitBtn = event.target.closest("[data-folder-split]");
    if (splitBtn) {
      event.stopPropagation();
      const id = decodeURIComponent(splitBtn.dataset.folderSplit);
      openSplitView({ id });
      if (isDrawerLayout()) document.body.classList.remove("sidebar-open");
      return;
    }
    const openBtn = event.target.closest("[data-folder-file]");
    if (openBtn) {
      const id = decodeURIComponent(openBtn.dataset.folderFile);
      openDocument(id);
      if (isDrawerLayout()) document.body.classList.remove("sidebar-open");
    }
  });
}
let folderFilesCache = { key: "", activeId: "" };
async function renderFolderFiles() {
  const section = $("folderFilesSection");
  const list = $("folderFilesList");
  if (!section || !list) return;
  bindFolderFiles();
  const folderId = currentBook ? bookFolder(currentBook.id) : "";
  const folder = folderId ? folderById(folderId) : null;
  if (!currentBook || !folder) {
    section.hidden = true;
    list.replaceChildren();
    folderFilesCache = { key: "", activeId: "" };
    return;
  }
  const snap = await getLibrarySnapshot();
  const siblings = [...(snap.agg.directBooks.get(folderId) || [])];
  if (!siblings.length) {
    section.hidden = true;
    list.replaceChildren();
    folderFilesCache = { key: "", activeId: "" };
    return;
  }
  const titles = new Map(siblings.map((book) => [book.id, bookDisplayTitle(book)]));
  siblings.sort((a, b) => titles.get(a.id).localeCompare(titles.get(b.id), "es", { sensitivity: "base", numeric: true }));
  const canSplit = window.innerWidth >= SPLIT_MIN_VIEWPORT;
  const listKey = `${folderId}|${folder.name}|${canSplit ? 1 : 0}|${siblings.map((b) => `${b.id}:${titles.get(b.id)}`).join("\0")}`;
  $("folderFilesLabel").textContent = folder.name;
  section.hidden = false;
  if (folderFilesCache.key === listKey && list.childElementCount === siblings.length) {
    // Misma carpeta y misma lista de archivos: solo movemos el estado activo en O(1).
    if (folderFilesCache.activeId !== currentBook.id) {
      const prevRow = list.querySelector(".folder-file-row.is-active");
      if (prevRow) {
        prevRow.classList.remove("is-active");
        prevRow.querySelector(".folder-file-open")?.removeAttribute("aria-current");
      }
      const nextBtn = list.querySelector(`[data-folder-file="${CSS.escape(encodeURIComponent(currentBook.id))}"]`);
      const nextRow = nextBtn?.closest(".folder-file-row");
      if (nextRow) {
        nextRow.classList.add("is-active");
        nextBtn.setAttribute("aria-current", "page");
      }
      folderFilesCache.activeId = currentBook.id;
    }
    return;
  }
  const splitIcon = canSplit ? iconSvg("split") : "";
  list.innerHTML = siblings
    .map((book) => {
      const active = book.id === currentBook?.id;
      const title = titles.get(book.id);
      const badge = docFormatBadge(book);
      const enc = encodeURIComponent(book.id);
      return `<div class="folder-file-row${active ? " is-active" : ""}"><button type="button" class="folder-file-open" data-folder-file="${enc}" title="${escapeHtml(book.name)}"${active ? ' aria-current="page"' : ""}><span class="folder-file-badge">${escapeHtml(badge)}</span><span class="folder-file-name">${escapeHtml(title)}</span></button>${canSplit ? `<button type="button" class="folder-file-split" data-folder-split="${enc}" title="Abrir al lado (vista dividida)" aria-label="Abrir ${escapeHtml(title)} en vista dividida">${splitIcon}</button>` : ""}</div>`;
    })
    .join("");
  folderFilesCache = { key: listKey, activeId: currentBook.id };
}
// Un solo editor para todos los documentos de texto (se crea la primera vez).
function ensureCodeEditor(mod) {
  const host = $("codeWorkspace");
  if (!codeWorkspace.editor) {
    codeWorkspace.editor = mod.createCodeEditor(host, {
      onChange(nextVal) {
        if (codeWorkspace.kind === "html") return noteHtmlEdit(nextVal);
        markdownContent = nextVal;
        clearTimeout(codeWorkspace.outlineTimer);
        codeWorkspace.outlineTimer = setTimeout(() => {
          if (codeWorkspace.active && currentBook?.id === codeWorkspace.docId) {
            applyCodeOutline(nextVal, codeWorkspace.langId, codeWorkspace.mod);
          }
        }, 280);
      },
      onSave(nextVal) {
        saveEditableDocument(nextVal);
      },
      onModeChange() {
        const preview = host.querySelector(".ce-preview-pane");
        if (preview) styleReader(preview, readerPrefs());
        if (searchRawQuery && searchRegex) {
          const mode = codeWorkspace.editor?.getMode();
          if (mode === "code" || mode === "split") {
            codeWorkspace.editor?.setSearch(searchRegex, Math.max(0, searchIndex));
          } else if (preview) {
            highlightReflowMatches(preview, searchRegex, currentBook?.kind || "code");
          }
        }
      },
      onCursor({ line, col, lines, lang: langLabel }) {
        if (!codeWorkspace.active) return;
        $("pageStatus").textContent = `Línea ${line}, col ${col} · ${lines} línea${lines === 1 ? "" : "s"}`;
        $("toolbarPageCount").textContent = `${langLabel} · ${lines} lín.`;
      },
      onPreviewRendered(previewEl) {
        styleReader(previewEl, readerPrefs());
        hydrateMathInElement(previewEl);
      },
    });
  }
  return codeWorkspace.editor;
}
async function openEditableTextDoc(rec, superseded = () => false, { initialMode = null } = {}) {
  flushReadingSession(true);
  flushNotebook();
  setStickyPlacement(false);
  if (activeStickyId) closeStickyEditor();
  const [text, mod] = await Promise.all([rec.blob.text(), loadCodeEditorModule()]);
  if (superseded()) return;
  const changedMeta = rec.pages !== 1;
  touchBookOpened(rec);
  rec.pages = 1;
  if (changedMeta && !superseded()) await dbPut(dbRecordForSave(rec));
  if (superseded()) return;
  const isMarkdown = rec.kind === "markdown";
  const lang = isMarkdown ? { id: "markdown", label: "Markdown", badge: "MD" } : mod.detectCodeLanguage(rec.name);
  markdownContent = text;
  clearSearch();
  resetRenderEngine();
  teardownContinuous();
  viewMode = "single";
  $("continuousView").hidden = true;
  $("facingWrap").hidden = true;
  $("viewer").classList.remove("double-mode");
  pdfDoc = null;
  currentBook = rec;
  assistantLoadDocument();
  boardLoadDocument();
  resetAnnotationHistory();
  migrateLegacyPageNotes();
  currentPage = 1;
  reflowMode = isMarkdown;
  document.body.classList.toggle("reflow-mode", isMarkdown);
  document.body.classList.add("has-doc", "is-code-doc");
  document.body.classList.toggle("is-md-doc", isMarkdown);
  $("markerModeBtn").disabled = true;
  $("eraserModeBtn").disabled = true;
  const stats = getReadingStats(rec.id);
  stats.pageChars[1] = text.replace(/[#*_`>\-]/g, "").length;
  saveReadingStats(rec.id, stats);
  $("emptyState").hidden = true;
  $("canvasWrap").hidden = true;
  $("reflowReader").hidden = true;
  const host = $("codeWorkspace");
  host.hidden = false;
  codeWorkspace.mod = mod;
  codeWorkspace.docId = rec.id;
  codeWorkspace.kind = rec.kind;
  codeWorkspace.langId = lang.id;
  codeWorkspace.active = true;
  ensureCodeEditor(mod);
  const preferredMode =
    initialMode ||
    (isMarkdown ? kv.getItem(key(rec.id, "md-mode")) || "preview" : lang.id === "csv" || lang.id === "tsv" ? "table" : "code");
  codeWorkspace.editor.load({ value: text, name: rec.name, kind: rec.kind, mode: preferredMode });
  $("docTitle").textContent = bookCustomTitle(rec.id) || rec.name;
  $("docMeta").textContent = `${lang.label} · ${rec.handle ? "en tu ordenador" : "guardado localmente"}`;
  $("pageStatus").hidden = false;
  $("pageTotal").textContent = "";
  $("pageJump").hidden = true;
  $("toolbarPage").value = 1;
  $("toolbarPage").disabled = true;
  $("toolbarPage").hidden = true;
  $("toolbarPrev").disabled = true;
  $("toolbarNext").disabled = true;
  $("pageScrubber").disabled = true;
  $("progressBar").style.width = "0";
  $("reflowControls").hidden = !isMarkdown;
  document.querySelectorAll("[data-reading-mode]").forEach((button) =>
    button.classList.toggle("active", button.dataset.readingMode === "reflow"),
  );
  applyReflowPreferences();
  applyCodeOutline(text, lang.id, mod);
  renderBookmarks();
  updateBookmarkButton();
  renderAnnotationList();
  renderFolderFiles();
  await renderLibrary();
  document.body.classList.remove("sidebar-open");
  markReadingActivity();
}
async function openMarkdownStored(rec, superseded = () => false, options = {}) {
  return openEditableTextDoc(rec, superseded, options);
}
async function openCodeStored(rec, superseded = () => false, options = {}) {
  return openEditableTextDoc(rec, superseded, options);
}
// ---- Libros EPUB ----
// Se abren en el lector adaptable (con los temas y ajustes de lectura), con
// los capítulos uno tras otro. Cada capítulo cuenta como una «página» para el
// progreso, el tiempo restante y el índice. Las imágenes se cargan al
// acercarse a ellas.
const epubState = { urls: [], observer: null, chapters: [], scrollTimer: 0 };
function closeEpubResources() {
  epubState.observer?.disconnect();
  epubState.observer = null;
  epubState.urls.forEach((url) => URL.revokeObjectURL(url));
  epubState.urls = [];
  epubState.chapters = [];
  epubState.book = null;
  clearTimeout(epubState.scrollTimer);
}
function epubImageObserver() {
  epubState.observer?.disconnect();
  epubState.observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const img = entry.target;
        epubState.observer.unobserve(img);
        const path = img.dataset.epubSrc;
        const book = epubState.book;
        book?.readBytes(path).then((bytes) => {
          if (!bytes || epubState.book !== book) return;
          const url = URL.createObjectURL(new Blob([bytes], { type: mediaTypeFor(path, "image/jpeg") }));
          epubState.urls.push(url);
          img.src = url;
        });
      }
    },
    { root: $("viewer"), rootMargin: "1500px 0px" },
  );
  $("reflowReader").querySelectorAll("img[data-epub-src]").forEach((img) => epubState.observer.observe(img));
}
// Texto de cada capítulo (para buscar en toda la biblioteca).
async function epubPlainPages(rec) {
  const book = await openEpub(await rec.blob.arrayBuffer());
  const parser = new DOMParser();
  const pages = [];
  for (const chapter of book.chapters) {
    const html = (await book.readText(chapter.href)) || "";
    pages.push(parser.parseFromString(html, "text/html").body?.textContent.replace(/\s+/g, " ").trim() || "");
  }
  return pages;
}
async function epubCoverBlob(rec) {
  const book = await openEpub(await rec.blob.arrayBuffer());
  let bytes = book.coverHref ? await book.readBytes(book.coverHref) : null;
  // Sin portada declarada: la primera imagen del primer capítulo.
  if (!bytes) {
    const first = (await book.readText(book.chapters[0].href)) || "";
    const src = first.match(/<img[^>]+src=["']([^"']+)/i)?.[1] || first.match(/xlink:href=["']([^"']+)/i)?.[1];
    if (src) bytes = await book.readBytes(resolvePath(book.chapters[0].href, src));
  }
  if (!bytes) return null;
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mediaTypeFor(book.coverHref || "x.jpg", "image/jpeg") }));
  const canvas = document.createElement("canvas");
  canvas.width = 360;
  canvas.height = Math.round((bitmap.height / bitmap.width) * 360);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
}
function epubCurrentChapter() {
  const viewer = $("viewer");
  const top = viewer.getBoundingClientRect().top + 80;
  let current = 0;
  for (const section of $("reflowReader").querySelectorAll(".epub-chapter")) {
    if (section.getBoundingClientRect().top <= top) current = Number(section.dataset.chapter);
    else break;
  }
  return current;
}
function epubProgress() {
  const viewer = $("viewer");
  const max = Math.max(1, viewer.scrollHeight - viewer.clientHeight);
  return Math.max(0, Math.min(1, viewer.scrollTop / max));
}
function updateEpubChrome() {
  if (currentBook?.kind !== "epub") return;
  const chapter = epubCurrentChapter();
  const total = epubState.chapters.length;
  const progress = epubProgress();
  if (currentPage !== chapter + 1) {
    flushReadingSession(false);
    currentPage = chapter + 1;
    readingSession.page = currentPage;
    kv.setItem(key(currentBook.id, "page"), String(currentPage));
    updateOutlineSelection();
    updateBookmarkButton();
  }
  const title = epubState.chapters[chapter]?.title;
  $("pageStatus").textContent = `${title ? `${title} · ` : ""}Capítulo ${chapter + 1} de ${total} · ${Math.round(progress * 100)} %`;
  $("progressBar").style.width = `${progress * 100}%`;
  $("toolbarPage").value = String(chapter + 1);
  $("toolbarPrev").disabled = chapter <= 0;
  $("toolbarNext").disabled = chapter >= total - 1;
}
function saveEpubPosition() {
  if (currentBook?.kind !== "epub") return;
  const chapter = epubCurrentChapter();
  const section = $("reflowReader").querySelector(`.epub-chapter[data-chapter="${chapter}"]`);
  const viewer = $("viewer");
  const ratio = section ? Math.max(0, Math.min(1, (viewer.scrollTop - section.offsetTop) / Math.max(1, section.offsetHeight))) : 0;
  setJSON(key(currentBook.id, "epub-position"), { chapter, ratio });
}
function scrollEpubTo(anchorId, { smooth = false } = {}) {
  const target = anchorId && document.getElementById(anchorId);
  if (!target) return false;
  const viewer = $("viewer");
  viewer.scrollTo({ top: Math.max(0, viewer.scrollTop + target.getBoundingClientRect().top - viewer.getBoundingClientRect().top - 24), behavior: smooth ? "smooth" : "auto" });
  return true;
}
function stepEpubChapter(direction) {
  const next = Math.max(0, Math.min(epubState.chapters.length - 1, epubCurrentChapter() + direction));
  scrollEpubTo(chapterAnchor(next));
}
// Nota al pie o enlace interno: vista previa del destino (como en los PDF).
function epubLinkPreview(link, delay) {
  const id = link.getAttribute("href").slice(1);
  const target = document.getElementById(id);
  if (!target) return;
  const block = target.closest("aside, li, p, section, div") || target;
  const node = document.createElement("div");
  node.className = "hp-text reflow-reader";
  styleReader(node);
  const clone = (block.matches(".epub-chapter") ? target : block).cloneNode(true);
  clone.querySelectorAll("[id]").forEach((element) => element.removeAttribute("id"));
  clone.removeAttribute("id");
  node.append(clone);
  const chapter = Number(target.closest(".epub-chapter")?.dataset.chapter || 0);
  const isNote = /note|footnote|endnote|rearnote/.test(target.closest("[data-epub-type]")?.dataset.epubType || "") || /^\[?\d+\]?$/.test(link.textContent.trim());
  requestPreview(link.getBoundingClientRect(), `epub:${id}`, async () => ({
    label: isNote ? "Nota" : epubState.chapters[chapter]?.title || `Capítulo ${chapter + 1}`,
    page: null,
    node,
    go: () => scrollEpubTo(id, { smooth: true }),
  }), delay);
}
async function openEpubStored(rec, superseded = () => false) {
  flushReadingSession(true);
  flushNotebook();
  setStickyPlacement(false);
  if (activeStickyId) closeStickyEditor();
  const book = await openEpub(await rec.blob.arrayBuffer());
  if (superseded()) return;
  closeEpubResources();
  epubState.book = book;
  const chapterIndexByHref = new Map(book.chapters.map((chapter, index) => [chapter.href, index]));
  // Título de cada capítulo: el del índice, o el primer encabezado.
  const tocTitles = new Map();
  const collect = (entries) => entries.forEach((entry) => {
    const path = entry.href.split("#")[0];
    if (!tocTitles.has(path)) tocTitles.set(path, entry.label);
    collect(entry.children);
  });
  collect(book.toc);
  const reader = $("reflowReader");
  const sections = [];
  const texts = [];
  const stats = getReadingStats(rec.id);
  for (const [index, chapter] of book.chapters.entries()) {
    const xhtml = (await book.readText(chapter.href)) || "";
    if (superseded()) return closeEpubResources();
    const section = document.createElement("section");
    section.className = "epub-chapter";
    section.dataset.chapter = String(index);
    section.id = chapterAnchor(index);
    section.append(cleanChapter(xhtml, { chapterIndex: index, chapterHref: chapter.href, chapterIndexByHref }));
    const text = section.textContent.replace(/\s+/g, " ").trim();
    texts.push(text);
    stats.pageChars[index + 1] = text.length;
    epubState.chapters.push({ title: tocTitles.get(chapter.href) || section.querySelector("h1, h2, h3")?.textContent.replace(/\s+/g, " ").trim() || "" });
    sections.push(section);
  }
  saveReadingStats(rec.id, stats);
  const changedMeta = rec.pages !== book.chapters.length || (book.title && rec.title !== book.title) || (book.author && rec.author !== book.author);
  touchBookOpened(rec);
  rec.pages = book.chapters.length;
  if (book.title) rec.title = book.title;
  if (book.author) rec.author = book.author;
  if (changedMeta && !superseded()) await dbPut(dbRecordForSave(rec));
  if (superseded()) return closeEpubResources();
  markdownContent = texts.join("\n\n");
  clearSearch();
  resetRenderEngine();
  teardownContinuous();
  viewMode = "single";
  $("continuousView").hidden = true;
  $("facingWrap").hidden = true;
  $("viewer").classList.remove("double-mode");
  pdfDoc = null;
  currentBook = rec;
  assistantLoadDocument();
  boardLoadDocument();
  resetAnnotationHistory();
  resetNavHistory();
  reflowMode = true;
  document.body.classList.add("reflow-mode");
  $("markerModeBtn").disabled = true;
  $("eraserModeBtn").disabled = true;
  $("emptyState").hidden = true;
  $("canvasWrap").hidden = true;
  $("reflowReader").hidden = false;
  document.body.classList.add("has-doc");
  reader.replaceChildren(...sections);
  reader.lang = book.language || "";
  reader.classList.add("is-epub");
  $("docTitle").textContent = bookCustomTitle(rec.id) || book.title || libraryDisplayName(rec.name);
  $("docMeta").textContent = [book.author, "EPUB · guardado localmente"].filter(Boolean).join(" · ");
  $("pageStatus").hidden = false;
  $("pageTotal").textContent = "";
  $("pageJump").hidden = true;
  $("toolbarPage").disabled = true;
  $("toolbarPageCount").textContent = `/ ${book.chapters.length}`;
  $("pageScrubber").disabled = true;
  $("reflowControls").hidden = false;
  document.querySelectorAll("[data-reading-mode]").forEach((button) => button.classList.toggle("active", button.dataset.readingMode === "reflow"));
  // Índice del libro en la barra lateral.
  let outlineId = 0;
  const toOutline = (entries, depth) =>
    entries.map((entry) => {
      const [path, hash] = entry.href.split("#");
      const chapter = chapterIndexByHref.get(path);
      return { id: String(outlineId++), title: entry.label, page: chapter === undefined ? null : chapter + 1, anchor: chapter === undefined ? "" : chapterAnchor(chapter, hash), depth, children: toOutline(entry.children, depth + 1) };
    });
  outlineTree = toOutline(book.toc.length ? book.toc : book.chapters.map((chapter, index) => ({ label: epubState.chapters[index].title || `Capítulo ${index + 1}`, href: chapter.href, children: [] })), 0);
  outlineExpanded.clear();
  activeOutlineId = "";
  $("outlineTools").hidden = !flattenOutline().some((node) => node.children.length);
  $("outlineFilterWrap").hidden = flattenOutline().length < 12;
  if (flattenOutline().length <= 24) flattenOutline().forEach((node) => node.children.length && outlineExpanded.add(node.id));
  applyReflowPreferences();
  epubImageObserver();
  // Volver a donde se dejó.
  const saved = getJSON(key(rec.id, "epub-position"), null);
  currentPage = (saved?.chapter || 0) + 1;
  requestAnimationFrame(() => {
    const section = reader.querySelector(`.epub-chapter[data-chapter="${saved?.chapter || 0}"]`);
    $("viewer").scrollTop = section && saved ? section.offsetTop + (saved.ratio || 0) * section.offsetHeight : 0;
    updateEpubChrome();
    updateOutlineSelection(true);
  });
  renderBookmarks();
  updateBookmarkButton();
  renderAnnotationList();
  renderFolderFiles();
  await renderLibrary();
  document.body.classList.remove("sidebar-open");
  markReadingActivity();
}
let epubScrollFrame = 0;
$("viewer").addEventListener("scroll", () => {
  if (currentBook?.kind !== "epub") return;
  if (!epubScrollFrame) epubScrollFrame = requestAnimationFrame(() => {
    epubScrollFrame = 0;
    updateEpubChrome();
  });
  clearTimeout(epubState.scrollTimer);
  epubState.scrollTimer = setTimeout(saveEpubPosition, 400);
  markReadingActivity();
}, { passive: true });
window.addEventListener("pagehide", saveEpubPosition);
document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && saveEpubPosition());
// Enlaces internos del libro (notas al pie, referencias): vista previa al
// pasar el ratón; con el dedo, el primer toque la abre y el segundo salta.
{
  const reader = $("reflowReader");
  let tapKind = "mouse",
    previewOpen = false;
  reader.addEventListener("pointerdown", (event) => {
    const link = event.target.closest?.("a[data-epub-link]");
    if (!link) return;
    tapKind = event.pointerType || "mouse";
    previewOpen = hoverPreview.key === `epub:${link.getAttribute("href").slice(1)}` && hoverPreview.el && !hoverPreview.el.hidden;
  });
  reader.addEventListener("click", (event) => {
    const link = event.target.closest?.("a[href^='#']");
    if (!link || (currentBook?.kind !== "epub" && currentBook?.kind !== "html")) return;
    event.preventDefault();
    if (currentBook.kind === "html") return scrollEpubTo(link.getAttribute("href").slice(1), { smooth: true });
    if (tapKind === "touch" && !previewOpen) return epubLinkPreview(link, 0);
    hidePreview();
    scrollEpubTo(link.getAttribute("href").slice(1), { smooth: true });
  });
  reader.addEventListener("pointerover", (event) => {
    const link = event.target.closest?.("a[data-epub-link]");
    if (link && event.pointerType !== "touch" && currentBook?.kind === "epub") epubLinkPreview(link);
  });
  reader.addEventListener("pointerout", (event) => {
    if (event.target.closest?.("a[data-epub-link]") && event.pointerType !== "touch") scheduleHidePreview();
  });
}
// ---- Documentos HTML ----
// Dos vistas (ver html-doc.js): «Original», la página tal cual en un marco
// aislado, y «Lectura», su texto limpio en el lector adaptable (temas,
// tipografía, búsqueda, voz, asistente). El índice sale de los encabezados y
// la posición (proporción recorrida) se recuerda y se comparte entre vistas.
const htmlState = { frame: null, view: "original", headings: [], source: "", title: "", ratio: 0, zoom: 1, pendingRestore: null, saveTimer: 0, readableReady: false, frameReady: false, findToken: 0, pendingFind: null, pendingSearchJump: null, pendingPrint: false, activeHeading: -1, encoding: null, crlf: false, stale: false, viewToken: 0 };
// localStorage de las páginas HTML (ver el puente en html-doc.js): uno para
// todos los documentos, como los archivos abiertos en el navegador.
const HTML_STORAGE_KEY = "paper.html-storage";
const HTML_ZOOM_MIN = 0.5;
const HTML_ZOOM_MAX = 2.5;
function closeHtmlView() {
  saveHtmlPosition();
  if (htmlState.frame) {
    htmlState.frame.srcdoc = "";
    htmlState.frame.remove();
  }
  htmlState.frame = null;
  htmlState.headings = [];
  htmlState.source = "";
  htmlState.pendingRestore = null;
  htmlState.zoom = 1;
  htmlState.readableReady = false;
  htmlState.frameReady = false;
  htmlState.findToken++;
  htmlState.pendingFind = null;
  htmlState.pendingSearchJump = null;
  htmlState.activeHeading = -1;
  htmlState.pendingPrint = false;
  htmlState.view = "original";
  htmlState.encoding = null;
  htmlState.stale = false;
  htmlState.viewToken++;
  $("toolbarPage").hidden = false;
  document.body.classList.remove("html-original", "is-html-doc");
  if ($("htmlModeSwitch")) $("htmlModeSwitch").hidden = true;
  $("reflowReader").classList.remove("is-html");
}
function htmlExtractMeta(source) {
  const doc = new DOMParser().parseFromString(source, "text/html");
  const headings = [...(doc.body?.querySelectorAll("h1, h2, h3") || [])]
    .map((heading, index) => {
      if (!heading.id) heading.id = `paper-h-${index}`;
      return { index, level: Number(heading.localName[1]), title: heading.textContent.replace(/\s+/g, " ").trim(), anchor: chapterAnchor(0, heading.id) };
    })
    .filter((heading) => heading.title);
  const lang = doc.documentElement?.getAttribute("lang") || source.match(/<html[^>]*\blang\s*=\s*["']?([\w-]+)/i)?.[1] || "";
  return { doc, headings, lang };
}
// Texto limpio para «Lectura» y para buscar: sin scripts, estilos ni eventos.
// Solo se conservan las imágenes incrustadas (data:) o seguras (https:); las
// rutas relativas apuntan a archivos que no están en la biblioteca.
function htmlReadable(source, meta = null) {
  const { doc, headings, lang } = meta || htmlExtractMeta(source);
  const fragment = cleanChapter(doc, {
    chapterIndex: 0,
    chapterHref: "documento.html",
    chapterIndexByHref: new Map([["documento.html", 0]]),
    imageSrc: (src) => (/^(data:image\/|https:)/i.test(src.trim()) ? src.trim() : null),
  });
  const holder = document.createElement("div");
  holder.append(fragment);
  return { holder, text: holder.textContent.replace(/\s+/g, " ").trim(), headings, lang };
}
function ensureHtmlReadable(meta = null) {
  if (htmlState.readableReady || currentBook?.kind !== "html" || !htmlState.source) return;
  const { holder, text, lang } = htmlReadable(htmlState.source, meta);
  markdownContent = text;
  const stats = getReadingStats(currentBook.id);
  if (stats.pageChars[1] !== text.length) {
    stats.pageChars[1] = text.length;
    saveReadingStats(currentBook.id, stats);
  }
  const reader = $("reflowReader");
  reader.replaceChildren(...holder.childNodes);
  if (looksScriptRendered(htmlState.source, text)) {
    const note = document.createElement("p");
    note.className = "html-script-note";
    note.textContent = "Esta página se construye con JavaScript: su contenido completo está en la vista «Original» (menú Vista).";
    reader.prepend(note);
  }
  reader.classList.add("is-html");
  reader.lang = lang;
  htmlState.readableReady = true;
}
async function htmlPlainPages(rec) {
  return [htmlReadable(decodeHtml(await rec.blob.arrayBuffer())).text];
}
function htmlOutline(headings) {
  const top = Math.min(...headings.map((heading) => heading.level));
  const roots = [];
  const stack = [];
  headings.forEach((heading, i) => {
    const node = { id: String(i), title: heading.title, page: null, anchor: heading.anchor, headingIndex: heading.index, depth: 0, children: [] };
    const level = heading.level - top;
    while (stack.length && stack.at(-1).level >= level) stack.pop();
    node.depth = stack.length;
    (stack.length ? stack.at(-1).node.children : roots).push(node);
    stack.push({ level, node });
  });
  return roots;
}
function syncHtmlOutlineSelection(headingIndex) {
  if (currentBook?.kind !== "html" || !outlineTree.length || !Number.isInteger(headingIndex) || headingIndex < 0) return;
  if (headingIndex === htmlState.activeHeading) return;
  htmlState.activeHeading = headingIndex;
  let best = null;
  for (const node of flattenOutline()) {
    if (node.headingIndex <= headingIndex) best = node;
    else break;
  }
  const nextId = best?.id || "";
  if (nextId === activeOutlineId) return;
  activeOutlineId = nextId;
  outlineAncestors(nextId).forEach((id) => outlineExpanded.add(id));
  renderOutlineTree();
  const row = $("outlineList").querySelector(".outline-item.active");
  const sidebarVisible = document.body.classList.contains("sidebar-open") || (!isDrawerLayout() && !document.body.classList.contains("sidebar-collapsed"));
  if (row && sidebarVisible && !$("sidebarContentsPanel").hidden) row.scrollIntoView({ block: "nearest" });
}
function applyHtmlOutline(headings) {
  outlineTree = headings.length ? htmlOutline(headings) : [];
  outlineExpanded.clear();
  activeOutlineId = "";
  htmlState.activeHeading = -1;
  $("outlineTools").hidden = !flattenOutline().some((node) => node.children.length);
  $("outlineFilterWrap").hidden = flattenOutline().length < 12;
  if (flattenOutline().length <= 24) flattenOutline().forEach((node) => node.children.length && outlineExpanded.add(node.id));
  if (outlineTree.length) renderOutlineTree();
  else $("outlineList").innerHTML = '<span class="outline-empty">Este documento no tiene secciones.</span>';
}
async function openHtmlStored(rec, superseded = () => false, { initialMode = null } = {}) {
  flushReadingSession(true);
  flushNotebook();
  setStickyPlacement(false);
  if (activeStickyId) closeStickyEditor();
  const bytes = await rec.blob.arrayBuffer();
  const source = decodeHtml(bytes);
  if (superseded()) return;
  const meta = htmlExtractMeta(source);
  const title = htmlTitle(source);
  const changedMeta = rec.pages !== 1 || (title && rec.title !== title);
  touchBookOpened(rec);
  rec.pages = 1;
  if (title) rec.title = title;
  if (changedMeta && !superseded()) await dbPut(dbRecordForSave(rec));
  if (superseded()) return;
  closeHtmlView();
  markdownContent = "";
  clearSearch();
  resetRenderEngine();
  teardownContinuous();
  viewMode = "single";
  $("continuousView").hidden = true;
  $("facingWrap").hidden = true;
  $("viewer").classList.remove("double-mode");
  pdfDoc = null;
  currentBook = rec;
  assistantLoadDocument();
  boardLoadDocument();
  resetAnnotationHistory();
  resetNavHistory();
  currentPage = 1;
  $("markerModeBtn").disabled = true;
  $("eraserModeBtn").disabled = true;
  $("emptyState").hidden = true;
  $("canvasWrap").hidden = true;
  document.body.classList.add("has-doc", "is-html-doc");
  if ($("htmlModeSwitch")) $("htmlModeSwitch").hidden = false;
  htmlState.source = source;
  htmlState.encoding = htmlEncoding(bytes);
  htmlState.crlf = source.includes("\r\n");
  htmlState.title = title || libraryDisplayName(rec.name);
  htmlState.headings = meta.headings;
  htmlState.ratio = Math.min(1, Math.max(0, Number(getJSON(key(rec.id, "html-position"), null)?.ratio) || 0));
  htmlState.zoom = Math.min(HTML_ZOOM_MAX, Math.max(HTML_ZOOM_MIN, Number(kv.getItem(key(rec.id, "html-zoom"))) || 1));
  $("docTitle").textContent = bookCustomTitle(rec.id) || htmlState.title;
  $("docMeta").textContent = `HTML · ${rec.handle ? "en tu ordenador" : "guardado localmente"}`;
  $("pageStatus").textContent = "Documento HTML";
  $("pageStatus").hidden = false;
  $("pageTotal").textContent = "";
  $("pageJump").hidden = true;
  $("toolbarPage").value = 1;
  $("toolbarPage").disabled = true;
  $("toolbarPage").hidden = true;
  $("toolbarPrev").disabled = true;
  $("toolbarNext").disabled = true;
  $("pageScrubber").disabled = true;
  // Índice: los encabezados h1–h3 de la página.
  applyHtmlOutline(meta.headings);
  const initialView = initialMode === "code" ? "code" : kv.getItem(key(rec.id, "html-view")) === "reflow" ? "reflow" : "original";
  if (initialView === "reflow") ensureHtmlReadable(meta);
  else {
    const prepareIdle = () => currentBook?.id === rec.id && ensureHtmlReadable();
    if ("requestIdleCallback" in window) requestIdleCallback(prepareIdle, { timeout: 2000 });
    else setTimeout(prepareIdle, 400);
  }
  applyReflowPreferences();
  await setHtmlView(initialView);
  if (superseded()) return;
  renderBookmarks();
  updateBookmarkButton();
  renderAnnotationList();
  renderFolderFiles();
  await renderLibrary();
  document.body.classList.remove("sidebar-open");
  markReadingActivity();
}
// ---- Vista «Código» de los HTML ----
// El mismo editor que el resto de archivos. `htmlState.source` sigue lo que se
// escribe, así «Original» y «Lectura» enseñan los cambios aunque no estén
// guardados; el editor conserva el borrador al cambiar de vista.
function htmlDraftDirty() {
  return Boolean(currentBook?.kind === "html" && codeWorkspace.docId === currentBook.id && codeWorkspace.editor?.isDirty());
}
function noteHtmlEdit(source) {
  htmlState.source = source;
  htmlState.stale = true;
  htmlState.readableReady = false;
  clearTimeout(codeWorkspace.outlineTimer);
  codeWorkspace.outlineTimer = setTimeout(() => {
    if (!codeWorkspace.active || currentBook?.id !== codeWorkspace.docId) return;
    htmlState.headings = htmlExtractMeta(htmlState.source).headings;
    applyHtmlOutline(htmlState.headings);
  }, 280);
}
function noteHtmlSaved(source, payload) {
  htmlState.encoding = { encoding: "utf-8", bom: payload.startsWith("\ufeff") };
  const title = htmlTitle(source);
  if (title) currentBook.title = title;
  htmlState.title = title || libraryDisplayName(currentBook.name);
  $("docTitle").textContent = bookCustomTitle(currentBook.id) || htmlState.title;
}
function showHtmlCode() {
  const host = $("codeWorkspace");
  const editor = ensureCodeEditor(codeWorkspace.mod);
  host.hidden = false;
  $("reflowReader").hidden = true;
  if (htmlState.frame) htmlState.frame.hidden = true;
  $("viewer").scrollTop = 0;
  $("progressBar").style.width = "0";
  codeWorkspace.active = true;
  if (codeWorkspace.docId === currentBook.id) return editor.refresh();
  codeWorkspace.docId = currentBook.id;
  codeWorkspace.kind = "html";
  codeWorkspace.langId = "xml";
  editor.load({ value: htmlState.source.replace(/\r\n?/g, "\n"), name: currentBook.name, kind: "html", mode: "code" });
}
function leaveHtmlCode() {
  clearTimeout(codeWorkspace.outlineTimer);
  codeWorkspace.editor?.setSearch(null, -1);
  codeWorkspace.active = false;
  $("codeWorkspace").hidden = true;
  if (!htmlState.stale) return;
  // La página cambió: el marco y el índice se rehacen con lo escrito.
  htmlState.stale = false;
  htmlState.frame?.remove();
  htmlState.frame = null;
  htmlState.frameReady = false;
  htmlState.headings = htmlExtractMeta(htmlState.source).headings;
  applyHtmlOutline(htmlState.headings);
  if (htmlDraftDirty()) toast("Con los cambios sin guardar (Ctrl+S para guardarlos)");
}
// Línea del código donde está el encabezado h1–h3 número `index`.
function htmlHeadingLine(source, index) {
  const blank = (text) => text.replace(/[^\n]/g, " ");
  const clean = source.replace(/<!--[\s\S]*?-->|<(script|style|template|textarea|title)\b[\s\S]*?<\/\1\s*>/gi, blank);
  const pattern = /<h[1-3](?=[\s>])/gi;
  let match;
  for (let i = 0; (match = pattern.exec(clean)); i++) if (i === index) return clean.slice(0, match.index).split("\n").length;
  return 0;
}
// «original», «reflow» (Lectura) o «code» (Código). El editor se carga la
// primera vez que hace falta; si mientras tanto se elige otra vista, gana la última.
async function setHtmlView(mode) {
  if (currentBook?.kind !== "html") return;
  const token = ++htmlState.viewToken;
  if (mode === "code" && !codeWorkspace.mod) {
    try {
      const mod = await loadCodeEditorModule();
      codeWorkspace.mod = mod;
    } catch (error) {
      console.error("No se pudo cargar el editor", error);
      toast("No se pudo cargar el editor");
      if (token === htmlState.viewToken && !htmlState.frame && htmlState.view === "original") applyHtmlView("original");
      return;
    }
    if (token !== htmlState.viewToken) return;
  }
  applyHtmlView(mode);
}
// «Original» o «Lectura». El marco se conserva al pasar a Lectura,
// así volver a «Original» es instantáneo.
function applyHtmlView(mode) {
  const code = mode === "code";
  const reflow = mode === "reflow";
  const original = !code && !reflow;
  const leavingCode = codeWorkspace.active && !code;
  htmlState.view = code ? "code" : reflow ? "reflow" : "original";
  if (leavingCode) leaveHtmlCode();
  // Al reabrir se vuelve a la última vista de lectura, no al código.
  if (!code) kv.setItem(key(currentBook.id, "html-view"), htmlState.view);
  reflowMode = reflow;
  document.body.classList.toggle("reflow-mode", reflow);
  document.body.classList.toggle("is-code-doc", code);
  document.body.classList.toggle("html-original", original);
  $("reflowReader").hidden = !reflow;
  $("reflowControls").hidden = !reflow;
  document.querySelectorAll("[data-reading-mode]").forEach((button) => button.classList.toggle("active", button.dataset.readingMode === currentReadingMode()));
  document.querySelectorAll("#htmlModeSwitch [data-html-view]").forEach((button) => {
    const active = button.dataset.htmlView === htmlState.view;
    button.setAttribute("aria-checked", String(active));
    button.classList.toggle("active", active);
  });
  if (code) showHtmlCode();
  else if (original) {
    if (!htmlState.frame) {
      const frame = document.createElement("iframe");
      frame.className = "html-frame";
      frame.setAttribute("sandbox", FRAME_SANDBOX);
      frame.referrerPolicy = "no-referrer";
      frame.title = htmlState.title;
      htmlState.frameReady = false;
      frame.srcdoc = originalHtmlDocument(htmlState.source, { storage: getJSON(HTML_STORAGE_KEY, {}), zoom: htmlState.zoom });
      // Red de seguridad: si un script de la página navega el marco a otra
      // dirección (relativa, que acabaría cargando el lector dentro), se
      // vuelve a poner el documento.
      let loads = 0;
      frame.addEventListener("load", () => {
        loads++;
        if (loads > 1 && !frame.dataset.resetting) {
          frame.dataset.resetting = "1";
          htmlState.frameReady = false;
          htmlState.pendingRestore = htmlState.ratio;
          frame.srcdoc = originalHtmlDocument(htmlState.source, { storage: getJSON(HTML_STORAGE_KEY, {}), zoom: htmlState.zoom });
          toast("La página intentó abrir otra dirección; se ha vuelto al documento");
        } else if (loads > 1) {
          delete frame.dataset.resetting;
          loads = 1;
        }
      });
      htmlState.frame = frame;
      $("viewer").append(frame);
      htmlState.pendingRestore = htmlState.ratio;
    } else {
      htmlState.frame.hidden = false;
      htmlState.frame.contentWindow?.postMessage({ paperHtml: "restore", ratio: htmlState.ratio }, "*");
    }
    $("viewer").scrollTop = 0;
    updateHtmlZoomLabel();
  } else {
    ensureHtmlReadable();
    if (htmlState.frame) htmlState.frame.hidden = true;
    applyReflowPreferences();
    const size = Number(kv.getItem("paper.reflow-size") || 20);
    $("zoomLabel").textContent = `${size}px`;
    $("zoomLabel").title = `Tamaño de lectura ${size}px`;
    requestAnimationFrame(() => {
      const viewer = $("viewer");
      viewer.scrollTop = (viewer.scrollHeight - viewer.clientHeight) * htmlState.ratio;
    });
  }
  if (!code) updateHtmlProgress();
  if (searchRawQuery && searchRegex && searchScope === "document") {
    searchSignature = "";
    search(searchRawQuery);
  }
}
function updateHtmlProgress() {
  const percent = Math.round(htmlState.ratio * 100);
  $("progressBar").style.width = `${Math.round(htmlState.ratio * 1000) / 10}%`;
  $("toolbarPageCount").textContent = `${percent} %`;
  $("toolbarPageCount").title = `Leído: ${percent} %`;
  $("pageStatus").textContent = `Documento HTML · ${percent} %`;
}
// Zoom de la página original (en «Lectura» cambia el tamaño de letra, como
// en el resto de documentos).
function updateHtmlZoomLabel() {
  const percent = Math.round(htmlState.zoom * 100);
  $("zoomLabel").textContent = `${percent}%`;
  $("zoomLabel").title = `Zoom de la página ${percent}%`;
  $("zoomLabel").setAttribute("aria-label", $("zoomLabel").title);
}
function setHtmlZoom(value) {
  const next = Math.round(Math.min(HTML_ZOOM_MAX, Math.max(HTML_ZOOM_MIN, value)) * 100) / 100;
  if (!currentBook || next === htmlState.zoom) return;
  htmlState.zoom = next;
  kv.setItem(key(currentBook.id, "html-zoom"), String(next));
  htmlState.frame?.contentWindow?.postMessage({ paperHtml: "zoom", value: next }, "*");
  updateHtmlZoomLabel();
}
function saveHtmlPosition() {
  clearTimeout(htmlState.saveTimer);
  if (currentBook?.kind === "html" && htmlState.source) setJSON(key(currentBook.id, "html-position"), { ratio: htmlState.ratio });
}
function noteHtmlScroll(ratio) {
  if (!Number.isFinite(ratio)) return;
  htmlState.ratio = Math.min(1, Math.max(0, ratio));
  updateHtmlProgress();
  updateBookmarkButton();
  clearTimeout(htmlState.saveTimer);
  htmlState.saveTimer = setTimeout(saveHtmlPosition, 400);
  markReadingActivity();
}
function goToHtmlSection(node) {
  if (htmlState.view === "code") {
    const line = htmlHeadingLine(htmlState.source, node.headingIndex);
    if (line) codeWorkspace.editor?.jumpToLine(line);
    else toast("Esa sección la crea un script: no está escrita en el código");
    return;
  }
  if (htmlState.view === "original") htmlState.frame?.contentWindow?.postMessage({ paperHtml: "go", index: node.headingIndex, smooth: true }, "*");
  else scrollEpubTo(node.anchor, { smooth: true });
}
function htmlBookmarks(id = currentBook?.id) {
  if (!id) return [];
  const raw = getJSON(key(id, "html-bookmarks"), []);
  return Array.isArray(raw)
    ? raw
        .filter((item) => item && Number.isFinite(Number(item.ratio)))
        .map((item) => ({ ratio: Math.min(1, Math.max(0, Number(item.ratio))), label: String(item.label || "") }))
    : [];
}
function isHtmlRatioMarked(ratio = htmlState.ratio, list = htmlBookmarks()) {
  return list.some((item) => Math.abs(item.ratio - ratio) < 0.02);
}
function isCurrentBookmarked() {
  if (!currentBook) return false;
  if (currentBook.kind === "html") return isHtmlRatioMarked();
  return getJSON(key(currentBook.id, "bookmarks"), []).includes(currentPage);
}
function goToHtmlRatio(ratio) {
  if (currentBook?.kind !== "html") return;
  const target = Math.min(1, Math.max(0, Number(ratio) || 0));
  // Los marcadores son posiciones de la página, no del código.
  if (htmlState.view === "code") setHtmlView("original");
  if (htmlState.view === "original") {
    if (htmlState.frameReady && htmlState.frame?.contentWindow) {
      htmlState.frame.contentWindow.postMessage({ paperHtml: "restore", ratio: target }, "*");
    } else {
      htmlState.pendingRestore = target;
    }
  } else {
    const viewer = $("viewer");
    const max = viewer.scrollHeight - viewer.clientHeight;
    viewer.scrollTop = Math.max(0, max * target);
  }
  noteHtmlScroll(target);
}
$("htmlModeSwitch")?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-html-view]");
  if (!button || currentBook?.kind !== "html") return;
  setHtmlView(button.dataset.htmlView).then(updateViewMenu);
});
// Mensajes del marco «Original»: solo del marco de este documento y solo los
// que el puente envía (avance, búsqueda, encabezados, atajos y «listo»).
window.addEventListener("message", (event) => {
  const frame = htmlState.frame;
  if (!frame || event.source !== frame.contentWindow || !event.data || typeof event.data !== "object") return;
  if (event.data.paperHtml === "ready") {
    htmlState.frameReady = true;
    if (htmlState.pendingRestore !== null) {
      frame.contentWindow.postMessage({ paperHtml: "restore", ratio: htmlState.pendingRestore }, "*");
      htmlState.pendingRestore = null;
    }
    if (htmlState.pendingFind) {
      const pending = htmlState.pendingFind;
      htmlState.pendingFind = null;
      frame.contentWindow.postMessage(pending, "*");
    }
    if (htmlState.pendingPrint) {
      htmlState.pendingPrint = false;
      frame.contentWindow.postMessage({ paperHtml: "print" }, "*");
    }
  } else if (event.data.paperHtml === "scroll" && htmlState.view === "original") {
    noteHtmlScroll(Number(event.data.ratio));
    if (typeof event.data.headingIndex === "number") syncHtmlOutlineSelection(event.data.headingIndex);
  } else if (event.data.paperHtml === "headings" && Array.isArray(event.data.items)) {
    if (!htmlState.headings.length && event.data.items.length) {
      htmlState.headings = event.data.items
        .filter((item) => item && typeof item.index === "number" && item.title)
        .map((item) => ({
          index: item.index,
          level: Math.max(1, Math.min(3, Number(item.level) || 1)),
          title: String(item.title),
          anchor: chapterAnchor(0, `paper-h-${item.index}`),
        }));
      if (htmlState.headings.length) applyHtmlOutline(htmlState.headings);
    }
  } else if (event.data.paperHtml === "findResult") {
    if (event.data.token !== htmlState.findToken || currentBook?.kind !== "html") return;
    const rawMatches = Array.isArray(event.data.matches) ? event.data.matches : [];
    searchMatches = rawMatches.map((match) => ({ kind: "html", page: 1, hitIndex: Number(match.index) || 0, snippet: String(match.snippet || "") }));
    const requestedJump = htmlState.pendingSearchJump;
    htmlState.pendingSearchJump = null;
    if (!searchMatches.length) {
      searchIndex = -1;
      renderSearchResults();
      toast("Sin coincidencias");
      return;
    }
    searchIndex = requestedJump !== null ? Math.max(0, Math.min(searchMatches.length - 1, requestedJump)) : Math.max(0, Math.min(searchMatches.length - 1, Number(event.data.active) || 0));
    renderSearchResults();
    if (requestedJump !== null && searchIndex !== Number(event.data.active)) {
      frame.contentWindow.postMessage({ paperHtml: "findGo", index: searchMatches[searchIndex].hitIndex }, "*");
    }
    toast(`${searchMatches.length} coincidencia${searchMatches.length > 1 ? "s" : ""}`);
  } else if (event.data.paperHtml === "shortcut") {
    const action = event.data.action;
    if (action === "search") {
      window.focus();
      openPalette("", "search");
    } else if (action === "palette") {
      window.focus();
      togglePalette("", "actions");
    } else if (action === "zoomIn") changeReaderZoom(ZOOM_STEP);
    else if (action === "zoomOut") changeReaderZoom(-ZOOM_STEP);
    else if (action === "zoomReset") setHtmlZoom(1);
    else if (action === "escape") {
      if (!$("palette").hidden) closePalette();
      else if (!$("shortcutsPanel").hidden) closeShortcuts();
      else closeViewMenu();
    }
  } else if (event.data.paperHtml === "deadlink") toast("Ese enlace apunta a otro archivo que no viene dentro de este HTML");
  else if (event.data.paperHtml === "storage") {
    const data = validHtmlStorage(event.data.data);
    if (data) setJSON(HTML_STORAGE_KEY, data);
    else toast("La página intentó guardar demasiados datos; no se han guardado");
  }
});
$("viewer").addEventListener("scroll", () => {
  if (currentBook?.kind !== "html" || htmlState.view !== "reflow") return;
  const viewer = $("viewer");
  const max = viewer.scrollHeight - viewer.clientHeight;
  noteHtmlScroll(max > 0 ? viewer.scrollTop / max : 0);
  if (htmlState.headings.length) {
    const top = viewer.getBoundingClientRect().top + 96;
    const headings = $("reflowReader").querySelectorAll("h1, h2, h3");
    let active = 0;
    for (let i = 0; i < headings.length; i++) {
      if (headings[i].getBoundingClientRect().top <= top) active = i;
      else break;
    }
    syncHtmlOutlineSelection(active);
  }
}, { passive: true });
window.addEventListener("pagehide", saveHtmlPosition);
// Si se abre otro documento mientras este aún se prepara, la apertura antigua
// se abandona en vez de pintar sus marcadores o su índice sobre el nuevo.
// `requestedDocId` es siempre el último documento pedido (aunque aún cargue).
let openStoredToken = 0;
let requestedDocId = "";
// Abrir desde la biblioteca, la paleta o un resultado: pulsar el documento
// que ya está abierto no hace nada, salvo que haya otro cargándose (antes se
// ignoraba el toque y acababa abriéndose el otro).
function openDocument(id) {
  if (id && id === requestedDocId && currentBook?.id === id) return Promise.resolve();
  return openStored(id);
}
async function openStored(id, { record = null, savePromise = null, initialMode = null } = {}) {
  const openToken = ++openStoredToken;
  const superseded = () => openToken !== openStoredToken;
  requestedDocId = id;
  showLoader(true);
  try {
    if (currentBook?.id !== id) flushReadingSession(true);
    if (ttsActive && currentBook?.id !== id) stopReadAloud();
    flushNotebook();
    setStickyPlacement(false);
    if (activeStickyId) closeStickyEditor();
    if (currentBook?.id !== id) setAutoScroll(false);
    const rec = record || (await dbGet(id));
    if (superseded()) return;
    if (!rec) throw new Error("Documento no encontrado");
    // Documento de una carpeta vinculada: se lee del ordenador. Si el
    // navegador ha olvidado el permiso, se vuelve a pedir (el toque que abre
    // el documento cuenta como gesto del usuario).
    if (rec.handle && !rec.blob) {
      rec.blob = await linkedFile(rec, { interactive: true });
      if (superseded()) return;
    }
    if (isTextBook(rec)) {
      layerConfig = null;
      pageLabels = null;
      $("listenSelectionBtn").style.display = "none";
      renderLayerList();
    }
    if (rec.kind !== "epub") {
      closeEpubResources();
      $("reflowReader").classList.remove("is-epub");
    }
    if (rec.kind !== "html") closeHtmlView();
    if (rec.kind !== "markdown" && rec.kind !== "code") closeCodeWorkspace();
    if (rec.kind === "html") {
      await openHtmlStored(rec, superseded, { initialMode });
      return;
    }
    if (rec.kind === "markdown") {
      await openMarkdownStored(rec, superseded, { initialMode });
      return;
    }
    if (rec.kind === "code") {
      await openCodeStored(rec, superseded, { initialMode });
      return;
    }
    if (rec.kind === "epub") {
      await openEpubStored(rec, superseded);
      return;
    }
    markdownContent = "";
    reflowMode = kv.getItem("paper.reading-mode") === "reflow";
    document.body.classList.toggle("reflow-mode", reflowMode);
    $("markerModeBtn").disabled = reflowMode;
    $("eraserModeBtn").disabled = reflowMode;
    $("reflowControls").hidden = !reflowMode;
    document.querySelectorAll("[data-reading-mode]").forEach((button) =>
      button.classList.toggle("active", button.dataset.readingMode === (reflowMode ? "reflow" : "pdf")),
    );
    resetRenderEngine();
    showLoader(true);
    // Mientras el motor abre el archivo se enseña la última página leída tal
    // como quedó (una imagen guardada): el documento «aparece» al instante.
    if (currentBook?.id !== id) showSnapshot(id, superseded);
    const loadedDoc = await openPdfBlob(rec.blob, { askPassword: (retry) => askPdfPassword(rec, retry), readAll: true, shouldPause: renderIsBusy });
    const prevPages = rec.pages;
    rec.pages = loadedDoc.numPages;
    touchBookOpened(rec);
    if (superseded()) {
      loadedDoc.destroy?.();
      return;
    }
    // Solo se reescribe la ficha en IndexedDB si cambió su estructura (páginas);
    // la hora de apertura vive en kv para no copiar archivos enormes al reabrir.
    if (prevPages !== rec.pages) {
      setTimeout(async () => {
        try {
          if (savePromise) await savePromise.catch(() => {});
          const fresh = (await dbGet(rec.id)) || rec;
          if (fresh.pages !== rec.pages) {
            fresh.pages = rec.pages;
            fresh.openedAt = rec.openedAt;
            await dbPut(fresh);
          }
        } catch (error) {
          console.warn("No se pudo actualizar la ficha del documento", error);
        }
      }, 1500);
    }
    const targetPage = Math.min(Number(kv.getItem(key(id, "page")) || 1), loadedDoc.numPages);
    // Formulario, capas y la página inicial se piden a la vez antes de dibujar.
    const [, layers, initialPage] = await Promise.all([
      detectFormDocument(loadedDoc),
      readLayerConfig(loadedDoc, rec.id),
      loadedDoc.getPage(targetPage).catch(() => null),
    ]);
    if (superseded()) {
      loadedDoc.destroy?.();
      return;
    }
    restoreXfaValues(loadedDoc, rec.id);
    // Portada antigua de un formulario XFA: era la página «Please wait…».
    if (isXfaDocument(loadedDoc) && !rec.xfa) {
      Object.assign(rec, { xfa: true, cover: null, coverChecked: true });
      if (savePromise) await savePromise.catch(() => {});
      await dbPut(rec);
    }
    releasePdfDocument(pdfDoc, loadedDoc);
    pdfDoc = loadedDoc;
    currentBook = rec;
    if (initialPage) touchCache(pageProxyCache, targetPage, Promise.resolve(initialPage), PAGE_CACHE_LIMIT);
    layerConfig = layers;
    loadPageLabels(loadedDoc);
    $("listenSelectionBtn").style.display = speechSupported ? "" : "none";
    renderLayerList();
    loadCurrentDocText(rec, pdfDoc);
    assistantLoadDocument();
    boardLoadDocument();
    resetAnnotationHistory();
    migrateLegacyPageNotes();
    teardownReflowDocument();
    resetNavHistory();
    teardownContinuous();
    // El diseño elegido solo se aplica mientras está abierto este PDF.
    viewMode = reflowMode ? "single" : DEFAULT_PDF_VIEW;
    $("reflowReader").hidden = !reflowMode;
    $("viewer").classList.toggle("double-mode", viewMode === "double");
    $("continuousView").hidden = viewMode !== "continuous";
    $("canvasWrap").hidden = viewMode === "continuous" || reflowMode;
    if (viewMode === "continuous") $("canvasWrap").classList.remove("is-snapshot");
    if (viewMode !== "double") $("facingWrap").hidden = true;
    document.querySelectorAll("[data-view-mode]").forEach((button) =>
      button.classList.toggle("active", button.dataset.viewMode === viewMode),
    );
    resetThumbnails();
    // Al abrir desde un resultado de búsqueda en la biblioteca conservamos las
    // coincidencias para poder seguir navegando entre documentos.
    if (preserveSearchOnOpen) {
      preserveSearchOnOpen = false;
    } else {
      searchQuery = "";
      searchRawQuery = "";
      searchRegex = null;
      searchSignature = "";
      searchMatches = [];
      searchIndex = -1;
      renderSearchResults();
    }
    currentPage = targetPage;
    const storedScale = Number(kv.getItem(key(id, "scale")));
    scale = storedScale > 0 ? storedScale : 1.25;
    rotation = Number(kv.getItem(key(id, "rotation")) || 0) % 360;
    $("emptyState").hidden = true;
    document.body.classList.add("has-doc");
    // El zoom se decide por modo: los documentos sin modo guardado (o con un
    // zoom manual sin escala) abren en «Automático», que siempre cabe bien.
    zoomMode = kv.getItem(key(id, "zoom-mode")) || "auto";
    if (zoomMode === "custom" && !(storedScale > 0)) zoomMode = "auto";
    if (zoomMode !== "custom") scale = await computeZoomForMode(zoomMode);
    if (superseded()) return;
    $("docTitle").textContent = bookCustomTitle(rec.id) || rec.name;
    $("docMeta").textContent =
      `${pdfDoc.numPages === 1 ? "1 página" : `${pdfDoc.numPages} páginas`} · ${rec.handle ? "en tu ordenador" : "guardado localmente"}`;
    if (viewMode === "continuous" && !reflowMode) {
      updatePageColor();
      updateZoomLabel();
      kv.setItem(key(currentBook.id, "page"), String(currentPage));
      kv.setItem(key(currentBook.id, "scale"), String(scale));
      kv.setItem(key(currentBook.id, "rotation"), String(rotation));
      await buildContinuousView(currentPage);
      if (superseded()) return;
      scrollToContinuousPage(currentPage, { smooth: false });
      renderStickyNotes();
      renderAreaMarks();
      renderBoardLinks();
    } else {
      await renderPage(currentPage);
    }
    if (superseded()) return;
    showLoader(false);
    if (!rec.cover) ensureBookCover(rec, pdfDoc);
    renderBookmarks();
    renderAnnotationList();
    renderFolderFiles();
    if (!$("sidebarRefsPanel").hidden) renderReferencesPanel();
    renderOutline().catch((error) => console.warn("No se pudo leer el índice", error));
    scheduleStructure();
    renderLibrary();
    if (!$("notebookPanel").hidden) renderNotebook();
    if (kv.getItem("paper.ruler") === "1") setReadingRuler(true, true);
    updateStudyLaunch();
    document.body.classList.remove("sidebar-open");
    markReadingActivity();
  } catch (e) {
    console.error(e);
    if (!superseded()) {
      requestedDocId = currentBook?.id || "";
      toast(e instanceof PdfPasswordCancelled ? "Este PDF está protegido: hace falta su contraseña para abrirlo" : e?.name === "InvalidPDFException" ? "El archivo está dañado o no es un PDF válido" : "No se pudo abrir el PDF");
    }
  } finally {
    if (!superseded()) showLoader(false);
  }
}

// PDF protegido con contraseña: se pide al abrirlo y se recuerda solo durante
// esta sesión.
function askPdfPassword(rec, retry) {
  showLoader(false);
  return askName({
    title: retry ? "Contraseña incorrecta" : "PDF protegido",
    text: `«${libraryDisplayName(rec.name)}» necesita una contraseña para abrirse.${retry ? " Prueba otra vez." : ""}`,
    type: "password",
    placeholder: "Contraseña del PDF",
    action: "Abrir",
  });
}
// Al cambiar de documento se libera el anterior (páginas, fuentes e imágenes
// decodificadas). Si la vista dividida lo sigue mostrando, pasa a ser suyo.
function releasePdfDocument(previous, next) {
  if (!previous || previous === next) return;
  if (split.doc === previous) {
    split.own = true;
    return;
  }
  setTimeout(() => previous.destroy?.().catch?.(() => {}), 0);
}
function cancelScheduledPrefetch() {
  if (!prefetchHandle) return;
  if ("cancelIdleCallback" in window) window.cancelIdleCallback(prefetchHandle);
  else clearTimeout(prefetchHandle);
  prefetchHandle = 0;
}
function trimLruCache(cache, limit) {
  while (cache.size > limit) cache.delete(cache.keys().next().value);
}
function touchCache(cache, cacheKey, value, limit) {
  cache.delete(cacheKey);
  cache.set(cacheKey, value);
  trimLruCache(cache, limit);
  return value;
}
const annotationsCache = new Map();
const ANNOTATIONS_CACHE_LIMIT = 12;
function isPageInUse(pageNumber) {
  if (pageNumber === currentPage) return true;
  if (viewMode === "double" && pageNumber === currentPage + 1) return true;
  if (continuousRendered.has(pageNumber)) return true;
  for (const slot of contActive.keys()) {
    if (Number(slot.dataset.page) === pageNumber) return true;
  }
  return false;
}
function trimPageProxyCache() {
  while (pageProxyCache.size > PAGE_CACHE_LIMIT) {
    const oldestKey = pageProxyCache.keys().next().value;
    const oldestReq = pageProxyCache.get(oldestKey);
    pageProxyCache.delete(oldestKey);
    if (!isPageInUse(oldestKey)) {
      oldestReq?.then((page) => page?.cleanup?.()).catch(() => {});
    }
  }
}
function getCachedPage(pageNumber) {
  if (!pdfDoc) return Promise.reject(new Error("No hay PDF abierto"));
  if (pageProxyCache.has(pageNumber)) {
    const cached = pageProxyCache.get(pageNumber);
    pageProxyCache.delete(pageNumber);
    pageProxyCache.set(pageNumber, cached);
    return cached;
  }
  const documentRef = pdfDoc;
  const request = documentRef.getPage(pageNumber).catch((error) => {
    if (pageProxyCache.get(pageNumber) === request) pageProxyCache.delete(pageNumber);
    throw error;
  });
  pageProxyCache.set(pageNumber, request);
  trimPageProxyCache();
  return request;
}
function getCachedAnnotations(page) {
  const pageNumber = page.pageNumber;
  if (annotationsCache.has(pageNumber)) {
    return touchCache(annotationsCache, pageNumber, annotationsCache.get(pageNumber), ANNOTATIONS_CACHE_LIMIT);
  }
  const request = page.getAnnotations({ intent: "display" }).catch((error) => {
    if (annotationsCache.get(pageNumber) === request) annotationsCache.delete(pageNumber);
    throw error;
  });
  return touchCache(annotationsCache, pageNumber, request, ANNOTATIONS_CACHE_LIMIT);
}
function getCachedTextContent(page) {
  const pageNumber = page.pageNumber;
  if (textContentCache.has(pageNumber)) {
    const cached = textContentCache.get(pageNumber);
    return touchCache(textContentCache, pageNumber, cached, TEXT_CACHE_LIMIT);
  }
  if (backgroundTextCache.has(pageNumber)) return touchCache(textContentCache, pageNumber, backgroundTextCache.get(pageNumber), TEXT_CACHE_LIMIT);
  const request = page.getTextContent().catch((error) => {
    if (textContentCache.get(pageNumber) === request) textContentCache.delete(pageNumber);
    throw error;
  });
  touchCache(textContentCache, pageNumber, request, TEXT_CACHE_LIMIT);
  return request;
}
// Texto de una página para los recorridos de fondo (índice de búsqueda,
// estructura, referencias, texto para la IA…). Antes cada uno lo extraía por
// su cuenta: al abrir un plano, el motor analizaba cada página dos veces
// (segundos por página) mientras la que se quería ver esperaba. Va en una
// caché aparte para no desplazar el texto de la página visible.
const backgroundTextCache = new Map();
function pageTextContent(doc, pageNumber) {
  if (doc !== pdfDoc) return doc.getPage(pageNumber).then((page) => page.getTextContent());
  if (textContentCache.has(pageNumber)) return textContentCache.get(pageNumber);
  if (backgroundTextCache.has(pageNumber)) return touchCache(backgroundTextCache, pageNumber, backgroundTextCache.get(pageNumber), TEXT_CACHE_LIMIT);
  const request = getCachedPage(pageNumber).then((page) => page.getTextContent());
  request.catch(() => {
    if (backgroundTextCache.get(pageNumber) === request) backgroundTextCache.delete(pageNumber);
  });
  return touchCache(backgroundTextCache, pageNumber, request, TEXT_CACHE_LIMIT);
}
async function backgroundPageText(doc, pageNumber, { withLines = false } = {}) {
  const isCurrent = doc === pdfDoc;
  if (isCurrent && textContentCache.has(pageNumber)) {
    const content = await textContentCache.get(pageNumber);
    if (!withLines) return { content, lines: null };
    const page = await getCachedPage(pageNumber);
    return { content, lines: contentToLines(page, content) };
  }
  if (isCurrent && pageProxyCache.has(pageNumber)) {
    const page = await pageProxyCache.get(pageNumber);
    const content = await page.getTextContent();
    return { content, lines: withLines ? contentToLines(page, content) : null };
  }
  const page = await doc.getPage(pageNumber);
  try {
    const content = await page.getTextContent();
    const lines = withLines ? contentToLines(page, content) : null;
    return { content, lines };
  } finally {
    if (!(isCurrent && pageProxyCache.has(pageNumber))) page.cleanup?.();
  }
}
function resetRenderEngine() {
  pageRenderRequestId++;
  cancelarEnfrentada();
  outlineGeneration++;
  cancelScheduledPrefetch();
  cancelThumbnailWork();
  if (renderTask) {
    try { renderTask.cancel(); } catch {}
  }
  renderTask = null;
  if (pageRenderPending) pageRenderPending.resolve(false);
  pageRenderPending = null;
  pageProxyCache.clear();
  textContentCache.clear();
  backgroundTextCache.clear();
  annotationsCache.clear();
  clearPageRasters();
  vaciarDibujos();
  cancelDetailWork();
  clearPageDetail($("canvasWrap"));
  clearPageDetail($("facingWrap"));
}
function renderPage(num, options = {}) {
  if (!pdfDoc) return Promise.resolve(false);
  const pageNumber = Math.max(1, Math.min(pdfDoc.numPages, Number(num) || 1));
  // En scroll continuo, "renderizar una página" equivale a desplazarse a ella:
  // el resto de la navegación (teclas, enlaces, índice…) sigue igual.
  if (viewMode === "continuous" && !reflowMode) {
    scrollToContinuousPage(pageNumber, options);
    return Promise.resolve(true);
  }
  if (reflowMode && currentBook && reflowBuiltFor === currentBook.id) {
    return scrollToReflowPage(pageNumber, { smooth: false }).then(() => true);
  }
  cancelarEnfrentada();
  const requestId = ++pageRenderRequestId;
  return new Promise((resolve) => {
    if (pageRenderPending) pageRenderPending.resolve(false);
    pageRenderPending = { pageNumber, options, requestId, resolve };
    cancelScheduledPrefetch();
    cancelDetailWork();
    // Se conserva únicamente una precarga aprovechable con el zoom pedido.
    for (const [clave, raster] of pageRasterCache) {
      if (raster.pagina !== pageNumber || raster.escala !== scale || raster.giro !== rotation) {
        pageRasterCache.delete(clave);
        releaseRaster(raster);
      }
    }
    if (renderTask) {
      try { renderTask.cancel(); } catch {}
    }
    drainPageRenderQueue();
  });
}
// Actualiza toda la barra de página (pie, cabecera, progreso) a partir de
// currentPage. Compartido por el modo página única, doble y scroll continuo.
function updatePageChrome() {
  if (!pdfDoc) return;
  scheduleOcrCheck();
  if (boardOpen() && boardFollowOn()) {
    followBoardToPage(currentPage);
    paintBoard();
  }
  $("pageStatus").textContent = `Página ${currentPage} de ${pdfDoc.numPages}`;
  $("pageStatus").hidden = true;
  updatePageLabel();
  updateBookmarkButton();
  $("pageJump").value = currentPage;
  $("pageJump").max = pdfDoc.numPages;
  updateFooterMini();
  $("pageJump").hidden = false;
  $("toolbarPage").value = currentPage;
  $("toolbarPage").max = pdfDoc.numPages;
  $("toolbarPage").disabled = false;
  $("toolbarPageCount").textContent = `/ ${pdfDoc.numPages}`;
  $("toolbarPrev").disabled = currentPage === 1;
  $("toolbarNext").disabled = currentPage === pdfDoc.numPages;
  document.body.classList.toggle("is-single-page", pdfDoc.numPages === 1);
  $("pageScrubber").max = pdfDoc.numPages;
  $("pageScrubber").value = currentPage;
  $("pageScrubber").disabled = false;
  $("progressBar").style.width = `${(currentPage / pdfDoc.numPages) * 100}%`;
  $("prevBtn").disabled = currentPage === 1;
  $("nextBtn").disabled = currentPage === pdfDoc.numPages;
  syncNotebookPage();
  syncAssistantPage();
  updateRemainingTime();
  scheduleRuler();
}
// ---- Historial de vistas (atrás / adelante) ----
// Registra los saltos "no secuenciales" (índice, enlaces, búsqueda, marcadores)
// para poder volver al punto anterior, como el "vista previa" de un lector real.
function resetNavHistory() {
  navBackStack = [];
  navForwardStack = [];
  updateNavHistoryButtons();
}
function updateNavHistoryButtons() {
  const back = $("navBack"),
    forward = $("navForward");
  if (back) back.disabled = navBackStack.length === 0;
  if (forward) forward.disabled = navForwardStack.length === 0;
}
function jumpToPage(page, options = {}) {
  if (!pdfDoc) return Promise.resolve(false);
  stopAxisInertia();
  const target = Math.max(1, Math.min(pdfDoc.numPages, Number(page) || 1));
  if (target === currentPage) return Promise.resolve(false);
  navBackStack.push(currentPage);
  if (navBackStack.length > 120) navBackStack.shift();
  navForwardStack = [];
  updateNavHistoryButtons();
  return renderPage(target, options);
}
function navigateBack() {
  if (!navBackStack.length) return;
  navForwardStack.push(currentPage);
  const target = navBackStack.pop();
  updateNavHistoryButtons();
  renderPage(target);
}
function navigateForward() {
  if (!navForwardStack.length) return;
  navBackStack.push(currentPage);
  const target = navForwardStack.pop();
  updateNavHistoryButtons();
  renderPage(target);
}
// ---- Motor de dibujo reutilizable (página única, doble y continuo) ----
// Dibuja una página en un canvas + capa de texto + capa de enlaces dados,
// sin tocar el estado global. `token` permite descartar renders obsoletos.
// Presupuesto de memoria de los lienzos. Safari en iPhone/iPad limita la
// memoria total de <canvas>: si se supera, las páginas salen en blanco o la
// pestaña se recarga. Allí cada página se dibuja con menos píxeles y el scroll
// continuo mantiene menos páginas dibujadas a la vez.
const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const CANVAS_PIXELS_PER_PAGE = IS_IOS ? 12_000_000 : 24_000_000;
const CANVAS_PIXELS_TOTAL = IS_IOS ? 60_000_000 : 260_000_000;
// ---- Formularios XFA dinámicos ----
// Algunos PDF (formularios de administraciones, sobre todo) no traen páginas
// dibujadas sino una plantilla XFA. pdf.js la convierte en HTML con campos de
// verdad: se coloca sobre cada página, encima de la capa de texto. Lo que se
// escribe se guarda en este dispositivo y se puede exportar dentro del PDF.
function isXfaDocument(doc = pdfDoc) {
  return Boolean(doc?.isPureXfa);
}
function ensureXfaStyles() {
  if (document.getElementById("xfaStyles")) return;
  const link = document.createElement("link");
  link.id = "xfaStyles";
  link.rel = "stylesheet";
  link.href = "xfa-layer.css?v=1";
  document.head.append(link);
}
const xfaLinkService = {
  addLinkAttributes(link, url, newWindow) {
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  },
  getDestinationHash: () => "#",
  getAnchorUrl: () => "#",
  navigateTo() {},
  goToDestination() {},
  executeNamedAction() {},
  eventBus: null,
};
const xfaHtmlCache = new Map();
async function renderXfaLayer(host, page, viewport) {
  let layer = host?.querySelector(":scope > .xfa-host");
  if (!host || !isXfaDocument()) {
    layer?.remove();
    return;
  }
  ensureXfaStyles();
  const cacheKey = `${currentBook?.id}:${page.pageNumber}`;
  let xfaHtml = xfaHtmlCache.get(cacheKey);
  if (!xfaHtml) {
    xfaHtml = await page.getXfa();
    touchCache(xfaHtmlCache, cacheKey, xfaHtml, 40);
  }
  if (!layer) {
    layer = document.createElement("div");
    layer.className = "xfa-host";
    host.append(layer);
  }
  layer.dataset.page = String(page.pageNumber);
  const div = document.createElement("div");
  layer.replaceChildren(div);
  pdfjsLib.XfaLayer.render({ viewport: viewport.clone({ dontFlip: true }), div, xfaHtml, annotationStorage: pdfDoc.annotationStorage, linkService: xfaLinkService, intent: "display" });
}
// ---- Formularios rellenables normales (AcroForm) ----
// La mayoría de formularios PDF (contratos, solicitudes, impresos de empresa)
// son de este tipo. pdf.js coloca campos de verdad sobre la página: texto,
// casillas, botones de opción y listas. Lo escrito se guarda en este
// dispositivo y, al exportar, va dentro del PDF como en cualquier otro visor.
const formDocuments = new WeakSet();
function isFormDocument(doc = pdfDoc) {
  return Boolean(doc && formDocuments.has(doc));
}
async function detectFormDocument(doc) {
  if (isXfaDocument(doc)) return;
  try {
    const fields = await doc.getFieldObjects();
    if (fields && Object.keys(fields).length) {
      formDocuments.add(doc);
      doc.paperFieldObjects = fields;
    }
  } catch {}
}
function ensureFormStyles() {
  if (document.getElementById("formStyles")) return;
  const link = document.createElement("link");
  link.id = "formStyles";
  link.rel = "stylesheet";
  link.href = "form-layer.css?v=1";
  document.head.append(link);
}
async function renderFormLayer(host, page, viewport) {
  let layer = host?.querySelector(":scope > .form-host");
  if (!host || !isFormDocument()) {
    layer?.remove();
    return;
  }
  const doc = pdfDoc;
  ensureFormStyles();
  const widgets = (await getCachedAnnotations(page)).filter((annotation) => annotation.subtype === "Widget" && !annotation.hidden);
  if (doc !== pdfDoc) return;
  if (!widgets.length) {
    layer?.remove();
    return;
  }
  if (!layer) {
    layer = document.createElement("div");
    layer.className = "form-host";
    host.append(layer);
  }
  layer.dataset.page = String(page.pageNumber);
  layer.style.setProperty("--scale-factor", String(viewport.scale));
  layer.style.setProperty("--total-scale-factor", String(viewport.scale));
  const div = document.createElement("div");
  div.className = "annotationLayer";
  layer.replaceChildren(div);
  try {
    const annotationLayer = new pdfjsLib.AnnotationLayer({ div, accessibilityManager: null, annotationCanvasMap: null, annotationEditorUIManager: null, page, viewport: viewport.clone({ dontFlip: true }) });
    await annotationLayer.render({ annotations: widgets, imageResourcesPath: "", renderForms: true, linkService: xfaLinkService, downloadManager: null, annotationStorage: doc.annotationStorage, enableScripting: false, hasJSActions: false, fieldObjects: doc.paperFieldObjects });
  } catch (error) {
    console.warn("No se pudieron mostrar los campos del formulario", error);
    layer.remove();
  }
}
// Valores del formulario (XFA o AcroForm): se guardan al escribir y se
// recuperan al abrirlo.
let xfaSaveTimer = 0;
function formValuesKey(doc = pdfDoc) {
  return isXfaDocument(doc) ? "xfa-values" : "form-values";
}
function saveXfaValues() {
  clearTimeout(xfaSaveTimer);
  if (!currentBook || !(isXfaDocument() || isFormDocument())) return;
  const values = pdfDoc.annotationStorage.getAll?.() || null;
  if (values) setJSON(key(currentBook.id, formValuesKey()), values);
}
function restoreXfaValues(doc, id) {
  if (!(isXfaDocument(doc) || isFormDocument(doc))) return;
  const values = getJSON(key(id, formValuesKey(doc)), null);
  if (!values) return;
  for (const [field, value] of Object.entries(values)) doc.annotationStorage.setValue(field, value);
}
for (const type of ["input", "change"]) {
  document.addEventListener(type, (event) => {
    if (!event.target.closest?.(".xfa-host, .form-host")) return;
    clearTimeout(xfaSaveTimer);
    xfaSaveTimer = setTimeout(saveXfaValues, 400);
  }, true);
}
window.addEventListener("pagehide", saveXfaValues);
// Exporta el PDF con los datos escritos dentro del propio formulario XFA.
async function exportXfaForm() {
  if (!isXfaDocument()) return false;
  saveXfaValues();
  const choice = await chooseOption({
    title: "Guardar formulario",
    text: "Para enviarlo por correo o firmarlo, mejor el PDF para enviar: se abre en cualquier visor.",
    options: [
      { id: "flat", label: "PDF para enviar", hint: "Con tus datos, el texto y la firma. Se ve igual en cualquier visor.", primary: true },
      { id: "xfa", label: "Formulario editable (XFA)", hint: "Conserva los campos para seguir rellenándolo. Solo se ve en Adobe o en esta app." },
    ],
  });
  if (!choice) return true;
  const base = (currentBook?.name || "formulario").replace(/\.pdf$/i, "");
  showLoader(true, choice === "flat" ? "Preparando el PDF para enviar…" : "Guardando el formulario…", "Se hace en este dispositivo");
  try {
    if (choice === "flat") {
      const bytes = await buildFlatXfaPdf();
      if ((await shareOrDownload(`${base}-para-enviar.pdf`, new Blob([bytes], { type: "application/pdf" }))) === "cancelled") return true;
      toast("PDF para enviar listo, con datos, texto y firma");
    } else {
      const bytes = await pdfDoc.saveDocument();
      if ((await shareOrDownload(`${base}-rellenado.pdf`, new Blob([bytes], { type: "application/pdf" }))) === "cancelled") return true;
      toast("Formulario guardado con los datos escritos");
    }
  } catch (error) {
    console.error(error);
    toast("No se pudo guardar el formulario");
  } finally {
    showLoader(false);
  }
  return true;
}
// ---- Capas (contenido opcional) ----
// Planos, mapas y dibujos técnicos traen capas que se pueden encender y
// apagar (cotas, instalaciones, textos…). Se listan en el panel lateral; lo
// elegido se recuerda por documento y se aplica a todo lo que se dibuja.
let layerConfig = null;
// Numeración impresa del libro (i, ii, 1, 2…), si el PDF la trae y no coincide
// con el número de hoja: es la que se cita y la que aparece en los índices.
let pageLabels = null;
async function loadPageLabels(doc) {
  pageLabels = null;
  const labels = await doc.getPageLabels?.().catch(() => null);
  if (doc !== pdfDoc || !labels?.some((label, index) => label && label !== String(index + 1))) return;
  pageLabels = labels;
  updatePageLabel();
}
function updatePageLabel() {
  if (!pdfDoc) return;
  const total = $("pageTotal");
  const label = pageLabels?.[currentPage - 1];
  total.textContent = `de ${pdfDoc.numPages}`;
  total.title = label ? `Página impresa ${label} · hoja ${currentPage} del PDF` : "";
  if (!label || label === String(currentPage)) return;
  const printed = document.createElement("small");
  printed.className = "page-printed";
  printed.textContent = ` · impresa ${label}`;
  total.append(printed);
}
function printedPageItems(raw) {
  const wanted = raw.replace(/^p(?:[aá]g(?:ina)?)?\.?\s*/i, "").trim().toLowerCase();
  if (!pageLabels || !wanted || wanted.length > 8) return [];
  const index = pageLabels.findIndex((label) => label?.toLowerCase() === wanted);
  if (index < 0 || wanted === String(index + 1)) return [];
  return [{ icon: "#", title: `Ir a la página impresa ${pageLabels[index]}`, subtitle: `hoja ${index + 1} del PDF`, run: () => jumpToPage(index + 1) }];
}
// Cambia cada vez que se encienden o apagan capas: lo dibujado antes no vale.
let layersVersion = 0;
async function readLayerConfig(doc, id) {
  try {
    const config = await doc.getOptionalContentConfig();
    const groups = config?.getGroups?.();
    if (!groups || !Object.keys(groups).length) return null;
    const saved = getJSON(key(id, "layers"), null);
    if (saved) for (const [groupId, visible] of Object.entries(saved)) if (groups[groupId]) config.setVisibility(groupId, Boolean(visible));
    return config;
  } catch {
    return null;
  }
}
function pageRenderParams(params) {
  // En un formulario rellenable los campos van en su propia capa (HTML): el
  // lienzo no los dibuja para que no se vea el valor dos veces.
  if (isFormDocument()) params.annotationMode = pdfjsLib.AnnotationMode.ENABLE_FORMS;
  if (layerConfig) params.optionalContentConfigPromise = Promise.resolve(layerConfig);
  return params;
}
function layerGroups() {
  return layerConfig ? Object.entries(layerConfig.getGroups() || {}).map(([id, group]) => ({ id, name: group.name || "Capa sin nombre", visible: layerConfig.getGroup(id)?.visible !== false })) : [];
}
function renderLayerList() {
  const section = $("layersSection");
  if (!section) return;
  const groups = layerGroups();
  section.hidden = !groups.length;
  if (!groups.length) return ($("layerList").innerHTML = "");
  const byId = new Map(groups.map((group) => [group.id, group]));
  const seen = new Set();
  const row = (group, depth) => {
    seen.add(group.id);
    return `<label class="layer-row" style="--depth:${depth}"><input type="checkbox" data-layer="${escapeHtml(group.id)}"${group.visible ? " checked" : ""}><span>${escapeHtml(group.name)}</span></label>`;
  };
  // El PDF puede traer las capas ordenadas y agrupadas; las que no estén en
  // ese orden se añaden al final.
  const walk = (order, depth) =>
    (order || [])
      .map((entry) => {
        if (typeof entry === "string") return byId.has(entry) && !seen.has(entry) ? row(byId.get(entry), depth) : "";
        if (entry && Array.isArray(entry.order)) return `${entry.name ? `<div class="layer-group" style="--depth:${depth}">${escapeHtml(entry.name)}</div>` : ""}${walk(entry.order, depth + (entry.name ? 1 : 0))}`;
        return "";
      })
      .join("");
  let html = "";
  try {
    html = walk(layerConfig.getOrder(), 0);
  } catch {}
  html += groups.filter((group) => !seen.has(group.id)).map((group) => row(group, 0)).join("");
  $("layerList").innerHTML = html;
  const shown = groups.filter((group) => group.visible).length;
  $("layerCount").textContent = `${shown} de ${groups.length}`;
}
function applyLayerChange() {
  if (!layerConfig || !currentBook) return;
  setJSON(key(currentBook.id, "layers"), Object.fromEntries(layerGroups().map((group) => [group.id, group.visible])));
  renderLayerList();
  redrawDocument();
}
// Lo dibujado hasta ahora ya no vale (otras capas, otro motor): se tira y se
// vuelve a dibujar lo que está a la vista, sin mover la página.
function redrawDocument() {
  layersVersion++;
  vaciarDibujos();
  clearPageRasters();
  cancelDetailWork();
  resetThumbnails();
  if (viewMode === "continuous" && !reflowMode) rescaleContinuousView();
  else renderPage(currentPage, { resetScroll: false });
}
// ---- Elegir el motor que dibuja las páginas ----
// Linze es el propio; pdf.js, el de Firefox. Cambia al momento, también en lo
// que ya está abierto, y se recuerda en este dispositivo.
const DRAW_ENGINES = [["linze", "Linze"], ["pdfjs", "pdf.js"]];
const drawEngineName = (id = motorElegido()) => DRAW_ENGINES.find(([engine]) => engine === id)?.[1] || id;
function setDrawEngine(id) {
  if (id === motorElegido()) return;
  elegirMotor(id);
  updateViewMenu();
  if (pdfDoc && !isXfaDocument() && !reflowMode) redrawDocument();
  else {
    vaciarDibujos();
    clearPageRasters();
  }
  if (splitOpen() && split.doc) buildSplitPages(splitCurrentPage());
  toast(`Las páginas las dibuja ${drawEngineName()}`);
}
function setAllLayers(visible) {
  for (const group of layerGroups()) layerConfig.setVisibility(group.id, visible);
  applyLayerChange();
}
function openLayers() {
  if (!layerConfig) return toast("Este PDF no tiene capas");
  if (isDrawerLayout()) document.body.classList.add("sidebar-open");
  else if (document.body.classList.contains("sidebar-collapsed")) setSidebarCollapsed(false, { save: false });
  setSidebarPanel("contents");
  $("layersSection").scrollIntoView({ block: "start", behavior: "smooth" });
}
document.addEventListener("change", (event) => {
  const box = event.target.closest?.("[data-layer]");
  if (!box || !layerConfig) return;
  layerConfig.setVisibility(box.dataset.layer, box.checked);
  applyLayerChange();
});
document.addEventListener("click", (event) => {
  const all = event.target.closest?.("[data-layers-all]");
  if (all) setAllLayers(all.dataset.layersAll === "on");
});

// ---- Última página vista, al instante ----
// De cada documento se guarda una imagen pequeña de la página en la que se
// quedó. Al abrirlo se pinta esa imagen de inmediato y, en cuanto pdf.js
// tiene la página de verdad, la sustituye sin salto.
const SNAPSHOT_CACHE = "paper-snapshots";
const snapshotUrl = (id) => new URL(`__snapshot/${encodeURIComponent(id)}`, location.href).href;
let snapshotTimer = 0;
function scheduleSnapshot() {
  clearTimeout(snapshotTimer);
  snapshotTimer = setTimeout(saveSnapshot, 2500);
}
async function saveSnapshot() {
  if (!("caches" in window) || !currentBook || !pdfDoc || reflowMode || isXfaDocument()) return;
  const id = currentBook.id;
  const source = viewMode === "continuous" ? $("continuousView")?.children[currentPage - 1]?.querySelector("canvas") : $("pdfCanvas");
  if (!source?.width || !source.height) return;
  const cssWidth = parseFloat(source.style.width) || source.width;
  const width = Math.min(source.width, 1100);
  const height = Math.round((source.height / source.width) * width);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(source, 0, 0, width, height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
  canvas.width = 0;
  if (!blob) return;
  try {
    const cache = await caches.open(SNAPSHOT_CACHE);
    await cache.put(snapshotUrl(id), new Response(blob, { headers: { "Content-Type": "image/jpeg", "X-Page": String(currentPage), "X-Css-Width": String(Math.round(cssWidth)), "X-Rotation": String(rotation) } }));
  } catch {}
}
async function showSnapshot(id, superseded) {
  if (!("caches" in window) || reflowMode) return;
  try {
    const response = await (await caches.open(SNAPSHOT_CACHE)).match(snapshotUrl(id));
    if (!response || superseded() || currentBook?.id === id) return;
    if (Number(response.headers.get("X-Page")) !== Number(kv.getItem(key(id, "page")) || 1)) return;
    const bitmap = await createImageBitmap(await response.blob());
    if (superseded() || currentBook?.id === id) return bitmap.close?.();
    const viewer = $("viewer");
    const cssWidth = Math.max(120, Math.min(Number(response.headers.get("X-Css-Width")) || bitmap.width, viewer.clientWidth - 24));
    const cssHeight = (bitmap.height / bitmap.width) * cssWidth;
    teardownContinuous();
    $("continuousView").hidden = true;
    $("facingWrap").hidden = true;
    $("emptyState").hidden = true;
    for (const layer of ["textLayer", "linkLayer", "annotationLayer"]) $(layer)?.replaceChildren();
    $("canvasWrap").querySelectorAll(":scope > .xfa-host, :scope > .form-host, :scope > .img-patches").forEach((node) => node.remove());
    clearPageDetail($("canvasWrap"));
    const canvas = $("pdfCanvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    bitmap.close?.();
    for (const node of [canvas, $("canvasWrap")]) Object.assign(node.style, { width: `${cssWidth}px`, height: `${cssHeight}px` });
    canvas.dataset.page = "";
    $("canvasWrap").hidden = false;
    $("canvasWrap").classList.add("is-snapshot");
    viewer.scrollTo({ top: 0, left: 0 });
    document.body.classList.add("has-doc");
    showLoader(false);
  } catch {}
}
// Páginas lentas de dibujar (planos con miles de trazos): pasado un momento,
// lo que pdf.js lleva dibujado se va copiando al lienzo visible, para que se
// vea avanzar en vez de esperar con la página anterior o en blanco.
function mirrorSlowRaster(raster, target, viewport, onFirst) {
  let started = false;
  let franjasMostradas = 0;
  const copy = () => {
    if (raster.done || !raster.canvas?.width) return;
    // Mientras Linze calcula la primera franja el auxiliar está en blanco.
    // Una vez recibida, copiar solo si hay contenido nuevo. pdf.js, también
    // en caso de respaldo, sigue dibujando progresivamente por operaciones.
    if (raster.task.motor === "linze") {
      if (raster.task.franjasListas === franjasMostradas) return;
      franjasMostradas = raster.task.franjasListas;
    }
    if (!started) {
      started = true;
      target.width = raster.canvas.width;
      target.height = raster.canvas.height;
      target.style.width = `${viewport.width}px`;
      target.style.height = `${viewport.height}px`;
      onFirst?.();
    }
    target.getContext("2d").drawImage(raster.canvas, 0, 0);
  };
  const delay = setTimeout(() => {
    copy();
    interval = setInterval(copy, 220);
  }, 320);
  let interval = 0;
  return () => {
    clearTimeout(delay);
    clearInterval(interval);
  };
}

// ---- Dibujo de páginas sin parpadeo ----
// Cada página se dibuja primero en un lienzo aparte («raster») y solo cuando
// está completa se copia al visible. Antes el lienzo visible se vaciaba al
// empezar: al hacer zoom o pasar de página se veía un fogonazo blanco.
// En página única, además, la página siguiente se deja dibujada de antemano
// mientras se lee la actual, así pasar de página es instantáneo.
const pageRasterCache = new Map();
// Lo que tardó en dibujarse la última página: con páginas pesadas no se
// prepara la siguiente de antemano y el repaso nítido espera más.
let lastRenderMs = 0;
const PAGE_RASTER_LIMIT = IS_IOS ? 1 : 2;
function pageRenderDpr(viewport) {
  const targetDpr = Math.min(window.devicePixelRatio || 1, 3);
  // El límite evita que un PDF enorme a 500% bloquee el navegador; se sigue
  // dibujando desde el vector de origen y solo se reduce la sobremuestra (la
  // zona visible se afina después: ver «Detalle nítido»).
  return Math.min(targetDpr, Math.sqrt(CANVAS_PIXELS_PER_PAGE / (viewport.width * viewport.height)));
}
function rasterKey(pageNumber, viewport, dpr) {
  return `${currentBook?.id}|${layersVersion}|${motorElegido()}|${pageNumber}|${viewport.width}x${viewport.height}|${viewport.rotation}|${dpr}`;
}
// Páginas completas. La vuelta atrás reaprovecha el propio lienzo auxiliar,
// sin convertirlo en otra imagen. Las páginas rápidas comparten el presupuesto
// de los planos, con un límite más bajo para no expulsarlos en cada salto.
const PAGINA_LENTA_MS = 400;
const MOVIL = IS_IOS || /Android/.test(navigator.userAgent);
const TOPE_GUARDADO = MOVIL ? 12_000_000 : 40_000_000;
const TOPE_RECIENTES = MOVIL ? 6_000_000 : 12_000_000;
const paginasGuardadas = new Map();
// Solo se asocia al lienzo lo que realmente se presentó. Las miniaturas,
// las comparaciones y los intentos cancelados nunca sustituyen estos datos.
const dibujosVisibles = new WeakMap();
function datosDibujo(tarea, elegido, inicio) {
  const motor = tarea.motor || "pdfjs";
  const motivo = elegido === "linze" && motor === "pdfjs"
    ? tarea.motivoRespaldo || (isXfaDocument() ? "Formulario XFA gestionado por pdf.js" : "Linze no está disponible en este navegador")
    : null;
  return { motor, elegido, motivo, ms: performance.now() - inicio };
}
function olvidarDibujo(clave) {
  const entrada = paginasGuardadas.get(clave);
  if (!entrada) return;
  paginasGuardadas.delete(clave);
  entrada.canvas.width = entrada.canvas.height = 0;
}
function vaciarDibujos() {
  for (const clave of paginasGuardadas.keys()) olvidarDibujo(clave);
}
function guardarDibujo({ clave, canvas, dibujo }) {
  const pixeles = canvas.width * canvas.height;
  const lenta = dibujo.ms >= PAGINA_LENTA_MS;
  // En continuo el propio visor ya mantiene las páginas cercanas. Tampoco
  // se memoriza un respaldo transitorio o una imagen de otra configuración.
  if (!pixeles || dibujo.motivo || (!lenta && viewMode === "continuous") ||
      pixeles > (lenta ? TOPE_GUARDADO : TOPE_RECIENTES) / 2) {
    canvas.width = canvas.height = 0;
    return;
  }
  olvidarDibujo(clave);
  paginasGuardadas.set(clave, { canvas, dibujo, pixeles, lenta });
  let total = 0, recientes = 0, cantidad = 0, guardadas = 0;
  // Desde lo más reciente: conservar como máximo cuatro páginas rápidas y
  // aplicar también el tope global, incluso al mezclar distintos tamaños.
  for (const [id, entrada] of [...paginasGuardadas].reverse()) {
    if (guardadas >= 16 || total + entrada.pixeles > TOPE_GUARDADO ||
        (!entrada.lenta && (cantidad >= 4 || recientes + entrada.pixeles > TOPE_RECIENTES))) {
      olvidarDibujo(id);
      continue;
    }
    guardadas++;
    total += entrada.pixeles;
    if (!entrada.lenta) {
      recientes += entrada.pixeles;
      cantidad++;
    }
  }
}
function recuperarDibujo(clave) {
  const entrada = paginasGuardadas.get(clave);
  if (!entrada) return null;
  // Mientras se presenta, el lienzo sale de la caché. Así no se puede
  // liberar accidentalmente por otra petición antes de copiarlo.
  paginasGuardadas.delete(clave);
  return { clave, canvas: entrada.canvas, task: { cancel() {} }, promise: Promise.resolve(), done: true, dibujo: { ...entrada.dibujo, cache: true } };
}
function startPageRaster(page, viewport, dpr, prioridad = "visible") {
  const cacheKey = rasterKey(page.pageNumber, viewport, dpr);
  const cached = recuperarDibujo(cacheKey);
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  // En un formulario rellenable los campos van en su propia capa (HTML): el
  // lienzo no los dibuja para que no se vea el valor dos veces.
  const params = pageRenderParams({ canvasContext: canvas.getContext("2d"), viewport, prioridad, transform: [dpr, 0, 0, dpr, 0, 0] });
  const elegido = motorElegido();
  const inicio = performance.now();
  const task = page.render(params);
  const raster = { clave: cacheKey, canvas, task, promise: task.promise, done: false };
  const bookId = currentBook?.id;
  task.promise.then(
    () => {
      raster.done = true;
      raster.dibujo = { ...datosDibujo(task, elegido, inicio), libro: bookId, pagina: page.pageNumber, precarga: prioridad === "precarga" };
    },
    () => {},
  );
  return raster;
}
function releaseRaster(raster) {
  if (!raster) return;
  if (!raster.done) {
    try { raster.task.cancel(); } catch {}
  }
  if (raster.canvas) {
    raster.canvas.width = 0;
    raster.canvas.height = 0;
  }
}
function clearPageRasters(keep = "") {
  for (const [cacheKey, raster] of pageRasterCache) {
    if (cacheKey === keep) continue;
    pageRasterCache.delete(cacheKey);
    releaseRaster(raster);
  }
}
// Devuelve el raster ya preparado para esa página y zoom o empieza uno nuevo.
function takePageRaster(page, viewport, dpr) {
  const cacheKey = rasterKey(page.pageNumber, viewport, dpr);
  const cached = pageRasterCache.get(cacheKey);
  // Los demás pre-renderizados dejan de competir con la página pedida.
  clearPageRasters(cacheKey);
  if (cached) {
    pageRasterCache.delete(cacheKey);
    cached.task.priorizar?.();
    return cached;
  }
  return startPageRaster(page, viewport, dpr);
}
function commitRaster(target, raster, viewport) {
  const source = raster.canvas;
  target.width = source.width;
  target.height = source.height;
  target.style.width = `${viewport.width}px`;
  target.style.height = `${viewport.height}px`;
  if (source.width && source.height) {
    target.getContext("2d").drawImage(source, 0, 0);
    dibujosVisibles.set(target, raster.dibujo);
  }
  guardarDibujo(raster);
}
async function prerenderPage(pageNumber, solicitud) {
  if (!pdfDoc || viewMode !== "single" || reflowMode || presentationMode || lastRenderMs > 900) return;
  const page = await getCachedPage(pageNumber);
  if (pageRenderPending || renderTask || solicitud !== pageRenderRequestId || viewMode !== "single") return;
  const viewport = page.getViewport({ scale, rotation });
  const dpr = pageRenderDpr(viewport);
  const cacheKey = rasterKey(pageNumber, viewport, dpr);
  // Evitar preparar decenas de megapíxeles fuera de pantalla a mucho zoom.
  if (viewport.width * viewport.height * dpr * dpr > TOPE_RECIENTES / 2) return;
  if (pageRasterCache.has(cacheKey) || paginasGuardadas.has(cacheKey)) return;
  while (pageRasterCache.size >= PAGE_RASTER_LIMIT) {
    const oldest = pageRasterCache.keys().next().value;
    releaseRaster(pageRasterCache.get(oldest));
    pageRasterCache.delete(oldest);
  }
  const raster = startPageRaster(page, viewport, dpr, "precarga");
  Object.assign(raster, { pagina: pageNumber, escala: scale, giro: rotation });
  pageRasterCache.set(cacheKey, raster);
  raster.promise.catch(() => {
    if (pageRasterCache.get(cacheKey) === raster) pageRasterCache.delete(cacheKey);
  });
}
// ---- Detalle nítido ----
// Con mucho zoom la página entera no cabe en un lienzo a la densidad de la
// pantalla (el límite de píxeles lo impide, sobre todo en iPad y iPhone) y se
// dibujaba algo borrosa. Cuando eso ocurre, la zona visible se vuelve a
// dibujar desde el vector a densidad completa en un lienzo pequeño encima.
const DETAIL_PIXELS = IS_IOS ? 9_000_000 : 16_000_000;
let detailTimer = 0;
let detailRun = 0;
const detailTasks = new Set();
function clearPageDetail(host) {
  host?.querySelectorAll(":scope > canvas.page-detail").forEach((canvas) => {
    canvas.width = 0;
    canvas.height = 0;
    canvas.remove();
  });
}
function cancelDetailWork() {
  detailRun++;
  clearTimeout(detailTimer);
  for (const task of detailTasks) {
    try { task.cancel(); } catch {}
  }
  detailTasks.clear();
}
function scheduleDetail(delay = 160) {
  clearTimeout(detailTimer);
  detailTimer = setTimeout(refineVisibleDetail, Math.max(delay, Math.min(1200, lastRenderMs * 0.6)));
}
function detailHosts() {
  if (viewMode === "continuous") {
    const container = $("continuousView");
    if (!container) return [];
    return [currentPage - 1, currentPage, currentPage + 1]
      .map((pageNumber) => ({ host: container.children[pageNumber - 1], pageNumber }))
      .filter((entry) => entry.host && continuousRendered.has(entry.pageNumber) && !entry.host.dataset.stale);
  }
  const hosts = [{ host: $("canvasWrap"), pageNumber: currentPage }];
  if (viewMode === "double" && !$("facingWrap").hidden) hosts.push({ host: $("facingWrap"), pageNumber: currentPage + 1 });
  return hosts;
}
async function refineVisibleDetail() {
  if (!pdfDoc || reflowMode || pinchGesture || renderTask || pageRenderPending) return;
  cancelDetailWork();
  const run = detailRun;
  const doc = pdfDoc;
  const view = $("viewer").getBoundingClientRect();
  const targetDpr = Math.min(window.devicePixelRatio || 1, 3);
  for (const { host, pageNumber } of detailHosts()) {
    const main = host.querySelector(":scope > canvas:not(.page-detail)");
    if (!main?.width) continue;
    const box = host.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    // Densidad real del lienzo principal: si ya es la de la pantalla, sobra.
    const currentDpr = main.width / box.width;
    if (currentDpr >= targetDpr * 0.97) {
      clearPageDetail(host);
      continue;
    }
    const margin = 60;
    const x0 = Math.max(0, Math.floor(view.left - box.left - margin));
    const y0 = Math.max(0, Math.floor(view.top - box.top - margin));
    const x1 = Math.min(box.width, Math.ceil(view.right - box.left + margin));
    const y1 = Math.min(box.height, Math.ceil(view.bottom - box.top + margin));
    const width = x1 - x0,
      height = y1 - y0;
    if (width < 8 || height < 8) {
      clearPageDetail(host);
      continue;
    }
    const dpr = Math.min(targetDpr, Math.sqrt(DETAIL_PIXELS / (width * height)));
    if (dpr <= currentDpr * 1.08) continue;
    // El margen del último repaso ya cubre muchos movimientos pequeños.
    // Al cambiar página, capas, giro o zoom se retira junto al lienzo base.
    const detalle = host.querySelector(":scope > canvas.page-detail");
    if (detalle) {
      const zona = detalle.getBoundingClientRect();
      if (detalle.width >= zona.width * dpr - 1 &&
          zona.left <= Math.max(view.left, box.left) + 1 && zona.top <= Math.max(view.top, box.top) + 1 &&
          zona.right >= Math.min(view.right, box.right) - 1 && zona.bottom >= Math.min(view.bottom, box.bottom) - 1) continue;
    }
    try {
      const page = await getCachedPage(pageNumber);
      if (run !== detailRun || doc !== pdfDoc) return;
      const viewport = page.getViewport({ scale, rotation });
      // El lienzo visible puede estar aún estirado por un zoom en curso.
      if (Math.abs(viewport.width - box.width) > 2) continue;
      const canvas = document.createElement("canvas");
      canvas.className = "page-detail";
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      const params = pageRenderParams({ canvasContext: canvas.getContext("2d"), viewport, transform: [dpr, 0, 0, dpr, -x0 * dpr, -y0 * dpr] });
      const task = page.render(params);
      detailTasks.add(task);
      try {
        await task.promise;
      } finally {
        detailTasks.delete(task);
      }
      if (run !== detailRun || doc !== pdfDoc || !host.isConnected) {
        canvas.width = 0;
        return;
      }
      Object.assign(canvas.style, { left: `${x0}px`, top: `${y0}px`, width: `${width}px`, height: `${height}px` });
      clearPageDetail(host);
      main.after(canvas);
      applyImagePatches(host, pageNumber);
    } catch (error) {
      if (error?.name !== "RenderingCancelledException") console.warn("No se pudo afinar el detalle de la página", error);
      if (run !== detailRun) return;
    }
  }
}
async function renderPageGraphics(pageNumber, targets, token) {
  const page = await getCachedPage(pageNumber);
  if (token !== undefined && token !== renderToken) return null;
  const viewport = page.getViewport({ scale, rotation });
  const dpr = pageRenderDpr(viewport);
  const { canvas, textLayer, linkLayer, sizeTarget, control } = targets;
  if (control?.cancelled) return null;
  const raster = startPageRaster(page, viewport, dpr, control?.prioridad);
  if (control) control.raster = raster;
  markRenderBusy();
  const stopMirror = canvas.width ? () => {} : mirrorSlowRaster(raster, canvas, viewport);
  try {
    await raster.promise;
  } catch (error) {
    stopMirror();
    releaseRaster(raster);
    if (error?.name === "RenderingCancelledException") return null;
    throw error;
  }
  stopMirror();
  lastRenderMs = raster.dibujo.ms;
  if (pageNumber === currentPage) scheduleSnapshot();
  if (token !== undefined && token !== renderToken) {
    releaseRaster(raster);
    return null;
  }
  // La página pudo salir de la vista (o cambiar el zoom) mientras se dibujaba.
  if (control?.cancelled || viewport.scale !== scale) {
    releaseRaster(raster);
    return null;
  }
  commitRaster(canvas, raster, viewport);
  delete (sizeTarget || canvas).dataset.stale;
  clearPageDetail(sizeTarget || canvas.parentElement);
  scheduleDetail();
  if (sizeTarget) {
    sizeTarget.style.width = `${viewport.width}px`;
    sizeTarget.style.height = `${viewport.height}px`;
  }
  await renderXfaLayer(sizeTarget || canvas.parentElement, page, viewport);
  if (control?.cancelled) return null;
  await renderFormLayer(sizeTarget || canvas.parentElement, page, viewport);
  if (control?.cancelled) return null;
  if (textLayer && isXfaDocument()) textLayer.replaceChildren();
  else if (textLayer) {
    textLayer.replaceChildren();
    textLayer.style.width = `${viewport.width}px`;
    textLayer.style.height = `${viewport.height}px`;
    textLayer.style.setProperty("--scale-factor", String(viewport.scale));
    try {
      const content = await getCachedTextContent(page);
      if (control?.cancelled) return null;
      const layer = new pdfjsLib.TextLayer({ textContentSource: content, container: textLayer, viewport });
      await layer.render();
    } catch {}
    if (control?.cancelled) return null;
    textLayer.classList.remove("ocr-layer");
    if (!textLayer.textContent.trim()) renderOcrLayer(textLayer, pageNumber, viewport);
    if (searchRegex) paintSearchHitsInLayer(textLayer, pageNumber);
  }
  if (linkLayer && !control?.cancelled) renderLinkLayerInto(linkLayer, page, viewport, token);
  return viewport;
}

// ---- OCR de páginas escaneadas ----
// Tesseract.js en el propio navegador (español e inglés, unos 5 MB que se
// descargan una vez). Cada página reconocida guarda sus palabras con posición:
// con ellas se crea una capa de texto invisible para seleccionar, resaltar y
// buscar, y el texto alimenta la búsqueda, la lectura en voz alta y la IA.
const TESSERACT_URL = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
const OCR_MIN_CHARS = 25;
let tesseractLoading = null;
let ocrWorker = null;
let ocrRun = null;
let ocrCheckTimer = 0;
let ocrMeasure = null;
function pageOcr(pageNumber, id = currentBook?.id) {
  return id ? getJSON(key(id, `ocr-${pageNumber}`), null) : null;
}
function loadTesseract() {
  if (globalThis.Tesseract) return Promise.resolve(globalThis.Tesseract);
  tesseractLoading ||= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TESSERACT_URL;
    script.onload = () => resolve(globalThis.Tesseract);
    script.onerror = () => {
      tesseractLoading = null;
      reject(new Error("No se pudo descargar el motor de OCR (¿sin conexión?)"));
    };
    document.head.append(script);
  });
  return tesseractLoading;
}
function getOcrWorker() {
  ocrWorker ||= loadTesseract()
    .then((Tesseract) => Tesseract.createWorker(["spa", "eng"], 1, { logger: (message) => ocrRun?.onProgress?.(message) }))
    .catch((error) => {
      ocrWorker = null;
      throw error;
    });
  return ocrWorker;
}
async function pageHasNativeText(pageNumber) {
  const content = await getCachedTextContent(await getCachedPage(pageNumber));
  return content.items.map((item) => item.str).join("").replace(/\s+/g, "").length >= OCR_MIN_CHARS;
}
// Reconoce una página y guarda { text, lines: [[palabra, x, y, w, h]…] } con
// posiciones relativas (0–1) a la página sin girar.
async function ocrPage(pageNumber) {
  const bookId = currentBook.id;
  const page = await getCachedPage(pageNumber);
  const base = page.getViewport({ scale: 1, rotation: 0 });
  const viewport = page.getViewport({ scale: Math.min(3, 2200 / base.width), rotation: 0 });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport }).promise;
  const worker = await getOcrWorker();
  const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
  const round = (value) => Math.round(value * 10000) / 10000;
  const lines = [];
  for (const block of data.blocks || [])
    for (const paragraph of block.paragraphs || [])
      for (const line of paragraph.lines || []) {
        const words = (line.words || [])
          .filter((word) => word.text?.trim() && word.confidence > 25)
          .map((word) => [word.text.trim(), round(word.bbox.x0 / canvas.width), round(word.bbox.y0 / canvas.height), round((word.bbox.x1 - word.bbox.x0) / canvas.width), round((word.bbox.y1 - word.bbox.y0) / canvas.height)]);
        if (words.length) lines.push(words);
      }
  const text = lines.map((line) => line.map((word) => word[0]).join(" ")).join("\n");
  const result = { v: 1, text, lines, at: Date.now() };
  setJSON(key(bookId, `ocr-${pageNumber}`), result);
  if (docText.id === bookId) {
    docText.pages[pageNumber - 1] = text.replace(/\n/g, " ");
    if (docText.complete) putTextIndex(bookId, docText.pages).catch(() => {});
  }
  return result;
}
// Capa de texto invisible a partir del OCR: cada palabra en su sitio y con su
// ancho, igual que la de pdf.js, para que seleccionar y resaltar funcionen.
function renderOcrLayer(layer, pageNumber, viewport) {
  const ocr = pageOcr(pageNumber);
  if (!ocr?.lines?.length || rotation % 360) return false;
  ocrMeasure ||= document.createElement("canvas").getContext("2d");
  const fragment = document.createDocumentFragment();
  for (const line of ocr.lines) {
    line.forEach(([text, x, y, w, h], index) => {
      const span = document.createElement("span");
      const size = Math.max(4, h * viewport.height * 0.92);
      span.textContent = index < line.length - 1 ? `${text} ` : text;
      ocrMeasure.font = `${size}px sans-serif`;
      const measured = ocrMeasure.measureText(text).width || 1;
      Object.assign(span.style, { left: `${x * 100}%`, top: `${y * 100}%`, fontSize: `${size}px`, fontFamily: "sans-serif", transform: `scaleX(${(w * viewport.width) / measured})` });
      fragment.append(span);
    });
    fragment.append(document.createElement("br"));
  }
  layer.append(fragment);
  layer.classList.add("ocr-layer");
  return true;
}
// Aviso sobre la página cuando no tiene texto: ofrece reconocerlo.
function scheduleOcrCheck() {
  clearTimeout(ocrCheckTimer);
  ocrCheckTimer = setTimeout(checkOcrNeeded, 400);
}
async function checkOcrNeeded() {
  if (!pdfDoc || !currentBook || currentBook.kind === "markdown" || ocrRun || isXfaDocument()) return;
  const page = currentPage;
  const needed = !pageOcr(page) && !(await pageHasNativeText(page).catch(() => true));
  if (page !== currentPage || ocrRun) return;
  renderOcrChip(needed ? { kind: "offer" } : null);
}
function renderOcrChip(state) {
  let chip = $("ocrChip");
  if (!state) {
    if (chip) chip.hidden = true;
    return;
  }
  if (!chip) {
    chip = document.createElement("div");
    chip.id = "ocrChip";
    chip.className = "ocr-chip";
    chip.setAttribute("role", "status");
    document.body.append(chip);
    chip.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.dataset.ocr === "page") runOcr([currentPage]);
      else if (button.dataset.ocr === "all") runOcr("all");
      else if (button.dataset.ocr === "cancel") ocrRun && (ocrRun.cancelled = true);
      else if (button.dataset.ocr === "close") chip.hidden = true;
    });
  }
  chip.innerHTML =
    state.kind === "offer"
      ? `${iconSvg("type")}<span><b>Página escaneada</b> · sin texto seleccionable</span><button type="button" class="btn" data-ocr="page">Reconocer texto</button><button type="button" class="btn" data-ocr="all" title="Reconocer todas las páginas escaneadas">Todo el documento</button><button type="button" class="btn icon" data-ocr="close" aria-label="Cerrar">${iconSvg("close")}</button>`
      : `<i class="ocr-spinner" aria-hidden="true"></i><span>${escapeHtml(state.text)}</span>${state.cancellable ? '<button type="button" class="btn" data-ocr="cancel">Detener</button>' : ""}`;
  chip.hidden = false;
}
// Reconoce las páginas indicadas (o todas las que no tienen texto).
async function runOcr(pages) {
  if (!pdfDoc || !currentBook || ocrRun) return;
  const run = { cancelled: false, done: 0, total: 0, page: 0, onProgress: null };
  ocrRun = run;
  const bookId = currentBook.id;
  let recognized = 0;
  try {
    renderOcrChip({ text: "Preparando el OCR (la primera vez descarga unos 5 MB)…", cancellable: true });
    let list = pages;
    if (pages === "all") {
      list = [];
      for (let p = 1; p <= pdfDoc.numPages && !run.cancelled; p++) if (!pageOcr(p) && !(await pageHasNativeText(p).catch(() => true))) list.push(p);
    }
    run.total = list.length;
    if (!list.length) return toast("No hay páginas escaneadas pendientes de reconocer");
    run.onProgress = (message) => {
      if (message.status !== "recognizing text") return;
      const percent = Math.round(((run.done + (message.progress || 0)) / run.total) * 100);
      renderOcrChip({ text: run.total > 1 ? `Reconociendo texto · página ${run.page} (${run.done + 1} de ${run.total}) · ${percent}%` : `Reconociendo texto · ${percent}%`, cancellable: true });
    };
    for (const pageNumber of list) {
      if (run.cancelled || currentBook?.id !== bookId) break;
      run.page = pageNumber;
      const result = await ocrPage(pageNumber);
      if (result.text.trim()) recognized++;
      run.done++;
      if (pageNumber === currentPage || (viewMode !== "single" && Math.abs(pageNumber - currentPage) < 3)) rerenderAfterOcr();
    }
    toast(run.cancelled ? `OCR detenido: ${recognized} página${recognized === 1 ? "" : "s"} reconocida${recognized === 1 ? "" : "s"}` : recognized ? `Texto reconocido en ${recognized} página${recognized === 1 ? "" : "s"}: ya puedes seleccionar, buscar y preguntar a la IA` : "No se encontró texto legible");
  } catch (error) {
    console.error("OCR", error);
    toast(`No se pudo reconocer el texto: ${error.message || error}`);
  } finally {
    ocrRun = null;
    renderOcrChip(null);
    scheduleOcrCheck();
    if (recognized) scheduleStructure();
  }
}
function rerenderAfterOcr() {
  if (viewMode === "continuous") {
    rescaleContinuousView();
  } else renderPage(currentPage);
}

// ---- Modo doble página (libro) ----
let dibujoEnfrentado = null;
function cancelarEnfrentada() {
  if (!dibujoEnfrentado) return;
  dibujoEnfrentado.cancelled = true;
  dibujoEnfrentado.raster?.task.cancel();
  dibujoEnfrentado = null;
}
async function renderFacingPage(token) {
  cancelarEnfrentada();
  const wrap = $("facingWrap");
  if (!wrap) return;
  const facingNumber = currentPage + 1;
  if (viewMode !== "double" || !pdfDoc || facingNumber > pdfDoc.numPages) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  const control = {};
  dibujoEnfrentado = control;
  try {
    const resultado = await renderPageGraphics(facingNumber, {
      control,
      canvas: $("facingCanvas"),
      textLayer: $("facingTextLayer"),
      linkLayer: $("facingLinkLayer"),
      sizeTarget: wrap,
    }, token);
    if (resultado && !control.cancelled && currentBook) renderPageAnnotations($("facingAnnotationLayer"), facingNumber);
    if (resultado && !control.cancelled) applyImagePatches(wrap, facingNumber);
  } catch (error) {
    if (error?.name !== "RenderingCancelledException") console.error("No se pudo renderizar la página enfrentada", error);
  } finally {
    if (dibujoEnfrentado === control) dibujoEnfrentado = null;
  }
}

// ---- Modo scroll continuo ----
function teardownContinuous() {
  cancelarVistaContinua();
  cancelScheduledPrefetch();
  clearPageRasters();
  continuousObserver = null;
  continuousRendered = new Set();
  if (continuousScrollFrame) {
    cancelAnimationFrame(continuousScrollFrame);
    continuousScrollFrame = 0;
  }
  const container = $("continuousView");
  if (container) container.replaceChildren();
}
// Al vaciar o redimensionar la vista, el navegador mueve el scroll (a 0 al
// vaciarla): esos saltos no deben tomarse como «el lector ha ido a la página 1».
let continuousSyncHold = 0;
function holdContinuousSync(ms = 400) {
  continuousSyncHold = performance.now() + ms;
}
async function buildContinuousView(targetPage = currentPage) {
  const container = $("continuousView");
  if (!container || !pdfDoc) return;
  holdContinuousSync();
  teardownContinuous();
  const turno = turnoContinuo;
  const first = await getCachedPage(targetPage);
  if (turno !== turnoContinuo || viewMode !== "continuous") return;
  const baseViewport = first.getViewport({ scale, rotation });
  const templateSlot = document.createElement("div");
  templateSlot.className = "cont-page";
  templateSlot.innerHTML = `<canvas width="0" height="0"></canvas><div class="annotation-layer"></div><div class="live-highlight-layer"></div><div class="textLayer"></div><div class="link-layer"></div><svg class="ink-drawing-layer" viewBox="0 0 1 1" preserveAspectRatio="none"></svg><span class="cont-num"></span>`;
  const fragment = document.createDocumentFragment();
  for (let i = 1; i <= pdfDoc.numPages; i++) {
    const slot = templateSlot.cloneNode(true);
    slot.dataset.page = String(i);
    slot.style.width = `${baseViewport.width}px`;
    slot.style.height = `${baseViewport.height}px`;
    slot.lastElementChild.textContent = String(i);
    fragment.append(slot);
  }
  container.append(fragment);
  continuousObserver = new IntersectionObserver(onContinuousIntersect, {
    root: $("viewer"),
    rootMargin: "350px 0px",
    threshold: 0.01,
  });
  container.querySelectorAll(".cont-page").forEach((slot) => continuousObserver.observe(slot));
  holdContinuousSync();
  markContinuousCurrent();
}
// Cambio de zoom, giro o tamaño de ventana: se redimensionan las páginas sin
// reconstruir la vista y se conserva el punto exacto de lectura.
async function rescaleContinuousView() {
  const container = $("continuousView");
  if (!container || !pdfDoc) return;
  if (container.children.length !== pdfDoc.numPages) {
    const target = currentPage;
    await buildContinuousView(target);
    scrollToContinuousPage(target, { smooth: false });
    return;
  }
  cancelarVistaContinua();
  const turno = turnoContinuo;
  const viewer = $("viewer");
  const target = currentPage;
  const before = container.children[target - 1];
  const ratio = before.offsetHeight ? (viewer.scrollTop - before.offsetTop) / before.offsetHeight : 0;
  const horizontal = viewer.scrollWidth > viewer.clientWidth ? (viewer.scrollLeft + viewer.clientWidth / 2) / viewer.scrollWidth : 0.5;
  const page = await getCachedPage(target);
  if (turno !== turnoContinuo || viewMode !== "continuous") return;
  const viewport = page.getViewport({ scale, rotation });
  holdContinuousSync();
  // Las páginas a la vista conservan su imagen, estirada al tamaño nuevo,
  // hasta que llega la nítida: sin fogonazo blanco al hacer zoom.
  for (const slot of container.children) {
    const numero = Number(slot.dataset.page);
    // Un segundo zoom puede llegar antes de terminar el primero. También
    // se ajusta la imagen provisional, aunque su tarea ya se haya cancelado.
    if (continuousRendered.has(numero) || slot.dataset.stale) {
      const canvas = slot.querySelector("canvas");
      if (Math.abs(numero - target) <= 2 && canvas?.width) {
        slot.dataset.stale = "1";
        clearPageDetail(slot);
        slot.style.width = canvas.style.width = `${viewport.width}px`;
        slot.style.height = canvas.style.height = `${viewport.width * canvas.height / canvas.width}px`;
        slot.querySelector(".textLayer")?.replaceChildren();
        slot.querySelector(".link-layer")?.replaceChildren();
        continue;
      }
      clearContinuousSlot(slot);
    }
    slot.style.width = `${viewport.width}px`;
    slot.style.height = `${viewport.height}px`;
  }
  continuousRendered = new Set();
  resetPinchPreview();
  const after = container.children[target - 1];
  viewer.scrollTop = after.offsetTop + ratio * after.offsetHeight;
  viewer.scrollLeft = Math.max(0, horizontal * viewer.scrollWidth - viewer.clientWidth / 2);
  // Volver a observar provoca el aviso inicial y se dibujan las visibles.
  container.querySelectorAll(".cont-page").forEach((slot) => continuousObserver?.observe(slot));
  holdContinuousSync();
  syncCurrentFromScroll(target);
  alignCropScroll(false);
}
// El observador incluye un margen de precarga. En cada desplazamiento solo
// se comprueba la geometría de esas pocas páginas, nunca el libro entero.
const contPending = new Set();
const contActive = new Map();
const CONT_CONCURRENCY = 2;
let turnoContinuo = 0;
let pausaPrecarga = 0;
function cancelarVistaContinua() {
  turnoContinuo++;
  cancelDetailWork();
  clearTimeout(pausaPrecarga);
  pausaPrecarga = 0;
  continuousObserver?.disconnect();
  continuousObserver?.takeRecords();
  contPending.clear();
  for (const control of contActive.values()) control.cancel();
}
function onContinuousIntersect(entries, observer) {
  if (observer !== continuousObserver) return;
  for (const { target: slot, isIntersecting } of entries) {
    const pageNumber = Number(slot.dataset.page);
    if (isIntersecting) {
      if (!continuousRendered.has(pageNumber)) contPending.add(slot);
    } else {
      contPending.delete(slot);
      contActive.get(slot)?.cancel();
      if (Math.abs(pageNumber - currentPage) > 3) unloadContinuousSlot(slot);
    }
  }
  pumpContinuous();
}
function iniciarDibujoContinuo(slot, prioridad) {
  contPending.delete(slot);
  const control = {
    prioridad,
    cancel() {
      if (this.cancelled) return;
      this.cancelled = true;
      // getPage o la capa de texto pueden seguir esperando. Dejar el hueco
      // libre de inmediato y proteger al siguiente dibujo de este mismo sitio.
      contActive.delete(slot);
      continuousRendered.delete(Number(slot.dataset.page));
      if (slot.querySelector("canvas")?.width) slot.dataset.stale = "1";
      try { this.raster?.task.cancel(); } catch {}
    },
  };
  contActive.set(slot, control);
  return renderContinuousSlot(slot, control).finally(() => {
    if (contActive.get(slot) !== control) return;
    contActive.delete(slot);
    markRenderBusy(400);
    pumpContinuous();
  });
}
function pumpContinuous() {
  if (!contPending.size && !contActive.size) return;
  const marco = $("viewer").getBoundingClientRect();
  const visible = (slot) => visibleEnPanel(slot.getBoundingClientRect(), marco);
  const candidatas = [...contPending].filter((slot) => slot.isConnected && !contActive.has(slot));
  const visibles = candidatas.filter(visible);
  for (const [slot, control] of contActive) {
    if (control.cancelled) continue;
    if (visible(slot)) {
      if (control.prioridad === "precarga") {
        control.prioridad = "visible";
        control.raster?.task.priorizar?.();
      }
    } else if (control.prioridad === "visible" || visibles.length || pausaPrecarga) {
      control.cancel();
      contPending.add(slot);
    }
  }
  const distancia = (slot) => Math.abs(Number(slot.dataset.page) - currentPage);
  const siguientes = visibles.length || pausaPrecarga ? visibles : candidatas;
  siguientes.sort((a, b) => distancia(a) - distancia(b));
  for (const slot of siguientes) {
    if (contActive.size >= CONT_CONCURRENCY) break;
    iniciarDibujoContinuo(slot, visibles.length ? "visible" : "precarga");
  }
}
function aplazarPrecargaContinua() {
  clearTimeout(pausaPrecarga);
  pausaPrecarga = setTimeout(() => {
    pausaPrecarga = 0;
    pumpContinuous();
  }, 140);
  pumpContinuous();
}
async function renderContinuousSlot(slot, control) {
  const pageNumber = Number(slot.dataset.page);
  if (continuousRendered.has(pageNumber)) return;
  continuousRendered.add(pageNumber);
  try {
    const result = await renderPageGraphics(pageNumber, {
      canvas: slot.querySelector("canvas"),
      textLayer: slot.querySelector(".textLayer"),
      linkLayer: slot.querySelector(".link-layer"),
      sizeTarget: slot,
      control,
    });
    // Cancelado (salió de la vista): se podrá volver a dibujar más tarde.
    if (control.cancelled) return;
    if (!result) {
      continuousRendered.delete(pageNumber);
      return;
    }
    if (viewMode !== "continuous") return;
    if (currentBook) renderPageAnnotations(slot.querySelector(".annotation-layer"), pageNumber);
    applyImagePatches(slot, pageNumber);
    if (captureAreas().some((area) => area.page === pageNumber)) renderAreaMarks();
    if (board.data?.items.some((item) => item.source?.page === pageNumber)) renderBoardLinks();
    if (pendingSearchScroll && pendingSearchScroll.page === pageNumber && pendingSearchScroll.token === searchToken) {
      pendingSearchScroll = null;
      const layer = slot.querySelector(".textLayer");
      if (layer && searchRegex) paintSearchHitsInLayer(layer, pageNumber);
      focusActivePdfSearchHit(pageNumber, { smooth: false });
    }
    // Si la página salió de la vista mientras se dibujaba, se libera ya: si no,
    // un desplazamiento rápido dejaba cientos de lienzos ocupando memoria.
    if (!continuousRendered.has(pageNumber)) clearContinuousSlot(slot);
    trimContinuousRenders();
  } catch {
    if (!control.cancelled) continuousRendered.delete(pageNumber);
  }
}
// Límite de páginas dibujadas a la vez (proporcional a las que caben en
// pantalla): se liberan las más alejadas de la página actual.
function trimContinuousRenders() {
  const container = $("continuousView");
  const sample = container?.children[currentPage - 1];
  if (!sample) return;
  const perScreen = Math.ceil($("viewer").clientHeight / Math.max(40, sample.offsetHeight));
  // Tantas páginas como quepan en el presupuesto de memoria, y nunca menos que
  // las visibles más una por encima y otra por debajo.
  const canvas = sample.querySelector("canvas");
  const pixels = Math.max(1, canvas?.width * canvas?.height || sample.offsetWidth * sample.offsetHeight * (window.devicePixelRatio || 1) ** 2);
  const byMemory = Math.floor(CANVAS_PIXELS_TOTAL / pixels);
  const limit = Math.max(perScreen + 2, Math.min(Math.max(14, perScreen * 3 + 4), byMemory));
  if (continuousRendered.size <= limit) return;
  const farthest = [...continuousRendered].sort((a, b) => Math.abs(b - currentPage) - Math.abs(a - currentPage));
  for (const page of farthest.slice(0, continuousRendered.size - limit)) {
    const slot = container.children[page - 1];
    if (slot) unloadContinuousSlot(slot);
  }
}
function unloadContinuousSlot(slot) {
  const pageNumber = Number(slot.dataset.page);
  if (!continuousRendered.has(pageNumber)) {
    if (slot.dataset.stale) clearContinuousSlot(slot);
    return;
  }
  continuousRendered.delete(pageNumber);
  clearContinuousSlot(slot);
}
function clearContinuousSlot(slot) {
  delete slot.dataset.stale;
  clearPageDetail(slot);
  const canvas = slot.querySelector("canvas");
  if (canvas) {
    canvas.width = 0;
    canvas.height = 0;
    canvas.style.width = slot.style.width;
    canvas.style.height = slot.style.height;
  }
  slot.querySelector(".textLayer")?.replaceChildren();
  slot.querySelector(".link-layer")?.replaceChildren();
  slot.querySelector(":scope > .img-patches")?.remove();
}
function markContinuousCurrent() {
  const container = $("continuousView");
  if (!container) return;
  container.querySelector(".cont-page.is-current")?.classList.remove("is-current");
  container.children[currentPage - 1]?.classList.add("is-current");
}
function scrollToContinuousPage(pageNumber, options = {}) {
  const container = $("continuousView");
  if (!container) return;
  const target = Math.max(1, Math.min(pdfDoc.numPages, pageNumber));
  const slot = container.children[target - 1];
  syncCurrentFromScroll(target);
  if (slot && options.scroll !== false) {
    const smooth = options.smooth !== false;
    // Durante un salto suave no se va marcando cada página por la que pasa.
    holdContinuousSync(smooth ? 900 : 250);
    $("viewer").scrollTo({ top: slot.offsetTop - 12, behavior: smooth ? "smooth" : "auto" });
    alignCropScroll(false);
  }
}
// Actualiza el estado a partir de la página visible al hacer scroll (sin
// volver a desplazar, para no crear un bucle con el propio scroll).
function syncCurrentFromScroll(pageNumber) {
  const previous = currentPage;
  if (previous !== pageNumber) {
    flushReadingSession(false);
    navigationDirection = pageNumber > previous ? 1 : -1;
  }
  currentPage = pageNumber;
  readingSession.page = currentPage;
  if (currentBook) kv.setItem(key(currentBook.id, "page"), String(currentPage));
  updatePageChrome();
  updateThumbSelection();
  updateOutlineSelection();
  markContinuousCurrent();
  if (presentationMode) updatePresentationCount();
}
// La página actual es la que ocupa la franja de lectura (un tercio desde
// arriba), el mismo criterio con el que se salta a una página.
function continuousPageAtReadingLine() {
  const viewer = $("viewer");
  const slots = $("continuousView").children;
  if (!slots.length) return 0;
  const probe = viewer.scrollTop + Math.min(viewer.clientHeight * 0.33, 260);
  // Las páginas están en orden vertical: búsqueda binaria en vez de medir
  // las mil páginas de un libro largo en cada fotograma.
  let lo = 0,
    hi = slots.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (slots[mid].offsetTop + slots[mid].offsetHeight < probe) lo = mid + 1;
    else hi = mid;
  }
  return lo + 1;
}
let continuousRetryTimer = 0;
function onContinuousScroll() {
  if (viewMode !== "continuous" || continuousScrollFrame) return;
  continuousScrollFrame = requestAnimationFrame(() => {
    continuousScrollFrame = 0;
    aplazarPrecargaContinua();
    if (performance.now() < continuousSyncHold) {
      // Se vuelve a mirar al terminar la pausa por si el lector siguió moviéndose.
      clearTimeout(continuousRetryTimer);
      continuousRetryTimer = setTimeout(onContinuousScroll, continuousSyncHold - performance.now() + 30);
      return;
    }
    const page = continuousPageAtReadingLine();
    if (page && page !== currentPage) syncCurrentFromScroll(page);
  });
}

// ---- Selector de diseño de página ----
async function setViewMode(mode, options = {}) {
  if (!["single", "double", "continuous"].includes(mode)) mode = DEFAULT_PDF_VIEW;
  if (reflowMode && mode !== "single") return setReadingMode("pdf", mode);
  const previous = viewMode;
  viewMode = mode;
  document.querySelectorAll("[data-view-mode]").forEach((button) =>
    button.classList.toggle("active", button.dataset.viewMode === mode),
  );
  $("viewer").classList.toggle("double-mode", mode === "double");
  // Cada página (también en scroll continuo y doble página) tiene sus capas de
  // anotación y dibujo; la tinta solo se desactiva en el modo lectura.
  const inkDisabled = reflowMode;
  if (inkDisabled && markerMode) toggleMarkerMode();
  if (inkDisabled && eraserMode) toggleEraserMode(false);
  $("markerModeBtn").disabled = inkDisabled;
  $("eraserModeBtn").disabled = inkDisabled;
  if (previous === "continuous" && mode !== "continuous") teardownContinuous();
  $("continuousView").hidden = mode !== "continuous";
  $("canvasWrap").hidden = mode === "continuous" || reflowMode;
  if (mode !== "double") $("facingWrap").hidden = true;
  $("reflowReader").hidden = !reflowMode;
  if (!pdfDoc) return;
  if (mode === "continuous") {
    pageRenderRequestId++;
    cancelarEnfrentada();
    renderTask?.cancel();
    if (pageRenderPending) pageRenderPending.resolve(false);
    pageRenderPending = null;
    const target = currentPage;
    await buildContinuousView(target);
    scrollToContinuousPage(target, { smooth: false });
  } else {
    await renderPage(currentPage, { resetScroll: false });
  }
  if (!options.silent)
    toast(mode === "continuous" ? "Scroll continuo" : mode === "double" ? "Doble página" : "Una página");
}
function stepPage(direction) {
  if (currentBook?.kind === "epub") return stepEpubChapter(direction);
  const step = viewMode === "double" ? 2 : 1;
  renderPage(currentPage + direction * step);
}
function readingEdgeAt(clientX) {
  if (!pdfDoc || reflowMode || viewMode === "continuous") return 0;
  const rect = $("viewer").getBoundingClientRect();
  const zone = Math.min(96, rect.width * 0.22);
  return clientX < rect.left + zone ? -1 : clientX > rect.right - zone ? 1 : 0;
}
// «Avanzar» al tocar el borde: si la página ampliada sigue por debajo, baja
// una pantalla; al llegar al final, pasa a la siguiente (y al retroceder, se
// vuelve al final de la anterior para seguir leyendo de corrido).
function advanceReading(direction) {
  const viewer = $("viewer");
  const step = Math.round(viewer.clientHeight * 0.85);
  // Se mira la página, no el relleno del visor: si solo falta el margen de
  // abajo, bajar unos píxeles sería un toque perdido.
  const page = $("canvasWrap").getBoundingClientRect();
  const view = viewer.getBoundingClientRect();
  if (direction > 0 && page.bottom > view.bottom + 48) return viewer.scrollBy({ top: step, behavior: "smooth" });
  if (direction < 0 && page.top < view.top - 48) return viewer.scrollBy({ top: -step, behavior: "smooth" });
  if (direction > 0 && currentPage >= pdfDoc.numPages) return toast("Fin del documento");
  if (direction < 0) {
    if (currentPage <= 1) return;
    const target = Math.max(1, currentPage - (viewMode === "double" ? 2 : 1));
    return renderPage(target).then(() => viewer.scrollTo({ top: viewer.scrollHeight }));
  }
  stepPage(1);
}
// Re-dibuja la vista actual tras cambiar zoom, rotación o tamaño de ventana.
function refreshCurrentView() {
  if (!pdfDoc) return;
  if (viewMode === "continuous" && !reflowMode) {
    rescaleContinuousView();
  } else {
    renderPage(currentPage, { resetScroll: false });
  }
}

// ---- Modo presentación (pantalla completa, avance por clic) ----
function updatePresentationCount() {
  const count = $("pmCount");
  if (count && pdfDoc) count.textContent = `${currentPage} / ${pdfDoc.numPages}`;
}
async function enterPresentation() {
  if (!pdfDoc) return;
  presentationMode = true;
  zoomModeBeforePresentation = { mode: zoomMode, scale, viewMode };
  document.body.classList.add("presentation-mode");
  if (viewMode !== "single") await setViewMode("single", { silent: true });
  updatePresentationCount();
  const request = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
  try {
    if (request) await request.call(document.documentElement, { navigationUI: "hide" });
  } catch {}
  requestAnimationFrame(() => applyZoomMode("page", { persist: false }));
  toast("Presentación · flechas o clic para avanzar · Esc para salir");
}
async function exitPresentation() {
  presentationMode = false;
  document.body.classList.remove("presentation-mode");
  const exit = document.exitFullscreen || document.webkitExitFullscreen;
  try {
    if (fullscreenElement() && exit) await exit.call(document);
  } catch {}
  const previous = zoomModeBeforePresentation;
  zoomModeBeforePresentation = null;
  if (previous && previous.viewMode !== viewMode) await setViewMode(previous.viewMode, { silent: true });
  requestAnimationFrame(() => {
    if (previous?.mode === "custom") {
      zoomMode = "custom";
      scale = previous.scale;
      refreshCurrentView();
      updateZoomLabel();
    } else applyZoomMode(previous?.mode || "auto", { persist: false });
  });
}
function togglePresentation() {
  presentationMode ? exitPresentation() : enterPresentation();
}

// ---- Lectura en voz alta (Text-to-Speech) ----
const speechSupported = typeof window !== "undefined" && "speechSynthesis" in window;
let ttsActive = false;
let ttsPaused = false;
let ttsSentences = [];
let ttsSentenceIndex = 0;
let ttsRate = 1;
let ttsVoiceURI = "";
let ttsStopAt = 0; // 0: sin límite · Infinity: al acabar la página · hora en ms
let speechVoices = [];
async function getPagePlainText(pageNumber) {
  const page = await getCachedPage(pageNumber);
  const content = await getCachedTextContent(page);
  const parts = [];
  for (const block of reflowBlocks(content.items)) {
    if (block.type === "list") parts.push(...block.items);
    else if (block.text) parts.push(block.text);
  }
  // Página escaneada: se usa el texto reconocido por OCR, si lo hay.
  if (!parts.join("").trim()) return pageOcr(pageNumber)?.text || "";
  return parts.join("\n");
}
function splitSentences(text) {
  return text
    .split(/\n+/)
    .flatMap((paragraph) => paragraph.match(/[^.!?]+[.!?]*/g) || [paragraph])
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 1);
}
function populateTtsVoices() {
  if (!speechSupported) return;
  speechVoices = window.speechSynthesis.getVoices();
  const select = $("ttsVoice");
  if (!select) return;
  if (!speechVoices.length) {
    select.innerHTML = "<option>Voz del sistema</option>";
    return;
  }
  select.innerHTML = speechVoices
    .map((voice) => `<option value="${escapeHtml(voice.voiceURI)}">${escapeHtml(voice.name)} · ${voice.lang}</option>`)
    .join("");
  ttsVoiceURI ||= kv.getItem("paper.tts-voice") || "";
  if (!ttsVoiceURI || !speechVoices.some((voice) => voice.voiceURI === ttsVoiceURI)) {
    const spanish = speechVoices.find((voice) => /^es/i.test(voice.lang));
    ttsVoiceURI = (spanish || speechVoices[0]).voiceURI;
  }
  select.value = ttsVoiceURI;
}
function updateTtsCaption(message) {
  const caption = $("ttsCaption");
  if (!caption) return;
  if (message) {
    caption.textContent = message;
    return;
  }
  caption.innerHTML = `<b>${escapeHtml(ttsSentences[ttsSentenceIndex] || "")}</b>`;
}
async function loadPageSentences(pageNumber) {
  try {
    ttsSentences = splitSentences(await getPagePlainText(pageNumber));
  } catch {
    ttsSentences = [];
  }
  if (!ttsSentences.length) updateTtsCaption("Esta página no tiene texto para leer.");
}
function speakSentence() {
  if (!ttsActive || !speechSupported) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  if (ttsStopAt && Date.now() >= ttsStopAt) {
    stopReadAloud();
    return toast("Lectura detenida: se acabó el tiempo", 3000);
  }
  const text = ttsSentences[ttsSentenceIndex];
  if (text == null) return;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = ttsRate;
  const voice = speechVoices.find((candidate) => candidate.voiceURI === ttsVoiceURI);
  if (voice) {
    utterance.voice = voice;
    utterance.lang = voice.lang;
  }
  utterance.onend = () => {
    if (!ttsActive || ttsPaused) return;
    ttsSentenceIndex++;
    if (ttsSentenceIndex < ttsSentences.length) speakSentence();
    else advanceTtsPage();
  };
  ttsPaused = false;
  $("ttsPlayPause").textContent = "⏸";
  updateTtsCaption();
  synth.speak(utterance);
}
async function advanceTtsPage() {
  if (ttsStopAt === Infinity) {
    stopReadAloud();
    return toast("Lectura detenida al acabar la página", 3000);
  }
  if (!pdfDoc || currentPage >= pdfDoc.numPages) {
    updateTtsCaption("Fin del documento.");
    stopReadAloud();
    return;
  }
  const next = currentPage + 1;
  if (viewMode === "continuous") scrollToContinuousPage(next);
  else await renderPage(next);
  await loadPageSentences(next);
  ttsSentenceIndex = 0;
  if (ttsSentences.length) speakSentence();
  else advanceTtsPage();
}
// Frase de la página donde empieza un fragmento seleccionado. Se compara sin
// espacios: la selección y el texto de la página no los reparten igual.
function sentenceIndexOf(fragment) {
  const squeeze = (text) => text.replace(/[\s\u00ad-]+/g, "").toLowerCase();
  const at = squeeze(ttsSentences.join("")).indexOf(squeeze(fragment).slice(0, 48));
  if (at < 0) return 0;
  let end = 0;
  return Math.max(0, ttsSentences.findIndex((sentence) => (end += squeeze(sentence).length) > at));
}
async function readAloudFromSelection() {
  const selection = captureReaderSelection();
  if (!selection || !pdfDoc) return;
  hideAnnotationActions();
  window.getSelection()?.removeAllRanges();
  if (selection.page !== currentPage && viewMode !== "double") await jumpToPage(selection.page);
  await startReadAloud(selection);
}
async function startReadAloud(from = null) {
  if (!speechSupported) {
    toast("Este navegador no admite lectura en voz alta");
    return;
  }
  if (!pdfDoc) return;
  ttsActive = true;
  ttsPaused = false;
  document.body.classList.add("tts-active");
  $("readAloudBtn").classList.add("active");
  $("readAloudBtn").setAttribute("aria-pressed", "true");
  $("ttsBar").hidden = false;
  populateTtsVoices();
  updateTtsCaption("Preparando lectura…");
  await loadPageSentences(from?.page || currentPage);
  ttsSentenceIndex = from?.text ? sentenceIndexOf(from.text) : 0;
  if (ttsSentences.length) speakSentence();
  else advanceTtsPage();
}
function stopReadAloud() {
  ttsActive = false;
  ttsPaused = false;
  ttsStopAt = 0;
  if ($("ttsTimer")) $("ttsTimer").value = "0";
  if (speechSupported) window.speechSynthesis.cancel();
  document.body.classList.remove("tts-active");
  $("readAloudBtn")?.classList.remove("active");
  $("readAloudBtn")?.setAttribute("aria-pressed", "false");
  if ($("ttsBar")) $("ttsBar").hidden = true;
}
function toggleReadAloud() {
  if (ttsActive) stopReadAloud();
  else startReadAloud();
}
function toggleTtsPlayPause() {
  if (!ttsActive) {
    startReadAloud();
    return;
  }
  if (ttsPaused) {
    window.speechSynthesis.resume();
    ttsPaused = false;
    $("ttsPlayPause").textContent = "⏸";
  } else {
    window.speechSynthesis.pause();
    ttsPaused = true;
    $("ttsPlayPause").textContent = "▶";
  }
}
function ttsSkip(direction) {
  if (!ttsActive || !ttsSentences.length) return;
  ttsSentenceIndex = Math.max(0, Math.min(ttsSentences.length - 1, ttsSentenceIndex + direction));
  speakSentence();
}

// ---- Paleta de comandos (Ctrl/⌘+K) ----
// Un único punto de entrada para buscar texto, saltar a una página o sección,
// abrir documentos y ejecutar cualquier acción de la aplicación.
let paletteItems = [];
let paletteIndex = 0;
let paletteLibrary = [];
let paletteTextIndex = null;
let paletteRenderFrame = 0;
let paletteReturnFocus = null;
function normalizeText(value) {
  return String(value || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}
function paletteScore(query, text) {
  const q = normalizeText(query).trim();
  if (!q) return 1;
  const t = normalizeText(text);
  const at = t.indexOf(q);
  if (at === 0) return 100;
  if (at > 0) return /[\s·:(-]/.test(t[at - 1]) ? 80 : 60;
  const words = q.split(/\s+/).filter(Boolean);
  if (words.every((word) => t.includes(word))) return 40;
  let cursor = 0;
  for (const char of t) {
    if (char === q[cursor]) cursor++;
    if (cursor === q.length) return 12;
  }
  return 0;
}
function paletteActions() {
  const hasPdf = Boolean(pdfDoc);
  const hasDoc = Boolean(currentBook);
  const actions = [
    { icon: "▤", title: "Abrir biblioteca", keys: "biblioteca documentos inicio home", run: () => $("homeBtn").click() },
    { icon: "⛓", title: "Vincular una carpeta del ordenador (con sus subcarpetas)", keys: "carpeta ordenador disco vincular enlazar sincronizar universidad directorio", when: linkedFoldersSupported(), run: linkComputerFolder },
    { icon: "⛓", title: "Desvincular una carpeta del ordenador", keys: "quitar carpeta ordenador desvincular desenlazar", when: linkedRoots.size > 0, run: chooseUnlink },
    { icon: "＋", title: "Añadir PDF, EPUB, HTML, Markdown o código", keys: "importar subir abrir archivo nuevo libro epub html web pagina latex python codigo", run: () => $("fileInput").click() },
    { icon: "✎", title: "Nuevo documento en blanco…", keys: "crear archivo markdown latex python codigo notas nuevo", run: () => createNewTextDocument(currentBook ? bookFolder(currentBook.id) : currentLibraryFolder()) },
    { icon: "✎", title: htmlState.view === "code" ? "Ver la página (Original)" : "Editar el código HTML", keys: "codigo fuente html editar editor modificar source original", when: currentBook?.kind === "html", run: () => setReadingMode(htmlState.view === "code" ? "pdf" : "code") },
    { icon: "💾", title: "Guardar cambios del documento", keys: "guardar salvar disco editar", shortcut: ["Ctrl", "S"], when: codeWorkspace.active || htmlDraftDirty(), run: () => saveEditableDocument() },
    { icon: "⇄", title: "Buscar y reemplazar en el editor", keys: "reemplazar sustituir buscar codigo markdown", shortcut: ["Ctrl", "H"], when: codeWorkspace.active, run: () => codeWorkspace.editor?.openReplace() },
    { icon: "⌕", title: "Cambiar de documento reciente", keys: "abrir archivo rapido switcher documentos recientes carpeta", shortcut: ["Ctrl", "O"], run: () => openPalette("", "search") },
    { icon: "↧", title: "Añadir desde un enlace o arXiv", keys: "url link descargar arxiv web enlace importar", run: () => { openLibrary(); openLinkImport(); } },
    { icon: "⤒", title: "Ir a la primera página", shortcut: ["Inicio"], when: hasPdf, run: () => jumpToPage(1) },
    { icon: "⤓", title: "Ir a la última página", shortcut: ["Fin"], when: hasPdf, run: () => jumpToPage(pdfDoc.numPages) },
    { icon: "⟲", title: "Volver a la vista anterior", shortcut: ["Alt", "←"], when: hasPdf && navBackStack.length > 0, run: navigateBack },
    { icon: "▯", title: "Diseño: una página", keys: "vista simple", when: hasPdf, run: () => setViewMode("single") },
    { icon: "▯▯", title: "Diseño: doble página (libro)", keys: "vista libro spread dos paginas", when: hasPdf, run: () => setViewMode("double") },
    { icon: "↕", title: "Diseño: scroll continuo", keys: "vista desplazamiento vertical", when: hasPdf, run: () => setViewMode("continuous") },
    { icon: "Aa", title: "Temas y ajustes de lectura", keys: "tema fuente letra tamaño interlineado espaciado margen negrita apariencia personalizar libros", when: hasDoc, run: openThemeSheet },
    { icon: "¶", title: reflowMode ? (hasPdf ? "Volver al PDF original" : "Ver original") : "Modo lectura (texto adaptable)", keys: "reflow lectura maquetado texto fuente", shortcut: ["L"], when: hasPdf || currentBook?.kind === "html", run: () => setReadingMode(reflowMode ? "pdf" : "reflow") },
    { icon: "▶", title: "Presentación a pantalla completa", keys: "diapositivas slides", shortcut: ["P"], when: hasPdf, run: enterPresentation },
    { icon: "🔊", title: ttsActive ? "Detener lectura en voz alta" : "Leer en voz alta", keys: "tts voz audio escuchar", when: hasPdf && speechSupported, run: toggleReadAloud },
    { icon: "⛶", title: "Modo enfoque / pantalla completa", keys: "inmersivo", shortcut: ["F"], when: hasDoc, run: toggleFocusMode },
    { icon: "▣", title: "Zoom automático (ancho cómodo)", keys: "zoom auto lectura", when: hasPdf, run: () => applyZoomMode("auto") },
    { icon: "▣", title: "Ajustar al ancho", keys: "zoom encajar", when: hasPdf, run: fitWidth },
    { icon: "▣", title: "Página completa", keys: "zoom encajar pagina entera fit", when: hasPdf, run: fitPage },
    { icon: "＋", title: "Acercar", keys: "zoom aumentar", shortcut: ["+"], when: hasDoc, run: () => changeReaderZoom(ZOOM_STEP) },
    { icon: "−", title: "Alejar", keys: "zoom reducir", shortcut: ["−"], when: hasDoc, run: () => changeReaderZoom(-ZOOM_STEP) },
    { icon: "↻", title: "Girar página", keys: "rotar", shortcut: ["R"], when: hasPdf, run: () => $("rotateBtn").click() },
    { icon: "▦", title: "Miniaturas de páginas", keys: "thumbnails vista previa", when: hasPdf, run: toggleThumbnails },
    { icon: "☰", title: "Mostrar u ocultar el panel lateral", keys: "indice sidebar contenido izquierda", shortcut: ["Ctrl", "B"], when: hasDoc, run: toggleSidebar },
    { icon: "▥", title: "Mostrar u ocultar el panel derecho", keys: "sidebar derecha acoplar panel asistente ia chat notas", shortcut: ["Ctrl", "⇧", "B"], when: hasDoc, run: toggleDock },
    { icon: "▥", title: dockPreferred() ? "Panel derecho: separar en ventanas flotantes" : "Panel derecho: acoplar junto a la página", keys: "sidebar panel flotante anclar soltar asistente notas", when: hasDoc && window.innerWidth >= DOCK_MIN_VIEWPORT, run: () => setDockPreferred(!dockPreferred()) },
    { icon: "◇", title: currentBook?.kind === "html" ? "Marcar o desmarcar esta posición" : currentBook?.kind === "epub" ? "Marcar o desmarcar este capítulo" : "Marcar o desmarcar esta página", keys: "marcador bookmark", shortcut: ["B"], when: hasPdf || currentBook?.kind === "html" || currentBook?.kind === "epub", run: toggleBookmark },
    { icon: "✐", title: "Anotar: resaltar, subrayar, dibujar, texto y firma", keys: "ink anotar marcador subrayado pluma herramientas", when: hasPdf && !reflowMode, run: () => $("markerModeBtn").click() },
    { icon: "✎", title: "Nota en un punto de la página", keys: "post-it adhesiva comentario pegar anclar", shortcut: ["N"], when: hasPdf && !reflowMode, run: () => setStickyPlacement(true) },
    { icon: "✎", title: "Nuevo apunte de esta página", keys: "nota escribir mano lapiz cuaderno", when: hasDoc, run: () => createPageNote() },
    { icon: "▥", title: $("notebookPanel").hidden ? "Abrir notas" : "Cerrar notas", keys: "apuntes cuaderno notas pagina resumen", shortcut: ["C"], when: hasDoc, run: toggleNotebook },
    { icon: "✉", title: "Chat de la sesión de «Leer juntos»", keys: "mensajes hablar escribir conversacion chat leer juntos", when: Boolean(room), run: () => openRoomChat({ focus: true }) },
    { icon: "▥", title: "Nota del documento", keys: "resumen general apuntes", when: hasDoc, run: () => openNotebook("doc") },
    { icon: "▭", title: rulerOn ? "Quitar la regla de lectura" : "Regla de lectura (foco en una franja)", keys: "guia foco concentracion dislexia linea", shortcut: ["G"], when: hasDoc, run: () => setReadingRuler(!rulerOn) },
    { icon: "⇣", title: autoScroll.on ? "Detener el desplazamiento automático" : "Desplazamiento automático", keys: "autoscroll teleprompter scroll", shortcut: ["A"], when: hasDoc, run: () => setAutoScroll(!autoScroll.on) },
    { icon: "▧", title: "Guardar esta página como imagen (PNG)", keys: "exportar captura png descargar", when: hasPdf, run: exportPageImage },
    { icon: "⧉", title: "Copiar la imagen de esta página", keys: "portapapeles captura", when: hasPdf, run: copyPageImage },
    { icon: "¶", title: "Copiar el texto de esta página", keys: "portapapeles extraer", when: hasPdf, run: copyPageText },
    { icon: "↶", title: "Deshacer anotación", keys: "undo", shortcut: ["Ctrl", "Z"], when: hasDoc && annotationUndo.length > 0, run: undoAnnotation },
    { icon: "◆", title: "Estudiar: repasar tarjetas", keys: "flashcards repaso memoria examen tarjetas srs", shortcut: ["E"], when: hasDoc, run: () => openStudy() },
    { icon: "◆", title: "Nueva tarjeta de estudio", keys: "flashcard crear pregunta", when: hasDoc, run: () => renderStudyEditor() },
    { icon: "✦", title: "Generar tarjetas de esta página con IA", keys: "flashcards ia estudiar automatico", when: hasPdf, run: generateCardsWithAi },
    { icon: "✦", title: "Asistente IA: abrir o cerrar", keys: "asistente ia chat pregunta preguntar documento", shortcut: ["I"], when: hasDoc, run: () => toggleAssistant() },
    { icon: "✎", title: "Pizarra: escribir a mano junto al documento", keys: "pizarra tablero apuntes mano lapiz dibujar ejercicios whiteboard", shortcut: ["W"], when: hasDoc, run: toggleBoard },
    { icon: "✂", title: "Recortar una zona para la IA (fórmula, tabla, figura…)", keys: "recortar area zona formula ecuacion captura imagen simbolos", shortcut: ["X"], when: hasPdf, run: () => openCapture() },
    { icon: "✦", title: "Resumir esta página con IA", keys: "resumen sintesis puntos clave", when: hasDoc, run: () => runAssistantAction("summary", { kind: "page" }) },
    { icon: "✦", title: "Resumir todo el documento con IA", keys: "resumen general sintesis documento completo", when: hasDoc, run: () => runAssistantAction("summary", { kind: "document" }) },
    { icon: "✦", title: "Explicar la selección con IA", keys: "explicar simplificar entender", when: hasDoc, run: () => runAssistantAction("explain", captureReaderSelection() ? { kind: "selection" } : { kind: "page" }) },
    { icon: "✦", title: "Preguntar al documento (IA)", keys: "asistente ia chat pregunta", when: hasDoc, run: () => openAssistant({ context: { kind: "document" }, focus: true }) },
    { icon: "☀", title: "Tema claro", keys: "apariencia color", run: () => setTheme("light") },
    { icon: "☾", title: "Tema oscuro", keys: "apariencia noche", run: () => setTheme("dark") },
    { icon: "◐", title: "Tema automático (según el dispositivo)", keys: "apariencia sistema auto", run: () => setTheme("auto") },
    { icon: "◑", title: "Temas de color…", keys: "apariencia paleta colores sepia nordico medianoche", run: () => openThemeSheet({ section: "app" }) },
    ...APP_PALETTES.map((palette) => ({ icon: "●", title: `Tema de color: ${palette.name}`, keys: `apariencia paleta ${palette.base === "dark" ? "oscuro" : "claro"}`, run: () => setTheme(palette.id) })),
    { icon: "↗", title: "Exportar anotaciones a Markdown", keys: "descargar notas md", when: hasDoc, run: exportMarkdown },
    { icon: "⌗", title: "Reconocer texto (OCR) de esta página", keys: "ocr escaneado escaneo reconocer texto imagen", when: hasPdf, run: () => runOcr([currentPage]) },
    { icon: "⌗", title: "Reconocer texto (OCR) de todo el documento", keys: "ocr escaneado libro reconocer texto todas paginas", when: hasPdf, run: () => runOcr("all") },
    { icon: "◫", title: "Capas del documento (mostrar u ocultar)", keys: "capas layers plano cad ocg contenido opcional", when: hasPdf && Boolean(layerConfig), run: openLayers },
    ...(desktopUpdateReady ? [{ icon: "↻", title: "Reiniciar para actualizar Paper Reader", keys: "actualizar reiniciar version nueva escritorio", run: () => triggerDesktopUpdate() }] : []),
    ...DRAW_ENGINES.filter(([id]) => id !== motorElegido()).map(([id, name]) => ({ icon: "⚙", title: `Dibujar los PDF con ${name}`, keys: "motor linze lince pdfjs pdf.js renderizado cambiar", run: () => setDrawEngine(id) })),
    { icon: "⏱", title: "Diagnóstico: por qué tarda esta página", keys: "motor comparar lento rendimiento velocidad tarda diagnostico renderizado pesado", when: hasPdf, run: diagnosePage },
    { icon: "↗", title: shareLabel(), keys: "compartir enviar whatsapp correo email airdrop archivo mandar share", when: hasDoc, run: () => shareDocument() },
    { icon: "↗", title: room ? "Leer juntos: quién está e invitar" : "Leer juntos: compartir en vivo", keys: "colaborar tiempo real simultaneo sesion invitar grupo clase amigos", when: hasPdf, run: openRoomPanel },
    { icon: "⎙", title: "Imprimir", keys: "imprimir print impresora papel", when: hasPdf || currentBook?.kind === "html", run: printDocument },
    { icon: "✂", title: "Extraer páginas a un PDF nuevo", keys: "extraer dividir separar recortar paginas rango split", when: hasPdf, run: extractPages },
    { icon: "⇩", title: "Guardar PDF con las anotaciones dentro", keys: "exportar descargar pdf anotado acrobat zotero goodnotes compartir", when: hasPdf, run: exportAnnotatedPdf },
    { icon: "↓", title: "Exportar copia de las anotaciones (JSON)", keys: "descargar backup", when: hasDoc, run: exportAnnotations },
    { icon: "◫", title: splitOpen() ? "Cerrar la vista dividida" : "Vista dividida (dos documentos a la vez)", keys: "split dividir comparar dos paneles lado", shortcut: ["D"], when: hasDoc, run: toggleSplitView },
    { icon: "❝", title: "Referencias y cita del documento", keys: "bibliografia bibtex zotero doi citar referencias ris", when: hasPdf, run: openReferences },
    { icon: "⛁", title: "Copia de seguridad y sincronización", keys: "backup exportar restaurar importar sincronizar nube dropbox drive datos", run: openDataPanel },
    { icon: "⛁", title: "Sincronizar ahora", keys: "sync nube dispositivos", when: syncState.configured, run: () => runSync({ interactive: true }) },
    { icon: "⌨", title: "Ver atajos de teclado", keys: "ayuda teclas", shortcut: ["?"], run: openShortcuts },
  ];
  return actions.filter((action) => action.when === undefined || action.when);
}
// La paleta usa el índice de texto del documento (guardado o en construcción).
function ensurePaletteTextIndex() {
  if (!pdfDoc || !currentBook || docText.id !== currentBook.id) return null;
  buildDocText(docText);
  paletteTextIndex = docText;
  return docText;
}
function paletteHighlight(text, regex) {
  if (!regex) return escapeHtml(text);
  const matcher = new RegExp(regex.source, regex.flags.includes("g") ? regex.flags : `${regex.flags}g`);
  let html = "",
    last = 0,
    match,
    guard = 0;
  while ((match = matcher.exec(text)) && guard++ < 20) {
    if (!match[0]) {
      matcher.lastIndex++;
      continue;
    }
    html += escapeHtml(text.slice(last, match.index)) + `<mark>${escapeHtml(match[0])}</mark>`;
    last = match.index + match[0].length;
  }
  return html + escapeHtml(text.slice(last));
}
// La paleta tiene dos pestañas con un propósito cada una:
//  · «Buscar» (Ctrl F, el campo de la barra): texto del documento, secciones
//    del índice, número de página y otros documentos.
//  · «Acciones» (Ctrl K): todo lo que la app sabe hacer, ordenado por temas.
// Antes iba todo mezclado en una sola lista.
let paletteMode = "search";
const PALETTE_MODES = {
  search: { placeholder: "Buscar texto, sección, página o cambiar de archivo…", empty: "Escribe para buscar en el documento o cambiar de archivo." },
  actions: { placeholder: "¿Qué quieres hacer? Imprimir, girar, resumir…", empty: "" },
};
const ACTION_GROUPS = [
  ["Asistente IA", /\bIA\b|Asistente|Recortar una zona/],
  ["Documento", /biblioteca|Añadir PDF|Nuevo documento|Guardar cambios|Compartir|Leer juntos|Imprimir|Extraer páginas|Guardar PDF|Exportar|Referencias|Copia de seguridad|Sincronizar/i],
  ["Anotar y estudiar", /Anotar:|Nota|apunte|notas|Deshacer|Pizarra|tarjeta|Estudiar|Marcar o desmarcar/i],
  ["Vista", /Diseño|Temas|Tema |Modo lectura|PDF original|Presentación|enfoque|Zoom|Ajustar|Página completa|Acercar|Alejar|Girar|dividida|panel lateral|Miniaturas/i],
  ["Navegar", /Ir a|Volver a la vista|Cambiar de documento/i],
  ["Herramientas", /./],
];
const ACTION_GROUP_ICONS = { "Asistente IA": "sparkles", Documento: "file", "Anotar y estudiar": "highlighter", Vista: "sliders", Navegar: "forward", Herramientas: "scan" };
function actionGroup(title) {
  return ACTION_GROUPS.find(([, pattern]) => pattern.test(title))[0];
}
function setPaletteMode(mode, { render = true } = {}) {
  paletteMode = mode === "actions" ? "actions" : "search";
  const palette = $("palette");
  palette.dataset.mode = paletteMode;
  palette.querySelectorAll("[data-palette-mode]").forEach((tab) => tab.setAttribute("aria-selected", String(tab.dataset.paletteMode === paletteMode)));
  $("paletteInput").placeholder = PALETTE_MODES[paletteMode].placeholder;
  if (render && !palette.hidden) {
    paletteIndex = 0;
    renderPalette();
  }
}
function buildPaletteItems(query) {
  const raw = query.trim();
  const items = [];
  const push = (group, entries) => entries.forEach((entry) => items.push({ group, ...entry }));
  if (paletteMode === "actions") {
    const pageTarget = pdfDoc && raw.match(/^(?:p(?:[aá]g(?:ina)?)?\.?\s*)?(\d{1,5})$/i);
    if (pageTarget) {
      const target = Math.max(1, Math.min(pdfDoc.numPages, Number(pageTarget[1])));
      push("Ir a", [{ icon: "#", title: `Ir a la página ${target}`, subtitle: `de ${pdfDoc.numPages}`, run: () => jumpToPage(target) }]);
    }
    const actions = paletteActions();
    if (!raw) {
      // Sin escribir nada: el catálogo completo, por temas.
      for (const [group] of ACTION_GROUPS) push(group, actions.filter((action) => actionGroup(action.title) === group).map((action) => ({ icon: action.icon, svg: ACTION_GROUP_ICONS[group], title: action.title, shortcut: action.shortcut, run: action.run })));
      return items;
    }
    const hits = actions
      .map((action) => ({ action, score: paletteScore(raw, `${action.title} ${action.keys || ""}`) }))
      .filter((hit) => hit.score > 11)
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
      .map(({ action }) => ({ icon: action.icon, svg: ACTION_GROUP_ICONS[actionGroup(action.title)], title: action.title, subtitle: actionGroup(action.title), shortcut: action.shortcut, run: action.run }));
    push("Acciones", hits);
    if ((pdfDoc || isTextBook(currentBook)) && raw.length >= 2 && !pageTarget) push("¿Buscabas texto?", [{ icon: "⌕", title: `Buscar «${raw}» en el documento`, shortcut: ["Tab"], keepOpen: true, run: () => setPaletteMode("search") }]);
    return items;
  }
  // 1) Número de página: "12", "p 12", "pág. 12"
  const pageMatch = raw.match(/^(?:p(?:[aá]g(?:ina)?)?\.?\s*)?(\d{1,5})$/i);
  if (pdfDoc && pageMatch) {
    const target = Math.max(1, Math.min(pdfDoc.numPages, Number(pageMatch[1])));
    push("Ir a", [{ icon: "#", title: `Ir a la página ${target}`, subtitle: `de ${pdfDoc.numPages}`, run: () => jumpToPage(target) }]);
  }
  if (pdfDoc) push("Ir a", printedPageItems(raw));
  // 2) Texto del documento
  if (raw.length >= 2 && !pageMatch) {
    if (pdfDoc) {
      const index = ensurePaletteTextIndex();
      const regex = buildSearchRegex(raw);
      if (index && regex) {
        const hits = [];
        let total = 0;
        index.pages.forEach((text, i) => {
          if (!text) return;
          const found = collectPageMatches(text, regex, i + 1);
          total += found.length;
          found.slice(0, 2).forEach((hit, occurrence) => hits.push({ ...hit, occurrence }));
        });
        const pending = index.done < index.pages.length;
        const entries = hits.slice(0, 7).map((hit) => ({
          icon: "¶",
          title: `Página ${hit.page}`,
          subtitleHtml: paletteHighlight(hit.snippet, regex),
          meta: [`p. ${hit.page}`],
          run: () => applyPaletteSearch(raw, hit.page, hit.occurrence),
        }));
        if (total) {
          entries.push({
            icon: "⌕",
            title: total === 1 ? "Ver la coincidencia en el panel lateral" : `Ver las ${total} coincidencias en el panel lateral`,
            subtitle: pending ? `Indexando… ${index.done}/${index.pages.length} páginas` : "Navega entre ellas con ↑ ↓ o Enter en el buscador",
            run: () => applyPaletteSearch(raw),
          });
        } else if (pending) {
          entries.push({ icon: "…", title: "Buscando en el documento…", subtitle: `${index.done}/${index.pages.length} páginas indexadas`, run: () => applyPaletteSearch(raw) });
        }
        push("En este documento", entries);
      } else if (!regex && searchOptions.regex) {
        push("En este documento", [{ icon: "!", title: "Expresión regular no válida", subtitle: "Revisa el patrón o desactiva .*", run: () => {} }]);
      }
    } else if (isTextBook(currentBook)) {
      const htmlCode = currentBook.kind === "html" && codeWorkspace.active;
      if (currentBook.kind === "html" && !htmlCode) ensureHtmlReadable();
      const regex = buildSearchRegex(raw);
      if (regex) {
        const searchable =
          currentBook.kind === "markdown" && codeWorkspace.active && codeWorkspace.editor?.getMode() === "preview"
            ? $("codeWorkspace")?.querySelector(".ce-preview-pane")?.textContent || markdownContent
            : htmlCode
              ? htmlState.source
              : markdownContent;
        const found = collectPageMatches(searchable, regex, 1);
        const entries = found.slice(0, 7).map((hit, occurrence) => ({
          icon: "¶",
          title: `Coincidencia ${occurrence + 1}`,
          subtitleHtml: paletteHighlight(hit.snippet, regex),
          run: () => applyPaletteSearch(raw, 1, occurrence),
        }));
        if (found.length) {
          entries.push({
            icon: "⌕",
            title: found.length === 1 ? "Ver la coincidencia en el panel lateral" : `Ver las ${found.length} coincidencias en el panel lateral`,
            subtitle: "Navega entre ellas con ↑ ↓ o Enter en el buscador",
            run: () => applyPaletteSearch(raw),
          });
        } else if (currentBook.kind === "html" && htmlState.view === "original") {
          entries.push({
            icon: "⌕",
            title: `Buscar «${raw}» en la página`,
            subtitle: "Resaltar coincidencias en la vista Original",
            run: () => applyPaletteSearch(raw),
          });
        }
        push("En este documento", entries);
      } else if (searchOptions.regex) {
        push("En este documento", [{ icon: "!", title: "Expresión regular no válida", subtitle: "Revisa el patrón o desactiva .*", run: () => {} }]);
      }
    }
  }
  // 3) Secciones del índice
  const outline = outlineEntries();
  const outlineHits = outline
    .map((entry) => ({ entry, score: paletteScore(raw, entry.title) }))
    .filter((hit) => hit.score > (raw ? 11 : 0))
    .sort((a, b) => b.score - a.score)
    .slice(0, raw ? 6 : 5)
    .map(({ entry }) => ({
      icon: "§",
      title: entry.title,
      subtitle: entry.path || "",
      meta: entry.page ? [`p. ${entry.page}`] : entry.line ? [`L${entry.line}`] : [],
      run: () =>
        pdfDoc && entry.page
          ? jumpToPage(entry.page)
          : entry.line && codeWorkspace.active
            ? codeWorkspace.editor?.jumpToLine(entry.line)
            : currentBook?.kind === "epub" && entry.anchor
              ? scrollEpubTo(entry.anchor, { smooth: true })
              : goToHtmlSection(entry),
    }));
  push("Índice", outlineHits);
  // 4) Las acciones tienen su pestaña: aquí solo se avisa de que las hay.
  const actionCount = raw ? paletteActions().filter((action) => paletteScore(raw, `${action.title} ${action.keys || ""}`) >= 40).length : 0;
  const actionPointer = actionCount ? [{ icon: "⌘", title: actionCount === 1 ? `1 acción coincide con «${raw}»` : `${actionCount} acciones coinciden con «${raw}»`, subtitle: "Verlas en la pestaña Acciones", shortcut: ["Tab"], keepOpen: true, run: () => setPaletteMode("actions") }] : [];
  // 5) Biblioteca (priorizando archivos en la misma carpeta y documentos recientes)
  const currentFolderId = currentBook ? bookFolder(currentBook.id) : "";
  const fIdx = folderIndex();
  const folderNameCache = new Map();
  const resolveFolderName = (fId) => {
    if (!fId) return "";
    let cached = folderNameCache.get(fId);
    if (cached === undefined) {
      cached = folderPath(fId, fIdx.list).map((f) => f.name).join(" › ");
      folderNameCache.set(fId, cached);
    }
    return cached;
  };
  const libraryHits = [];
  for (const record of paletteLibrary) {
    if (record.id === currentBook?.id) continue;
    const rawFolder = kv.getItem(key(record.id, "folder")) || "";
    const fId = rawFolder && fIdx.byId.has(rawFolder) ? rawFolder : "";
    const sameFolder = Boolean(currentFolderId && fId === currentFolderId);
    const folderName = resolveFolderName(fId);
    const title = bookDisplayTitle(record);
    const score = raw ? paletteScore(raw, `${title} ${record.name} ${folderName}`) : sameFolder ? 50 : 10;
    if (score > (raw ? 11 : 0)) {
      libraryHits.push({ record, title, folderName, sameFolder, score });
    }
  }
  libraryHits.sort((a, b) => b.score - a.score || (b.record.openedAt || 0) - (a.record.openedAt || 0));
  const topLibraryHits = libraryHits.slice(0, raw ? 7 : 8).map(({ record, title, folderName, sameFolder }) => ({
    icon: docFormatBadge(record),
    title,
    subtitle: folderName ? (sameFolder ? `En esta carpeta · ${folderName}` : folderName) : record.pages && !isTextBook(record) ? (record.pages === 1 ? "1 página" : `${record.pages} páginas`) : "Biblioteca",
    run: () => openDocument(record.id),
  }));
  push(raw ? "Otros documentos" : "Abrir otro documento", topLibraryHits);
  push("Acciones", actionPointer);
  // Mientras se indexa el texto, el aviso «Buscando…» no se queda con Enter si
  // ya hay una acción que coincide.
  if (items[0]?.title === "Buscando en el documento…" && actionPointer.length) items.unshift(items.pop());
  return items;
}
function schedulePaletteRender() {
  if ($("palette").hidden || paletteRenderFrame) return;
  paletteRenderFrame = requestAnimationFrame(() => {
    paletteRenderFrame = 0;
    renderPalette(true);
  });
}
function renderPalette(keepSelection = false) {
  const list = $("paletteList");
  const previous = keepSelection ? paletteItems[paletteIndex]?.title : null;
  paletteItems = buildPaletteItems($("paletteInput").value);
  paletteIndex = previous ? Math.max(0, paletteItems.findIndex((item) => item.title === previous)) : 0;
  document.querySelectorAll("[data-palette-opt]").forEach((button) =>
    button.classList.toggle("active", Boolean(searchOptions[button.dataset.paletteOpt])),
  );
  const index = paletteTextIndex?.bookId === currentBook?.id ? paletteTextIndex : null;
  $("paletteStatus").textContent = index && index.done < index.pages.length ? `Indexando ${index.done}/${index.pages.length}` : "";
  if (!paletteItems.length) {
    const typed = $("paletteInput").value.trim();
    list.innerHTML = `<div class="palette-empty">${typed ? `Sin resultados para «${escapeHtml(typed)}»${paletteMode === "search" ? " en el documento" : " entre las acciones"}.` : PALETTE_MODES[paletteMode].empty || "Nada que mostrar."}</div>`;
    return;
  }
  let html = "",
    group = "";
  paletteItems.forEach((item, i) => {
    if (item.group !== group) {
      group = item.group;
      html += `<div class="palette-group" role="presentation">${escapeHtml(group)}</div>`;
    }
    const meta = [
      ...(item.meta || []).map((value) => `<span>${escapeHtml(value)}</span>`),
      ...(item.shortcut || []).map((keyName) => `<kbd>${escapeHtml(keyLabel(keyName))}</kbd>`),
    ].join("");
    const subtitle = item.subtitleHtml || (item.subtitle ? escapeHtml(item.subtitle) : "");
    html += `<button class="palette-item" role="option" id="palette-opt-${i}" data-palette-index="${i}" aria-selected="${i === paletteIndex}"><span class="palette-item-icon">${item.svg ? iconSvg(item.svg) : escapeHtml(item.icon || "•")}</span><span class="palette-item-copy"><strong>${escapeHtml(item.title)}</strong>${subtitle ? `<small>${subtitle}</small>` : ""}</span>${meta ? `<span class="palette-item-meta">${meta}</span>` : ""}</button>`;
  });
  list.innerHTML = html;
  $("paletteInput").setAttribute("aria-activedescendant", `palette-opt-${paletteIndex}`);
}
function movePaletteSelection(delta) {
  if (!paletteItems.length) return;
  paletteIndex = (paletteIndex + delta + paletteItems.length) % paletteItems.length;
  $("paletteList")
    .querySelectorAll(".palette-item")
    .forEach((node) => node.setAttribute("aria-selected", String(Number(node.dataset.paletteIndex) === paletteIndex)));
  $(`palette-opt-${paletteIndex}`)?.scrollIntoView({ block: "nearest" });
  $("paletteInput").setAttribute("aria-activedescendant", `palette-opt-${paletteIndex}`);
}
function runPaletteItem(i) {
  const item = paletteItems[i];
  if (!item) return;
  if (item.keepOpen) return item.run();
  closePalette(false);
  Promise.resolve()
    .then(() => item.run())
    .catch((error) => console.error("La acción de la paleta falló", error));
}
async function openPalette(initial = "", mode = "search") {
  paletteReturnFocus = document.activeElement;
  $("palette").hidden = false;
  setPaletteMode(mode, { render: false });
  const input = $("paletteInput");
  input.value = initial;
  paletteIndex = 0;
  ensurePaletteTextIndex();
  if (libraryCache) {
    paletteLibrary = [...libraryCache.values()];
    renderPalette();
    input.focus();
    input.select();
    return;
  }
  renderPalette();
  input.focus();
  input.select();
  try {
    paletteLibrary = await dbAll();
    if (!$("palette").hidden) renderPalette(true);
  } catch {}
}
function closePalette(restoreFocus = true) {
  $("palette").hidden = true;
  if (restoreFocus && paletteReturnFocus?.focus) paletteReturnFocus.focus();
  paletteReturnFocus = null;
}
function togglePalette(initial = "", mode = "search") {
  if ($("palette").hidden) openPalette(initial, mode);
  else if (paletteMode !== mode) setPaletteMode(mode);
  else closePalette();
}
// Lleva una búsqueda de la paleta al buscador principal (resultados en el panel
// lateral, resaltado en la página y navegación ↑/↓) usando el índice ya creado.
async function applyPaletteSearch(raw, page = 0, occurrence = 0) {
  const regex = buildSearchRegex(raw);
  if (!regex || (!pdfDoc && !isTextBook(currentBook))) return;
  $("searchInput").value = raw;
  searchScope = "document";
  document.querySelectorAll("[data-search-scope]").forEach((button) =>
    button.classList.toggle("active", button.dataset.searchScope === "document"),
  );
  if (!pdfDoc && isTextBook(currentBook)) {
    searchSignature = "";
    if (currentBook.kind === "html") htmlState.pendingSearchJump = occurrence;
    await search(raw);
    if (!(currentBook.kind === "html" && htmlState.view === "original") && searchMatches.length) {
      await openSearchMatch(Math.min(searchMatches.length - 1, occurrence));
    }
    if (!isDrawerLayout() && document.body.classList.contains("sidebar-collapsed")) setSidebarCollapsed(false, { save: false });
    setSidebarPanel("contents");
    return;
  }
  const index = paletteTextIndex?.bookId === currentBook?.id ? paletteTextIndex : null;
  if (!index || index.done < index.pages.length) {
    // Con el índice a medias ya se ofrecen las páginas vistas: hay que ir a la elegida.
    await search(raw, { page, occurrence });
  } else {
    searchSignature = currentSearchSignature(raw);
    searchRawQuery = raw;
    searchQuery = raw.toLowerCase();
    searchRegex = regex;
    searchMatches = index.pages.flatMap((text, i) => (text ? collectPageMatches(text, regex, i + 1) : []));
    searchIndex = -1;
    if (!searchMatches.length) {
      renderSearchResults();
      toast("Sin coincidencias");
      return;
    }
    await openSearchMatch(searchTarget(page, occurrence));
    toast(`${searchMatches.length} coincidencia${searchMatches.length > 1 ? "s" : ""}`);
  }
  // Si el panel lateral está contraído se respeta: la barra de búsqueda
  // flotante ya permite recorrer las coincidencias.
  setSidebarPanel("contents");
}
// ---- Atajos de teclado ----
// «⇧» en la letra monoespaciada de Windows parece una papelera, y en un teclado
// que no es de Mac la tecla se llama Mayús.
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
function keyLabel(name) {
  return IS_MAC ? (name === "Ctrl" ? "⌘" : name) : name.replace("⇧", "Mayús");
}
function shortcutText(...keys) {
  return keys.map(keyLabel).join(IS_MAC ? "" : "+");
}
const SHORTCUT_GROUPS = [
  ["Navegación", [["Página siguiente / anterior", ["→", "←"]], ["Primera / última página", ["Inicio", "Fin"]], ["Vista anterior / siguiente", ["Alt", "←/→"]], ["Buscar en el documento", ["Ctrl", "F"]], ["Cambiar de archivo rápido", ["Ctrl", "O"]], ["Todas las acciones", ["Ctrl", "K"]], ["Coincidencia siguiente / anterior", ["Enter", "⇧ Enter"]]]],
  ["Editor y código", [["Guardar cambios", ["Ctrl", "S"]], ["Buscar y reemplazar", ["Ctrl", "H"]], ["Indentar / desindentar selección", ["Tab", "⇧ Tab"]]]],
  ["Lectura", [["Regla de lectura", ["G"]], ["Mover la regla", ["↑", "↓"]], ["Desplazamiento automático", ["A"]], ["Pausar / velocidad (auto-scroll)", ["Espacio", "[", "]"]], ["Modo enfoque", ["F"]], ["Presentación", ["P"]], ["Vista dividida", ["D"]], ["Modo lectura adaptable", ["L"]], ["Acercar / alejar", ["+", "−"]], ["Girar página", ["R"]], ["Marcar página", ["B"]]]],
  ["Notas y anotaciones", [["Nota en un punto de la página", ["N"]], ["Notas", ["C"]], ["Pizarra a mano junto al documento", ["W"]], ["Editar anotaciones", ["S"]], ["Deshacer", ["Ctrl", "Z"]], ["Rehacer", ["Ctrl", "⇧", "Z"]]]],
  ["Asistente IA", [["Abrir o cerrar el asistente", ["I"]], ["Recortar una zona (se pueden añadir varias)", ["X"]], ["Enviar pregunta / nueva línea", ["Enter", "⇧ Enter"]], ["Detener la respuesta o cerrar", ["Esc"]]]],
  ["Estudio", [["Abrir tarjetas de estudio", ["E"]], ["Mostrar respuesta", ["Espacio"]], ["Calificar: otra vez · difícil · bien · fácil", ["1", "2", "3", "4"]]]],
  ["General", [["Panel lateral (índice, anotaciones, citas)", ["Ctrl", "B"]], ["Panel derecho (asistente, notas)", ["Ctrl", "⇧", "B"]], ["Atajos de teclado", ["?"]], ["Cerrar ventanas y menús", ["Esc"]]]],
];
function openShortcuts() {
  $("shortcutsGrid").innerHTML = SHORTCUT_GROUPS.map(
    ([title, rows]) =>
      `<section><h3>${title}</h3>${rows
        .map(([label, keys]) => `<div class="shortcut-row"><span>${label}</span><span>${keys.map((keyName) => `<kbd>${keyLabel(keyName)}</kbd>`).join("")}</span></div>`)
        .join("")}</section>`,
  ).join("");
  $("shortcutsPanel").hidden = false;
  $("closeShortcuts").focus();
}
function closeShortcuts() {
  $("shortcutsPanel").hidden = true;
}

// ---- Notas: apuntes de página y notas ancladas son la misma cosa ----
// Cada nota es una anotación de tipo "sticky": { page, note (texto), ink
// (escritura a mano), color, x/y }. Si tiene x/y está anclada a un punto de la
// página y se ve como un marcador numerado; si no, es un apunte de la página.
// Al ser anotaciones, el deshacer, la lista, los filtros, las exportaciones y
// el estudio las tratan igual que al resto.
const STICKY_COLORS = ["yellow", "green", "blue", "pink", "orange", "purple"];
const NOTE_INK_COLORS = { black: "#1f2328", blue: "#2f6fe0", red: "#d23c3c", green: "#23955a", purple: "#8047c9" };
const NOTE_HIGHLIGHT_COLORS = { yellow: "#ffd84a", green: "#86e39a", pink: "#ff9cc8", blue: "#99c8ff" };
const NOTE_INK_WIDTHS = { fine: 1.6, medium: 2.6, thick: 4.2 };
const NOTE_INK_REF_WIDTH = 320;
const NOTE_INK_DEFAULT_RATIO = 0.55;
let stickyPlacement = false;
let placementTargetId = null;
let activeStickyId = null;
let freshStickyId = null;
const freshNoteIds = new Set();
const noteTool = {
  mode: kv.getItem("paper.note-tool") || "text",
  ink: kv.getItem("paper.note-ink") || "black",
  highlight: kv.getItem("paper.note-highlight") || "yellow",
  width: kv.getItem("paper.note-width") || "medium",
};
function stickyColorValue(color) {
  return annotationStyle(color || "yellow", 0.95);
}
function isPinned(mark) {
  return Number.isFinite(mark?.x) && Number.isFinite(mark?.y);
}
function pageNoteMarks(page = currentPage) {
  return annotations()
    .filter((mark) => mark.type === "sticky" && mark.page === page)
    .sort((a, b) => a.createdAt - b.createdAt);
}
function pinNumber(mark) {
  return pageNoteMarks(mark.page).filter(isPinned).findIndex((item) => item.id === mark.id) + 1;
}
function noteHasContent(mark) {
  return Boolean(String(mark?.note || "").trim() || mark?.ink?.strokes?.length);
}
function renderStickyNotes() {
  const layer = $("stickyLayer");
  if (!layer) return;
  layer.replaceChildren();
  if (!currentBook || !pdfDoc || reflowMode) return;
  pageNoteMarks()
    .filter(isPinned)
    .forEach((mark, i) => {
      const pin = document.createElement("button");
      pin.className = "sticky-pin";
      pin.dataset.stickyId = mark.id;
      pin.style.left = `${mark.x * 100}%`;
      pin.style.top = `${mark.y * 100}%`;
      pin.style.setProperty("--sticky", stickyColorValue(mark.color));
      pin.classList.toggle("active", mark.id === activeStickyId);
      pin.textContent = String(i + 1);
      const preview = String(mark.note || "").trim() || (mark.ink?.strokes?.length ? "Nota escrita a mano" : "Nota vacía");
      pin.title = `${mark.author ? `${mark.author}: ` : ""}${preview.slice(0, 180)}`;
      pin.setAttribute("aria-label", `Nota ${i + 1}: ${preview.slice(0, 80)}`);
      layer.append(pin);
    });
}
// Modo de colocación: el siguiente toque en la página crea una nota anclada,
// o ancla la nota `targetId` si se indica.
function setStickyPlacement(on, targetId = null) {
  if (on) {
    if (!pdfDoc) return toast("Abre un PDF primero");
    if (reflowMode) return toast("Vuelve al PDF original para colocar notas en la página");
    if (viewMode === "continuous") setViewMode("single", { silent: true });
    if (markerMode) toggleMarkerMode();
    if (eraserMode) toggleEraserMode(false);
  }
  stickyPlacement = Boolean(on);
  placementTargetId = stickyPlacement ? targetId : null;
  document.body.classList.toggle("sticky-placing", stickyPlacement);
  $("stickyNoteBtn")?.setAttribute("aria-pressed", String(stickyPlacement));
  if (stickyPlacement) toast(targetId ? "Toca el punto de la página donde anclar la nota · Esc para cancelar" : "Toca la página donde quieras la nota · Esc para cancelar");
}
function newNoteMark(page, fields = {}) {
  return {
    id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`,
    page,
    type: "sticky",
    color: kv.getItem("paper.sticky-color") || "yellow",
    x: null,
    y: null,
    note: "",
    text: "",
    rects: [],
    createdAt: Date.now(),
    ...fields,
  };
}
function createStickyAt(x, y) {
  if (!currentBook) return;
  const position = { x: Math.max(0.02, Math.min(0.98, x)), y: Math.max(0.02, Math.min(0.98, y)) };
  if (placementTargetId) {
    const id = placementTargetId;
    placementTargetId = null;
    updateAnnotation(id, { ...position, page: currentPage });
    openStickyEditor(id);
    return;
  }
  const mark = newNoteMark(currentPage, position);
  commitAnnotations([...annotations(), mark]);
  freshStickyId = mark.id;
  freshNoteIds.add(mark.id);
  renderAnnotations();
  renderAnnotationList();
  openStickyEditor(mark.id);
}
function createPageNote() {
  if (!currentBook) return toast("Abre un documento primero");
  const mark = newNoteMark(currentPage);
  commitAnnotations([...annotations(), mark]);
  freshNoteIds.add(mark.id);
  renderAnnotationList();
  openStickyEditor(mark.id);
}
// Las notas recién creadas que se abandonan vacías no dejan rastro.
function purgeEmptyFreshNotes() {
  if (!freshNoteIds.size || !currentBook) return;
  const items = annotations();
  // La nota activa se conserva sólo mientras sigas en su página.
  const kept = items.filter((mark) => !(freshNoteIds.has(mark.id) && !(mark.id === activeStickyId && mark.page === currentPage) && !noteHasContent(mark)));
  freshNoteIds.clear();
  freshStickyId = null;
  if (kept.length !== items.length) {
    commitAnnotations(kept, false);
    renderStickyNotes();
    renderAnnotationList();
  }
}
// Abrir una nota = mostrarla en la ventana de notas, lista para escribir.
async function openStickyEditor(id) {
  const mark = annotations().find((item) => item.id === id);
  if (!mark) return;
  if (mark.page !== currentPage && pdfDoc) await jumpToPage(mark.page);
  activeStickyId = id;
  notebookTab = "page";
  renderStickyNotes();
  openNotebook("page", { focusId: id });
}
function closeStickyEditor() {
  activeStickyId = null;
  renderStickyNotes();
  document.querySelectorAll(".nw-card.is-active").forEach((card) => card.classList.remove("is-active"));
}
function positionStickyEditor() {}
function bindStickyInteractions() {
  // Colocar una nota: se captura antes que la capa de texto para no iniciar
  // una selección ni alternar la interfaz inmersiva.
  $("canvasWrap").addEventListener(
    "pointerdown",
    (event) => {
      if (!stickyPlacement || event.button > 0) return;
      event.preventDefault();
      event.stopPropagation();
      const box = $("canvasWrap").getBoundingClientRect();
      const target = placementTargetId;
      setStickyPlacement(false);
      placementTargetId = target;
      createStickyAt((event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
    },
    true,
  );
  // Pulsar un marcador abre su nota; arrastrarlo lo recoloca.
  let drag = null;
  $("stickyLayer").addEventListener("pointerdown", (event) => {
    const pin = event.target.closest("[data-sticky-id]");
    if (!pin || event.button > 0) return;
    event.preventDefault();
    event.stopPropagation();
    drag = { pin, id: pin.dataset.stickyId, x: event.clientX, y: event.clientY, moved: false, pointerId: event.pointerId };
    pin.setPointerCapture(event.pointerId);
  });
  $("stickyLayer").addEventListener("pointermove", (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
    drag.moved = true;
    drag.pin.classList.add("dragging");
    const box = $("canvasWrap").getBoundingClientRect();
    drag.nx = Math.max(0.02, Math.min(0.98, (event.clientX - box.left) / box.width));
    drag.ny = Math.max(0.02, Math.min(0.98, (event.clientY - box.top) / box.height));
    drag.pin.style.left = `${drag.nx * 100}%`;
    drag.pin.style.top = `${drag.ny * 100}%`;
  });
  const finish = (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const current = drag;
    drag = null;
    current.pin.classList.remove("dragging");
    if (current.moved && current.nx !== undefined) updateAnnotation(current.id, { x: current.nx, y: current.ny });
    else if (event.type === "pointerup") openStickyEditor(current.id);
  };
  $("stickyLayer").addEventListener("pointerup", finish);
  $("stickyLayer").addEventListener("pointercancel", finish);
}

// ---- Escritura a mano en las notas ----
// Los trazos se guardan normalizados al ancho del lienzo (x/ancho, y/ancho),
// así se ven igual con la ventana estrecha o ancha. `h` es alto/ancho.
let lastPenInput = 0;
const noteInkUndo = [];
// ---- Rechazo de la palma (pizarra, tinta sobre el PDF y notas) ----
// Mientras un lápiz toca la pantalla, justo después, o si el contacto es ancho
// (la mano), los toques con el dedo no escriben. Tras usar un lápiz se activa
// «Solo lápiz» (se puede cambiar en la pizarra) y el dedo deja de dibujar.
let inkPenActive = null;
function inkPenOnly() {
  return kv.getItem("paper.board-pen-only") === "1";
}
function registerPenInput(event) {
  if (event.pointerType !== "pen") return;
  lastPenInput = Date.now();
  inkPenActive = event.pointerId;
  if (kv.getItem("paper.board-pen-only") === null) kv.setItem("paper.board-pen-only", "1");
}
function rejectInkTouch(event) {
  if (event.pointerType !== "touch") return false;
  return inkPenActive !== null || inkPenOnly() || event.width > 42 || event.height > 42 || Date.now() - lastPenInput < 600;
}
for (const type of ["pointerup", "pointercancel"])
  document.addEventListener(type, (event) => event.pointerId === inkPenActive && (inkPenActive = null), true);
function inkCanvasSize(host) {
  const canvas = host.querySelector("canvas");
  const width = Math.max(120, host.clientWidth);
  const ratio = Number(host.dataset.ratio) || NOTE_INK_DEFAULT_RATIO;
  canvas.style.height = `${Math.round(width * ratio)}px`;
  return { canvas, width, height: Math.round(width * ratio) };
}
function drawInkStroke(ctx, stroke, width) {
  const points = stroke.p || [];
  if (!points.length) return;
  const scale = width / NOTE_INK_REF_WIDTH;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = stroke.c;
  ctx.fillStyle = stroke.c;
  const at = (point) => [point[0] * width, point[1] * width];
  if (stroke.t === "highlight") {
    // El marcador se pinta como un único trazo translúcido para que los
    // solapamientos internos no oscurezcan el color.
    ctx.globalAlpha = 0.42;
    ctx.globalCompositeOperation = "multiply";
    ctx.lineWidth = stroke.w * scale;
    ctx.beginPath();
    const [x0, y0] = at(points[0]);
    ctx.moveTo(x0, y0);
    for (let i = 1; i < points.length; i++) {
      const [x, y] = at(points[i]);
      ctx.lineTo(x, y);
    }
    if (points.length === 1) ctx.lineTo(x0 + 0.1, y0);
    ctx.stroke();
    ctx.restore();
    return;
  }
  const pressureWidth = (point) => stroke.w * scale * (point[2] ? 0.45 + point[2] * 1.1 : 1);
  if (points.length === 1) {
    const [x, y] = at(points[0]);
    ctx.beginPath();
    ctx.arc(x, y, pressureWidth(points[0]) / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  // Curvas cuadráticas entre puntos medios: trazo suave aunque lleguen pocos
  // eventos del puntero; el grosor sigue la presión del lápiz.
  let [prevX, prevY] = at(points[0]);
  for (let i = 1; i < points.length; i++) {
    const [cx, cy] = at(points[i - 1]);
    const [nx, ny] = at(points[i]);
    const mx = (cx + nx) / 2;
    const my = (cy + ny) / 2;
    ctx.beginPath();
    ctx.lineWidth = (pressureWidth(points[i - 1]) + pressureWidth(points[i])) / 2;
    ctx.moveTo(prevX, prevY);
    ctx.quadraticCurveTo(cx, cy, mx, my);
    ctx.stroke();
    prevX = mx;
    prevY = my;
  }
  const [lx, ly] = at(points[points.length - 1]);
  ctx.beginPath();
  ctx.moveTo(prevX, prevY);
  ctx.lineTo(lx, ly);
  ctx.stroke();
  ctx.restore();
}
function paintInkHost(host, ink, live = null) {
  const { canvas, width, height } = inkCanvasSize(host);
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  for (const stroke of ink?.strokes || []) drawInkStroke(ctx, stroke, width);
  if (live) drawInkStroke(ctx, live, width);
  host.classList.toggle("is-empty", !(ink?.strokes?.length || live));
}
function inkTargetOf(host) {
  const [kind, id] = String(host.dataset.inkHost || "").split(":");
  return { kind, id };
}
function readTargetInk(target) {
  if (target.kind === "doc") return getJSON(key(currentBook.id, "doc-note-ink"), null) || { h: NOTE_INK_DEFAULT_RATIO, strokes: [] };
  const mark = annotations().find((item) => item.id === target.id);
  return mark?.ink ? structuredClone(mark.ink) : { h: NOTE_INK_DEFAULT_RATIO, strokes: [] };
}
function writeTargetInk(target, ink, record = true) {
  const previous = readTargetInk(target);
  if (record) {
    noteInkUndo.push({ target, ink: previous });
    if (noteInkUndo.length > 80) noteInkUndo.shift();
  }
  if (target.kind === "doc") setJSON(key(currentBook.id, "doc-note-ink"), ink);
  else {
    suppressNotebookRender = true;
    try {
      updateAnnotation(target.id, { ink }, false);
    } finally {
      suppressNotebookRender = false;
    }
  }
  $("notebookStatus").textContent = "Guardado";
  updateThumbNoteBadges();
}
function undoNoteInk() {
  const entry = noteInkUndo.pop();
  if (!entry) return toast("Nada que deshacer en la escritura a mano");
  writeTargetInk(entry.target, entry.ink, false);
  const host = document.querySelector(`[data-ink-host="${entry.target.kind}:${CSS.escape(entry.target.id)}"]`);
  if (host) {
    host.dataset.ratio = String(entry.ink.h || NOTE_INK_DEFAULT_RATIO);
    paintInkHost(host, entry.ink);
  }
}
function bindInkHost(host) {
  if (host.dataset.bound) return;
  host.dataset.bound = "1";
  const canvas = host.querySelector("canvas");
  let stroke = null;
  let ink = null;
  let erased = false;
  let frame = 0;
  const target = () => inkTargetOf(host);
  const pointFrom = (event, width) => {
    const box = canvas.getBoundingClientRect();
    const pressure = event.pointerType === "pen" && event.pressure > 0 ? Math.round(event.pressure * 100) / 100 : 0;
    return [Math.round(((event.clientX - box.left) / width) * 10000) / 10000, Math.round(((event.clientY - box.top) / width) * 10000) / 10000, pressure];
  };
  const repaint = () => {
    frame = 0;
    paintInkHost(host, ink, stroke);
    if (stroke) stroke.drawn = stroke.p.length;
  };
  const eraseAt = (point) => {
    const radius = 12 / NOTE_INK_REF_WIDTH;
    const before = ink.strokes.length;
    ink.strokes = ink.strokes.filter((item) => !item.p.some((p) => Math.hypot(p[0] - point[0], p[1] - point[1]) < radius + (item.w / NOTE_INK_REF_WIDTH) / 2));
    if (ink.strokes.length !== before) erased = true;
  };
  canvas.addEventListener("pointerdown", (event) => {
    if (noteTool.mode === "text" || event.button > 0) return;
    registerPenInput(event);
    // La palma de la mano no dibuja, ni interrumpe un trazo en curso.
    if (rejectInkTouch(event) || ink) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    const { width } = inkCanvasSize(host);
    ink = readTargetInk(target());
    ink.h = Number(host.dataset.ratio) || ink.h || NOTE_INK_DEFAULT_RATIO;
    ink.strokes ||= [];
    const point = pointFrom(event, width);
    if (noteTool.mode === "eraser") {
      erased = false;
      host.dataset.snapshot = JSON.stringify(ink);
      eraseAt(point);
      stroke = null;
      repaint();
      return;
    }
    stroke = noteTool.mode === "highlight"
      ? { t: "highlight", c: NOTE_HIGHLIGHT_COLORS[noteTool.highlight] || NOTE_HIGHLIGHT_COLORS.yellow, w: NOTE_INK_WIDTHS[noteTool.width] * 5.5, p: [point] }
      : { t: "pen", c: NOTE_INK_COLORS[noteTool.ink] || NOTE_INK_COLORS.black, w: NOTE_INK_WIDTHS[noteTool.width], p: [point] };
    repaint();
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!ink || !canvas.hasPointerCapture(event.pointerId)) return;
    const { width, height } = inkCanvasSize(host);
    const events = event.getCoalescedEvents?.() || [event];
    for (const item of events) {
      const point = pointFrom(item, width);
      if (noteTool.mode === "eraser") eraseAt(point);
      else if (stroke) {
        const last = stroke.p[stroke.p.length - 1];
        if (Math.hypot(point[0] - last[0], point[1] - last[1]) > 0.002) stroke.p.push(point);
      }
    }
    // Al acercarse al borde inferior, el área de escritura crece sola.
    let grew = false;
    if (stroke && (event.clientY - canvas.getBoundingClientRect().top) > height - 28) {
      host.dataset.ratio = String(Math.min(6, (Number(host.dataset.ratio) || NOTE_INK_DEFAULT_RATIO) + 0.25));
      ink.h = Number(host.dataset.ratio);
      grew = true;
    }
    // Con la pluma se dibuja solo el tramo nuevo, en el mismo evento; el
    // marcador (translúcido), la goma o un lienzo que ha crecido redibujan todo.
    if (stroke?.t === "pen" && !grew && !frame && stroke.drawn) {
      const ctx = canvas.getContext("2d");
      const dpr = canvas.width / width;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawInkStroke(ctx, { ...stroke, p: stroke.p.slice(Math.max(0, stroke.drawn - 2)) }, width);
      stroke.drawn = stroke.p.length;
    } else if (!frame) frame = requestAnimationFrame(repaint);
  });
  const finish = (event) => {
    if (!ink || !canvas.hasPointerCapture(event.pointerId)) return;
    canvas.releasePointerCapture(event.pointerId);
    if (noteTool.mode === "eraser") {
      if (erased) {
        const after = ink;
        writeTargetInk(target(), JSON.parse(host.dataset.snapshot), false);
        writeTargetInk(target(), after);
      }
    } else if (stroke) {
      delete stroke.drawn;
      ink.strokes.push(stroke);
      writeTargetInk(target(), ink);
    }
    stroke = null;
    const final = ink;
    ink = null;
    paintInkHost(host, final);
  };
  canvas.addEventListener("pointerup", finish);
  canvas.addEventListener("pointercancel", finish);
  host.querySelector("[data-ink-more]")?.addEventListener("click", () => {
    const next = readTargetInk(target());
    next.h = Math.min(6, (Number(host.dataset.ratio) || next.h || NOTE_INK_DEFAULT_RATIO) + 0.5);
    host.dataset.ratio = String(next.h);
    writeTargetInk(target(), next, false);
    paintInkHost(host, next);
  });
}

// ---- Regla de lectura ----
// Oscurece el visor salvo una franja horizontal que sigue al puntero; con ↑/↓
// avanza media franja y desplaza el documento cuando llega al borde.
const RULER_HEIGHTS = { small: 46, medium: 78, large: 124 };
let rulerOn = false;
let rulerRatio = 0.38;
let rulerFrame = 0;
function rulerHeight() {
  return RULER_HEIGHTS[kv.getItem("paper.ruler-size")] || RULER_HEIGHTS.medium;
}
function positionRuler() {
  rulerFrame = 0;
  const ruler = $("readingRuler");
  if (!rulerOn || ruler.hidden) return;
  const box = $("viewer").getBoundingClientRect();
  const height = rulerHeight();
  const top = Math.max(0, Math.min(box.height - height, rulerRatio * box.height - height / 2));
  ruler.style.left = `${box.left}px`;
  ruler.style.top = `${box.top}px`;
  ruler.style.width = `${box.width}px`;
  ruler.style.height = `${box.height}px`;
  ruler.style.setProperty("--ruler-top", `${top}px`);
  ruler.style.setProperty("--ruler-h", `${height}px`);
}
function scheduleRuler() {
  if (rulerOn && !rulerFrame) rulerFrame = requestAnimationFrame(positionRuler);
}
function setReadingRuler(on, quiet = false) {
  if (on && !currentBook) return quiet ? undefined : toast("Abre un documento primero");
  rulerOn = Boolean(on);
  $("readingRuler").hidden = !rulerOn;
  $("rulerBtn")?.setAttribute("aria-pressed", String(rulerOn));
  kv.setItem("paper.ruler", rulerOn ? "1" : "0");
  if (rulerOn) {
    positionRuler();
    if (!quiet) toast("Regla de lectura: mueve el puntero o usa ↑ ↓");
  }
}
function moveRulerBy(direction) {
  const viewer = $("viewer");
  const box = viewer.getBoundingClientRect();
  const step = rulerHeight() * 0.5;
  const next = rulerRatio * box.height + direction * step;
  const margin = rulerHeight();
  // Cerca de los bordes se desplaza el documento y la franja se queda quieta.
  if ((direction > 0 && next > box.height - margin) || (direction < 0 && next < margin)) {
    const before = viewer.scrollTop;
    viewer.scrollBy({ top: direction * step, behavior: "auto" });
    if (viewer.scrollTop === before && pdfDoc && viewMode !== "continuous") {
      if (direction > 0 && currentPage < pdfDoc.numPages) {
        rulerRatio = 0.2;
        renderPage(currentPage + 1);
      } else if (direction < 0 && currentPage > 1) {
        rulerRatio = 0.8;
        renderPage(currentPage - 1, { resetScroll: false }).then(() => (viewer.scrollTop = viewer.scrollHeight));
      }
    }
  } else {
    rulerRatio = Math.max(0.05, Math.min(0.95, next / box.height));
  }
  scheduleRuler();
}
function setRulerSize(size) {
  kv.setItem("paper.ruler-size", size);
  document.querySelectorAll("[data-ruler-size]").forEach((button) => button.classList.toggle("active", button.dataset.rulerSize === size));
  scheduleRuler();
}

// ---- Desplazamiento automático ----
const AUTOSCROLL_SPEEDS = [14, 20, 28, 38, 52, 70, 94, 125, 165, 220];
const autoScroll = { on: false, paused: false, level: 3, last: 0, carry: 0, raf: 0, holdUntil: 0, turning: false };
function updateAutoScrollUi() {
  $("autoScrollBar").hidden = !autoScroll.on;
  $("autoScrollBtn")?.setAttribute("aria-pressed", String(autoScroll.on));
  $("autoScrollToggle").textContent = autoScroll.paused ? "▶" : "⏸";
  $("autoScrollSpeed").textContent = `Velocidad ${autoScroll.level + 1}`;
}
function autoScrollTick(time) {
  if (!autoScroll.on) return;
  const dt = autoScroll.last ? (time - autoScroll.last) / 1000 : 0;
  autoScroll.last = time;
  if (!autoScroll.paused && !autoScroll.turning && dt > 0 && dt < 0.25 && performance.now() > autoScroll.holdUntil) {
    const viewer = $("viewer");
    autoScroll.carry += AUTOSCROLL_SPEEDS[autoScroll.level] * dt;
    const step = Math.floor(autoScroll.carry);
    if (step >= 1) {
      autoScroll.carry -= step;
      const before = viewer.scrollTop;
      viewer.scrollTop = before + step;
      if (Math.abs(viewer.scrollTop - before) < 0.5) autoScrollReachedEnd();
    }
  }
  autoScroll.raf = requestAnimationFrame(autoScrollTick);
}
async function autoScrollReachedEnd() {
  const canTurn = pdfDoc && viewMode !== "continuous" && currentPage < pdfDoc.numPages;
  if (!canTurn) {
    setAutoScroll(false);
    toast("Fin del documento");
    return;
  }
  autoScroll.turning = true;
  await new Promise((resolve) => setTimeout(resolve, 700));
  if (autoScroll.on) await renderPage(currentPage + (viewMode === "double" ? 2 : 1));
  autoScroll.holdUntil = performance.now() + 900;
  autoScroll.turning = false;
}
function setAutoScroll(on) {
  if (on && !currentBook) return toast("Abre un documento primero");
  autoScroll.on = Boolean(on);
  autoScroll.paused = false;
  autoScroll.last = 0;
  autoScroll.carry = 0;
  cancelAnimationFrame(autoScroll.raf);
  if (autoScroll.on) {
    autoScroll.level = Math.max(0, Math.min(AUTOSCROLL_SPEEDS.length - 1, Number(kv.getItem("paper.autoscroll-level") ?? 3)));
    autoScroll.raf = requestAnimationFrame(autoScrollTick);
    toast("Auto-scroll: espacio pausa · [ ] velocidad");
  }
  updateAutoScrollUi();
}
function changeAutoScrollSpeed(delta) {
  autoScroll.level = Math.max(0, Math.min(AUTOSCROLL_SPEEDS.length - 1, autoScroll.level + delta));
  kv.setItem("paper.autoscroll-level", String(autoScroll.level));
  updateAutoScrollUi();
}
function toggleAutoScrollPause() {
  autoScroll.paused = !autoScroll.paused;
  autoScroll.last = 0;
  updateAutoScrollUi();
}

// ---- Exportar y copiar la página actual ----
async function renderPageToCanvas(pageNumber, targetWidth = 2000) {
  const page = await getCachedPage(pageNumber);
  const base = page.getViewport({ scale: 1, rotation });
  const viewport = page.getViewport({ scale: Math.min(4, Math.max(1, targetWidth / base.width)), rotation });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport }).promise;
  return canvas;
}
async function exportPageImage() {
  if (!pdfDoc || !currentBook) return toast("Abre un PDF primero");
  try {
    const canvas = await renderPageToCanvas(currentPage);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${currentBook.name.replace(/\.pdf$/i, "")}-p${currentPage}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`Página ${currentPage} guardada como imagen`);
  } catch (error) {
    console.error(error);
    toast("No se pudo exportar la página");
  }
}
async function copyPageImage() {
  if (!pdfDoc) return toast("Abre un PDF primero");
  try {
    if (!window.ClipboardItem || !navigator.clipboard?.write) throw new Error("sin soporte");
    const canvas = await renderPageToCanvas(currentPage, 1600);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    toast("Imagen de la página copiada");
  } catch {
    toast("Este navegador no permite copiar imágenes; usa «Guardar PNG»");
  }
}
async function copyPageText() {
  if (!pdfDoc) return toast("Abre un PDF primero");
  try {
    const text = await getPagePlainText(currentPage);
    if (!text.trim()) return toast("Esta página no tiene texto extraíble");
    await navigator.clipboard.writeText(text);
    toast(`Texto de la página ${currentPage} copiado`);
  } catch {
    toast("No se pudo copiar el texto");
  }
}
function updateRemainingTime() {
  const label = $("pageRemaining");
  if (!label) return;
  if (!currentBook || !pdfDoc) {
    label.hidden = true;
    return;
  }
  const estimate = readingEstimate({ ...currentBook, pages: pdfDoc.numPages });
  label.hidden = estimate.remainingMs < 60_000;
  label.textContent = `· ${formatReadingDuration(estimate.remainingMs, true)} restantes`;
  label.title = "Estimación según tu ritmo de lectura en este documento";
}
function bindReadingTools() {
  $("viewer").addEventListener("pointermove", (event) => {
    if (!rulerOn || event.pointerType === "touch") return;
    const box = $("viewer").getBoundingClientRect();
    rulerRatio = Math.max(0.02, Math.min(0.98, (event.clientY - box.top) / box.height));
    scheduleRuler();
  }, { passive: true });
  window.addEventListener("resize", scheduleRuler, { passive: true });
  $("rulerBtn").onclick = () => setReadingRuler(!rulerOn);
  document.querySelectorAll("[data-ruler-size]").forEach((button) => (button.onclick = () => setRulerSize(button.dataset.rulerSize)));
  setRulerSize(kv.getItem("paper.ruler-size") || "medium");
  $("autoScrollBtn").onclick = () => setAutoScroll(!autoScroll.on);
  $("autoScrollToggle").onclick = toggleAutoScrollPause;
  $("autoScrollSlower").onclick = () => changeAutoScrollSpeed(-1);
  $("autoScrollFaster").onclick = () => changeAutoScrollSpeed(1);
  $("autoScrollClose").onclick = () => setAutoScroll(false);
  // El desplazamiento manual tiene prioridad durante un momento.
  for (const type of ["wheel", "touchstart"]) {
    $("viewer").addEventListener(type, () => {
      if (autoScroll.on) autoScroll.holdUntil = performance.now() + 1500;
    }, { passive: true });
  }
  $("exportPageImageBtn").onclick = exportPageImage;
  $("copyPageTextBtn").onclick = copyPageText;
}

// ---- Interfaz v4: iconos, menú de zoom y estado de los controles ----
// Iconos de trazo (estilo Lucide) para que toda la interfaz hable el mismo
// lenguaje visual en lugar de mezclar caracteres Unicode sueltos.
const ICONS = {
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/>',
  signature: '<path d="M3 16.5c2.5 0 3.5-9 6-9 2 0 0 8 2.5 8 1.6 0 2.2-3.2 3.6-3.2 1.2 0 .9 2.4 2.4 2.4 1 0 1.7-.8 2.5-1.6"/><path d="M3 20.5h18" opacity=".45"/>',
  file: '<path d="M7 3.5h7l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V5a1.5 1.5 0 0 1 1-1.5z"/><path d="M14 3.5V8h4"/>',
  pageSingle: '<rect x="7" y="3.5" width="10" height="17" rx="1.5"/>',
  pageDouble: '<rect x="3" y="4.5" width="8.5" height="15" rx="1.2"/><rect x="12.5" y="4.5" width="8.5" height="15" rx="1.2"/>',
  pageScroll: '<rect x="7" y="2" width="10" height="9" rx="1.2"/><rect x="7" y="13" width="10" height="9" rx="1.2"/>',
  ruler: '<rect x="3" y="9" width="18" height="6" rx="1.5"/><path d="M3 5h18M3 19h18" opacity=".45"/>',
  autoScroll: '<path d="M7 5l5 5 5-5M7 12l5 5 5-5"/><path d="M6 20.5h12" opacity=".5"/>',
  present: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M12 16v4M8 20.5h8M10.5 8l4 2-4 2z"/>',
  textSize: '<path d="M3.5 18 8.5 6l5 12M5.3 14h6.4"/><path d="M14.5 18l3.5-8 3.5 8M15.6 15.6h4.8"/>',
  folder: '<path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4.2l2 2.2H19a1.5 1.5 0 0 1 1.5 1.5v8.3A1.5 1.5 0 0 1 19 19.5H5A1.5 1.5 0 0 1 3.5 18z"/>',
  scan: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M8 9.5h8M8 12.5h8M8 15.5h5"/>',
  panelLeft: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9.5 4v16"/>',
  panelRight: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M14.5 4v16"/>',
  detach: '<path d="M10 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4"/><path d="M14 4h6v6M20 4l-8.5 8.5"/>',
  newChat: '<path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l1.8-2.6A7.5 7.5 0 0 1 12.5 4"/><path d="M18.5 3v6M15.5 6h6"/>',
  historyBack: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  historyForward: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  library: '<path d="M4 4.5v15"/><path d="M8 6.5v13"/><path d="M12 6.5v13"/><path d="m15.5 6.8 4.3 12.6"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  back: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  forward: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  chevronLeft: '<path d="m15 18-6-6 6-6"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronUp: '<path d="m18 15-6-6-6 6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>',
  sparkles: '<path d="M11 3.5 12.7 8a2 2 0 0 0 1.3 1.3l4.5 1.7-4.5 1.7a2 2 0 0 0-1.3 1.3L11 18.5 9.3 14a2 2 0 0 0-1.3-1.3L3.5 11 8 9.3A2 2 0 0 0 9.3 8z"/><path d="M19 3v4M17 5h4"/>',
  highlighter: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
  sticky: '<path d="M15.5 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8.5z"/><path d="M15 3v6h6"/>',
  notebook: '<rect x="4" y="2.5" width="16" height="19" rx="2"/><path d="M2 7h4M2 12h4M2 17h4M9.5 7.5h6M9.5 11.5h6"/>',
  sliders: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  volume: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9.5 9.5 0 0 1 0 13"/>',
  maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/>',
  minimize: '<path d="M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3"/>',
  bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  rotate: '<path d="M20.5 12a8.5 8.5 0 1 1-2.5-6l2.5 2.5"/><path d="M20.5 3.5v5h-5"/>',
  minus: '<path d="M5 12h14"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  crop: '<path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/>',
  board: '<rect x="3" y="3.5" width="18" height="13" rx="2"/><path d="M7 20.5 9.5 16.5M17 20.5l-2.5-4M7 12.5c1.5-3 3-3 4 0s2.5 3 4-1"/>',
  hand: '<path d="M18 11V6a2 2 0 0 0-4 0v5"/><path d="M14 10V4a2 2 0 0 0-4 0v6"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.4l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  contrast: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11z"/>',
  download: '<path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/>',
  people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.2a6.5 6.5 0 0 1 3.5 5.8"/>',
  share: '<path d="M12 15V3.5"/><path d="m8 7 4-3.5L16 7"/><path d="M8 10.5H6.5a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 6.5 20.5h11A1.5 1.5 0 0 0 19 19v-7a1.5 1.5 0 0 0-1.5-1.5H16"/>',
  printer: '<path d="M7 9V4h10v5"/><rect x="4" y="9" width="16" height="8" rx="2"/><path d="M7 14h10v6H7z"/>',
  scissors: '<circle cx="6.5" cy="6.5" r="2.5"/><circle cx="6.5" cy="17.5" r="2.5"/><path d="M8.6 8.2 20 18M8.6 15.8 20 6"/>',
  merge: '<rect x="4" y="3.5" width="9" height="12" rx="1.5"/><rect x="11" y="8.5" width="9" height="12" rx="1.5"/>',
  gauge: '<path d="M4.5 16a8 8 0 1 1 15 0"/><path d="m12 13 3.5-4"/><circle cx="12" cy="13" r="1.2"/>',
  layers: '<path d="m12 3.5 8.5 4.5-8.5 4.5L3.5 8z"/><path d="m3.5 12 8.5 4.5 8.5-4.5M3.5 16l8.5 4.5 8.5-4.5"/>',
  quote: '<path d="M9.5 7H6a1 1 0 0 0-1 1v4h4.5V8M9.5 12c0 2.5-1.2 4-3.5 5M18.5 7H15a1 1 0 0 0-1 1v4h4.5V8M18.5 12c0 2.5-1.2 4-3.5 5"/>',
  image: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m5 17 5-4.5 3.5 3 2.5-2 3.5 3.5"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7 14h10"/>',
  command: '<path d="M9 9h6v6H9z"/><path d="M9 9V6.5A2.5 2.5 0 1 0 6.5 9H9M15 9V6.5A2.5 2.5 0 1 1 17.5 9H15M9 15v2.5A2.5 2.5 0 1 1 6.5 15H9M15 15v2.5a2.5 2.5 0 1 0 2.5-2.5H15"/>',
  chat: '<path d="M20.5 11.5a7.5 7.5 0 0 1-7.5 7.5H5l-1.5 2v-9.5A7.5 7.5 0 0 1 11 4h2a7.5 7.5 0 0 1 7.5 7.5Z"/><path d="M8.5 10h7M8.5 13.5h4.5"/>',
  send: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  fitWidth: '<path d="M3 5v14M21 5v14"/><path d="m7 12 3-3M7 12l3 3M7 12h10m0 0-3-3m3 3-3 3"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  pin: '<path d="M12 17v5"/><path d="M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9a2 2 0 0 1-1.1-1.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  pinOff: '<path d="M12 17v5"/><path d="M15 9.3V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.9"/><path d="m2 2 20 20"/><path d="M9 9v1.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h11"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  type: '<path d="M4 7V5h16v2"/><path d="M9 19h6"/><path d="M12 5v14"/>',
  pen: '<path d="M12 20h9"/><path d="M16.4 3.6a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4Z"/>',
  eraser: '<path d="m7 21-4.3-4.3a1 1 0 0 1 0-1.4l10-10a1 1 0 0 1 1.4 0l5.6 5.6a1 1 0 0 1 0 1.4L11 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
  grip: '<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>',
  cursor: '<path d="M4.5 3.5 11 20l2.4-6.6L20 11z"/>',
  underline: '<path d="M6 4v6a6 6 0 0 0 12 0V4"/><path d="M4 20h16"/>',
  wavy: '<path d="M7 4v5a5 5 0 0 0 10 0V4"/><path d="M3 19c1.5-1.5 3-1.5 4.5 0s3 1.5 4.5 0 3-1.5 4.5 0 3 1.5 4.5 0"/>',
  strike: '<path d="M16 4H9a3 3 0 0 0-2.8 4"/><path d="M14 12a4 4 0 0 1 0 8H6"/><path d="M4 12h16"/>',
  square: '<rect x="4" y="4" width="16" height="16" rx="2"/>',
  arrow: '<path d="M7 17 17 7"/><path d="M8 7h9v9"/>',
  split: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M12 4v16"/>',
  swap: '<path d="M7 7h12l-3.5-3.5M17 17H5l3.5 3.5"/>',
  database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  palette: '<circle cx="13.5" cy="6.5" r="1.3"/><circle cx="17.5" cy="10.5" r="1.3"/><circle cx="8.5" cy="7.5" r="1.3"/><circle cx="6.5" cy="12.5" r="1.3"/><path d="M12 2a10 10 0 0 0 0 20c.9 0 1.6-.7 1.6-1.6 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.7-1.6 1.6-1.6H16a6 6 0 0 0 6-6c0-4.9-4.5-8.6-10-8.6"/>',
};
function iconSvg(name) {
  return `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;
}
function setIcon(target, name, label = "") {
  const element = typeof target === "string" ? $(target) : target;
  if (!element) return;
  element.innerHTML = iconSvg(name) + (label ? `<span class="btn-label">${escapeHtml(label)}</span>` : "");
  element.classList.add("has-icon");
}
function applyInterfaceIcons() {
  const icons = {
    openSidebar: "panelLeft", homeBtn: "library", closeSidebar: "panelLeft",
    navBack: "historyBack", navForward: "historyForward", toolbarPrev: "chevronLeft", toolbarNext: "chevronRight",
    prevBtn: "chevronLeft", nextBtn: "chevronRight", stickyNoteBtn: "sticky", notebookBtn: "notebook",
    readAloudBtn: "volume", bookmarkBtn: "bookmark", thumbBtn: "grid", rotateBtn: "rotate",
    zoomOut: "minus", zoomIn: "plus", toolbarFitBtn: "fitWidth",
    searchClear: "close", findBarPrev: "chevronUp", findBarNext: "chevronDown", findBarClose: "close",
  };
  for (const [id, name] of Object.entries(icons)) setIcon(id, name);
  setIcon("captureBtn", "sparkles", "Asistente");
  $("captureBtn").title = "Asistente IA (I)";
  $("captureBtn").setAttribute("aria-label", "Asistente IA");
  setIcon("markerModeBtn", "highlighter", "Anotar");
  setIcon("appearanceBtn", "sliders", "Vista");
  const trigger = document.querySelector(".palette-trigger-icon");
  if (trigger) trigger.innerHTML = iconSvg("search");
  $("homeBtn").title = "Biblioteca";
}
function updateBookmarkButton() {
  const button = $("bookmarkBtn");
  if (!button) return;
  const marked = isCurrentBookmarked();
  button.setAttribute("aria-pressed", String(marked));
  if (currentBook?.kind === "html") {
    button.title = marked ? "Quitar marcador de esta posición (B)" : "Marcar esta posición (B)";
  } else if (currentBook?.kind === "epub") {
    button.title = marked ? `Quitar marcador del capítulo ${currentPage} (B)` : `Marcar el capítulo ${currentPage} (B)`;
  } else {
    button.title = marked ? `Quitar marcador de la página ${currentPage} (B)` : `Marcar la página ${currentPage} (B)`;
  }
  button.setAttribute("aria-label", button.title);
}
const ZOOM_PRESETS = [50, 75, 100, 125, 150, 200, 300];
function renderZoomMenu() {
  const menu = $("zoomMenu");
  const percent = Math.round(scale * 100);
  const modes = [
    ["auto", "Automático", "Ancho cómodo para leer"],
    ["width", "Ajustar al ancho", "Llena el ancho disponible"],
    ["page", "Página completa", "La página entera a la vista"],
    ["crop", "Sin márgenes", "El texto llena el ancho, sin el blanco de los lados"],
  ];
  menu.innerHTML =
    modes.map(([mode, label, hint]) => `<button role="menuitemradio" aria-checked="${zoomMode === mode}" data-zoom-mode="${mode}"><span class="zoom-check">${zoomMode === mode ? iconSvg("check") : ""}</span><span><strong>${label}</strong><small>${hint}</small></span></button>`).join("") +
    '<hr>' +
    `<div class="zoom-presets">${ZOOM_PRESETS.map((value) => `<button role="menuitemradio" aria-checked="${zoomMode === "custom" && value === percent}" data-zoom-percent="${value}">${value}%</button>`).join("")}</div>`;
}
function closeZoomMenu() {
  const menu = $("zoomMenu");
  if (menu) menu.hidden = true;
  $("zoomLabel")?.setAttribute("aria-expanded", "false");
}
function toggleZoomMenu(event) {
  event?.stopPropagation();
  const menu = $("zoomMenu");
  // En la página HTML original, pulsar el porcentaje vuelve al 100 %.
  if (currentBook?.kind === "html" && !reflowMode) return htmlState.view === "code" ? undefined : setHtmlZoom(1);
  if (!pdfDoc) return;
  if (reflowMode) return toast("En modo lectura, usa A− / A+ para el tamaño del texto");
  if (!menu.hidden) return closeZoomMenu();
  renderZoomMenu();
  menu.hidden = false;
  $("zoomLabel").setAttribute("aria-expanded", "true");
  const anchor = $("zoomLabel").getBoundingClientRect();
  const width = menu.offsetWidth;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, anchor.left + anchor.width / 2 - width / 2))}px`;
  menu.style.bottom = `${Math.max(8, window.innerHeight - anchor.top + 10)}px`;
}
function bindInterfaceV4() {
  const menu = document.createElement("div");
  menu.id = "zoomMenu";
  menu.className = "zoom-menu";
  menu.hidden = true;
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Zoom");
  document.body.append(menu);
  $("zoomLabel").setAttribute("aria-haspopup", "menu");
  $("zoomLabel").setAttribute("aria-expanded", "false");
  menu.addEventListener("click", (event) => {
    const mode = event.target.closest("[data-zoom-mode]")?.dataset.zoomMode;
    const percent = event.target.closest("[data-zoom-percent]")?.dataset.zoomPercent;
    if (mode) applyZoomMode(mode);
    else if (percent) setZoom(Number(percent) / 100);
    else return;
    closeZoomMenu();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!menu.hidden && !event.target.closest("#zoomMenu, #zoomLabel")) closeZoomMenu();
  });
  window.addEventListener("resize", closeZoomMenu, { passive: true });
}
// ---- Ventana de notas ----
let notebookTab = "page";
let notebookShownPage = 0;
let suppressNotebookRender = false;
const noteTextTimers = new Map();
// Almacén antiguo de apuntes por página: sólo se lee para migrarlo.
function pageNotesStore() {
  return currentBook ? getJSON(key(currentBook.id, "page-notes"), {}) : {};
}
function documentNote() {
  return currentBook ? kv.getItem(key(currentBook.id, "doc-note")) || "" : "";
}
function writeDocumentNote(text) {
  if (!currentBook) return;
  if (text.trim()) kv.setItem(key(currentBook.id, "doc-note"), text.slice(0, 40000));
  else kv.removeItem(key(currentBook.id, "doc-note"));
}
function documentNoteInk() {
  return currentBook ? getJSON(key(currentBook.id, "doc-note-ink"), null) : null;
}
function wordCount(text) {
  return (String(text).trim().match(/\S+/g) || []).length;
}
// Convierte los apuntes por página de versiones anteriores en notas.
function migrateLegacyPageNotes() {
  if (!currentBook) return 0;
  const store = pageNotesStore();
  const entries = Object.entries(store).filter(([, entry]) => String(entry?.text || "").trim());
  if (!entries.length) {
    if (Object.keys(store).length) kv.removeItem(key(currentBook.id, "page-notes"));
    return 0;
  }
  const migrated = entries.map(([page, entry]) =>
    newNoteMark(Number(page), { note: String(entry.text).slice(0, 20000), createdAt: Number(entry.updatedAt) || Date.now() }),
  );
  commitAnnotations([...annotations(), ...migrated], false);
  kv.removeItem(key(currentBook.id, "page-notes"));
  return migrated.length;
}
function flushNotebook() {
  for (const [id, timer] of noteTextTimers) {
    clearTimeout(timer);
    saveNoteText(id);
  }
  noteTextTimers.clear();
}
function saveNoteText(id) {
  noteTextTimers.delete(id);
  const field = document.querySelector(`[data-note-text="${CSS.escape(id)}"]`);
  if (!field || !currentBook) return;
  if (id === "doc") writeDocumentNote(field.value);
  else {
    suppressNotebookRender = true;
    try {
      updateAnnotation(id, { note: field.value.slice(0, 20000) }, false);
    } finally {
      suppressNotebookRender = false;
    }
    renderStickyNotes();
  }
  $("notebookStatus").textContent = "Guardado";
  updateThumbNoteBadges();
}
function scheduleNoteText(id) {
  $("notebookStatus").textContent = "Guardando…";
  clearTimeout(noteTextTimers.get(id));
  noteTextTimers.set(id, setTimeout(() => saveNoteText(id), 400));
}
function noteCardHtml(mark, kind = "note") {
  const id = kind === "doc" ? "doc" : mark.id;
  const text = kind === "doc" ? documentNote() : mark.note || "";
  const ink = kind === "doc" ? documentNoteInk() : mark.ink;
  const pinned = kind !== "doc" && isPinned(mark);
  const date = kind !== "doc" && mark.createdAt ? new Date(mark.updatedAt || mark.createdAt).toLocaleDateString("es-ES", { day: "numeric", month: "short" }) : "";
  const chip = kind === "doc" ? "Nota del documento" : pinned ? `<b>${pinNumber(mark)}</b> En la página` : "Apunte";
  const actions = kind === "doc"
    ? ""
    : `<button class="note-act" data-note-color="${id}" title="Cambiar color" aria-label="Cambiar color"><i style="--swatch:${stickyColorValue(mark.color)}"></i></button><button class="note-act" data-note-pin="${id}" title="${pinned ? "Quitar de la página" : "Anclar en un punto de la página"}" aria-label="${pinned ? "Quitar de la página" : "Anclar en la página"}">${iconSvg(pinned ? "pinOff" : "pin")}</button><button class="note-act danger" data-note-delete="${id}" title="Eliminar nota" aria-label="Eliminar nota">${iconSvg("trash")}</button>`;
  return `<article class="nw-card${activeStickyId === id ? " is-active" : ""}" data-note="${escapeHtml(id)}" style="--note:${kind === "doc" ? "var(--accent)" : stickyColorValue(mark.color)}"><header><span class="note-chip">${chip}</span><span class="note-date">${mark?.author ? `${escapeHtml(mark.author)} · ` : ""}${date}</span><span class="note-actions">${actions}</span></header><textarea class="note-text" data-note-text="${escapeHtml(id)}" rows="${Math.min(14, Math.max(2, text.split("\n").length + 1))}" placeholder="${kind === "doc" ? "Resumen, tesis, preguntas abiertas del documento…" : "Escribe tu nota…"}" aria-label="Texto de la nota">${escapeHtml(text)}</textarea><div class="note-ink${ink?.strokes?.length ? "" : " is-empty"}" data-ink-host="${kind === "doc" ? "doc" : "note"}:${escapeHtml(id)}" data-ratio="${ink?.h || NOTE_INK_DEFAULT_RATIO}"><canvas aria-label="Escritura a mano"></canvas><span class="note-ink-hint">Escribe o dibuja aquí</span><button class="note-ink-more" data-ink-more title="Más espacio para escribir">＋</button></div></article>`;
}
function renderNotesTools() {
  const tools = $("notesTools");
  const mode = noteTool.mode;
  const palette = mode === "highlight" ? NOTE_HIGHLIGHT_COLORS : NOTE_INK_COLORS;
  const current = mode === "highlight" ? noteTool.highlight : noteTool.ink;
  const modes = [["text", "type", "Escribir texto"], ["pen", "pen", "Pluma"], ["highlight", "highlighter", "Marcador"], ["eraser", "eraser", "Goma"]];
  tools.innerHTML = `<div class="nw-seg" role="radiogroup" aria-label="Herramienta">${modes.map(([value, icon, label]) => `<button role="radio" aria-checked="${mode === value}" data-note-mode="${value}" title="${label}" aria-label="${label}">${iconSvg(icon)}</button>`).join("")}</div>${mode === "pen" || mode === "highlight"
    ? `<div class="nw-swatches" role="radiogroup" aria-label="Color">${Object.entries(palette).map(([name, value]) => `<button role="radio" aria-checked="${current === name}" data-note-ink="${name}" style="--swatch:${value}" aria-label="Color ${name}"></button>`).join("")}</div><div class="nw-widths" role="radiogroup" aria-label="Grosor">${Object.keys(NOTE_INK_WIDTHS).map((name, i) => `<button role="radio" aria-checked="${noteTool.width === name}" data-note-width="${name}" aria-label="Grosor ${name}"><i style="--dot:${4 + i * 3}px"></i></button>`).join("")}</div>`
    : `<span class="nw-hint">${mode === "eraser" ? "Toca un trazo para borrarlo" : "Escribe con el teclado o elige la pluma para escribir a mano"}</span>`}<button class="nw-undo" data-note-undo title="Deshacer trazo" aria-label="Deshacer trazo">${iconSvg("back")}</button>`;
  $("notebookPanel").dataset.mode = mode;
}
function renderNotebook(options = {}) {
  if (!currentBook) return;
  const body = $("notesBody");
  const scroll = body.scrollTop;
  flushNotebook();
  if (notebookShownPage && notebookShownPage !== currentPage) purgeEmptyFreshNotes();
  notebookShownPage = currentPage;
  const pageLabel = pdfDoc ? `Página ${currentPage}` : "Documento";
  $("notebookTitle").textContent = notebookTab === "doc" ? "Nota del documento" : notebookTab === "all" ? "Todas las notas" : pageLabel;
  document.querySelectorAll("[data-notebook-tab]").forEach((button) => button.setAttribute("aria-selected", String(button.dataset.notebookTab === notebookTab)));
  renderNotesTools();
  const all = annotations().filter((mark) => mark.type === "sticky");
  if (notebookTab === "page") {
    const marks = pageNoteMarks();
    body.innerHTML = marks.length
      ? marks.map((mark) => noteCardHtml(mark)).join("")
      : `<div class="nw-empty"><strong>Sin notas en esta página</strong><p>Escribe un apunte o pega una nota en un punto concreto de la página. Puedes escribir con el teclado o a mano.</p><div><button class="btn" data-empty-new>${iconSvg("plus")} Nuevo apunte</button><button class="btn" data-empty-pin>${iconSvg("pin")} Nota en la página</button></div></div>`;
  } else if (notebookTab === "doc") {
    body.innerHTML = noteCardHtml(null, "doc");
  } else {
    const pages = new Map();
    for (const mark of all) {
      const entry = pages.get(mark.page) || { count: 0, preview: "", ink: false };
      entry.count++;
      if (!entry.preview && mark.note?.trim()) entry.preview = mark.note.trim();
      if (mark.ink?.strokes?.length) entry.ink = true;
      pages.set(mark.page, entry);
    }
    const docText = documentNote().trim();
    const docInk = Boolean(documentNoteInk()?.strokes?.length);
    const rows = [...pages.entries()].sort((a, b) => a[0] - b[0]);
    body.innerHTML =
      (docText || docInk ? `<button class="nw-entry" data-notebook-doc><strong>Nota del documento<span>${docInk ? "✎ " : ""}${wordCount(docText)} palabras</span></strong><small>${escapeHtml(docText || "Escrita a mano")}</small></button>` : "") +
      (rows.length
        ? rows.map(([page, entry]) => `<button class="nw-entry" data-notebook-page="${page}"><strong>Página ${page}<span>${entry.ink ? "✎ " : ""}${entry.count} nota${entry.count > 1 ? "s" : ""}</span></strong><small>${escapeHtml(entry.preview || "Escrita a mano")}</small></button>`).join("")
        : docText || docInk ? "" : '<div class="nw-empty"><strong>Aún no hay notas</strong><p>Pulsa <b>N</b> para pegar una nota en la página o escribe un apunte en «Esta página».</p></div>');
  }
  body.querySelectorAll("[data-ink-host]").forEach((host) => {
    bindInkHost(host);
    const ink = inkTargetOf(host).kind === "doc" ? documentNoteInk() : annotations().find((mark) => mark.id === inkTargetOf(host).id)?.ink;
    paintInkHost(host, ink);
  });
  body.scrollTop = options.keepScroll === false ? 0 : scroll;
  const status = $("notebookStatus");
  if (!noteTextTimers.size) status.textContent = notebookTab === "all" ? `${all.length} nota${all.length === 1 ? "" : "s"}` : "Guardado automático";
  if (options.focusId) {
    const card = body.querySelector(`[data-note="${CSS.escape(options.focusId)}"]`);
    if (card) {
      body.querySelectorAll(".nw-card.is-active").forEach((item) => item.classList.remove("is-active"));
      card.classList.add("is-active");
      card.scrollIntoView({ block: "nearest" });
      if (noteTool.mode === "text") {
        const field = card.querySelector("textarea");
        field.focus();
        field.setSelectionRange(field.value.length, field.value.length);
      }
    }
  }
}
function syncNotebookPage() {
  if ($("notebookPanel").hidden || notebookShownPage === currentPage) return;
  if (notebookTab === "page") renderNotebook({ keepScroll: false });
  else notebookShownPage = currentPage;
}
function setNoteTool(patch) {
  Object.assign(noteTool, patch);
  kv.setItem("paper.note-tool", noteTool.mode);
  kv.setItem("paper.note-ink", noteTool.ink);
  kv.setItem("paper.note-highlight", noteTool.highlight);
  kv.setItem("paper.note-width", noteTool.width);
  renderNotesTools();
}
// Posición y tamaño de la ventana, como la del asistente.
function applyNotesWindowGeometry() {
  const panel = $("notebookPanel");
  if (window.innerWidth <= 700 || dock.on) {
    panel.style.cssText = "";
    return;
  }
  const saved = getJSON("paper.notes-window", null);
  const topbar = 56;
  const width = Math.min(window.innerWidth - 24, Math.max(300, saved?.width || 380));
  const height = Math.min(window.innerHeight - topbar - 24, Math.max(260, saved?.height || Math.min(660, window.innerHeight - topbar - 110)));
  const left = Number.isFinite(saved?.left) ? saved.left : window.innerWidth - width - 16;
  const top = Number.isFinite(saved?.top) ? saved.top : topbar + 12;
  panel.style.width = `${width}px`;
  panel.style.height = panel.classList.contains("is-minimized") ? "" : `${height}px`;
  panel.style.left = `${Math.max(8, Math.min(window.innerWidth - Math.min(width, 200) - 8, left))}px`;
  panel.style.top = `${Math.max(8, Math.min(window.innerHeight - 52, top))}px`;
}
function saveNotesWindowGeometry() {
  const panel = $("notebookPanel");
  if (window.innerWidth <= 700 || panel.hidden || dock.on) return;
  const box = panel.getBoundingClientRect();
  const saved = getJSON("paper.notes-window", {});
  setJSON("paper.notes-window", {
    left: Math.round(box.left),
    top: Math.round(box.top),
    width: Math.round(box.width),
    height: panel.classList.contains("is-minimized") ? saved.height : Math.round(box.height),
  });
}
function setNotesMinimized(minimized) {
  const panel = $("notebookPanel");
  panel.classList.toggle("is-minimized", minimized);
  setIcon("notesMinimize", minimized ? "chevronUp" : "minus");
  $("notesMinimize").title = minimized ? "Restaurar" : "Minimizar";
  kv.setItem("paper.notes-minimized", minimized ? "1" : "0");
  applyNotesWindowGeometry();
}
function openNotebook(tab, options = {}) {
  if (!currentBook) return toast("Abre un documento primero");
  if (typeof tab === "string") notebookTab = tab;
  const panel = $("notebookPanel");
  const wasHidden = panel.hidden;
  panel.hidden = false;
  document.body.classList.add("notebook-open");
  $("notebookBtn")?.setAttribute("aria-pressed", "true");
  if (panel.classList.contains("is-minimized") && options.focusId) setNotesMinimized(false);
  if (wasHidden) dock.tab = "notes";
  syncDock();
  if (wasHidden) applyNotesWindowGeometry();
  renderNotebook({ focusId: options.focusId, keepScroll: !wasHidden });
}
function closeNotebook() {
  hideNotebookPanel();
  syncDock();
}
function hideNotebookPanel() {
  flushNotebook();
  purgeEmptyFreshNotes();
  $("notebookPanel").hidden = true;
  document.body.classList.remove("notebook-open");
  $("notebookBtn")?.setAttribute("aria-pressed", "false");
  closeStickyEditor();
}
function toggleNotebook() {
  $("notebookPanel").hidden ? openNotebook() : closeNotebook();
}
function updateThumbNoteBadges() {
  if (!currentBook) return;
  const pages = new Set(Object.keys(pageNotesStore()).map(Number));
  annotations().forEach((mark) => {
    if (mark.type === "sticky") pages.add(mark.page);
  });
  document.querySelectorAll(".thumb[data-page]").forEach((card) => card.classList.toggle("has-notes", pages.has(Number(card.dataset.page))));
}

// ---- Estudio: tarjetas con repaso espaciado (SM-2) ----
// Las tarjetas se guardan por documento. Pueden venir de resaltados (ejercicio
// de huecos), de notas «pregunta :: respuesta» (también líneas del cuaderno),
// de una selección, de la IA local o crearse a mano.
const DAY_MS = 86_400_000;
const CLOZE_STOP_WORDS = new Set("además ahora antes aquel aquella aunque cada cierto como cómo desde después donde durante ejemplo entonces entre esta estas este esto estos hasta hacia incluso luego mientras mismo mucho muchos nada nosotros nuestra nuestro otras otros parte porque puede pueden según siempre sobre también tanto tiene tienen todas todos través usted veces vuestra where which would their there these those about because through between before after other which while".split(" "));
let studyQueue = [];
let studyIndex = 0;
let studyRevealed = false;
let studyReviewed = 0;
function studyCards() {
  return currentBook ? getJSON(key(currentBook.id, "cards"), []) : [];
}
function saveStudyCards(cards) {
  if (currentBook) setJSON(key(currentBook.id, "cards"), cards);
  updateStudyLaunch();
}
function newCard(front, back, source = {}) {
  return {
    id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`,
    front: String(front).trim().slice(0, 1200),
    back: String(back).trim().slice(0, 3000),
    page: Number(source.page) || currentPage || 1,
    sourceKey: source.sourceKey || "",
    origin: source.origin || "manual",
    ease: 2.5,
    interval: 0,
    reps: 0,
    lapses: 0,
    due: Date.now(),
    createdAt: Date.now(),
  };
}
function hashText(text) {
  let hash = 0;
  for (const char of String(text)) hash = (Math.imul(31, hash) + char.charCodeAt(0)) | 0;
  return (hash >>> 0).toString(36);
}
// Oculta las palabras más significativas de un fragmento (las más largas que
// no son palabras vacías) para practicar el recuerdo activo.
function makeCloze(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  const words = [...new Set(clean.match(/[\p{L}][\p{L}\p{N}-]{5,}/gu) || [])].filter(
    (word) => !CLOZE_STOP_WORDS.has(normalizeText(word)) && !AI_STOP_WORDS.has(normalizeText(word)),
  );
  if (!words.length) return null;
  const count = Math.max(1, Math.min(3, Math.round(clean.split(" ").length / 14)));
  const hidden = words.sort((a, b) => b.length - a.length).slice(0, count);
  let front = clean;
  for (const word of hidden) {
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u");
    front = front.replace(pattern, "⟦…⟧");
  }
  return { front, hidden };
}
function parseQuestionAnswer(text) {
  const match = String(text || "").match(/^\s*(.+?)\s*::\s*(.+?)\s*$/s);
  return match ? { question: match[1], answer: match[2] } : null;
}
// Crea las tarjetas que falten a partir de resaltados, notas y cuaderno.
function syncCardsFromNotes() {
  if (!currentBook) return 0;
  const cards = studyCards();
  const known = new Set(cards.map((card) => card.sourceKey).filter(Boolean));
  const added = [];
  const add = (card) => {
    if (card.sourceKey && known.has(card.sourceKey)) return;
    known.add(card.sourceKey);
    added.push(card);
  };
  for (const mark of annotations()) {
    if (mark.type === "sticky") {
      for (const line of String(mark.note || "").split(/\n+/)) {
        const lineQa = parseQuestionAnswer(line);
        if (lineQa) add(newCard(lineQa.question, lineQa.answer, { page: mark.page, sourceKey: `ann:${mark.id}:${hashText(line)}`, origin: "nota" }));
      }
      continue;
    }
    const qa = parseQuestionAnswer(mark.note);
    if (qa) {
      add(newCard(qa.question, qa.answer, { page: mark.page, sourceKey: `ann:${mark.id}:qa`, origin: "nota" }));
      continue;
    }
    if (!["highlight", "underline", "wavy", "note"].includes(mark.type)) continue;
    const text = String(mark.text || "").trim();
    if (text.split(/\s+/).length < 4) continue;
    const cloze = makeCloze(text);
    if (!cloze) continue;
    add(newCard(cloze.front, text + (mark.note ? `\n\nTu nota: ${mark.note}` : ""), { page: mark.page, sourceKey: `ann:${mark.id}`, origin: "resaltado" }));
  }
  for (const [page, entry] of Object.entries(pageNotesStore())) {
    for (const line of String(entry.text || "").split(/\n+/)) {
      const qa = parseQuestionAnswer(line);
      if (qa) add(newCard(qa.question, qa.answer, { page: Number(page), sourceKey: `pn:${page}:${hashText(line)}`, origin: "cuaderno" }));
    }
  }
  if (added.length) saveStudyCards([...cards, ...added]);
  return added.length;
}
function scheduleCard(card, grade) {
  const next = { ...card };
  if (grade === 0) {
    next.reps = 0;
    next.lapses = (next.lapses || 0) + 1;
    next.interval = 0;
    next.ease = Math.max(1.3, next.ease - 0.2);
    next.due = Date.now() + 10 * 60_000;
    next.reviewedAt = Date.now();
    return next;
  }
  if (next.reps === 0) next.interval = grade === 3 ? 4 : grade === 1 ? 0.5 : 1;
  else if (next.reps === 1) next.interval = grade === 3 ? 8 : grade === 1 ? 3 : 6;
  else next.interval = Math.round(next.interval * (grade === 1 ? 1.2 : grade === 3 ? next.ease * 1.3 : next.ease) * 10) / 10;
  next.ease = Math.max(1.3, Math.min(3.2, next.ease + (grade === 1 ? -0.15 : grade === 3 ? 0.15 : 0)));
  next.reps++;
  next.due = Date.now() + next.interval * DAY_MS;
  next.reviewedAt = Date.now();
  return next;
}
function formatInterval(days) {
  if (days <= 0) return "10 min";
  if (days < 1) return `${Math.round(days * 24)} h`;
  if (days < 30) return `${Math.round(days)} d`;
  if (days < 365) return `${Math.round(days / 30)} mes${Math.round(days / 30) > 1 ? "es" : ""}`;
  return `${(days / 365).toFixed(1)} años`;
}
function dueCards(cards = studyCards()) {
  const now = Date.now();
  return cards.filter((card) => card.due <= now).sort((a, b) => a.due - b.due);
}
function updateStudyLaunch() {
  const badge = $("studyLaunchDue");
  if (!badge) return;
  const cards = studyCards();
  const due = dueCards(cards).length;
  badge.hidden = !due;
  badge.textContent = String(due);
  $("studyLaunchMeta").textContent = cards.length ? `${cards.length} tarjeta${cards.length > 1 ? "s" : ""} · ${due ? `${due} para hoy` : "al día"}` : "Tarjetas con repaso espaciado";
}
function openStudy(view = "overview") {
  if (!currentBook) return toast("Abre un documento primero");
  $("studyTitle").textContent = currentBook.name;
  $("studyPanel").hidden = false;
  if (view === "overview") {
    const added = syncCardsFromNotes();
    renderStudyOverview(added);
  }
  $("studyPanel").querySelector(".study-card").focus();
}
function closeStudy() {
  $("studyPanel").hidden = true;
  updateStudyLaunch();
}
function renderStudyOverview(added = 0) {
  const cards = studyCards();
  const due = dueCards(cards);
  const learned = cards.filter((card) => card.interval >= 21).length;
  const fresh = cards.filter((card) => card.reps === 0).length;
  const next = cards.filter((card) => card.due > Date.now()).sort((a, b) => a.due - b.due)[0];
  $("studyBody").innerHTML = `<div class="study-stats"><div class="study-stat study-stat-main"><strong>${due.length}</strong><small>para repasar hoy</small></div><div class="study-stat"><strong>${fresh}</strong><small>nuevas</small></div><div class="study-stat"><strong>${learned}</strong><small>aprendidas (≥ 3 sem.)</small></div><div class="study-stat"><strong>${cards.length}</strong><small>en total</small></div></div>
  <div class="study-actions">
    <button class="btn primary-action" data-study="review" ${due.length ? "" : "disabled"}>${due.length ? `Empezar repaso · ${due.length} tarjeta${due.length > 1 ? "s" : ""}` : "Nada pendiente por hoy"}<small>${due.length ? "Espacio muestra la respuesta · 1–4 para calificar" : next ? `Próxima tarjeta ${new Date(next.due).toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "short" })}` : "Crea tarjetas para empezar"}</small></button>
    <button class="btn" data-study="ai">Generar tarjetas de la página ${currentPage} con IA<small>${aiProfile() === "subscription" ? "El texto de la página se envía a tu proveedor" : "El texto no sale de tu dispositivo"}</small></button>
    <button class="btn" data-study="new">Nueva tarjeta<small>Escribe una pregunta y su respuesta</small></button>
  </div>
  <p class="study-hint">${added ? `<b>${added} tarjeta${added > 1 ? "s nuevas" : " nueva"}</b> a partir de tus notas. ` : ""}Las tarjetas se crean solas desde tus resaltados (ejercicio de huecos) y desde las notas escritas como <code>pregunta :: respuesta</code>, también en el cuaderno.</p>
  ${cards.length ? `<div class="study-list"><h3>Tarjetas</h3>${[...cards]
    .sort((a, b) => a.page - b.page || a.createdAt - b.createdAt)
    .map((card) => `<div class="study-item"><span title="${escapeHtml(card.front)}">${escapeHtml(card.front.replace(/⟦…⟧/g, "___"))}</span><small>p. ${card.page} · ${card.reps ? formatInterval(card.interval) : "nueva"}</small><button class="btn icon" data-study-delete="${card.id}" aria-label="Eliminar tarjeta">×</button></div>`)
    .join("")}</div>` : ""}`;
}
function startStudyReview() {
  studyQueue = dueCards().map((card) => card.id);
  studyIndex = 0;
  studyReviewed = 0;
  studyRevealed = false;
  if (!studyQueue.length) return renderStudyOverview();
  renderStudyCard();
  $("studyPanel").querySelector(".study-card").focus();
}
function renderStudyCard() {
  const cards = studyCards();
  const card = cards.find((item) => item.id === studyQueue[studyIndex]);
  if (!card) {
    $("studyBody").innerHTML = `<div class="study-done"><strong>¡Repaso completado!</strong><p>${studyReviewed} tarjeta${studyReviewed === 1 ? "" : "s"} repasada${studyReviewed === 1 ? "" : "s"}. Vuelve cuando toque: el repaso espaciado hace el resto.</p><div class="study-reveal"><button class="btn" data-study="overview">Volver al resumen</button></div></div>`;
    updateStudyLaunch();
    return;
  }
  const front = escapeHtml(card.front).replace(/⟦…⟧/g, '<span class="cloze">_____</span>');
  let back = escapeHtml(card.back);
  if (card.front.includes("⟦…⟧") && studyRevealed) {
    // Resalta en la respuesta las palabras que estaban ocultas.
    const hidden = makeCloze(card.back.split("\n\nTu nota:")[0])?.hidden || [];
    for (const word of hidden) back = back.replace(new RegExp(`(?<![\\p{L}\\p{N}])(${escapeHtml(word).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?![\\p{L}\\p{N}])`, "u"), "<mark>$1</mark>");
  }
  const previews = [0, 1, 2, 3].map((grade) => formatInterval(scheduleCard(card, grade).interval));
  const labels = ["Otra vez", "Difícil", "Bien", "Fácil"];
  $("studyBody").innerHTML = `<div class="study-progress"><b style="width:${(studyIndex / studyQueue.length) * 100}%"></b></div>
  <div class="flashcard"><div class="flashcard-front">${front}</div>${studyRevealed ? `<div class="flashcard-back">${back}</div>` : ""}<div class="flashcard-source">Tarjeta ${studyIndex + 1} de ${studyQueue.length} · ${escapeHtml(card.origin || "manual")} · <button data-study-page="${card.page}">página ${card.page}</button></div></div>
  ${studyRevealed
    ? `<div class="study-grades">${labels.map((label, grade) => `<button data-grade="${grade}"><span>${grade + 1} · ${label}</span><small>${previews[grade]}</small></button>`).join("")}</div>`
    : `<div class="study-reveal"><button class="btn" data-study="reveal">Mostrar respuesta</button></div>`}`;
}
function gradeStudyCard(grade) {
  if (!studyRevealed) return;
  const cards = studyCards();
  const index = cards.findIndex((item) => item.id === studyQueue[studyIndex]);
  if (index < 0) return;
  cards[index] = scheduleCard(cards[index], grade);
  saveStudyCards(cards);
  // «Otra vez» vuelve a aparecer al final de esta misma sesión.
  if (grade === 0) studyQueue.push(cards[index].id);
  studyReviewed++;
  studyIndex++;
  studyRevealed = false;
  renderStudyCard();
}
function renderStudyEditor(front = "", back = "", page = currentPage) {
  $("studyPanel").hidden = false;
  $("studyTitle").textContent = currentBook?.name || "Tarjetas";
  $("studyBody").innerHTML = `<div class="study-editor"><label>Pregunta o texto con huecos (escribe ⟦…⟧ para un hueco)<textarea id="studyFront">${escapeHtml(front)}</textarea></label><label>Respuesta<textarea id="studyBack">${escapeHtml(back)}</textarea></label><footer><button class="btn" data-study="overview">Cancelar</button><button class="btn primary-action" data-study="save" data-page="${page}">Guardar tarjeta</button></footer></div>`;
  $("studyFront").focus();
}
function createCardFromSelection() {
  const text = captureReaderSelection()?.text;
  if (!text) return toast("Selecciona un fragmento primero");
  hideAnnotationActions();
  const cloze = makeCloze(text);
  renderStudyEditor(cloze?.front || "", text, currentPage);
}
// Completa un prompt con la IA local sin pasar por el panel del asistente.
async function completeLocalAi(prompt) {
  const capability = await inspectAiCapability();
  if (capability.kind === "none") throw new Error(capability.reason);
  if (capability.kind === "builtin") {
    const base = await getBuiltInAi();
    if (!base) throw new Error("La IA integrada no está disponible.");
    const session = base.clone ? await base.clone() : base;
    try {
      return String(await session.prompt(prompt));
    } finally {
      if (session !== base) session.destroy?.();
    }
  }
  if (capability.kind === "server") {
    let answer = "";
    await streamServerChat({ model: aiServerConfig().model, messages: [{ role: "user", content: prompt }], maxTokens: 700, onToken: withoutThinking((delta) => (answer += delta)) });
    return answer;
  }
  if (!localAiEngine && !webllmConsented()) throw new Error("Abre el asistente (I) y autoriza la descarga del modelo local para usar la IA.");
  const engine = await getWebLlmAi();
  const reply = await engine.chat.completions.create({
    messages: [{ role: "user", content: prompt }],
    temperature: 0.2,
    max_tokens: 700,
  });
  return reply.choices?.[0]?.message?.content || "";
}
async function generateCardsWithAi() {
  if (!pdfDoc || !currentBook) return toast("Abre un PDF primero");
  const text = (await getPagePlainText(currentPage)).slice(0, 6000);
  if (text.trim().length < 80) return toast("Esta página tiene poco texto para generar tarjetas");
  $("studyPanel").hidden = false;
  $("studyBody").innerHTML = '<div class="study-done"><strong>Generando tarjetas…</strong><p>La IA está leyendo la página. La primera vez puede tardar mientras se prepara el modelo.</p></div>';
  try {
    const answer = await completeLocalAi(`Eres un profesor. A partir del TEXTO, crea entre 3 y 6 tarjetas de estudio en español sobre las ideas más importantes. Responde SOLO con líneas con este formato exacto, una tarjeta por línea:\nP: <pregunta concreta> || R: <respuesta breve y correcta>\n\nTEXTO (página ${currentPage}):\n"""${text}"""`);
    const cards = String(answer)
      .split(/\n+/)
      .map((line) => line.match(/P\s*:\s*(.+?)\s*\|\|\s*R\s*:\s*(.+)/i))
      .filter(Boolean)
      .map((match) => newCard(match[1], match[2], { page: currentPage, sourceKey: `ai:${currentPage}:${hashText(match[1])}`, origin: "IA" }));
    const known = new Set(studyCards().map((card) => card.sourceKey));
    const fresh = cards.filter((card) => !known.has(card.sourceKey));
    if (!fresh.length) throw new Error("La IA no devolvió tarjetas con el formato esperado.");
    saveStudyCards([...studyCards(), ...fresh]);
    renderStudyOverview();
    toast(`${fresh.length} tarjeta${fresh.length > 1 ? "s" : ""} creada${fresh.length > 1 ? "s" : ""} con IA`);
  } catch (error) {
    console.error(error);
    renderStudyOverview();
    toast(friendlyAiError(error));
  }
}
function bindStudy() {
  $("studyLaunchBtn").onclick = () => openStudy();
  $("closeStudy").onclick = closeStudy;
  $("cardFromSelectionBtn").onclick = createCardFromSelection;
  $("studyPanel").addEventListener("pointerdown", (event) => {
    if (event.target === $("studyPanel")) closeStudy();
  });
  $("studyBody").addEventListener("click", (event) => {
    const action = event.target.closest("[data-study]")?.dataset.study;
    const grade = event.target.closest("[data-grade]")?.dataset.grade;
    const remove = event.target.closest("[data-study-delete]")?.dataset.studyDelete;
    const page = event.target.closest("[data-study-page]")?.dataset.studyPage;
    if (grade !== undefined) return gradeStudyCard(Number(grade));
    if (remove) {
      saveStudyCards(studyCards().filter((card) => card.id !== remove));
      return renderStudyOverview();
    }
    if (page) {
      closeStudy();
      return jumpToPage(Number(page));
    }
    if (action === "review") startStudyReview();
    else if (action === "reveal") {
      studyRevealed = true;
      renderStudyCard();
    } else if (action === "overview") renderStudyOverview();
    else if (action === "new") renderStudyEditor();
    else if (action === "ai") generateCardsWithAi();
    else if (action === "save") {
      const front = $("studyFront").value.trim();
      const back = $("studyBack").value.trim();
      if (!front || !back) return toast("Escribe la pregunta y la respuesta");
      saveStudyCards([...studyCards(), newCard(front, back, { page: Number(event.target.closest("[data-page]")?.dataset.page) || currentPage, origin: "manual" })]);
      renderStudyOverview();
      toast("Tarjeta guardada");
    }
  });
  $("studyPanel").addEventListener("keydown", (event) => {
    if (event.target.matches("textarea, input")) {
      if (event.key === "Escape") {
        event.stopPropagation();
        renderStudyOverview();
      }
      return;
    }
    if (event.key === "Escape") {
      event.stopPropagation();
      closeStudy();
    } else if (event.key === " " && !studyRevealed && $("studyBody").querySelector('[data-study="reveal"]')) {
      event.preventDefault();
      studyRevealed = true;
      renderStudyCard();
    } else if (/^[1-4]$/.test(event.key) && studyRevealed) {
      event.preventDefault();
      gradeStudyCard(Number(event.key) - 1);
    }
  });
}
function bindNotebook() {
  const panel = $("notebookPanel");
  setIcon("closeNotebook", "close");
  setIcon("notesNewBtn", "plus", "Apunte");
  setIcon("notesPinBtn", "pin", "Fijar nota");
  $("notesNewBtn").title = "Nuevo apunte para esta página";
  $("notesPinBtn").title = "Pegar una nota en un punto de la página (N)";
  setNotesMinimized(kv.getItem("paper.notes-minimized") === "1");
  $("notebookBtn").onclick = toggleNotebook;
  $("closeNotebook").onclick = closeNotebook;
  $("notesMinimize").onclick = () => setNotesMinimized(!panel.classList.contains("is-minimized"));
  $("stickyNoteBtn").onclick = () => setStickyPlacement(!stickyPlacement);
  $("notesNewBtn").onclick = () => {
    notebookTab = "page";
    createPageNote();
  };
  $("notesPinBtn").onclick = () => setStickyPlacement(true);
  document.querySelectorAll("[data-notebook-tab]").forEach((button) => {
    button.onclick = () => {
      notebookTab = button.dataset.notebookTab;
      renderNotebook({ keepScroll: false });
    };
  });
  panel.addEventListener("input", (event) => {
    const field = event.target.closest("[data-note-text]");
    if (!field) return;
    field.rows = Math.min(14, Math.max(2, field.value.split("\n").length + 1));
    scheduleNoteText(field.dataset.noteText);
  });
  panel.addEventListener("focusout", (event) => {
    const field = event.target.closest?.("[data-note-text]");
    if (field && noteTextTimers.has(field.dataset.noteText)) {
      clearTimeout(noteTextTimers.get(field.dataset.noteText));
      saveNoteText(field.dataset.noteText);
    }
  });
  panel.addEventListener("focusin", (event) => {
    const card = event.target.closest?.(".nw-card");
    if (!card) return;
    panel.querySelectorAll(".nw-card.is-active").forEach((item) => item !== card && item.classList.remove("is-active"));
    card.classList.add("is-active");
    const id = card.dataset.note;
    if (id !== "doc" && activeStickyId !== id) {
      activeStickyId = id;
      renderStickyNotes();
    }
  });
  panel.addEventListener("click", (event) => {
    const target = event.target;
    const mode = target.closest("[data-note-mode]")?.dataset.noteMode;
    if (mode) return setNoteTool({ mode });
    const inkColor = target.closest("[data-note-ink]")?.dataset.noteInk;
    if (inkColor) return setNoteTool(noteTool.mode === "highlight" ? { highlight: inkColor } : { ink: inkColor });
    const width = target.closest("[data-note-width]")?.dataset.noteWidth;
    if (width) return setNoteTool({ width });
    if (target.closest("[data-note-undo]")) return undoNoteInk();
    if (target.closest("[data-empty-new]")) return createPageNote();
    if (target.closest("[data-empty-pin]")) return setStickyPlacement(true);
    const colorId = target.closest("[data-note-color]")?.dataset.noteColor;
    if (colorId) {
      const mark = annotations().find((item) => item.id === colorId);
      const next = STICKY_COLORS[(STICKY_COLORS.indexOf(mark?.color || "yellow") + 1) % STICKY_COLORS.length];
      kv.setItem("paper.sticky-color", next);
      suppressNotebookRender = true;
      try {
        updateAnnotation(colorId, { color: next });
      } finally {
        suppressNotebookRender = false;
      }
      renderNotebook({ focusId: colorId });
      return;
    }
    const pinId = target.closest("[data-note-pin]")?.dataset.notePin;
    if (pinId) {
      const mark = annotations().find((item) => item.id === pinId);
      if (isPinned(mark)) {
        suppressNotebookRender = true;
        try {
          updateAnnotation(pinId, { x: null, y: null });
        } finally {
          suppressNotebookRender = false;
        }
        renderNotebook({ focusId: pinId });
        toast("La nota ya no está anclada a la página");
      } else setStickyPlacement(true, pinId);
      return;
    }
    const deleteId = target.closest("[data-note-delete]")?.dataset.noteDelete;
    if (deleteId) {
      noteTextTimers.delete(deleteId);
      suppressNotebookRender = true;
      try {
        deleteAnnotation(deleteId);
      } finally {
        suppressNotebookRender = false;
      }
      if (activeStickyId === deleteId) activeStickyId = null;
      renderStickyNotes();
      renderNotebook();
      return;
    }
    const page = target.closest("[data-notebook-page]");
    if (page) {
      notebookTab = "page";
      jumpToPage(Number(page.dataset.notebookPage)).then(() => renderNotebook({ keepScroll: false }));
      return;
    }
    if (target.closest("[data-notebook-doc]")) {
      notebookTab = "doc";
      renderNotebook({ keepScroll: false });
    }
  });
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      // Acoplado es parte de la ventana: Esc devuelve el teclado a la lectura.
      if (dock.on) document.activeElement?.blur();
      else closeNotebook();
    }
  });
  bindSheetDrag(panel, $("notesDragHandle"), closeNotebook);
  // Arrastrar desde la cabecera; el tamaño se ajusta desde la esquina.
  let drag = null;
  $("notesDragHandle").addEventListener("pointerdown", (event) => {
    if (event.target.closest("button") || window.innerWidth <= 700 || dock.on) return;
    const box = panel.getBoundingClientRect();
    drag = { id: event.pointerId, dx: event.clientX - box.left, dy: event.clientY - box.top };
    $("notesDragHandle").setPointerCapture(event.pointerId);
    panel.classList.add("is-dragging");
  });
  $("notesDragHandle").addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    panel.style.left = `${Math.max(8, Math.min(window.innerWidth - 120, event.clientX - drag.dx))}px`;
    panel.style.top = `${Math.max(8, Math.min(window.innerHeight - 52, event.clientY - drag.dy))}px`;
  });
  const endDrag = (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    drag = null;
    panel.classList.remove("is-dragging");
    saveNotesWindowGeometry();
  };
  $("notesDragHandle").addEventListener("pointerup", endDrag);
  $("notesDragHandle").addEventListener("pointercancel", endDrag);
  $("notesDragHandle").addEventListener("dblclick", (event) => {
    if (!event.target.closest("button") && !dock.on) setNotesMinimized(!panel.classList.contains("is-minimized"));
  });
  let resizeFrame = 0;
  new ResizeObserver(() => {
    if (panel.hidden || panel.classList.contains("is-minimized")) return;
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      panel.querySelectorAll("[data-ink-host]").forEach((host) => {
        const target = inkTargetOf(host);
        paintInkHost(host, target.kind === "doc" ? documentNoteInk() : annotations().find((mark) => mark.id === target.id)?.ink);
      });
      saveNotesWindowGeometry();
    });
  }).observe(panel);
  window.addEventListener("resize", () => {
    if (!panel.hidden) applyNotesWindowGeometry();
  }, { passive: true });
  window.addEventListener("pagehide", flushNotebook);
}

async function drainPageRenderQueue() {
  if (pageRenderActive) return;
  pageRenderActive = true;
  while (pageRenderPending) {
    const request = pageRenderPending;
    pageRenderPending = null;
    let completed = false;
    try {
      completed = await performPageRender(request.pageNumber, request.options, request.requestId);
    } catch (error) {
      if (error?.name !== "RenderingCancelledException") console.error("No se pudo renderizar la página", error);
    }
    request.resolve(completed);
  }
  pageRenderActive = false;
}
async function performPageRender(num, options = {}, requestId = pageRenderRequestId) {
  if (!pdfDoc) return;
  const previousPage = currentPage;
  if (num !== previousPage) flushReadingSession(false);
  const { anchor = null, resetScroll = num !== previousPage } = options;
  const token = ++renderToken;
  if (renderTask) {
    try {
      renderTask.cancel();
    } catch {}
  }
  hideAnnotationActions();
  if (num !== previousPage && selectedAnnotationId) {
    selectedAnnotationId = null;
    $("annotationEditor").hidden = true;
  }
  currentPage = Math.max(1, Math.min(pdfDoc.numPages, num));
  readingSession.page = currentPage;
  if (currentPage !== previousPage) navigationDirection = currentPage > previousPage ? 1 : -1;
  updatePageColor();
  const page = await getCachedPage(currentPage);
  if (token !== renderToken || requestId !== pageRenderRequestId) return false;
  const viewport = page.getViewport({ scale, rotation });
  // PDF.js vuelve a dibujar el vector en cada nivel de zoom. El lienzo se
  // prepara a densidad de pantalla (hasta 3x), así que no ampliamos un bitmap
  // ya renderizado mediante CSS.
  const dpr = pageRenderDpr(viewport);
  const canvas = $("pdfCanvas");
  // Se dibuja aparte (o se aprovecha la página ya preparada) y el lienzo
  // visible conserva lo que mostraba hasta que la nueva imagen está lista.
  const raster = takePageRaster(page, viewport, dpr);
  renderTask = raster.task;
  markRenderBusy();
  // Solo al cambiar de página: en un zoom se conserva la imagen estirada.
  const pageKey = `${currentBook.id}:${currentPage}`;
  const stopMirror = canvas.dataset.page === pageKey ? () => {} : mirrorSlowRaster(raster, canvas, viewport, () => {
    $("canvasWrap").style.width = `${viewport.width}px`;
    $("canvasWrap").style.height = `${viewport.height}px`;
    for (const layer of ["textLayer", "linkLayer", "annotationLayer"]) $(layer)?.replaceChildren();
    clearPageDetail($("canvasWrap"));
    $("canvasWrap").querySelector(":scope > .img-patches")?.remove();
    showLoader(false);
  });
  try {
    await raster.promise;
  } catch (error) {
    stopMirror();
    if (renderTask === raster.task) renderTask = null;
    releaseRaster(raster);
    if (error?.name !== "RenderingCancelledException") throw error;
    return false;
  }
  stopMirror();
  lastRenderMs = raster.dibujo.ms;
  if (renderTask === raster.task) renderTask = null;
  if (token !== renderToken || requestId !== pageRenderRequestId) {
    releaseRaster(raster);
    return false;
  }
  commitRaster(canvas, raster, viewport);
  canvas.dataset.page = pageKey;
  $("canvasWrap").classList.remove("is-snapshot");
  scheduleSnapshot();
  clearPageDetail($("canvasWrap"));
  scheduleDetail();
  $("canvasWrap").style.width = `${viewport.width}px`;
  $("canvasWrap").style.height = `${viewport.height}px`;
  resetPinchPreview();
  kv.setItem(key(currentBook.id, "page"), String(currentPage));
  kv.setItem(key(currentBook.id, "scale"), String(scale));
  kv.setItem(key(currentBook.id, "rotation"), String(rotation));
  updateZoomLabel();
  updatePageChrome();
  if (anchor) restoreZoomAnchor(anchor);
  else if (resetScroll) $("viewer").scrollTo({ top: 0, left: 0 });
  if (!anchor) alignCropScroll(resetScroll);
  applyImagePatches($("canvasWrap"), currentPage);
  await renderXfaLayer($("canvasWrap"), page, viewport);
  await renderFormLayer($("canvasWrap"), page, viewport);
  await renderTextLayer(page, viewport);
  if (token !== renderToken || requestId !== pageRenderRequestId) return false;
  renderLinkLayer(page, viewport, token);
  if (reflowMode) {
    $("canvasWrap").hidden = true;
    $("reflowReader").hidden = false;
    await scrollToReflowPage(currentPage);
  }
  $("canvasWrap").hidden = reflowMode;
  $("reflowReader").hidden = !reflowMode;
  renderAnnotations();
  updateThumbSelection();
  updateOutlineSelection();
  if (viewMode === "double") renderFacingPage(token);
  else $("facingWrap").hidden = true;
  if (presentationMode) updatePresentationCount();
  prefetchAdjacentPages(currentPage);
  return true;
}
function reflowLines(items) {
  const lines = [];
  let current = null;
  for (const item of items.filter((entry) => entry.str?.trim())) {
    const x = Number(item.transform?.[4] || 0);
    const y = Number(item.transform?.[5] || 0);
    const size = Math.max(6, Math.abs(Number(item.transform?.[0] || item.height || 12)));
    const changedLine = !current || Math.abs(current.y - y) > Math.max(2.5, size * 0.28);
    if (changedLine) {
      current = { y, x, size, chunks: [], hasEol: false };
      lines.push(current);
    }
    current.chunks.push({ x, text: item.str });
    current.size = Math.max(current.size, size);
    current.hasEol ||= Boolean(item.hasEOL);
    if (item.hasEOL) current = null;
  }
  return lines.map((line) => ({
    ...line,
    text: line.chunks
      .sort((a, b) => a.x - b.x)
      .map((chunk) => chunk.text.trim())
      .filter(Boolean)
      .join(" ")
      .replace(/\s+([,.;:!?])/g, "$1"),
  })).filter((line) => line.text);
}

function reflowBlocks(items) {
  const lines = reflowLines(items);
  if (!lines.length) return [];
  const sizes = lines.map((line) => line.size).sort((a, b) => a - b);
  const bodySize = sizes[Math.floor(sizes.length / 2)] || 12;
  const blocks = [];
  let paragraph = null;
  const flush = () => {
    if (paragraph?.text) blocks.push(paragraph);
    paragraph = null;
  };
  lines.forEach((line, index) => {
    const previous = lines[index - 1];
    const next = lines[index + 1];
    const short = line.text.length < 110;
    const heading = line.size >= bodySize * 1.22 && short;
    const list = line.text.match(/^([•●▪◦‣·]|[-–—]|\d+[.)]|[a-zA-Z][.)])\s+(.+)/);
    const gap = previous ? Math.abs(previous.y - line.y) : 0;
    const paragraphBreak = previous && (gap > Math.max(previous.size, line.size) * 1.75 || Math.abs(line.x - previous.x) > bodySize * 2.4);
    if (heading) {
      flush();
      blocks.push({ type: line.size >= bodySize * 1.65 ? "h2" : "h3", text: line.text });
      return;
    }
    if (list) {
      flush();
      const last = blocks.at(-1);
      if (last?.type === "list") last.items.push(list[2]);
      else blocks.push({ type: "list", items: [list[2]] });
      return;
    }
    if (!paragraph || paragraphBreak) {
      flush();
      paragraph = { type: "p", text: line.text };
      return;
    }
    const joinsWord = paragraph.text.endsWith("-") && /^[a-záéíóúüñ]/i.test(line.text);
    paragraph.text = joinsWord
      ? `${paragraph.text.slice(0, -1)}${line.text}`
      : `${paragraph.text} ${line.text}`;
    if (!next) flush();
  });
  flush();
  return blocks;
}
// ---- Modo lectura continuo ----
// El modo lectura presenta todo el PDF como un único texto adaptable: una
// sección por página que se rellena al acercarse (y se queda rellena), con la
// misma tipografía, tamaño y ancho en todo el documento.
let reflowObserver = null;
let reflowBuiltFor = "";
let reflowScrollFrame = 0;
const reflowFilled = new Set();
function reflowTextHtml(text) {
  if (!searchRegex) return escapeHtml(text);
  const matcher = new RegExp(searchRegex.source, searchRegex.flags.includes("g") ? searchRegex.flags : `${searchRegex.flags}g`);
  let html = "",
    last = 0,
    match;
  while ((match = matcher.exec(text))) {
    if (!match[0]) {
      matcher.lastIndex++;
      continue;
    }
    html += `${escapeHtml(text.slice(last, match.index))}<mark class="search-hit">${escapeHtml(match[0])}</mark>`;
    last = match.index + match[0].length;
  }
  return html + escapeHtml(text.slice(last));
}
function reflowBlocksHtml(blocks) {
  return blocks
    .map((block) =>
      block.type === "list"
        ? `<ul>${block.items.map((text) => `<li>${reflowTextHtml(text)}</li>`).join("")}</ul>`
        : `<${block.type}>${reflowTextHtml(block.text)}</${block.type}>`,
    )
    .join("");
}
// Vuelve a pintar las páginas ya preparadas (p. ej. tras una búsqueda).
function refreshReflowSections() {
  if (!reflowMode || reflowBuiltFor !== currentBook?.id) return;
  const filled = [...reflowFilled];
  reflowFilled.clear();
  filled.forEach((page) => {
    const section = $("reflowReader").querySelector(`.reflow-page[data-page="${page}"]`);
    if (section) fillReflowSection(section);
  });
}
async function fillReflowSection(section) {
  const pageNumber = Number(section.dataset.page);
  if (reflowFilled.has(pageNumber) || !pdfDoc) return;
  reflowFilled.add(pageNumber);
  try {
    const page = await getCachedPage(pageNumber);
    const content = await getCachedTextContent(page);
    if (!reflowMode || !section.isConnected) return;
    const blocks = reflowBlocks(content.items);
    const viewer = $("viewer");
    const before = section.offsetHeight;
    const above = section.offsetTop + before <= viewer.scrollTop + 4;
    section.classList.remove("is-pending");
    section.querySelector(".reflow-page-body").innerHTML = blocks.length
      ? reflowBlocksHtml(blocks)
      : '<p class="reflow-empty-page">Esta página no contiene texto extraíble (puede ser una imagen o un escaneo).</p>';
    // Si la sección estaba por encima de lo visible, se compensa su cambio de
    // altura para que el texto que estás leyendo no salte.
    if (above) viewer.scrollTop += section.offsetHeight - before;
  } catch (error) {
    reflowFilled.delete(pageNumber);
    console.error("No se pudo preparar la página en modo lectura", error);
  }
}
async function ensureReflowDocument() {
  if (!pdfDoc || !currentBook) return;
  const reader = $("reflowReader");
  if (reflowBuiltFor === currentBook.id && reader.querySelector(".reflow-page")) return;
  reflowObserver?.disconnect();
  reflowFilled.clear();
  reflowBuiltFor = currentBook.id;
  const fragment = document.createDocumentFragment();
  for (let i = 1; i <= pdfDoc.numPages; i++) {
    const section = document.createElement("section");
    section.className = "reflow-page is-pending";
    section.dataset.page = String(i);
    section.innerHTML = `<div class="reflow-page-marker"><span>Página</span><strong>${i}</strong><small>de ${pdfDoc.numPages}</small></div><div class="reflow-page-body"><p class="reflow-skeleton"></p><p class="reflow-skeleton"></p><p class="reflow-skeleton short"></p></div>`;
    fragment.append(section);
  }
  reader.replaceChildren(fragment);
  reflowObserver = new IntersectionObserver(
    (entries) => entries.forEach((entry) => entry.isIntersecting && fillReflowSection(entry.target)),
    { root: $("viewer"), rootMargin: "1400px 0px" },
  );
  reader.querySelectorAll(".reflow-page").forEach((section) => reflowObserver.observe(section));
}
function teardownReflowDocument() {
  reflowObserver?.disconnect();
  reflowObserver = null;
  reflowFilled.clear();
  reflowBuiltFor = "";
  if (!markdownContent) $("reflowReader").replaceChildren();
}
async function scrollToReflowPage(pageNumber, options = {}) {
  await ensureReflowDocument();
  const section = $("reflowReader").querySelector(`.reflow-page[data-page="${pageNumber}"]`);
  if (!section) return;
  // Rellenar antes de desplazarse evita aterrizar en un hueco que luego crece.
  await fillReflowSection(section);
  syncCurrentFromScroll(pageNumber);
  $("viewer").scrollTo({ top: section.offsetTop - 8, behavior: options.smooth ? "smooth" : "auto" });
}
function onReflowScroll() {
  if (!reflowMode || !pdfDoc || reflowScrollFrame || reflowBuiltFor !== currentBook?.id) return;
  reflowScrollFrame = requestAnimationFrame(() => {
    reflowScrollFrame = 0;
    const viewer = $("viewer");
    const sections = $("reflowReader").children;
    if (!sections.length) return;
    const probe = viewer.scrollTop + Math.min(120, viewer.clientHeight * 0.2);
    let lo = 0,
      hi = sections.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (sections[mid].offsetTop <= probe) lo = mid;
      else hi = mid - 1;
    }
    const page = sections[lo].offsetTop <= probe ? Number(sections[lo].dataset.page) : currentPage;
    if (page !== currentPage) syncCurrentFromScroll(page);
  });
}
function prefetchAdjacentPages(pageNumber) {
  if (!pdfDoc) return;
  cancelScheduledPrefetch();
  const solicitud = pageRenderRequestId;
  const direction = navigationDirection || 1;
  const candidates = [pageNumber + direction, pageNumber + direction * 2, pageNumber - direction]
    .filter((page, index, pages) => page >= 1 && page <= pdfDoc.numPages && pages.indexOf(page) === index);
  const run = async (deadline) => {
    prefetchHandle = 0;
    for (const candidate of candidates) {
      if (solicitud !== pageRenderRequestId || pageRenderPending || (deadline?.timeRemaining && deadline.timeRemaining() < 4)) break;
      try {
        const page = await getCachedPage(candidate);
        if (!pageRenderPending && Math.abs(candidate - currentPage) === 1)
          getCachedTextContent(page).catch(() => {});
      } catch {}
    }
    // La página hacia la que se avanza queda dibujada de antemano.
    if (candidates[0] && !pageRenderPending && solicitud === pageRenderRequestId) prerenderPage(candidates[0], solicitud).catch(() => {});
  };
  prefetchHandle = "requestIdleCallback" in window
    ? window.requestIdleCallback(run, { timeout: 500 })
    : setTimeout(() => run(), 80);
}
function scheduleScrubPage(pageNumber) {
  scrubTarget = pageNumber;
  if (scrubFrame) return;
  scrubFrame = requestAnimationFrame(() => {
    scrubFrame = 0;
    if (scrubTarget === currentPage) return;
    if (viewMode === "continuous") scrollToContinuousPage(scrubTarget, { smooth: false });
    else renderPage(scrubTarget);
  });
}
async function renderTextLayer(page, viewport) {
  const layer = $("textLayer");
  layer.replaceChildren();
  // En un formulario XFA el texto ya está en su capa HTML (seleccionable).
  if (isXfaDocument()) return;
  layer.style.width = `${viewport.width}px`;
  layer.style.height = `${viewport.height}px`;
  layer.style.setProperty("--scale-factor", String(viewport.scale));
  try {
    const content = await getCachedTextContent(page);
    recordPageDensity(page.pageNumber, content);
    if (docText.id === currentBook?.id && !docText.complete && docText.pages[page.pageNumber - 1] === null) {
      const native = content.items.map((item) => item.str).join(" ");
      if (native.trim()) docText.pages[page.pageNumber - 1] = native;
    }
    const textLayer = new pdfjsLib.TextLayer({
      textContentSource: content,
      container: layer,
      viewport,
    });
    await textLayer.render();
    layer.classList.remove("ocr-layer");
    if (!layer.textContent.trim()) renderOcrLayer(layer, page.pageNumber, viewport);
    if (searchRegex) paintSearchHitsInLayer(layer, page.pageNumber);
  } catch (e) {
    console.error("No se pudo crear la capa de texto", e);
  }
}
// ---- Capa de enlaces clicables ----
// Los enlaces internos saltan a su página (registrando historial); las URLs
// externas se abren en una pestaña nueva. La capa se reconstruye por página.
async function renderLinkLayer(page, viewport, token) {
  return renderLinkLayerInto($("linkLayer"), page, viewport, token);
}
async function renderLinkLayerInto(layer, page, viewport, token) {
  if (!layer) return;
  layer.replaceChildren();
  layer.style.width = `${viewport.width}px`;
  layer.style.height = `${viewport.height}px`;
  if (reflowMode) return;
  let annots;
  try {
    annots = await getCachedAnnotations(page);
  } catch {
    return;
  }
  if (token !== renderToken) return;
  const links = annots.filter(
    (annotation) => annotation.subtype === "Link" && (annotation.url || annotation.dest),
  );
  const fragment = document.createDocumentFragment();
  for (const link of links) {
    const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(link.rect);
    const left = Math.min(x1, x2),
      top = Math.min(y1, y2),
      width = Math.abs(x2 - x1),
      height = Math.abs(y2 - y1);
    if (width < 1 || height < 1) continue;
    const anchor = document.createElement("a");
    anchor.style.left = `${left}px`;
    anchor.style.top = `${top}px`;
    anchor.style.width = `${width}px`;
    anchor.style.height = `${height}px`;
    if (link.url) {
      anchor.href = link.url;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.className = "external";
      anchor.title = link.url;
    } else {
      anchor.href = "#";
      anchor.setAttribute("aria-label", "Ir al destino del enlace");
      const previewKey = `dest:${JSON.stringify(link.dest)}`;
      const showDestPreview = (delay) => requestPreview(anchor.getBoundingClientRect(), previewKey, () => destPreview(link.dest, { page: page.pageNumber, rect: link.rect }), delay);
      // Vista previa del destino (teorema, ecuación, sección, cita) sin salir
      // de la página: al pasar el ratón o el lápiz; con el dedo, el primer
      // toque la abre y el segundo (o «Ir») salta.
      let tapKind = "mouse",
        previewWasOpen = false;
      anchor.addEventListener("pointerenter", (event) => {
        if (event.pointerType === "touch") return;
        showDestPreview();
      });
      anchor.addEventListener("pointerleave", (event) => {
        if (event.pointerType !== "touch") scheduleHidePreview();
      });
      anchor.addEventListener("pointerdown", (event) => {
        tapKind = event.pointerType || "mouse";
        previewWasOpen = hoverPreview.key === previewKey && hoverPreview.el && !hoverPreview.el.hidden;
      });
      anchor.addEventListener("click", async (event) => {
        event.preventDefault();
        if (tapKind === "touch" && !previewWasOpen) {
          showDestPreview(0);
          return;
        }
        hidePreview();
        try {
          const target = await resolveLinkTarget(link.dest);
          if (!target) throw new Error("Destino no válido");
          await goToDestination(target);
        } catch {
          toast("No se pudo abrir el enlace");
        }
      });
    }
    fragment.append(anchor);
  }
  layer.append(fragment);
}
let pendingSearchScroll = null;
function clearTextLayerSearchMarks(root) {
  if (!root) return;
  root.querySelectorAll("mark.search-hit").forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parent.normalize();
  });
  root.querySelectorAll("span.search-hit").forEach((span) => span.classList.remove("search-hit"));
}
function collectTextLayerMatches(layer, regex, { forceSpaces = false } = {}) {
  const spans = [...layer.querySelectorAll("span")];
  const entries = [];
  for (const span of spans) {
    const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeValue) entries.push({ node, span, text: node.nodeValue });
    }
  }
  if (!entries.length) return { segments: [], hits: [] };
  const rects = new Map();
  if (!forceSpaces) {
    for (const span of spans) rects.set(span, span.getBoundingClientRect());
  }
  let joined = "";
  const segments = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (i > 0) {
      const prev = entries[i - 1];
      let needSpace = false;
      if (prev.span !== entry.span && !/\s$/.test(prev.text) && !/^\s/.test(entry.text)) {
        if (forceSpaces) {
          needSpace = true;
        } else {
          const prevRect = rects.get(prev.span);
          const currRect = rects.get(entry.span);
          if (!prevRect || !currRect || (!prevRect.width && !currRect.width)) {
            needSpace = true;
          } else {
            const lineHeight = Math.max(4, prevRect.height || currRect.height || 12);
            const differentLine = Math.abs(currRect.top - prevRect.top) > lineHeight * 0.45;
            const wordGap = currRect.left - prevRect.right > Math.max(1.5, lineHeight * 0.14);
            needSpace = differentLine || wordGap;
          }
        }
      }
      if (needSpace) joined += " ";
    }
    const start = joined.length;
    joined += entry.text;
    segments.push({ node: entry.node, start, end: joined.length });
  }
  const flags = regex.flags.includes("g") ? regex.flags : `${regex.flags}g`;
  const matcher = new RegExp(regex.source, flags);
  const hits = [];
  let match,
    guard = 0;
  while ((match = matcher.exec(joined)) && guard++ < 5000) {
    if (match.index === matcher.lastIndex) matcher.lastIndex++;
    if (!match[0]) continue;
    hits.push([match.index, match.index + match[0].length]);
  }
  return { segments, hits };
}
function paintSearchHitsInLayer(layer, pageNumber) {
  if (!layer) return 0;
  clearTextLayerSearchMarks(layer);
  if (!searchRegex || !layer.childElementCount) return 0;
  let { segments, hits } = collectTextLayerMatches(layer, searchRegex, { forceSpaces: false });
  if (!hits.length && searchMatches.some((match) => match.page === pageNumber)) {
    ({ segments, hits } = collectTextLayerMatches(layer, searchRegex, { forceSpaces: true }));
  }
  if (!hits.length) return 0;
  const activeMatch = searchIndex >= 0 ? searchMatches[searchIndex] : null;
  const activeOcc = activeMatch && activeMatch.page === pageNumber
    ? Math.min(hits.length - 1, Math.max(0, activeMatch.occurrence ?? 0))
    : -1;
  const byNode = new Map();
  let segStartIdx = 0;
  for (let occ = 0; occ < hits.length; occ++) {
    const [hitStart, hitEnd] = hits[occ];
    while (segStartIdx < segments.length && segments[segStartIdx].end <= hitStart) segStartIdx++;
    for (let s = segStartIdx; s < segments.length && segments[s].start < hitEnd; s++) {
      const seg = segments[s];
      const from = Math.max(0, hitStart - seg.start);
      const to = Math.min(seg.end - seg.start, hitEnd - seg.start);
      if (to <= from) continue;
      let list = byNode.get(seg.node);
      if (!list) byNode.set(seg.node, (list = []));
      list.push({ from, to, occ });
    }
  }
  for (const [node, pieces] of byNode) {
    const text = node.nodeValue || "";
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    for (const piece of pieces) {
      const from = Math.max(cursor, piece.from);
      if (from > cursor) fragment.append(document.createTextNode(text.slice(cursor, from)));
      if (piece.to > from) {
        const mark = document.createElement("mark");
        mark.className = piece.occ === activeOcc ? "search-hit active" : "search-hit";
        mark.dataset.searchPage = String(pageNumber);
        mark.dataset.searchOcc = String(piece.occ);
        mark.textContent = text.slice(from, piece.to);
        fragment.append(mark);
        cursor = piece.to;
      }
    }
    if (cursor < text.length) fragment.append(document.createTextNode(text.slice(cursor)));
    node.parentNode?.replaceChild(fragment, node);
  }
  return hits.length;
}
function paintSearchHits() {
  if (reflowMode) return;
  if (viewMode === "continuous") {
    document.querySelectorAll("#continuousView .cont-page").forEach((slot) => {
      const layer = slot.querySelector(".textLayer");
      if (layer && layer.childElementCount) paintSearchHitsInLayer(layer, Number(slot.dataset.page));
    });
    return;
  }
  paintSearchHitsInLayer($("textLayer"), currentPage);
  if (!$("facingWrap").hidden) paintSearchHitsInLayer($("facingTextLayer"), currentPage + 1);
}
function centerElementInViewer(el, { smooth = true } = {}) {
  const viewer = $("viewer");
  if (!viewer || !el) return;
  const vRect = viewer.getBoundingClientRect();
  const eRect = el.getBoundingClientRect();
  if (!eRect.width && !eRect.height) return;
  const targetTop = viewer.scrollTop + (eRect.top - vRect.top) - (viewer.clientHeight - eRect.height) / 2;
  const targetLeft = viewer.scrollLeft + (eRect.left - vRect.left) - (viewer.clientWidth - eRect.width) / 2;
  if (viewMode === "continuous") holdContinuousSync(smooth ? 700 : 250);
  viewer.scrollTo({
    top: Math.max(0, targetTop),
    left: Math.max(0, targetLeft),
    behavior: smooth ? "smooth" : "auto",
  });
}
function focusActivePdfSearchHit(pageNumber, { smooth = true } = {}) {
  let layer = null;
  if (viewMode === "continuous") {
    layer = $("continuousView")?.children[pageNumber - 1]?.querySelector(".textLayer") || null;
  } else if (viewMode === "double" && !$("facingWrap").hidden && pageNumber === currentPage + 1) {
    layer = $("facingTextLayer");
  } else if (pageNumber === currentPage) {
    layer = $("textLayer");
  }
  if (!layer) return false;
  const mark = layer.querySelector("mark.search-hit.active") || layer.querySelector("mark.search-hit");
  if (!mark) return false;
  centerElementInViewer(mark, { smooth });
  return true;
}

// ---- Vista previa al pasar el ratón ----
// Enlaces internos, citas («[12]», «Smith et al., 2019») y referencias a
// figuras o tablas muestran su destino en una ventanita, sin perder la página.
const hoverPreview = { el: null, showTimer: 0, hideTimer: 0, key: "", token: 0 };
const previewCanvasCache = new Map();
function previewElement() {
  if (hoverPreview.el) return hoverPreview.el;
  const el = document.createElement("div");
  el.className = "hover-preview";
  el.hidden = true;
  el.setAttribute("role", "tooltip");
  el.innerHTML = `<header><span class="hp-label"></span><span class="hp-actions"><button class="hp-split" type="button" title="Abrir en vista dividida" aria-label="Abrir en vista dividida">${iconSvg("split")}</button><button class="hp-go" type="button">Ir <span></span></button></span></header><div class="hp-body"></div>`;
  el.addEventListener("pointerenter", () => clearTimeout(hoverPreview.hideTimer));
  el.addEventListener("pointerleave", scheduleHidePreview);
  el.addEventListener("click", handleReferenceAction);
  document.body.append(el);
  hoverPreview.el = el;
  return el;
}
function scheduleHidePreview() {
  clearTimeout(hoverPreview.showTimer);
  clearTimeout(hoverPreview.hideTimer);
  hoverPreview.hideTimer = setTimeout(hidePreview, 240);
}
function hidePreview() {
  clearTimeout(hoverPreview.showTimer);
  hoverPreview.token++;
  hoverPreview.key = "";
  if (hoverPreview.el) hoverPreview.el.hidden = true;
}
function positionPreview(el, rect) {
  const width = el.offsetWidth || 480,
    height = el.offsetHeight || 280;
  const left = Math.min(window.innerWidth - width - 10, Math.max(10, rect.left + rect.width / 2 - width / 2));
  let top = rect.bottom + 8;
  if (top + height > window.innerHeight - 10) top = Math.max(10, rect.top - height - 8);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}
// `loader` devuelve { label, page, node, go } o null si no hay nada que mostrar.
function requestPreview(rect, key, loader, delay = 260) {
  clearTimeout(hoverPreview.hideTimer);
  if (hoverPreview.key === key && hoverPreview.el && !hoverPreview.el.hidden) return;
  clearTimeout(hoverPreview.showTimer);
  hoverPreview.showTimer = setTimeout(async () => {
    const token = ++hoverPreview.token;
    let content = null;
    try {
      content = await loader();
    } catch (error) {
      console.warn("No se pudo preparar la vista previa", error);
    }
    if (!content || token !== hoverPreview.token) return;
    const el = previewElement();
    el.querySelector(".hp-label").textContent = content.label;
    el.querySelector(".hp-go span").textContent = content.page ? `p. ${content.page}` : "";
    el.querySelector(".hp-go").onclick = () => {
      const from = currentPage;
      hidePreview();
      Promise.resolve(content.go?.()).then(() => currentPage !== from && showReturnChip(from));
    };
    const splitButton = el.querySelector(".hp-split");
    splitButton.hidden = !content.page;
    splitButton.onclick = () => {
      hidePreview();
      openSplitView({ page: content.page });
    };
    el.querySelector(".hp-body").replaceChildren(content.node);
    el.hidden = false;
    el.querySelectorAll("[data-scroll-top]").forEach((node) => (node.scrollTop = Number(node.dataset.scrollTop) || 0));
    hoverPreview.key = key;
    positionPreview(el, rect);
  }, delay);
}
// Tras saltar a una referencia, un botón flotante devuelve a donde se leía.
let returnChipTimer = 0;
function showReturnChip(page) {
  let chip = $("returnChip");
  if (!chip) {
    chip = document.createElement("button");
    chip.id = "returnChip";
    chip.type = "button";
    chip.className = "return-chip";
    document.body.append(chip);
    chip.onclick = () => {
      hideReturnChip();
      navigateBack();
    };
  }
  chip.innerHTML = `${iconSvg("back")}<span>Volver a la p. ${page}</span>`;
  chip.hidden = false;
  clearTimeout(returnChipTimer);
  returnChipTimer = setTimeout(hideReturnChip, 12000);
}
function hideReturnChip() {
  clearTimeout(returnChipTimer);
  const chip = $("returnChip");
  if (chip) chip.hidden = true;
}
// Recorte de una página: `focusY` en coordenadas PDF; "above" deja el punto
// abajo (figuras, cuyo pie va debajo), "top" lo deja arriba.
// Columna de texto de una página (coordenadas PDF): sin los márgenes, para que
// la vista previa se lea a buen tamaño. Percentiles para ignorar cabeceras o
// números de página sueltos.
const textExtentCache = new Map();
async function pageTextExtent(page) {
  const cacheKey = `${currentBook.id}:${page.pageNumber}`;
  if (textExtentCache.has(cacheKey)) return textExtentCache.get(cacheKey);
  let extent = null;
  try {
    const items = (await page.getTextContent()).items.filter((item) => item.str?.trim() && item.width > 0);
    if (items.length >= 3) {
      const starts = items.map((item) => item.transform[4]).sort((a, b) => a - b);
      const ends = items.map((item) => item.transform[4] + item.width).sort((a, b) => a - b);
      const pick = (list, q) => list[Math.min(list.length - 1, Math.max(0, Math.round(q * (list.length - 1))))];
      extent = { x0: pick(starts, 0.03), x1: pick(ends, 0.97) };
    }
  } catch {}
  touchCache(textExtentCache, cacheKey, extent, 64);
  return extent;
}
async function pageCropNode(pageNumber, { focusY = null, align = "top", height = 230, scroll = false, mark = false, fitText = false } = {}) {
  const page = await pdfDoc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1, rotation });
  // En el móvil la vista previa es más estrecha que 460 px.
  const width = Math.min(460, window.innerWidth - 22);
  // Con `fitText`, la columna de texto ocupa todo el ancho (hasta ×2).
  let zoom = 1,
    shiftX = 0;
  const extent = fitText && rotation === 0 ? await pageTextExtent(page) : null;
  if (extent && extent.x1 - extent.x0 > base.width * 0.25) {
    const x0 = Math.max(page.view[0], extent.x0 - 10),
      x1 = Math.min(page.view[2], extent.x1 + 10);
    zoom = Math.min(2, base.width / (x1 - x0));
    shiftX = (x0 - page.view[0]) * (width / base.width) * zoom;
  }
  const viewport = page.getViewport({ scale: (width / base.width) * zoom, rotation });
  const cacheKey = `${currentBook.id}:${pageNumber}:${rotation}:${width}:${zoom.toFixed(3)}`;
  let canvas = previewCanvasCache.get(cacheKey);
  if (!canvas) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: context, viewport, transform: [dpr, 0, 0, dpr, 0, 0] }).promise;
    touchCache(previewCanvasCache, cacheKey, canvas, 16);
  }
  const visible = Math.min(height, viewport.height);
  let top = 0;
  if (Number.isFinite(focusY)) {
    const [, y] = viewport.convertToViewportPoint(0, focusY);
    top = align === "above" ? y - visible + 26 : align === "center" ? y - visible / 2 : y - 16;
  }
  top = Math.max(0, Math.min(viewport.height - visible, top));
  const frame = document.createElement("div");
  frame.className = "hp-page";
  frame.style.height = `${visible}px`;
  if (!scroll) {
    canvas.style.transform = `translate(${-shiftX}px, ${-top}px)`;
    frame.append(canvas);
    return frame;
  }
  // Página entera dentro de la ventanita: se puede desplazar para leer el
  // contexto; `data-scroll-top` la deja situada en el destino al mostrarla.
  canvas.style.transform = shiftX ? `translateX(${-shiftX}px)` : "";
  frame.classList.add("hp-scroll");
  frame.dataset.scrollTop = String(Math.round(top));
  const sheet = document.createElement("div");
  sheet.className = "hp-sheet";
  sheet.style.height = `${viewport.height}px`;
  sheet.append(canvas);
  if (mark && Number.isFinite(focusY)) {
    const [, y] = viewport.convertToViewportPoint(0, focusY);
    const marker = document.createElement("span");
    marker.className = "hp-target";
    marker.style.top = `${Math.max(0, y - 4)}px`;
    sheet.append(marker);
  }
  frame.append(sheet);
  return frame;
}
// Página y posición (coordenadas PDF) a las que apunta un destino interno.
async function resolveLinkTarget(dest) {
  if (!pdfDoc) return null;
  const explicit = typeof dest === "string" ? await pdfDoc.getDestination(dest) : dest;
  const page = await resolveDestPage(explicit);
  if (!page) return null;
  const mode = explicit?.[1]?.name;
  const top = mode === "XYZ" ? explicit[3] : mode === "FitH" || mode === "FitBH" ? explicit[2] : mode === "FitR" ? explicit[5] : null;
  const left = mode === "XYZ" ? explicit[2] : mode === "FitR" ? explicit[2] : null;
  return { page, top: typeof top === "number" ? top : null, left: typeof left === "number" ? left : null };
}
// Texto que hay bajo el rectángulo de un enlace («[2.1]», «Theorem 3»).
async function linkTextAt(pageNumber, rect) {
  try {
    const page = await pdfDoc.getPage(pageNumber);
    const content = await page.getTextContent();
    const [x1, y1, x2, y2] = [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])];
    let text = "";
    for (const item of content.items) {
      if (!item.str) continue;
      const x = item.transform[4],
        y = item.transform[5],
        width = item.width || 0;
      if (y < y1 - 3 || y > y2 + 1 || x > x2 || x + width < x1 || !width) continue;
      // Solo los caracteres que caen dentro del enlace (anchura media).
      const per = width / item.str.length;
      const from = Math.max(0, Math.floor((x1 - x) / per + 0.3));
      const to = Math.min(item.str.length, Math.ceil((x2 - x) / per - 0.3));
      text += item.str.slice(from, to);
    }
    return text.replace(/\s+/g, " ").trim();
  } catch {
    return "";
  }
}
// Primeras líneas a partir del punto de destino (en su misma columna).
async function destinationLines(target) {
  if (!Number.isFinite(target.top)) return [];
  const lines = await pageLines(pdfDoc, target.page);
  return lines
    .filter((line) => line.y <= target.top + 3 && line.y >= target.top - 160 && (!Number.isFinite(target.left) || line.x >= target.left - 40))
    .sort((a, b) => b.y - a.y)
    .slice(0, 3)
    .map((line) => line.text);
}
// Salto a un destino: la página y, dentro de ella, el punto exacto, que se
// resalta un momento. Si cambia de página, aparece «Volver a la p. N».
async function goToDestination(target) {
  const from = currentPage;
  if (reflowMode) await setReadingMode("pdf");
  await jumpToPage(target.page);
  if (Number.isFinite(target.top)) {
    const page = await pdfDoc.getPage(target.page);
    const viewport = page.getViewport({ scale: 1, rotation });
    const [, y] = viewport.convertToViewportPoint(0, target.top);
    const top = Math.max(0, Math.min(0.95, y / viewport.height));
    flashPdfRegion(target.page, { x: 0.04, y: top, w: 0.92, h: Math.min(0.07, 1 - top) });
  }
  if (currentPage !== from) showReturnChip(from);
}
async function destPreview(dest, source = null) {
  if (!pdfDoc) return null;
  const target = await resolveLinkTarget(dest);
  if (!target) return null;
  const [lines, linkText] = await Promise.all([destinationLines(target), source ? linkTextAt(source.page, source.rect) : ""]);
  const { label } = describeDestination(lines, linkText);
  return {
    label: `${label} · página ${target.page}`,
    page: target.page,
    // Toda la página, desplazable, empezando en el destino y con él marcado.
    node: await pageCropNode(target.page, { focusY: target.top, height: 250, scroll: true, mark: true, fitText: true }),
    go: () => goToDestination(target),
  };
}
// Líneas de una página respetando las columnas (ver references.js).
function contentToLines(page, content) {
  const [x0, y0, x1] = page.view;
  const items = content.items.map((item) => ({ str: item.str, x: item.transform[4] - x0, y: item.transform[5] - y0, w: item.width, h: item.height || Math.abs(item.transform[3]) }));
  return buildLines(items, x1 - x0).map((line) => ({ ...line, y: line.y + y0 }));
}
async function pageLines(doc, pageNumber) {
  const [page, content] = await Promise.all([doc === pdfDoc ? getCachedPage(pageNumber) : doc.getPage(pageNumber), pageTextContent(doc, pageNumber)]);
  return contentToLines(page, content);
}
const captionCache = new Map();
async function findCaption(kind, number) {
  const cacheKey = `${currentBook.id}:${kind}:${number}`;
  if (captionCache.has(cacheKey)) return captionCache.get(cacheKey);
  const pattern = captionPattern(kind, number);
  const loose = new RegExp(pattern.source.replace("^\\s*", "(?:^|\\s)"), "i");
  const indexed = currentDocPages();
  // Con el índice de texto se mira solo en las páginas candidatas; sin él,
  // en las cercanas a la actual.
  const candidates = indexed
    ? indexed.map((text, i) => (loose.test(text || "") ? i + 1 : 0)).filter(Boolean)
    : Array.from({ length: Math.min(pdfDoc.numPages, 61) }, (_, i) => Math.max(1, currentPage - 30) + i).filter((p) => p <= pdfDoc.numPages);
  let result = null;
  for (const p of candidates) {
    const line = (await pageLines(pdfDoc, p)).find((item) => pattern.test(item.text));
    if (line) {
      result = { page: p, y: line.y, size: line.size };
      break;
    }
  }
  touchCache(captionCache, cacheKey, result, 60);
  return result;
}
// Ecuación, enunciado o sección referidos dentro del documento: la línea que
// mejor encaja (ver anchorScore), empezando por las páginas que la contienen.
const anchorCache = new Map();
async function findAnchor(citation) {
  const cacheKey = `${currentBook.id}:${citation.kind}:${citation.word || ""}:${citation.number}`;
  if (anchorCache.has(cacheKey)) return anchorCache.get(cacheKey);
  const probe = anchorProbe(citation);
  const indexed = currentDocPages();
  const candidates = indexed
    ? indexed.map((text, i) => (probe.test(text || "") ? i + 1 : 0)).filter(Boolean)
    : Array.from({ length: Math.min(pdfDoc.numPages, 61) }, (_, i) => Math.max(1, currentPage - 30) + i).filter((p) => p <= pdfDoc.numPages);
  let best = null;
  for (const p of candidates.slice(0, 80)) {
    for (const line of await pageLines(pdfDoc, p)) {
      const score = anchorScore(citation, line.text);
      if (score && (!best || score > best.score)) best = { page: p, y: line.y, size: line.size, score };
    }
    if (best?.score >= 3) break;
  }
  touchCache(anchorCache, cacheKey, best, 80);
  return best;
}
function citationTitle(citation) {
  if (citation.kind === "equation") return `Ecuación (${citation.number})`;
  if (citation.kind === "section") return `Sección ${citation.number}`;
  return `${STATEMENT_LABELS[citation.word] || "Enunciado"} ${citation.number}`;
}
async function citationPreview(citation) {
  if (citation.kind === "equation" || citation.kind === "statement" || citation.kind === "section") {
    const hit = await findAnchor(citation);
    if (!hit) return null;
    const equation = citation.kind === "equation";
    return {
      label: `${citationTitle(citation)} · página ${hit.page}`,
      page: hit.page,
      node: await pageCropNode(hit.page, { focusY: hit.y + (equation ? hit.size / 2 : hit.size), align: equation ? "center" : "top", height: equation ? 170 : 280 }),
      go: () => jumpToPage(hit.page),
    };
  }
  if (citation.kind === "figure" || citation.kind === "table") {
    const hit = await findCaption(citation.kind, citation.number);
    if (!hit) return null;
    const figure = citation.kind === "figure";
    return {
      label: `${figure ? "Figura" : "Tabla"} ${citation.number} · página ${hit.page}`,
      page: hit.page,
      node: await pageCropNode(hit.page, { focusY: figure ? hit.y - hit.size * 0.3 : hit.y + hit.size, align: figure ? "above" : "top", height: 270 }),
      go: () => jumpToPage(hit.page),
    };
  }
  const entries = await ensureReferences();
  const hits = findEntryForCitation(entries, citation);
  if (!hits.length) return null;
  const node = document.createElement("div");
  node.className = "hp-refs";
  node.innerHTML = hits.map((entry) => referenceCardHtml(entry, true)).join("");
  return {
    label: hits.length > 1 ? `${hits.length} referencias` : `Referencia${hits[0].label ? ` [${hits[0].label}]` : ""} · página ${hits[0].page}`,
    page: hits[0].page,
    node,
    go: () => jumpToPage(hits[0].page),
  };
}
let textHoverFrame = 0;
// La cita, ecuación o enunciado bajo el punto (x, y) de un fragmento de texto.
function citationForSpan(span, x, y) {
  const text = span.textContent || "";
  if (text.length < 3) return null;
  let offset = null;
  const caret = document.caretPositionFromPoint?.(x, y);
  if (caret && span.contains(caret.offsetNode)) offset = caret.offset;
  else {
    const range = document.caretRangeFromPoint?.(x, y);
    if (range && span.contains(range.startContainer)) offset = range.startOffset;
  }
  // Las citas suelen partirse entre líneas («(Devlin» / «et al., 2019)»): se
  // analiza la línea junto con la anterior y la siguiente.
  const sibling = (node, direction) => {
    let next = direction < 0 ? node.previousElementSibling : node.nextElementSibling;
    while (next && next.tagName !== "SPAN") next = direction < 0 ? next.previousElementSibling : next.nextElementSibling;
    return next?.textContent || "";
  };
  const before = sibling(span, -1).slice(-80);
  const context = `${before} ${text} ${sibling(span, 1).slice(0, 80)}`;
  return offset === null ? null : citationAt(context, offset + before.length + 1);
}
function handleTextHover(span, x, y) {
  const citation = citationForSpan(span, x, y);
  if (!citation) {
    if (hoverPreview.key.startsWith("txt:")) scheduleHidePreview();
    return;
  }
  requestPreview(span.getBoundingClientRect(), `txt:${citation.kind}:${citation.label}`, () => citationPreview(citation));
}
// Con el dedo no hay «pasar por encima»: tocar una referencia la previsualiza.
function previewCitationAtTap(target, x, y) {
  const span = target.closest?.(".textLayer span");
  if (!span || !pdfDoc || reflowMode) return false;
  const citation = citationForSpan(span, x, y);
  if (!citation) return false;
  requestPreview(span.getBoundingClientRect(), `txt:${citation.kind}:${citation.label}`, () => citationPreview(citation), 0);
  return true;
}
function bindHoverPreviews() {
  $("viewer").addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch" || event.buttons || !pdfDoc || markerMode || eraserMode || reflowMode) return;
    const span = event.target.closest?.(".textLayer span");
    if (!span) {
      if (hoverPreview.key.startsWith("txt:")) scheduleHidePreview();
      return;
    }
    if (textHoverFrame) return;
    const { clientX, clientY } = event;
    textHoverFrame = requestAnimationFrame(() => {
      textHoverFrame = 0;
      handleTextHover(span, clientX, clientY);
    });
  }, { passive: true });
  $("viewer").addEventListener("scroll", hidePreview, { passive: true });
  document.addEventListener("pointerdown", (event) => {
    if (!event.target.closest?.(".hover-preview")) hidePreview();
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hidePreview();
  });
}

// ---- Resultados y notación del documento ----
// Enunciados numerados, ecuaciones con etiqueta y símbolos definidos en el
// texto, reunidos en segundo plano (sin IA) para navegar un artículo técnico.
let structureState = { id: "", data: null, loading: null, tab: "statements" };
function scheduleStructure() {
  if (!pdfDoc || !currentBook) {
    $("structureSection").hidden = true;
    return;
  }
  const id = currentBook.id;
  structureState = { ...structureState, id, data: null, loading: null };
  $("structureSection").hidden = true;
  const start = () => ensureStructure().then(() => structureState.id === id && renderStructure()).catch((error) => console.warn("Estructura", error));
  if ("requestIdleCallback" in window) requestIdleCallback(start, { timeout: 3000 });
  else setTimeout(start, 800);
}
// Se calcula una vez por documento y se guarda: los arranques siguientes no
// vuelven a recorrer todas las páginas. La versión cambia si cambian las reglas.
const STRUCTURE_VERSION = 1;
function hasStoredStructure(id, numPages) {
  const stored = getJSON(key(id, "structure"), null);
  return stored?.v === STRUCTURE_VERSION && stored.pages === numPages && stored.ocr === ocrPageCount(id) ? stored.data : null;
}
function ensureStructure() {
  if (structureState.data) return Promise.resolve(structureState.data);
  if (structureState.loading) return structureState.loading;
  const doc = pdfDoc,
    id = currentBook.id;
  const storedData = hasStoredStructure(id, doc.numPages);
  if (storedData) {
    structureState.data = storedData;
    return Promise.resolve(storedData);
  }
  if (docText.id === id) {
    if (docText.checked && !docText.started) buildDocText(docText);
    if (docText.structurePromise) {
      structureState.loading = docText.structurePromise;
      return structureState.loading;
    }
  }
  structureState.loading = (async () => {
    const pages = [];
    const total = Math.min(doc.numPages, 500);
    for (let p = 1; p <= total; p++) {
      if (structureState.id !== id || pdfDoc !== doc) return null;
      // Como el índice de texto: espera a que no haya ninguna página dibujándose.
      await whenRenderIdle();
      if (structureState.id !== id || pdfDoc !== doc) return null;
      let lines = [];
      try {
        ({ lines } = await backgroundPageText(doc, p, { withLines: true }));
      } catch {}
      // Páginas escaneadas: las líneas reconocidas por OCR.
      if (!lines.length) lines = (pageOcr(p, id)?.lines || []).map((words) => ({ text: words.map((word) => word[0]).join(" "), y: 0, size: 10 }));
      pages.push({ page: p, lines });
      if (p % 10 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const data = extractStructure(pages);
    if (structureState.id === id) structureState.data = data;
    setJSON(key(id, "structure"), { v: STRUCTURE_VERSION, pages: doc.numPages, ocr: ocrPageCount(id), data });
    return data;
  })();
  return structureState.loading;
}
// Cuántas páginas tienen OCR: si cambia, el índice guardado ya no vale.
function ocrPageCount(id) {
  return kv.keys(key(id, "ocr-")).length;
}
function structureItemHtml(item, index) {
  const page = `<span class="structure-page">p. ${item.page}</span>`;
  if (item.symbol !== undefined)
    return `<button type="button" class="structure-item is-notation" data-structure-index="${index}" title="${escapeHtml(item.sentence)}"><b class="structure-symbol">${escapeHtml(item.symbol)}</b><span class="structure-text">${escapeHtml(item.meaning)}</span>${page}</button>`;
  const title = item.kind === "equation" ? `(${item.number})` : `${STATEMENT_LABELS[item.word] || "Enunciado"} ${item.number}`;
  return `<button type="button" class="structure-item" data-structure-index="${index}"><b>${escapeHtml(title)}</b>${item.name ? `<em>${escapeHtml(item.name)}</em>` : ""}<span class="structure-text">${escapeHtml(item.snippet)}</span>${page}</button>`;
}
function renderStructure() {
  const data = structureState.data;
  const section = $("structureSection");
  if (!data || !(data.statements.length || data.equations.length || data.notation.length)) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  const counts = { statements: data.statements.length, equations: data.equations.length, notation: data.notation.length };
  if (!counts[structureState.tab]) structureState.tab = Object.keys(counts).find((tab) => counts[tab]) || "statements";
  section.querySelectorAll("[data-structure-tab]").forEach((button) => {
    const tab = button.dataset.structureTab;
    button.setAttribute("aria-selected", String(tab === structureState.tab));
    button.disabled = !counts[tab];
    button.title = `${counts[tab] || 0} en el documento`;
  });
  $("structureList").innerHTML = data[structureState.tab].map(structureItemHtml).join("");
}
function bindStructure() {
  const section = $("structureSection");
  section.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-structure-tab]");
    if (tab) {
      structureState.tab = tab.dataset.structureTab;
      return renderStructure();
    }
    const item = event.target.closest("[data-structure-index]");
    const entry = item && structureState.data?.[structureState.tab]?.[Number(item.dataset.structureIndex)];
    if (!entry) return;
    const from = currentPage;
    hidePreview();
    if (isDrawerLayout?.()) document.body.classList.remove("sidebar-open");
    Promise.resolve(jumpToPage(entry.page)).then(() => currentPage !== from && showReturnChip(from));
  });
  section.addEventListener("pointerover", (event) => {
    if (event.pointerType === "touch") return;
    const item = event.target.closest("[data-structure-index]");
    const entry = item && structureState.data?.[structureState.tab]?.[Number(item.dataset.structureIndex)];
    if (!entry || entry.symbol !== undefined) return;
    // Se abre a la derecha de la barra lateral, sin taparla.
    const box = item.getBoundingClientRect();
    const width = Math.min(480, window.innerWidth - 20);
    const anchor = window.innerWidth - box.right > width + 20 ? { left: box.right + 12, width, top: box.top - 8, bottom: box.top - 16 } : box;
    requestPreview(anchor, `structure:${entry.kind}:${entry.word || ""}:${entry.number}`, () => citationPreview(entry));
  });
  section.addEventListener("pointerleave", scheduleHidePreview);
}

// ---- Referencias bibliográficas y cita del documento ----
let referencesCache = { id: "", entries: null, loading: null };
function ensureReferences() {
  if (!pdfDoc || !currentBook) return Promise.resolve([]);
  if (referencesCache.id === currentBook.id && referencesCache.entries) return Promise.resolve(referencesCache.entries);
  if (referencesCache.id === currentBook.id && referencesCache.loading) return referencesCache.loading;
  const doc = pdfDoc,
    id = currentBook.id;
  const loading = (async () => {
    const pages = [];
    // La bibliografía está al final: se analizan como mucho las 40 últimas.
    for (let p = Math.max(1, doc.numPages - 40); p <= doc.numPages; p++) pages.push({ page: p, lines: await pageLines(doc, p) });
    const entries = extractReferences(pages);
    if (referencesCache.id === id) referencesCache.entries = entries;
    return entries;
  })().catch((error) => {
    console.warn("No se pudieron extraer las referencias", error);
    return [];
  });
  referencesCache = { id, entries: null, loading };
  return loading;
}
let documentInfoCache = { id: "", info: null };
async function documentCitationInfo() {
  if (!pdfDoc || !currentBook) return null;
  if (documentInfoCache.id === currentBook.id && documentInfoCache.info) return documentInfoCache.info;
  const id = currentBook.id;
  const saved = getJSON(key(id, "citation"), null);
  let metadata = null;
  try {
    metadata = await pdfDoc.getMetadata();
  } catch {}
  const pdfInfo = metadata?.info || {};
  let xmp = "";
  try {
    xmp = JSON.stringify(metadata?.metadata?.getAll?.() || {});
  } catch {}
  const pages = currentDocPages();
  const firstText = pages ? pages.slice(0, 2).join(" ") : await getPagePlainText(1).catch(() => "");
  const doi = findDoi(`${pdfInfo.Subject || ""} ${xmp}`) || findDoi(firstText);
  const arxiv = findArxiv(firstText) || findArxiv(xmp) || findArxiv(doi);
  let title = String(pdfInfo.Title || "").trim();
  if (title.length < 4 || /\.(pdf|docx?|tex)$|^untitled|^microsoft word|^(about|file|https?|blob|data):/i.test(title)) {
    // Sin título útil en los metadatos: la línea más grande de la portada.
    const lines = await pageLines(pdfDoc, 1).catch(() => []);
    const biggest = Math.max(0, ...lines.map((line) => line.size));
    title = lines.filter((line) => line.size >= biggest - 0.5).slice(0, 3).map((line) => line.text).join(" ");
  }
  // Los generadores de PDF rellenan a veces el autor con un valor genérico.
  const authorList = String(pdfInfo.Author || "")
    .split(/\s*[;,]\s*|\s+and\s+/)
    .map((name) => name.trim())
    .filter((name) => name && !/^(anonymous|unknown|author|user|admin|owner|desconocido|usuario)$/i.test(name));
  // Año: el del identificador arXiv (AAMM.nnnnn) o la fecha de creación del
  // PDF. No se toma del texto: en la portada suelen aparecer años de citas.
  const year = (arxiv ? `20${arxiv.slice(0, 2)}` : "") || (String(pdfInfo.CreationDate || "").match(/D:(\d{4})/) || [])[1] || "";
  const info = {
    title,
    authorList,
    surnames: authorList.map((name) => (name.includes(",") ? name.split(",")[0] : name.split(/\s+/).pop())),
    year,
    doi: doi || (arxiv ? `10.48550/arXiv.${arxiv}` : ""),
    arxiv,
    ...(saved || {}),
  };
  documentInfoCache = { id, info };
  return info;
}
function referenceLinksHtml(meta) {
  const query = encodeURIComponent((meta.title || meta.text || "").slice(0, 200));
  return [
    meta.doi && `<a href="https://doi.org/${encodeURI(meta.doi)}" target="_blank" rel="noopener noreferrer">DOI</a>`,
    meta.arxiv && `<a href="https://arxiv.org/abs/${encodeURIComponent(meta.arxiv)}" target="_blank" rel="noopener noreferrer">arXiv</a>`,
    !meta.doi && !meta.arxiv && meta.url && `<a href="${escapeHtml(meta.url)}" target="_blank" rel="noopener noreferrer">Web</a>`,
    query && `<a href="https://scholar.google.com/scholar?q=${query}" target="_blank" rel="noopener noreferrer">Scholar</a>`,
  ].filter(Boolean).join("");
}
function referenceCardHtml(entry, compact = false) {
  return `<article class="ref-card${compact ? " is-compact" : ""}"><p class="ref-text">${entry.label ? `<b>[${escapeHtml(entry.label)}]</b> ` : ""}${escapeHtml(entry.text)}</p><div class="ref-links">${compact ? "" : `<button type="button" data-ref-action="go" data-ref-index="${entry.index}">p. ${entry.page}</button>`}${referenceLinksHtml(entry)}<button type="button" data-ref-action="copy" data-ref-index="${entry.index}">Copiar</button><button type="button" data-ref-action="bib" data-ref-index="${entry.index}">BibTeX</button></div></article>`;
}
async function copyToClipboard(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    toast(message);
  } catch {
    toast("No se pudo copiar al portapapeles");
  }
}
async function handleReferenceAction(event) {
  const button = event.target.closest?.("[data-ref-action]");
  if (!button) return;
  const entries = await ensureReferences();
  const entry = entries[Number(button.dataset.refIndex)];
  if (!entry) return;
  const action = button.dataset.refAction;
  if (action === "go") jumpToPage(entry.page);
  else if (action === "copy") copyToClipboard(entry.text, "Referencia copiada");
  else if (action === "bib") copyToClipboard(toBibtex(entry, bibKey(entry, `ref${entry.label || entry.index + 1}`)), "BibTeX copiado");
}
async function renderReferencesPanel() {
  const docBox = $("refsDoc"),
    list = $("refsList");
  if (!currentBook || !pdfDoc) {
    docBox.innerHTML = '<p class="refs-empty">Abre un PDF para ver su cita y su bibliografía.</p>';
    list.innerHTML = "";
    $("refsCount").textContent = "";
    return;
  }
  const id = currentBook.id;
  docBox.innerHTML = '<p class="refs-empty">Analizando el documento…</p>';
  const [info, entries] = await Promise.all([documentCitationInfo(), ensureReferences()]);
  if (currentBook?.id !== id) return;
  const who = info.authorList?.length ? info.authorList.join("; ") : "Autoría desconocida";
  docBox.innerHTML = `<div class="refs-doc-card"><small>Este documento</small><strong>${escapeHtml(info.title || libraryDisplayName(currentBook.name))}</strong><span>${escapeHtml(who)}${info.year ? ` · ${escapeHtml(info.year)}` : ""}${info.journal ? ` · ${escapeHtml(info.journal)}` : ""}</span><div class="ref-links">${referenceLinksHtml(info)}</div><div class="refs-actions"><button class="btn" data-refs="cite">Copiar cita</button><button class="btn" data-refs="doc-bib">Copiar BibTeX</button>${info.doi && !info.enriched ? '<button class="btn" data-refs="enrich" title="Consulta doi.org: solo se envía el DOI">Completar con doi.org</button>' : ""}</div></div>`;
  const query = normalizeText($("refsFilter").value.trim());
  const visible = query ? entries.filter((entry) => normalizeText(entry.text).includes(query)) : entries;
  $("refsCount").textContent = entries.length ? String(entries.length) : "";
  $("refsTools").hidden = !entries.length;
  list.innerHTML = entries.length
    ? visible.length
      ? visible.map((entry) => referenceCardHtml(entry)).join("")
      : '<p class="refs-empty">Ninguna referencia coincide.</p>'
    : '<p class="refs-empty">No se ha encontrado una sección de referencias en este PDF.</p>';
}
async function enrichDocumentCitation() {
  const info = await documentCitationInfo();
  if (!info?.doi) return;
  showLoader(true, "Consultando doi.org…", "Solo se envía el DOI del documento");
  try {
    const response = await fetch(`https://doi.org/${encodeURI(info.doi)}`, { headers: { Accept: "application/vnd.citationstyles.csl+json" } });
    if (!response.ok) throw new Error(`doi.org respondió ${response.status}`);
    const meta = { ...metaFromCsl(await response.json()), arxiv: info.arxiv, enriched: true };
    setJSON(key(currentBook.id, "citation"), meta);
    documentInfoCache = { id: "", info: null };
    toast("Datos de la cita completados");
    renderReferencesPanel();
  } catch (error) {
    console.warn("No se pudo consultar doi.org", error);
    toast("No se pudo consultar doi.org (¿sin conexión?)", 3000);
  } finally {
    showLoader(false);
  }
}
async function exportReferences(format) {
  const entries = await ensureReferences();
  const info = await documentCitationInfo();
  if (!entries.length && !info) return toast("No hay referencias que exportar");
  const base = libraryDisplayName(currentBook.name).replace(/[\\/:*?"<>|]+/g, "-");
  if (format === "dois") {
    const dois = entries.map((entry) => entry.doi || (entry.arxiv ? `arXiv:${entry.arxiv}` : "")).filter(Boolean);
    if (!dois.length) return toast("Ninguna referencia tiene DOI o arXiv");
    return copyToClipboard(dois.join("\n"), `${dois.length} identificadores copiados: pégalos en Zotero con «Añadir por identificador»`);
  }
  const records = [info ? { ...info, text: "" } : null, ...entries].filter(Boolean);
  if (format === "bib") {
    const used = new Set();
    const text = records.map((meta, i) => {
      let k = bibKey(meta, `ref${meta.label || i}`);
      while (used.has(k)) k += "a";
      used.add(k);
      return toBibtex(meta, k);
    }).join("\n\n");
    downloadText(`${base}-referencias.bib`, text, "application/x-bibtex");
  } else {
    downloadText(`${base}-referencias.ris`, records.map((meta) => toRis(meta)).join("\n\n"), "application/x-research-info-systems");
  }
  toast(`${records.length} referencias exportadas`);
}
function bindReferencesPanel() {
  $("sidebarRefsTab").onclick = () => setSidebarPanel("refs");
  $("refsFilterWrap").querySelector(".outline-filter-icon").innerHTML = iconSvg("search");
  $("refsFilter").addEventListener("input", () => renderReferencesPanel());
  $("sidebarRefsPanel").addEventListener("click", async (event) => {
    if (event.target.closest("[data-ref-action]")) return handleReferenceAction(event);
    const action = event.target.closest("[data-refs]")?.dataset.refs;
    if (!action) return;
    const info = await documentCitationInfo();
    if (action === "cite") copyToClipboard(formatCitation(info), "Cita copiada");
    else if (action === "doc-bib") copyToClipboard(toBibtex(info, bibKey(info, "documento")), "BibTeX del documento copiado");
    else if (action === "enrich") enrichDocumentCitation();
    else exportReferences(action);
  });
}

// ---- Vista dividida ----
// Un segundo lector independiente a la derecha: otro documento de la
// biblioteca o el mismo en otra página (la bibliografía, una figura…).
// Cada lado tiene al menos SPLIT_MIN_SIDE px; el ancho del panel derecho se
// guarda en este dispositivo (y lo comparte la pizarra).
const split = { id: "", doc: null, own: false, kind: "pdf", zoom: 1, scale: 1, observer: null, dibujos: new Map(), destino: 1, token: 0, frame: 0 };
const SPLIT_MIN_VIEWPORT = 600;
const SPLIT_MIN_SIDE = 240;
function splitOpen() {
  return document.body.classList.contains("split-open");
}
function clampSplitWidth(width) {
  const main = document.querySelector(".main").getBoundingClientRect();
  return Math.round(Math.max(SPLIT_MIN_SIDE, Math.min(main.width - dockWidth() - SPLIT_MIN_SIDE, width)));
}
// Sin un ancho guardado, la vista dividida empieza mitad y mitad y la
// pizarra con algo menos de la mitad de la ventana.
function applySplitWidth() {
  const main = document.querySelector(".main").getBoundingClientRect();
  const saved = Number(kv.getItem("paper.split-width")) || Math.round(splitOpen() ? (main.width - dockWidth()) / 2 : (window.innerWidth - dockWidth()) * 0.42);
  document.body.style.setProperty("--split-w", `${clampSplitWidth(saved)}px`);
}
function setSplitWidth(width, save = true) {
  const value = clampSplitWidth(width);
  document.body.style.setProperty("--split-w", `${value}px`);
  if (save) kv.setItem("paper.split-width", String(value));
  return value;
}
// Al pulsar «Dividir»: el último documento que estuvo al lado o, si no, el
// abierto más recientemente (que no sea el de la izquierda).
async function defaultSplitDocId() {
  const docs = await dbAll();
  const remembered = kv.getItem("paper.split-doc");
  if (remembered && remembered !== currentBook?.id && docs.some((record) => record.id === remembered)) return remembered;
  const other = docs.filter((record) => record.id !== currentBook?.id).sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0))[0];
  return other?.id || currentBook?.id;
}
function savedPageOf(id) {
  return Math.max(1, Number(kv.getItem(key(id, "page")) || 1));
}
async function openSplitView({ id, page } = {}) {
  if (!currentBook) return toast("Abre un documento primero");
  if (window.innerWidth < SPLIT_MIN_VIEWPORT) return toast("La vista dividida necesita una pantalla más ancha: gira el dispositivo");
  if (boardOpen()) closeBoard();
  id ||= await defaultSplitDocId();
  page ||= id === currentBook.id ? currentPage : savedPageOf(id);
  document.body.classList.add("split-open");
  $("splitPane").hidden = false;
  $("splitViewBtn")?.setAttribute("aria-pressed", "true");
  syncDock();
  applySplitWidth();
  scheduleLayoutRefit();
  await loadSplitDocument(id, page);
}
// Pasa el documento de la derecha a la izquierda y viceversa.
async function swapSplitSides() {
  if (!splitOpen() || !currentBook || !split.id || split.id === currentBook.id) return toast("Elige otro documento en el lado derecho para intercambiarlos");
  const left = { id: currentBook.id, page: currentPage };
  const right = { id: split.id, page: split.doc ? splitCurrentPage() : 1 };
  if (split.doc) kv.setItem(key(right.id, "page"), String(right.page));
  await openDocument(right.id);
  if (!splitOpen()) return;
  await loadSplitDocument(left.id, left.page);
}
// «Abrir otro archivo…»: se guarda en la biblioteca y se abre a la derecha.
function pickSplitFile() {
  let input = $("splitFileInput");
  if (!input) {
    input = document.createElement("input");
    Object.assign(input, { type: "file", id: "splitFileInput", accept: $("fileInput")?.accept || "application/pdf,.pdf", hidden: true });
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      input.value = "";
      if (!file) return;
      const id = await addFile(file, false);
      if (id && splitOpen()) await loadSplitDocument(id, 1);
      else if (id) await openSplitView({ id, page: 1 });
    });
    document.body.append(input);
  }
  input.click();
}
function closeSplitView() {
  split.token++;
  teardownSplitPages();
  if (split.own) split.doc?.destroy?.();
  Object.assign(split, { id: "", doc: null, own: false, kind: "pdf" });
  $("splitPane").classList.remove("split-is-text");
  $("splitPane").hidden = true;
  document.body.classList.remove("split-open");
  $("splitViewBtn")?.setAttribute("aria-pressed", "false");
  syncDock();
  scheduleLayoutRefit();
}
function toggleSplitView() {
  splitOpen() ? closeSplitView() : openSplitView();
}
function teardownSplitPages() {
  split.observer?.disconnect();
  split.observer = null;
  for (const slot of split.dibujos.keys()) unloadSplitSlot(slot);
  split.dibujos = new Map();
  $("splitPages").replaceChildren();
}
async function populateSplitSelect() {
  const records = (await dbAll()).sort((a, b) => libraryDisplayName(a.name).localeCompare(libraryDisplayName(b.name), "es", { numeric: true }));
  $("splitDoc").innerHTML = `<optgroup label="Biblioteca">${records
    .map((record) => {
      const tag = record.kind && record.kind !== "pdf" ? ` · ${docFormatBadge(record)}` : "";
      return `<option value="${escapeHtml(record.id)}"${record.id === split.id ? " selected" : ""}>${escapeHtml(libraryDisplayName(record.name))}${tag}${record.id === currentBook?.id ? " (el de la izquierda)" : ""}</option>`;
    })
    .join("")}</optgroup><option value="__file">Abrir otro archivo…</option>`;
  $("splitSwap").disabled = !split.id || split.id === currentBook?.id;
}
async function renderSplitTextDocument(record, token) {
  teardownSplitPages();
  $("splitPane").classList.add("split-is-text");
  $("splitZoomLevel").textContent = `${Math.round(split.zoom * 100)} %`;
  const container = document.createElement("div");
  container.className = "split-text-doc";
  container.style.fontSize = `${Math.round(14 * split.zoom)}px`;
  try {
    if (record.kind === "markdown" || record.kind === "code") {
      const [text, mod] = await Promise.all([record.blob.text(), loadCodeEditorModule()]);
      if (token !== split.token) return;
      if (record.kind === "markdown") {
        container.innerHTML = mod.renderRichMarkdown(text);
        hydrateMathInElement(container);
      } else {
        const lang = mod.detectCodeLanguage(record.name);
        if (lang.id === "csv" || lang.id === "tsv") {
          container.innerHTML = mod.renderCsvTable(text, lang.id === "tsv" ? "\t" : ",");
        } else {
          container.innerHTML = `<pre class="split-code-pre"><code>${mod.highlightCode(text, lang.id)}</code></pre>`;
        }
      }
    } else if (record.kind === "html") {
      const source = decodeHtml(await record.blob.arrayBuffer());
      if (token !== split.token) return;
      container.innerHTML = htmlToReadable(source)?.html || "<p>Documento HTML vacío.</p>";
    } else if (record.kind === "epub") {
      const book = await openEpub(await record.blob.arrayBuffer());
      if (token !== split.token) return;
      const chapterIndexByHref = new Map(book.chapters.map((chapter, index) => [chapter.href, index]));
      for (const [index, chapter] of book.chapters.entries()) {
        const xhtml = (await book.readText(chapter.href)) || "";
        if (token !== split.token) return;
        const section = document.createElement("section");
        section.className = "epub-chapter";
        section.append(cleanChapter(xhtml, { chapterIndex: index, chapterHref: chapter.href, chapterIndexByHref }));
        container.append(section);
      }
    }
  } catch (error) {
    console.warn("No se pudo abrir en vista dividida", error);
    container.innerHTML = "<p>No se pudo mostrar este documento en la vista dividida.</p>";
  }
  if (token !== split.token) return;
  $("splitPages").replaceChildren(container);
  $("splitScroll").scrollTop = 0;
}
async function loadSplitDocument(id, page = 1) {
  const token = ++split.token;
  let doc = null,
    own = false;
  if (id === currentBook?.id && pdfDoc) doc = pdfDoc;
  else {
    const record = await dbGet(id);
    if (!record) return toast("Documento no encontrado");
    if (record.handle && !record.blob) {
      try {
        record.blob = await linkedFile(record, { interactive: true });
      } catch (error) {
        if (token === split.token) toast(error.message || "No se pudo leer el archivo vinculado");
        populateSplitSelect();
        return;
      }
      if (token !== split.token) return;
    }
    if (isTextBook(record)) {
      if (split.own && split.doc) split.doc.destroy?.();
      Object.assign(split, { id, doc: null, own: false, kind: record.kind });
      if (id !== currentBook?.id) kv.setItem("paper.split-doc", id);
      populateSplitSelect();
      await renderSplitTextDocument(record, token);
      return;
    }
    try {
      doc = await openPdfBlob(record.blob, { askPassword: (retry) => askPdfPassword(record, retry), readAll: true, shouldPause: renderIsBusy });
    } catch (error) {
      if (token === split.token) toast(error instanceof PdfPasswordCancelled ? "Ese PDF está protegido: hace falta su contraseña" : "No se pudo abrir ese PDF");
      populateSplitSelect();
      return;
    }
    own = true;
  }
  if (token !== split.token) {
    if (own) doc.destroy?.();
    return;
  }
  if (split.own && split.doc && split.doc !== doc) split.doc.destroy?.();
  Object.assign(split, { id, doc, own, kind: "pdf" });
  $("splitPane").classList.remove("split-is-text");
  if (id !== currentBook?.id) kv.setItem("paper.split-doc", id);
  populateSplitSelect();
  await buildSplitPages(page);
}
async function buildSplitPages(page = 1) {
  const doc = split.doc;
  if (!doc) return;
  teardownSplitPages();
  split.destino = page;
  // Cada reconstrucción tiene su propia tabla. Un zoom anterior puede seguir
  // esperando a pdf.js aunque ya se haya cerrado o reconstruido el panel.
  const dibujos = split.dibujos;
  let primera;
  try {
    primera = await doc.getPage(1);
  } catch (error) {
    if (dibujos === split.dibujos) toast("No se pudo preparar la vista dividida");
    return;
  }
  if (dibujos !== split.dibujos || split.doc !== doc) return;
  const base = primera.getViewport({ scale: 1 });
  // Margen interior más el hueco de la barra de desplazamiento vertical.
  const available = Math.max(200, $("splitScroll").clientWidth - 42);
  split.scale = Math.max(0.25, Math.min(4, (available / base.width) * split.zoom));
  const width = base.width * split.scale,
    height = base.height * split.scale;
  const fragment = document.createDocumentFragment();
  for (let i = 1; i <= doc.numPages; i++) {
    const slot = document.createElement("div");
    slot.className = "split-page";
    slot.dataset.page = String(i);
    slot.style.width = `${width}px`;
    slot.style.height = `${height}px`;
    slot.innerHTML = '<canvas width="0" height="0"></canvas><div class="textLayer"></div><div class="link-layer"></div>';
    fragment.append(slot);
  }
  $("splitPages").append(fragment);
  $("splitCount").textContent = `/ ${doc.numPages}`;
  $("splitZoomLevel").textContent = `${Math.round(split.zoom * 100)} %`;
  $("splitPage").max = doc.numPages;
  split.observer = new IntersectionObserver((entries) => {
    if (dibujos !== split.dibujos) return;
    const marco = $("splitScroll").getBoundingClientRect();
    for (const entry of entries) {
      if (!entry.isIntersecting) unloadSplitSlot(entry.target);
      else renderSplitSlot(entry.target, visibleEnPanel(entry.boundingClientRect, marco) ? "visible" : "precarga");
    }
  }, { root: $("splitScroll"), rootMargin: "300px 0px" });
  $("splitPages").querySelectorAll(".split-page").forEach((slot) => split.observer.observe(slot));
  splitScrollTo(page, false);
}
function visibleEnPanel(rect, marco) {
  return rect.bottom > marco.top && rect.top < marco.bottom && rect.right > marco.left && rect.left < marco.right;
}
async function renderSplitSlot(slot, prioridad) {
  const pageNumber = Number(slot.dataset.page);
  if (split.dibujos.has(slot) || !split.doc) return;
  const doc = split.doc;
  const control = { prioridad };
  split.dibujos.set(slot, control);
  const vigente = () => split.doc === doc && split.dibujos.get(slot) === control;
  try {
    const page = await doc.getPage(pageNumber);
    if (!vigente()) return;
    const viewport = page.getViewport({ scale: split.scale });
    const dpr = Math.min(pageRenderDpr(viewport), 2);
    const canvas = slot.querySelector("canvas");
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;
    slot.style.width = `${viewport.width}px`;
    slot.style.height = `${viewport.height}px`;
    control.tarea = page.render({ canvasContext: canvas.getContext("2d"), viewport, prioridad: control.prioridad, transform: [dpr, 0, 0, dpr, 0, 0] });
    await control.tarea.promise;
    control.tarea = null;
    if (!vigente()) return;
    const contenido = await page.getTextContent();
    if (!vigente()) return;
    const textLayer = slot.querySelector(".textLayer");
    textLayer.replaceChildren();
    textLayer.style.width = `${viewport.width}px`;
    textLayer.style.height = `${viewport.height}px`;
    textLayer.style.setProperty("--scale-factor", String(viewport.scale));
    control.texto = new pdfjsLib.TextLayer({ textContentSource: contenido, container: textLayer, viewport });
    await control.texto.render();
    control.texto = null;
    if (!vigente()) return;
    const links = (await page.getAnnotations({ intent: "display" })).filter((annotation) => annotation.subtype === "Link" && (annotation.url || annotation.dest));
    if (!vigente()) return;
    const layer = slot.querySelector(".link-layer");
    layer.replaceChildren(
      ...links.map((link) => {
        const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(link.rect);
        const anchor = document.createElement("a");
        Object.assign(anchor.style, { left: `${Math.min(x1, x2)}px`, top: `${Math.min(y1, y2)}px`, width: `${Math.abs(x2 - x1)}px`, height: `${Math.abs(y2 - y1)}px` });
        if (link.url) {
          anchor.href = link.url;
          anchor.target = "_blank";
          anchor.rel = "noopener noreferrer";
          anchor.className = "external";
        } else {
          anchor.href = "#";
          anchor.addEventListener("click", async (event) => {
            event.preventDefault();
            try {
              const target = typeof link.dest === "string" ? await doc.getDestination(link.dest) : link.dest;
              const index = typeof target?.[0] === "number" ? target[0] : await doc.getPageIndex(target[0]);
              splitScrollTo(index + 1);
            } catch {}
          });
        }
        return anchor;
      }),
    );
  } catch (error) {
    if (!vigente()) return;
    control.tarea = control.texto = null;
    if (error?.name !== "RenderingCancelledException") console.warn("No se pudo dibujar la página en la vista dividida", error);
  }
}
function unloadSplitSlot(slot) {
  const control = split.dibujos.get(slot);
  if (!control) return;
  split.dibujos.delete(slot);
  control.tarea?.cancel();
  control.texto?.cancel();
  const canvas = slot.querySelector("canvas");
  canvas.width = 0;
  canvas.height = 0;
  slot.querySelector(".textLayer").replaceChildren();
  slot.querySelector(".link-layer").replaceChildren();
}
function splitCurrentPage() {
  const scroller = $("splitScroll");
  const slots = $("splitPages").children;
  if (!slots.length) return split.destino;
  const probe = scroller.scrollTop + scroller.clientHeight * 0.35;
  let lo = 0,
    hi = slots.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (slots[mid].offsetTop + slots[mid].offsetHeight < probe) lo = mid + 1;
    else hi = mid;
  }
  return lo + 1;
}
function splitScrollTo(page, smooth = true) {
  const slot = $("splitPages").children[Math.max(1, Math.min(page, $("splitPages").children.length)) - 1];
  if (!slot) return;
  $("splitScroll").scrollTo({ top: slot.offsetTop - 10, behavior: smooth ? "smooth" : "auto" });
  $("splitPage").value = page;
}
function bindSplitView() {
  setIcon("splitClose", "close");
  setIcon("splitPrev", "chevronLeft");
  setIcon("splitNext", "chevronRight");
  setIcon("splitZoomOut", "minus");
  setIcon("splitZoomIn", "plus");
  setIcon("splitSwap", "swap");
  $("splitClose").onclick = closeSplitView;
  $("splitSwap").onclick = swapSplitSides;
  $("splitViewBtn").onclick = () => {
    $("appearancePopover").classList.remove("open");
    toggleSplitView();
  };
  $("splitDoc").onchange = (event) => {
    const id = event.target.value;
    if (id === "__file") {
      event.target.value = split.id;
      return pickSplitFile();
    }
    loadSplitDocument(id, id === currentBook?.id ? currentPage : savedPageOf(id));
  };
  $("splitPrev").onclick = () => splitScrollTo(splitCurrentPage() - 1);
  $("splitNext").onclick = () => splitScrollTo(splitCurrentPage() + 1);
  $("splitPage").onchange = (event) => splitScrollTo(Number(event.target.value) || 1);
  const rezoom = (factor) => {
    split.zoom = Math.max(0.4, Math.min(3, split.zoom * factor));
    if (Math.abs(split.zoom - 1) < 0.04) split.zoom = 1;
    if (split.doc) {
      buildSplitPages(splitCurrentPage());
    } else {
      $("splitZoomLevel").textContent = `${Math.round(split.zoom * 100)} %`;
      const textDoc = $("splitPages").querySelector(".split-text-doc");
      if (textDoc) textDoc.style.fontSize = `${Math.round(14 * split.zoom)}px`;
    }
  };
  $("splitZoomOut").onclick = () => rezoom(1 / 1.2);
  $("splitZoomIn").onclick = () => rezoom(1.2);
  $("splitScroll").addEventListener("scroll", () => {
    if (split.frame) return;
    split.frame = requestAnimationFrame(() => {
      split.frame = 0;
      const marco = $("splitScroll").getBoundingClientRect();
      for (const [slot, control] of split.dibujos) {
        if (control.prioridad === "precarga" && visibleEnPanel(slot.getBoundingClientRect(), marco)) {
          control.prioridad = "visible";
          control.tarea?.priorizar?.();
        }
      }
      if (document.activeElement !== $("splitPage")) $("splitPage").value = splitCurrentPage();
    });
  }, { passive: true });
  attachScrollbar($("viewer"));
  attachScrollbar($("splitScroll"));
  bindPaneResizer($("splitResizer"), () => {
    if (split.doc) buildSplitPages(splitCurrentPage());
  });
  window.addEventListener("resize", () => {
    if (!splitOpen()) return;
    if (window.innerWidth < SPLIT_MIN_VIEWPORT) closeSplitView();
    else applySplitWidth();
  }, { passive: true });
}

// ---- Barras de desplazamiento propias ----
// Las del sistema (con flechas en Windows, distintas en cada navegador) se
// ocultan en el visor y en el lado derecho de la vista dividida; en su lugar
// hay una barra fina que aparece al desplazarse o al acercar el puntero, se
// ensancha al pasar por encima y se puede arrastrar o pulsar para avanzar.
function attachScrollbar(scroller) {
  if (!scroller || scroller.dataset.ownScrollbar) return;
  scroller.dataset.ownScrollbar = "1";
  scroller.classList.add("own-scroll");
  const host = scroller.offsetParent || scroller.parentElement;
  const bars = ["y", "x"].map((axis) => {
    const track = document.createElement("div");
    track.className = `own-scrollbar own-scrollbar-${axis}`;
    track.setAttribute("aria-hidden", "true");
    track.innerHTML = '<div class="own-scrollbar-thumb"></div>';
    scroller.parentElement.append(track);
    return { axis, track, thumb: track.firstChild, size: 0, travel: 0 };
  });
  let hideTimer = 0,
    frame = 0,
    drag = null;
  const show = () => {
    bars.forEach((bar) => bar.track.classList.add("is-active"));
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!drag) bars.forEach((bar) => bar.track.classList.remove("is-active"));
    }, 1100);
  };
  const layout = () => {
    frame = 0;
    const visible = scroller.offsetParent !== null && scroller.getClientRects().length > 0;
    const top = scroller.offsetTop,
      left = scroller.offsetLeft,
      width = scroller.clientWidth,
      height = scroller.clientHeight;
    for (const bar of bars) {
      const vertical = bar.axis === "y";
      const content = vertical ? scroller.scrollHeight : scroller.scrollWidth;
      const view = vertical ? height : width;
      const overflow = visible && content > view + 2;
      bar.track.hidden = !overflow;
      if (!overflow) continue;
      const inset = 4;
      const length = view - inset * 2 - (vertical ? 0 : 14);
      bar.size = Math.max(36, Math.round((length * view) / content));
      bar.travel = Math.max(1, length - bar.size);
      const position = vertical ? scroller.scrollTop / (content - view) : scroller.scrollLeft / (content - view);
      const offset = Math.round(bar.travel * Math.max(0, Math.min(1, position)));
      if (vertical) {
        Object.assign(bar.track.style, { top: `${top + inset}px`, left: `${left + width - 14}px`, height: `${length}px`, width: "" });
        Object.assign(bar.thumb.style, { height: `${bar.size}px`, transform: `translateY(${offset}px)`, width: "" });
      } else {
        Object.assign(bar.track.style, { top: `${top + height - 14}px`, left: `${left + inset}px`, width: `${length}px`, height: "" });
        Object.assign(bar.thumb.style, { width: `${bar.size}px`, transform: `translateX(${offset}px)`, height: "" });
      }
    }
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(layout);
  };
  scroller.addEventListener("scroll", () => {
    schedule();
    show();
  }, { passive: true });
  new ResizeObserver(schedule).observe(scroller);
  const contentObserver = new ResizeObserver(schedule);
  const observeChildren = () => [...scroller.children].forEach((child) => contentObserver.observe(child));
  observeChildren();
  new MutationObserver(() => {
    observeChildren();
    schedule();
  }).observe(scroller, { childList: true });
  if (host) new ResizeObserver(schedule).observe(host);
  window.addEventListener("resize", schedule, { passive: true });
  document.addEventListener("transitionend", schedule, { passive: true });
  scroller.addEventListener("pointermove", (event) => {
    if (event.pointerType !== "mouse") return;
    const rect = scroller.getBoundingClientRect();
    if (rect.right - event.clientX < 24 || rect.bottom - event.clientY < 24) show();
  }, { passive: true });
  for (const bar of bars) {
    const vertical = bar.axis === "y";
    bar.track.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const content = vertical ? scroller.scrollHeight - scroller.clientHeight : scroller.scrollWidth - scroller.clientWidth;
      if (event.target === bar.thumb) {
        drag = { bar, id: event.pointerId, start: vertical ? event.clientY : event.clientX, origin: vertical ? scroller.scrollTop : scroller.scrollLeft, ratio: content / bar.travel };
        bar.track.setPointerCapture(event.pointerId);
        bar.track.classList.add("is-dragging");
      } else {
        // Pulsar en la pista avanza (o retrocede) una pantalla.
        const thumbRect = bar.thumb.getBoundingClientRect();
        const before = vertical ? event.clientY < thumbRect.top : event.clientX < thumbRect.left;
        const page = (vertical ? scroller.clientHeight : scroller.clientWidth) * 0.9 * (before ? -1 : 1);
        scroller.scrollBy({ [vertical ? "top" : "left"]: page, behavior: "smooth" });
      }
      show();
    });
    bar.track.addEventListener("pointermove", (event) => {
      if (!drag || drag.bar !== bar || drag.id !== event.pointerId) return;
      const delta = ((vertical ? event.clientY : event.clientX) - drag.start) * drag.ratio;
      if (vertical) scroller.scrollTop = drag.origin + delta;
      else scroller.scrollLeft = drag.origin + delta;
    });
    const end = (event) => {
      if (!drag || drag.bar !== bar || drag.id !== event.pointerId) return;
      drag = null;
      bar.track.classList.remove("is-dragging");
      show();
    };
    bar.track.addEventListener("pointerup", end);
    bar.track.addEventListener("pointercancel", end);
    bar.track.addEventListener("pointerenter", show);
  }
  schedule();
}

// Arrastrar el borde izquierdo de un panel lateral (vista dividida o pizarra)
// cambia su ancho; ambos comparten el mismo ancho guardado.
// Con el dedo, el ratón o el lápiz; doble toque (o doble clic) lo deja al
// 50 %, y con el teclado se mueve con las flechas.
function bindPaneResizer(resizer, onDone) {
  let drag = null;
  let lastTap = 0;
  resizer.tabIndex = 0;
  resizer.innerHTML = '<span class="split-grip" aria-hidden="true"></span>';
  const done = () => {
    scheduleLayoutRefit();
    onDone?.();
  };
  const currentWidth = () => parseInt(getComputedStyle(document.body).getPropertyValue("--split-w"), 10) || 0;
  const half = () => (document.querySelector(".main").getBoundingClientRect().width - dockWidth()) / 2;
  // `lastTap`: el último toque sin arrastre (el final de un arrastre no cuenta
  // como primer toque de un doble toque).
  resizer.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    if (lastTap && Date.now() - lastTap.time < 350 && Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 16) {
      lastTap = 0;
      setSplitWidth(half());
      return done();
    }
    lastTap = 0;
    drag = { id: event.pointerId, moved: false, x: event.clientX, y: event.clientY };
    resizer.setPointerCapture(event.pointerId);
    document.body.classList.add("split-resizing");
  });
  resizer.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return;
    drag.moved = true;
    const main = document.querySelector(".main").getBoundingClientRect();
    setSplitWidth(main.right - dockWidth() - event.clientX, false);
  });
  const finish = (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const { moved, x, y } = drag;
    drag = null;
    document.body.classList.remove("split-resizing");
    if (!moved) {
      lastTap = { time: Date.now(), x, y };
      return;
    }
    setSplitWidth(currentWidth());
    done();
  };
  resizer.addEventListener("pointerup", finish);
  resizer.addEventListener("pointercancel", finish);
  resizer.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 80 : 24;
    const delta = { ArrowLeft: step, ArrowRight: -step }[event.key];
    if (event.key === "Enter" || event.key === " ") setSplitWidth(half());
    else if (delta) setSplitWidth(currentWidth() + delta);
    else return;
    event.preventDefault();
    done();
  });
}

// ---- Pizarra ----
// Panel junto al documento para escribir a mano (una pizarra por documento).
// Como en las notas, las coordenadas se guardan divididas por el ancho y `h` es
// alto/ancho. El lienzo solo cubre la zona visible y se redibuja al desplazarse,
// así la pizarra puede crecer hacia abajo sin gastar memoria de más.
const BOARD_COLORS = {
  dark: { yellow: "#ffd54a", white: "#f3f4f6", cyan: "#5cc8ff", pink: "#ff7eb3", green: "#7ddc8c" },
  light: { yellow: "#b77900", white: "#1f2328", cyan: "#1f6fd1", pink: "#cc2f6c", green: "#1f8a4c" },
};
const BOARD_BACKGROUNDS = { dark: "#16181d", light: "#fbfaf6" };
const BOARD_GRIDS = { none: "Liso", dots: "Puntos", lines: "Rayado", grid: "Cuadrícula" };
const BOARD_WIDTHS = { fine: 1.5, medium: 2.6, thick: 4.6 };
const board = { data: null, undo: [], redo: [], stroke: null, strokePointer: null, penDown: null, erasing: null, pan: null, drag: null, frame: 0, selected: null, images: new Map(), inverted: new Map(), bounds: new WeakMap(), liveCtx: null };
const boardTool = { mode: "pen", color: "yellow", width: "medium", ...getJSON("paper.board-tool", {}) };
function boardOpen() {
  return document.body.classList.contains("board-open");
}
function emptyBoard() {
  return { v: 1, bg: "dark", grid: "dots", h: 1.4, strokes: [], items: [] };
}
function boardStorageKey() {
  return currentBook ? key(currentBook.id, "board") : "";
}
function loadBoardData() {
  const stored = currentBook ? getJSON(boardStorageKey(), null) : null;
  const data = { ...emptyBoard(), ...(stored && typeof stored === "object" ? stored : {}) };
  data.strokes = Array.isArray(data.strokes) ? data.strokes.filter((stroke) => Array.isArray(stroke?.p) && stroke.p.length) : [];
  data.items = Array.isArray(data.items) ? data.items.filter((item) => item?.type === "image" && typeof item.src === "string") : [];
  if (!BOARD_BACKGROUNDS[data.bg]) data.bg = "dark";
  if (!BOARD_GRIDS[data.grid]) data.grid = "dots";
  board.data = data;
  board.undo = [];
  board.redo = [];
  board.selected = null;
}
// Guardar serializa la pizarra entera (imágenes incluidas): se agrupa en una
// escritura diferida para no bloquear el lápiz al terminar cada trazo.
let boardSaveTimer = 0;
let boardSavePending = null;
function saveBoard() {
  if (!board.data || !currentBook) return;
  boardSavePending = { key: boardStorageKey(), data: board.data };
  clearTimeout(boardSaveTimer);
  boardSaveTimer = setTimeout(() => flushBoardSave({ idle: true }), 400);
}
function flushBoardSave({ idle = false } = {}) {
  clearTimeout(boardSaveTimer);
  // Nunca en mitad de un trazo: se espera a que el lápiz se levante.
  if (idle && board.stroke && boardSavePending) {
    boardSaveTimer = setTimeout(() => flushBoardSave({ idle: true }), 250);
    return;
  }
  const pending = boardSavePending;
  boardSavePending = null;
  if (!pending) return;
  setJSON(pending.key, pending.data);
  // Siguiendo la lectura, el estado muestra la página (más útil que «Guardado»).
  const status = $("boardStatus");
  if (status && !boardFollowOn()) status.textContent = "Guardado";
}
// Copia para deshacer sin serializar: los trazos no cambian una vez hechos
// (se comparten) y las imágenes, que sí se mueven, se copian por encima.
function boardSnapshot(data = board.data) {
  return { ...data, strokes: data.strokes.slice(), items: data.items.map((item) => ({ ...item })) };
}
function pushBoardUndo(snapshot = boardSnapshot()) {
  board.undo.push(snapshot);
  if (board.undo.length > 60) board.undo.shift();
  board.redo = [];
  updateBoardUndoButtons();
}
// Solo los botones de deshacer y rehacer: reconstruir la barra entera en cada
// trazo costaba varios milisegundos justo al levantar el lápiz.
function updateBoardUndoButtons() {
  const tools = $("boardTools");
  const undo = tools?.querySelector("[data-board-undo]");
  if (!undo) return renderBoardTools();
  undo.disabled = !board.undo.length;
  tools.querySelector("[data-board-redo]").disabled = !board.redo.length;
}
// Aplica un cambio con deshacer, lo guarda y redibuja.
function commitBoard(change) {
  pushBoardUndo();
  change(board.data);
  saveBoard();
  refreshBoardHeight();
  paintBoard();
  renderBoardLinks();
}
function undoBoard(redo = false) {
  const from = redo ? board.redo : board.undo;
  const to = redo ? board.undo : board.redo;
  if (!from.length) return toast(redo ? "Nada que rehacer" : "Nada que deshacer en la pizarra");
  to.push(boardSnapshot());
  board.data = from.pop();
  board.selected = null;
  saveBoard();
  refreshBoardHeight();
  paintBoard();
  renderBoardLinks();
  renderBoardTools();
}
// Parte más baja con contenido, en unidades de ancho.
function boardContentBottom() {
  let bottom = 0;
  for (const stroke of board.data?.strokes || []) bottom = Math.max(bottom, strokeBounds(stroke)[1]);
  for (const item of board.data?.items || []) bottom = Math.max(bottom, item.y + item.h);
  return bottom;
}
function strokeBounds(stroke) {
  let bounds = board.bounds.get(stroke);
  if (!bounds) {
    let min = Infinity;
    let max = -Infinity;
    for (const point of stroke.p) {
      min = Math.min(min, point[1]);
      max = Math.max(max, point[1]);
    }
    bounds = [min, max];
    board.bounds.set(stroke, bounds);
  }
  return bounds;
}
// La pizarra siempre deja al menos media pantalla libre bajo lo escrito.
function refreshBoardHeight() {
  const scroll = $("boardScroll");
  if (!board.data || !scroll) return;
  const width = Math.max(1, scroll.clientWidth);
  const view = scroll.clientHeight / width;
  board.data.h = Math.max(board.data.h || 0, view, boardContentBottom() + view * 0.6);
  $("boardSpacer").style.height = `${Math.max(0, Math.round(board.data.h * width - scroll.clientHeight))}px`;
}
// Versión para fondo oscuro, calculada una sola vez: invierte la luminosidad
// conservando el tono (lo negro pasa a claro sin cambiar de color lo rojo).
function invertedBoardImage(src, image) {
  let canvas = board.inverted.get(src);
  if (canvas) return canvas;
  canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  try {
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = pixels.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const shift = 255 - Math.max(r, g, b) - Math.min(r, g, b);
      d[i] = (r + shift) * 0.92;
      d[i + 1] = (g + shift) * 0.92;
      d[i + 2] = (b + shift) * 0.92;
    }
    ctx.putImageData(pixels, 0, 0);
  } catch {}
  board.inverted.set(src, canvas);
  return canvas;
}
function boardImage(src) {
  let image = board.images.get(src);
  if (!image) {
    image = new Image();
    image.onload = () => schedulePaintBoard();
    image.src = src;
    board.images.set(src, image);
  }
  return image;
}
function drawBoardGrid(ctx, width, height, top, data) {
  if (data.grid === "none") return;
  const step = width / 22;
  ctx.save();
  ctx.fillStyle = ctx.strokeStyle = data.bg === "dark" ? "rgba(255,255,255,.13)" : "rgba(40,50,70,.14)";
  ctx.lineWidth = 1;
  const first = Math.ceil(top / step) * step - top;
  if (data.grid === "dots") {
    for (let y = first; y < height; y += step) for (let x = step / 2; x < width; x += step) ctx.fillRect(x - 1, y - 1, 2, 2);
  } else {
    ctx.beginPath();
    for (let y = first; y < height; y += step) {
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(width, Math.round(y) + 0.5);
    }
    if (data.grid === "grid") for (let x = step / 2; x < width; x += step) {
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, height);
    }
    ctx.stroke();
  }
  ctx.restore();
}
function drawBoardContent(ctx, data, width, top, height, { live = null, selected = null, badges = null, labels = false } = {}) {
  const palette = BOARD_COLORS[data.bg];
  ctx.save();
  ctx.translate(0, -top);
  for (const item of data.items) {
    const image = boardImage(item.src);
    const source = image.complete && image.naturalWidth ? (data.bg === "dark" ? invertedBoardImage(item.src, image) : image) : null;
    if (source) {
      // Los recortes se funden con el fondo: sobre oscuro van invertidos (tinta
      // clara) y el papel blanco deja ver la cuadrícula en ambos fondos.
      ctx.save();
      ctx.globalCompositeOperation = data.bg === "dark" ? "lighten" : "multiply";
      ctx.drawImage(source, item.x * width, item.y * width, item.w * width, item.h * width);
      ctx.restore();
    }
    if (item.source && badges) {
      // Pastilla «p. N ↗» en la esquina: lleva a la zona original del PDF.
      const label = `p. ${item.source.page} ↗`;
      ctx.save();
      ctx.font = "600 12px -apple-system, BlinkMacSystemFont, sans-serif";
      const bw = ctx.measureText(label).width + 16,
        bh = 22;
      const bx = Math.min((item.x + item.w) * width - bw - 4, width - bw - 6),
        by = item.y * width + 4;
      ctx.fillStyle = "#3b7cff";
      ctx.beginPath();
      ctx.roundRect?.(bx, by, bw, bh, 11) ?? ctx.rect(bx, by, bw, bh);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.textBaseline = "middle";
      ctx.fillText(label, bx + 8, by + bh / 2 + 0.5);
      ctx.restore();
      badges.push({ item, x: bx, y: by, w: bw, h: bh });
    }
    if (item.id === selected) {
      ctx.save();
      ctx.strokeStyle = "#3b7cff";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(item.x * width - 3, item.y * width - 3, item.w * width + 6, item.h * width + 6);
      ctx.setLineDash([]);
      ctx.fillStyle = "#3b7cff";
      ctx.fillRect((item.x + item.w) * width - 6, (item.y + item.h) * width - 6, 12, 12);
      ctx.restore();
    }
  }
  const from = top / width,
    to = (top + height) / width;
  if (labels) drawBoardPageLabels(ctx, data, width, from, to);
  for (const stroke of live ? [...data.strokes, live] : data.strokes) {
    const [min, max] = stroke === live ? [-Infinity, Infinity] : strokeBounds(stroke);
    if (max < from - 0.05 || min > to + 0.05) continue;
    drawInkStroke(ctx, { ...stroke, c: palette[stroke.c] || stroke.c }, width);
  }
  ctx.restore();
}
// Capa del trazo en curso: se redibuja solo ese trazo en cada movimiento del
// lápiz (el resto de la pizarra no se toca), más los puntos que el navegador
// predice para compensar la latencia de la pantalla.
function paintBoardLive(predicted = null) {
  const live = $("boardLive");
  const scroll = $("boardScroll");
  if (!live || !scroll || !board.data) return;
  board.liveCtx ||= live.getContext("2d", { desynchronized: true }) || live.getContext("2d");
  const ctx = board.liveCtx;
  const width = scroll.clientWidth,
    dpr = live.width / Math.max(1, width);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, live.width, live.height);
  if (!board.stroke) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, -scroll.scrollTop * dpr);
  const stroke = predicted?.length ? { ...board.stroke, p: board.stroke.p.concat(predicted) } : board.stroke;
  drawInkStroke(ctx, { ...stroke, c: BOARD_COLORS[board.data.bg][stroke.c] || stroke.c }, width);
}
// Al terminar un trazo se pinta solo ese trazo sobre el fondo, sin redibujar
// la pizarra entera.
function stampBoardStroke(stroke) {
  const canvas = $("boardCanvas");
  const scroll = $("boardScroll");
  const width = scroll.clientWidth,
    dpr = canvas.width / Math.max(1, width);
  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, -scroll.scrollTop * dpr);
  drawInkStroke(ctx, { ...stroke, c: BOARD_COLORS[board.data.bg][stroke.c] || stroke.c }, width);
  ctx.restore();
}
function schedulePaintBoard() {
  if (!board.frame) board.frame = requestAnimationFrame(paintBoard);
}
function paintBoard() {
  cancelAnimationFrame(board.frame);
  board.frame = 0;
  const data = board.data;
  const scroll = $("boardScroll");
  if (!data || !boardOpen() || !scroll) return;
  const canvas = $("boardCanvas");
  const width = scroll.clientWidth,
    height = scroll.clientHeight,
    dpr = Math.min(window.devicePixelRatio || 1, 3);
  if (!width || !height) return;
  for (const layer of [canvas, $("boardLive")]) {
    if (layer.width !== Math.round(width * dpr) || layer.height !== Math.round(height * dpr)) {
      layer.width = Math.round(width * dpr);
      layer.height = Math.round(height * dpr);
      layer.style.width = `${width}px`;
      layer.style.height = `${height}px`;
    }
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = BOARD_BACKGROUNDS[data.bg];
  ctx.fillRect(0, 0, width, height);
  drawBoardGrid(ctx, width, height, scroll.scrollTop, data);
  board.badges = [];
  drawBoardContent(ctx, data, width, scroll.scrollTop, height, { selected: board.selected, badges: board.badges, labels: boardFollowOn() });
  paintBoardLive();
  $("boardPane").dataset.bg = data.bg;
  $("boardEmpty").hidden = Boolean(data.strokes.length || data.items.length || board.stroke);
}
function renderBoardTools() {
  const tools = $("boardTools");
  if (!tools || !board.data) return;
  const palette = BOARD_COLORS[board.data.bg];
  const button = (attrs, icon, title, pressed = null) =>
    `<button type="button" class="btn icon" ${attrs} title="${title}" aria-label="${title}"${pressed === null ? "" : ` aria-pressed="${pressed}"`}>${iconSvg(icon)}</button>`;
  tools.innerHTML = `<div class="bd-group">${button("data-board-penonly", "hand", boardPenOnly() ? "Solo lápiz: el dedo desplaza y la palma no escribe (pulsa para dibujar también con el dedo)" : "Dibujas también con el dedo (pulsa para usar solo el lápiz)", boardPenOnly())}${button('data-board-mode="pen"', "pen", "Lápiz", boardTool.mode === "pen")}${button('data-board-mode="eraser"', "eraser", "Goma (borra trazos enteros)", boardTool.mode === "eraser")}${button(
    'data-board-mode="move"',
    "cursor",
    "Mover y ajustar imágenes",
    boardTool.mode === "move",
  )}</div><div class="bd-group bd-colors">${Object.keys(palette)
    .map((name) => `<button type="button" class="bd-swatch" data-board-color="${name}" style="--swatch:${palette[name]}" aria-pressed="${boardTool.color === name}" title="Color" aria-label="Color ${name}"></button>`)
    .join("")}</div><div class="bd-group">${Object.keys(BOARD_WIDTHS)
    .map((name) => `<button type="button" class="bd-width" data-board-width="${name}" aria-pressed="${boardTool.width === name}" title="Grosor" aria-label="Grosor ${name}"><i style="--size:${BOARD_WIDTHS[name] * 1.6 + 1}px"></i></button>`)
    .join("")}</div><div class="bd-group">${button("data-board-undo", "back", "Deshacer (Ctrl+Z)")}${button("data-board-redo", "forward", "Rehacer (Ctrl+Shift+Z)")}${
    board.selected ? button("data-board-delete", "trash", "Quitar la imagen seleccionada (Supr)") : ""
  }</div><div class="bd-group">${button("data-board-follow", "link", boardFollowOn() ? "Dejar de seguir la lectura" : "Seguir la lectura: mostrar los apuntes de la página que lees", boardFollowOn())}${button("data-board-crop", "crop", "Recortar una zona del PDF y pegarla aquí")}<select class="bd-select" data-board-grid aria-label="Fondo">${Object.entries(BOARD_GRIDS)
    .map(([id, label]) => `<option value="${id}" ${board.data.grid === id ? "selected" : ""}>${label}</option>`)
    .join("")}</select>${button("data-board-bg", board.data.bg === "dark" ? "sun" : "moon", board.data.bg === "dark" ? "Fondo claro" : "Fondo oscuro")}${button("data-board-export", "download", "Guardar como imagen PNG")}${button(
    "data-board-clear",
    "trash",
    "Borrar la pizarra",
  )}</div><span class="bd-status" id="boardStatus"></span>${button("data-board-close", "close", "Cerrar la pizarra (W)")}`;
  tools.querySelector("[data-board-undo]").disabled = !board.undo.length;
  tools.querySelector("[data-board-redo]").disabled = !board.redo.length;
  $("boardLive").dataset.mode = boardTool.mode;
}
function setBoardTool(patch) {
  Object.assign(boardTool, patch);
  setJSON("paper.board-tool", boardTool);
  if (patch.mode && patch.mode !== "move") board.selected = null;
  renderBoardTools();
  paintBoard();
}
function openBoard() {
  if (!currentBook) return toast("Abre un documento primero");
  if (splitOpen()) closeSplitView();
  document.body.classList.add("board-open");
  $("boardPane").hidden = false;
  $("boardBtn")?.setAttribute("aria-pressed", "true");
  syncDock();
  applySplitWidth();
  scheduleLayoutRefit();
  if (!board.data) loadBoardData();
  renderBoardTools();
  refreshBoardHeight();
  paintBoard();
}
function closeBoard() {
  document.body.classList.remove("board-open");
  $("boardPane").hidden = true;
  $("boardBtn")?.setAttribute("aria-pressed", "false");
  board.stroke = null;
  board.selected = null;
  syncDock();
  scheduleLayoutRefit();
}
function toggleBoard() {
  boardOpen() ? closeBoard() : openBoard();
}
function boardLoadDocument() {
  roomLoadDocument();
  flushBoardSave();
  board.data = null;
  board.images.clear();
  board.inverted.clear();
  // Se carga siempre: las zonas del PDF enlazadas a la pizarra se marcan
  // aunque la pizarra esté cerrada.
  if (currentBook) loadBoardData();
  renderBoardLinks();
  if (!boardOpen()) return;
  if (!currentBook) return closeBoard();
  $("boardScroll").scrollTop = 0;
  renderBoardTools();
  refreshBoardHeight();
  paintBoard();
}
// Pega una imagen (un recorte del PDF o una imagen del portapapeles) en la
// parte visible de la pizarra, debajo de lo que ya haya en pantalla.
// Cada fuente es una imagen o { src, page, rect } si viene de un recorte del
// PDF: entonces la imagen queda enlazada a su zona de origen.
async function insertBoardImages(sources) {
  if (!sources.length) return;
  if (!boardOpen()) openBoard();
  const scroll = $("boardScroll");
  const width = scroll.clientWidth;
  const loaded = await Promise.all(
    sources.map(
      (source) =>
        new Promise((resolve) => {
          const src = typeof source === "string" ? source : source.src;
          const origin = typeof source === "string" || !source.page ? null : { page: source.page, rect: source.rect };
          const image = new Image();
          image.onload = () => resolve({ src, image, origin });
          image.onerror = () => resolve(null);
          image.src = src;
        }),
    ),
  );
  let y = scroll.scrollTop / width + 0.04;
  const items = [];
  for (const entry of loaded.filter(Boolean)) {
    board.images.set(entry.src, entry.image);
    const w = Math.min(0.9, Math.max(0.45, entry.image.naturalWidth / width));
    const h = (w * entry.image.naturalHeight) / entry.image.naturalWidth;
    items.push({ id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`, type: "image", src: entry.src, x: 0.05, y, w, h, ...(entry.origin ? { source: entry.origin } : {}), ...(pdfDoc ? { pg: entry.origin?.page || currentPage } : {}) });
    y += h + 0.03;
  }
  if (!items.length) return toast("No se pudo pegar la imagen");
  commitBoard((data) => data.items.push(...items));
  board.selected = items.at(-1).id;
  setBoardTool({ mode: "move" });
  toast(items.length > 1 ? `${items.length} recortes pegados en la pizarra` : "Recorte pegado en la pizarra");
}
function boardHasContent() {
  return Boolean(board.data && (board.data.strokes.length || board.data.items.length));
}
async function exportBoardPng() {
  if (!boardHasContent()) return toast("La pizarra está vacía");
  const canvas = await renderBoardCanvas(1400);
  canvas.toBlob((blob) => {
    if (!blob) return toast("No se pudo crear la imagen");
    downloadBlob(`${(currentBook?.name || "documento").replace(/\.(pdf|md|markdown|epub|html?|xhtml)$/i, "")}-pizarra.png`, blob);
  }, "image/png");
}
// La pizarra entera dibujada en un lienzo del ancho pedido.
async function renderBoardCanvas(width, minHeight = 0) {
  const data = board.data;
  const height = Math.max(minHeight, Math.min(20000, Math.round((boardContentBottom() + 0.06) * width)));
  await Promise.all(
    data.items.map((item) => {
      const image = boardImage(item.src);
      return image.complete ? null : new Promise((resolve) => image.addEventListener("load", resolve, { once: true }));
    }),
  );
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = BOARD_BACKGROUNDS[data.bg];
  ctx.fillRect(0, 0, width, height);
  drawBoardGrid(ctx, width, height, 0, data);
  drawBoardContent(ctx, data, width, 0, height);
  return canvas;
}
function boardItemAt(point) {
  for (let index = board.data.items.length - 1; index >= 0; index--) {
    const item = board.data.items[index];
    if (point[0] >= item.x && point[0] <= item.x + item.w && point[1] >= item.y && point[1] <= item.y + item.h) return item;
  }
  return null;
}
function bindBoard() {
  // La barra Ink se centra sobre el PDF, no sobre toda la ventana: con la
  // pizarra abierta tapaba sus herramientas.
  new ResizeObserver(() => {
    const width = boardOpen() ? $("boardPane").getBoundingClientRect().width : 0;
    document.documentElement.style.setProperty("--board-w", `${Math.round(width)}px`);
  }).observe($("boardPane"));
  const pane = $("boardPane"),
    scroll = $("boardScroll"),
    canvas = $("boardCanvas");
  const pointFrom = (event) => {
    const box = canvas.getBoundingClientRect();
    const width = scroll.clientWidth;
    const pressure = event.pointerType === "pen" && event.pressure > 0 ? Math.round(event.pressure * 100) / 100 : 0;
    return [Math.round(((event.clientX - box.left) / width) * 10000) / 10000, Math.round(((event.clientY - box.top + scroll.scrollTop) / width) * 10000) / 10000, pressure];
  };
  const live = $("boardLive");
  const eraseAt = (point) => {
    const radius = 10 / scroll.clientWidth;
    const before = board.data.strokes.length;
    const kept = board.data.strokes.filter((stroke) => !stroke.p.some((p) => Math.hypot(p[0] - point[0], p[1] - point[1]) < radius + (stroke.w / NOTE_INK_REF_WIDTH) / 2));
    if (kept.length === before) return;
    board.erasing.from ||= boardSnapshot();
    board.data.strokes = kept;
  };
  // Rechazo de la palma. Con «Solo lápiz» (se activa solo al usar un lápiz),
  // el dedo desplaza y nunca dibuja; mientras el lápiz toca la pantalla se
  // ignora cualquier otro contacto, y los contactos anchos (la mano) nunca
  // cuentan.
  const isPalm = (event) => event.pointerType === "touch" && (event.width > 42 || event.height > 42);
  const cancelPan = () => {
    if (!board.pan) return;
    // La palma se apoyó un instante antes que el lápiz: se deshace ese desplazamiento.
    scroll.scrollTop = board.pan.top;
    try {
      live.releasePointerCapture(board.pan.id);
    } catch {}
    board.pan = null;
  };
  live.addEventListener("pointerdown", (event) => {
    if (event.button > 0 || !board.data) return;
    event.preventDefault();
    const touch = event.pointerType === "touch";
    if (event.pointerType === "pen") {
      const firstPen = kv.getItem("paper.board-pen-only") === null;
      registerPenInput(event);
      board.penDown = event.pointerId;
      cancelPan();
      if (firstPen) renderBoardTools();
    }
    if (touch) {
      if (board.penDown !== null || board.stroke || isPalm(event) || Date.now() - lastPenInput < 300) return;
      if (boardPenOnly()) {
        if (!board.pan) {
          live.setPointerCapture(event.pointerId);
          board.pan = { id: event.pointerId, y: event.clientY, top: scroll.scrollTop };
        }
        return;
      }
      if (board.pan || board.drag || board.erasing) return;
    }
    // La pastilla de un recorte enlazado lleva a su origen con cualquier herramienta.
    const box = live.getBoundingClientRect();
    const bx = event.clientX - box.left,
      by = event.clientY - box.top + scroll.scrollTop;
    const badge = (board.badges || []).find((entry) => bx >= entry.x && bx <= entry.x + entry.w && by >= entry.y && by <= entry.y + entry.h);
    if (badge) {
      goToBoardSource(badge.item);
      return;
    }
    live.setPointerCapture(event.pointerId);
    const point = pointFrom(event);
    if (boardTool.mode === "move") {
      const item = boardItemAt(point);
      const selected = board.data.items.find((entry) => entry.id === board.selected);
      const corner = selected && Math.hypot(point[0] - (selected.x + selected.w), point[1] - (selected.y + selected.h)) < 14 / scroll.clientWidth;
      const target = corner ? selected : item;
      board.selected = target?.id || null;
      board.drag = target ? { id: event.pointerId, item: target, start: point, from: { ...target }, resize: Boolean(corner), snapshot: boardSnapshot(), moved: false } : null;
      if (!target) board.pan = { id: event.pointerId, y: event.clientY, top: scroll.scrollTop };
      renderBoardTools();
      paintBoard();
      return;
    }
    if (boardTool.mode === "eraser") {
      board.erasing = { id: event.pointerId, from: null };
      eraseAt(point);
      schedulePaintBoard();
      return;
    }
    const width = scroll.clientWidth;
    // `pg`: la página que se estaba leyendo, para que la pizarra la siga.
    board.stroke = { t: "pen", c: boardTool.color, w: (BOARD_WIDTHS[boardTool.width] * NOTE_INK_REF_WIDTH) / width, p: [point], ...(pdfDoc ? { pg: currentPage } : {}) };
    board.strokePointer = event.pointerId;
    $("boardEmpty").hidden = true;
    paintBoardLive();
  });
  live.addEventListener("pointermove", (event) => {
    if (!board.data) return;
    const id = event.pointerId;
    if (board.pan?.id === id) {
      scroll.scrollTop = board.pan.top - (event.clientY - board.pan.y);
      return;
    }
    if (board.drag?.id === id) {
      const point = pointFrom(event);
      const { item, from, start } = board.drag;
      const dx = point[0] - start[0],
        dy = point[1] - start[1];
      if (board.drag.resize) {
        item.w = Math.max(0.08, from.w + dx);
        item.h = (item.w * from.h) / from.w;
      } else {
        item.x = Math.max(-item.w * 0.8, Math.min(0.95, from.x + dx));
        item.y = Math.max(0, from.y + dy);
      }
      board.drag.moved = true;
      schedulePaintBoard();
      return;
    }
    const events = event.getCoalescedEvents?.() || [];
    if (!events.length) events.push(event);
    if (board.erasing?.id === id) {
      for (const item of events) eraseAt(pointFrom(item));
      schedulePaintBoard();
      return;
    }
    if (board.strokePointer !== id || !board.stroke) return;
    const points = board.stroke.p;
    for (const item of events) {
      const point = pointFrom(item);
      const last = points[points.length - 1];
      if (Math.abs(point[0] - last[0]) + Math.abs(point[1] - last[1]) > 0.0012) points.push(point);
    }
    // Al escribir cerca del final, la pizarra crece.
    const bottom = points[points.length - 1][1];
    if (bottom > board.data.h - scroll.clientHeight / scroll.clientWidth / 3) {
      board.data.h = bottom + scroll.clientHeight / scroll.clientWidth;
      refreshBoardHeight();
    }
    // Se dibuja en el acto (sin esperar al siguiente fotograma), con la
    // predicción del navegador para el tramo que aún no ha llegado.
    const predicted = (event.getPredictedEvents?.() || []).slice(0, 2).map(pointFrom);
    paintBoardLive(predicted);
  });
  const finish = (event) => {
    const id = event.pointerId;
    if (event.pointerType === "pen" && board.penDown === id) board.penDown = null;
    try {
      if (live.hasPointerCapture(id)) live.releasePointerCapture(id);
    } catch {}
    if (board.pan?.id === id) {
      board.pan = null;
      return;
    }
    if (board.drag?.id === id) {
      if (board.drag.moved) {
        pushBoardUndo(board.drag.snapshot);
        saveBoard();
        refreshBoardHeight();
        renderBoardLinks();
      }
      board.drag = null;
      paintBoard();
      return;
    }
    if (board.erasing?.id === id) {
      if (board.erasing.from) {
        pushBoardUndo(board.erasing.from);
        saveBoard();
      }
      board.erasing = null;
      return;
    }
    if (board.strokePointer === id && board.stroke) {
      const stroke = board.stroke;
      board.stroke = null;
      board.strokePointer = null;
      pushBoardUndo();
      board.data.strokes.push(stroke);
      stampBoardStroke(stroke);
      paintBoardLive();
      saveBoard();
      if (strokeBounds(stroke)[1] > boardContentBottom() - 0.001) refreshBoardHeight();
      // Con «seguir la lectura», la etiqueta de página puede cambiar.
      if (boardFollowOn()) schedulePaintBoard();
    }
  };
  live.addEventListener("pointerup", finish);
  live.addEventListener("pointercancel", finish);
  live.addEventListener("contextmenu", (event) => event.preventDefault());
  // Al salir, la pizarra pendiente pasa a la cola y la cola se vuelca a disco.
  const saveNow = () => {
    if (!boardSavePending) return;
    flushBoardSave();
    kv.flush().catch(() => {});
  };
  window.addEventListener("pagehide", saveNow);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && saveNow());
  scroll.addEventListener("scroll", schedulePaintBoard, { passive: true });
  new ResizeObserver(() => {
    if (!boardOpen()) return;
    refreshBoardHeight();
    paintBoard();
  }).observe(scroll);
  pane.addEventListener("change", (event) => {
    if (event.target.matches("[data-board-grid]")) commitBoard((data) => (data.grid = event.target.value));
  });
  pane.addEventListener("click", (event) => {
    const target = event.target.closest("button");
    if (!target) return;
    const data = target.dataset;
    if (data.boardMode) return setBoardTool({ mode: data.boardMode });
    if (data.boardColor) return setBoardTool({ color: data.boardColor, mode: "pen" });
    if (data.boardWidth) return setBoardTool({ width: data.boardWidth, mode: "pen" });
    if (data.boardUndo !== undefined) return undoBoard();
    if (data.boardRedo !== undefined) return undoBoard(true);
    if (data.boardDelete !== undefined) return deleteBoardSelection();
    if (data.boardCrop !== undefined) {
      const areas = captureAreas();
      return areas.length ? insertBoardImages(areas.map(areaBoardSource)) : openCapture({ toBoard: true });
    }
    if (data.boardBg !== undefined) {
      commitBoard((value) => (value.bg = value.bg === "dark" ? "light" : "dark"));
      return renderBoardTools();
    }
    if (data.boardExport !== undefined) return exportBoardPng();
    if (data.boardPenonly !== undefined) {
      kv.setItem("paper.board-pen-only", boardPenOnly() ? "0" : "1");
      toast(boardPenOnly() ? "Solo lápiz: el dedo desplaza la pizarra y la mano no escribe" : "Ahora también puedes dibujar con el dedo");
      return renderBoardTools();
    }
    if (data.boardFollow !== undefined) {
      kv.setItem("paper.board-follow", boardFollowOn() ? "0" : "1");
      renderBoardTools();
      paintBoard();
      if (boardFollowOn()) followBoardToPage(currentPage, true);
      return;
    }
    if (data.boardClear !== undefined) {
      if (!board.data.strokes.length && !board.data.items.length) return;
      if (!confirm("¿Borrar todo lo escrito en la pizarra? Podrás deshacerlo mientras no cierres el documento.")) return;
      board.selected = null;
      commitBoard((value) => {
        value.strokes = [];
        value.items = [];
      });
      return renderBoardTools();
    }
    if (data.boardClose !== undefined) closeBoard();
  });
  $("boardBtn").onclick = toggleBoard;
  $("viewer").addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-board-item]");
    if (!button) return;
    event.stopPropagation();
    showBoardItem(button.dataset.boardItem);
  });
  setIcon("boardBtn", "board");
  // Ctrl+Z y Supr actúan sobre la pizarra si fue lo último que se tocó.
  document.addEventListener("pointerdown", (event) => (board.focused = Boolean(event.target.closest?.("#boardPane"))), true);
  // Pegar una imagen del portapapeles con la pizarra abierta.
  document.addEventListener("paste", (event) => {
    if (!boardOpen() || event.target.closest?.("input, textarea, [contenteditable]")) return;
    const file = [...(event.clipboardData?.files || [])].find((item) => item.type.startsWith("image/"));
    if (!file) return;
    event.preventDefault();
    const reader = new FileReader();
    reader.onload = () => insertBoardImages([reader.result]);
    reader.readAsDataURL(file);
  });
  // Pegar archivos copiados en el explorador (o un PDF desde otra app): se
  // añaden a la biblioteca, como al arrastrarlos.
  document.addEventListener("paste", (event) => {
    if (event.defaultPrevented) return;
    const files = [...(event.clipboardData?.files || [])].filter((file) => !/^(image|audio|video)\//.test(file.type));
    if (!files.length) return;
    event.preventDefault();
    addFiles(files);
  });
  bindPaneResizer($("boardResizer"), () => {
    refreshBoardHeight();
    paintBoard();
  });
}
function areaBoardSource(area) {
  return { src: area.image, page: area.page, rect: area.rect };
}
// Del recorte de la pizarra a su zona en el PDF, que parpadea al llegar.
async function goToBoardSource(item) {
  if (!item?.source || !pdfDoc) return;
  // En el móvil la pizarra ocupa toda la pantalla: se cierra para ver el PDF.
  if (window.innerWidth < 760) closeBoard();
  if (reflowMode) await setReadingMode("pdf");
  await jumpToPage(item.source.page);
  flashPdfRegion(item.source.page, item.source.rect);
}
function flashPdfRegion(page, rect, attempt = 0) {
  const host = areaHost(page);
  if (!host) {
    if (attempt < 8) setTimeout(() => flashPdfRegion(page, rect, attempt + 1), 150);
    return;
  }
  const flash = document.createElement("div");
  flash.className = "source-flash";
  Object.assign(flash.style, { left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` });
  host.append(flash);
  flash.scrollIntoView?.({ block: "center", behavior: "smooth" });
  setTimeout(() => flash.remove(), 1800);
}
// Marcas en el PDF sobre las zonas que están en la pizarra; su botón abre la
// pizarra justo en ese recorte.
function renderBoardLinks() {
  document.querySelectorAll(".board-link-mark").forEach((node) => node.remove());
  for (const item of board.data?.items || []) {
    if (!item.source?.rect) continue;
    const host = areaHost(item.source.page);
    if (!host) continue;
    const { rect } = item.source;
    const mark = document.createElement("div");
    mark.className = "board-link-mark";
    Object.assign(mark.style, { left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` });
    mark.innerHTML = `<button type="button" data-board-item="${escapeHtml(item.id)}" title="Ver en la pizarra" aria-label="Ver este fragmento en la pizarra">${iconSvg("board")}</button>`;
    host.append(mark);
  }
}
function showBoardItem(id) {
  if (!boardOpen()) openBoard();
  const item = board.data?.items.find((entry) => entry.id === id);
  if (!item) return;
  const scroll = $("boardScroll");
  scroll.scrollTop = Math.max(0, item.y * scroll.clientWidth - 40);
  board.selected = item.id;
  setBoardTool({ mode: "move" });
}
// ---- La pizarra sigue la lectura ----
// «Solo lápiz»: el dedo desplaza y no dibuja. Se activa solo al usar un lápiz.
function boardPenOnly() {
  return kv.getItem("paper.board-pen-only") === "1";
}
function boardFollowOn() {
  return kv.getItem("paper.board-follow") === "1";
}
// Primer punto (en unidades de ancho) de lo escrito o pegado para cada página.
function boardPageAnchors(data = board.data) {
  const anchors = new Map();
  const note = (page, y) => page && (!anchors.has(page) || y < anchors.get(page)) && anchors.set(page, y);
  for (const stroke of data?.strokes || []) note(stroke.pg, strokeBounds(stroke)[0]);
  for (const item of data?.items || []) note(item.pg || item.source?.page, item.y);
  return anchors;
}
function followBoardToPage(page, announce = false) {
  if (!boardOpen() || !board.data || !boardFollowOn() || board.stroke) return;
  const anchors = boardPageAnchors();
  const status = $("boardStatus");
  if (!anchors.has(page)) {
    if (status) status.textContent = `Sin apuntes de la p. ${page}`;
    // Página nueva: se deja sitio libre debajo de lo último para empezar.
    if (announce) toast(`Aún no hay apuntes de la página ${page}: lo que escribas quedará unido a ella`);
    return;
  }
  const scroll = $("boardScroll");
  scroll.scrollTo({ top: Math.max(0, anchors.get(page) * scroll.clientWidth - 36), behavior: "smooth" });
  if (status) status.textContent = `Apuntes de la p. ${page}`;
}
// Etiquetas «p. N» en el margen, donde empiezan los apuntes de cada página.
function drawBoardPageLabels(ctx, data, width, from, to) {
  ctx.save();
  ctx.font = "600 11px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textBaseline = "top";
  for (const [page, y] of boardPageAnchors(data)) {
    if (y < from - 0.05 || y > to) continue;
    const label = `p. ${page}`;
    const w = ctx.measureText(label).width + 12;
    ctx.fillStyle = page === currentPage ? "#3b7cff" : data.bg === "dark" ? "rgba(255,255,255,.14)" : "rgba(0,0,0,.08)";
    ctx.beginPath();
    ctx.roundRect?.(width - w - 8, y * width, w, 18, 9) ?? ctx.rect(width - w - 8, y * width, w, 18);
    ctx.fill();
    ctx.fillStyle = page === currentPage ? "#fff" : data.bg === "dark" ? "#c9ced8" : "#555";
    ctx.fillText(label, width - w - 2, y * width + 3.5);
  }
  ctx.restore();
}
function deleteBoardSelection() {
  if (!board.selected) return false;
  const id = board.selected;
  board.selected = null;
  commitBoard((data) => (data.items = data.items.filter((item) => item.id !== id)));
  renderBoardTools();
  return true;
}

// ---- Abrir con Paper Reader y compartir ----
// Como app instalada, Paper Reader aparece en «Abrir con» para PDFs y
// Markdown (file_handlers) y como destino al compartir en el móvil
// (share_target: el service worker guarda los archivos y redirige aquí).
function bindLaunchQueue() {
  if (!("launchQueue" in window)) return;
  window.launchQueue.setConsumer(async (params) => {
    if (!params?.files?.length) {
      // «Abrir en la app» con un enlace de «Leer juntos»: si ya estaba abierta,
      // el navegador solo la trae al frente y entrega aquí la dirección. Al
      // recargar puede repetir la última: esa ya se atendió.
      const reloaded = performance.getEntriesByType("navigation")[0]?.type === "reload" && performance.now() < 5000;
      const invite = parseRoomLink(params?.targetURL);
      if (invite && !reloaded) await joinRoom(invite);
      return;
    }
    const files = await Promise.all(params.files.map((handle) => handle.getFile().catch(() => null)));
    if (!$("libraryPanel").hidden) closeLibrary();
    await addFiles(files.filter(Boolean));
  });
}
// ---- Añadir desde un enlace ----
// Un artículo de arXiv (identificador, página o PDF) o cualquier enlace a un
// PDF. Se descarga directamente desde el dispositivo; si la web no lo permite
// (CORS), se explica cómo hacerlo a mano.
function arxivIdFrom(text) {
  const value = String(text || "").trim();
  const match =
    value.match(/arxiv\.org\/(?:abs|pdf|html)\/([a-z-]+(?:\.[A-Z]{2})?\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?/i) ||
    value.match(/^(?:arxiv:\s*)?(\d{4}\.\d{4,5})(?:v\d+)?$/i) ||
    value.match(/10\.48550\/arxiv\.(\d{4}\.\d{4,5})/i);
  return match ? match[1] : "";
}
function urlFileName(url, type) {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "");
    if (/\.(pdf|epub|md)$/i.test(last)) return last;
    if (last) return `${last}.${type === "application/epub+zip" ? "epub" : "pdf"}`;
  } catch {}
  return "documento.pdf";
}
async function importFromUrl(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  const invite = parseRoomLink(raw);
  if (invite) return (await joinRoom(invite)) || null;
  const arxiv = arxivIdFrom(raw);
  let url = arxiv ? `https://arxiv.org/pdf/${arxiv}` : raw;
  if (!arxiv && !/^https?:\/\//i.test(url)) {
    if (/^[\w-]+(\.[\w-]+)+\/\S*/.test(url)) url = `https://${url}`;
    else {
      toast("Pega un enlace a un PDF o un identificador de arXiv (p. ej. 2004.05150)", 4200);
      return null;
    }
  }
  let host = url;
  try {
    host = new URL(url).hostname;
  } catch {
    toast("Ese enlace no es válido", 3200);
    return null;
  }
  showLoader(true, "Descargando…", arxiv ? `arXiv:${arxiv}` : host);
  let blob;
  try {
    const response = await fetch(url, { redirect: "follow" });
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { code: "http" });
    blob = await response.blob();
  } catch (error) {
    showLoader(false);
    console.warn("No se pudo descargar", url, error);
    toast(error.code === "http" ? "No se pudo descargar: el enlace no responde o ya no existe" : "Esa web no deja descargar el PDF desde la app. Ábrelo en el navegador y compártelo o descárgalo y añádelo.", 5200);
    return null;
  }
  const head = new Uint8Array(await blob.slice(0, 5).arrayBuffer());
  const isPdf = String.fromCharCode(...head) === "%PDF-";
  const isEpub = head[0] === 0x50 && head[1] === 0x4b && /epub/i.test(blob.type || url);
  if (!isPdf && !isEpub) {
    showLoader(false);
    toast("Ese enlace no lleva a un PDF sino a una página web. Busca el enlace de descarga del PDF.", 5200);
    return null;
  }
  // Título y autores: los de arXiv llegan por su DOI (DataCite, sin enviar
  // nada más que el identificador).
  let meta = null;
  if (arxiv) {
    try {
      const response = await fetch(`https://doi.org/10.48550/arXiv.${arxiv}`, { headers: { Accept: "application/vnd.citationstyles.csl+json" } });
      if (response.ok) meta = { ...metaFromCsl(await response.json()), arxiv, enriched: true };
    } catch {}
  }
  const type = isPdf ? "application/pdf" : "application/epub+zip";
  const title = meta?.title ? meta.title.replace(/[\\/:*?"<>|\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 140) : "";
  const name = title ? `${title}.${isPdf ? "pdf" : "epub"}` : arxiv ? `arXiv ${arxiv}.pdf` : urlFileName(url, type);
  showLoader(false);
  const id = await addFile(new File([blob], name, { type }));
  if (id) {
    if (meta) setJSON(key(id, "citation"), meta);
    kv.setItem(key(id, "source-url"), arxiv ? `https://arxiv.org/abs/${arxiv}` : url);
  }
  return id;
}
function openLinkImport() {
  const form = $("libraryLinkForm");
  form.hidden = false;
  $("libraryLinkInput").value = "";
  $("libraryLinkInput").focus();
}
function bindLinkImport() {
  $("libraryLinkForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const value = $("libraryLinkInput").value;
    if (!value.trim()) return;
    $("libraryLinkForm").hidden = true;
    if (await importFromUrl(value)) closeLibrary();
  });
  $("libraryLinkInput").addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      $("libraryLinkForm").hidden = true;
    }
  });
  // Pegar un enlace con la biblioteca abierta (o sin documento) lo añade.
  document.addEventListener("paste", async (event) => {
    if (event.target.closest?.("input, textarea, [contenteditable]") || (currentBook && $("libraryPanel").hidden) || !$("palette").hidden) return;
    const text = event.clipboardData?.getData("text") || "";
    if (!/^\s*(https?:\/\/\S+|arxiv:\s*\d{4}\.\d{4,5}|\d{4}\.\d{4,5}(v\d+)?)\s*$/i.test(text)) return;
    event.preventDefault();
    if (await importFromUrl(text)) closeLibrary();
  });
}
async function consumeSharedFiles() {
  const params = new URLSearchParams(location.search);
  if (!params.has("shared")) return;
  history.replaceState(null, "", location.pathname);
  if (!("caches" in window)) return;
  try {
    const cache = await caches.open("paper-share");
    const files = [];
    const links = [];
    for (const request of await cache.keys()) {
      const response = await cache.match(request);
      if (response?.headers.get("X-Shared-Url")) links.push(decodeURIComponent(response.headers.get("X-Shared-Url")));
      else if (response) {
        const blob = await response.blob();
        files.push(new File([blob], decodeURIComponent(response.headers.get("X-File-Name") || "documento.pdf"), { type: blob.type || "application/pdf" }));
      }
      await cache.delete(request);
    }
    if (files.length) await addFiles(files);
    else if (links.length) await importFromUrl(links[0]);
    else toast("No llegó ningún PDF compartido");
  } catch (error) {
    console.error("No se pudieron recibir los archivos compartidos", error);
    toast("No se pudieron recibir los archivos compartidos");
  }
}

// ---- Sin márgenes ----
// Se mide dónde está de verdad el contenido (una miniatura de la página y sus
// píxeles no blancos) y el zoom «Sin márgenes» hace que ese bloque llene el
// ancho. Con los márgenes de un artículo, en un móvil es letra bastante mayor.
const contentBoxCache = new Map();
async function pageContentBox(pageNumber) {
  const cacheKey = `${currentBook?.id}:${pageNumber}:${rotation}`;
  if (contentBoxCache.has(cacheKey)) return contentBoxCache.get(cacheKey);
  const page = await getCachedPage(pageNumber);
  const base = page.getViewport({ scale: 1, rotation });
  const viewport = page.getViewport({ scale: 240 / base.width, rotation });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport }).promise;
  const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
  const cols = new Uint16Array(width),
    rows = new Uint16Array(height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11 < 228) {
        cols[x]++;
        rows[y]++;
      }
    }
  }
  // Dos píxeles oscuros como mínimo: una mota de escaneo no cuenta.
  const first = (counts) => counts.findIndex((value) => value >= 2);
  const last = (counts) => counts.length - 1 - [...counts].reverse().findIndex((value) => value >= 2);
  const x0 = first(cols),
    y0 = first(rows);
  let box = { x: 0, y: 0, w: 1, h: 1 };
  if (x0 >= 0 && y0 >= 0) {
    const pad = 0.015;
    const x = Math.max(0, x0 / width - pad),
      y = Math.max(0, y0 / height - pad);
    box = { x, y, w: Math.min(1, (last(cols) + 1) / width + pad) - x, h: Math.min(1, (last(rows) + 1) / height + pad) - y };
  }
  touchCache(contentBoxCache, cacheKey, box, 300);
  return box;
}
// Unión con las páginas vecinas: el encuadre no salta de una página a otra
// aunque una tenga una figura algo más ancha.
async function cropBox(pageNumber = currentPage) {
  const pages = [pageNumber, pageNumber + 1, pageNumber - 1].filter((p) => p >= 1 && p <= pdfDoc.numPages);
  const boxes = await Promise.all(pages.map((p) => pageContentBox(p).catch(() => ({ x: 0, y: 0, w: 1, h: 1 }))));
  const x = Math.min(...boxes.map((b) => b.x)),
    y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}
// Desplaza la vista para que el contenido empiece en el borde izquierdo (y,
// al cambiar de página, en el borde superior).
async function alignCropScroll(resetTop = false) {
  if (zoomMode !== "crop" || reflowMode || !pdfDoc) return;
  const page = currentPage;
  const box = await cropBox(page);
  if (zoomMode !== "crop" || page !== currentPage) return;
  const viewer = $("viewer");
  const target = viewMode === "continuous" ? $("continuousView").children[page - 1] : $("canvasWrap");
  if (!target) return;
  const r = target.getBoundingClientRect(),
    v = viewer.getBoundingClientRect();
  const style = getComputedStyle(viewer);
  viewer.scrollLeft += r.left + box.x * r.width - (v.left + parseFloat(style.paddingLeft || 0));
  if (resetTop && viewMode !== "continuous") viewer.scrollTop += r.top + box.y * r.height - (v.top + 8);
}

// ---- Modo oscuro sin negativos ----
// Los tonos oscuros invierten la página con un filtro (instantáneo y fiel con
// el texto), pero las fotos y figuras quedaban en negativo. Se localizan las
// imágenes en la lista de operaciones de la página y encima de cada una se
// pone un recorte del lienzo original, sin invertir.
const pageImageCache = new WeakMap();
async function pageImageRects(page) {
  if (pageImageCache.has(page)) return pageImageCache.get(page);
  const { OPS, Util } = pdfjsLib;
  const list = await page.getOperatorList();
  const rects = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i],
      args = list.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = Util.transform(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (Array.isArray(args?.[0]) || ArrayBuffer.isView(args?.[0])) ctm = Util.transform(ctm, Array.from(args[0]));
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
      // La imagen ocupa el cuadrado unidad bajo la matriz actual.
      const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map((p) => Util.applyTransform(p, ctm));
      const xs = corners.map((p) => p[0]),
        ys = corners.map((p) => p[1]);
      rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
    }
  }
  // Una imagen que ocupa casi toda la página es un escaneo o un fondo: esa sí
  // debe oscurecerse con el resto.
  const [vx0, vy0, vx1, vy1] = page.view;
  const pageArea = (vx1 - vx0) * (vy1 - vy0);
  const useful = rects.filter((r) => {
    const area = (r[2] - r[0]) * (r[3] - r[1]);
    return area > pageArea * 0.002 && area < pageArea * 0.6;
  });
  pageImageCache.set(page, useful);
  return useful;
}
// Un esquema o una gráfica en blanco y negro se lee mejor oscurecido, como el
// texto: solo se conservan las imágenes con color o con poco blanco.
function isLineArt(patch) {
  const probe = document.createElement("canvas");
  probe.width = probe.height = 32;
  const context = probe.getContext("2d", { willReadFrequently: true });
  context.drawImage(patch, 0, 0, 32, 32);
  const { data } = context.getImageData(0, 0, 32, 32);
  let white = 0, color = 0;
  for (let i = 0; i < data.length; i += 4) {
    const max = Math.max(data[i], data[i + 1], data[i + 2]);
    if (max - Math.min(data[i], data[i + 1], data[i + 2]) > 40) color++;
    else if (max > 225) white++;
  }
  return white > 1024 * 0.55 && color < 1024 * 0.03;
}
const PATCH_PIXELS = 4_000_000;
let patchRun = 0;
async function applyImagePatches(host, pageNumber) {
  if (!host) return;
  const run = String(++patchRun);
  host.dataset.patchRun = run;
  const old = host.querySelector(":scope > .img-patches");
  const dark = document.documentElement.hasAttribute("data-page-dark");
  // Los de esta misma página se quedan hasta tener los nuevos (al ampliar no
  // parpadean); los de otra sobran ya.
  if (old && (!dark || !pdfDoc || old.dataset.page !== `${currentBook?.id}:${pageNumber}:${rotation}`)) old.remove();
  if (!dark || !pdfDoc) return;
  const doc = pdfDoc;
  const canvas = host.querySelector(":scope > canvas:not(.page-detail)");
  // En un plano que tarda segundos en dibujarse no compensa recorrerlo otra vez.
  if (!canvas?.width || lastRenderMs > 1500) return;
  try {
    const page = await getCachedPage(pageNumber);
    const rects = await pageImageRects(page);
    if (host.dataset.patchRun !== run || doc !== pdfDoc || !canvas.isConnected || !canvas.width) return;
    const viewport = page.getViewport({ scale: 1, rotation });
    const detail = host.querySelector(":scope > canvas.page-detail");
    const hostBox = host.getBoundingClientRect();
    const detailBox = detail?.width ? detail.getBoundingClientRect() : null;
    const ratio = canvas.width / viewport.width;
    const sharp = detailBox && hostBox.width ? Math.max(ratio, (detail.width / detailBox.width) * (hostBox.width / viewport.width)) : ratio;
    const layer = document.createElement("div");
    layer.className = "img-patches";
    layer.dataset.page = `${currentBook?.id}:${pageNumber}:${rotation}`;
    layer.setAttribute("aria-hidden", "true");
    for (const rect of rects) {
      const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(rect);
      const left = Math.max(0, Math.min(x1, x2)),
        top = Math.max(0, Math.min(y1, y2));
      const width = Math.min(viewport.width, Math.max(x1, x2)) - left,
        height = Math.min(viewport.height, Math.max(y1, y2)) - top;
      if (width < 4 || height < 4) continue;
      const density = Math.min(sharp, Math.sqrt(PATCH_PIXELS / (width * height)));
      const patch = document.createElement("canvas");
      patch.width = Math.max(1, Math.round(width * density));
      patch.height = Math.max(1, Math.round(height * density));
      const context = patch.getContext("2d");
      context.drawImage(canvas, left * ratio, top * ratio, width * ratio, height * ratio, 0, 0, patch.width, patch.height);
      if (isLineArt(patch)) {
        patch.width = 0;
        continue;
      }
      // Con la página ampliada, el repaso nítido de la zona visible va encima.
      if (detailBox) {
        const unit = (viewport.width / hostBox.width) * density;
        context.drawImage(detail, (detailBox.left - hostBox.left) * unit - left * density, (detailBox.top - hostBox.top) * unit - top * density, detailBox.width * unit, detailBox.height * unit);
      }
      // En porcentajes: al ampliar con los dedos se estira con la página.
      Object.assign(patch.style, { left: `${(left / viewport.width) * 100}%`, top: `${(top / viewport.height) * 100}%`, width: `${(width / viewport.width) * 100}%`, height: `${(height / viewport.height) * 100}%` });
      layer.append(patch);
    }
    host.querySelector(":scope > .img-patches")?.remove();
    if (layer.childElementCount) (detail || canvas).after(layer);
  } catch (error) {
    console.warn("No se pudieron conservar las imágenes en modo oscuro", error);
  }
}
// Al pasar a un tono oscuro (o salir de él) se rehacen en las páginas dibujadas.
function refreshImagePatches() {
  if (!pdfDoc) return;
  if (!$("canvasWrap").hidden) applyImagePatches($("canvasWrap"), currentPage);
  if (!$("facingWrap").hidden) applyImagePatches($("facingWrap"), currentPage + 1);
  document.querySelectorAll("#continuousView .cont-page").forEach((slot) => {
    if (continuousRendered.has(Number(slot.dataset.page))) applyImagePatches(slot, Number(slot.dataset.page));
    else slot.querySelector(":scope > .img-patches")?.remove();
  });
}

// ---- Modos de zoom ----
// "auto": ancho cómodo de lectura (la página nunca pasa de ~1080px de ancho,
//         y las apaisadas se ven enteras); "width": llena el ancho del visor;
// "page": la página completa cabe en pantalla; "custom": zoom manual.
// Salvo en "custom", el zoom se recalcula al cambiar el tamaño de la ventana.
const AUTO_ZOOM_MAX_WIDTH = 1080;
let zoomMode = "auto";
let zoomModeBeforePresentation = null;
async function computeZoomForMode(mode, pageNumber = currentPage) {
  const page = await getCachedPage(pageNumber);
  const base = page.getViewport({ scale: 1, rotation });
  const viewer = $("viewer");
  const style = getComputedStyle(viewer);
  const availableWidth = viewer.clientWidth - parseFloat(style.paddingLeft || 0) - parseFloat(style.paddingRight || 0) - 4;
  const availableHeight = viewer.clientHeight - parseFloat(style.paddingTop || 0) - parseFloat(style.paddingBottom || 0) - 6;
  const pages = viewMode === "double" && window.innerWidth > 760 ? 2 : 1;
  const widthScale = (availableWidth - (pages - 1) * 14) / pages / base.width;
  const pageScale = Math.min(widthScale, availableHeight / base.height);
  let next = widthScale;
  if (mode === "page") next = pageScale;
  else if (mode === "crop") {
    const box = await cropBox(pageNumber);
    next = (availableWidth - (pages - 1) * 14) / pages / (base.width * Math.max(0.2, box.w));
  }
  else if (mode === "auto") {
    next = base.width > base.height
      ? pageScale
      : Math.min(widthScale, Math.max(1, AUTO_ZOOM_MAX_WIDTH / pages / base.width));
  }
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(next * 100) / 100));
}
// Compatibilidad: escala para llenar el ancho.
function computeFitScale(pageNumber = currentPage) {
  return computeZoomForMode("width", pageNumber);
}
function persistZoomMode() {
  if (currentBook) kv.setItem(key(currentBook.id, "zoom-mode"), zoomMode);
}
async function applyZoomMode(mode = zoomMode, { persist = true } = {}) {
  if (!pdfDoc) return;
  zoomMode = mode;
  if (persist) persistZoomMode();
  if (mode === "custom" || reflowMode) {
    updateZoomLabel();
    return;
  }
  const next = await computeZoomForMode(mode);
  // Si el zoom no cambia (p. ej. el móvil solo ha ocultado la barra de
  // direcciones) no se redibuja nada: redibujar movía la lectura.
  if (zoomMode !== mode || next === scale) return updateZoomLabel();
  scale = next;
  refreshCurrentView();
  updateZoomLabel();
}
// Reajuste tras un cambio de espacio disponible (ventana, paneles, pantalla
// completa): respeta el modo elegido y no toca un zoom manual.
function refitZoom() {
  if (pdfDoc && zoomMode !== "custom" && !reflowMode) applyZoomMode(zoomMode, { persist: false });
}
async function fitWidth() {
  return applyZoomMode("width");
}
async function fitPage() {
  return applyZoomMode("page");
}
function zoomAnchor(clientX, clientY) {
  const wrap = $("canvasWrap");
  const viewer = $("viewer");
  const rect = wrap.getBoundingClientRect();
  const viewerRect = viewer.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  return {
    x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    clientX: clientX - viewerRect.left,
    clientY: clientY - viewerRect.top,
  };
}
function restoreZoomAnchor(anchor) {
  const viewer = $("viewer");
  const wrap = $("canvasWrap");
  viewer.scrollTo({
    left: Math.max(0, wrap.offsetLeft + wrap.clientWidth * anchor.x - anchor.clientX),
    top: Math.max(0, wrap.offsetTop + wrap.clientHeight * anchor.y - anchor.clientY),
    behavior: "auto",
  });
}
function updateZoomLabel() {
  const label = $("zoomLabel");
  if (!label) return;
  const percent = Math.round(scale * 100);
  const modeName = { auto: "Automático", width: "Ajustado al ancho", page: "Página completa", crop: "Sin márgenes" }[zoomMode];
  label.textContent = `${percent}%`;
  label.title = `Zoom ${percent}%${modeName ? ` · ${modeName}` : ""} · pulsa para elegir`;
  label.setAttribute("aria-label", label.title);
}
async function setZoom(nextScale, anchor = null) {
  if (!pdfDoc || reflowMode) return;
  const next = Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextScale)) * 100) / 100;
  if (next === scale) return;
  scale = next;
  zoomMode = "custom";
  persistZoomMode();
  updateZoomLabel();
  if (viewMode === "continuous" && !reflowMode) await rescaleContinuousView();
  else await renderPage(currentPage, { anchor, resetScroll: false });
}
async function zoom(delta, anchor = null) {
  return setZoom(scale + delta, anchor);
}
function changeReaderZoom(delta) {
  if (currentBook?.kind === "html" && htmlState.view === "code") return;
  if (currentBook?.kind === "html" && !reflowMode) return setHtmlZoom(htmlState.zoom + delta);
  if (!pdfDoc && currentBook?.kind !== "html") return;
  if (!reflowMode) return zoom(delta);
  const next = Math.max(14, Math.min(36, Number(kv.getItem("paper.reflow-size") || 20) + Math.sign(delta)));
  kv.setItem("paper.reflow-size", String(next));
  applyReflowPreferences();
  $("zoomLabel").textContent = `${next}px`;
  $("zoomLabel").title = `Tamaño de lectura ${next}px`;
}
// Nombre propio de cada marcador de página («Demostración clave»). Va aparte de
// la lista de páginas para no cambiar lo ya guardado ni lo sincronizado.
function bookmarkNames() {
  return currentBook ? getJSON(key(currentBook.id, "bookmark-names"), {}) : {};
}
function bookmarkRow(button, label) {
  return `<div class="bookmark-row">${button}<span class="bookmark-tools"><button type="button" data-bookmark-rename title="Cambiar el nombre" aria-label="Cambiar el nombre de ${escapeHtml(label)}">${iconSvg("pen")}</button><button type="button" data-bookmark-remove title="Quitar el marcador" aria-label="Quitar ${escapeHtml(label)}">${iconSvg("close")}</button></span></div>`;
}
function bindBookmarkTools() {
  $("bookmarkList").querySelectorAll(".bookmark-row").forEach((row) => {
    const { p, ratio } = row.querySelector(".bookmark").dataset;
    row.querySelector("[data-bookmark-rename]").onclick = () => renameBookmark(Number(p) || 0, Number(ratio));
    row.querySelector("[data-bookmark-remove]").onclick = () => removeBookmark(Number(p) || 0, Number(ratio));
  });
}
async function renameBookmark(page, ratio) {
  const bookId = currentBook.id;
  const item = page ? null : htmlBookmarks().find((entry) => entry.ratio === ratio);
  const name = await askName({ title: "Nombre del marcador", value: item ? item.label || "" : bookmarkNames()[page] || "", action: "Guardar", placeholder: "Por ejemplo: demostración clave" });
  if (!name || currentBook?.id !== bookId) return;
  if (page) setJSON(key(bookId, "bookmark-names"), { ...bookmarkNames(), [page]: name });
  else setJSON(key(bookId, "html-bookmarks"), htmlBookmarks().map((entry) => (entry.ratio === ratio ? { ...entry, label: name } : entry)));
  renderBookmarks();
}
function removeBookmark(page, ratio) {
  const bookId = currentBook.id;
  const listKey = key(bookId, page ? "bookmarks" : "html-bookmarks");
  const all = page ? getJSON(listKey, []) : htmlBookmarks();
  const removed = all.find((entry) => (page ? entry === page : entry.ratio === ratio));
  if (removed === undefined) return;
  const { [page]: name, ...others } = bookmarkNames();
  const save = (list, names) => {
    setJSON(listKey, list);
    if (page) setJSON(key(bookId, "bookmark-names"), names);
    renderBookmarks();
    updateBookmarkButton();
  };
  save(all.filter((entry) => entry !== removed), others);
  toast("Marcador eliminado", 0, { label: "Deshacer", run: () => {
    if (currentBook?.id !== bookId) return;
    const now = page ? getJSON(listKey, []) : htmlBookmarks();
    if (page && now.includes(page)) return;
    save([...now, removed], name ? { ...bookmarkNames(), [page]: name } : bookmarkNames());
  } });
}
function renderBookmarks() {
  if (!currentBook) {
    $("bookmarkList").innerHTML = "";
    return;
  }
  if (currentBook.kind === "html") {
    const list = htmlBookmarks().sort((a, b) => a.ratio - b.ratio);
    $("bookmarkList").innerHTML = list.length
      ? list
          .map(
            (item) =>
              bookmarkRow(`<button class="bookmark" data-ratio="${item.ratio}"><strong>${escapeHtml(item.label || `${Math.round(item.ratio * 100)} %`)}</strong><small>Ir a esta posición</small></button>`, item.label || "el marcador"),
          )
          .join("")
      : '<span class="outline-empty">Sin marcadores.</span>';
    document.querySelectorAll("#bookmarkList .bookmark").forEach(
      (b) =>
        (b.onclick = () => {
          goToHtmlRatio(Number(b.dataset.ratio));
          if (isDrawerLayout()) document.body.classList.remove("sidebar-open");
        }),
    );
    bindBookmarkTools();
    return;
  }
  const isEpub = currentBook.kind === "epub";
  const list = getJSON(key(currentBook.id, "bookmarks"), []);
  const names = bookmarkNames();
  $("bookmarkList").innerHTML = list.length
    ? list
        .sort((a, b) => a - b)
        .map((p) => {
          const place = isEpub ? epubState.chapters[p - 1]?.title || `Capítulo ${p}` : `Página ${p}`;
          const title = names[p] || place;
          const sub = names[p] ? place : isEpub ? `Capítulo ${p}` : "Ir al marcador";
          return bookmarkRow(`<button class="bookmark" data-p="${p}"><strong>${escapeHtml(title)}</strong><small>${escapeHtml(sub)}</small></button>`, title);
        })
        .join("")
    : '<span class="outline-empty">Sin marcadores.</span>';
  document.querySelectorAll("#bookmarkList .bookmark").forEach(
    (b) =>
      (b.onclick = () => {
        const p = Number(b.dataset.p);
        if (isEpub) scrollEpubTo(chapterAnchor(p - 1), { smooth: true });
        else jumpToPage(p);
        if (isDrawerLayout()) document.body.classList.remove("sidebar-open");
      }),
  );
  bindBookmarkTools();
}
function toggleBookmark() {
  if (!currentBook) return;
  if (currentBook.kind === "html") {
    let list = htmlBookmarks();
    const existingIndex = list.findIndex((item) => Math.abs(item.ratio - htmlState.ratio) < 0.02);
    if (existingIndex >= 0) {
      list = list.filter((_, i) => i !== existingIndex);
      toast("Marcador eliminado");
    } else {
      const percent = `${Math.round(htmlState.ratio * 100)} %`;
      const headingIdx = htmlState.activeHeading >= 0 ? htmlState.activeHeading : htmlState.ratio < 0.02 && htmlState.headings.length ? 0 : -1;
      const headingTitle = htmlState.headings.find((h) => h.index === headingIdx)?.title || "";
      const label = headingTitle ? `${headingTitle} · ${percent}` : percent;
      list.push({ ratio: Math.round(htmlState.ratio * 10000) / 10000, label });
      toast("Posición marcada");
    }
    setJSON(key(currentBook.id, "html-bookmarks"), list);
    renderBookmarks();
    updateBookmarkButton();
    return;
  }
  const list = getJSON(key(currentBook.id, "bookmarks"), []);
  if (list.includes(currentPage)) return removeBookmark(currentPage);
  list.push(currentPage);
  toast(currentBook.kind === "epub" ? "Capítulo marcado" : "Página marcada");
  setJSON(key(currentBook.id, "bookmarks"), list);
  renderBookmarks();
  updateBookmarkButton();
}
// ---- Índice (árbol plegable) ----
// El índice del PDF se construye como árbol: cada nivel se pliega, la sección
// en la que estás se despliega y se marca sola, y se puede filtrar por texto.
let outlineTree = [];
let activeOutlineId = "";
let outlineGeneration = 0;
const outlineExpanded = new Set();
// Resuelve un destino a número de página. Algunos PDF guardan el índice de
// página como número en lugar de una referencia al objeto página.
async function resolveDestPage(dest, doc = pdfDoc) {
  try {
    if (!doc) return null;
    if (typeof dest === "string") dest = await doc.getDestination(dest);
    if (!Array.isArray(dest) || dest[0] === null || dest[0] === undefined) return null;
    if (typeof dest[0] === "number") return Math.max(1, Math.min(doc.numPages, dest[0] + 1));
    return (await doc.getPageIndex(dest[0])) + 1;
  } catch {
    return null;
  }
}
function outlineSkeleton(items, depth = 0, path = "") {
  return items.map((item, index) => {
    const id = path ? `${path}.${index}` : String(index);
    const children = item.items?.length ? outlineSkeleton(item.items, depth + 1, id) : [];
    const directPage = Array.isArray(item.dest) && typeof item.dest[0] === "number"
      ? Math.max(1, Math.min(pdfDoc?.numPages || item.dest[0] + 1, item.dest[0] + 1))
      : null;
    return {
      id,
      title: String(item.title || "Sin título").replace(/\s+/g, " ").trim(),
      page: directPage,
      rawDest: item.dest || null,
      depth,
      children,
    };
  });
}
function propagateOutlinePages(nodes = outlineTree) {
  for (const node of nodes) {
    if (node.children.length) {
      propagateOutlinePages(node.children);
      if (!node.page) node.page = node.children.find((child) => child.page)?.page || null;
    }
  }
}
async function resolveOutlinePages(doc, gen) {
  const nodes = flattenOutline().filter((node) => !node.page && node.rawDest);
  if (!nodes.length) return;
  const refCache = new Map();
  const resolveNode = async (node) => {
    try {
      let dest = node.rawDest;
      if (typeof dest === "string") {
        if (refCache.has(`s:${dest}`)) {
          node.page = refCache.get(`s:${dest}`);
          return;
        }
        dest = await doc.getDestination(dest);
      }
      if (!Array.isArray(dest) || dest[0] === null || dest[0] === undefined) return;
      if (typeof dest[0] === "number") {
        node.page = Math.max(1, Math.min(doc.numPages, dest[0] + 1));
      } else {
        const ref = dest[0];
        const refKey = ref && typeof ref === "object" && ref.num !== undefined ? `r:${ref.num}:${ref.gen}` : null;
        if (refKey && refCache.has(refKey)) {
          node.page = refCache.get(refKey);
        } else {
          const page = (await doc.getPageIndex(ref)) + 1;
          if (refKey) refCache.set(refKey, page);
          node.page = page;
        }
      }
      if (typeof node.rawDest === "string" && node.page) refCache.set(`s:${node.rawDest}`, node.page);
    } catch {}
  };
  const BATCH = 20;
  for (let i = 0; i < nodes.length; i += BATCH) {
    if (gen !== outlineGeneration || pdfDoc !== doc) return;
    if (nodes.length > 40) await whenRenderIdle();
    if (gen !== outlineGeneration || pdfDoc !== doc) return;
    await Promise.all(nodes.slice(i, i + BATCH).map(resolveNode));
    if (gen !== outlineGeneration || pdfDoc !== doc) return;
    if ((i + BATCH) % 80 === 0 && i + BATCH < nodes.length) {
      propagateOutlinePages();
      updateOutlineSelection(true);
    }
    if (i + BATCH < nodes.length) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  if (gen !== outlineGeneration || pdfDoc !== doc) return;
  propagateOutlinePages();
  updateOutlineSelection(true);
}
function flattenOutline(nodes = outlineTree, out = []) {
  for (const node of nodes) {
    out.push(node);
    flattenOutline(node.children, out);
  }
  return out;
}
function outlineEntries() {
  const byId = new Map(flattenOutline().map((node) => [node.id, node]));
  return [...byId.values()]
    .filter((node) => node.page || node.line || (currentBook?.kind === "html" && node.headingIndex !== undefined))
    .map((node) => ({
      title: node.title,
      page: node.page,
      line: node.line,
      headingIndex: node.headingIndex,
      anchor: node.anchor,
      depth: node.depth,
      path: outlineAncestors(node.id).map((id) => byId.get(id)?.title).filter(Boolean).join(" › "),
    }));
}
function outlineAncestors(id) {
  const parts = String(id).split(".");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("."));
}
function renderOutlineTree() {
  const root = $("outlineList");
  if (!outlineTree.length) return;
  const query = normalizeText($("outlineFilter").value.trim());
  const activePath = new Set(outlineAncestors(activeOutlineId));
  const titleHtml = (title) => {
    if (!query) return escapeHtml(title);
    const at = normalizeText(title).indexOf(query);
    return at < 0 ? escapeHtml(title) : `${escapeHtml(title.slice(0, at))}<mark>${escapeHtml(title.slice(at, at + query.length))}</mark>${escapeHtml(title.slice(at + query.length))}`;
  };
  const renderNode = (node) => {
    const childHtml = node.children.map(renderNode).filter(Boolean);
    const matches = !query || normalizeText(node.title).includes(query);
    if (query && !matches && !childHtml.length) return "";
    const hasChildren = node.children.length > 0;
    const expanded = hasChildren && (query ? childHtml.length > 0 : outlineExpanded.has(node.id));
    const classes = ["outline-node", `depth-${Math.min(node.depth, 3)}`, node.id === activeOutlineId ? "is-active" : "", activePath.has(node.id) ? "in-path" : ""].filter(Boolean).join(" ");
    const badge = node.page ? `<span class="outline-page">${node.page}</span>` : node.line ? `<span class="outline-page">L${node.line}</span>` : "";
    return `<li class="${classes}" role="treeitem"${hasChildren ? ` aria-expanded="${expanded}"` : ""}><div class="outline-row" style="--depth:${node.depth}">${hasChildren ? `<button class="outline-toggle" data-outline-toggle="${node.id}" aria-label="${expanded ? "Contraer" : "Expandir"} ${escapeHtml(node.title)}">${iconSvg("chevronRight")}</button>` : '<span class="outline-toggle-spacer"></span>'}<button class="outline-item${node.id === activeOutlineId ? " active" : ""}" data-outline-id="${node.id}"${node.page ? ` data-page="${node.page}"` : ""}${node.line ? ` data-line="${node.line}"` : ""} title="${escapeHtml(node.title)}"><span class="outline-name">${titleHtml(node.title)}</span>${badge}</button></div>${expanded ? `<ul role="group">${childHtml.join("")}</ul>` : ""}</li>`;
  };
  const html = outlineTree.map(renderNode).filter(Boolean).join("");
  root.innerHTML = html ? `<ul class="outline-tree" role="tree" aria-label="Índice del documento">${html}</ul>` : '<span class="outline-empty">Ninguna sección coincide.</span>';
}
async function renderOutline() {
  const root = $("outlineList");
  const gen = ++outlineGeneration;
  const doc = pdfDoc;
  root.innerHTML = "";
  outlineTree = [];
  activeOutlineId = "";
  outlineExpanded.clear();
  $("outlineTools").hidden = true;
  $("outlineFilterWrap").hidden = true;
  $("outlineFilter").value = "";
  if (!doc) return;
  try {
    const outline = await doc.getOutline();
    if (gen !== outlineGeneration || pdfDoc !== doc) return;
    if (!outline?.length) {
      root.innerHTML = '<span class="outline-empty">Este PDF no incluye índice.</span>';
      return;
    }
    outlineTree = outlineSkeleton(outline);
    const all = flattenOutline();
    const hasNesting = all.some((node) => node.children.length);
    $("outlineTools").hidden = !hasNesting;
    $("outlineFilterWrap").hidden = all.length < 12;
    // Índices cortos se muestran enteros; en los largos, sólo el primer nivel
    // (más la rama de la sección actual, que se despliega sola).
    if (all.length <= 24) all.forEach((node) => node.children.length && outlineExpanded.add(node.id));
    propagateOutlinePages();
    updateOutlineSelection(true);
    resolveOutlinePages(doc, gen);
  } catch (error) {
    if (gen !== outlineGeneration || pdfDoc !== doc) return;
    console.error("No se pudo leer el índice", error);
    root.innerHTML = '<span class="outline-empty">No se pudo leer el índice.</span>';
  }
}
// Sección activa: la de página más alta que no supera la página actual (a
// igualdad, la última en el orden del documento, es decir, la más concreta).
function updateOutlineSelection(force = false) {
  if (!outlineTree.length) return;
  let best = null;
  for (const node of flattenOutline()) {
    if (node.page && node.page <= currentPage && (!best || node.page >= best.page)) best = node;
  }
  const nextId = best?.id || "";
  if (!force && nextId === activeOutlineId) return;
  activeOutlineId = nextId;
  outlineAncestors(nextId).forEach((id) => outlineExpanded.add(id));
  renderOutlineTree();
  const row = $("outlineList").querySelector(".outline-item.active");
  const sidebarVisible = document.body.classList.contains("sidebar-open") || (!isDrawerLayout() && !document.body.classList.contains("sidebar-collapsed"));
  if (row && sidebarVisible && !$("sidebarContentsPanel").hidden) row.scrollIntoView({ block: "nearest" });
}
function bindOutline() {
  setIcon("outlineExpandAll", "chevronDown");
  setIcon("outlineCollapseAll", "chevronUp");
  $("outlineFilterWrap").querySelector(".outline-filter-icon").innerHTML = iconSvg("search");
  $("outlineList").addEventListener("click", async (event) => {
    const toggle = event.target.closest("[data-outline-toggle]")?.dataset.outlineToggle;
    if (toggle) {
      outlineExpanded.has(toggle) ? outlineExpanded.delete(toggle) : outlineExpanded.add(toggle);
      renderOutlineTree();
      return;
    }
    const item = event.target.closest(".outline-item");
    if (!item) return;
    let page = Number(item.dataset.page);
    if ((currentBook?.kind === "markdown" || currentBook?.kind === "code") && codeWorkspace.active) {
      const line = Number(item.dataset.line);
      if (line) codeWorkspace.editor?.jumpToLine(line);
      if (isDrawerLayout()) document.body.classList.remove("sidebar-open");
      return;
    }
    if (currentBook?.kind === "html") {
      const node = flattenOutline().find((entry) => entry.id === item.dataset.outlineId);
      if (node) goToHtmlSection(node);
      if (isDrawerLayout()) document.body.classList.remove("sidebar-open");
      return;
    }
    if (currentBook?.kind === "epub") {
      const node = flattenOutline().find((entry) => entry.id === item.dataset.outlineId);
      if (!node?.anchor || !(scrollEpubTo(node.anchor) || scrollEpubTo(node.anchor.replace(/^(epub-\d+)-.*/, "$1")))) toast("No se pudo abrir esta sección");
      else if (isDrawerLayout()) document.body.classList.remove("sidebar-open");
      return;
    }
    if (!page && pdfDoc) {
      const node = flattenOutline().find((entry) => entry.id === item.dataset.outlineId);
      if (node?.rawDest) {
        const resolved = await resolveDestPage(node.rawDest);
        if (resolved) {
          node.page = resolved;
          page = resolved;
          renderOutlineTree();
        }
      }
    }
    if (page) {
      jumpToPage(page);
      if (isDrawerLayout()) document.body.classList.remove("sidebar-open");
    } else toast("No se pudo abrir esta sección");
  });
  $("outlineFilter").addEventListener("input", renderOutlineTree);
  $("outlineFilter").addEventListener("keydown", (event) => {
    if (event.key === "Escape" && event.target.value) {
      event.stopPropagation();
      event.target.value = "";
      renderOutlineTree();
    }
    if (event.key === "Enter") ($("outlineList").querySelector(".outline-item[data-page]:has(mark)") || $("outlineList").querySelector(".outline-item[data-page]"))?.click();
  });
  $("outlineExpandAll").onclick = () => {
    flattenOutline().forEach((node) => node.children.length && outlineExpanded.add(node.id));
    renderOutlineTree();
  };
  $("outlineCollapseAll").onclick = () => {
    outlineExpanded.clear();
    renderOutlineTree();
  };
}
function cancelThumbnailWork() {
  thumbGeneration++;
  thumbRenderTasks.forEach((task) => {
    try { task.cancel(); } catch {}
  });
  thumbRenderTasks.clear();
  thumbQueue.forEach((card) => delete card.dataset.queued);
  thumbQueue = [];
}
function resetThumbnails() {
  thumbObserver?.disconnect();
  thumbObserver = null;
  cancelThumbnailWork();
  lastThumbPage = 0;
  $("thumbnailRail").hidden = true;
  $("thumbList").innerHTML = "";
  $("thumbProgress").textContent = "";
}
function updateThumbSelection() {
  if (!currentBook || !pdfDoc) return;
  const list = $("thumbList");
  const prev = list?.querySelector(".thumb.active");
  const next = list?.children[currentPage - 1];
  if (prev && prev !== next) prev.classList.remove("active");
  if (next) next.classList.add("active");
  $("thumbProgress").textContent =
    `Página ${currentPage} de ${pdfDoc.numPages}`;
  if (next && !$("thumbnailRail").hidden) {
    const nearby = lastThumbPage > 0 && Math.abs(currentPage - lastThumbPage) <= 4;
    next.scrollIntoView({
      block: "nearest",
      inline: "center",
      behavior: nearby ? "smooth" : "auto",
    });
    lastThumbPage = currentPage;
  }
}
function enqueueThumbnail(card) {
  if (card.dataset.ready || card.dataset.queued) return;
  card.dataset.queued = "1";
  thumbQueue.push(card);
  thumbQueue.sort(
    (a, b) => Math.abs(Number(a.dataset.page) - currentPage) - Math.abs(Number(b.dataset.page) - currentPage),
  );
  drainThumbnailQueue();
}
async function drainThumbnailQueue() {
  while (thumbRunning < 2 && thumbQueue.length) {
    const card = thumbQueue.shift();
    thumbRunning++;
    renderThumbnail(card).finally(() => {
      thumbRunning--;
      drainThumbnailQueue();
    });
  }
}
async function renderThumbnail(card) {
  const generation = thumbGeneration;
  try {
    if (!pdfDoc || card.dataset.ready) return;
    card.classList.add("loading");
    const page = await getCachedPage(Number(card.dataset.page));
    if (generation !== thumbGeneration || !card.dataset.cerca) return;
    const viewport = page.getViewport({ scale: 0.19, rotation });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const task = page.render({ canvasContext: canvas.getContext("2d"), viewport, prioridad: "miniatura" });
    thumbRenderTasks.set(card, task);
    try { await task.promise; } finally { thumbRenderTasks.delete(card); }
    if (generation !== thumbGeneration || card.dataset.ready) return;
    card.prepend(canvas);
    card.dataset.ready = "1";
    thumbObserver?.unobserve(card);
  } catch (error) {
    // Si volvió al encuadre durante la cancelación, el observador ya avisó.
    if (error?.name === "RenderingCancelledException" && card.dataset.cerca && generation === thumbGeneration)
      queueMicrotask(() => enqueueThumbnail(card));
  } finally {
    delete card.dataset.queued;
    card.classList.remove("loading");
  }
}
function buildThumbnails() {
  if (!pdfDoc || $("thumbList").childElementCount) return;
  const list = $("thumbList");
  const templateCard = document.createElement("button");
  templateCard.className = "thumb";
  templateCard.innerHTML = '<span class="thumb-number"><small>Página</small></span>';
  const fragment = document.createDocumentFragment();
  for (let page = 1; page <= pdfDoc.numPages; page++) {
    const card = templateCard.cloneNode(true);
    card.dataset.page = String(page);
    const label = `Página ${page}`;
    card.setAttribute("aria-label", `Ir a la página ${page}`);
    card.title = label;
    card.firstElementChild.append(String(page));
    fragment.append(card);
  }
  list.append(fragment);
  thumbObserver = new IntersectionObserver(
    (entries) =>
      entries.forEach((entry) => {
        const card = entry.target;
        if (entry.isIntersecting && !$("thumbnailRail").hidden) {
          card.dataset.cerca = "1";
          enqueueThumbnail(card);
        } else {
          delete card.dataset.cerca;
          const i = thumbQueue.indexOf(card);
          if (i >= 0) {
            thumbQueue.splice(i, 1);
            delete card.dataset.queued;
          }
          thumbRenderTasks.get(card)?.cancel();
        }
      }),
    { root: list, rootMargin: "240px" },
  );
  for (const card of list.children) thumbObserver.observe(card);
  updateThumbNoteBadges();
  if (!list.dataset.bound) {
    list.dataset.bound = "1";
    list.addEventListener("pointerdown", (event) => {
      thumbScrubStart = { x: event.clientX, page: currentPage };
      thumbWasDragged = false;
      list.setPointerCapture(event.pointerId);
    });
    list.addEventListener("pointermove", (event) => {
      if (!thumbScrubStart) return;
      const delta = event.clientX - thumbScrubStart.x;
      if (Math.abs(delta) < 10) return;
      thumbWasDragged = true;
      const target = Math.max(
        1,
        Math.min(pdfDoc.numPages, thumbScrubStart.page + Math.round(-delta / 72)),
      );
      scheduleScrubPage(target);
    });
    list.addEventListener("pointerup", (event) => {
      const card = document.elementFromPoint(event.clientX, event.clientY)?.closest(".thumb");
      const wasDragged = thumbWasDragged;
      thumbScrubStart = null;
      if (list.hasPointerCapture(event.pointerId)) list.releasePointerCapture(event.pointerId);
      if (!wasDragged && card) {
        thumbWasDragged = true;
        jumpToPage(Number(card.dataset.page));
      }
    });
    list.addEventListener(
      "click",
      (event) => {
        if (!thumbWasDragged) return;
        event.preventDefault();
        event.stopPropagation();
        thumbWasDragged = false;
      },
      true,
    );
    list.addEventListener("click", (event) => {
      const card = event.target.closest(".thumb");
      if (card) jumpToPage(Number(card.dataset.page));
    });
    // En ratón, la rueda vertical recorre horizontalmente la isla de páginas.
    // No cambia de página: sólo mueve el navegador visual, como en una galería.
    list.addEventListener("wheel", (event) => {
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY)
        ? event.deltaX
        : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      list.scrollBy({ left: delta, behavior: "auto" });
    }, { passive: false });
  }
  updateThumbSelection();
}
function toggleThumbnails() {
  if (!pdfDoc) return toast("Abre un PDF primero");
  const rail = $("thumbnailRail");
  rail.hidden = !rail.hidden;
  if (!rail.hidden) {
    buildThumbnails();
    document.querySelectorAll(".thumb:not([data-ready])").forEach((card) => thumbObserver?.observe(card));
    requestAnimationFrame(updateThumbSelection);
  } else {
    thumbObserver?.disconnect();
    cancelThumbnailWork();
  }
  $("thumbBtn").classList.toggle("active", !rail.hidden);
}
function downloadText(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportAnnotations() {
  if (!currentBook) return toast("Abre un PDF primero");
  const data = {
    schema: "paper-annotations",
    version: 2,
    document: currentBook.name,
    exportedAt: new Date().toISOString(),
    annotations: annotations(),
    pageNotes: pageNotesStore(),
    documentNote: documentNote(),
    documentNoteInk: documentNoteInk(),
  };
  downloadText(
    `${currentBook.name.replace(/\.pdf$/i, "")}-anotaciones.json`,
    JSON.stringify(data, null, 2),
    "application/json",
  );
  toast("Anotaciones exportadas");
}
// ---- PDF con las anotaciones dentro ----
// Se escriben como anotaciones PDF estándar (Highlight, Underline, StrikeOut,
// Squiggly, Ink, Square, Line y Text), con su apariencia dibujada, para que
// Acrobat, Preview, Zotero, GoodNotes o el visor de Chrome las muestren y
// permitan editarlas. La pizarra se añade como páginas al final.
const PDF_LIB_URL = esEscritorio()
  ? new URL("./vendor/pdf-lib/pdf-lib.min.js", import.meta.url).href
  : "https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js";
let pdfLibLoading = null;
function loadPdfLib() {
  if (globalThis.PDFLib) return Promise.resolve(globalThis.PDFLib);
  pdfLibLoading ||= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = PDF_LIB_URL;
    script.onload = () => resolve(globalThis.PDFLib);
    script.onerror = () => {
      pdfLibLoading = null;
      reject(new Error("No se pudo cargar pdf-lib (¿sin conexión?)"));
    };
    document.head.append(script);
  });
  return pdfLibLoading;
}
const pdfNum = (value) => String(Math.round(value * 100) / 100);
const pdfPoints = (points) => points.map(pdfNum).join(" ");
function pdfRgb(color) {
  return (ANNOTATION_RGB[color] || ANNOTATION_RGB.yellow).map((value) => Math.round((value / 255) * 1000) / 1000);
}
function pdfDateString(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `D:${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}
function boundsOf(points, pad = 0) {
  const xs = points.map((point) => point[0]),
    ys = points.map((point) => point[1]);
  return [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad];
}
// Diccionario de la anotación (sin registrar) o null si no se puede exportar.
function pdfAnnotationFor(lib, context, mark, toPdf, extra) {
  const { PDFHexString } = lib;
  const opacity = Math.max(0.1, Math.min(1, Number(mark.opacity) || (mark.type === "highlight" || mark.type === "note" ? 0.48 : 0.85)));
  const color = pdfRgb(mark.type === "note" ? "blue" : mark.color);
  const rgb = color.join(" ");
  const appearance = (bbox, content, multiply = false) =>
    context.register(
      context.stream(content, {
        Type: "XObject",
        Subtype: "Form",
        BBox: bbox,
        Resources: { ExtGState: { GS0: { Type: "ExtGState", CA: opacity, ca: opacity, ...(multiply ? { BM: "Multiply" } : {}) } } },
      }),
    );
  const base = { Type: "Annot", F: 4, C: color, CA: opacity, T: PDFHexString.fromText(mark.author || "Paper Reader"), M: PDFHexString.fromText(extra.date), NM: PDFHexString.fromText(`paper-reader-${mark.id}`) };
  const note = String(mark.note || "").trim();
  if (note) base.Contents = PDFHexString.fromText(note);
  if (["highlight", "underline", "strike", "wavy", "note"].includes(mark.type)) {
    const quads = (mark.rects || []).map((r) => [toPdf(r.x, r.y), toPdf(r.x + r.w, r.y), toPdf(r.x, r.y + r.h), toPdf(r.x + r.w, r.y + r.h)]);
    if (!quads.length) return null;
    const bbox = boundsOf(quads.flat(), 3);
    let content = "/GS0 gs ";
    if (mark.type === "highlight" || mark.type === "note") {
      content += `${rgb} rg `;
      for (const [ul, ur, ll, lr] of quads) content += `${pdfPoints(ul)} m ${pdfPoints(ur)} l ${pdfPoints(lr)} l ${pdfPoints(ll)} l h f `;
    } else {
      content += `${rgb} RG 1 J 1 j `;
      for (const [ul, ur, ll, lr] of quads) {
        const height = Math.hypot(ul[0] - ll[0], ul[1] - ll[1]) || 1;
        const up = [(ul[0] - ll[0]) / height, (ul[1] - ll[1]) / height];
        const at = (point, lift) => [point[0] + up[0] * lift, point[1] + up[1] * lift];
        const width = Math.max(0.8, height * 0.075);
        content += `${pdfNum(width)} w `;
        if (mark.type === "strike") content += `${pdfPoints(at(ll, height * 0.45))} m ${pdfPoints(at(lr, height * 0.45))} l S `;
        else if (mark.type === "underline") content += `${pdfPoints(at(ll, height * 0.06))} m ${pdfPoints(at(lr, height * 0.06))} l S `;
        else {
          const length = Math.hypot(lr[0] - ll[0], lr[1] - ll[1]);
          const steps = Math.max(4, Math.round(length / (height * 0.18)));
          for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const point = at([ll[0] + (lr[0] - ll[0]) * t, ll[1] + (lr[1] - ll[1]) * t], i % 2 ? height * 0.1 : 0);
            content += `${pdfPoints(point)} ${i ? "l" : "m"} `;
          }
          content += "S ";
        }
      }
    }
    const subtype = { highlight: "Highlight", note: "Highlight", underline: "Underline", strike: "StrikeOut", wavy: "Squiggly" }[mark.type];
    return { ...base, Subtype: subtype, Rect: bbox, QuadPoints: quads.flatMap(([ul, ur, ll, lr]) => [...ul, ...ur, ...ll, ...lr]), AP: { N: appearance(bbox, content, mark.type === "highlight" || mark.type === "note") } };
  }
  if ((mark.type === "pen" || mark.type === "arrow") && mark.points?.length > 1) {
    const width = Math.max(0.5, Number(mark.width) || 3);
    const points = mark.points.map((point) => toPdf(point.x, point.y));
    const bbox = boundsOf(points, width + 6);
    if (mark.type === "arrow") {
      const [from, to] = [points[0], points.at(-1)];
      const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
      const head = (delta) => [to[0] - Math.cos(angle + delta) * width * 4, to[1] - Math.sin(angle + delta) * width * 4];
      const content = `/GS0 gs ${rgb} RG 1 J 1 j ${pdfNum(width)} w ${pdfPoints(from)} m ${pdfPoints(to)} l S ${pdfPoints(head(0.45))} m ${pdfPoints(to)} l ${pdfPoints(head(-0.45))} l S`;
      return { ...base, Subtype: "Line", Rect: bbox, L: [...from, ...to], LE: ["None", "OpenArrow"], BS: { W: width }, AP: { N: appearance(bbox, content) } };
    }
    const content = `/GS0 gs ${rgb} RG 1 J 1 j ${pdfNum(width)} w ${points.map((point, index) => `${pdfPoints(point)} ${index ? "l" : "m"}`).join(" ")} S`;
    return { ...base, Subtype: "Ink", Rect: bbox, InkList: [points.flat()], BS: { W: width }, AP: { N: appearance(bbox, content) } };
  }
  if (mark.type === "box" && mark.rects?.length) {
    const r = mark.rects[0];
    const width = Math.max(0.5, Number(mark.width) || 2);
    const [x0, y0, x1, y1] = boundsOf([toPdf(r.x, r.y), toPdf(r.x + r.w, r.y + r.h)]);
    const bbox = [x0 - width, y0 - width, x1 + width, y1 + width];
    const content = `/GS0 gs ${rgb} RG ${pdfNum(width)} w ${pdfNum(x0)} ${pdfNum(y0)} ${pdfNum(x1 - x0)} ${pdfNum(y1 - y0)} re S`;
    return { ...base, Subtype: "Square", Rect: bbox, BS: { W: width }, AP: { N: appearance(bbox, content) } };
  }
  return null;
}
// Nota de texto (icono de comentario) en un punto de la página.
function pdfTextNote(lib, point, text, color, id, date, author = "Paper Reader") {
  const { PDFHexString } = lib;
  return { Type: "Annot", Subtype: "Text", F: 4, Name: "Comment", Open: false, Rect: [point[0], point[1] - 20, point[0] + 20, point[1]], C: pdfRgb(color), Contents: PDFHexString.fromText(text), T: PDFHexString.fromText(author), M: PDFHexString.fromText(date), NM: PDFHexString.fromText(`paper-reader-${id}`) };
}
// ---- Dibujar en el PDF: texto, firma y formularios XFA «aplanados» ----
const pdfFontCache = new WeakMap();
async function standardPdfFonts(lib, doc) {
  if (pdfFontCache.has(doc)) return pdfFontCache.get(doc);
  const { StandardFonts } = lib;
  const names = { sans: "Helvetica", sansBold: "HelveticaBold", sansItalic: "HelveticaOblique", sansBoldItalic: "HelveticaBoldOblique", serif: "TimesRoman", serifBold: "TimesRomanBold", serifItalic: "TimesRomanItalic", serifBoldItalic: "TimesRomanBoldItalic" };
  const fonts = {};
  for (const [key, name] of Object.entries(names)) fonts[key] = await doc.embedFont(StandardFonts[name]);
  pdfFontCache.set(doc, fonts);
  return fonts;
}
// Las fuentes estándar del PDF solo tienen el juego WinAnsi (sirve para el
// español); lo que no cabe se sustituye por «?» en vez de fallar.
function pdfSafeText(font, text) {
  return [...String(text)].map((char) => {
    try {
      font.encodeText(char);
      return char;
    } catch {
      return "?";
    }
  }).join("");
}
function wrapPdfText(font, text, size, width) {
  const lines = [];
  for (const paragraph of String(text).split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && font.widthOfTextAtSize(next, size) > width) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  return lines;
}
function cssColor(value) {
  const numbers = String(value || "").match(/[\d.]+/g)?.map(Number) || [];
  if (numbers.length < 3) return null;
  const alpha = numbers.length > 3 ? numbers[3] : 1;
  return { r: numbers[0] / 255, g: numbers[1] / 255, b: numbers[2] / 255, a: alpha };
}
// Texto o firma de la app dibujados en una página (como contenido, para que
// se vean igual en cualquier visor). `toPdf` lleva coordenadas 0–1 al PDF;
// `width`/`height` son las medidas de la página en puntos.
async function drawObjectOnPage(lib, doc, page, mark, toPdf, width, height) {
  const { rgb, LineCapStyle } = lib;
  const rect = mark.rects?.[0];
  if (!rect) return false;
  const [r, g, b] = pdfRgb(mark.color || "black");
  const color = rgb(r, g, b);
  const [left, top] = toPdf(rect.x, rect.y);
  if (mark.type === "text") {
    const text = String(mark.text || "").trim();
    if (!text) return false;
    const font = (await standardPdfFonts(lib, doc)).sans;
    const size = (mark.size || 0.016) * height;
    const lines = wrapPdfText(font, pdfSafeText(font, text), size, rect.w * width + 1);
    lines.forEach((line, index) => page.drawText(line, { x: left, y: top - size * (0.88 + 1.25 * index), size, font, color }));
    return true;
  }
  if (mark.type === "signature" && mark.strokes?.length) {
    const w = rect.w * width,
      h = rect.h * height;
    const d = mark.strokes.filter((stroke) => stroke.length > 1).map((stroke) => stroke.map(([x, y], index) => `${index ? "L" : "M"}${(x * w).toFixed(2)} ${(y * h).toFixed(2)}`).join(" ")).join(" ");
    page.drawSvgPath(d, { x: left, y: top, borderColor: color, borderWidth: Math.max(0.8, w / 160), borderLineCap: LineCapStyle.Round });
    return true;
  }
  return false;
}
// Imagen de la página (logotipos del formulario) para incrustarla.
async function domImageToPdf(doc, img) {
  if (!img.complete) await new Promise((resolve) => ((img.onload = img.onerror = resolve), setTimeout(resolve, 3000)));
  if (!img.naturalWidth) return null;
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext("2d").drawImage(img, 0, 0);
  const bytes = await (await fetch(canvas.toDataURL("image/png"))).arrayBuffer();
  return doc.embedPng(bytes);
}
// Copia vectorial de lo que se ve en una página HTML (la capa XFA): fondos,
// bordes, imágenes, textos, campos y casillas, en su sitio y a su tamaño.
async function drawDomToPdf(lib, doc, page, root, height) {
  const { rgb } = lib;
  const fonts = await standardPdfFonts(lib, doc);
  const origin = root.getBoundingClientRect();
  const X = (value) => value - origin.left;
  const Y = (value) => height - (value - origin.top);
  const fontFor = (style) => {
    const serif = /times|serif/i.test(style.fontFamily) && !/sans/i.test(style.fontFamily);
    const bold = Number(style.fontWeight) >= 600 || style.fontWeight === "bold";
    const italic = style.fontStyle === "italic" || style.fontStyle === "oblique";
    return fonts[`${serif ? "serif" : "sans"}${bold ? "Bold" : ""}${italic ? "Italic" : ""}`] || fonts.sans;
  };
  const roundedPath = (w, h, radius) => {
    const k = Math.min(radius, w / 2, h / 2);
    return `M${k} 0 H${w - k} Q${w} 0 ${w} ${k} V${h - k} Q${w} ${h} ${w - k} ${h} H${k} Q0 ${h} 0 ${h - k} V${k} Q0 0 ${k} 0 Z`;
  };
  for (const el of root.querySelectorAll("*")) {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 0.5 && r.height < 0.5) continue;
    const radius = parseFloat(style.borderTopLeftRadius) || 0;
    const background = cssColor(style.backgroundColor);
    if (background && background.a > 0.02) {
      const options = { color: rgb(background.r, background.g, background.b), opacity: background.a };
      if (radius > 0.5) page.drawSvgPath(roundedPath(r.width, r.height, radius), { x: X(r.left), y: Y(r.top), ...options });
      else page.drawRectangle({ x: X(r.left), y: Y(r.bottom), width: r.width, height: r.height, ...options });
    }
    const sides = ["Top", "Right", "Bottom", "Left"].map((side) => ({ side, width: parseFloat(style[`border${side}Width`]) || 0, type: style[`border${side}Style`], color: cssColor(style[`border${side}Color`]) }));
    const visible = sides.filter((item) => item.width > 0 && !["none", "hidden"].includes(item.type) && item.color?.a > 0.02);
    if (visible.length === 4 && radius > 0.5 && visible.every((item) => item.width === visible[0].width)) {
      const c = visible[0].color;
      page.drawSvgPath(roundedPath(r.width, r.height, radius), { x: X(r.left), y: Y(r.top), borderColor: rgb(c.r, c.g, c.b), borderWidth: visible[0].width, borderOpacity: c.a });
    } else {
      for (const item of visible) {
        const half = item.width / 2;
        const color = rgb(item.color.r, item.color.g, item.color.b);
        const line = { Top: [[r.left, r.top + half], [r.right, r.top + half]], Bottom: [[r.left, r.bottom - half], [r.right, r.bottom - half]], Left: [[r.left + half, r.top], [r.left + half, r.bottom]], Right: [[r.right - half, r.top], [r.right - half, r.bottom]] }[item.side];
        page.drawLine({ start: { x: X(line[0][0]), y: Y(line[0][1]) }, end: { x: X(line[1][0]), y: Y(line[1][1]) }, thickness: item.width, color, opacity: item.color.a, dashArray: item.type === "dashed" ? [item.width * 3, item.width * 2] : item.type === "dotted" ? [item.width, item.width * 1.5] : undefined });
      }
    }
    if (el.tagName === "IMG") {
      const image = await domImageToPdf(doc, el).catch(() => null);
      if (image) page.drawImage(image, { x: X(r.left), y: Y(r.bottom), width: r.width, height: r.height });
      continue;
    }
    if (el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio")) {
      const size = Math.min(r.width, r.height);
      const x = X(r.left + (r.width - size) / 2),
        y = Y(r.top + (r.height + size) / 2);
      page.drawRectangle({ x, y, width: size, height: size, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 0.8 });
      if (el.checked) {
        page.drawLine({ start: { x: x + size * 0.2, y: y + size * 0.5 }, end: { x: x + size * 0.42, y: y + size * 0.25 }, thickness: Math.max(1, size * 0.12), color: rgb(0.1, 0.1, 0.1) });
        page.drawLine({ start: { x: x + size * 0.42, y: y + size * 0.25 }, end: { x: x + size * 0.82, y: y + size * 0.78 }, thickness: Math.max(1, size * 0.12), color: rgb(0.1, 0.1, 0.1) });
      }
      continue;
    }
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") {
      const value = el.tagName === "SELECT" ? el.options[el.selectedIndex]?.text || "" : el.value || "";
      if (!value.trim()) continue;
      const font = fontFor(style);
      const size = parseFloat(style.fontSize) || 10;
      const color = cssColor(style.color) || { r: 0, g: 0, b: 0 };
      const padLeft = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.borderLeftWidth) || 0) + 1;
      const inner = r.width - padLeft * 2;
      if (el.tagName === "TEXTAREA") {
        const lineHeight = parseFloat(style.lineHeight) || size * 1.2;
        const lines = wrapPdfText(font, pdfSafeText(font, value), size, inner);
        lines.forEach((line, index) => {
          const baseline = r.top + (parseFloat(style.paddingTop) || 0) + 1 + lineHeight * index + size * 0.95;
          if (baseline < r.bottom + 1) page.drawText(line, { x: X(r.left + padLeft), y: Y(baseline), size, font, color: rgb(color.r, color.g, color.b) });
        });
      } else {
        let text = pdfSafeText(font, value);
        while (text.length > 1 && font.widthOfTextAtSize(text, size) > inner) text = text.slice(0, -1);
        page.drawText(text, { x: X(r.left + padLeft), y: Y(r.top + r.height / 2 + size * 0.35), size, font, color: rgb(color.r, color.g, color.b) });
      }
    }
  }
  // Textos: línea a línea, en la posición que ocupan en pantalla.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || !node.nodeValue.trim() || parent.closest("input, textarea, select, option, script, style")) continue;
    const style = getComputedStyle(parent);
    if (style.visibility === "hidden" || style.display === "none") continue;
    const font = fontFor(style);
    const size = parseFloat(style.fontSize) || 10;
    const color = cssColor(style.color) || { r: 0, g: 0, b: 0 };
    const underline = /underline/.test(style.textDecorationLine || style.textDecoration);
    const lines = [];
    const pattern = /\S+/g;
    for (let match = pattern.exec(node.nodeValue); match; match = pattern.exec(node.nodeValue)) {
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const box = range.getClientRects()[0];
      if (!box || !box.width) continue;
      const last = lines.at(-1);
      if (last && Math.abs(last.top - box.top) < size * 0.5) {
        last.words.push(match[0]);
        last.right = box.right;
        last.height = Math.max(last.height, box.height);
      } else lines.push({ top: box.top, left: box.left, right: box.right, height: box.height, words: [match[0]] });
    }
    for (const line of lines) {
      const text = pdfSafeText(font, line.words.join(" "));
      const target = line.right - line.left;
      const natural = font.widthOfTextAtSize(text, size);
      const fitted = natural > target * 1.03 && target > 0 ? Math.max(size * 0.7, (size * target) / natural) : size;
      const baseline = line.top + line.height * 0.79;
      page.drawText(text, { x: X(line.left), y: Y(baseline), size: fitted, font, color: rgb(color.r, color.g, color.b) });
      if (underline) page.drawLine({ start: { x: X(line.left), y: Y(baseline + size * 0.12) }, end: { x: X(line.left) + Math.min(target, font.widthOfTextAtSize(text, fitted)), y: Y(baseline + size * 0.12) }, thickness: Math.max(0.5, size * 0.06), color: rgb(color.r, color.g, color.b) });
    }
  }
}
// «PDF para enviar» de un formulario XFA: un PDF normal (sin XFA) con el
// formulario tal como se ve, los datos escritos, el texto y la firma.
async function buildFlatXfaPdf() {
  const lib = await loadPdfLib();
  const { PDFDocument, PDFName, PDFArray } = lib;
  const out = await PDFDocument.create();
  ensureXfaStyles();
  const stage = document.createElement("div");
  stage.className = "xfa-export-stage";
  document.body.append(stage);
  const date = pdfDateString();
  try {
    for (let pageNumber = 1; pageNumber <= pdfDoc.numPages; pageNumber++) {
      const pdfPage = await pdfDoc.getPage(pageNumber);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const width = viewport.width,
        height = viewport.height;
      const holder = document.createElement("div");
      holder.style.cssText = `position:relative;width:${width}px;height:${height}px;background:#fff;overflow:hidden`;
      const div = document.createElement("div");
      holder.append(div);
      stage.append(holder);
      pdfjsLib.XfaLayer.render({ viewport: viewport.clone({ dontFlip: true }), div, xfaHtml: await pdfPage.getXfa(), annotationStorage: pdfDoc.annotationStorage, linkService: xfaLinkService, intent: "display" });
      await document.fonts.ready;
      const page = out.addPage([width, height]);
      await drawDomToPdf(lib, out, page, holder, height);
      holder.remove();
      const toPdf = (x, y) => [x * width, height - y * height];
      for (const mark of annotations().filter((item) => item.page === pageNumber)) {
        if (await drawObjectOnPage(lib, out, page, mark, toPdf, width, height)) continue;
        if (mark.type === "sticky") continue;
        const dict = pdfAnnotationFor(lib, out.context, mark, toPdf, { date });
        if (!dict) continue;
        const ref = out.context.register(out.context.obj(dict));
        const annots = page.node.lookup(PDFName.of("Annots"));
        if (annots instanceof PDFArray) annots.push(ref);
        else page.node.set(PDFName.of("Annots"), out.context.obj([ref]));
      }
    }
  } finally {
    stage.remove();
  }
  out.setTitle(libraryDisplayName(currentBook?.title || currentBook?.name || "Formulario"));
  out.setProducer("Paper Reader");
  return out.save({ useObjectStreams: false });
}
// Pequeña hoja para elegir entre varias opciones (devuelve el id o null).
function chooseOption({ title, text = "", options }) {
  return new Promise((resolve) => {
    const dialog = document.createElement("div");
    dialog.className = "lib-dialog choose-dialog";
    dialog.innerHTML = `<div class="lib-dialog-card" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}"><strong>${escapeHtml(title)}</strong>${text ? `<p>${escapeHtml(text)}</p>` : ""}<div class="choose-options">${options.map((option) => `<button type="button" class="choose-option${option.primary ? " is-primary" : ""}" data-choose="${option.id}"><strong>${escapeHtml(option.label)}</strong><small>${escapeHtml(option.hint || "")}</small></button>`).join("")}</div><div class="lib-dialog-actions"><button type="button" data-dialog-cancel>Cancelar</button></div></div>`;
    const finish = (value) => {
      dialog.remove();
      resolve(value);
    };
    dialog.addEventListener("click", (event) => {
      const option = event.target.closest("[data-choose]");
      if (option) return finish(option.dataset.choose);
      if (event.target === dialog || event.target.closest("[data-dialog-cancel]")) finish(null);
    });
    dialog.addEventListener("keydown", (event) => event.key === "Escape" && finish(null));
    document.body.append(dialog);
    dialog.querySelector(".choose-option")?.focus();
  });
}
// ---- Diagnóstico de rendimiento ----
// Explica por qué una página tarda en dibujarse: cuántas operaciones de dibujo
// tiene, cuántas imágenes y de qué tamaño, fuentes y capas. Se puede copiar
// para pedir ayuda sin tener que enviar el PDF.
async function diagnosePage() {
  if (!pdfDoc || !currentBook) return toast("Abre un PDF primero");
  showLoader(true, "Analizando la página…", "Midiendo lo que cuesta dibujarla");
  const documento = pdfDoc;
  const numero = currentPage;
  const zoom = scale;
  const giro = rotation;
  const version = layersVersion;
  const vigente = () => pdfDoc === documento && currentPage === numero && scale === zoom && rotation === giro && version === layersVersion;
  const raster = document.createElement("canvas");
  try {
    const page = await getCachedPage(numero);
    const view = page.getViewport({ scale: 1 });
    const t0 = performance.now();
    const list = await page.getOperatorList();
    const parseMs = performance.now() - t0;
    const OPS = pdfjsLib.OPS;
    const names = Object.fromEntries(Object.entries(OPS).map(([name, code]) => [code, name]));
    const counts = {};
    for (const fn of list.fnArray) counts[names[fn]] = (counts[names[fn]] || 0) + 1;
    const imageOps = (counts.paintImageXObject || 0) + (counts.paintInlineImageXObject || 0) + (counts.paintImageMaskXObject || 0) + (counts.paintImageXObjectRepeat || 0) + (counts.paintImageMaskXObjectGroup || 0);
    const paths = (counts.constructPath || 0) + (counts.stroke || 0) + (counts.fill || 0) + (counts.eoFill || 0);
    const images = [];
    list.fnArray.forEach((fn, index) => {
      if (fn !== OPS.paintImageXObject) return;
      const [, width, height] = list.argsArray[index] || [];
      if (width && height) images.push(width * height);
    });
    const biggest = images.length ? Math.max(...images) : 0;
    if (!vigente()) return;
    const viewport = page.getViewport({ scale, rotation });
    const dpr = pageRenderDpr(viewport);
    raster.width = Math.floor(viewport.width * dpr);
    raster.height = Math.floor(viewport.height * dpr);
    // Los dos motores dibujan la misma página, a la vista de este dispositivo:
    // la única comparación que de verdad cuenta es con los PDF de cada uno.
    const draw = async (motor) => {
      const context = raster.getContext("2d");
      context.clearRect(0, 0, raster.width, raster.height);
      const t1 = performance.now();
      const task = page.render(pageRenderParams({ canvasContext: context, viewport, transform: [dpr, 0, 0, dpr, 0, 0], motor }));
      await task.promise;
      return datosDibujo(task, motor, t1);
    };
    const times = {};
    for (const [id] of DRAW_ENGINES) {
      times[id] = await draw(id);
      if (!vigente()) return;
    }
    raster.width = 0;
    const record = currentBook.blob ? currentBook : await dbGet(currentBook.id);
    if (!vigente()) return;
    const contenedor = viewMode === "continuous" ? $("continuousView").children[numero - 1] : $("canvasWrap");
    const lienzo = contenedor?.querySelector("canvas");
    const dibujo = dibujosVisibles.get(lienzo);
    const mostrado = !reflowMode && lienzo?.width && !contenedor.dataset.stale && dibujo?.libro === currentBook.id && dibujo.pagina === numero;
    const comparacion = times.linze.motivo
      ? `Linze → pdf.js (${Math.round(times.linze.ms)} ms en total)`
      : `Linze ${Math.round(times.linze.ms)} ms`;
    const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;
    const mp = (pixels) => `${(pixels / 1e6).toFixed(1)} Mpx`;
    const causes = [];
    if (biggest > 12e6) causes.push(`Imágenes enormes (la mayor tiene ${mp(biggest)}): descomprimirlas es lo que más cuesta.`);
    if (list.fnArray.length > 50000) causes.push(`Muchísimos trazos (${list.fnArray.length.toLocaleString("es-ES")} operaciones de dibujo), típico de planos y mapas.`);
    if (counts.setGState > 2000 || counts.beginGroup > 200) causes.push("Muchas transparencias o grupos, que son lentos de componer.");
    if (layerConfig) causes.push("Tiene capas: apagar las que no necesites (panel lateral → Capas) acelera el dibujo.");
    if (!causes.length) causes.push("Nada fuera de lo normal en esta página.");
    const lines = [
      `Documento: ${currentBook.name} (${mb(record?.blob?.size || 0)}, ${pdfDoc.numPages} páginas)`,
      `Página ${currentPage}: ${Math.round(view.width)} × ${Math.round(view.height)} pt`,
      ...(mostrado ? [
        `En pantalla: ${drawEngineName(dibujo.motor)} · ${Math.round(dibujo.ms)} ms de dibujo${dibujo.cache ? " original (desde caché)" : dibujo.precarga ? " (precarga)" : ""}.`,
        ...(dibujo.motivo ? [`Respaldo de Linze a pdf.js: ${dibujo.motivo}`] : []),
      ] : ["Sin medición del dibujo en pantalla."]),
      `Comparación a ${Math.round(scale * 100)} % y ${dpr.toFixed(2)}× · ${mp(viewport.width * viewport.height * dpr * dpr)}`,
      `Motores: ${comparacion} · pdf.js ${Math.round(times.pdfjs.ms)} ms${mostrado ? ` (en uso: ${drawEngineName(dibujo.motor)})` : ""}`,
      ...(times.linze.motivo && (!mostrado || dibujo.motivo !== times.linze.motivo) ? [`Respaldo durante la prueba: ${times.linze.motivo}`] : []),
      `Lectura de la página: ${Math.round(parseMs)} ms`,
      `Operaciones de dibujo: ${list.fnArray.length.toLocaleString("es-ES")} (trazos y rellenos: ${paths.toLocaleString("es-ES")})`,
      `Imágenes: ${imageOps}${biggest ? ` · la mayor ${mp(biggest)}` : ""}`,
      `Fuentes cambiadas: ${(counts.setFont || 0).toLocaleString("es-ES")} · transparencias: ${(counts.setGState || 0).toLocaleString("es-ES")}`,
      `Capas: ${layerConfig ? layerGroups().length : 0} · formulario: ${isXfaDocument() ? "XFA" : isFormDocument() ? "sí" : "no"}`,
      `Navegador: ${navigator.userAgent}`,
    ];
    showLoader(false);
    const choice = await chooseOption({ title: `Diagnóstico · página ${currentPage}`, text: [...causes, "", ...lines].join("\n"), options: [{ id: "copy", label: "Copiar el diagnóstico", hint: "Para pegarlo en un mensaje y pedir ayuda", primary: true }] });
    if (choice === "copy") {
      await navigator.clipboard?.writeText([...causes, "", ...lines].join("\n"));
      toast("Diagnóstico copiado");
    }
  } catch (error) {
    console.error(error);
    if (vigente()) toast("No se pudo analizar la página");
  } finally {
    raster.width = 0;
    showLoader(false);
  }
}

// ---- Imprimir ----
// Se imprime el PDF de verdad (vectorial, con el diálogo del sistema), con las
// anotaciones y los datos de formulario dentro. En el móvil se comparte: la
// hoja de compartir de iOS y Android incluye «Imprimir».
async function printablePdfBytes() {
  if (isXfaDocument()) return buildFlatXfaPdf();
  try {
    return (await buildAnnotatedPdf({ includeBoard: false })).bytes;
  } catch (error) {
    console.warn("Se imprime el PDF original", error);
    const record = currentBook.blob ? currentBook : await dbGet(currentBook.id);
    return new Uint8Array(await record.blob.arrayBuffer());
  }
}
async function printDocument() {
  if (currentBook?.kind === "html") {
    if (htmlState.view === "code") await setHtmlView("original");
    if (htmlState.view === "original" && !htmlState.frameReady) htmlState.pendingPrint = true;
    else if (htmlState.view === "original") htmlState.frame?.contentWindow?.postMessage({ paperHtml: "print" }, "*");
    else window.print();
    return;
  }
  if (!pdfDoc || !currentBook || isTextBook(currentBook)) return toast("Abre un PDF primero");
  showLoader(true, "Preparando la impresión…", "Con tus anotaciones");
  try {
    const blob = new Blob([await printablePdfBytes()], { type: "application/pdf" });
    const name = currentBook.name.replace(/\.pdf$/i, "") + ".pdf";
    if (IS_IOS || document.body.classList.contains("is-mobile")) {
      showLoader(false);
      await shareOrDownload(name, blob);
      return toast("Elige «Imprimir» en el menú de compartir");
    }
    const url = URL.createObjectURL(blob);
    document.getElementById("printFrame")?.remove();
    const frame = document.createElement("iframe");
    frame.id = "printFrame";
    frame.setAttribute("aria-hidden", "true");
    Object.assign(frame.style, { position: "fixed", right: "0", bottom: "0", width: "1px", height: "1px", border: "0", opacity: "0" });
    const fallback = () => window.open(url, "_blank", "noopener") || downloadBlob(name, blob);
    frame.onload = () => {
      // El visor de PDF del navegador necesita un instante para estar listo.
      setTimeout(() => {
        try {
          frame.contentWindow.focus();
          frame.contentWindow.print();
        } catch {
          fallback();
        }
      }, 350);
    };
    frame.onerror = fallback;
    frame.src = url;
    document.body.append(frame);
    setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000);
  } catch (error) {
    console.error(error);
    toast("No se pudo preparar la impresión");
  } finally {
    showLoader(false);
  }
}

// ---- Leer juntos: varias personas en el mismo PDF ----
// La conexión y la combinación de cambios están en salas.js. Aquí, lo que se
// ve: crear, invitar, entrar, quién está y repintar lo que llega de los demás.
const ROOM_HOME = "https://pdf-reader-beta-orcin.vercel.app/";
// En GitHub Pages y en la app de escritorio no hay servidor local: se usa el de Vercel (mismo código).
const roomBase = esEscritorio() || /\.github\.io$/.test(location.hostname) ? ROOM_HOME : `${location.origin}/`;
const ROOMS_API = `${roomBase}api/sala`;
const ROOM_COLORS = ["#2f70e0", "#c2410c", "#15803d", "#9333ea", "#be185d", "#0e7490", "#a16207", "#475569"];
let room = null; // { bookId, state, connection }
// Solo se ofrece si el servidor está activado y responde.
let roomsActive = false;
async function roomsAvailable() {
  if (!roomsActive) roomsActive = await fetch(`${ROOMS_API}?a=estado`, { cache: "no-store", signal: AbortSignal.timeout(2500) }).then((response) => response.ok && response.json()).then((state) => state?.activo === true).catch(() => false);
  return roomsActive;
}
let roomRepaint = null;
let roomPointer = false;
let roomLastActivity = Date.now();
let roomHiddenAt = 0;
function roomKey(bookId) {
  return `paper.room.${bookId}`;
}
function roomUserName() {
  return (kv.getItem("paper.room-name") || "").trim();
}
function roomColor(name) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return ROOM_COLORS[hash % ROOM_COLORS.length];
}
function roomAvatar(name) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => [...word][0]).join("").toUpperCase() || "?";
  return `<i class="room-avatar" style="--who:${roomColor(name)}" title="${escapeHtml(name)}">${escapeHtml(initials)}</i>`;
}
// Al abrir otro documento se deja la sesión anterior y se entra en la suya.
function roomLoadDocument() {
  const state = currentBook && pdfDoc && !isTextBook(currentBook) ? getJSON(roomKey(currentBook.id), null) : null;
  if (room && room.bookId === currentBook?.id && state?.id === room.state.id && !room.connection.ended) return;
  room?.connection.stop();
  room = null;
  $("roomPanel")?.remove();
  if (state?.id && state.v) {
    const bookId = currentBook.id;
    const joined = { bookId, state: { ...state, items: state.items || {}, private: state.private || [] } };
    joined.connection = new RoomConnection(ROOMS_API, joined.state, {
      getMarks: () => getJSON(key(bookId, "annotations"), []),
      setMarks: (marks, changes) => {
        setJSON(key(bookId, "annotations"), marks);
        if (room === joined) roomApplied(changes);
      },
      save: () => room === joined && setJSON(roomKey(bookId), joined.state),
      name: () => roomUserName() || "Alguien",
      page: () => currentPage,
      pages: () => pdfDoc?.numPages || 1,
      onStatus: (status) => {
        if (room !== joined) return;
        if (status === "closed") return roomForget("La sesión ha terminado. Las marcas se quedan en tu copia.");
        renderRoom();
      },
      onPeople: ({ joined: person, asked, left } = {}) => {
        if (room !== joined) return;
        if (person && asked) toast(`${person.name} ha entrado`, 2200);
        if (left) toast(`${left.name} ha salido`, 1800);
        renderRoom();
      },
      onNotice: (text) => room === joined && toast(text, 4500),
      onChat: (messages, live) => room === joined && roomChatArrived(messages, live),
    });
    room = joined;
    roomLastActivity = Date.now();
    joined.connection.start().catch((error) => console.error("Leer juntos:", error));
  }
  renderRoom();
}
function roomForget(message = "") {
  if (!room) return;
  const { bookId, connection } = room;
  connection.stop();
  room = null;
  kv.removeItem(roomKey(bookId));
  $("roomPanel")?.remove();
  renderRoom();
  if (message) toast(message, 4000);
}
// Antes de guardar cambios propios: las marcas nuevas llevan el nombre de quien
// las hace, para que los demás sepan de quién son.
function roomSignMarks(items) {
  if (!room || room.bookId !== currentBook?.id || !room.connection.canEdit) return items;
  const name = roomUserName();
  const kept = new Set(room.state.private);
  return items.map((mark) => (mark.author || !name || kept.has(mark.id) || room.state.items[mark.id] ? mark : { ...mark, author: name }));
}
// ---- Lo que llega de los demás ----
function roomApplied(changes) {
  // Deshacer solo deshace lo propio: lo ajeno se añade también al historial.
  for (const stack of [annotationUndo, annotationRedo]) {
    for (const snapshot of stack) {
      for (const { id, before, after } of changes) {
        const index = snapshot.findIndex((mark) => mark.id === id);
        if (after && index >= 0) snapshot[index] = structuredClone(after);
        else if (after && !before) snapshot.push(structuredClone(after));
        else if (index >= 0) snapshot.splice(index, 1);
      }
    }
  }
  // Los campos de texto abiertos se combinan con lo que se esté escribiendo.
  for (const { id, before, after } of changes) {
    if (!after) continue;
    const fields = [[document.querySelector(`[data-note-text="${CSS.escape(id)}"]`), "note"]];
    if (id === selectedAnnotationId) fields.push([$("annotationEditor").querySelector("[data-editor-note]"), "note"], [$("annotationEditor").querySelector("[data-editor-text]"), "text"]);
    for (const [field, name] of fields) if (field) mergeIntoField(field, String(before?.[name] || ""), String(after[name] || ""));
  }
  roomRepaint = [...(roomRepaint || []), ...changes];
  repaintRoomChanges();
}
function mergeIntoField(field, before, after) {
  const typed = field.value;
  const next = mergeText(before, typed, after);
  if (next === typed) return;
  const caret = (position) => {
    let same = 0;
    while (same < typed.length && typed[same] === next[same]) same++;
    return position <= same ? position : Math.max(same, position + next.length - typed.length);
  };
  const [start, end] = [caret(field.selectionStart), caret(field.selectionEnd)];
  field.value = next;
  if (document.activeElement === field) field.setSelectionRange(start, end);
}
// Repintar a mitad de un trazo o de un arrastre lo cortaría: se espera.
function repaintRoomChanges() {
  if (!roomRepaint || roomPointer || !currentBook) return;
  const changes = roomRepaint;
  roomRepaint = null;
  if (changes.some(({ id, after }) => !after && id === selectedAnnotationId)) closeAnnotationEditor();
  renderAnnotations();
  renderAnnotationList();
  updateThumbNoteBadges();
  const notes = $("notebookPanel");
  if (notes.hidden) return;
  if (notes.contains(document.activeElement) && document.activeElement.matches("textarea")) notes.dataset.stale = "1";
  else renderNotebook();
}
document.addEventListener("pointerdown", () => (roomPointer = true), true);
for (const type of ["pointerup", "pointercancel"]) {
  document.addEventListener(type, () => {
    roomPointer = false;
    if (roomRepaint) setTimeout(repaintRoomChanges, 60);
  }, true);
}
$("notebookPanel").addEventListener("focusout", () => {
  setTimeout(() => {
    const notes = $("notebookPanel");
    if (!notes.dataset.stale || notes.hidden || notes.contains(document.activeElement)) return;
    delete notes.dataset.stale;
    renderNotebook();
  }, 250);
});
// ---- Ahorrar conexión ----
// En segundo plano o tras diez minutos sin tocar nada se suelta; vuelve al
// momento con el primer toque. Lo pendiente está siempre guardado.
for (const type of ["pointerdown", "keydown", "wheel", "touchmove"]) {
  document.addEventListener(type, () => {
    roomLastActivity = Date.now();
    if (room?.connection.paused) room.connection.wake();
  }, { passive: true, capture: true });
}
setInterval(() => {
  if (!room) return;
  const hidden = document.visibilityState === "hidden" && Date.now() - roomHiddenAt > 45_000;
  if (hidden || Date.now() - roomLastActivity > 10 * 60_000) room.connection.pause();
}, 15_000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") return void (roomHiddenAt = Date.now());
  roomLastActivity = Date.now();
  if (!room) return;
  // Tras un rato dormido, el móvil da por viva una conexión que ya no lo está.
  if (Date.now() - roomHiddenAt > 20_000) room.connection.pause();
  room.connection.wake();
});
window.addEventListener("online", () => room?.connection.wake());
// ---- Interfaz ----
const ROOM_STATUS = {
  connecting: "Conectando…",
  offline: "Sin conexión: lo que hagas se enviará al volver",
  paused: "En pausa: toca la página para seguir",
  full: "La sesión está llena; se reintentará",
  quota: "Se ha llegado al máximo gratuito de este mes. Lo que hagas se guarda aquí y se enviará cuando vuelva",
};
function renderRoom() {
  const chip = $("roomChip");
  chip.hidden = !room;
  syncRoomChat();
  if (!room) return;
  const { connection } = room;
  const people = [...connection.people.values()];
  const online = connection.status === "online";
  chip.classList.toggle("is-offline", !online);
  chip.innerHTML = online && people.length ? people.slice(0, 3).map((person) => roomAvatar(person.name)).join("") + (people.length > 3 ? `<b>+${people.length - 3}</b>` : "") : iconSvg("people");
  const label = online ? (people.length ? `Leyendo con ${people.map((person) => person.name).join(", ")}` : "Leer juntos: ahora solo estás tú") : ROOM_STATUS[connection.status] || "";
  chip.title = label;
  chip.setAttribute("aria-label", label);
  const panel = $("roomPanel");
  if (panel) renderRoomPanel(panel);
}
function openRoomPanel() {
  if (!room) return createRoomFlow();
  $("roomPanel")?.remove();
  const panel = document.createElement("div");
  panel.id = "roomPanel";
  panel.className = "lib-dialog room-dialog";
  panel.addEventListener("click", (event) => {
    if (event.target === panel) return panel.remove();
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.roomPage) {
      panel.remove();
      return jumpToPage(Math.min(pdfDoc?.numPages || 1, Number(button.dataset.roomPage)));
    }
    ({
      close: () => panel.remove(),
      edit: () => sendRoomLink(true),
      view: () => sendRoomLink(false),
      name: renameRoomUser,
      mine: shareMyMarks,
      chat: () => (panel.remove(), openRoomChat({ focus: true })),
      leave: leaveRoom,
      end: endRoom,
    })[button.dataset.room]?.();
  });
  panel.addEventListener("keydown", (event) => event.key === "Escape" && panel.remove());
  document.body.append(panel);
  renderRoomPanel(panel);
  panel.querySelector("button")?.focus();
}
function roomPrivateCount() {
  const kept = new Set(room.state.private);
  return annotations().filter((mark) => kept.has(mark.id) && !noteIsEmpty(mark)).length;
}
function renderRoomPanel(panel) {
  const { connection, state } = room;
  const focused = document.activeElement?.closest?.("#roomPanel [data-room]")?.dataset.room;
  const people = [...connection.people.values()].sort((a, b) => a.name.localeCompare(b.name));
  const mine = connection.canEdit ? roomPrivateCount() : 0;
  const send = navigator.share && document.body.classList.contains("is-mobile") ? "Enviar" : "Copiar";
  const linkRow = (id, title, hint) => `<div class="room-link"><span><strong>${title}</strong><small>${hint}</small></span><button type="button" class="${id === "edit" ? "is-primary" : ""}" data-room="${id}" aria-label="${send} el enlace: ${title}">${iconSvg(send === "Enviar" ? "share" : "copy")}${send}</button></div>`;
  const me = roomUserName() || "Tú";
  panel.innerHTML = `<div class="lib-dialog-card" role="dialog" aria-modal="true" aria-label="Leer juntos"><header class="room-head"><strong>Leer juntos</strong><button type="button" class="btn icon" data-room="close" aria-label="Cerrar">${iconSvg("close")}</button></header>${connection.status === "online" ? "" : `<p class="room-status" role="status">${ROOM_STATUS[connection.status] || ""}</p>`}<div class="room-people"><div class="room-person">${roomAvatar(me)}<span><strong>${escapeHtml(me)}</strong><small>Tú${connection.canEdit ? "" : " · solo ver"}</small></span><button type="button" data-room="name">Cambiar nombre</button></div>${people.map((person) => `<div class="room-person">${roomAvatar(person.name)}<span><strong>${escapeHtml(person.name)}</strong><small>Página ${person.page}</small></span><button type="button" data-room-page="${person.page}">Ir a su página</button></div>`).join("")}${connection.status === "online" && !people.length ? '<p class="room-hint">Ahora no hay nadie más. Quien entre después verá todo lo compartido.</p>' : ""}</div><button type="button" class="room-row" data-room="chat">${iconSvg("chat")}<span>Abrir el chat</span>${roomUnread() ? `<b class="room-unread">${roomUnread()} sin leer</b>` : ""}</button><div class="room-links"><div class="label">Invitar</div>${state.e ? linkRow("edit", "Pueden anotar", "Marcas y notas de todos, al momento") : ""}${linkRow("view", "Solo ver", "Ven lo compartido, sin cambiarlo")}<p class="room-hint">Cualquiera que tenga el enlace puede entrar.</p></div>${mine ? `<button type="button" class="room-row" data-room="mine">${iconSvg("share")}<span>Compartir también ${mine === 1 ? "tu marca privada" : `tus ${mine} marcas privadas`}</span></button>` : ""}<div class="room-foot"><button type="button" data-room="leave">Salir de la sesión</button>${state.o ? '<button type="button" class="is-danger" data-room="end">Cerrarla para todos</button>' : ""}</div></div>`;
  if (focused) panel.querySelector(`[data-room="${focused}"]`)?.focus();
}
// ---- Chat de la sesión ----
// Tercera pestaña del panel derecho; en el móvil, una hoja inferior. Cada
// mensaje recuerda en qué página estaba quien lo escribió.
const chatDrafts = new Map();
let chatRoom = "";
function roomUnread() {
  if (!room) return 0;
  const { chat, chatRead = 0, me } = room.state;
  return chat.filter((message) => message.s > chatRead && message.by !== me).length;
}
function roomChatVisible() {
  return !$("roomChat").hidden && document.visibilityState === "visible";
}
function markRoomChatRead() {
  if (!room || !roomChatVisible() || !roomUnread()) return;
  room.state.chatRead = room.state.chat.at(-1).s;
  setJSON(roomKey(room.bookId), room.state);
}
function syncRoomChat() {
  $("dockTabChat").hidden = !room;
  if (!room) {
    if ($("roomChat").hidden) return;
    // Al pasar a un documento sin sesión, el panel derecho sigue abierto.
    const docked = dock.on && currentBook;
    hideRoomChat();
    if (docked) openAssistant({ focus: false });
    else syncDock();
    return;
  }
  if (chatRoom !== room.state.id) {
    chatRoom = room.state.id;
    $("roomChatInput").value = chatDrafts.get(chatRoom) || "";
    autosizeRoomChat();
    if (!$("roomChat").hidden) renderRoomChat({ toEnd: true });
  }
  const { connection } = room;
  const people = connection.people.size;
  $("roomChatStatus").textContent = connection.status === "online" ? (people ? `${people + 1} personas conectadas` : "Ahora solo estás tú: quien entre después lo leerá") : ROOM_STATUS[connection.status] || "";
  const unread = roomUnread() > 0;
  $("dockTabChat").classList.toggle("has-unread", unread);
  $("roomChip").classList.toggle("has-unread", unread);
}
function roomChatArrived(messages, live) {
  if (!$("roomChat").hidden) renderRoomChat();
  markRoomChatRead();
  renderRoom();
  const last = messages.at(-1);
  if (last && live && !roomChatVisible()) toast(`${last.n}: ${last.x.length > 90 ? `${last.x.slice(0, 88)}…` : last.x}`, 6000, { label: "Responder", run: () => openRoomChat({ focus: true }) });
}
function chatTime(at) {
  const date = new Date(at);
  const time = date.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString("es", { day: "numeric", month: "short" })}, ${time}`;
}
function chatTextHtml(text) {
  return text.split(/(https?:\/\/[^\s<>"]+)/g).map((part, index) => (index % 2 ? `<a href="${escapeHtml(part)}" target="_blank" rel="noopener noreferrer">${escapeHtml(part)}</a>` : escapeHtml(part))).join("");
}
function renderRoomChat({ toEnd = false } = {}) {
  if (!room) return;
  const list = $("roomChatList");
  const { chat, outbox, me } = room.state;
  // Si se está leyendo algo de más arriba, un mensaje nuevo no mueve la lista.
  const atEnd = toEnd || list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  if (!chat.length && !outbox.length) {
    list.innerHTML = `<div class="rc-empty">${iconSvg("chat")}<strong>Chat de la sesión</strong><p>Lo leen todos los que tengan el enlace, también quien entre más tarde. Va cifrado, como el PDF.</p></div>`;
    return;
  }
  let previous = null;
  list.innerHTML = [...chat, ...outbox]
    .map((message) => {
      const mine = message.by === me;
      const waiting = !message.s;
      // Seguidos, de la misma persona y en la misma página: una sola cabecera.
      const joined = previous && previous.by === message.by && previous.n === message.n && previous.p === message.p && message.at - previous.at < 5 * 60_000;
      previous = message;
      const page = message.p ? `<button type="button" data-chat-page="${message.p}" title="Ir a la página ${message.p}">p. ${message.p}</button>` : "";
      const head = joined ? "" : `<header>${mine ? "" : `${roomAvatar(message.n)}<strong>${escapeHtml(message.n)}</strong>`}<time>${chatTime(message.at)}</time>${page}</header>`;
      const status = message.failed ? "No enviado: la sesión está llena" : room.connection.status === "online" ? "Enviando…" : "Se enviará al volver la conexión";
      return `<article class="rc-msg${mine ? " is-mine" : ""}${waiting ? " is-waiting" : ""}${joined ? " is-joined" : ""}">${head}<p>${chatTextHtml(message.x)}</p>${waiting ? `<small>${status}</small>` : ""}</article>`;
    })
    .join("");
  if (atEnd) list.scrollTop = list.scrollHeight;
}
function openRoomChat({ focus = window.innerWidth > 700 } = {}) {
  if (!room) return;
  $("roomChat").hidden = false;
  document.body.classList.add("room-chat-open");
  dock.tab = "chat";
  syncDock();
  fitRoomChat();
  renderRoomChat({ toEnd: true });
  markRoomChatRead();
  renderRoom();
  if (focus) $("roomChatInput").focus({ preventScroll: true });
}
function hideRoomChat() {
  $("roomChat").hidden = true;
  document.body.classList.remove("room-chat-open");
}
function closeRoomChat() {
  hideRoomChat();
  syncDock();
}
function autosizeRoomChat() {
  const input = $("roomChatInput");
  input.style.height = "";
  if (input.value && input.scrollHeight) input.style.height = `${Math.min(140, input.scrollHeight)}px`;
}
// En el móvil el teclado no encoge la página: la hoja se sube por encima.
function fitRoomChat() {
  const view = window.visualViewport;
  if (!view || $("roomChat").hidden) return;
  const covered = window.innerWidth <= 700 ? Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop)) : 0;
  $("roomChat").style.setProperty("--keyboard", `${covered}px`);
  $("roomChat").style.setProperty("--visible-h", `${Math.round(view.height)}px`);
}
function sendRoomChat() {
  const input = $("roomChatInput");
  if (!room || !room.connection.sendChat(input.value)) return;
  input.value = "";
  chatDrafts.delete(room.state.id);
  autosizeRoomChat();
  renderRoomChat({ toEnd: true });
}
function bindRoomChat() {
  const panel = $("roomChat");
  const input = $("roomChatInput");
  input.maxLength = MAX_CHAT_TEXT;
  setIcon("roomChatSend", "send");
  setIcon("roomChatClose", "close");
  $("roomChatClose").onclick = closeRoomChat;
  $("roomChatForm").addEventListener("submit", (event) => {
    event.preventDefault();
    sendRoomChat();
    input.focus({ preventScroll: true });
  });
  input.addEventListener("input", () => {
    if (room) chatDrafts.set(room.state.id, input.value);
    autosizeRoomChat();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    sendRoomChat();
  });
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    if (dock.on) document.activeElement?.blur();
    else closeRoomChat();
  });
  panel.addEventListener("click", (event) => {
    const page = event.target.closest("[data-chat-page]")?.dataset.chatPage;
    if (!page) return;
    if (window.innerWidth <= 700) closeRoomChat();
    jumpToPage(Math.min(pdfDoc?.numPages || 1, Number(page)));
  });
  bindSheetDrag(panel, $("roomChatHead"), closeRoomChat);
  for (const type of ["resize", "scroll"]) window.visualViewport?.addEventListener(type, fitRoomChat);
  document.addEventListener("visibilitychange", () => {
    if (!room || !roomChatVisible()) return;
    markRoomChatRead();
    renderRoom();
  });
}
async function sendRoomLink(canEdit) {
  const url = roomLink(roomBase, room.state, canEdit);
  const title = bookDisplayTitle(currentBook);
  if (navigator.share && document.body.classList.contains("is-mobile")) {
    try {
      return await navigator.share({ title, text: `Leamos juntos «${title}»`, url });
    } catch (error) {
      if (error?.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast(canEdit ? "Enlace para anotar copiado" : "Enlace de solo ver copiado", 2200);
  } catch {
    askName({ title: "Copia el enlace", value: url, action: "Hecho", max: 300 });
  }
}
async function renameRoomUser() {
  const name = await askName({ title: "Tu nombre", text: "Es el que ven los demás.", value: roomUserName(), action: "Guardar" });
  if (!name || !room) return;
  kv.setItem("paper.room-name", name.slice(0, 40));
  room.connection.sendPresence();
  openRoomPanel();
}
function shareMyMarks() {
  const mine = new Set(room.state.private);
  room.state.private.length = 0;
  setAnnotations(annotations().map((mark) => (mine.has(mark.id) && !mark.author ? { ...mark, author: roomUserName() } : mark)));
  renderAnnotationList();
  renderRoom();
  toast("Tus marcas ya las ven los demás", 2400);
}
async function leaveRoom() {
  const pending = room.connection.hasPending();
  $("roomPanel")?.remove();
  const text = `Las marcas se quedan en tu copia, pero dejarás de recibir y enviar cambios y el chat se borra de este dispositivo.${pending ? " Hay cambios tuyos sin enviar: los demás no los verán." : ""}${room.state.o ? " La creaste tú: si sales, ya no podrás cerrarla para todos (caduca sola a los 60 días sin uso)." : ""}`;
  if (await confirmDialog({ title: "¿Salir de la sesión?", text, confirmLabel: "Salir" })) roomForget("Has salido de la sesión");
}
async function endRoom() {
  $("roomPanel")?.remove();
  const text = "Todos dejarán de compartir y el PDF se borrará del servidor. Cada persona conserva su copia con las marcas que tenga; el chat se borra.";
  if (!(await confirmDialog({ title: "¿Cerrar la sesión para todos?", text, confirmLabel: "Cerrar sesión", danger: true })) || !room) return;
  const { state } = room;
  showLoader(true, "Cerrando la sesión…", "Borrando el PDF del servidor");
  try {
    await closeRoom(ROOMS_API, state).catch((error) => {
      if (error.status !== 404) throw error;
    });
    roomForget();
    toast("Sesión cerrada y PDF borrado del servidor", 4000);
  } catch (error) {
    toast(error.message || "No se pudo cerrar la sesión", 4000);
  } finally {
    showLoader(false);
  }
}
// Nombre y, al crear, si entran las marcas que ya había.
function askRoom({ title, text, action, marks = 0 }) {
  return new Promise((resolve) => {
    const dialog = document.createElement("form");
    dialog.className = "lib-dialog room-dialog";
    dialog.innerHTML = `<div class="lib-dialog-card" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}"><strong>${escapeHtml(title)}</strong><p class="lib-dialog-text">${escapeHtml(text)}</p><label class="room-field">Tu nombre<input name="who" type="text" maxlength="40" required autocomplete="name" enterkeyhint="done" placeholder="Cómo te verán los demás" /></label>${marks ? `<label class="room-check"><input name="marks" type="checkbox" /><span>Compartir también ${marks === 1 ? "la marca que ya tengo" : `las ${marks} marcas que ya tengo`}</span></label>` : ""}<div class="lib-dialog-actions"><button type="button" data-dialog-cancel>Cancelar</button><button type="submit" class="is-primary">${escapeHtml(action)}</button></div></div>`;
    const input = dialog.elements.who;
    input.value = roomUserName();
    const finish = (value) => {
      dialog.remove();
      resolve(value);
    };
    dialog.addEventListener("submit", (event) => {
      event.preventDefault();
      const name = input.value.replace(/\s+/g, " ").trim();
      if (!name) return input.focus();
      kv.setItem("paper.room-name", name);
      finish({ marks: Boolean(dialog.elements.marks?.checked) });
    });
    dialog.addEventListener("click", (event) => {
      if (event.target.closest("[data-dialog-cancel]")) finish(null);
    });
    dialog.addEventListener("keydown", (event) => event.key === "Escape" && (event.stopPropagation(), finish(null)));
    document.body.append(dialog);
    input.focus();
  });
}
async function createRoomFlow() {
  if (!pdfDoc || !currentBook || isTextBook(currentBook)) return toast("Abre un PDF primero");
  if (room) return openRoomPanel();
  const book = currentBook;
  if ((book.size || 0) > MAX_ROOM_FILE) return toast("Este PDF es demasiado grande para leerlo juntos (máximo 59 MB)", 4500);
  flushNotebook();
  const marks = annotations().filter((mark) => !noteIsEmpty(mark)).length;
  const answer = await askRoom({
    title: "Leer juntos",
    text: "Se crea un enlace para que otras personas entren en este PDF y veáis las marcas y notas de todos al momento. El PDF se sube cifrado: solo puede abrirlo quien tenga el enlace. Se borra al cerrar la sesión o tras 60 días sin uso.",
    action: "Crear enlace",
    marks,
  });
  if (!answer || currentBook !== book) return;
  showLoader(true, "Preparando la sesión…", "Cifrando y subiendo el PDF");
  try {
    const blob = book.blob || (book.handle ? await linkedFile(book, { interactive: true }) : (await dbGet(book.id))?.blob);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const keys = newRoomKeys();
    await createRoom(ROOMS_API, keys, { bytes, meta: { name: book.name, doc: await contentId(bytes) } }, (part) => ($("loaderText").textContent = `Subiendo el PDF cifrado… ${Math.round(part * 100)} %`));
    setJSON(roomKey(book.id), { ...keys, since: 0, items: {}, private: answer.marks ? [] : getJSON(key(book.id, "annotations"), []).map((mark) => mark.id) });
    if (currentBook?.id !== book.id) return toast("Sesión creada: vuelve a abrir el PDF para invitar", 4000);
    roomLoadDocument();
    if (answer.marks) setAnnotations(annotations());
    showLoader(false);
    openRoomPanel();
  } catch (error) {
    console.error("No se pudo crear la sesión", error);
    toast(error instanceof RoomError || error instanceof LinkedAccessError ? error.message : "No se pudo crear la sesión", 5000);
  } finally {
    showLoader(false);
  }
}
// Entrar con un enlace. Devuelve false si no se llegó a entrar.
let roomJoining = null; // { id, done }: la misma invitación puede llegar por dos vías
function joinRoom(keys) {
  if (roomJoining?.id === keys.id) return roomJoining.done;
  const joining = { id: keys.id };
  roomJoining = joining;
  joining.done = enterRoom(keys).finally(() => roomJoining === joining && (roomJoining = null));
  return joining.done;
}
async function enterRoom(keys) {
  const known = kv.keys("paper.room.").find((name) => getJSON(name, null)?.id === keys.id);
  if (known) {
    const bookId = known.slice("paper.room.".length);
    if ((await dbGet(bookId))?.id) {
      const state = getJSON(known, null);
      if (keys.e && !state.e) {
        if (room?.bookId === bookId) room.connection.stop();
        setJSON(known, { ...state, e: keys.e });
      }
      closeLibrary();
      if (currentBook?.id === bookId) {
        roomLoadDocument();
        toast("Ya estás en esta sesión", 2600);
      } else await openStored(bookId);
      return true;
    }
    kv.removeItem(known);
  }
  showLoader(true, "Abriendo la invitación…", "Leer juntos");
  try {
    const info = await roomInfo(ROOMS_API, keys);
    showLoader(false);
    const name = `${String(info.meta.name || "documento").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\.pdf$/i, "").trim().slice(0, 150) || "documento"}.pdf`;
    const canEdit = info.permiso !== "ver";
    const answer = await askRoom({
      title: "Te invitan a leer juntos",
      text: `«${libraryDisplayName(name)}». ${canEdit ? "Veréis las marcas y notas de todos al momento." : "Verás las marcas y notas de los demás; las tuyas se quedan en tu dispositivo."} Los demás verán tu nombre y por qué página vas.`,
      action: "Entrar",
    });
    if (!answer) return false;
    showLoader(true, "Descargando el PDF…", "Cifrado de extremo a extremo");
    let id = isContentId(info.meta.doc) && (await dbGet(info.meta.doc))?.blob ? info.meta.doc : "";
    if (id) await openStored(id);
    else {
      const blob = await downloadRoomFile(ROOMS_API, keys, info.partes, (part) => ($("loaderText").textContent = `${Math.round(part * 100)} %`));
      id = await addFile(new File([blob], name, { type: "application/pdf" }), true, { folderId: "" });
    }
    if (!id || currentBook?.id !== id || !pdfDoc) return false;
    // Lo que ya hubiera anotado en este mismo PDF no se comparte sin querer.
    const mine = annotations().map((mark) => mark.id);
    setJSON(roomKey(id), { id: keys.id, v: keys.v, e: keys.e, since: 0, items: {}, private: mine });
    closeLibrary();
    roomLoadDocument();
    toast(mine.length && canEdit ? "Has entrado. Las marcas que ya tenías siguen siendo privadas." : "Has entrado en la sesión", 3200);
    return true;
  } catch (error) {
    console.error("No se pudo entrar en la sesión", error);
    toast(error instanceof RoomError ? error.message : "El enlace no es válido o está incompleto", 5000);
    return false;
  } finally {
    showLoader(false);
  }
}
// El enlace trae las claves tras «#»: se quitan de la barra de direcciones.
function takeRoomInvite() {
  const keys = parseRoomLink(location.hash);
  if (/^#sala=/.test(location.hash)) {
    history.replaceState(null, "", location.pathname + location.search);
    if (!keys) toast("El enlace está incompleto: pide que te lo vuelvan a enviar", 5000);
  }
  return keys;
}
window.addEventListener("hashchange", () => {
  const keys = takeRoomInvite();
  if (keys) joinRoom(keys);
});

// ---- Extraer y unir páginas ----
// «1-3, 7, 10-» → [1, 2, 3, 7, 10, …, total] (en ese orden, sin repetir).
function parsePageRange(text, total) {
  const pages = [];
  for (const part of String(text).split(/[,;\s]+/).filter(Boolean)) {
    const match = part.match(/^(\d*)\s*(?:[-–—:]\s*(\d*))?$/);
    if (!match || (!match[1] && match[2] === undefined)) return null;
    const single = match[2] === undefined;
    const from = match[1] ? Number(match[1]) : 1;
    const to = single ? from : match[2] ? Number(match[2]) : total;
    if (from < 1 || to > total || from > to) return null;
    for (let page = from; page <= to; page++) if (!pages.includes(page)) pages.push(page);
  }
  return pages.length ? pages : null;
}
async function recordBytes(record) {
  const source = record.blob ? record : await dbGet(record.id);
  return new Uint8Array(await source.blob.arrayBuffer());
}
async function extractPages() {
  if (!pdfDoc || !currentBook || isTextBook(currentBook)) return toast("Abre un PDF primero");
  const total = pdfDoc.numPages;
  const answer = await askName({ title: "Extraer páginas", text: `Qué páginas quieres en el PDF nuevo (de 1 a ${total}). Por ejemplo: 1-3, 7, 10-`, value: String(currentPage), action: "Extraer", placeholder: "1-3, 7" });
  if (!answer) return;
  const pages = parsePageRange(answer, total);
  if (!pages) return toast(`No entiendo «${answer}». Escribe algo como 1-3, 7 (hasta la ${total})`);
  const where = await chooseOption({ title: `${pages.length} página${pages.length === 1 ? "" : "s"}`, options: [
    { id: "library", label: "Añadir a la biblioteca", hint: "Como un documento nuevo, para leerlo y anotarlo aquí.", primary: true },
    { id: "download", label: "Descargar", hint: "Guardar el PDF nuevo en este dispositivo." },
  ] });
  if (!where) return;
  showLoader(true, "Extrayendo páginas…", "Se hace en este dispositivo");
  try {
    const { PDFDocument } = await loadPdfLib();
    const source = await PDFDocument.load(await recordBytes(currentBook), { ignoreEncryption: true, updateMetadata: false });
    if (source.isEncrypted) return toast("Este PDF está protegido y no se puede dividir");
    const target = await PDFDocument.create();
    (await target.copyPages(source, pages.map((page) => page - 1))).forEach((page) => target.addPage(page));
    const label = pages.length === 1 ? `p${pages[0]}` : `p${pages[0]}-${pages[pages.length - 1]}`;
    const name = `${currentBook.name.replace(/\.pdf$/i, "")} (${label}).pdf`;
    const file = new File([await target.save()], name, { type: "application/pdf" });
    if (where === "download") {
      downloadBlob(name, file);
      toast(`PDF con ${pages.length} página${pages.length === 1 ? "" : "s"} descargado`);
    } else {
      await addFile(file, false, { pages: pages.length });
      toast(`«${libraryDisplayName(name)}» añadido a la biblioteca`);
    }
  } catch (error) {
    console.error(error);
    toast("No se pudieron extraer las páginas");
  } finally {
    showLoader(false);
  }
}
// Une dos PDFs de la biblioteca (primero + segundo) en un documento nuevo.
async function mergeBooks(firstId, secondId) {
  showLoader(true, "Uniendo los PDFs…", "Se hace en este dispositivo");
  try {
    const [first, second] = await Promise.all([dbGet(firstId), dbGet(secondId)]);
    if (!first || !second || isTextBook(first) || isTextBook(second)) return toast("Solo se pueden unir PDFs");
    const { PDFDocument } = await loadPdfLib();
    const target = await PDFDocument.create();
    for (const record of [first, second]) {
      const source = await PDFDocument.load(await recordBytes(record), { ignoreEncryption: true, updateMetadata: false });
      if (source.isEncrypted) return toast(`«${libraryDisplayName(record.name)}» está protegido y no se puede unir`);
      (await target.copyPages(source, source.getPageIndices())).forEach((page) => target.addPage(page));
    }
    const name = `${first.name.replace(/\.pdf$/i, "")} + ${second.name.replace(/\.pdf$/i, "")}.pdf`;
    await addFile(new File([await target.save()], name, { type: "application/pdf" }), false, { pages: target.getPageCount() });
    toast(`«${libraryDisplayName(name)}» añadido a la biblioteca`);
  } catch (error) {
    console.error(error);
    toast("No se pudieron unir los PDFs");
  } finally {
    showLoader(false);
  }
}

// ---- Pantalla encendida ----
// Mientras la app pasa las páginas sola (auto-scroll, presentación, lectura en
// voz alta) no se toca la pantalla: se evita que el dispositivo la apague.
let wakeLock = null;
async function syncWakeLock() {
  // En el móvil, leer una página densa lleva más que el apagado automático: la
  // pantalla sigue encendida hasta cuatro minutos después del último toque.
  const reading = $("libraryPanel").hidden && matchMedia("(pointer: coarse)").matches && lastReadingTouchAt > Date.now() - 240_000;
  const wanted = Boolean(currentBook) && document.visibilityState === "visible" && (autoScroll.on || presentationMode || ttsActive || reading);
  if (!("wakeLock" in navigator)) return;
  if (wanted && !wakeLock) {
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => (wakeLock = null));
    } catch {}
  } else if (!wanted && wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}
document.addEventListener("visibilitychange", () => syncWakeLock());
setInterval(() => syncWakeLock(), 5000);

// ---- Compartir ----
// Abre la hoja de compartir del sistema con el archivo. Devuelve "shared",
// "cancelled" o "downloaded" (cuando el navegador no sabe compartir archivos).
async function shareFile(name, blob) {
  const file = new File([blob], name, { type: blob.type || (/\.pdf$/i.test(name) ? "application/pdf" : /\.epub$/i.test(name) ? "application/epub+zip" : /\.x?html?$/i.test(name) ? "text/html" : "text/plain") });
  const download = () => (downloadBlob(name, file), "downloaded");
  let supported = false;
  try {
    supported = Boolean(navigator.share && navigator.canShare?.({ files: [file] }));
  } catch {}
  if (!supported) return download();
  const share = async () => {
    try {
      await navigator.share({ files: [file], title: name });
      return "shared";
    } catch (error) {
      return error?.name === "AbortError" ? "cancelled" : error?.name === "NotAllowedError" ? "blocked" : "failed";
    }
  };
  let result = await share();
  if (result === "blocked") {
    // Preparar un PDF largo tarda más de lo que el navegador da por válido el
    // toque que lo pidió: se pide otro con el archivo ya listo.
    showLoader(false);
    const choice = await chooseOption({ title: "Listo para compartir", text: name, options: [
      { id: "share", label: "Compartir", hint: "Abrir el menú de compartir.", primary: true },
      { id: "download", label: "Descargar", hint: "Guardarlo en este dispositivo." },
    ] });
    if (!choice) return "cancelled";
    if (choice === "download") return download();
    result = await share();
  }
  return result === "shared" || result === "cancelled" ? result : download();
}
async function shareOrDownload(name, blob) {
  if (window.innerWidth <= 900) return shareFile(name, blob);
  downloadBlob(name, blob);
  return "downloaded";
}
// Lo que se ha añadido a un PDF (abierto o no), en palabras; "" si nada.
function addedToPdf(id) {
  const parts = [];
  const plural = (count, one, many) => count && parts.push(`${count} ${count === 1 ? one : many}`);
  // Las importadas del propio PDF ya están en el original, y una nota vacía no se escribe.
  const marks = getJSON(key(id, "annotations"), []).filter((mark) => !String(mark.sourceId || "").startsWith("pdf:") && (mark.type !== "sticky" || String(mark.note || "").trim()));
  const notes = marks.filter((mark) => String(mark.note || "").trim()).length;
  plural(marks.length - notes, "marca", "marcas");
  plural(notes, "nota", "notas");
  if ((kv.getItem(key(id, "doc-note")) || "").trim()) parts.push("la nota del documento");
  const drawn = currentBook?.id === id ? board.data : getJSON(key(id, "board"), null);
  if (drawn?.strokes?.length || drawn?.items?.length) parts.push("la pizarra");
  if (["form-values", "xfa-values"].some((name) => Object.keys(getJSON(key(id, name), null) || {}).length)) parts.push("los datos del formulario");
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} y ${parts.at(-1)}` : parts[0] || "";
}
function shareLabel() {
  return pdfDoc ? "Compartir PDF" : "Compartir documento";
}
function shareToast(result) {
  if (result === "downloaded") toast("Este navegador no puede compartir este archivo: se ha descargado", 4000);
}
// Comparte el documento abierto o uno de la biblioteca. Si tiene cosas tuyas
// encima se pregunta antes: así no se envían notas personales sin querer.
async function shareDocument(id = currentBook?.id) {
  if (!id) return toast("Abre un documento primero");
  const isCurrent = currentBook?.id === id;
  if (isCurrent) {
    flushNotebook();
    saveXfaValues();
    if ((codeWorkspace.active && codeWorkspace.editor?.isDirty()) || htmlDraftDirty()) {
      const choice = await chooseOption({ title: "Hay cambios sin guardar", options: [
        { id: "save", label: "Guardar y compartir", hint: "Se envía con los últimos cambios.", primary: true },
        { id: "saved", label: "Compartir sin los cambios", hint: "Se envía la última versión guardada." },
      ] });
      if (!choice || (choice === "save" && !(await saveEditableDocument()))) return;
    }
  }
  try {
    const record = isCurrent ? currentBook : await dbGet(id);
    if (!record) return toast("Documento no encontrado");
    if (!isTextBook(record)) {
      const added = addedToPdf(id);
      const together = Boolean(kv.getItem(roomKey(id))) || (await roomsAvailable());
      const choice = await chooseOption({ title: "Compartir PDF", text: bookDisplayTitle(record), options: [
        ...(added ? [{ id: "annotated", label: "Enviar con lo que has añadido", hint: `Incluye ${added}.${isCurrent ? "" : " Se abrirá para prepararlo."}`, primary: true }] : []),
        { id: "original", label: added ? "Enviar el PDF original" : "Enviar una copia", hint: added ? "Tal como lo añadiste, sin nada tuyo." : "Por WhatsApp, correo, AirDrop…", primary: !added },
        ...(together ? [{ id: "room", label: "Leer juntos", hint: kv.getItem(roomKey(id)) ? "Ver quién está e invitar a más gente." : "Varias personas en el mismo PDF, con las marcas de todos al momento." }] : []),
      ] });
      if (!choice) return;
      if (choice !== "original") {
        if (!isCurrent) {
          closeLibrary();
          await openStored(id);
          if (currentBook?.id !== id || !pdfDoc) return;
        }
        return choice === "room" ? openRoomPanel() : await shareAnnotatedPdf();
      }
    }
    const blob = record.blob || (record.handle ? await linkedFile(record, { interactive: true }) : (await dbGet(id))?.blob);
    if (!blob) return toast("No se encontró el archivo de este documento");
    shareToast(await shareFile(record.name, blob));
  } catch (error) {
    console.error("No se pudo compartir", error);
    toast(error instanceof LinkedAccessError ? error.message : "No se pudo compartir el documento", 4000);
  }
}
async function shareAnnotatedPdf() {
  const book = currentBook;
  const base = book.name.replace(/\.pdf$/i, "");
  showLoader(true, "Preparando el PDF…", "Con lo que has añadido");
  try {
    const xfa = isXfaDocument();
    const bytes = xfa ? await buildFlatXfaPdf() : (await buildAnnotatedPdf()).bytes;
    showLoader(false);
    shareToast(await shareFile(`${base}-${xfa ? "para-enviar" : isFormDocument() ? "rellenado" : "anotado"}.pdf`, new Blob([bytes], { type: "application/pdf" })));
  } catch (error) {
    if (error?.code !== "encrypted") throw error;
    toast("Este PDF está protegido: solo se puede compartir el original", 6000, { label: "Compartir original", run: async () => {
      const blob = await recordBlob(book);
      if (blob) shareToast(await shareFile(book.name, blob));
    } });
  } finally {
    showLoader(false);
  }
}
async function buildAnnotatedPdf({ includeBoard = true } = {}) {
  const lib = await loadPdfLib();
  const { PDFDocument, PDFName, PDFArray } = lib;
  const record = currentBook.blob ? currentBook : await dbGet(currentBook.id);
  // Formulario rellenable: se parte del PDF con los datos escritos dentro.
  let source = null;
  if (isFormDocument()) {
    saveXfaValues();
    try {
      source = await pdfDoc.saveDocument();
    } catch (error) {
      console.warn("No se pudieron guardar los campos del formulario", error);
    }
  }
  source ||= new Uint8Array(await record.blob.arrayBuffer());
  const doc = await PDFDocument.load(source, { ignoreEncryption: true, updateMetadata: false });
  if (doc.isEncrypted) throw Object.assign(new Error("El PDF está cifrado"), { code: "encrypted" });
  const context = doc.context;
  const pages = doc.getPages();
  const date = pdfDateString();
  const add = (page, dict) => {
    const ref = context.register(context.obj(dict));
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (annots instanceof PDFArray) annots.push(ref);
    else page.node.set(PDFName.of("Annots"), context.obj([ref]));
  };
  // Las que se importaron del propio PDF ya están en el archivo original.
  const marks = annotations().filter((mark) => !String(mark.sourceId || "").startsWith("pdf:"));
  const pageNotes = pageNotesStore();
  const docNote = documentNote().trim();
  const pageNumbers = new Set([...marks.map((mark) => mark.page), ...Object.keys(pageNotes).map(Number), ...(docNote ? [1] : [])]);
  let count = 0;
  for (const pageNumber of [...pageNumbers].sort((a, b) => a - b)) {
    const page = pages[pageNumber - 1];
    if (!page) continue;
    const viewport = (await getCachedPage(pageNumber)).getViewport({ scale: 1, rotation });
    const toPdf = (x, y) => viewport.convertToPdfPoint(x * viewport.width, y * viewport.height);
    let margin = 0;
    const marginPoint = () => toPdf(0.015, 0.02 + 0.035 * margin++);
    for (const mark of marks.filter((item) => item.page === pageNumber)) {
      let dict = null;
      if (mark.type === "text" || mark.type === "signature") {
        if (await drawObjectOnPage(lib, doc, page, mark, toPdf, viewport.width, viewport.height)) count++;
        continue;
      }
      if (mark.type === "sticky") {
        const text = String(mark.note || "").trim();
        if (text) dict = pdfTextNote(lib, isPinned(mark) ? toPdf(mark.x, mark.y) : marginPoint(), text, mark.color || "yellow", mark.id, date, mark.author);
      } else dict = pdfAnnotationFor(lib, context, mark, toPdf, { date });
      if (dict) {
        add(page, dict);
        count++;
      }
    }
    const pageText = String(pageNotes[pageNumber]?.text || "").trim();
    if (pageText) {
      add(page, pdfTextNote(lib, marginPoint(), pageText, "yellow", `page-${pageNumber}`, date));
      count++;
    }
    if (pageNumber === 1 && docNote) {
      add(page, pdfTextNote(lib, toPdf(0.94, 0.02), `Nota del documento\n\n${docNote}`, "blue", "document", date));
      count++;
    }
  }
  let boardPages = 0;
  if (includeBoard && boardHasContent()) {
    const width = 1240,
      sliceHeight = Math.round(width * Math.SQRT2);
    const canvas = await renderBoardCanvas(width, sliceHeight);
    for (let top = 0; top < canvas.height - 4; top += sliceHeight) {
      const slice = document.createElement("canvas");
      slice.width = width;
      slice.height = sliceHeight;
      const ctx = slice.getContext("2d");
      ctx.fillStyle = BOARD_BACKGROUNDS[board.data.bg];
      ctx.fillRect(0, 0, width, sliceHeight);
      ctx.drawImage(canvas, 0, -top);
      const image = await doc.embedJpg(await (await fetch(slice.toDataURL("image/jpeg", 0.88))).arrayBuffer());
      const page = doc.addPage([595.28, 841.89]);
      page.drawImage(image, { x: 0, y: 0, width: 595.28, height: 841.89 });
      boardPages++;
    }
  }
  return { bytes: await doc.save({ useObjectStreams: false }), count, boardPages };
}
async function exportAnnotatedPdf() {
  if (!pdfDoc || !currentBook || currentBook.kind === "markdown") return toast("Abre un PDF primero");
  // Un formulario XFA se guarda con sus datos (las anotaciones encima no se
  // verían: los visores dibujan el formulario, no las páginas).
  if (await exportXfaForm()) return;
  showLoader(true, isFormDocument() ? "Guardando el formulario…" : "Preparando el PDF anotado…", isFormDocument() ? "Con los datos escritos dentro del PDF" : "Escribiendo las anotaciones en el documento");
  try {
    const { bytes, count, boardPages } = await buildAnnotatedPdf();
    const isForm = isFormDocument();
    if (!count && !boardPages && !isForm) return toast("Este documento no tiene anotaciones que guardar");
    const name = `${currentBook.name.replace(/\.pdf$/i, "")}-${isForm ? "rellenado" : "anotado"}.pdf`;
    const file = new File([bytes], name, { type: "application/pdf" });
    const marks = `${count} ${count === 1 ? "anotación" : "anotaciones"}${boardPages ? ` y ${boardPages} página${boardPages === 1 ? "" : "s"} de pizarra` : ""}`;
    const summary = isForm ? `los datos del formulario${count || boardPages ? ` y ${marks}` : ""}` : marks;
    // En el móvil se ofrece compartir (GoodNotes, Files, Drive…); si no, se descarga.
    if (document.body.classList.contains("is-mobile")) {
      const result = await shareFile(name, file);
      if (result === "cancelled") return;
      if (result === "shared") return toast(`PDF anotado listo: ${summary}`);
    } else downloadBlob(name, file);
    toast(`PDF anotado descargado: ${summary}`);
  } catch (error) {
    console.error("No se pudo crear el PDF anotado", error);
    toast(error?.code === "encrypted" ? "Este PDF está protegido y no se puede modificar" : `No se pudo crear el PDF anotado: ${error.message || error}`);
  } finally {
    showLoader(false);
  }
}
function exportMarkdown() {
  if (!currentBook) return toast("Abre un PDF primero");
  const lines = [
    `# Anotaciones · ${currentBook.name}`,
    "",
    `Exportado: ${new Date().toLocaleString()}`,
    "",
  ];
  const docText = documentNote().trim();
  if (docText) lines.push("## Nota del documento", "", docText, "");
  const pageNotes = pageNotesStore();
  const marks = annotations();
  const pages = [...new Set([...Object.keys(pageNotes).map(Number), ...marks.map((mark) => mark.page)])].sort((a, b) => a - b);
  for (const page of pages) {
    lines.push(`## Página ${page}`, "");
    if (pageNotes[page]?.text) lines.push("### Apuntes", "", pageNotes[page].text.trim(), "");
    for (const mark of marks.filter((item) => item.page === page).sort((a, b) => a.createdAt - b.createdAt)) {
      lines.push(`### ${mark.type === "sticky" ? (isPinned(mark) ? "Nota en la página" : "Apunte") : annotationLabel(mark.type)}`);
      if (mark.type !== "sticky") lines.push(mark.text ? `> ${mark.text}` : "> Fragmento sin texto disponible");
      if (mark.note) lines.push("", mark.note);
      if (mark.ink?.strokes?.length) lines.push("", "_(incluye escritura a mano)_");
      lines.push("");
    }
  }
  downloadText(
    `${currentBook.name.replace(/\.pdf$/i, "")}-anotaciones.md`,
    lines.join("\n"),
    "text/markdown",
  );
  toast("Markdown exportado");
}

const SUPPORTED_ANNOTATION_TYPES = new Set(["highlight", "underline", "wavy", "strike", "note", "sticky", "pen", "box", "arrow"]);
const ANNOTATION_COLORS = ["yellow", "green", "blue", "pink", "orange", "purple", "red", "black", "navy"];
function clampUnit(value) {
  return Math.max(0, Math.min(1, Number(value)));
}
function normalizeAnnotationRect(rect) {
  if (!rect || ![rect.x, rect.y, rect.w, rect.h].every(Number.isFinite)) return null;
  const x = clampUnit(rect.x), y = clampUnit(rect.y);
  const w = Math.max(0, Math.min(1 - x, Number(rect.w)));
  const h = Math.max(0, Math.min(1 - y, Number(rect.h)));
  return w > 0.0005 && h > 0.0005 ? { x, y, w, h } : null;
}
function normalizeAnnotationPoint(point) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  return { x: clampUnit(point.x), y: clampUnit(point.y) };
}
// Valida trazos de escritura a mano importados (colores y puntos acotados).
function sanitizeInk(ink) {
  const strokes = Array.isArray(ink?.strokes) ? ink.strokes : [];
  return {
    h: Math.max(0.2, Math.min(6, Number(ink?.h) || NOTE_INK_DEFAULT_RATIO)),
    strokes: strokes.slice(0, 2000).map((stroke) => ({
      t: stroke?.t === "highlight" ? "highlight" : "pen",
      c: /^#[0-9a-f]{6}$/i.test(stroke?.c) ? stroke.c : NOTE_INK_COLORS.black,
      w: Math.max(0.5, Math.min(40, Number(stroke?.w) || 2.6)),
      p: (Array.isArray(stroke?.p) ? stroke.p : []).slice(0, 5000).map((point) => [Number(point?.[0]) || 0, Number(point?.[1]) || 0, Math.max(0, Math.min(1, Number(point?.[2]) || 0))]),
    })).filter((stroke) => stroke.p.length),
  };
}
function normalizeImportedAnnotation(mark) {
  if (!mark || !SUPPORTED_ANNOTATION_TYPES.has(mark.type)) return null;
  const page = Math.trunc(Number(mark.page));
  if (!pdfDoc || page < 1 || page > pdfDoc.numPages) return null;
  if (mark.type === "sticky") {
    const pinned = mark.x !== null && mark.x !== undefined && mark.y !== null && mark.y !== undefined;
    const x = Number(mark.x),
      y = Number(mark.y);
    if (pinned && !(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
    const ink = sanitizeInk(mark.ink);
    return {
      id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`,
      page,
      type: "sticky",
      color: ANNOTATION_COLORS.includes(mark.color) ? mark.color : "yellow",
      x: pinned ? x : null,
      y: pinned ? y : null,
      note: String(mark.note || "").slice(0, 20000),
      ...(ink.strokes.length ? { ink } : {}),
      text: "",
      rects: [],
      createdAt: Number(mark.createdAt) || Date.now(),
    };
  }
  const rects = Array.isArray(mark.rects) ? mark.rects.map(normalizeAnnotationRect).filter(Boolean) : [];
  const points = Array.isArray(mark.points) ? mark.points.map(normalizeAnnotationPoint).filter(Boolean) : [];
  if (!rects.length && points.length < 2) return null;
  return {
    id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`,
    page,
    type: mark.type,
    color: ANNOTATION_COLORS.includes(mark.color) ? mark.color : "yellow",
    opacity: Math.max(.1, Math.min(1, Number(mark.opacity) || .48)),
    width: Math.max(1, Math.min(12, Number(mark.width) || 2)),
    text: String(mark.text || "").slice(0, 1000),
    note: String(mark.note || "").slice(0, 2000),
    rects,
    ...(points.length >= 2 ? { points } : {}),
    sourceId: mark.sourceId ? String(mark.sourceId) : undefined,
    createdAt: Number(mark.createdAt) || Date.now(),
  };
}
// Fusiona las notas del cuaderno de una copia de seguridad sin pisar las
// existentes: si una página ya tiene texto, el importado se añade debajo.
function importNotebookBackup(data) {
  let count = 0;
  if (data?.pageNotes && typeof data.pageNotes === "object") {
    const store = pageNotesStore();
    for (const [pageKey, entry] of Object.entries(data.pageNotes)) {
      const page = Math.trunc(Number(pageKey));
      const text = String(entry?.text ?? entry ?? "").trim();
      if (!text || !pdfDoc || page < 1 || page > pdfDoc.numPages) continue;
      const existing = store[page]?.text?.trim();
      if (existing === text) continue;
      store[page] = { text: existing ? `${existing}\n\n${text}` : text, updatedAt: Date.now() };
      count++;
    }
    setJSON(key(currentBook.id, "page-notes"), store);
  }
  const docText = String(data?.documentNote || "").trim();
  if (docText && docText !== documentNote().trim()) {
    const existing = documentNote().trim();
    writeDocumentNote(existing ? `${existing}\n\n${docText}` : docText);
    count++;
  }
  const docInk = data?.documentNoteInk;
  if (docInk && Array.isArray(docInk.strokes) && docInk.strokes.length) {
    const current = documentNoteInk() || { h: NOTE_INK_DEFAULT_RATIO, strokes: [] };
    setJSON(key(currentBook.id, "doc-note-ink"), { h: Math.max(current.h || 0, Number(docInk.h) || NOTE_INK_DEFAULT_RATIO), strokes: [...current.strokes, ...sanitizeInk(docInk).strokes] });
    count++;
  }
  migrateLegacyPageNotes();
  if (count && !$("notebookPanel").hidden) renderNotebook();
  return count;
}
async function importAnnotationBackup(file) {
  if (!currentBook || !pdfDoc) return toast("Abre el PDF de destino primero");
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data?.annotations)) throw new Error("Formato no compatible");
    const imported = data.annotations.map(normalizeImportedAnnotation).filter(Boolean);
    const notesImported = importNotebookBackup(data);
    if (!imported.length && !notesImported) throw new Error("No contiene anotaciones compatibles");
    if (imported.length) commitAnnotations([...annotations(), ...imported]);
    renderAnnotations();
    renderAnnotationList();
    toast(`${imported.length} anotación${imported.length === 1 ? " importada" : "es importadas"}${notesImported ? ` · ${notesImported} nota${notesImported === 1 ? "" : "s"} del cuaderno` : ""}`);
  } catch (error) {
    console.error("No se pudieron importar las anotaciones", error);
    toast("El archivo de anotaciones no es válido");
  }
}
function nearestAnnotationColor(rgb) {
  const palette = {
    yellow: [255, 193, 7], green: [46, 160, 88], blue: [47, 112, 224], pink: [229, 72, 134],
    orange: [239, 123, 38], purple: [137, 74, 204], red: [218, 64, 64],
  };
  const values = Array.from(rgb || []);
  if (values.length < 3) return "yellow";
  const normalized = values.slice(0, 3).map((value) => value <= 1 ? value * 255 : value);
  return Object.entries(palette).sort(([, a], [, b]) =>
    a.reduce((sum, value, index) => sum + (value - normalized[index]) ** 2, 0) -
    b.reduce((sum, value, index) => sum + (value - normalized[index]) ** 2, 0),
  )[0][0];
}
function pdfRectToNormalized(rect, viewport) {
  if (!Array.isArray(rect) && !(rect instanceof Float32Array)) return null;
  const converted = viewport.convertToViewportRectangle(Array.from(rect));
  const left = Math.min(converted[0], converted[2]), top = Math.min(converted[1], converted[3]);
  return normalizeAnnotationRect({
    x: left / viewport.width,
    y: top / viewport.height,
    w: Math.abs(converted[2] - converted[0]) / viewport.width,
    h: Math.abs(converted[3] - converted[1]) / viewport.height,
  });
}
function pdfQuadRects(quadPoints, viewport) {
  const raw = Array.from(quadPoints || []);
  if (!raw.length) return [];
  const coordinates = typeof raw[0] === "object"
    ? raw.flatMap((point) => [point.x, point.y])
    : raw;
  const rects = [];
  for (let index = 0; index + 7 < coordinates.length; index += 8) {
    const points = [];
    for (let offset = 0; offset < 8; offset += 2)
      points.push(viewport.convertToViewportPoint(coordinates[index + offset], coordinates[index + offset + 1]));
    const xs = points.map((point) => point[0]), ys = points.map((point) => point[1]);
    const rect = normalizeAnnotationRect({
      x: Math.min(...xs) / viewport.width,
      y: Math.min(...ys) / viewport.height,
      w: (Math.max(...xs) - Math.min(...xs)) / viewport.width,
      h: (Math.max(...ys) - Math.min(...ys)) / viewport.height,
    });
    if (rect) rects.push(rect);
  }
  return rects;
}
async function importEmbeddedPdfAnnotations() {
  if (!pdfDoc || !currentBook || currentBook.kind === "markdown") return toast("Abre un PDF primero");
  const existingSources = new Set(annotations().map((mark) => mark.sourceId).filter(Boolean));
  const imported = [];
  showLoader(true, "Importando anotaciones…", "Analizando el documento");
  try {
    for (let pageNumber = 1; pageNumber <= pdfDoc.numPages; pageNumber++) {
      $("loaderText").textContent = `Página ${pageNumber} de ${pdfDoc.numPages}`;
      const page = await getCachedPage(pageNumber);
      const viewport = page.getViewport({ scale: 1, rotation });
      const embedded = await page.getAnnotations({ intent: "display" });
      embedded.forEach((annotation, annotationIndex) => {
        const type = ({ Highlight: "highlight", Underline: "underline", Squiggly: "wavy", StrikeOut: "strike", Text: "note", Ink: "pen" })[annotation.subtype];
        if (!type) return;
        const baseSource = `pdf:${pageNumber}:${annotation.id || annotationIndex}`;
        const color = nearestAnnotationColor(annotation.color);
        const note = annotation.contentsObj?.str || annotation.contents || "";
        if (type === "pen" && Array.isArray(annotation.inkLists)) {
          annotation.inkLists.forEach((stroke, strokeIndex) => {
            const sourceId = `${baseSource}:${strokeIndex}`;
            if (existingSources.has(sourceId)) return;
            const rawStroke = Array.from(stroke || []);
            const sourcePoints = typeof rawStroke[0] === "number"
              ? Array.from({ length: Math.floor(rawStroke.length / 2) }, (_, index) => [rawStroke[index * 2], rawStroke[index * 2 + 1]])
              : rawStroke;
            const points = sourcePoints.map((point) => {
              const x = Array.isArray(point) ? point[0] : point?.x;
              const y = Array.isArray(point) ? point[1] : point?.y;
              if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
              const converted = viewport.convertToViewportPoint(x, y);
              return normalizeAnnotationPoint({ x: converted[0] / viewport.width, y: converted[1] / viewport.height });
            }).filter(Boolean);
            if (points.length < 2) return;
            imported.push({ id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`, page: pageNumber, type, color, opacity: annotation.opacity || .82, width: annotation.borderStyle?.width || 2, text: "", note: String(note).slice(0, 2000), rects: [], points, sourceId, createdAt: Date.now() });
            existingSources.add(sourceId);
          });
          return;
        }
        const sourceId = baseSource;
        if (existingSources.has(sourceId)) return;
        const rects = pdfQuadRects(annotation.quadPoints, viewport);
        const fallbackRect = pdfRectToNormalized(annotation.rect, viewport);
        if (!rects.length && fallbackRect) rects.push(fallbackRect);
        if (!rects.length) return;
        imported.push({ id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`, page: pageNumber, type, color, opacity: annotation.opacity || .48, width: annotation.borderStyle?.width || 2, text: "", note: String(note).slice(0, 2000), rects, sourceId, createdAt: Date.now() });
        existingSources.add(sourceId);
      });
      if (pageNumber % 12 === 0) await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    if (!imported.length) return toast("No se encontraron anotaciones nuevas en el PDF");
    commitAnnotations([...annotations(), ...imported]);
    renderAnnotations();
    renderAnnotationList();
    toast(`${imported.length} anotación${imported.length === 1 ? " importada" : "es importadas"} desde el PDF`);
  } catch (error) {
    console.error("No se pudieron importar las anotaciones del PDF", error);
    toast("No se pudieron importar las anotaciones del PDF");
  } finally {
    showLoader(false);
  }
}

function annotations() {
  return currentBook ? getJSON(key(currentBook.id, "annotations"), []) : [];
}
function setAnnotations(items) {
  if (!currentBook) return;
  setJSON(key(currentBook.id, "annotations"), roomSignMarks(items));
  if (room?.bookId === currentBook.id) room.connection.changed();
}
function resetAnnotationHistory() {
  annotationUndo = [];
  annotationRedo = [];
  annotationSelectMode = false;
  selectedAnnotationId = null;
  document.body.classList.remove("annotation-select-mode");
  $("annotationEditor").hidden = true;
  $("inkStrip")?.querySelector("[data-strip-select]")?.classList.remove("active");
}
function commitAnnotations(items, record = true) {
  if (!currentBook) return;
  if (record) {
    annotationUndo.push(structuredClone(annotations()));
    if (annotationUndo.length > 50) annotationUndo.shift();
    annotationRedo = [];
  }
  setAnnotations(items);
}
const ANNOTATION_RGB = {
  yellow: [255, 193, 7],
  green: [46, 160, 88],
  pink: [229, 72, 134],
  blue: [47, 112, 224],
  orange: [239, 123, 38],
  purple: [137, 74, 204],
  red: [218, 64, 64],
  // Para texto y firmas: tinta negra o azul oscura.
  black: [28, 28, 30],
  navy: [24, 44, 120],
};
function annotationStyle(color, opacity) {
  const rgb = (ANNOTATION_RGB[color] || ANNOTATION_RGB.yellow).join(",");
  const alpha = Number.isFinite(opacity) ? opacity : 0.48;
  return `rgba(${rgb},${alpha})`;
}
function annotationLabel(type) {
  if (type === "sticky") return "Nota adhesiva";
  if (type === "text") return "Texto";
  if (type === "signature") return "Firma";
  return type === "note"
    ? "Resaltado"
    : type === "pen"
      ? "Trazo libre"
      : type === "box"
        ? "Recuadro"
        : type === "arrow"
          ? "Flecha"
    : type === "underline"
      ? "Subrayado"
      : type === "wavy"
        ? "Subrayado ondulado"
        : type === "strike"
          ? "Tachado"
          : "Resaltado";
}
function closeAnnotationEditor() {
  const hadSelection = Boolean(selectedAnnotationId);
  selectedAnnotationId = null;
  $("annotationEditor").hidden = true;
  if (hadSelection) {
    renderAnnotations();
    renderAnnotationList();
  }
}
function setAnnotationSelectMode(force) {
  const next = typeof force === "boolean" ? force : !annotationSelectMode;
  if (next && markerMode) toggleMarkerMode();
  if (next && eraserMode) toggleEraserMode(false);
  annotationSelectMode = next;
  document.body.classList.toggle("annotation-select-mode", annotationSelectMode);
  $("inkStrip")?.querySelector("[data-strip-select]")?.classList.toggle("active", annotationSelectMode);
  if (!annotationSelectMode) closeAnnotationEditor();
  toast(annotationSelectMode ? "Selecciona una anotación para editarla" : "Edición de anotaciones desactivada");
}
function updateAnnotation(id, patch, record = true) {
  const items = annotations();
  const index = items.findIndex((mark) => mark.id === id);
  if (index < 0) return false;
  const changed = Object.entries(patch).some(([property, value]) =>
    JSON.stringify(items[index][property] ?? null) !== JSON.stringify(value ?? null),
  );
  if (!changed) return false;
  items[index] = { ...items[index], ...patch, updatedAt: Date.now() };
  commitAnnotations(items, record);
  renderAnnotations();
  renderAnnotationList();
  return true;
}
function deleteAnnotation(id) {
  const mark = annotations().find((item) => item.id === id);
  if (!mark) return;
  commitAnnotations(annotations().filter((item) => item.id !== id));
  closeAnnotationEditor();
  const bookId = currentBook.id;
  toast("Anotación eliminada", 0, { label: "Deshacer", run: () => {
    if (currentBook?.id !== bookId || annotations().some((item) => item.id === id)) return;
    commitAnnotations([...annotations(), mark]);
    renderAnnotations();
    renderAnnotationList();
  } });
}
const COLOR_NAMES = { yellow: "Amarillo", green: "Verde", blue: "Azul", pink: "Rosa", orange: "Naranja", purple: "Morado", red: "Rojo", black: "Negro", navy: "Azul tinta" };
// Rectángulo en pantalla de una anotación (para colocar su editor al lado).
function annotationScreenRect(id) {
  const nodes = [...document.querySelectorAll(`.annotation-layer [data-annotation-id="${CSS.escape(id)}"]`)];
  if (!nodes.length) return null;
  const boxes = nodes.map((node) => node.getBoundingClientRect()).filter((box) => box.width || box.height);
  if (!boxes.length) return null;
  const left = Math.min(...boxes.map((box) => box.left)), top = Math.min(...boxes.map((box) => box.top));
  const right = Math.max(...boxes.map((box) => box.right)), bottom = Math.max(...boxes.map((box) => box.bottom));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}
function openAnnotationEditor(id, anchorRect = null, { focusNote = false } = {}) {
  const mark = annotations().find((item) => item.id === id);
  if (!mark) return;
  selectedAnnotationId = id;
  renderAnnotations();
  renderAnnotationList();
  const anchor = anchorRect || annotationScreenRect(id) || quickAnnotateAnchor;
  const editor = $("annotationEditor");
  const textTypes = [["highlight", "highlighter", "Resaltar"], ["underline", "underline", "Subrayar"], ["wavy", "wavy", "Ondulado"], ["strike", "strike", "Tachar"]];
  const isText = textTypes.some(([type]) => type === mark.type) || mark.type === "note";
  const currentType = mark.type === "note" ? "highlight" : mark.type;
  const isObject = mark.type === "text" || mark.type === "signature";
  const showWidth = !["highlight", "note", "text", "signature"].includes(mark.type);
  const pageHeight = Number(mark.pageHeight) || 792;
  const objectFields = mark.type === "text"
    ? `<textarea class="field ae-text" data-editor-text placeholder="Escribe aquí…" aria-label="Texto">${escapeHtml(mark.text || "")}</textarea><div class="ae-row"><button type="button" class="btn" data-editor-today>${iconSvg("calendar")}<span>Fecha de hoy</span></button></div><label class="ae-range">Tamaño <output data-size-output>${Math.round((mark.size || 0.016) * pageHeight)} pt</output><input type="range" min="6" max="48" step="1" value="${Math.round((mark.size || 0.016) * pageHeight)}" data-editor-size></label>`
    : mark.type === "signature"
      ? `<label class="ae-range">Tamaño <output data-size-output>${Math.round((mark.rects?.[0]?.w || 0.3) * 100)}%</output><input type="range" min="8" max="80" step="1" value="${Math.round((mark.rects?.[0]?.w || 0.3) * 100)}" data-editor-sigsize></label><div class="ae-row"><button type="button" class="btn" data-editor-resign>${iconSvg("signature")}<span>Cambiar firma</span></button></div>`
      : "";
  editor.innerHTML = `<header><div><small>Página ${mark.page}</small><strong>${annotationLabel(mark.type)}</strong></div><button class="btn icon" data-editor-close aria-label="Cerrar">${iconSvg("close")}</button></header>${isText ? `<div class="ae-types" role="radiogroup" aria-label="Tipo">${textTypes.map(([type, icon, label]) => `<button type="button" role="radio" data-editor-type="${type}" aria-checked="${type === currentType}" title="${label}">${iconSvg(icon)}<span>${label}</span></button>`).join("")}</div>` : ""}${objectFields}<div class="annotation-editor-colors" role="radiogroup" aria-label="Color">${(isObject ? ["black", "navy", "blue", "red", "green"] : ANNOTATION_COLORS.filter((color) => color !== "black" && color !== "navy")).map((color) => `<button type="button" role="radio" data-editor-color="${color}" aria-checked="${color === (mark.color || "yellow")}" class="${color === (mark.color || "yellow") ? "active" : ""}" style="--swatch:${annotationStyle(color, 0.9)}" aria-label="${COLOR_NAMES[color]}" title="${COLOR_NAMES[color]}"></button>`).join("")}</div>${isObject ? "" : `<label class="ae-range">Opacidad <output data-opacity-output>${Math.round((mark.opacity ?? 0.48) * 100)}%</output><input type="range" min="10" max="100" value="${Math.round((mark.opacity ?? 0.48) * 100)}" data-editor-opacity></label>`}${showWidth ? `<label class="ae-range">Grosor <output data-width-output>${mark.width || 2}px</output><input type="range" min="1" max="12" value="${mark.width || 2}" data-editor-width></label>` : ""}${isObject ? "" : `<textarea class="field" data-editor-note placeholder="Comentario…" aria-label="Comentario">${escapeHtml(mark.note || "")}</textarea>`}<footer>${mark.text ? `<button class="btn" data-editor-copy>${iconSvg("copy")}<span>Copiar</span></button>` : ""}<button class="btn" data-editor-duplicate>${iconSvg("plus")}<span>Duplicar</span></button><button class="btn danger" data-editor-delete>${iconSvg("trash")}<span>Eliminar</span></button></footer>`;
  editor.hidden = false;
  // Junto a la anotación: debajo si cabe, si no encima; centrado sobre ella.
  const width = editor.offsetWidth || 300,
    height = editor.offsetHeight || 260;
  let left = anchor ? anchor.left + anchor.width / 2 - width / 2 : window.innerWidth - width - 18;
  let top = anchor ? anchor.bottom + 10 : 84;
  if (anchor && top + height > window.innerHeight - 10) top = anchor.top - height - 10;
  editor.style.left = `${Math.max(10, Math.min(left, window.innerWidth - width - 10))}px`;
  editor.style.top = `${Math.max(60, Math.min(top, window.innerHeight - height - 10))}px`;
  editor.querySelector("[data-editor-close]").onclick = closeAnnotationEditor;
  editor.querySelector("[data-editor-delete]").onclick = () => {
    deleteAnnotation(id);
    closeAnnotationEditor();
  };
  editor.querySelector("[data-editor-copy]")?.addEventListener("click", () => {
    navigator.clipboard?.writeText(mark.text).then(() => toast("Texto copiado"), () => toast("No se pudo copiar"));
  });
  editor.querySelector("[data-editor-duplicate]").onclick = () => {
    const items = annotations();
    const copy = structuredClone(items.find((item) => item.id === id));
    if (!copy) return;
    copy.id = crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`;
    copy.createdAt = Date.now();
    delete copy.author;
    delete copy.sourceId;
    items.push(copy);
    commitAnnotations(items);
    renderAnnotations();
    renderAnnotationList();
    toast("Anotación duplicada");
  };
  editor.querySelectorAll("[data-editor-type]").forEach((button) => (button.onclick = () => {
    if (updateAnnotation(id, { type: button.dataset.editorType })) openAnnotationEditor(id, anchorRect);
  }));
  editor.querySelectorAll("[data-editor-color]").forEach((button) => (button.onclick = () => {
    updateAnnotation(id, { color: button.dataset.editorColor });
    openAnnotationEditor(id, anchorRect);
  }));
  const opacity = editor.querySelector("[data-editor-opacity]");
  if (opacity) {
    opacity.oninput = () => {
      editor.querySelector("[data-opacity-output]").textContent = `${opacity.value}%`;
    };
    opacity.onchange = () => updateAnnotation(id, { opacity: Number(opacity.value) / 100 });
  }
  bindObjectEditor(editor, id, { focusText: focusNote });
  const widthInput = editor.querySelector("[data-editor-width]");
  if (widthInput) {
    widthInput.oninput = () => (editor.querySelector("[data-width-output]").textContent = `${widthInput.value}px`);
    widthInput.onchange = () => updateAnnotation(id, { width: Number(widthInput.value) });
  }
  const note = editor.querySelector("[data-editor-note]");
  if (!note) return;
  // El comentario se guarda mientras se escribe (y al salir del campo).
  let noteTimer = 0;
  const saveComment = () => {
    clearTimeout(noteTimer);
    const value = note.value.trim().slice(0, 2000);
    if ((annotations().find((item) => item.id === id)?.note || "") !== value) updateAnnotation(id, { note: value }, false);
  };
  note.oninput = () => {
    clearTimeout(noteTimer);
    noteTimer = setTimeout(saveComment, 500);
  };
  note.onchange = saveComment;
  note.onblur = saveComment;
  if (focusNote) requestAnimationFrame(() => note.focus());
}
// ---- Texto y firma sobre la página ----
// Objetos que se colocan con un toque, se mueven arrastrándolos y se
// redimensionan con el tirador de la esquina. Se incrustan en el PDF al
// exportar (también en el «PDF para enviar» de los formularios XFA).
function todayText() {
  return new Date().toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric" });
}
function bindObjectEditor(editor, id, { focusText = false } = {}) {
  const text = editor.querySelector("[data-editor-text]");
  if (text) {
    let timer = 0;
    const save = () => {
      clearTimeout(timer);
      const value = text.value.slice(0, 2000);
      if ((annotations().find((item) => item.id === id)?.text || "") !== value) updateAnnotation(id, { text: value }, false);
    };
    text.oninput = () => {
      // Se ve al momento en la página; se guarda poco después.
      const node = document.querySelector(`.annotation-object[data-annotation-id="${CSS.escape(id)}"]`);
      if (node) {
        node.firstChild?.nodeType === 3 ? (node.firstChild.nodeValue = text.value) : node.prepend(document.createTextNode(text.value));
        node.classList.toggle("is-empty", !text.value);
      }
      clearTimeout(timer);
      timer = setTimeout(save, 400);
    };
    text.onblur = save;
    if (focusText) requestAnimationFrame(() => text.focus());
  }
  editor.querySelector("[data-editor-today]")?.addEventListener("click", () => {
    const value = text.value ? `${text.value}${/\s$/.test(text.value) ? "" : " "}${todayText()}` : todayText();
    text.value = value;
    text.dispatchEvent(new Event("input"));
    updateAnnotation(id, { text: value }, false);
  });
  const size = editor.querySelector("[data-editor-size]");
  if (size) {
    size.oninput = () => (editor.querySelector("[data-size-output]").textContent = `${size.value} pt`);
    size.onchange = () => {
      const mark = annotations().find((item) => item.id === id);
      updateAnnotation(id, { size: Number(size.value) / (Number(mark?.pageHeight) || 792) });
    };
  }
  const sigSize = editor.querySelector("[data-editor-sigsize]");
  if (sigSize) {
    sigSize.oninput = () => (editor.querySelector("[data-size-output]").textContent = `${sigSize.value}%`);
    sigSize.onchange = () => {
      const mark = annotations().find((item) => item.id === id);
      const rect = mark?.rects?.[0];
      if (!rect) return;
      const w = Number(sigSize.value) / 100;
      updateAnnotation(id, { rects: [{ ...rect, w, h: (rect.h * w) / rect.w }] });
    };
  }
  editor.querySelector("[data-editor-resign]")?.addEventListener("click", async () => {
    const signature = await openSignaturePad();
    if (!signature) return;
    const mark = annotations().find((item) => item.id === id);
    const rect = mark?.rects?.[0];
    if (!rect) return;
    const host = document.querySelector(`.annotation-object[data-annotation-id="${CSS.escape(id)}"]`)?.closest(".canvas-wrap, .cont-page, #facingWrap");
    const box = host?.getBoundingClientRect();
    const h = box ? (rect.w * box.width) / box.height / signature.aspect : rect.h;
    updateAnnotation(id, { strokes: signature.strokes, rects: [{ ...rect, h }] });
    openAnnotationEditor(id);
  });
}
// Firma guardada (solo en este dispositivo): trazos normalizados a su caja.
function savedSignature() {
  const data = getJSON("paper.signature", null);
  return data?.strokes?.length ? data : null;
}
function openSignaturePad() {
  return new Promise((resolve) => {
    document.getElementById("signaturePad")?.remove();
    const sheet = document.createElement("div");
    sheet.id = "signaturePad";
    sheet.className = "signature-pad";
    sheet.innerHTML = `<div class="sp-card" role="dialog" aria-modal="true" aria-labelledby="signaturePadTitle"><header><strong id="signaturePadTitle">Tu firma</strong><small>Fírmala con el dedo o el Apple Pencil. Se guarda solo en este dispositivo.</small></header><div class="sp-area"><canvas></canvas><span class="sp-line" aria-hidden="true"></span></div><footer><button type="button" class="btn" data-sp-clear>Borrar</button><span></span><button type="button" class="btn" data-sp-cancel>Cancelar</button><button type="button" class="btn primary" data-sp-save disabled>Usar firma</button></footer></div>`;
    document.body.append(sheet);
    const canvas = sheet.querySelector("canvas");
    const area = sheet.querySelector(".sp-area");
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const box = area.getBoundingClientRect();
    canvas.width = Math.round(box.width * dpr);
    canvas.height = Math.round(box.height * dpr);
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = annotationStyle("navy", 1);
    const strokes = [];
    let current = null;
    const point = (event) => {
      const r = canvas.getBoundingClientRect();
      return [event.clientX - r.left, event.clientY - r.top];
    };
    canvas.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      canvas.setPointerCapture(event.pointerId);
      current = [point(event)];
      strokes.push(current);
    });
    canvas.addEventListener("pointermove", (event) => {
      if (!current) return;
      for (const sample of event.getCoalescedEvents?.() || [event]) {
        const next = point(sample);
        const last = current.at(-1);
        ctx.beginPath();
        ctx.moveTo(last[0], last[1]);
        ctx.lineTo(next[0], next[1]);
        ctx.stroke();
        current.push(next);
      }
      sheet.querySelector("[data-sp-save]").disabled = false;
    });
    const end = () => (current = null);
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", end);
    const finish = (result) => {
      sheet.remove();
      resolve(result);
    };
    sheet.querySelector("[data-sp-clear]").onclick = () => {
      strokes.length = 0;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      sheet.querySelector("[data-sp-save]").disabled = true;
    };
    sheet.querySelector("[data-sp-cancel]").onclick = () => finish(null);
    sheet.addEventListener("keydown", (event) => event.key === "Escape" && (event.stopPropagation(), finish(null)));
    sheet.querySelector("[data-sp-save]").onclick = () => {
      const points = strokes.flat();
      if (points.length < 2) return;
      const pad = 4;
      const minX = Math.min(...points.map((p) => p[0])) - pad, maxX = Math.max(...points.map((p) => p[0])) + pad;
      const minY = Math.min(...points.map((p) => p[1])) - pad, maxY = Math.max(...points.map((p) => p[1])) + pad;
      const w = Math.max(1, maxX - minX), h = Math.max(1, maxY - minY);
      const round = (value) => Math.round(value * 10000) / 10000;
      const signature = { strokes: strokes.filter((stroke) => stroke.length > 1).map((stroke) => stroke.map(([x, y]) => [round((x - minX) / w), round((y - minY) / h)])), aspect: w / h };
      setJSON("paper.signature", signature);
      finish(signature);
    };
  });
}
// Coloca un texto o la firma en el punto tocado de una página.
async function placeObjectAt(host, clientX, clientY) {
  const page = surfacePage(host);
  if (!page || !currentBook) return;
  const box = host.getBoundingClientRect();
  const x = (clientX - box.left) / box.width,
    y = (clientY - box.top) / box.height;
  const pageHeight = (await getCachedPage(page)).getViewport({ scale: 1, rotation: 0 }).height;
  const style = inkToolStyles[inkTool] || {};
  let mark;
  if (inkTool === "text") {
    const size = 12 / pageHeight;
    mark = { type: "text", text: "", size, pageHeight, rects: [{ x: Math.min(x, 0.9), y: Math.max(0, y - size * 0.7), w: Math.min(0.45, 0.98 - Math.min(x, 0.9)), h: size * 1.4 }] };
  } else {
    const signature = savedSignature() || (await openSignaturePad());
    if (!signature) return;
    const w = 0.26;
    const h = (w * box.width) / box.height / signature.aspect;
    mark = { type: "signature", strokes: signature.strokes, pageHeight, rects: [{ x: Math.max(0, Math.min(1 - w, x - w / 2)), y: Math.max(0, Math.min(1 - h, y - h / 2)), w, h }] };
  }
  const item = { id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`, page, color: style.color || "black", width: style.width, createdAt: Date.now(), ...mark };
  const items = annotations();
  items.push(item);
  commitAnnotations(items);
  renderAnnotations();
  renderAnnotationList();
  openAnnotationEditor(item.id, null, { focusNote: item.type === "text" });
  toast(item.type === "text" ? "Escribe el texto · arrástralo para moverlo" : "Firma colocada · arrástrala para moverla");
}
{
  // Colocar: un toque en la página con la herramienta Texto o Firma.
  let placing = null;
  $("viewer").addEventListener("pointerdown", (event) => {
    placing = null;
    if (!markerMode || !isPlacingTool() || event.button > 0) return;
    if (event.target.closest(".annotation-object, #annotationEditor, button, input, textarea")) return;
    const host = surfaceHostOf(event.target);
    if (!host) return;
    // Si el editor estaba abierto, este toque solo lo cierra.
    placing = { host, x: event.clientX, y: event.clientY, id: event.pointerId, closing: !$("annotationEditor").hidden };
  });
  $("viewer").addEventListener("pointerup", (event) => {
    const tap = placing;
    placing = null;
    if (!tap || tap.id !== event.pointerId || tap.closing) return;
    if (Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 10) return;
    placeObjectAt(tap.host, event.clientX, event.clientY);
  });
  // Mover y redimensionar un texto o una firma.
  let drag = null;
  document.addEventListener("pointerdown", (event) => {
    const node = event.target.closest?.(".annotation-object");
    if (!node || document.body.classList.contains("ink-drawing-mode") || eraserMode) return;
    const mark = annotations().find((item) => item.id === node.dataset.annotationId);
    const host = node.closest(".canvas-wrap, .cont-page, #facingWrap");
    if (!mark || !host) return;
    event.preventDefault();
    node.setPointerCapture?.(event.pointerId);
    drag = { node, mark, rect: { ...mark.rects[0] }, box: host.getBoundingClientRect(), x: event.clientX, y: event.clientY, id: event.pointerId, resize: Boolean(event.target.closest(".ao-resize")), moved: false };
  });
  document.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = (event.clientX - drag.x) / drag.box.width,
      dy = (event.clientY - drag.y) / drag.box.height;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 4) return;
    drag.moved = true;
    const r = drag.rect;
    if (drag.resize) {
      const w = Math.max(0.04, Math.min(1 - r.x, r.w + dx));
      drag.next = drag.mark.type === "signature" ? { ...r, w, h: (r.h * w) / r.w } : { ...r, w };
      drag.node.style.width = `${w * 100}%`;
      if (drag.mark.type === "signature") drag.node.style.height = `${drag.next.h * 100}%`;
    } else {
      drag.next = { ...r, x: Math.max(0, Math.min(1 - r.w, r.x + dx)), y: Math.max(0, Math.min(1 - r.h, r.y + dy)) };
      drag.node.style.left = `${drag.next.x * 100}%`;
      drag.node.style.top = `${drag.next.y * 100}%`;
    }
  });
  const endDrag = (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const current = drag;
    drag = null;
    if (current.moved && current.next) updateAnnotation(current.mark.id, { rects: [current.next] });
    else if (event.type === "pointerup") openAnnotationEditor(current.mark.id);
  };
  document.addEventListener("pointerup", endDrag);
  document.addEventListener("pointercancel", endDrag);
}
// Anotación de texto (resaltado, subrayado, tachado) bajo un punto de la
// pantalla: un toque sobre ella abre su editor sin elegir antes ninguna
// herramienta. Los trazos y recuadros siguen editándose con «Seleccionar».
function textAnnotationAt(x, y) {
  for (const node of document.querySelectorAll(".annotation-layer .annotation[data-annotation-id]:not(.annotation-vector)")) {
    const box = node.getBoundingClientRect();
    if (x >= box.left - 2 && x <= box.right + 2 && y >= box.top - 3 && y <= box.bottom + 3) return node.dataset.annotationId;
  }
  return "";
}
// ---- Superficies de página ----
// Cada página dibujada —en la vista de una página, en doble página o en el
// scroll continuo— tiene su capa de anotaciones, su capa de resaltado en vivo
// y su capa de dibujo. Crear, pintar y borrar anotaciones trabaja sobre la
// superficie de la página, no solo sobre la vista de una página.
function surfacePage(host) {
  if (!host) return 0;
  if (host.id === "canvasWrap") return currentPage;
  if (host.id === "facingWrap") return currentPage + 1;
  return Number(host.dataset.page) || 0;
}
function surfaceHostOf(node) {
  const element = node?.nodeType === 1 ? node : node?.parentElement;
  return element?.closest?.("#canvasWrap, #facingWrap, .cont-page") || null;
}
// Páginas visibles con su contenedor, en el diseño actual.
function renderedSurfaces() {
  const surfaces = [];
  if (!$("continuousView").hidden) {
    for (const slot of $("continuousView").querySelectorAll(".cont-page")) if (continuousRendered.has(Number(slot.dataset.page))) surfaces.push({ host: slot, page: Number(slot.dataset.page) });
    return surfaces;
  }
  if (!$("canvasWrap").hidden) surfaces.push({ host: $("canvasWrap"), page: currentPage });
  if (!$("facingWrap").hidden) surfaces.push({ host: $("facingWrap"), page: currentPage + 1 });
  return surfaces;
}
function renderAnnotations() {
  renderAreaMarks();
  renderBoardLinks();
  document.querySelectorAll(".annotation-layer").forEach((layer) => layer.replaceChildren());
  if (!currentBook) return;
  const marks = annotations();
  for (const { host, page } of renderedSurfaces()) renderPageAnnotations(host.querySelector(".annotation-layer"), page, marks);
  renderStickyNotes();
}
// Capa de objetos (texto y firmas): por encima del texto, del formulario XFA
// y del dibujo, para verlos y moverlos en cualquier documento.
function objectLayerFor(layer) {
  const host = layer.parentElement;
  let objects = host?.querySelector(":scope > .object-layer");
  if (host && !objects) {
    objects = document.createElement("div");
    objects.className = "object-layer";
    host.append(objects);
  }
  return objects;
}
function renderObjectMark(mark) {
  const rect = mark.rects?.[0];
  if (!rect) return null;
  const el = document.createElement("div");
  el.className = `annotation-object annotation-${mark.type}`;
  el.classList.toggle("selected", mark.id === selectedAnnotationId);
  el.dataset.annotationId = mark.id;
  el.style.left = `${rect.x * 100}%`;
  el.style.top = `${rect.y * 100}%`;
  el.style.width = `${rect.w * 100}%`;
  el.style.color = annotationStyle(mark.color || "black", 1);
  if (mark.type === "text") {
    el.style.minHeight = `${rect.h * 100}%`;
    el.style.setProperty("--text-size", String(mark.size || 0.016));
    el.textContent = mark.text || "";
    if (!mark.text) el.classList.add("is-empty");
  } else {
    el.style.height = `${rect.h * 100}%`;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 1 1");
    svg.setAttribute("preserveAspectRatio", "none");
    for (const stroke of mark.strokes || []) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", stroke.map((point, index) => `${index ? "L" : "M"}${point[0]} ${point[1]}`).join(" "));
      path.setAttribute("stroke-width", String(mark.width || 2.2));
      svg.append(path);
    }
    el.append(svg);
  }
  const handle = document.createElement("span");
  handle.className = "ao-resize";
  handle.setAttribute("aria-hidden", "true");
  el.append(handle);
  return el;
}
function renderPageAnnotations(layer, pageNumber, marks = annotations()) {
  if (!layer) return;
  layer.replaceChildren();
  const objects = objectLayerFor(layer);
  objects?.replaceChildren();
  for (const mark of marks.filter((a) => a.page === pageNumber)) {
    if (mark.type === "sticky") continue;
    if (mark.type === "text" || mark.type === "signature") {
      const node = renderObjectMark(mark);
      if (node) objects?.append(node);
      continue;
    }
    if ((mark.type === "pen" || mark.type === "arrow") && mark.points?.length) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 1 1");
      svg.setAttribute("preserveAspectRatio", "none");
      svg.classList.add("annotation-vector");
      svg.classList.toggle("selected", mark.id === selectedAnnotationId);
      svg.dataset.annotationId = mark.id;
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", mark.points.map((point, index) => `${index ? "L" : "M"}${point.x} ${point.y}`).join(" "));
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", annotationStyle(mark.color, mark.opacity ?? 0.82));
      path.setAttribute("stroke-width", String(mark.width || 3));
      path.setAttribute("vector-effect", "non-scaling-stroke");
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      path.dataset.annotationId = mark.id;
      path.classList.toggle("selected", mark.id === selectedAnnotationId);
      const arrowId = `ink-arrow-${String(mark.id).replace(/[^a-z0-9_-]/gi, "")}`;
      if (mark.type === "arrow") path.setAttribute("marker-end", `url(#${arrowId})`);
      const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
      defs.innerHTML = `<marker id="${arrowId}" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto"><path d="M0,0 L0,6 L7,3 z" fill="${annotationStyle(mark.color, mark.opacity ?? 0.82)}"></path></marker>`;
      svg.append(defs, path);
      layer.appendChild(svg);
      continue;
    }
    for (const rect of mark.rects) {
      const el = document.createElement("i");
      el.className = `annotation ${mark.type}`;
      el.classList.toggle("selected", mark.id === selectedAnnotationId);
      el.dataset.annotationId = mark.id;
      el.style.left = `${rect.x * 100}%`;
      el.style.top = `${rect.y * 100}%`;
      el.style.width = `${rect.w * 100}%`;
      el.style.height = `${rect.h * 100}%`;
      el.style.setProperty("--ink-color", annotationStyle(mark.color, mark.opacity));
      el.style.setProperty("--ink-width", `${mark.width || 2}px`);
      if (mark.type === "underline" || mark.type === "wavy")
        el.style.top = `calc(${(rect.y + rect.h) * 100}% - 3px)`;
      if (mark.type === "highlight")
        el.style.background = annotationStyle(mark.color, mark.opacity);
      layer.appendChild(el);
    }
  }
}
function renderAnnotationList() {
  const list = $("annotationList");
  document
    .querySelectorAll("[data-annotation-filter]")
    .forEach((button) =>
      button.classList.toggle(
        "active",
        button.dataset.annotationFilter === annotationFilter,
      ),
    );
  if (!currentBook) {
    list.innerHTML = "";
    return;
  }
  const all = annotations().sort(
      (a, b) => a.page - b.page || b.createdAt - a.createdAt,
    ),
    marks =
      annotationFilter === "all"
        ? all
        : annotationFilter === "drawing"
          ? all.filter((mark) => ["pen", "box", "arrow", "signature", "text"].includes(mark.type))
          : annotationFilter === "note"
            ? all.filter((mark) => mark.note?.trim() || mark.type === "sticky")
            : annotationFilter === "highlight"
              ? all.filter((mark) => mark.type === "highlight" || mark.type === "note")
              : annotationFilter === "underline"
                ? all.filter((mark) => mark.type === "underline" || mark.type === "wavy")
                : all.filter((mark) => mark.type === annotationFilter);
  list.innerHTML = marks.length
    ? marks
        .map(
          (mark) =>
            // Color, tipo y página; el texto marcado y, debajo, el comentario.
            `<div class="annotation-entry${mark.id === selectedAnnotationId ? " selected" : ""}"><button class="bookmark" data-annotation-page="${mark.page}" data-annotation-id="${mark.id}"><span class="ae-entry-head"><i class="ae-dot" style="--swatch:${annotationStyle(mark.color || "yellow", 0.9)}"></i><strong>${annotationLabel(mark.type)}</strong><span class="ae-entry-page">${mark.author ? `${escapeHtml(mark.author)} · ` : ""}p. ${mark.page}</span></span>${mark.text ? `<q class="ae-entry-text">${escapeHtml(mark.text.slice(0, 220))}</q>` : ""}${mark.note ? `<small class="ae-entry-note">${iconSvg("sticky")}${escapeHtml(mark.note.slice(0, 280))}</small>` : ""}${!mark.text && !mark.note ? `<small>${["pen", "box", "arrow"].includes(mark.type) ? "Dibujo en la página" : "Sin texto"}</small>` : ""}</button><button class="btn icon annotation-remove" data-remove-annotation="${mark.id}" aria-label="Eliminar anotación">${iconSvg("trash")}</button></div>`,
        )
        .join("")
    : `<span style="color:var(--muted);font-size:13px">${all.length ? "No hay anotaciones de este tipo." : "Aún no hay anotaciones."}</span>`;
  document
    .querySelectorAll("[data-annotation-page]")
    .forEach(
      (button) =>
        (button.onclick = async () => {
          await jumpToPage(Number(button.dataset.annotationPage));
          const mark = annotations().find((item) => item.id === button.dataset.annotationId);
          if (mark?.type === "sticky") openStickyEditor(mark.id);
          else openAnnotationEditor(button.dataset.annotationId);
        }),
    );
  document.querySelectorAll("[data-remove-annotation]").forEach(
    (button) =>
      (button.onclick = () => {
        deleteAnnotation(button.dataset.removeAnnotation);
      }),
  );
  updateThumbNoteBadges();
  if (!suppressNotebookRender && !$("notebookPanel").hidden && !$("notebookPanel").contains(document.activeElement)) renderNotebook();
}
// Página de la selección de texto actual (en cualquier vista). Una selección
// que cruza de una página a otra no se puede anotar.
function selectionSurface() {
  const sel = window.getSelection();
  if (!sel?.rangeCount || sel.isCollapsed) return null;
  const host = surfaceHostOf(sel.anchorNode);
  if (!host || host !== surfaceHostOf(sel.focusNode)) return null;
  const layer = host.querySelector(".textLayer");
  if (!layer?.contains(sel.anchorNode) || !layer.contains(sel.focusNode)) return null;
  return { host, page: surfacePage(host) };
}
function selectedRects() {
  const sel = window.getSelection(),
    surface = selectionSurface();
  if (!surface) return null;
  const pageBox = surface.host.getBoundingClientRect();
  const rects = [...sel.getRangeAt(0).getClientRects()]
    .map((r) => ({
      x: (r.left - pageBox.left) / pageBox.width,
      y: (r.top - pageBox.top) / pageBox.height,
      w: r.width / pageBox.width,
      h: r.height / pageBox.height,
    }))
    .filter((r) => r.w > 0 && r.h > 0 && r.x >= -0.02 && r.y >= -0.02);
  return rects.length ? rects : null;
}
function hideAnnotationActions() {
  $("annotationActions").classList.remove("show");
}
async function copySelectionText() {
  const text = window.getSelection()?.toString().trim();
  if (!text) return;
  const page = readerSelectionNow()?.page || currentPage;
  const source = currentBook ? `${bookDisplayTitle(currentBook)}${pdfDoc ? `, p. ${pageLabels?.[page - 1] || page}` : ""}` : "";
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const helper = document.createElement("textarea");
      helper.value = text;
      helper.style.position = "fixed";
      helper.style.opacity = "0";
      document.body.append(helper);
      helper.select();
      document.execCommand("copy");
      helper.remove();
    }
    toast("Texto copiado", 0, source ? { label: "Con cita", run: () => copyToClipboard(`«${text.replace(/\s+/g, " ")}» (${source})`, "Copiado con la cita") } : null);
  } catch {
    toast("No se pudo copiar");
  }
  hideAnnotationActions();
}
function paintLiveHighlight() {
  clearLiveHighlight();
  if (!markerMode) return;
  const rects = selectedRects(),
    layer = selectionSurface()?.host.querySelector(".live-highlight-layer");
  if (!markerMode || !rects || !layer) return;
  for (const rect of rects) {
    const el = document.createElement("i");
    el.className = `live-highlight ${inkTool}`;
    el.style.left = `${rect.x * 100}%`;
    el.style.top = `${rect.y * 100}%`;
    el.style.width = `${rect.w * 100}%`;
    el.style.height = `${rect.h * 100}%`;
    el.style.setProperty("--ink-color", annotationStyle(annotationColor));
    if (inkTool === "underline" || inkTool === "wavy")
      el.style.top = `calc(${(rect.y + rect.h) * 100}% - 3px)`;
    layer.appendChild(el);
  }
}
function clearLiveHighlight() {
  document.querySelectorAll(".live-highlight-layer").forEach((layer) => layer.childElementCount && layer.replaceChildren());
}
function isDrawingTool(tool = inkTool) {
  return tool === "pen" || tool === "box" || tool === "arrow";
}
// Herramientas que colocan un objeto con un toque (texto y firma).
function isPlacingTool(tool = inkTool) {
  return tool === "text" || tool === "signature";
}
function syncInkInteractionMode() {
  document.body.classList.toggle("ink-drawing-mode", markerMode && isDrawingTool());
  document.body.classList.toggle("ink-placing-mode", markerMode && isPlacingTool());
  document.body.classList.toggle("ink-eraser-mode", eraserMode);
  $("inkDrawingLayer").style.setProperty("--draw-color", annotationStyle(annotationColor, inkOpacity));
  $("inkDrawingLayer").style.setProperty("--draw-width", String(inkWidth));
}
function pageInkPoint(event, box = (inkStroke?.host || $("canvasWrap")).getBoundingClientRect()) {
  return {
    x: Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)),
    y: Math.max(0, Math.min(1, (event.clientY - box.top) / box.height)),
  };
}
function paintLiveStroke() {
  const layer = inkStroke?.layer || lastInkLayer || $("inkDrawingLayer");
  if (lastInkLayer && lastInkLayer !== layer) lastInkLayer.replaceChildren();
  layer.replaceChildren();
  lastInkLayer = layer;
  if (!inkStroke) return;
  const color = annotationStyle(annotationColor, inkOpacity);
  if (inkStroke.type === "box") {
    const [start, end] = inkStroke.points;
    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rect.setAttribute("x", String(Math.min(start.x, end.x)));
    rect.setAttribute("y", String(Math.min(start.y, end.y)));
    rect.setAttribute("width", String(Math.abs(end.x - start.x)));
    rect.setAttribute("height", String(Math.abs(end.y - start.y)));
    rect.setAttribute("fill", "none");
    rect.setAttribute("stroke", color);
    rect.setAttribute("stroke-width", String(inkWidth));
    rect.setAttribute("vector-effect", "non-scaling-stroke");
    rect.setAttribute("rx", ".006");
    layer.append(rect);
    return;
  }
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", inkStroke.points.map((point, index) => `${index ? "L" : "M"}${point.x} ${point.y}`).join(" "));
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", color);
  path.setAttribute("stroke-width", String(inkWidth));
  path.setAttribute("vector-effect", "non-scaling-stroke");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  if (inkStroke.type === "arrow") {
    const end = inkStroke.points.at(-1), previous = inkStroke.points.at(-2) || inkStroke.points[0];
    const angle = Math.atan2(end.y - previous.y, end.x - previous.x);
    const size = 0.018;
    const arrow = document.createElementNS("http://www.w3.org/2000/svg", "path");
    arrow.setAttribute("d", `M${end.x} ${end.y} L${end.x - Math.cos(angle - .55) * size} ${end.y - Math.sin(angle - .55) * size} M${end.x} ${end.y} L${end.x - Math.cos(angle + .55) * size} ${end.y - Math.sin(angle + .55) * size}`);
    arrow.setAttribute("fill", "none");
    arrow.setAttribute("stroke", color);
    arrow.setAttribute("stroke-width", String(inkWidth));
    arrow.setAttribute("vector-effect", "non-scaling-stroke");
    layer.append(path, arrow);
    return;
  }
  layer.append(path);
}
function saveInkStroke() {
  if (!inkStroke || !currentBook) return;
  const points = inkStroke.points;
  const distance = Math.hypot(points.at(-1).x - points[0].x, points.at(-1).y - points[0].y);
  if (points.length < 2 || distance < 0.004) {
    inkStroke = null;
    paintLiveStroke();
    return;
  }
  const mark = {
    id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`,
    page: inkStroke.page || currentPage,
    type: inkStroke.type,
    color: annotationColor,
    opacity: inkOpacity,
    width: inkWidth,
    createdAt: Date.now(),
    text: "",
  };
  if (inkStroke.type === "box") {
    const [start, end] = points;
    mark.rects = [{ x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), w: Math.abs(end.x - start.x), h: Math.abs(end.y - start.y) }];
  } else {
    mark.points = inkStroke.type === "arrow" ? [points[0], points.at(-1)] : points;
    mark.rects = [];
  }
  const items = annotations();
  items.push(mark);
  commitAnnotations(items);
  inkStroke = null;
  paintLiveStroke();
  renderAnnotations();
  renderAnnotationList();
  toast(mark.type === "pen" ? "Trazo guardado" : mark.type === "box" ? "Recuadro guardado" : "Flecha guardada");
}
function showAnnotationActions() {
  const selection = rememberReaderSelection();
  if (!selection || markerMode || eraserMode) {
    hideAnnotationActions();
    return;
  }
  const actions = $("annotationActions");
  actions.classList.toggle("is-main", selection.main);
  actions.classList.add("show");
  const r = selection.rect;
  const width = actions.offsetWidth || 360;
  const height = actions.offsetHeight || 40;
  actions.style.left = `${Math.min(window.innerWidth - width - 8, Math.max(8, r.left + r.width / 2 - width / 2))}px`;
  const top = r.top > height + 70 ? r.top - height - 10 : r.bottom + 10;
  actions.style.top = `${Math.max(8, Math.min(window.innerHeight - height - 8, top))}px`;
}
function saveAnnotation(type, quiet = false) {
  const rects = selectedRects(),
    page = selectionSurface()?.page,
    text = window.getSelection()?.toString().trim();
  if (!rects || !page || !currentBook) return false;
  const items = annotations();
  items.push({
    id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`,
    page,
    type,
    color: annotationColor,
    opacity: inkOpacity,
    text: text?.slice(0, 500) || "",
    rects,
    createdAt: Date.now(),
  });
  commitAnnotations(items);
  window.getSelection().removeAllRanges();
  hideAnnotationActions();
  clearLiveHighlight();
  renderAnnotations();
  renderAnnotationList();
  if (!quiet)
    toast(
      type === "highlight"
        ? "Texto resaltado"
        : type === "strike"
          ? "Texto tachado"
          : type === "wavy"
            ? "Subrayado ondulado aplicado"
            : "Texto subrayado",
    );
  return true;
}
function toggleMarkerMode() {
  if (annotationSelectMode) setAnnotationSelectMode(false);
  if (eraserMode) toggleEraserMode(false);
  markerMode = !markerMode;
  document.body.classList.toggle("marker-mode", markerMode);
  $("markerModeBtn").classList.toggle("active", markerMode);
  $("markerModeBtn").setAttribute("aria-pressed", String(markerMode));
  if (!markerMode) clearLiveHighlight();
  syncInkInteractionMode();
  const toolLabels = { highlight: "Marcador", underline: "Subrayador", wavy: "Subrayador ondulado", strike: "Tachado", pen: "Pluma", box: "Recuadro", arrow: "Flecha" };
  toast(
    markerMode
      ? `${toolLabels[inkTool] || "Ink"} activado: ${isDrawingTool() ? "dibuja directamente sobre la página." : "selecciona texto y suelta."}`
      : "Rotulador directo desactivado",
  );
}
function setInkTool(tool) {
  inkTool = tool;
  applyInkToolStyle(tool);
  document
    .querySelectorAll("[data-ink-tool]")
    .forEach((button) => button.classList.toggle("active", button.dataset.inkTool === tool));
  const label = INK_TOOL_LABELS[tool] || "Ink";
  $("markerModeBtn").title = `Anotar · ${label}`;
  $("markerModeBtn").setAttribute("aria-label", $("markerModeBtn").title);
  if (markerMode) toast(`${label} seleccionado`);
  refreshInkPreview();
  paintLiveHighlight();
  syncInkInteractionMode();
}
function refreshInkPreview() {
  const preview = $("inkPreview");
  if (!preview) return;
  const color = annotationStyle(annotationColor);
  preview.className = `ink-preview ${inkTool}`;
  preview.style.setProperty("--ink-preview", color);
}
function undoAnnotation() {
  if (!currentBook) return;
  const previous = annotationUndo.pop();
  if (!previous) return toast("No hay cambios que deshacer");
  annotationRedo.push(structuredClone(annotations()));
  setAnnotations(previous);
  closeAnnotationEditor();
  renderAnnotations();
  renderAnnotationList();
  toast("Cambio deshecho");
}
function redoAnnotation() {
  const next = annotationRedo.pop();
  if (!next) return toast("No hay cambios que rehacer");
  annotationUndo.push(structuredClone(annotations()));
  setAnnotations(next);
  closeAnnotationEditor();
  renderAnnotations();
  renderAnnotationList();
  toast("Cambio rehecho");
}
function buildInkPalette() {
  const popover = $("toolPopover");
  if (!popover || $("inkPreview")) return;
  const preview = document.createElement("div");
  preview.id = "inkPreview";
  preview.className = "ink-preview";
  preview.innerHTML = "<i></i>";
  popover.querySelector("p")?.insertAdjacentElement("afterend", preview);
  const icons = { highlight: "▰", underline: "U̲", strike: "S̶" };
  popover.querySelectorAll("[data-ink-tool]").forEach((button) => {
    button.innerHTML = `<b>${icons[button.dataset.inkTool]}</b><span>${button.textContent}</span>`;
  });
  const eraser = document.createElement("button");
  eraser.className = "btn";
  eraser.id = "inkEraserTool";
  eraser.innerHTML = "<b>⌫</b><span>Goma</span>";
  popover.querySelector(".tool-row")?.append(eraser);
  eraser.onclick = () => {
    toggleEraserMode();
    popover.classList.remove("open");
  };
  if (!$("inkStrip")) {
    const strip = document.createElement("div");
    strip.className = "ink-strip";
    strip.id = "inkStrip";
    strip.dataset.activeTool = "Marcador";
    strip.hidden = true;
    const toolButton = (tool, icon, label) => `<button data-strip-tool="${tool}" title="${label}" aria-label="${label}">${iconSvg(icon)}<i class="tool-color"></i></button>`;
    strip.innerHTML = `<div class="ink-strip-inner"><button class="ink-drag-handle" data-strip-drag title="Mover la barra (doble clic para recolocarla)" aria-label="Mover barra Ink">${iconSvg("grip")}</button><span class="ink-sep"></span><button data-strip-select title="Seleccionar y editar anotaciones (S)" aria-label="Seleccionar anotación">${iconSvg("cursor")}</button><span class="ink-sep"></span>${toolButton("pen", "pen", "Pluma libre")}${toolButton("highlight", "highlighter", "Marcador de texto")}<span class="ink-sep"></span>${toolButton("underline", "underline", "Subrayado")}${toolButton("wavy", "wavy", "Subrayado ondulado")}${toolButton("strike", "strike", "Tachado")}<span class="ink-sep"></span>${toolButton("box", "square", "Recuadro")}${toolButton("arrow", "arrow", "Flecha")}${toolButton("text", "type", "Texto: toca donde quieras escribir")}${toolButton("signature", "signature", "Firma: toca donde quieras colocarla")}<button data-strip-note title="Nota en un punto de la página (N)" aria-label="Añadir nota en la página">${iconSvg("sticky")}</button><span class="ink-sep"></span><button data-strip-eraser title="Goma: toca una anotación para borrarla" aria-label="Goma">${iconSvg("eraser")}</button><button data-strip-color title="Color y grosor de la herramienta" aria-label="Color y grosor"><i class="ink-dot"></i></button><span class="ink-sep"></span><button data-strip-undo title="Deshacer (Ctrl+Z)" aria-label="Deshacer">${iconSvg("back")}</button><button data-strip-redo title="Rehacer (Ctrl+Shift+Z)" aria-label="Rehacer">${iconSvg("forward")}</button><button data-strip-close title="Ocultar la barra Ink" aria-label="Ocultar la barra Ink">${iconSvg("close")}</button></div>`;
    $("openSidebar").closest(".toolbar").append(strip);
    const colors = ["yellow", "green", "blue", "pink", "orange", "purple", "red"];
    const colorCard = document.createElement("div");
    colorCard.className = "ink-color-card";
    colorCard.id = "inkColorCard";
    colorCard.hidden = true;
    colorCard.innerHTML = `<div class="ink-card-title">Estilo de tinta</div><div class="ink-color-preview"><i></i></div><span class="ink-control-label">Color sólido</span><div class="ink-color-list strong">${colors.map((color) => `<button data-strip-palette="${color}" data-strip-opacity=".88" style="background:${annotationStyle(color, .88)}" aria-label="${color}"></button>`).join("")}</div><span class="ink-control-label">Color translúcido</span><div class="ink-color-list soft">${colors.map((color) => `<button data-strip-palette="${color}" data-strip-opacity=".42" style="background:${annotationStyle(color, .42)}" aria-label="${color} suave"></button>`).join("")}</div><label class="ink-range-control"><span>Opacidad <output data-ink-opacity-output></output></span><input type="range" min="10" max="100" step="1" data-ink-opacity-range></label><span class="ink-control-label">Grosor del trazo</span><div class="ink-width-list"><button data-ink-width="1"><i></i><span>Fino</span></button><button data-ink-width="3"><i></i><span>Medio</span></button><button data-ink-width="6"><i></i><span>Grueso</span></button></div><label class="ink-range-control"><span>Grosor preciso <output data-ink-width-output></output></span><input type="range" min="1" max="12" step="1" data-ink-width-range></label>`;
    $("openSidebar").closest(".toolbar").append(colorCard);
    const dragHandle = strip.querySelector("[data-strip-drag]");
    let inkDrag = null;
    const clampInkPosition = (left, top) => {
      const width = strip.offsetWidth || Math.min(570, window.innerWidth - 16);
      const height = strip.offsetHeight || 48;
      return {
        left: Math.max(8, Math.min(left, Math.max(8, window.innerWidth - width - 8))),
        top: Math.max(8, Math.min(top, Math.max(8, window.innerHeight - height - 8))),
      };
    };
    const positionInkColorCard = (anchor = strip.querySelector(`[data-strip-tool="${inkTool}"]`)) => {
      if (colorCard.hidden || !anchor) {
        colorCard.classList.remove("ink-positioned");
        return;
      }
      const stripRect = strip.getBoundingClientRect();
      const anchorRect = anchor.getBoundingClientRect();
      const width = Math.min(430, window.innerWidth - 24);
      const height = colorCard.offsetHeight || 330;
      const left = Math.max(12, Math.min(anchorRect.left + anchorRect.width / 2 - width / 2, window.innerWidth - width - 12));
      let top = stripRect.bottom + 9;
      if (top + height > window.innerHeight - 12) top = Math.max(12, stripRect.top - height - 9);
      colorCard.style.setProperty("--ink-card-left", `${left}px`);
      colorCard.style.setProperty("--ink-card-top", `${top}px`);
      colorCard.classList.add("ink-positioned");
    };
    const setInkPosition = (left, top, persist = false) => {
      const next = clampInkPosition(left, top);
      strip.style.setProperty("--ink-left", `${next.left}px`);
      strip.style.setProperty("--ink-top", `${next.top}px`);
      strip.classList.add("ink-positioned");
      if (persist) kv.setItem("paper.ink-position", JSON.stringify(next));
      positionInkColorCard();
    };
    const resetInkPosition = () => {
      strip.classList.remove("ink-positioned");
      colorCard.classList.remove("ink-positioned");
      strip.style.removeProperty("--ink-left");
      strip.style.removeProperty("--ink-top");
      kv.removeItem("paper.ink-position");
    };
    dragHandle.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const rect = strip.getBoundingClientRect();
      inkDrag = { id: event.pointerId, dx: event.clientX - rect.left, dy: event.clientY - rect.top };
      dragHandle.setPointerCapture(event.pointerId);
      strip.classList.add("ink-dragging");
    });
    dragHandle.addEventListener("pointermove", (event) => {
      if (!inkDrag || inkDrag.id !== event.pointerId) return;
      setInkPosition(event.clientX - inkDrag.dx, event.clientY - inkDrag.dy);
    });
    const finishInkDrag = (event) => {
      if (!inkDrag || inkDrag.id !== event.pointerId) return;
      const rect = strip.getBoundingClientRect();
      inkDrag = null;
      strip.classList.remove("ink-dragging");
      setInkPosition(rect.left, rect.top, true);
    };
    dragHandle.addEventListener("pointerup", finishInkDrag);
    dragHandle.addEventListener("pointercancel", finishInkDrag);
    dragHandle.addEventListener("dblclick", resetInkPosition);
    try {
      const saved = JSON.parse(kv.getItem("paper.ink-position") || "null");
      if (Number.isFinite(saved?.left) && Number.isFinite(saved?.top))
        requestAnimationFrame(() => setInkPosition(saved.left, saved.top));
    } catch {
      kv.removeItem("paper.ink-position");
    }
    window.addEventListener("resize", () => {
      if (!strip.classList.contains("ink-positioned")) return;
      const rect = strip.getBoundingClientRect();
      setInkPosition(rect.left, rect.top);
    }, { passive: true });
    const updateStrip = () => {
      strip.style.setProperty("--ink-dot", annotationStyle(annotationColor, inkOpacity));
      strip.querySelector(".ink-dot").style.setProperty("--ink-dot", annotationStyle(annotationColor, inkOpacity));
      strip.querySelectorAll("[data-strip-tool]").forEach((button) => {
        const style = inkToolStyles[button.dataset.stripTool];
        const swatch = annotationStyle(style.color, style.opacity);
        button.style.setProperty("--tool-ink", swatch);
        button.style.setProperty("--ink-dot", swatch);
        button.classList.toggle("active", button.dataset.stripTool === inkTool && markerMode);
      });
      strip.dataset.activeTool = INK_TOOL_LABELS[inkTool] || "Ink";
    };
    const openToolStyle = (button, toggle = false) => {
      const wasOpen = !colorCard.hidden && colorCard.dataset.tool === inkTool;
      colorCard.dataset.tool = inkTool;
      colorCard.hidden = toggle && wasOpen;
      updateInkColorCard();
      requestAnimationFrame(() => positionInkColorCard(button));
    };
    strip.querySelectorAll("[data-strip-tool]").forEach((button) => (button.onclick = async () => {
      if (button.dataset.stripTool === "signature" && !savedSignature() && !(await openSignaturePad())) return;
      const repeated = button.dataset.stripTool === inkTool && markerMode;
      setInkTool(button.dataset.stripTool);
      if (!markerMode) toggleMarkerMode();
      updateStrip();
      // Texto y firma se ajustan en su propio editor al colocarlos.
      if (isPlacingTool(button.dataset.stripTool)) {
        $("inkColorCard")?.setAttribute("hidden", "");
        toast(button.dataset.stripTool === "text" ? "Toca donde quieras escribir" : "Toca donde quieras colocar la firma");
      } else openToolStyle(button, repeated);
    }));
    strip.querySelector("[data-strip-select]").onclick = () => setAnnotationSelectMode();
    strip.querySelector("[data-strip-eraser]").onclick = () => { toggleEraserMode(); updateStrip(); };
    strip.querySelector("[data-strip-note]").onclick = () => setStickyPlacement(true);
    strip.querySelector("[data-strip-color]").onclick = () => {
      openToolStyle(strip.querySelector(`[data-strip-tool="${inkTool}"]`), true);
    };
    strip.querySelector("[data-strip-undo]").onclick = undoAnnotation;
    strip.querySelector("[data-strip-redo]").onclick = redoAnnotation;
    colorCard.querySelectorAll("[data-strip-palette]").forEach((button) => (button.onclick = () => { updateCurrentInkToolStyle({ color: button.dataset.stripPalette, opacity: Number(button.dataset.stripOpacity) }); refreshInkPreview(); updateStrip(); updateInkColorCard(); syncInkInteractionMode(); toast(`${INK_TOOL_LABELS[inkTool]} actualizado`); }));
    colorCard.querySelectorAll("[data-ink-width]").forEach((button) => (button.onclick = () => { updateCurrentInkToolStyle({ width: Number(button.dataset.inkWidth) }); updateStrip(); updateInkColorCard(); syncInkInteractionMode(); toast(`Trazo ${inkWidth === 1 ? "fino" : inkWidth === 3 ? "medio" : "grueso"}`); }));
    colorCard.querySelector("[data-ink-opacity-range]").oninput = (event) => { updateCurrentInkToolStyle({ opacity: Number(event.target.value) / 100 }); refreshInkPreview(); updateStrip(); updateInkColorCard(); syncInkInteractionMode(); };
    colorCard.querySelector("[data-ink-width-range]").oninput = (event) => { updateCurrentInkToolStyle({ width: Number(event.target.value) }); updateStrip(); updateInkColorCard(); syncInkInteractionMode(); };
    const updateInkColorCard = () => {
      colorCard.querySelector(".ink-card-title").textContent = `Estilo · ${INK_TOOL_LABELS[inkTool] || "Ink"}`;
      colorCard.querySelector(".ink-color-preview i").style.setProperty("--ink-card-color", annotationStyle(annotationColor, inkOpacity));
      colorCard.querySelector(".ink-color-preview i").style.height = `${Math.max(3, inkWidth * 2)}px`;
      colorCard.querySelectorAll("[data-strip-palette]").forEach((button) => button.classList.toggle("active", button.dataset.stripPalette === annotationColor && Number(button.dataset.stripOpacity) === inkOpacity));
      colorCard.querySelectorAll("[data-ink-width]").forEach((button) => button.classList.toggle("active", Number(button.dataset.inkWidth) === inkWidth));
      colorCard.querySelector("[data-ink-opacity-range]").value = String(Math.round(inkOpacity * 100));
      colorCard.querySelector("[data-ink-opacity-output]").textContent = `${Math.round(inkOpacity * 100)}%`;
      colorCard.querySelector("[data-ink-width-range]").value = String(inkWidth);
      colorCard.querySelector("[data-ink-width-output]").textContent = `${inkWidth}px`;
    };
    applyInkToolStyle();
    updateStrip();
    updateInkColorCard();
    strip.addEventListener("click", updateInkColorCard);
    strip.querySelector("[data-strip-close]").onclick = () => { strip.hidden = true; colorCard.hidden = true; document.body.classList.remove("ink-toolbar-open"); };
  }
  refreshInkPreview();
}
function selectionOverlaps(annotation, rects) {
  return annotation.rects.some((a) =>
    rects.some((b) =>
      a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y,
    ),
  );
}
function eraseSelectedAnnotations(quiet = false) {
  const rects = selectedRects(),
    page = selectionSurface()?.page;
  if (!rects || !page || !currentBook) return false;
  const all = annotations();
  const kept = all.filter(
    (annotation) => annotation.page !== page || !annotation.rects?.length || !selectionOverlaps(annotation, rects),
  );
  const erased = all.length - kept.length;
  if (!erased) return false;
  commitAnnotations(kept);
  window.getSelection().removeAllRanges();
  clearLiveHighlight();
  renderAnnotations();
  renderAnnotationList();
  if (!quiet) toast(`${erased} anotación${erased === 1 ? " eliminada" : "es eliminadas"}`);
  return true;
}
function toggleEraserMode(force) {
  eraserMode = typeof force === "boolean" ? force : !eraserMode;
  if (eraserMode && annotationSelectMode) setAnnotationSelectMode(false);
  if (eraserMode && markerMode) {
    markerMode = false;
    document.body.classList.remove("marker-mode");
    $("markerModeBtn").classList.remove("active");
    $("markerModeBtn").setAttribute("aria-pressed", "false");
  }
  $("eraserModeBtn").classList.toggle("active", eraserMode);
  $("eraserModeBtn").setAttribute("aria-pressed", String(eraserMode));
  syncInkInteractionMode();
  $("inkStrip")?.querySelector("[data-strip-eraser]")?.classList.toggle("active", eraserMode);
  if (eraserMode) toast("Goma activada: toca una anotación o selecciona texto marcado.");
}
function clearPageAnnotations() {
  if (!currentBook) return;
  const existing = annotations(),
    count = existing.filter((a) => a.page === currentPage).length;
  if (!count) return toast("No hay anotaciones en esta página");
  if (!confirm(`¿Eliminar las ${count} anotaciones de esta página?`)) return;
  commitAnnotations(existing.filter((a) => a.page !== currentPage));
  renderAnnotations();
  renderAnnotationList();
  $("toolPopover").classList.remove("open");
  toast("Anotaciones eliminadas");
}
// «Comentar» la selección: se resalta y se abre su editor con el comentario
// listo para escribir (antes había un panel de nota aparte).
function commentSelection() {
  const id = quickAnnotate("highlight");
  if (id) openAnnotationEditor(id, null, { focusNote: true });
}
// Resaltar o subrayar directamente desde el menú de la selección.
function quickAnnotate(type, color = null) {
  const style = inkToolStyles[type] || inkToolStyles.highlight;
  const previous = { annotationColor, inkOpacity, inkWidth };
  annotationColor = color || style.color;
  inkOpacity = Number(style.opacity);
  inkWidth = Number(style.width);
  const rect = window.getSelection()?.rangeCount ? window.getSelection().getRangeAt(0).getBoundingClientRect() : null;
  const saved = saveAnnotation(type, true);
  ({ annotationColor, inkOpacity, inkWidth } = previous);
  if (!saved) return null;
  // El color elegido se recuerda para la próxima vez (también en la barra Ink).
  if (color && inkToolStyles[type]) {
    inkToolStyles[type] = { ...inkToolStyles[type], color };
    persistInkToolStyles();
    if (inkTool === type) applyInkToolStyle(type);
    refreshInkPreview();
  }
  window.getSelection()?.removeAllRanges();
  hideAnnotationActions();
  const mark = annotations().at(-1);
  quickAnnotateAnchor = rect;
  toast(type === "highlight" ? "Texto resaltado · tócalo para cambiarlo" : "Texto subrayado · tócalo para cambiarlo");
  return mark?.id || null;
}
let quickAnnotateAnchor = null;
function closeCapture() {
  captureStart = null;
  $("captureOverlay").classList.remove("show");
  $("captureOverlay").setAttribute("aria-hidden", "true");
  $("captureBox").hidden = true;
}
// `append`: el recorte se suma a las áreas ya adjuntas en vez de sustituirlas.
async function openCapture({ append = false, toBoard = false } = {}) {
  if (!pdfDoc) return toast("Abre un PDF primero");
  if (reflowMode) await setReadingMode("pdf");
  closeCapture();
  closePromptMenu();
  hideAnnotationActions();
  captureAppend = append && captureAreas().length > 0;
  captureToBoard = toBoard;
  $("captureOverlay").querySelector(".capture-guide").textContent = toBoard
    ? "Arrastra sobre una zona del PDF para pegarla en la pizarra · Esc para cancelar"
    : captureAppend
    ? `Arrastra sobre otra zona para añadirla (área ${captureAreas().length + 1}) · Esc para cancelar`
    : "Arrastra sobre una fórmula, tabla o párrafo para recortarlo · Esc para cancelar";
  $("captureOverlay").classList.add("show");
  $("captureOverlay").setAttribute("aria-hidden", "false");
}
function updateCaptureBox(a, b) {
  const box = $("captureBox"),
    left = Math.min(a.x, b.x),
    top = Math.min(a.y, b.y),
    width = Math.abs(b.x - a.x),
    height = Math.abs(b.y - a.y);
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
  box.style.width = `${width}px`;
  box.style.height = `${height}px`;
  box.hidden = false;
}
// ---- Áreas recortadas para la IA ---------------------------------------------
// Un área es una zona de una página: su imagen, el texto de la capa de texto que
// queda dentro y su posición relativa (0–1) para marcarla sobre la página.
const MAX_CAPTURE_AREAS = 4;
// Páginas dibujadas ahora mismo, en cualquier diseño: página, doble página o
// scroll continuo.
function capturePageTargets() {
  const targets = [];
  if (!$("canvasWrap").hidden) targets.push({ host: $("canvasWrap"), canvas: $("pdfCanvas"), textLayer: $("textLayer"), page: currentPage });
  if (!$("facingWrap").hidden) targets.push({ host: $("facingWrap"), canvas: $("facingCanvas"), textLayer: $("facingTextLayer"), page: currentPage + 1 });
  if (!$("continuousView").hidden)
    for (const slot of $("continuousView").querySelectorAll(".cont-page")) {
      const canvas = slot.querySelector("canvas");
      if (canvas?.width) targets.push({ host: slot, canvas, textLayer: slot.querySelector(".textLayer"), page: Number(slot.dataset.page) });
    }
  return targets;
}
function areaHost(page) {
  if (!$("continuousView").hidden) return $("continuousView").querySelector(`.cont-page[data-page="${page}"]`);
  if (page === currentPage && !$("canvasWrap").hidden) return $("canvasWrap");
  if (page === currentPage + 1 && !$("facingWrap").hidden) return $("facingWrap");
  return null;
}
// Texto de la capa de texto cuyo centro cae dentro del recorte, respetando los
// saltos de línea aproximados.
function textInsideRect(layer, clip) {
  if (!layer) return "";
  let text = "";
  let lastTop = null;
  for (const span of layer.querySelectorAll("span")) {
    const box = span.getBoundingClientRect();
    if (!box.width || !span.textContent) continue;
    const cx = box.left + box.width / 2,
      cy = box.top + box.height / 2;
    if (cx < clip.left || cx > clip.right || cy < clip.top || cy > clip.bottom) continue;
    if (lastTop !== null) text += box.top - lastTop > box.height * 0.6 ? "\n" : " ";
    text += span.textContent;
    lastTop = box.top;
  }
  return text.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim().slice(0, 3000);
}
// Vuelve a dibujar una zona de la página directamente desde el PDF, a unos
// 1600 px de ancho: fórmulas y letra pequeña salen nítidas aunque la página se
// esté viendo con poco zoom (la IA y la pizarra reciben una imagen legible).
async function renderPdfRegion(pageNumber, rect, targetWidth = 1600) {
  const page = await pdfDoc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1, rotation });
  const area = rect.w * base.width * rect.h * base.height;
  const scale = Math.min(8, targetWidth / Math.max(1, rect.w * base.width), Math.sqrt(8e6 / Math.max(1, area)));
  const viewport = page.getViewport({ scale, rotation });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(rect.w * viewport.width));
  canvas.height = Math.max(1, Math.round(rect.h * viewport.height));
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport, transform: [1, 0, 0, 1, -rect.x * viewport.width, -rect.y * viewport.height] }).promise;
  return canvas.toDataURL("image/jpeg", 0.9);
}
async function cropPdfCapture(a, b) {
  const sel = { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), right: Math.max(a.x, b.x), bottom: Math.max(a.y, b.y) };
  // La página que más se solapa con el rectángulo dibujado.
  let target = null;
  let best = 0;
  for (const candidate of capturePageTargets()) {
    const box = candidate.canvas.getBoundingClientRect();
    const overlap = Math.max(0, Math.min(box.right, sel.right) - Math.max(box.left, sel.left)) * Math.max(0, Math.min(box.bottom, sel.bottom) - Math.max(box.top, sel.top));
    if (overlap > best) {
      best = overlap;
      target = { ...candidate, box };
    }
  }
  if (!target) return toast("Arrastra sobre una página del PDF");
  const pageBox = target.box,
    clip = {
      left: Math.max(pageBox.left, sel.left),
      top: Math.max(pageBox.top, sel.top),
      right: Math.min(pageBox.right, sel.right),
      bottom: Math.min(pageBox.bottom, sel.bottom),
    };
  if (clip.right - clip.left < 20 || clip.bottom - clip.top < 20) return toast("Selecciona una zona más grande");
  const source = target.canvas,
    sx = ((clip.left - pageBox.left) * source.width) / pageBox.width,
    sy = ((clip.top - pageBox.top) * source.height) / pageBox.height,
    sw = ((clip.right - clip.left) * source.width) / pageBox.width,
    sh = ((clip.bottom - clip.top) * source.height) / pageBox.height,
    out = document.createElement("canvas"),
    captureScale = Math.min(1, 1600 / Math.max(sw, sh));
  out.width = Math.max(1, Math.round(sw * captureScale));
  out.height = Math.max(1, Math.round(sh * captureScale));
  const context = out.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, out.width, out.height);
  context.drawImage(source, sx, sy, sw, sh, 0, 0, out.width, out.height);
  const area = {
    id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`,
    page: target.page,
    image: out.toDataURL("image/jpeg", 0.9),
    text: textInsideRect(target.textLayer, clip),
    rect: {
      x: (clip.left - pageBox.left) / pageBox.width,
      y: (clip.top - pageBox.top) / pageBox.height,
      w: (clip.right - clip.left) / pageBox.width,
      h: (clip.bottom - clip.top) / pageBox.height,
    },
  };
  const append = captureAppend;
  const toBoard = captureToBoard;
  closeCapture();
  captureAppend = false;
  captureToBoard = false;
  try {
    area.image = await renderPdfRegion(area.page, area.rect);
  } catch (error) {
    console.warn("Se usa la captura de pantalla del recorte", error);
  }
  if (toBoard) return insertBoardImages([areaBoardSource(area)]);
  const areas = append ? [...captureAreas(), area].slice(-MAX_CAPTURE_AREAS) : [area];
  setAssistantContext({ kind: "image", areas });
  const anchor = areaHost(area.page)?.querySelector(`.area-mark[data-area="${area.id}"]`)?.getBoundingClientRect();
  openPromptMenu({ kind: "image", areas }, anchor || { left: clip.left, right: clip.right, top: clip.top, bottom: clip.bottom, width: clip.right - clip.left, height: clip.bottom - clip.top });
}
function captureAreas() {
  return assistantContext.kind === "image" ? assistantContext.areas || [] : [];
}
function removeCaptureArea(id) {
  const areas = captureAreas().filter((area) => area.id !== id);
  setAssistantContext(areas.length ? { kind: "image", areas } : { kind: "page" });
}
// Recuadros numerados sobre las zonas adjuntas, para ver qué recibe la IA.
function renderAreaMarks() {
  document.querySelectorAll(".area-mark").forEach((node) => node.remove());
  captureAreas().forEach((area, index) => {
    const host = areaHost(area.page);
    if (!host) return;
    const mark = document.createElement("div");
    mark.className = "area-mark";
    mark.dataset.area = area.id;
    mark.style.left = `${area.rect.x * 100}%`;
    mark.style.top = `${area.rect.y * 100}%`;
    mark.style.width = `${area.rect.w * 100}%`;
    mark.style.height = `${area.rect.h * 100}%`;
    mark.innerHTML = `<span>${index + 1}</span>`;
    host.append(mark);
  });
}
// Varias áreas se envían al modelo visual como una sola imagen, apiladas y
// numeradas: funciona igual con la IA del navegador y con el modelo WebGPU.
async function composeAreaImage(areas) {
  if (areas.length === 1) return areas[0].image;
  const images = await Promise.all(
    areas.map(
      (area) =>
        new Promise((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = reject;
          image.src = area.image;
        }),
    ),
  );
  const label = 34,
    gap = 14,
    width = Math.min(1600, Math.max(...images.map((image) => image.naturalWidth)));
  const heights = images.map((image) => Math.round(image.naturalHeight * Math.min(1, width / image.naturalWidth)));
  let height = heights.reduce((sum, value) => sum + value + label + gap, 0);
  const scale = Math.min(1, 2400 / height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  let y = 0;
  images.forEach((image, index) => {
    ctx.fillStyle = "#1f2937";
    ctx.fillRect(0, y, width, label);
    ctx.fillStyle = "#fff";
    ctx.font = "bold 20px sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillText(`Área ${index + 1} · página ${areas[index].page}`, 12, y + label / 2);
    y += label;
    const w = Math.min(width, image.naturalWidth);
    ctx.drawImage(image, 0, y, w, heights[index]);
    y += heights[index] + gap;
  });
  return canvas.toDataURL("image/jpeg", 0.88);
}
function areasText(areas) {
  return areas
    .map((area, index) => (area.text ? (areas.length > 1 ? `[Área ${index + 1} · p. ${area.page}]\n${area.text}` : area.text) : ""))
    .filter(Boolean)
    .join("\n\n");
}

// ---- Menú flotante de prompts ------------------------------------------------
// Aparece junto a un recorte (o desde el menú de selección) con preguntas
// preparadas según el tipo de documento.
const PROMPT_PRESETS = {
  paper: { label: "Artículo científico", actions: ["stepwise", "symbols", "importance", "assumptions"] },
  general: { label: "General", actions: ["explain", "summary", "terms", "translate"] },
};
let promptMenuContext = null;
function promptPreset() {
  const value = kv.getItem("paper.prompt-preset");
  return PROMPT_PRESETS[value] ? value : "paper";
}
function promptMenuHtml(context) {
  const preset = promptPreset();
  const count = context.kind === "image" ? context.areas.length : 0;
  const footer =
    context.kind === "image"
      ? `${count} ${count === 1 ? "área adjunta" : "áreas adjuntas"}`
      : `Selección · ${countWords(context.text)} palabras · p. ${context.page}`;
  return `<header class="pm-head">${iconSvg("sparkles")}<select class="pm-preset" data-prompt-preset aria-label="Tipo de documento">${Object.entries(PROMPT_PRESETS)
    .map(([id, value]) => `<option value="${id}" ${id === preset ? "selected" : ""}>${value.label}</option>`)
    .join("")}</select></header><div class="pm-list" role="menu">${PROMPT_PRESETS[preset].actions
    .map((action) => `<button type="button" role="menuitem" data-prompt-action="${action}">${escapeHtml(ASSISTANT_ACTIONS[action].menu)}</button>`)
    .join("")}</div><div class="pm-sep"></div><div class="pm-list" role="menu">${
    context.kind === "image" && count < MAX_CAPTURE_AREAS ? `<button type="button" role="menuitem" data-prompt-add>${iconSvg("plus")}<span>Añadir otra área</span></button>` : ""
  }${
    context.kind === "image" ? `<button type="button" role="menuitem" data-prompt-board>${iconSvg("board")}<span>Pegar en la pizarra</span></button>` : ""
  }<button type="button" role="menuitem" data-prompt-ask>${iconSvg("send")}<span>Preguntar otra cosa…</span></button></div><footer class="pm-foot">${escapeHtml(footer)}</footer>`;
}
function openPromptMenu(context, anchor, { below = false } = {}) {
  let menu = $("promptMenu");
  if (!menu) {
    menu = document.createElement("div");
    menu.id = "promptMenu";
    menu.className = "prompt-menu";
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", "Preguntar a la IA");
    document.body.append(menu);
    bindPromptMenu(menu);
  }
  promptMenuContext = context;
  menu.innerHTML = promptMenuHtml(context);
  menu.hidden = false;
  const width = menu.offsetWidth,
    height = menu.offsetHeight;
  // A la derecha de la zona; si no cabe, a la izquierda; si tampoco, debajo.
  let left = anchor.right + 10;
  let top = anchor.top;
  if (below) {
    left = Math.min(window.innerWidth - width - 8, anchor.left);
    top = anchor.bottom + height + 18 < window.innerHeight ? anchor.bottom + 8 : anchor.top - height - 8;
  } else if (left + width > window.innerWidth - 8) {
    left = anchor.left - width - 10;
    if (left < 8) {
      left = Math.min(window.innerWidth - width - 8, Math.max(8, anchor.left));
      top = anchor.bottom + height + 18 < window.innerHeight ? anchor.bottom + 10 : anchor.top - height - 10;
    }
  }
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, Math.min(window.innerHeight - height - 8, top))}px`;
  menu.querySelector("[data-prompt-action]")?.focus({ preventScroll: true });
}
function closePromptMenu() {
  const menu = $("promptMenu");
  if (menu) menu.hidden = true;
  promptMenuContext = null;
}
function bindPromptMenu(menu) {
  menu.addEventListener("change", (event) => {
    if (!event.target.matches("[data-prompt-preset]")) return;
    kv.setItem("paper.prompt-preset", event.target.value);
    menu.innerHTML = promptMenuHtml(promptMenuContext);
    renderAssistantDock();
  });
  menu.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    const context = promptMenuContext;
    if (!button || !context) return;
    closePromptMenu();
    if (button.dataset.promptAction) return runAssistantAction(button.dataset.promptAction, context);
    if (button.dataset.promptAdd !== undefined) return openCapture({ append: true });
    if (button.dataset.promptBoard !== undefined) return insertBoardImages(context.areas.map(areaBoardSource));
    if (button.dataset.promptAsk !== undefined) openAssistant({ context });
  });
  menu.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      closePromptMenu();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [...menu.querySelectorAll("button")];
    const index = items.indexOf(document.activeElement);
    items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  });
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!menu.hidden && !menu.contains(event.target)) closePromptMenu();
    },
    true,
  );
  $("viewer").addEventListener("scroll", () => !menu.hidden && closePromptMenu(), { passive: true });
}

const BUILTIN_AI_OPTIONS = {
  expectedInputs: [{ type: "text", languages: ["es"] }],
  expectedOutputs: [{ type: "text", languages: ["es"] }],
};
const BUILTIN_VISION_OPTIONS = {
  expectedInputs: [
    { type: "text", languages: ["es"] },
    { type: "image" },
  ],
  expectedOutputs: [{ type: "text", languages: ["es"] }],
  initialPrompts: [
    {
      role: "system",
      content:
        "Eres un asistente de lectura visual riguroso. Describe diagramas, texto, relaciones y detalles relevantes. Responde siempre en español y distingue claramente lo visible de tus inferencias.",
    },
  ],
};
function aiStatus(message) {
  const status = $("aiStatus");
  const raw = String(message || "");
  const percent = raw.match(/(\d{1,3})(?:\.\d+)?%/)?.[1];
  const loading = /fetching|loading|descarg|prepar|comprob|iniciando|pensando|analizando|cache/i.test(raw);
  let display = raw;
  if (/fetching param cache/i.test(raw))
    display = `Preparando el modelo local${percent ? ` · ${percent}%` : ""}`;
  else if (/loading model/i.test(raw))
    display = `Cargando el modelo local${percent ? ` · ${percent}%` : ""}`;
  if (!status) return;
  status.textContent = display;
  status.classList.toggle("is-loading", loading);
  status.style.setProperty("--ai-progress", `${Math.min(100, Number(percent || 0))}%`);
}
// ---- Asistente IA ------------------------------------------------------------
// Ventana de conversación con contexto explícito (selección, página, documento o
// recorte), acciones que se ejecutan al pulsarlas y límites de longitud por
// acción: un resumen nunca puede salir más largo que el texto que resume.
const ASSISTANT_ACTIONS = {
  summary: { label: "Resumir", done: "Resumen", menu: "Resúmelo" },
  explain: { label: "Explicar", done: "Explicación", menu: "Explícalo de forma sencilla" },
  keypoints: { label: "Ideas clave", done: "Ideas clave" },
  terms: { label: "Términos", done: "Términos", menu: "Define los términos clave" },
  questions: { label: "Preguntas", done: "Preguntas de estudio" },
  translate: { label: "Traducir", done: "Traducción", menu: "Tradúcelo" },
  stepwise: { label: "Paso a paso", done: "Explicación paso a paso", menu: "Explícalo con claridad y paso a paso" },
  symbols: { label: "Símbolos", done: "Definición y papel de cada símbolo", menu: "Define los símbolos y describe su papel" },
  importance: { label: "Importancia", done: "Papel en el argumento", menu: "¿Por qué es importante en el argumento del documento?" },
  assumptions: { label: "Supuestos", done: "Supuestos y consecuencias", menu: "¿En qué supuestos se basa y qué consecuencias tiene?" },
  describe: { label: "Describir", done: "Descripción" },
  transcribe: { label: "Transcribir", done: "Transcripción" },
  ask: { label: "Pregunta", done: "Respuesta" },
};
const ASSISTANT_TEXT_ACTIONS = ["summary", "explain", "keypoints", "terms", "questions", "translate"];
const ASSISTANT_IMAGE_ACTIONS = ["describe", "explain", "transcribe"];
// Acciones que necesitan ver el resto de la página para situar el fragmento.
const ASSISTANT_CONTEXT_ACTIONS = new Set(["ask", "stepwise", "symbols", "importance", "assumptions"]);
const ASSISTANT_SYSTEM =
  "Eres el asistente de lectura de Paper Reader. Respondes siempre en español (salvo que se pida traducir a otro idioma), con precisión y sin relleno. Usa solo la información del TEXTO proporcionado; si algo no aparece en él, dilo claramente. Escribe las fórmulas y los símbolos matemáticos en LaTeX, entre $…$ dentro de una frase o entre $$…$$ en su propia línea. No repitas el texto original ni estas instrucciones, y no empieces con frases como «Claro» o «El texto habla de».";
const READER_TEXT_SURFACES = "#textLayer, #facingTextLayer, #continuousView .textLayer, #reflowReader";
let assistantThread = [];
let assistantContext = { kind: "page" };
let assistantBusy = false;
let assistantAbort = null;
let assistantCapability = null;
let assistantRenderFrame = 0;
let lastReaderSelection = null;
const assistantImages = new Map();

function countWords(text) {
  return (String(text || "").match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) || []).length;
}
function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, Math.round(value)));
}
// Texto seleccionado en cualquier superficie de lectura: página, página
// enfrentada, scroll continuo o modo lectura.
function readerSelectionNow() {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const text = selection.toString().replace(/\s+/g, " ").trim();
  if (text.length < 2) return null;
  const elementOf = (node) => (node?.nodeType === 1 ? node : node?.parentElement);
  const anchor = elementOf(selection.anchorNode);
  const focus = elementOf(selection.focusNode);
  const surface = anchor?.closest?.(READER_TEXT_SURFACES);
  if (!surface || !focus?.closest?.(READER_TEXT_SURFACES)) return null;
  let page = currentPage;
  if (surface.id === "facingTextLayer") page = currentPage + 1;
  else {
    const holder = anchor.closest(".cont-page, .reflow-page");
    if (holder?.dataset.page) page = Number(holder.dataset.page) || currentPage;
  }
  return { text: text.slice(0, 12000), page, main: surface.id === "textLayer", rect: selection.getRangeAt(0).getBoundingClientRect() };
}
function rememberReaderSelection() {
  const selection = readerSelectionNow();
  if (selection) lastReaderSelection = { text: selection.text, page: selection.page, at: Date.now() };
  return selection;
}
// La selección actual o la última reciente (abrir la paleta o pulsar un botón
// puede colapsar la selección del documento antes de que la leamos).
function captureReaderSelection(maxAge = 30000) {
  const now = rememberReaderSelection();
  if (now) return { text: now.text, page: now.page };
  if (lastReaderSelection && Date.now() - lastReaderSelection.at < maxAge) return { text: lastReaderSelection.text, page: lastReaderSelection.page };
  return null;
}
function assistantStorageKey() {
  return currentBook ? key(currentBook.id, "assistant-thread") : "";
}
function saveAssistantThread() {
  const storageKey = assistantStorageKey();
  if (!storageKey) return;
  const stored = assistantThread
    .filter((message) => !message.pending && message.kind !== "consent")
    .slice(-40)
    .map(({ streaming, ...message }) => message);
  try {
    setJSON(storageKey, stored);
  } catch {}
}
function assistantLoadDocument() {
  assistantAbort?.abort();
  setAssistantUnread(false);
  documentContextIndex = null;
  documentContextIndexId = currentBook?.id || "";
  documentIndexLoading = null;
  assistantImages.clear();
  lastReaderSelection = null;
  assistantThread = currentBook ? getJSON(assistantStorageKey(), []).filter((message) => message?.role && (message.content || message.error)) : [];
  assistantContext = { kind: "page" };
  $("assistantInput").value = currentBook ? kv.getItem(key(currentBook.id, "assistant-draft")) || "" : "";
  autosizeAssistantInput();
  closePromptMenu();
  renderAreaMarks();
  if (!$("assistantPanel")?.hidden) renderAssistant();
}
function assistantContextLabel(context) {
  if (!context) return "";
  if (context.kind === "selection") return `Selección · p. ${context.page}`;
  if (context.kind === "image") return context.count > 1 ? `${context.count} recortes · p. ${context.pages || context.page}` : `Recorte · p. ${context.page}`;
  if (context.kind === "document") return "Todo el documento";
  return isTextBook(currentBook) ? "Documento" : `Página ${context.page || currentPage}`;
}
function setAssistantContext(context) {
  if (context.kind === "selection") {
    const selection = context.text ? context : captureReaderSelection();
    if (!selection?.text) {
      toast("Selecciona un fragmento del documento primero");
      return false;
    }
    assistantContext = { kind: "selection", text: selection.text, page: selection.page || currentPage };
  } else if (context.kind === "image") {
    const areas = context.areas || captureAreas();
    if (!areas.length) return false;
    assistantContext = { kind: "image", areas, page: areas[0].page };
  } else assistantContext = { kind: context.kind === "document" ? "document" : "page" };
  renderAreaMarks();
  renderAssistantDock();
  return true;
}
function setAssistantButton(active) {
  const button = $("captureBtn");
  if (!button) return;
  button.classList.toggle("assistant-on", active);
  button.setAttribute("aria-pressed", String(active));
}
async function refreshAssistantCapability() {
  const model = $("assistantModel");
  if (!model) return;
  model.dataset.state = "checking";
  model.querySelector("span").textContent = "Comprobando la IA…";
  const capability = await inspectAiCapability();
  assistantCapability = capability;
  const consented = webllmConsented();
  const profile = AI_PROFILES[webllmProfileKey()];
  const [state, text] =
    capability.kind === "builtin"
      ? capability.availability === "available"
        ? ["ready", "IA del navegador · lista"]
        : ["download", "IA del navegador · se preparará al usarla"]
      : capability.kind === "webllm"
        ? localAiEngine
          ? ["ready", `${profile.label} · listo`]
          : ["download", consented ? `${profile.label} · se cargará al usarlo` : `${profile.label} · requiere descarga (${profile.size})`]
        : capability.kind === "server"
          ? aiProfile() === "subscription"
            ? [aiServerConfig().model ? "ready" : "download", `Tu suscripción · ${aiServerConfig().model ? subscriptionModelName(aiServerConfig().model) : "sin conectar"}`]
            : ["ready", `Tu ordenador · ${aiServerConfig().model || "elige un modelo"}`]
          : ["off", "IA local no disponible"];
  model.dataset.state = state;
  model.querySelector("span").textContent = `${text} ▾`;
  model.title = capability.kind === "none" ? `${capability.reason} Pulsa para elegir otro motor.` : `Motor de IA (pulsa para cambiarlo). ${aiPrivacyNote()}`;
  if (!assistantThread.length) renderAssistantThread();
}
function applyAssistantGeometry() {
  const panel = $("assistantPanel");
  if (window.innerWidth <= 700 || dock.on) {
    panel.style.cssText = "";
    return;
  }
  const saved = getJSON("paper.assistant-window", null);
  const topbar = 56;
  const width = Math.min(window.innerWidth - 24, Math.max(340, saved?.width || 420));
  const height = Math.min(window.innerHeight - topbar - 24, Math.max(360, saved?.height || Math.min(720, window.innerHeight - topbar - 90)));
  const notesOpen = !$("notebookPanel").hidden;
  const left = Number.isFinite(saved?.left) ? saved.left : window.innerWidth - width - 16 - (notesOpen ? 396 : 0);
  const top = Number.isFinite(saved?.top) ? saved.top : topbar + 12;
  panel.style.width = `${width}px`;
  panel.style.height = panel.classList.contains("is-minimized") ? "" : `${height}px`;
  panel.style.left = `${Math.max(8, Math.min(window.innerWidth - Math.min(width, 200) - 8, left))}px`;
  panel.style.top = `${Math.max(8, Math.min(window.innerHeight - 52, top))}px`;
}
function saveAssistantGeometry() {
  const panel = $("assistantPanel");
  if (window.innerWidth <= 700 || panel.hidden || dock.on) return;
  const box = panel.getBoundingClientRect();
  const saved = getJSON("paper.assistant-window", {});
  setJSON("paper.assistant-window", {
    left: Math.round(box.left),
    top: Math.round(box.top),
    width: Math.round(box.width),
    height: panel.classList.contains("is-minimized") ? saved.height : Math.round(box.height),
  });
}
// Minimizado, el asistente queda como un cuadradito con el icono ✦ en la
// esquina; un punto avisa de que ha llegado una respuesta.
function setAssistantMinimized(minimized) {
  const panel = $("assistantPanel");
  panel.classList.toggle("is-minimized", minimized);
  document.body.classList.toggle("assistant-minimized", minimized);
  if (!minimized) panel.classList.remove("has-unread");
  setIcon("assistantMinimize", minimized ? "chevronUp" : "minus");
  $("assistantMinimize").title = minimized ? "Restaurar" : "Minimizar";
  panel.title = minimized ? "Abrir el asistente" : "";
  if (minimized) panel.tabIndex = 0;
  else panel.removeAttribute("tabindex");
  panel.setAttribute("aria-label", minimized ? "Asistente minimizado: pulsa para abrirlo" : "Asistente");
  if (!minimized) dock.tab = "assistant";
  syncDock();
  applyAssistantGeometry();
  applyBubbleSpot();
}
// ---- Burbuja del asistente ----
// Se arrastra a donde no estorbe: al soltarla se pega al lado más cercano y se
// queda ahí. Soltada sobre la ✕ que aparece abajo, se cierra.
const BUBBLE_SIZE = 52;
function bubbleArea() {
  const main = document.querySelector(".main").getBoundingClientRect();
  const toolbar = document.querySelector(".toolbar").getBoundingClientRect();
  return { left: Math.max(0, main.left) + 12, right: Math.min(window.innerWidth, main.right) - dockWidth() - BUBBLE_SIZE - 12, top: Math.max(0, toolbar.bottom) + 10, bottom: window.innerHeight - BUBBLE_SIZE - 14 };
}
function placeBubble(left, top) {
  const panel = $("assistantPanel");
  panel.style.setProperty("--bubble-x", `${Math.round(left)}px`);
  panel.style.setProperty("--bubble-y", `${Math.round(top)}px`);
}
function applyBubbleSpot() {
  const panel = $("assistantPanel");
  const spot = getJSON("paper.assistant-bubble", null);
  const moved = Boolean(spot) && panel.classList.contains("is-minimized");
  panel.classList.toggle("is-moved", moved);
  if (!moved) return;
  const area = bubbleArea();
  placeBubble(spot.side === "left" ? area.left : area.right, area.top + Math.max(0, Math.min(1, spot.y)) * Math.max(0, area.bottom - area.top));
}
function saveBubbleSpot(left, top) {
  const area = bubbleArea();
  setJSON("paper.assistant-bubble", { side: left < (area.left + area.right) / 2 ? "left" : "right", y: Math.max(0, Math.min(1, (top - area.top) / Math.max(1, area.bottom - area.top))) });
  applyBubbleSpot();
}
function bindBubble(panel) {
  const trash = document.createElement("div");
  trash.className = "bubble-trash";
  trash.hidden = true;
  trash.innerHTML = iconSvg("close");
  document.body.append(trash);
  let drag = null;
  let dragged = false;
  const overTrash = (event) => {
    const box = trash.getBoundingClientRect();
    return Math.hypot(event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2) < 56;
  };
  panel.addEventListener("pointerdown", (event) => {
    if (!panel.classList.contains("is-minimized") || event.button !== 0) return;
    const box = panel.getBoundingClientRect();
    dragged = false;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: box.left, top: box.top };
    panel.setPointerCapture(event.pointerId);
  });
  panel.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!dragged && Math.hypot(dx, dy) < 7) return;
    if (!dragged) {
      dragged = true;
      panel.classList.add("is-moved", "is-dragging");
      trash.hidden = false;
    }
    placeBubble(Math.max(4, Math.min(window.innerWidth - BUBBLE_SIZE - 4, drag.left + dx)), Math.max(4, Math.min(window.innerHeight - BUBBLE_SIZE - 4, drag.top + dy)));
    trash.classList.toggle("is-over", overTrash(event));
  });
  const end = (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const start = drag;
    drag = null;
    if (!dragged) {
      // Con el dedo se abre al levantarlo: tras un arrastre el navegador puede
      // no mandar el clic. Si llega después, no debe pulsar lo que haya debajo.
      if (event.type !== "pointerup" || event.pointerType === "mouse") return;
      const swallow = (click) => {
        click.preventDefault();
        click.stopPropagation();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, true), 350);
      setAssistantMinimized(false);
      return;
    }
    const close = event.type === "pointerup" && overTrash(event);
    panel.classList.remove("is-dragging");
    trash.classList.remove("is-over");
    trash.hidden = true;
    if (close) return closeAssistant();
    if (event.type === "pointercancel") return applyBubbleSpot();
    saveBubbleSpot(start.left + event.clientX - start.x, start.top + event.clientY - start.y);
  };
  panel.addEventListener("pointerup", end);
  panel.addEventListener("pointercancel", end);
  panel.addEventListener("keydown", (event) => {
    if (!panel.classList.contains("is-minimized") || !/^Arrow/.test(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const box = panel.getBoundingClientRect();
    const area = bubbleArea();
    const left = event.key === "ArrowLeft" ? area.left : event.key === "ArrowRight" ? area.right : box.left;
    saveBubbleSpot(left, box.top + (event.key === "ArrowUp" ? -40 : event.key === "ArrowDown" ? 40 : 0));
  });
  window.addEventListener("resize", () => applyBubbleSpot(), { passive: true });
  // El clic que llega al soltar un arrastre no la abre.
  return () => {
    const was = dragged;
    dragged = false;
    return was;
  };
}
// ---- Hojas inferiores del móvil ----
// La cabecera se arrastra: hacia abajo cierra, hacia arriba ocupa todo el alto.
function bindSheetDrag(panel, handle, close) {
  let drag = null;
  handle.classList.add("sheet-handle");
  handle.addEventListener("pointerdown", (event) => {
    if (window.innerWidth > 700 || panel.classList.contains("is-minimized") || event.target.closest("button, [role=button]")) return;
    drag = { id: event.pointerId, y: event.clientY, time: performance.now() };
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const dy = event.clientY - drag.y;
    panel.style.transition = "none";
    panel.style.transform = `translateY(${Math.round(dy > 0 ? dy : dy / 6)}px)`;
  });
  const end = (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const dy = event.clientY - drag.y;
    const speed = dy / Math.max(1, performance.now() - drag.time);
    drag = null;
    panel.style.transition = panel.style.transform = "";
    if (event.type === "pointercancel") return;
    const tall = panel.classList.contains("is-tall");
    if (dy < -36) panel.classList.add("is-tall");
    else if (tall && dy > 36 && dy < 260) panel.classList.remove("is-tall");
    else if (dy > 110 || (dy > 36 && speed > 0.6)) {
      panel.classList.remove("is-tall");
      close();
    }
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
}
function openAssistant(options = {}) {
  if (!currentBook) return toast("Abre un documento primero");
  const panel = $("assistantPanel");
  const wasHidden = panel.hidden;
  if (options.context) {
    if (!setAssistantContext(options.context)) return false;
  } else if (wasHidden) {
    const selection = captureReaderSelection(8000);
    if (selection) assistantContext = { kind: "selection", ...selection };
    else if (assistantContext.kind === "selection") assistantContext = { kind: "page" };
  }
  panel.hidden = false;
  if (panel.classList.contains("is-minimized")) setAssistantMinimized(false);
  if (wasHidden) dock.tab = "assistant";
  document.body.classList.add("assistant-open");
  setAssistantUnread(false);
  syncDock();
  if (wasHidden) applyAssistantGeometry();
  setAssistantButton(true);
  hideAnnotationActions();
  renderAssistant();
  if (wasHidden || !assistantCapability) refreshAssistantCapability();
  // En el móvil el teclado taparía media hoja: solo sale solo si se viene a
  // preguntar por algo concreto.
  const focus = options.focus ?? (!!options.context || window.innerWidth > 700);
  if (focus) requestAnimationFrame(() => $("assistantInput").focus({ preventScroll: true }));
  return true;
}
// Contraer el panel derecho no corta la respuesta a medias: sigue en segundo
// plano y un punto avisa cuando llega. La ventana flotante sí la detiene.
function closeAssistant() {
  if (!dock.on) assistantAbort?.abort();
  hideAssistantPanel();
  syncDock();
}
function setAssistantUnread(unread) {
  $("captureBtn").classList.toggle("has-unread", unread);
  $("dockTabAssistant").classList.toggle("has-unread", unread);
}
function hideAssistantPanel() {
  $("assistantPanel").hidden = true;
  document.body.classList.remove("assistant-open", "assistant-minimized");
  setAssistantButton(false);
}
function toggleAssistant() {
  $("assistantPanel").hidden ? openAssistant() : closeAssistant();
}
function syncAssistantPage() {
  const panel = $("assistantPanel");
  if (!panel || panel.hidden || assistantContext.kind !== "page") return;
  renderAssistantDock();
}
// -- Render -------------------------------------------------------------------
// ---- Fórmulas en las respuestas (KaTeX, cargado solo cuando hace falta) ----
const KATEX_BASE = esEscritorio()
  ? new URL("./vendor/katex/", import.meta.url).href
  : "https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/";
let katexLoading = null;
function loadKatex() {
  if (globalThis.katex) return Promise.resolve(globalThis.katex);
  katexLoading ||= new Promise((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = `${KATEX_BASE}katex.min.css`;
    document.head.append(link);
    const script = document.createElement("script");
    script.src = `${KATEX_BASE}katex.min.js`;
    script.onload = () => {
      resolve(globalThis.katex);
      renderAssistantThread();
    };
    script.onerror = () => reject(new Error("No se pudo cargar KaTeX"));
    document.head.append(script);
  }).catch((error) => {
    console.warn(error);
    return null;
  });
  return katexLoading;
}
function renderTex(tex, display) {
  if (globalThis.katex) {
    try {
      return globalThis.katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: "ignore", output: "htmlAndMathml" });
    } catch {}
  } else loadKatex();
  // Hasta que KaTeX llega (o sin conexión) se muestra el código LaTeX.
  return `<code class="as-tex${display ? " is-display" : ""}">${escapeHtml(tex)}</code>`;
}
// Aparta las fórmulas ($…$, $$…$$, \(…\), \[…\]) antes de aplicar el formato
// de texto, para que `*` o `_` dentro de ellas no se tomen como Markdown.
function extractMath(text) {
  const math = [];
  const put = (tex, display) => `\u0000${math.push({ tex: tex.trim(), display }) - 1}\u0000`;
  const source = String(text || "")
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => put(tex, true))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, tex) => put(tex, true))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, tex) => put(tex, false))
    .replace(/\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g, (_, tex) => put(tex, false));
  return { source, math };
}
function formatAiAnswer(text) {
  const { source, math } = extractMath(text);
  text = source;
  const inline = (value) =>
    escapeHtml(value)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, "$1<em>$2</em>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/[\[(](?:p\.|pág\.|página)\s*(\d{1,4})(?:\s*[-–,]\s*(\d{1,4}))?[\])]/gi, (match, first, second) => {
        const pages = [first, second].filter(Boolean);
        return pages.map((page) => `<button type="button" class="as-cite" data-page="${page}" title="Ir a la página ${page}">p. ${page}</button>`).join("");
      });
  let html = "";
  let list = "";
  const closeList = () => {
    if (list) html += `</${list}>`;
    list = "";
  };
  for (const raw of String(text || "").split("\n")) {
    const line = raw.trim();
    if (!line) {
      closeList();
      continue;
    }
    const qa = line.match(/^(?:\d+[.)]\s*)?P\s*:\s*(.+?)\s*\|\|\s*R\s*:\s*(.+)$/i);
    if (qa) {
      closeList();
      html += `<div class="as-qa"><strong>${inline(qa[1])}</strong><p>${inline(qa[2])}</p></div>`;
      continue;
    }
    if (/^#{1,4}\s+/.test(line)) {
      closeList();
      html += `<h4>${inline(line.replace(/^#{1,4}\s+/, ""))}</h4>`;
      continue;
    }
    const bullet = line.match(/^(?:[-*•]|(\d+)[.)])\s+(.*)$/);
    if (bullet) {
      const kind = bullet[1] ? "ol" : "ul";
      if (list !== kind) {
        closeList();
        html += `<${kind}>`;
        list = kind;
      }
      html += `<li>${inline(bullet[2])}</li>`;
      continue;
    }
    closeList();
    html += `<p>${inline(line)}</p>`;
  }
  closeList();
  return math.length ? html.replace(/\u0000(\d+)\u0000/g, (_, index) => renderTex(math[index].tex, math[index].display)) : html;
}
function renderAssistant() {
  renderAssistantThread();
  renderAssistantDock();
}
function assistantActionsFor(context) {
  const paper = promptPreset() === "paper";
  if (context.kind === "image") return paper ? [...PROMPT_PRESETS.paper.actions, "transcribe"] : ASSISTANT_IMAGE_ACTIONS;
  if (context.kind === "selection" && paper) return [...PROMPT_PRESETS.paper.actions, "summary", "translate"];
  return ASSISTANT_TEXT_ACTIONS;
}
function renderAssistantDock() {
  const panel = $("assistantPanel");
  if (!panel || panel.hidden) return;
  const context = assistantContext;
  const selection = context.kind === "selection" ? context : captureReaderSelection(8000);
  const isMarkdown = isTextBook(currentBook);
  const scopes = [
    { kind: "selection", label: "Selección", disabled: !selection },
    { kind: "page", label: isMarkdown ? "Documento" : `Página ${currentPage}` },
    ...(isMarkdown ? [] : [{ kind: "document", label: "Todo el PDF" }]),
    ...(context.kind === "image" ? [{ kind: "image", label: context.areas.length > 1 ? `Recortes (${context.areas.length})` : "Recorte" }] : []),
  ];
  const quote =
    context.kind === "selection"
      ? `<div class="as-quote"><span>“${escapeHtml(context.text.length > 220 ? `${context.text.slice(0, 220)}…` : context.text)}”</span><small>${countWords(context.text)} palabras · p. ${context.page}</small><button type="button" class="as-quote-clear" data-assistant-clear title="Quitar la selección" aria-label="Quitar la selección">${iconSvg("close")}</button></div>`
      : context.kind === "image"
        ? `<div class="as-quote as-quote-image"><div class="as-areas">${context.areas
            .map(
              (area, index) =>
                `<figure><img src="${area.image}" alt="Área ${index + 1} del PDF"><figcaption>${index + 1} · p. ${area.page}</figcaption><button type="button" class="as-area-remove" data-area-remove="${escapeHtml(area.id)}" title="Quitar esta área" aria-label="Quitar el área ${index + 1}">${iconSvg("close")}</button></figure>`,
            )
            .join("")}${
            context.areas.length < MAX_CAPTURE_AREAS ? `<button type="button" class="as-area-add" data-area-add title="Añadir otra área" aria-label="Añadir otra área">${iconSvg("plus")}</button>` : ""
          }</div><small>${context.areas.length} ${context.areas.length === 1 ? "área adjunta" : "áreas adjuntas"}</small><button type="button" class="as-quote-clear" data-assistant-clear title="Quitar los recortes" aria-label="Quitar los recortes">${iconSvg("close")}</button></div>`
        : "";
  $("assistantContext").innerHTML = `<div class="as-scope" role="radiogroup" aria-label="Sobre qué preguntar">${scopes
    .map((scope) => `<button type="button" role="radio" data-assistant-scope="${scope.kind}" aria-checked="${scope.kind === context.kind}" ${scope.disabled ? "disabled title=\"Selecciona texto en el documento\"" : ""}>${scope.label}</button>`)
    .join("")}${pdfDoc ? `<button type="button" class="as-crop" data-assistant-crop title="Recortar una zona del PDF (imagen, tabla, fórmula…)" aria-label="Recortar una zona del PDF">${iconSvg("crop")}</button>` : ""}</div>${quote}`;
  $("assistantActions").innerHTML = assistantActionsFor(context)
    .map((action) => `<button type="button" class="as-chip" data-assistant-action="${action}" ${assistantBusy ? "disabled" : ""}>${ASSISTANT_ACTIONS[action].label}</button>`)
    .join("");
  const placeholders = {
    selection: "Pregunta sobre la selección…",
    page: isMarkdown ? "Pregunta sobre el documento…" : `Pregunta sobre la página ${currentPage}…`,
    document: "Pregunta sobre todo el documento…",
    image: "Pregunta sobre el recorte…",
  };
  $("assistantInput").placeholder = placeholders[context.kind];
  const send = $("assistantSend");
  send.classList.toggle("is-stop", assistantBusy);
  setIcon(send, assistantBusy ? "square" : "send");
  send.title = assistantBusy ? "Detener (Esc)" : "Enviar (Enter)";
  send.setAttribute("aria-label", send.title);
}
function assistantEmptyHtml() {
  const capability = assistantCapability;
  const unavailable = capability?.kind === "none";
  return `<div class="as-empty"><div class="as-empty-mark">${iconSvg("sparkles")}</div><strong>Tu asistente de lectura</strong><p>${pdfDoc && !isTextBook(currentBook) ? "Elige sobre qué trabajar —una <b>selección</b>, la <b>página</b> o <b>todo el documento</b>— y pulsa una acción o escribe una pregunta." : "Elige sobre qué trabajar —una <b>selección</b> o <b>todo el documento</b>— y pulsa una acción o escribe una pregunta."}</p><ul><li><b>Selecciona texto</b> en el documento y usa los botones que aparecen junto a él.</li><li>Las respuestas citan las páginas: pulsa <span class="as-cite">p. 4</span> para ir allí.</li><li>${aiPrivacyNote()}</li></ul>${
    unavailable ? `<div class="as-warning"><strong>IA local no disponible</strong><p>${escapeHtml(capability.reason)}</p><p>Funciona en Chrome o Edge actualizados (IA integrada o WebGPU).</p></div>` : ""
  }</div>`;
}
function assistantMessageHtml(message, index) {
  if (message.role === "user") {
    const action = message.action && message.action !== "ask" ? ASSISTANT_ACTIONS[message.action]?.label : "";
    const quote = message.context?.quote ? `<blockquote>“${escapeHtml(message.context.quote)}”</blockquote>` : "";
    return `<article class="as-msg as-user" data-index="${index}"><div class="as-bubble">${action ? `<b class="as-action-tag">${action}</b>` : ""}${message.content && message.action === "ask" ? `<p>${escapeHtml(message.content)}</p>` : ""}<small>${escapeHtml(assistantContextLabel(message.context))}</small>${quote}</div></article>`;
  }
  if (message.kind === "consent") {
    return `<article class="as-msg as-bot as-consent" data-index="${index}"><div class="as-card"><strong>${message.vision ? "Descargar el modelo visual" : "Descargar el modelo de IA local"}</strong><p>${
      message.vision
        ? "Tu navegador no trae IA con visión. Para analizar recortes se descarga una vez un modelo de unos 4 GB que funciona con tu GPU."
        : `Para usar el asistente se descarga una vez el modelo «${AI_PROFILES[webllmProfileKey()].label}» (unos ${AI_PROFILES[webllmProfileKey()].size}), que funciona con tu GPU (WebGPU). Puedes elegir otro más ligero o más capaz en el motor de IA (pulsa el indicador bajo «Asistente»).`
    } Queda guardado en este dispositivo y el documento nunca se envía a ningún servidor.</p><div class="as-card-actions"><button type="button" class="btn primary" data-assistant-consent="${index}">Descargar y continuar</button><button type="button" class="btn" data-assistant-dismiss="${index}">Ahora no</button></div></div></article>`;
  }
  if (message.error) {
    return `<article class="as-msg as-bot as-error" data-index="${index}"><div class="as-card"><strong>No se pudo completar</strong><p>${escapeHtml(message.error)}</p>${message.request ? `<div class="as-card-actions"><button type="button" class="btn" data-assistant-retry="${index}">Reintentar</button></div>` : ""}</div></article>`;
  }
  const body = message.content ? formatAiAnswer(message.content) : "";
  const typing = message.pending && !message.content ? `<div class="as-typing"><i></i><i></i><i></i><span>${escapeHtml(message.phase || "Pensando…")}</span></div>` : "";
  const label = ASSISTANT_ACTIONS[message.action]?.done || "Respuesta";
  const sources = message.sources?.length
    ? `<div class="as-sources"><span>Fuentes</span>${message.sources.map((page) => `<button type="button" class="as-cite" data-page="${page}">p. ${page}</button>`).join("")}</div>`
    : "";
  const canRegenerate = message.request && (message.request.context.kind !== "image" || assistantImages.has(message.id));
  const tools = message.pending
    ? ""
    : `<footer class="as-tools">${message.meta ? `<span class="as-meta">${escapeHtml(message.meta)}</span>` : ""}<div>${
        message.action === "questions" ? `<button type="button" data-assistant-cards="${index}" title="Crear tarjetas de estudio">${iconSvg("check")}<span>Tarjetas</span></button>` : ""
      }<button type="button" data-assistant-copy="${index}" title="Copiar">${iconSvg("copy")}</button><button type="button" data-assistant-note="${index}" title="Guardar en las notas de la página">${iconSvg("sticky")}</button>${
        canRegenerate ? `<button type="button" data-assistant-retry="${index}" title="Generar de nuevo">${iconSvg("rotate")}</button>` : ""
      }</div></footer>`;
  return `<article class="as-msg as-bot${message.pending ? " is-pending" : ""}" data-index="${index}"><header><span>${iconSvg("sparkles")}${label}</span></header><div class="as-answer">${body}${typing}</div>${sources}${tools}</article>`;
}
function renderAssistantThread() {
  const thread = $("assistantThread");
  if (!thread || $("assistantPanel").hidden) return;
  const nearBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
  thread.innerHTML = assistantThread.length ? assistantThread.map(assistantMessageHtml).join("") : assistantEmptyHtml();
  if (nearBottom || assistantBusy) thread.scrollTop = thread.scrollHeight;
}
function renderAssistantMessage(index) {
  cancelAnimationFrame(assistantRenderFrame);
  assistantRenderFrame = requestAnimationFrame(() => {
    const thread = $("assistantThread");
    const node = thread?.querySelector(`.as-msg[data-index="${index}"]`);
    if (!node) return renderAssistantThread();
    const nearBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 120;
    node.outerHTML = assistantMessageHtml(assistantThread[index], index);
    if (nearBottom) thread.scrollTop = thread.scrollHeight;
  });
}
// -- Contexto y prompts -------------------------------------------------------
async function assistantPageText(pageNumber) {
  if (currentBook?.kind === "html") ensureHtmlReadable();
  if (isTextBook(currentBook)) return String(markdownContent || "");
  if (!pdfDoc) return "";
  return getPagePlainText(pageNumber);
}
// Fragmentos repartidos por todo el documento, para resumir o estudiar el PDF
// completo sin superar la ventana de contexto de un modelo local.
function sampleDocumentChunks(chunks, budget = 8000) {
  if (!chunks.length) return [];
  const perChunk = Math.max(400, Math.floor(budget / Math.min(chunks.length, Math.max(12, Math.floor(budget / 1400)))));
  const count = Math.max(1, Math.min(chunks.length, Math.floor(budget / perChunk)));
  const picked = [];
  for (let index = 0; index < count; index++) picked.push(chunks[Math.floor((index * chunks.length) / count)]);
  return [...new Set(picked)].map((chunk) => ({ ...chunk, content: chunk.content.slice(0, perChunk) }));
}
async function assistantSourceText(context, action, question, signal) {
  if (context.kind === "selection" || context.kind === "image") {
    let extra = "";
    if (ASSISTANT_CONTEXT_ACTIONS.has(action)) {
      const page = (await assistantPageText(context.page).catch(() => "")).replace(/\s+/g, " ");
      if (page.length > context.text.length + 40) extra = page.slice(0, action === "importance" || action === "assumptions" ? 3000 : 1800);
    }
    const label = context.kind === "image" ? `texto extraído del recorte de la página ${context.pages || context.page}; la notación matemática puede estar incompleta` : `selección de la página ${context.page}`;
    return { text: context.text, extra, pages: String(context.pages || context.page).split(", ").map(Number), label };
  }
  if (context.kind === "page") {
    const page = isTextBook(currentBook) ? 1 : context.page;
    const text = (await assistantPageText(page)).trim().slice(0, 7000);
    return { text, pages: isTextBook(currentBook) ? [] : [page], label: isTextBook(currentBook) ? "documento" : `página ${page}` };
  }
  const chunks = await ensureDocumentContextIndex(signal);
  // Los modelos de la suscripción leen mucho más texto que los del navegador.
  const large = aiProfile() === "subscription";
  const room = large ? 60_000 : 8000;
  if (action === "ask") {
    const ranked = rankAiChunks(chunks, question);
    const chosen = (ranked.filter((chunk) => chunk.score > 0.5).length ? ranked.filter((chunk) => chunk.score > 0.5) : ranked).slice(0, large ? 45 : 6);
    const text = chosen.map((chunk) => `[p. ${chunk.page}]\n${chunk.content}`).join("\n\n").slice(0, room);
    return { text, pages: [...new Set(chosen.map((chunk) => chunk.page))].sort((a, b) => a - b), label: "fragmentos más relevantes del documento", cited: true };
  }
  const sample = sampleDocumentChunks(chunks, room);
  const text = sample.map((chunk) => `[p. ${chunk.page}]\n${chunk.content}`).join("\n\n");
  return { text, pages: [], label: "fragmentos repartidos por todo el documento", cited: true, sampled: true };
}
// Instrucción, límite de palabras y tokens para cada acción. El límite se pide
// al modelo y además se hace cumplir al recibir la respuesta.
function assistantPlan(action, words, source, question) {
  const doc = source.sampled;
  const cite = source.cited ? " Cita las páginas entre corchetes, por ejemplo [p. 3]." : "";
  let limit;
  let task;
  switch (action) {
    case "summary":
      limit = doc ? 220 : clampNumber(words * 0.3, 15, 170);
      task = `Resume el TEXTO en ${limit} palabras como máximo (el original tiene ${words}). ${
        limit <= 45 ? "Hazlo en una o dos frases." : "Usa un párrafo breve o, si ayuda, hasta 5 viñetas."
      } Conserva solo lo esencial y no añadas información externa ni opiniones.${doc ? " Los fragmentos proceden de distintas partes del documento: da una visión general." : ""}${cite}`;
      break;
    case "explain":
      limit = clampNumber(Math.max(words, 90), 90, 230);
      task = `Explica el TEXTO a alguien que lo lee por primera vez: qué quiere decir y por qué importa. Usa lenguaje sencillo y, si ayuda, un ejemplo breve. Máximo ${limit} palabras.${cite}`;
      break;
    case "keypoints": {
      const count = doc ? 6 : words < 120 ? 3 : words < 400 ? 4 : 5;
      limit = count * 24;
      task = `Enumera las ${count} ideas clave del TEXTO como viñetas que empiecen por «- », una frase corta cada una (máximo 20 palabras). No escribas nada más.${cite}`;
      break;
    }
    case "terms":
      limit = 190;
      task = `Extrae hasta 6 términos o conceptos importantes del TEXTO y defínelos según el propio texto. Formato por línea: «- **Término**: definición breve». Si no hay términos técnicos, dilo en una frase.${cite}`;
      break;
    case "questions": {
      const count = doc ? 5 : words < 150 ? 2 : 3;
      limit = count * 60;
      task = `Crea ${count} preguntas de estudio sobre el TEXTO con su respuesta breve y correcta. Escribe una por línea con este formato exacto: «P: pregunta || R: respuesta». No escribas nada más.`;
      break;
    }
    case "translate":
      limit = clampNumber(words * 1.5 + 20, 30, 1400);
      task = "Traduce el TEXTO al español. Si ya está en español, tradúcelo al inglés. Devuelve solo la traducción, conservando párrafos y listas, sin comentarios.";
      break;
    case "stepwise":
      limit = 300;
      task = `Explica el TEXTO con claridad y paso a paso: divide la explicación en pasos numerados («1. …»), justifica cada uno y termina con una frase de síntesis. Máximo ${limit} palabras.${cite}`;
      break;
    case "symbols":
      limit = 260;
      task = `Define cada símbolo o notación que aparece en el TEXTO y describe su papel. Una línea por símbolo con el formato «- $símbolo$: qué es · papel que cumple». Termina con una frase sobre qué expresa el conjunto. Máximo ${limit} palabras.`;
      break;
    case "importance":
      limit = 210;
      task = `Explica por qué el TEXTO es importante en el argumento del documento: qué papel cumple (definición, teorema, resultado principal, paso de una demostración…), en qué se apoya y qué permite hacer después. Usa el CONTEXTO ADICIONAL para situarlo. Máximo ${limit} palabras.${cite}`;
      break;
    case "assumptions":
      limit = 260;
      task = `Identifica en qué supuestos o hipótesis se basa el TEXTO (explícitos o implícitos) y qué consecuencias tiene. Usa dos apartados con los títulos «### Supuestos» y «### Consecuencias», con viñetas. Máximo ${limit} palabras.${cite}`;
      break;
    default:
      limit = /detall|extens|profund|todo|complet/i.test(question) ? 380 : 190;
      task = `Responde a la PREGUNTA usando el TEXTO. Empieza directamente por la respuesta, sé concreto y usa como máximo unas ${limit} palabras. Si la respuesta no está en el texto, dilo.${cite}`;
  }
  return { limit, hardLimit: Math.ceil(limit * 1.2) + 6, maxTokens: Math.min(1600, Math.ceil(limit * 2.1) + 60), task };
}
function assistantHistory() {
  const pairs = [];
  for (let index = assistantThread.length - 1; index > 0 && pairs.length < 2; index--) {
    const answer = assistantThread[index];
    const asked = assistantThread[index - 1];
    if (answer.role === "assistant" && answer.content && !answer.pending && asked.role === "user" && asked.action === "ask") {
      pairs.unshift(`Usuario: ${asked.content}\nAsistente: ${answer.content.slice(0, 600)}`);
      index--;
    }
  }
  return pairs.join("\n\n");
}
// Recorta al final de la última frase completa dentro del límite.
function trimToWords(text, limit) {
  const tokens = String(text).split(/(\s+)/);
  let words = 0;
  let cut = "";
  for (const token of tokens) {
    if (/\S/.test(token) && ++words > limit) break;
    cut += token;
  }
  const sentenceEnd = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(".\n"), cut.lastIndexOf("\n- "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  if (sentenceEnd > cut.length * 0.5) return cut.slice(0, sentenceEnd + 1).trim();
  return `${cut.trim().replace(/[,;:]$/, "")}…`;
}
// -- Motores ------------------------------------------------------------------
function consentError(vision = false) {
  const error = new Error("Se necesita permiso para descargar el modelo local.");
  error.name = "ConsentRequired";
  error.vision = vision;
  return error;
}
async function streamLocalText({ prompt, maxTokens, signal, onToken }) {
  const capability = await inspectAiCapability();
  if (capability.kind === "none") throw new Error(capability.reason);
  onToken = withoutThinking(onToken);
  if (capability.kind === "server") {
    return streamServerChat({
      model: aiServerConfig().model,
      messages: [
        { role: "system", content: ASSISTANT_SYSTEM },
        { role: "user", content: prompt },
      ],
      maxTokens,
      signal,
      onToken,
    });
  }
  if (capability.kind === "builtin") {
    const base = await getBuiltInAi();
    if (!base) throw new Error("La IA integrada no está disponible.");
    // Cada petición usa una copia limpia: si no, el historial se acumula en la
    // sesión y las respuestas se contaminan con las anteriores.
    const session = base.clone ? await base.clone({ signal }) : base;
    try {
      let previous = "";
      for await (const chunk of session.promptStreaming(`${ASSISTANT_SYSTEM}\n\n${prompt}`, { signal })) {
        const value = String(chunk || "");
        const delta = previous && value.startsWith(previous) ? value.slice(previous.length) : value;
        previous = value.startsWith(previous) ? value : `${previous}${value}`;
        if (delta) onToken(delta);
      }
    } finally {
      if (session !== base) session.destroy?.();
    }
    return;
  }
  if (!localAiEngine && !webllmConsented()) throw consentError(false);
  const engine = await getWebLlmAi();
  aiStatus("");
  const stream = await engine.chat.completions.create({
    messages: [
      { role: "system", content: ASSISTANT_SYSTEM },
      { role: "user", content: prompt },
    ],
    temperature: 0.2,
    max_tokens: maxTokens,
    stream: true,
    // Qwen3 razona en voz alta antes de responder; aquí solo interesa la respuesta.
    extra_body: { enable_thinking: false },
  });
  for await (const chunk of stream) {
    if (signal.aborted) {
      engine.interruptGenerate?.();
      throw new DOMException("Detenido", "AbortError");
    }
    const delta = chunk.choices?.[0]?.delta?.content || "";
    if (delta) onToken(delta);
  }
}
async function streamLocalVision({ prompt, image, signal, onToken, maxTokens = 500 }) {
  const vision = await inspectVisionCapability();
  if (!vision.ok) throw new Error(vision.reason);
  if (vision.kind === "server") {
    return streamServerChat({
      model: aiServerConfig().visionModel,
      messages: [
        { role: "system", content: "Eres un asistente de lectura visual riguroso. Responde siempre en español y distingue lo visible de tus inferencias." },
        { role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: image } }] },
      ],
      maxTokens,
      signal,
      onToken: withoutThinking(onToken),
    });
  }
  if (vision.kind === "builtin") {
    try {
      const base = await getBuiltInVisionAi();
      const session = base.clone ? await base.clone({ signal }) : base;
      const blob = await fetch(image).then((response) => response.blob());
      try {
        let previous = "";
        const input = [{ role: "user", content: [{ type: "text", value: prompt }, { type: "image", value: blob }] }];
        for await (const chunk of session.promptStreaming(input, { signal })) {
          const value = String(chunk || "");
          const delta = previous && value.startsWith(previous) ? value.slice(previous.length) : value;
          previous = value.startsWith(previous) ? value : `${previous}${value}`;
          if (delta) onToken(delta);
        }
      } finally {
        if (session !== base) session.destroy?.();
      }
      return;
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      builtInVisionSession = null;
      console.warn("La visión integrada falló; se intenta WebGPU", error);
    }
  }
  if (!visionAiEngine && kv.getItem("paper.ai-vision-consent") !== "1") throw consentError(true);
  const engine = await getVisionAi();
  const stream = await engine.chat.completions.create({
    messages: [
      { role: "system", content: "Eres un asistente de lectura visual riguroso. Responde siempre en español y distingue lo visible de tus inferencias." },
      { role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: image } }] },
    ],
    temperature: 0.2,
    max_tokens: maxTokens,
    stream: true,
  });
  for await (const chunk of stream) {
    if (signal.aborted) {
      engine.interruptGenerate?.();
      throw new DOMException("Detenido", "AbortError");
    }
    const delta = chunk.choices?.[0]?.delta?.content || "";
    if (delta) onToken(delta);
  }
}
// Instrucción para el modelo visual. El texto de la capa de texto del PDF se
// añade como apoyo: ayuda a leer bien los símbolos que la imagen deja dudosos.
function visionPrompt(action, question, context, pageText = "") {
  const count = context.count || 1;
  const intro =
    count > 1
      ? `La imagen contiene ${count} recortes numerados de un documento (Área 1 a Área ${count}); tenlos en cuenta todos y di a qué área te refieres.`
      : "La imagen es un recorte de un documento (una fórmula, tabla, figura o párrafo).";
  const math = " Escribe las fórmulas y los símbolos en LaTeX entre $…$.";
  const tasks = {
    describe: "Describe con precisión lo que muestra: tipo de contenido (gráfico, tabla, diagrama, fórmula, texto…), elementos principales y lo que comunica. Máximo 160 palabras.",
    explain: "Explica qué significa su contenido y por qué es relevante, con lenguaje sencillo. Máximo 180 palabras." + math,
    transcribe: "Transcribe fielmente el texto visible, respetando líneas y listas; las fórmulas, en LaTeX entre $…$ o $$…$$. No añadas comentarios.",
    stepwise: "Explícalo con claridad y paso a paso: pasos numerados, cada uno con su justificación, y una frase final de síntesis. Máximo 260 palabras." + math,
    symbols: "Define cada símbolo o notación que aparece y describe su papel. Una línea por símbolo con el formato «- $símbolo$: qué es · papel que cumple». Termina con una frase sobre qué expresa el conjunto. Máximo 240 palabras.",
    importance: "Explica por qué es importante en el argumento del documento: qué papel cumple (definición, teorema, fórmula clave, paso de una demostración…), en qué se apoya y qué permite deducir después. Máximo 200 palabras." + math,
    assumptions: "Indica en qué supuestos o hipótesis se basa, explícitos o implícitos, y qué consecuencias tiene. Usa dos apartados con los títulos «### Supuestos» y «### Consecuencias» y viñetas. Máximo 240 palabras." + math,
    ask: `Responde a esta pregunta de forma concreta (máximo 200 palabras): ${question}` + math,
  };
  return [
    intro,
    tasks[action] || tasks.describe,
    context.text ? `Texto extraído del PDF en esa zona (la notación puede faltar o salir desordenada; úsalo solo como apoyo):\n"""\n${context.text.slice(0, 1500)}\n"""` : "",
    pageText ? `Contexto de la página (para situar el recorte en el argumento):\n"""\n${pageText}\n"""` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
// -- Envío --------------------------------------------------------------------
function assistantRequestFromContext(action, question) {
  const context = assistantContext;
  if (context.kind === "selection") return { action, question, context: { kind: "selection", text: context.text, page: context.page } };
  if (context.kind === "image") {
    const pages = [...new Set(context.areas.map((area) => area.page))];
    return { action, question, areas: context.areas, context: { kind: "image", page: pages[0], pages: pages.join(", "), count: context.areas.length, text: areasText(context.areas) } };
  }
  if (context.kind === "document") return { action, question, context: { kind: "document" } };
  return { action, question, context: { kind: "page", page: isTextBook(currentBook) ? 1 : currentPage } };
}
async function runAssistantAction(action, context) {
  if (!openAssistant({ context, focus: false })) return;
  await sendAssistant({ action });
}
async function sendAssistant({ action = "ask", question = "", request = null } = {}) {
  let stopped = false;
  if (!currentBook || assistantBusy) return;
  request = request || assistantRequestFromContext(action, question.trim());
  action = request.action;
  question = (request.question || "").trim();
  if (action === "ask" && !question) return;
  const context = request.context;
  let image = "";
  if (context.kind === "image") {
    try {
      image = request.image || (request.areas?.length ? await composeAreaImage(request.areas) : "");
    } catch {}
    if (!image) return toast("El recorte ya no está disponible; vuelve a recortar la zona");
  }
  const quote = context.kind === "selection" ? (context.text.length > 180 ? `${context.text.slice(0, 180)}…` : context.text) : "";
  assistantThread.push({ role: "user", action, content: action === "ask" ? question : ASSISTANT_ACTIONS[action].label, context: { kind: context.kind, page: context.page, pages: context.pages, count: context.count, quote }, createdAt: Date.now() });
  const message = { id: crypto.randomUUID?.() || `${Date.now()}`, role: "assistant", action, content: "", pending: true, phase: "Preparando…", sources: [], request: { action, question, context }, createdAt: Date.now() };
  if (image) assistantImages.set(message.id, image);
  assistantThread.push(message);
  const index = assistantThread.length - 1;
  assistantBusy = true;
  assistantAbort = new AbortController();
  const signal = assistantAbort.signal;
  renderAssistant();
  const phase = (text) => {
    message.phase = text;
    if (!message.content) renderAssistantMessage(index);
  };
  let trimmed = false;
  let inputWords = 0;
  try {
    let plan;
    // Sin modelo visual, un recorte con texto extraíble se trabaja como texto.
    let useVision = context.kind === "image";
    if (useVision && countWords(context.text) >= 4) {
      const vision = await inspectVisionCapability().catch(() => ({ ok: false }));
      if (!vision.ok) useVision = false;
    }
    if (useVision) {
      const pageText = ASSISTANT_CONTEXT_ACTIONS.has(action) ? (await assistantPageText(context.page).catch(() => "")).replace(/\s+/g, " ").slice(0, 1200) : "";
      plan = { hardLimit: action === "transcribe" ? 900 : ["stepwise", "symbols", "assumptions"].includes(action) ? 330 : 260 };
      message.sources = String(context.pages || context.page).split(", ").map(Number);
      phase(context.count > 1 ? "Analizando los recortes…" : "Analizando el recorte…");
      await streamLocalVision({
        prompt: visionPrompt(action, question, context, pageText),
        image,
        signal,
        maxTokens: action === "transcribe" ? 1200 : 700,
        onToken: (delta) => {
          message.content += delta;
          renderAssistantMessage(index);
        },
      });
    } else {
      phase(context.kind === "document" ? "Leyendo el documento…" : "Leyendo el texto…");
      const source = await assistantSourceText(context, action, question, signal);
      inputWords = countWords(source.text);
      if (!inputWords) {
        message.content =
          context.kind === "selection"
            ? "La selección no contiene texto suficiente para trabajar con ella."
            : "Esta página no tiene texto extraíble: puede ser una imagen escaneada. Usa **Recortar** (el icono junto a los ámbitos) para analizar una zona como imagen.";
        message.local = true;
        return;
      }
      if (action === "summary" && inputWords < 30) {
        message.content = `El texto ya es muy breve (${inputWords} palabras), así que no tiene sentido resumirlo. Prueba **Explicar** si quieres entenderlo mejor.`;
        message.local = true;
        return;
      }
      plan = assistantPlan(action, inputWords, source, question);
      message.sources = source.pages;
      const history = action === "ask" ? assistantHistory() : "";
      const prompt = [
        `INSTRUCCIÓN: ${plan.task}`,
        `TEXTO (${source.label}):\n"""\n${source.text}\n"""`,
        source.extra ? `CONTEXTO ADICIONAL (resto de la página; úsalo solo si hace falta para entender el fragmento):\n"""\n${source.extra}\n"""` : "",
        history ? `CONVERSACIÓN PREVIA:\n${history}` : "",
        action === "ask" ? `PREGUNTA: ${question}` : "",
        "RESPUESTA:",
      ]
        .filter(Boolean)
        .join("\n\n");
      phase("Pensando…");
      const local = new AbortController();
      const stop = () => local.abort();
      signal.addEventListener("abort", stop, { once: true });
      try {
        await streamLocalText({
          prompt,
          maxTokens: plan.maxTokens,
          signal: local.signal,
          onToken: (delta) => {
            message.content += delta;
            if (countWords(message.content) > plan.hardLimit) {
              trimmed = true;
              local.abort();
            }
            renderAssistantMessage(index);
          },
        });
      } catch (error) {
        if (!(trimmed && error?.name === "AbortError")) throw error;
      } finally {
        signal.removeEventListener("abort", stop);
      }
    }
    message.content = message.content.trim().replace(/^(?:RESPUESTA|Respuesta)\s*:\s*/, "");
    if (trimmed || (plan?.hardLimit && countWords(message.content) > plan.hardLimit)) {
      message.content = trimToWords(message.content, plan.limit || plan.hardLimit);
      trimmed = true;
    }
    if (!message.content) throw new Error("El modelo no devolvió ninguna respuesta. Inténtalo de nuevo.");
    const outWords = countWords(message.content);
    if (action === "summary" && inputWords) message.meta = `${inputWords} → ${outWords} palabras`;
    else if (trimmed) message.meta = "Acortada para respetar la longitud";
  } catch (error) {
    if (error?.name === "ConsentRequired") {
      assistantThread[index] = { role: "assistant", kind: "consent", vision: error.vision, request: message.request, imageId: message.id };
      return;
    }
    if (error?.name === "AbortError") {
      stopped = true;
      if (message.content.trim()) {
        message.content = message.content.trim();
        message.meta = "Detenida";
      } else assistantThread.splice(index - 1, 2);
      return;
    }
    console.error(error);
    assistantThread[index] = { role: "assistant", action, error: friendlyAiError(error, context.kind === "image"), request: message.request, id: message.id };
  } finally {
    message.pending = false;
    delete message.phase;
    assistantBusy = false;
    assistantAbort = null;
    aiStatus("");
    saveAssistantThread();
    if ($("assistantPanel").hidden) setAssistantUnread(!stopped);
    else if ($("assistantPanel").classList.contains("is-minimized")) $("assistantPanel").classList.add("has-unread");
    renderAssistant();
  }
}
function retryAssistant(index) {
  const message = assistantThread[index];
  if (!message?.request || assistantBusy) return;
  const request = { ...message.request, image: assistantImages.get(message.id || message.imageId) };
  // Se sustituye el par pregunta/respuesta en vez de duplicarlo.
  const start = assistantThread[index - 1]?.role === "user" ? index - 1 : index;
  assistantThread.splice(start, index - start + 1);
  sendAssistant({ request });
}
async function copyAssistantMessage(index) {
  const content = assistantThread[index]?.content;
  if (!content) return;
  try {
    await navigator.clipboard.writeText(content);
    toast("Respuesta copiada");
  } catch {
    toast("No se pudo copiar");
  }
}
function saveAssistantToNotes(index) {
  const message = assistantThread[index];
  if (!message?.content || !currentBook) return;
  const page = message.request?.context?.page || message.sources?.[0] || currentPage;
  const label = ASSISTANT_ACTIONS[message.action]?.done || "Respuesta de la IA";
  const quote = message.request?.context?.kind === "selection" ? `> ${message.request.context.text.slice(0, 300)}\n\n` : "";
  const mark = newNoteMark(page, { note: `✦ ${label}\n\n${quote}${message.content}`.slice(0, 8000) });
  commitAnnotations([...annotations(), mark]);
  renderAnnotations();
  renderAnnotationList();
  toast(`Guardado en las notas de la página ${page}`);
}
function createCardsFromAssistant(index) {
  const message = assistantThread[index];
  if (!message?.content) return;
  const page = message.request?.context?.page || currentPage;
  const cards = message.content
    .split(/\n+/)
    .map((line) => line.match(/P\s*:\s*(.+?)\s*\|\|\s*R\s*:\s*(.+)/i))
    .filter(Boolean)
    .map((match) => newCard(match[1], match[2], { page, sourceKey: `ai:${page}:${hashText(match[1])}`, origin: "IA" }));
  const known = new Set(studyCards().map((card) => card.sourceKey));
  const fresh = cards.filter((card) => !known.has(card.sourceKey));
  if (!fresh.length) return toast(cards.length ? "Estas tarjetas ya están en tu mazo" : "No se encontraron preguntas con el formato esperado");
  saveStudyCards([...studyCards(), ...fresh]);
  toast(`${fresh.length} tarjeta${fresh.length > 1 ? "s" : ""} añadida${fresh.length > 1 ? "s" : ""} al estudio`);
}
function clearAssistantThread() {
  if (assistantBusy) assistantAbort?.abort();
  const previous = assistantThread.filter((message) => !message.pending);
  const images = new Map(assistantImages);
  assistantThread = [];
  assistantImages.clear();
  const storageKey = assistantStorageKey();
  if (storageKey) kv.removeItem(storageKey);
  renderAssistant();
  if (previous.length) toast("Conversación borrada", 0, { label: "Deshacer", run: () => {
    // Si ya se ha preguntado otra cosa, la conversación recuperada va delante.
    if (assistantStorageKey() !== storageKey || assistantBusy) return;
    for (const [id, image] of images) if (!assistantImages.has(id)) assistantImages.set(id, image);
    assistantThread = [...previous, ...assistantThread];
    saveAssistantThread();
    renderAssistant();
  } });
  $("assistantInput").focus();
}
function submitAssistantInput() {
  if (assistantBusy) {
    assistantAbort?.abort();
    return;
  }
  const input = $("assistantInput");
  const question = input.value.trim();
  if (!question) return;
  input.value = "";
  saveAssistantDraft();
  autosizeAssistantInput();
  sendAssistant({ action: "ask", question });
}
// La pregunta a medio escribir se queda con su documento.
function saveAssistantDraft() {
  if (!currentBook) return;
  const text = $("assistantInput").value;
  if (text.trim()) kv.setItem(key(currentBook.id, "assistant-draft"), text.slice(0, 4000));
  else kv.removeItem(key(currentBook.id, "assistant-draft"));
}
function autosizeAssistantInput() {
  const input = $("assistantInput");
  input.style.height = "auto";
  input.style.height = `${Math.min(160, input.scrollHeight)}px`;
}
function bindAssistant() {
  const panel = $("assistantPanel");
  $("assistantModel").setAttribute("role", "button");
  $("assistantModel").tabIndex = 0;
  $("assistantModel").addEventListener("click", () => toggleAiSettings());
  $("assistantModel").addEventListener("keydown", (event) => (event.key === "Enter" || event.key === " ") && (event.preventDefault(), toggleAiSettings()));
  setIcon("assistantNew", "newChat");
  setIcon("assistantMinimize", "minus");
  setIcon("assistantClose", "close");
  $("assistantSpark").innerHTML = iconSvg("sparkles");
  $("assistantClose").onclick = closeAssistant;
  $("assistantMinimize").onclick = () => setAssistantMinimized(!panel.classList.contains("is-minimized"));
  $("assistantNew").onclick = clearAssistantThread;
  $("assistantComposer").addEventListener("submit", (event) => {
    event.preventDefault();
    submitAssistantInput();
  });
  $("assistantInput").addEventListener("input", () => {
    autosizeAssistantInput();
    saveAssistantDraft();
  });
  $("assistantInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!assistantBusy) submitAssistantInput();
    }
  });
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    if (assistantBusy) assistantAbort?.abort();
    else if (dock.on) document.activeElement?.blur();
    else closeAssistant();
  });
  panel.addEventListener("click", (event) => {
    const target = event.target.closest("button");
    if (!target) return;
    const data = target.dataset;
    if (data.page) return jumpToPage(Number(data.page));
    if (data.assistantScope) {
      if (data.assistantScope === "image") return;
      setAssistantContext({ kind: data.assistantScope });
      return $("assistantInput").focus({ preventScroll: true });
    }
    if (data.assistantClear !== undefined) return setAssistantContext({ kind: "page" });
    if (data.assistantCrop !== undefined || data.areaAdd !== undefined) {
      if (!dock.on) closeAssistant();
      return openCapture({ append: data.areaAdd !== undefined });
    }
    if (data.areaRemove) return removeCaptureArea(data.areaRemove);
    if (data.assistantAction) return sendAssistant({ action: data.assistantAction });
    if (data.assistantCopy) return copyAssistantMessage(Number(data.assistantCopy));
    if (data.assistantNote) return saveAssistantToNotes(Number(data.assistantNote));
    if (data.assistantCards) return createCardsFromAssistant(Number(data.assistantCards));
    if (data.assistantRetry) return retryAssistant(Number(data.assistantRetry));
    if (data.assistantConsent) {
      const message = assistantThread[Number(data.assistantConsent)];
      if (message.vision) kv.setItem("paper.ai-vision-consent", "1");
      else setWebllmConsent();
      return retryAssistant(Number(data.assistantConsent));
    }
    if (data.assistantDismiss) {
      const index = Number(data.assistantDismiss);
      assistantThread.splice(assistantThread[index - 1]?.role === "user" ? index - 1 : index, 2);
      saveAssistantThread();
      renderAssistant();
    }
  });
  // Arrastrar desde la cabecera, como la ventana de notas.
  let drag = null;
  const handle = $("assistantDragHandle");
  handle.addEventListener("pointerdown", (event) => {
    if (event.target.closest("button, #assistantModel") || window.innerWidth <= 700 || dock.on || panel.classList.contains("is-minimized")) return;
    const box = panel.getBoundingClientRect();
    drag = { id: event.pointerId, dx: event.clientX - box.left, dy: event.clientY - box.top };
    handle.setPointerCapture(event.pointerId);
    panel.classList.add("is-dragging");
  });
  handle.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    panel.style.left = `${Math.max(8, Math.min(window.innerWidth - 120, event.clientX - drag.dx))}px`;
    panel.style.top = `${Math.max(8, Math.min(window.innerHeight - 52, event.clientY - drag.dy))}px`;
  });
  const endDrag = (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    drag = null;
    panel.classList.remove("is-dragging");
    saveAssistantGeometry();
  };
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);
  handle.addEventListener("dblclick", (event) => {
    if (!event.target.closest("button") && !dock.on && !panel.classList.contains("is-minimized")) setAssistantMinimized(true);
  });
  const wasBubbleDrag = bindBubble(panel);
  // Con una conversación a medias la hoja deja la burbuja; vacía, se cierra.
  bindSheetDrag(panel, handle, () => (assistantThread.length || $("assistantInput").value.trim() ? setAssistantMinimized(true) : closeAssistant()));
  // El cuadradito minimizado se abre con un toque (o Enter).
  panel.addEventListener("click", (event) => {
    if (!panel.classList.contains("is-minimized")) return;
    event.preventDefault();
    event.stopPropagation();
    if (!wasBubbleDrag()) setAssistantMinimized(false);
  }, true);
  panel.addEventListener("keydown", (event) => {
    if (panel.classList.contains("is-minimized") && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      setAssistantMinimized(false);
    }
  });
  let resizeTimer = 0;
  new ResizeObserver(() => {
    if (panel.hidden || panel.classList.contains("is-minimized")) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(saveAssistantGeometry, 250);
  }).observe(panel);
  window.addEventListener("resize", () => {
    if (!panel.hidden) applyAssistantGeometry();
  }, { passive: true });
  // Menú de selección: las acciones de IA se ejecutan con la selección exacta.
  const actions = $("annotationActions");
  actions.addEventListener("pointerdown", (event) => {
    if (event.target.closest("button")) event.preventDefault();
  });
  actions.addEventListener("click", (event) => {
    const button = event.target.closest("[data-selection-ai]");
    if (!button) return;
    const selection = captureReaderSelection();
    if (!selection) return toast("Selecciona un fragmento primero");
    const anchor = actions.getBoundingClientRect();
    hideAnnotationActions();
    const context = { kind: "selection", ...selection };
    if (button.dataset.selectionAi === "menu") return openPromptMenu(context, anchor, { below: true });
    if (button.dataset.selectionAi === "ask") openAssistant({ context });
    else runAssistantAction(button.dataset.selectionAi, context);
  });
}
const AI_STOP_WORDS = new Set("a al algo ante bajo con contra cual cuando de del desde donde el ella ellas ellos en entre era es esa ese eso esta este esto fue ha hay la las lo los más me mi muy no o para pero por porque que se si sin sobre su sus te tu un una y ya the of to in is it for on with as at by from or an be this that".split(" "));
function aiTokens(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .match(/[a-z0-9]{3,}/g)
    ?.filter((token) => !AI_STOP_WORDS.has(token)) || [];
}
function chunkAiText(text, page, size = 1450, overlap = 180) {
  const normalized = String(text || "").replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  const chunks = [];
  for (let start = 0; start < normalized.length; start += size - overlap) {
    let end = Math.min(normalized.length, start + size);
    if (end < normalized.length) {
      const boundary = normalized.lastIndexOf(". ", end);
      if (boundary > start + size * .58) end = boundary + 1;
    }
    const content = normalized.slice(start, end).trim();
    if (content) chunks.push({ page, content, tokens: aiTokens(content) });
    if (end >= normalized.length) break;
  }
  return chunks;
}
async function ensureDocumentContextIndex(signal) {
  if (!currentBook) return [];
  if (documentContextIndex && documentContextIndexId === currentBook.id) return documentContextIndex;
  if (documentIndexLoading && documentContextIndexId === currentBook.id) return documentIndexLoading;
  documentContextIndexId = currentBook.id;
  documentIndexLoading = (async () => {
    if (currentBook.kind === "html") ensureHtmlReadable();
    if (isTextBook(currentBook)) return chunkAiText(markdownContent, 1);
    if (!pdfDoc) return [];
    const chunks = [];
    const indexed = currentDocPages();
    if (indexed) {
      indexed.forEach((text, index) => chunks.push(...chunkAiText(text, index + 1)));
      return chunks;
    }
    const order = [currentPage, ...Array.from({ length: pdfDoc.numPages }, (_, index) => index + 1).filter((page) => page !== currentPage)];
    for (let index = 0; index < order.length; index++) {
      signal?.throwIfAborted?.();
      const pageNumber = order[index];
      aiStatus(`Preparando contexto local · página ${index + 1} de ${order.length}`);
      const page = await getCachedPage(pageNumber);
      const content = await getCachedTextContent(page);
      chunks.push(...chunkAiText(content.items.map((item) => item.str).join(" "), pageNumber));
      if (index % 5 === 4) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return chunks;
  })();
  try {
    documentContextIndex = await documentIndexLoading;
    return documentContextIndex;
  } finally {
    documentIndexLoading = null;
  }
}
function rankAiChunks(chunks, query) {
  const terms = [...new Set(aiTokens(query))];
  return chunks.map((chunk) => {
    const counts = new Map();
    chunk.tokens.forEach((token) => counts.set(token, (counts.get(token) || 0) + 1));
    let score = chunk.page === currentPage ? .45 : 0;
    terms.forEach((term) => {
      const count = counts.get(term) || 0;
      if (count) score += 1 + Math.log1p(count);
      else if (chunk.content.toLowerCase().includes(term)) score += .35;
    });
    return { ...chunk, score };
  }).sort((a, b) => b.score - a.score || Math.abs(a.page - currentPage) - Math.abs(b.page - currentPage));
}
// ---- Motor de IA: perfiles gratuitos ----
// Todos corren en el dispositivo: modelos de WebLLM de distinto tamaño (el
// navegador los descarga una vez) o un servidor propio (Ollama, LM Studio) en
// el ordenador del usuario. Ninguno tiene coste de API.
const AI_PROFILES = {
  auto: { label: "Automático", hint: "La IA integrada de Chrome o Edge si existe; si no, el modelo ligero.", size: "0,9 GB", mb: 900, models: ["Llama-3.2-1B-Instruct-q4f16_1-MLC"] },
  light: { label: "Ligero", hint: "Rápido y pequeño: resúmenes y dudas sencillas. Casi cualquier equipo.", size: "0,9 GB", mb: 900, models: ["Llama-3.2-1B-Instruct-q4f16_1-MLC"] },
  balanced: { label: "Equilibrado", hint: "Qwen 3.5 de 2B: razona mucho mejor y escribe buen español. Portátiles recientes.", size: "2,2 GB", mb: 2300, models: ["Qwen3.5-2B-q4f16_1-MLC", "Qwen3-1.7B-q4f16_1-MLC", "Qwen2.5-1.5B-Instruct-q4f16_1-MLC"] },
  advanced: { label: "Avanzado", hint: "Qwen 3.5 de 4B: para matemáticas y artículos técnicos. GPU con unos 4 GB.", size: "3,9 GB", mb: 3900, models: ["Qwen3.5-4B-q4f16_1-MLC", "Qwen3-4B-q4f16_1-MLC", "Phi-4-mini-instruct-q4f16_1-MLC"] },
  max: { label: "Máximo", hint: "Qwen 3.5 de 9B: lo más capaz que funciona dentro del navegador. GPU con 8 GB.", size: "6,4 GB", mb: 6500, models: ["Qwen3.5-9B-q4f16_1-MLC", "Qwen3-8B-q4f16_1-MLC", "Qwen2.5-7B-Instruct-q4f16_1-MLC"] },
  server: { label: "Tu ordenador (Ollama / LM Studio)", hint: "Modelos grandes y con visión que ya tengas instalados. Gratis y privado.", size: "", mb: 0, models: [] },
  subscription: { label: "Tu suscripción (ChatGPT, Claude o Gemini)", hint: "Sin clave de API: usa el plan que ya pagas mediante un puente en tu ordenador. El texto que consultas se envía a ese proveedor.", size: "", mb: 0, models: [] },
};
// Motores que atiende un programa del ordenador, con la API de OpenAI.
function isServerProfile(profile = aiProfile()) {
  return profile === "server" || profile === "subscription";
}
// Con la suscripción, el texto consultado sale del dispositivo: hay que decirlo.
function aiPrivacyNote() {
  return aiProfile() === "subscription" ? "Lo que consultas se envía a tu proveedor de IA; el resto del documento se queda aquí." : "Todo se procesa en este dispositivo. Nada sale de tu navegador.";
}
function subscriptionModelName(id) {
  const known = bridgeStatus?.data.find((model) => model.id === id);
  return known?.name || String(id).split("/").pop();
}
function aiProfile() {
  const value = kv.getItem("paper.ai-profile");
  return AI_PROFILES[value] ? value : "auto";
}
// Perfil de WebLLM efectivo («auto» usa el ligero cuando no hay IA integrada).
function webllmProfileKey() {
  const profile = aiProfile();
  return profile === "auto" || isServerProfile(profile) ? "light" : profile;
}
function aiServerConfig() {
  if (aiProfile() === "subscription") {
    const bridge = { url: "http://localhost:8765", model: "", key: "", ...getJSON("paper.ai-bridge", {}) };
    // Gemini, por suscripción, solo acepta texto.
    return { ...bridge, visionModel: bridge.model.startsWith("gemini/") ? "" : bridge.model };
  }
  return { url: "http://localhost:11434", model: "", visionModel: "", ...getJSON("paper.ai-server", {}) };
}
// El permiso de descarga es por modelo: aceptar 0,9 GB no autoriza 6 GB.
function webllmConsented() {
  const value = kv.getItem("paper.ai-webllm-consent");
  const key = webllmProfileKey();
  return value === key || (value === "1" && key === "light");
}
function setWebllmConsent() {
  kv.setItem("paper.ai-webllm-consent", webllmProfileKey());
}
// Cambiar de motor descarga el modelo cargado para liberar la GPU.
async function setAiProfile(profile) {
  if (!AI_PROFILES[profile] || profile === aiProfile()) return;
  kv.setItem("paper.ai-profile", profile);
  assistantAbort?.abort();
  try {
    await localAiEngine?.unload?.();
  } catch {}
  localAiWorker?.terminate();
  localAiEngine = null;
  localAiWorker = null;
  assistantCapability = null;
  renderAiSettings();
  refreshAssistantCapability();
}
// Oculta el razonamiento <think>…</think> de los modelos que lo emiten.
function withoutThinking(onToken) {
  const open = "<think>",
    close = "</think>";
  let inside = false;
  let pending = "";
  return (delta) => {
    pending += delta;
    let out = "";
    while (pending) {
      if (inside) {
        const end = pending.indexOf(close);
        if (end < 0) {
          pending = pending.slice(-close.length);
          break;
        }
        pending = pending.slice(end + close.length);
        inside = false;
        continue;
      }
      const start = pending.indexOf(open);
      if (start >= 0) {
        out += pending.slice(0, start);
        pending = pending.slice(start + open.length);
        inside = true;
        continue;
      }
      // Se guarda un posible «<thi» a medias hasta el siguiente fragmento.
      let keep = 0;
      for (let k = Math.min(open.length - 1, pending.length); k > 0; k--)
        if (open.startsWith(pending.slice(-k))) {
          keep = k;
          break;
        }
      out += pending.slice(0, pending.length - keep);
      pending = pending.slice(pending.length - keep);
      break;
    }
    if (out) onToken(out);
  };
}
function serverError(message) {
  return Object.assign(new Error(message), { name: "ServerAIError" });
}
function serverHeaders() {
  const { key } = aiServerConfig();
  return key ? { Authorization: `Bearer ${key}` } : {};
}
// Chat en streaming con un servidor compatible con la API de OpenAI (Ollama,
// LM Studio, llama.cpp…) que corre en el ordenador del usuario.
async function streamServerChat({ model, messages, maxTokens, signal, onToken }) {
  const { url } = aiServerConfig();
  const subscription = aiProfile() === "subscription";
  if (!model) throw serverError(subscription ? "Elige un modelo de tu suscripción en el motor de IA (pulsa el indicador bajo «Asistente»)." : "Elige el modelo de tu servidor en el motor de IA (pulsa el indicador bajo «Asistente»).");
  let response;
  try {
    response = await fetch(`${url.replace(/\/+$/, "")}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...serverHeaders() },
      body: JSON.stringify({ model, messages, stream: true, temperature: 0.2, max_tokens: maxTokens }),
      signal,
    });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    if (subscription) throw serverError(`El puente no responde en ${url}. Ábrelo en tu ordenador (node puente.mjs) y reintenta.`);
    throw serverError(`No se pudo conectar con ${url}. Comprueba que Ollama o LM Studio está abierto y que admite conexiones desde esta web (en Ollama, arráncalo con OLLAMA_ORIGINS=${location.origin}).`);
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    if (subscription) throw serverError(bridgeErrorText(detail) || `El puente respondió con un error ${response.status}.`);
    throw serverError(response.status === 404 ? `El servidor no tiene el modelo «${model}». Descárgalo (en Ollama: ollama pull ${model}) o elige otro.` : `El servidor de IA respondió con un error ${response.status}. ${detail.slice(0, 160)}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      const data = line.replace(/^data:\s*/, "").trim();
      if (!data || data === "[DONE]" || !line.startsWith("data:")) continue;
      let event;
      try {
        event = JSON.parse(data);
      } catch {
        continue;
      }
      if (event.error) throw serverError(event.error.message || "El servidor de IA interrumpió la respuesta.");
      const delta = event.choices?.[0]?.delta?.content;
      if (delta) onToken(delta);
    }
  }
}
function bridgeErrorText(body) {
  try {
    return JSON.parse(body).error?.message || "";
  } catch {
    return "";
  }
}
// Último estado conocido del puente: proveedores con sesión y sus modelos.
let bridgeStatus = null;
async function refreshBridge() {
  const status = () => $("assistantSettings")?.querySelector("[data-ai-bridge-status]");
  if (status()) status().textContent = "Buscando el puente…";
  let message = "";
  try {
    const { url } = aiServerConfig();
    const response = await fetch(`${url.replace(/\/+$/, "")}/v1/models`, { headers: serverHeaders() });
    const body = await response.text();
    if (!response.ok) message = bridgeErrorText(body) || `Error ${response.status}.`;
    else {
      // Recién conectado, las instrucciones ya sobran.
      if (!bridgeStatus) $("assistantSettings")?.querySelector('details[data-keep="setup"]')?.removeAttribute("open");
      const { data = [], providers = [] } = JSON.parse(body);
      bridgeStatus = { data, providers };
    }
  } catch {
    message = "El puente no está abierto en este ordenador. Sigue los pasos de abajo.";
  }
  if (aiProfile() !== "subscription") return;
  if (message) bridgeStatus = null;
  else if (!bridgeStatus.data.some((model) => model.id === aiServerConfig().model)) saveBridge({ model: bridgeStatus.data[0]?.id || "" });
  renderAiSettings();
  if (status()) status().textContent = message || (bridgeStatus.data.length ? "Conectado." : "El puente está abierto, pero no hay ninguna sesión iniciada.");
  refreshAssistantCapability();
}
function saveBridge(changes) {
  const { url, model, key } = aiServerConfig();
  setJSON("paper.ai-bridge", { url, model, key, ...changes });
}
function bridgeSettingsHtml() {
  const { url, model, key } = aiServerConfig();
  const { data = [], providers = [] } = bridgeStatus || {};
  const groups = providers
    .filter((provider) => provider.ok)
    .map((provider) => `<optgroup label="${escapeHtml(provider.name)}">${data.filter((item) => item.owned_by === provider.id).map((item) => `<option value="${escapeHtml(item.id)}"${item.id === model ? " selected" : ""}>${escapeHtml(item.name)}</option>`).join("")}</optgroup>`)
    .join("");
  const missing = providers.filter((provider) => !provider.ok);
  return `<div class="as-server"><label>Modelo<select class="field" data-ai-bridge="model" ${groups ? "" : "disabled"}>${groups || `<option>${model ? escapeHtml(subscriptionModelName(model)) : "Conecta el puente para verlos"}</option>`}</select></label>
  <div class="as-server-test"><button type="button" class="btn" data-ai-bridge-test>Conectar</button><span data-ai-bridge-status role="status"></span></div>
  ${missing.length ? `<ul class="as-bridge-missing">${missing.map((provider) => `<li><b>${escapeHtml(provider.name)}</b>: ${escapeHtml(provider.reason || "no disponible")}</li>`).join("")}</ul>` : ""}
  ${model.startsWith("gemini/") ? `<p class="as-set-note">Gemini, por suscripción, solo acepta texto. Para recortes elige ChatGPT o Claude.</p>` : ""}
  <details data-keep="setup" ${bridgeStatus ? "" : "open"}><summary>Cómo prepararlo</summary><ol><li>En el ordenador, instala <b>Node.js</b> y la herramienta oficial de tu plan, e inicia sesión en ella: <code>codex login</code> (ChatGPT), <code>claude</code> (Claude) o <code>agy login</code> (Gemini).</li><li>Descarga <a href="puente-ia/puente.mjs" download>puente.mjs</a> y ejecútalo: <code>node puente.mjs</code>. Déjalo abierto mientras lees.</li><li>Pulsa «Conectar». Si el navegador pregunta por el acceso a la red local, permítelo.</li></ol><p>Cada pregunta gasta de los límites de tu plan, no de una API. El puente no ve tus contraseñas.</p></details>
  <details data-keep="mobile" ${key || !/localhost|127\.0\.0\.1/.test(url) ? "open" : ""}><summary>Usarlo desde el móvil</summary><p>Arranca el puente con <code>node puente.mjs --movil</code>, publícalo con HTTPS en tu red privada (por ejemplo, <code>tailscale serve 8765</code>) y escribe aquí la dirección y la clave que muestra.</p>
  <label>Dirección<input class="field" data-ai-bridge="url" value="${escapeHtml(url)}" placeholder="http://localhost:8765" inputmode="url" autocapitalize="off" spellcheck="false"></label>
  <label>Clave del puente<input class="field" type="password" data-ai-bridge="key" value="${escapeHtml(key)}" autocomplete="off" autocapitalize="off" spellcheck="false"></label></details></div>`;
}
async function listServerModels() {
  const { url } = aiServerConfig();
  const response = await fetch(`${url.replace(/\/+$/, "")}/v1/models`);
  if (!response.ok) throw new Error(String(response.status));
  return ((await response.json()).data || []).map((model) => model.id).filter(Boolean);
}
// Panel para elegir el motor, dentro del asistente.
function renderAiSettings() {
  const box = $("assistantSettings");
  if (!box || box.hidden) return;
  const current = aiProfile();
  const server = aiServerConfig();
  // Redibujar no debe cerrar el apartado en el que estás escribiendo.
  const opened = [...box.querySelectorAll("details[data-keep][open]")].map((item) => item.dataset.keep);
  box.innerHTML = `<header><strong>Motor de IA</strong><button type="button" class="btn icon" data-ai-settings-close aria-label="Cerrar">${iconSvg("close")}</button></header>
  <p class="as-set-note">Las opciones de tu dispositivo son gratuitas y privadas: el documento no sale de él. «Tu suscripción» envía a tu proveedor el texto que consultas.</p>
  <div class="as-profiles" role="radiogroup" aria-label="Motor de IA">${Object.entries(AI_PROFILES)
    .map(
      ([id, profile]) =>
        `<button type="button" role="radio" aria-checked="${id === current}" data-ai-profile="${id}"><span><b>${escapeHtml(profile.label)}</b>${profile.size && id !== "auto" ? `<small>${profile.size}</small>` : ""}</span><em>${escapeHtml(profile.hint)}</em></button>`,
    )
    .join("")}</div>
  ${
    current === "server"
      ? `<div class="as-server"><label>Dirección<input class="field" data-ai-server="url" value="${escapeHtml(server.url)}" placeholder="http://localhost:11434" spellcheck="false"></label>
  <label>Modelo de texto<input class="field" data-ai-server="model" list="aiServerModels" value="${escapeHtml(server.model)}" placeholder="qwen2.5:7b" spellcheck="false"></label>
  <label>Modelo visual para recortes (opcional)<input class="field" data-ai-server="visionModel" list="aiServerModels" value="${escapeHtml(server.visionModel)}" placeholder="qwen2.5vl:7b" spellcheck="false"></label>
  <datalist id="aiServerModels"></datalist>
  <div class="as-server-test"><button type="button" class="btn" data-ai-server-test>Probar conexión</button><span data-ai-server-status></span></div>
  <details><summary>Cómo prepararlo (5 minutos)</summary><ol><li>Instala <b>Ollama</b> (ollama.com) o <b>LM Studio</b>.</li><li>Descarga un modelo: <code>ollama pull qwen2.5:7b</code>; para fórmulas y figuras, uno visual: <code>ollama pull qwen2.5vl:7b</code>.</li><li>Permite esta web: cierra Ollama y arráncalo con <code>OLLAMA_ORIGINS=${escapeHtml(location.origin)} ollama serve</code>. En LM Studio, activa el servidor y «CORS» (dirección <code>http://localhost:1234</code>).</li></ol></details></div>`
      : current === "subscription"
        ? bridgeSettingsHtml()
        : ""
  }`;
  for (const name of opened) box.querySelector(`details[data-keep="${name}"]`)?.setAttribute("open", "");
}
function toggleAiSettings(force) {
  let box = $("assistantSettings");
  if (!box) {
    box = document.createElement("section");
    box.id = "assistantSettings";
    box.className = "as-settings";
    box.hidden = true;
    $("assistantPanel").append(box);
    box.addEventListener("click", async (event) => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.dataset.aiSettingsClose !== undefined) return toggleAiSettings(false);
      if (button.dataset.aiProfile) {
        await setAiProfile(button.dataset.aiProfile);
        if (aiProfile() === "subscription") {
          box.querySelector(".as-server")?.scrollIntoView({ block: "nearest" });
          refreshBridge();
        }
        return;
      }
      if (button.dataset.aiBridgeTest !== undefined) return refreshBridge();
      if (button.dataset.aiServerTest !== undefined) {
        const status = box.querySelector("[data-ai-server-status]");
        status.textContent = "Conectando…";
        try {
          const models = await listServerModels();
          box.querySelector("#aiServerModels").innerHTML = models.map((id) => `<option value="${escapeHtml(id)}">`).join("");
          status.textContent = models.length ? `Conectado · ${models.length} modelo${models.length === 1 ? "" : "s"}: ${models.slice(0, 4).join(", ")}${models.length > 4 ? "…" : ""}` : "Conectado, pero no hay modelos descargados.";
        } catch {
          status.textContent = `Sin conexión con ${aiServerConfig().url}. Revisa que esté abierto y permita esta web (ver abajo).`;
        }
      }
    });
    box.addEventListener("change", (event) => {
      const bridgeField = event.target.dataset.aiBridge;
      if (bridgeField) {
        saveBridge({ [bridgeField]: event.target.value.trim() });
        if (bridgeField !== "model") return refreshBridge();
        renderAiSettings();
        return refreshAssistantCapability();
      }
      const field = event.target.dataset.aiServer;
      if (!field) return;
      setJSON("paper.ai-server", { ...aiServerConfig(), [field]: event.target.value.trim() });
      refreshAssistantCapability();
    });
  }
  box.hidden = force === undefined ? !box.hidden : !force;
  renderAiSettings();
  if (!box.hidden && aiProfile() === "subscription" && !bridgeStatus) refreshBridge();
}
async function inspectAiCapability() {
  const profile = aiProfile();
  if (isServerProfile(profile)) {
    return aiServerConfig().url ? { kind: "server" } : { kind: "none", reason: "Indica la dirección de tu servidor de IA (Ollama o LM Studio)." };
  }
  // Con un modelo elegido a mano se usa ese, aunque el navegador traiga el suyo.
  if (profile === "auto" && globalThis.LanguageModel?.availability) {
    try {
      const availability =
        await globalThis.LanguageModel.availability(BUILTIN_AI_OPTIONS);
      if (availability !== "unavailable")
        return { kind: "builtin", availability };
    } catch {}
  }
  if (!isSecureContext)
    return {
      kind: "none",
      reason: "La IA local necesita una conexión segura (HTTPS).",
    };
  if (!navigator.gpu)
    return {
      kind: "none",
      reason:
        "Este navegador no ofrece WebGPU. Prueba con Chrome o Edge actualizados.",
    };
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter)
      return {
        kind: "none",
        reason: "WebGPU está desactivado o tu GPU no es compatible.",
      };
    const storage = await navigator.storage?.estimate?.();
    const free = Math.max(0, (storage?.quota || 0) - (storage?.usage || 0));
    const needed = AI_PROFILES[webllmProfileKey()];
    if (free && !localAiEngine && free < needed.mb * 1_200_000)
      return {
        kind: "none",
        reason: `No hay espacio local suficiente para el modelo «${needed.label}» (necesita unos ${needed.size}). Elige uno más ligero.`,
      };
    return { kind: "webllm" };
  } catch {
    return {
      kind: "none",
      reason: "No se pudo inicializar WebGPU en este dispositivo.",
    };
  }
}
async function inspectVisionCapability() {
  if (isServerProfile() && aiServerConfig().visionModel) return { ok: true, kind: "server" };
  if (aiProfile() === "subscription") return { ok: false, kind: "none", reason: aiServerConfig().model ? "Gemini, por suscripción, solo acepta texto. Para recortes elige un modelo de ChatGPT o Claude en el motor de IA." : "Elige un modelo de tu suscripción en el motor de IA." };
  if (globalThis.LanguageModel?.availability) {
    try {
      const availability = await globalThis.LanguageModel.availability(
        BUILTIN_VISION_OPTIONS,
      );
      if (availability !== "unavailable")
        return { ok: true, kind: "builtin", availability };
    } catch (error) {
      console.info("La IA integrada no admite imagen en este navegador", error);
    }
  }
  if (!isSecureContext)
    return { ok: false, kind: "none", reason: "La visión local necesita HTTPS." };
  if (!navigator.gpu)
    return {
      ok: false,
      kind: "none",
      reason: "Este navegador no ofrece WebGPU para ejecutar visión local.",
    };
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter)
      return {
        ok: false,
        kind: "none",
        reason: "WebGPU está desactivado o tu GPU no es compatible.",
      };
    const storage = await navigator.storage?.estimate?.(),
      free = Math.max(0, (storage?.quota || 0) - (storage?.usage || 0));
    if (free && free < 4_500_000_000)
      return {
        ok: false,
        kind: "none",
        reason:
          "La visión local necesita aproximadamente 4,5 GB libres en este dispositivo.",
      };
    const webllm = await import("https://esm.run/@mlc-ai/web-llm@0.2.84");
    const model = chooseWebLlmModel(webllm, true);
    return { ok: true, kind: "webllm", availability: "downloadable", model };
  } catch (error) {
    console.error("No se pudo preparar WebGPU para visión", error);
    return {
      ok: false,
      kind: "none",
      reason: "No se pudo preparar WebGPU para visión local.",
    };
  }
}
function friendlyAiError(error, vision = false) {
  if (error?.name === "ServerAIError") return error.message;
  const message = String(
    error?.message || (typeof error === "string" ? error : ""),
  ).trim();
  const details = `${error?.name || ""} ${message}`.toLowerCase();
  if (/out of memory|memory|allocation|device lost|gpu device/.test(details))
    return vision
      ? "La GPU no tiene memoria suficiente para el modelo visual de 4 GB. Prueba la IA integrada de Chrome/Edge o usa un equipo con más memoria gráfica."
      : "La GPU no tiene memoria suficiente para cargar el modelo local.";
  if (/quota|storage|cache|space|disk/.test(details))
    return "No hay espacio local suficiente para terminar la descarga del modelo. Libera almacenamiento del navegador y vuelve a intentarlo.";
  if (/network|fetch|failed to fetch|cors|load model/.test(details))
    return "La descarga del modelo se interrumpió. Comprueba la conexión y pulsa Consultar para reanudarla; el progreso descargado se conserva.";
  if (/notsupported|not supported|unsupported/.test(details))
    return vision
      ? "El modelo de IA de este navegador no admite imágenes en este dispositivo. Se intentará WebGPU cuando esté disponible."
      : "Este navegador no admite el modelo local solicitado.";
  if (/wasm|linkerror|instantiate|tvmffi/.test(details))
    return "El motor visual guardado es incompatible con esta versión. Recarga la aplicación para actualizar el modelo local.";
  return message
    ? `No se pudo iniciar la IA${vision ? " visual" : ""}: ${message}`
    : `No se pudo iniciar la IA${vision ? " visual" : ""}. Comprueba WebGPU, memoria y espacio disponible.`;
}
async function getBuiltInAi() {
  if (builtInAiSession) return builtInAiSession;
  const availability =
    await globalThis.LanguageModel.availability(BUILTIN_AI_OPTIONS);
  if (availability === "unavailable") return null;
  aiStatus(
    availability === "available"
      ? "Iniciando modelo integrado…"
      : "Descargando el modelo integrado del navegador…",
  );
  builtInAiSession = await globalThis.LanguageModel.create({
    ...BUILTIN_AI_OPTIONS,
    monitor(m) {
      m.addEventListener("downloadprogress", (e) =>
        aiStatus(
          `Descargando modelo integrado: ${Math.round(e.loaded * 100)}%`,
        ),
      );
    },
  });
  return builtInAiSession;
}
async function getBuiltInVisionAi() {
  if (builtInVisionSession) return builtInVisionSession;
  if (!globalThis.LanguageModel?.availability)
    throw new Error("La IA integrada no está disponible en este navegador.");
  const availability = await globalThis.LanguageModel.availability(
    BUILTIN_VISION_OPTIONS,
  );
  if (availability === "unavailable")
    throw new DOMException(
      "El modelo integrado no admite imágenes en este dispositivo.",
      "NotSupportedError",
    );
  aiStatus(
    availability === "available"
      ? "Preparando visión integrada…"
      : "Descargando visión integrada del navegador…",
  );
  builtInVisionSession = await globalThis.LanguageModel.create({
    ...BUILTIN_VISION_OPTIONS,
    monitor(monitor) {
      monitor.addEventListener("downloadprogress", (event) =>
        aiStatus(
          `Descargando visión integrada: ${Math.round(event.loaded * 100)}%`,
        ),
      );
    },
  });
  return builtInVisionSession;
}
function chooseWebLlmModel(webllm, vision = false) {
  const models = webllm.prebuiltAppConfig?.model_list || [];
  const entries = models.map((entry) => ({ ...entry, id: entry.model_id || "" })).filter((entry) => entry.id);
  const visionModels = entries.filter((entry) => /vision|llava|smolvlm|qwen[^/]*vl|vlm/i.test(`${entry.id} ${entry.model_type || ""}`));
  if (vision) {
    const preferred = visionModels
      .filter((entry) => /q4|q3|q0f16/i.test(entry.id))
      .sort((a, b) => a.id.localeCompare(b.id))[0] || visionModels[0];
    if (!preferred)
      throw new DOMException("La versión local del motor no publica un modelo visual compatible. Prueba la IA integrada de Chrome o Edge.", "NotSupportedError");
    return preferred.id;
  }
  const wanted = AI_PROFILES[webllmProfileKey()].models.find((id) => entries.some((entry) => entry.id === id));
  if (wanted) return wanted;
  const preferred = entries.find((entry) => entry.id === "Llama-3.2-1B-Instruct-q4f16_1-MLC")
    || entries.find((entry) => /(?:1B|2B|3B).*Instruct.*q4f16_1/i.test(entry.id) && !visionModels.includes(entry))
    || entries.find((entry) => /Instruct.*q4/i.test(entry.id) && !visionModels.includes(entry));
  return preferred?.id || "Llama-3.2-1B-Instruct-q4f16_1-MLC";
}
async function getWebLlmAi() {
  if (localAiEngine) return localAiEngine;
  if (localAiLoading) return localAiLoading;
  localAiLoading = (async () => {
    aiStatus("Preparando motor de IA local…");
    const webllm = await import("https://esm.run/@mlc-ai/web-llm@0.2.84");
    const model = chooseWebLlmModel(webllm);
    localAiWorker = new Worker(new URL("ai-worker.js?v=1", import.meta.url), { type: "module" });
    localAiEngine = await webllm.CreateWebWorkerMLCEngine(
      localAiWorker,
      model,
      {
        initProgressCallback: (p) =>
          aiStatus(p.text || "Descargando modelo local…"),
      },
    );
    return localAiEngine;
  })();
  try {
    return await localAiLoading;
  } catch (e) {
    localAiWorker?.terminate();
    localAiWorker = null;
    throw e;
  } finally {
    localAiLoading = null;
  }
}
async function getVisionAi() {
  if (visionAiEngine) return visionAiEngine;
  if (visionAiLoading) return visionAiLoading;
  visionAiLoading = (async () => {
    const capability = await inspectVisionCapability();
    if (!capability.ok) throw new Error(capability.reason);
    aiStatus("Descargando modelo visual local (aprox. 4 GB)…");
    const webllm = await import("https://esm.run/@mlc-ai/web-llm@0.2.84");
    const model = chooseWebLlmModel(webllm, true);
    visionAiWorker = new Worker(new URL("ai-worker.js?v=1", import.meta.url), { type: "module" });
    visionAiEngine = await webllm.CreateWebWorkerMLCEngine(
      visionAiWorker,
      model,
      {
        initProgressCallback: (p) =>
          aiStatus(p.text || "Preparando visión local…"),
      },
    );
    return visionAiEngine;
  })();
  try {
    return await visionAiLoading;
  } catch (e) {
    visionAiWorker?.terminate();
    visionAiWorker = null;
    throw e;
  } finally {
    visionAiLoading = null;
  }
}

function renderSearchResults() {
  const section = $("searchResultsSection"),
    list = $("searchResults");
  updateSearchCounter();
  if (!searchMatches.length) {
    if (!searchRawQuery) {
      section.hidden = true;
      list.innerHTML = "";
      return;
    }
    section.hidden = false;
    list.innerHTML = '<span style="color:var(--muted);font-size:13px;padding:0 9px">Sin coincidencias.</span>';
    return;
  }
  section.hidden = false;
  const entry = (match, index) =>
    `<button class="bookmark ${index === searchIndex ? "active" : ""}" data-search-index="${index}"><strong>${match.kind === "epub" ? `Capítulo ${match.page}` : match.kind === "html" || match.kind === "markdown" ? `Coincidencia ${index + 1}` : `Página ${match.page}`}</strong><small>${escapeHtml(match.snippet)}</small></button>`;
  if (searchScope === "library") {
    const groups = new Map();
    searchMatches.forEach((match, index) => {
      if (!groups.has(match.docId)) groups.set(match.docId, { name: match.docName, items: [] });
      groups.get(match.docId).items.push({ index });
    });
    let html = "";
    for (const [, group] of groups) {
      html += `<div class="search-doc-group"><span>${escapeHtml(group.name)}</span><em>${group.items.length}</em></div>`;
      html += group.items.map(({ index }) => entry(searchMatches[index], index)).join("");
    }
    list.innerHTML = html;
  } else {
    list.innerHTML = searchMatches.map((match, index) => entry(match, index)).join("");
  }
  document.querySelectorAll("[data-search-index]").forEach(
    (button) => (button.onclick = () => openSearchMatch(Number(button.dataset.searchIndex))),
  );
}
// Construye una expresión regular según las opciones (mayúsculas, palabra
// completa, regex libre). Devuelve null si el patrón regex no es válido.
function buildSearchRegex(rawQuery) {
  const query = rawQuery.trim();
  if (!query) return null;
  const flags = searchOptions.caseSensitive ? "g" : "gi";
  try {
    if (searchOptions.regex) return new RegExp(query, flags);
    let escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (searchOptions.wholeWord) escaped = `\\b${escaped}\\b`;
    return new RegExp(escaped, flags);
  } catch {
    return null;
  }
}
function collectPageMatches(text, regex, page, extra = {}) {
  const matches = [];
  regex.lastIndex = 0;
  let match,
    guard = 0;
  while ((match = regex.exec(text)) && guard++ < 5000) {
    if (match.index === regex.lastIndex) regex.lastIndex++;
    if (!match[0]) continue;
    const at = match.index;
    matches.push({
      page,
      occurrence: matches.length,
      snippet: text.slice(Math.max(0, at - 42), at + match[0].length + 72).replace(/\s+/g, " ").trim(),
      ...extra,
    });
  }
  return matches;
}
function currentSearchSignature(raw) {
  return `${searchScope}|${raw}|${JSON.stringify(searchOptions)}`;
}
function clearReflowSearchMarks(root) {
  if (!root) return;
  const marks = root.querySelectorAll("mark.search-hit");
  if (!marks.length) return;
  const parents = new Set();
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parents.add(parent);
    parent.replaceChild(document.createTextNode(mark.textContent || ""), mark);
  }
  parents.forEach((parent) => parent.normalize());
}
function highlightReflowMatches(root, regex, kind = "html") {
  clearReflowSearchMarks(root);
  if (!root || !regex) return [];
  const re = new RegExp(regex.source, regex.flags.includes("g") ? regex.flags : `${regex.flags}g`);
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT"]);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.data) return NodeFilter.FILTER_REJECT;
      for (let p = node.parentElement; p && p !== root; p = p.parentElement) {
        if (SKIP.has(p.tagName)) return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const plans = [];
  const LIMIT = 2000;
  let total = 0;
  for (let node = walker.nextNode(); node && total < LIMIT; node = walker.nextNode()) {
    const text = node.data;
    re.lastIndex = 0;
    const ranges = [];
    let match;
    while ((match = re.exec(text)) && total < LIMIT) {
      if (match.index === re.lastIndex) re.lastIndex++;
      if (!match[0]) continue;
      const at = match.index;
      const parentText = node.parentElement?.textContent || text;
      const offset = parentText.indexOf(text);
      const base = offset >= 0 ? parentText : text;
      const pos = offset >= 0 ? offset + at : at;
      const snippet = base.slice(Math.max(0, pos - 42), pos + match[0].length + 72).replace(/\s+/g, " ").trim();
      ranges.push([at, at + match[0].length, total, snippet]);
      total++;
    }
    if (ranges.length) plans.push([node, ranges]);
  }
  const matches = [];
  for (const [node, ranges] of plans) {
    const text = node.data;
    const chapterEl = kind === "epub" ? node.parentElement?.closest?.(".epub-chapter") : null;
    const page = chapterEl ? Number(chapterEl.dataset.chapter) + 1 : 1;
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    for (const [start, end, hitIndex, snippet] of ranges) {
      if (start > cursor) fragment.append(document.createTextNode(text.slice(cursor, start)));
      const mark = document.createElement("mark");
      mark.className = "search-hit";
      mark.dataset.hitIndex = String(hitIndex);
      mark.textContent = text.slice(start, end);
      fragment.append(mark);
      matches.push({ kind, page, hitIndex, snippet });
      cursor = end;
    }
    if (cursor < text.length) fragment.append(document.createTextNode(text.slice(cursor)));
    node.parentNode?.replaceChild(fragment, node);
  }
  return matches;
}
function updateFindBar() {
  const bar = $("findBar");
  if (!bar) return;
  const active = Boolean(currentBook && searchRawQuery);
  bar.hidden = !active;
  if (!active) return;
  $("findBarQuery").textContent = searchRawQuery;
  $("findBarCount").textContent = searchMatches.length ? `${searchIndex + 1} / ${searchMatches.length}` : "0";
  $("findBarPrev").disabled = !searchMatches.length;
  $("findBarNext").disabled = !searchMatches.length;
}
function clearSearch() {
  ++searchToken;
  ++librarySearchToken;
  searchSignature = "";
  searchRawQuery = "";
  searchQuery = "";
  searchRegex = null;
  searchMatches = [];
  searchIndex = -1;
  if ($("searchInput")) $("searchInput").value = "";
  pendingSearchScroll = null;
  clearTextLayerSearchMarks($("textLayer"));
  clearTextLayerSearchMarks($("facingTextLayer"));
  document.querySelectorAll("#continuousView .textLayer").forEach((layer) => clearTextLayerSearchMarks(layer));
  if (currentBook?.kind === "html") htmlState.frame?.contentWindow?.postMessage({ paperHtml: "findClear" }, "*");
  clearReflowSearchMarks($("reflowReader"));
  if (codeWorkspace.active) {
    codeWorkspace.editor?.setSearch(null, -1);
    clearReflowSearchMarks($("codeWorkspace")?.querySelector(".ce-preview-pane"));
  }
  if (pdfDoc) refreshReflowSections();
  renderSearchResults();
}
// La coincidencia a la que ir: la elegida (página y cuál de ella) o, si no se
// eligió ninguna, la primera desde la página actual.
function searchTarget(page = 0, occurrence = 0) {
  const first = searchMatches.findIndex((match) => (page ? match.page === page : match.page >= currentPage));
  return first < 0 ? 0 : Math.min(searchMatches.length - 1, first + (page ? occurrence : 0));
}
async function search(query, { page = 0, occurrence = 0 } = {}) {
  const raw = (query ?? $("searchInput").value ?? "").trim();
  if (!raw) {
    clearSearch();
    return;
  }
  if (searchScope === "library") return searchLibrary(raw);
  if (!pdfDoc && !isTextBook(currentBook)) return;
  const regex = buildSearchRegex(raw);
  if (!regex) {
    toast("Expresión regular no válida");
    return;
  }
  const signature = currentSearchSignature(raw);
  // Repetir la misma búsqueda avanza a la siguiente coincidencia.
  if (signature === searchSignature && searchMatches.length) {
    if (page) await openSearchMatch(searchTarget(page, occurrence));
    else navigateSearch(1);
    return;
  }
  const token = ++searchToken;
  searchSignature = signature;
  searchRawQuery = raw;
  searchQuery = raw.toLowerCase();
  searchRegex = regex;
  searchMatches = [];
  searchIndex = -1;
  if (!pdfDoc && isTextBook(currentBook)) {
    if (codeWorkspace.active) {
      const mode = codeWorkspace.editor?.getMode();
      const preview = $("codeWorkspace")?.querySelector(".ce-preview-pane");
      if (mode === "code" || mode === "split") {
        clearReflowSearchMarks(preview);
        searchMatches = collectPageMatches(currentBook.kind === "html" ? htmlState.source : markdownContent, regex, 1).map((m, hitIndex) => ({
          ...m,
          kind: currentBook.kind,
          hitIndex,
        }));
      } else {
        codeWorkspace.editor?.setSearch(null, -1);
        searchMatches = highlightReflowMatches(preview, regex, currentBook.kind);
      }
      if (!searchMatches.length) {
        codeWorkspace.editor?.setSearch(null, -1);
        renderSearchResults();
        toast("Sin coincidencias");
        return;
      }
      searchIndex = 0;
      await openSearchMatch(0);
      toast(`${searchMatches.length} coincidencia${searchMatches.length > 1 ? "s" : ""}`);
      return;
    }
    if (currentBook.kind === "html" && htmlState.view === "original") {
      clearReflowSearchMarks($("reflowReader"));
      const findToken = ++htmlState.findToken;
      const msg = { paperHtml: "find", token: findToken, source: regex.source, flags: regex.flags, active: htmlState.pendingSearchJump ?? 0 };
      if (htmlState.frameReady && htmlState.frame?.contentWindow) {
        htmlState.frame.contentWindow.postMessage(msg, "*");
      } else {
        htmlState.pendingFind = msg;
      }
      return;
    }
    if (currentBook.kind === "html") {
      htmlState.pendingSearchJump = null;
      ensureHtmlReadable();
    }
    searchMatches = highlightReflowMatches($("reflowReader"), regex, currentBook.kind);
    if (!searchMatches.length) {
      renderSearchResults();
      toast("Sin coincidencias");
      return;
    }
    searchIndex = 0;
    await openSearchMatch(0);
    toast(`${searchMatches.length} coincidencia${searchMatches.length > 1 ? "s" : ""}`);
    return;
  }
  const indexed = currentDocPages();
  if (!indexed) showLoader(true, "Buscando…", `“${raw}”`);
  try {
    for (let i = 1; i <= pdfDoc.numPages; i++) {
      if (token !== searchToken) return;
      let text = indexed?.[i - 1];
      if (text == null) {
        const p = await getCachedPage(i);
        const tc = await getCachedTextContent(p);
        text = tc.items.map((x) => x.str).join(" ");
        $("loaderText").textContent = `Página ${i} de ${pdfDoc.numPages}`;
      }
      searchMatches.push(...collectPageMatches(text, regex, i));
    }
    if (!searchMatches.length) {
      renderSearchResults();
      toast("Sin coincidencias");
      return;
    }
    await openSearchMatch(searchTarget(page, occurrence));
    toast(`${searchMatches.length} coincidencia${searchMatches.length > 1 ? "s" : ""}`);
  } finally {
    showLoader(false);
  }
}
// Busca el término en el texto de todos los PDFs guardados en la biblioteca.
async function searchLibrary(raw) {
  const regex = buildSearchRegex(raw);
  if (!regex) {
    toast("Expresión regular no válida");
    return;
  }
  const token = ++searchToken;
  const libToken = ++librarySearchToken;
  searchSignature = currentSearchSignature(raw);
  searchRawQuery = raw;
  searchQuery = raw.toLowerCase();
  searchRegex = regex;
  searchMatches = [];
  searchIndex = -1;
  const records = [];
  for (const record of await dbAll()) {
    if (record.handle && !record.blob) record.blob = await linkedFile(record).catch(() => null);
    if (record.blob) records.push(record);
  }
  const cancelled = () => token !== searchToken || libToken !== librarySearchToken;
  showLoader(true, "Buscando en la biblioteca…", `“${raw}”`);
  try {
    for (let d = 0; d < records.length; d++) {
      if (cancelled()) return;
      const record = records[d];
      $("loaderText").textContent = `${record.name} · ${d + 1}/${records.length}`;
      try {
        // Cada documento se analiza una sola vez; después se busca en su
        // índice de texto guardado.
        let pages = record.id === currentBook?.id ? currentDocPages() : null;
        if (!pages) pages = (await getTextIndex(record.id))?.pages || null;
        if (!pages && (record.kind === "markdown" || record.kind === "code")) pages = [await record.blob.text()];
        if (!pages && record.kind === "epub") pages = await epubPlainPages(record);
        if (!pages && record.kind === "html") pages = await htmlPlainPages(record);
        if (!pages) {
          const doc =
            currentBook?.id === record.id && pdfDoc
              ? pdfDoc
              : await openPdfBlob(record.blob);
          try {
            pages = await extractDocumentText(doc, {
              isCancelled: cancelled,
              onProgress: (page, total) => {
                if (page % 10 === 0 || page === total) $("loaderText").textContent = `Indexando ${record.name} · página ${page} de ${total}`;
              },
            });
          } finally {
            if (doc !== pdfDoc) doc.destroy?.();
          }
          if (!pages) return;
          putTextIndex(record.id, pages).catch(() => {});
        }
        pages.forEach((text, i) => searchMatches.push(...collectPageMatches(text || "", regex, i + 1, { docId: record.id, docName: record.name })));
      } catch (error) {
        console.warn("No se pudo buscar en", record.name, error);
      }
    }
    if (!searchMatches.length) {
      renderSearchResults();
      toast("Sin coincidencias en la biblioteca");
      return;
    }
    searchIndex = 0;
    renderSearchResults();
    toast(
      `${searchMatches.length} coincidencia${searchMatches.length > 1 ? "s" : ""} en ${new Set(searchMatches.map((m) => m.docId)).size} documento(s)`,
    );
  } finally {
    showLoader(false);
  }
}
function updateSearchCounter() {
  const counter = $("searchCounter");
  if (counter) counter.textContent = searchMatches.length ? `${searchIndex + 1} / ${searchMatches.length}` : "—";
  updateFindBar();
}
async function openSearchMatch(index) {
  if (index < 0 || index >= searchMatches.length) return;
  refreshReflowSections();
  searchIndex = index;
  const match = searchMatches[index];
  if (match.docId && (match.docId !== currentBook?.id || requestedDocId !== match.docId)) {
    preserveSearchOnOpen = true;
    await openStored(match.docId);
    if (currentBook?.id !== match.docId) return;
    searchRegex = buildSearchRegex(searchRawQuery);
    searchQuery = searchRawQuery.toLowerCase();
  }
  if ((match.kind === "html" || match.kind === "epub" || match.kind === "markdown" || match.kind === "code") && isTextBook(currentBook) && !match.docId) {
    if (codeWorkspace.active) {
      const mode = codeWorkspace.editor?.getMode();
      if (mode === "code" || mode === "split") {
        codeWorkspace.editor?.setSearch(searchRegex, match.hitIndex ?? index);
      } else {
        const preview = $("codeWorkspace")?.querySelector(".ce-preview-pane");
        preview?.querySelector("mark.search-hit.active")?.classList.remove("active");
        const target = preview?.querySelector(`mark.search-hit[data-hit-index="${match.hitIndex}"]`);
        if (target) {
          target.classList.add("active");
          target.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }
      renderSearchResults();
      return;
    }
    if (currentBook.kind === "html" && htmlState.view === "original") {
      htmlState.frame?.contentWindow?.postMessage({ paperHtml: "findGo", index: match.hitIndex }, "*");
    } else {
      const reader = $("reflowReader");
      reader.querySelector("mark.search-hit.active")?.classList.remove("active");
      const target = reader.querySelector(`mark.search-hit[data-hit-index="${match.hitIndex}"]`);
      if (target) {
        target.classList.add("active");
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        if (currentBook.kind === "epub") requestAnimationFrame(updateEpubChrome);
      }
    }
    renderSearchResults();
    return;
  }
  if (!pdfDoc && currentBook?.kind === "epub") {
    scrollEpubTo(chapterAnchor(Math.max(0, (match.page || 1) - 1)), { smooth: true });
    renderSearchResults();
    return;
  }
  if (reflowMode && pdfDoc) {
    await jumpToPage(match.page);
    const section = $("reflowReader")?.querySelector(`.reflow-page[data-page="${match.page}"]`);
    if (section) {
      $("reflowReader").querySelectorAll("mark.search-hit.active").forEach((m) => m.classList.remove("active"));
      const marks = section.querySelectorAll("mark.search-hit");
      const target = marks[Math.min(marks.length - 1, Math.max(0, match.occurrence ?? 0))];
      if (target) {
        target.classList.add("active");
        centerElementInViewer(target);
      }
    }
    renderSearchResults();
    return;
  }
  if (viewMode === "continuous" && pdfDoc) {
    const slot = $("continuousView")?.children[match.page - 1];
    const layer = slot?.querySelector(".textLayer");
    if (slot && continuousRendered.has(match.page) && layer?.childElementCount) {
      if (match.page !== currentPage) {
        navBackStack.push(currentPage);
        if (navBackStack.length > 120) navBackStack.shift();
        navForwardStack = [];
        updateNavHistoryButtons();
        syncCurrentFromScroll(match.page);
      }
      paintSearchHits();
      if (!focusActivePdfSearchHit(match.page, { smooth: true })) scrollToContinuousPage(match.page);
    } else {
      pendingSearchScroll = { page: match.page, token: searchToken };
      await jumpToPage(match.page, { smooth: false });
      if (slot && !continuousRendered.has(match.page) && !contActive.has(slot)) {
        await iniciarDibujoContinuo(slot, "visible");
      } else {
        paintSearchHits();
        focusActivePdfSearchHit(match.page, { smooth: false });
      }
    }
    renderSearchResults();
    return;
  }
  const alreadyVisible = match.page === currentPage || (viewMode === "double" && !$("facingWrap").hidden && match.page === currentPage + 1);
  if (!alreadyVisible) await jumpToPage(match.page);
  paintSearchHits();
  focusActivePdfSearchHit(match.page, { smooth: true });
  renderSearchResults();
}
function navigateSearch(direction) {
  if (!searchMatches.length) return;
  openSearchMatch((searchIndex + direction + searchMatches.length) % searchMatches.length);
}


function showEmpty() {
  if (ttsActive) stopReadAloud();
  closeHtmlView();
  closeCodeWorkspace();
  renderFolderFiles();
  document.body.classList.remove("has-doc");
  setStickyPlacement(false);
  if (!$("notebookPanel").hidden) closeNotebook();
  setAutoScroll(false);
  closeStudy();
  if (rulerOn) {
    rulerOn = false;
    $("readingRuler").hidden = true;
  }
  updateRemainingTime();
  $("emptyState").hidden = false;
  $("canvasWrap").hidden = true;
  $("reflowReader").hidden = true;
  $("docTitle").textContent = "Paper Reader";
  $("docMeta").textContent = "Tus documentos se quedan en este dispositivo";
  $("pageStatus").textContent = "Sin documento";
  $("pageStatus").hidden = false;
  $("pageTotal").textContent = "";
  $("pageJump").hidden = true;
  $("toolbarPage").value = 1;
  $("toolbarPage").max = 1;
  $("toolbarPage").disabled = true;
  $("toolbarPageCount").textContent = "/ —";
  $("toolbarPrev").disabled = true;
  $("toolbarNext").disabled = true;
  $("pageScrubber").value = 1;
  $("pageScrubber").max = 1;
  $("pageScrubber").disabled = true;
  $("progressBar").style.width = "0";
  $("outlineList").innerHTML = "";
  $("annotationList").innerHTML = "";
  searchQuery = "";
  searchRawQuery = "";
  searchRegex = null;
  searchSignature = "";
  searchMatches = [];
  searchIndex = -1;
  renderSearchResults();
  resetThumbnails();
  renderBookmarks();
}

// Por debajo de 1180px la barra lateral es un cajón flotante (ver CSS).
function isDrawerLayout() {
  return window.innerWidth < 1180;
}
function toggleSidebar() {
  if (isDrawerLayout()) {
    document.body.classList.toggle("sidebar-open");
    return;
  }
  setSidebarCollapsed(!document.body.classList.contains("sidebar-collapsed"));
}
// Contraída o no se recuerda entre sesiones. Cuando la app la despliega por su
// cuenta (capas, citas…) no cuenta como una elección: `save: false`.
function setSidebarCollapsed(collapsed, { save = true } = {}) {
  const hadFocus = document.querySelector(".sidebar").contains(document.activeElement);
  document.body.classList.toggle("sidebar-collapsed", collapsed);
  if (save) kv.setItem("paper.sidebar-collapsed", collapsed ? "1" : "0");
  if (collapsed && hadFocus) $("openSidebar").focus({ preventScroll: true });
  scheduleLayoutRefit();
}
const SIDEBAR_MIN = 220;
const SIDEBAR_MAX = 480;
const SIDEBAR_DEFAULT = 272;
function setSidebarWidth(width, save = true) {
  const value = Math.round(Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, window.innerWidth * 0.4, width)));
  document.documentElement.style.setProperty("--sidebar-user-w", `${value}px`);
  $("sidebarResizer")?.setAttribute("aria-valuenow", String(value));
  if (save) kv.setItem("paper.sidebar-width", String(value));
  return value;
}
function sidebarWidth() {
  return document.querySelector(".sidebar").getBoundingClientRect().width;
}
// Tirador de un panel lateral: arrastrar, doble clic (ancho de fábrica) y
// flechas. Si se arrastra más allá de la mitad del mínimo, el panel se cierra.
function bindSideResizer(resizer, { widthAt, current, set, min, reset, collapse, grow }) {
  let drag = null;
  resizer.tabIndex = 0;
  resizer.addEventListener("pointerdown", (event) => {
    if (event.button) return;
    event.preventDefault();
    drag = { id: event.pointerId, x: event.clientX, moved: false, start: current(), collapse: false };
    resizer.setPointerCapture(event.pointerId);
    document.body.classList.add("split-resizing");
  });
  resizer.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    if (!drag.moved && Math.abs(event.clientX - drag.x) < 3) return;
    drag.moved = true;
    const width = widthAt(event.clientX);
    drag.collapse = width < min * 0.5;
    resizer.classList.toggle("will-collapse", drag.collapse);
    set(width, false);
  });
  const finish = (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const { moved, collapse: close, start } = drag;
    drag = null;
    resizer.classList.remove("will-collapse");
    document.body.classList.remove("split-resizing");
    if (!moved) return;
    // Al volver a abrirlo recupera el ancho que tenía antes de cerrarlo.
    set(close ? start : current());
    if (close) collapse();
    scheduleLayoutRefit();
  };
  resizer.addEventListener("pointerup", finish);
  resizer.addEventListener("pointercancel", finish);
  resizer.addEventListener("dblclick", () => {
    set(reset);
    scheduleLayoutRefit();
  });
  resizer.addEventListener("keydown", (event) => {
    const step = (event.shiftKey ? 64 : 16) * grow;
    const delta = { ArrowRight: step, ArrowLeft: -step }[event.key];
    if (delta) set(current() + delta);
    else if (event.key === "Enter") set(reset);
    else return;
    event.preventDefault();
    event.stopPropagation();
    scheduleLayoutRefit();
  });
}

// ---- Panel derecho ----
// El asistente y las notas, acoplados a la derecha: la página se estrecha en
// vez de quedar tapada. Si no cabe (tableta en vertical, móvil) o si se sueltan
// con «Separar», siguen siendo ventanas flotantes u hojas inferiores.
const DOCK_MIN_VIEWPORT = 900;
const DOCK_MIN = 320;
const DOCK_MAX = 640;
const DOCK_DEFAULT = 380;
// El chat solo existe mientras el documento está en una sesión de «Leer juntos».
const DOCK_PANELS = {
  assistant: { id: "assistantPanel", open: (options) => openAssistant(options), close: () => closeAssistant(), hide: () => hideAssistantPanel() },
  notes: { id: "notebookPanel", open: () => openNotebook(), close: () => closeNotebook(), hide: () => hideNotebookPanel() },
  chat: { id: "roomChat", open: (options) => openRoomChat(options), close: () => closeRoomChat(), hide: () => hideRoomChat() },
};
function dockPanelOpen(tab) {
  const panel = $(DOCK_PANELS[tab].id);
  return !panel.hidden && !(tab === "assistant" && panel.classList.contains("is-minimized"));
}
function dockWidth() {
  return dock.on ? dock.width : 0;
}
function dockPreferred() {
  return kv.getItem("paper.dock-mode") !== "floating";
}
// Ancho que puede tener ahora mismo, o 0 si no queda sitio para leer al lado.
function availableDockWidth(wanted) {
  if (!dockPreferred() || !currentBook || window.innerWidth < DOCK_MIN_VIEWPORT) return 0;
  const reading = splitOpen() || boardOpen() ? SPLIT_MIN_SIDE * 2 : 380;
  const room = document.querySelector(".main").clientWidth - reading;
  if (room < DOCK_MIN) return 0;
  return Math.round(Math.max(DOCK_MIN, Math.min(DOCK_MAX, room, wanted || Number(kv.getItem("paper.dock-width")) || DOCK_DEFAULT)));
}
// Único sitio que decide si los paneles van acoplados o flotando. Se llama al
// abrirlos o cerrarlos y cuando cambia el ancho de la zona de lectura.
function syncDock({ wanted = 0 } = {}) {
  const assistant = $("assistantPanel");
  const notes = $("notebookPanel");
  const openTabs = () => Object.keys(DOCK_PANELS).filter(dockPanelOpen);
  let open = openTabs();
  // Mientras se arrastra el tirador manda el ancho del arrastre.
  if (!wanted && dock.on && document.body.classList.contains("split-resizing")) wanted = dock.width;
  const width = open.length ? availableDockWidth(wanted) : 0;
  const on = width > 0;
  if (on) {
    // Acoplados comparten el sitio: solo se ve la pestaña activa.
    if (!open.includes(dock.tab)) dock.tab = open[0];
    for (const tab of open) if (tab !== dock.tab) DOCK_PANELS[tab].hide();
    open = openTabs();
  } else if (window.innerWidth <= 700 && open.includes("chat") && open.length > 1) {
    // En el móvil las hojas se taparían unas a otras.
    if (dock.tab !== "chat") hideRoomChat();
    else for (const tab of open) if (tab !== "chat") DOCK_PANELS[tab].hide();
    open = openTabs();
  }
  const switched = on !== dock.on;
  const changed = switched || width !== dock.width;
  dock.on = on;
  dock.width = width;
  document.body.classList.toggle("dock-open", on);
  document.body.style.setProperty("--dock-w", `${width}px`);
  $("sideDock").hidden = !on;
  for (const { id } of Object.values(DOCK_PANELS)) $(id).classList.toggle("is-docked", on);
  if (on) {
    assistant.style.cssText = "";
    notes.style.cssText = "";
    notes.classList.remove("is-minimized");
    $("dockResizer").setAttribute("aria-valuenow", String(width));
    kv.setItem("paper.dock-tab", dock.tab);
  } else if (switched) {
    if (!assistant.hidden) applyAssistantGeometry();
    if (!notes.hidden) {
      notes.classList.toggle("is-minimized", kv.getItem("paper.notes-minimized") === "1");
      applyNotesWindowGeometry();
    }
  }
  // Solo cuenta como cerrado si estaba abierto y ya no se ve ningún panel: al
  // arrancar, abrir el documento pasa por aquí antes de restaurarlo, y si es
  // que no cabe, volverá cuando haya sitio.
  if (on) kv.setItem("paper.dock-open", "1");
  else if (switched && !open.length) kv.setItem("paper.dock-open", "0");
  document.querySelectorAll("[data-dock-tab]").forEach((button) => {
    const active = button.dataset.dockTab === dock.tab;
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  });
  $("dockToggle").setAttribute("aria-pressed", String(on));
  if (!changed) return;
  if (splitOpen() || boardOpen()) applySplitWidth();
  if (!document.body.classList.contains("split-resizing")) scheduleLayoutRefit();
}
function openDockTab(tab) {
  if (tab === "chat" && !room) tab = "assistant";
  dock.tab = tab;
  DOCK_PANELS[tab].open();
}
function toggleDock() {
  if (!currentBook) return toast("Abre un documento primero");
  if (dock.on || dockPanelOpen(dock.tab)) DOCK_PANELS[dock.tab].close();
  else openDockTab(dock.tab);
}
function setDockPreferred(docked) {
  kv.setItem("paper.dock-mode", docked ? "docked" : "floating");
  syncDock();
  if (docked && !dock.on && window.innerWidth >= DOCK_MIN_VIEWPORT && !$(DOCK_PANELS[dock.tab].id).hidden) toast("Ahora no cabe junto a la página: se queda como ventana");
}
function setDockWidth(width, save = true) {
  const value = availableDockWidth(Math.max(DOCK_MIN, width));
  if (!value) return;
  if (save) kv.setItem("paper.dock-width", String(value));
  syncDock({ wanted: value });
}
function restoreDock() {
  if (!currentBook || dock.on || !dockPreferred() || kv.getItem("paper.dock-open") !== "1" || window.innerWidth < DOCK_MIN_VIEWPORT) return;
  if (dock.tab === "chat" && !room) dock.tab = "assistant";
  DOCK_PANELS[dock.tab].open({ focus: false });
}
function bindSidePanels() {
  const savedTab = kv.getItem("paper.dock-tab");
  if (DOCK_PANELS[savedTab]) dock.tab = savedTab;
  bindRoomChat();
  const saved = Number(kv.getItem("paper.sidebar-width"));
  const resizer = document.createElement("div");
  resizer.id = "sidebarResizer";
  resizer.className = "split-resizer sidebar-resizer";
  resizer.title = "Arrastra para cambiar el ancho · doble clic: ancho normal";
  for (const [name, value] of [["role", "separator"], ["aria-orientation", "vertical"], ["aria-label", "Ancho del panel lateral"], ["aria-valuemin", SIDEBAR_MIN], ["aria-valuemax", SIDEBAR_MAX], ["aria-valuenow", SIDEBAR_DEFAULT]]) resizer.setAttribute(name, value);
  document.querySelector(".app").append(resizer);
  if (saved) setSidebarWidth(saved, false);
  bindSideResizer(resizer, {
    widthAt: (x) => x,
    current: sidebarWidth,
    set: setSidebarWidth,
    min: SIDEBAR_MIN,
    reset: SIDEBAR_DEFAULT,
    grow: 1,
    collapse: () => setSidebarCollapsed(true),
  });
  bindSideResizer($("dockResizer"), {
    widthAt: (x) => document.querySelector(".main").getBoundingClientRect().right - x,
    current: dockWidth,
    set: setDockWidth,
    min: DOCK_MIN,
    reset: DOCK_DEFAULT,
    grow: -1,
    collapse: () => dock.on && toggleDock(),
  });
  setIcon("dockTabAssistant", "sparkles", "Asistente");
  setIcon("dockTabNotes", "notebook", "Notas");
  setIcon("dockTabChat", "chat", "Chat");
  setIcon("dockFloat", "detach");
  setIcon("dockClose", "close");
  setIcon("dockToggle", "panelRight");
  document.querySelectorAll("[data-dock-tab]").forEach((button) => (button.onclick = () => openDockTab(button.dataset.dockTab)));
  document.querySelectorAll("[data-dock-attach]").forEach((button) => {
    setIcon(button, "panelRight");
    button.onclick = () => {
      dock.tab = button.dataset.dockAttach;
      setDockPreferred(true);
    };
  });
  $("dockFloat").onclick = () => setDockPreferred(false);
  $("dockClose").onclick = toggleDock;
  $("dockToggle").onclick = toggleDock;
  // Los atajos se enseñan con las teclas del equipo.
  $("openSidebar").title = `Mostrar el panel lateral (${shortcutText("Ctrl", "B")})`;
  $("closeSidebar").title = `Ocultar el panel lateral (${shortcutText("Ctrl", "B")})`;
  $("dockToggle").title = `Panel derecho: asistente y notas (${shortcutText("Ctrl", "⇧", "B")})`;
  $("dockClose").title = `Cerrar el panel (${shortcutText("Ctrl", "⇧", "B")})`;
  // `sidebar-open` se quita desde muchos sitios: el estado se anuncia aquí.
  const announce = () => {
    const { classList } = document.body;
    const expanded = String(isDrawerLayout() ? classList.contains("sidebar-open") : !classList.contains("sidebar-collapsed"));
    if ($("openSidebar").getAttribute("aria-expanded") !== expanded) $("openSidebar").setAttribute("aria-expanded", expanded);
  };
  new MutationObserver(announce).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  announce();
  new ResizeObserver(() => syncDock()).observe(document.querySelector(".main"));
  // Con poco sitio (panel, pizarra o vista dividida) el pie se queda con lo
  // esencial en lugar de desbordarse.
  new ResizeObserver(() => {
    const width = $("viewer").clientWidth;
    document.body.classList.toggle("reading-narrow", width < 700);
    document.body.classList.toggle("reading-tight", width < 460);
  }).observe($("viewer"));
}
function scheduleLayoutRefit() {
  clearTimeout(layoutRefitTimer);
  if (pdfDoc) requestAnimationFrame(refitZoom);
  layoutRefitTimer = setTimeout(refitZoom, 240);
}
function setSidebarPanel(panel) {
  const panels = { contents: ["sidebarContentsPanel", "sidebarContentsTab"], notes: ["sidebarNotesPanel", "sidebarNotesTab"], refs: ["sidebarRefsPanel", "sidebarRefsTab"] };
  if (!panels[panel]) panel = "contents";
  for (const [name, [panelId, tabId]] of Object.entries(panels)) {
    $(panelId).hidden = name !== panel;
    $(tabId).classList.toggle("active", name === panel);
    $(tabId).setAttribute("aria-selected", String(name === panel));
  }
  if (panel === "refs") renderReferencesPanel();
}
$("fileInput").onchange = async (e) => {
  const files = [...(e.target.files || [])];
  e.target.value = "";
  await addFiles(files);
};
$("prevBtn").onclick = () => stepPage(-1);
$("nextBtn").onclick = () => stepPage(1);
$("toolbarPrev").onclick = () => stepPage(-1);
$("toolbarNext").onclick = () => stepPage(1);
$("navBack").onclick = navigateBack;
$("navForward").onclick = navigateForward;
document.querySelectorAll("[data-view-mode]").forEach((button) => {
  button.onclick = () => setViewMode(button.dataset.viewMode);
});
$("presentationBtn").onclick = () => {
  $("appearancePopover").classList.remove("open");
  enterPresentation();
};
$("pmPrev").onclick = () => stepPage(-1);
$("pmNext").onclick = () => stepPage(1);
$("pmExit").onclick = exitPresentation;
$("toolbarPage").onchange = (e) => {
  const page = Number(e.target.value);
  if (Number.isInteger(page) && pdfDoc) jumpToPage(page);
  else e.target.value = currentPage;
};
$("zoomIn").onclick = () => changeReaderZoom(ZOOM_STEP);
$("zoomOut").onclick = () => changeReaderZoom(-ZOOM_STEP);
$("zoomLabel").onclick = (event) => toggleZoomMenu(event);
$("fitBtn").onclick = fitWidth;
$("toolbarFitBtn").onclick = fitWidth;
$("bookmarkBtn").onclick = toggleBookmark;
$("searchBtn").onclick = () => search($("searchInput").value);
$("searchInput").onkeydown = (e) => {
  if (e.key === "Enter") {
    if (e.shiftKey && searchMatches.length) navigateSearch(-1);
    else search(e.target.value);
  }
};
// Opciones de búsqueda (mayúsculas, palabra completa, regex).
function applySearchOptionButtons() {
  $("searchCaseBtn")?.setAttribute("aria-pressed", String(searchOptions.caseSensitive));
  $("searchCaseBtn")?.classList.toggle("active", searchOptions.caseSensitive);
  $("searchWordBtn")?.setAttribute("aria-pressed", String(searchOptions.wholeWord));
  $("searchWordBtn")?.classList.toggle("active", searchOptions.wholeWord);
  $("searchRegexBtn")?.setAttribute("aria-pressed", String(searchOptions.regex));
  $("searchRegexBtn")?.classList.toggle("active", searchOptions.regex);
}
function toggleSearchOption(name) {
  searchOptions[name] = !searchOptions[name];
  if (name === "regex" && searchOptions.regex) searchOptions.wholeWord = false;
  setJSON("paper.search-options", searchOptions);
  applySearchOptionButtons();
  // Forzar una nueva búsqueda con las opciones actualizadas.
  searchSignature = "";
  if ($("searchInput").value.trim()) search($("searchInput").value);
}
$("searchCaseBtn").onclick = () => toggleSearchOption("caseSensitive");
$("searchWordBtn").onclick = () => toggleSearchOption("wholeWord");
$("searchRegexBtn").onclick = () => toggleSearchOption("regex");
$("searchPrev").onclick = () => navigateSearch(-1);
$("searchNext").onclick = () => navigateSearch(1);
$("searchClear").onclick = clearSearch;
$("findBarClose").onclick = clearSearch;
$("findBarPrev").onclick = () => navigateSearch(-1);
$("findBarNext").onclick = () => navigateSearch(1);
$("findBarQuery").onclick = () => openPalette(searchRawQuery, "search");
$("findBar").addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.stopPropagation();
    clearSearch();
  }
});
document.querySelectorAll("[data-search-scope]").forEach((button) => {
  button.onclick = () => {
    searchScope = button.dataset.searchScope;
    document.querySelectorAll("[data-search-scope]").forEach((other) =>
      other.classList.toggle("active", other === button),
    );
    searchSignature = "";
    if ($("searchInput").value.trim()) search($("searchInput").value);
  };
});
searchOptions = { ...searchOptions, ...getJSON("paper.search-options", {}) };
applySearchOptionButtons();
// Lectura en voz alta
$("readAloudBtn").onclick = toggleReadAloud;
$("ttsPlayPause").onclick = toggleTtsPlayPause;
$("ttsPrev").onclick = () => ttsSkip(-1);
$("ttsNext").onclick = () => ttsSkip(1);
$("ttsClose").onclick = stopReadAloud;
$("ttsRate").onchange = (event) => {
  ttsRate = Number(event.target.value) || 1;
  kv.setItem("paper.tts-rate", String(ttsRate));
  if (ttsActive && !ttsPaused) speakSentence();
};
$("ttsVoice").onchange = (event) => {
  ttsVoiceURI = event.target.value;
  kv.setItem("paper.tts-voice", ttsVoiceURI);
  if (ttsActive && !ttsPaused) speakSentence();
};
$("ttsTimer").onchange = (event) => {
  const value = event.target.value;
  ttsStopAt = value === "page" ? Infinity : Number(value) ? Date.now() + Number(value) * 60_000 : 0;
};
$("listenSelectionBtn").onclick = readAloudFromSelection;
if (speechSupported) {
  ttsRate = Number(kv.getItem("paper.tts-rate")) || 1;
  $("ttsRate").value = String(ttsRate);
  populateTtsVoices();
  window.speechSynthesis.addEventListener?.("voiceschanged", populateTtsVoices);
} else {
  $("readAloudBtn").disabled = true;
  $("readAloudBtn").title = "Lectura en voz alta no disponible en este navegador";
}
// Paleta de comandos y atajos
$("paletteBtn").onclick = () => openPalette("", "search");
if (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) {
  document.querySelectorAll(".palette-kbd").forEach((node) => (node.textContent = node.textContent.replace("Ctrl", "⌘")));
}
document.querySelectorAll("[data-palette-mode]").forEach((tab) => {
  tab.onclick = () => {
    setPaletteMode(tab.dataset.paletteMode);
    $("paletteInput").focus();
  };
});
$("paletteInput").addEventListener("input", () => renderPalette());
$("paletteInput").addEventListener("keydown", (event) => {
  if (event.key === "Tab") {
    // Tab cambia entre «Buscar» y «Acciones».
    event.preventDefault();
    setPaletteMode(paletteMode === "search" ? "actions" : "search");
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    movePaletteSelection(1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    movePaletteSelection(-1);
  } else if (event.key === "Enter") {
    event.preventDefault();
    runPaletteItem(paletteIndex);
  } else if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closePalette();
  }
});
$("paletteList").addEventListener("pointermove", (event) => {
  const item = event.target.closest("[data-palette-index]");
  if (!item) return;
  const next = Number(item.dataset.paletteIndex);
  if (next !== paletteIndex) movePaletteSelection(next - paletteIndex);
});
$("paletteList").addEventListener("click", (event) => {
  const item = event.target.closest("[data-palette-index]");
  if (item) runPaletteItem(Number(item.dataset.paletteIndex));
});
$("palette").addEventListener("pointerdown", (event) => {
  if (event.target === $("palette")) closePalette();
});
document.querySelectorAll("[data-palette-opt]").forEach((button) => {
  button.onclick = () => {
    const option = button.dataset.paletteOpt;
    searchOptions[option] = !searchOptions[option];
    if (option === "regex" && searchOptions.regex) searchOptions.wholeWord = false;
    setJSON("paper.search-options", searchOptions);
    applySearchOptionButtons();
    searchSignature = "";
    renderPalette(true);
    $("paletteInput").focus();
  };
});
$("closeShortcuts").onclick = closeShortcuts;
bindStickyInteractions();
bindNotebook();
bindReadingTools();
bindStudy();
bindOutline();
$("shortcutsPanel").addEventListener("pointerdown", (event) => {
  if (event.target === $("shortcutsPanel")) closeShortcuts();
});
// Tema de la app: claro, sepia, oscuro o «Automático» (sigue al sistema: claro
// de día y oscuro cuando el dispositivo está en modo oscuro).
// Lo básico son Claro y Oscuro (y «Automático», que alterna entre ellos según
// el dispositivo). Además hay temas de color: cada uno se apoya en la base
// clara u oscura (para que todo lo que depende de ella siga igual) y cambia
// solo la paleta con seis colores, de los que reader-v7.css deriva el resto.
const APP_THEMES = [["auto", "Automático", "contrast"], ["light", "Claro", "sun"], ["dark", "Oscuro", "moon"]];
// c = [fondo, superficie, texto, secundario, acento, error]
const APP_PALETTES = [
  { id: "sepia", name: "Sepia", base: "sepia", c: ["#f6eddb", "#e9dfca", "#43342a", "#7d6a58", "#9a5a24", "#b5432f"] },
  { id: "papel", name: "Papel", base: "light", c: ["#f2f0ea", "#e6e3da", "#26262b", "#a3a097", "#2f55d4", "#d43d2f"] },
  { id: "arena", name: "Arena", base: "light", c: ["#f4ede1", "#e9dfcf", "#3a3128", "#958676", "#b85f22", "#b8323a"] },
  { id: "lino", name: "Lino", base: "light", c: ["#f3f1e7", "#e6e3d4", "#2f3327", "#8f8e78", "#4f7d32", "#c0503a"] },
  { id: "menta", name: "Menta", base: "light", c: ["#e9f3ee", "#d9e9e1", "#1f3a30", "#8fb0a2", "#0f8a68", "#d1493f"] },
  { id: "cielo", name: "Cielo", base: "light", c: ["#eef4fb", "#dde8f5", "#1f2d3d", "#7d91a8", "#2672d6", "#d6455d"] },
  { id: "sakura", name: "Sakura", base: "light", c: ["#f7eef0", "#efdfe3", "#4a3540", "#b99aa5", "#c23d6f", "#8a2be2"] },
  { id: "medianoche", name: "Medianoche", base: "dark", c: ["#14161f", "#1c1f2b", "#e4e6f0", "#5a607a", "#8fb4ff", "#ff6b81"] },
  { id: "nordico", name: "Nórdico", base: "dark", c: ["#2b303b", "#343b48", "#e5e9f0", "#6f7a8f", "#88c0d0", "#d9727b"] },
  { id: "pizarra", name: "Pizarra", base: "dark", c: ["#22272e", "#2d333b", "#cdd9e5", "#66717e", "#6cb6ff", "#f47067"] },
  { id: "oceano", name: "Océano", base: "dark", c: ["#0b1a2a", "#10263b", "#dbe8f5", "#4e6a85", "#5ec2ff", "#ff7a85"] },
  { id: "bosque", name: "Bosque", base: "dark", c: ["#141c17", "#1b2620", "#dbe6d6", "#5c7364", "#9bd67a", "#f07a5a"] },
  { id: "lavanda", name: "Lavanda", base: "dark", c: ["#221d2e", "#2c2640", "#ece6f7", "#74698f", "#c6a0ff", "#ff7096"] },
  { id: "ambar", name: "Ámbar", base: "dark", c: ["#1d1a17", "#27231e", "#ede4d3", "#7a6f5f", "#f2b24a", "#e5604d"] },
  { id: "cafe", name: "Café", base: "dark", c: ["#1f1813", "#2a211a", "#eadbc8", "#7d6a58", "#d7b085", "#e8715c"] },
  { id: "solarizado", name: "Solarizado", base: "dark", c: ["#002b36", "#073642", "#eee8d5", "#5d7a83", "#e0b326", "#e5534b"] },
  { id: "carbon", name: "Carbón", base: "dark", c: ["#111111", "#1b1b1b", "#f2f2f2", "#5c5c5c", "#ffffff", "#ff5c5c"] },
];
const PALETTE_VARS = ["--p-bg", "--p-alt", "--p-text", "--p-sub", "--p-accent", "--p-err"];
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
let themeChoice = "light";
const findPalette = (id) => APP_PALETTES.find((palette) => palette.id === id);
const isThemeChoice = (id) => APP_THEMES.some(([themeId]) => themeId === id) || Boolean(findPalette(id));
function themeLabel(choice = themeChoice) {
  return findPalette(choice)?.name || APP_THEMES.find(([id]) => id === choice)?.[1] || "Claro";
}
function resolveTheme(choice) {
  if (choice === "auto") return systemDark.matches ? "dark" : "light";
  return findPalette(choice)?.base || choice;
}
function setTheme(choice) {
  themeChoice = isThemeChoice(choice) ? choice : "light";
  const theme = resolveTheme(themeChoice);
  const palette = findPalette(themeChoice);
  const root = document.documentElement;
  root.dataset.theme = theme;
  // Sepia es un tema completo de reader-v7.css; los demás se derivan de su paleta.
  if (palette && palette.base !== "sepia") {
    root.dataset.palette = palette.id;
    PALETTE_VARS.forEach((name, index) => root.style.setProperty(name, palette.c[index]));
  } else {
    delete root.dataset.palette;
    PALETTE_VARS.forEach((name) => root.style.removeProperty(name));
  }
  kv.setItem("paper.theme", themeChoice);
  syncThemeColor();
  $("themeSelect").value = theme;
  if ($("appearanceTheme")) $("appearanceTheme").value = theme;
  document.querySelectorAll("[data-theme-choice]").forEach((button) => button.classList.toggle("active", button.dataset.themeChoice === theme));
  // Claro / Oscuro se ven elegidos también con un tema de color de esa base.
  const baseChoice = palette ? (palette.base === "dark" ? "dark" : "light") : themeChoice;
  document.querySelectorAll("[data-app-theme]").forEach((button) => {
    const id = button.dataset.appTheme;
    button.setAttribute("aria-checked", String(findPalette(id) ? id === themeChoice : id === baseChoice));
  });
  document.querySelectorAll("[data-theme-current]").forEach((label) => {
    label.textContent = palette ? palette.name : "";
    label.style.setProperty("--tc-bg", palette?.c[0] || "");
    label.style.setProperty("--tc-accent", palette?.c[4] || "");
  });
  const toggle = $("libraryThemeBtn");
  if (toggle) toggle.innerHTML = iconSvg(theme === "dark" ? "moon" : "sun");
}
systemDark.addEventListener?.("change", () => themeChoice === "auto" && setTheme("auto"));
document.addEventListener("click", (event) => {
  const option = event.target.closest?.("[data-app-theme]");
  if (option) setTheme(option.dataset.appTheme);
  if (event.target.closest?.("[data-open-themes]")) {
    closeViewMenu();
    openThemeSheet({ section: "app" });
  }
});
function appThemeSwitchHtml() {
  return `<div class="vm-segmented vm-small app-theme-switch" role="radiogroup" aria-label="Tema de la app">${APP_THEMES.map(([id, label, icon]) => `<button type="button" role="radio" data-app-theme="${id}" aria-checked="${id === themeChoice}" title="${id === "auto" ? "Automático: claro u oscuro según tu dispositivo" : `Tema ${label.toLowerCase()}`}" aria-label="${label}">${iconSvg(icon)}<span>${id === "auto" ? "Auto" : label}</span></button>`).join("")}</div>`;
}
// Tarjetas de los temas de color, agrupadas en claros y oscuros.
function appPaletteGridHtml() {
  const card = (palette) =>
    `<button type="button" role="radio" class="theme-card" data-app-theme="${palette.id}" aria-checked="${palette.id === themeChoice}" style="--tc-bg:${palette.c[0]};--tc-alt:${palette.c[1]};--tc-text:${palette.c[2]};--tc-sub:${palette.c[3]};--tc-accent:${palette.c[4]};--tc-err:${palette.c[5]}"><span class="theme-card-name">${palette.name}</span><span class="theme-card-lines" aria-hidden="true"><i></i><i></i></span><span class="theme-card-dots" aria-hidden="true"><i></i><i></i><i></i></span></button>`;
  const group = (title, list) => `<div class="theme-group"><div class="theme-group-title">${title}</div><div class="theme-cards" role="radiogroup" aria-label="Temas ${title.toLowerCase()}">${list.map(card).join("")}</div></div>`;
  return group("Claros", APP_PALETTES.filter((palette) => palette.base !== "dark")) + group("Oscuros", APP_PALETTES.filter((palette) => palette.base === "dark"));
}
function nextTheme() {
  const order = APP_THEMES.map(([id]) => id);
  const current = order.includes(themeChoice) ? themeChoice : resolveTheme(themeChoice) === "dark" ? "dark" : "light";
  setTheme(order[(order.indexOf(current) + 1) % order.length]);
  toast(`Tema: ${themeLabel()}`);
}
// ---- Menú «Más» del móvil ----
// La cabecera del móvil solo muestra buscar, IA, Ink y Vista; el resto de
// herramientas que en escritorio están en la barra se abren desde aquí.
// Un botón de la barra superior que se ve en pantalla: lo que ya está a mano no
// se repite en el menú «Más».
function toolbarButtonShown(id) {
  const button = $(id);
  if (!button || button.hidden) return false;
  const r = button.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= window.innerWidth + 1 && getComputedStyle(button).visibility !== "hidden";
}
// ---- Menú principal («⋯») ----
// Todo lo que la app sabe hacer, ordenado por temas y con su atajo. Los
// botones de la barra son accesos rápidos a lo más usado; el menú es el sitio
// donde siempre está todo (antes varias funciones solo salían en Ctrl K).
function openReferences() {
  if (isDrawerLayout()) document.body.classList.add("sidebar-open");
  else if (document.body.classList.contains("sidebar-collapsed")) setSidebarCollapsed(false, { save: false });
  setSidebarPanel("refs");
}
function mainMenuSections() {
  const hasDoc = Boolean(currentBook);
  const hasPdf = Boolean(pdfDoc);
  const pdfView = hasPdf && !reflowMode;
  const marked = isCurrentBookmarked();
  const mod = keyLabel("Ctrl");
  const sections = [
    { title: "Documento", items: [
      { id: "library", icon: "library", label: "Biblioteca", run: () => $("homeBtn").click() },
      { id: "link-folder", icon: "link", label: "Vincular carpeta", when: linkedFoldersSupported(), run: linkComputerFolder },
      { id: "unlink-folder", icon: "close", label: "Desvincular carpeta", when: linkedRoots.size > 0, run: chooseUnlink },
      { id: "search", icon: "search", label: "Buscar", keys: [mod, "F"], when: hasDoc, run: () => openPalette("", "search") },
      { id: "share", icon: "share", label: shareLabel(), when: hasDoc, run: () => shareDocument() },
      { id: "print", icon: "printer", label: "Imprimir", when: hasPdf || currentBook?.kind === "html", run: printDocument },
      { id: "pdf", icon: "download", label: isXfaDocument() || isFormDocument() ? "Guardar formulario" : "Guardar PDF anotado", when: hasPdf, run: exportAnnotatedPdf },
      { id: "extract", icon: "scissors", label: "Extraer páginas", when: hasPdf, run: extractPages },
      { id: "refs", icon: "quote", label: "Referencias y cita", when: hasPdf, run: openReferences },
    ] },
    { title: "Vista", items: [
      { id: "reflow", icon: "type", label: reflowMode ? (hasPdf ? "Ver el PDF original" : "Ver original") : "Modo lectura", when: hasPdf || currentBook?.kind === "html", active: reflowMode, run: () => setReadingMode(reflowMode ? "pdf" : "reflow") },
      { id: "html-code", icon: "pen", label: htmlState.view === "code" ? "Ver original" : "Editar el código", when: currentBook?.kind === "html", active: htmlState.view === "code", run: () => setReadingMode(htmlState.view === "code" ? "pdf" : "code") },
      { id: "themes", icon: "textSize", label: "Temas y ajustes", when: hasDoc, run: openThemeSheet },
      { id: "split", icon: "split", label: splitOpen() ? "Cerrar la vista dividida" : "Vista dividida", keys: ["D"], when: hasDoc && window.innerWidth >= SPLIT_MIN_VIEWPORT, active: splitOpen(), run: toggleSplitView },
      { id: "rotate", icon: "rotate", label: "Girar páginas", keys: ["R"], when: pdfView, run: () => $("rotateBtn").click() },
      { id: "thumbs", icon: "grid", label: "Miniaturas", when: pdfView, run: toggleThumbnails },
      { id: "layers", icon: "layers", label: "Capas", when: pdfView && Boolean(layerConfig), run: openLayers },
      { id: "present", icon: "present", label: "Presentación", keys: ["P"], when: pdfView, run: enterPresentation },
      { id: "focus", icon: "maximize", label: "Pantalla completa", keys: ["F"], when: hasDoc, run: toggleFocusMode },
    ] },
    { title: "Anotar", items: [
      { id: "ink", icon: "highlighter", label: "Resaltar y dibujar", when: pdfView, active: markerMode, run: () => $("markerModeBtn").click() },
      { id: "sticky", icon: "sticky", label: "Nota en la página", keys: ["N"], when: pdfView, run: () => setStickyPlacement(true) },
      { id: "notes", icon: "notebook", label: "Cuaderno de notas", keys: ["C"], when: hasDoc, run: toggleNotebook },
      { id: "board", icon: "board", label: "Pizarra", keys: ["W"], when: hasDoc, active: boardOpen(), run: toggleBoard },
      { id: "bookmark", icon: "bookmark", label: marked ? "Quitar marcador" : currentBook?.kind === "html" ? "Marcar esta posición" : currentBook?.kind === "epub" ? "Marcar este capítulo" : "Marcar esta página", keys: ["B"], when: hasDoc, active: marked, run: toggleBookmark },
      { id: "markdown", icon: "copy", label: "Exportar notas", when: hasDoc, run: exportMarkdown },
    ] },
    { title: "Estudiar e IA", items: [
      { id: "assistant", icon: "sparkles", label: "Asistente", keys: ["I"], when: hasDoc, run: () => toggleAssistant() },
      { id: "summary", icon: "sparkles", label: "Resumir esta página", when: hasDoc, run: () => runAssistantAction("summary", { kind: "page" }) },
      { id: "crop", icon: "crop", label: "Recortar para la IA", when: pdfView, run: () => openCapture() },
      { id: "study", icon: "check", label: "Estudiar tarjetas", keys: ["E"], when: hasDoc, run: () => openStudy() },
      { id: "read", icon: "volume", label: ttsActive ? "Detener la lectura" : "Leer en voz alta", when: hasDoc, active: ttsActive, run: () => $("readAloudBtn").click() },
    ] },
    { title: "Herramientas", items: [
      { id: "ocr", icon: "scan", label: "Reconocer texto (OCR)", when: hasPdf, run: () => runOcr("all") },
      { id: "ruler", icon: "ruler", label: "Regla de lectura", keys: ["G"], when: hasDoc, active: rulerOn, run: () => $("rulerBtn").click() },
      { id: "autoscroll", icon: "autoScroll", label: "Auto-scroll", keys: ["A"], when: hasDoc, active: autoScroll.on, run: () => setAutoScroll(!autoScroll.on) },
      { id: "copytext", icon: "copy", label: "Copiar texto de la página", when: hasPdf, run: copyPageText },
      { id: "image", icon: "image", label: "Página como imagen", when: hasPdf, run: exportPageImage },
      { id: "diagnose", icon: "gauge", label: "Diagnóstico de la página", when: hasPdf, run: diagnosePage },
    ] },
    { title: "Paper Reader", items: [
      { id: "theme", icon: document.documentElement.dataset.theme === "dark" ? "moon" : "sun", label: `Tema: ${themeLabel()}`, run: nextTheme },
      { id: "appthemes", icon: "palette", label: "Temas de color", run: () => openThemeSheet({ section: "app" }) },
      { id: "backup", icon: "database", label: "Copia y sincronización", run: openDataPanel },
      { id: "shortcuts", icon: "keyboard", label: "Atajos de teclado", keys: ["?"], run: openShortcuts },
      { id: "actions", icon: "command", label: "Todas las acciones", keys: [mod, "K"], run: () => openPalette("", "actions") },
    ] },
  ];
  return sections.map((section) => ({ ...section, items: section.items.filter((item) => item.when !== false) })).filter((section) => section.items.length);
}
function mobileMoreItems() {
  return mainMenuSections().flatMap((section) => section.items);
}
function openMobileMore() {
  let sheet = $("mobileMore");
  if (!sheet) {
    sheet = document.createElement("div");
    sheet.id = "mobileMore";
    sheet.className = "mobile-more";
    document.body.append(sheet);
    sheet.addEventListener("click", (event) => {
      const button = event.target.closest("[data-mm]");
      if (event.target.closest("[data-mm-close]") || button) closeMobileMore();
      if (button) mobileMoreItems().find((item) => item.id === button.dataset.mm)?.run();
    });
    sheet.addEventListener("keydown", (event) => {
      const rows = [...sheet.querySelectorAll("[data-mm]")];
      const index = rows.indexOf(document.activeElement);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        rows[(index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
      }
    });
  }
  const touch = matchMedia("(hover: none)").matches;
  sheet.innerHTML = `<div class="mm-backdrop" data-mm-close></div><section class="mm-sheet" role="menu" aria-label="Menú"><div class="mm-grip" aria-hidden="true"></div><div class="mm-sections">${mainMenuSections()
    .map((section) => `<div class="mm-section"><div class="mm-title" role="presentation">${section.title}</div><div class="mm-grid">${section.items
      .map((item) => `<button type="button" role="menuitem" data-mm="${item.id}"${item.active ? ' aria-pressed="true"' : ""}>${iconSvg(item.icon)}<span>${item.label}</span>${item.keys && !touch ? `<kbd>${item.keys.join(" ")}</kbd>` : ""}</button>`)
      .join("")}</div></div>`)
    .join("")}</div></section>`;
  // En iPad y escritorio, desplegable bajo el botón; en el móvil, hoja inferior.
  // Se decide antes de mostrarlo para que no arranque como hoja inferior.
  const anchor = $("mobileMoreBtn")?.getBoundingClientRect();
  const popover = window.innerWidth > 700 && anchor?.width > 0;
  sheet.classList.toggle("is-popover", popover);
  const panel = sheet.querySelector(".mm-sheet");
  if (popover) {
    panel.style.top = `${Math.round(anchor.bottom + 8)}px`;
    panel.style.right = `${Math.max(8, Math.round(window.innerWidth - anchor.right))}px`;
  }
  sheet.hidden = false;
  requestAnimationFrame(() => sheet.classList.add("is-open"));
  $("mobileMoreBtn")?.setAttribute("aria-expanded", "true");
}
function closeMobileMore() {
  const sheet = $("mobileMore");
  if (!sheet || sheet.hidden) return false;
  sheet.classList.remove("is-open");
  sheet.hidden = true;
  $("mobileMoreBtn")?.setAttribute("aria-expanded", "false");
  return true;
}
function configureMobileMore() {
  const actions = document.querySelector(".toolbar-actions");
  if (!actions || $("mobileMoreBtn")) return;
  const button = document.createElement("button");
  button.id = "mobileMoreBtn";
  button.type = "button";
  button.className = "btn icon mobile-more-btn";
  button.title = "Menú: todas las funciones";
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  setIcon(button, "more");
  button.onclick = () => ($("mobileMore") && !$("mobileMore").hidden ? closeMobileMore() : openMobileMore());
  actions.append(button);
  // Al girar el iPad o cambiar el tamaño, el menú abierto ya no encaja.
  window.addEventListener("resize", () => closeMobileMore());
}
// La barra de estado del móvil toma el color de la cabecera del tema activo.
function syncThemeColor() {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  requestAnimationFrame(() => {
    const color = getComputedStyle(document.querySelector(".toolbar") || document.body).backgroundColor;
    if (color && color !== "rgba(0, 0, 0, 0)") meta.content = color;
  });
}
$("themeSelect").onchange = (e) => setTheme(e.target.value);
if ($("appearanceTheme")) $("appearanceTheme").onchange = (e) => setTheme(e.target.value);
$("openSidebar").onclick = toggleSidebar;
$("sidebarContentsTab").onclick = () => setSidebarPanel("contents");
$("sidebarNotesTab").onclick = () => setSidebarPanel("notes");
$("closeSidebar").onclick = () => {
  if (isDrawerLayout()) document.body.classList.remove("sidebar-open");
  else setSidebarCollapsed(true);
};
bindLibrary();
$("rotateBtn").onclick = async () => {
  if (!pdfDoc || isRotating) return;
  isRotating = true;
  const button = $("rotateBtn"),
    wasOpen = !$("thumbnailRail").hidden;
  button.disabled = true;
  try {
    rotation = (rotation + 90) % 360;
    resetThumbnails();
    if (viewMode === "continuous") refreshCurrentView();
    else await renderPage(currentPage);
    if (wasOpen) toggleThumbnails();
    toast(rotation ? `Páginas giradas ${rotation}° · vuelve a pulsar para seguir girando` : "Páginas en su orientación original");
  } finally {
    button.disabled = false;
    isRotating = false;
  }
};
$("viewRotateBtn").onclick = () => $("rotateBtn").click();
$("thumbBtn").onclick = toggleThumbnails;
$("closeThumbs").onclick = toggleThumbnails;
function fullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}
function updateFocusButton(active = Boolean(fullscreenElement())) {
  const button = $("focusBtn");
  setIcon(button, active ? "minimize" : "maximize");
  button.title = active ? "Salir de pantalla completa" : "Pantalla completa";
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-pressed", String(active));
}
function setReaderChromeHidden(hidden, refit = true) {
  document.body.classList.toggle("reader-chrome-hidden", hidden);
  if (hidden) {
    document.body.classList.remove("sidebar-open");
    $("toolPopover").classList.remove("open");
    $("appearancePopover").classList.remove("open");
    $("inkColorCard")?.setAttribute("hidden", "");
    hideAnnotationActions();
  }
  if (refit && pdfDoc) requestAnimationFrame(refitZoom);
}
async function toggleFocusMode() {
  const nativeFullscreen = Boolean(fullscreenElement());
  const active = nativeFullscreen || document.body.classList.contains("focus-mode");
  if (active) {
    const exit = nativeFullscreen && (document.exitFullscreen || document.webkitExitFullscreen);
    if (exit) await exit.call(document);
    else {
      document.body.classList.remove("focus-mode");
      setReaderChromeHidden(false);
      updateFocusButton(false);
    }
    return;
  }
  document.body.classList.add("focus-mode");
  setReaderChromeHidden(true, false);
  updateFocusButton(true);
  const request = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
  try {
    if (request) await request.call(document.documentElement, { navigationUI: "hide" });
    else toast("Modo inmersivo activado");
  } catch {
    toast("Modo inmersivo activado");
  }
  if (pdfDoc) requestAnimationFrame(refitZoom);
}
function syncFullscreenState() {
  const active = Boolean(fullscreenElement());
  // Si el usuario abandona la pantalla completa desde el navegador, salimos
  // también del modo presentación para no dejar la interfaz oculta.
  if (!active && presentationMode) {
    exitPresentation();
    return;
  }
  document.body.classList.toggle("focus-mode", active);
  if (!active) setReaderChromeHidden(false, false);
  updateFocusButton(active);
  if (pdfDoc) requestAnimationFrame(refitZoom);
}
$("focusBtn").onclick = toggleFocusMode;
document.addEventListener("fullscreenchange", syncFullscreenState);
document.addEventListener("webkitfullscreenchange", syncFullscreenState);

// Tocar la página muestra u oculta la interfaz, en cualquier modo (página,
// doble, continuo o lectura). Con el dedo también vale tocar sobre el texto
// (un toque no selecciona); con el ratón, solo fuera del texto, para no
// estorbar al seleccionar.
let paperTap = null;
// Doble toque: amplía la zona que se toca y, repetido, vuelve al zoom de
// antes. El toque simple espera un instante por si llega el segundo.
let lastPageTap = null;
let tapZoom = null;
async function toggleTapZoom(clientX, clientY) {
  if (tapZoom && tapZoom.doc === pdfDoc && Math.abs(scale - tapZoom.scale) < 0.02) {
    const { before } = tapZoom;
    tapZoom = null;
    if (before.mode === "custom") return setZoom(before.scale, zoomAnchor(clientX, clientY));
    return applyZoomMode(before.mode);
  }
  const before = { mode: zoomMode, scale };
  const slot = viewMode === "continuous" ? document.elementFromPoint(clientX, clientY)?.closest(".cont-page") : null;
  const box = slot?.getBoundingClientRect();
  await setZoom(Math.min(MAX_ZOOM, scale * 2), slot ? null : zoomAnchor(clientX, clientY));
  tapZoom = { doc: pdfDoc, scale, before };
  if (!slot?.isConnected) return;
  const now = slot.getBoundingClientRect();
  $("viewer").scrollBy({ left: now.left + ((clientX - box.left) / box.width) * now.width - clientX, top: now.top + ((clientY - box.top) / box.height) * now.height - clientY, behavior: "auto" });
}
let viewerScrolledAt = 0;
$("viewer").addEventListener("scroll", () => {
  viewerScrolledAt = performance.now();
  cancelDetailWork();
  scheduleDetail(220);
}, { passive: true });
window.addEventListener("resize", () => scheduleDetail(300), { passive: true });
$("viewer").addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || document.body.classList.contains("ink-drawing-mode") || !currentBook) return;
  paperTap = { id: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now(), selection: window.getSelection()?.toString() || "", editorOpen: !$("annotationEditor").hidden || Boolean($("annotationActions")?.classList.contains("show")) };
});
$("viewer").addEventListener("pointercancel", () => { paperTap = null; });
$("viewer").addEventListener("pointerup", (event) => {
  if (!paperTap || paperTap.id !== event.pointerId) return;
  const tap = paperTap;
  paperTap = null;
  const moved = Math.hypot(event.clientX - tap.x, event.clientY - tap.y);
  const touch = event.pointerType !== "mouse";
  if (moved > (touch ? 12 : 8) || performance.now() - tap.time > 600 || markerMode || eraserMode || stickyPlacement) return;
  if (document.body.classList.contains("ink-drawing-mode") || $("captureOverlay").classList.contains("show")) return;
  if (event.target.closest("a, button, input, textarea, select, label, .sticky-pin, .hover-preview, .annotation-actions, #annotationEditor, .annotation-object")) return;
  // Un toque sobre un resaltado o subrayado abre su editor (y no oculta la
  // interfaz). Se comprueba antes de nada porque el toque cae sobre el texto.
  const annotationId = !tap.selection.trim() ? textAnnotationAt(event.clientX, event.clientY) : "";
  if (annotationId) {
    setTimeout(() => {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.toString().trim()) return;
      openAnnotationEditor(annotationId);
    }, touch ? 60 : 0);
    return;
  }
  if (!touch && event.target.closest(".textLayer span, #reflowReader p, #reflowReader li, #reflowReader h2, #reflowReader h3")) return;
  if (!event.target.closest("#canvasWrap, #facingWrap, #continuousView, #reflowReader, #viewer")) return;
  // Un toque que cierra una selección o el editor de una anotación no alterna
  // la interfaz.
  if (tap.selection.trim() || tap.editorOpen) return;
  // Ni el que detiene un desplazamiento con inercia: en el móvil se tocaba
  // para frenar el scroll y la cabecera desaparecía sin querer.
  if (touch && viewerScrolledAt > tap.time - 250) return;
  // Con el dedo, los bordes pasan página (como en un lector de libros); el
  // centro muestra u oculta la interfaz y, con dos toques, amplía.
  const edge = touch && !presentationMode ? readingEdgeAt(event.clientX) : 0;
  const zoomable = touch && Boolean(pdfDoc) && !reflowMode && !presentationMode && !edge;
  const earlier = lastPageTap;
  lastPageTap = null;
  if (zoomable && earlier && performance.now() - earlier.time < 330 && Math.hypot(event.clientX - earlier.x, event.clientY - earlier.y) < 36) {
    clearTimeout(earlier.timer);
    toggleTapZoom(event.clientX, event.clientY);
    return;
  }
  const pageTap = { time: performance.now(), x: event.clientX, y: event.clientY, timer: 0 };
  if (zoomable) lastPageTap = pageTap;
  setTimeout(() => {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim()) return;
    if (touch && !presentationMode && previewCitationAtTap(event.target, event.clientX, event.clientY)) {
      if (lastPageTap === pageTap) lastPageTap = null;
      return;
    }
    if (presentationMode) {
      // En presentación, el toque avanza (mitad derecha) o retrocede (izquierda).
      const rect = $("viewer").getBoundingClientRect();
      stepPage(event.clientX < rect.left + rect.width / 2 ? -1 : 1);
      return;
    }
    if (edge) return advanceReading(edge);
    const toggle = () => setReaderChromeHidden(!document.body.classList.contains("reader-chrome-hidden"));
    if (!zoomable) toggle();
    else if (lastPageTap === pageTap) pageTap.timer = setTimeout(toggle, 270);
  }, touch ? 60 : 0);
});
// Salida siempre visible del modo inmersivo: en móviles no hay tecla Esc y
// en iPhone no existe la pantalla completa del navegador.
function exitImmersive() {
  if (presentationMode) return exitPresentation();
  if (fullscreenElement() || document.body.classList.contains("focus-mode")) return toggleFocusMode();
  setReaderChromeHidden(false);
}
(() => {
  const button = document.createElement("button");
  button.id = "immersiveExit";
  button.className = "immersive-exit";
  button.type = "button";
  button.title = "Mostrar los controles (Esc)";
  button.setAttribute("aria-label", "Salir del modo inmersivo y mostrar los controles");
  button.innerHTML = iconSvg("minimize");
  button.onclick = exitImmersive;
  document.body.append(button);
})();
$("pageJump").onchange = (e) => {
  const page = Number(e.target.value);
  if (Number.isInteger(page) && pdfDoc) jumpToPage(page);
  else if (pdfDoc) e.target.value = currentPage;
};
$("pageScrubber").oninput = (e) => scheduleScrubPage(Number(e.target.value));
$("viewer").addEventListener("scroll", onContinuousScroll, { passive: true });
$("viewer").addEventListener("scroll", onReflowScroll, { passive: true });
$("viewer").addEventListener("wheel", (event) => {
  // Ctrl/⌘ + rueda (o pellizco de trackpad) hace zoom sobre el punto que se
  // está mirando. El documento se vuelve a renderizar, no se escala por CSS.
  if (!(event.ctrlKey || event.metaKey) || !pdfDoc || reflowMode) return;
  event.preventDefault();
  wheelZoomDelta += Math.max(-0.28, Math.min(0.28, -event.deltaY * 0.002));
  wheelZoomAnchor = zoomAnchor(event.clientX, event.clientY);
  if (wheelZoomFrame) return;
  wheelZoomFrame = requestAnimationFrame(() => {
    const delta = wheelZoomDelta;
    const anchor = wheelZoomAnchor;
    wheelZoomFrame = 0;
    wheelZoomDelta = 0;
    wheelZoomAnchor = null;
    zoom(delta, anchor);
  });
}, { passive: false });
$("exportNotes").onclick = exportAnnotations;
$("exportMarkdown").onclick = exportMarkdown;
$("exportAnnotatedPdf").onclick = exportAnnotatedPdf;
$("roomChip").onclick = openRoomPanel;
$("shareBtn").onclick = () => (closeViewMenu(), shareDocument());
$("printBtn").onclick = () => (closeViewMenu(), printDocument());
$("extractPagesBtn").onclick = () => (closeViewMenu(), extractPages());
$("annotationImportInput").onchange = async (event) => {
  const [file] = event.target.files || [];
  if (file) await importAnnotationBackup(file);
  event.target.value = "";
};
$("importPdfAnnotations").onclick = importEmbeddedPdfAnnotations;
$("toolsBtn").onclick = () => {
  const pop = $("toolPopover"),
    isOpen = pop.classList.toggle("open");
  $("toolsBtn").setAttribute("aria-expanded", String(isOpen));
};
$("appearanceBtn").onclick = () => {
  const pop = $("appearancePopover"),
    isOpen = pop.classList.toggle("open");
  $("appearanceBtn").setAttribute("aria-expanded", String(isOpen));
};
document.querySelectorAll("[data-reader-margin]").forEach(
  (button) =>
    (button.onclick = () => {
      const margin = button.dataset.readerMargin;
      $("viewer").classList.remove("margin-compact", "margin-wide");
      if (margin !== "normal") $("viewer").classList.add(`margin-${margin}`);
      kv.setItem("paper.reader-margin", margin);
      document
        .querySelectorAll("[data-reader-margin]")
        .forEach((item) => item.classList.toggle("active", item === button));
    }),
);
// Posición de lectura dentro del modo lectura: página y fracción recorrida de
// esa página, para conservarla al cambiar tamaño, fuente o ancho.
function reflowReadingAnchor() {
  if (!reflowMode || reflowBuiltFor !== currentBook?.id) return null;
  const viewer = $("viewer");
  const section = $("reflowReader").querySelector(`.reflow-page[data-page="${currentPage}"]`);
  if (!section) return null;
  return { page: currentPage, ratio: Math.max(0, Math.min(1, (viewer.scrollTop - section.offsetTop) / Math.max(1, section.offsetHeight))) };
}
function restoreReflowAnchor(anchor) {
  if (!anchor) return;
  const section = $("reflowReader").querySelector(`.reflow-page[data-page="${anchor.page}"]`);
  if (section) $("viewer").scrollTop = section.offsetTop + anchor.ratio * section.offsetHeight;
}
// ---- Temas y ajustes de lectura (como en Libros de Apple) ----
// Se aplican al Modo lectura de los PDF, a los Markdown y a los EPUB. Los
// temas predefinidos cambian también el color de página de los PDF.
// Las tipografías de Libros de Apple vienen con iPadOS/macOS; en otros
// sistemas se usa la más parecida. (Comillas simples: van dentro de atributos.)
const READER_FONTS = [
  { id: "sans", label: "Sistema", stack: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'Helvetica Neue', Arial, sans-serif" },
  { id: "newyork", label: "New York", stack: "ui-serif, 'New York', 'Iowan Old Style', Georgia, serif" },
  { id: "serif", label: "Charter", stack: "Charter, 'Bitstream Charter', 'Iowan Old Style', Georgia, serif" },
  { id: "georgia", label: "Georgia", stack: "Georgia, 'Times New Roman', serif" },
  { id: "iowan", label: "Iowan", stack: "'Iowan Old Style', 'Palatino Linotype', Georgia, serif" },
  { id: "palatino", label: "Palatino", stack: "Palatino, 'Palatino Linotype', 'Book Antiqua', Georgia, serif" },
  { id: "athelas", label: "Athelas", stack: "Athelas, Charter, Georgia, serif" },
  { id: "times", label: "Times", stack: "'Times New Roman', Times, serif" },
  { id: "seravek", label: "Seravek", stack: "Seravek, 'Gill Sans', 'Gill Sans MT', 'Segoe UI', sans-serif" },
  { id: "avenir", label: "Avenir", stack: "'Avenir Next', Avenir, 'Segoe UI', 'Helvetica Neue', sans-serif" },
  { id: "humanist", label: "Humanista", stack: "'Trebuchet MS', Verdana, 'Segoe UI', sans-serif" },
  { id: "mono", label: "Mono", stack: "'SF Mono', SFMono-Regular, Menlo, Consolas, monospace" },
];
// Un solo color de página para el PDF y para el Modo lectura / EPUB: cada tono
// tiene su papel de lectura equivalente.
const READER_THEME_FOR_TONE = { paper: "paper", cream: "warm", sepia: "sepia", mint: "mint", gray: "gray", quiet: "quiet", graphite: "graphite", night: "night", "night-warm": "night-warm", custom: "custom" };
const TONE_FOR_READER_THEME = Object.fromEntries(Object.entries(READER_THEME_FOR_TONE).map(([tone, theme]) => [theme, tone]));
const CUSTOM_PAPER_DEFAULT = { bg: "#f3ead7", fg: "#2b2118" };
function customPaper() {
  const valid = (value, fallback) => (/^#[0-9a-f]{6}$/i.test(value || "") ? value : fallback);
  return { bg: valid(kv.getItem("paper.custom-bg"), CUSTOM_PAPER_DEFAULT.bg), fg: valid(kv.getItem("paper.custom-fg"), CUSTOM_PAPER_DEFAULT.fg) };
}
function colorIsDark(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.18;
}
const READER_PRESETS = [
  { id: "original", label: "Original", theme: "paper", font: "sans", bold: false, tone: "paper" },
  { id: "quiet", label: "Silencio", theme: "quiet", font: "sans", bold: false, tone: "quiet" },
  { id: "paper", label: "Papel", theme: "warm", font: "serif", bold: false, tone: "cream" },
  { id: "bold", label: "Negrita", theme: "paper", font: "sans", bold: true, tone: "paper" },
  { id: "calm", label: "Calma", theme: "sepia", font: "palatino", bold: false, tone: "sepia" },
  { id: "focus", label: "Enfoque", theme: "night", font: "serif", bold: false, tone: "night" },
];
const READER_DEFAULTS = { size: 20, font: "sans", bold: false, leading: 1.65, letter: 0, word: 0, measure: 760, alignment: "left", hyphens: false, columns: "auto", theme: "paper" };
const clampPref = (value, min, max, fallback) => {
  // Sin valor guardado (null o "") se usa el predeterminado, no el mínimo.
  if (value === null || value === undefined || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
};
// Preferencias actuales; las versiones anteriores guardaban preajustes
// («compacto», «amplio», «estrecho»…) que se traducen a valores.
function readerPrefs() {
  const get = (name) => kv.getItem(`paper.reflow-${name}`);
  const spacing = get("spacing");
  const width = get("width");
  const font = get("font");
  return {
    size: clampPref(get("size"), 12, 40, READER_DEFAULTS.size),
    font: READER_FONTS.some((item) => item.id === font) ? font : READER_DEFAULTS.font,
    bold: get("bold") === "1",
    leading: clampPref(get("leading"), 1.1, 2.4, spacing === "compact" ? 1.35 : spacing === "relaxed" ? 1.95 : READER_DEFAULTS.leading),
    letter: clampPref(get("letter"), 0, 0.15, get("tracking") === "open" ? 0.025 : 0),
    word: clampPref(get("word"), 0, 0.5, 0),
    measure: clampPref(get("measure"), 480, 1280, ({ narrow: 680, normal: 760, wide: 1040, fluid: 1280 })[width] || READER_DEFAULTS.measure),
    alignment: get("alignment") === "justify" ? "justify" : "left",
    hyphens: get("hyphens") === "1",
    columns: ["1", "2"].includes(get("columns")) ? get("columns") : "auto",
    theme: READER_THEME_FOR_TONE[currentPageTone()] || READER_DEFAULTS.theme,
  };
}
function setReaderPref(name, value) {
  kv.setItem(`paper.reflow-${name}`, typeof value === "boolean" ? (value ? "1" : "") : String(value));
  applyReflowPreferences();
}
function activeReaderPreset(prefs = readerPrefs()) {
  return READER_PRESETS.find((preset) => preset.theme === prefs.theme && preset.font === prefs.font && preset.bold === prefs.bold)?.id || "";
}
function applyReaderPreset(id) {
  const preset = READER_PRESETS.find((item) => item.id === id);
  if (!preset) return;
  kv.setItem("paper.reflow-font", preset.font);
  kv.setItem("paper.reflow-bold", preset.bold ? "1" : "");
  setPageColor(preset.tone, { quiet: true });
  applyReflowPreferences();
}
// Aplica el aspecto de lectura a un lector (el real o la vista previa).
function styleReader(element, prefs = readerPrefs()) {
  const font = READER_FONTS.find((item) => item.id === prefs.font) || READER_FONTS[0];
  element.style.setProperty("--reflow-size", `${prefs.size}px`);
  element.style.setProperty("--reflow-leading", String(prefs.leading));
  element.style.setProperty("--reflow-width", `${prefs.measure}px`);
  element.style.setProperty("--reflow-tracking", prefs.letter ? `${prefs.letter}em` : "normal");
  element.style.setProperty("word-spacing", prefs.word ? `${prefs.word}em` : "normal");
  element.style.setProperty("font-family", font.stack, "important");
  element.classList.remove("font-serif", "font-humanist", "font-mono", "font-palatino", "font-avenir", "columns-1", "columns-2", "columns-auto", "align-justify");
  if (prefs.font !== "sans") element.classList.add(`font-${prefs.font}`);
  element.classList.add(`columns-${prefs.columns}`);
  element.classList.toggle("align-justify", prefs.alignment === "justify");
  element.classList.toggle("is-bold", prefs.bold);
  element.classList.toggle("hyphenate", prefs.hyphens);
  element.dataset.readerTheme = prefs.theme;
  const custom = customPaper();
  element.style.setProperty("--reader-bg", custom.bg);
  element.style.setProperty("--reader-fg", custom.fg);
  const dark = ["quiet", "graphite", "night", "night-warm"].includes(prefs.theme) || (prefs.theme === "custom" && colorIsDark(custom.bg));
  element.toggleAttribute("data-reader-dark", dark);
}
function applyReflowPreferences() {
  const anchor = reflowReadingAnchor();
  const prefs = readerPrefs();
  styleReader($("reflowReader"), prefs);
  const mdPreview = $("codeWorkspace")?.querySelector(".ce-preview-pane");
  if (mdPreview && codeWorkspace.kind === "markdown") styleReader(mdPreview, prefs);
  if (reflowMode && $("zoomLabel")) {
    $("zoomLabel").textContent = `${prefs.size}px`;
    $("zoomLabel").title = `Tamaño de lectura ${prefs.size}px`;
  }
  refreshThemeSheet();
  updateViewMenu();
  if (anchor) requestAnimationFrame(() => restoreReflowAnchor(anchor));
}
// Texto de muestra para la vista previa: lo que se está leyendo, si hay.
function themeSampleNodes() {
  const reader = $("reflowReader");
  const viewer = $("viewer");
  if (reflowMode && !reader.hidden) {
    const top = viewer.getBoundingClientRect().top;
    const blocks = [...reader.querySelectorAll("h1, h2, h3, p")].filter((node) => node.textContent.trim().length > 2);
    const start = Math.max(0, blocks.findIndex((node) => node.getBoundingClientRect().bottom > top + 40));
    const picked = [];
    let chars = 0;
    for (const node of blocks.slice(start)) {
      if (chars > 520) break;
      const clone = document.createElement(/^H/.test(node.tagName) ? "h3" : "p");
      const text = node.textContent.replace(/\s+/g, " ").trim();
      clone.textContent = text.length > 600 - chars ? `${text.slice(0, 600 - chars).replace(/\s+\S*$/, "")}…` : text;
      picked.push(clone);
      chars += text.length;
    }
    if (picked.length) return picked;
  }
  const heading = document.createElement("h3");
  heading.textContent = "Capítulo 1";
  const paragraph = document.createElement("p");
  paragraph.textContent = "Era un día luminoso y frío de abril, y los relojes daban las trece. La lectura se adapta a ti: elige la letra, el tamaño y el espacio entre líneas, y mira aquí cómo quedará antes de volver a la página.";
  return [heading, paragraph];
}
async function themePagePreview() {
  if (!pdfDoc || reflowMode) return null;
  const page = await pdfDoc.getPage(currentPage);
  const base = page.getViewport({ scale: 1, rotation });
  const viewport = page.getViewport({ scale: 220 / base.width, rotation });
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport, transform: [dpr, 0, 0, dpr, 0, 0] }).promise;
  const frame = document.createElement("div");
  frame.className = "ts-page";
  frame.append(canvas);
  return frame;
}
function themeSheetHtml() {
  const range = (name, label, min, max, step, minLabel, maxLabel) => `<label class="ts-range"><span class="ts-range-head"><span>${label}</span><output data-ts-output="${name}"></output></span><span class="ts-range-row"><small>${minLabel}</small><input type="range" data-ts-range="${name}" min="${min}" max="${max}" step="${step}" aria-label="${label}"><small>${maxLabel}</small></span></label>`;
  const toggle = (name, label, hint = "") => `<button type="button" class="ts-toggle" data-ts-toggle="${name}" role="switch" aria-checked="false"><span><strong>${label}</strong>${hint ? `<small>${hint}</small>` : ""}</span><i aria-hidden="true"></i></button>`;
  const segmented = (name, label, options) => `<div class="ts-row"><span class="ts-row-label">${label}</span><div class="ts-segmented" role="radiogroup" aria-label="${label}">${options.map(([value, text]) => `<button type="button" role="radio" data-ts-choice="${name}" data-value="${value}">${text}</button>`).join("")}</div></div>`;
  return `<div class="ts-backdrop" data-ts-close></div><section class="ts-card" role="dialog" aria-modal="true" aria-labelledby="themeSheetTitle"><header class="ts-head"><strong id="themeSheetTitle">Temas y ajustes</strong><button type="button" class="ts-close" data-ts-close aria-label="Cerrar">${iconSvg("close")}</button></header><div class="ts-preview" id="themePreview" aria-label="Vista previa"></div><div class="ts-scroll"><div class="ts-presets" role="radiogroup" aria-label="Temas">${READER_PRESETS.map((preset) => `<button type="button" role="radio" class="ts-preset" data-ts-preset="${preset.id}" data-reader-theme="${preset.theme}"><span class="ts-preset-aa${preset.bold ? " is-bold" : ""}" data-font-sample="${preset.font}">Aa</span><span class="ts-preset-name">${preset.label}</span></button>`).join("")}</div><div class="ts-section-title">Texto</div><p class="ts-note" id="themePdfNote" hidden>Letra, tamaño y espaciado se aplican en el Modo lectura, los Markdown y los EPUB. <button type="button" data-ts-reflow>Leer este PDF en Modo lectura</button></p><div class="ts-size"><button type="button" data-ts-size="-1" aria-label="Letra más pequeña">A</button><input type="range" data-ts-range="size" min="12" max="40" step="1" aria-label="Tamaño de letra"><button type="button" data-ts-size="1" aria-label="Letra más grande">A</button><output class="ts-size-value" data-ts-output="size"></output></div><div class="ts-fonts" role="radiogroup" aria-label="Tipo de letra">${READER_FONTS.map((font) => `<button type="button" role="radio" data-ts-choice="font" data-value="${font.id}"><span data-font-sample="${font.id}">Aa</span><small>${font.label}</small></button>`).join("")}</div>${toggle("bold", "Texto en negrita")}${range("leading", "Interlineado", 1.1, 2.4, 0.05, "Junto", "Amplio")}${range("letter", "Espacio entre letras", 0, 0.15, 0.005, "Normal", "Abierto")}${range("word", "Espacio entre palabras", 0, 0.5, 0.02, "Normal", "Abierto")}${range("measure", "Ancho de línea", 480, 1280, 20, "Estrecho", "Ancho")}${segmented("alignment", "Alineación", [["left", "Izquierda"], ["justify", "Justificado"]])}${toggle("hyphens", "Separar palabras", "Guiones al final de línea")}${segmented("columns", "Columnas", [["auto", "Auto"], ["1", "Una"], ["2", "Dos"]])}<div class="ts-section-title">Color de página</div><div class="ts-tones" role="radiogroup" aria-label="Color de página">${PAGE_TONES.map((tone) => `<button type="button" role="radio" data-page-color="${tone.id}" aria-label="${tone.label}"><i></i><small>${tone.label}</small></button>`).join("")}</div><div class="ts-custom" id="themeCustom" hidden><label><input type="color" data-ts-color="bg" aria-label="Color del fondo"><span><strong>Fondo</strong><small data-ts-color-value="bg"></small></span></label><label><input type="color" data-ts-color="fg" aria-label="Color del texto"><span><strong>Texto</strong><small data-ts-color-value="fg"></small></span></label><p>El fondo se aplica también a las páginas del PDF; el color del texto, al Modo lectura y los EPUB.</p></div><p class="ts-hint">Se aplica a los PDF y al Modo lectura (también a los EPUB).</p><div class="ts-section-title" id="themeSheetApp">Tema de la app</div>${appThemeSwitchHtml().replace("vm-small ", "ts-app-modes ")}<p class="ts-hint ts-app-hint">O elige un tema de color. Se aplica a toda la app.</p><div class="ts-palettes">${appPaletteGridHtml()}</div><button type="button" class="ts-reset" data-ts-reset>Restablecer ajustes de lectura</button></div></section>`;
}
let themePreviewToken = 0;
function refreshThemeSheet({ sample = false } = {}) {
  const sheet = $("themeSheet");
  if (!sheet || sheet.hidden) return;
  const prefs = readerPrefs();
  const formats = { size: (v) => `${v} px`, leading: (v) => Number(v).toFixed(2), letter: (v) => (Number(v) ? `${Number(v).toFixed(3)} em` : "Normal"), word: (v) => (Number(v) ? `${Number(v).toFixed(2)} em` : "Normal"), measure: (v) => `${v} px` };
  sheet.querySelectorAll("[data-ts-range]").forEach((input) => {
    if (document.activeElement !== input) input.value = String(prefs[input.dataset.tsRange]);
  });
  sheet.querySelectorAll("[data-ts-output]").forEach((output) => (output.textContent = formats[output.dataset.tsOutput]?.(prefs[output.dataset.tsOutput]) ?? ""));
  sheet.querySelectorAll("[data-ts-toggle]").forEach((button) => button.setAttribute("aria-checked", String(Boolean(prefs[button.dataset.tsToggle]))));
  sheet.querySelectorAll("[data-ts-choice]").forEach((button) => button.setAttribute("aria-checked", String(String(prefs[button.dataset.tsChoice]) === button.dataset.value)));
  const preset = activeReaderPreset(prefs);
  sheet.querySelectorAll("[data-ts-preset]").forEach((button) => button.setAttribute("aria-checked", String(button.dataset.tsPreset === preset)));
  const tone = currentPageTone();
  sheet.querySelectorAll("[data-page-color]").forEach((button) => {
    button.classList.toggle("active", button.dataset.pageColor === tone);
    button.setAttribute("aria-checked", String(button.dataset.pageColor === tone));
  });
  const custom = customPaper();
  $("themeCustom").hidden = tone !== "custom";
  sheet.querySelectorAll("[data-ts-color]").forEach((input) => {
    if (document.activeElement !== input) input.value = custom[input.dataset.tsColor];
  });
  sheet.querySelectorAll("[data-ts-color-value]").forEach((label) => (label.textContent = custom[label.dataset.tsColorValue].toUpperCase()));
  const pdfPage = Boolean(pdfDoc && !reflowMode);
  $("themePdfNote").hidden = !pdfPage;
  sheet.classList.toggle("is-pdf", pdfPage);
  // Vista previa: el texto con el aspecto elegido (o la página del PDF).
  const preview = $("themePreview");
  let sampleBox = preview.querySelector(".ts-sample");
  if (!sampleBox) {
    sampleBox = document.createElement("div");
    sampleBox.className = "reflow-reader ts-sample";
    preview.append(sampleBox);
  }
  if (sample || !sampleBox.childNodes.length) sampleBox.replaceChildren(...themeSampleNodes());
  styleReader(sampleBox, prefs);
  sampleBox.hidden = pdfPage;
  if (pdfPage && (sample || !preview.querySelector(".ts-page"))) {
    const token = ++themePreviewToken;
    themePagePreview().then((node) => {
      if (token !== themePreviewToken || !node) return;
      preview.querySelector(".ts-page")?.remove();
      preview.prepend(node);
    });
  }
  if (!pdfPage) preview.querySelector(".ts-page")?.remove();
}
function openThemeSheet(options = {}) {
  const section = options?.section;
  let sheet = $("themeSheet");
  if (!sheet) {
    sheet = document.createElement("div");
    sheet.id = "themeSheet";
    sheet.className = "theme-sheet";
    sheet.hidden = true;
    sheet.innerHTML = themeSheetHtml();
    // Cada «Aa» con su tipografía (se asigna desde aquí: los nombres llevan
    // comillas y no pueden ir dentro del atributo style del HTML).
    sheet.querySelectorAll("[data-font-sample]").forEach((sample) => {
      sample.style.fontFamily = READER_FONTS.find((font) => font.id === sample.dataset.fontSample)?.stack || "";
    });
    document.body.append(sheet);
    sheet.addEventListener("click", (event) => {
      const target = event.target.closest("button, [data-ts-close]");
      if (!target) return;
      if (target.matches("[data-ts-close]")) return closeThemeSheet();
      if (target.dataset.tsPreset) return applyReaderPreset(target.dataset.tsPreset);
      if (target.dataset.tsChoice) return setReaderPref(target.dataset.tsChoice, target.dataset.value);
      if (target.dataset.tsToggle) return setReaderPref(target.dataset.tsToggle, target.getAttribute("aria-checked") !== "true");
      if (target.dataset.tsSize) return setReaderPref("size", clampPref(readerPrefs().size + Number(target.dataset.tsSize), 12, 40, 20));
      if (target.dataset.pageColor) {
        setPageColor(target.dataset.pageColor);
        return refreshThemeSheet();
      }
      if (target.dataset.appTheme) return requestAnimationFrame(() => refreshThemeSheet());
      if (target.matches("[data-ts-reflow]")) {
        return setReadingMode("reflow").then(() => refreshThemeSheet({ sample: true }));
      }
      if (target.matches("[data-ts-reset]")) {
        ["size", "spacing", "font", "columns", "width", "tracking", "alignment", "theme", "bold", "leading", "letter", "word", "measure", "hyphens"].forEach((name) => kv.removeItem(`paper.reflow-${name}`));
        applyReflowPreferences();
        toast("Ajustes de lectura restablecidos");
      }
    });
    sheet.addEventListener("input", (event) => {
      const input = event.target.closest("[data-ts-range]");
      if (input) setReaderPref(input.dataset.tsRange, input.value);
      const color = event.target.closest("[data-ts-color]");
      if (color) setCustomPaper(color.dataset.tsColor, color.value);
    });
    sheet.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      closeThemeSheet();
    });
  }
  sheet.hidden = false;
  document.body.classList.add("theme-sheet-open");
  refreshThemeSheet({ sample: true });
  requestAnimationFrame(() => sheet.classList.add("is-open"));
  sheet.querySelector(".ts-close").focus({ preventScroll: true });
  setTheme(themeChoice);
  if (section === "app") requestAnimationFrame(() => $("themeSheetApp")?.scrollIntoView({ block: "start" }));
}
function closeThemeSheet() {
  const sheet = $("themeSheet");
  if (!sheet || sheet.hidden) return false;
  sheet.classList.remove("is-open");
  sheet.hidden = true;
  document.body.classList.remove("theme-sheet-open");
  return true;
}
function currentReadingMode() {
  if (currentBook?.kind === "html" && htmlState.view === "code") return "code";
  return reflowMode ? "reflow" : "pdf";
}
async function setReadingMode(mode, pdfView = DEFAULT_PDF_VIEW) {
  if (currentBook?.kind === "html") {
    await setHtmlView(mode);
    return;
  }
  const wasReflow = reflowMode;
  reflowMode = mode === "reflow";
  if (reflowMode && viewMode !== "single") {
    // La lectura maquetada usa el motor de página única.
    if (viewMode === "continuous") teardownContinuous();
    viewMode = "single";
    document.querySelectorAll("[data-view-mode]").forEach((button) =>
      button.classList.toggle("active", button.dataset.viewMode === "single"),
    );
    $("viewer").classList.remove("double-mode");
    $("continuousView").hidden = true;
    $("facingWrap").hidden = true;
  }
  kv.setItem("paper.reading-mode", mode);
  document.body.classList.toggle("reflow-mode", reflowMode);
  if (!reflowMode) teardownReflowDocument();
  $("markerModeBtn").disabled = reflowMode;
  $("eraserModeBtn").disabled = reflowMode;
  $("reflowControls").hidden = !reflowMode;
  document.querySelectorAll("[data-reading-mode]").forEach((button) => button.classList.toggle("active", button.dataset.readingMode === mode));
  if (reflowMode) applyReflowPreferences();
  else updateZoomLabel();
  if (pdfDoc && wasReflow && !reflowMode) await setViewMode(pdfView, { silent: true });
  else if (pdfDoc) await renderPage(currentPage);
  if (reflowMode) {
    $("inkStrip")?.setAttribute("hidden", "");
    $("inkColorCard")?.setAttribute("hidden", "");
    document.body.classList.remove("ink-toolbar-open");
    toast("Modo Lectura activado");
  }
}
// ---- Menú «Vista» ----
// Ordenado por lo que más se usa y según el modo: en el Modo lectura y en los
// EPUB/Markdown no aparecen el diseño de página, los márgenes ni la imagen de
// la página; la altura de la regla solo con la regla puesta. El aspecto
// (letra, tamaño, colores, tema) vive en «Temas y ajustes».
function closeViewMenu() {
  $("appearancePopover")?.classList.remove("open");
  $("appearanceBtn")?.setAttribute("aria-expanded", "false");
}
function updateViewMenu() {
  const menu = $("appearancePopover");
  if (!menu) return;
  const textBook = isTextBook(currentBook);
  menu.classList.toggle("is-reflow", reflowMode || textBook);
  $("viewModeSection").hidden = (textBook && currentBook?.kind !== "html") || !currentBook;
  const originalLabel = menu.querySelector('[data-reading-mode="pdf"]')?.lastChild;
  if (originalLabel?.nodeType === Node.TEXT_NODE) originalLabel.nodeValue = currentBook?.kind === "html" ? "Original" : "PDF original";
  menu.querySelectorAll("[data-reading-mode]").forEach((button) => button.setAttribute("aria-checked", String(button.dataset.readingMode === currentReadingMode())));
  const codeButton = menu.querySelector('[data-reading-mode="code"]');
  if (codeButton) codeButton.hidden = currentBook?.kind !== "html";
  menu.querySelectorAll("[data-view-mode]").forEach((button) => button.setAttribute("aria-checked", String(button.dataset.viewMode === viewMode)));
  menu.querySelectorAll("[data-reader-margin]").forEach((button) => button.setAttribute("aria-checked", String(button.classList.contains("active"))));
  menu.querySelectorAll("[data-draw-engine]").forEach((button) => button.setAttribute("aria-checked", String(button.dataset.drawEngine === motorElegido())));
  $("viewRulerSizes").hidden = !rulerOn;
  const prefs = readerPrefs();
  const font = READER_FONTS.find((item) => item.id === prefs.font) || READER_FONTS[0];
  const tone = PAGE_TONES.find((item) => item.id === currentPageTone());
  $("viewAspectSample").style.fontFamily = font.stack;
  $("viewAspectSample").style.fontWeight = prefs.bold ? "700" : "";
  $("viewAspectSummary").textContent = [font.label, `${prefs.size} px`, tone?.label].filter(Boolean).join(" · ");
}
function buildReflowControls() {
  const menu = $("appearancePopover");
  if (!menu || menu.dataset.bound) return;
  menu.dataset.bound = "1";
  menu.querySelectorAll("[data-vm-icon]").forEach((holder) => (holder.innerHTML = iconSvg(holder.dataset.vmIcon)));
  $("viewMenuClose").innerHTML = iconSvg("close");
  $("viewMenuClose").onclick = closeViewMenu;
  menu.querySelectorAll("[data-reading-mode]").forEach((button) => (button.onclick = () => setReadingMode(button.dataset.readingMode).then(updateViewMenu)));
  menu.querySelectorAll("[data-draw-engine]").forEach((button) => (button.onclick = () => setDrawEngine(button.dataset.drawEngine)));
  $("openThemeSheet").onclick = () => {
    closeViewMenu();
    openThemeSheet();
  };
  // Cualquier cambio dentro del menú (diseño, márgenes, regla…) lo refresca.
  menu.addEventListener("click", () => requestAnimationFrame(updateViewMenu));
  $("appearanceBtn").addEventListener("click", updateViewMenu);
  updateViewMenu();
}
// ---- Color de página ----
// Un único tono para todas las páginas del PDF (en cualquier vista: página,
// doble página, scroll continuo y vista dividida), que se recuerda entre
// documentos. Los tonos claros tiñen el papel; los oscuros invierten la página
// conservando los colores de figuras y resaltados.
const PAGE_TONES = [
  { id: "paper", label: "Blanco" },
  { id: "cream", label: "Crema" },
  { id: "sepia", label: "Sepia" },
  { id: "mint", label: "Menta" },
  { id: "gray", label: "Gris" },
  { id: "quiet", label: "Silencio" },
  { id: "graphite", label: "Grafito" },
  { id: "night", label: "Noche" },
  { id: "night-warm", label: "Noche cálida" },
  { id: "custom", label: "Personalizado" },
];
// Nombres antiguos de la versión con color por página.
const LEGACY_PAGE_TONES = { warm: "cream" };
function currentPageTone() {
  // Antes el papel del Modo lectura se elegía aparte: si solo había ese, se usa.
  const stored = kv.getItem("paper.page-tone") || kv.getItem("paper.page-color") || TONE_FOR_READER_THEME[kv.getItem("paper.reflow-theme")] || "paper";
  const tone = LEGACY_PAGE_TONES[stored] || stored;
  return PAGE_TONES.some((item) => item.id === tone) ? tone : "paper";
}
function updatePageColor() {
  pageColor = currentPageTone();
  const root = document.documentElement;
  if (pageColor === "paper") delete root.dataset.pageTone;
  else root.dataset.pageTone = pageColor;
  // Tonos oscuros: la página se invierte. El personalizado lo es si su fondo es oscuro.
  const custom = customPaper();
  root.style.setProperty("--custom-page-color", custom.bg);
  const wasDark = root.hasAttribute("data-page-dark");
  root.toggleAttribute("data-page-dark", ["quiet", "graphite", "night", "night-warm"].includes(pageColor) || (pageColor === "custom" && colorIsDark(custom.bg)));
  if (wasDark !== root.hasAttribute("data-page-dark")) refreshImagePatches();
  document.querySelectorAll("[data-page-color]").forEach((button) => {
    button.classList.toggle("active", button.dataset.pageColor === pageColor);
    button.setAttribute("aria-pressed", String(button.dataset.pageColor === pageColor));
  });
}
function setCustomPaper(part, value) {
  if (!/^#[0-9a-f]{6}$/i.test(value)) return;
  kv.setItem(`paper.custom-${part}`, value);
  if (currentPageTone() !== "custom") kv.setItem("paper.page-tone", "custom");
  updatePageColor();
  applyReflowPreferences();
}
function setPageColor(color, { quiet = false } = {}) {
  kv.setItem("paper.page-tone", color);
  updatePageColor();
  const tone = PAGE_TONES.find((item) => item.id === color);
  if (tone && !quiet) toast(`Páginas en ${tone.label.toLowerCase()}`);
  applyReflowPreferences();
}
function buildPageColorControls() {
  const section = $("pageColors");
  if (!section || section.childElementCount) return;
  section.innerHTML = PAGE_TONES.map((tone) => `<button type="button" data-page-color="${tone.id}" title="${tone.label}" aria-label="${tone.label}" aria-pressed="false"></button>`).join("");
  section.querySelectorAll("[data-page-color]").forEach((button) => (button.onclick = () => {
    // El personalizado abre los selectores de fondo y texto.
    const custom = button.dataset.pageColor === "custom";
    setPageColor(button.dataset.pageColor, { quiet: custom });
    if (custom) {
      closeViewMenu();
      openThemeSheet();
      $("themeCustom")?.scrollIntoView({ block: "center" });
    }
  }));
  updatePageColor();
}
function buildThemeChoices() {
  const select = $("appearanceTheme");
  if (!select || $("themeChoices")) return;
  const choices = document.createElement("div");
  choices.id = "themeChoices";
  choices.className = "theme-choices";
  choices.setAttribute("aria-label", "Tema de la interfaz");
  choices.innerHTML = '<button data-theme-choice="light"><i></i><span>Claro</span></button><button data-theme-choice="sepia"><i></i><span>Sepia</span></button><button data-theme-choice="dark"><i></i><span>Oscuro</span></button>';
  select.insertAdjacentElement("afterend", choices);
  select.hidden = true;
  choices.querySelectorAll("[data-theme-choice]").forEach((button) => {
    button.onclick = () => setTheme(button.dataset.themeChoice);
    button.classList.toggle("active", button.dataset.themeChoice === document.documentElement.dataset.theme);
  });
}
function configureResponsiveUi() {
  if (!$("sidebarBackdrop")) {
    const backdrop = document.createElement("button");
    backdrop.id = "sidebarBackdrop";
    backdrop.className = "sidebar-backdrop";
    backdrop.setAttribute("aria-label", "Cerrar panel lateral");
    document.querySelector(".app").append(backdrop);
    backdrop.onclick = () => document.body.classList.remove("sidebar-open");
  }
  let wasDrawer = null;
  const syncViewport = () => {
    document.body.classList.toggle("is-mobile", window.innerWidth <= 700);
    document.body.classList.toggle("is-tablet", window.innerWidth > 700 && window.innerWidth < 1180);
    // Al pasar de cajón a columna (o al arrancar) vuelve a como se dejó.
    const drawer = isDrawerLayout();
    if (drawer) document.body.classList.remove("sidebar-collapsed");
    else if (wasDrawer !== false) document.body.classList.toggle("sidebar-collapsed", kv.getItem("paper.sidebar-collapsed") === "1");
    wasDrawer = drawer;
    if (window.innerWidth >= 1180) document.body.classList.remove("sidebar-open");
  };
  syncViewport();
  window.addEventListener("resize", syncViewport, { passive: true });
  bindSidePanels();
}
// Con el pie contraído queda una pastilla con la página actual.
function updateFooterMini() {
  const label = document.querySelector("#footerCollapse .footer-mini-page");
  if (label) label.textContent = pdfDoc ? `${currentPage} / ${pdfDoc.numPages}` : "";
}
function configureFooterIsland() {
  const footer = document.querySelector(".footer");
  if (!footer || $("footerCollapse")) return;
  const collapse = document.createElement("button");
  collapse.id = "footerCollapse";
  collapse.className = "btn footer-collapse";
  collapse.title = "Contraer navegador de páginas";
  collapse.setAttribute("aria-label", collapse.title);
  setIcon(collapse, "chevronDown");
  (footer.querySelector(".right") || footer).append(collapse);
  const setMinimized = (minimized) => {
    footer.classList.toggle("footer-minimized", minimized);
    document.body.classList.toggle("footer-is-minimized", minimized);
    kv.setItem("paper.footer-minimized", String(minimized));
    setIcon(collapse, minimized ? "chevronUp" : "chevronDown");
    collapse.insertAdjacentHTML("afterbegin", '<span class="footer-mini-page"></span>');
    updateFooterMini();
    collapse.title = minimized ? "Expandir navegador de páginas" : "Contraer navegador de páginas";
    collapse.setAttribute("aria-label", collapse.title);
  };
  collapse.onclick = (event) => {
    event.stopPropagation();
    setMinimized(!footer.classList.contains("footer-minimized"));
  };
  footer.addEventListener("click", () => {
    if (footer.classList.contains("footer-minimized")) setMinimized(false);
  });
  setMinimized(kv.getItem("paper.footer-minimized") === "true");
}
document.querySelectorAll("[data-color]").forEach(
  (b) =>
    (b.onclick = () => {
      annotationColor = b.dataset.color;
      document
        .querySelectorAll("[data-color]")
        .forEach((x) => x.classList.toggle("active", x === b));
      refreshInkPreview();
      const colorNames = {
        yellow: "amarillo",
        green: "verde",
        blue: "azul",
        pink: "rosa",
        orange: "naranja",
        purple: "morado",
        red: "rojo",
      };
      toast(`Color ${colorNames[annotationColor] || annotationColor} seleccionado`);
    }),
);
document.querySelectorAll("[data-annotation-filter]").forEach(
  (button) =>
    (button.onclick = () => {
      annotationFilter = button.dataset.annotationFilter;
      renderAnnotationList();
    }),
);
$("markerModeBtn").onclick = () => {
  const strip = $("inkStrip");
  strip.hidden = !strip.hidden;
  $("inkColorCard").hidden = true;
  document.body.classList.toggle("ink-toolbar-open", !strip.hidden);
};
$("eraserModeBtn").onclick = () => toggleEraserMode();
// Dibujo sobre cualquier página (vista de una página, doble página o scroll
// continuo): cada página tiene su capa de dibujo y el trazo se guarda en la
// página donde empezó. Con «Solo lápiz», el dedo desplaza el documento.
let inkPan = null;
let lastInkLayer = null;
$("viewer").addEventListener("pointerdown", (event) => {
  const layer = event.target.closest?.(".ink-drawing-layer");
  if (!layer || !markerMode || !isDrawingTool() || !currentBook) return;
  registerPenInput(event);
  event.preventDefault();
  if (event.pointerType === "touch") {
    // La palma no dibuja ni sustituye el trazo del lápiz; con «Solo lápiz» el
    // dedo desplaza la página.
    const palm = event.width > 42 || event.height > 42;
    if (!palm && !inkStroke && !inkPan && inkPenActive === null && inkPenOnly()) {
      const viewer = $("viewer");
      inkPan = { id: event.pointerId, x: event.clientX, y: event.clientY, left: viewer.scrollLeft, top: viewer.scrollTop, layer };
      layer.setPointerCapture(event.pointerId);
      return;
    }
    if (rejectInkTouch(event)) return;
  }
  if (inkStroke) return;
  const host = surfaceHostOf(layer);
  inkStroke = { id: event.pointerId, type: inkTool, layer, host, page: surfacePage(host), points: [] };
  const point = pageInkPoint(event);
  inkStroke.points = inkTool === "box" || inkTool === "arrow" ? [point, point] : [point];
  layer.setPointerCapture(event.pointerId);
  paintLiveStroke();
});
$("viewer").addEventListener("pointermove", (event) => {
  if (inkPan?.id === event.pointerId) {
    const viewer = $("viewer");
    viewer.scrollLeft = inkPan.left - (event.clientX - inkPan.x);
    viewer.scrollTop = inkPan.top - (event.clientY - inkPan.y);
    return;
  }
  if (!inkStroke || inkStroke.id !== event.pointerId) return;
  if (inkStroke.type === "box" || inkStroke.type === "arrow") inkStroke.points[1] = pageInkPoint(event);
  else {
    // Todos los puntos que el lápiz envía entre fotogramas, no solo el último.
    const box = inkStroke.host.getBoundingClientRect();
    for (const item of event.getCoalescedEvents?.().length ? event.getCoalescedEvents() : [event]) {
      const point = pageInkPoint(item, box);
      const last = inkStroke.points.at(-1);
      if (Math.hypot(point.x - last.x, point.y - last.y) > 0.001) inkStroke.points.push(point);
    }
  }
  paintLiveStroke();
});
$("viewer").addEventListener("pointerup", (event) => {
  if (inkPan?.id === event.pointerId) {
    inkPan = null;
    return;
  }
  if (!inkStroke || inkStroke.id !== event.pointerId) return;
  saveInkStroke();
});
$("viewer").addEventListener("pointercancel", (event) => {
  if (inkPan?.id === event.pointerId) inkPan = null;
  if (!inkStroke || inkStroke.id !== event.pointerId) return;
  // iPadOS cancela a veces el gesto del lápiz: se conserva lo ya dibujado.
  if (inkStroke.points.length > 1) return saveInkStroke();
  inkStroke = null;
  paintLiveStroke();
});
$("viewer").addEventListener("click", (event) => {
  const id = event.target.closest(".annotation-layer [data-annotation-id]")?.dataset.annotationId;
  if (!id) return;
  if (eraserMode) {
    deleteAnnotation(id);
    return;
  }
  if (annotationSelectMode) openAnnotationEditor(id, event.target.getBoundingClientRect());
});
$("captureBtn").onclick = () => toggleAssistant();
$("captureOverlay").addEventListener("pointerdown", (e) => {
  captureStart = { x: e.clientX, y: e.clientY };
  $("captureOverlay").setPointerCapture(e.pointerId);
  updateCaptureBox(captureStart, captureStart);
});
$("captureOverlay").addEventListener("pointermove", (e) => {
  if (captureStart)
    updateCaptureBox(captureStart, { x: e.clientX, y: e.clientY });
});
$("captureOverlay").addEventListener("pointerup", (e) => {
  if (!captureStart) return;
  const start = captureStart;
  captureStart = null;
  cropPdfCapture(start, { x: e.clientX, y: e.clientY });
});
document
  .querySelectorAll("[data-annotation]")
  .forEach((b) => (b.onclick = () => saveAnnotation(b.dataset.annotation)));
document
  .querySelectorAll("[data-ink-tool]")
  .forEach((b) => (b.onclick = () => {
    setInkTool(b.dataset.inkTool);
    if (!markerMode) toggleMarkerMode();
    $("toolPopover").classList.remove("open");
  }));
$("clearPageNotes").onclick = clearPageAnnotations;
$("copySelectionBtn").onclick = copySelectionText;
$("noteBtn").onclick = commentSelection;
document.querySelectorAll("[data-quick-highlight]").forEach((button) => {
  button.style.setProperty("--swatch", annotationStyle(button.dataset.quickHighlight, 0.9));
  button.onclick = () => quickAnnotate("highlight", button.dataset.quickHighlight);
});
document.querySelectorAll("[data-quick-annotation]").forEach((button) => {
  button.innerHTML = iconSvg(button.dataset.quickAnnotation);
  button.onclick = () => quickAnnotate(button.dataset.quickAnnotation);
});
function setUiScale(value) {
  const n = Math.max(0.85, Math.min(1.25, value));
  document.documentElement.style.setProperty("--ui-scale", n);
  kv.setItem("paper.ui-scale", n);
}
$("uiSmaller").onclick = () =>
  setUiScale(Number(kv.getItem("paper.ui-scale") || 1) - 0.05);
$("uiLarger").onclick = () =>
  setUiScale(Number(kv.getItem("paper.ui-scale") || 1) + 0.05);
document.addEventListener("selectionchange", () =>
  requestAnimationFrame(() => {
    paintLiveHighlight();
    showAnnotationActions();
  }),
);
document.addEventListener("pointerup", (e) => {
  if (markerMode && e.target.closest(".textLayer"))
    setTimeout(() => saveAnnotation(inkTool, true), 0);
  if (eraserMode && e.target.closest(".textLayer"))
    setTimeout(() => eraseSelectedAnnotations(true), 0);
});
document.addEventListener("pointerdown", (e) => {
  if (
    !e.target.closest(".annotation-actions") &&
    !e.target.closest(".textLayer")
  )
    hideAnnotationActions();
  if (!e.target.closest(".tool-menu")) {
    $("toolPopover").classList.remove("open");
    $("appearancePopover").classList.remove("open");
  }
  if (
    !$("annotationEditor").hidden &&
    !e.target.closest("#annotationEditor") &&
    !e.target.closest("[data-annotation-id]")
  ) closeAnnotationEditor();
});
window.addEventListener("keydown", (e) => {
  if (
    (e.key === "Escape" && captureStart !== null) ||
    (e.key === "Escape" && $("captureOverlay").classList.contains("show"))
  ) {
    closeCapture();
    return;
  }
  if (e.key === "Escape" && closeMobileMore()) return;
  if (e.key === "Escape" && closeThemeSheet()) return;
  if (e.key === "Escape" && $("promptMenu") && !$("promptMenu").hidden) {
    closePromptMenu();
    return;
  }
  const commandKey = e.ctrlKey || e.metaKey;
  // Paleta de comandos: disponible incluso escribiendo en un campo.
  if (commandKey && !e.altKey && e.key.toLowerCase() === "k") {
    e.preventDefault();
    togglePalette("", "actions");
    return;
  }
  // Paneles laterales: también mientras se escribe en el asistente o las notas.
  if (commandKey && !e.altKey && e.key.toLowerCase() === "b") {
    e.preventDefault();
    const covered = presentationMode || ["libraryPanel", "palette", "shortcutsPanel", "studyPanel", "dataPanel"].some((id) => !$(id).hidden);
    if (covered || e.repeat) return;
    if (e.shiftKey) toggleDock();
    else toggleSidebar();
    return;
  }
  if (commandKey && !e.altKey && e.key.toLowerCase() === "o") {
    e.preventDefault();
    openPalette("", "search");
    return;
  }
  if (commandKey && !e.altKey && e.key.toLowerCase() === "s" && (codeWorkspace.active || htmlDraftDirty())) {
    e.preventDefault();
    saveEditableDocument();
    return;
  }
  if (commandKey && !e.altKey && e.key.toLowerCase() === "h" && codeWorkspace.active) {
    e.preventDefault();
    codeWorkspace.editor?.openReplace();
    return;
  }
  if (commandKey && !e.altKey && e.key.toLowerCase() === "f" && (pdfDoc || isTextBook(currentBook))) {
    e.preventDefault();
    if ($("palette").hidden) openPalette(window.getSelection()?.toString().trim().slice(0, 80) || "", "search");
    else setPaletteMode("search");
    return;
  }
  if (!$("palette").hidden || !$("shortcutsPanel").hidden || !$("studyPanel").hidden || !$("dataPanel").hidden) {
    if (e.key === "Escape") {
      closePalette();
      closeShortcuts();
      if (!$("studyPanel").hidden) closeStudy();
    }
    return;
  }
  if (e.target.matches?.("input,select,textarea") || e.target.isContentEditable) return;
  if (boardOpen() && board.focused && !$("boardPane").hidden) {
    if (commandKey && (e.key.toLowerCase() === "z" || e.key.toLowerCase() === "y")) {
      e.preventDefault();
      undoBoard(e.shiftKey || e.key.toLowerCase() === "y");
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && deleteBoardSelection()) {
      e.preventDefault();
      return;
    }
  }
  if (commandKey && e.key.toLowerCase() === "z" && currentBook) {
    e.preventDefault();
    if (e.shiftKey) redoAnnotation();
    else undoAnnotation();
    return;
  }
  if (commandKey && e.key.toLowerCase() === "y" && currentBook) {
    e.preventDefault();
    redoAnnotation();
    return;
  }
  if (commandKey || (e.altKey && !e.key.startsWith("Arrow"))) return;
  if (e.key === "/") {
    e.preventDefault();
    openPalette("", "search");
    return;
  }
  if (e.key === "?") {
    e.preventDefault();
    openShortcuts();
    return;
  }
  if (e.altKey && e.key === "ArrowLeft") {
    e.preventDefault();
    navigateBack();
    return;
  }
  if (e.altKey && e.key === "ArrowRight") {
    e.preventDefault();
    navigateForward();
    return;
  }
  if (rulerOn && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    e.preventDefault();
    moveRulerBy(e.key === "ArrowDown" ? 1 : -1);
    return;
  }
  if (autoScroll.on && e.key === " " && !presentationMode) {
    e.preventDefault();
    toggleAutoScrollPause();
    return;
  }
  if (autoScroll.on && (e.key === "[" || e.key === "]")) {
    e.preventDefault();
    changeAutoScrollSpeed(e.key === "]" ? 1 : -1);
    return;
  }
  if ((e.key === "g" || e.key === "G") && currentBook) setReadingRuler(!rulerOn);
  if ((e.key === "e" || e.key === "E") && currentBook) {
    e.preventDefault();
    openStudy();
  }
  if ((e.key === "a" || e.key === "A") && currentBook) setAutoScroll(!autoScroll.on);
  if (presentationMode && e.key === " ") {
    e.preventDefault();
    stepPage(1);
    return;
  }
  // En un EPUB, Av Pág / Re Pág desplazan la pantalla (lo normal en un libro)
  // y las flechas pasan de capítulo.
  if (currentBook?.kind === "epub" && (e.key === "PageDown" || e.key === "PageUp")) return;
  if (e.key === "ArrowRight" || e.key === "PageDown") stepPage(1);
  if (e.key === "ArrowLeft" || e.key === "PageUp") stepPage(-1);
  if (e.key === "Home") jumpToPage(1);
  if (e.key === "End" && pdfDoc) jumpToPage(pdfDoc.numPages);
  if (e.key === "p" || e.key === "P") togglePresentation();
  if (e.key === "+" || e.key === "=") {
    changeReaderZoom(ZOOM_STEP);
  }
  if (e.key === "-") {
    changeReaderZoom(-ZOOM_STEP);
  }
  if (e.key === "b" || e.key === "B") toggleBookmark();
  if (e.key === "r" || e.key === "R") $("rotateBtn").click();
  if (e.key === "f" || e.key === "F") toggleFocusMode();
  if (e.key === "l" || e.key === "L") setReadingMode(reflowMode ? "pdf" : "reflow");
  if (e.key === "s" || e.key === "S") setAnnotationSelectMode();
  // preventDefault: el carácter no debe acabar escrito en el campo que se enfoca.
  if ((e.key === "n" || e.key === "N") && pdfDoc) {
    e.preventDefault();
    setStickyPlacement(!stickyPlacement);
  }
  if ((e.key === "c" || e.key === "C") && currentBook) {
    e.preventDefault();
    toggleNotebook();
  }
  if ((e.key === "d" || e.key === "D") && currentBook) {
    e.preventDefault();
    toggleSplitView();
  }
  if ((e.key === "w" || e.key === "W") && currentBook) {
    e.preventDefault();
    toggleBoard();
  }
  if ((e.key === "x" || e.key === "X") && pdfDoc) {
    e.preventDefault();
    openCapture();
  }
  if ((e.key === "i" || e.key === "I") && currentBook) {
    e.preventDefault();
    toggleAssistant();
  }
  if (e.key === "Escape" && !$("zoomMenu").hidden) {
    closeZoomMenu();
    return;
  }
  if (e.key === "Escape" && stickyPlacement) {
    setStickyPlacement(false);
    return;
  }
  if (e.key === "Escape") {
    if (presentationMode) {
      exitPresentation();
      return;
    }
    if (document.body.classList.contains("reader-chrome-hidden") && !fullscreenElement())
      setReaderChromeHidden(false);
    if (document.body.classList.contains("sidebar-open")) {
      document.body.classList.remove("sidebar-open");
      $("openSidebar").focus({ preventScroll: true });
      return;
    }
    hideAnnotationActions();
    if (selectedAnnotationId) closeAnnotationEditor();
    $("toolPopover").classList.remove("open");
    closeViewMenu();
  }
});
// Flechas en las pestañas: cambian de pestaña y no de página.
document.addEventListener("keydown", (event) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  const tab = event.target.closest?.('[role="tab"]');
  const list = tab?.closest('[role="tablist"]');
  if (!step || !list || event.altKey || event.ctrlKey || event.metaKey) return;
  const tabs = [...list.querySelectorAll('[role="tab"]')].filter((item) => !item.disabled && item.getClientRects().length);
  if (tabs.length < 2) return;
  event.preventDefault();
  event.stopPropagation();
  const next = tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length];
  next.click();
  next.focus();
}, true);
// Botones laterales del ratón: atrás (3) / adelante (4) en el historial de vistas.
window.addEventListener("mouseup", (e) => {
  if (!pdfDoc) return;
  if (e.button === 3) {
    e.preventDefault();
    navigateBack();
  } else if (e.button === 4) {
    e.preventDefault();
    navigateForward();
  }
});
window.addEventListener("auxclick", (e) => {
  if (pdfDoc && (e.button === 3 || e.button === 4)) e.preventDefault();
});
function touchDistance(touches) {
  return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
}
function touchMidpoint(touches) {
  return {
    x: (touches[0].clientX + touches[1].clientX) / 2,
    y: (touches[0].clientY + touches[1].clientY) / 2,
  };
}
// Gestos táctiles: pellizco para el zoom (en cualquier modo de página) y
// deslizar en horizontal para pasar página, solo en página única o doble y
// cuando el gesto es claramente horizontal y la página no se puede desplazar
// de lado (si no, deslizar sirve para moverse por una página ampliada).
let swipeStart = null;
function pinchTarget() {
  return viewMode === "continuous" ? $("continuousView") : $("canvasWrap");
}
function resetPinchPreview() {
  for (const element of [$("canvasWrap"), $("continuousView")]) {
    element.style.transform = "";
    element.style.transformOrigin = "";
    element.classList.remove("pinch-preview");
  }
  document.body.classList.remove("pdf-pinching");
}
document.addEventListener(
  "touchstart",
  (e) => {
    markReadingActivity();
    if (e.touches.length === 2 && pdfDoc && !reflowMode && e.target.closest("#viewer")) {
      e.preventDefault();
      const midpoint = touchMidpoint(e.touches);
      const target = pinchTarget();
      pinchGesture = {
        distance: Math.max(1, touchDistance(e.touches)),
        startScale: scale,
        nextScale: scale,
        anchor: viewMode === "continuous" ? null : zoomAnchor(midpoint.x, midpoint.y),
        target,
      };
      swipeStart = null;
      const rect = target.getBoundingClientRect();
      target.style.transformOrigin = `${midpoint.x - rect.left}px ${midpoint.y - rect.top}px`;
      target.classList.add("pinch-preview");
      document.body.classList.add("pdf-pinching");
      return;
    }
    const touch = e.touches[0];
    swipeStart =
      e.touches.length === 1 && e.target.closest("#viewer") && !document.body.classList.contains("ink-drawing-mode")
        ? { x: touch.clientX, y: touch.clientY, time: performance.now(), scrollLeft: $("viewer").scrollLeft }
        : null;
  },
  { passive: false },
);
document.addEventListener("touchmove", (e) => {
  if (!pinchGesture || e.touches.length < 2) return;
  e.preventDefault();
  const ratio = touchDistance(e.touches) / pinchGesture.distance;
  pinchGesture.nextScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, pinchGesture.startScale * ratio));
  pinchGesture.target.style.transform = `scale(${pinchGesture.nextScale / pinchGesture.startScale})`;
  $("zoomLabel").textContent = `${Math.round(pinchGesture.nextScale * 100)}%`;
}, { passive: false });
document.addEventListener(
  "touchend",
  (e) => {
    if (pinchGesture && e.touches.length < 2) {
      e.preventDefault();
      const gesture = pinchGesture;
      pinchGesture = null;
      swipeStart = null;
      // La vista previa ampliada se mantiene hasta que la página nítida está
      // lista (antes volvía un instante al tamaño anterior y parpadeaba).
      setZoom(gesture.nextScale, gesture.anchor).catch(() => {}).finally(resetPinchPreview);
      return;
    }
    const start = swipeStart;
    swipeStart = null;
    if (!start || !pdfDoc || reflowMode || viewMode === "continuous") return;
    const touch = e.changedTouches[0];
    const dx = touch.clientX - start.x,
      dy = touch.clientY - start.y;
    const viewer = $("viewer");
    const canPanSideways = viewer.scrollWidth > viewer.clientWidth + 4;
    const pannedSideways = Math.abs(viewer.scrollLeft - start.scrollLeft) > 2;
    const selection = window.getSelection();
    if (Math.abs(dx) < 90 || Math.abs(dx) < Math.abs(dy) * 2 || performance.now() - start.time > 900) return;
    // «Sin márgenes»: lo que sobra a los lados es blanco, así que deslizar pasa
    // página igual que con la página entera.
    if (zoomMode === "crop") alignCropScroll(false);
    else if (canPanSideways || pannedSideways) return;
    if (selection && !selection.isCollapsed) return;
    stepPage(dx < 0 ? 1 : -1);
  },
  { passive: false },
);
document.addEventListener("touchcancel", () => {
  pinchGesture = null;
  swipeStart = null;
  resetPinchPreview();
});
// ---- Bloqueo de eje al desplazar con el dedo ----
// Con la página ampliada (más ancha que la pantalla) un gesto casi vertical
// también movía la página de lado. Como UIScrollView con «directionalLock»:
// en los primeros píxeles se decide la intención — casi vertical (±28°) solo
// desplaza en vertical, casi horizontal solo en horizontal y en diagonal se
// mueve libre — y al soltar sigue con inercia en ese mismo eje. Si la página
// cabe a lo ancho no se toca nada: el desplazamiento es el nativo.
const AXIS_LOCK_DEGREES = 28;
let axisPan = null;
let axisInertia = 0;
function stopAxisInertia() {
  cancelAnimationFrame(axisInertia);
  axisInertia = 0;
}
function axisPanAllowed(event) {
  const viewer = $("viewer");
  if (event.touches.length !== 1 || !currentBook || pinchGesture) return false;
  if (viewer.scrollWidth <= viewer.clientWidth + 2) return false;
  const touch = event.touches[0];
  // El Apple Pencil, la tinta y los controles tienen sus propios gestos.
  if (touch.touchType === "stylus" || markerMode || document.body.classList.contains("ink-drawing-mode")) return false;
  return !event.target.closest?.("input, textarea, select, [contenteditable], .hover-preview, .sticky-pin, .annotation-editor, .annotation-actions") && Boolean(event.target.closest?.("#viewer"));
}
$("viewer").addEventListener("touchstart", (event) => {
  stopAxisInertia();
  if (!axisPanAllowed(event)) {
    axisPan = null;
    return;
  }
  const touch = event.touches[0];
  const viewer = $("viewer");
  axisPan = { id: touch.identifier, x: touch.clientX, y: touch.clientY, left: viewer.scrollLeft, top: viewer.scrollTop, time: performance.now(), axis: "", samples: [] };
}, { passive: true });
$("viewer").addEventListener("touchmove", (event) => {
  if (!axisPan) return;
  const touch = [...event.touches].find((item) => item.identifier === axisPan.id);
  if (!touch || event.touches.length !== 1 || pinchGesture) {
    axisPan = null;
    return;
  }
  const dx = touch.clientX - axisPan.x,
    dy = touch.clientY - axisPan.y;
  if (!axisPan.axis) {
    // Una pulsación larga es para seleccionar texto: se deja al sistema.
    if (performance.now() - axisPan.time > 450 && Math.hypot(dx, dy) < 10) {
      axisPan = null;
      return;
    }
    if (event.cancelable) event.preventDefault();
    if (Math.hypot(dx, dy) < 10) return;
    const angle = (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI;
    axisPan.axis = angle >= 90 - AXIS_LOCK_DEGREES ? "y" : angle <= AXIS_LOCK_DEGREES ? "x" : "free";
  }
  if (event.cancelable) event.preventDefault();
  const viewer = $("viewer");
  if (axisPan.axis !== "x") viewer.scrollTop = axisPan.top - dy;
  if (axisPan.axis !== "y") viewer.scrollLeft = axisPan.left - dx;
  const now = performance.now();
  axisPan.samples.push({ t: now, x: touch.clientX, y: touch.clientY });
  while (axisPan.samples.length > 2 && now - axisPan.samples[0].t > 90) axisPan.samples.shift();
}, { passive: false });
function endAxisPan() {
  const pan = axisPan;
  axisPan = null;
  if (!pan?.axis || pan.samples.length < 2) return;
  const first = pan.samples[0],
    last = pan.samples[pan.samples.length - 1];
  const dt = Math.max(16, last.t - first.t);
  if (performance.now() - last.t > 80) return;
  let vx = pan.axis === "y" ? 0 : -(last.x - first.x) / dt,
    vy = pan.axis === "x" ? 0 : -(last.y - first.y) / dt;
  if (Math.hypot(vx, vy) < 0.15) return;
  // Inercia con la deceleración habitual de iOS (≈0,998 por milisegundo).
  const viewer = $("viewer");
  let previous = performance.now();
  const step = (now) => {
    const elapsed = Math.min(40, now - previous);
    previous = now;
    const decay = Math.pow(0.998, elapsed);
    vx *= decay;
    vy *= decay;
    const beforeLeft = viewer.scrollLeft,
      beforeTop = viewer.scrollTop;
    if (vx) viewer.scrollLeft += vx * elapsed;
    if (vy) viewer.scrollTop += vy * elapsed;
    const stuck = viewer.scrollLeft === beforeLeft && viewer.scrollTop === beforeTop;
    if (Math.hypot(vx, vy) < 0.02 || stuck) return stopAxisInertia();
    axisInertia = requestAnimationFrame(step);
  };
  axisInertia = requestAnimationFrame(step);
}
$("viewer").addEventListener("touchend", (event) => {
  if (axisPan && !event.touches.length) endAxisPan();
}, { passive: true });
$("viewer").addEventListener("touchcancel", () => {
  axisPan = null;
}, { passive: true });
$("viewer").addEventListener("wheel", stopAxisInertia, { passive: true });
let resizeTimer = null;
let lastViewportSize = { width: window.innerWidth, height: window.innerHeight };
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const width = window.innerWidth,
      height = window.innerHeight;
    const widthChanged = Math.abs(width - lastViewportSize.width) > 1;
    const heightChanged = Math.abs(height - lastViewportSize.height) > 140;
    lastViewportSize = { width, height };
    if (widthChanged || heightChanged) refitZoom();
  }, 140);
});
for (const eventName of ["pointerdown", "wheel", "keydown"]) {
  document.addEventListener(eventName, markReadingActivity, { passive: true });
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushReadingSession(true);
  else markReadingActivity();
});
window.addEventListener("blur", () => flushReadingSession(true));
window.addEventListener("focus", markReadingActivity);
window.addEventListener("pagehide", () => {
  flushReadingSession(true);
  kv.flush().catch(() => {});
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") kv.flush().catch(() => {});
});
readingStatsRefreshTimer = setInterval(() => flushReadingSession(false), 15_000);

window.addEventListener("beforeunload", (event) => {
  if ((codeWorkspace.active && codeWorkspace.editor?.isDirty()) || htmlDraftDirty()) {
    event.preventDefault();
    event.returnValue = "";
  }
});

(async function init() {
  if (kv.getItem("paper.design-version") !== "4") {
    kv.setItem("paper.design-version", "4");
    kv.setItem("paper.theme", "light");
  }
  document.documentElement.classList.add("ui4");
  applyInterfaceIcons();
  bindInterfaceV4();
  buildReflowControls();
  buildPageColorControls();
  buildThemeChoices();
  updateFocusButton();
  buildInkPalette();
  bindAssistant();
  bindDataPanel();
  bindHoverPreviews();
  bindReferencesPanel();
  bindSplitView();
  bindBoard();
  bindStructure();
  configureFooterIsland();
  configureMobileMore();
  configureResponsiveUi();
  $("viewThemeSwitch").innerHTML = appThemeSwitchHtml();
  setTheme(kv.getItem("paper.theme") || "light");
  setUiScale(Number(kv.getItem("paper.ui-scale") || 1));
  document.querySelector('[data-color="yellow"]').classList.add("active");
  setInkTool("highlight");
  await setReadingMode(kv.getItem("paper.reading-mode") || "pdf");
  const margin = kv.getItem("paper.reader-margin") || "normal";
  $("viewer").classList.toggle("margin-compact", margin === "compact");
  $("viewer").classList.toggle("margin-wide", margin === "wide");
  document
    .querySelector(`[data-reader-margin="${margin}"]`)
    ?.classList.add("active");
  await openDb();
  // Antes que nada: sin ellas, las carpetas vinculadas no existirían aún y la
  // biblioteca olvidaría la carpeta en la que se estaba.
  await loadLinkedRoots().catch((error) => console.warn("No se pudieron cargar las carpetas vinculadas", error));
  await migrateLegacyDocumentIds();
  bindLaunchQueue();
  await renderLibrary();
  let openedFromDesktop = false;
  const showDesktopUpdateBanner = () => {
    desktopUpdateReady = true;
    if ($("desktopUpdateBanner")) return;
    const banner = document.createElement("div");
    banner.id = "desktopUpdateBanner";
    banner.className = "desktop-update-banner";
    banner.setAttribute("role", "status");
    const text = document.createElement("span");
    text.textContent = "Hay una versión nueva preparada";
    const restart = document.createElement("button");
    restart.type = "button";
    restart.className = "desktop-update-btn";
    restart.textContent = "Reiniciar para actualizar";
    restart.onclick = () => triggerDesktopUpdate();
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "desktop-update-close";
    dismiss.setAttribute("aria-label", "Cerrar aviso de actualización");
    dismiss.textContent = "✕";
    dismiss.onclick = () => banner.remove();
    banner.append(text, restart, dismiss);
    document.body.append(banner);
  };
  desktopBridge = await conectarEscritorio({
    alAbrirArchivos: async (files) => {
      openedFromDesktop = true;
      if (!$("libraryPanel").hidden) closeLibrary();
      await addFiles(files);
    },
    alHaberActualizacion: showDesktopUpdateBanner,
    alCambiarArrastre: (encima) => {
      $("libraryDrop").hidden = !encima;
    },
  });
  const books = (await dbAll()).sort((a, b) => bookOpenedAt(b) - bookOpenedAt(a));
  if (books.length) requestPersistentStorage();
  const first = books[0] && isLinkedId(books[0].id) && !(await linkedRootGranted(books[0].linked?.root)) ? null : books[0];
  const openFirst = () => first && Promise.resolve(openStored(first.id, { record: first })).then(restoreDock);
  const invite = takeRoomInvite();
  if (!openedFromDesktop) {
    if (invite) joinRoom(invite).then((joined) => (joined ? restoreDock() : openFirst()));
    else openFirst();
  }
  refreshLinkedRoots({ quiet: true });
  startBackgroundSync();
  consumeSharedFiles();
  if ("serviceWorker" in navigator && !esEscritorio()) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
    // La app arranca desde la copia guardada; si en segundo plano se instala
    // una versión nueva, se avisa de que se verá al volver a abrirla.
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hadController) toast("Paper Reader se ha actualizado: verás las novedades la próxima vez que la abras");
    });
  }
})();
