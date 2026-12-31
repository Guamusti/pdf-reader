// Prepara la carpeta dist-escritorio/ que empaqueta Tauri v2:
// - Copia los archivos web de la raíz (sin sw.js: en escritorio no hace falta service worker).
// - Incluye sin conexión pdf.js (con cmaps y fuentes estándar), pdf-lib y KaTeX (con fuentes woff2).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const raiz = fileURLToPath(new URL("../", import.meta.url));
const destino = path.join(raiz, "dist-escritorio");
const modulos = path.join(raiz, "desktop", "node_modules");

if (!fs.existsSync(modulos)) {
  console.error("Faltan las dependencias de escritorio. Ejecuta: npm --prefix desktop install");
  process.exit(1);
}

fs.rmSync(destino, { recursive: true, force: true });
fs.mkdirSync(destino, { recursive: true });

const extensionesWeb = new Set([".html", ".js", ".css", ".svg", ".png", ".wasm", ".json"]);
const excluidos = new Set([
  "sw.js",
  "package.json",
  "package-lock.json",
  "vercel.json",
]);

for (const entrada of fs.readdirSync(raiz, { withFileTypes: true })) {
  if (!entrada.isFile()) continue;
  if (excluidos.has(entrada.name)) continue;
  if (!extensionesWeb.has(path.extname(entrada.name).toLowerCase())) continue;
  fs.copyFileSync(path.join(raiz, entrada.name), path.join(destino, entrada.name));
}

// Licencias de terceros (Foxit y Liberation incluidas en linze.wasm).
const licenciasOrigen = path.join(raiz, "licencias");
if (fs.existsSync(licenciasOrigen)) {
  fs.cpSync(licenciasOrigen, path.join(destino, "licencias"), { recursive: true });
}

// Editor de documentos (paquete generado en editor-src/, con sus fuentes y licencias).
fs.cpSync(path.join(raiz, "editor"), path.join(destino, "editor"), { recursive: true });

// Librerías empaquetadas sin conexión en vendor/.
const copiarObligatorio = (origen, fin) => {
  if (!fs.existsSync(origen)) {
    throw new Error(`Falta archivo imprescindible para el modo sin conexión: ${origen}`);
  }
  fs.mkdirSync(path.dirname(fin), { recursive: true });
  fs.cpSync(origen, fin, { recursive: true });
};

// 1. pdf.js 4.10.38
const pdfjs = path.join(modulos, "pdfjs-dist");
const pdfjsDest = path.join(destino, "vendor", "pdfjs");
copiarObligatorio(path.join(pdfjs, "build", "pdf.min.mjs"), path.join(pdfjsDest, "pdf.min.mjs"));
copiarObligatorio(path.join(pdfjs, "build", "pdf.worker.min.mjs"), path.join(pdfjsDest, "pdf.worker.min.mjs"));
copiarObligatorio(path.join(pdfjs, "cmaps"), path.join(pdfjsDest, "cmaps"));
copiarObligatorio(path.join(pdfjs, "standard_fonts"), path.join(pdfjsDest, "standard_fonts"));

// 2. pdf-lib 1.17.1
const pdfLib = path.join(modulos, "pdf-lib", "dist", "pdf-lib.min.js");
copiarObligatorio(pdfLib, path.join(destino, "vendor", "pdf-lib", "pdf-lib.min.js"));

// 3. KaTeX 0.16.22 (CSS, JS y fuentes .woff2 usadas por WebView2)
const katex = path.join(modulos, "katex", "dist");
const katexDest = path.join(destino, "vendor", "katex");
copiarObligatorio(path.join(katex, "katex.min.js"), path.join(katexDest, "katex.min.js"));
copiarObligatorio(path.join(katex, "katex.min.css"), path.join(katexDest, "katex.min.css"));
const katexFontsDest = path.join(katexDest, "fonts");
fs.mkdirSync(katexFontsDest, { recursive: true });
for (const archivo of fs.readdirSync(path.join(katex, "fonts"))) {
  if (archivo.endsWith(".woff2")) {
    fs.copyFileSync(path.join(katex, "fonts", archivo), path.join(katexFontsDest, archivo));
  }
}

console.log(`Frontend de escritorio preparado en ${destino}`);
