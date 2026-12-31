// ---- Bloques y atajos propios del editor ----
import { Extension, InputRule, Node } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import katex from "katex";

// Imágenes vistas en esta sesión: copiar y pegar entre documentos las conserva.
export const known = new Map(); // id → { blob, url }
export function register(id, blob) {
  if (!known.has(id)) known.set(id, { blob, url: URL.createObjectURL(blob) });
  return id;
}
const imageUrl = (id) => known.get(id)?.url || "";

export function renderMath(tex, display, output = "htmlAndMathml") {
  return katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: "ignore", trust: false, maxSize: 40, maxExpand: 1000, output });
}
// Mensaje de error de una fórmula, o "" si está bien.
export function mathError(tex) {
  try {
    katex.renderToString(tex, { throwOnError: true, strict: "ignore", trust: false, maxExpand: 1000 });
    return "";
  } catch (error) {
    return String(error?.message || error).replace(/^KaTeX parse error:\s*/, "");
  }
}

export const Picture = Node.create({
  name: "image",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes: () => ({ image: { default: "" }, alt: { default: "" }, width: { default: 100 }, align: { default: "center" } }),
  parseHTML: () => [
    {
      tag: "img[data-paper-image]",
      getAttrs: (element) => {
        const id = element.dataset.paperImage;
        if (!known.has(id)) return false;
        return {
          image: id,
          alt: element.getAttribute("alt") || "",
          width: Math.min(100, Math.max(5, Number(element.dataset.width) || 100)),
          align: /^(left|right)$/.test(element.dataset.align) ? element.dataset.align : "center",
        };
      },
    },
  ],
  renderHTML: ({ node: { attrs } }) => [
    "img",
    { class: "pd-image", "data-paper-image": attrs.image, "data-width": attrs.width, "data-align": attrs.align, alt: attrs.alt || "", src: imageUrl(attrs.image), style: `width: ${attrs.width}%` },
  ],
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node;
      const dom = document.createElement("div");
      dom.className = "pd-image-box";
      const frame = document.createElement("span");
      frame.className = "pd-image-frame";
      const img = document.createElement("img");
      img.className = "pd-image";
      img.draggable = false;
      const handle = document.createElement("span");
      handle.className = "pd-image-handle";
      handle.setAttribute("aria-hidden", "true");
      frame.append(img, handle);
      dom.append(frame);
      const paint = (width = current.attrs.width) => {
        const url = imageUrl(current.attrs.image);
        if (url && img.getAttribute("src") !== url) img.src = url;
        dom.classList.toggle("is-missing", !url);
        img.alt = current.attrs.alt || (url ? "" : "Imagen no disponible");
        frame.style.width = `${width}%`;
        dom.dataset.align = current.attrs.align;
      };
      paint();
      handle.addEventListener("pointerdown", (event) => {
        if (!editor.isEditable) return;
        event.preventDefault();
        event.stopPropagation();
        handle.setPointerCapture(event.pointerId);
        const full = dom.getBoundingClientRect().width;
        const start = frame.getBoundingClientRect().width;
        // Centrada crece por los dos lados: el borde sigue al puntero.
        const factor = current.attrs.align === "center" ? 2 : 1;
        let width = current.attrs.width;
        const move = (next) => {
          width = Math.round(Math.min(100, Math.max(5, ((start + (next.clientX - event.clientX) * factor) / full) * 100)));
          paint(width);
        };
        const end = () => {
          handle.removeEventListener("pointermove", move);
          const pos = getPos();
          if (width !== current.attrs.width && typeof pos === "number") editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, "width", width));
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", end, { once: true });
        handle.addEventListener("pointercancel", end, { once: true });
      });
      return {
        dom,
        update(next) {
          if (next.type !== current.type) return false;
          current = next;
          paint();
          return true;
        },
        stopEvent: (event) => event.target === handle,
        ignoreMutation: () => true,
      };
    };
  },
});

