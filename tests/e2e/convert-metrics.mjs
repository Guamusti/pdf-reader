// Mide qué parte del texto de un PDF llega al documento convertido.
// El original se lee directamente con pdf.js, sin pasar por el conversor.
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const ASSETS = fileURLToPath(new URL("./node_modules/pdfjs-dist/", import.meta.url));

export async function openPdf(path) {
  const data = new Uint8Array(await readFile(path));
  return pdfjs.getDocument({ data, verbosity: 0, enableXfa: true, cMapUrl: `${ASSETS}cmaps/`, cMapPacked: true, standardFontDataUrl: `${ASSETS}standard_fonts/` }).promise;
}
// Solo letras y cifras: así un guion de final de línea o un espacio de más no
// cuentan como texto perdido.
export const letters = (text) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const words = (text) => text.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export async function pdfWords(pdf, { skip = [], pages = pdf.numPages } = {}) {
  const out = [];
  for (let n = 1; n <= pages; n++) {
    const { items } = await (await pdf.getPage(n)).getTextContent();
    const lines = items.map((item) => item.str + (item.hasEOL ? "\n" : "")).join("").split("\n");
    out.push(...words(lines.filter((line) => !skip.some((pattern) => (pattern instanceof RegExp ? pattern.test(line.trim()) : pattern === line.trim()))).join("\n")));
  }
  return out;
}
// Texto del documento tal como se lee, con los números de las listas.
export function documentText(doc) {
  const out = [];
  const inline = (node) => (node.type === "text" ? node.text : node.type === "hardBreak" ? "\n" : (node.content || []).map(inline).join(""));
  const visit = (node) => {
    if (["paragraph", "heading", "codeBlock"].includes(node.type)) out.push(inline(node));
    else if (node.type === "image") out.push(node.attrs.alt || "");
    else
      (node.content || []).forEach((child, index) => {
        if (node.type === "orderedList") out.push(String((node.attrs?.start ?? 1) + index));
        visit(child);
      });
  };
  visit(doc);
  return out.join("\n");
}
// Cada palabra del original se busca en el documento, tantas veces como salga.
// Las que faltan se comprueban también pegadas (palabras partidas o fundidas).
// `dropped`: líneas quitadas a propósito (cabeceras), para no contarlas como pérdida.
export function coverage(source, doc, dropped = []) {
  const text = [documentText(doc), ...dropped].join("\n");
  const available = new Map();
  for (const word of words(text)) available.set(word, (available.get(word) || 0) + 1);
  const all = letters(text);
  const missing = [];
  let found = 0;
  for (const word of source) {
    const left = available.get(word) || 0;
    if (left) available.set(word, left - 1);
    if (left || (word.length > 1 && all.includes(word))) found++;
    else missing.push(word);
  }
  // Recuento por letras: no depende de dónde ponga cada uno los espacios.
  const count = new Map();
  for (const char of all) count.set(char, (count.get(char) || 0) + 1);
  let letterTotal = 0, letterFound = 0;
  for (const char of letters(source.join(""))) {
    const left = count.get(char) || 0;
    letterTotal++;
    if (left) letterFound++, count.set(char, left - 1);
  }
  return { total: source.length, found, ratio: source.length ? found / source.length : 1, letters: letterTotal ? letterFound / letterTotal : 1, missing };
}
export function outline(doc) {
  const plain = (node) => (node.type === "text" ? node.text : node.type === "hardBreak" ? "⏎" : (node.content || []).map(plain).join(""));
  const marked = (node) => (node.type === "text" ? (node.marks || []).reduce((text, mark) => ({ bold: `**${text}**`, italic: `_${text}_`, code: `\`${text}\``, link: `[${text}](${mark.attrs?.href})` })[mark.type] || text, node.text) : node.type === "hardBreak" ? "⏎" : (node.content || []).map(marked).join(""));
  const show = (node, indent) => {
    const pad = "  ".repeat(indent);
    if (node.type === "heading") return `${pad}${"#".repeat(node.attrs.level)} ${plain(node)}`;
    if (node.type === "image") return `${pad}[imagen ${node.attrs.width}% ${node.attrs.align}] ${node.attrs.alt}`;
    if (node.type === "table") return node.content.map((row) => `${pad}| ${row.content.map((cell) => (cell.type === "tableHeader" ? "*" : "") + cell.content.map(plain).join(" / ")).join(" | ")} |`).join("\n");
    if (/List$/.test(node.type)) return node.content.map((item, index) => item.content.map((child, k) => (k ? show(child, indent + 1) : `${pad}${node.type === "orderedList" ? `${node.attrs.start + index}.` : "-"} ${marked(child)}`)).join("\n")).join("\n");
    if (node.type === "codeBlock") return `${pad}\`\`\`\n${plain(node)}\n${pad}\`\`\``;
    return `${pad}¶${node.attrs?.textAlign ? `(${node.attrs.textAlign})` : ""} ${marked(node)}`;
  };
  return doc.content.map((node) => show(node, 0)).join("\n");
}
