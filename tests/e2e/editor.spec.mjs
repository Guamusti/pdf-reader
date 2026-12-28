import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { offlineCdn, FIXTURES } from "./helpers.mjs";

test.use({ viewport: { width: 1360, height: 880 } });
test.beforeEach(async ({ context }) => {
  await offlineCdn(context);
});

async function writeTree(page, files) {
  await page.evaluate(async (tree) => {
    const root = await navigator.storage.getDirectory();
    for (const [path, data] of Object.entries(tree)) {
      const parts = path.split("/");
      let dir = root;
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
      const file = await dir.getFileHandle(parts.at(-1), { create: true });
      const writable = await file.createWritable();
      await writable.write(typeof data === "string" ? data : new Uint8Array(data));
      await writable.close();
    }
  }, files);
}

test("Markdown en vivo: vista previa enriquecida, edición dividida, Ctrl+S y búsqueda", async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector("#fileInput", { state: "attached" });
  const md = [
    "# Apuntes de Álgebra",
    "",
    "Texto con **negrita** y una tabla:",
    "",
    "| Variable | Valor |",
    "| --- | --- |",
    "| alpha | 42 |",
    "",
    "## Código de ejemplo",
    "",
    "```python",
    "def suma(a, b):",
    "    return a + b",
    "```",
    "",
    "- [x] Revisar apuntes",
  ].join("\n");
  await page.setInputFiles("#fileInput", [
    { name: "apuntes.md", mimeType: "text/markdown", buffer: Buffer.from(md) },
  ]);
  await expect(page.locator("#docTitle")).toHaveText("apuntes.md");
  await expect(page.locator("#codeWorkspace")).toBeVisible();
  // Empieza en modo Lectura con bloques de código resaltados y tabla.
  await expect(page.locator("#codeWorkspace .ce-preview-pane")).toBeVisible();
  await expect(page.locator('#codeWorkspace .md-code-block code[data-lang="python"] .tok-kw')).toContainText(["def", "return"]);
  await expect(page.locator("#codeWorkspace .md-table-wrap td")).toContainText(["alpha", "42"]);
  await expect(page.locator("#outlineList")).toContainText("Apuntes de Álgebra");
  await expect(page.locator("#outlineList")).toContainText("Código de ejemplo");

  // Cambiar a Dividido, editar y guardar con Ctrl+S.
  await page.click('#codeWorkspace [data-ce-mode="split"]');
  await expect(page.locator("#codeWorkspace [data-ce-input]")).toBeVisible();
  await expect(page.locator("#codeWorkspace .ce-preview-pane")).toBeVisible();
  const textarea = page.locator("#codeWorkspace [data-ce-input]");
  await textarea.fill(`${md}\n\n## Nueva sección\n\nPárrafo añadido en vivo.`);
  await expect(page.locator("#codeWorkspace [data-ce-dirty]")).toBeVisible();
  await expect(page.locator("#codeWorkspace .ce-preview-pane")).toContainText("Párrafo añadido en vivo.");
  await textarea.press("Control+s");
  await expect(page.locator("#codeWorkspace [data-ce-dirty]")).toBeHidden();

  // Buscar con Ctrl+F resalta coincidencias en el editor.
  await page.keyboard.press("Control+f");
  await page.fill("#paletteInput", "Párrafo");
  await page.keyboard.press("Enter");
  await expect(page.locator("#codeWorkspace .ce-highlight mark.search-hit")).toHaveCount(1);

  // Al recargar se conservan los cambios guardados.
  await page.reload();
  await expect(page.locator("#docTitle")).toHaveText("apuntes.md");
  await expect(page.locator("#codeWorkspace .ce-preview-pane")).toContainText("Párrafo añadido en vivo.");
});

