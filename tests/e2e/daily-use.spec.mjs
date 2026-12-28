// Comodidades del día a día: burbuja movible, hojas que se arrastran, doble
// toque, avisos con «Deshacer», marcadores con nombre, numeración impresa…
import { test, expect, devices } from "@playwright/test";
import { PDFDocument, PDFName, PDFNumber } from "pdf-lib";
import { offlineCdn, mockBuiltinAi, openDoc, openSingleDoc, drag, stylus } from "./helpers.mjs";

const { defaultBrowserType, ...iphone } = devices["iPhone 13"];
const box = (page, selector) => page.locator(selector).boundingBox();

test.beforeEach(async ({ context }) => {
  await offlineCdn(context);
  await mockBuiltinAi(context, "Listo.");
  // Voz simulada: apunta lo que se lee y no termina nunca la frase.
  await context.addInitScript(() => {
    window.__spoken = [];
    window.speechSynthesis.speak = (utterance) => window.__spoken.push(utterance.text);
  });
});

async function selectText(page, needle) {
  await page.waitForSelector("#textLayer span");
  await page.evaluate((needle) => {
    const span = [...document.querySelectorAll("#textLayer span")].find((node) => node.textContent.includes(needle));
    const range = document.createRange();
    range.selectNodeContents(span);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  }, needle);
}

test.describe("escritorio", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("la burbuja se arrastra, se pega al lado, se recuerda y se cierra en la ✕", async ({ page }) => {
    await openDoc(page, "paper.pdf");
    await page.click("#captureBtn");
    await page.click("#dockFloat");
    await page.click("#assistantMinimize");
    const start = await box(page, "#assistantPanel");
    await drag(page, start.x + 26, start.y + 26, 500, 300);
    // Sigue siendo burbuja (el arrastre no la abre) y va al borde izquierdo de la lectura.
    await expect(page.locator("#assistantPanel")).toHaveClass(/is-minimized/);
    await expect.poll(async () => Math.round((await box(page, "#assistantPanel")).x)).toBe(284);
    expect(Math.abs((await box(page, "#assistantPanel")).y - 274)).toBeLessThan(4);
    // Con el teclado, a la derecha; y un clic la abre.
    await page.focus("#assistantPanel");
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => Math.round((await box(page, "#assistantPanel")).x)).toBe(1376);
    await page.click("#assistantPanel");
    await expect(page.locator("#assistantInput")).toBeVisible();
    // Al minimizarla de nuevo vuelve donde se dejó.
    await page.click("#assistantMinimize");
    await expect.poll(async () => Math.round((await box(page, "#assistantPanel")).x)).toBe(1376);
    const now = await box(page, "#assistantPanel");
    await drag(page, now.x + 26, now.y + 26, 720, 845);
    await expect(page.locator("#assistantPanel")).toBeHidden();
    await expect(page.locator(".bubble-trash")).toBeHidden();
    await page.click("#captureBtn");
    await expect(page.locator("#assistantInput")).toBeVisible();
  });

  test("marcadores: nombre propio, quitar y deshacer", async ({ page }) => {
    await openDoc(page, "refs.pdf");
    await page.keyboard.press("b");
    const row = page.locator("#bookmarkList .bookmark-row");
    await row.hover();
    await row.locator("[data-bookmark-rename]").click();
    await page.fill(".lib-dialog input", "Teorema clave");
    await page.keyboard.press("Enter");
    await expect(row.locator("strong")).toHaveText("Teorema clave");
    await expect(row.locator("small")).toHaveText("Página 1");
    await row.hover();
    await row.locator("[data-bookmark-remove]").click();
    await expect(row).toHaveCount(0);
    await page.click("#toast button");
    await expect(row.locator("strong")).toHaveText("Teorema clave");
  });

  test("copiar una selección ofrece copiarla con cita, y escucharla empieza ahí", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openSingleDoc(page, "paper.pdf");
    await selectText(page, "Second part");
    await page.click("#copySelectionBtn");
    await page.click("#toast button");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("«Second part of the page.» (paper, p. 1)");
    await selectText(page, "Second part");
    await page.click("#listenSelectionBtn");
    await expect.poll(() => page.evaluate(() => window.__spoken.at(-1) || "")).toContain("Second part");
    // La velocidad se recuerda.
    await page.selectOption("#ttsRate", "1.5");
    await page.waitForTimeout(500);
    await page.reload();
    await page.waitForSelector("#continuousView:not([hidden]) .cont-page:first-child");
    await expect(page.locator("#ttsRate")).toHaveValue("1.5");
  });

  test("borrar la conversación se puede deshacer y la pregunta a medias no se pierde", async ({ page }) => {
    await openDoc(page, "paper.pdf");
    await page.click("#captureBtn");
    await page.fill("#assistantInput", "¿Qué es V?");
    await page.keyboard.press("Enter");
    await expect(page.locator("#assistantThread")).toContainText("Listo.");
    await page.click("#assistantNew");
    await expect(page.locator("#assistantThread")).not.toContainText("Listo.");
    await page.click("#toast button");
    await expect(page.locator("#assistantThread")).toContainText("Listo.");
    await page.fill("#assistantInput", "Pregunta a medias");
    await page.waitForTimeout(500);
    await page.reload();
    await expect(page.locator("#assistantInput")).toHaveValue("Pregunta a medias");
    // En otro documento no aparece.
    await openDoc(page, "refs.pdf");
    await expect(page.locator("#assistantInput")).toHaveValue("");
  });

  test("numeración impresa: se ve en el pie y se puede ir a ella", async ({ page }) => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < 6; i++) doc.addPage([400, 600]).drawText(`Hoja ${i + 1}`, { x: 40, y: 500 });
    doc.catalog.set(PDFName.of("PageLabels"), doc.context.obj({
      Nums: [PDFNumber.of(0), doc.context.obj({ S: PDFName.of("r") }), PDFNumber.of(3), doc.context.obj({ S: PDFName.of("D"), St: PDFNumber.of(41) })],
    }));
    await page.goto("/");
    await page.setInputFiles("#fileInput", { name: "libro.pdf", mimeType: "application/pdf", buffer: Buffer.from(await doc.save()) });
    await page.waitForSelector("#continuousView:not([hidden]) .cont-page:first-child canvas");
    await expect(page.locator("#pageTotal")).toHaveText("de 6 · impresa i");
    await page.keyboard.press("Control+f");
    await page.fill("#paletteInput", "p 42");
    await page.locator("#paletteList [role=option]", { hasText: "página impresa 42" }).click();
    await expect(page.locator("#pageJump")).toHaveValue("5");
    await expect(page.locator("#pageTotal")).toHaveText("de 6 · impresa 42");
  });

  test("pegar un archivo copiado lo añade a la biblioteca", async ({ page }) => {
    await openDoc(page, "paper.pdf");
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File(["# Pegado\n\nTexto pegado."], "pegado.md", { type: "text/markdown" }));
      document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect(page.locator(".toolbar .title")).toContainText("pegado");
  });
});

