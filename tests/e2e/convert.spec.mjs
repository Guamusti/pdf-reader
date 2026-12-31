// «Editar como documento»: de PDF a documento del editor, dentro de la app.
import fs from "node:fs";
import { createHash } from "node:crypto";
import { test, expect } from "@playwright/test";
import { CONVERT_FIXTURES as F } from "./convert-fixtures.mjs";
import { coverage, documentText, openPdf, pdfWords } from "./convert-metrics.mjs";
import { FIXTURES, offlineCdn, openDoc } from "./helpers.mjs";

test.use({ viewport: { width: 1360, height: 880 } });
test.beforeEach(async ({ context, page }) => {
  await offlineCdn(context);
  page.on("pageerror", (error) => console.log("PAGEERROR", error.message));
});

const sheet = (page) => page.locator("#docWorkspace .pd-content");
const dialog = (page) => page.locator(".p2d-dialog");
const notice = (page, code) => dialog(page).locator(`[data-notice="${code}"]`);
const go = (page) => dialog(page).locator("[data-p2d-go]");
const sha = (data) => createHash("sha256").update(data).digest("hex");
// Las capturas del informe solo se rehacen si se piden: CAPTURAS=carpeta.
const shot = (page, name, options = {}) => (process.env.CAPTURAS ? page.screenshot({ path: `${process.env.CAPTURAS}/${name}.png`, ...options }) : null);

const records = (page) =>
  page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open("paper-reader-db");
      request.onsuccess = () => resolve(request.result);
    });
    const get = (store, method, arg) =>
      new Promise((resolve) => {
        const request = db.transaction(store).objectStore(store)[method](arg);
        request.onsuccess = () => resolve(request.result);
      });
    const all = await get("pdfs", "getAll");
    db.close();
    const hex = async (blob) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return Promise.all(all.map(async ({ id, name, kind, blob }) => ({ id, name, kind, sha: await hex(blob), file: kind === "document" ? JSON.parse(await blob.text()) : null })));
  });
const openMenu = async (page) => {
  await page.click("#mobileMoreBtn");
  await page.click('[data-mm="pdf-to-doc"]');
  await expect(dialog(page)).toBeVisible();
};
async function convert(page, name) {
  await openDoc(page, name);
  await openMenu(page);
  await expect(go(page)).toBeEnabled();
  await go(page).click();
  await expect(sheet(page)).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  const list = await records(page);
  const found = list.find((item) => item.kind === "document");
  return { list, doc: found.file.doc, images: found.file.images, id: found.id, pdf: list.find((item) => item.kind === "pdf") };
}
const headings = (doc) => doc.content.filter((node) => node.type === "heading").map((node) => ({ nivel: node.attrs.level, texto: node.content.map((part) => part.text || "").join("") }));
const links = (doc) => [...JSON.stringify(doc).matchAll(/"href":"([^"]+)"/g)].map((match) => match[1]);

for (const key of ["unaColumna", "dosColumnas", "listas", "tabla", "imagenes", "cabeceraRepetida", "complejo"]) {
  const expected = F[key];
  test(`${expected.archivo}: todo el texto llega, en orden, y el PDF no cambia`, async ({ page }) => {
    const { doc, images, pdf, list } = await convert(page, expected.archivo);
    const path = `${FIXTURES}/${expected.archivo}`;
    const source = await openPdf(path);
    const skip = [...expected.cabecerasRepetidas, ...(expected.patronPieRepetido ? [expected.patronPieRepetido] : [])];
    expect(coverage(await pdfWords(source, { skip }), doc)).toMatchObject({ ratio: 1, letters: 1 });
    // Lo que se ve en la hoja es lo guardado: el editor no descarta nada.
    const shown = (await sheet(page).innerText()).replace(/\s+/g, " ");
    const text = documentText(doc).replace(/\s+/g, " ");
    let last = -1;
    for (const phrase of new Set(expected.frasesClave.filter((phrase) => !expected.palabrasConGuion || !/^(documentación|automático)$/.test(phrase)))) {
      const at = text.indexOf(phrase);
      expect(at, phrase).toBeGreaterThanOrEqual(0);
      if (key !== "tabla" && key !== "unaColumna") expect(at, `orden de «${phrase}»`).toBeGreaterThan(last);
      last = at;
      if (key !== "listas") expect(shown).toContain(phrase);
    }
    for (const header of expected.cabecerasRepetidas) expect(text).not.toContain(header);
    for (const word of expected.palabrasConGuion || []) expect(text).toContain(word.unida);
    if (expected.titulos) expect(headings(doc)).toEqual(expected.titulos);
    if (expected.tituloUnico) expect(headings(doc)[0]).toEqual({ nivel: 1, texto: expected.tituloUnico });
    if (expected.enlaces) expect(links(doc)).toEqual(expect.arrayContaining(expected.enlaces));
    if (expected.parrafoPartido) {
      const whole = doc.content.map((node) => documentText({ type: "doc", content: [node] })).find((line) => line.includes(expected.parrafoPartido.inicioPagina1));
      expect(whole).toContain(expected.parrafoPartido.continuacionPagina2);
    }
    if (key === "tabla") {
      const [table] = doc.content.filter((node) => node.type === "table");
      expect(table.content.map((row) => row.content.length)).toEqual(Array(6).fill(4));
    }
    if (key === "listas") expect(doc.content.filter((node) => /List$/.test(node.type)).map((node) => node.type)).toEqual(["bulletList", "orderedList"]);
    const drawn = await sheet(page).locator("img:not(.ProseMirror-separator)").count();
    expect(drawn).toBe(expected.imagenesEsperadas || (expected.complejo ? 2 : 0));
    expect(Object.keys(images || {})).toHaveLength(drawn);
    // El original sigue siendo el mismo archivo, byte a byte.
    expect(list.filter((item) => item.kind === "pdf")).toHaveLength(1);
    expect(pdf.sha).toBe(sha(fs.readFileSync(path)));
    if (process.env.CAPTURAS) {
      await expect(page.locator("#toast")).not.toHaveClass(/show/);
      await shot(page, `${key}-despues`);
      await page.keyboard.press("Control+k");
      await page.keyboard.type("Abrir el PDF original");
      await page.keyboard.press("Enter");
      await page.waitForSelector("#continuousView:not([hidden]) .cont-page canvas");
      await page.waitForTimeout(1200);
      await shot(page, `${key}-antes`);
    }
  });
}

