// Corregir texto sobre la página del PDF. Los PDF son propios y se generan con
// corregir/generar.py.
import { test, expect, devices } from "@playwright/test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { offlineCdn } from "./helpers.mjs";
import { abrirCorreccion } from "../../pdf-correct-core.js";

const { defaultBrowserType, ...iphone } = devices["iPhone 13"];
const lib = createRequire(import.meta.url)("pdf-lib");
const pdf = (nombre) => fileURLToPath(new URL(`./corregir/${nombre}.pdf`, import.meta.url));
const leer = (nombre) => new Uint8Array(readFileSync(pdf(nombre)));

test.beforeEach(async ({ context }) => {
  await offlineCdn(context);
});

async function abrir(page, nombre) {
  await page.goto("/");
  await page.waitForSelector("#fileInput", { state: "attached" });
  await page.setInputFiles("#fileInput", pdf(nombre));
  await page.waitForSelector("#canvasWrap:not([hidden]) canvas, #continuousView:not([hidden]) .cont-page canvas");
  await page.waitForTimeout(500);
}
const corregir = (page) => page.evaluate(() => document.querySelector("#correctTextBtn").click());
const linea = (page, texto) => page.locator(`.pc-line[aria-label="Corregir: ${texto}"]`);
async function escribir(page, antes, ahora) {
  await linea(page, antes).click();
  await page.fill(".pc-card textarea", ahora);
}
async function guardar(page) {
  await page.click('[data-pc="save"]');
  await expect(page.locator(".toast.show")).toContainText("Copia corregida guardada", { timeout: 30_000 });
}
// Lo guardado en la biblioteca: nombre y bytes de cada documento.
const biblioteca = (page) =>
  page.evaluate(async () => {
    const db = await new Promise((listo) => {
      const pedido = indexedDB.open("paper-reader-db");
      pedido.onsuccess = () => listo(pedido.result);
    });
    const almacen = [...db.objectStoreNames].find((nombre) => /book|doc|pdf/i.test(nombre));
    const libros = await new Promise((listo) => {
      const pedido = db.transaction(almacen).objectStore(almacen).getAll();
      pedido.onsuccess = () => listo(pedido.result);
    });
    db.close();
    return Promise.all(libros.filter((libro) => libro.blob).map(async (libro) => ({ nombre: libro.name, bytes: [...new Uint8Array(await libro.blob.arrayBuffer())] })));
  });
const lineasDe = async (bytes, pagina = 1) => (await abrirCorreccion(lib, new Uint8Array(bytes))).analizar(pagina).lineas.map((una) => una.texto);

test("corrige una línea y guarda una copia sin tocar el original", async ({ page }) => {
  await abrir(page, "estandar");
  await corregir(page);
  await expect(page.locator(".pc-hint")).toHaveText("Pulsa la línea que quieras cambiar");
  await expect(page.locator('[data-pc="save"]')).toBeDisabled();
  await escribir(page, "segunda línea con una herrata", "segunda línea con una errata");
  // Se ve en la página antes de aplicarlo.
  await expect(page.locator(".pc-patches canvas")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.locator(".pc-card")).toHaveCount(0);
  await expect(page.locator(".pc-line.is-changed")).toHaveCount(1);
  await expect(page.locator(".pc-hint")).toHaveText("1 línea cambiada, sin guardar");

  // Deshacer y rehacer.
  await page.keyboard.press("Control+z");
  await expect(page.locator(".pc-line.is-changed")).toHaveCount(0);
  await expect(page.locator(".pc-patches canvas")).toHaveCount(0);
  await page.keyboard.press("Control+y");
  await expect(page.locator(".pc-line.is-changed")).toHaveCount(1);

  await guardar(page);
  await expect(page.locator(".pc-bar")).toHaveCount(0);
  await expect(page.locator("#docTitle")).toContainText("(corregido)");
  await expect(page.locator("#continuousView .textLayer").first()).toContainText("segunda línea con una errata");
  await expect(page.locator("#continuousView .textLayer").first()).not.toContainText("herrata");

  const libros = await biblioteca(page);
  expect(libros.map((libro) => libro.nombre).sort()).toEqual(["estandar (corregido).pdf", "estandar.pdf"]);
  const original = libros.find((libro) => libro.nombre === "estandar.pdf");
  expect(Buffer.from(original.bytes).equals(readFileSync(pdf("estandar")))).toBe(true);
  const textos = await lineasDe(libros.find((libro) => libro.nombre !== "estandar.pdf").bytes);
  expect(textos).toContain("segunda línea con una errata");
  expect(textos.join("\n")).not.toContain("herrata");

  // «Ver el original» vuelve a él, tal como estaba.
  await page.locator(".toast button").click();
  await expect(page.locator("#docTitle")).not.toContainText("(corregido)");
});

