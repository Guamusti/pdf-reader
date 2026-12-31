// Documentos propios: escribir en la hoja, guardado automático, pegado limpio,
// copia de seguridad y PDF de varias páginas.
import fs from "node:fs";
import { test, expect } from "@playwright/test";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { offlineCdn } from "./helpers.mjs";

test.use({ viewport: { width: 1360, height: 880 } });
test.beforeEach(async ({ context, page }) => {
  await offlineCdn(context);
  page.on("pageerror", (error) => console.log("PAGEERROR", error.message));
});

const sheet = (page) => page.locator("#docWorkspace .pd-content");
const saved = (page) => expect(page.locator("#docMeta")).toHaveText("Documento · guardado");
// Un PNG de 60×40 de un solo color.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAADwAAAAoCAIAAAAt2Q6oAAAAS0lEQVR42u3OMQ0AAAgDsPk3zVAxjiYV0KQqn6WlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaXbA0nHZQ6m2fKTAAAAAElFTkSuQmCC";

async function newDocument(page) {
  await page.goto("/");
  await page.click("#emptyNewDocBtn");
  await expect(sheet(page)).toBeFocused();
}
async function reopen(page, title) {
  if (!(await page.locator("#libraryPanel").isVisible())) await page.click("#homeBtn");
  await page.locator(".lib-book", { hasText: title }).locator(".lib-open").first().click();
  await expect(sheet(page)).toBeVisible();
}
async function openData(page) {
  if (!(await page.locator("#libraryPanel").isVisible())) await page.click("#homeBtn");
  await page.click("#librarySettingsBtn");
  await page.locator("#libraryMenu button", { hasText: "Copia de seguridad" }).click();
}
// El navegador tarda un momento en soltar el candado de una pestaña cerrada;
// hasta entonces, el documento se abriría solo para leer.
const lockReleased = (page) => expect.poll(() => page.evaluate(async () => (await navigator.locks.query()).held.length)).toBe(0);
const paste = (page, data) =>
  page.evaluate((data) => {
    const transfer = new DataTransfer();
    for (const [type, value] of Object.entries(data)) transfer.setData(type, value);
    document.querySelector(".pd-content").dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, data);
const records = (page) =>
  page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open("paper-reader-db");
      request.onsuccess = () => resolve(request.result);
    });
    const all = await new Promise((resolve) => {
      const request = db.transaction("pdfs").objectStore("pdfs").getAll();
      request.onsuccess = () => resolve(request.result);
    });
    db.close();
    return Promise.all(all.map(async ({ id, name, kind, rev, blob, cover }) => ({ id, name, kind, rev, cover: Boolean(cover), text: kind === "document" ? await blob.text() : "" })));
  });