test("se puede desde la paleta y desde la biblioteca, y elegir páginas", async ({ page }) => {
  await openDoc(page, F.cabeceraRepetida.archivo);
  await page.keyboard.press("Control+k");
  await page.keyboard.type("Editar como documento");
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toContainText("El PDF original no se toca");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(await records(page)).toHaveLength(1);

  await page.click("#homeBtn");
  await page.locator(".lib-book .lib-more, .lib-book [data-move-book]").first().click();
  await page.locator("#libraryMenu button", { hasText: "Editar como documento" }).click();
  await dialog(page).locator('[value="some"]').check();
  const range = dialog(page).locator('[name="p2dRange"]');
  await range.fill("9");
  await expect(dialog(page).locator(".p2d-error")).toContainText("Escribe páginas de 1 a 4");
  await expect(go(page)).toBeDisabled();
  await range.fill("2-3");
  await expect(go(page)).toBeEnabled();
  await shot(page, "dialogo-paginas");
  await go(page).click();
  await expect(sheet(page)).toBeVisible();
  const text = documentText((await records(page)).find((item) => item.kind === "document").file.doc);
  expect(text).toContain("2. Metodología y criterios de evaluación");
  expect(text).toContain("3. Resultados cuantitativos obtenidos");
  expect(text).not.toContain("1. Contexto y objetivos");
  expect(text).not.toContain("4. Conclusiones y líneas");
});

test("escaneado: avisa antes, ofrece el OCR y no crea nada; con el texto reconocido, convierte", async ({ page }) => {
  test.setTimeout(240_000);
  await openDoc(page, "scan.pdf");
  await openMenu(page);
  await expect(notice(page, "scanned")).toBeVisible();
  await expect(go(page)).toHaveText("Reconocer texto (OCR)");
  await shot(page, "aviso-escaneado");
  await go(page).click();
  await expect(dialog(page)).toHaveCount(0);
  const known = () => page.evaluate(async () => {
    const db = await new Promise((resolve) => (indexedDB.open("paper-reader-db").onsuccess = (event) => resolve(event.target.result)));
    const keys = await new Promise((resolve) => (db.transaction("kv").objectStore("kv").getAllKeys().onsuccess = (event) => resolve(event.target.result)));
    db.close();
    return keys.some((key) => /\.ocr-1$/.test(key));
  });
  await expect.poll(known, { timeout: 180_000 }).toBe(true);
  expect(await records(page)).toHaveLength(1);
  await openMenu(page);
  await expect(go(page)).toHaveText("Convertir");
  await expect(go(page)).toBeEnabled();
  await go(page).click();
  await expect(sheet(page)).toContainText("Tablas de Young");
});

test("avisa de formularios, columnas, tablas y dibujos antes de convertir", async ({ page }) => {
  for (const [file, code] of [["acroform.pdf", "form"], ["xfa.pdf", "form"], [F.dosColumnas.archivo, "columns"], [F.tabla.archivo, "tables"], [F.complejo.archivo, "drawings"]]) {
    await page.goto("about:blank");
    if (file === "xfa.pdf") {
      await page.goto("/");
      await page.setInputFiles("#fileInput", `${FIXTURES}/${file}`);
      await expect(page.locator("#mobileMoreBtn")).toBeVisible();
      await expect(page.locator(".xfaLayer").first()).toBeVisible();
    } else await openDoc(page, file);
    await openMenu(page);
    await expect(notice(page, code), file).toBeVisible();
    await dialog(page).locator("[data-p2d-cancel]").click();
  }
});