test("Código, LaTeX y CSV: resaltado, índice automático, Ctrl+H, tabla CSV y filtro Código", async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector("#fileInput", { state: "attached" });
  const tex = [
    "% Memoria de prácticas",
    "\\section{Introducción}",
    "Texto inicial con Lemas importantes.",
    "\\subsection{Lemas}",
    "Más Lemas aquí.",
  ].join("\n");
  await page.setInputFiles("#fileInput", [
    { name: "memoria.tex", mimeType: "text/plain", buffer: Buffer.from(tex) },
  ]);
  await expect(page.locator("#docTitle")).toHaveText("memoria.tex");
  await expect(page.locator("#codeWorkspace .ce-lang")).toHaveText("LaTeX");
  await expect(page.locator("#codeWorkspace .ce-highlight .tok-cmd").first()).toContainText("\\section");
  await expect(page.locator("#outlineList")).toContainText("Introducción");
  await expect(page.locator("#outlineList")).toContainText("Lemas");

  // Buscar y reemplazar con Ctrl+H.
  await page.keyboard.press("Control+h");
  await expect(page.locator("#codeWorkspace [data-ce-replace]")).toBeVisible();
  await page.fill("#codeWorkspace [data-ce-find]", "Lemas");
  await page.fill("#codeWorkspace [data-ce-with]", "Teoremas");
  await page.click('#codeWorkspace [data-ce-r="all"]');
  await expect(page.locator("#codeWorkspace [data-ce-input]")).toHaveValue(/Teoremas/);
  await expect(page.locator("#codeWorkspace [data-ce-input]")).not.toHaveValue(/Lemas/);

  // Abrir un CSV: por defecto se ve como tabla y se puede cambiar a código.
  const csv = "Asignatura,Nota\nÁlgebra,9.5\nCálculo,8.7\n";
  await page.setInputFiles("#fileInput", [
    { name: "notas.csv", mimeType: "text/csv", buffer: Buffer.from(csv) },
  ]);
  await expect(page.locator("#codeWorkspace .csv-table th")).toContainText(["#", "Asignatura", "Nota"]);
  await expect(page.locator("#codeWorkspace .csv-table td")).toContainText(["Álgebra", "9.5"]);
  await page.click('#codeWorkspace [data-ce-mode="code"]');
  await expect(page.locator("#codeWorkspace [data-ce-input]")).toHaveValue(/Asignatura,Nota/);

  // En la biblioteca aparece el filtro «Código» con ambos archivos.
  await page.click("#homeBtn");
  const codeFilter = page.locator('#libraryFilters [data-library-filter="code"]');
  await expect(codeFilter).toBeVisible();
  await codeFilter.click();
  await expect(page.locator("#library .lib-book")).toHaveCount(2);
});

