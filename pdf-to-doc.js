// ---- De PDF a documento editable (.paperdoc) ----
// Solo se carga al pulsar «Editar como documento». Trabaja en este dispositivo,
// sin servidor, y nunca escribe en el PDF: recibe el documento abierto con
// pdf.js y devuelve { doc, images, stats }.
//
// Cada página pasa por estos pasos:
//   1. readPage: trozos de texto con su sitio, imágenes, líneas y dibujos
//   2. repeatedLines: cabeceras, pies y números de página que se repiten
//   3. tablas con bordes, dibujos y fórmulas (los dos últimos entran como imagen)
//   4. splitColumns: orden de lectura
//   5. buildBlocks: títulos, listas, párrafos, código
//   6. mergeGroups: lo que sigue en la columna o en la página siguiente
//
// Regla general: ante la duda, el texto se queda como texto. Todo trozo que
// entra en una página sale en el documento, salvo las cabeceras repetidas y lo
// que se ve dentro de una imagen (que lo lleva además en su descripción).
import { randomId, safeLink, sanitizeDoc } from "./doc-format.js?v=1";

export class ConversionCancelledError extends Error {
  constructor() {
    super("Conversión cancelada");
    this.name = "ConversionCancelledError";
  }
}
// El PDF no tiene texto que convertir (escaneado): no se crea un documento vacío.
export class NoTextError extends Error {
  constructor() {
    super("Este PDF no tiene texto que se pueda editar");
    this.name = "NoTextError";
  }
}

// Operaciones de pdf.js 4.10.38 que interesan aquí.
const OP = {
  save: 10, restore: 11, transform: 12, moveTo: 13, lineTo: 14, curveTo: 15, curveTo2: 16, curveTo3: 17, closePath: 18, rectangle: 19,
  stroke: 20, closeStroke: 21, fill: 22, eoFill: 23, fillStroke: 24, eoFillStroke: 25, closeFillStroke: 26, closeEOFillStroke: 27, endPath: 28, clip: 29, eoClip: 30,
  setStrokeColorN: 53, setFillColorN: 55, setStrokeRGBColor: 58, setFillRGBColor: 59, shadingFill: 62,
  formBegin: 74, formEnd: 75, groupBegin: 76, groupEnd: 77, annotationBegin: 80, annotationEnd: 81,
  imageMask: 83, imageMaskGroup: 84, image: 85, inlineImage: 86, inlineImageGroup: 87, imageRepeat: 88, imageMaskRepeat: 89, constructPath: 91,
};
const STROKES = new Set([OP.stroke, OP.closeStroke, OP.fillStroke, OP.eoFillStroke, OP.closeFillStroke, OP.closeEOFillStroke]);
const FILLS = new Set([OP.fill, OP.eoFill, OP.fillStroke, OP.eoFillStroke, OP.closeFillStroke, OP.closeEOFillStroke]);
const MAX_SHAPES = 20000;

// ---- Geometría ----
const multiply = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const box = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
function boxOf(points) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [x, y] of points) {
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return box(left, top, right, bottom);
}
const unitBox = (m) => boxOf([apply(m, 0, 0), apply(m, 1, 0), apply(m, 1, 1), apply(m, 0, 1)]);
function union(boxes) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const b of boxes) {
    if (b.left < left) left = b.left;
    if (b.right > right) right = b.right;
    if (b.top < top) top = b.top;
    if (b.bottom > bottom) bottom = b.bottom;
  }
  return box(left, top, right, bottom);
}
const intersect = (a, b) => {
  const left = Math.max(a.left, b.left), top = Math.max(a.top, b.top);
  return box(left, top, Math.max(left, Math.min(a.right, b.right)), Math.max(top, Math.min(a.bottom, b.bottom)));
};
const grow = (b, by) => box(b.left - by, b.top - by, b.right + by, b.bottom + by);
const touches = (a, b, pad = 0) => a.left - pad <= b.right && a.right + pad >= b.left && a.top - pad <= b.bottom && a.bottom + pad >= b.top;
const area = (b) => b.width * b.height;
const overlap = (a, b) => (touches(a, b) ? area(intersect(a, b)) : 0);
const middle = (b) => (b.top + b.bottom) / 2;
const center = (b) => (b.left + b.right) / 2;
const centerIn = (b, zone) => center(b) >= zone.left && center(b) <= zone.right && middle(b) >= zone.top && middle(b) <= zone.bottom;
const median = (values, fallback) => (values.length ? [...values].sort((a, b) => a - b)[values.length >> 1] : fallback);

// Junta las cajas que están cerca. Usa una cuadrícula: un plano con miles de
// trazos cuesta lo mismo que uno con diez.
function cluster(boxes, pad) {
  if (!boxes.length) return [];
  const all = union(boxes);
  const cell = Math.max(pad, 1);
  const columns = Math.ceil(all.width / cell) + 3;
  const owner = new Map(); // casilla → caja que la ocupó primero
  const parent = boxes.map((_, index) => index);
  const find = (i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  boxes.forEach((b, index) => {
    const x0 = Math.floor((b.left - all.left) / cell), x1 = Math.floor((b.right - all.left) / cell);
    const y0 = Math.floor((b.top - all.top) / cell), y1 = Math.floor((b.bottom - all.top) / cell);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const at = y * columns + x;
        if (owner.has(at)) parent[find(index)] = find(owner.get(at));
        else owner.set(at, index);
      }
  });
  for (const [at, index] of owner)
    for (const next of [at + 1, at + columns - 1, at + columns, at + columns + 1]) if (owner.has(next)) parent[find(index)] = find(owner.get(next));
  const groups = new Map();
  boxes.forEach((b, index) => {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(b);
  });
  return [...groups.values()];
}

