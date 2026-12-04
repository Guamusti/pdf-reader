// ---- Documentos HTML ----
// Páginas web guardadas, informes, exportaciones, documentación… Se leen de
// dos formas:
// · «Original»: el archivo tal cual (con su CSS y sus scripts) dentro de un
//   marco aislado. Sin `allow-same-origin`, sus scripts no pueden leer la
//   biblioteca, las notas ni nada del lector.
// · «Lectura»: solo el texto, limpio (ver cleanChapter en epub.js), con los
//   temas y ajustes de lectura de la app.
// Este módulo no toca el DOM: se puede probar con Node.

export function isHtmlFile(file) {
  return /\.(html?|xhtml)$/i.test(file?.name || "") || file?.type === "text/html" || file?.type === "application/xhtml+xml";
}

// Bytes → texto respetando la codificación declarada (BOM, <meta charset> o
// http-equiv). Muchas páginas antiguas están en windows-1252 o ISO-8859-1:
// leídas como UTF-8 salen las tildes rotas.
export function decodeHtml(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8").decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 2048));
  const declared = head.match(/<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i)?.[1];
  if (declared && !/^utf-?8$/i.test(declared)) {
    try {
      return new TextDecoder(declared).decode(bytes);
    } catch {}
  }
  return new TextDecoder("utf-8").decode(bytes);
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decodeEntities(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (match, code) => {
    if (code[0] === "#") {
      const value = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(value) && value > 0 && value < 0x110000 ? String.fromCodePoint(value) : match;
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });
}
export function htmlTitle(source) {
  const raw = String(source).match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "";
  return decodeEntities(raw).replace(/\s+/g, " ").trim();
}

// Puente entre la página original (en su marco aislado) y el lector. Va como
// primer script de la página:
// · informa de cuánto se ha avanzado (para el progreso y volver al mismo
//   punto al reabrir);
// · obedece a «ir a la sección N» del índice, «volver a este punto» y al zoom;
// · los enlaces y formularios que irían a otra página se abren en una pestaña
//   nueva en vez de sustituir el documento dentro del marco;
// · da a la página un localStorage que funciona: en el marco aislado el del
//   navegador no existe (las páginas que guardan el tema, ejercicios o
//   preferencias fallaban o lo perdían todo). Empieza con lo guardado (llega
//   incrustado, disponible antes que los scripts de la página) y cada cambio
//   se envía al lector para guardarlo. sessionStorage, solo en memoria;
// · si un texto queda casi invisible sobre su fondo (p. ej. un recuadro con
//   fondo claro fijo cuando la página pasa a tema oscuro), le da un color
//   legible. Solo actúa con contraste muy bajo y se recalcula al cambiar el
//   tema de la página.
// Los mensajes que recibe la app se validan: la página no puede pedirle nada.
export const BRIDGE_ATTR = "data-paper-bridge";
function bridgeScript() {
  const config = __CONFIG__;
  const post = (data) => parent.postMessage(data, "*");
  const root = () => document.scrollingElement || document.documentElement;
  const ratio = () => {
    const el = root();
    const max = el.scrollHeight - innerHeight;
    return max > 0 ? Math.min(1, Math.max(0, el.scrollTop / max)) : 0;
  };

  function makeStorage(initial, persist) {
    const map = new Map(Object.entries(initial || {}));
    let queued = false;
    const changed = () => {
      if (!persist || queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        post({ paperHtml: "storage", data: Object.fromEntries(map) });
      });
    };
    const api = {
      getItem(k) {
        k = String(k);
        return map.has(k) ? map.get(k) : null;
      },
      setItem(k, v) {
        map.set(String(k), String(v));
        changed();
      },
      removeItem(k) {
        if (map.delete(String(k))) changed();
      },
      clear() {
        if (!map.size) return;
        map.clear();
        changed();
      },
      key(i) {
        return [...map.keys()][i] ?? null;
      },
      get length() {
        return map.size;
      },
    };
    return new Proxy(api, {
      get: (t, p) => (p in t ? t[p] : typeof p === "string" && map.has(p) ? map.get(p) : undefined),
      set: (t, p, v) => {
        if (typeof p === "string" && !(p in t)) t.setItem(p, v);
        return true;
      },
      deleteProperty: (t, p) => {
        t.removeItem(p);
        return true;
      },
      has: (t, p) => p in t || map.has(String(p)),
      ownKeys: () => [...map.keys()],
      getOwnPropertyDescriptor: (t, p) =>
        typeof p === "string" && map.has(p) ? { value: map.get(p), enumerable: true, configurable: true, writable: true } : undefined,
    });
  }
  const install = (name, value) => {
    try {
      if (window[name]) return;
    } catch {}
    try {
      Object.defineProperty(window, name, { value, configurable: true, enumerable: true });
    } catch {}
  };
  install("localStorage", makeStorage(config.storage, true));
  install("sessionStorage", makeStorage({}, false));

  const applyZoom = (value) => {
    if (typeof value === "number" && value > 0) document.documentElement.style.zoom = value === 1 ? "" : String(value);
  };
  applyZoom(config.zoom);

  // Contraste: luminancia relativa (WCAG) de un color rgb()/rgba().
  const parse = (c) => {
    const m = /rgba?\(([^)]+)\)/.exec(c || "");
    if (!m) return null;
    const v = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r: v[0], g: v[1], b: v[2], a: v.length > 3 ? v[3] : 1 };
  };
  const lum = (c) => {
    const f = (x) => {
      x /= 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const contrast = (a, b) => {
    const x = lum(a);
    const y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  const FIXED = "data-paper-contrast";
  function fixContrast() {
    document.querySelectorAll("[" + FIXED + "]").forEach((el) => {
      el.style.removeProperty("color");
      el.removeAttribute(FIXED);
    });
    const backgrounds = new Map();
    const backgroundOf = (el) => {
      for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
        if (backgrounds.has(node)) return backgrounds.get(node);
        const style = getComputedStyle(node);
        if (style.backgroundImage !== "none") {
          backgrounds.set(node, null);
          return null;
        }
        const bg = parse(style.backgroundColor);
        if (bg && bg.a >= 0.85) {
          backgrounds.set(node, bg);
          return bg;
        }
      }
      return null;
    };
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    const seen = new Set();
    let count = 0;
    for (let text = walker.nextNode(); text && count < 6000; text = walker.nextNode()) {
      const el = text.parentElement;
      if (!el || seen.has(el) || !text.data.trim()) continue;
      seen.add(el);
      count++;
      const style = getComputedStyle(el);
      const fg = parse(style.color);
      const bg = fg && backgroundOf(el);
      if (!bg || style.visibility === "hidden" || contrast(fg, bg) >= 1.8) continue;
      el.style.setProperty("color", lum(bg) > 0.4 ? "#1d232a" : "#eef1f4", "important");
      el.setAttribute(FIXED, "");
    }
  }
  // Cada cambio de tema se revisa dos veces: enseguida y cuando la página
  // ha terminado de aplicarlo (estilos que cambian en cascada, transiciones).
  let contrastTimers = [];
  const scheduleContrast = (delay) => {
    contrastTimers.forEach(clearTimeout);
    contrastTimers = [delay, delay + 450].map((ms) =>
      setTimeout(() => {
        try {
          fixContrast();
        } catch {}
      }, ms),
    );
  };
  const watchTheme = () => {
    const observer = new MutationObserver(() => scheduleContrast(60));
    [document.documentElement, document.body].forEach(
      (el) => el && observer.observe(el, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-mode", "data-color-scheme"] }),
    );
    try {
      matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => scheduleContrast(60));
    } catch {}
  };

  let timer = 0;
  addEventListener(
    "scroll",
    () => {
      clearTimeout(timer);
      timer = setTimeout(() => post({ paperHtml: "scroll", ratio: ratio() }), 120);
    },
    { passive: true },
  );
  let restoreRun = 0;
  addEventListener("message", (event) => {
    if (event.source !== parent) return;
    const data = event.data || {};
    // Cualquier orden nueva (ir a una sección, zoom, otra posición) cancela
    // los reintentos de la posición anterior.
    restoreRun++;
    if (data.paperHtml === "go") {
      const heading = document.querySelectorAll("h1, h2, h3")[data.index];
      if (heading) heading.scrollIntoView({ behavior: data.smooth ? "smooth" : "auto", block: "start" });
    } else if (data.paperHtml === "restore" && typeof data.ratio === "number") {
      // Safari (sobre todo en iPad) puede seguir maquetando —fuentes,
      // imágenes— después de «load»: se vuelve a colocar unas cuantas veces
      // hasta que la persona toca la página.
      const apply = () => {
        const el = root();
        el.scrollTop = (el.scrollHeight - innerHeight) * data.ratio;
      };
      const run = restoreRun;
      let touched = false;
      const stop = () => (touched = true);
      for (const type of ["touchstart", "wheel", "keydown", "mousedown"]) addEventListener(type, stop, { once: true, passive: true });
      apply();
      if (data.ratio > 0) [120, 400, 900, 1600].forEach((ms) => setTimeout(() => !touched && run === restoreRun && apply(), ms));
    } else if (data.paperHtml === "zoom") {
      const before = ratio();
      applyZoom(data.value);
      const el = root();
      el.scrollTop = (el.scrollHeight - innerHeight) * before;
    }
  });
  // El documento vive en un marco «srcdoc»: sus direcciones relativas se
  // resuelven contra la del lector, no contra la del archivo. Un enlace
  // «#sección» llevaba al marco a cargar el propio lector (se veía la portada
  // de la app en lugar del documento). Los enlaces internos se resuelven
  // aquí, desplazándose a su destino.
  const jumpTo = (hash, smooth) => {
    let id = hash.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {}
    // «#» a secas suele ser un botón hecho con un enlace: no se mueve nada.
    if (!id) return;
    const target = document.getElementById(id) || document.getElementsByName(id)[0];
    if (target) target.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
    else if (id === "top") root().scrollTo({ top: 0, behavior: smooth ? "smooth" : "auto" });
  };
  // Direcciones relativas a otros archivos («capitulo2.html», «./»): no
  // vienen dentro del HTML y antes cargaban el lector en el marco.
  const isRelative = (href) => !/^[a-z][a-z\d+.-]*:/i.test(href) && !href.startsWith("//");
  document.addEventListener(
    "click",
    (event) => {
      const link = event.target.closest && event.target.closest("a[href]");
      if (!link || link.hasAttribute("download")) return;
      const href = (link.getAttribute("href") || "").trim();
      if (href.startsWith("#")) {
        // Se anula la navegación (la que estropeaba el marco) y se desplaza
        // al destino después de los manejadores de la página, por si alguno
        // necesita el clic.
        event.preventDefault();
        setTimeout(() => jumpTo(href, true), 0);
        return;
      }
      if (event.defaultPrevented || /^(javascript|blob|data|mailto|tel):/i.test(href)) return;
      if (isRelative(href)) {
        event.preventDefault();
        post({ paperHtml: "deadlink", href });
        return;
      }
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    },
    true,
  );
  // Formularios: los que la página no intercepta se envían en otra ventana;
  // los que apuntan a la propia página (sin «action» o relativa) no se envían,
  // porque cargarían el lector en el marco.
  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (event.defaultPrevented || !form || !form.getAttribute) return;
    const action = (form.getAttribute("action") || "").trim();
    if (!action || isRelative(action)) {
      event.preventDefault();
      return;
    }
    form.setAttribute("target", "_blank");
  });
  addEventListener("DOMContentLoaded", watchTheme);
  addEventListener("load", () => {
    post({ paperHtml: "ready" });
    scheduleContrast(30);
    setTimeout(() => scheduleContrast(0), 1200);
  });
}
const BRIDGE = `(${bridgeScript.toString()})();`;

