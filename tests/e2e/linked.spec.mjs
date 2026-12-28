import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { offlineCdn, FIXTURES } from "./helpers.mjs";

// Carpetas del ordenador vinculadas a la biblioteca. La carpeta se simula con
// el sistema de archivos privado del navegador (mismos objetos que devuelve
// el selector de carpetas de Chrome).
test.use({ viewport: { width: 1400, height: 900 } });
test.beforeEach(async ({ context }) => {
  await offlineCdn(context);
});

async function writeTree(page, files) {
  await page.evaluate(async (files) => {
    const root = await navigator.storage.getDirectory();
    for (const [path, data] of Object.entries(files)) {
      const parts = path.split("/");
      let dir = root;
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
      if (data === null) {
        await dir.removeEntry(parts.at(-1)).catch(() => {});
        continue;
      }
      if (data === "DIR") {
        await dir.getDirectoryHandle(parts.at(-1), { create: true });
        continue;
      }
      const file = await dir.getFileHandle(parts.at(-1), { create: true });
      const writable = await file.createWritable();
      await writable.write(typeof data === "string" ? data : new Uint8Array(data));
      await writable.close();
    }
  }, files);
}
const pickUniversity = (page) =>
  page.evaluate(() => {
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("00. Universidad");
  });
const tiles = (page) => page.locator("#library .lib-folder .lib-name");
const books = (page) => page.locator("#library .lib-book .lib-name");

