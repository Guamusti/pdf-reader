// ---- Pegado limpio desde Word, Google Docs y páginas web ----
// Se trabaja sobre un documento inerte (DOMParser no ejecuta scripts ni carga
// imágenes). Lo que aquí queda pasa después por el esquema del editor, que solo
// admite sus propios bloques y formatos.
const DROP =
  "script, style, link, meta, title, head, iframe, object, embed, applet, input:not([type=checkbox]), button, select, textarea, svg, canvas, audio, video, template, noscript, [hidden], xml";

const NAMED = {
  black: [0, 0, 0], white: [255, 255, 255], windowtext: [0, 0, 0], yellow: [255, 255, 0], red: [255, 0, 0], blue: [0, 0, 255],
  green: [0, 128, 0], lime: [0, 255, 0], aqua: [0, 255, 255], cyan: [0, 255, 255], fuchsia: [255, 0, 255], magenta: [255, 0, 255],
  gray: [128, 128, 128], grey: [128, 128, 128], silver: [192, 192, 192], navy: [0, 0, 128], teal: [0, 128, 128],
  purple: [128, 0, 128], maroon: [128, 0, 0], olive: [128, 128, 0], orange: [255, 165, 0],
};
function rgbOf(color) {
  const value = String(color || "").trim().toLowerCase();
  if (NAMED[value]) return NAMED[value];
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/)?.[1];
  if (hex) return (hex.length === 3 ? [...hex].map((c) => c + c) : hex.match(/../g)).map((part) => parseInt(part, 16));
  const rgb = value.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?/);
  if (!rgb || (rgb[4] !== undefined && parseFloat(rgb[4]) === 0)) return null;
  return rgb.slice(1, 4).map((part) => Math.round(Number(part)));
}
const toHex = (rgb) => `#${rgb.map((part) => Math.min(255, part).toString(16).padStart(2, "0")).join("")}`;
const spread = (rgb) => Math.max(...rgb) - Math.min(...rgb);
const light = (rgb) => (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
// El color «normal» del sitio de origen (negro, gris oscuro, o blanco en webs
// oscuras) no es una decisión de quien escribe: se deja el de la hoja.
function meaningfulColor(color) {
  const rgb = rgbOf(color);
  if (!rgb || light(rgb) > 0.86) return "";
  return spread(rgb) < 28 && light(rgb) < 0.5 ? "" : toHex(rgb);
}
function meaningfulBackground(color) {
  const rgb = rgbOf(color);
  return !rgb || spread(rgb) < 28 ? "" : toHex(rgb);
}
function unwrap(element) {
  element.replaceWith(...element.childNodes);
}
function rename(element, tag) {
  const next = element.ownerDocument.createElement(tag);
  for (const { name, value } of element.attributes) next.setAttribute(name, value);
  next.append(...element.childNodes);
  element.replaceWith(next);
  return next;
}

// Word escribe las listas como párrafos «MsoListParagraph» con el nivel en
// `mso-list` y la viñeta como texto dentro de un comentario condicional.
function wordLists(doc) {
  const level = (element) => Number(element.getAttribute("style")?.match(/mso-list:[^;]*level(\d+)/i)?.[1] || 0);
  const marker = (element) => [...element.querySelectorAll("span")].find((span) => /mso-list:\s*ignore/i.test(span.getAttribute("style") || ""));
  let stack = [];
  for (const paragraph of [...doc.querySelectorAll("p, h1, h2, h3, h4, h5, h6")]) {
    const depth = Math.min(9, level(paragraph));
    if (!depth) continue;
    // Solo continúa la lista anterior si van seguidas.
    if (!stack.length || stack[0].nextElementSibling !== paragraph) stack = [];
    const mark = marker(paragraph);
    const label = (mark?.textContent || "").replace(/[\s ]+/g, "");
    const kind = /^\(?([0-9]+|[a-z]{1,4})[.)]$/i.test(label) ? "ol" : "ul";
    mark?.remove();
    stack.length = Math.min(stack.length, depth);
    if (stack.length === depth && stack[depth - 1].localName !== kind) stack.length = depth - 1;
    while (stack.length < depth) {
      const list = doc.createElement(kind);
      const start = parseInt(label.replace(/^\(/, ""), 10);
      if (kind === "ol" && start > 1 && stack.length === depth - 1) list.setAttribute("start", start);
      const parent = stack.at(-1);
      if (parent) (parent.lastElementChild || parent.appendChild(doc.createElement("li"))).append(list);
      else paragraph.before(list);
      stack.push(list);
    }
    const item = doc.createElement("li");
    const text = doc.createElement("p");
    text.append(...paragraph.childNodes);
    item.append(text);
    stack[depth - 1].append(item);
    paragraph.remove();
  }
}

const KEEP = /^(href|colspan|rowspan|start|checked|data-(math|paper-image|width|align|type|checked|page-break|color))$/;

// `keepImage(img)` devuelve el id de una imagen admitida o "" para quitarla.
export function cleanPastedHtml(html, { keepImage = () => "", onDropped = () => {} } = {}) {
  // Comentarios condicionales de Word: se conserva lo que envuelve a las
  // viñetas y se tira el resto (VML, estilos de Office…).
  const source = String(html)
    .replace(/<!--\[if !supportLists\]-->|<!\[if !supportLists\]>/gi, "")
    .replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, "")
    .replace(/<!\[(?:if[^\]]*|endif)\]>/gi, "");
  const doc = new DOMParser().parseFromString(source, "text/html");
  const { body } = doc;
  const comments = doc.createTreeWalker(body, NodeFilter.SHOW_COMMENT);
  const dead = [];
  while (comments.nextNode()) dead.push(comments.currentNode);
  dead.forEach((node) => node.remove());

  // Fórmulas de KaTeX copiadas de una web: vuelven a ser LaTeX.
  for (const formula of [...body.querySelectorAll(".katex-display, .katex, math")]) {
    if (!body.contains(formula)) continue;
    const tex = formula.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
    if (!tex) continue;
    const display = formula.matches(".katex-display, math[display=block]");
    const node = doc.createElement(display ? "div" : "span");
    node.dataset.math = tex;
    formula.replaceWith(node);
  }
  body.querySelectorAll(DROP).forEach((element) => element.remove());
  wordLists(doc);

  let dropped = 0;
  for (const image of [...body.querySelectorAll("img")]) {
    const id = keepImage(image);
    if (!id) {
      // Los píxeles de seguimiento no cuentan como imagen perdida.
      if (!(image.hasAttribute("width") && Number(image.getAttribute("width")) <= 3)) dropped++;
      image.remove();
      continue;
    }
    const clean = doc.createElement("img");
    clean.dataset.paperImage = id;
    if (image.alt) clean.alt = image.alt;
    if (image.dataset.width) clean.dataset.width = image.dataset.width;
    if (image.dataset.align) clean.dataset.align = image.dataset.align;
    image.replaceWith(clean);
  }

  for (let element of [...body.querySelectorAll("*")]) {
    if (!body.contains(element)) continue;
    let name = element.localName;
    // <o:p>, <w:sdt>, <st1:…>: etiquetas propias de Office.
    if (name.includes(":")) {
      unwrap(element);
      continue;
    }
    const { style } = element;
    // Google Docs envuelve todo en <b style="font-weight:normal">.
    if (name === "b" && /^(normal|400)$/.test(style.fontWeight)) {
      unwrap(element);
      continue;
    }
    if (/^h[4-6]$/.test(name)) {
      element = rename(element, "h3");
      name = "h3";
    }
    const css = [];
    if (/^(p|h[1-3]|div|li|td|th|center)$/.test(name)) {
      const align = (element.style.textAlign || element.getAttribute("align") || "").toLowerCase();
      if (/^(center|right|justify)$/.test(align)) css.push(`text-align: ${align}`);
    } else if (!element.dataset.math && !element.dataset.paperImage) {
      const look = element.style;
      // El peso de los títulos ya lo pone su estilo.
      if (/^(bold|bolder|[6-9]00)$/.test(look.fontWeight) && !element.closest("h1, h2, h3")) css.push("font-weight: 700");
      if (look.fontStyle === "italic") css.push("font-style: italic");
      const line = `${look.textDecoration} ${look.textDecorationLine}`;
      const inLink = element.closest("a");
      const lines = ["underline", "line-through"].filter((item) => line.includes(item) && !(item === "underline" && (inLink || element.querySelector("a"))));
      if (lines.length) css.push(`text-decoration: ${lines.join(" ")}`);
      const color = inLink ? "" : meaningfulColor(look.color || element.getAttribute("color"));
      if (color) css.push(`color: ${color}`);
      const word = (element.getAttribute("style") || "").match(/mso-highlight:\s*([^;]+)/i)?.[1];
      const back = meaningfulBackground(look.backgroundColor || look.background || word || element.dataset.color) || (name === "mark" ? "#fff3a3" : "");
      if (back && !inLink && !element.closest("code, pre")) {
        const mark = doc.createElement("mark");
        mark.dataset.color = back;
        mark.append(...element.childNodes);
        if (name === "mark") element.replaceWith(mark);
        else element.append(mark);
      }
    }
    for (const { name: attribute } of [...element.attributes]) if (!KEEP.test(attribute) && !(attribute === "alt" && name === "img")) element.removeAttribute(attribute);
    if (css.length) element.setAttribute("style", css.join("; "));
    if (name === "font") rename(element, "span");
  }
  for (const mark of body.querySelectorAll("mark[data-color]")) mark.setAttribute("style", `background-color: ${mark.dataset.color}`);
  // Párrafos vacíos que Word y Docs usan como separación.
  for (const paragraph of [...body.querySelectorAll("p")]) if (!paragraph.textContent.replace(/[\s ]+/g, "") && !paragraph.querySelector("img, [data-math]") && !paragraph.closest("td, th, li")) paragraph.remove();
  for (const br of [...body.children]) if (br.localName === "br") br.remove();
  if (dropped) onDropped(dropped);
  return body.innerHTML;
}
