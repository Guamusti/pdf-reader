// Paneles laterales: el izquierdo (Ctrl+B) y el derecho (Ctrl+Mayús+B), que
// acopla el asistente y las notas junto a la página.
import { test, expect } from "@playwright/test";
import { offlineCdn, mockBuiltinAi, openDoc, drag } from "./helpers.mjs";

test.use({ viewport: { width: 1440, height: 900 } });
test.beforeEach(async ({ context }) => {
  await offlineCdn(context);
});

const box = (page, selector) => page.locator(selector).boundingBox();
const hasClass = (page, name) => page.evaluate((name) => document.body.classList.contains(name), name);

test("Ctrl+B contrae el panel izquierdo, la página crece y se recuerda al volver", async ({ page }) => {
  await openDoc(page, "paper.pdf");
  const before = (await box(page, "#viewer")).width;
  await page.keyboard.press("Control+b");
  await expect(page.locator(".sidebar")).toBeHidden();
  await expect.poll(async () => (await box(page, "#viewer")).width).toBeGreaterThan(before + 200);
  await expect(page.locator("#openSidebar")).toHaveAttribute("aria-expanded", "false");
  // Ctrl+B no marca la página (eso es «B» a secas).
  await expect(page.locator("#bookmarkBtn")).toHaveAttribute("aria-pressed", "false");
  await page.waitForTimeout(500);
  await page.reload();
  await page.waitForSelector("#continuousView:not([hidden]) .cont-page:first-child");
  await expect(page.locator(".sidebar")).toBeHidden();
  await page.keyboard.press("Control+b");
  await expect(page.locator(".sidebar")).toBeVisible();
});

test("el panel izquierdo cambia de ancho, y arrastrado hasta el borde se cierra sin perderlo", async ({ page }) => {
  await openDoc(page, "paper.pdf");
  await drag(page, 272, 500, 360, 500);
  await expect.poll(async () => Math.round((await box(page, ".sidebar")).width)).toBe(360);
  await drag(page, 360, 500, 40, 500);
  await expect(page.locator(".sidebar")).toBeHidden();
  await page.keyboard.press("Control+b");
  await expect.poll(async () => Math.round((await box(page, ".sidebar")).width)).toBe(360);
  await page.locator("#sidebarResizer").dblclick({ position: { x: 6, y: 400 } });
  await expect.poll(async () => Math.round((await box(page, ".sidebar")).width)).toBe(272);
});

test("Ctrl+Mayús+B acopla el asistente sin tapar la página; comparte sitio con las notas", async ({ page, context }) => {
  await mockBuiltinAi(context, "Listo.");
  await openDoc(page, "paper.pdf");
  await page.keyboard.press("Control+Shift+B");
  await expect(page.locator("#assistantPanel")).toBeVisible();
  await page.waitForTimeout(700);
  const panel = await box(page, "#assistantPanel");
  const canvas = await box(page, "#continuousView .cont-page:first-child > canvas:first-child");
  expect(canvas.x + canvas.width).toBeLessThanOrEqual(panel.x);
  expect(Math.round(panel.x + panel.width)).toBe(1440);
  // Las notas ocupan el mismo sitio, y las flechas cambian de pestaña.
  await page.click("#dockTabNotes");
  await expect(page.locator("#notebookPanel")).toBeVisible();
  await expect(page.locator("#assistantPanel")).toBeHidden();
  await page.focus("#dockTabNotes");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#assistantPanel")).toBeVisible();
  // Se cierra también escribiendo dentro, y al recargar vuelve como estaba.
  await page.focus("#assistantInput");
  await page.keyboard.press("Control+Shift+B");
  await expect(page.locator("#sideDock")).toBeHidden();
  await page.keyboard.press("Control+Shift+B");
  await expect(page.locator("#sideDock")).toBeVisible();
  await page.waitForTimeout(500);
  await page.reload();
  await expect(page.locator("#assistantPanel")).toBeVisible();
  await expect(page.locator("#sideDock")).toBeVisible();
});

test("cerrar el panel no corta la respuesta: un punto avisa cuando llega", async ({ page, context }) => {
  await mockBuiltinAi(context, "Una respuesta que tarda un poco en llegar entera.", { delay: 200 });
  await openDoc(page, "paper.pdf");
  await page.keyboard.press("Control+Shift+B");
  await page.fill("#assistantInput", "¿Qué es V?");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+Shift+B");
  await expect(page.locator("#captureBtn")).toHaveClass(/has-unread/, { timeout: 10_000 });
  await page.keyboard.press("Control+Shift+B");
  await expect(page.locator("#captureBtn")).not.toHaveClass(/has-unread/);
  await expect(page.locator("#assistantThread")).toContainText("llegar entera");
});

test("ancho, separar y volver a acoplar; convive con la pizarra", async ({ page }) => {
  await openDoc(page, "paper.pdf");
  await page.keyboard.press("Control+Shift+B");
  await drag(page, 1060, 500, 960, 500);
  await expect.poll(async () => Math.round((await box(page, "#assistantPanel")).width)).toBe(480);
  await page.click("#dockFloat");
  expect(await hasClass(page, "dock-open")).toBe(false);
  expect((await box(page, "#assistantPanel")).height).toBeLessThan(800);
  await page.click("#assistantPanel [data-dock-attach]");
  await expect.poll(async () => Math.round((await box(page, "#assistantPanel")).width)).toBe(480);
  await page.click("#boardBtn");
  await page.waitForTimeout(500);
  const board = await box(page, "#boardPane");
  const viewer = await box(page, "#viewer");
  const panel = await box(page, "#assistantPanel");
  expect(Math.abs(board.x + board.width - panel.x)).toBeLessThanOrEqual(1);
  expect(viewer.x + viewer.width).toBeLessThanOrEqual(board.x + 1);
  expect(viewer.width).toBeGreaterThanOrEqual(239);
});

test("en una tableta en vertical flota, y el cajón izquierdo se cierra con Esc sin dejar sombra", async ({ page }) => {
  await page.setViewportSize({ width: 834, height: 1100 });
  await openDoc(page, "paper.pdf");
  await expect(page.locator(".sidebar")).toBeHidden();
  await page.keyboard.press("Control+b");
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".sidebar")).toBeHidden();
  await page.keyboard.press("Control+Shift+B");
  await expect(page.locator("#assistantPanel")).toBeVisible();
  expect(await hasClass(page, "dock-open")).toBe(false);
});
