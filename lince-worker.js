// Lince (motor de PDF propio, en Rust) dentro de un hilo de trabajo. Lee el
// Blob por trozos, solo lo que le hace falta, y devuelve píxeles.
let motor = null; // la instancia de WebAssembly, en cuanto se pide algo
const documentos = new Map(); // número → { blob, entero, trozos }

const TROZO = 256 * 1024;
const MAX_TROZOS = 64;
const ENTERO_MAX = 8 * 1024 * 1024;
const lector = new FileReaderSync();

function trozo(doc, n) {
  let datos = doc.trozos.get(n);
  if (datos) {
    doc.trozos.delete(n); // lo último que se usa, al final
  } else {
    datos = new Uint8Array(lector.readAsArrayBuffer(doc.blob.slice(n * TROZO, (n + 1) * TROZO)));
    if (doc.trozos.size >= MAX_TROZOS) doc.trozos.delete(doc.trozos.keys().next().value);
  }
  doc.trozos.set(n, datos);
  return datos;
}

function leer(numero, desde, puntero, largo) {
  const doc = documentos.get(numero);
  if (!doc) return 0;
  const destino = new Uint8Array(motor.memory.buffer, puntero >>> 0, largo >>> 0);
  if (doc.entero) {
    const parte = doc.entero.subarray(desde, desde + destino.length);
    destino.set(parte);
    return parte.length;
  }
  if (destino.length > TROZO) {
    const parte = new Uint8Array(lector.readAsArrayBuffer(doc.blob.slice(desde, desde + destino.length)));
    destino.set(parte);
    return parte.length;
  }
  let hechos = 0;
  while (hechos < destino.length) {
    const pos = desde + hechos;
    const datos = trozo(doc, Math.floor(pos / TROZO));
    const parte = datos.subarray(pos % TROZO, (pos % TROZO) + destino.length - hechos);
    if (!parte.length) break;
    destino.set(parte, hechos);
    hechos += parte.length;
  }
  return hechos;
}

async function arrancar(url) {
  const respuesta = await fetch(url);
  if (!respuesta.ok) throw new Error(`No se pudo descargar el motor (${respuesta.status})`);
  const { instance } = await WebAssembly.instantiate(await respuesta.arrayBuffer(), { lince: { leer } });
  motor = instance.exports;
}

function ponerEntrada(bytes) {
  const p = motor.entrada(bytes.length) >>> 0;
  new Uint8Array(motor.memory.buffer, p, bytes.length).set(bytes);
}
function avisos() {
  return new TextDecoder().decode(new Uint8Array(motor.memory.buffer, motor.avisos() >>> 0, motor.avisos_largo()));
}

async function abrir({ doc, blob, clave }) {
  if (documentos.has(doc)) return;
  const entero = blob.size <= ENTERO_MAX ? new Uint8Array(lector.readAsArrayBuffer(blob)) : null;
  documentos.set(doc, { blob, entero, trozos: new Map() });
  ponerEntrada(clave ? new TextEncoder().encode(clave) : new Uint8Array());
  if (!motor.abrir(doc, blob.size)) {
    documentos.delete(doc);
    throw new Error(avisos() || "No se pudo abrir el documento");
  }
}

function dibujar({ doc, pagina, m, ancho, alto, sinCampos, apagadas }) {
  ponerEntrada(apagadas ? new Uint8Array(new Uint32Array(apagadas).buffer) : new Uint8Array());
  const modo = (sinCampos ? 1 : 0) | (apagadas ? 2 : 0);
  if (!motor.dibujar(doc, pagina, ...m, ancho, alto, modo)) throw new Error(avisos() || "No se pudo dibujar la página");
  const pixeles = new Uint8ClampedArray(ancho * alto * 4);
  pixeles.set(new Uint8Array(motor.memory.buffer, motor.salida() >>> 0, pixeles.length));
  return { pixeles, avisos: avisos() };
}

let cola = Promise.resolve();
self.onmessage = ({ data }) => {
  cola = cola.then(async () => {
    try {
      if (data.tipo === "cerrar") {
        documentos.delete(data.doc);
        motor?.cerrar(data.doc);
        return;
      }
      if (!motor) await arrancar(data.url);
      await abrir(data);
      const r = dibujar(data);
      self.postMessage({ id: data.id, ...r, memoria: motor.memory.buffer.byteLength }, [r.pixeles.buffer]);
    } catch (error) {
      // Tras un fallo de WebAssembly la instancia no es de fiar: `roto` pide otro hilo.
      const roto = error instanceof WebAssembly.RuntimeError;
      let causa = "";
      try {
        if (roto) causa = ` (${avisos()})`;
      } catch {}
      self.postMessage({ id: data.id, error: String(error?.message || error) + causa, roto: roto || !motor });
    }
  });
};