test("vincular una carpeta: subcarpetas, documentos, abrir, actualizar y desvincular", async ({ page }) => {
  const pdf = [...(await readFile(`${FIXTURES}/paper.pdf`))];
  const refs = [...(await readFile(`${FIXTURES}/refs.pdf`))];
  await page.goto("/");
  await page.waitForSelector("#fileInput", { state: "attached" });
  await writeTree(page, {
    "00. Universidad/Álgebra/tema1.pdf": pdf,
    "00. Universidad/Álgebra/Prácticas/p1.pdf": refs,
    "00. Universidad/Cálculo/apuntes.md": "# Límites\n\nUn límite es…",
    "00. Universidad/Cálculo/foto.jpg": "no es un documento",
    "00. Universidad/Vacía": "DIR",
    "00. Universidad/.oculta/secreto.pdf": pdf,
    "00. Universidad/guia.pdf": pdf,
  });
  await pickUniversity(page);
  await page.click("#homeBtn");
  await page.click("#libraryAddMore");
  await page.locator("#libraryMenu button", { hasText: "Vincular carpeta del ordenador" }).click();
  // Se entra en la carpeta vinculada, con sus subcarpetas (solo las que
  // tienen documentos) y los documentos sueltos.
  await expect(page.locator(".lib-crumb.is-current")).toHaveText("00. Universidad");
  await expect(tiles(page)).toHaveText(["Álgebra", "Cálculo"]);
  await expect(books(page)).toHaveText(["guia"]);
  await page.locator("#library .lib-folder", { hasText: "Álgebra" }).locator(".lib-folder-open").click();
  await expect(tiles(page)).toHaveText(["Prácticas"]);
  await expect(books(page)).toHaveText(["tema1"]);
  // En la raíz de la biblioteca: la carpeta con su marca.
  await page.locator(".lib-crumb", { hasText: "Biblioteca" }).click();
  await expect(page.locator("#library .lib-folder.is-linked")).toContainText("En tu ordenador");
  await expect(page.locator("#library .lib-folder.is-linked")).toContainText("4 documentos");

  // Se abre leyendo el archivo del disco.
  await page.locator("#library .lib-folder.is-linked .lib-folder-open").click();
  await page.locator("#library .lib-book", { hasText: "guia" }).locator(".lib-open").click();
  await expect(page.locator("#docTitle")).toContainText("guia");
  await expect(page.locator("#continuousView .cont-page:first-child .textLayer")).toContainText("Dimensions of irreducible representations");
  // No se ha copiado: el registro guarda el acceso al archivo, no el PDF.
  expect(await page.evaluate(async () => {
    const db = await new Promise((resolve) => { const r = indexedDB.open("paper-reader-db"); r.onsuccess = () => resolve(r.result); });
    const records = await new Promise((resolve) => { const r = db.transaction("pdfs").objectStore("pdfs").getAll(); r.onsuccess = () => resolve(r.result); });
    return records.filter((record) => record.id.startsWith("lnk:")).map((record) => [record.name, Boolean(record.blob), Boolean(record.handle)]).sort();
  })).toEqual([["apuntes.md", false, true], ["guia.pdf", false, true], ["p1.pdf", false, true], ["tema1.pdf", false, true]]);

  // Cambios en el ordenador: un archivo nuevo, otro borrado.
  await writeTree(page, { "00. Universidad/Cálculo/examen.pdf": pdf, "00. Universidad/Álgebra/tema1.pdf": null });
  await page.click("#homeBtn");
  await page.locator(".lib-crumb", { hasText: "Biblioteca" }).click();
  await expect(page.locator(".lib-crumb.is-current")).toHaveText("Biblioteca");
  await page.locator("#library .lib-folder.is-linked", { hasText: "00. Universidad" }).locator("[data-folder-menu]").click();
  await page.locator("#libraryMenu button", { hasText: "Actualizar desde el ordenador" }).click();
  await expect(page.locator(".toast").first()).toContainText("1 nuevo, 1 ya no está");
  await page.locator("#library .lib-folder.is-linked .lib-folder-open").click();
  await page.locator("#library .lib-folder", { hasText: "Cálculo" }).locator(".lib-folder-open").click();
  await expect(books(page)).toHaveText(["apuntes", "examen"]);

  // Se recuerda al volver a abrir la app (tras guardar la carpeta actual).
  await page.waitForTimeout(800);
  await page.reload();
  await page.click("#homeBtn");
  // La biblioteca vuelve a abrirse donde se dejó (dentro de «Cálculo»).
  await expect(page.locator(".lib-crumb.is-current")).toHaveText("Cálculo");
  await page.locator(".lib-crumb", { hasText: "Biblioteca" }).click();
  await expect(page.locator("#library .lib-folder.is-linked")).toContainText("00. Universidad");
  // Borrar un documento vinculado no lo quita: se explica.
  await page.locator("#library .lib-folder.is-linked .lib-folder-open").click();
  // Sin «force»: las tarjetas nuevas (content-visibility) no reciben clics hasta su primer fotograma.
  await page.locator("#library .lib-book", { hasText: "guia" }).locator(".lib-remove").click();
  await expect(page.locator(".toast").first()).toContainText("carpeta vinculada");

  // Dentro de la carpeta vinculada, la fila de la ruta ofrece «Actualizar» y
  // «Desvincular» (en lugar de «Nueva carpeta»). Ya se está dentro.
  await expect(page.locator("[data-link-refresh]")).toContainText("En tu ordenador");
  await page.click(".lib-path-more");
  await expect(page.locator("#libraryMenu button", { hasText: "Desvincular de la biblioteca" })).toBeVisible();
  await page.keyboard.press("Escape");
  // «Añadir ▾» no ofrece crear carpetas dentro de una carpeta del ordenador.
  await page.click("#libraryAddMore");
  await expect(page.locator("#libraryMenu button", { hasText: "Nueva carpeta" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  // Una subcarpeta también puede desvincular su carpeta raíz.
  await page.locator("#library .lib-folder", { hasText: "Cálculo" }).locator("[data-folder-menu]").click();
  await expect(page.locator("#libraryMenu button", { hasText: "Desvincular «00. Universidad»" })).toBeVisible();
  await page.keyboard.press("Escape");
  // Desvincular: desaparece de la biblioteca; los archivos siguen ahí.
  await page.locator(".lib-crumb", { hasText: "Biblioteca" }).click();
  await expect(page.locator(".lib-crumb.is-current")).toHaveText("Biblioteca");
  await page.locator("#library .lib-folder.is-linked", { hasText: "00. Universidad" }).locator("[data-folder-menu]").click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#libraryMenu button", { hasText: "Desvincular" }).click();
  await expect(page.locator("#library .lib-folder.is-linked")).toHaveCount(0);
  await expect(books(page)).toHaveCount(0);
  expect(await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("00. Universidad");
    return Boolean(await dir.getFileHandle("guia.pdf"));
  })).toBe(true);
});

test("si el navegador olvida el permiso: aviso en la biblioteca y «Dar acceso»", async ({ page }) => {
  const pdf = [...(await readFile(`${FIXTURES}/paper.pdf`))];
  await page.goto("/");
  await page.waitForSelector("#fileInput", { state: "attached" });
  await writeTree(page, { "00. Universidad/tema.pdf": pdf });
  await pickUniversity(page);
  await page.click("#homeBtn");
  await page.click("#libraryAddMore");
  await page.locator("#libraryMenu button", { hasText: "Vincular carpeta del ordenador" }).click();
  await page.locator("#library .lib-book", { hasText: "tema" }).locator(".lib-open").click();
  await expect(page.locator("#continuousView .cont-page:first-child .textLayer")).toContainText("Dimensions");
  // Al volver a abrir la app, Chrome pide el permiso de nuevo.
  await page.addInitScript(() => {
    let granted = false;
    FileSystemHandle.prototype.queryPermission = async () => (granted ? "granted" : "prompt");
    FileSystemHandle.prototype.requestPermission = async () => ((granted = true), "granted");
  });
  await page.reload();
  // No se intenta abrir solo el documento vinculado (no hay permiso).
  await expect(page.locator("#emptyState")).toBeVisible();
  await page.click("#homeBtn");
  await page.locator(".lib-crumb", { hasText: "Biblioteca" }).click();
  await expect(page.locator("#libraryNotice")).toBeVisible();
  await expect(page.locator("#libraryNotice")).toContainText("«00. Universidad» necesita permiso");
  await page.click('#libraryNotice [data-link-grant]');
  await expect(page.locator("#libraryNotice")).toBeHidden();
  await page.locator("#library .lib-folder.is-linked .lib-folder-open").click();
  await page.locator("#library .lib-book", { hasText: "tema" }).locator(".lib-open").click();
  await expect(page.locator("#continuousView .cont-page:first-child .textLayer")).toContainText("Dimensions");
});
