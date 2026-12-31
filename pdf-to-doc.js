// ---- Conversor de PDF a documento editable (.paperdoc) ----
// Se carga bajo demanda solo cuando el usuario pulsa «Editar como documento».
// No usa servidor ni envía datos fuera del dispositivo.
//
// Orden de prioridades:
//   1. Todo el texto en orden de lectura (1 o 2 columnas), párrafos unidos
//      entre líneas y entre páginas, palabras partidas con guion recompuestas.
//   2. Títulos (H1/H2/H3), negrita, cursiva, enlaces, listas con viñetas y
//      listas numeradas.
//   3. Imágenes en su sitio.
//   4. Tablas, solo cuando se reconocen con seguridad (ante la duda, texto en
//      orden sin perder datos).
//   - Cabeceras, pies y números de página repetidos se quitan solo si se
//     repiten de verdad.
//   - Dibujos vectoriales y fórmulas complejas se capturan como imagen de esa
//     zona para no perder contenido.
import { randomId, safeLink, sanitizeDoc } from "./doc-format.js?v=1";

export class ConversionCancelledError extends Error {
  constructor() {
    super("Conversión cancelada");
    this.name = "ConversionCancelledError";
  }
}

// Códigos de operaciones de pdf.js 4.10.38 como respaldo si no se pasan por parámetro.
const DEFAULT_OPS = {
  save: 10,
  restore: 11,
  transform: 12,
  moveTo: 13,
  lineTo: 14,
  curveTo: 15,
  curveTo2: 16,
  curveTo3: 17,
  closePath: 18,
  rectangle: 19,
  stroke: 20,
  closeStroke: 21,
  fill: 22,
  eoFill: 23,
  fillStroke: 24,
  eoFillStroke: 25,
  closeFillStroke: 26,
  closeEOFillStroke: 27,
  endPath: 28,
  setFont: 37,
  setStrokeGray: 56,
  setFillGray: 57,
  setStrokeRGBColor: 58,
  setFillRGBColor: 59,
  setStrokeCMYKColor: 60,
  setFillCMYKColor: 61,
  paintImageMaskXObject: 83,
  paintImageMaskXObjectGroup: 84,
  paintImageXObject: 85,
  paintInlineImageXObject: 86,
  paintImageXObjectRepeat: 88,
  constructPath: 91,
};

// ---- Utilidades geométricas ----