function mathNode(name, display) {
  const tag = display ? "div" : "span";
  return Node.create({
    name,
    group: display ? "block" : "inline",
    inline: !display,
    atom: true,
    addOptions: () => ({ onEdit: null }),
    addAttributes: () => ({ latex: { default: "", rendered: false } }),
    parseHTML: () => [{ tag: `${tag}[data-math]`, priority: 60, getAttrs: (element) => (element.dataset.math?.trim() ? { latex: element.dataset.math } : false) }],
    renderHTML: ({ node }) => [tag, { "data-math": node.attrs.latex, class: display ? "pd-math-block" : "pd-math" }],
    renderText: ({ node }) => (display ? `$$${node.attrs.latex}$$` : `$${node.attrs.latex}$`),
    addNodeView() {
      return ({ node, getPos, editor }) => {
        let current = node;
        const dom = document.createElement(tag);
        dom.className = display ? "pd-math-block" : "pd-math";
        const paint = () => {
          dom.innerHTML = renderMath(current.attrs.latex, display);
        };
        paint();
        dom.addEventListener("dblclick", (event) => {
          event.preventDefault();
          if (editor.isEditable) this.options.onEdit?.(getPos(), current);
        });
        return {
          dom,
          update(next) {
            if (next.type !== current.type) return false;
            if (next.attrs.latex !== current.attrs.latex) {
              current = next;
              paint();
            }
            return true;
          },
          ignoreMutation: () => true,
        };
      };
    },
    addKeyboardShortcuts() {
      return {
        Enter: () => {
          const { selection } = this.editor.state;
          if (!(selection instanceof NodeSelection) || selection.node.type.name !== name || !this.options.onEdit) return false;
          this.options.onEdit(selection.from, selection.node);
          return true;
        },
      };
    },
    addInputRules() {
      if (display) return [];
      // $x^2$ se convierte en fórmula al cerrar el segundo signo. «5 $ y 10 $»
      // no: tiene que ir pegado al contenido por dentro.
      return [
        new InputRule({
          find: /(^|[\s([])\$([^$\s](?:[^$]*[^$\s\\])?)\$$/,
          handler: ({ state, range, match }) => {
            state.tr.replaceWith(range.from + match[1].length, range.to, this.type.create({ latex: match[2] }));
          },
        }),
      ];
    },
  });
}
export const MathInline = mathNode("mathInline", false);
export const MathBlock = mathNode("mathBlock", true);

export const PageBreak = Node.create({
  name: "pageBreak",
  group: "block",
  atom: true,
  parseHTML: () => [{ tag: "div[data-page-break]", priority: 60 }],
  renderHTML: () => ["div", { "data-page-break": "", class: "pd-page-break", role: "separator", "aria-label": "Salto de página" }],
  addCommands() {
    return {
      insertPageBreak:
        () =>
        ({ commands, state }) =>
          // Dentro de una tabla, una lista o una cita no hay página que partir.
          state.selection.$from.depth > 1 ? false : commands.insertContent([{ type: "pageBreak" }, { type: "paragraph" }]),
    };
  },
});

// ---- Buscar en el documento ----
// Mismo texto por bloque que docBlocks() en doc-format.js.
export const searchKey = new PluginKey("paperSearch");
function searchBlocks(doc) {
  const blocks = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "mathBlock") {
      blocks.push({ text: node.attrs.latex, at: () => [pos, pos + node.nodeSize] });
      return false;
    }
    if (!node.isTextblock) return true;
    let text = "";
    const runs = [];
    node.forEach((child, offset) => {
      const value = child.isText ? child.text : child.type.name === "hardBreak" ? " " : child.type.name === "mathInline" ? child.attrs.latex : "";
      runs.push({ index: text.length, end: text.length + value.length, pos: pos + 1 + offset, atom: !child.isText, size: child.nodeSize });
      text += value;
    });
    blocks.push({
      text,
      at: (from, to) => {
        const first = runs.find((run) => from >= run.index && from < run.end);
        const last = runs.find((run) => to > run.index && to <= run.end);
        return [first.atom ? first.pos : first.pos + from - first.index, last.atom ? last.pos + last.size : last.pos + to - last.index];
      },
    });
    return false;
  });
  return blocks;
}
function findMatches(doc, regex) {
  const out = [];
  if (!regex) return out;
  const pattern = new RegExp(regex.source, regex.flags.includes("g") ? regex.flags : `${regex.flags}g`);
  for (const block of searchBlocks(doc)) {
    pattern.lastIndex = 0;
    for (let match; (match = pattern.exec(block.text)); ) {
      if (!match[0]) {
        pattern.lastIndex++;
        continue;
      }
      const [from, to] = block.at(match.index, match.index + match[0].length);
      out.push({ from, to });
      if (out.length >= 5000) return out;
    }
  }
  return out;
}
export const Search = Extension.create({
  name: "paperSearch",
  addProseMirrorPlugins: () => [
    new Plugin({
      key: searchKey,
      state: {
        init: () => ({ regex: null, active: -1, matches: [], set: DecorationSet.empty }),
        apply(tr, value) {
          const next = tr.getMeta(searchKey);
          if (!next && (!tr.docChanged || !value.regex)) return value;
          const { regex, active } = next || value;
          const matches = findMatches(tr.doc, regex);
          const marks = matches.map(({ from, to }, index) => Decoration.inline(from, to, { class: `pd-hit${index === active ? " is-active" : ""}` }));
          return { regex, active, matches, set: DecorationSet.create(tr.doc, marks) };
        },
      },
      props: { decorations: (state) => searchKey.getState(state).set },
    }),
  ],
});

// Atajos de Word que TipTap no trae (o usa para otra cosa).
export const WordKeys = Extension.create({
  name: "wordKeys",
  priority: 1000,
  addOptions: () => ({ actions: {} }),
  addKeyboardShortcuts() {
    const run = (command, ...args) => () => {
      this.editor.commands[command](...args);
      return true;
    };
    const act = (name) => () => (this.options.actions[name] ? this.options.actions[name]() !== false : false);
    const titles = {};
    for (const level of [1, 2, 3]) titles[`Mod-Shift-${level}`] = run("toggleHeading", { level });
    return {
      ...titles,
      "Mod-l": run("setTextAlign", "left"),
      "Mod-e": run("setTextAlign", "center"),
      "Mod-r": run("setTextAlign", "right"),
      "Mod-j": run("setTextAlign", "justify"),
      "Mod-Shift-l": run("toggleBulletList"),
      "Mod-Shift-x": run("toggleStrike"),
      "Mod-Shift-n": run("setParagraph"),
      "Mod-Enter": run("insertPageBreak"),
      "Mod-k": act("link"),
      "Mod-s": act("save"),
      "Mod-p": act("print"),
      "Alt-F10": act("toolbar"),
      // Tabulador: sangra en las listas, pasa de celda en las tablas y, en el
      // texto normal, deja un espacio de tabulación, como en Word.
      Tab: () => {
        const { $from } = this.editor.state.selection;
        for (let depth = $from.depth; depth; depth--) if (/^(listItem|taskItem|tableCell|tableHeader)$/.test($from.node(depth).type.name)) return false;
        if (!$from.parent.isTextblock) return false;
        return this.editor.commands.insertContent({ type: "text", text: "\t" });
      },
    };
  },
});
