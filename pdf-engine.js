// El motor PDF solo se importa y evalúa cuando hay un PDF que abrir.
// Biblioteca, notas y Markdown pueden arrancar aunque el CDN tarde.
// El service worker conserva su precaché para poder abrir PDFs sin conexión.
import { conLinze } from "./linze.js?v=11";

export let pdfjsLib = null;
let loading = null;
let sharedWorker = null;

const PDFJS_VERSION = "4.10.38";
const ES_ESCRITORIO = Boolean(globalThis.__TAURI__?.core?.invoke);
// Recursos que pdf.js pide solo cuando el documento los necesita: tablas de
// caracteres (CJK: chino, japonés, coreano) y las 14 fuentes estándar para
// los PDF que no las incrustan. Sin ellos ese texto sale vacío o con otra
// letra. En la app de escritorio van empaquetados en vendor/pdfjs/ para
// trabajar sin conexión; en la PWA se cargan del CDN y el service worker los
// guarda al primer uso.
const PDFJS_LOCAL = ES_ESCRITORIO ? new URL("./vendor/pdfjs/", import.meta.url).href : "";
const PDFJS_ASSETS = ES_ESCRITORIO ? PDFJS_LOCAL : `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/`;
const PDFJS_MAIN = ES_ESCRITORIO ? `${PDFJS_LOCAL}pdf.min.mjs` : `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.min.mjs`;
const PDFJS_WORKER = ES_ESCRITORIO ? `${PDFJS_LOCAL}pdf.worker.min.mjs` : `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.worker.min.mjs`;

export function loadPdfEngine() {
  if (!loading) {
    loading = import(PDFJS_MAIN)
      .then((engine) => {
        engine.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
        pdfjsLib = engine;
        return engine;
      })
      .catch((error) => {
        loading = null;
        throw error;
      });
  }
  return loading;
}

// Un único hilo de trabajo para todos los documentos: abrir el segundo PDF
// (otro libro, la vista dividida, las portadas) no arranca otro hilo ni
// vuelve a compilar el motor, y cerrar un documento no lo detiene.
function getSharedWorker(engine) {
  if (sharedWorker && !sharedWorker.destroyed) return sharedWorker;
  try {
    sharedWorker = new engine.PDFWorker({ name: "paper-reader" });
  } catch {
    sharedWorker = null;
  }
  return sharedWorker;
}

// Contraseñas escritas en esta sesión (no se guardan en disco). La huella
// identifica el archivo sin depender de su nombre.
const sessionPasswords = new Map();
function fingerprint(bytes) {
  let hash = "";
  for (let i = 0; i < Math.min(48, bytes.length); i += 3) hash += bytes[i].toString(16);
  return `${bytes.length}:${hash}`;
}

export class PdfPasswordCancelled extends Error {
  constructor() {
    super("Contraseña no introducida");
    this.name = "PdfPasswordCancelled";
  }
}

// Lectura por trozos: pdf.js pide solo las partes del archivo que necesita (la
// tabla de objetos y la página que se va a mostrar) y cada trozo se lee del
// disco en ese momento. Antes se cargaba el PDF entero en memoria antes de
// poder pintar nada: con un plano o un libro de cientos de MB eran segundos
// de espera y el doble de memoria.
const RANGE_CHUNK = 256 * 1024;
const RANGE_MIN_SIZE = 3 * 1024 * 1024;
// Lectura de fondo: con el documento ya abierto, el resto del archivo se le
// entrega a pdf.js en bloques grandes y en orden («lectura progresiva»). Sin
// ella, cada página nueva de un plano pedía decenas de trozos de uno en uno
// (cada uno, un viaje de ida y vuelta entre el motor y la página) y tardaba
// el doble en dibujarse. Lo que aún no ha llegado se sigue pidiendo por
// trozos si hace falta antes. pdf.js reserva en su hilo un búfer del tamaño
// del archivo y llenarlo ocupa esa memoria: por encima del tope (más bajo en
// iPhone/iPad) el archivo se sigue leyendo solo por trozos.
const PREFETCH_BLOCK = 16 * RANGE_CHUNK;
const IS_IOS = typeof navigator !== "undefined" && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
const PREFETCH_MAX = (IS_IOS ? 128 : 512) * 1024 * 1024;
function blobRangeTransport(engine, blob, initialData, shouldPause = null) {
  // pdf.js transfiere el búfer del primer trozo a su hilo (queda vacío aquí):
  // la lectura de fondo continúa desde esta longitud, medida antes.
  const initialLength = initialData.length;
  const transport = new engine.PDFDataRangeTransport(blob.size, initialData);
  let aborted = false;
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  transport.requestDataRange = (begin, end) => {
    blob
      .slice(begin, end)
      .arrayBuffer()
      .then((buffer) => !aborted && transport.onDataRange(begin, new Uint8Array(buffer)))
      .catch((error) => console.warn("No se pudo leer un trozo del PDF", error));
  };
  transport.abort = () => {
    aborted = true;
  };
  transport.readRest = async () => {
    for (let begin = initialLength; begin < blob.size && !aborted; begin += PREFETCH_BLOCK) {
      while (!aborted && shouldPause?.()) await pause(120);
      if (aborted) return;
      const buffer = await blob.slice(begin, Math.min(blob.size, begin + PREFETCH_BLOCK)).arrayBuffer();
      if (aborted) return;
      transport.onDataProgressiveRead(new Uint8Array(buffer));
      if (begin + PREFETCH_BLOCK < blob.size) await pause(16);
    }
    if (!aborted) transport.onDataProgressiveDone();
  };
  return transport;
}
function whenIdle(callback) {
  if ("requestIdleCallback" in globalThis) requestIdleCallback(callback, { timeout: 1000 });
  else setTimeout(callback, 300);
}