test("la copia se dibuja igual con Linze y con pdf.js fuera de la línea", async ({ page }) => {
  const motor = await abrirCorreccion(lib, leer("estandar"));
  const { lineas } = motor.analizar(1);
  const una = lineas.find((otra) => otra.texto === "segunda línea con una herrata");
  const { bytes } = await motor.guardar({ 1: [{ id: una.id, texto: "segunda línea con una errata", escala: 1 }] });
  await abrir(page, "estandar");
  const distintos = await page.evaluate(
    async ({ antes, despues, caja }) => {
      const { openPdfBlob } = await import("/pdf-engine.js?v=18");
      const salida = {};
      for (const motor of ["linze", "pdfjs"]) {
        const datos = [];
        for (const bytes of [antes, despues]) {
          const doc = await openPdfBlob(new Blob([new Uint8Array(bytes)], { type: "application/pdf" }));
          const hoja = await doc.getPage(1);
          const viewport = hoja.getViewport({ scale: 2 });
          const lienzo = Object.assign(document.createElement("canvas"), { width: viewport.width, height: viewport.height });
          const tarea = hoja.render({ canvasContext: lienzo.getContext("2d"), viewport, motor });
          await tarea.promise;
          (salida.motores ||= []).push(tarea.motor || "pdfjs");
          datos.push(lienzo.getContext("2d").getImageData(0, 0, lienzo.width, lienzo.height));
          const [x0, y0] = viewport.convertToViewportPoint(caja[0], caja[3]);
          const [x1, y1] = viewport.convertToViewportPoint(caja[2], caja[1]);
          salida.zona = [x0 - 6, y0 - 6, x1 + 12, y1 + 6];
        }
        let fuera = 0;
        let dentro = 0;
        const [a, b] = datos;
        for (let i = 0; i < a.data.length; i += 4) {
          if (a.data[i] === b.data[i] && a.data[i + 1] === b.data[i + 1] && a.data[i + 2] === b.data[i + 2]) continue;
          const x = (i / 4) % a.width;
          const y = Math.floor(i / 4 / a.width);
          if (x > salida.zona[0] && x < salida.zona[2] && y > salida.zona[1] && y < salida.zona[3]) dentro++;
          else fuera++;
        }
        salida[motor] = { fuera, cambia: dentro > 50 };
      }
      return salida;
    },
    { antes: [...leer("estandar")], despues: [...bytes], caja: una.caja },
  );
  expect(distintos.motores).toEqual(["linze", "linze", "pdfjs", "pdfjs"]);
  expect(distintos.linze).toEqual({ fuera: 0, cambia: true });
  expect(distintos.pdfjs).toEqual({ fuera: 0, cambia: true });
});

test("avisa si no cabe, ofrece ajustar la letra y avisa si falta una letra", async ({ page }) => {
  await abrir(page, "estandar");
  await corregir(page);
  await escribir(page, "Primera línea de la columna", "Primera línea de la columna que ya no cabe de ninguna manera aquí");
  await expect(page.locator(".pc-note.is-bad")).toContainText("No cabe");
  await expect(page.locator('[data-pc="apply"]')).toBeDisabled();
  await page.fill(".pc-card textarea", "Primera línea de la columna que ya no cabe de ningún");
  await page.click('[data-pc="fit"]');
  await expect(page.locator(".pc-notes")).toContainText("% de su tamaño");
  await page.click('[data-pc="apply"]');
  await expect(page.locator(".pc-line.is-changed")).toHaveCount(1);
  // Salir con cambios pregunta antes.
  await page.keyboard.press("Escape");
  await expect(page.locator(".lib-dialog")).toContainText("¿Salir sin guardar?");
  await page.click("[data-dialog-confirm]");
  await expect(page.locator(".pc-bar")).toHaveCount(0);

  await abrir(page, "recortada");
  await corregir(page);
  await escribir(page, "El plazo termina el 3 de marzo", "El plazo termina el 15 de julio");
  await expect(page.locator(".pc-note.is-warn")).toContainText("La fuente del PDF no trae estas letras");
  await expect(page.locator(".pc-note.is-warn")).toContainText("Helvetica");
  await page.fill(".pc-card textarea", "El plazo termina el 日 de marzo");
  await expect(page.locator(".pc-note.is-bad")).toContainText("«日»");
  await expect(page.locator('[data-pc="apply"]')).toBeDisabled();
});