// Datos para el puente, como literal JS seguro dentro de <script>.
function bridgeConfig({ storage = null, zoom = 1 } = {}) {
  const data = { storage: storage && typeof storage === "object" ? storage : {}, zoom: Number(zoom) || 1 };
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

// Documento para el marco «Original»: el mismo HTML con el puente al
// principio de <head> (después del doctype, para no cambiar el modo de
// renderizado de la página).
export function originalHtmlDocument(source, options) {
  const html = String(source);
  const tag = `<script ${BRIDGE_ATTR}>${BRIDGE.replace("__CONFIG__", () => bridgeConfig(options))}</script>`;
  const head = html.match(/<head\b[^>]*>/i);
  if (head) return html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length);
  const root = html.match(/<html\b[^>]*>/i);
  if (root) return html.slice(0, root.index + root[0].length) + tag + html.slice(root.index + root[0].length);
  const doctype = html.match(/^\s*<!doctype[^>]*>/i);
  if (doctype) return doctype[0] + tag + html.slice(doctype[0].length);
  return tag + html;
}

// Lo que la página guarda en su localStorage se conserva en el lector,
// compartido por todos los HTML (como los archivos abiertos en el navegador).
// Solo un objeto de textos y con un tope de tamaño.
export const HTML_STORAGE_LIMIT = 4 * 1024 * 1024;
export function validHtmlStorage(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  let size = 0;
  const clean = {};
  for (const [k, v] of Object.entries(data)) {
    if (typeof v !== "string") return null;
    size += k.length + v.length;
    if (size > HTML_STORAGE_LIMIT) return null;
    clean[k] = v;
  }
  return clean;
}

// Atributos del marco: scripts sí (muchos informes y gráficos los necesitan),
// mismo origen no (la página queda en un origen opaco, sin acceso a los datos
// del lector), ventanas nuevas solo para los enlaces externos.
// Diálogos (confirmar, pedir un nombre), descargas (exportar) y formularios
// también: muchas páginas-herramienta los usan y sin ellos fallan en silencio.
export const FRAME_SANDBOX = "allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-forms";

// ¿La página se construye con JavaScript? (apenas texto en el HTML y scripts):
// en «Lectura» se avisa de que su contenido completo está en «Original».
export function looksScriptRendered(source, readableText) {
  return /<script\b/i.test(String(source)) && String(readableText || "").replace(/\s+/g, "").length < 200;
}