test("crear desde los cuatro sitios, escribir, cerrar y reabrir", async ({ page }) => {
  await newDocument(page);
  await page.keyboard.press("Control+Alt+1");
  await page.keyboard.type("Trabajo de historia");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Un párrafo con ");
  await page.keyboard.press("Control+b");
  await page.keyboard.type("negrita");
  await page.keyboard.press("Control+b");
  await page.keyboard.type(" y ");
  await page.keyboard.press("Control+i");
  await page.keyboard.type("cursiva");
  await page.keyboard.press("Control+i");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+Shift+L");
  await page.keyboard.type("Uno");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Dos");
  await expect(sheet(page).locator("strong")).toHaveText("negrita");
  await saved(page);
  await expect(page.locator("#docTitle")).toHaveText("Trabajo de historia");
  await expect(page.locator("#outlineList")).toContainText("Trabajo de historia");

  await page.reload();
  await expect(page.locator("#docWorkspace")).toBeVisible();
  await expect(sheet(page).locator("h1")).toHaveText("Trabajo de historia");
  await expect(sheet(page).locator("li")).toHaveCount(2);
  await expect(sheet(page).locator("em")).toHaveText("cursiva");

  // Biblioteca: distintivo, portada, filtro, y renombrar sin tocar el texto.
  await page.click("#homeBtn");
  const card = page.locator(".lib-book", { hasText: "Trabajo de historia" });
  await expect(card.locator(".lib-cover")).toContainText("DOC");
  await expect(card.locator(".lib-cover img")).toBeVisible();
  await expect(page.locator(".lib-filters")).toContainText("Mis documentos");

  // Botón Añadir de la biblioteca.
  await page.click("#libraryAddMore");
  await expect(page.locator("#libraryMenu")).toContainText("Nuevo archivo de texto o código…");
  await page.locator("#libraryMenu button", { hasText: /^Nuevo documento$/ }).click();
  await expect(sheet(page)).toBeFocused();
  await page.keyboard.type("Segundo documento");
  // Ctrl+K sin selección abre la paleta.
  await page.keyboard.press("Control+k");
  await expect(page.locator("#paletteInput, .palette input").first()).toBeVisible();
  await page.keyboard.type("nuevo documento");
  await page.keyboard.press("Enter");
  await expect(sheet(page)).toHaveText("");
  await page.keyboard.type("Tercero");
  await saved(page);
  const list = await records(page);
  expect(list.map((item) => item.name).sort()).toEqual(["Segundo documento.paperdoc", "Tercero.paperdoc", "Trabajo de historia.paperdoc"]);
  await reopen(page, "Segundo documento");
  await expect(sheet(page)).toHaveText("Segundo documento");
});

test("si se cierra de golpe se recupera lo escrito", async ({ page, context }) => {
  await newDocument(page);
  await page.keyboard.type("Texto guardado");
  await saved(page);
  // El archivo completo deja de poder guardarse: solo queda el diario.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "pdfs") throw new DOMException("simulado", "UnknownError");
      return put.apply(this, args);
    };
  });
  await page.keyboard.type(" y esto llegó justo antes del corte");
  await page.waitForTimeout(700);
  // El corte: a partir de aquí la pestaña ya no escribe nada, tampoco lo que
  // intente al cerrarse. Matar el proceso (Page.crash) hace lo mismo, pero en
  // GitHub el aviso de que ha muerto no siempre llega y la prueba se colgaba.
  await page.evaluate(() => {
    const cut = () => {
      throw new DOMException("la pestaña ya no existe", "InvalidStateError");
    };
    for (const name of ["put", "add", "delete", "clear"]) IDBObjectStore.prototype[name] = cut;
    IDBDatabase.prototype.transaction = cut;
    for (const name of ["setItem", "removeItem", "clear"]) Storage.prototype[name] = cut;
  });
  const other = await context.newPage();
  await other.goto("/manifest.json");
  await page.close({ runBeforeUnload: false });
  await lockReleased(other);
  await other.goto("/");
  await expect(other.locator("#docWorkspace .pd-content")).toContainText("Texto guardado y esto llegó justo antes del corte");
  expect((await records(other))[0].text).toContain("justo antes del corte");
});

