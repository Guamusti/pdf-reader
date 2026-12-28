import { test, expect } from "@playwright/test";
import { offlineCdn, openDoc, FIXTURES } from "./helpers.mjs";

test.beforeEach(async ({ context }) => offlineCdn(context));

async function comprobarContinuo(page) {
  await expect(page.locator("#continuousView .cont-page").first()).toBeVisible();
  await expect(page.locator("#canvasWrap")).toBeHidden();
  await page.click("#appearanceBtn");
  await expect(page.locator('[data-view-mode="continuous"]')).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
}

test("cada PDF abre en continuo y reanuda la página aunque se haya elegido Una o Doble", async ({ page }) => {
  await openDoc(page, "refs.pdf");
  await comprobarContinuo(page);
  await page.click("#appearanceBtn");
  await page.click('[data-view-mode="single"]');
  await page.keyboard.press("Escape");
  await expect(page.locator("#pdfCanvas")).toBeVisible();
  await page.click("#toolbarNext");
  await expect(page.locator("#toolbarPage")).toHaveValue("2");
  // El indicador cambia antes de que termine el dibujo y se guarde el progreso.
  await expect(page.locator("#pdfCanvas")).toHaveAttribute("data-page", /:2$/);
  await expect.poll(() => page.evaluate(async () => {
    const { openDatabase, idbRequest } = await import("/storage.js?v=2");
    const db = await openDatabase();
    try {
      const [libro] = await idbRequest(db.transaction("pdfs").objectStore("pdfs").getAll());
      return (await idbRequest(db.transaction("kv").objectStore("kv").get(`paper.${libro.id}.page`)))?.v;
    } finally { db.close(); }
  })).toBe("2");
  await page.reload();
  await comprobarContinuo(page);
  await expect(page.locator("#toolbarPage")).toHaveValue("2");
  await expect(page.locator('#continuousView [data-page="2"] canvas').first()).toBeInViewport();
  await page.click("#appearanceBtn");
  await page.click('[data-view-mode="double"]');
  await page.keyboard.press("Escape");
  await expect(page.locator("#viewer")).toHaveClass(/double-mode/);
  await page.setInputFiles("#fileInput", FIXTURES + "/paper.pdf");
  await expect(page.locator("#docTitle")).toContainText(/paper/i);
  await comprobarContinuo(page);
});

test("al salir de la presentación se recupera el desplazamiento continuo", async ({ page }) => {
  await openDoc(page, "refs.pdf");
  await page.click("#appearanceBtn");
  await page.click("#presentationBtn");
  await expect(page.locator("body")).toHaveClass(/presentation-mode/);
  await page.click("#pmExit");
  await expect(page.locator("body")).not.toHaveClass(/presentation-mode/);
  await comprobarContinuo(page);
});

test("en móvil ignora el diseño antiguo y vuelve a continuo al salir de Lectura", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem("paper.view-mode", "single"));
  await openDoc(page, "refs.pdf");
  await expect(page.locator("#continuousView .cont-page")).toHaveCount(3);
  await page.keyboard.press("l");
  await expect(page.locator("#reflowReader")).toBeVisible();
  await page.keyboard.press("l");
  await expect(page.locator("#reflowReader")).toBeHidden();
  await expect(page.locator("#continuousView .cont-page")).toHaveCount(3);
  await expect(page.locator("#continuousView .textLayer span").first()).toBeVisible();
});
