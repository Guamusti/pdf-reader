// ---- Corregir texto sobre la página del PDF ----
// Se pulsa una línea, se cambia y el resto queda igual. Aquí está lo que se ve
// (las líneas sobre la página, la ficha para escribir y la barra) y el guardado;
// el trabajo dentro del PDF lo hace pdf-correct-core.js. app.js carga este módulo
// solo al usarlo y le pasa en `app` lo que necesita de ella.
import { CorreccionError, ESCALA_MINIMA, MOTIVOS, abrirCorreccion, comprobarTexto, mismaPagina, nombreCorregido } from "./pdf-correct-core.js?v=1";

const TAMANO_MAXIMO = 150 * 1024 * 1024;
const PAGINAS_DE_MUESTRA = 12;
const RITMO = 120;
const SVG = "http://www.w3.org/2000/svg";

let estilos = null;
function cargarEstilos() {
  estilos ||= new Promise((listo) => {
    const enlace = document.createElement("link");
    enlace.rel = "stylesheet";
    enlace.href = "pdf-correct.css?v=1";
    enlace.onload = enlace.onerror = listo;
    document.head.append(enlace);
  });
  return estilos;
}

const AVISOS_DE_PAGINA = {
  escaneada: "Esta página es una imagen escaneada: no tiene letras que se puedan corregir.",
  "sin-texto": "En esta página no hay texto que corregir.",
  distinta: "Esta página no se puede corregir con seguridad: su contenido se lee de dos maneras distintas.",
};
const respiro = () => new Promise((listo) => setTimeout(listo, 30));

