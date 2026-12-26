// Las páginas las dibuja Lince, el motor de PDF propio (github.com/Guamusti/lince),
// en hilos de trabajo. pdf.js sigue poniendo el texto seleccionable, los
// enlaces, el índice y los formularios, y dibuja él la página si Lince no
// puede con ella: el lector nunca se queda sin página.
//
// `conLince` cambia solo `page.render()`, con la misma interfaz, así que el
// resto de la aplicación no distingue un motor de otro.
const URL_MOTOR = new URL("./lince.wasm?v=7", import.meta.url).href;
const URL_HILO = new URL("./lince-worker.js?v=2", import.meta.url).href;
const CLAVE_AJUSTE = "paper-motor"; // «pdfjs» en localStorage: dibuja pdf.js. Se elige en «Vista».

const MOVIL = /iPad|iPhone|iPod|Android/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const MAX_HILOS = MOVIL ? 1 : Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
// Cada píxel ocupa 16 bytes mientras se dibuja: lo grande va por franjas.
const PIXELES_FRANJA = (MOVIL ? 4 : 12) * 1024 * 1024;
// La memoria de WebAssembly no se devuelve: pasado esto, el hilo se renueva.
const MEMORIA_MAX = (MOVIL ? 192 : 768) * 1024 * 1024;
// Un dibujo cancelado que lleva más de esto se corta con su hilo.
const CORTAR_MS = 700;
// Avisos de Lince que significan que falta algo a la vista.
const INCOMPLETO = /no se puede leer|aún no se lee|no está en el fichero/;

let fallosSeguidos = 0;
let siguienteDoc = 1;
let siguienteTrabajo = 1;
const hilos = [];
const pendientes = [];

const hayLince = () => typeof WebAssembly === "object" && typeof Worker === "function";

// El motor elegido en este dispositivo: "lince" (de serie) o "pdfjs".
let elegido = null;
export function motorElegido() {
  if (elegido) return elegido;
  try {
    return localStorage.getItem(CLAVE_AJUSTE) === "pdfjs" ? "pdfjs" : "lince";
  } catch {
    return "lince";
  }
}
// Vale también para los documentos ya abiertos, desde el siguiente dibujo.
export function elegirMotor(id) {
  elegido = id === "pdfjs" ? "pdfjs" : "lince";
  fallosSeguidos = 0;
  try {
    localStorage.setItem(CLAVE_AJUSTE, elegido);
  } catch {}
}
export function linceActivo() {
  return hayLince() && fallosSeguidos < 5 && motorElegido() === "lince";
}

// El módulo compilado se comparte por clonación estructurada. Cada hilo
// conserva su propia instancia, memoria y documentos, incluso tras un corte.
let compilacion = null;
async function compilar() {
  const sinControl = !navigator.serviceWorker?.controller;
  const respuesta = await fetch(URL_MOTOR);
  if (!respuesta.ok) throw new Error(`No se pudo descargar el motor (${respuesta.status})`);
  // La primera visita puede adelantarse a la instalación del service worker.
  if (sinControl && globalThis.caches) {
    const copia = respuesta.clone();
    caches.open(URL_MOTOR).then((cache) => cache.put(URL_MOTOR, copia)).catch(() => {});
  }
  if (WebAssembly.compileStreaming && respuesta.headers.get("Content-Type")?.toLowerCase() === "application/wasm") {
    return WebAssembly.compileStreaming(respuesta);
  }
  return WebAssembly.compile(await respuesta.arrayBuffer());
}

function precalentar() {
  if (!linceActivo() || hilos.length) return;
  try { nuevoHilo(); } catch {} // El dibujo podrá reintentarlo y recurrir a pdf.js.
}
if (typeof requestIdleCallback === "function") requestIdleCallback(precalentar, { timeout: 1500 });
else setTimeout(precalentar, 300);