function mulMat(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMat(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function normalizeRect(x1, y1, x2, y2) {
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const top = Math.min(y1, y2);
  const bottom = Math.max(y1, y2);
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function transformBox(m, x1, y1, x2, y2) {
  const pts = [
    applyMat(m, x1, y1),
    applyMat(m, x2, y1),
    applyMat(m, x2, y2),
    applyMat(m, x1, y2),
  ];
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const [x, y] of pts) {
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function rectsOverlap(a, b, pad = 0) {
  return a.left - pad <= b.right && a.right + pad >= b.left && a.top - pad <= b.bottom && a.bottom + pad >= b.top;
}

function overlapArea(a, b) {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

function clampRect(rect, width, height) {
  const left = Math.max(0, Math.min(width, rect.left));
  const top = Math.max(0, Math.min(height, rect.top));
  const right = Math.max(left, Math.min(width, rect.right));
  const bottom = Math.max(top, Math.min(height, rect.bottom));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

// ---- Limpieza de texto y clasificación tipográfica ----

const LIGATURES = [
  [/\uFB00/g, "ff"],
  [/\uFB01/g, "fi"],
  [/\uFB02/g, "fl"],
  [/\uFB03/g, "ffi"],
  [/\uFB04/g, "ffl"],
  [/\u00A0/g, " "],
];

export function cleanPdfText(str) {
  let out = String(str || "");
  for (const [re, rep] of LIGATURES) out = out.replace(re, rep);
  // Eliminar caracteres de control invisibles salvo salto/tab/guion blando.
  out = out.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFEFF]/g, "");
  return out.normalize("NFC");
}

export function classifyFont(fontName = "", style = null, fontObj = null) {
  const rawName = String(fontObj?.name || fontName || "");
  const cleanName = rawName.replace(/^[A-Z]{6}\+/, "");
  const bold =
    Boolean(fontObj?.bold || fontObj?.black) ||
    /(?:bold|black|heavy|semibold|demibold|extrabold|ultrabold|cmbx|cmmib|(?:[-+,_])(?:bd|bx)(?:$|[-+,_\d]))/i.test(cleanName);
  const italic =
    Boolean(fontObj?.italic) ||
    /(?:italic|oblique|slanted|cursiv|cmti|cmmi|cmsl|(?:[-+,_])(?:it|ob|sl)(?:$|[-+,_\d]))/i.test(cleanName);
  const mono =
    Boolean(fontObj?.isMonospace) ||
    style?.fontFamily === "monospace" ||
    /(?:mono|courier|consolas|menlo|inconsolata|cmtt|fira\s*code|jetbrains|cascadia|fixed)/i.test(cleanName);
  const math = /(?:cmmi|cmsy|cmex|msam|msbm|cambriamath|stix|symbol|mtex|euclid|math|katex_math|katex_size|katex_ams)/i.test(cleanName);
  return { name: cleanName, bold, italic, mono, math };
}

function isNearWhite(color) {
  if (!color) return false;
  return color[0] > 0.96 && color[1] > 0.96 && color[2] > 0.96;
}

// ---- Extracción de primitivas visuales desde la lista de operadores ----

export function extractPageVisuals(opList, viewportTransform, pageWidth, pageHeight, OPS = DEFAULT_OPS) {
  const images = [];
  const hLines = [];
  const vLines = [];
  const shadedRects = [];
  const vectorPrimitives = [];
  const fonts = new Set();
  let hasFullPageImage = false;

  if (!opList?.fnArray?.length) {
    return { images, hLines, vLines, shadedRects, vectorPrimitives, fonts, hasFullPageImage };
  }

  let ctm = [1, 0, 0, 1, 0, 0];
  let fillColor = [0, 0, 0];
  let strokeColor = [0, 0, 0];
  const stack = [];
  let pendingPath = null;

  const isStrokeOp = (fn) => fn === OPS.stroke || fn === OPS.closeStroke || fn === OPS.fillStroke || fn === OPS.eoFillStroke || fn === OPS.closeFillStroke || fn === OPS.closeEOFillStroke;
  const isFillOp = (fn) => fn === OPS.fill || fn === OPS.eoFill || fn === OPS.fillStroke || fn === OPS.eoFillStroke || fn === OPS.closeFillStroke || fn === OPS.closeEOFillStroke;

  const recordPath = (path, doStroke, doFill) => {
    if (!path || (!doStroke && !doFill)) return;
    const strokeVisible = doStroke && !isNearWhite(strokeColor);
    const fillVisible = doFill && !isNearWhite(fillColor);
    if (!strokeVisible && !fillVisible) return;

    const fullMat = mulMat(viewportTransform, ctm);
    const { ops, coords } = path;
    let idx = 0;
    let cx = 0,
      cy = 0,
      sx = 0,
      sy = 0;
    let hasCurve = false;
    let nonAxisSegments = 0;
    let segCount = 0;
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    const addPt = (x, y) => {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    };

    const rectBoxes = [];
    const localSegments = [];

    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (op === OPS.moveTo) {
        cx = coords[idx++];
        cy = coords[idx++];
        sx = cx;
        sy = cy;
        const [vx, vy] = applyMat(fullMat, cx, cy);
        addPt(vx, vy);
      } else if (op === OPS.lineTo) {
        const nx = coords[idx++];
        const ny = coords[idx++];
        const [vx1, vy1] = applyMat(fullMat, cx, cy);
        const [vx2, vy2] = applyMat(fullMat, nx, ny);
        addPt(vx1, vy1);
        addPt(vx2, vy2);
        localSegments.push([vx1, vy1, vx2, vy2]);
        segCount++;
        if (Math.abs(vx2 - vx1) > 1.5 && Math.abs(vy2 - vy1) > 1.5) nonAxisSegments++;
        cx = nx;
        cy = ny;
      } else if (op === OPS.curveTo) {
        const x1 = coords[idx++],
          y1 = coords[idx++],
          x2 = coords[idx++],
          y2 = coords[idx++],
          x3 = coords[idx++],
          y3 = coords[idx++];
        for (const [px, py] of [
          [cx, cy],
          [x1, y1],
          [x2, y2],
          [x3, y3],
        ]) {
          const [vx, vy] = applyMat(fullMat, px, py);
          addPt(vx, vy);
        }
        hasCurve = true;
        segCount++;
        cx = x3;
        cy = y3;
      } else if (op === OPS.curveTo2 || op === OPS.curveTo3) {
        const x1 = coords[idx++],
          y1 = coords[idx++],
          x2 = coords[idx++],
          y2 = coords[idx++];
        for (const [px, py] of [
          [cx, cy],
          [x1, y1],
          [x2, y2],
        ]) {
          const [vx, vy] = applyMat(fullMat, px, py);
          addPt(vx, vy);
        }
        hasCurve = true;
        segCount++;
        cx = x2;
        cy = y2;
      } else if (op === OPS.closePath) {
        if (Math.hypot(cx - sx, cy - sy) > 0.5) {
          const [vx1, vy1] = applyMat(fullMat, cx, cy);
          const [vx2, vy2] = applyMat(fullMat, sx, sy);
          localSegments.push([vx1, vy1, vx2, vy2]);
          segCount++;
          if (Math.abs(vx2 - vx1) > 1.5 && Math.abs(vy2 - vy1) > 1.5) nonAxisSegments++;
        }
        cx = sx;
        cy = sy;
      } else if (op === OPS.rectangle) {
        const rx = coords[idx++],
          ry = coords[idx++],
          rw = coords[idx++],
          rh = coords[idx++];
        const box = transformBox(fullMat, rx, ry, rx + rw, ry + rh);
        addPt(box.left, box.top);
        addPt(box.right, box.bottom);
        rectBoxes.push(box);
        segCount += 4;
      }
    }

    if (!Number.isFinite(minX)) return;
    const box = clampRect({ left: minX, top: minY, right: maxX, bottom: maxY, width: maxX - minX, height: maxY - minY }, pageWidth, pageHeight);
    if (box.width < 0.5 && box.height < 0.5) return;

    // Ignorar el fondo blanco o el marco completo de toda la página.
    if (box.width > pageWidth * 0.94 && box.height > pageHeight * 0.94) return;

    // Rectángulos finos pintados como relleno → líneas horizontales o verticales (típico en Chrome/Word para bordes de tabla).
    if (rectBoxes.length && !hasCurve && !localSegments.length) {
      for (const rb of rectBoxes) {
        const c = clampRect(rb, pageWidth, pageHeight);
        if (c.width > pageWidth * 0.94 && c.height > pageHeight * 0.94) continue;
        if (c.height <= 4 && c.width >= 10) {
          hLines.push({ x1: c.left, x2: c.right, y: (c.top + c.bottom) / 2, thickness: c.height });
        } else if (c.width <= 4 && c.height >= 10) {
          vLines.push({ x: (c.left + c.right) / 2, y1: c.top, y2: c.bottom, thickness: c.width });
        } else {
          if (strokeVisible && c.width >= 10 && c.height >= 10) {
            hLines.push({ x1: c.left, x2: c.right, y: c.top, thickness: 1 });
            hLines.push({ x1: c.left, x2: c.right, y: c.bottom, thickness: 1 });
            vLines.push({ x: c.left, y1: c.top, y2: c.bottom, thickness: 1 });
            vLines.push({ x: c.right, y1: c.top, y2: c.bottom, thickness: 1 });
          }
          if (fillVisible && c.width >= 12 && c.height >= 8) {
            shadedRects.push(c);
          }
          if ((strokeVisible || fillVisible) && c.width >= 14 && c.height >= 14) {
            vectorPrimitives.push({ ...c, hasCurve: false, nonAxis: false, opCount: 4, isRect: true });
          }
        }
      }
      return;
    }

    // Segmentos rectos horizontales o verticales.
    if (!hasCurve && localSegments.length && nonAxisSegments === 0) {
      for (const [x1, y1, x2, y2] of localSegments) {
        const dx = Math.abs(x2 - x1);
        const dy = Math.abs(y2 - y1);
        if (dy <= 2 && dx >= 10) {
          hLines.push({ x1: Math.min(x1, x2), x2: Math.max(x1, x2), y: (y1 + y2) / 2, thickness: 1 });
        } else if (dx <= 2 && dy >= 10) {
          vLines.push({ x: (x1 + x2) / 2, y1: Math.min(y1, y2), y2: Math.max(y1, y2), thickness: 1 });
        }
      }
      if (fillVisible && box.width >= 12 && box.height >= 8) {
        shadedRects.push(box);
      }
      // Un trazo relleno de varios segmentos (p. ej. caja de diagrama) cuenta como primitiva.
      if (localSegments.length >= 3 && box.width >= 16 && box.height >= 14) {
        vectorPrimitives.push({ ...box, hasCurve: false, nonAxis: false, opCount: segCount, isRect: localSegments.length === 4 });
      }
      return;
    }

    // Trazos con curvas o diagonales (gráficos, diagramas, flechas, ilustraciones).
    if (box.width >= 4 || box.height >= 4) {
      vectorPrimitives.push({
        ...box,
        hasCurve,
        nonAxis: nonAxisSegments > 0,
        opCount: segCount,
        isRect: false,
      });
    }
  };

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];

    if (fn === OPS.save) {
      stack.push({ ctm: [...ctm], fillColor: [...fillColor], strokeColor: [...strokeColor] });
    } else if (fn === OPS.restore) {
      const prev = stack.pop();
      if (prev) {
        ctm = prev.ctm;
        fillColor = prev.fillColor;
        strokeColor = prev.strokeColor;
      }
      pendingPath = null;
    } else if (fn === OPS.transform) {
      ctm = mulMat(ctm, args);
    } else if (fn === OPS.setFont && args?.[0]) {
      fonts.add(args[0]);
    } else if (fn === OPS.setFillGray && args) {
      const g = Number(args[0]);
      fillColor = [g, g, g];
    } else if (fn === OPS.setStrokeGray && args) {
      const g = Number(args[0]);
      strokeColor = [g, g, g];
    } else if (fn === OPS.setFillRGBColor && args) {
      const scale = Math.max(args[0], args[1], args[2]) > 1 ? 255 : 1;
      fillColor = [args[0] / scale, args[1] / scale, args[2] / scale];
    } else if (fn === OPS.setStrokeRGBColor && args) {
      const scale = Math.max(args[0], args[1], args[2]) > 1 ? 255 : 1;
      strokeColor = [args[0] / scale, args[1] / scale, args[2] / scale];
    } else if (fn === OPS.setFillCMYKColor && args) {
      const [c, m, y, k] = args;
      fillColor = [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
    } else if (fn === OPS.setStrokeCMYKColor && args) {
      const [c, m, y, k] = args;
      strokeColor = [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
    } else if (fn === OPS.constructPath && args) {
      pendingPath = { ops: args[0] || [], coords: args[1] || [] };
    } else if (isStrokeOp(fn) || isFillOp(fn)) {
      recordPath(pendingPath, isStrokeOp(fn), isFillOp(fn));
      pendingPath = null;
    } else if (fn === OPS.endPath) {
      pendingPath = null;
    } else if (
      fn === OPS.paintImageXObject ||
      fn === OPS.paintInlineImageXObject ||
      fn === OPS.paintImageXObjectRepeat ||
      fn === OPS.paintImageMaskXObject
    ) {
      const fullMat = mulMat(viewportTransform, ctm);
      const box = clampRect(transformBox(fullMat, 0, 0, 1, 1), pageWidth, pageHeight);
      if (box.width > pageWidth * 0.85 && box.height > pageHeight * 0.85) {
        hasFullPageImage = true;
      }
      // Ignorar píxeles espaciadores diminutos o fondos que tapan toda la hoja.
      if (box.width >= 24 && box.height >= 24 && !(box.width > pageWidth * 0.94 && box.height > pageHeight * 0.94)) {
        // Evitar duplicados exactos (p. ej. máscara + imagen en la misma caja).
        const dup = images.some((other) => Math.abs(other.left - box.left) < 3 && Math.abs(other.top - box.top) < 3 && Math.abs(other.right - box.right) < 3 && Math.abs(other.bottom - box.bottom) < 3);
        if (!dup) images.push({ ...box, area: box.width * box.height });
      }
    }
  }

  return { images, hLines, vLines, shadedRects, vectorPrimitives, fonts, hasFullPageImage };
}

// ---- Extracción y normalización de fragmentos de texto ----

export function extractTextRuns(textContent, fontInfoMap, viewportTransform, pageWidth, pageHeight, links = []) {
  const items = textContent?.items || [];
  const styles = textContent?.styles || {};
  const runs = [];
  let nextId = 1;

  for (const item of items) {
    if (typeof item?.str !== "string") continue;
    const raw = cleanPdfText(item.str);
    if (!raw.trim()) continue;

    const tm = item.transform || [12, 0, 0, 12, 0, 0];
    const m = mulMat(viewportTransform, tm);
    const scaleX = Math.hypot(m[0], m[1]);
    const scaleY = Math.hypot(m[2], m[3]);
    const size = Math.max(4, scaleY || scaleX || Math.abs(item.height) || 11);
    const vpScale = Math.hypot(viewportTransform[0], viewportTransform[1]) || 1;
    const width = Math.max(0.5, Number(item.width) > 0 ? item.width * vpScale : size * 0.48 * raw.length);

    // Texto rotado (vertical / en ángulo), típico en ejes de gráficos o marcas de agua.
    const rotated = Math.abs(m[1]) > Math.abs(m[0]) * 1.4 && Math.abs(m[1]) > 1;
    const style = styles[item.fontName] || null;
    const ascent = typeof style?.ascent === "number" && style.ascent > 0 ? Math.min(1.2, style.ascent) : 0.85;
    const descent = typeof style?.descent === "number" && style.descent < 0 ? Math.max(-0.4, style.descent) : -0.2;

    const baselineY = m[5];
    const left = m[4];
    const right = left + width;
    const top = baselineY - size * ascent;
    const bottom = baselineY - size * descent;

    // Ignorar texto completamente fuera de la página visible.
    if (right < -2 || left > pageWidth + 2 || bottom < -2 || top > pageHeight + 2) continue;

    const fontInfo = fontInfoMap?.get(item.fontName) || classifyFont(item.fontName, style, null);
    // Cursiva sintética por inclinación en la matriz de texto.
    const syntheticItalic = !rotated && Math.abs(m[2]) > Math.abs(m[3]) * 0.14;

    // Falsa negrita (texto dibujado dos veces a menos de 1.2 pt de distancia).
    const trimmed = raw.trim();
    const prev = runs.at(-1);
    if (prev && prev.text === trimmed && Math.abs(prev.left - left) < 1.2 && Math.abs(prev.baselineY - baselineY) < 1.2) {
      prev.bold = true;
      continue;
    }

    // Comprobar si cae dentro de algún enlace externo.
    const cx = (left + right) / 2;
    const cy = (top + bottom) / 2;
    let href = "";
    for (const link of links) {
      if (cx >= link.left - 2 && cx <= link.right + 2 && cy >= link.top - 2 && cy <= link.bottom + 2) {
        href = link.href;
        break;
      }
      const ov = overlapArea({ left, top, right, bottom }, link);
      if (ov > 0 && ov >= Math.max(1, width * (bottom - top)) * 0.45) {
        href = link.href;
        break;
      }
    }

    runs.push({
      id: nextId++,
      text: raw,
      left,
      top,
      right,
      bottom,
      width,
      height: bottom - top,
      baselineY,
      size,
      bold: fontInfo.bold,
      italic: fontInfo.italic || syntheticItalic,
      mono: fontInfo.mono,
      math: fontInfo.math,
      rotated,
      link: href,
      hasEOL: Boolean(item.hasEOL),
    });
  }

  return runs;
}

// ---- Estadísticas tipográficas globales ----

export function computeBodyFontSize(pages) {
  const buckets = new Map();
  let totalChars = 0;
  for (const page of pages) {
    for (const run of page.runs) {
      if (run.rotated) continue;
      const len = run.text.trim().length;
      if (!len) continue;
      const bucket = Math.round(run.size * 2) / 2;
      buckets.set(bucket, (buckets.get(bucket) || 0) + len);
      totalChars += len;
    }
  }
  if (!totalChars) return 11;
  // Moda ponderada por caracteres (el cuerpo principal siempre domina el texto).
  let bestSize = 11;
  let bestWeight = -1;
  for (const [size, weight] of buckets.entries()) {
    if (weight > bestWeight) {
      bestWeight = weight;
      bestSize = size;
    }
  }
  return bestSize;
}

// ---- Agrupación de fragmentos en líneas visuales ----

export function groupRunsIntoLines(runs) {
  const valid = runs.filter((run) => !run.rotated && run.text.trim());
  if (!valid.length) return [];

  const sorted = [...valid].sort((a, b) => a.baselineY - b.baselineY || a.left - b.left);
  const lines = [];

  for (const run of sorted) {
    let target = null;
    let bestDy = Infinity;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i--) {
      const candidate = lines[i];
      const tol = Math.max(2.6, Math.min(candidate.size, run.size) * 0.42);
      const dy = Math.abs(candidate.baselineY - run.baselineY);
      if (dy <= tol && dy < bestDy) {
        bestDy = dy;
        target = candidate;
      }
    }
    if (!target) {
      target = {
        baselineY: run.baselineY,
        top: run.top,
        bottom: run.bottom,
        left: run.left,
        right: run.right,
        size: run.size,
        runs: [],
      };
      lines.push(target);
    }
    target.runs.push(run);
    target.top = Math.min(target.top, run.top);
    target.bottom = Math.max(target.bottom, run.bottom);
    target.left = Math.min(target.left, run.left);
    target.right = Math.max(target.right, run.right);
    // Actualizar tamaño dominante ponderado más tarde; por ahora máximo razonable.
    target.size = Math.max(target.size, run.size);
  }

  return lines
    .map(finalizeLine)
    .filter((line) => line.text.trim())
    .sort((a, b) => a.top - b.top || a.left - b.left);
}

function sameMarks(a, b) {
  return Boolean(a.bold) === Boolean(b.bold) && Boolean(a.italic) === Boolean(b.italic) && Boolean(a.mono) === Boolean(b.mono) && (a.link || "") === (b.link || "");
}

function finalizeLine(line) {
  const ordered = [...line.runs].sort((a, b) => a.left - b.left);
  const spans = [];
  let plain = "";
  let prevEnd = null;
  let prevSize = line.size;
  let weightedSize = 0;
  let totalChars = 0;
  let boldChars = 0;
  let monoChars = 0;
  let mathChars = 0;

  for (const run of ordered) {
    const raw = run.text;
    const trimmed = raw.trim();
    if (!trimmed) continue;

    const leadingSpace = /^\s/.test(raw);
    const trailingSpace = /\s$/.test(raw);
    const gap = prevEnd === null ? 0 : run.left - prevEnd;
    const spaceThreshold = Math.max(1.2, Math.min(prevSize, run.size) * 0.16);
    const needSpace =
      plain.length > 0 &&
      !/\s$/.test(plain) &&
      (leadingSpace || (gap > spaceThreshold && !/^[,.;:!?)\]}»””]/.test(trimmed)));

    const chunk = (needSpace ? " " : "") + trimmed + (trailingSpace ? " " : "");
    plain += chunk;

    const span = {
      text: chunk,
      bold: run.bold,
      italic: run.italic,
      mono: run.mono,
      link: run.link || "",
    };
    const last = spans.at(-1);
    if (last && sameMarks(last, span)) {
      last.text += span.text;
    } else {
      spans.push(span);
    }

    const len = trimmed.length;
    weightedSize += run.size * len;
    totalChars += len;
    if (run.bold) boldChars += len;
    if (run.mono) monoChars += len;
    if (run.math) mathChars += len;
    prevEnd = Math.max(prevEnd ?? run.right, run.right);
    prevSize = run.size;
  }

  // Limpiar espacios sobrantes en extremos de la línea.
  if (spans.length) {
    spans[0].text = spans[0].text.replace(/^\s+/, "");
    spans[spans.length - 1].text = spans[spans.length - 1].text.replace(/\s+$/, "");
  }
  const cleanSpans = spans.filter((s) => s.text.length > 0);
  const text = cleanSpans.map((s) => s.text).join("").replace(/\s{2,}/g, " ").trim();

  return {
    top: line.top,
    bottom: line.bottom,
    baselineY: line.baselineY,
    left: line.left,
    right: line.right,
    width: line.right - line.left,
    height: line.bottom - line.top,
    size: totalChars ? weightedSize / totalChars : line.size,
    maxSize: line.size,
    allBold: totalChars > 0 && boldChars / totalChars >= 0.85,
    allMono: totalChars > 0 && monoChars / totalChars >= 0.85,
    mathRatio: totalChars > 0 ? mathChars / totalChars : 0,
    runs: ordered,
    spans: cleanSpans,
    text,
  };
}

