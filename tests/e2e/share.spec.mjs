// Compartir el documento: hoja del sistema, con o sin lo añadido, y descarga
// cuando el navegador no sabe compartir archivos.
import { test, expect, devices } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { offlineCdn, openDoc, FIXTURES } from "./helpers.mjs";

const { defaultBrowserType, ...iphone } = devices["iPhone 13"];

test.beforeEach(async ({ context }) => {
  await offlineCdn(context);
});

// Hoja de compartir simulada: guarda lo enviado; `outcomes` son los errores de
// cada llamada (null = compartido).
async function mockShare(context, outcomes = [], supported = true) {
  await context.addInitScript(
    ({ outcomes, supported }) => {
      window.__shared = [];
      Object.defineProperty(navigator, "canShare", { configurable: true, value: () => supported });
      Object.defineProperty(navigator, "share", {
        configurable: true,
        value: async ({ files }) => {
          const error = outcomes.shift();
          if (error) throw new DOMException("simulado", error);
          const [file] = files;
          window.__shared.push({ name: file.name, type: file.type, bytes: [...new Uint8Array(await file.arrayBuffer())] });
        },
      });
    },
    { outcomes, supported },
  );
}
const shared = (page) => page.evaluate(() => window.__shared);
const noteTexts = async (bytes) => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  return (await (await doc.getPage(1)).getAnnotations()).map((a) => a.contentsObj?.str).filter(Boolean);
};
async function addNote(page, text) {
  await page.keyboard.press("n");
  const box = await page.locator("#canvasWrap").boundingBox();
  await page.mouse.click(box.x + 200, box.y + 200);
  await page.keyboard.type(text);
  await page.waitForTimeout(700);
  await page.keyboard.press("Escape");
}

test.describe("escritorio", () => {
  test.use({ viewport: { width: 1300, height: 900 } });

  test("sin nada añadido se envía el original", async ({ page, context }) => {
    await mockShare(context);
    await openDoc(page, "refs.pdf");
    await page.click("#appearanceBtn");
    await page.click("#shareBtn");
    await expect(page.locator('[data-choose="annotated"]')).toHaveCount(0);
    await page.click('[data-choose="original"]');
    await expect.poll(async () => (await shared(page)).length).toBe(1);
    const [file] = await shared(page);
    expect([file.name, file.type]).toEqual(["refs.pdf", "application/pdf"]);
    expect(Buffer.from(file.bytes).equals(await readFile(`${FIXTURES}/refs.pdf`))).toBe(true);
  });

  test("con notas se elige si van dentro, también desde la biblioteca", async ({ page, context }) => {
    await mockShare(context);
    await openDoc(page, "refs.pdf");
    await addNote(page, "Repasar esto");
    await page.click("#appearanceBtn");
    await page.click("#shareBtn");
    await expect(page.locator('[data-choose="annotated"]')).toContainText("Incluye 1 nota.");
    await page.click('[data-choose="original"]');
    await expect.poll(async () => (await shared(page)).length).toBe(1);
    expect(await noteTexts((await shared(page))[0].bytes)).not.toContain("Repasar esto");

    // Desde la biblioteca y sin estar abierto: se abre para preparar el PDF.
    await openDoc(page, "paper.pdf");
    await page.evaluate(() => (window.__shared = []));
    await page.click("#homeBtn");
    await page.locator("#library .lib-book").filter({ hasText: "refs" }).locator("[data-move-book]").click();
    await page.locator(".lib-menu").getByText("Compartir…").click();
    await page.click('[data-choose="annotated"]');
    await expect.poll(async () => (await shared(page)).length).toBe(1);
    const [file] = await shared(page);
    expect(file.name).toBe("refs-anotado.pdf");
    expect(await noteTexts(file.bytes)).toContain("Repasar esto");
  });

  test("si el navegador no comparte archivos, se descarga y se avisa", async ({ page, context }) => {
    await mockShare(context, [], false);
    await openDoc(page, "paper.pdf");
    await page.click("#appearanceBtn");
    await page.click("#shareBtn");
    const [download] = await Promise.all([page.waitForEvent("download"), page.click('[data-choose="original"]')]);
    expect(download.suggestedFilename()).toBe("paper.pdf");
    await expect(page.locator("#toast")).toContainText("se ha descargado");
  });
});

test.describe("móvil", () => {
  test.use({ ...iphone });

  test("toque caducado: se pide otro; cancelar no descarga nada", async ({ page, context }) => {
    await mockShare(context, ["NotAllowedError", null, "AbortError"]);
    const downloads = [];
    page.on("download", (download) => downloads.push(download));
    await openDoc(page, "paper.pdf");
    await page.click("#mobileMoreBtn");
    await expect(page.locator('[data-mm="share"]')).toHaveText("Compartir PDF");
    await page.click('[data-mm="share"]');
    await page.click('[data-choose="original"]');
    await page.click('[data-choose="share"]');
    await expect.poll(async () => (await shared(page)).length).toBe(1);
    await page.click("#mobileMoreBtn");
    await page.click('[data-mm="share"]');
    await page.click('[data-choose="original"]');
    await page.waitForTimeout(500);
    expect(await shared(page)).toHaveLength(1);
    expect(downloads).toHaveLength(0);
    await expect(page.locator(".choose-dialog")).toHaveCount(0);
  });
});