// ---- Texto y letra ----
const LIGATURES = { "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st" };
export function cleanPdfText(value) {
  return String(value || "")
    .replace(/[ﬀ-ﬆ]/g, (char) => LIGATURES[char])
    .replace(/[  -  \t\n\r]/g, " ")
    .replace(/[\u0000-\u001F\u007F-\u009F​﻿￾￿]/g, "")
    .normalize("NFC");
}
export function fontTraits(name = "", style = null, font = null) {
  const face = String(font?.name || name).replace(/^[A-Z]{6}\+/, "");
  return {
    bold: Boolean(font?.bold || font?.black) || /bold|black|heavy|demi|cmbx|[-+,_](bd|bx)(?=$|[-+,_\d])/i.test(face),
    italic: Boolean(font?.italic) || /italic|oblique|slanted|cmti|cmsl|cmmi|[-+,_](it|sl)(?=$|[-+,_\d])/i.test(face),
    // Solo por el nombre: el PDF marca como «de ancho fijo» cualquier letra de la
    // que haya incrustado un par de signos (Arial, Calibri, las de fórmulas…).
    mono: (!font?.name && style?.fontFamily === "monospace") || /(?<!euro)mono(?!type|tone|gram)|courier|consolas|menlo|cmtt|sftt|cascadia|firacode/i.test(face),
    math: /cmmi|cmsy|cmex|msam|msbm|cambriamath|stix.*math|katex_|mathjax|xits|euclid/i.test(face),
  };
}
const SUPERSCRIPT = { 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹", "+": "⁺", "-": "⁻", "−": "⁻", "=": "⁼", "(": "⁽", ")": "⁾", n: "ⁿ", i: "ⁱ" };
const SUBSCRIPT = { 0: "₀", 1: "₁", 2: "₂", 3: "₃", 4: "₄", 5: "₅", 6: "₆", 7: "₇", 8: "₈", 9: "₉", "+": "₊", "-": "₋", "−": "₋", "=": "₌", "(": "₍", ")": "₎" };
// «10⁶» no puede acabar siendo «106»: el formato no tiene exponentes, pero
// Unicode sí. Lo que no exista como exponente se deja como texto normal.
function shifted(text, table) {
  const signs = [...text.trim()];
  return signs.length && signs.every((char) => table[char]) ? signs.map((char) => table[char]).join("") : text;
}

// ---- 1. Lectura de una página ----
// Imágenes, líneas, manchas, viñetas dibujadas y trazos, en puntos y con el
// origen arriba a la izquierda.
export function readShapes(list, viewport) {
  const out = { images: [], rows: [], columns: [], fills: [], dots: [], shapes: [], pageImage: false };
  if (!list?.fnArray) return out;
  const page = box(0, 0, viewport.width, viewport.height);
  const wide = (b) => b.width > page.width * 0.94 && b.height > page.height * 0.94;
  // whiteFill y whiteStroke: lo pintado de blanco no se ve.
  let state = { ctm: viewport.transform, clip: page, whiteFill: false, whiteStroke: false };
  const stack = [];
  let path = null;
  let clipping = false;
  const white = (args) => args[0] > 245 && args[1] > 245 && args[2] > 245;
  const addImage = (matrix) => {
    const b = intersect(unitBox(matrix), state.clip);
    if (b.width > page.width * 0.85 && b.height > page.height * 0.85) out.pageImage = true;
    if (b.width < 20 || b.height < 20 || out.images.length >= 400) return;
    // Imagen y máscara en el mismo sitio cuentan una vez.
    if (!out.images.some((other) => Math.abs(other.left - b.left) + Math.abs(other.top - b.top) + Math.abs(other.right - b.right) + Math.abs(other.bottom - b.bottom) < 8)) out.images.push(b);
  };
  const addPath = (stroked, filled) => {
    stroked &&= !state.whiteStroke;
    filled &&= !state.whiteFill;
    if (!stroked && !filled) return;
    for (const part of path) {
      const b = intersect(part.box, state.clip);
      if ((b.width < 0.3 && b.height < 0.3) || wide(b)) continue;
      if ((part.box.width > 0.5 && b.width === 0) || (part.box.height > 0.5 && b.height === 0)) continue;
      if (part.straight) {
        // Una línea puede ser un trazo o un rectángulo muy fino relleno.
        const row = (y) => out.rows.push({ left: b.left, right: b.right, y });
        const column = (x) => out.columns.push({ top: b.top, bottom: b.bottom, x });
        if (b.height <= 3.5 && b.width >= 8) row(middle(b));
        else if (b.width <= 3.5 && b.height >= 6) column(center(b));
        else if (part.closed && b.width >= 10 && b.height >= 6) {
          if (stroked) {
            row(b.top);
            row(b.bottom);
            column(b.left);
            column(b.right);
          }
          if (filled) out.fills.push(b);
        }
      }
      if (b.width >= 1.2 && b.width <= 8 && Math.abs(b.width - b.height) <= 1.2 && out.dots.length < 2000) out.dots.push(b);
      if (((b.width > 3.5 && b.height > 3.5) || !part.straight) && out.shapes.length < MAX_SHAPES) out.shapes.push({ ...b, plain: part.straight, segments: part.segments });
    }
  };
  const readPath = ([ops, coords]) => {
    const parts = [];
    let points = [], start = null, last = null, bent = false, closed = false, segments = 0, i = 0;
    const flush = () => {
      if (points.length > 1) parts.push({ box: boxOf(points), straight: !bent, closed: closed || Math.hypot(last[0] - start[0], last[1] - start[1]) < 1, segments });
      points = [];
      bent = closed = false;
      segments = 0;
    };
    const to = (x, y) => {
      const next = apply(state.ctm, x, y);
      points.push(next);
      return next;
    };
    for (const op of ops) {
      if (op === OP.moveTo) {
        flush();
        start = last = to(coords[i++], coords[i++]);
      } else if (op === OP.lineTo) {
        const next = to(coords[i++], coords[i++]);
        if (last && Math.abs(next[0] - last[0]) > 1 && Math.abs(next[1] - last[1]) > 1) bent = true;
        last = next;
        start ||= next;
        segments++;
      } else if (op === OP.curveTo || op === OP.curveTo2 || op === OP.curveTo3) {
        for (let k = op === OP.curveTo ? 3 : 2; k > 0; k--) last = to(coords[i++], coords[i++]);
        start ||= last;
        bent = true;
        segments++;
      } else if (op === OP.closePath) {
        closed = true;
        last = start;
      } else if (op === OP.rectangle) {
        flush();
        const [x, y, w, h] = [coords[i++], coords[i++], coords[i++], coords[i++]];
        const corners = [apply(state.ctm, x, y), apply(state.ctm, x + w, y), apply(state.ctm, x + w, y + h), apply(state.ctm, x, y + h)];
        const turned = Math.abs(corners[1][0] - corners[0][0]) > 1 && Math.abs(corners[1][1] - corners[0][1]) > 1;
        parts.push({ box: boxOf(corners), straight: !turned, closed: true, segments: 4 });
      }
    }
    flush();
    return parts;
  };
  const push = () => stack.push({ ...state });
  const pop = () => stack.length && (state = stack.pop());
  for (let index = 0; index < list.fnArray.length; index++) {
    const fn = list.fnArray[index];
    const args = list.argsArray[index];
    if (fn === OP.save || fn === OP.groupBegin) push();
    else if (fn === OP.restore || fn === OP.groupEnd || fn === OP.formEnd) pop();
    else if (fn === OP.transform) state.ctm = multiply(state.ctm, args);
    else if (fn === OP.formBegin) {
      push();
      if (args?.[0]) state.ctm = multiply(state.ctm, args[0]);
      if (args?.[1]) {
        const [x0, y0, x1, y1] = args[1];
        state.clip = intersect(state.clip, boxOf([apply(state.ctm, x0, y0), apply(state.ctm, x1, y0), apply(state.ctm, x1, y1), apply(state.ctm, x0, y1)]));
      }
    } else if (fn === OP.annotationBegin) {
      // Las anotaciones no son contenido del PDF: se saltan enteras.
      while (index < list.fnArray.length && list.fnArray[index] !== OP.annotationEnd) index++;
    } else if (fn === OP.setFillRGBColor) state.whiteFill = white(args);
    else if (fn === OP.setStrokeRGBColor) state.whiteStroke = white(args);
    else if (fn === OP.setFillColorN) state.whiteFill = false;
    else if (fn === OP.setStrokeColorN) state.whiteStroke = false;
    else if (fn === OP.constructPath) path = [...(path || []), ...readPath(args)];
    else if (fn === OP.clip || fn === OP.eoClip) clipping = true;
    else if (fn === OP.endPath || STROKES.has(fn) || FILLS.has(fn)) {
      if (path?.length) {
        if (fn !== OP.endPath) addPath(STROKES.has(fn), FILLS.has(fn));
        if (clipping) state.clip = intersect(state.clip, union(path.map((part) => part.box)));
      }
      path = null;
      clipping = false;
    } else if (fn === OP.shadingFill) {
      if (!wide(state.clip) && state.clip.width > 4 && state.clip.height > 4) out.shapes.push({ ...state.clip, plain: true, segments: 4 });
    } else if (fn === OP.image || fn === OP.inlineImage || fn === OP.imageMask) addImage(state.ctm);
    else if (fn === OP.imageRepeat || fn === OP.imageMaskRepeat) {
      const [sx, kx, ky, sy, at] = fn === OP.imageRepeat ? [args[1], 0, 0, args[2], args[3]] : [args[1], args[2], args[3], args[4], args[5]];
      for (let k = 0; k < (at?.length || 0); k += 2) addImage(multiply(state.ctm, [sx, kx, ky, sy, at[k], at[k + 1]]));
    } else if (fn === OP.imageMaskGroup || fn === OP.inlineImageGroup) {
      for (const item of (fn === OP.imageMaskGroup ? args[0] : args[1]) || []) if (item.transform) addImage(multiply(state.ctm, item.transform));
    }
  }
  return out;
}

// Un trozo de texto que solo en parte es un enlace se corta por los espacios:
// pdf.js entrega líneas enteras, y sin cortar el enlace abarcaría la línea.
const charWidth = (char) => (/[iljtfrI.,;:!'|()[\]\s]/.test(char) ? 0.55 : /[mwMW@%]/.test(char) ? 1.5 : /\p{Lu}/u.test(char) ? 1.25 : 1);
const textWidth = (text) => [...text].reduce((sum, char) => sum + charWidth(char), 0);
function splitByLinks(run, links) {
  const hits = links.filter((link) => middle(run) >= link.top - 1 && middle(run) <= link.bottom + 1 && Math.min(run.right, link.right) - Math.max(run.left, link.left) > 1);
  if (!hits.length) return [run];
  if (hits.length === 1 && hits[0].left <= run.left + 2 && hits[0].right >= run.right - 2) return [{ ...run, link: hits[0].href }];
  const total = textWidth(run.text) || 1;
  const pieces = [];
  let x = run.left;
  for (const token of run.text.match(/\s+|\S+/g) || []) {
    const width = (textWidth(token) / total) * run.width;
    const link = /\S/.test(token) ? hits.find((hit) => Math.min(hit.right, x + width) - Math.max(hit.left, x) > width / 2)?.href || "" : null;
    const previous = pieces.at(-1);
    if (previous && (link === null || previous.link === link)) {
      previous.text += token;
      previous.right = x + width;
    } else pieces.push({ ...run, text: token, left: x, right: x + width, link: link || "" });
    x += width;
  }
  return pieces.map((piece) => ({ ...piece, width: piece.right - piece.left }));
}

export function readRuns(content, traits, transform, page, links = []) {
  const runs = [];
  const seen = new Map();
  const scale = Math.hypot(transform[0], transform[1]) || 1;
  for (const item of content?.items || []) {
    if (typeof item?.str !== "string" || !item.transform) continue;
    const text = cleanPdfText(item.str);
    if (!text.trim()) continue;
    const m = multiply(transform, item.transform);
    const along = Math.hypot(m[0], m[1]) || 1;
    const size = Math.max(1, Math.hypot(m[2], m[3]) || along);
    const width = Math.max(0.5, item.width > 0 ? item.width * scale : size * 0.5 * text.length);
    // Dirección en la que avanza el texto (u) y hacia abajo de la letra (d).
    const u = [m[0] / along, m[1] / along];
    const d = [-m[2] / size, -m[3] / size];
    const angle = (Math.round((Math.atan2(u[1], u[0]) * 180) / Math.PI) + 360) % 360;
    const upright = angle < 8 || angle > 352;
    const style = content.styles?.[item.fontName] || null;
    const ascent = style?.ascent > 0 ? Math.min(1.1, style.ascent) : 0.85;
    const descent = style?.descent < 0 ? Math.min(0.35, -style.descent) : 0.2;
    const at = (a, b) => [m[4] + u[0] * a + d[0] * b, m[5] + u[1] * a + d[1] * b];
    const bounds = boxOf([at(0, -size * ascent), at(width, -size * ascent), at(width, size * descent), at(0, size * descent)]);
    // Fuera de la hoja no se ve.
    if (bounds.right < 0 || bounds.left > page.width || bounds.bottom < 0 || bounds.top > page.height) continue;
    // El mismo texto dibujado dos veces casi en el mismo sitio es una negrita falsa.
    const twins = seen.get(text) || [];
    const twin = twins.find((other) => Math.abs(other.x - m[4]) < size * 0.12 && Math.abs(other.y - m[5]) < size * 0.12);
    if (twin) {
      for (const run of twin.pieces) run.bold = true;
      continue;
    }
    const look = traits.get(item.fontName) || fontTraits(item.fontName, style);
    const run = { text, ...bounds, base: m[5], size, bold: look.bold, italic: look.italic || (upright && Math.abs(m[2]) > Math.abs(m[3]) * 0.14), mono: look.mono, math: look.math, angle: upright ? 0 : angle, rtl: item.dir === "rtl", link: "" };
    if (!upright) {
      // Su sitio en una hoja girada en la que se leería derecho.
      const left = m[4] * u[0] + m[5] * u[1], base = m[5] * u[0] - m[4] * u[1];
      run.turned = { ...box(left, base - size * ascent, left + width, base + size * descent), base };
    }
    const pieces = upright ? splitByLinks(run, links) : [run];
    seen.set(text, [...twins, { x: m[4], y: m[5], pieces }]);
    runs.push(...pieces);
  }
  return runs;
}
const plainRun = (text, b, size) => ({ text, ...b, base: b.bottom - size * 0.2, size, bold: false, italic: false, mono: false, math: false, angle: 0, link: "" });
// Texto que Paper Reader ya reconoció con OCR (posiciones de 0 a 1).
function ocrRuns(saved, page) {
  const runs = [];
  for (const line of saved?.lines || []) {
    const sized = (Array.isArray(line?.[0]) ? line : [line]).filter((word) => typeof word?.[0] === "string" && word[0].trim());
    if (!sized.length) continue;
    const top = Math.min(...sized.map((word) => word[2])) * page.height;
    const bottom = Math.max(...sized.map((word) => word[2] + word[4])) * page.height;
    for (const [text, x, , w] of sized) runs.push(plainRun(cleanPdfText(text), box(x * page.width, top, (x + w) * page.width, bottom), Math.max(5, (bottom - top) * 0.8)));
  }
  return runs;
}
const turnedBox = (viewport, rect) => {
  const [x0, y0, x1, y1] = viewport.convertToViewportRectangle(rect);
  return box(Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1));
};
// Lo escrito en los campos de un formulario no está en el texto de la página.
function fieldRuns(annotations, viewport) {
  const runs = [];
  for (const field of annotations) {
    if (field.subtype !== "Widget" || field.hidden || field.password || field.pushButton || !Array.isArray(field.rect)) continue;
    const b = turnedBox(viewport, field.rect);
    if (field.checkBox || field.radioButton) {
      const on = field.fieldValue && field.fieldValue !== "Off" && field.fieldValue === (field.exportValue ?? field.buttonValue);
      runs.push(plainRun(on ? "☒" : "☐", b, Math.max(4, Math.min(11, b.height))));
      continue;
    }
    const value = [field.fieldValue].flat().filter((part) => typeof part === "string" && part.trim());
    const lines = value.join(field.multiLine ? "\n" : ", ").split(/\r\n?|\n/);
    const step = field.multiLine ? Math.min(13, b.height / Math.max(1, lines.length)) : b.height;
    lines.forEach((line, index) => {
      const text = cleanPdfText(line);
      if (text.trim()) runs.push(plainRun(text, box(b.left, b.top + index * step, Math.min(b.right, b.left + text.length * 5.5), b.top + (index + 1) * step), Math.max(4, Math.min(11, step * 0.8))));
    });
  }
  return runs;
}

// Los formularios XFA no dan la posición de su texto, solo el árbol con lo que
// hay escrito, en orden: cada trozo pasa como un párrafo.
function xfaRuns(root) {
  const texts = [];
  const walk = (node) => {
    if (!node) return;
    const { name, attributes = {} } = node;
    if (name === "style" || name === "script" || name === "option") return;
    if (name === "input" && /^(checkbox|radio)$/.test(attributes.type)) texts.push(attributes.checked ? "☒" : "☐");
    else if (name === "select") texts.push(node.children?.find((option) => option.attributes?.selected)?.value || "");
    else texts.push(name === "input" ? attributes.value : name === "textarea" ? attributes.textContent || node.value : node.value || attributes.textContent);
    if (name !== "select") node.children?.forEach(walk);
  };
  walk(root);
  return texts
    .flatMap((text) => String(text || "").split(/\r\n?|\n/).map(cleanPdfText))
    .filter((text) => text.trim())
    .map((text, index) => plainRun(text, box(40, 40 + index * 30, 40 + Math.min(500, text.length * 5.5), 52 + index * 30), 11));
}

const chars = (runs) => runs.reduce((sum, run) => sum + run.text.trim().length, 0);
const NOTE = /^(FreeText|Text|Highlight|Underline|StrikeOut|Squiggly|Ink|Stamp|Square|Circle|Line|Polygon|PolyLine)$/;
async function readPage(pdf, number, { getPageOcr = null } = {}) {
  const page = await pdf.getPage(number);
  const [content, annotations, list] = await Promise.all([page.getTextContent(), page.getAnnotations({ intent: "display" }).catch(() => []), page.getOperatorList().catch(() => null)]);
  const traits = new Map();
  for (const name of Object.keys(content.styles || {})) {
    let font = null;
    try {
      if (page.commonObjs.has(name)) font = page.commonObjs.get(name);
    } catch {}
    traits.set(name, fontTraits(name, content.styles[name], font));
  }
  const read = (rotation) => {
    const viewport = page.getViewport({ scale: 1, rotation });
    const size = { width: viewport.width, height: viewport.height };
    const links = annotations
      .filter((note) => note.subtype === "Link" && Array.isArray(note.rect))
      .map((note) => ({ ...turnedBox(viewport, note.rect), href: safeLink(note.url || note.unsafeUrl) }))
      .filter((link) => link.href);
    return { viewport, size, runs: readRuns(content, traits, viewport.transform, size, links) };
  };
  let rotation = page.rotate;
  let { viewport, size, runs } = read(rotation);
  // Una hoja escrita de lado (tablas apaisadas) se lee girada, entera.
  const xfa = content.items.some((item) => item.str && !item.transform);
  if (xfa) runs = xfaRuns(await page.getXfa());
  const native = chars(runs);
  for (const turn of [90, 180, 270]) {
    if (native && chars(runs.filter((run) => run.angle && Math.abs(run.angle - (360 - turn)) < 8)) > native * 0.6) {
      rotation = (page.rotate + turn) % 360;
      ({ viewport, size, runs } = read(rotation));
      break;
    }
  }
  if (native < 15) {
    const known = ocrRuns(getPageOcr?.(number), size);
    if (known.length) runs = known;
  }
  runs.push(...fieldRuns(annotations, viewport));
  runs.forEach((run, id) => (run.id = id));
  const shapes = readShapes(list, viewport);
  // Libera imágenes y fuentes de la página. pdf.js no hace nada si la página se
  // está dibujando en el visor en ese momento.
  page.cleanup();
  return {
    number, rotation, ...size, runs, shapes,
    form: annotations.some((note) => note.subtype === "Widget"),
    notes: annotations.filter((note) => NOTE.test(note.subtype) && !note.hidden).length,
  };
}

// ---- Líneas ----
// Exponentes, subíndices y llamadas de nota tienen otra línea base, pero son
// parte de su línea: con letras de distinto tamaño se admite más diferencia.
function sameLine(line, run) {
  const small = Math.min(line.size, run.size), big = Math.max(line.size, run.size);
  const distance = Math.abs(line.base - run.base);
  return distance <= Math.max(1.5, small * 0.35) || (small < big * 0.85 && distance <= big * 0.55 && Math.min(line.bottom, run.bottom) - Math.max(line.top, run.top) > small * 0.4);
}
export function groupLines(runs) {
  const lines = [];
  for (const run of [...runs].sort((a, b) => a.base - b.base || a.left - b.left)) {
    let target = null;
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 8; i--) {
      if (sameLine(lines[i], run) && (!target || Math.abs(lines[i].base - run.base) < Math.abs(target.base - run.base))) target = lines[i];
    }
    if (!target) lines.push((target = { runs: [], size: 0 }));
    target.runs.push(run);
    // La letra grande manda: es la que fija la línea base.
    if (run.size > target.size * 1.02) Object.assign(target, { size: run.size, base: run.base, top: run.top, bottom: run.bottom });
  }
  return lines.map(finishLine).filter(Boolean).sort((a, b) => a.base - b.base || a.left - b.left);
}
const sameLook = (a, b) => a.bold === b.bold && a.italic === b.italic && a.mono === b.mono && a.link === b.link;
const plainLook = (span) => !span.bold && !span.italic && !span.mono && !span.link;
const plainSpan = (text) => ({ text, bold: false, italic: false, mono: false, link: "" });
function finishLine({ runs, base }) {
  const total = chars(runs) || 1;
  const rtl = chars(runs.filter((run) => run.rtl)) > total / 2;
  const ordered = [...runs].sort((a, b) => (rtl ? b.right - a.right : a.left - b.left));
  const count = new Map();
  for (const run of ordered) {
    const size = Math.round(run.size * 2) / 2;
    count.set(size, (count.get(size) || 0) + run.text.trim().length);
  }
  const size = [...count].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
  const spans = [];
  let end = null, before = null;
  for (const run of ordered) {
    let text = run.text;
    if (before && run.size < size * 0.85 && Math.abs(run.base - base) > size * 0.1) text = shifted(text, run.base < base ? SUPERSCRIPT : SUBSCRIPT);
    const gap = end === null ? 0 : rtl ? end - run.right : run.left - end;
    const last = spans.at(-1);
    if (last && !/\s$/.test(last.text) && !/^\s/.test(text) && gap > Math.min(before.size, run.size) * 0.17 && !(/^[,.;:!?)\]}»”]/.test(text) && gap < run.size * 0.35)) last.text += " ";
    const look = { bold: run.bold, italic: run.italic, mono: run.mono, link: run.link };
    if (last && sameLook(last, look)) last.text += text;
    else spans.push({ text, ...look });
    end = end === null ? (rtl ? run.left : run.right) : rtl ? Math.min(end, run.left) : Math.max(end, run.right);
    before = run;
  }
  const clean = tidySpans(spans);
  const text = textOf(clean);
  if (!text) return null;
  const main = union(ordered.filter((run) => run.size >= size * 0.85));
  return {
    ...union(ordered), top: main.top, bottom: main.bottom, text, spans: clean, runs: ordered, size, base,
    bold: chars(ordered.filter((run) => run.bold)) / total > 0.85,
    mono: chars(ordered.filter((run) => run.mono)) / total > 0.85,
  };
}
const textOf = (spans) => spans.map((span) => span.text).join("");
// Espacios simples, nunca dentro del borde de una marca («** negrita**») ni en
// los extremos de la línea.
function tidySpans(spans) {
  const out = [];
  const space = () => {
    const last = out.at(-1);
    if (!last || /\s$/.test(last.text)) return;
    if (plainLook(last)) last.text += " ";
    else out.push(plainSpan(" "));
  };
  for (const span of spans) {
    const text = span.text.replace(/ {2,}/g, " ");
    const inner = text.trim();
    if (text.startsWith(" ") || !inner) space();
    if (!inner) continue;
    const last = out.at(-1);
    if (last && sameLook(last, span)) last.text += inner;
    else out.push({ ...span, text: inner });
    if (text.endsWith(" ")) space();
  }
  if (out.length && !(out.at(-1).text = out.at(-1).text.trimEnd())) out.pop();
  return out;
}
export function bodySizeOf(pages) {
  const count = new Map();
  for (const { runs } of pages)
    for (const run of runs) {
      const size = Math.round(run.size * 2) / 2;
      count.set(size, (count.get(size) || 0) + run.text.trim().length);
    }
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] || 11;
}