function nuevoHilo() {
  const hilo = { worker: new Worker(URL_HILO), trabajo: null, docs: new Set() };
  const fallo = (error) => {
    const trabajo = hilo.trabajo;
    hilo.trabajo = null;
    tirarHilo(hilo);
    trabajo?.mal(error);
    repartir();
  };
  hilo.worker.onmessage = ({ data }) => {
    if (!hilo.listo) {
      if (data.error) return fallo(new Error(data.error));
      hilo.listo = true;
      enviar(hilo);
      return;
    }
    const trabajo = hilo.trabajo;
    if (!trabajo || trabajo.id !== data.id) return;
    hilo.trabajo = null;
    if (data.roto || data.memoria > MEMORIA_MAX) tirarHilo(hilo);
    if (data.error) trabajo.mal(new Error(data.error));
    else trabajo.bien(data);
    repartir();
  };
  hilo.worker.onerror = (evento) => fallo(new Error(evento.message || "El hilo del motor se ha parado"));
  hilos.push(hilo);
  compilacion ??= compilar().catch((error) => {
    compilacion = null;
    throw error;
  });
  compilacion.then((modulo) => {
    if (hilos.includes(hilo)) hilo.worker.postMessage({ tipo: "preparar", modulo });
  }).catch(fallo);
  return hilo;
}
function tirarHilo(hilo) {
  hilo.worker.terminate();
  const i = hilos.indexOf(hilo);
  if (i >= 0) hilos.splice(i, 1);
}

function enviar(hilo) {
  const trabajo = hilo.trabajo;
  if (!trabajo || !hilo.listo) return;
  hilo.docs.add(trabajo.datos.doc);
  trabajo.desde = performance.now();
  hilo.worker.postMessage({ id: trabajo.id, ...trabajo.datos });
}

function repartir() {
  while (pendientes.length) {
    const trabajo = pendientes[0];
    const libres = hilos.filter((hilo) => !hilo.trabajo);
    // Mejor el que ya tiene abierto el documento.
    let hilo = libres.find((h) => h.docs.has(trabajo.datos.doc)) || libres[0];
    if (!hilo && hilos.length < MAX_HILOS) {
      try { hilo = nuevoHilo(); }
      catch (error) {
        pendientes.shift().mal(error);
        continue;
      }
    }
    if (!hilo) return;
    pendientes.shift();
    hilo.trabajo = trabajo;
    enviar(hilo);
  }
}
function encargar(datos) {
  const trabajo = { id: siguienteTrabajo++, datos };
  trabajo.promesa = new Promise((bien, mal) => Object.assign(trabajo, { bien, mal }));
  pendientes.push(trabajo);
  repartir();
  return trabajo;
}
function soltar(trabajo) {
  const i = pendientes.indexOf(trabajo);
  if (i >= 0) return void pendientes.splice(i, 1);
  const hilo = hilos.find((h) => h.trabajo === trabajo);
  if (!hilo) return;
  if (!hilo.listo) {
    hilo.trabajo = null;
    repartir();
    return;
  }
  // Si está a punto de acabar no merece la pena tirar el hilo.
  setTimeout(() => {
    if (hilo.trabajo !== trabajo) return;
    hilo.trabajo = null;
    tirarHilo(hilo);
    repartir();
  }, Math.max(0, CORTAR_MS - (performance.now() - trabajo.desde)));
}

const por = (m, n) => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

// Las capas apagadas de una configuración de pdf.js, como pares (objeto,
// generación). `null` si no se pueden expresar así.
function capasApagadas(config) {
  const pares = [];
  for (const id of Object.keys(config.getGroups() || {})) {
    if (config.getGroup(id)?.visible !== false) continue;
    const ref = /^(\d+)R(\d*)$/.exec(id);
    if (!ref) return null;
    pares.push(Number(ref[1]), Number(ref[2] || 0));
  }
  return pares;
}