// ---- Detección de cabeceras, pies y números de página repetidos ----

const PAGE_NUMBER_ONLY_RE = /^[-–—•·|\s[\]()]*((?:p[aá]g(?:ina)?\.?|page|p\.?)\s*)?(?:\d{1,5}|[ivxlcdm]{1,6})(?:\s*(?:de|of|\/)\s*(?:\d{1,5}|[ivxlcdm]{1,6}))?[-–—•·|\s[\]()]*$/i;

export function normalizeHeaderKey(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/\b\d+\b/g, "#")
    .replace(/\b(?:p[aá]g(?:ina)?\.?|page|p\.?)\s*[ivxlcdm]{1,6}\b/gi, "p #")
    .replace(/^[ivxlcdm]{1,6}$/i, "#")
    .replace(/\s+/g, " ")
    .trim();
}

export function detectRepeatedHeadersFooters(pages, bodySize) {
  const excludedByPage = pages.map(() => new Set());
  const total = pages.length;
  // Con una sola página nunca se quita nada: nada puede repetirse de verdad.
  if (total < 2) return excludedByPage;

  const groups = new Map();

  pages.forEach((page, pageIndex) => {
    const lines = groupRunsIntoLines(page.runs);
    const topLimit = page.height * 0.135;
    const bottomLimit = page.height * 0.865;

    for (const line of lines) {
      let band = "";
      if (line.top < topLimit && line.bottom < page.height * 0.18) band = "top";
      else if (line.bottom > bottomLimit && line.top > page.height * 0.82) band = "bottom";
      if (!band) continue;
      if (line.text.length > 125) continue;
      // Un título muy grande en página 1 no es una cabecera repetida salvo que se repita igual en >= 3 páginas.
      const isPageNum = PAGE_NUMBER_ONLY_RE.test(line.text);
      const normKey = isPageNum ? "#page-num#" : normalizeHeaderKey(line.text);
      if (!normKey) continue;

      const yRatio = Math.round(((band === "top" ? line.top : page.height - line.bottom) / page.height) * 28);
      const mapKey = `${band}|${yRatio}|${normKey}`;
      let list = groups.get(mapKey);
      if (!list) {
        list = [];
        groups.set(mapKey, list);
      }
      list.push({ pageIndex, line, isPageNum });
    }
  });

  const evenTotal = Math.floor(total / 2);
  const oddTotal = Math.ceil(total / 2);

  for (const entries of groups.values()) {
    const pageSet = new Set(entries.map((e) => e.pageIndex));
    const count = pageSet.size;
    if (count < 2) continue;

    // Comprobar repetición real: al menos el 40 % de las páginas (mínimo 2),
    // o bien cabeceras alternas pares/impares en documentos de >= 4 páginas.
    const evenCount = [...pageSet].filter((p) => (p + 1) % 2 === 0).length;
    const oddCount = [...pageSet].filter((p) => (p + 1) % 2 === 1).length;
    const regularRepeat = count >= Math.max(2, Math.ceil(total * 0.4));
    const alternatingRepeat =
      total >= 4 &&
      ((evenCount >= 2 && evenCount >= Math.ceil(evenTotal * 0.5)) || (oddCount >= 2 && oddCount >= Math.ceil(oddTotal * 0.5)));

    if (!regularRepeat && !alternatingRepeat) continue;

    // Si solo son 2 páginas y no es número de página, exigir coincidencia muy estricta
    // y tamaño no superior al de un subtítulo para no borrar un título real.
    const anyLargeHeading = entries.some((e) => e.line.size > bodySize * 1.38);
    if (anyLargeHeading && count < 3) continue;
    if (total === 2 && !entries[0].isPageNum) {
      const yDiff = Math.abs(entries[0].line.top - entries[1].line.top);
      if (yDiff > 10) continue;
    }

    for (const { pageIndex, line } of entries) {
      for (const run of line.runs) excludedByPage[pageIndex].add(run.id);
    }
  }

  return excludedByPage;
}

// ---- Detección de tablas (solo con alta confianza) ----

function clusterValues(values, tol = 5) {
  const sorted = [...values].sort((a, b) => a - b);
  const clusters = [];
  for (const v of sorted) {
    const last = clusters.at(-1);
    if (!last || v - last.max > tol) {
      clusters.push({ sum: v, count: 1, min: v, max: v, val: v });
    } else {
      last.sum += v;
      last.count++;
      last.max = v;
      last.val = last.sum / last.count;
    }
  }
  return clusters.map((c) => c.val);
}

function buildTableNode(grid, hasHeader) {
  const rows = [];
  for (let r = 0; r < grid.length; r++) {
    const cellNodes = [];
    for (const cell of grid[r]) {
      const cellType = hasHeader && r === 0 ? "tableHeader" : "tableCell";
      const paragraphs = cell.lines.length
        ? cell.lines.map((line) => ({
            type: "paragraph",
            content: spansToPmContent(line.spans),
          }))
        : [{ type: "paragraph" }];
      const attrs = cell.colspan > 1 ? { colspan: cell.colspan, rowspan: 1, colwidth: null } : undefined;
      cellNodes.push(attrs ? { type: cellType, attrs, content: paragraphs } : { type: cellType, content: paragraphs });
    }
    if (cellNodes.length) rows.push({ type: "tableRow", content: cellNodes });
  }
  return rows.length >= 2 ? { type: "table", content: rows } : null;
}

export function detectBorderedTables(runs, hLines, vLines, shadedRects, pageWidth, bodySize) {
  if (hLines.length < 2 || vLines.length < 2 || !runs.length) return [];

  // Agrupar segmentos horizontales y verticales que se tocan o intersectan.
  const segments = [
    ...hLines.map((l) => ({ left: l.x1, right: l.x2, top: l.y - 1, bottom: l.y + 1, kind: "h", raw: l })),
    ...vLines.map((l) => ({ left: l.x - 1, right: l.x + 1, top: l.y1, bottom: l.y2, kind: "v", raw: l })),
  ];

  const visited = new Uint8Array(segments.length);
  const tables = [];

  for (let i = 0; i < segments.length; i++) {
    if (visited[i]) continue;
    const queue = [i];
    visited[i] = 1;
    const group = [];
    while (queue.length) {
      const cur = queue.pop();
      group.push(segments[cur]);
      for (let j = 0; j < segments.length; j++) {
        if (visited[j]) continue;
        if (rectsOverlap(segments[cur], segments[j], 6)) {
          visited[j] = 1;
          queue.push(j);
        }
      }
    }

    const hs = group.filter((s) => s.kind === "h");
    const vs = group.filter((s) => s.kind === "v");
    if (hs.length < 2 || vs.length < 2) continue;

    const left = Math.min(...group.map((s) => s.left));
    const right = Math.max(...group.map((s) => s.right));
    const top = Math.min(...group.map((s) => s.top));
    const bottom = Math.max(...group.map((s) => s.bottom));
    const width = right - left;
    const height = bottom - top;
    if (width < 70 || height < 24) continue;

    const xs = clusterValues(
      vs.filter((v) => v.bottom - v.top >= Math.min(height * 0.25, 14)).map((v) => (v.left + v.right) / 2),
      6,
    );
    const ys = clusterValues(
      hs.filter((h) => h.right - h.left >= Math.min(width * 0.35, 30)).map((h) => (h.top + h.bottom) / 2),
      5,
    );
    if (xs.length < 3 || ys.length < 3) continue; // Al menos 2 columnas × 2 filas.
    if (xs.length > 15 || ys.length > 200) continue;

    const tableRect = { left, top, right, bottom, width, height };
    const insideRuns = runs.filter((r) => {
      if (r.rotated) return false;
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      return cx >= left - 3 && cx <= right + 3 && cy >= top - 3 && cy <= bottom + 3;
    });
    if (!insideRuns.length) continue;

    const numRows = ys.length - 1;
    const numCols = xs.length - 1;
    const cells = Array.from({ length: numRows }, () => Array.from({ length: numCols }, () => []));

    for (const run of insideRuns) {
      const cx = (run.left + run.right) / 2;
      const cy = (run.top + run.bottom) / 2;
      let r = numRows - 1;
      for (let ri = 0; ri < numRows; ri++) {
        if (cy < ys[ri + 1] + 2) {
          r = ri;
          break;
        }
      }
      let c = numCols - 1;
      for (let ci = 0; ci < numCols; ci++) {
        if (cx < xs[ci + 1] + 2) {
          c = ci;
          break;
        }
      }
      cells[r][c].push(run);
    }

    // Comprobar que tiene contenido real en varias filas y columnas.
    let nonEmptyRows = 0;
    const activeCols = new Set();
    let totalFilledCells = 0;
    for (let r = 0; r < numRows; r++) {
      let rowHas = false;
      for (let c = 0; c < numCols; c++) {
        if (cells[r][c].length) {
          rowHas = true;
          activeCols.add(c);
          totalFilledCells++;
        }
      }
      if (rowHas) nonEmptyRows++;
    }
    if (nonEmptyRows < 2 || activeCols.size < 2) continue;
    if (totalFilledCells < numRows * 1.2) continue;

    // Convertir celdas a líneas ordenadas y detectar fila de cabecera.
    const grid = [];
    for (let r = 0; r < numRows; r++) {
      const rowCells = [];
      for (let c = 0; c < numCols; c++) {
        rowCells.push({ lines: groupRunsIntoLines(cells[r][c]), colspan: 1 });
      }
      if (rowCells.some((cell) => cell.lines.length > 0)) grid.push(rowCells);
    }
    if (grid.length < 2) continue;

    const firstRowRect = { left, top: ys[0], right, bottom: ys[1] };
    const firstRowShaded = shadedRects.some((sr) => overlapArea(sr, firstRowRect) >= (right - left) * (ys[1] - ys[0]) * 0.45);
    const firstRowBold =
      grid[0].filter((c) => c.lines.length && c.lines.every((l) => l.allBold)).length >=
      Math.max(1, grid[0].filter((c) => c.lines.length).length * 0.6);

    const node = buildTableNode(grid, firstRowShaded || firstRowBold);
    if (!node) continue;

    tables.push({
      kind: "table",
      ...tableRect,
      node,
      consumedRunIds: new Set(insideRuns.map((r) => r.id)),
      isFullWidth: width > pageWidth * 0.55,
      bodySize,
    });
  }

  return tables;
}