// ---- 2. Cabeceras, pies y números de página ----
const ROMAN = { i: 1, v: 5, x: 10, l: 50, c: 100 };
const roman = (text) => [...text.toLowerCase()].reduce((sum, char, i, all) => sum + (ROMAN[char] < (ROMAN[all[i + 1]] || 0) ? -ROMAN[char] : ROMAN[char]), 0);
const PAGE_NUMBER = /^[^\p{L}\p{N}]*(?:(?:p[áa]g(?:ina)?|page|p)\.?\s*)?(\d{1,4}|[ivxlc]{1,7})(?:\s*(?:de|of|\/)\s*\d{1,5})?[^\p{L}\p{N}]*$/iu;
// Devuelve, por página, los trozos que sobran. Una línea solo sobra si:
//   · está en el margen de arriba o de abajo y separada del texto,
//   · se repite en el mismo sitio en varias páginas y, si cambia algún número,
//     ese número avanza igual que las páginas (es el de página).
// Así no desaparece un «Ejercicio 3» ni la primera fila de una tabla.
export function repeatedLines(pages, body) {
  const drop = pages.map(() => new Set());
  if (pages.length < 2) return drop;
  const groups = new Map();
  const edges = pages.map((page, index) => {
    const lines = groupLines(page.runs.filter((run) => !run.angle));
    const edge = { top: [], bottom: [], lines };
    for (const line of lines) {
      const where = line.bottom < page.height * 0.16 ? "top" : line.top > page.height * 0.84 ? "bottom" : "";
      if (!where || line.text.length > 160) continue;
      const number = line.text.match(PAGE_NUMBER)?.[1];
      const numbers = number ? [/\d/.test(number) ? Number(number) : roman(number)] : (line.text.match(/\d+/g) || []).map(Number);
      const entry = { index, line, numbers, repeated: false };
      edge[where].push(entry);
      const height = Math.round((where === "top" ? line.base : page.height - line.base) / 6);
      const name = number ? "#" : line.text.toLowerCase().replace(/\d+/g, "#");
      // Se mira también la altura vecina: un punto de diferencia no separa.
      const id = [height, height - 1, height + 1].map((h) => `${where}|${h}|${name}`).find((k) => groups.has(k)) || `${where}|${height}|${name}`;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(entry);
    }
    return edge;
  });
  for (const entries of groups.values()) {
    const seen = new Set(entries.map((entry) => entry.index)).size;
    if (seen < 2 || (seen < 3 && pages.length > 3)) continue;
    const changing = entries[0].numbers.map((_, k) => k).filter((k) => entries.some((entry) => entry.numbers[k] !== entries[0].numbers[k]));
    const isNumber = PAGE_NUMBER.test(entries[0].line.text);
    if (changing.length || isNumber) {
      if (changing.length !== 1) continue;
      const offsets = new Map();
      for (const entry of entries) {
        const offset = entry.numbers[changing[0]] - pages[entry.index].number;
        offsets.set(offset, (offsets.get(offset) || 0) + 1);
      }
      if (Math.max(...offsets.values()) < Math.max(2, entries.length * 0.6)) continue;
      // «Capítulo 3» en la página 3, en grande o en negrita, es un título.
      if (!isNumber && entries.some((entry) => entry.line.size > body * 1.05 || entry.line.bold) && !/p[áa]g|page|\d+\s*(de|of|\/)\s*\d+/i.test(entries[0].line.text)) continue;
      // Un título grande repetido en unas pocas páginas (diapositivas) se queda.
    } else if ((seen < 3 || seen < pages.length * 0.4) && entries.some((entry) => entry.line.size > body * 1.1)) continue;
    for (const entry of entries) entry.repeated = true;
  }
  edges.forEach((edge, index) => {
    for (const where of ["top", "bottom"]) {
      const order = where === "top" ? edge.lines : [...edge.lines].reverse();
      const repeated = new Set(edge[where].filter((entry) => entry.repeated).map((entry) => entry.line));
      const outer = order.slice(0, order.findIndex((line) => !repeated.has(line)) >>> 0);
      const last = outer.at(-1), next = order[outer.length];
      if (!last) continue;
      const gap = next ? (where === "top" ? next.top - last.bottom : last.top - next.bottom) : Infinity;
      if (gap < body * 0.45) continue;
      for (const line of outer) for (const run of line.runs) drop[index].add(run.id);
    }
  });
  return drop;
}

