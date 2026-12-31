// ---- Documentos propios de Paper Reader (.paperdoc) ----
// Un documento escrito en la app es un único archivo JSON con versión:
//   { format, version, rev, savedAt, page: { size, numbers }, doc, images }
//   doc    → contenido en el JSON del editor (ProseMirror), con lista cerrada
//            de bloques y formatos (ver NODES y MARKS)
//   images → { id: { type, data (base64) } }; en `doc` solo va el id
//   rev    → cambia en cada guardado; la sincronización compara revisiones
// Aquí no se usa el editor: se puede leer, sanear, copiar y sincronizar un
// documento sin cargarlo. Funciona igual en las pruebas de Node.

export const DOC_FORMAT = "paper-document";
export const DOC_VERSION = 1;
export const DOC_EXT = ".paperdoc";
export const DOC_MIME = "application/vnd.paper-reader.document+json";
export const DOC_FILE_RE = /\.paperdoc$/i;
export const UNTITLED = "Documento sin título";

const IMAGE_ID = /^[a-z0-9]{6,64}$/;
const COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%/]+\)|hsla?\([\d\s.,%/a-z]+\))$/i;
const ALIGN = new Set(["left", "center", "right", "justify"]);
const MAX_DEPTH = 80;

export function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
// Solo enlaces a los que se puede ir sin ejecutar nada.
export function safeLink(value) {
  // Los navegadores ignoran los caracteres de control dentro del protocolo.
  const href = String(value ?? "").replace(/[\u0000- \u007f-\u009f]+/g, (run) => (/^ +$/.test(run) ? "%20" : "")).replace(/^(%20)+|(%20)+$/g, "");
  if (!href || href.length > 8000) return "";
  if (/^(https?:\/\/|mailto:|tel:)/i.test(href)) return href;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || /^[/\\#?.]/.test(href)) return "";
  return /^[^\s/@]+@[^\s/@]+\.[a-z]{2,}$/i.test(href) ? `mailto:${href}` : /^[\w-]+(\.[\w-]+)+([/?#:].*)?$/.test(href) ? `https://${href}` : "";
}
export function safeColor(value) {
  const color = String(value ?? "").trim();
  return color.length <= 60 && COLOR.test(color) ? color : "";
}
const int = (value, min, max, fallback) => {
  const number = Math.round(Number(value));
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};
const text = (value, max) => (typeof value === "string" ? value.slice(0, max) : "");
const align = (attrs) => (ALIGN.has(attrs.textAlign) ? { textAlign: attrs.textAlign } : { textAlign: null });
const cell = (attrs) => {
  const colspan = int(attrs.colspan, 1, 50, 1);
  const widths = Array.isArray(attrs.colwidth) && attrs.colwidth.length === colspan ? attrs.colwidth.map((width) => int(width, 0, 2000, 0)) : null;
  return { colspan, rowspan: int(attrs.rowspan, 1, 500, 1), colwidth: widths };
};
// Bloques admitidos y cómo se limpian sus atributos. `null` descarta el bloque.
const NODES = {
  doc: () => ({}),
  paragraph: align,
  heading: (attrs) => ({ ...align(attrs), level: int(attrs.level, 1, 3, 1) }),
  bulletList: () => ({}),
  orderedList: (attrs) => ({ start: int(attrs.start, 0, 1e6, 1), type: /^[1aAiI]$/.test(attrs.type) ? attrs.type : null }),
  listItem: () => ({}),
  taskList: () => ({}),
  taskItem: (attrs) => ({ checked: attrs.checked === true }),
  blockquote: () => ({}),
  codeBlock: (attrs) => ({ language: /^[\w+#.-]{1,30}$/.test(attrs.language || "") ? attrs.language : null }),
  hardBreak: () => ({}),
  horizontalRule: () => ({}),
  pageBreak: () => ({}),
  image: (attrs) => (IMAGE_ID.test(attrs.image || "") ? { image: attrs.image, alt: text(attrs.alt, 1000), width: int(attrs.width, 5, 100, 100), align: ALIGN.has(attrs.align) && attrs.align !== "justify" ? attrs.align : "center" } : null),
  mathInline: (attrs) => (text(attrs.latex, 20000).trim() ? { latex: text(attrs.latex, 20000) } : null),
  mathBlock: (attrs) => (text(attrs.latex, 20000).trim() ? { latex: text(attrs.latex, 20000) } : null),
  table: () => ({}),
  tableRow: () => ({}),
  tableCell: cell,
  tableHeader: cell,
};
const MARKS = {
  bold: () => ({}),
  italic: () => ({}),
  underline: () => ({}),
  strike: () => ({}),
  code: () => ({}),
  link: (attrs) => {
    const href = safeLink(attrs.href);
    return href ? { href } : null;
  },
  textStyle: (attrs) => {
    const color = safeColor(attrs.color);
    return color ? { color } : null;
  },
  highlight: (attrs) => ({ color: safeColor(attrs.color) || "#fff3a3" }),
};
function cleanMarks(marks) {
  if (!Array.isArray(marks)) return [];
  const out = [];
  for (const mark of marks) {
    const clean = Object.hasOwn(MARKS, mark?.type) ? MARKS[mark.type](mark.attrs || {}) : null;
    if (clean && !out.some((other) => other.type === mark.type)) out.push(Object.keys(clean).length ? { type: mark.type, attrs: clean } : { type: mark.type });
  }
  return out;
}
function cleanNode(node, depth) {
  if (!node || typeof node !== "object" || depth > MAX_DEPTH) return [];
  if (node.type === "text") {
    if (typeof node.text !== "string" || !node.text) return [];
    const marks = cleanMarks(node.marks);
    return [marks.length ? { type: "text", text: node.text, marks } : { type: "text", text: node.text }];
  }
  const children = Array.isArray(node.content) ? node.content.flatMap((child) => cleanNode(child, depth + 1)) : [];
  // De un bloque desconocido se conserva lo que lleva dentro.
  if (!Object.hasOwn(NODES, node.type) || node.type === "doc") return children;
  const attrs = NODES[node.type](node.attrs || {});
  if (!attrs) return children;
  const out = { type: node.type };
  if (Object.keys(attrs).length) out.attrs = attrs;
  const marks = cleanMarks(node.marks);
  if (marks.length) out.marks = marks;
  if (children.length) out.content = children;
  return [out];
}
const INLINE = new Set(["text", "hardBreak", "mathInline"]);
// Devuelve siempre un documento con al menos un párrafo.
export function sanitizeDoc(doc) {
  const blocks = [];
  for (const child of doc?.type === "doc" && Array.isArray(doc.content) ? doc.content : []) {
    for (const node of cleanNode(child, 1)) {
      if (!INLINE.has(node.type)) blocks.push(node);
      else if (blocks.at(-1)?.loose) blocks.at(-1).content.push(node);
      else blocks.push(Object.defineProperty({ type: "paragraph", content: [node] }, "loose", { value: true }));
    }
  }
  return { type: "doc", content: blocks.length ? blocks : [{ type: "paragraph" }] };
}
export function walkDoc(node, visit) {
  if (!node) return;
  visit(node);
  for (const child of node.content || []) walkDoc(child, visit);
}
export function usedImages(doc) {
  const ids = new Set();
  walkDoc(doc, (node) => node.type === "image" && node.attrs?.image && ids.add(node.attrs.image));
  return ids;
}
// Texto de cada bloque, en orden: índice de búsqueda, asistente y título. El
// editor recorre el documento igual, así que las coincidencias casan.
export function docBlocks(doc) {
  const out = [];
  const inline = (node) => (node.type === "text" ? node.text : node.type === "hardBreak" ? " " : node.type === "mathInline" ? node.attrs.latex : "");
  walkDoc(doc, (node) => {
    if (node.type === "mathBlock") out.push({ type: node.type, text: node.attrs.latex });
    else if (node.type === "paragraph" || node.type === "heading" || node.type === "codeBlock") out.push({ type: node.type, level: node.attrs?.level, text: (node.content || []).map(inline).join("") });
  });
  return out;
}
export const docText = (doc) => docBlocks(doc).map((block) => block.text).join("\n");
// Nombre del documento: su primera línea con texto (hasta que se renombra).
export function docTitle(doc) {
  const first = docBlocks(doc).find((block) => block.type !== "mathBlock" && block.text.trim());
  const title = (first?.text || "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!title) return UNTITLED;
  if (title.length <= 70) return title.replace(/[. ]+$/, "") || UNTITLED;
  return `${title.slice(0, 70).replace(/\s+\S*$/, "")}…`;
}

// ---- Imágenes ----
export function imageTypeOf(bytes) {
  const at = (index, ...values) => values.every((value, i) => bytes[index + i] === value);
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return "";
}
export function base64ToImage(data) {
  try {
    const binary = atob(String(data).replace(/\s+/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    // El tipo lo dicen los bytes, no lo que declare el archivo: así nunca se
    // cuela un SVG o un HTML disfrazado de imagen.
    const type = imageTypeOf(bytes);
    return type ? new Blob([bytes], { type }) : null;
  } catch {
    return null;
  }
}
async function imageJson(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return JSON.stringify({ type: blob.type, data: btoa(binary) });
}
// La versión en base64 de cada imagen se prepara una sola vez: al escribir, un
// documento con fotos no se vuelve a codificar entero en cada guardado.
const encodedImages = new WeakMap();
function encodedImage(blob) {
  let part = encodedImages.get(blob);
  if (!part) encodedImages.set(blob, (part = imageJson(blob).then((json) => new Blob([json]))));
  return part;
}

// ---- Leer y escribir ----
export const cleanPage = (page) => ({ size: "A4", numbers: page?.numbers === true });
export async function writeDocument({ doc, images = new Map(), page = {}, rev = randomId(), savedAt = Date.now() }) {
  const head = JSON.stringify({ format: DOC_FORMAT, version: DOC_VERSION, rev, savedAt, page: cleanPage(page), doc }).slice(0, -1);
  const parts = [head, ',"images":{'];
  let first = true;
  for (const id of usedImages(doc)) {
    const blob = images.get(id);
    if (!blob) continue;
    parts.push(`${first ? "" : ","}${JSON.stringify(id)}:`, await encodedImage(blob));
    first = false;
  }
  parts.push("}}");
  return new Blob(parts, { type: DOC_MIME });
}
export class DocumentError extends Error {}
export async function readDocument(source) {
  let data;
  try {
    data = JSON.parse(typeof source === "string" ? source : await source.text());
  } catch {
    throw new DocumentError("Este documento está dañado y no se puede leer");
  }
  if (data?.format !== DOC_FORMAT) throw new DocumentError("Este archivo no es un documento de Paper Reader");
  // Nunca se abre (ni se guarda encima) algo que esta versión no entiende.
  if (!(Number(data.version) <= DOC_VERSION)) throw new DocumentError("Este documento se creó con una versión más nueva de Paper Reader: actualiza la app para abrirlo");
  const doc = sanitizeDoc(data.doc);
  const images = new Map();
  for (const id of usedImages(doc)) {
    const entry = data.images && Object.hasOwn(data.images, id) ? data.images[id] : null;
    const blob = entry ? base64ToImage(entry.data) : null;
    if (blob) images.set(id, blob);
  }
  return { doc, images, page: cleanPage(data.page), rev: text(data.rev, 80), savedAt: Number(data.savedAt) || 0 };
}
// La revisión va al principio del archivo: se consulta sin leerlo entero.
export async function documentRev(blob) {
  if (!blob) return "";
  const head = await blob.slice(0, 400).text();
  return head.match(/^\{"format":"paper-document","version":\d+,"rev":"([\w-]{1,80})"/)?.[1] || "";
}

// ---- Portada ----
// Miniatura de la primera página dibujada a partir del contenido: vale en
// cualquier navegador, sin cargar el editor.
export async function drawCover({ doc, images }) {
  const canvas = document.createElement("canvas");
  const width = 420,
    height = 594,
    margin = 46;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.textBaseline = "top";
  const face = '"Segoe UI", system-ui, -apple-system, Roboto, Helvetica, Arial, sans-serif';
  let y = margin + 14; // deja sitio al distintivo de la esquina
  const write = (value, { size = 11, weight = 400, x = margin, color = "#26272b", max = width - margin - x, at = "left" } = {}) => {
    context.font = `${weight} ${size}px ${face}`;
    context.fillStyle = color;
    let line = "";
    const flush = () => {
      if (y < height - margin) {
        const extra = max - context.measureText(line).width;
        context.fillText(line, x + (at === "center" ? extra / 2 : at === "right" ? extra : 0), y);
      }
      y += size * 1.45;
      line = "";
    };
    for (const word of value.slice(0, 3000).split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && context.measureText(next).width > max) flush();
      line = line ? `${line} ${word}` : word;
      if (y > height - margin) return;
    }
    flush();
  };
  const plain = (node) => docBlocks(node).map((block) => block.text).join(" ").trim();
  const block = async (node, x = margin) => {
    if (y > height - margin) return;
    const at = node.attrs?.textAlign;
    if (node.type === "heading") {
      y += 6;
      write(plain(node), { x, at, size: [22, 17, 14][node.attrs.level - 1], weight: 700, color: "#111" });
      y += 4;
    } else if (node.type === "paragraph") {
      const value = plain(node);
      if (value) write(value, { x, at });
      y += value ? 5 : 11;
    } else if (/List$/.test(node.type)) {
      for (const [index, item] of (node.content || []).entries()) {
        if (y > height - margin) return;
        context.font = `400 11px ${face}`;
        context.fillStyle = "#26272b";
        const mark = node.type === "orderedList" ? `${(node.attrs?.start ?? 1) + index}.` : node.type === "taskList" ? (item.attrs?.checked ? "☑" : "☐") : "•";
        context.fillText(mark, x + 4, y);
        for (const child of item.content || []) await block(child, x + 20);
      }
    } else if (node.type === "blockquote") {
      const top = y;
      for (const child of node.content || []) await block(child, x + 14);
      context.fillStyle = "#c9ccd4";
      context.fillRect(x + 2, top, 3, Math.min(y, height - margin) - top - 4);
    } else if (node.type === "table") {
      const rows = node.content || [];
      const columns = Math.max(1, ...rows.map((row) => (row.content || []).reduce((sum, item) => sum + (item.attrs?.colspan || 1), 0)));
      const size = (width - margin - x) / columns;
      context.strokeStyle = "#b9bdc7";
      context.lineWidth = 1;
      for (const row of rows) {
        if (y + 18 > height - margin) return;
        let left = x;
        for (const item of row.content || []) {
          const span = size * (item.attrs?.colspan || 1);
          if (item.type === "tableHeader") {
            context.fillStyle = "#eef0f4";
            context.fillRect(left, y, span, 18);
          }
          context.strokeRect(left + 0.5, y + 0.5, span, 18);
          context.save();
          context.beginPath();
          context.rect(left, y, span - 3, 18);
          context.clip();
          context.fillStyle = "#26272b";
          context.font = `${item.type === "tableHeader" ? 650 : 400} 10px ${face}`;
          context.fillText(plain(item), left + 5, y + 4);
          context.restore();
          left += span;
        }
        y += 18;
      }
      y += 8;
    } else if (node.type === "image") {
      const blob = images.get(node.attrs.image);
      const bitmap = blob ? await createImageBitmap(blob).catch(() => null) : null;
      if (!bitmap) return;
      const full = width - margin - x;
      const w = (full * node.attrs.width) / 100;
      const h = (w * bitmap.height) / bitmap.width;
      context.save();
      context.beginPath();
      context.rect(0, 0, width, height - margin);
      context.clip();
      context.drawImage(bitmap, x + (node.attrs.align === "center" ? (full - w) / 2 : node.attrs.align === "right" ? full - w : 0), y, w, h);
      context.restore();
      bitmap.close?.();
      y += h + 8;
    } else if (node.type === "horizontalRule") {
      context.fillStyle = "#c9ccd4";
      context.fillRect(x, y + 5, width - margin - x, 1);
      y += 14;
    } else if (node.type === "pageBreak") y = height;
    else if (node.type === "mathBlock") {
      write(node.attrs.latex.slice(0, 80), { x, at: "center", size: 11, color: "#4b4e57" });
      y += 6;
    } else if (node.type === "codeBlock") {
      write(plain(node), { x: x + 8, size: 9.5, color: "#4b4e57" });
      y += 6;
    }
  };
  for (const node of doc.content || []) await block(node);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
}