test("mis notas: avisa de que no pasan y las copia al final si se pide", async ({ page }) => {
  await openDoc(page, F.unaColumna.archivo);
  const [{ id }] = await records(page);
  await page.evaluate(async (id) => {
    const db = await new Promise((resolve) => (indexedDB.open("paper-reader-db").onsuccess = (event) => resolve(event.target.result)));
    const tx = db.transaction("kv", "readwrite");
    const store = tx.objectStore("kv");
    const sample = await new Promise((resolve) => (store.getAll().onsuccess = (event) => resolve(event.target.result[0])));
    const value = JSON.stringify([{ id: "a1", page: 1, type: "highlight", text: "Guía", note: "Repasar esto", createdAt: 1 }, { id: "a2", page: 2, type: "highlight", text: "bloque", createdAt: 2 }]);
    store.put(typeof sample === "object" ? { ...sample, k: undefined, v: value, t: Date.now() } : value, `paper.${id}.annotations`);
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  }, id);
  await page.reload();
  await page.waitForSelector("#continuousView:not([hidden]) .cont-page canvas");
  await openMenu(page);
  await expect(notice(page, "mine")).toContainText("1 nota y 1 marca o dibujo");
  await expect(go(page)).toBeEnabled();
  await dialog(page).locator('[name="p2dNotes"]').check();
  await shot(page, "dialogo-notas");
  await go(page).click();
  await expect(sheet(page)).toContainText("Mis notas sobre el PDF");
  await expect(sheet(page)).toContainText("Nota (página 1): Repasar esto («Guía»)");
});

test("200 páginas: progreso, cancelar sin dejar nada y la app sin bloquearse", async ({ page }) => {
  await openDoc(page, F.doscientasPaginas.archivo);
  await openMenu(page);
  await expect(go(page)).toBeEnabled();
  // Freno solo para que dé tiempo a cancelar.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  await go(page).click();
  await expect(dialog(page).locator("[data-p2d-status]")).toContainText(/página \d+ de 200/);
  await dialog(page).locator("[data-p2d-abort]").click();
  await expect(page.locator("#toast")).toContainText("no se ha creado nada");
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  expect(await records(page)).toHaveLength(1);

  await openMenu(page);
  await expect(go(page)).toBeEnabled();
  await page.evaluate(() => {
    window.__long = [];
    new PerformanceObserver((list) => window.__long.push(...list.getEntries().map(({ startTime, duration }) => ({ startTime, duration })))).observe({ entryTypes: ["longtask"] });
    window.__gone = 0;
    window.__start = performance.now();
    let seen = false;
    new MutationObserver(() => {
      seen ||= Boolean(document.querySelector(".p2d-bar"));
      if (seen && !window.__gone && !document.querySelector(".p2d-bar")) {
        window.__gone = performance.now() - window.__start;
      }
    }).observe(document.body, { childList: true });
  });
  await go(page).click();
  await expect(sheet(page)).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(300); // el aviso de las tareas largas llega después
  const times = await page.evaluate(() => ({ total: Math.round(window.__gone), longest: Math.round(Math.max(0, ...window.__long.filter((task) => task.startTime < window.__start + window.__gone).map((task) => task.duration))) }));
  console.log(`200 páginas: ${times.total} ms; la tarea más larga durante la conversión, ${times.longest} ms`);
  expect(times.total).toBeGreaterThan(50);
  expect(times.longest).toBeLessThan(process.env.CI ? 1500 : 700);
  const { doc } = (await records(page)).find((item) => item.kind === "document").file;
  const source = await openPdf(`${FIXTURES}/${F.doscientasPaginas.archivo}`);
  expect(coverage(await pdfWords(source, { skip: [...F.doscientasPaginas.cabecerasRepetidas, F.doscientasPaginas.patronPieRepetido] }), doc)).toMatchObject({ ratio: 1, letters: 1 });
  expect(headings(doc).filter((item) => /^Capítulo/.test(item.texto))).toHaveLength(10);
});

