// ---- Editor de documentos de Paper Reader ----
// TipTap (ProseMirror) con los bloques que admite doc-format.js. Se genera con
// «npm run build» y la app lo carga solo al abrir un documento.
import { Editor, getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Highlight from "@tiptap/extension-highlight";
import TextAlign from "@tiptap/extension-text-align";
import { Color, TextStyle } from "@tiptap/extension-text-style";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { DOMParser as PMParser, DOMSerializer } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { cleanPastedHtml } from "./paste.js";
import { MathBlock, MathInline, PageBreak, Picture, Search, WordKeys, known, mathError, register, renderMath, searchKey } from "./nodes.js";
import { base64ToImage, imageTypeOf, randomId, safeLink, sanitizeDoc } from "../../doc-format.js";

export { cleanPastedHtml, mathError, renderMath };

function extensions({ placeholder = "", actions = {} } = {}) {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      undoRedo: { depth: 500 },
      dropcursor: { color: "#3b74e0", width: 2 },
      link: {
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        defaultProtocol: "https",
        isAllowedUri: (url) => Boolean(safeLink(url)),
        HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
      },
    }),
    TextStyle,
    Color,
    Highlight.configure({ multicolor: true }),
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    TaskList,
    TaskItem.configure({ nested: true, a11y: { checkboxLabel: (node) => `Tarea: ${node.firstChild?.textContent || "sin texto"}` } }),
    TableKit.configure({ table: { resizable: true, lastColumnResizable: false, cellMinWidth: 40 } }),
    Picture,
    MathInline.configure({ onEdit: actions.editMath }),
    MathBlock.configure({ onEdit: actions.editMath }),
    PageBreak,
    Search,
    WordKeys.configure({ actions }),
    Placeholder.configure({ placeholder }),
  ];
}