// `askPassword(retry)` → Promise<string|null>. Sin ella (portadas, búsqueda en
// la biblioteca…), un PDF protegido cuya contraseña no se conoce simplemente
// falla, sin preguntar nada.
// `readAll`: para el documento que se va a leer; las portadas y búsquedas
// sueltas solo leen lo que necesitan.
export async function openPdfBlob(blob, { askPassword = null, readAll = false, shouldPause = null } = {}) {
  const ranged = blob.size >= RANGE_MIN_SIZE;
  // Leer el archivo (o su primer trozo) y cargar el motor en paralelo.
  const [engine, buffer] = await Promise.all([loadPdfEngine(), (ranged ? blob.slice(0, RANGE_CHUNK) : blob).arrayBuffer()]);
  const data = new Uint8Array(buffer);
  const print = `${blob.size}:${fingerprint(data).split(":")[1]}`;
  const transport = ranged ? blobRangeTransport(engine, blob, data, shouldPause) : null;
  readAll &&= blob.size <= PREFETCH_MAX;
  const source = ranged
    ? { range: transport, length: blob.size, rangeChunkSize: RANGE_CHUNK, disableAutoFetch: true, disableStream: !readAll }
    : { data };
  // enableXfa: los formularios XFA dinámicos (los de «Please wait… your PDF
  // viewer may not be able to display this type of document») se abren con su
  // contenido real en lugar de esa página de aviso.
  const task = engine.getDocument({
    ...source,
    enableXfa: true,
    cMapUrl: `${PDFJS_ASSETS}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${PDFJS_ASSETS}standard_fonts/`,
    worker: getSharedWorker(engine) || undefined,
  });
  let cancelled = false;
  let triedRemembered = false;
  let typed = null;
  task.onPassword = (update, reason) => {
    const remembered = sessionPasswords.get(print);
    if (remembered && !triedRemembered) {
      triedRemembered = true;
      return update(remembered);
    }
    if (!askPassword) {
      cancelled = true;
      return task.destroy();
    }
    Promise.resolve(askPassword(reason === engine.PasswordResponses.INCORRECT_PASSWORD))
      .then((password) => {
        if (password == null || password === "") {
          cancelled = true;
          task.destroy();
        } else {
          typed = password;
          update(password);
        }
      })
      .catch(() => {
        cancelled = true;
        task.destroy();
      });
  };
  try {
    const doc = await task.promise;
    if (typed) sessionPasswords.set(print, typed);
    // La primera página se pide antes; el resto llega detrás, sin prisa.
    if (transport && readAll) whenIdle(() => transport.readRest().catch((error) => console.warn("No se pudo leer el resto del PDF", error)));
    // Las páginas las dibuja Linze (o pdf.js, si se elige); lo demás (texto, enlaces…) sigue en pdf.js.
    return conLinze(engine, doc, blob, () => sessionPasswords.get(print) || typed);
  } catch (error) {
    if (cancelled) throw new PdfPasswordCancelled();
    throw error;
  }
}