// Tablas sin bordes: solo cuando una secuencia de filas tiene alineación tabular inequívoca.
export function detectBorderlessTables(lines, pageWidth, bodySize) {
  if (lines.length < 3) return { tables: [], consumedLines: new Set() };

  const minGap = Math.max(bodySize * 2.0, 18);
  const splitLine = (line) => {
    const segs = [];
    let cur = null;
    for (const run of line.runs) {
      if (!cur || run.left - cur.right >= minGap) {
        cur = { left: run.left, right: run.right, runs: [run] };
        segs.push(cur);
      } else {
        cur.runs.push(run);
        cur.right = Math.max(cur.right, run.right);
      }
    }
    return segs.map((s) => {
      const fl = finalizeLine({
        baselineY: line.baselineY,
        top: line.top,
        bottom: line.bottom,
        left: s.left,
        right: s.right,
        size: line.size,
        runs: s.runs,
      });
      return { left: s.left, right: s.right, line: fl };
    });
  };

  const segmented = lines.map((line, index) => ({ index, line, segs: splitLine(line) }));
  const tables = [];
  const consumedLines = new Set();

  let i = 0;
  while (i < segmented.length) {
    if (segmented[i].segs.length < 2 || segmented[i].segs.length > 10) {
      i++;
      continue;
    }
    // Buscar racha de líneas contiguas con >= 2 segmentos y salto vertical razonable.
    let j = i + 1;
    while (j < segmented.length) {
      const gapY = segmented[j].line.top - segmented[j - 1].line.bottom;
      if (gapY > bodySize * 2.5 || segmented[j].segs.length < 2 || segmented[j].segs.length > 10) break;
      j++;
    }
    const runLen = j - i;
    if (runLen >= 3) {
      const slice = segmented.slice(i, j);
      // Descartar prosa a dos columnas: las celdas de tabla sin bordes son cortas y estrechas.
      const allSegs = slice.flatMap((s) => s.segs);
      const maxColSpan = Math.max(...allSegs.map((s) => s.right - s.left));
      const avgTextLen = allSegs.reduce((acc, s) => acc + s.line.text.length, 0) / allSegs.length;
      const colStarts = clusterValues(
        allSegs.map((s) => s.left),
        Math.max(14, bodySize * 1.4),
      );
      if (colStarts.length >= 2 && colStarts.length <= 10 && maxColSpan < pageWidth * 0.46 && avgTextLen < 42) {
        // Verificar que las columnas no se solapan y casi todas las filas encajan.
        const colMaxRight = new Array(colStarts.length).fill(-Infinity);
        const colMinLeft = new Array(colStarts.length).fill(Infinity);
        const assign = (seg) => {
          let best = 0;
          let bestDist = Infinity;
          for (let c = 0; c < colStarts.length; c++) {
            const d = Math.abs(seg.left - colStarts[c]);
            if (d < bestDist) {
              bestDist = d;
              best = c;
            }
          }
          return best;
        };
        const grid = [];
        let collisions = 0;
        for (const item of slice) {
          const row = Array.from({ length: colStarts.length }, () => ({ lines: [], colspan: 1 }));
          for (const seg of item.segs) {
            const c = assign(seg);
            if (row[c].lines.length) collisions++;
            row[c].lines.push(seg.line);
            colMinLeft[c] = Math.min(colMinLeft[c], seg.left);
            colMaxRight[c] = Math.max(colMaxRight[c], seg.right);
          }
          grid.push(row);
        }
        let overlapsCols = false;
        for (let c = 0; c < colStarts.length - 1; c++) {
          if (colMaxRight[c] > colMinLeft[c + 1] - 4) overlapsCols = true;
        }
        // Exigir al menos 3 columnas o (2 columnas con >= 3 filas de pares cortos sin colisiones).
        if (!overlapsCols && collisions === 0 && (colStarts.length >= 3 || (runLen >= 3 && avgTextLen < 28))) {
          const firstRowBold =
            grid[0].filter((c) => c.lines.length && c.lines.every((l) => l.allBold)).length >=
            Math.max(1, grid[0].filter((c) => c.lines.length).length * 0.6);
          const node = buildTableNode(grid, firstRowBold);
          if (node) {
            const top = slice[0].line.top;
            const bottom = slice.at(-1).line.bottom;
            const left = Math.min(...slice.map((s) => s.line.left));
            const right = Math.max(...slice.map((s) => s.line.right));
            tables.push({ kind: "table", left, top, right, bottom, width: right - left, height: bottom - top, node });
            for (let k = i; k < j; k++) consumedLines.add(k);
          }
        }
      }
    }
    i = j;
  }

  return { tables, consumedLines };
}

// ---- Detección de zonas no convertibles (dibujos vectoriales y fórmulas complejas) ----

const MATH_GLYPHS_RE = /[∑∏∫∮√∞∂∇≤≥≠≈≡∈∉⊂⊃∪∩∀∃→⇒↔⇔±×÷αβγδεζηθλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩ]/g;

export function detectComplexRegions(runs, visuals, tables, pageWidth, pageHeight, bodySize) {
  const regions = [];
  const consumedRunIds = new Set();

  // 1. Clústeres de dibujos vectoriales (diagramas, gráficos, esquemas).
  const tableRects = tables.map((t) => t);
  const imageRects = visuals.images;
  const candidates = visuals.vectorPrimitives.filter((prim) => {
    if (tableRects.some((t) => rectsOverlap(prim, t, 4))) return false;
    if (imageRects.some((img) => overlapArea(prim, img) > prim.width * prim.height * 0.7)) return false;
    return true;
  });

  const used = new Uint8Array(candidates.length);
  for (let i = 0; i < candidates.length; i++) {
    if (used[i]) continue;
    const queue = [i];
    used[i] = 1;
    const cluster = [];
    while (queue.length) {
      const idx = queue.pop();
      cluster.push(candidates[idx]);
      for (let j = 0; j < candidates.length; j++) {
        if (used[j]) continue;
        if (rectsOverlap(candidates[idx], candidates[j], 16)) {
          used[j] = 1;
          queue.push(j);
        }
      }
    }

    const left = Math.min(...cluster.map((c) => c.left));
    const top = Math.min(...cluster.map((c) => c.top));
    const right = Math.max(...cluster.map((c) => c.right));
    const bottom = Math.max(...cluster.map((c) => c.bottom));
    const width = right - left;
    const height = bottom - top;

    if (width < 42 || height < 30) continue;
    if (width > pageWidth * 0.96 && height > pageHeight * 0.9) continue;

    const totalOps = cluster.reduce((sum, c) => sum + c.opCount, 0);
    const hasCurveOrDiag = cluster.some((c) => c.hasCurve || c.nonAxis);
    const nonRectCount = cluster.filter((c) => !c.isRect).length;

    // Exigir complejidad vectorial real (curvas/diagonales o múltiples formas juntas).
    if (!(hasCurveOrDiag && (cluster.length >= 2 || totalOps >= 3)) && !(cluster.length >= 4 && totalOps >= 14) && nonRectCount < 3) {
      continue;
    }

    const box = clampRect({ left: left - 6, top: top - 6, right: right + 6, bottom: bottom + 6 }, pageWidth, pageHeight);
    const insideRuns = runs.filter((r) => {
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      return cx >= box.left && cx <= box.right && cy >= box.top && cy <= box.bottom;
    });

    // Proteger prosa normal metida dentro de un recuadro decorativo:
    // si dentro hay un bloque largo de prosa (> 240 caracteres con líneas largas), NO convertir en imagen.
    const insideLines = groupRunsIntoLines(insideRuns);
    const totalChars = insideLines.reduce((sum, l) => sum + l.text.length, 0);
    const longProseLines = insideLines.filter((l) => l.text.length > 55 && !l.runs.some((r) => r.rotated)).length;
    if (totalChars > 240 && longProseLines >= 3) continue;

    for (const r of insideRuns) consumedRunIds.add(r.id);
    const alt = insideLines.map((l) => l.text).join(" ").slice(0, 200) || "Gráfico o diagrama del PDF";
    regions.push({ kind: "vector", ...box, alt });
  }

  // 2. Fórmulas matemáticas complejas multinivel (fracciones con barra, integrales/sumatorios con límites).
  const freeRuns = runs.filter((r) => !consumedRunIds.has(r.id) && !r.rotated);
  // Buscar barras horizontales cortas/medianas candidatas a línea de fracción.
  const fracBars = visuals.hLines.filter((hl) => {
    const len = hl.x2 - hl.x1;
    if (len < 12 || len > pageWidth * 0.55 || hl.thickness > 3) return false;
    if (tableRects.some((t) => rectsOverlap({ left: hl.x1, right: hl.x2, top: hl.y - 2, bottom: hl.y + 2 }, t, 4))) return false;
    if (regions.some((rg) => rectsOverlap({ left: hl.x1, right: hl.x2, top: hl.y - 2, bottom: hl.y + 2 }, rg, 4))) return false;
    return true;
  });

  for (const bar of fracBars) {
    const above = freeRuns.filter(
      (r) =>
        !consumedRunIds.has(r.id) &&
        r.right >= bar.x1 - 4 &&
        r.left <= bar.x2 + 4 &&
        r.bottom <= bar.y + 4 &&
        bar.y - r.bottom <= bodySize * 1.9,
    );
    const below = freeRuns.filter(
      (r) =>
        !consumedRunIds.has(r.id) &&
        r.right >= bar.x1 - 4 &&
        r.left <= bar.x2 + 4 &&
        r.top >= bar.y - 4 &&
        r.top - bar.y <= bodySize * 1.9,
    );
    if (!above.length || !below.length) continue;

    // Expandir horizontalmente a toda la ecuación en esa franja vertical.
    const bandTop = Math.min(...above.map((r) => r.top)) - 4;
    const bandBottom = Math.max(...below.map((r) => r.bottom)) + 4;
    if (bandBottom - bandTop > bodySize * 7) continue;

    const eqRuns = freeRuns.filter((r) => !consumedRunIds.has(r.id) && r.bottom >= bandTop && r.top <= bandBottom);
    const eqText = eqRuns.map((r) => r.text).join(" ").trim();
    // Asegurar que no capturamos un párrafo de texto largo al lado de un subrayado.
    const words = eqText.split(/\s+/).filter((w) => /^[a-záéíóúüñ]{4,}$/i.test(w));
    if (words.length > 8) continue;

    const box = clampRect(
      {
        left: Math.min(bar.x1, ...eqRuns.map((r) => r.left)) - 8,
        top: Math.min(bandTop, ...eqRuns.map((r) => r.top)) - 6,
        right: Math.max(bar.x2, ...eqRuns.map((r) => r.right)) + 8,
        bottom: Math.max(bandBottom, ...eqRuns.map((r) => r.bottom)) + 6,
      },
      pageWidth,
      pageHeight,
    );
    for (const r of eqRuns) consumedRunIds.add(r.id);
    regions.push({ kind: "formula", ...box, alt: eqText ? `Fórmula: ${eqText.slice(0, 180)}` : "Fórmula matemática" });
  }

  // También detectar bloques aislados con densidad alta de símbolos/fuentes matemáticas y múltiples niveles verticales.
  const remainingLines = groupRunsIntoLines(runs.filter((r) => !consumedRunIds.has(r.id)));
  const yBands = [];
  for (const line of remainingLines) {
    const prev = yBands.at(-1);
    if (prev && line.top - prev.bottom <= bodySize * 0.45) {
      prev.lines.push(line);
      prev.top = Math.min(prev.top, line.top);
      prev.bottom = Math.max(prev.bottom, line.bottom);
      prev.left = Math.min(prev.left, line.left);
      prev.right = Math.max(prev.right, line.right);
    } else {
      yBands.push({ lines: [line], top: line.top, bottom: line.bottom, left: line.left, right: line.right });
    }
  }
  for (const band of yBands) {
    if (band.lines.length < 3 || band.bottom - band.top > bodySize * 6.5) continue;
    const bandRuns = band.lines.flatMap((l) => l.runs);
    const bandText = band.lines.map((l) => l.text).join(" ");
    const mathGlyphs = (bandText.match(MATH_GLYPHS_RE) || []).length;
    const mathRuns = bandRuns.filter((r) => r.math).length;
    const normalWords = bandText.split(/\s+/).filter((w) => /^[a-záéíóúüñ]{4,}$/i.test(w)).length;
    if ((mathGlyphs >= 3 || mathRuns >= 3) && normalWords <= 4) {
      const box = clampRect({ left: band.left - 8, top: band.top - 6, right: band.right + 8, bottom: band.bottom + 6 }, pageWidth, pageHeight);
      for (const r of bandRuns) consumedRunIds.add(r.id);
      regions.push({ kind: "formula", ...box, alt: `Fórmula: ${bandText.slice(0, 180)}` });
    }
  }

  return { regions, consumedRunIds };
}