function dibujarConLince(engine, page, original, doc, params) {
  const lienzo = params.canvasContext.canvas;
  const trabajos = new Set();
  let cancelado = false;
  let respaldo = null;
  let cortar;
  const cancelacion = new Promise((_, mal) => (cortar = mal));
  cancelacion.catch(() => {});
  const inicio = params.canvasContext.getTransform();
  const intento = async () => {
    const config = await params.optionalContentConfigPromise;
    const apagadas = config ? capasApagadas(config) : undefined;
    if (apagadas === null) throw new Error("capas que Lince no entiende");
    let m = [inicio.a, inicio.b, inicio.c, inicio.d, inicio.e, inicio.f];
    if (params.transform) m = por(m, params.transform);
    m = por(m, params.viewport.transform);
    const { width: ancho, height: alto } = lienzo;
    if (!ancho || !alto) return [];
    const filas = Math.max(16, Math.min(alto, Math.floor(PIXELES_FRANJA / ancho)));
    const franjas = [];
    for (let y = 0; y < alto && !cancelado; y += filas) {
      const trabajo = encargar({
        doc: doc.numero,
        blob: doc.blob,
        clave: doc.clave(),
        pagina: page.pageNumber,
        m: [m[0], m[1], m[2], m[3], m[4], m[5] - y],
        ancho,
        alto: Math.min(filas, alto - y),
        sinCampos: params.annotationMode === engine.AnnotationMode.ENABLE_FORMS,
        apagadas,
      });
      trabajos.add(trabajo);
      franjas.push(trabajo.promesa.then((r) => ({ ...r, y, alto: trabajo.datos.alto })));
    }
    const hechas = await Promise.all(franjas);
    if (hechas.some((r) => INCOMPLETO.test(r.avisos))) throw new Error(hechas.map((r) => r.avisos).join("; "));
    return hechas.map((r) => [new ImageData(r.pixeles, ancho, r.alto), r.y]);
  };
  const tarea = { onContinue: null, separateAnnots: false, motor: "lince" };
  tarea.promise = (async () => {
    try {
      const franjas = await Promise.race([intento(), cancelacion]);
      for (const [imagen, y] of franjas) params.canvasContext.putImageData(imagen, 0, y);
      fallosSeguidos = 0;
      doc.dibujadas += 1;
    } catch (error) {
      for (const trabajo of trabajos) soltar(trabajo);
      if (cancelado) throw error;
      if (/descargar el motor|hilo del motor/.test(error.message)) fallosSeguidos += 1;
      doc.respaldos.push(`p. ${page.pageNumber}: ${error.message}`);
      tarea.motor = "pdfjs"; // quién la ha dibujado al final
      respaldo = original.call(page, params);
      await respaldo.promise;
    }
  })();
  tarea.cancel = (espera = 0) => {
    if (cancelado) return;
    cancelado = true;
    if (respaldo) return respaldo.cancel(espera);
    cortar(new engine.RenderingCancelledException(`Dibujo cancelado, página ${page.pageNumber}`, espera));
  };
  return tarea;
}

// Hace que las páginas de un documento de pdf.js las dibuje Lince, si es el
// motor elegido en ese momento. `params.motor` pide uno concreto para un solo
// dibujo (el diagnóstico los compara).
export function conLince(engine, pdf, blob, clave = () => null) {
  if (!hayLince() || pdf.isPureXfa) return pdf;
  const doc = { numero: siguienteDoc++, blob, clave, dibujadas: 0, respaldos: [] };
  const pedir = pdf.getPage.bind(pdf);
  const vistas = new WeakSet();
  pdf.getPage = async (n) => {
    const page = await pedir(n);
    if (vistas.has(page)) return page;
    vistas.add(page);
    const original = page.render;
    page.render = function (params) {
      const lince = params.motor ? params.motor === "lince" : linceActivo();
      const raro = !lince || !params.canvasContext || params.background || params.pageColors || params.annotationCanvasMap || (params.intent && params.intent !== "display");
      return raro ? original.call(page, params) : dibujarConLince(engine, page, original, doc, params);
    };
    return page;
  };
  const destruir = pdf.destroy.bind(pdf);
  pdf.destroy = () => {
    for (const hilo of hilos) if (hilo.docs.delete(doc.numero)) hilo.worker.postMessage({ tipo: "cerrar", doc: doc.numero });
    return destruir();
  };
  pdf.lince = doc; // para las pruebas y el diagnóstico
  return pdf;
}