// ---- 3. Tablas, dibujos y fórmulas ----
function steps(values, tolerance) {
  const groups = [];
  for (const value of [...values].sort((a, b) => a - b)) {
    if (groups.length && value - groups.at(-1).at(-1) <= tolerance) groups.at(-1).push(value);
    else groups.push([value]);
  }
  return groups.map((group) => group.reduce((sum, value) => sum + value, 0) / group.length);
}
const total = (texts) => texts.reduce((sum, item) => sum + item.text.length, 0);
const isProse = (lines) => total(lines.filter((line) => line.text.split(/\s+/).filter((word) => /\p{L}{2,}/u.test(word)).length >= 4)) > total(lines) * 0.45;
function cellNode(lines, right, header, span = 1) {
  const paragraphs = [];
  let last = null;
  for (const line of lines) {
    // Dentro de una celda, una línea que llega al borde sigue en la siguiente.
    if (last && Math.abs(last.size - line.size) < 1 && !endsEarly(last, line, right)) paragraphs.push(joinSpans(paragraphs.pop(), line.spans));
    else paragraphs.push(line.spans);
    last = line;
  }
  return {
    type: header ? "tableHeader" : "tableCell",
    ...(span > 1 ? { attrs: { colspan: span, rowspan: 1, colwidth: null } } : {}),
    content: paragraphs.length ? paragraphs.map((spans) => ({ type: "paragraph", content: inlineNodes(header ? spans.map((item) => ({ ...item, bold: false })) : spans) })) : [{ type: "paragraph" }],
  };
}
const allBold = (cells) => cells.every((cell) => cell.runs.every((run) => run.bold));
// Tablas con bordes dibujados: las líneas forman una rejilla con texto en
// varias filas y columnas. Las celdas unidas en horizontal se respetan.
export function borderedTables(runs, shapes) {
  if (shapes.rows.length < 3 || shapes.columns.length < 2 || shapes.rows.length + shapes.columns.length > 12000) return [];
  const lines = [...shapes.rows.map((row) => ({ ...box(row.left, row.y - 0.5, row.right, row.y + 0.5), row: true })), ...shapes.columns.map((column) => box(column.x - 0.5, column.top, column.x + 0.5, column.bottom))];
  const tables = [];
  for (const group of cluster(lines, 2)) {
    const zone = union(group);
    const rows = group.filter((line) => line.row), columns = group.filter((line) => !line.row);
    if (rows.length < 3 || columns.length < 2 || zone.width < 60 || zone.height < 20) continue;
    const ys = steps(rows.filter((line) => line.width >= Math.min(zone.width * 0.12, 30)).map(middle), 3.5);
    const xs = steps(columns.map(center), 3.5);
    // Rejilla abierta por los lados: el borde es el final de las líneas.
    if (xs[0] - zone.left > 12) xs.unshift(zone.left);
    if (zone.right - xs.at(-1) > 12) xs.push(zone.right);
    if (xs.length < 3 || ys.length < 3 || xs.length > 26 || ys.length > 160) continue;
    const inside = runs.filter((run) => !run.angle && centerIn(run, grow(zone, 1)));
    if (inside.some((run) => run.left < zone.left - 6 || run.right > zone.right + 6)) continue;
    const place = (value, edges) => Math.max(0, Math.min(edges.length - 2, edges.findLastIndex((edge) => edge <= value + 0.5)));
    // ¿Hay un borde vertical a la izquierda de la columna c a esta altura?
    const wall = (c, y) => columns.some((line) => Math.abs(center(line) - xs[c]) <= 4 && line.top <= y && line.bottom >= y);
    const grid = ys.slice(1).map((bottom, r) => {
      const cells = [];
      for (let c = 0; c < xs.length - 1; c++) {
        if (cells.length && !wall(c, (ys[r] + bottom) / 2)) cells.at(-1).span++;
        else cells.push({ from: c, span: 1, runs: [] });
      }
      return cells;
    });
    for (const run of inside) {
      const c = place(run.left + Math.min(run.width / 2, 6), xs);
      grid[place(middle(run), ys)].findLast((cell) => cell.from <= c).runs.push(run);
    }
    const filled = grid.filter((row) => row.some((cell) => cell.runs.length));
    // Un gráfico con cuadrícula o un recuadro de texto no son tablas.
    if (filled.length < 2 || filled.length < grid.length * 0.3 || filled.filter((row) => row.filter((cell) => cell.runs.length).length >= 2).length < Math.max(2, filled.length * 0.5)) continue;
    const top = box(zone.left, ys[0], zone.right, ys[1]);
    const first = filled[0].filter((cell) => cell.runs.length);
    const shaded = filled[0] === grid[0] && shapes.fills.reduce((sum, fill) => sum + (fill.height < top.height * 1.6 ? overlap(fill, top) : 0), 0) > area(top) * 0.6 && !shapes.fills.some((fill) => fill.top > ys[1] - 2 && fill.width > zone.width * 0.5 && touches(fill, zone));
    const header = first.length > 1 && (shaded || (allBold(first) && !allBold(filled[1])));
    const content = filled.map((cells, r) => ({ type: "tableRow", content: cells.map((cell) => cellNode(groupLines(cell.runs), xs[cell.from + cell.span] - 3, header && r === 0, cell.span)) }));
    tables.push({ kind: "table", ...zone, runs: inside, node: { type: "table", content }, columns: xs.length - 1, header });
  }
  return tables;
}
// Sin bordes solo se acepta lo inequívoco: varias filas con las mismas columnas
// bien separadas y alineadas, y celdas cortas.
export function borderlessTables(lines, body) {
  const tables = [];
  const rowsOf = lines.map((line) => {
    const cells = [];
    for (const run of line.runs) {
      const last = cells.at(-1);
      if (last && run.left - last.right < body * 1.4) {
        last.runs.push(run);
        last.right = Math.max(last.right, run.right);
      } else cells.push({ left: run.left, right: run.right, runs: [run] });
    }
    return cells;
  });
  const plain = (cell) => cell.runs.map((run) => run.text).join(" ").trim();
  for (let i = 0; i < lines.length; i++) {
    const count = rowsOf[i].length;
    if (count < 2 || count > 12) continue;
    let j = i + 1;
    while (j < lines.length && rowsOf[j].length === count && lines[j].top - lines[j - 1].bottom < body * 1.6 && Math.abs(lines[j].size - lines[i].size) < 1.5) j++;
    const rows = rowsOf.slice(i, j);
    if (rows.length < (count === 2 ? 4 : 3)) continue;
    const columns = rows[0].map((_, c) => rows.map((row) => row[c]));
    const apart = columns.every((cells, c) => !c || Math.min(...cells.map((cell) => cell.left)) - Math.max(...columns[c - 1].map((cell) => cell.right)) >= body * 0.9);
    const even = (values) => Math.max(...values) - Math.min(...values) < 4;
    const aligned = columns.every((cells) => even(cells.map((cell) => cell.left)) || even(cells.map((cell) => cell.right)) || even(cells.map(center)));
    const texts = rows.flat().map(plain);
    const short = texts.reduce((sum, text) => sum + text.length, 0) / texts.length < 26;
    const markers = rows.every((row) => /^([•●○▪■\-–*]|\(?[\p{L}\d]{1,3}[.)])$/u.test(plain(row[0])));
    if (!apart || !aligned || !short || markers || texts.some((text) => LEADERS.test(text))) continue;
    const header = allBold(rows[0]) && !allBold(rows[1]);
    const content = rows.map((row, r) => ({ type: "tableRow", content: row.map((cell) => cellNode(groupLines(cell.runs), Infinity, header && r === 0)) }));
    tables.push({ kind: "table", ...union(lines.slice(i, j)), lines: new Set(lines.slice(i, j)), node: { type: "table", content }, columns: count, header });
    i = j - 1;
  }
  return tables;
}
// Diagramas y gráficos: grupos de trazos con poco texto. Si lo dibujado son
// recuadros o fondos con el texto dentro, es decoración: se queda el texto.
// Un diseño a toda página con mucho texto tampoco se cambia por una foto;
// `out.skipped` cuenta los que se dejan sin dibujo, para avisar.
export function drawings(runs, shapes, tables, page, body) {
  const out = Object.assign([], { skipped: 0 });
  const flat = runs.filter((run) => !run.angle);
  const decoration = (shape) => shape.width > page.width * 0.3 && shape.height > 20 && isProse(groupLines(flat.filter((run) => centerIn(run, shape))));
  const loose = shapes.shapes.filter((shape) => !tables.some((table) => overlap(shape, table) > area(shape) * 0.5) && !shapes.images.some((image) => overlap(shape, image) > area(shape) * 0.7) && !(shape.segments <= 8 && decoration(shape)));
  // Los ejes de un gráfico son líneas rectas: cuentan para su tamaño.
  const lines = [...shapes.rows.map((row) => box(row.left, row.y, row.right, row.y)), ...shapes.columns.map((column) => box(column.x, column.top, column.x, column.bottom))].filter((line) => line.width < page.width * 0.8 && !tables.some((table) => touches(line, table, 2)));
  for (const group of cluster(loose, 7)) {
    let zone = union(group);
    if (zone.width < 24 || zone.height < 18) continue;
    for (const line of lines) if (touches(line, zone, 5)) zone = union([zone, line]);
    const inside = runs.filter((run) => centerIn(run, grow(zone, 3)));
    const text = groupLines(inside.filter((run) => !run.angle));
    const segments = group.reduce((sum, shape) => sum + shape.segments, 0);
    const drawn = group.filter((shape) => !shape.plain);
    if (inside.length) {
      const boxes = group.filter((shape) => shape.plain && shape.width > body && shape.height > body * 0.7);
      const holders = boxes.filter((shape) => inside.some((run) => centerIn(run, shape))).length;
      if (group.length <= 2 || (drawn.length < 3 && holders >= boxes.length / 2)) continue;
      if (isProse(text) || (area(zone) > page.width * page.height * 0.5 && chars(inside) > 300) || (chars(inside) > 300 && chars(inside) > segments * 4)) {
        if (drawn.length > 2) out.skipped++;
        continue;
      }
    }
    if (!drawn.length && group.length < 4) continue;
    if (segments < 3) continue;
    // Las etiquetas que asoman por el borde se recortan enteras.
    zone = intersect(union([grow(zone, 3), ...inside]), box(0, 0, page.width, page.height));
    out.push({ kind: "drawing", ...zone, runs: inside, alt: text.map((line) => line.text).join(" ") || "Dibujo del PDF" });
  }
  return out;
}
const MATH_SIGN = /[∑∏∫∮√∂∇≤≥≠≈≡∈∉⊂⊃∪∩∀∃±×÷=+−^α-ωΓΔΘΛΞΠΣΦΨΩ]/gu;
const longWords = (text) => text.split(/\s+/).filter((word) => /^\p{L}{4,}[,.;:]?$/u.test(word)).length;
// Fórmulas de varios pisos (fracciones, sumatorios con límites): en líneas de
// texto no se entienden, así que entran como imagen. Las de una línea son texto.
export function formulas(runs, shapes, body) {
  const out = [];
  const used = new Set();
  const free = () => runs.filter((run) => !used.has(run) && !run.angle);
  const add = (zone, inside) => {
    // Lo que sigue en la misma fila sin un hueco grande es la misma fórmula.
    const rest = free();
    for (let grew = true; grew; ) {
      grew = false;
      for (const run of rest) {
        if (inside.includes(run) || middle(run) < zone.top || middle(run) > zone.bottom || run.left > zone.right + body * 2.2 || run.right < zone.left - body * 2.2) continue;
        inside.push(run);
        zone = union([zone, run]);
        grew = true;
      }
    }
    const text = groupLines(inside).map((line) => line.text).join(" ");
    if (longWords(text) > 3 || !(text.match(MATH_SIGN) || inside.some((run) => run.math) || !longWords(text))) return;
    for (const run of inside) used.add(run);
    out.push({ kind: "formula", ...grow(zone, 3), runs: inside, alt: text });
  };
  for (const bar of shapes.rows) {
    const width = bar.right - bar.left;
    if (width < 6 || width > body * 22) continue;
    const near = free().filter((run) => run.left >= bar.left - 3 && run.right <= bar.right + 3);
    const over = near.filter((run) => bar.y - run.base >= -1 && bar.y - run.base < body * 1.3);
    const under = near.filter((run) => run.base > bar.y && Math.abs(run.top - bar.y) < body * 0.9);
    // En un subrayado, el texto de abajo no queda centrado bajo la raya.
    const centered = (group) => group.length && Math.abs(center(union(group)) - (bar.left + bar.right) / 2) < Math.max(3, width * 0.12);
    if (centered(over) && centered(under)) add(union([...over, ...under]), [...over, ...under]);
  }
  let band = [];
  const flush = () => {
    const inside = band.flatMap((line) => line.runs);
    const text = band.map((line) => line.text).join(" ");
    const signs = Math.max(inside.filter((run) => run.math).length, (text.match(MATH_SIGN) || []).length);
    if (band.length > 1 && band.length < 9 && signs >= 3 && !longWords(text) && inside.some((run) => run.size < body * 0.85 || run.size > body * 1.2)) add(union(band), inside);
    band = [];
  };
  for (const line of groupLines(free())) {
    if (band.length && line.top - union(band).bottom > body * 0.3) flush();
    band.push(line);
  }
  flush();
  return out;
}