// ---- Segmentación en bandas y detección de columnas ----

function findVerticalGutter(runs, pageWidth) {
  if (runs.length < 6) return null;
  const minX = Math.min(...runs.map((r) => r.left));
  const maxX = Math.max(...runs.map((r) => r.right));
  const span = maxX - minX;
  if (span < pageWidth * 0.45) return null;

  const searchStart = minX + span * 0.34;
  const searchEnd = minX + span * 0.66;
  let bestX = null;
  let bestGap = 0;

  for (let x = searchStart; x <= searchEnd; x += 4) {
    let crossing = 0;
    let leftMax = -Infinity;
    let rightMin = Infinity;
    let leftCount = 0;
    let rightCount = 0;
    for (const r of runs) {
      if (r.right <= x + 1) {
        leftCount++;
        if (r.right > leftMax) leftMax = r.right;
      } else if (r.left >= x - 1) {
        rightCount++;
        if (r.left < rightMin) rightMin = r.left;
      } else {
        crossing++;
      }
    }
    if (crossing > 0 || leftCount < 3 || rightCount < 3) continue;
    const gap = rightMin - leftMax;
    if (gap >= 9 && gap > bestGap) {
      bestGap = gap;
      bestX = (leftMax + rightMin) / 2;
    }
  }

  if (bestX === null) return null;

  // Verificar que izquierda y derecha coexisten verticalmente (son columnas paralelas, no bloques escalonados).
  const leftRuns = runs.filter((r) => r.right <= bestX + 1);
  const rightRuns = runs.filter((r) => r.left >= bestX - 1);
  const leftTop = Math.min(...leftRuns.map((r) => r.top));
  const leftBottom = Math.max(...leftRuns.map((r) => r.bottom));
  const rightTop = Math.min(...rightRuns.map((r) => r.top));
  const rightBottom = Math.max(...rightRuns.map((r) => r.bottom));
  const overlapY = Math.min(leftBottom, rightBottom) - Math.max(leftTop, rightTop);
  const totalY = Math.max(leftBottom, rightBottom) - Math.min(leftTop, rightTop);
  if (totalY <= 0 || overlapY < totalY * 0.3) return null;

  const leftLines = groupRunsIntoLines(leftRuns);
  const rightLines = groupRunsIntoLines(rightRuns);
  if (leftLines.length < 3 || rightLines.length < 3) return null;

  // Evitar confundir una lista clave-valor muy estrecha con dos columnas de texto.
  const leftSpan = Math.max(...leftRuns.map((r) => r.right)) - Math.min(...leftRuns.map((r) => r.left));
  const rightSpan = Math.max(...rightRuns.map((r) => r.right)) - Math.min(...rightRuns.map((r) => r.left));
  if (leftSpan < span * 0.25 || rightSpan < span * 0.25) return null;

  return { gutterX: bestX, leftRuns, rightRuns, leftLines, rightLines };
}

// Divide una página en bandas verticales respetando elementos a ancho completo
// (títulos, tablas anchas, figuras anchas) y columnas paralelas.
export function segmentPageIntoColumns(runs, visualsBlocks, pageWidth) {
  const validRuns = runs.filter((r) => !r.rotated && r.text.trim());
  if (!validRuns.length && !visualsBlocks.length) return { sections: [], multiColumn: false };

  // Primero buscar si existe un medianil dominante en el cuerpo de la página.
  const nonFullRuns = validRuns;
  const pageMinX = validRuns.length ? Math.min(...validRuns.map((r) => r.left)) : 0;
  const pageMaxX = validRuns.length ? Math.max(...validRuns.map((r) => r.right)) : pageWidth;
  const midX = (pageMinX + pageMaxX) / 2;

  // Separar líneas candidatas a ancho completo (que cruzan el centro con texto amplio o son títulos centrados/anchos).
  const approxLines = groupRunsIntoLines(nonFullRuns);
  const crossingRuns = new Set();
  for (const line of approxLines) {
    // Una línea que tiene algún fragmento cruzando la franja central [midX-6, midX+6]
    // y no tiene un gran hueco en el centro es a ancho completo.
    const hasCrossingRun = line.runs.some((r) => r.left < midX - 6 && r.right > midX + 6);
    if (hasCrossingRun) {
      for (const r of line.runs) crossingRuns.add(r.id);
    }
  }

  const candidateColRuns = validRuns.filter((r) => !crossingRuns.has(r.id));
  const gutter = findVerticalGutter(candidateColRuns, pageWidth);

  if (!gutter) {
    return {
      sections: [{ type: "single", runs: validRuns, visuals: visualsBlocks }],
      multiColumn: false,
    };
  }

  const { gutterX } = gutter;

  // Determinar qué bloques visuales o líneas a ancho completo actúan como barreras horizontales
  // que parten la página en bandas (p. ej. título y resumen arriba, dos columnas debajo).
  const barriers = [];
  for (const line of approxLines) {
    const crosses = line.runs.some((r) => r.left < gutterX - 4 && r.right > gutterX + 4);
    if (crosses) {
      barriers.push({ kind: "line", top: line.top, bottom: line.bottom, runs: line.runs });
    }
  }
  for (const vb of visualsBlocks) {
    if (vb.left < gutterX - 10 && vb.right > gutterX + 10) {
      barriers.push({ kind: "visual", top: vb.top, bottom: vb.bottom, visual: vb });
    }
  }
  barriers.sort((a, b) => a.top - b.top);

  // Construir bandas intercaladas: [zona columnas, barrera a ancho completo, zona columnas, ...]
  const sections = [];
  const barrierRunIds = new Set(barriers.filter((b) => b.kind === "line").flatMap((b) => b.runs.map((r) => r.id)));
  const barrierVisuals = new Set(barriers.filter((b) => b.kind === "visual").map((b) => b.visual));

  const freeRuns = validRuns.filter((r) => !barrierRunIds.has(r.id));
  const freeVisuals = visualsBlocks.filter((v) => !barrierVisuals.has(v));

  let cursorY = -Infinity;
  const flushRange = (fromY, toY) => {
    const bandRuns = freeRuns.filter((r) => r.top >= fromY && r.top < toY);
    const bandVisuals = freeVisuals.filter((v) => v.top >= fromY && v.top < toY);
    if (!bandRuns.length && !bandVisuals.length) return;

    const leftRuns = bandRuns.filter((r) => (r.left + r.right) / 2 < gutterX);
    const rightRuns = bandRuns.filter((r) => (r.left + r.right) / 2 >= gutterX);
    const leftVisuals = bandVisuals.filter((v) => (v.left + v.right) / 2 < gutterX);
    const rightVisuals = bandVisuals.filter((v) => (v.left + v.right) / 2 >= gutterX);

    if (leftRuns.length || leftVisuals.length) {
      sections.push({ type: "column", side: "left", runs: leftRuns, visuals: leftVisuals });
    }
    if (rightRuns.length || rightVisuals.length) {
      sections.push({ type: "column", side: "right", runs: rightRuns, visuals: rightVisuals });
    }
  };

  // Agrupar barreras contiguas sin columnas entre medias.
  let bi = 0;
  while (bi < barriers.length) {
    const bTop = barriers[bi].top;
    flushRange(cursorY, bTop);

    const fullRuns = [];
    const fullVisuals = [];
    let bBottom = barriers[bi].bottom;
    while (bi < barriers.length) {
      const next = barriers[bi];
      const hasColBetween = freeRuns.some((r) => r.top >= bBottom && r.bottom <= next.top);
      if (hasColBetween) break;
      if (next.kind === "line") fullRuns.push(...next.runs);
      else fullVisuals.push(next.visual);
      bBottom = Math.max(bBottom, next.bottom);
      bi++;
    }
    sections.push({ type: "single", runs: fullRuns, visuals: fullVisuals });
    cursorY = bBottom;
  }
  flushRange(cursorY, Infinity);

  return { sections, multiColumn: true };
}

// ---- Construcción de nodos ProseMirror (títulos, listas, párrafos, guiones) ----

function spansToPmContent(spans) {
  const out = [];
  for (const span of spans) {
    if (!span.text) continue;
    const marks = [];
    if (span.bold) marks.push({ type: "bold" });
    if (span.italic) marks.push({ type: "italic" });
    if (span.mono) marks.push({ type: "code" });
    if (span.link) {
      const href = safeLink(span.link);
      if (href) marks.push({ type: "link", attrs: { href } });
    }
    const prev = out.at(-1);
    const same =
      prev &&
      (prev.marks?.length || 0) === marks.length &&
      marks.every((m, idx) => prev.marks[idx]?.type === m.type && prev.marks[idx]?.attrs?.href === m.attrs?.href);
    if (same) {
      prev.text += span.text;
    } else {
      out.push(marks.length ? { type: "text", text: span.text, marks } : { type: "text", text: span.text });
    }
  }
  return out;
}

function cloneSpans(spans) {
  return spans.map((s) => ({ ...s }));
}

// Une dos secuencias de spans (línea anterior + siguiente), recomponiendo
// palabras partidas con guion al final de línea.
export function joinSpans(prevSpans, nextSpans) {
  const a = cloneSpans(prevSpans);
  const b = cloneSpans(nextSpans);
  if (!a.length) return b;
  if (!b.length) return a;

  const last = a[a.length - 1];
  const first = b[0];
  const lastText = last.text;
  const firstText = first.text;

  // Guion blando (\u00AD): siempre se quita y se une la palabra.
  const softHyphen = /\u00AD$/.test(lastText);
  // Guion normal o Unicode (\u2010) tras letra, seguido de minúscula al empezar la siguiente línea.
  const wordHyphen = /[\p{L}][-\u2010]$/u.test(lastText) && /^[\p{Ll}]/u.test(firstText);

  if (softHyphen || wordHyphen) {
    last.text = lastText.slice(0, -1);
    if (!last.text) a.pop();
    if (a.length && sameMarks(a[a.length - 1], first)) {
      a[a.length - 1].text += firstText;
      b.shift();
    }
    return [...a, ...b];
  }

  // Unión normal con espacio intermedio.
  const needSpace = !/\s$/.test(lastText) && !/^\s/.test(firstText);
  if (sameMarks(last, first)) {
    last.text += (needSpace ? " " : "") + firstText;
    b.shift();
    return [...a, ...b];
  }
  if (needSpace) last.text += " ";
  return [...a, ...b];
}

function stripLeadingPrefix(spans, charCount) {
  let rem = charCount;
  const out = [];
  for (const span of spans) {
    if (rem <= 0) {
      out.push({ ...span });
      continue;
    }
    if (span.text.length <= rem) {
      rem -= span.text.length;
    } else {
      out.push({ ...span, text: span.text.slice(rem) });
      rem = 0;
    }
  }
  if (out.length) out[0].text = out[0].text.replace(/^\s+/, "");
  return out.filter((s) => s.text.length > 0);
}

