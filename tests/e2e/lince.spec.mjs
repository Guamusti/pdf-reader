// Lince, el motor propio, dibuja las páginas; pdf.js queda de respaldo.
import { test, expect, devices } from "@playwright/test";
import { offlineCdn, openDoc } from "./helpers.mjs";

// Píxeles oscuros del lienzo de la página.
const tinta = (page) =>
  page.evaluate(() => {
    const c = document.querySelector("#pdfCanvas");
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 300) n++;
    return n / (c.width * c.height);
  });
// Apunta en window.__lince el diagnóstico de cada documento abierto.
async function espiar(context) {
  await context.route(/\/lince\.js\?v=/, (route, request) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `import { conLince as real } from "${request.url().replace("?v=", "?real=")}";
export { motorElegido, elegirMotor } from "${request.url().replace("?v=", "?real=")}";
window.__lince = [];
export function conLince(...args) {
  const doc = real(...args);
  if (doc.lince) window.__lince.push(doc.lince);
  return doc;
}`,
    }),
  );
}
const cuenta = (page) =>
  page.evaluate(() => ({ dibujadas: window.__lince.reduce((s, d) => s + d.dibujadas, 0), respaldos: window.__lince.flatMap((d) => d.respaldos) }));

for (const [nombre, opciones] of [["escritorio", {}], ["móvil", devices["iPhone 13"]]]) {
  test.describe(nombre, () => {
    const { defaultBrowserType, ...uso } = opciones;
    test.use(uso);
    test.beforeEach(({ context }) => offlineCdn(context));

    test("las páginas las dibuja Lince, sin recurrir a pdf.js", async ({ page, context }) => {
      await espiar(context);
      await openDoc(page, "paper.pdf");
      await expect.poll(async () => (await cuenta(page)).dibujadas).toBeGreaterThan(0);
      expect((await cuenta(page)).respaldos).toEqual([]);
      await expect.poll(() => tinta(page)).toBeGreaterThan(0.005);
    });

    test("si el motor no se puede descargar, dibuja pdf.js", async ({ page, context }) => {
      await espiar(context);
      await context.route(/lince\.wasm/, (route) => route.fulfill({ status: 404 }));
      await openDoc(page, "paper.pdf");
      await expect.poll(() => tinta(page)).toBeGreaterThan(0.005);
      const c = await cuenta(page);
      expect(c.dibujadas).toBe(0);
      expect(c.respaldos.length).toBeGreaterThan(0);
    });

    test("el ajuste «pdfjs» vuelve al motor anterior", async ({ page, context }) => {
      await espiar(context);
      await context.addInitScript(() => localStorage.setItem("paper-motor", "pdfjs"));
      await openDoc(page, "paper.pdf");
      await expect.poll(() => tinta(page)).toBeGreaterThan(0.005);
      expect(await cuenta(page)).toEqual({ dibujadas: 0, respaldos: [] });
    });

    test("el motor se elige en «Vista», cambia al momento y se recuerda", async ({ page, context }) => {
      await espiar(context);
      await openDoc(page, "paper.pdf");
      const dibujadas = async () => (await cuenta(page)).dibujadas;
      await expect.poll(dibujadas).toBeGreaterThan(0);
      const opcion = (id) => page.locator(`[data-draw-engine="${id}"]`);
      await page.click("#appearanceBtn");
      await expect(opcion("lince")).toHaveAttribute("aria-checked", "true");
      // Con pdf.js: la página se repinta y Lince no dibuja nada más.
      await page.waitForTimeout(600);
      const antes = await dibujadas();
      await page.evaluate(() => {
        const c = document.querySelector("#pdfCanvas");
        c.getContext("2d").clearRect(0, 0, c.width, c.height);
      });
      await opcion("pdfjs").click();
      await expect(opcion("pdfjs")).toHaveAttribute("aria-checked", "true");
      await expect.poll(() => tinta(page)).toBeGreaterThan(0.005);
      expect(await dibujadas()).toBe(antes);
      await page.reload();
      await expect.poll(() => tinta(page)).toBeGreaterThan(0.005);
      expect(await dibujadas()).toBe(0);
      // Y de vuelta a Lince, con el documento abierto cuando estaba pdf.js.
      await page.click("#appearanceBtn");
      await expect(opcion("pdfjs")).toHaveAttribute("aria-checked", "true");
      await opcion("lince").click();
      await expect.poll(dibujadas).toBeGreaterThan(0);
      expect((await cuenta(page)).respaldos).toEqual([]);
    });
  });
}