test("tabla, imagen, fórmula, enlace, color, tareas y salto de página", async ({ page }) => {
  await newDocument(page);
  await page.keyboard.type("Inicio ");
  await page.click('[data-act="math"]');
  await page.fill('.pd-dialog [name="latex"]', "\\frac{a}{b");
  await page.click('.pd-dialog [type="submit"]');
  await expect(page.locator(".pd-dialog-error")).toBeVisible();
  await page.fill('.pd-dialog [name="latex"]', "\\frac{a}{b}");
  await page.click('.pd-dialog [type="submit"]');
  await expect(sheet(page).locator(".pd-math .katex")).toBeVisible();
  await page.keyboard.press("Enter");
  await page.setInputFiles("#pdImageInput", { name: "foto.png", mimeType: "image/png", buffer: Buffer.from(PNG, "base64") });
  await expect(sheet(page).locator("img.pd-image")).toHaveCount(1);
  await sheet(page).locator("img.pd-image").click();
  await page.click('#pdContext [data-do="width:50"]');
  await page.mouse.click(700, 780);
  await page.click('[data-act="table"]');
  await page.click('.pd-pop [data-r="2"][data-c="3"]');
  await page.keyboard.type("Nombre");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Nota");
  await page.click('#pdContext [data-do="rowAfter"]');
  await expect(sheet(page).locator("tr")).toHaveCount(3);
  await page.keyboard.press("Control+End");
  await page.click('[data-act="tasks"]');
  await page.keyboard.type("Entregar");
  await sheet(page).locator('li input[type="checkbox"]').click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.click('[data-act="insert"]');
  await page.locator(".pd-pop button", { hasText: "Salto de página" }).click();
  await page.keyboard.type("web");
  await page.keyboard.press("Shift+Control+ArrowLeft");
  await page.keyboard.press("Control+k");
  await page.fill('.pd-dialog [name="href"]', "javascript:alert(1)");
  await page.click('.pd-dialog [type="submit"]');
  await expect(page.locator(".pd-dialog-error")).toBeVisible();
  await page.fill('.pd-dialog [name="href"]', "ejemplo.com/a");
  await page.click('.pd-dialog [type="submit"]');
  await expect(sheet(page).locator("a")).toHaveAttribute("href", "https://ejemplo.com/a");
  await page.keyboard.press("Shift+Home");
  await page.click('[data-act="color"]');
  await page.locator(".pd-pop [data-color]").nth(2).click();
  await saved(page);
  await page.reload();
  await expect(sheet(page).locator(".pd-math .katex")).toBeVisible();
  await expect(sheet(page).locator("img.pd-image")).toBeVisible();
  expect(await sheet(page).locator("img.pd-image").evaluate((image) => image.naturalWidth)).toBe(60);
  await expect(sheet(page).locator("tr")).toHaveCount(3);
  await expect(sheet(page).locator('li[data-checked="true"]')).toContainText("Entregar");
  await expect(sheet(page).locator(".pd-page-break")).toHaveCount(1);
  await expect(sheet(page).locator("a")).toHaveText("web");
  // Deshacer y rehacer.
  await sheet(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("zzz");
  await page.keyboard.press("Control+z");
  await expect(sheet(page)).not.toContainText("zzz");
  await page.keyboard.press("Control+y");
  await expect(sheet(page)).toContainText("zzz");
});

const WORD = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p.MsoNormal{margin:0}</style></head><body><!--StartFragment-->
<h1 style='mso-style-link:"T1"'><span lang=ES style='font-size:20.0pt;font-family:"Calibri Light"'>Informe<o:p></o:p></span></h1>
<p class=MsoNormal><b><span style='color:black;font-family:Calibri'>Fuerte</span></b><span> normal </span><span style='color:#C00000'>rojo</span> <a href="https://ejemplo.com/">enlace</a> <a href="javascript:alert(1)">malo</a><o:p></o:p></p>
<p class=MsoListParagraphCxSpFirst style='mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>Primero<o:p></o:p></p>
<p class=MsoListParagraphCxSpMiddle style='mso-list:l0 level2 lfo1'><![if !supportLists]><span style='font-family:"Courier New"'><span style='mso-list:Ignore'>o<span>&nbsp;&nbsp; </span></span></span><![endif]>Dentro<o:p></o:p></p>
<p class=MsoListParagraphCxSpLast style='mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>·<span>&nbsp;&nbsp; </span></span></span><![endif]>Segundo<o:p></o:p></p>
<table class=MsoTableGrid border=1><tr><td width=100><p class=MsoNormal>A1<o:p></o:p></p></td><td><p class=MsoNormal>B1</p></td></tr></table>
<script>window.__malo = 1</script><img src="x" onerror="window.__malo = 1">
<!--EndFragment--></body></html>`;

test("pegar desde Word, Google Docs y una web deja solo el formato útil", async ({ page }) => {
  await newDocument(page);
  await paste(page, { "text/html": WORD, "text/plain": "Informe" });
  await expect(sheet(page).locator("h1")).toHaveText("Informe");
  await expect(sheet(page).locator("strong")).toHaveText("Fuerte");
  await expect(sheet(page).locator("a")).toHaveCount(1);
  await expect(sheet(page).locator("ul > li")).toHaveCount(3);
  await expect(sheet(page).locator("ul ul > li")).toHaveText("Dentro");
  await expect(sheet(page).locator("td, th")).toHaveCount(2);
  const html = await sheet(page).innerHTML();
  expect(html).not.toMatch(/Mso|mso-|Calibri|o:p|·|javascript|onerror|<script/i);
  expect(html).toMatch(/color: ?(rgb\(192, 0, 0\)|#c00000)/i);
  expect(await page.evaluate(() => window.__malo)).toBeUndefined();

  // Google Docs envuelve todo en un <b> que no es negrita.
  await page.keyboard.press("Control+a");
  await paste(page, { "text/html": '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:400">Normal </span><span style="font-weight:700">gordo</span><span style="font-style:italic"> inclinado</span></p></b>' });
  await expect(sheet(page).locator("strong")).toHaveText("gordo");
  await expect(sheet(page).locator("em")).toContainText("inclinado");
  // Una captura del portapapeles entra como imagen.
  await page.evaluate((png) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], "captura.png", { type: "image/png" }));
    document.querySelector(".pd-content").dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, PNG);
  await expect(sheet(page).locator("img.pd-image")).toHaveCount(1);
});

test("copia de seguridad y restauración, también de «solo notas»", async ({ page, browser }, info) => {
  await newDocument(page);
  await page.keyboard.type("Documento de la copia");
  await page.setInputFiles("#pdImageInput", { name: "foto.png", mimeType: "image/png", buffer: Buffer.from(PNG, "base64") });
  await expect(sheet(page).locator("img.pd-image")).toHaveCount(1);
  await saved(page);
  await openData(page);
  const [download] = await Promise.all([page.waitForEvent("download"), page.click('[data-data="backup-notes"]')]);
  const file = info.outputPath("copia.paperbackup");
  await download.saveAs(file);

  const context = await browser.newContext({ serviceWorkers: "block" });
  await offlineCdn(context);
  const other = await context.newPage();
  await other.goto(page.url());
  await other.click("#emptyLibraryBtn");
  await openData(other);
  await other.setInputFiles("#restoreInput", file);
  await expect.poll(async () => (await records(other)).length).toBe(1);
  await expect(other.locator("#docWorkspace .pd-content")).toContainText("Documento de la copia");
  await expect(other.locator("#docWorkspace img.pd-image")).toHaveCount(1);
  // Restaurar otra vez no duplica; con cambios propios se conservan las dos.
  if (await other.locator("#dataPanel").isVisible()) await other.click("#closeData");
  if (await other.locator("#libraryPanel").isVisible()) await other.click("#closeLibrary");
  await other.locator("#docWorkspace .pd-content p").first().click();
  await other.keyboard.type("CAMBIO ");
  await saved(other);
  await openData(other);
  await other.waitForTimeout(600); // el panel termina de dibujarse
  await other.setInputFiles("#restoreInput", file);
  await expect.poll(async () => (await records(other)).length).toBe(2);
  const texts = (await records(other)).map((item) => item.text.includes("CAMBIO")).sort();
  expect(texts).toEqual([false, true]);
  await context.close();
});

// El PDF lo hace el navegador al imprimir: aquí se intercepta `print()` con la
// página ya preparada y se imprime con el mismo motor.
async function printToPdf(page, path, trigger) {
  await page.evaluate(() => {
    window.print = () => (window.__ready = true);
  });
  await trigger();
  await page.waitForFunction(() => window.__ready);
  await page.pdf({ path, preferCSSPageSize: true, printBackground: true });
  await page.evaluate(() => (window.__ready = false));
  await expect(page.locator("#docPrint")).toHaveCount(0);
}
async function readPdf(path) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(path)), useSystemFonts: true }).promise;
  const pages = [];
  for (let number = 1; number <= doc.numPages; number++) {
    const page = await doc.getPage(number);
    const { items } = await page.getTextContent();
    pages.push({ view: page.view, items: items.filter((item) => item.str.trim()).map((item) => ({ text: item.str, x: item.transform[4], y: item.transform[5], size: Math.abs(item.transform[3]) })), text: items.map((item) => item.str).join("").replace(/\s+/g, " "), links: (await page.getAnnotations()).filter((item) => item.url).map((item) => item.url) });
  }
  return pages;
}

test("PDF de varias páginas: texto, enlaces, números y cortes; y su sitio en la biblioteca", async ({ page }, info) => {
  await newDocument(page);
  const rows = Array.from({ length: 40 }, (_, i) => `<tr><td>Fila ${i + 1} inicio</td><td><p>línea a</p><p>línea b</p><p>Fila ${i + 1} fin</p></td></tr>`).join("");
  // Los títulos caen a distintas alturas: alguno tocaría el final de una página.
  const sections = Array.from({ length: 26 }, (_, i) => `<h2>Apartado ${i + 1}</h2><p>Comienzo ${i + 1} ${"palabras de relleno para ocupar sitio ".repeat(9 + (i % 5) * 4)}</p>`).join("");
  await paste(page, { "text/html": `<h1>Memoria anual</h1><p>Visita <a href="https://ejemplo.com/informe">el informe</a> o <a href="mailto:yo@ejemplo.com">escribe</a>. Acentos: ñáéíóú €.</p>${sections}<table>${rows}</table><p>Última línea</p>` });
  await expect(sheet(page)).toContainText("Última línea");
  await saved(page);

  await page.click('[data-act="pdf"]');
  await expect(page.locator(".pd-steps li")).toHaveCount(4);
  await page.check(".pd-steps [data-numbers]");
  const path = info.outputPath("memoria.pdf");
  await printToPdf(page, path, () => page.click(".pd-steps [data-print]"));
  const pages = await readPdf(path);
  expect(pages.length).toBeGreaterThan(5);
  const all = pages.map((item) => item.text).join(" ");
  expect(pages[0].view.slice(2).map(Math.round)).toEqual([595, 842]);
  expect(all).toContain("Memoria anual");
  expect(all).toContain("ñáéíóú €");
  expect(all).toContain("Última línea");
  expect(all).not.toContain("Guardar como PDF"); // nada de la interfaz
  expect(pages.flatMap((item) => item.links)).toEqual(expect.arrayContaining(["https://ejemplo.com/informe", "mailto:yo@ejemplo.com"]));
  for (const [index, item] of pages.entries()) {
    // Margen de 25 mm (70,9 pt) a los lados y número de página abajo.
    expect(Math.min(...item.items.map((part) => part.x))).toBeGreaterThan(70);
    expect(item.items.filter((part) => part.y < 60).map((part) => part.text)).toEqual([String(index + 1)]);
    // Ningún título es lo último de su página.
    const last = item.items.filter((part) => part.y >= 60).sort((a, b) => a.y - b.y)[0];
    expect(last.text).not.toMatch(/^Apartado \d+$/);
  }
  // Cada fila está entera en una página.
  const pageOf = (text) => pages.findIndex((item) => item.text.includes(text));
  for (let i = 1; i <= 40; i++) {
    expect(pageOf(`Fila ${i} inicio`)).toBeGreaterThanOrEqual(0);
    expect(pageOf(`Fila ${i} inicio`)).toBe(pageOf(`Fila ${i} fin`));
  }

  // Se añade a la biblioteca, enlazado.
  await page.setInputFiles('.pd-steps input[type="file"]', path);
  await page.locator("#toast button", { hasText: "Abrir" }).click();
  await expect(page.locator("#continuousView .cont-page canvas").first()).toBeVisible();
  let list = await records(page);
  const first = list.find((item) => item.kind === "pdf");
  expect(first.name).toBe("Memoria anual.pdf");
  // Volver al original, cambiarlo y regenerar: se actualiza el mismo.
  await page.click("#homeBtn");
  await expect(page.locator(".lib-book")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("original editable");
  await page.keyboard.press("Enter");
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press("Control+Home");
  await sheet(page).locator("h1").click();
  await page.keyboard.type("Nueva ");
  await saved(page);
  const second = info.outputPath("memoria-2.pdf");
  await page.click('[data-act="pdf"]');
  await printToPdf(page, second, () => page.click(".pd-steps [data-print]"));
  await page.setInputFiles('.pd-steps input[type="file"]', second);
  await expect(page.locator("#toast")).toContainText("PDF actualizado");
  list = (await records(page)).filter((item) => item.kind === "pdf");
  expect(list).toHaveLength(1);
  expect(list[0].id).not.toBe(first.id);

  // Con una nota encima, avisa y ofrece crear otro.
  await page.evaluate(async (id) => {
    const { createKvStore } = await import("./storage.js?v=2").catch(() => ({}));
    void createKvStore;
    const db = await new Promise((resolve) => {
      const request = indexedDB.open("paper-reader-db");
      request.onsuccess = () => resolve(request.result);
    });
    const tx = db.transaction("kv", "readwrite");
    const sample = await new Promise((resolve) => {
      const request = tx.objectStore("kv").get(`paper.${id}.source`);
      request.onsuccess = () => resolve(request.result);
    });
    const value = JSON.stringify([{ id: "a1", page: 1, type: "highlight", text: "Memoria", createdAt: 1 }]);
    tx.objectStore("kv").put(typeof sample === "object" ? { ...sample, k: undefined, v: value, t: Date.now() } : value, `paper.${id}.annotations`);
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  }, list[0].id);
  await page.reload();
  await expect(sheet(page)).toBeVisible();
  await page.click('[data-act="pdf"]');
  await page.setInputFiles('.pd-steps input[type="file"]', path);
  await expect(page.locator(".lib-dialog")).toContainText("1 marca");
  await page.locator(".lib-dialog button", { hasText: "Crear otro PDF" }).click();
  await expect.poll(async () => (await records(page)).filter((item) => item.kind === "pdf").length).toBe(2);
});

test("en el móvil la hoja ocupa el ancho y se puede escribir y compartir", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, serviceWorkers: "block" });
  await offlineCdn(context);
  const page = await context.newPage();
  await page.goto(`http://localhost:${process.env.PORT || 8791}/`);
  await page.tap("#emptyNewDocBtn");
  await expect(sheet(page)).toBeVisible();
  await sheet(page).tap();
  await page.keyboard.type("Nota rápida desde el móvil con una línea larga para que tenga que saltar");
  await saved(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const box = await sheet(page).boundingBox();
  expect(box.width).toBeGreaterThan(300);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await context.close();
});