export function crearCorrector(app) {
  const { $, toast, escapeHtml, iconSvg, confirmDialog, showLoader } = app;
  let sesion = null;

  function aviso(titulo, texto) {
    return new Promise((listo) => {
      document.querySelector(".lib-dialog")?.remove();
      const dialogo = document.createElement("div");
      dialogo.className = "lib-dialog choose-dialog";
      dialogo.innerHTML = `<div class="lib-dialog-card" role="alertdialog" aria-modal="true" aria-label="${escapeHtml(titulo)}"><strong>${escapeHtml(titulo)}</strong><p class="lib-dialog-text">${escapeHtml(texto)}</p><div class="lib-dialog-actions"><button type="button" class="is-primary">Entendido</button></div></div>`;
      const cerrarlo = () => {
        window.removeEventListener("keydown", tecla, true);
        dialogo.remove();
        listo();
      };
      const tecla = (evento) => {
        if (evento.key !== "Escape") return;
        evento.preventDefault();
        evento.stopImmediatePropagation();
        cerrarlo();
      };
      dialogo.addEventListener("click", (evento) => (evento.target === dialogo || evento.target.closest("button")) && cerrarlo());
      window.addEventListener("keydown", tecla, true);
      document.body.append(dialogo);
      dialogo.querySelector("button").focus();
    });
  }

  // ---- Entrar ----
  let abriendo = false;
  async function abrir() {
    if (sesion) return cerrar();
    if (abriendo) return;
    abriendo = true;
    try {
      await entrar();
    } finally {
      abriendo = false;
    }
  }
  async function entrar() {
    const libro = app.libro();
    const pdf = app.pdf();
    if (!libro || !pdf) return toast("Abre un PDF primero");
    if (pdf.isPureXfa) return aviso("Este formulario no se puede corregir", "Es un formulario XFA: lo que se ve lo genera el propio formulario, no la página.");
    if ((libro.size || libro.blob?.size || 0) > TAMANO_MAXIMO) return aviso("Este PDF es demasiado grande", "Para corregirlo hay que rehacer el archivo entero en la memoria, y con más de 150 MB el navegador podría cerrarse.");
    showLoader(true, "Preparando la corrección…", "Leyendo las letras del PDF");
    let motor;
    try {
      const [lib, bytes] = await Promise.all([app.cargarPdfLib(), app.bytes(libro), cargarEstilos()]);
      await respiro();
      if (app.pdf() !== pdf) return;
      motor = await abrirCorreccion(lib, bytes);
      if (motor.paginas.length !== pdf.numPages) throw new CorreccionError("danado", "La estructura de este PDF está dañada y no se puede reescribir con seguridad.");
      if (escaneadoEntero(motor)) throw new CorreccionError("escaneado", "Sus páginas son imágenes escaneadas: no hay letras que cambiar, solo una foto de ellas. Reconocer el texto (OCR) sirve para buscar y copiar, pero no cambia la imagen.");
    } catch (error) {
      if (!(error instanceof CorreccionError)) {
        console.error("No se pudo preparar la corrección", error);
        return toast("No se pudo preparar la corrección de este PDF", 4000);
      }
      showLoader(false);
      return aviso("Este PDF no se puede corregir", error.message);
    } finally {
      showLoader(false);
    }
    if (motor.firmado && !(await confirmDialog({ title: "Este PDF está firmado", text: "El original seguirá firmado y no se toca. La copia corregida deja de estarlo: una firma electrónica no vale para un documento cambiado, así que se quita de la copia.", confirmLabel: "Continuar" }))) return;
    if (app.pdf() !== pdf || sesion) return;
    await app.prepararVista();
    sesion = { libro, pdf, motor, cambios: {}, atras: [], adelante: [], paginas: new Map(), capas: new Map(), editando: null, dibujos: new Map(), cola: Promise.resolve() };
    hacerSitio(true);
    montarBarra();
    window.addEventListener("keydown", teclas, true);
    sesion.reloj = setInterval(sincronizar, RITMO);
    sincronizar();
  }

  function escaneadoEntero(motor) {
    const total = motor.paginas.length;
    const actual = app.paginaActual();
    const paso = Math.max(1, Math.floor(total / PAGINAS_DE_MUESTRA));
    const muestra = [actual];
    for (let n = 1; n <= total && muestra.length <= PAGINAS_DE_MUESTRA; n += paso) if (n !== actual) muestra.push(n);
    let escaneadas = 0;
    for (const n of muestra) {
      try {
        const { motivo } = motor.analizar(n);
        if (!motivo) return false;
        if (motivo === "escaneada") escaneadas++;
      } catch {
        return false;
      }
    }
    return escaneadas > 0;
  }

  // ---- Salir ----
  const cuantos = () => Object.values(sesion?.cambios || {}).reduce((suma, pagina) => suma + Object.keys(pagina).length, 0);
  async function cerrar({ preguntar = true } = {}) {
    if (!sesion) return true;
    const mia = sesion;
    if (mia.guardando) return false;
    const n = cuantos();
    if (preguntar && (n || fichaCambiada())) {
      const seguro = await confirmDialog({ title: "¿Salir sin guardar?", text: n > 1 ? `Se perderán las ${n} correcciones que has hecho.` : "Se perderá la corrección que has hecho.", confirmLabel: "Salir sin guardar", cancelLabel: "Seguir corrigiendo", danger: true });
      if (!seguro) return false;
    }
    if (sesion === mia) desmontar();
    return true;
  }
  function desmontar() {
    clearInterval(sesion.reloj);
    clearTimeout(sesion.espera);
    window.removeEventListener("keydown", teclas, true);
    vigilarTeclado(false);
    for (const capa of sesion.capas.values()) quitarCapa(capa);
    sesion.barra.remove();
    sesion.ficha?.remove();
    hacerSitio(false);
    sesion = null;
  }

  // La barra va arriba y la página le hace sitio, sin que se mueva lo que se lee.
  function hacerSitio(si) {
    const visor = $("viewer");
    const margen = () => parseFloat(getComputedStyle(visor).paddingTop) || 0;
    const [antes, donde] = [margen(), visor.scrollTop];
    document.body.classList.toggle("is-correcting", si);
    // Al principio del documento se enseña desde arriba, con el primer renglón libre.
    visor.scrollTop = si && donde <= 40 ? 0 : donde + margen() - antes;
  }

  // ---- Barra ----
  function montarBarra() {
    const barra = document.createElement("div");
    barra.className = "pc-bar";
    barra.setAttribute("role", "toolbar");
    barra.setAttribute("aria-label", "Corregir texto");
    barra.innerHTML = `<div class="pc-bar-text"><strong>Corregir texto</strong><span class="pc-hint" role="status"></span></div><div class="pc-bar-actions"><button type="button" class="pc-icon" data-pc="undo" aria-label="Deshacer" title="Deshacer">${iconSvg("back")}</button><button type="button" class="pc-icon" data-pc="redo" aria-label="Rehacer" title="Rehacer">${iconSvg("forward")}</button><button type="button" class="pc-save" data-pc="save">Guardar<span> copia</span></button><button type="button" class="pc-icon" data-pc="close" aria-label="Salir de la corrección" title="Salir">${iconSvg("close")}</button></div>`;
    barra.addEventListener("click", (evento) => {
      const orden = evento.target.closest("[data-pc]")?.dataset.pc;
      if (orden === "undo") deshacer();
      else if (orden === "redo") rehacer();
      else if (orden === "save") guardar();
      else if (orden === "close") cerrar();
    });
    document.body.append(barra);
    sesion.barra = barra;
    pintarBarra();
  }
  function pintarBarra() {
    if (!sesion) return;
    const n = cuantos();
    const pagina = sesion.paginas.get(app.paginaActual());
    const pista = pagina?.aviso || (n ? `${n} ${n === 1 ? "línea cambiada" : "líneas cambiadas"}, sin guardar` : pagina?.lista ? "Pulsa la línea que quieras cambiar" : "Leyendo la página…");
    const donde = sesion.barra.querySelector(".pc-hint");
    if (donde.textContent !== pista) donde.textContent = pista;
    sesion.barra.querySelector('[data-pc="undo"]').disabled = !sesion.atras.length;
    sesion.barra.querySelector('[data-pc="redo"]').disabled = !sesion.adelante.length;
    sesion.barra.querySelector('[data-pc="save"]').disabled = !n && !fichaCambiada();
  }

  // ---- Historial ----
  function cambiar(cambios) {
    sesion.atras.push(sesion.cambios);
    sesion.adelante = [];
    sesion.cambios = cambios;
    alCambiar();
  }
  function mover(desde, hacia) {
    if (!sesion || !sesion[desde].length || sesion.guardando) return;
    cerrarFicha();
    sesion[hacia].push(sesion.cambios);
    sesion.cambios = sesion[desde].pop();
    alCambiar();
  }
  const deshacer = () => mover("atras", "adelante");
  const rehacer = () => mover("adelante", "atras");
  function conCambio(numero, id, cambio) {
    const pagina = { ...sesion.cambios[numero] };
    if (cambio) pagina[id] = cambio;
    else delete pagina[id];
    const cambios = { ...sesion.cambios, [numero]: pagina };
    if (!Object.keys(pagina).length) delete cambios[numero];
    return cambios;
  }
  function alCambiar() {
    pintarBarra();
    for (const capa of sesion.capas.values()) {
      marcarLineas(capa);
      redibujar(capa.numero);
    }
  }

  function teclas(evento) {
    if (!sesion || document.querySelector(".lib-dialog")) return;
    const orden = evento.ctrlKey || evento.metaKey;
    const letra = evento.key.toLowerCase();
    const parar = () => (evento.preventDefault(), evento.stopImmediatePropagation());
    if (evento.key === "Escape") {
      parar();
      if (sesion.editando) cerrarFicha();
      else cerrar();
      return;
    }
    if (orden && letra === "s") {
      parar();
      guardar();
      return;
    }
    if (evento.target.closest?.(".pc-card")) {
      // Dentro de la ficha las teclas son de lo que se escribe, no de la app.
      evento.stopImmediatePropagation();
      if (evento.key === "Enter" && !evento.isComposing && evento.target.matches("textarea")) {
        evento.preventDefault();
        aplicar();
      }
      return;
    }
    if (orden && !evento.altKey && (letra === "z" || letra === "y")) {
      parar();
      if (letra === "y" || evento.shiftKey) rehacer();
      else deshacer();
    } else if ((evento.key === "Enter" || evento.key === " ") && evento.target.matches?.(".pc-line")) {
      parar();
      evento.target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
  }

  // ---- Las líneas, sobre cada página que se ve ----
  function sincronizar() {
    if (!sesion) return;
    if (app.pdf() !== sesion.pdf || app.libro()?.id !== sesion.libro.id) return desmontar();
    const vistas = app.superficies();
    const hosts = new Set(vistas.map((vista) => vista.host));
    const quitar = (capa) => (quitarCapa(capa), sesion.capas.delete(capa.host));
    for (const capa of [...sesion.capas.values()]) if (!hosts.has(capa.host)) quitar(capa);
    for (const { host, page } of vistas) {
      const lienzo = host.querySelector(":scope > canvas");
      const medida = `${lienzo?.width}x${lienzo?.height}`;
      let capa = sesion.capas.get(host);
      if (capa && (capa.numero !== page || capa.giro !== app.giro() || !capa.nodo.isConnected)) {
        quitar(capa);
        capa = null;
      }
      if (!capa) {
        capa = { host, numero: page, giro: app.giro(), medida, nodo: document.createElement("div"), parches: document.createElement("div") };
        const nueva = capa;
        capa.nodo.className = "pc-layer";
        capa.parches.className = "pc-patches";
        // Los toques sueltos son para las líneas: ni esconden la cabecera ni
        // pasan página. Deslizar y pellizcar siguen funcionando.
        for (const tipo of ["pointerdown", "pointerup", "click", "dblclick"]) capa.nodo.addEventListener(tipo, (evento) => evento.stopPropagation());
        capa.nodo.addEventListener("click", (evento) => {
          const forma = evento.target.closest?.(".pc-line") || cercana(nueva.nodo, evento);
          if (forma) elegir(page, Number(forma.dataset.id));
        });
        host.append(capa.parches, capa.nodo);
        sesion.capas.set(host, capa);
        prepararPagina(page).then(() => sesion?.capas.get(host) === nueva && pintarLineas(nueva));
        redibujar(page);
      } else if (capa.medida !== medida) {
        capa.medida = medida;
        redibujar(page);
      }
    }
    if (sesion.ultima !== app.paginaActual()) {
      sesion.ultima = app.paginaActual();
      pintarBarra();
    }
  }
  // Con el dedo y la página pequeña es fácil caer entre dos líneas.
  function cercana(nodo, { clientX: x, clientY: y }) {
    let mejor = null;
    let cerca = 16;
    for (const forma of nodo.querySelectorAll(".pc-line")) {
      const caja = forma.getBoundingClientRect();
      const lejos = Math.hypot(Math.max(caja.left - x, 0, x - caja.right), Math.max(caja.top - y, 0, y - caja.bottom));
      if (lejos < cerca) (cerca = lejos), (mejor = forma);
    }
    return mejor;
  }
  function quitarCapa(capa) {
    capa.nodo.remove();
    capa.parches.remove();
  }
  function prepararPagina(numero) {
    const mia = sesion;
    if (!mia.paginas.has(numero)) {
      const pagina = { lista: false, aviso: "", lineas: [] };
      mia.paginas.set(numero, pagina);
      pagina.promesa = (async () => {
        try {
          const contenido = await app.texto(await app.pagina(numero));
          await respiro();
          if (sesion !== mia) return;
          const { lineas, motivo } = mia.motor.analizar(numero);
          if (motivo) pagina.aviso = AVISOS_DE_PAGINA[motivo];
          else if (!mismaPagina(lineas, textoDe(contenido))) pagina.aviso = AVISOS_DE_PAGINA.distinta;
          else pagina.lineas = lineas;
        } catch (error) {
          if (!(error instanceof CorreccionError)) console.warn("No se pudo leer la página para corregirla", error);
          pagina.aviso = error instanceof CorreccionError ? error.message : "No se pudo leer el texto de esta página.";
        }
        pagina.lista = true;
        if (sesion === mia) pintarBarra();
      })();
    }
    return mia.paginas.get(numero).promesa;
  }
  const textoDe = (contenido) => contenido.items.map((item) => item.str || "").join("");
  const vistaDe = async (numero) => (await app.pagina(numero)).getViewport({ scale: 1, rotation: app.giro() });
  async function pintarLineas(capa) {
    const { lineas } = sesion.paginas.get(capa.numero);
    const vista = await vistaDe(capa.numero);
    if (!sesion || !capa.nodo.isConnected) return;
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", `0 0 ${vista.width} ${vista.height}`);
    svg.setAttribute("preserveAspectRatio", "none");
    for (const linea of lineas) {
      const forma = document.createElementNS(SVG, "polygon");
      forma.setAttribute("class", `pc-line${linea.motivo ? " is-blocked" : ""}`);
      forma.setAttribute("role", "button");
      forma.setAttribute("tabindex", "0");
      forma.dataset.id = linea.id;
      svg.append(forma);
    }
    capa.vista = vista;
    capa.nodo.replaceChildren(svg);
    marcarLineas(capa);
  }
  function marcarLineas(capa) {
    const cambios = sesion.cambios[capa.numero] || {};
    const lineas = sesion.paginas.get(capa.numero)?.lineas || [];
    const visibles = new Map(cambiosConBorrador(capa.numero).map((cambio) => [cambio.id, cambio]));
    for (const forma of capa.nodo.querySelectorAll(".pc-line")) {
      const id = Number(forma.dataset.id);
      forma.classList.toggle("is-changed", Boolean(cambios[id]));
      forma.classList.toggle("is-active", sesion.editando?.numero === capa.numero && sesion.editando.id === id);
      const linea = lineas[id];
      if (!linea) continue;
      const puntos = contorno(linea, visibles.get(id) || linea, { solo: true });
      forma.setAttribute("points", puntos.map((p) => capa.vista.convertToViewportPoint(...p).map((n) => n.toFixed(2)).join(",")).join(" "));
      forma.setAttribute("aria-label", `${linea.motivo ? "No se puede corregir" : cambios[id] ? "Corregida" : "Corregir"}: ${cambios[id]?.texto || linea.texto || "texto sin letras reconocibles"}`);
    }
  }

  // ---- Cómo va a quedar ----
  // La página corregida se dibuja de verdad y se enseñan solo los trozos de las
  // líneas cambiadas, encima de la página abierta.
  const cambioDe = (plan) => ({ id: plan.linea.id, texto: plan.texto, escala: plan.escala, ini: plan.ini, fin: plan.fin });
  const hechosDe = (numero) => Object.entries(sesion.cambios[numero] || {}).map(([id, cambio]) => ({ id: Number(id), ...cambio }));
  function cambiosConBorrador(numero) {
    const lista = hechosDe(numero);
    const e = sesion.editando;
    if (!e || e.numero !== numero || !e.plan || e.plan.imposibles.length) return lista;
    const otras = lista.filter((cambio) => cambio.id !== e.id);
    if (e.plan.texto !== e.linea.texto) otras.push(cambioDe(e.plan));
    return otras;
  }
  const paraElMotor = (cambios) => cambios.map(({ id, texto, escala }) => ({ id, texto, escala }));
  function redibujar(numero) {
    const mia = sesion;
    const turno = (mia.dibujos.get(numero) || 0) + 1;
    mia.dibujos.set(numero, turno);
    const vigente = () => sesion === mia && mia.dibujos.get(numero) === turno;
    const capas = () => [...mia.capas.values()].filter((capa) => capa.numero === numero);
    mia.cola = mia.cola.then(async () => {
      if (!vigente()) return;
      const cambios = cambiosConBorrador(numero);
      if (!cambios.length) return capas().forEach((capa) => capa.parches.replaceChildren());
      let pdf = null;
      try {
        const { lineas } = mia.motor.analizar(numero);
        const { bytes } = await mia.motor.vistaPrevia(numero, paraElMotor(cambios));
        pdf = await app.abrirPdf(new Blob([bytes], { type: "application/pdf" }));
        const hoja = await pdf.getPage(1);
        const base = await vistaDe(numero);
        for (const capa of capas()) {
          const lienzo = capa.host.querySelector(":scope > canvas");
          if (!lienzo?.width) continue;
          const k = lienzo.width / base.width;
          const parches = [];
          for (const cambio of cambios) {
            const zona = zonaDe(lineas[cambio.id], cambio, base, k, lienzo);
            if (!zona) continue;
            const parche = document.createElement("canvas");
            parche.width = zona.ancho;
            parche.height = zona.alto;
            const vista = hoja.getViewport({ scale: k, rotation: base.rotation, offsetX: -zona.x, offsetY: -zona.y });
            await hoja.render({ canvasContext: parche.getContext("2d"), viewport: vista }).promise;
            if (!vigente()) return;
            const porcentaje = (parte, todo) => `${(parte / todo) * 100}%`;
            Object.assign(parche.style, { left: porcentaje(zona.x, lienzo.width), top: porcentaje(zona.y, lienzo.height), width: porcentaje(zona.ancho, lienzo.width), height: porcentaje(zona.alto, lienzo.height) });
            parches.push(parche);
          }
          capa.parches.replaceChildren(...parches);
        }
      } catch (error) {
        if (!vigente()) return;
        console.warn("No se pudo enseñar la corrección", error);
        capas().forEach((capa) => capa.parches.replaceChildren());
      } finally {
        pdf?.destroy();
      }
    });
  }
  // Lo que ocupan la línea antigua y la nueva, con aire para tildes y rabos; o,
  // con `solo`, el recuadro justo de la nueva.
  function contorno(linea, cambio, { solo = false } = {}) {
    const aire = solo ? 0 : 0.35 * linea.alto;
    const [dx, dy] = linea.dir;
    const desde = (solo ? cambio.ini : Math.min(linea.ini, cambio.ini)) - linea.ini - aire;
    const hasta = (solo ? cambio.fin : Math.max(linea.fin, cambio.fin)) - linea.fin + aire;
    const correr = ([x, y], a, p) => [x + a * dx - p * dy, y + a * dy + p * dx];
    const [q0, q1, q2, q3] = linea.esquinas;
    return [correr(q0, desde, -aire), correr(q1, hasta, -aire), correr(q2, hasta, aire), correr(q3, desde, aire)];
  }
  function zonaDe(linea, cambio, vista, k, { width, height }) {
    const puntos = contorno(linea, cambio).map((p) => vista.convertToViewportPoint(...p));
    const xs = puntos.map((p) => p[0] * k);
    const ys = puntos.map((p) => p[1] * k);
    const x = Math.max(0, Math.floor(Math.min(...xs)));
    const y = Math.max(0, Math.floor(Math.min(...ys)));
    const ancho = Math.min(width, Math.ceil(Math.max(...xs))) - x;
    const alto = Math.min(height, Math.ceil(Math.max(...ys))) - y;
    return ancho > 0 && alto > 0 ? { x, y, ancho, alto } : null;
  }

  // ---- La ficha de una línea ----
  function elegir(numero, id) {
    if (sesion.guardando) return;
    const linea = sesion.paginas.get(numero)?.lineas[id];
    if (!linea) return;
    if (sesion.editando?.numero === numero && sesion.editando.id === id) return sesion.ficha.querySelector("textarea")?.focus();
    // Lo que se estaba escribiendo en otra línea no se pierde: se aplica antes.
    if (fichaCambiada() && !aplicar()) return;
    cerrarFicha();
    const hecho = sesion.cambios[numero]?.[id];
    sesion.editando = { numero, id, linea, plan: null, ajustar: Boolean(hecho && hecho.escala < 1), hecho, error: "" };
    const ficha = document.createElement("div");
    ficha.className = "pc-card";
    ficha.setAttribute("role", "dialog");
    ficha.setAttribute("aria-label", linea.motivo ? "Línea que no se puede corregir" : "Corregir esta línea");
    ficha.innerHTML = linea.motivo
      ? `<p class="pc-why"><strong>Esta línea no se puede corregir</strong>${escapeHtml(MOTIVOS[linea.motivo] || "")}</p><div class="pc-card-actions"><button type="button" data-pc="cancel">Cerrar</button></div>`
      : `<label class="pc-label" for="pcTexto">Texto de la línea</label><textarea id="pcTexto" rows="1" spellcheck="true" autocomplete="off" enterkeyhint="done"></textarea><div class="pc-notes" aria-live="polite"></div><div class="pc-card-actions"><button type="button" data-pc="restore"${hecho ? "" : " hidden"}>Dejar como estaba</button><span class="pc-gap"></span><button type="button" data-pc="cancel">Cancelar</button><button type="button" class="is-primary" data-pc="apply">Aplicar</button></div>`;
    ficha.addEventListener("click", (evento) => {
      const orden = evento.target.closest("[data-pc]")?.dataset.pc;
      if (orden === "cancel") cerrarFicha();
      else if (orden === "apply") aplicar();
      else if (orden === "restore") {
        cerrarFicha({ dibujar: false });
        cambiar(conCambio(numero, id, null));
      } else if (orden === "fit") {
        sesion.editando.ajustar = true;
        revisar();
        ficha.querySelector("textarea").focus({ preventScroll: true });
      }
    });
    document.body.append(ficha);
    sesion.ficha = ficha;
    for (const capa of sesion.capas.values()) marcarLineas(capa);
    vigilarTeclado(true);
    const campo = ficha.querySelector("textarea");
    if (campo) {
      campo.value = hecho?.texto || linea.texto;
      campo.addEventListener("input", () => {
        if (/[\r\n]/.test(campo.value)) campo.value = campo.value.replace(/\s*[\r\n]+\s*/g, " ");
        crecer(campo);
        clearTimeout(sesion.espera);
        sesion.espera = setTimeout(revisar, 140);
      });
      crecer(campo);
      revisar();
      campo.focus({ preventScroll: true });
      campo.setSelectionRange(campo.value.length, campo.value.length);
    } else ficha.querySelector("button").focus({ preventScroll: true });
    colocarFicha();
  }
  function crecer(campo) {
    campo.style.height = "auto";
    campo.style.height = `${Math.min(campo.scrollHeight + 2, 132)}px`;
  }
  const escrito = () => sesion.ficha?.querySelector("textarea")?.value.normalize("NFC").replace(/[\s ]+/g, " ").trim() ?? "";
  function fichaCambiada() {
    const e = sesion?.editando;
    return Boolean(e && !e.linea.motivo && escrito() !== (e.hecho?.texto || e.linea.texto).trim());
  }
  function revisar() {
    const e = sesion?.editando;
    if (!e || e.linea.motivo) return;
    clearTimeout(sesion.espera);
    const texto = escrito();
    e.error = "";
    e.plan = null;
    if (!texto) e.error = "Escribe el texto nuevo. Borrar una línea entera no se puede desde aquí.";
    else {
      const hechos = sesion.cambios[e.numero] || {};
      const ocupado = (otra) => (hechos[otra.id] && otra.id !== e.id ? [hechos[otra.id].ini, hechos[otra.id].fin] : null);
      const probar = (escala) => sesion.motor.preparar(e.numero, e.id, texto, { ocupado, escala });
      try {
        e.plan = probar(1);
        if (e.ajustar && !e.plan.cabe && !e.plan.imposibles.length && e.plan.escalaJusta >= ESCALA_MINIMA) e.plan = probar(e.plan.escalaJusta);
      } catch (error) {
        if (!(error instanceof CorreccionError)) console.warn("No se pudo preparar la línea", error);
        e.error = error instanceof CorreccionError ? error.message : "Este cambio no se puede hacer en esta línea.";
      }
    }
    for (const capa of sesion.capas.values()) if (capa.numero === e.numero) marcarLineas(capa);
    pintarNotas();
    pintarBarra();
    redibujar(e.numero);
  }
  function pintarNotas() {
    const { plan, error, linea } = sesion.editando;
    const notas = [];
    const nota = (clase, html) => notas.push(`<p class="pc-note is-${clase}">${html}</p>`);
    const entreComillas = (lista) => lista.map((una) => `«${escapeHtml(una)}»`).join(", ");
    if (error) nota("bad", escapeHtml(error));
    if (plan?.imposibles.length) nota("bad", `Ninguna fuente disponible tiene ${plan.imposibles.length > 1 ? "estas letras" : "esta letra"}: ${entreComillas(plan.imposibles)}.`);
    else if (plan) {
      if (!plan.cabe && plan.escalaJusta >= ESCALA_MINIMA) nota("warn", `No cabe en su sitio. <button type="button" data-pc="fit">Ajustar la letra al ${Math.floor(plan.escalaJusta * 100)} %</button>`);
      else if (!plan.cabe) nota("bad", "No cabe en su sitio, ni siquiera con la letra algo más pequeña. Prueba con un texto más corto.");
      else if (plan.escala < 1) nota("info", `La letra de esta línea quedará al ${Math.floor(plan.escala * 100)} % de su tamaño.`);
      if (plan.sustituidas.length) {
        const faltan = [...new Set(plan.sustituidas.flatMap((una) => una.faltan))];
        const fuentes = [...new Set(plan.sustituidas.map((una) => una.fuente))].map(escapeHtml).join(", ");
        nota("warn", `La fuente del PDF no trae ${faltan.length > 1 ? "estas letras" : "esta letra"}: ${entreComillas(faltan)}. ${entreComillas(plan.sustituidas.map((una) => una.palabra))} ${plan.sustituidas.length > 1 ? "se escribirán" : "se escribirá"} con ${fuentes}, la más parecida, y puede notarse.`);
      }
      for (const uno of plan.avisos) nota("info", escapeHtml(uno.texto));
    }
    if (linea.compartida) nota("info", "Si este texto se repite en otras páginas, aquí solo cambia en esta.");
    sesion.ficha.querySelector(".pc-notes").innerHTML = notas.join("");
    sesion.ficha.querySelector('[data-pc="apply"]').disabled = !aplicable();
    colocarFicha();
  }
  const aplicable = () => {
    const plan = sesion?.editando?.plan;
    return Boolean(plan && !plan.imposibles.length && plan.cabe);
  };
  function aplicar() {
    revisar();
    if (!aplicable()) {
      sesion.ficha?.querySelector("textarea")?.focus();
      return false;
    }
    const e = sesion.editando;
    const igual = e.plan.texto === e.linea.texto.trim();
    const { id, ...cambio } = cambioDe(e.plan);
    const repetido = e.hecho && e.hecho.texto === cambio.texto && e.hecho.escala === cambio.escala;
    cerrarFicha({ dibujar: false });
    if ((igual && !e.hecho) || repetido) redibujar(e.numero);
    else cambiar(conCambio(e.numero, id, igual ? null : cambio));
    return true;
  }
  function cerrarFicha({ dibujar = true } = {}) {
    const e = sesion?.editando;
    if (!e) return;
    clearTimeout(sesion.espera);
    vigilarTeclado(false);
    const dentro = sesion.ficha.contains(document.activeElement);
    sesion.ficha.remove();
    sesion.ficha = null;
    sesion.editando = null;
    const conRaton = matchMedia("(hover: hover)").matches;
    for (const capa of sesion.capas.values()) {
      marcarLineas(capa);
      if (dentro && conRaton && capa.numero === e.numero) capa.nodo.querySelector(`[data-id="${e.id}"]`)?.focus({ preventScroll: true });
    }
    pintarBarra();
    if (dibujar) redibujar(e.numero);
  }
  const alMoverTeclado = () => colocarFicha();
  function vigilarTeclado(si) {
    const orden = si ? "addEventListener" : "removeEventListener";
    window.visualViewport?.[orden]("resize", alMoverTeclado);
    window.visualViewport?.[orden]("scroll", alMoverTeclado);
    window[orden]("resize", alMoverTeclado);
  }
  // En el ordenador, junto a la línea; en el móvil, una hoja abajo (encima del
  // teclado) con la línea siempre a la vista.
  function colocarFicha() {
    const ficha = sesion?.ficha;
    if (!ficha) return;
    const visible = window.visualViewport || { height: innerHeight, offsetTop: 0 };
    const hoja = innerWidth <= 700 || innerHeight <= 480;
    ficha.classList.toggle("is-sheet", hoja);
    const capa = [...sesion.capas.values()].find((una) => una.numero === sesion.editando.numero);
    const forma = capa?.nodo.querySelector(`[data-id="${sesion.editando.id}"]`);
    const visor = $("viewer");
    const alto = ficha.offsetHeight;
    const techo = Math.max(sesion.barra.getBoundingClientRect().bottom, visor.getBoundingClientRect().top) + 8;
    const suelo = visible.offsetTop + visible.height - (hoja ? alto : 0) - 12;
    let caja = forma?.getBoundingClientRect();
    if (caja && (caja.top < techo || caja.bottom > suelo)) {
      visor.scrollTop += caja.top - (techo + Math.max(0, (suelo - techo - caja.height) / 2));
      caja = forma.getBoundingClientRect();
    }
    if (hoja) {
      ficha.style.left = "";
      ficha.style.top = `${Math.max(visible.offsetTop, suelo + 12)}px`;
      return;
    }
    if (!caja) return;
    const ancho = ficha.offsetWidth;
    const debajo = caja.bottom + 14 + alto < innerHeight - 12;
    ficha.style.top = `${debajo ? caja.bottom + 14 : Math.max(techo, caja.top - 14 - alto)}px`;
    ficha.style.left = `${Math.max(12, Math.min(caja.left + Math.min(0, (caja.width - ancho) / 2), innerWidth - ancho - 12))}px`;
  }

  // ---- Guardar ----
  async function guardar() {
    if (!sesion || sesion.guardando) return;
    if (fichaCambiada() && !aplicar()) return;
    cerrarFicha();
    if (!cuantos()) return;
    const mia = sesion;
    const original = mia.libro;
    const pagina = app.paginaActual();
    let id = null;
    let hecho = null;
    mia.guardando = true;
    showLoader(true, "Haciendo la copia corregida…", "El original no se toca");
    try {
      await respiro();
      hecho = await mia.motor.guardar(Object.fromEntries(Object.keys(mia.cambios).map((numero) => [numero, paraElMotor(hechosDe(numero))])));
      showLoader(true, "Comprobando la copia…", "Que lo antiguo ya no está y lo demás sigue igual");
      await respiro();
      const fallo = await comprobar(mia, hecho.bytes);
      if (sesion !== mia) return;
      if (fallo) {
        console.warn("La copia corregida no pasa la comprobación:", fallo);
        showLoader(false);
        await aviso("No se ha guardado la copia", `Al comprobarla, ${fallo}. Para no darte un PDF mal corregido no se ha guardado nada; el original está intacto. Tus cambios siguen aquí por si quieres quitar alguno.`);
        return;
      }
      const nombre = nombreCorregido(original.name, await app.nombres());
      id = await app.guardarCopia(new File([hecho.bytes], nombre, { type: "application/pdf" }), mia.pdf.numPages, original.id);
    } catch (error) {
      console.error("No se pudo guardar la copia corregida", error);
      showLoader(false);
      await aviso("No se ha guardado la copia", error instanceof CorreccionError ? error.message : "Algo ha fallado al rehacer el PDF. El original está intacto y tus cambios siguen aquí.");
      return;
    } finally {
      mia.guardando = false;
      showLoader(false);
    }
    if (!id) return;
    const conNotas = app.conNotas();
    if (sesion === mia) desmontar();
    await app.abrirCopia(id, pagina, original.id);
    const notas = [];
    if (hecho.restos.length) notas.push(`Alguna palabra del texto antiguo aparece también ${hecho.restos.join(" y ")}. En las páginas corregidas ya no está.`);
    if (hecho.adjuntos) notas.push("El PDF lleva archivos adjuntos, que no se han cambiado.");
    if (conNotas) notas.push("Tus anotaciones se quedan en el original; la copia sale sin ellas.");
    if (hecho.repetida) notas.push("El texto antiguo sigue en las otras páginas donde se repite.");
    if (notas.length) await aviso("Copia corregida guardada", notas.join(" "));
    toast("Copia corregida guardada", 6000, { label: "Ver el original", run: () => app.abrirOriginal(original.id) });
  }

  // La copia se abre con pdf.js, que no tiene nada que ver con quien la ha
  // escrito: mismas páginas, lo antiguo fuera, lo nuevo dentro y ni un punto
  // distinto fuera de las líneas corregidas.
  async function comprobar(mia, bytes) {
    const copia = await abrirCorreccion(mia.motor.lib, bytes);
    const pdf = await app.abrirPdf(new Blob([bytes], { type: "application/pdf" }));
    try {
      if (pdf.numPages !== mia.pdf.numPages) return "no salen las mismas páginas";
      for (const numero of Object.keys(mia.cambios).map(Number)) {
        const { lineas } = mia.motor.analizar(numero);
        const cambios = hechosDe(numero);
        const [vieja, nueva] = await Promise.all([app.pagina(numero), pdf.getPage(numero)]);
        const [antes, despues] = await Promise.all([vieja.getTextContent(), nueva.getTextContent()]);
        const fallo = comprobarTexto(cambios.map((cambio) => ({ antes: lineas[cambio.id].texto, ahora: cambio.texto })), textoDe(antes), textoDe(despues), copia.analizar(numero).todas);
        if (fallo) return `en la página ${numero} ${fallo}`;
        // Con el equipo muy cargado pdf.js puede dibujar algo a medias: antes de
        // dar por mala la copia se mira otra vez.
        let distintos = await puntosDistintos(vieja, nueva, cambios, lineas);
        if (distintos > 12) distintos = await puntosDistintos(vieja, nueva, cambios, lineas);
        if (distintos > 12) return `en la página ${numero} cambiaba algo más que las líneas corregidas`;
      }
      return "";
    } finally {
      pdf.destroy();
    }
  }
  async function puntosDistintos(vieja, nueva, cambios, lineas) {
    const base = vieja.getViewport({ scale: 1 });
    const k = Math.min(3, 1400 / Math.max(base.width, base.height));
    const imagenes = [];
    let ancho = 0;
    for (const hoja of [vieja, nueva]) {
      const vista = hoja.getViewport({ scale: k, rotation: base.rotation });
      const lienzo = document.createElement("canvas");
      lienzo.width = Math.max(1, Math.floor(vista.width));
      lienzo.height = Math.max(1, Math.floor(vista.height));
      const contexto = lienzo.getContext("2d", { willReadFrequently: true });
      // Sin anotaciones: la firma que se quita de la copia no es un fallo.
      await hoja.render({ canvasContext: contexto, viewport: vista, annotationMode: 0, motor: "pdfjs" }).promise;
      contexto.setTransform(1, 0, 0, 1, 0, 0);
      contexto.fillStyle = "#fff";
      for (const cambio of cambios) {
        contexto.beginPath();
        for (const punto of contorno(lineas[cambio.id], cambio)) contexto.lineTo(...vista.convertToViewportPoint(...punto));
        contexto.fill();
      }
      ancho = lienzo.width;
      imagenes.push(contexto.getImageData(0, 0, lienzo.width, lienzo.height).data);
      lienzo.width = lienzo.height = 0;
    }
    const [a, b] = imagenes;
    if (a.length !== b.length) return Infinity;
    let distintos = 0;
    let primero = -1;
    for (let i = 0; i < a.length; i += 4)
      if (Math.abs(a[i] - b[i]) > 40 || Math.abs(a[i + 1] - b[i + 1]) > 40 || Math.abs(a[i + 2] - b[i + 2]) > 40) {
        if (!distintos++) primero = i / 4;
      }
    if (distintos > 12) console.warn(`Al comprobar la copia hay ${distintos} puntos distintos desde (${primero % ancho}, ${Math.floor(primero / ancho)}) de ${ancho}`);
    return distintos;
  }

  return {
    abrir,
    cerrar,
    get activo() {
      return Boolean(sesion);
    },
    get pendiente() {
      return Boolean(sesion && (cuantos() || fichaCambiada()));
    },
  };
}
