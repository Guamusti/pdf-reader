import { test, expect } from "@playwright/test";
import { offlineCdn } from "./helpers.mjs";

test.beforeEach(async ({ context }) => {
  await offlineCdn(context);
});

const SECTIONS = ["Introducción", "Resultados", "Detalle", "Conclusiones"];
const filler = (n) => `<p>${"Texto de relleno para que la página sea larga. ".repeat(40)}</p>`.repeat(n);
const PAGE = `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>Informe &amp; anexos</title>
<style>body { color: rgb(255, 0, 0); font-family: monospace; }</style>
<script>
  window.addEventListener("DOMContentLoaded", () => {
    let leak = "aislado";
    try { leak = String(parent.document.title); } catch (error) { leak = "bloqueado"; }
    try { localStorage.setItem("x", "1"); leak += "+storage"; } catch {}
    document.body.dataset.leak = leak;
    const p = document.createElement("p");
    p.id = "dinamico";
    p.textContent = "Párrafo creado por un script";
    document.body.prepend(p);
  });
</script></head><body>
<h1>${SECTIONS[0]}</h1>${filler(3)}
<h2>${SECTIONS[1]}</h2>${filler(3)}<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="punto"><img src="grafico.png" alt="relativa">
<h3>${SECTIONS[2]}</h3>${filler(3)}<a href="https://example.com/fuente">fuente</a><button onclick="alert(1)">clic</button>
<h2>${SECTIONS[3]}</h2>${filler(6)}
</body></html>`;

async function openHtml(page, { name = "informe.html", body = PAGE, mimeType = "text/html" } = {}) {
  await page.goto("/");
  await page.waitForSelector("#fileInput", { state: "attached" });
  await page.setInputFiles("#fileInput", { name, mimeType, buffer: typeof body === "string" ? Buffer.from(body) : body });
  await page.waitForSelector("body.html-original iframe.html-frame");
}
const frame = (page) => page.frameLocator("iframe.html-frame");