const BULLET_STRONG_RE = /^([•●○▪▫◦‣⁃·■□▸►❖➢➤])\s+(.+)$/;
const BULLET_DASH_RE = /^([-–—])\s+(.+)$/;
const ORDERED_NUM_RE = /^(\d{1,3})([.)])\s+(.+)$/;
const TERMINAL_PUNCT_RE = /[.!?:…»”"]\s*$/;

function parseListMarker(line, { allowDash = false } = {}) {
  const strong = line.text.match(BULLET_STRONG_RE);
  if (strong) {
    const prefixLen = line.text.indexOf(strong[2]);
    return { kind: "bullet", prefixLen, text: strong[2] };
  }
  if (allowDash) {
    const dash = line.text.match(BULLET_DASH_RE);
    if (dash) {
      const prefixLen = line.text.indexOf(dash[2]);
      return { kind: "bullet", prefixLen, text: dash[2] };
    }
  }
  const num = line.text.match(ORDERED_NUM_RE);
  if (num) {
    const start = Number(num[1]);
    // Evitar confundir un año como «2026. Resumen» con una lista numerada.
    if (start >= 1 && start <= 999) {
      const prefixLen = line.text.indexOf(num[3]);
      return { kind: "ordered", start, prefixLen, text: num[3] };
    }
  }
  return null;
}

function classifyHeadingLevel(line, bodySize, headingTiers) {
  const ratio = line.size / bodySize;
  const text = line.text.trim();
  if (!text || text.length > 165) return 0;

  const isSizedHeading = ratio >= 1.15 && !BULLET_STRONG_RE.test(text);
  const isBoldHeading =
    line.allBold &&
    ratio >= 0.98 &&
    text.length <= 105 &&
    !/[,;]$/.test(text) &&
    !BULLET_STRONG_RE.test(text);

  if (!isSizedHeading && !isBoldHeading) return 0;

  // Asignación directa compatible 1:1 con doc-editor.css (H1=22pt, H2=16pt, H3=13pt sobre 11pt).
  if (ratio >= 1.62) return 1;
  if (ratio >= 1.28) return 2;
  if (ratio >= 1.14) return 3;

  // Si los tamaños del documento forman niveles claros por debajo de 1.62, respetarlos.
  if (headingTiers?.length) {
    const idx = headingTiers.findIndex((t) => Math.abs(t - line.size) <= 1.2);
    if (idx === 0 && ratio >= 1.25) return 1;
    if (idx === 1 && ratio >= 1.12) return 2;
  }
  return isBoldHeading ? 3 : 0;
}

function median(values, fallback) {
  if (!values.length) return fallback;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function detectAlignment(line, colLeft, colRight, colWidth, bodySize) {
  if (colWidth < bodySize * 12) return null;
  const lineWidth = line.right - line.left;
  if (lineWidth >= colWidth * 0.84) return null;
  const leftMargin = line.left - colLeft;
  const rightMargin = colRight - line.right;
  if (leftMargin > 18 && rightMargin > 18 && Math.abs(leftMargin - rightMargin) <= Math.max(14, colWidth * 0.06)) {
    return "center";
  }
  if (leftMargin > colWidth * 0.35 && rightMargin <= 12) {
    return "right";
  }
  return null;
}

function buildBlocksForSection(section, bodySize, headingTiers, pageWidth, allowBorderlessTables) {
  const rawLines = groupRunsIntoLines(section.runs);

  // Tablas sin bordes dentro de secciones de una sola columna.
  let extraTables = [];
  let consumedLineIndices = new Set();
  if (allowBorderlessTables && section.type === "single" && rawLines.length >= 3) {
    const res = detectBorderlessTables(rawLines, pageWidth, bodySize);
    extraTables = res.tables;
    consumedLineIndices = res.consumedLines;
  }

  const textLines = rawLines.filter((_, idx) => !consumedLineIndices.has(idx));
  const visuals = [...section.visuals, ...extraTables].sort((a, b) => a.top - b.top);

  // Métricas de la columna para detectar sangrías, saltos de párrafo y alineación.
  const bodyLines = textLines.filter((l) => Math.abs(l.size - bodySize) <= bodySize * 0.25 && l.text.length >= 15);
  const colLeft = bodyLines.length ? Math.min(...bodyLines.map((l) => l.left)) : textLines.length ? Math.min(...textLines.map((l) => l.left)) : 0;
  const colRight = bodyLines.length ? Math.max(...bodyLines.map((l) => l.right)) : textLines.length ? Math.max(...textLines.map((l) => l.right)) : pageWidth;
  const colWidth = Math.max(bodySize * 10, colRight - colLeft);

  const gaps = [];
  for (let i = 1; i < bodyLines.length; i++) {
    const g = bodyLines[i].top - bodyLines[i - 1].bottom;
    if (g >= -2 && g <= bodySize * 2.4) gaps.push(g);
  }
  const normalLineGap = Math.max(1.5, median(gaps, bodySize * 0.35));

  // Intercalar líneas de texto y elementos visuales (imágenes, tablas, fórmulas) por coordenada vertical.
  const stream = [
    ...textLines.map((line) => ({ kind: "line", top: line.top, bottom: line.bottom, line })),
    ...visuals.map((v) => ({ kind: "visual", top: v.top, bottom: v.bottom, visual: v })),
  ].sort((a, b) => a.top - b.top);

  const blocks = [];
  let curParagraph = null;
  let curHeading = null;
  let curCode = null;
  let curList = null; // { kind: "bullet"|"ordered", start, items: [{ spans, markerX, textX, children: [] }] }

  const flushParagraph = () => {
    if (!curParagraph) return;
    const text = curParagraph.spans.map((s) => s.text).join("").trim();
    if (text) {
      const node = {
        type: "paragraph",
        ...(curParagraph.align ? { attrs: { textAlign: curParagraph.align } } : {}),
        content: spansToPmContent(curParagraph.spans),
      };
      node._meta = {
        endsWithHyphen: /[\p{L}][-\u00AD\u2010]$/u.test(text),
        endsWithTerminal: TERMINAL_PUNCT_RE.test(text),
        startsLower: /^[\p{Ll}]/u.test(text),
        startsIndented: curParagraph.startsIndented,
        endsShort: curParagraph.lastRight < colRight - Math.max(bodySize * 4, colWidth * 0.18),
        align: curParagraph.align || "left",
        spans: curParagraph.spans,
      };
      blocks.push(node);
    }
    curParagraph = null;
  };

  const flushHeading = () => {
    if (!curHeading) return;
    const text = curHeading.spans.map((s) => s.text).join("").trim();
    if (text) {
      blocks.push({
        type: "heading",
        attrs: { level: curHeading.level, ...(curHeading.align ? { textAlign: curHeading.align } : {}) },
        content: spansToPmContent(curHeading.spans),
      });
    }
    curHeading = null;
  };

  const flushCode = () => {
    if (!curCode) return;
    const text = curCode.lines.join("\n").trimEnd();
    if (text) {
      blocks.push({
        type: "codeBlock",
        content: [{ type: "text", text }],
      });
    }
    curCode = null;
  };

  const buildListNode = (list) => {
    const type = list.kind === "ordered" ? "orderedList" : "bulletList";
    const attrs = list.kind === "ordered" ? { start: list.start, type: null } : undefined;
    const items = list.items.map((item) => {
      const content = [{ type: "paragraph", content: spansToPmContent(item.spans) }];
      if (item.sublist) content.push(buildListNode(item.sublist));
      return { type: "listItem", content };
    });
    const node = attrs ? { type, attrs, content: items } : { type, content: items };
    node._listMeta = { kind: list.kind, start: list.start, count: list.items.length };
    return node;
  };

  const flushList = () => {
    if (!curList) return;
    if (curList.items.length) blocks.push(buildListNode(curList));
    curList = null;
  };

  const flushAll = () => {
    flushParagraph();
    flushHeading();
    flushCode();
    flushList();
  };

  for (let idx = 0; idx < stream.length; idx++) {
    const entry = stream[idx];
    if (entry.kind === "visual") {
      flushAll();
      const v = entry.visual;
      if (v.kind === "table") {
        blocks.push(v.node);
      } else if (v.kind === "image" || v.kind === "vector" || v.kind === "formula") {
        const widthPct = Math.round(Math.min(100, Math.max(18, ((v.width / Math.max(1, colWidth)) * 100))));
        const leftSpace = v.left - colLeft;
        const rightSpace = colRight - v.right;
        let align = "center";
        if (widthPct < 82) {
          if (leftSpace < 16 && rightSpace > 30) align = "left";
          else if (rightSpace < 16 && leftSpace > 30) align = "right";
        }
        blocks.push({
          type: "image",
          attrs: { image: v.imageId, alt: v.alt || "", width: widthPct, align },
          _visualRef: v,
        });
      }
      continue;
    }

    const line = entry.line;
    const prevEntry = idx > 0 && stream[idx - 1].kind === "line" ? stream[idx - 1].line : null;
    const nextEntry = idx + 1 < stream.length && stream[idx + 1].kind === "line" ? stream[idx + 1].line : null;
    const gapFromPrev = prevEntry ? line.top - prevEntry.bottom : Infinity;
    const gapToNext = nextEntry ? nextEntry.top - line.bottom : Infinity;
    const align = detectAlignment(line, colLeft, colRight, colWidth, bodySize);

    // 1. Código monoespaciado (2+ líneas seguidas o continuación de bloque de código).
    if (line.allMono && (curCode || (nextEntry?.allMono && gapToNext <= bodySize * 1.8))) {
      flushParagraph();
      flushHeading();
      flushList();
      if (!curCode || gapFromPrev > bodySize * 2.2) {
        flushCode();
        curCode = { lines: [line.text], lastBottom: line.bottom };
      } else {
        curCode.lines.push(line.text);
        curCode.lastBottom = line.bottom;
      }
      continue;
    } else {
      flushCode();
    }

    // 2. Comprobar título (antes que lista numerada para no romper «1. Introducción» en negrita/grande).
    let headingLevel = classifyHeadingLevel(line, bodySize, headingTiers);
    if (headingLevel === 3 && line.size <= bodySize * 1.12) {
      // Un texto en negrita del tamaño del cuerpo solo es título si está aislado
      // (no incrustado a continuación directa de un párrafo normal sin hueco).
      const isolatedBefore = !prevEntry || gapFromPrev > normalLineGap * 1.35 || prevEntry.size > bodySize * 1.15;
      const isolatedAfter = !nextEntry || gapToNext > normalLineGap * 1.2 || !nextEntry.allBold;
      const looksLikeList = Boolean(parseListMarker(line, { allowDash: false }));
      // Un título numerado en negrita tipo «1. Introducción» sí cuenta si está aislado y sin punto final.
      const numberedHeading = /^\d+(?:\.\d+)*\.?\s+\p{Lu}/u.test(line.text) && !/\.$/.test(line.text);
      if (!isolatedBefore || !isolatedAfter || (looksLikeList && !numberedHeading)) headingLevel = 0;
    }
    if (headingLevel > 0) {
      flushParagraph();
      flushList();
      if (curHeading && curHeading.level === headingLevel && gapFromPrev <= line.size * 0.9 && curHeading.align === align) {
        curHeading.spans = joinSpans(curHeading.spans, line.spans);
        curHeading.lastBottom = line.bottom;
      } else {
        flushHeading();
        curHeading = { level: headingLevel, align, spans: cloneSpans(line.spans), lastBottom: line.bottom };
      }
      continue;
    } else {
      flushHeading();
    }

    // 3. Listas con viñetas y listas numeradas.
    const nextHasDash = nextEntry ? BULLET_DASH_RE.test(nextEntry.text) : false;
    const allowDash = Boolean(curList?.kind === "bullet" || nextHasDash || line.left > colLeft + bodySize * 0.6);
    const marker = parseListMarker(line, { allowDash });
    if (marker) {
      flushParagraph();
      const itemSpans = stripLeadingPrefix(line.spans, marker.prefixLen);
      const item = { spans: itemSpans.length ? itemSpans : cloneSpans(line.spans), markerX: line.left, bottom: line.bottom, sublist: null };

      if (curList) {
        const rootMarkerX = curList.items[0].markerX;
        // Sublista anidada si está claramente más sangrada que la lista padre.
        if (line.left >= rootMarkerX + Math.max(10, bodySize * 0.9)) {
          const parentItem = curList.items[curList.items.length - 1];
          if (!parentItem.sublist || parentItem.sublist.kind !== marker.kind) {
            parentItem.sublist = { kind: marker.kind, start: marker.start || 1, items: [item] };
          } else {
            parentItem.sublist.items.push(item);
          }
          continue;
        }
        if (curList.kind === marker.kind && gapFromPrev <= bodySize * 2.5) {
          curList.items.push(item);
          continue;
        }
        flushList();
      }
      curList = { kind: marker.kind, start: marker.start || 1, items: [item] };
      continue;
    }

    // Continuación de un elemento de lista que ocupa varias líneas.
    if (curList && gapFromPrev <= Math.max(normalLineGap * 1.45, bodySize * 0.85)) {
      const lastItem = curList.items[curList.items.length - 1];
      const activeItem = lastItem.sublist ? lastItem.sublist.items[lastItem.sublist.items.length - 1] : lastItem;
      const lastText = activeItem.spans.map((s) => s.text).join("").trim();
      const indentedToText = line.left >= activeItem.markerX + bodySize * 0.35;
      const continuesSentence = !TERMINAL_PUNCT_RE.test(lastText) || /[\p{L}][-\u00AD\u2010]$/u.test(lastText);
      if (indentedToText || (continuesSentence && line.left >= colLeft - 2)) {
        activeItem.spans = joinSpans(activeItem.spans, line.spans);
        activeItem.bottom = line.bottom;
        continue;
      }
    }
    flushList();

    // 4. Párrafos normales: unir líneas del mismo párrafo o iniciar uno nuevo.
    const startsIndented = line.left > colLeft + Math.max(8, bodySize * 0.85) && !align;
    let newParagraph = !curParagraph;
    if (curParagraph) {
      const prevText = curParagraph.spans.map((s) => s.text).join("").trim();
      const prevEndedHyphen = /[\p{L}][-\u00AD\u2010]$/u.test(prevText);
      const prevEndedTerminal = TERMINAL_PUNCT_RE.test(prevText);
      const prevEndedShort = curParagraph.lastRight < colRight - Math.max(bodySize * 3.8, colWidth * 0.15);
      const largeGap = gapFromPrev > Math.max(normalLineGap * 1.38, bodySize * 0.65);

      if (curParagraph.align !== align) newParagraph = true;
      else if (largeGap && !prevEndedHyphen) newParagraph = true;
      else if (startsIndented && !prevEndedHyphen && !/[,;]\s*$/.test(prevText)) newParagraph = true;
      else if (prevEndedShort && prevEndedTerminal) newParagraph = true;
    }

    if (newParagraph) {
      flushParagraph();
      curParagraph = {
        align,
        startsIndented,
        spans: cloneSpans(line.spans),
        lastBottom: line.bottom,
        lastRight: line.right,
      };
    } else {
      curParagraph.spans = joinSpans(curParagraph.spans, line.spans);
      curParagraph.lastBottom = line.bottom;
      curParagraph.lastRight = line.right;
    }
  }

  flushAll();
  return blocks;
}

// ---- Unión de párrafos y listas entre columnas y entre páginas ----

function mergeBlocksAcrossBoundaries(blockGroups) {
  const out = [];
  for (const group of blockGroups) {
    for (let i = 0; i < group.length; i++) {
      const next = group[i];
      const prev = out.at(-1);

      // Solo intentar fusionar el primer bloque de cada grupo (cambio de columna o de página).
      if (i === 0 && prev) {
        if (prev.type === "paragraph" && next.type === "paragraph" && prev._meta && next._meta) {
          const sameAlign = prev._meta.align === next._meta.align && prev._meta.align === "left";
          const shouldMerge =
            sameAlign &&
            (prev._meta.endsWithHyphen ||
              (!prev._meta.endsWithTerminal && !next._meta.startsIndented && (!prev._meta.endsShort || next._meta.startsLower)) ||
              (!prev._meta.endsWithTerminal && next._meta.startsLower));
          if (shouldMerge) {
            const joined = joinSpans(prev._meta.spans, next._meta.spans);
            const joinedText = joined.map((s) => s.text).join("").trim();
            prev.content = spansToPmContent(joined);
            prev._meta = {
              ...next._meta,
              startsIndented: prev._meta.startsIndented,
              spans: joined,
              endsWithHyphen: /[\p{L}][-\u00AD\u2010]$/u.test(joinedText),
              endsWithTerminal: TERMINAL_PUNCT_RE.test(joinedText),
            };
            continue;
          }
        }
        // Unir listas continuas partidas por un salto de página o columna.
        if (prev._listMeta && next._listMeta && prev._listMeta.kind === next._listMeta.kind) {
          const continuousOrdered =
            prev._listMeta.kind === "bullet" || next._listMeta.start === prev._listMeta.start + prev._listMeta.count;
          if (continuousOrdered) {
            prev.content.push(...next.content);
            prev._listMeta.count += next._listMeta.count;
            continue;
          }
        }
      }
      out.push(next);
    }
  }

  // Limpiar metadatos internos antes de pasar por sanitizeDoc.
  for (const block of out) {
    delete block._meta;
    delete block._listMeta;
    delete block._visualRef;
  }
  return out;
}

// ---- Pipeline puro sobre páginas ya extraídas (testeable en Node sin DOM) ----

export function convertExtractedPages(pages, options = {}) {
  if (!pages.length) {
    return { doc: sanitizeDoc({ type: "doc", content: [{ type: "paragraph" }] }), stats: { pages: 0, headings: 0, tables: 0, images: 0, lists: 0, multiColumnPages: 0 } };
  }

  const bodySize = computeBodyFontSize(pages);
  const excludedHeaders = detectRepeatedHeadersFooters(pages, bodySize);

  // Recoger niveles de tamaño de título en todo el documento para coherencia global.
  const headingSizeCandidates = [];
  for (let p = 0; p < pages.length; p++) {
    const filtered = pages[p].runs.filter((r) => !excludedHeaders[p].has(r.id));
    for (const line of groupRunsIntoLines(filtered)) {
      if (line.size >= bodySize * 1.15 && line.text.length < 160) headingSizeCandidates.push(line.size);
    }
  }
  const headingTiers = clusterValues(headingSizeCandidates, 1.2).sort((a, b) => b - a);

  const blockGroups = [];
  const stats = {
    pages: pages.length,
    bodySize,
    headings: 0,
    tables: 0,
    images: 0,
    complexRegions: 0,
    lists: 0,
    removedHeaderFooterRuns: 0,
    multiColumnPages: 0,
  };

  for (let p = 0; p < pages.length; p++) {
    const page = pages[p];
    const visuals = page.visuals || { images: [], hLines: [], vLines: [], shadedRects: [], vectorPrimitives: [], hasFullPageImage: false };
    const excluded = excludedHeaders[p];
    stats.removedHeaderFooterRuns += excluded.size;

    const activeRuns = page.runs.filter((r) => !excluded.has(r.id));

    // 1. Tablas con bordes.
    const borderedTables = detectBorderedTables(activeRuns, visuals.hLines, visuals.vLines, visuals.shadedRects, page.width, bodySize);
    const tableRunIds = new Set();
    for (const t of borderedTables) for (const id of t.consumedRunIds) tableRunIds.add(id);

    const afterTablesRuns = activeRuns.filter((r) => !tableRunIds.has(r.id));

    // 2. Zonas complejas (dibujos vectoriales y fórmulas multinivel).
    const { regions: complexRegions, consumedRunIds: complexRunIds } = detectComplexRegions(
      afterTablesRuns,
      visuals,
      borderedTables,
      page.width,
      page.height,
      bodySize,
    );
    const textRuns = afterTablesRuns.filter((r) => !complexRunIds.has(r.id));

    // 3. Imágenes embebidas (descartando las que ya queden dentro de una tabla o zona compleja, o portadas/fondos con texto encima).
    const embeddedImages = visuals.images
      .filter((img) => {
        if (borderedTables.some((t) => overlapArea(img, t) > img.area * 0.5)) return false;
        if (complexRegions.some((rg) => overlapArea(img, rg) > img.area * 0.5)) return false;
        // Si la imagen está debajo de mucho texto (fondo decorativo), no insertarla como foto suelta.
        const coveredRuns = textRuns.filter((r) => {
          const cx = (r.left + r.right) / 2;
          const cy = (r.top + r.bottom) / 2;
          return cx >= img.left && cx <= img.right && cy >= img.top && cy <= img.bottom;
        });
        const coveredChars = coveredRuns.reduce((sum, r) => sum + r.text.trim().length, 0);
        if (coveredChars > 40) return false;
        return true;
      })
      .map((img) => ({
        kind: "image",
        ...img,
        imageId: img.imageId || options.allocateVisual?.(p, img, "image") || "",
        alt: img.alt || `Imagen de la página ${page.pageNumber || p + 1}`,
      }))
      .filter((img) => img.imageId);

    const complexBlocks = complexRegions
      .map((rg) => ({
        ...rg,
        imageId: rg.imageId || options.allocateVisual?.(p, rg, rg.kind) || "",
      }))
      .filter((rg) => rg.imageId);

    // Página parcialmente escaneada (sin texto útil pero con imagen de página entera).
    if (!textRuns.length && !borderedTables.length && !embeddedImages.length && !complexBlocks.length && visuals.hasFullPageImage) {
      const fullRect = { left: 0, top: 0, right: page.width, bottom: page.height, width: page.width, height: page.height };
      const imageId = options.allocateVisual?.(p, fullRect, "scanned-page") || "";
      if (imageId) {
        embeddedImages.push({ kind: "image", ...fullRect, imageId, alt: `Página ${page.pageNumber || p + 1} (imagen)` });
      }
    }

    const visualBlocks = [...borderedTables, ...embeddedImages, ...complexBlocks];
    const { sections, multiColumn } = segmentPageIntoColumns(textRuns, visualBlocks, page.width);
    if (multiColumn) stats.multiColumnPages++;

    for (const section of sections) {
      const built = buildBlocksForSection(section, bodySize, headingTiers, page.width, !multiColumn);
      if (built.length) blockGroups.push(built);
    }

    stats.tables += borderedTables.length;
    stats.images += embeddedImages.length;
    stats.complexRegions += complexBlocks.length;
  }

  const merged = mergeBlocksAcrossBoundaries(blockGroups);
  if (Array.isArray(options.appendBlocks) && options.appendBlocks.length) {
    merged.push(...options.appendBlocks);
  }

  // Contar estadísticas finales sobre el árbol limpio.
  const doc = sanitizeDoc({ type: "doc", content: merged });
  for (const node of doc.content) {
    if (node.type === "heading") stats.headings++;
    else if (node.type === "table") stats.tables++;
    else if (node.type === "bulletList" || node.type === "orderedList") stats.lists++;
  }

  return { doc, stats };
}

// ---- Adaptador para documentos de pdf.js (navegador y Node) ----

async function yieldTick() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function checkAbort(signal) {
  if (signal?.aborted) throw new ConversionCancelledError();
}

function resolveFontInfoMap(page, styles, fontNames) {
  const map = new Map();
  const all = new Set([...Object.keys(styles || {}), ...(fontNames || [])]);
  for (const name of all) {
    let fontObj = null;
    try {
      if (page.commonObjs?.has(name)) fontObj = page.commonObjs.get(name);
    } catch {}
    map.set(name, classifyFont(name, styles?.[name] || null, fontObj));
  }
  return map;
}

async function extractPageFromPdf(pdfDoc, pageNumber, { pdfjsOps = DEFAULT_OPS, includeVisuals = true, getPageOcr = null } = {}) {
  const page = await pdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const [textContent, annotations, opList] = await Promise.all([
    page.getTextContent({ includeMarkedContent: false }),
    page.getAnnotations({ intent: "display" }).catch(() => []),
    includeVisuals ? page.getOperatorList().catch(() => null) : Promise.resolve(null),
  ]);

  const links = [];
  let hasFormWidgets = false;
  for (const annot of annotations || []) {
    if (annot.subtype === "Widget") hasFormWidgets = true;
    if (annot.subtype === "Link" && (annot.url || annot.unsafeUrl) && Array.isArray(annot.rect)) {
      const href = safeLink(annot.url || annot.unsafeUrl);
      if (!href) continue;
      const vr = viewport.convertToViewportRectangle(annot.rect);
      links.push({ ...normalizeRect(vr[0], vr[1], vr[2], vr[3]), href });
    }
  }

  const visuals = opList
    ? extractPageVisuals(opList, viewport.transform, viewport.width, viewport.height, pdfjsOps)
    : { images: [], hLines: [], vLines: [], shadedRects: [], vectorPrimitives: [], fonts: new Set(), hasFullPageImage: false };

  const fontInfoMap = resolveFontInfoMap(page, textContent.styles, visuals.fonts);
  let runs = extractTextRuns(textContent, fontInfoMap, viewport.transform, viewport.width, viewport.height, links);

  // Si la página no tiene capa de texto nativa pero Paper Reader ya la reconoció con OCR, reutilizarlo.
  if (runs.reduce((sum, r) => sum + r.text.trim().length, 0) < 15 && getPageOcr) {
    const ocr = getPageOcr(pageNumber);
    if (ocr?.lines?.length) {
      let id = 1;
      const ocrRuns = [];
      for (const entry of ocr.lines) {
        if (!Array.isArray(entry)) continue;
        const words = Array.isArray(entry[0]) ? entry : [entry];
        for (const word of words) {
          const [str, rx, ry, rw, rh] = word;
          const text = cleanPdfText(str);
          if (!text.trim()) continue;
          const left = Number(rx) * viewport.width;
          const top = Number(ry) * viewport.height;
          const width = Math.max(1, Number(rw) * viewport.width);
          const height = Math.max(6, Number(rh) * viewport.height);
          ocrRuns.push({
            id: id++,
            text,
            left,
            top,
            right: left + width,
            bottom: top + height,
            width,
            height,
            baselineY: top + height * 0.82,
            size: Math.max(6, height * 0.85),
            bold: false,
            italic: false,
            mono: false,
            math: false,
            rotated: false,
            link: "",
            hasEOL: false,
          });
        }
      }
      if (ocrRuns.length) runs = ocrRuns;
    }
  }

  return {
    pageNumber,
    width: viewport.width,
    height: viewport.height,
    runs,
    visuals,
    hasFormWidgets,
    page,
  };
}

// Recorte de una zona de página PDF a PNG/JPEG usando un canvas temporal en el navegador.
async function defaultBrowserCropper(pdfDoc, pageNumber, rect, kind) {
  if (typeof document === "undefined") return null;
  const page = await pdfDoc.getPage(pageNumber);
  const baseVp = page.getViewport({ scale: 1 });
  // Escala nítida (~2x, limitada a 1600 px de ancho para controlar memoria y peso del .paperdoc).
  const targetScale = Math.min(2.2, Math.max(1.4, 1400 / Math.max(1, baseVp.width)));
  const vp = page.getViewport({ scale: targetScale });

  const sx = Math.max(0, Math.floor(rect.left * targetScale));
  const sy = Math.max(0, Math.floor(rect.top * targetScale));
  const sw = Math.max(2, Math.min(Math.ceil(vp.width) - sx, Math.ceil(rect.width * targetScale)));
  const sh = Math.max(2, Math.min(Math.ceil(vp.height) - sy, Math.ceil(rect.height * targetScale)));

  // Renderizar directamente la zona recortada desplazando el contexto (evita un canvas gigante de página entera).
  const canvas = document.createElement("canvas");
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, sw, sh);

  const task = page.render({
    canvasContext: ctx,
    viewport: vp,
    transform: [1, 0, 0, 1, -sx, -sy],
  });
  await task.promise;

  // Fórmulas y diagramas en PNG (nítidos); fotos grandes en JPEG para reducir tamaño.
  const useJpeg = kind === "image" && sw * sh > 90_000;
  const mime = useJpeg ? "image/jpeg" : "image/png";
  const quality = useJpeg ? 0.88 : undefined;
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, quality));
  // Liberar memoria del canvas cuanto antes.
  canvas.width = 0;
  canvas.height = 0;
  return blob;
}

