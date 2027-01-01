// Convierte PDF desde Node y mide el resultado, sin abrir la app:
//   node medir-conversion.mjs [--ver] [--json salida.json] archivo.pdf…
import { writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { CONVERT_FIXTURES } from "./convert-fixtures.mjs";
import { coverage, documentText, openPdf, outline, pdfWords } from "./convert-metrics.mjs";
import { convertPdfToDocument } from "../../pdf-to-doc.js";

const args = process.argv.slice(2);
const show = args.includes("--ver");
const json = args.includes("--json") ? args[args.indexOf("--json") + 1] : "";
const files = args.filter((arg) => /\.pdf$/i.test(arg));
const PNG = new Blob([Uint8Array.from([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
const rows = [];
for (const file of files) {
  const name = basename(file);
  const row = { name };
  try {
    const pdf = await openPdf(file);
    row.pages = pdf.numPages;
    const pages = Array.from({ length: Math.min(pdf.numPages, 220) }, (_, index) => index + 1);
    const expected = Object.values(CONVERT_FIXTURES).find((fixture) => fixture.archivo === name);
    const skip = [...(expected?.cabecerasRepetidas || []), ...(expected?.patronPieRepetido ? [expected.patronPieRepetido] : [])];
    const start = performance.now();
    const { doc, stats } = await convertPdfToDocument(pdf, pages, { renderRegion: async () => PNG });
    row.ms = Math.round(performance.now() - start);
    const { ratio, letters, total, missing } = coverage(await pdfWords(pdf, { skip, pages: pages.length }), doc, expected ? [] : stats.dropped);
    Object.assign(row, { words: total, letters: Math.floor(letters * 1000) / 10, coverage: Math.floor(ratio * 1000) / 10, missing: missing.slice(0, 14).join(" "), stats });
    row.lost = (expected?.frasesClave || []).filter((phrase) => !documentText(doc).includes(phrase));
    if (show) console.log(`\n===== ${name}\n${outline(doc)}`);
    await pdf.destroy();
  } catch (error) {
    row.error = error.message;
  }
  rows.push(row);
  console.log(`${name}: ${row.error ? `ERROR ${row.error}` : `${row.coverage}% de ${row.words} palabras · ${row.letters}% letras · ${row.pages} pág. · ${row.ms} ms${row.lost.length ? ` · FALTAN FRASES: ${row.lost.join(" | ")}` : ""}${row.missing ? ` · falta: ${row.missing}` : ""}`}`);
}
if (json) await writeFile(json, JSON.stringify(rows, null, 1));
process.exit(0);