test("ida y vuelta: del editor a PDF y otra vez a documento; «Guardar como PDF» no toca el original", async ({ page }, info) => {
  const first = await convert(page, F.unaColumna.archivo);
  const original = first.pdf;
  // Se escribe algo y se guarda como PDF.
  await sheet(page).locator("h1").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" revisada");
  await expect(page.locator("#docMeta")).toHaveText("Documento · guardado");
  const path = info.outputPath("vuelta.pdf");
  await page.click('[data-act="pdf"]');
  await page.evaluate(() => (window.print = () => (window.__ready = true)));
  await page.click(".pd-steps [data-print]");
  await page.waitForFunction(() => window.__ready);
  await page.pdf({ path, preferCSSPageSize: true, printBackground: true });
  await expect(page.locator("#docPrint")).toHaveCount(0);
  await page.setInputFiles('.pd-steps input[type="file"]', path);
  await expect.poll(async () => (await records(page)).filter((item) => item.kind === "pdf").length).toBe(2);
  const list = await records(page);
  expect(list.find((item) => item.id === original.id)?.sha).toBe(original.sha);
  const edited = list.find((item) => item.kind === "document").file.doc;

  // Y ese PDF, convertido de nuevo, trae lo mismo.
  await page.evaluate(() => document.querySelector("#toast button")?.click());
  await page.waitForSelector("#continuousView:not([hidden]) .cont-page canvas");
  await openMenu(page);
  await expect(go(page)).toBeEnabled();
  await go(page).click();
  await expect(sheet(page)).toBeVisible();
  await expect.poll(async () => (await records(page)).filter((item) => item.kind === "document").length).toBe(2);
  const again = (await records(page)).filter((item) => item.kind === "document").find((item) => item.id !== first.id).file.doc;
  const flat = (doc) => documentText(doc).replace(/\s+/g, " ").trim();
  expect(headings(again)).toEqual(headings(edited));
  expect(flat(again)).toBe(flat(edited));
  expect(links(again).sort()).toEqual(links(edited).sort());
});

test("en el móvil: el diálogo cabe, se maneja con el dedo y el documento se edita", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, serviceWorkers: "block", baseURL: `http://localhost:${process.env.PORT || 8791}` });
  await offlineCdn(context);
  const page = await context.newPage();
  await openDoc(page, F.dosColumnas.archivo);
  await page.tap("#mobileMoreBtn");
  await page.locator('[data-mm="pdf-to-doc"]').tap();
  await expect(go(page)).toBeEnabled();
  await dialog(page).locator("label", { hasText: "Solo algunas" }).tap();
  await expect(go(page)).toBeEnabled();
  const card = await dialog(page).locator(".lib-dialog-card").boundingBox();
  expect(card.x).toBeGreaterThanOrEqual(0);
  expect(card.x + card.width).toBeLessThanOrEqual(390);
  expect(card.y + card.height).toBeLessThanOrEqual(780);
  for (const target of await dialog(page).locator("button:visible, label:visible, input[type=text]:visible").all()) expect((await target.boundingBox()).height).toBeGreaterThanOrEqual(40);
  // Con letra menor de 16 px, Safari amplía la página al tocar el campo.
  expect(await dialog(page).locator('[name="p2dRange"]').evaluate((node) => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16);
  await shot(page, "movil-dialogo");
  await dialog(page).locator("label", { hasText: "Todas las páginas" }).tap();
  await expect(go(page)).toBeEnabled();
  await go(page).tap();
  await expect(sheet(page)).toContainText("Columna derecha cuatro:");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.waitForTimeout(500);
  await shot(page, "movil-despues");
  await context.close();
});

test("si el documento empieza por una imagen, escribir no la borra", async ({ page }) => {
  await openDoc(page, F.imagenes.archivo);
  await openMenu(page);
  await expect(go(page)).toBeEnabled();
  await go(page).click();
  await expect(sheet(page)).toBeVisible();
  // Se borra todo lo que hay antes de la primera imagen y se vuelve a abrir.
  await sheet(page).locator("h1").click();
  await page.evaluate(() => {
    const root = document.querySelector("#docWorkspace .pd-content");
    const range = document.createRange();
    range.setStart(root.querySelector("h1").firstChild, 0);
    const before = root.querySelectorAll("p")[0];
    range.setEnd(before.lastChild, before.lastChild.length ?? 0);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await page.waitForTimeout(100);
  await page.keyboard.press("Delete");
  await page.keyboard.press("Backspace"); // de título vacío a párrafo
  await page.keyboard.press("Delete");
  await expect.poll(async () => (await records(page)).find((item) => item.kind === "document").file.doc.content[0].type).toBe("image");
  await page.reload();
  await expect(sheet(page).locator("img:not(.ProseMirror-separator)")).toHaveCount(2);
  // La imagen no sale seleccionada: el cursor está en el primer texto.
  await expect(sheet(page).locator(".ProseMirror-selectednode")).toHaveCount(0);
  await sheet(page).evaluate((node) => node.focus());
  await page.keyboard.type("Hola");
  await expect(sheet(page)).toContainText("Hola");
  await expect(sheet(page).locator("img:not(.ProseMirror-separator)")).toHaveCount(2);
});