// ---- Análisis previo (antes de convertir) ----
// Muestrea unas pocas páginas rápidamente para avisar si el PDF es escaneado,
// un formulario o tiene un diseño complejo, y explicar qué cambiará.
export async function analyzePdfForConversion(pdfDoc, pageNumbers, { pdfjsOps = DEFAULT_OPS, signal = null, getPageOcr = null } = {}) {
  const total = pageNumbers.length;
  // Muestrear hasta 10 páginas representativas (inicio, medio y final).
  const sample = [];
  if (total <= 10) {
    sample.push(...pageNumbers);
  } else {
    const picks = new Set([0, 1, 2, 3, Math.floor(total * 0.25), Math.floor(total * 0.5), Math.floor(total * 0.75), total - 2, total - 1]);
    for (const idx of picks) if (idx >= 0 && idx < total) sample.push(pageNumbers[idx]);
  }

  let totalChars = 0;
  let emptyTextPages = 0;
  let scannedLikePages = 0;
  let hasForms = Boolean(pdfDoc.isPureXfa);
  const isXfa = Boolean(pdfDoc.isPureXfa);
  let hasMultiColumn = false;
  let hasTables = false;
  let hasComplexGraphics = false;
  let hasImages = false;

  const sampledPages = [];
  for (const num of sample) {
    checkAbort(signal);
    const extracted = await extractPageFromPdf(pdfDoc, num, { pdfjsOps, includeVisuals: true, getPageOcr });
    sampledPages.push(extracted);
    const chars = extracted.runs.reduce((sum, r) => sum + r.text.trim().length, 0);
    totalChars += chars;
    if (chars < 15) {
      emptyTextPages++;
      if (extracted.visuals.hasFullPageImage || extracted.visuals.images.length > 0) scannedLikePages++;
    }
    if (extracted.hasFormWidgets) hasForms = true;
    if (extracted.visuals.images.length > 0) hasImages = true;
  }

  const bodySize = computeBodyFontSize(sampledPages);
  for (const page of sampledPages) {
    const bordered = detectBorderedTables(page.runs, page.visuals.hLines, page.visuals.vLines, page.visuals.shadedRects, page.width, bodySize);
    if (bordered.length) hasTables = true;
    const { regions } = detectComplexRegions(page.runs, page.visuals, bordered, page.width, page.height, bodySize);
    if (regions.length) hasComplexGraphics = true;
    const seg = segmentPageIntoColumns(page.runs, [], page.width);
    if (seg.multiColumn) hasMultiColumn = true;
  }

  const isScanned = sampledPages.length > 0 && emptyTextPages === sampledPages.length && totalChars < 20;
  const partiallyScanned = !isScanned && scannedLikePages > 0;
  const complexLayout = hasMultiColumn || hasComplexGraphics || hasTables;

  const warnings = [];
  if (isScanned) {
    warnings.push({
      level: "error",
      code: "scanned",
      text: "Este PDF parece escaneado y no tiene texto seleccionable. No se creará un documento vacío: ejecuta primero «Reconocer texto (OCR)» para poder convertirlo.",
    });
  } else {
    if (isXfa) {
      warnings.push({
        level: "warn",
        code: "xfa",
        text: "Es un formulario XFA dinámico: los campos rellenables se convertirán en texto o diseño simplificado y no seguirán siendo un formulario interactivo.",
      });
    } else if (hasForms) {
      warnings.push({
        level: "warn",
        code: "form",
        text: "Contiene campos de formulario: se pasará el texto base al documento, pero los campos interactivos y casillas dejarán de ser rellenables.",
      });
    }
    if (hasMultiColumn) {
      warnings.push({
        level: "info",
        code: "columns",
        text: "Tiene texto en varias columnas: se reunirá en una sola columna editable siguiendo el orden de lectura.",
      });
    }
    if (hasComplexGraphics) {
      warnings.push({
        level: "info",
        code: "complex",
        text: "Incluye dibujos vectoriales o fórmulas complejas: esas zonas entrarán como imágenes en su sitio para que no se pierdan.",
      });
    }
    if (hasTables) {
      warnings.push({
        level: "info",
        code: "tables",
        text: "Incluye tablas: se conservarán cuando su estructura sea clara y, en caso de duda, pasarán como texto ordenado.",
      });
    }
    if (partiallyScanned) {
      warnings.push({
        level: "warn",
        code: "partial-scan",
        text: "Algunas páginas no tienen texto (solo imagen): entrarán como imagen en el documento. Si quieres editar su texto, usa antes «Reconocer texto (OCR)».",
      });
    }
  }

  return {
    isScanned,
    partiallyScanned,
    isXfa,
    hasForms,
    hasMultiColumn,
    hasTables,
    hasComplexGraphics,
    hasImages,
    complexLayout,
    sampledCount: sampledPages.length,
    totalSelected: total,
    estimatedChars: sampledPages.length ? Math.round((totalChars / sampledPages.length) * total) : 0,
    warnings,
  };
}

