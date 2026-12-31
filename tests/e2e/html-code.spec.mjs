import { test, expect } from "@playwright/test";
import { offlineCdn } from "./helpers.mjs";

test.use({ viewport: { width: 1360, height: 880 } });
test.beforeEach(async ({ context }) => {
  await offlineCdn(context);
});

const frame = (page) => page.frameLocator("iframe.html-frame");
const input = (page) => page.locator("#codeWorkspace [data-ce-input]");
const view = (page, name) => page.click(`#htmlModeSwitch [data-html-view="${name}"]`);
async function create(page, name) {
  if (!(await page.locator("#libraryPanel").isVisible())) await page.click("#homeBtn");
  await page.click("#libraryAddMore");
  await page.locator("#libraryMenu button", { hasText: "Nuevo archivo de texto o código" }).click();
  await page.fill(".lib-dialog input", name);
  await page.click('.lib-dialog button[type="submit"]');
  await expect(page.locator("#libraryPanel")).toBeHidden();
}
const stored = (page) =>
  page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const r = indexedDB.open("paper-reader-db");
      r.onsuccess = () => resolve(r.result);
    });
    const recs = await new Promise((resolve) => {
      const r = db.transaction("pdfs").objectStore("pdfs").getAll();
      r.onsuccess = () => resolve(r.result);
    });
    return Object.fromEntries(await Promise.all(recs.map(async (r) => [r.name, await (r.blob ? r.blob : await r.handle.getFile()).text()])));
  });

test("un HTML nuevo se abre en Código; se edita, se previsualiza y se guarda", async ({ page }) => {
  await page.goto("/");
  await create(page, "pagina.html");
  await expect(input(page)).toBeVisible();
  await expect(page.locator('#htmlModeSwitch [data-html-view="code"]')).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#codeWorkspace [data-ce-lang]")).toHaveText("HTML");
  const body = `<!doctype html>\n<html lang="es"><head><meta charset="utf-8"><title>Mi página</title></head><body>\n<h1>Hola</h1>\n${"<p>relleno</p>\n".repeat(80)}<h2>Final</h2>\n<p>ámbar</p></body></html>`;
  await input(page).fill(body);
  await expect(page.locator("#codeWorkspace [data-ce-dirty]")).toBeVisible();
  await expect(page.locator("#outlineList .outline-name")).toHaveText(["Hola", "Final"]);
  // El índice lleva a la línea del código.
  await page.click('#outlineList .outline-item:has-text("Final")');
  await expect(page.locator("#pageStatus")).toContainText("Línea 84");

  // Vista previa sin guardar, y el borrador sigue al volver.
  await view(page, "original");
  await expect(frame(page).locator("h2")).toHaveText("Final");
  await expect(page.locator("#codeWorkspace")).toBeHidden();
  await view(page, "reflow");
  await expect(page.locator("#reflowReader")).toContainText("ámbar");
  await view(page, "code");
  await expect(input(page)).toHaveValue(body);
  await expect(page.locator("#codeWorkspace [data-ce-dirty]")).toBeVisible();
  expect((await stored(page))["pagina.html"]).not.toContain("ámbar");

  // Ctrl+S también guarda desde la vista de la página.
  await view(page, "reflow");
  await page.keyboard.press("Control+s");
  await expect(page.locator("#docTitle")).toHaveText("Mi página");
  await expect.poll(async () => (await stored(page))["pagina.html"]).toBe(body);

  // Buscar en el código encuentra etiquetas.
  await view(page, "code");
  await expect(page.locator("#codeWorkspace [data-ce-dirty]")).toBeHidden();
  await page.keyboard.press("Control+f");
  await page.fill("#paletteInput", "<h2>");
  await page.keyboard.press("Enter");
  await expect(page.locator("#findBarCount")).toHaveText("1 / 1");
  await page.click("#findBarClose");

  // Al recargar se vuelve a la última vista de lectura, ya con los cambios.
  await page.reload();
  await page.click("#homeBtn");
  await page.locator("#library .lib-book", { hasText: "Mi página" }).locator(".lib-open").click();
  await expect(page.locator("#reflowReader")).toContainText("ámbar");
  await view(page, "original");
  await expect(frame(page).locator("h1")).toHaveText("Hola");
  // El menú «Vista» también tiene Código, y solo en los HTML.
  await page.click("#appearanceBtn");
  await page.click('#appearancePopover [data-reading-mode="code"]');
  await expect(input(page)).toHaveValue(body);
});