// ---- 4. Orden de lectura ----
// Busca un pasillo vertical con texto corrido a los dos lados.
function findGutter(lines, body) {
  const zone = union(lines);
  if (zone.width < body * 24) return null;
  const pieces = lines.map((line) => {
    const out = [];
    for (const run of [...line.runs].sort((a, b) => a.left - b.left)) {
      const last = out.at(-1);
      if (last && run.left - last.right < Math.max(6, body * 0.75)) {
        last.right = Math.max(last.right, run.right);
        last.length += run.text.length;
      } else out.push({ left: run.left, right: run.right, length: run.text.length, top: line.top, bottom: line.bottom });
    }
    return out;
  });
  let best = null;
  for (let x = zone.left + zone.width * 0.18; x <= zone.left + zone.width * 0.82; x += 3) {
    const left = [], right = [];
    for (const line of pieces) {
      if (line.some((piece) => piece.left < x && piece.right > x)) continue;
      for (const piece of line) (piece.right <= x ? left : right).push(piece);
    }
    if (left.length < 3 || right.length < 3) continue;
    const a = union(left), b = union(right);
    if (b.left - a.right < Math.max(6, body * 0.7)) continue;
    const together = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (together < Math.max(body * 3, (Math.max(a.bottom, b.bottom) - Math.min(a.top, b.top)) * 0.25)) continue;
    // Texto corrido a los dos lados, no una tabla ni una lista de datos.
    const prose = (side, width) => median(side.map((piece) => piece.length), 0) >= 14 && median(side.map((piece) => piece.right - piece.left), 0) > width * 0.45;
    if (!prose(left, a.width) || !prose(right, b.width)) continue;
    const score = left.length + right.length;
    if (!best || score > best.score) best = { score, x: (a.right + b.left) / 2 };
  }
  return best?.x ?? null;
}
// Las líneas que cruzan el pasillo (títulos, resúmenes, figuras anchas) parten
// la página en franjas; dentro de cada franja se lee una columna entera y luego
// la otra. Se repite dentro de cada columna, así que valen también tres.
export function splitColumns(runs, visuals, body, depth = 0) {
  if (!runs.length && !visuals.length) return [];
  const lines = groupLines(runs);
  const x = depth < 3 && lines.length >= 5 ? findGutter(lines, body) : null;
  if (x === null) return [{ runs, visuals }];
  const across = (item) => item.left < x - 4 && item.right > x + 4;
  const bars = [...lines.filter((line) => line.runs.some(across)).map((line) => ({ at: middle(line), runs: line.runs })), ...visuals.filter(across).map((visual) => ({ at: middle(visual), visual }))].sort((a, b) => a.at - b.at);
  const taken = new Set(bars.flatMap((bar) => bar.runs || [bar.visual]));
  // Cada trozo va a la franja que le toca por su centro: ninguno se queda fuera.
  const bands = Array.from({ length: bars.length + 1 }, () => ({ runs: [[], []], visuals: [[], []] }));
  const put = (item, kind) => bands[bars.findLastIndex((bar) => bar.at <= middle(item)) + 1][kind][center(item) < x ? 0 : 1].push(item);
  for (const run of runs) if (!taken.has(run)) put(run, "runs");
  for (const visual of visuals) if (!taken.has(visual)) put(visual, "visuals");
  const out = [];
  bands.forEach((band, index) => {
    for (const side of [0, 1]) out.push(...splitColumns(band.runs[side], band.visuals[side], body, depth + 1).map((section) => ({ ...section, column: true })));
    const bar = bars[index];
    if (!bar) return;
    // Varias líneas a lo ancho seguidas forman una sola sección.
    if (!out.at(-1)?.wide) out.push({ runs: [], visuals: [], wide: true, column: true });
    if (bar.visual) out.at(-1).visuals.push(bar.visual);
    else out.at(-1).runs.push(...bar.runs);
  });
  return out;
}