// ---- Imágenes: comprobar y encoger ----
const MAX_SIDE = 2000;
const MAX_BYTES = 1.5 * 1024 * 1024;
export async function prepareImage(file) {
  if (!file?.size || file.size > 60 * 1024 * 1024) throw new Error("Imagen vacía o demasiado grande");
  const type = imageTypeOf(new Uint8Array(await file.slice(0, 32).arrayBuffer()));
  const url = URL.createObjectURL(type ? new Blob([file], { type }) : file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const width = image.naturalWidth || 800;
    const height = image.naturalHeight || 600;
    const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
    if (type && scale === 1 && file.size < MAX_BYTES) return new Blob([file], { type });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    const save = (kind, quality) => new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No se pudo convertir la imagen"))), kind, quality));
    if (type !== "image/jpeg") {
      // Capturas y dibujos: sin pérdida mientras no pesen demasiado.
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const png = await save("image/png");
      if (png.size < MAX_BYTES) return png;
    }
    // Una foto: JPEG sobre blanco, que es el color de la hoja.
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await save("image/jpeg", 0.88);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---- Documento → nodo válido ----
function toNode(schema, json) {
  const node = schema.nodeFromJSON(json);
  try {
    node.check();
    return node;
  } catch {
    // Estructura imposible (una lista con un hueco…): se pasa por el analizador,
    // que la recoloca sin perder el texto.
    const holder = document.createElement("div");
    holder.append(DOMSerializer.fromSchema(schema).serializeFragment(node.content));
    return PMParser.fromSchema(schema).parse(holder);
  }
}

export function createEditor(element, { doc, images = new Map(), editable = true, placeholder, actions = {}, onChange, onSelection, onNotice }) {
  for (const [id, blob] of images) register(id, blob);
  const own = new Map(images);
  const imageFiles = (data) => [...(data?.files || [])].filter((file) => file.type.startsWith("image/"));

  const insertFiles = async (files, pos = null) => {
    let failed = 0;
    let at = pos;
    for (const file of files) {
      try {
        const id = register(randomId(), await prepareImage(file));
        if (editor.isDestroyed) return;
        const node = { type: "image", attrs: { image: id, alt: "", width: 100, align: "center" } };
        if (at === null) editor.chain().focus().insertContent(node).run();
        else {
          const place = Math.min(at, editor.state.doc.content.size);
          editor.chain().insertContentAt(place, node).run();
          at = place + 1;
        }
      } catch (error) {
        console.warn("Imagen no válida", error);
        failed++;
      }
    }
    if (failed) onNotice?.(failed === 1 ? "No se pudo leer esa imagen" : `No se pudieron leer ${failed} imágenes`);
  };

  const editor = new Editor({
    element,
    editable,
    extensions: extensions({ placeholder, actions }),
    // El CSS del editor va en doc-editor.css.
    injectCSS: false,
    editorProps: {
      attributes: {
        class: "pd-content",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": "Contenido del documento",
        spellcheck: "true",
        translate: "no",
      },
      scrollMargin: 60,
      scrollThreshold: 40,
      transformPastedHTML: (html) =>
        cleanPastedHtml(html, {
          keepImage: (image) => {
            const id = image.dataset.paperImage;
            if (id && known.has(id)) return id;
            const data = (image.getAttribute("src") || "").match(/^data:image\/[\w.+-]+;base64,([\s\S]+)$/i);
            const blob = data ? base64ToImage(data[1]) : null;
            return blob ? register(randomId(), blob) : "";
          },
          onDropped: (count) =>
            onNotice?.(count === 1 ? "Una imagen de lo pegado no se puede traer: cópiala sola y pégala aquí" : `${count} imágenes de lo pegado no se pueden traer: cópialas una a una y pégalas aquí`),
        }),
      handlePaste: (view, event) => {
        const files = imageFiles(event.clipboardData);
        if (!files.length) return false;
        // Word y Excel añaden una foto de lo copiado junto al texto: manda el
        // texto. Si solo viene la imagen, se usa el archivo.
        const html = event.clipboardData.getData("text/html");
        if (html && new DOMParser().parseFromString(html, "text/html").body.textContent.trim()) return false;
        event.preventDefault();
        insertFiles(files);
        return true;
      },
      handleDrop: (view, event, slice, moved) => {
        const files = imageFiles(event.dataTransfer);
        if (moved || !files.length) return false;
        event.preventDefault();
        event.stopPropagation();
        insertFiles(files, dropPosition(event.clientX, event.clientY));
        return true;
      },
      handleClick: (view, pos, event) => {
        const link = event.target.closest?.("a[href]");
        if (!link || !(event.ctrlKey || event.metaKey || !view.editable)) return false;
        const href = safeLink(link.getAttribute("href"));
        if (href) window.open(href, "_blank", "noopener,noreferrer");
        return true;
      },
    },
    onUpdate: ({ transaction }) => transaction.docChanged && onChange?.(),
    onTransaction: () => onSelection?.(),
  });

  // Al soltar entre bloques: antes o después del que hay bajo el puntero.
  function dropPosition(x, y) {
    const found = editor.view.posAtCoords({ left: x, top: y });
    if (!found) return editor.state.doc.content.size;
    const $pos = editor.state.doc.resolve(found.pos);
    if (!$pos.depth) return found.pos;
    const start = $pos.before(1);
    const box = editor.view.nodeDOM(start)?.getBoundingClientRect?.();
    return box && y > box.top + box.height / 2 ? $pos.after(1) : start;
  }
  const quiet = (tr) => editor.view.dispatch(tr.setMeta("addToHistory", false).setMeta("preventUpdate", true));
  // Cargar no es un cambio: no entra en «Deshacer» ni dispara el guardado.
  const { content } = toNode(editor.schema, doc);
  quiet(editor.state.tr.replaceWith(0, editor.state.doc.content.size, content));
  quiet(editor.state.tr.setSelection(TextSelection.atStart(editor.state.doc)));

  function scrollTo(pos, block = "center") {
    const { node } = editor.view.domAtPos(pos);
    (node.nodeType === 1 ? node : node.parentElement)?.scrollIntoView({ block });
  }
  const headings = () => {
    const out = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "heading" && node.textContent.trim()) out.push({ level: node.attrs.level, text: node.textContent.trim(), pos });
      return !node.isTextblock;
    });
    return out;
  };
  return {
    editor,
    insertFiles,
    insertFilesAt: (files, x, y) => insertFiles(files, dropPosition(x, y)),
    getDoc: () => sanitizeDoc(editor.getJSON()),
    getImages() {
      // Lo insertado o pegado de otro documento entra aquí al guardarse.
      editor.state.doc.descendants((node) => {
        const id = node.type.name === "image" ? node.attrs.image : "";
        if (id && !own.has(id) && known.has(id)) own.set(id, known.get(id).blob);
      });
      return own;
    },
    words() {
      const text = editor.state.doc.textBetween(0, editor.state.doc.content.size, " ", " ");
      return (text.match(/[\p{L}\p{N}]+(?:['’.,-][\p{L}\p{N}]+)*/gu) || []).length;
    },
    setSearch(regex, active = -1) {
      quiet(editor.state.tr.setMeta(searchKey, { regex, active }));
      const { matches } = searchKey.getState(editor.state);
      if (matches[active]) scrollTo(matches[active].from);
      return matches.length;
    },
    headings,
    goToHeading(index) {
      const heading = headings()[index];
      if (!heading) return;
      if (editor.isEditable) quiet(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, heading.pos + 1)));
      scrollTo(heading.pos + 1, "start");
    },
    destroy: () => editor.destroy(),
  };
}

const toDataUrl = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

// ---- Copia fija del documento: PDF, vista dividida y página web ----
let staticSchema = null;
export async function renderStatic({ doc, images = new Map() }, { inlineImages = false, mathOutput = "html" } = {}) {
  staticSchema ||= getSchema(extensions());
  for (const [id, blob] of images) register(id, blob);
  let { content } = toNode(staticSchema, doc);
  // Los párrafos vacíos del final (el editor siempre deja uno para seguir
  // escribiendo) podrían abrir ellos solos una página en blanco.
  while (content.childCount > 1 && content.lastChild.type.name === "paragraph" && !content.lastChild.childCount) content = content.cut(0, content.size - content.lastChild.nodeSize);
  const root = document.createElement("div");
  root.className = "pd-content pd-static";
  root.append(DOMSerializer.fromSchema(staticSchema).serializeFragment(content));
  for (const element of root.querySelectorAll("[data-math]")) element.innerHTML = renderMath(element.dataset.math, element.localName === "div", mathOutput);
  for (const image of root.querySelectorAll("img[data-paper-image]")) {
    const found = known.get(image.dataset.paperImage);
    if (!found) {
      image.remove();
      continue;
    }
    const box = document.createElement("div");
    box.className = "pd-image-box";
    box.dataset.align = image.dataset.align;
    image.replaceWith(box);
    if (inlineImages) image.src = await toDataUrl(found.blob);
    box.append(image);
  }
  for (const link of root.querySelectorAll("a[href]")) {
    const href = safeLink(link.getAttribute("href"));
    if (href) link.setAttribute("href", href);
    else link.replaceWith(...link.childNodes);
  }
  // Un párrafo vacío ocupa su línea, igual que en el editor.
  for (const paragraph of root.querySelectorAll("p")) if (!paragraph.childNodes.length) paragraph.append(document.createElement("br"));
  for (const box of root.querySelectorAll("li[data-checked] input[type=checkbox]")) {
    const checked = box.closest("li").dataset.checked === "true";
    const mark = document.createElement("span");
    mark.className = `pd-check${checked ? " is-checked" : ""}`;
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", checked ? "Hecha" : "Pendiente");
    box.closest("label").replaceWith(mark);
  }
  for (const table of root.querySelectorAll("table")) {
    // Anchos de columna en proporción: la tabla nunca se sale de la hoja.
    const columns = [...table.querySelectorAll(":scope > colgroup > col")];
    const widths = columns.map((column) => parseFloat(column.style.width) || 0);
    const total = widths.reduce((sum, width) => sum + width, 0);
    table.removeAttribute("style");
    const exact = widths.length && widths.every(Boolean);
    columns.forEach((column, index) => (exact ? column.setAttribute("style", `width: ${(widths[index] / total) * 100}%`) : column.removeAttribute("style")));
    // 604 px: ancho útil de la hoja (A4 menos los dos márgenes de 25 mm).
    if (exact) table.style.width = `${Math.min(100, (total / 604) * 100)}%`;
    // La cabecera se repite en cada página si la tabla continúa.
    const rows = [...table.rows];
    if (rows.length > 1 && [...rows[0].cells].every((cell) => cell.localName === "th" && cell.rowSpan === 1)) {
      const head = document.createElement("thead");
      head.append(rows[0]);
      table.tBodies[0].before(head);
    }
  }
  return root;
}
