// Genera los iconos de escritorio (PNG y .ico multirresolución) a partir de
// favicon.svg (16-32 px) e icon.svg (48-256 px).
// Uso: node scripts/generar-iconos.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const raiz = fileURLToPath(new URL("../", import.meta.url));
const origenMarca = path.resolve(raiz, "..", "marca-paper-reader");
const destino = path.join(raiz, "src-tauri", "icons");
fs.mkdirSync(destino, { recursive: true });

const leerSvg = (nombre) => {
  const enMarca = path.join(origenMarca, nombre);
  const enRaiz = path.join(raiz, nombre);
  const ruta = fs.existsSync(enMarca) ? enMarca : enRaiz;
  return fs.readFileSync(ruta, "utf8");
};

const faviconSvg = leerSvg("favicon.svg");
const iconSvg = leerSvg("icon.svg");

// Construye un archivo .ico con entradas PNG (formato nativo de Windows Vista+).
function construirIco(imagenes) {
  const cabecera = Buffer.alloc(6);
  cabecera.writeUInt16LE(0, 0);
  cabecera.writeUInt16LE(1, 2); // tipo ICO
  cabecera.writeUInt16LE(imagenes.length, 4);

  const entradas = Buffer.alloc(imagenes.length * 16);
  let desplazamiento = 6 + entradas.length;
  imagenes.forEach(({ tam, png }, i) => {
    const dim = tam >= 256 ? 0 : tam;
    const base = i * 16;
    entradas[base] = dim;
    entradas[base + 1] = dim;
    entradas[base + 2] = 0;
    entradas[base + 3] = 0;
    entradas.writeUInt16LE(1, base + 4);
    entradas.writeUInt16LE(32, base + 6);
    entradas.writeUInt32LE(png.length, base + 8);
    entradas.writeUInt32LE(desplazamiento, base + 12);
    desplazamiento += png.length;
  });

  return Buffer.concat([cabecera, entradas, ...imagenes.map((x) => x.png)]);
}

const chrome = [
  process.env.CHROMIUM_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
].find((p) => p && fs.existsSync(p));

const { chromium } = createRequire(path.join(raiz, "tests/e2e/package.json"))("@playwright/test");
const browser = await chromium.launch(chrome ? { executablePath: chrome } : {});

async function renderizar(svg, tam) {
  const page = await browser.newPage({ viewport: { width: tam, height: tam }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent;overflow:hidden"><div style="width:${tam}px;height:${tam}px">${svg}</div></body></html>`);
  await page.evaluate(() => {
    const el = document.querySelector("svg");
    if (el) {
      el.setAttribute("width", "100%");
      el.setAttribute("height", "100%");
      el.style.display = "block";
    }
  });
  const png = await page.screenshot({ type: "png", omitBackground: true });
  await page.close();
  return png;
}

const tamanosIco = [16, 24, 32, 48, 64, 128, 256];
const imagenes = [];
for (const tam of tamanosIco) {
  // favicon.svg para 16-32 px; icon.svg para el resto.
  const svg = tam <= 32 ? faviconSvg : iconSvg;
  const png = await renderizar(svg, tam);
  imagenes.push({ tam, png });
}
await browser.close();

const porTam = new Map(imagenes.map((x) => [x.tam, x.png]));
fs.writeFileSync(path.join(destino, "32x32.png"), porTam.get(32));
fs.writeFileSync(path.join(destino, "128x128.png"), porTam.get(128));
fs.writeFileSync(path.join(destino, "128x128@2x.png"), porTam.get(256));
fs.writeFileSync(path.join(destino, "icon.png"), porTam.get(256));
fs.writeFileSync(path.join(destino, "icon.ico"), construirIco(imagenes));

console.log(`Iconos generados en ${destino}: 32x32.png, 128x128.png, 128x128@2x.png, icon.png, icon.ico (${tamanosIco.join(", ")} px)`);