test.describe("iPhone", () => {
  test.use({ ...iphone });

  test("doble toque amplía donde se toca y vuelve; uno solo oculta los controles", async ({ page }) => {
    await openDoc(page, "paper.pdf");
    const label = page.locator("#zoomLabel");
    const before = await label.textContent();
    const twice = async () => {
      await page.touchscreen.tap(200, 420);
      await page.waitForTimeout(90);
      await page.touchscreen.tap(202, 421);
    };
    await twice();
    await expect.poll(async () => parseInt(await label.textContent())).toBe(parseInt(before) * 2);
    await expect(page.locator("body")).not.toHaveClass(/reader-chrome-hidden/);
    await page.waitForTimeout(700);
    await twice();
    await expect(label).toHaveText(before);
    await page.waitForTimeout(700);
    await page.touchscreen.tap(200, 420);
    await expect(page.locator("body")).toHaveClass(/reader-chrome-hidden/);
  });

  test("la hoja del asistente se agranda y se cierra arrastrando la cabecera; la burbuja se mueve", async ({ page, context }) => {
    await openDoc(page, "paper.pdf");
    const { touch } = await stylus(context, page);
    const swipe = async (x, from, to, x2 = x) => {
      await touch("touchStart", [[x, from]]);
      for (let i = 1; i <= 6; i++) await touch("touchMove", [[x + ((x2 - x) * i) / 6, from + ((to - from) * i) / 6]]);
      await touch("touchEnd");
    };
    await page.tap("#captureBtn");
    await page.fill("#assistantInput", "a medias");
    const sheet = await box(page, "#assistantPanel");
    await swipe(195, sheet.y + 12, sheet.y - 90);
    await expect.poll(async () => (await box(page, "#assistantPanel")).height).toBeGreaterThan(sheet.height + 20);
    const tall = await box(page, "#assistantPanel");
    await swipe(195, tall.y + 12, tall.y + 420);
    await expect(page.locator("#assistantPanel")).toHaveClass(/is-minimized/);
    await page.waitForTimeout(400); // la burbuja termina de colocarse
    const bubble = await box(page, "#assistantPanel");
    await swipe(bubble.x + 26, bubble.y + 26, 200, 60);
    await expect(page.locator("#assistantPanel")).toHaveClass(/is-minimized/);
    await expect.poll(async () => Math.round((await box(page, "#assistantPanel")).x)).toBe(12);
    await page.tap("#assistantPanel");
    await expect(page.locator("#assistantInput")).toBeVisible();
  });
});