// ---- 5. Bloques ----
export function inlineNodes(spans) {
  const out = [];
  for (const { text, bold, italic, mono, link } of spans) {
    const href = link ? safeLink(link) : "";
    // En el editor, el código no admite otras marcas.
    const marks = [...(bold ? [{ type: "bold" }] : []), ...(italic ? [{ type: "italic" }] : []), ...(mono && !bold && !italic && !href ? [{ type: "code" }] : []), ...(href ? [{ type: "link", attrs: { href } }] : [])];
    text.split("\n").forEach((part, index) => {
      if (index) out.push({ type: "hardBreak" });
      if (part) out.push(marks.length ? { type: "text", text: part, marks } : { type: "text", text: part });
    });
  }
  return out;
}
const CUT_WORD = /\p{L}[-­‐]$/u;
// Une una línea con la siguiente. `hyphenated` son las palabras que el propio
// PDF escribe con guion en mitad de una línea: esas lo conservan.
export function joinSpans(before, after, { hyphenated = null, lineBreak = false } = {}) {
  const a = before.map((item) => ({ ...item })), b = after.map((item) => ({ ...item }));
  if (!a.length || !b.length) return [...a, ...b];
  const last = a.at(-1), first = b[0];
  const head = textOf(b).match(/^[\p{L}\p{N}]+/u)?.[0] || "";
  const tail = textOf(a).match(/\S+$/)?.[0] || "";
  let glue = " ";
  if (lineBreak) glue = "\n";
  else if (tail.endsWith("­") && head) {
    last.text = last.text.slice(0, -1);
    glue = "";
  } else if (/[\p{L}\p{N}][-‐‑]$/u.test(tail) && head) {
    glue = "";
    const word = tail.match(/\p{L}{2,}[-‐]$/u)?.[0];
    if (word && /^\p{Ll}/u.test(head) && !/[/@_]|\.\p{L}/u.test(tail) && !hyphenated?.has(`${word.slice(0, -1)}-${head}`.toLowerCase())) last.text = last.text.slice(0, -1);
  } else if (last.link && last.link === first.link && /^(https?:|www\.)/i.test(tail)) glue = "";
  if (sameLook(last, first)) {
    last.text += glue + first.text;
    b.shift();
  } else if (plainLook(last)) last.text += glue;
  else if (glue && plainLook(first)) first.text = glue + first.text;
  else if (glue) b.unshift(plainSpan(glue));
  return [...a.filter((item) => item.text), ...b];
}
function cutStart(spans, count) {
  const out = [];
  for (const item of spans) {
    if (item.text.length > count) out.push({ ...item, text: item.text.slice(count) });
    count = Math.max(0, count - item.text.length);
  }
  return tidySpans(out);
}
const LEADERS = /(\.\s?){5,}|…{2,}|_{6,}/;
const ENDS = /[.!?:…»”")]\s*$/;
const BULLET = /^([•●○▪▫◦‣⁃∙◆■□▸►❖➢➤✓✔]|[-–*](?= ))\s*(?=\S)/u;
const NUMBER = /^(\d{1,3})[.)]\s+(?=\S)/;
const LETTER = /^\(?(\p{L}|[ivx]{2,4}|\d{1,2})\)\s/u;
// Un salto de línea es querido (dirección, verso, línea de índice) si la
// primera palabra de la siguiente habría cabido.
function endsEarly(line, next, right) {
  const first = next.text.split(/\s/)[0].length;
  return line.right + (next.width * (first + 1)) / Math.max(first, next.text.length) < right - line.size * 0.5;
}
function headingLevel(line, body) {
  const ratio = line.size / body;
  if (line.text.length > 200 || !/\p{L}{2}/u.test(line.text) || BULLET.test(line.text) || LEADERS.test(line.text)) return 0;
  // Proporciones de la hoja del editor: 22, 16 y 13 sobre 11.
  if (ratio >= 1.6) return 1;
  if (ratio >= 1.28) return 2;
  if (ratio >= 1.13) return 3;
  return line.bold && ratio >= 0.95 && line.text.length <= 110 && !/[,;.]$/.test(line.text) ? 3 : 0;
}
// La letra capital de un capítulo va con la primera línea, no con la tercera.
function settleDropCaps(runs, body) {
  for (const cap of runs) {
    if (cap.size < body * 1.8 || !/^\p{Lu}$/u.test(cap.text.trim())) continue;
    const beside = runs.filter((run) => run !== cap && Math.abs(run.size - body) < body * 0.2 && run.left >= cap.right - 2 && run.left < cap.right + body * 2 && run.base > cap.top && run.base <= cap.base + body * 0.4);
    if (new Set(beside.map((run) => Math.round(run.base))).size < 2) continue;
    const first = beside.reduce((a, b) => (b.base < a.base ? b : a));
    Object.assign(cap, { text: cap.text.trim(), base: first.base, size: first.size, top: first.top, bottom: first.bottom, right: first.left, bold: first.bold });
  }
}
const listNode = (list) => ({
  type: list.ordered ? "orderedList" : "bulletList",
  ...(list.ordered ? { attrs: { start: list.start, type: null } } : {}),
  content: list.items.map((item) => ({ type: "listItem", content: [{ type: "paragraph", content: inlineNodes(item.spans) }, ...item.lists.map(listNode)] })),
});
const deepest = (list) => {
  const path = [list];
  while (path.at(-1).items.at(-1).lists.length) path.push(path.at(-1).items.at(-1).lists.at(-1));
  return path;
};
function buildBlocks(section, { body, page, hyphenated, visualNode }) {
  settleDropCaps(section.runs, body);
  const every = groupLines(section.runs);
  const tables = borderlessTables(every, body);
  const lines = every.filter((line) => !tables.some((table) => table.lines.has(line)));
  // Viñetas dibujadas: un punto suelto justo a la izquierda de la línea.
  for (const line of lines) line.dot = page.shapes.dots.find((dot) => middle(dot) > line.top && middle(dot) < line.bottom && line.left - dot.right > 1 && line.left - dot.right < line.size * 2.2);
  const visuals = [...section.visuals, ...tables];
  const usual = lines.filter((line) => Math.abs(line.size - body) < body * 0.25 && line.text.length > 12);
  const edges = usual.length || lines.length ? union(usual.length ? usual : lines) : box(page.width * 0.12, 0, page.width * 0.88, 0);
  const pitch = median(lines.slice(1).map((line, i) => line.base - lines[i].base).filter((step) => step > body * 0.8 && step < body * 2.6), body * 1.3);
  const alignOf = (line) => {
    const left = line.left - edges.left, right = edges.right - line.right;
    if (edges.width < body * 14 || line.width > edges.width * 0.86) return null;
    if (left > 14 && right > 14 && Math.abs(left - right) < Math.max(6, edges.width * 0.03)) return "center";
    return left > edges.width * 0.4 && right < 8 ? "right" : null;
  };
  // Al lado de una imagen la línea acaba donde empieza la imagen.
  const rightOf = (line) => Math.min(edges.right, ...visuals.filter((visual) => visual.left > line.right - 2 && visual.top < line.bottom && visual.bottom > line.top).map((visual) => visual.left));

  const blocks = [];
  let open = null; // bloque que se está formando: párrafo, título, lista o código
  const close = () => {
    if (!open) return;
    const { type, spans } = open;
    if (type === "heading") {
      const long = textOf(spans).length > 220;
      blocks.push({ node: { type: long ? "paragraph" : "heading", attrs: { textAlign: open.align, ...(long ? {} : { level: open.level }) }, content: inlineNodes(long ? spans : spans.map((item) => ({ ...item, bold: false }))) } });
    } else if (type === "code") {
      const left = union(open.lines).left;
      const char = median(open.lines.map((line) => line.width / line.text.length), 6);
      blocks.push({ node: { type: "codeBlock", content: [{ type: "text", text: open.lines.map((line) => " ".repeat(Math.max(0, Math.round((line.left - left) / char))) + line.text).join("\n") }] } });
    } else if (type === "list") blocks.push({ node: listNode(open), list: open });
    else {
      const full = textOf(spans);
      blocks.push({
        node: { type: "paragraph", ...(open.align ? { attrs: { textAlign: open.align } } : {}), content: inlineNodes(spans) },
        paragraph: { spans, align: open.align, small: open.size < body * 0.9, indented: open.indented, ends: ENDS.test(full), full: open.last.right > edges.right - Math.max(body * 4, edges.width * 0.2), cut: CUT_WORD.test(full), lower: /^[^\p{L}]*\p{Ll}/u.test(full) && !LETTER.test(full) },
      });
    }
    open = null;
  };

  const stream = [...lines.map((line) => ({ at: line.base - line.size * 0.35, line })), ...visuals.map((visual) => ({ at: Math.min(middle(visual), visual.top + body), visual }))].sort((a, b) => a.at - b.at);
  stream.forEach(({ line, visual }, index) => {
    if (visual) {
      close();
      blocks.push(visual.kind === "table" ? { node: visual.node, table: visual } : { node: visualNode(visual, edges) });
      return;
    }
    const previous = stream[index - 1]?.line, next = stream[index + 1]?.line;
    const step = previous ? line.base - previous.base : Infinity;
    const after = next ? next.base - line.base : Infinity;
    const align = alignOf(line);
    const follows = step < Math.max(pitch, line.size * 1.15) * 1.35;

    if (line.mono && (open?.type === "code" ? step < pitch * 2.6 : next?.mono && after < pitch * 1.8)) {
      if (open?.type !== "code") {
        close();
        open = { type: "code", lines: [] };
      }
      open.lines.push(line);
      return;
    }

    let level = line.dot ? 0 : headingLevel(line, body);
    if (level === 3 && line.size < body * 1.13) {
      // Del tamaño del texto y en negrita: solo es un título si va suelto.
      const before = !previous || step > pitch * 1.25 || previous.size > body * 1.13;
      const alone = before && (!next || !next.bold || after > pitch * 1.25);
      const goesOn = open?.type === "heading" && open.level === 3 && follows && previous?.bold;
      if (!alone && !goesOn) level = 0;
    }
    if (level) {
      const joins = open?.type === "heading" && open.level === level && step < line.size * 1.75 && !/^\d+(\.\d+)*\.?\s/.test(line.text) && (open.align === align || !endsEarly(previous, line, edges.right));
      if (joins) open.spans = joinSpans(open.spans, line.spans, { hyphenated });
      else {
        close();
        open = { type: "heading", level, align, spans: line.spans };
      }
      return;
    }
    if (open?.type === "heading" || open?.type === "code") close();

    // «…en la página ⏎ 5. Además» no empieza una lista: la frase sigue abierta.
    const broken = open?.type === "paragraph" && follows && !ENDS.test(textOf(open.spans));
    const bullet = line.dot ? [""] : line.text.match(BULLET);
    const number = bullet ? null : line.text.match(NUMBER);
    const dash = !line.dot && /^[-–*]/.test(line.text);
    const isItem = number ? !(broken && number[1] !== "1") : bullet && (!dash || open?.type === "list" || (!broken && (/^[-–*] /.test(next?.text || "") || line.left > edges.left + body * 0.6)));
    if (isItem) {
      const mark = line.dot ? line.dot.left : line.left;
      const ordered = Boolean(number), start = ordered ? Number(number[1]) : 1;
      const entry = { spans: cutStart(line.spans, (bullet || number)[0].length), mark, lists: [] };
      if (open?.type === "list" && step < pitch * 3) {
        const path = deepest(open);
        // El número lo pone la lista: solo se junta si es el que toca.
        const home = path.findLast((list) => list.ordered === ordered && Math.abs(list.items[0].mark - mark) < body * 0.8 && (!ordered || start === list.start + list.items.length));
        if (home) return void home.items.push(entry);
        const above = path.findLast((list) => list.items[0].mark < mark - body * 0.6);
        if (above) return void above.items.at(-1).lists.push({ ordered, start, items: [entry] });
      }
      close();
      open = { type: "list", ordered, start, items: [entry] };
      return;
    }
    if (open?.type === "list") {
      const entry = deepest(open).at(-1).items.at(-1);
      if (follows && (line.left > entry.mark + body * 0.35 || (line.left > entry.mark - 2 && !ENDS.test(textOf(entry.spans)) && !endsEarly(previous, line, rightOf(previous))))) {
        entry.spans = joinSpans(entry.spans, line.spans, { hyphenated });
        return;
      }
      close();
    }

    const indented = !align && line.left > edges.left + body * 0.8;
    if (open) {
      const before = textOf(open.spans);
      const cut = CUT_WORD.test(before);
      const early = !cut && endsEarly(open.last, line, rightOf(open.last));
      const shift = line.left - open.last.left;
      const same = follows && (cut || (open.align === align && Math.abs(open.size - line.size) <= body * 0.12 && !LETTER.test(line.text) && !LEADERS.test(open.last.text) && !(ENDS.test(before) && (early || (indented && shift > body * 0.8)))));
      if (same) {
        open.spans = joinSpans(open.spans, line.spans, { hyphenated, lineBreak: early });
        open.last = line;
        return;
      }
      close();
    }
    open = { type: "paragraph", spans: line.spans, align, indented, size: line.size, last: line };
  });
  close();
  return blocks;
}