// ---- Conversión completa desde pdf.js a { doc, images, stats } ----

export async function convertPdfToDocument(
  pdfDoc,
  pageNumbers,
  { pdfjsOps = DEFAULT_OPS, signal = null, onProgress = null, renderRegion = null, appendBlocks = null, getPageOcr = null } = {},
) {
  const total = pageNumbers.length;
  const pages = [];

  for (let i = 0; i < total; i++) {
    checkAbort(signal);
    const pageNumber = pageNumbers[i];
    onProgress?.({ phase: "extract", done: i, total, pageNumber, message: `Leyendo página ${i + 1} de ${total}…` });
    const extracted = await extractPageFromPdf(pdfDoc, pageNumber, { pdfjsOps, includeVisuals: true, getPageOcr });
    // No retener referencia a `page` en memoria durante documentos de 200 páginas.
    pages.push({
      pageNumber: extracted.pageNumber,
      width: extracted.width,
      height: extracted.height,
      runs: extracted.runs,
      visuals: extracted.visuals,
    });
    // Ceder el hilo para que la interfaz siga viva y se pueda cancelar al instante.
    if (i % 2 === 1 || total <= 15) await yieldTick();
  }

  checkAbort(signal);
  onProgress?.({ phase: "structure", done: total, total, message: "Ordenando texto, títulos y párrafos…" });
  await yieldTick();

  const pendingCrops = [];
  const allocateVisual = (pageIdx, rect, kind) => {
    const id = randomId();
    pendingCrops.push({ id, pageNumber: pages[pageIdx].pageNumber, rect, kind });
    return id;
  };

  const { doc, stats } = convertExtractedPages(pages, { allocateVisual, appendBlocks });
  const images = new Map();

  // Recortar solo las zonas que realmente se han incluido como imagen (en PDFs de solo texto: 0 recortes).
  if (pendingCrops.length) {
    const cropper = renderRegion || ((num, rect, kind) => defaultBrowserCropper(pdfDoc, num, rect, kind));
    for (let i = 0; i < pendingCrops.length; i++) {
      checkAbort(signal);
      const crop = pendingCrops[i];
      onProgress?.({
        phase: "images",
        done: i,
        total: pendingCrops.length,
        message: `Extrayendo imagen ${i + 1} de ${pendingCrops.length}…`,
      });
      try {
        const blob = await cropper(crop.pageNumber, crop.rect, crop.kind);
        if (blob && blob.size > 0) images.set(crop.id, blob);
      } catch (error) {
        console.warn("No se pudo recortar una zona del PDF", crop.pageNumber, error);
      }
      await yieldTick();
    }
  }

  checkAbort(signal);
  // Quitar nodos de imagen cuyo recorte falló (para no dejar huecos rotos).
  const finalDoc = sanitizeDoc({
    type: "doc",
    content: doc.content.filter((node) => node.type !== "image" || images.has(node.attrs?.image)),
  });

  onProgress?.({ phase: "done", done: total, total, message: "Documento listo" });
  return { doc: finalDoc, images, stats };
}