test("una segunda ventana solo lee; buscar encuentra el texto; AltGr escribe", async ({ page, context }) => {
  await newDocument(page);
  await page.keyboard.type("aguja en un pajar y otra aguja");
  await page.keyboard.press("Enter");
  // AltGr+2 en un teclado español llega como Ctrl+Alt con la tecla «@».
  await page.evaluate(() => {
    const target = document.querySelector(".pd-content");
    const event = new KeyboardEvent("keydown", { key: "@", code: "Digit2", ctrlKey: true, altKey: true, bubbles: true, cancelable: true, modifierAltGraph: true });
    target.dispatchEvent(event);
    window.__altgr = event.defaultPrevented;
  });
  expect(await page.evaluate(() => window.__altgr)).toBe(false);
  await expect(sheet(page).locator("h2")).toHaveCount(0);
  await saved(page);
  await page.keyboard.press("Control+f");
  await page.keyboard.type("aguja");
  await page.keyboard.press("Enter");
  await expect(sheet(page).locator(".pd-hit")).toHaveCount(2);

  const other = await context.newPage();
  await other.goto("/");
  await expect(other.locator("#pdNote")).toContainText("otra ventana");
  await expect(other.locator(".pd-content")).toHaveAttribute("contenteditable", "false");
  await page.close();
  await lockReleased(other);
  await other.click("#pdNote button");
  await expect(other.locator(".pd-content")).toHaveAttribute("contenteditable", "true");
});