for (const [nombre, texto] of [
  ["escaneado", "imágenes escaneadas"],
  ["protegido", "protegido"],
]) {
  test(`no deja corregir un PDF ${nombre} y explica por qué`, async ({ page }) => {
    await abrir(page, nombre);
    await corregir(page);
    await expect(page.locator(".lib-dialog")).toContainText("no se puede corregir");
    await expect(page.locator(".lib-dialog")).toContainText(texto);
    await page.click(".lib-dialog button");
    await expect(page.locator(".pc-bar")).toHaveCount(0);
  });
}

test("un PDF firmado avisa y la copia queda sin firma", async ({ page }) => {
  await abrir(page, "firmado");
  await corregir(page);
  await expect(page.locator(".lib-dialog")).toContainText("deja de estarlo");
  await page.click("[data-dialog-confirm]");
  await escribir(page, "Contrato de alquiler", "Contrato de compraventa");
  await page.keyboard.press("Enter");
  await guardar(page);
  const copia = (await biblioteca(page)).find((libro) => libro.nombre.includes("(corregido)"));
  const abierto = await abrirCorreccion(lib, new Uint8Array(copia.bytes));
  expect(abierto.firmado).toBe(false);
  expect(Buffer.from(copia.bytes).includes("/ByteRange")).toBe(false);
});

test("un PDF girado se corrige en su sitio, y cambiar de documento pregunta", async ({ page }) => {
  await abrir(page, "girado");
  await corregir(page);
  await escribir(page, "Borrador inclinado", "Documento inclinado");
  await expect(page.locator(".pc-patches canvas")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await page.setInputFiles("#fileInput", pdf("cid"));
  await expect(page.locator(".lib-dialog")).toContainText("¿Salir sin guardar?");
  await page.click("[data-dialog-cancel]");
  await expect(page.locator(".pc-line.is-changed")).toHaveCount(1);
  await guardar(page);
  const copia = (await biblioteca(page)).find((libro) => libro.nombre === "girado (corregido).pdf");
  expect(await lineasDe(copia.bytes)).toContain("Documento inclinado");
});

test.describe("en el móvil", () => {
  test.use({ ...iphone });
  test("la ficha va abajo, con la línea a la vista, y se guarda", async ({ page }) => {
    await abrir(page, "cid");
    await corregir(page);
    await expect(page.locator(".pc-hint")).toHaveText("Pulsa la línea que quieras cambiar");
    await linea(page, "La reunión será el miércoles en Málaga").tap();
    const ficha = await page.locator(".pc-card").boundingBox();
    const forma = await page.locator(".pc-line.is-active").boundingBox();
    const barra = await page.locator(".pc-bar").boundingBox();
    const { width, height } = page.viewportSize();
    expect(ficha.x).toBe(0);
    expect(Math.round(ficha.width)).toBe(width);
    expect(Math.abs(ficha.y + ficha.height - height)).toBeLessThan(2);
    expect(forma.y + forma.height).toBeLessThan(ficha.y);
    expect(forma.y).toBeGreaterThan(barra.y + barra.height);
    expect(barra.x + barra.width).toBeLessThanOrEqual(width);
    await page.fill(".pc-card textarea", "La reunión será el jueves en Málaga");
    await page.locator('[data-pc="apply"]').tap();
    await guardar(page);
    await expect(page.locator("#continuousView .textLayer").first()).toContainText("jueves");
  });
});
