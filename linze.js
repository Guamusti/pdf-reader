// Las páginas las dibuja Linze, el motor de PDF propio (github.com/Guamusti/lince, pendiente de renombrar),
// en hilos de trabajo. pdf.js sigue poniendo el texto seleccionable, los
// enlaces, el índice y los formularios, y dibuja él la página si Linze no
// puede con ella: el lector nunca se queda sin página.
//
// `conLinze` cambia solo `page.render()`, con la misma interfaz, así que el
// resto de la aplicación no distingue un motor de otro.
const URL_MOTOR = new URL("./linze.wasm?v=10", import.meta.url).href;
const URL_HILO = new URL("./linze-worker.js?v=3", import.meta.url).href;
const CLAVE_AJUSTE = "paper-motor"; // «pdfjs» en localStorage: dibuja pdf.js. Se elige en «Vista».

const MOVIL = /iPad|iPhone|iPod|Android/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const MAX_HILOS = MOVIL ? 1 : Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
// Cada píxel ocupa 16 bytes mientras se dibuja: lo grande va por franjas.
const PIXELES_FRANJA = (MOVIL ? 4 : 12) * 1024 * 1024;
// La memoria de WebAssembly no se devuelve: pasado esto, el hilo se renueva.
const MEMORIA_MAX = (MOVIL ? 192 : 768) * 1024 * 1024;
// Sin demanda visible damos un margen corto para poder reutilizar el hilo.
const CORTAR_MS = 80;
const PRIORIDAD = { visible: 0, precarga: 1, miniatura: 2 };
// Avisos de Linze que significan que falta algo a la vista.
const INCOMPLETO = /no se puede leer|aún no se lee|no está en el fichero/;

let fallosSeguidos = 0;
let siguienteDoc = 1;
let siguienteTrabajo = 1;
const hilos = [];
const pendientes = [];

const hayLinze = () => typeof WebAssembly === "object" && typeof Worker === "function";

