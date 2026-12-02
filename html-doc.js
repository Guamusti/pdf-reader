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
// · obedece a «ir a la sección N» del índice y a «volver a este punto»;
// · los enlaces a otras páginas se abren en una pestaña nueva en vez de
//   sustituir el documento dentro del marco.
// Los mensajes que recibe la app se validan: la página no puede pedirle nada.
export const BRIDGE_ATTR = "data-paper-bridge";
const BRIDGE = `(() => {
  const root = () => document.scrollingElement || document.documentElement;
  const ratio = () => { const el = root(); const max = el.scrollHeight - innerHeight; return max > 0 ? Math.min(1, Math.max(0, el.scrollTop / max)) : 0; };
  let timer = 0;
  addEventListener("scroll", () => { clearTimeout(timer); timer = setTimeout(() => parent.postMessage({ paperHtml: "scroll", ratio: ratio() }, "*"), 120); }, { passive: true });
  addEventListener("message", (event) => {
    if (event.source !== parent) return;
    const data = event.data || {};
    if (data.paperHtml === "go") {
      const heading = document.querySelectorAll("h1, h2, h3")[data.index];
      if (heading) heading.scrollIntoView({ behavior: data.smooth ? "smooth" : "auto", block: "start" });
    } else if (data.paperHtml === "restore" && typeof data.ratio === "number") {
      const el = root();
      el.scrollTop = (el.scrollHeight - innerHeight) * data.ratio;
    }
  });
  document.addEventListener("click", (event) => {
    const link = event.target.closest && event.target.closest("a[href]");
    if (!link || event.defaultPrevented) return;
    const href = link.getAttribute("href") || "";
    if (href.startsWith("#") || /^javascript:/i.test(href)) return;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }, true);
  addEventListener("load", () => parent.postMessage({ paperHtml: "ready" }, "*"));
})();`;

// Documento para el marco «Original»: el mismo HTML con el puente al
// principio de <head> (después del doctype, para no cambiar el modo de
// renderizado de la página).
export function originalHtmlDocument(source) {
  const html = String(source);
  const tag = `<script ${BRIDGE_ATTR}>${BRIDGE}</script>`;
  const head = html.match(/<head\b[^>]*>/i);
  if (head) return html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length);
  const root = html.match(/<html\b[^>]*>/i);
  if (root) return html.slice(0, root.index + root[0].length) + tag + html.slice(root.index + root[0].length);
  const doctype = html.match(/^\s*<!doctype[^>]*>/i);
  if (doctype) return doctype[0] + tag + html.slice(doctype[0].length);
  return tag + html;
}

// Atributos del marco: scripts sí (muchos informes y gráficos los necesitan),
// mismo origen no (la página queda en un origen opaco, sin acceso a los datos
// del lector), ventanas nuevas solo para los enlaces externos.
export const FRAME_SANDBOX = "allow-scripts allow-popups allow-popups-to-escape-sandbox";

// ¿La página se construye con JavaScript? (apenas texto en el HTML y scripts):
// en «Lectura» se avisa de que su contenido completo está en «Original».
export function looksScriptRendered(source, readableText) {
  return /<script\b/i.test(String(source)) && String(readableText || "").replace(/\s+/g, "").length < 200;
}