// ---- 6. Unir columnas y páginas ----
function mergeGroups(groups, hyphenated) {
  const out = [];
  for (const group of groups) {
    group.forEach((block, index) => {
      if (index) return void out.push(block);
      const last = out.at(-1);
      // Una nota al pie no corta el párrafo que sigue en la página siguiente.
      let back = out.length - 1;
      while (back > 0 && back > out.length - 8 && out[back].paragraph?.small && !block.paragraph?.small) back--;
      const before = out[back]?.paragraph, now = block.paragraph;
      if (before && now && !before.align && !now.align && before.small === now.small && (before.cut || (!before.ends && (now.lower || (before.full && !now.indented))))) {
        const spans = joinSpans(before.spans, now.spans, { hyphenated });
        out[back].node.content = inlineNodes(spans);
        out[back].paragraph = { ...now, spans };
        return;
      }
      if (last?.list && block.list && last.list.ordered === block.list.ordered && (!block.list.ordered || block.list.start === last.list.start + last.list.items.length)) {
        last.list.items.push(...block.list.items);
        last.node = listNode(last.list);
        return;
      }
      if (last?.table && block.table && last.table.columns === block.table.columns) {
        const [first, ...rest] = block.node.content;
        const same = JSON.stringify(first) === JSON.stringify(last.node.content[0]);
        if (same || !block.table.header) {
          last.node.content.push(...(same ? rest : block.node.content));
          return;
        }
      }
      out.push(block);
    });
  }
  return out.map((block) => block.node);
}