// El motor elegido en este dispositivo: "linze" (de serie) o "pdfjs".
// Un valor antiguo "lince" guardado en localStorage equivale a "linze".
let elegido = null;
export function motorElegido() {
  if (elegido) return elegido;
  try {
    const guardado = localStorage.getItem(CLAVE_AJUSTE);
    if (guardado === "pdfjs") return "pdfjs";
    if (guardado === "lince") return "linze";
    return "linze";
  } catch {
    return "linze";
  }
}
// Vale también para los documentos ya abiertos, desde el siguiente dibujo.
export function elegirMotor(id) {
  elegido = id === "pdfjs" ? "pdfjs" : "linze";
  fallosSeguidos = 0;
  try {
    localStorage.setItem(CLAVE_AJUSTE, elegido);
  } catch {}
}
export function linzeActivo() {
  return hayLinze() && fallosSeguidos < 5 && motorElegido() === "linze";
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
  if (!linzeActivo() || hilos.length) return;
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

function ordenar() {
  pendientes.sort((a, b) => a.prioridad - b.prioridad || a.id - b.id);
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
    if (!hilo && trabajo.prioridad === PRIORIDAD.visible) {
      // El WASM es síncrono. Si todos están ocupados, la página visible
      // puede recuperar un hilo y dejar la franja de fondo para después.
      const ocupado = hilos.find((h) => h.trabajo.anulado) || hilos.find((h) => h.trabajo.prioridad > trabajo.prioridad);
      if (ocupado) {
        if (!ocupado.trabajo.anulado) pendientes.push(ocupado.trabajo);
        ocupado.trabajo = null;
        if (ocupado.listo) tirarHilo(ocupado);
        ordenar();
        continue;
      }
    }
    if (!hilo) return;
    pendientes.shift();
    hilo.trabajo = trabajo;
    enviar(hilo);
  }
}
function encargar(datos, prioridad) {
  const trabajo = { id: siguienteTrabajo++, datos, prioridad };
  trabajo.promesa = new Promise((bien, mal) => Object.assign(trabajo, { bien, mal }));
  pendientes.push(trabajo);
  ordenar();
  repartir();
  return trabajo;
}
function soltar(trabajo, error) {
  trabajo.anulado = true;
  trabajo.mal(error);
  const i = pendientes.indexOf(trabajo);
  if (i >= 0) return void pendientes.splice(i, 1);
  const hilo = hilos.find((h) => h.trabajo === trabajo);
  if (!hilo) return;
  if (!hilo.listo) {
    hilo.trabajo = null;
    return;
  }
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

function dibujarConLinze(engine, page, original, doc, params) {
  const lienzo = params.canvasContext.canvas;
  const trabajos = new Set();
  let prioridad = PRIORIDAD[params.prioridad] ?? PRIORIDAD.visible;
  let cancelado = false;
  function descartar(error) {
    for (const trabajo of trabajos) soltar(trabajo, error);
    trabajos.clear();
    repartir();
  }
  let respaldo = null;
  let cortar;
  const cancelacion = new Promise((_, mal) => (cortar = mal));
  cancelacion.catch(() => {});
  const inicio = params.canvasContext.getTransform();
  const intento = async () => {
    const config = await params.optionalContentConfigPromise;
    if (cancelado) return;
    const apagadas = config ? capasApagadas(config) : undefined;
    if (apagadas === null) throw new Error("capas que Linze no entiende");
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
      }, prioridad);
      trabajos.add(trabajo);
      // El búfer ya viene transferido. Pintar y soltar cada franja al llegar,
      // sin retener todos los píxeles de la página hasta la última respuesta.
      franjas.push(trabajo.promesa.then(({ pixeles, avisos }) => {
        if (!trabajos.delete(trabajo)) return;
        if (INCOMPLETO.test(avisos)) throw new Error(avisos);
        params.canvasContext.putImageData(new ImageData(pixeles, ancho, trabajo.datos.alto), 0, y);
        tarea.franjasListas++;
      }));
    }
    await Promise.all(franjas);
  };
  const tarea = { onContinue: null, separateAnnots: false, motor: "linze", franjasListas: 0 };
  tarea.priorizar = () => {
    prioridad = PRIORIDAD.visible;
    for (const trabajo of trabajos) trabajo.prioridad = prioridad;
    ordenar();
    repartir();
  };
  tarea.promise = (async () => {
    try {
      await Promise.race([intento(), cancelacion]);
      fallosSeguidos = 0;
      doc.dibujadas += 1;
    } catch (error) {
      if (cancelado) throw error;
      descartar(error);
      if (/descargar el motor|hilo del motor/.test(error.message)) fallosSeguidos += 1;
      doc.respaldos.push(`p. ${page.pageNumber}: ${error.message}`);
      tarea.motor = "pdfjs";
      tarea.motivoRespaldo = error.message;
      respaldo = original.call(page, params);
      await respaldo.promise;
    }
  })();
  tarea.cancel = (espera = 0) => {
    if (cancelado) return;
    cancelado = true;
    if (respaldo) return respaldo.cancel(espera);
    const error = new engine.RenderingCancelledException(`Dibujo cancelado, página ${page.pageNumber}`, espera);
    cortar(error);
    descartar(error);
  };
  doc.tareas.add(tarea);
  const quitar = () => doc.tareas.delete(tarea);
  tarea.promise.then(quitar, quitar);
  return tarea;
}

// Hace que las páginas de un documento de pdf.js las dibuje Linze, si es el
// motor elegido en ese momento. `params.motor` pide uno concreto para un solo
// dibujo (el diagnóstico los compara).
export function conLinze(engine, pdf, blob, clave = () => null) {
  if (!hayLinze() || pdf.isPureXfa) return pdf;
  const doc = { numero: siguienteDoc++, blob, clave, dibujadas: 0, respaldos: [], tareas: new Set() };
  const pedir = pdf.getPage.bind(pdf);
  const vistas = new WeakSet();
  pdf.getPage = async (n) => {
    const page = await pedir(n);
    if (vistas.has(page)) return page;
    vistas.add(page);
    const original = page.render;
    page.render = function (params) {
      const linze = params.motor ? (params.motor === "linze" || params.motor === "lince") : linzeActivo();
      const raro = !linze || !params.canvasContext || params.background || params.pageColors || params.annotationCanvasMap || (params.intent && params.intent !== "display");
      if (!raro) return dibujarConLinze(engine, page, original, doc, params);
      const tarea = original.call(page, params);
      const pedido = params.motor || motorElegido();
      if (pedido === "linze" || pedido === "lince") {
        tarea.motivoRespaldo = linze ? "Opciones de dibujo exclusivas de pdf.js" : "Linze se desactivó tras varios fallos seguidos";
      }
      return tarea;
    };
    return page;
  };
  const destruir = pdf.destroy.bind(pdf);
  pdf.destroy = () => {
    for (const tarea of doc.tareas) tarea.cancel();
    for (const hilo of hilos) if (hilo.docs.delete(doc.numero)) hilo.worker.postMessage({ tipo: "cerrar", doc: doc.numero });
    return destruir();
  };
  pdf.linze = doc; // para las pruebas y el diagnóstico
  return pdf;
}
