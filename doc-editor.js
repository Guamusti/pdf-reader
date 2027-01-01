// ---- Documentos: escribir desde cero y guardarlos como PDF ----
// Hoja, barra de formato, autoguardado y PDF. El editor en sí (TipTap) está en
// editor/editor.js y el formato del archivo en doc-format.js. app.js carga este
// módulo solo al abrir un documento y le pasa en `app` lo que necesita de ella.
import { DOC_EXT, cleanPage, docBlocks, docText, docTitle, randomId, readDocument, safeLink, writeDocument } from "./doc-format.js?v=1";
import { createEditor, mathError, prepareImage, renderMath, renderStatic } from "./editor/editor.js?v=1";

const STYLES = ["editor/katex.css?v=1", "doc-editor.css?v=1"];
let stylesReady = null;
export function loadDocStyles() {
  stylesReady ||= Promise.all(
    STYLES.map(
      (href) =>
        new Promise((resolve) => {
          const link = document.createElement("link");
          link.rel = "stylesheet";
          link.href = href;
          link.onload = link.onerror = resolve;
          document.head.append(link);
        }),
    ),
  );
  return stylesReady;
}

const ICONS = {
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  bold: '<path d="M7 4.5h6a3.6 3.6 0 0 1 0 7.2H7zM7 11.7h7a3.9 3.9 0 0 1 0 7.8H7z"/>',
  italic: '<path d="M10.5 4.5h7M6.5 19.5h7M14.5 4.5l-5 15"/>',
  underline: '<path d="M6 4v6a6 6 0 0 0 12 0V4"/><path d="M4 20h16"/>',
  strike: '<path d="M16 4H9a3 3 0 0 0-2.8 4"/><path d="M14 12a4 4 0 0 1 0 8H6"/><path d="M4 12h16"/>',
  color: '<path d="M6 16 12 4l6 12M8.2 12h7.6"/><path d="M4 20.5h16" class="pd-ink" stroke-width="3.2"/>',
  highlight: '<path d="m9 10-5 5v2.5h6L13 15"/><path d="m21 10.5-4 4a2 2 0 0 1-2.8 0L9.7 10a2 2 0 0 1 0-2.8l4-4"/><path d="M4 21h16" class="pd-ink" stroke-width="3.2"/>',
  bullets: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01" stroke-width="2.8"/>',
  numbers: '<path d="M10 6h10M10 12h10M10 18h10"/><path d="M4 4.5 5.5 4v4.5M3.8 15.5c.4-1.3 2.7-1.2 2.7.2 0 1-1.5 1.7-2.7 3.3h2.9"/>',
  tasks: '<rect x="3.5" y="4" width="6" height="6" rx="1.3"/><path d="m4.8 17 1.7 1.7 3.2-3.4M13 7h7.5M13 17h7.5"/>',
  left: '<path d="M4 6h16M4 11h10M4 16h16M4 21h7" transform="translate(0 -1.5)"/>',
  center: '<path d="M4 6h16M7 11h10M4 16h16M8.5 21h7" transform="translate(0 -1.5)"/>',
  right: '<path d="M4 6h16M10 11h10M4 16h16M13 21h7" transform="translate(0 -1.5)"/>',
  justify: '<path d="M4 6h16M4 11h16M4 16h16M4 21h16" transform="translate(0 -1.5)"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  image: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m5 17 5-4.5 3.5 3 2.5-2 3.5 3.5"/>',
  table: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M3.5 14.5h17M9.5 4.5v15M15 4.5v15"/>',
  math: '<path d="M17.5 6.5V4.5H6l6 7.5-6 7.5h11.5v-2"/>',
  quote: '<path d="M5 5v14" stroke-width="2.6"/><path d="M10 7h10M10 12h10M10 17h6"/>',
  rule: '<path d="M4 12h16"/><path d="M7 6h10M7 18h10" opacity=".35"/>',
  page: '<path d="M6 3v5.5h12V3M6 21v-5.5h12V21"/><path d="M3 12h3M9 12h2M13 12h2M18 12h3"/>',
  code: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  clear: '<path d="M6 5h12M12 5l-2.5 14"/><path d="m15 15 5 5M20 15l-5 5"/>',
  pdf: '<path d="M7 3.5h7l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V5a1.5 1.5 0 0 1 1-1.5z"/><path d="M12 10v6m-2.5-2.5L12 16l2.5-2.5"/>',
};
const icon = (name) => `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
const COLORS = [["#1f2328", "Negro"], ["#6b7280", "Gris"], ["#c62828", "Rojo"], ["#c2560c", "Naranja"], ["#94690a", "Mostaza"], ["#23793a", "Verde"], ["#0b7285", "Turquesa"], ["#1f5fcc", "Azul"], ["#6b3fc4", "Morado"], ["#b3286f", "Rosa"]];
const MARKERS = [["#fff3a3", "Amarillo"], ["#c9f2c7", "Verde"], ["#c5e3ff", "Azul"], ["#ffd0e1", "Rosa"], ["#ffdcb8", "Naranja"], ["#e4d5ff", "Morado"]];
const STYLE_NAMES = { p: "Párrafo", h1: "Título 1", h2: "Título 2", h3: "Título 3", code: "Código" };
const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const keys = (text) => (MAC ? text.replace("Ctrl+", "⌘").replace("Mayús+", "⇧").replace("Alt+", "⌥") : text);
const plural = (count, one, many) => `${count.toLocaleString("es")} ${count === 1 ? one : many}`;

export function createDocWorkspace(app) {
  const { $, toast, escapeHtml } = app;
  const host = $("docWorkspace");
  let s = null; // sesión del documento abierto
  let zoom = Math.min(2, Math.max(0.5, Number(app.setting("doc-zoom")) || 1));

  host.innerHTML = `<div class="pd-bar" id="pdBar"><div class="pd-tools" role="toolbar" aria-label="Formato del documento" aria-controls="pdSheet">${barHtml()}</div><div class="pd-side"><button type="button" class="pd-save" data-act="pdf" title="Guardar como PDF (${keys("Ctrl+P")})">${icon("pdf")}<span>Guardar como PDF</span></button><button type="button" class="pd-save-more" data-act="pdf-menu" aria-haspopup="menu" aria-expanded="false" aria-label="Opciones del PDF y compartir" title="Opciones del PDF y compartir">${icon("down")}</button></div></div>
    <div class="pd-context" id="pdContext" role="toolbar" hidden></div>
    <div class="pd-note" id="pdNote" role="status" hidden></div>
    <div class="pd-scroll" id="pdScroll"><div class="pd-sheet" id="pdSheet"></div></div>
    <input type="file" id="pdImageInput" accept="image/*" multiple hidden>`;
  const bar = $("pdBar");
  const context = $("pdContext");
  const scroll = $("pdScroll");
  const sheet = $("pdSheet");

  // ---- Barra de formato ----
  function button(act, name, label, shortcut = "") {
    const title = shortcut ? `${label} (${keys(shortcut)})` : label;
    return `<button type="button" data-act="${act}" aria-label="${label}" title="${title}">${icon(name)}</button>`;
  }
  function menuButton(act, name, label) {
    return `<button type="button" class="pd-drop" data-act="${act}" aria-label="${label}" title="${label}" aria-haspopup="menu" aria-expanded="false">${icon(name)}${icon("down")}</button>`;
  }
  function barHtml() {
    const sep = '<i class="pd-sep" aria-hidden="true"></i>';
    return [
      button("undo", "undo", "Deshacer", "Ctrl+Z") + button("redo", "redo", "Rehacer", "Ctrl+Y"),
      `<button type="button" class="pd-drop pd-style" data-act="style" aria-haspopup="menu" aria-expanded="false" title="Estilo del párrafo"><span id="pdStyle">Párrafo</span>${icon("down")}</button>`,
      button("bold", "bold", "Negrita", "Ctrl+B") + button("italic", "italic", "Cursiva", "Ctrl+I") + button("underline", "underline", "Subrayado", "Ctrl+U") + button("strike", "strike", "Tachado", "Ctrl+Mayús+X") + menuButton("color", "color", "Color del texto") + menuButton("highlight", "highlight", "Resaltado"),
      button("bullets", "bullets", "Lista con viñetas", "Ctrl+Mayús+L") + button("numbers", "numbers", "Lista numerada", "Ctrl+Mayús+7") + button("tasks", "tasks", "Lista de tareas", "Ctrl+Mayús+9") + menuButton("align", "left", "Alineación"),
      button("link", "link", "Enlace", "Ctrl+K") + button("image", "image", "Insertar imagen") + menuButton("table", "table", "Insertar tabla") + button("math", "math", "Insertar fórmula") + `<button type="button" class="pd-drop" data-act="insert" aria-haspopup="menu" aria-expanded="false" title="Insertar otros elementos">${icon("plus")}<span>Insertar</span>${icon("down")}</button>`,
    ].join(sep);
  }
  const chain = () => s.view.editor.chain().focus();
  const can = () => Boolean(s?.editable);
  const COMMANDS = {
    undo: () => chain().undo().run(),
    redo: () => chain().redo().run(),
    bold: () => chain().toggleBold().run(),
    italic: () => chain().toggleItalic().run(),
    underline: () => chain().toggleUnderline().run(),
    strike: () => chain().toggleStrike().run(),
    bullets: () => chain().toggleBulletList().run(),
    numbers: () => chain().toggleOrderedList().run(),
    tasks: () => chain().toggleTaskList().run(),
    link: () => editLink(),
    image: () => $("pdImageInput").click(),
    math: () => editMath(),
    quote: () => chain().toggleBlockquote().run(),
    rule: () => chain().setHorizontalRule().run(),
    code: () => chain().toggleCodeBlock().run(),
    page: () => {
      if (!chain().insertPageBreak().run()) toast("El salto de página va en el texto normal, no dentro de una tabla o una lista", 3200);
    },
    style: (anchor) =>
      openMenu(anchor, [
        ...["p", "h1", "h2", "h3"].map((id) => ({
          label: STYLE_NAMES[id],
          className: `pd-as-${id}`,
          hint: id === "p" ? keys("Ctrl+Mayús+N") : keys(`Ctrl+Alt+${id[1]}`),
          checked: currentStyle() === id,
          run: () => (id === "p" ? chain().setParagraph().run() : chain().setHeading({ level: Number(id[1]) }).run()),
        })),
        { label: "Cita", checked: s.view.editor.isActive("blockquote"), run: COMMANDS.quote },
        { label: "Quitar el formato", hint: "", icon: "clear", run: () => chain().unsetAllMarks().run() },
      ]),
    align: (anchor) =>
      openMenu(anchor, [["left", "Izquierda", "Ctrl+L"], ["center", "Centrar", "Ctrl+E"], ["right", "Derecha", "Ctrl+R"], ["justify", "Justificar", "Ctrl+J"]].map(([id, label, hint]) => ({ label, icon: id, hint: keys(hint), checked: currentAlign() === id, run: () => chain().setTextAlign(id).run() }))),
    insert: (anchor) =>
      openMenu(anchor, [
        { label: "Imagen…", icon: "image", run: COMMANDS.image },
        { label: "Fórmula…", icon: "math", run: COMMANDS.math },
        { label: "Cita", icon: "quote", run: COMMANDS.quote },
        { label: "Línea separadora", icon: "rule", run: COMMANDS.rule },
        { label: "Salto de página", icon: "page", hint: keys("Ctrl+Enter"), run: COMMANDS.page },
        { label: "Bloque de código", icon: "code", run: COMMANDS.code },
      ]),
    color: (anchor) => openColors(anchor, COLORS, "Color del texto", s.view.editor.getAttributes("textStyle").color, "Automático", (color) => (color ? chain().setColor(color).run() : chain().unsetColor().run())),
    highlight: (anchor) => openColors(anchor, MARKERS, "Resaltado", s.view.editor.getAttributes("highlight").color, "Sin resaltar", (color) => (color ? chain().setHighlight({ color }).run() : chain().unsetHighlight().run())),
    table: (anchor) => openTableGrid(anchor),
    pdf: () => savePdf(),
    "pdf-menu": (anchor) => openPdfMenu(anchor),
  };
  const READ_ONLY_ACTS = new Set(["pdf", "pdf-menu"]);
  bar.addEventListener("mousedown", keepFocus);
  context.addEventListener("mousedown", keepFocus);
  bar.addEventListener("click", (event) => {
    const target = event.target.closest("[data-act]");
    if (!target || !s || (!can() && !READ_ONLY_ACTS.has(target.dataset.act))) return;
    if (target.getAttribute("aria-expanded") === "true") return closePop();
    closePop();
    COMMANDS[target.dataset.act]?.(target);
  });
  // Los botones no quitan el cursor del texto (ni cierran el teclado del móvil).
  function keepFocus(event) {
    if (!event.target.closest("input, textarea, select")) event.preventDefault();
  }
  // Una sola parada de tabulador por barra; con las flechas se recorre.
  for (const toolbar of [bar.querySelector(".pd-tools"), context]) {
    toolbar.addEventListener("keydown", (event) => {
      if (event.key === "Escape") return s?.view.editor.commands.focus();
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || event.target.matches("input, select")) return;
      const items = [...toolbar.querySelectorAll("button:not(:disabled)")];
      const at = items.indexOf(document.activeElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (at + (event.key === "ArrowRight" ? 1 : -1) + items.length) % items.length;
      event.preventDefault();
      roving(toolbar, items[next]);
      items[next]?.focus();
    });
    toolbar.addEventListener("focusin", (event) => event.target.closest("button") && roving(toolbar, event.target.closest("button")));
  }
  function roving(toolbar, active) {
    toolbar.querySelectorAll("button").forEach((item) => (item.tabIndex = item === active ? 0 : -1));
  }
  roving(bar.querySelector(".pd-tools"), bar.querySelector("[data-act]"));

  function currentStyle() {
    const { editor } = s.view;
    for (const level of [1, 2, 3]) if (editor.isActive("heading", { level })) return `h${level}`;
    return editor.isActive("codeBlock") ? "code" : "p";
  }
  function currentAlign() {
    return ["center", "right", "justify"].find((textAlign) => s.view.editor.isActive({ textAlign })) || "left";
  }
  let paintFrame = 0;
  function schedulePaint() {
    if (!paintFrame) paintFrame = requestAnimationFrame(paintBar);
  }
  function paintBar() {
    paintFrame = 0;
    if (!s?.view) return;
    const { editor } = s.view;
    const active = { bold: "bold", italic: "italic", underline: "underline", strike: "strike", bullets: "bulletList", numbers: "orderedList", tasks: "taskList", link: "link" };
    for (const target of bar.querySelectorAll("[data-act]")) {
      const { act } = target.dataset;
      if (active[act]) target.setAttribute("aria-pressed", String(editor.isActive(active[act])));
      target.disabled = READ_ONLY_ACTS.has(act) ? false : !s.editable || (act === "undo" && !editor.can().undo()) || (act === "redo" && !editor.can().redo());
    }
    if (bar.querySelector('.pd-tools [tabindex="0"]')?.disabled !== false) roving(bar.querySelector(".pd-tools"), bar.querySelector(".pd-tools button:not(:disabled)"));
    $("pdStyle").textContent = STYLE_NAMES[currentStyle()];
    bar.querySelector('[data-act="align"] svg').outerHTML = icon(currentAlign());
    bar.querySelector('[data-act="color"]').style.setProperty("--ink", editor.getAttributes("textStyle").color || "currentColor");
    bar.querySelector('[data-act="highlight"]').style.setProperty("--ink", editor.getAttributes("highlight").color || "#f2d74a");
    paintContext();
  }

  // ---- Segunda fila: lo que se puede hacer con lo que está seleccionado ----
  function paintContext() {
    const { editor } = s.view;
    const node = editor.state.selection.node;
    const kind = !s.editable ? "" : node?.type.name === "image" ? "image" : /^math/.test(node?.type.name || "") ? "math" : editor.isActive("table") ? "table" : editor.isActive("link") ? "link" : "";
    const detail = kind === "image" ? `${node.attrs.align}|${node.attrs.width}` : kind === "link" ? editor.getAttributes("link").href : "";
    const signature = `${kind}|${detail}`;
    if (context.dataset.signature === signature) return;
    const focused = context.contains(document.activeElement) ? document.activeElement.dataset.do : "";
    context.dataset.signature = signature;
    context.hidden = !kind;
    const act = (id, label, { pressed, danger } = {}) => `<button type="button" data-do="${id}"${pressed === undefined ? "" : ` aria-pressed="${pressed}"`}${danger ? ' class="is-danger"' : ""}>${label}</button>`;
    const sep = '<i class="pd-sep" aria-hidden="true"></i>';
    if (kind === "table") {
      context.setAttribute("aria-label", "Tabla");
      context.innerHTML = [act("rowBefore", "+ Fila encima") + act("rowAfter", "+ Fila debajo") + act("colBefore", "+ Columna a la izquierda") + act("colAfter", "+ Columna a la derecha"), act("header", "Fila de cabecera") + act("merge", "Unir o dividir celdas"), act("delRow", "Quitar fila") + act("delCol", "Quitar columna") + act("delTable", "Eliminar tabla", { danger: true })].join(sep);
    } else if (kind === "image") {
      context.setAttribute("aria-label", "Imagen");
      context.innerHTML = [["left", "Izquierda"], ["center", "Centro"], ["right", "Derecha"]].map(([id, label]) => act(`align:${id}`, label, { pressed: node.attrs.align === id })).join("") + sep + [25, 50, 75, 100].map((width) => act(`width:${width}`, `${width} %`, { pressed: node.attrs.width === width })).join("") + sep + act("alt", "Descripción…") + act("delete", "Quitar imagen", { danger: true });
    } else if (kind === "math") {
      context.setAttribute("aria-label", "Fórmula");
      context.innerHTML = act("editMath", "Editar la fórmula…") + act("delete", "Quitar", { danger: true });
    } else if (kind === "link") {
      context.setAttribute("aria-label", "Enlace");
      context.innerHTML = `<span class="pd-link-url" title="${escapeHtml(detail)}">${escapeHtml(detail)}</span>${act("openLink", "Abrir")}${act("editLink", "Cambiar…")}${act("unlink", "Quitar enlace")}`;
    } else context.replaceChildren();
    const first = [...context.querySelectorAll("button")].find((item) => item.dataset.do === focused) || context.querySelector("button");
    if (first) roving(context, first);
    if (focused) first?.focus();
  }
  context.addEventListener("click", (event) => {
    const action = event.target.closest("[data-do]")?.dataset.do;
    if (!action || !can()) return;
    const { editor } = s.view;
    const { selection } = editor.state;
    const [name, value] = action.split(":");
    const setImage = (attrs) => editor.chain().command(({ tr }) => (Object.entries(attrs).forEach(([key, next]) => tr.setNodeAttribute(selection.from, key, next)), true)).setNodeSelection(selection.from).run();
    ({
      rowBefore: () => chain().addRowBefore().run(),
      rowAfter: () => chain().addRowAfter().run(),
      colBefore: () => chain().addColumnBefore().run(),
      colAfter: () => chain().addColumnAfter().run(),
      header: () => chain().toggleHeaderRow().run(),
      merge: () => chain().mergeOrSplit().run() || toast("Selecciona varias celdas arrastrando para unirlas", 2600),
      delRow: () => chain().deleteRow().run(),
      delCol: () => chain().deleteColumn().run(),
      delTable: () => chain().deleteTable().run(),
      align: () => setImage({ align: value }),
      width: () => setImage({ width: Number(value) }),
      alt: async () => {
        const alt = await app.askName({ title: "Descripción de la imagen", text: "La leen los lectores de pantalla y acompaña a la imagen en el PDF.", value: selection.node.attrs.alt, action: "Guardar", max: 300 });
        if (alt !== null && can()) setImage({ alt });
      },
      delete: () => chain().deleteSelection().run(),
      editMath: () => editMath(selection.from, selection.node),
      openLink: () => {
        const href = safeLink(editor.getAttributes("link").href);
        if (href) window.open(href, "_blank", "noopener,noreferrer");
      },
      editLink: () => editLink(),
      unlink: () => chain().extendMarkRange("link").unsetLink().run(),
    })[name]?.();
  });

  // ---- Desplegables ----
  let pop = null;
  function closePop(refocus = false) {
    if (!pop) return;
    pop.anchor.setAttribute("aria-expanded", "false");
    pop.element.remove();
    const { anchor } = pop;
    pop = null;
    if (refocus) anchor.focus();
  }
  function openPop(anchor, element, label) {
    closePop();
    element.classList.add("pd-pop");
    element.setAttribute("aria-label", label);
    document.body.append(element);
    pop = { anchor, element };
    anchor.setAttribute("aria-expanded", "true");
    const rect = anchor.getBoundingClientRect();
    element.style.left = `${Math.max(8, Math.min(window.innerWidth - element.offsetWidth - 8, rect.left))}px`;
    element.style.top = `${Math.max(8, Math.min(window.innerHeight - element.offsetHeight - 8, rect.bottom + 6))}px`;
    element.addEventListener("mousedown", keepFocus);
    element.addEventListener("keydown", (event) => {
      const items = [...element.querySelectorAll("button:not(:disabled)")];
      const at = items.indexOf(document.activeElement);
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
      if (event.key === "Escape" || event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        closePop(true);
      } else if (step) {
        event.preventDefault();
        const across = element.dataset.columns && /Up|Down/.test(event.key) ? Number(element.dataset.columns) : 1;
        items[(at + step * across + items.length) % items.length]?.focus();
      }
    });
    // Con el teclado se entra en el menú; con el ratón o el dedo el cursor se
    // queda en el texto.
    if (anchor === document.activeElement) (element.querySelector('[aria-checked="true"]') || element.querySelector("button"))?.focus();
  }
  document.addEventListener("pointerdown", (event) => pop && !pop.element.contains(event.target) && !pop.anchor.contains(event.target) && closePop(), true);
  window.addEventListener("resize", () => closePop());
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !pop) return;
    event.stopPropagation();
    closePop();
  }, true);
  function openMenu(anchor, items, label = anchor.title) {
    const element = document.createElement("div");
    element.setAttribute("role", "menu");
    element.innerHTML = items.map((item, index) => (item.heading ? `<div class="pd-pop-heading">${escapeHtml(item.heading)}</div>` : `<button type="button" role="menuitem${item.checked === undefined ? "" : "radio"}" data-index="${index}"${item.checked === undefined ? "" : ` aria-checked="${item.checked}"`}${item.className ? ` class="${item.className}"` : ""}>${item.icon ? icon(item.icon) : ""}<span>${escapeHtml(item.label)}</span>${item.checked ? icon("check") : item.hint ? `<kbd>${item.hint}</kbd>` : ""}</button>`)).join("");
    element.addEventListener("click", (event) => {
      const index = event.target.closest("[data-index]")?.dataset.index;
      if (index === undefined) return;
      closePop();
      items[index].run();
    });
    openPop(anchor, element, label);
  }
  function openColors(anchor, colors, label, current, none, apply) {
    const element = document.createElement("div");
    element.setAttribute("role", "menu");
    element.className = "pd-colors";
    element.dataset.columns = "5";
    element.innerHTML = `<div class="pd-swatches">${colors.map(([color, name]) => `<button type="button" role="menuitemradio" data-color="${color}" aria-checked="${current === color}" aria-label="${name}" title="${name}" style="--c:${color}"></button>`).join("")}</div><button type="button" role="menuitem" data-color="">${none}</button>`;
    element.addEventListener("click", (event) => {
      const target = event.target.closest("[data-color]");
      if (!target) return;
      closePop();
      apply(target.dataset.color);
    });
    openPop(anchor, element, label);
  }
  function openTableGrid(anchor) {
    const ROWS = 6, COLS = 6;
    const element = document.createElement("div");
    element.setAttribute("role", "menu");
    element.className = "pd-grid-pop";
    element.dataset.columns = COLS;
    element.innerHTML = `<div class="pd-grid">${Array.from({ length: ROWS * COLS }, (_, index) => `<button type="button" role="menuitem" data-r="${Math.floor(index / COLS) + 1}" data-c="${(index % COLS) + 1}" aria-label="${plural(Math.floor(index / COLS) + 1, "fila", "filas")} por ${plural((index % COLS) + 1, "columna", "columnas")}"></button>`).join("")}</div><p>Elige filas y columnas</p>`;
    const mark = (event) => {
      const cell = event.target.closest("[data-r]");
      if (!cell) return;
      element.querySelectorAll("[data-r]").forEach((item) => item.classList.toggle("is-on", Number(item.dataset.r) <= Number(cell.dataset.r) && Number(item.dataset.c) <= Number(cell.dataset.c)));
      element.querySelector("p").textContent = `${cell.dataset.r} × ${cell.dataset.c}`;
    };
    element.addEventListener("pointerover", mark);
    element.addEventListener("focusin", mark);
    element.addEventListener("click", (event) => {
      const cell = event.target.closest("[data-r]");
      if (!cell) return;
      closePop();
      chain().insertTable({ rows: Number(cell.dataset.r), cols: Number(cell.dataset.c), withHeaderRow: Number(cell.dataset.r) > 1 }).run();
    });
    openPop(anchor, element, "Insertar tabla");
  }

  // ---- Diálogos de enlace y fórmula ----
  function dialog({ title, body, action, extra = "", validate }) {
    return new Promise((resolve) => {
      document.querySelector(".lib-dialog")?.remove();
      const form = document.createElement("form");
      form.className = "lib-dialog pd-dialog";
      form.noValidate = true;
      form.innerHTML = `<div class="lib-dialog-card" role="dialog" aria-modal="true" aria-label="${title}"><strong>${title}</strong>${body}<p class="pd-dialog-error" role="alert" hidden></p><div class="lib-dialog-actions">${extra}<button type="button" data-cancel>Cancelar</button><button type="submit" class="is-primary">${action}</button></div></div>`;
      const finish = (value) => {
        form.remove();
        resolve(value);
      };
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const data = Object.fromEntries(new FormData(form));
        const error = validate?.(data);
        const holder = form.querySelector(".pd-dialog-error");
        holder.hidden = !error;
        holder.textContent = error || "";
        if (!error) finish(data);
      });
      form.addEventListener("click", (event) => {
        if (event.target === form || event.target.closest("[data-cancel]")) finish(null);
        else if (event.target.closest("[data-extra]")) finish({ extra: true });
      });
      form.addEventListener("keydown", (event) => {
        event.stopPropagation();
        if (event.key === "Escape") finish(null);
        if (event.key === "Enter" && event.target.matches("textarea") && (event.ctrlKey || event.metaKey)) form.requestSubmit();
      });
      document.body.append(form);
      form.querySelector("input, textarea")?.focus();
      form.querySelector("input, textarea")?.select();
      form.dispatchEvent(new Event("ready"));
      dialog.current = form;
    });
  }
  async function editLink() {
    if (!can()) return false;
    const { editor } = s.view;
    const session = s;
    if (editor.isActive("link")) editor.commands.extendMarkRange("link");
    const { from, to } = editor.state.selection;
    const text = editor.state.doc.textBetween(from, to, " ");
    const href = editor.getAttributes("link").href || "";
    const askText = !text;
    const data = await dialog({
      title: href ? "Cambiar enlace" : "Insertar enlace",
      body: `<label class="pd-field"><span>Dirección</span><input name="href" type="text" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="https://… o correo@ejemplo.com" value="${escapeHtml(href)}"></label>${askText ? '<label class="pd-field"><span>Texto que se ve (opcional)</span><input name="text" type="text" autocomplete="off"></label>' : ""}`,
      action: href ? "Guardar" : "Insertar",
      validate: ({ href }) => (safeLink(href) ? "" : "Escribe una dirección web (https://…) o un correo"),
    });
    if (s !== session || !can()) return true;
    if (!data) return chain().run();
    const link = safeLink(data.href);
    if (askText) chain().insertContent([{ type: "text", text: data.text?.trim() || data.href.trim(), marks: [{ type: "link", attrs: { href: link } }] }, { type: "text", text: " " }]).run();
    else chain().setTextSelection({ from, to }).setLink({ href: link }).setTextSelection(to).run();
    return true;
  }
  async function editMath(pos = null, node = null) {
    if (!can()) return;
    const session = s;
    const display = node ? node.type.name === "mathBlock" : s.view.editor.state.selection.$from.parent.content.size === 0;
    const pending = dialog({
      title: node ? "Editar fórmula" : "Insertar fórmula",
      body: `<label class="pd-field"><span>LaTeX</span><textarea name="latex" rows="3" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="\\frac{a}{b} = \\sqrt{x^2 + 1}">${escapeHtml(node?.attrs.latex || "")}</textarea></label><div class="pd-math-preview" aria-live="polite"></div><label class="pd-check-row"><input type="checkbox" name="display"${display ? " checked" : ""}> En su propia línea, centrada</label>`,
      action: node ? "Guardar" : "Insertar",
      validate: ({ latex }) => (latex.trim() ? mathError(latex) : "Escribe la fórmula en LaTeX"),
    });
    const form = dialog.current;
    const preview = () => {
      const latex = form.elements.latex.value.trim();
      form.querySelector(".pd-math-preview").innerHTML = latex ? renderMath(latex, form.elements.display.checked) : '<span class="pd-hint">Aquí verás la fórmula</span>';
    };
    form.addEventListener("input", preview);
    preview();
    const data = await pending;
    if (s !== session || !can()) return;
    if (!data) return chain().run();
    const next = { type: data.display ? "mathBlock" : "mathInline", attrs: { latex: data.latex.trim() } };
    if (typeof pos !== "number") return chain().insertContent(next).run();
    const current = s.view.editor.state.doc.nodeAt(pos);
    if (current?.type.name === next.type) chain().command(({ tr }) => (tr.setNodeAttribute(pos, "latex", next.attrs.latex), true)).run();
    else if (current) chain().insertContentAt({ from: pos, to: pos + current.nodeSize }, next).run();
  }
  $("pdImageInput").addEventListener("change", (event) => {
    const files = [...event.target.files];
    event.target.value = "";
    if (files.length && can()) s.view.insertFiles(files);
  });

  // ---- Guardado automático ----
  // 1. Diario: el contenido (sin imágenes) a los pocos instantes de escribir.
  // 2. Archivo completo: al parar, cada pocos segundos si se escribe sin parar,
  //    al cambiar de documento, al ocultar la ventana y al cerrarla.
  // Si la app se cierra de golpe, al volver se recupera el diario.
  const DRAFT_WAIT = 250, DRAFT_MAX = 1000, SAVE_WAIT = 1500, SAVE_MAX = 8000;
  function changed() {
    const session = s;
    if (!session?.editable) return;
    session.seq++;
    const now = Date.now();
    session.firstDraft ||= now;
    session.firstSave ||= now;
    clearTimeout(session.draftTimer);
    clearTimeout(session.saveTimer);
    session.draftTimer = setTimeout(() => writeDraft(session), Math.max(0, Math.min(DRAFT_WAIT, session.firstDraft + DRAFT_MAX - now)));
    session.saveTimer = setTimeout(() => save(session), hasNewImages(session) ? 0 : Math.max(0, Math.min(SAVE_WAIT, session.firstSave + SAVE_MAX - now)));
    if (!session.failed) status(session, "Guardando…");
    clearTimeout(session.infoTimer);
    session.infoTimer = setTimeout(() => reportContent(session), 300);
  }
  // El diario no lleva imágenes: con una nueva se guarda entero enseguida.
  function hasNewImages(session) {
    const images = session.view.getImages();
    return images.size !== session.savedImages;
  }
  function writeDraft(session) {
    clearTimeout(session.draftTimer);
    session.firstDraft = 0;
    if (session.discarded || session.seq === session.saved || session.seq === session.drafted) return Promise.resolve();
    session.drafted = session.seq;
    return app.draftSet(session.id, { t: Date.now(), rev: session.rev, page: session.page, doc: session.view.getDoc() }).catch((error) => {
      session.drafted = -1;
      console.warn("No se pudo guardar el borrador", error);
    });
  }
  function save(session = s) {
    if (!session?.view || !session.editable) return Promise.resolve(true);
    clearTimeout(session.saveTimer);
    session.saving = (session.saving || Promise.resolve()).then(() => saveOnce(session));
    return session.saving;
  }
  async function saveOnce(session) {
    if (session.discarded || session.seq === session.saved) return true;
    const { seq } = session;
    session.firstSave = 0;
    try {
      const doc = session.view.getDoc();
      const images = session.view.getImages();
      const imageCount = images.size;
      const savedAt = Date.now();
      const rev = randomId();
      const blob = await writeDocument({ doc, images, page: session.page, rev, savedAt });
      if (session.discarded) return true;
      const patch = { name: `${docTitle(doc)}${DOC_EXT}`, blob, size: blob.size, rev, updatedAt: savedAt };
      await app.saveRecord(session.record, patch);
      Object.assign(session.record, patch);
      Object.assign(session, { rev, saved: seq, savedImages: imageCount, failed: false });
      if (session.seq === seq) await app.draftDelete(session.id).catch(() => {});
      app.saveText(session.id, [docText(doc)]);
      if (session === s) {
        app.onSaved(session.record);
        if (session.seq === seq) status(session, "Guardado");
      }
      return true;
    } catch (error) {
      console.error("No se pudo guardar el documento", error);
      const full = error?.name === "QuotaExceededError";
      if (!session.failed) toast(full ? "No queda espacio para guardar el documento: libera espacio y sigue escribiendo" : "No se pudo guardar el documento; se seguirá intentando", 5000);
      session.failed = true;
      status(session, "Sin guardar: se volverá a intentar");
      clearTimeout(session.saveTimer);
      if (!session.closed) session.saveTimer = setTimeout(() => save(session), 5000);
      return false;
    }
  }
  function status(session, text) {
    if (session === s) app.onStatus(session.editable ? text : "Solo lectura", session.failed);
  }
  function reportContent(session) {
    if (session !== s || !session.view) return;
    const doc = session.view.getDoc();
    app.onContent({ text: docText(doc), blocks: docBlocks(doc), headings: session.view.headings(), words: session.view.words() });
  }
  const flushNow = () => {
    if (!s?.view) return;
    writeDraft(s);
    save(s);
  };
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flushNow());
  window.addEventListener("pagehide", flushNow);
  window.addEventListener("blur", flushNow);

  // Un documento solo se edita en una ventana a la vez: la segunda lo abre para
  // leer, y así ninguna pisa lo que escribe la otra.
  function takeLock(id) {
    if (!navigator.locks) return Promise.resolve({ release: async () => {} });
    return new Promise((resolve) => {
      const held = navigator.locks
        .request(`paper-doc:${id}`, { ifAvailable: true }, (lock) => {
          if (!lock) return resolve(null);
          return new Promise((free) => resolve({ release: () => (free(), held) }));
        })
        .catch(() => resolve({ release: async () => {} }));
    });
  }

  async function open(record, superseded = () => false) {
    await loadDocStyles();
    const lock = await takeLock(record.id);
    let view = null;
    try {
      const fresh = (await app.readRecord(record.id)) || record;
      const data = await readDocument(fresh.blob);
      // Borrador de un cierre inesperado: parte de esta misma revisión o es más nuevo.
      const draft = lock ? await app.draftGet(record.id).catch(() => null) : null;
      const recover = Boolean(draft?.doc && (draft.rev === data.rev || draft.t >= (fresh.updatedAt || 0)));
      if (superseded()) {
        await lock?.release();
        return null;
      }
      const session = { id: fresh.id, record: fresh, rev: data.rev, page: cleanPage(recover ? draft.page : data.page), editable: Boolean(lock), lock, seq: 0, saved: 0, drafted: 0, savedImages: data.images.size };
      sheet.replaceChildren();
      closePop();
      context.dataset.signature = "";
      const actions = {
        link: () => {
          const { editor } = session.view;
          // Sin nada seleccionado, Ctrl+K sigue abriendo la paleta de la app.
          if (editor.state.selection.empty && !editor.isActive("link")) return false;
          editLink();
          return true;
        },
        save: () => (save(session).then((ok) => ok && toast("Guardado: aquí se guarda solo")), true),
        print: () => (savePdf(), true),
        toolbar: () => (bar.querySelector('.pd-tools [tabindex="0"]')?.focus(), true),
        editMath: (pos, node) => editMath(pos, node),
      };
      view = createEditor(sheet, {
        doc: recover ? draft.doc : data.doc,
        images: data.images,
        editable: session.editable,
        placeholder: "Escribe aquí…",
        actions,
        onChange: changed,
        onSelection: schedulePaint,
        onNotice: (text) => toast(text, 4200),
      });
      session.view = view;
      s = session;
      // Si lo primero es una imagen, saldría seleccionada y escribir la borraría.
      if (view.editor.state.selection.node) {
        let first = 0;
        view.editor.state.doc.descendants((node, pos) => (!first && node.isTextblock && (first = pos + 1), !first));
        if (first) view.editor.commands.setTextSelection(first);
      }
      host.hidden = false;
      host.classList.toggle("is-read-only", !session.editable);
      applyZoom();
      note(session.editable ? null : { text: "Este documento está abierto en otra ventana: aquí solo se puede leer.", label: "Reintentar", run: () => app.reopen(session.id) });
      paintBar();
      reportContent(session);
      status(session, "Guardado");
      scroll.scrollTop = 0;
      if (recover) {
        changed();
        await save(session);
        toast("Se ha recuperado lo último que escribiste", 3600);
      }
      return session;
    } catch (error) {
      view?.destroy();
      if (s?.view === view) s = null;
      await lock?.release();
      throw error;
    }
  }
  function note(content) {
    const holder = $("pdNote");
    holder.hidden = !content;
    holder.replaceChildren();
    if (!content) return;
    holder.append(Object.assign(document.createElement("span"), { textContent: content.text }), Object.assign(document.createElement("button"), { type: "button", textContent: content.label, onclick: content.run }));
  }
  // Guarda lo pendiente y suelta el documento. `discard`: se ha eliminado de la
  // biblioteca, no hay que volver a escribirlo.
  async function close({ discard = false } = {}) {
    const session = s;
    if (!session) return true;
    closePop();
    if (discard) session.discarded = true;
    else {
      await writeDraft(session);
      const saved = await save(session);
      // Si no cabe el archivo entero pero sí el diario, no se pierde nada: se
      // recupera al volver a abrirlo. Si no, decide quien escribe.
      const safe = saved || (session.drafted === session.seq && !hasNewImages(session));
      if (!safe && !(await app.confirmDialog({ title: "No se ha podido guardar", text: "Si sales ahora se pierden los últimos cambios de este documento.", confirmLabel: "Salir sin guardar", cancelLabel: "Seguir aquí", danger: true }))) return false;
    }
    if (s !== session) return true;
    s = null;
    session.closed = true;
    for (const timer of ["draftTimer", "saveTimer", "infoTimer"]) clearTimeout(session[timer]);
    if (discard) await app.draftDelete(session.id).catch(() => {});
    session.view.destroy();
    if (view) fitKeyboard();
    sheet.replaceChildren();
    context.hidden = true;
    host.hidden = true;
    note(null);
    await session.lock?.release();
    return true;
  }

  // El teclado del móvil tapa la parte de abajo sin avisar a la página: se le
  // quita ese trozo a la hoja para que la línea que se escribe quede a la vista.
  const view = window.visualViewport;
  function fitKeyboard() {
    const covered = s && host.contains(document.activeElement) && view.scale < 1.05 ? Math.round(window.innerHeight - view.height) : 0;
    const typing = covered > 90;
    if (typing === document.body.classList.contains("is-doc-typing") && (!typing || host.style.getPropertyValue("--pd-keyboard") === `${covered}px`)) return;
    document.body.classList.toggle("is-doc-typing", typing);
    host.style.setProperty("--pd-keyboard", typing ? `${covered}px` : "0px");
    if (!typing) return;
    window.scrollTo(0, 0);
    requestAnimationFrame(() => s?.view.editor.commands.scrollIntoView());
  }
  view?.addEventListener("resize", fitKeyboard);
  host.addEventListener("focusout", () => view && setTimeout(fitKeyboard, 100));

  function applyZoom() {
    sheet.style.setProperty("--pd-zoom", zoom);
    app.onZoom(zoom);
  }
  function changeZoom(delta) {
    zoom = delta ? Math.round(Math.min(2, Math.max(0.5, zoom + Math.sign(delta) * 0.1)) * 10) / 10 : 1;
    app.setting("doc-zoom", String(zoom));
    applyZoom();
  }
  // Pulsar en el margen de la hoja o por debajo del texto pone el cursor.
  scroll.addEventListener("mousedown", (event) => {
    if (!can() || event.button || event.target.closest(".pd-content")) return;
    const { editor } = s.view;
    const box = editor.view.dom.getBoundingClientRect();
    if (event.clientX > scroll.getBoundingClientRect().left + scroll.clientWidth) return;
    event.preventDefault();
    if (event.clientY > box.bottom) return editor.commands.focus("end");
    const found = editor.view.posAtCoords({ left: Math.min(box.right - 4, Math.max(box.left + 4, event.clientX)), top: Math.max(box.top + 4, event.clientY) });
    editor.commands.focus(found ? found.pos : "start");
  });

  // ---- PDF ----
  // Se imprime una copia fija del documento: el texto es texto, los enlaces
  // funcionan y los cortes de página los decide el navegador con las reglas de
  // doc-editor.css.
  async function preparePrint({ doc, images, page, title }) {
    await loadDocStyles();
    document.getElementById("docPrint")?.remove();
    const content = await renderStatic({ doc, images }, { mathOutput: "html" });
    const holder = document.createElement("div");
    holder.id = "docPrint";
    holder.lang = "es";
    holder.setAttribute("aria-hidden", "true");
    holder.append(content);
    const style = document.createElement("style");
    style.textContent = `@page { size: A4; margin: 25mm;${page.numbers ? ' @bottom-center { content: counter(page); font: 10pt "Segoe UI", system-ui, sans-serif; color: #555; }' : ""} }`;
    document.head.append(style);
    document.body.append(holder);
    document.body.classList.add("is-printing-doc");
    const before = document.title;
    document.title = title;
    await Promise.all([...holder.querySelectorAll("img")].map((image) => image.decode().catch(() => {})));
    holder.getBoundingClientRect();
    await document.fonts.ready;
    await new Promise((resolve) => setTimeout(resolve, 30));
    return () => {
      document.title = before;
      document.body.classList.remove("is-printing-doc");
      holder.remove();
      style.remove();
    };
  }
  async function currentData() {
    await save();
    return { doc: s.view.getDoc(), images: s.view.getImages(), page: s.page, title: app.title(s.id) };
  }
  let printing = false;
  async function print() {
    if (!s || printing) return;
    printing = true;
    try {
      const restore = await preparePrint(await currentData());
      try {
        // En iOS `print()` vuelve antes de que se dibuje la hoja: se espera al
        // aviso (con un tope, por si no llega).
        const done = new Promise((resolve) => {
          window.addEventListener("afterprint", resolve, { once: true });
          setTimeout(resolve, /iPhone|iPad/.test(navigator.userAgent) || (MAC && navigator.maxTouchPoints > 1) ? 60_000 : 1500);
        });
        window.print();
        await done;
      } finally {
        restore();
      }
    } finally {
      printing = false;
    }
  }
  async function savePdf({ separate = false } = {}) {
    if (!s || printing) return;
    const session = s;
    const { id } = session;
    if (!docBlocks(session.view.getDoc()).some((block) => block.text.trim()) && !session.view.getImages().size) return toast("El documento está vacío: escribe algo antes de guardarlo como PDF", 3000);
    if (!app.desktopPdf) return openPrintSteps({ separate });
    const mode = await app.choosePdfMode(id, { separate });
    if (!mode || s !== session) return;
    printing = true;
    app.showLoader(true, "Creando el PDF…", app.title(id));
    try {
      const restore = await preparePrint(await currentData());
      let bytes;
      try {
        bytes = await app.desktopPdf();
      } finally {
        restore();
      }
      const pdf = await app.storePdf(id, new Blob([bytes], { type: "application/pdf" }), mode);
      app.showLoader(false);
      toast(mode === "update" ? "PDF actualizado" : "PDF guardado en tu biblioteca", 6000, { label: "Abrir", run: () => app.openDocument(pdf) });
    } catch (error) {
      console.error("No se pudo crear el PDF", error);
      toast("No se pudo crear el PDF", 4000);
    } finally {
      app.showLoader(false);
      printing = false;
    }
  }
  // En el navegador el PDF lo crea el diálogo de imprimir: se explican los pasos
  // y después se añade a la biblioteca, enlazado a este documento.
  function openPrintSteps({ separate = false } = {}) {
    const session = s;
    const ios = /iPhone|iPad/.test(navigator.userAgent) || (MAC && navigator.maxTouchPoints > 1);
    const android = /Android/.test(navigator.userAgent);
    const steps = ios
      ? ["Pulsa «Abrir Imprimir».", "En la vista previa, toca el botón de compartir (o separa dos dedos sobre la página para verla entera).", "Elige «Guardar en Archivos», o envíalo a quien quieras."]
      : android
        ? ["Pulsa «Abrir Imprimir».", "Arriba, donde pone la impresora, elige «Guardar como PDF».", "Toca el botón redondo de PDF y elige dónde guardarlo."]
        : ["Pulsa «Abrir Imprimir».", "En «Destino», elige «Guardar como PDF» y pulsa «Guardar».", "Si aparece la fecha o la dirección en los bordes, desmarca «Encabezados y pies de página» en «Más ajustes»."];
    document.querySelector(".lib-dialog")?.remove();
    const element = document.createElement("div");
    element.className = "lib-dialog pd-dialog pd-steps";
    element.innerHTML = `<div class="lib-dialog-card" role="dialog" aria-modal="true" aria-label="Guardar como PDF" tabindex="-1"><strong>Guardar como PDF</strong><p class="lib-dialog-text">El navegador crea el PDF desde su ventana de imprimir, con texto que se puede buscar y enlaces que funcionan.</p><ol>${steps.map((step) => `<li>${step}</li>`).join("")}<li>Vuelve aquí y pulsa «Añadir el PDF guardado…»: entra en tu biblioteca unido a este documento.</li></ol><label class="pd-check-row"><input type="checkbox" data-numbers${session.page.numbers ? " checked" : ""}${session.editable ? "" : " disabled"}> Con números de página</label><div class="pd-steps-actions"><button type="button" class="is-primary" data-print>Abrir Imprimir</button><label class="pd-file-btn">Añadir el PDF guardado…<input type="file" accept="application/pdf,.pdf"></label></div><div class="lib-dialog-actions"><button type="button" data-cancel>Cerrar</button></div></div>`;
    const finish = () => element.remove();
    element.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Escape") finish();
    });
    element.addEventListener("click", async (event) => {
      if (event.target === element || event.target.closest("[data-cancel]")) return finish();
      if (event.target.closest("[data-print]")) await print().catch((error) => (console.error(error), toast("No se pudo abrir la ventana de imprimir", 3600)));
    });
    element.addEventListener("change", async (event) => {
      if (event.target.matches("[data-numbers]")) return setNumbers(event.target.checked);
      const [file] = event.target.files || [];
      event.target.value = "";
      if (!file) return;
      if (!(await file.slice(0, 1024).text()).includes("%PDF-")) return toast("Ese archivo no es un PDF", 3000);
      finish();
      const mode = await app.choosePdfMode(session.id, { separate });
      if (!mode) return;
      try {
        const pdf = await app.storePdf(session.id, file, mode);
        toast(mode === "update" ? "PDF actualizado en tu biblioteca" : "PDF añadido a tu biblioteca", 6000, { label: "Abrir", run: () => app.openDocument(pdf) });
      } catch (error) {
        console.error("No se pudo añadir el PDF", error);
        toast("No se pudo añadir el PDF", 3600);
      }
    });
    document.body.append(element);
    element.querySelector("[data-print]").focus();
  }
  function setNumbers(numbers) {
    if (!can() || s.page.numbers === numbers) return;
    s.page = { ...s.page, numbers };
    changed();
  }
  function openPdfMenu(anchor) {
    const linked = app.linkedPdf(s.id);
    const origin = app.originPdf?.(s.id);
    openMenu(anchor, [
      ...(s.editable ? [{ label: "Números de página", checked: s.page.numbers, run: () => (setNumbers(!s.page.numbers), toast(s.page.numbers ? "El PDF llevará números de página" : "El PDF irá sin números de página")) }] : []),
      ...(linked ? [{ label: "Abrir su PDF", icon: "pdf", run: () => app.openDocument(linked) }, { label: "Guardar como otro PDF", icon: "plus", run: () => savePdf({ separate: true }) }] : []),
      ...(origin && origin !== linked ? [{ label: "Abrir el PDF original", icon: "pdf", run: () => app.openOriginPdf?.(s.id) }] : []),
      { label: "Imprimir…", icon: "page", run: () => print().catch(() => toast("No se pudo preparar la impresión")) },
      { label: "Compartir…", icon: "link", run: () => app.share(s.id) },
    ]);
  }

  return {
    open,
    close,
    print,
    savePdf,
    changeZoom,
    flush: () => (s ? save() : Promise.resolve(true)),
    get id() {
      return s?.id || "";
    },
    get active() {
      return Boolean(s);
    },
    get editable() {
      return can();
    },
    focus: () => s?.view.editor.commands.focus(),
    setSearch: (regex, active) => s?.view.setSearch(regex, active) || 0,
    goToHeading: (index) => s?.view.goToHeading(index),
    insertImages: (files, x, y) => can() && (x === undefined ? s.view.insertFiles(files) : s.view.insertFilesAt(files, x, y)),
  };
}

// Copia de solo lectura (vista dividida).
export async function renderDocument(blob) {
  await loadDocStyles();
  const data = await readDocument(blob);
  return renderStatic(data, { mathOutput: "htmlAndMathml" });
}
// Página web suelta, con las imágenes dentro: para compartir sin la app.
export async function documentHtml(blob, title) {
  const data = await readDocument(blob);
  const content = await renderStatic(data, { inlineImages: true, mathOutput: "mathml" });
  const escape = (text) => text.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
  const css = (await (await fetch("doc-editor.css?v=1")).text()).match(/\/\* hoja:inicio \*\/([\s\S]*?)\/\* hoja:fin \*\//)?.[1] || "";
  return new Blob([`<!doctype html>\n<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>body{margin:0 auto;padding:32px 20px;max-width:160mm;background:#fff}${css}</style></head><body>${content.outerHTML}</body></html>\n`], { type: "text/html" });
}
export { prepareImage };
