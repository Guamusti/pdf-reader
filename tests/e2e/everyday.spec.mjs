// Lo que más estorbaba en el uso de cada día: notas que no se veían en el
// scroll continuo, avisos que tapaban botones, archivos que no se abren,
// tiempos de lectura inventados y «Preparando…» encima del menú de compartir.
import { test, expect, devices } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { offlineCdn, openDoc, FIXTURES } from "./helpers.mjs";

const { defaultBrowserType, ...iphone } = devices["iPhone 13"];
const pdf = async (name, as = name) => ({ name: as, mimeType: "application/pdf", buffer: await readFile(`${FIXTURES}/${name}`) });
const broken = { name: "apuntes rotos.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nesto no es un PDF") };

test.beforeEach(async ({ context }) => {
  await offlineCdn(context);
});
async function pinNote(page, text) {
  await page.keyboard.press("n");
  const box = await page.locator("#canvasWrap").boundingBox();
  await page.mouse.click(box.x + 150, box.y + 200);
  await page.keyboard.type(text);
  await page.waitForTimeout(900);
}
async function openLibrary(page) {
  await page.evaluate(() => document.getElementById("homeBtn").click());
  await expect(page.locator("#libraryPanel")).toBeVisible();
}

test.describe("escritorio", () => {
  test.use({ viewport: { width: 1360, height: 820 } });

  test("una nota pegada en la página se ve también en scroll continuo, y se abre y se mueve desde allí", async ({ page }) => {
    await openDoc(page, "refs.pdf");
    await pinNote(page, "Volver a esto");
    await page.reload();
    const pin = page.locator('.cont-page[data-page="1"] .sticky-pin');
    await expect(pin).toBeVisible();
    await pin.click();
    await expect(page.locator("#notesBody [data-note-text]").first()).toHaveValue("Volver a esto");
    await page.waitForTimeout(500);
    const before = await pin.boundingBox();
    await page.mouse.move(before.x + 15, before.y + 15);
    await page.mouse.down();
    await page.mouse.move(before.x + 75, before.y + 55, { steps: 6 });
    await page.mouse.up();
    const after = await page.locator('.cont-page[data-page="1"] .sticky-pin').boundingBox();
    expect(Math.abs(after.x - before.x - 60)).toBeLessThan(8);
    expect(Math.abs(after.y - before.y - 40)).toBeLessThan(8);
  });

  test("un PDF dañado, vacío o de otro tipo se explica y no ensucia la biblioteca", async ({ page }) => {
    await openDoc(page, "refs.pdf");
    const toast = page.locator("#toast");
    await page.setInputFiles("#fileInput", broken);
    await expect(toast).toContainText("«apuntes rotos» está dañado o incompleto y no se ha añadido");
    await page.setInputFiles("#fileInput", { ...broken, name: "vacio.pdf", buffer: Buffer.alloc(0) });
    await expect(toast).toContainText("está vacío");
    await page.setInputFiles("#fileInput", { name: "trabajo.docx", mimeType: "application/octet-stream", buffer: Buffer.from("PK") });
    await expect(toast).toContainText("como PDF desde su programa");
    await page.setInputFiles("#fileInput", [{ name: "foto.jpg", mimeType: "image/jpeg", buffer: Buffer.from("x") }, await pdf("paper.pdf")]);
    await expect(toast).toContainText("1 de 2 documentos añadidos. No se pudo con «foto.jpg»");
    await openLibrary(page);
    await expect(page.locator(".lib-book")).toHaveCount(2);
    await expect(page.locator("#library")).not.toContainText("rotos");
  });

  test("sin saber cuántas páginas tiene un documento no se inventa el tiempo de lectura", async ({ page }) => {
    await page.goto("/");
    await page.waitForSelector("#fileInput", { state: "attached" });
    await page.setInputFiles("#fileInput", [await pdf("refs.pdf"), await pdf("paper.pdf")]);
    await expect(page.locator("#continuousView canvas").first()).toBeVisible();
    await openLibrary(page);
    const card = page.locator(".lib-book", { hasText: "refs" });
    // Al hacerle la portada se cuentan sus páginas, y la ficha se pone al día sola.
    await expect(card).toContainText("Sin empezar");
    await expect(card).toContainText(/p\. 1 de \d+/, { timeout: 15000 });
  });
});

test.describe("móvil", () => {
  test.use(iphone);

  test("los avisos no tapan los botones de la anotación y los modos se cancelan sin teclado", async ({ page }) => {
    await openDoc(page, "refs.pdf");
    await page.keyboard.press("n");
    const toast = page.locator("#toast");
    await expect(toast).toContainText("Toca la página");
    await expect(toast).not.toContainText("Esc");
    await toast.locator("button", { hasText: "Cancelar" }).tap();
    await expect(page.locator("body")).not.toHaveClass(/sticky-placing/);
    // Recortar: un toque sin arrastrar sale (antes no había forma).
    await page.keyboard.press("x");
    await expect(page.locator("#captureOverlay")).toHaveClass(/show/);
    await page.touchscreen.tap(180, 300);
    await expect(page.locator("#captureOverlay")).not.toHaveClass(/show/);
    // Texto sobre la página: el aviso queda por encima del panel.
    await page.evaluate(() => document.getElementById("markerModeBtn").click());
    await page.evaluate(() => document.querySelector('[data-strip-tool="text"]').click());
    await page.touchscreen.tap(180, 260);
    await expect(page.locator("#annotationEditor")).toBeVisible();
    await expect(toast).toHaveClass(/show/);
    await page.waitForTimeout(300);
    const [notice, panel] = [await toast.boundingBox(), await page.locator("#annotationEditor").boundingBox()];
    expect(notice.y + notice.height).toBeLessThan(panel.y);
  });

  test("al compartir, «Preparando…» se quita aunque el sistema no conteste", async ({ page, context }) => {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
      Object.defineProperty(navigator, "share", { configurable: true, value: () => ((window.__sharing = true), new Promise(() => {})) });
    });
    await openDoc(page, "refs.pdf");
    await pinNote(page, "Para enviar");
    await page.keyboard.press("Escape");
    await page.evaluate(() => document.getElementById("mobileMoreBtn").click());
    await page.click('[data-mm="pdf"]');
    await expect.poll(() => page.evaluate(() => window.__sharing)).toBe(true);
    await expect(page.locator("#loader")).toBeHidden();
  });

  test("la biblioteca vacía dice qué hace su botón y no habla de arrastrar con el ratón", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".empty-drop-hint")).toBeHidden();
    await page.click("#emptyLibraryBtn");
    await expect(page.locator(".lib-empty .lib-add span:last-child")).toBeVisible();
    await expect(page.locator(".lib-foot .mouse-only")).toBeHidden();
  });
});