test("de Código de un HTML a otros tipos de archivo y vuelta, sin mezclar contenidos", async ({ page }) => {
  await page.goto("/");
  await create(page, "uno.html");
  await expect(input(page)).toHaveValue(/<h1>uno<\/h1>/);
  await create(page, "notas.md");
  await expect(input(page)).toHaveValue(/# notas/);
  await expect(page.locator("#htmlModeSwitch")).toBeHidden();
  await page.click("#appearanceBtn");
  await expect(page.locator('#appearancePopover [data-reading-mode="code"]')).toBeHidden();
  await page.keyboard.press("Escape");
  await create(page, "dos.html");
  await expect(input(page)).toHaveValue(/<h1>dos<\/h1>/);
  await view(page, "original");
  await expect(frame(page).locator("h1")).toHaveText("dos");
});

test("crear archivos vacíos no sustituye a los que ya estaban", async ({ page }) => {
  await page.goto("/");
  await create(page, "a.py");
  await input(page).fill("x = 1\n");
  await input(page).press("Control+s");
  await expect(page.locator("#codeWorkspace [data-ce-dirty]")).toBeHidden();
  await create(page, "b.py");
  await expect(page.locator("#docTitle")).toHaveText("b.py");
  await expect(input(page)).toHaveValue("");
  await create(page, "a.py");
  await expect(input(page)).toHaveValue("x = 1\n");
  expect(await stored(page)).toEqual({ "a.py": "x = 1\n", "b.py": "" });
});

test("carpeta vinculada: guarda el HTML en el disco y no machaca un archivo con el mismo nombre", async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector("#fileInput", { state: "attached" });
  await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("Web", { create: true });
    const latin1 = (text) => Uint8Array.from(text, (ch) => ch.charCodeAt(0));
    for (const [name, data] of [["index.html", latin1('<meta charset="windows-1252">\r\n<h1>España</h1>\r\n')], ["LEEME.md", "# importante"]]) {
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await w.write(data);
      await w.close();
    }
    window.showDirectoryPicker = async () => dir;
    window.disk = async (name) => (await (await dir.getFileHandle(name)).getFile()).text();
  });
  await page.click("#homeBtn");
  await page.click("#libraryAddMore");
  await page.locator("#libraryMenu button", { hasText: "Vincular carpeta del ordenador" }).click();
  await expect(page.locator("#library .lib-book")).toHaveCount(2);
  await create(page, "LEEME.md");
  await expect(page.locator("#docTitle")).toHaveText("LEEME.md");
  expect(await page.evaluate(() => window.disk("LEEME.md"))).toBe("# importante");

  await page.locator("#folderFilesList .folder-file-open", { hasText: "index" }).click();
  await expect(frame(page).locator("h1")).toHaveText("España");
  await view(page, "code");
  await expect(input(page)).toHaveValue(/España/);
  await input(page).fill('<meta charset="windows-1252">\n<h1>España y Perú</h1>\n');
  await input(page).press("Control+s");
  await expect(page.locator("#codeWorkspace [data-ce-dirty]")).toBeHidden();
  expect(await page.evaluate(() => window.disk("index.html"))).toBe('<meta charset="utf-8">\r\n<h1>España y Perú</h1>\r\n');
  await view(page, "original");
  await expect(frame(page).locator("h1")).toHaveText("España y Perú");
});