// ---- Conversión ----
const KIND_COUNT = { image: "images", drawing: "drawings", formula: "formulas" };
// Trabaja con páginas ya leídas. `cut(página, zona)` devuelve el id de la imagen
// de una zona; `rest()` cede el hilo.
export async function convertPages(pages, { cut = null, rest = null } = {}) {
  const body = bodySizeOf(pages);
  const stats = { pages: pages.length, bodySize: body, headings: 0, lists: 0, tables: 0, images: 0, drawings: 0, formulas: 0, columnPages: 0, dropped: [] };
  const drop = repeatedLines(pages, body);
  await rest?.();
  const hyphenated = new Set();
  for (const page of pages) for (const run of page.runs) for (const word of run.text.match(/\p{L}{2,}-\p{L}{2,}/gu) || []) hyphenated.add(word.toLowerCase());
  const groups = [];
  const logos = new Map(); // imágenes repetidas en el margen: solo la primera vez
  for (const [index, page] of pages.entries()) {
    const { shapes } = page;
    stats.dropped.push(...groupLines(page.runs.filter((run) => drop[index].has(run.id))).map((line) => line.text));
    let runs = page.runs.filter((run) => !drop[index].has(run.id));
    const take = (visuals) => {
      const used = new Set(visuals.flatMap((visual) => visual.runs));
      if (used.size) runs = runs.filter((run) => !used.has(run));
      return visuals;
    };
    const tables = take(borderedTables(runs, shapes));
    const visuals = [...tables, ...take(drawings(runs, shapes, tables, page, body))];
    for (const image of shapes.images) {
      if (visuals.some((visual) => overlap(image, visual) > area(image) * 0.6)) continue;
      const inside = runs.filter((run) => centerIn(run, image));
      const text = groupLines(inside.filter((run) => !run.angle));
      // Un fondo con texto encima no es una ilustración; una foto con rótulos, sí.
      const cover = area(image) > page.width * page.height * 0.7;
      if (inside.length && (isProse(text) || chars(inside) > (cover ? 120 : 300))) continue;
      visuals.push(...take([{ kind: "image", ...image, runs: inside, alt: text.map((line) => line.text).join(" ") || `Imagen de la página ${page.number}` }]));
    }
    const shown = visuals.filter((visual) => {
      if (visual.kind === "table" || visual.runs.length || (visual.bottom > page.height * 0.16 && visual.top < page.height * 0.84)) return true;
      const place = [visual.left, visual.top, visual.width, visual.height].map((value) => Math.round(value / 6)).join();
      logos.set(place, (logos.get(place) || 0) + 1);
      return logos.get(place) === 1;
    });
    const sections = splitColumns(runs.filter((run) => !run.angle), shown, body);
    if (sections.some((section) => section.column)) stats.columnPages++;
    for (const section of sections) {
      const math = formulas(section.runs, shapes, body);
      const inFormula = new Set(math.flatMap((visual) => visual.runs));
      const all = [...section.visuals, ...math];
      for (const visual of all) if (visual.kind !== "table") stats[KIND_COUNT[visual.kind]]++;
      const visualNode = (visual, edges) => {
        const room = Math.max(edges.width, page.width * (section.column && !section.wide ? 0.3 : 0.6));
        const width = Math.round(Math.min(100, Math.max(6, (visual.width / room) * 100)));
        const left = visual.left - edges.left, right = edges.right - visual.right;
        return { type: "image", attrs: { image: cut?.(page, visual) || "", alt: visual.alt.slice(0, 1000), width, align: width > 82 || Math.abs(left - right) < 30 ? "center" : left < right ? "left" : "right" } };
      };
      groups.push(buildBlocks({ runs: section.runs.filter((run) => !inFormula.has(run)), visuals: all }, { body, page, hyphenated, visualNode }));
    }
    // Texto de lado (ejes, sellos, marcas de agua): al final de su página.
    const turned = new Map();
    for (const run of runs) if (run.angle) turned.set(run.angle, [...(turned.get(run.angle) || []), { ...run, ...run.turned }]);
    for (const group of turned.values()) groups.push(groupLines(group).map((line) => ({ node: { type: "paragraph", content: inlineNodes(line.spans) } })));
    await rest?.();
  }
  const content = mergeGroups(groups.filter((group) => group.length), hyphenated);
  for (const node of content) {
    if (node.type === "heading") stats.headings++;
    else if (node.type === "table") stats.tables++;
    else if (/List$/.test(node.type)) stats.lists++;
  }
  return { content, stats };
}

// Cede el hilo cada 12 ms de trabajo. setTimeout se frena a un segundo en una
// pestaña de fondo; un MessageChannel, no.
function breather(signal) {
  let since = performance.now();
  return async (force = false) => {
    if (signal?.aborted) throw new ConversionCancelledError();
    if (!force && performance.now() - since < 12) return;
    await new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        port1.close();
        resolve();
      };
      port2.postMessage(0);
    });
    since = performance.now();
    if (signal?.aborted) throw new ConversionCancelledError();
  };
}
// Recorta las zonas de una página dibujándola una sola vez.
async function browserCutter(pdf, page, zones) {
  const source = await pdf.getPage(page.number);
  const viewport = source.getViewport({ scale: Math.min(3, 1700 / Math.max(page.width, page.height * 0.7)), rotation: page.rotation });
  const { scale } = viewport;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  const blobs = [];
  try {
    await source.render({ canvasContext: context, viewport }).promise;
    for (const zone of zones) {
      const part = document.createElement("canvas");
      part.width = Math.max(1, Math.round(zone.width * scale));
      part.height = Math.max(1, Math.round(zone.height * scale));
      part.getContext("2d").drawImage(canvas, -Math.round(zone.left * scale), -Math.round(zone.top * scale));
      const photo = zone.kind === "image" && part.width * part.height > 90000;
      blobs.push(await new Promise((resolve) => part.toBlob(resolve, photo ? "image/jpeg" : "image/png", 0.9)));
      part.width = part.height = 0;
    }
  } finally {
    canvas.width = canvas.height = 0;
    source.cleanup();
  }
  return blobs;
}

export async function convertPdfToDocument(pdf, numbers, { signal = null, onProgress = null, renderRegion = null, extra = [], getPageOcr = null } = {}) {
  const rest = breather(signal);
  const pages = [];
  for (const [index, number] of numbers.entries()) {
    onProgress?.({ part: (index / numbers.length) * 0.7, message: `Leyendo la página ${index + 1} de ${numbers.length}…` });
    pages.push(await readPage(pdf, number, { getPageOcr }));
    await rest(true);
  }
  if (!pages.some((page) => page.runs.length)) throw new NoTextError();
  onProgress?.({ part: 0.72, message: "Ordenando el texto…" });
  await rest(true);
  const zones = new Map(); // página → zonas que recortar
  const byId = new Map();
  const cut = (page, zone) => {
    const id = randomId();
    if (!zones.has(page)) zones.set(page, []);
    zones.get(page).push({ ...zone, id });
    byId.set(id, zone);
    return id;
  };
  const { content, stats } = await convertPages(pages, { cut, rest });
  const images = new Map();
  let done = 0;
  for (const [page, list] of zones) {
    await rest(true);
    onProgress?.({ part: 0.75 + (done / byId.size) * 0.25, message: `Copiando imágenes: ${done + 1} de ${byId.size}…` });
    try {
      const blobs = renderRegion ? await Promise.all(list.map((zone) => renderRegion(page.number, zone))) : await browserCutter(pdf, page, list);
      list.forEach((zone, index) => blobs[index]?.size && images.set(zone.id, blobs[index]));
    } catch (error) {
      console.warn(`No se pudieron copiar las imágenes de la página ${page.number}`, error);
    }
    done += list.length;
  }
  if (signal?.aborted) throw new ConversionCancelledError();
  // Si una zona no se pudo copiar, vuelve su texto: no se pierde sin avisar.
  stats.lostImages = byId.size - images.size;
  const whole = content.flatMap((node) => {
    if (node.type !== "image" || images.has(node.attrs.image)) return [node];
    const runs = byId.get(node.attrs.image)?.runs.filter((run) => !run.angle) || [];
    return groupLines(runs).map((line) => ({ type: "paragraph", content: inlineNodes(line.spans) }));
  });
  onProgress?.({ part: 1, message: "Documento listo" });
  return { doc: sanitizeDoc({ type: "doc", content: [...whole, ...extra] }), images, stats };
}

// ---- Avisos antes de convertir ----
// Mira unas pocas páginas repartidas. Solo dice que un PDF está escaneado
// después de comprobar que ninguna de las elegidas tiene texto.
export async function analyzePdf(pdf, numbers, { signal = null, getPageOcr = null } = {}) {
  const rest = breather(signal);
  const count = Math.min(numbers.length, 9);
  const sample = [...new Set(Array.from({ length: count }, (_, i) => numbers[Math.round((i * (numbers.length - 1)) / Math.max(1, count - 1))]))];
  const pages = [];
  for (const number of sample) {
    pages.push(await readPage(pdf, number, { getPageOcr }));
    await rest(true);
  }
  let scanned = pages.every((page) => !page.form && chars(page.runs) < 15);
  for (const number of scanned ? numbers.filter((other) => !sample.includes(other)) : []) {
    const { items } = await (await pdf.getPage(number)).getTextContent();
    await rest();
    if (items.reduce((sum, item) => sum + (item.str || "").trim().length, 0) >= 15 || getPageOcr?.(number)?.lines?.length) {
      scanned = false;
      break;
    }
  }
  const found = { scanned, columns: false, tables: false, drawings: false, design: false, form: Boolean(pdf.isPureXfa), notes: 0, imagePages: 0, notices: [] };
  const add = (level, code, text) => found.notices.push({ level, code, text });
  if (scanned) {
    add("error", "scanned", "Estas páginas están escaneadas: son fotos, sin texto que se pueda editar. Reconoce antes el texto (OCR) y vuelve a convertir.");
    return found;
  }
  const body = bodySizeOf(pages);
  for (const page of pages) {
    const tables = borderedTables(page.runs, page.shapes);
    const inTables = new Set(tables.flatMap((table) => table.runs));
    const runs = page.runs.filter((run) => !run.angle && !inTables.has(run));
    if (tables.length) found.tables = true;
    const drawn = drawings(runs, page.shapes, tables, page, body);
    if (drawn.length || formulas(runs, page.shapes, body).length) found.drawings = true;
    if (drawn.skipped) found.design = true;
    if (splitColumns(runs, [], body).length > 1) found.columns = true;
    if (chars(page.runs) < 15 && page.shapes.images.length) found.imagePages++;
    if (page.form) found.form = true;
    // Texto corrido encima de una foto grande: una revista o un folleto.
    for (const image of page.shapes.images) if (area(image) > page.width * page.height * 0.2 && chars(runs.filter((run) => centerIn(run, image))) > 300 && area(image) < page.width * page.height * 0.95) found.design = true;
    found.notes += page.notes;
    await rest();
  }
  if (found.form) add("warn", "form", "Es un formulario: lo que ya está escrito en el PDF pasa al documento como texto, pero los campos y las casillas dejan de poder rellenarse.");
  if (found.imagePages) add("warn", "partial-scan", "Hay páginas escaneadas, sin texto: entrarán como imagen. Para poder editarlas, reconoce antes su texto (OCR).");
  if (found.notes) add("warn", "notes", "El PDF trae anotaciones hechas con otro programa: no pasan al documento.");
  if (found.design) add("warn", "design", "Tiene un diseño complicado, con texto sobre dibujos: pasará el texto, pero no los adornos. Revisa el orden al terminar.");
  if (found.columns) add("info", "columns", "El texto a varias columnas pasará a una sola, en orden de lectura.");
  if (found.tables) add("info", "tables", "Las tablas que se reconozcan con seguridad seguirán siendo tablas; las demás pasarán como texto en orden.");
  if (found.drawings) add("info", "drawings", "Los dibujos y las fórmulas de varias líneas entrarán como imagen: se ven, pero su texto no se edita.");
  return found;
}