test("Carpeta vinculada (OPFS): guarda en disco, crea archivos nuevos y navega con «En esta carpeta»", async ({ page }) => {
  const pdf = [...(await readFile(`${FIXTURES}/paper.pdf`))];
  await page.goto("/");
  await page.waitForSelector("#fileInput", { state: "attached" });
  await writeTree(page, {
    "Proyecto/README.md": "# Proyecto\n\nDescripción inicial.",
    "Proyecto/main.py": "def hola():\n    return 1\n",
    "Proyecto/resumen.pdf": pdf,
    "Proyecto/__pycache__/ignorado.py": "x = 1\n",
    "Proyecto/build/ignorado.tex": "\\section{No}\n",
  });
  await page.evaluate(() => {
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("Proyecto");
  });
  await page.click("#homeBtn");
  await page.click("#libraryAddMore");
  await page.locator("#libraryMenu button", { hasText: "Vincular carpeta del ordenador" }).click();
  await expect(page.locator(".lib-crumb.is-current")).toHaveText("Proyecto");
  await expect(page.locator("#library .lib-book")).toHaveCount(3);

  // Abrir main.py: aparece el explorador «En esta carpeta» con los 3 hermanos.
  await page.locator("#library .lib-book", { hasText: "main" }).locator(".lib-open").click();
  await expect(page.locator("#docTitle")).toHaveText("main.py");
  await expect(page.locator("#folderFilesSection")).toBeVisible();
  await expect(page.locator("#folderFilesList .folder-file-row")).toHaveCount(3);

  // Editar y guardar con Ctrl+S: se escribe en el disco (OPFS) y no se guarda blob en IndexedDB.
  const input = page.locator("#codeWorkspace [data-ce-input]");
  await input.fill("def hola():\n    return 42\n");
  await input.press("Control+s");
  await expect(page.locator("#codeWorkspace [data-ce-dirty]")).toBeHidden();
  const diskText = await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("Proyecto");
    const fh = await dir.getFileHandle("main.py");
    return (await fh.getFile()).text();
  });
  expect(diskText).toContain("return 42");

  // Crear un nuevo archivo desde el botón «+» de «En esta carpeta».
  await page.click("#folderNewFileBtn");
  await page.fill(".lib-dialog input", "tema.tex");
  await page.click('.lib-dialog button[type="submit"]');
  await expect(page.locator("#docTitle")).toHaveText("tema.tex");
  await expect(page.locator("#folderFilesList .folder-file-row")).toHaveCount(4);

  const createdOnDisk = await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("Proyecto");
    const fh = await dir.getFileHandle("tema.tex");
    return (await fh.getFile()).text();
  });
  expect(createdOnDisk).toContain("\\section{Introducción}");

  // Verificar que los registros vinculados en IndexedDB no almacenan blob.
  const dbCheck = await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const r = indexedDB.open("paper-reader-db");
      r.onsuccess = () => resolve(r.result);
    });
    const recs = await new Promise((resolve) => {
      const r = db.transaction("pdfs").objectStore("pdfs").getAll();
      r.onsuccess = () => resolve(r.result);
    });
    return recs.filter((r) => r.id.startsWith("lnk:")).map((r) => [r.name, Boolean(r.blob), Boolean(r.handle)]).sort();
  });
  expect(dbCheck).toEqual([
    ["README.md", false, true],
    ["main.py", false, true],
    ["resumen.pdf", false, true],
    ["tema.tex", false, true],
  ]);

  // Cambiar a README.md desde la lista lateral de la carpeta.
  await page.locator("#folderFilesList .folder-file-open", { hasText: "README" }).click();
  await expect(page.locator("#docTitle")).toHaveText("README.md");

  // Ctrl+O abre el selector rápido mostrando archivos recientes y de la carpeta.
  await page.keyboard.press("Control+o");
  await expect(page.locator("#palette")).toBeVisible();
  await expect(page.locator("#paletteList")).toContainText("main");
});

test("Vista dividida mixta: PDF a la izquierda, Markdown/Código a la derecha e intercambio", async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector("#fileInput", { state: "attached" });
  await page.setInputFiles("#fileInput", [
    { name: "script.py", mimeType: "text/plain", buffer: Buffer.from("def calcular(x):\n    return x * 2\n") },
  ]);
  await expect(page.locator("#docTitle")).toHaveText("script.py");
  await page.setInputFiles("#fileInput", [`${FIXTURES}/paper.pdf`]);
  await expect(page.locator("#docTitle")).toContainText(/paper/i);
  await page.waitForSelector("#continuousView .textLayer span");

  // Abrir vista dividida con D: aparece script.py a la derecha con resaltado de código.
  await page.keyboard.press("d");
  await expect(page.locator("#splitPane")).toBeVisible();
  await expect(page.locator("#splitPane")).toHaveClass(/split-is-text/);
  await expect(page.locator("#splitPages .split-code-pre .tok-kw")).toContainText(["def", "return"]);

  // Intercambiar lados: script.py pasa al editor de la izquierda y paper.pdf al lado derecho.
  await page.click("#splitSwap");
  await expect(page.locator("#docTitle")).toHaveText("script.py");
  await expect(page.locator("#codeWorkspace")).toBeVisible();
  await expect(page.locator("#splitPane")).not.toHaveClass(/split-is-text/);
  await expect.poll(() => page.locator("#splitPages .split-page canvas").count()).toBeGreaterThan(0);
});