test.describe("escritorio", () => {
  test.use({ viewport: { width: 1300, height: 900 } });

  test("se ve como la página original, aislada del lector", async ({ page }) => {
    await openHtml(page);
    await expect(page.locator("#docTitle")).toHaveText("Informe & anexos");
    await expect(page.locator("#docMeta")).toContainText("HTML");
    const iframe = page.locator("iframe.html-frame");
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-popups allow-popups-to-escape-sandbox");
    await expect(iframe).toBeVisible();
    // Sus scripts y estilos funcionan…
    await expect(frame(page).locator("#dinamico")).toHaveText("Párrafo creado por un script");
    expect(await frame(page).locator("body").evaluate((body) => getComputedStyle(body).color)).toBe("rgb(255, 0, 0)");
    // …pero no llegan al lector ni a su almacenamiento.
    await expect(frame(page).locator("body")).toHaveAttribute("data-leak", "bloqueado");
    // El marco ocupa el visor.
    const box = await iframe.boundingBox();
    expect(box.height).toBeGreaterThan(500);
    // Índice a partir de los encabezados; ir a una sección mueve la página.
    await expect(page.locator("#outlineList .outline-name")).toHaveText(SECTIONS);
    await page.click('#outlineList .outline-item:has-text("Conclusiones")');
    await expect.poll(() => frame(page).locator("h2").last().evaluate((h) => Math.round(h.getBoundingClientRect().top))).toBeLessThan(40);
    // Los enlaces externos se abren aparte, no dentro del marco.
    const target = await frame(page).locator('a[href="https://example.com/fuente"]').evaluate((a) => {
      a.addEventListener("click", (event) => event.preventDefault(), { once: true });
      a.click();
      return a.target;
    });
    expect(target).toBe("_blank");
  });

  test("modo Lectura: texto limpio con los ajustes de la app, posición recordada y biblioteca", async ({ page }) => {
    await openHtml(page);
    await page.click("#appearanceBtn");
    await expect(page.locator('#appearancePopover [data-reading-mode="pdf"]')).toHaveText("Original");
    await page.click('#appearancePopover [data-reading-mode="reflow"]');
    await expect(page.locator("iframe.html-frame")).toBeHidden();
    const reader = page.locator("#reflowReader.is-html");
    await expect(reader).toBeVisible();
    await expect(reader.locator("h1")).toHaveText("Introducción");
    // Sin scripts, eventos, estilos ni recursos relativos del archivo.
    const clean = await page.evaluate(() => {
      const root = document.getElementById("reflowReader");
      return {
        scripts: root.querySelectorAll("script, style").length,
        handlers: root.querySelectorAll("[onclick]").length,
        dynamic: root.querySelectorAll("#dinamico").length,
        images: [...root.querySelectorAll("img")].map((img) => img.getAttribute("src").slice(0, 10)),
        red: getComputedStyle(root.querySelector("p")).color === "rgb(255, 0, 0)",
      };
    });
    expect(clean).toEqual({ scripts: 0, handlers: 0, dynamic: 0, images: ["data:image"], red: false });
    await expect(reader.locator('a[href="https://example.com/fuente"]')).toHaveAttribute("target", "_blank");
    // Índice en Lectura.
    await page.keyboard.press("Escape");
    await page.click('#outlineList .outline-item:has-text("Detalle")');
    await expect.poll(() => reader.locator("h3").evaluate((h) => Math.round(h.getBoundingClientRect().top))).toBeLessThan(200);
    const scrolled = await page.evaluate(() => document.getElementById("viewer").scrollTop);
    expect(scrolled).toBeGreaterThan(500);
    await page.waitForTimeout(800);

    // Al volver a abrirlo sigue en Lectura y en el mismo sitio.
    await page.reload();
    await page.waitForSelector("#reflowReader.is-html h1");
    await expect.poll(() => page.evaluate(() => document.getElementById("viewer").scrollTop)).toBeGreaterThan(scrolled - 200);
    expect(await page.evaluate(() => document.body.classList.contains("html-original"))).toBe(false);

    // Biblioteca: título, distintivo y filtro.
    await page.click("#homeBtn");
    const card = page.locator("#library .lib-book").first();
    await expect(card.locator(".lib-name")).toHaveText("Informe & anexos");
    await expect(card.locator(".lib-badge")).toHaveText("HTML");
    await expect(card.locator(".lib-cover")).toHaveClass(/is-html/);
    await expect(page.locator('[data-library-filter="html"]')).toBeVisible();
    await card.click();
    await page.waitForSelector("#reflowReader.is-html h1");
  });

  test("la posición en Original se recuerda y respeta la codificación antigua", async ({ page }) => {
    const latin = Buffer.from('<html><head><meta charset="windows-1252"><title>Espa\xf1a 2026 \x80</title></head><body><h1>Precios en \x80</h1>' + filler(20) + "</body></html>", "latin1");
    await openHtml(page, { name: "antigua.htm", body: latin, mimeType: "" });
    await expect(page.locator("#docTitle")).toHaveText("España 2026 €");
    await expect(frame(page).locator("h1")).toHaveText("Precios en €");
    await frame(page).locator("body").evaluate(() => (document.scrollingElement.scrollTop = (document.scrollingElement.scrollHeight - innerHeight) / 2));
    await page.waitForTimeout(800);
    await page.reload();
    await page.waitForSelector("body.html-original iframe.html-frame");
    await expect.poll(() => frame(page).locator("body").evaluate(() => {
      const el = document.scrollingElement;
      return Math.round((el.scrollTop / (el.scrollHeight - innerHeight)) * 10);
    })).toBe(5);
  });
});

test.describe("iPhone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("la página original ocupa la pantalla", async ({ page }) => {
    await openHtml(page);
    const box = await page.locator("iframe.html-frame").boundingBox();
    expect(box.width).toBeGreaterThan(340);
    expect(box.height).toBeGreaterThan(400);
    await expect(frame(page).locator("#dinamico")).toBeVisible();
  });
});
