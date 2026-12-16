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
    await expect(iframe).toHaveAttribute("sandbox", /^(?!.*allow-same-origin).*allow-scripts.*allow-modals.*allow-downloads/);
    await expect(iframe).toBeVisible();
    // Sus scripts y estilos funcionan…
    await expect(frame(page).locator("#dinamico")).toHaveText("Párrafo creado por un script");
    expect(await frame(page).locator("body").evaluate((body) => getComputedStyle(body).color)).toBe("rgb(255, 0, 0)");
    // …pero no llegan al lector ni a su almacenamiento.
    // Tiene su propio localStorage (el del puente), no el del lector.
    await expect(frame(page).locator("body")).toHaveAttribute("data-leak", "bloqueado+storage");
    expect(await page.evaluate(() => localStorage.getItem("x"))).toBeNull();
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
    // Se espera a que el lector haya anotado la posición (en Safari, más lento).
    await expect(page.locator("#toolbarPageCount")).toHaveText("50 %");
    await page.waitForTimeout(800);
    await page.reload();
    await page.waitForSelector("body.html-original iframe.html-frame");
    await expect.poll(() => frame(page).locator("body").evaluate(() => {
      const el = document.scrollingElement;
      return Math.round((el.scrollTop / (el.scrollHeight - innerHeight)) * 10);
    })).toBe(5);
  });
});

// Una página-herramienta como las que guardan tema y ejercicios en el
// navegador, con un recuadro de fondo claro fijo que en tema oscuro quedaba
// con texto claro sobre claro.
const TOOL = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Herramienta</title>
<style>
  :root { --bg: #fff; --fg: #111; }
  :root[data-theme="dark"] { --bg: #0e1318; --fg: #e2e8ee; }
  body { background: var(--bg); color: var(--fg); }
</style></head><body>
<p id="aviso" style="padding:12px;background:#eff8f2"><b>Aviso:</b> texto del recuadro</p>
<p id="normal">Texto normal</p>
<button id="oscuro">Oscuro</button><button id="borrar">Borrar</button><button id="exportar">Exportar</button>
<output id="estado"></output>
<script>
  const tema = (t) => { document.documentElement.dataset.theme = t; try { localStorage.setItem("tema", t); } catch {} };
  let inicial = "light";
  try { inicial = localStorage.getItem("tema") || "light"; } catch { inicial = "sin-almacenamiento"; }
  document.documentElement.dataset.theme = inicial;
  document.getElementById("oscuro").onclick = () => tema("dark");
  document.getElementById("borrar").onclick = () => { document.getElementById("estado").value = confirm("¿Borrar?") ? "borrado" : "cancelado"; };
  document.getElementById("exportar").onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["{}"], { type: "application/json" }));
    a.download = "ejercicio.json";
    document.body.append(a);
    a.click();
  };
</script>${filler(15)}</body></html>`;

test.describe("páginas-herramienta", () => {
  test.use({ viewport: { width: 1300, height: 900 } });

  test("guardan sus datos, piden confirmación, exportan y se leen en tema oscuro", async ({ page }) => {
    await openHtml(page, { name: "herramienta.html", body: TOOL });
    const f = frame(page);
    await expect(f.locator("html")).toHaveAttribute("data-theme", "light");
    // Se espera a que el lector termine de colocar el marco (si se mueve
    // durante el clic, este cae fuera del botón).
    await expect(page.locator("#loader")).toBeHidden();
    await page.waitForTimeout(400);
    await f.locator("#oscuro").click();
    await expect(f.locator("html")).toHaveAttribute("data-theme", "dark");
    // El recuadro de fondo claro fijo se vuelve legible; el resto, intacto.
    await expect(f.locator("#aviso")).toHaveAttribute("data-paper-contrast", "");
    expect(await f.locator("#aviso").evaluate((el) => getComputedStyle(el).color)).toBe("rgb(29, 35, 42)");
    expect(await f.locator("#normal").evaluate((el) => [getComputedStyle(el).color, el.hasAttribute("data-paper-contrast")])).toEqual(["rgb(226, 232, 238)", false]);

    // confirm() funciona (antes devolvía «no» sin preguntar).
    page.once("dialog", (dialog) => dialog.accept());
    await f.locator("#borrar").click();
    await expect(f.locator("#estado")).toHaveText("borrado");
    // Exportar descarga el archivo.
    const download = page.waitForEvent("download");
    await f.locator("#exportar").click();
    expect((await download).suggestedFilename()).toBe("ejercicio.json");

    // Zoom de la página desde la barra del lector, y progreso en la barra.
    await page.click("#zoomIn");
    await expect(page.locator("#zoomLabel")).toHaveText("115%");
    await expect.poll(() => f.locator("html").evaluate((el) => el.style.zoom)).toBe("1.15");
    await expect(page.locator("#toolbarPageCount")).toHaveText(/^\d+ %$/);
    await page.waitForTimeout(500);

    // Al reabrir: el tema elegido y el zoom siguen ahí.
    await page.reload();
    await page.waitForSelector("body.html-original iframe.html-frame");
    await expect(f.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect.poll(() => f.locator("html").evaluate((el) => el.style.zoom)).toBe("1.15");
    await expect(page.locator("#zoomLabel")).toHaveText("115%");
    // Pulsar el porcentaje vuelve al 100 %.
    await page.click("#zoomLabel");
    await expect(page.locator("#zoomLabel")).toHaveText("100%");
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

test.describe("enlaces dentro del documento", () => {
  test.use({ viewport: { width: 1300, height: 900 } });

  test("«#sección» se desplaza sin cargar el lector en el marco; los relativos avisan", async ({ page }) => {
    const body = `<!doctype html><html><head><meta charset="utf-8"><title>RSA, ECC y P vs BPP</title></head><body>
<nav><a id="ir" href="#fin">Ir al final</a> <a id="vacio" href="#">botón</a> <a id="rel" href="capitulo2.html">Capítulo 2</a> <button id="js" onclick="location.href='otra.html'">ir con JS</button></nav>
${"<p>relleno largo de prueba para el documento</p>".repeat(300)}<h2 id="fin">Final</h2></body></html>`;
    await openHtml(page, { name: "rsa.html", body });
    const f = frame(page);
    // «Final» es lo último: queda a la vista (no puede subir más arriba).
    const inView = () => f.locator("#fin").evaluate((el) => { const r = el.getBoundingClientRect(); return document.scrollingElement.scrollTop > 0 && r.top >= 0 && r.bottom <= innerHeight; });
    await expect(page.locator("#loader")).toBeHidden();
    await page.waitForTimeout(400);
    await f.locator("#ir").click();
    await expect.poll(inView).toBe(true);
    await expect(f.locator("h2#fin")).toHaveText("Final");
    expect(await page.evaluate(() => document.querySelector("iframe.html-frame").contentWindow.length >= 0)).toBe(true);
    // «#» solo no mueve la página.
    const before = await f.locator("body").evaluate(() => document.scrollingElement.scrollTop);
    // (clic por script: el de Playwright subiría antes hasta el enlace)
    await f.locator("#vacio").evaluate((el) => el.click());
    await page.waitForTimeout(300);
    expect(await f.locator("body").evaluate(() => document.scrollingElement.scrollTop)).toBe(before);
    // Un enlace a otro archivo avisa y no cambia nada.
    await f.locator("#rel").click();
    await expect(page.locator(".toast").first()).toContainText("otro archivo");
    await expect(f.locator("h2#fin")).toHaveText("Final");
    // Un script que navega el marco: se vuelve al documento.
    await f.locator("#js").click();
    await expect(page.locator(".toast").first()).toContainText("se ha vuelto al documento");
    await expect(f.locator("h2#fin")).toHaveText("Final");
    await expect(f.locator("body")).not.toContainText("Lee. Piensa.");
  });
});

test.describe("búsqueda, índice vivo y atajos en HTML", () => {
  test.use({ viewport: { width: 1300, height: 900 } });

  test("busca y resalta en Original y en Lectura, sincroniza el índice al desplazar y reenvía atajos", async ({ page }) => {
    const body = `<!doctype html><html><head><meta charset="utf-8"><title>Documento de prueba</title></head><body>
<input id="foco" value="texto" aria-label="Campo">
<h1>Inicio</h1>${filler(8)}
<h2>Desarrollo</h2><p>Aquí aparece la palabra clave <b>esmeralda</b> por primera vez.</p>${filler(12)}
<h2 id="final">Desenlace</h2><p>Aquí reaparece esmeralda al final.</p>${filler(10)}
</body></html>`;
    await openHtml(page, { name: "busqueda.html", body });
    await expect(page.locator("#loader")).toBeHidden();
    const f = frame(page);

    // El índice lateral sigue la sección visible al desplazar.
    await f.locator("#final").scrollIntoViewIfNeeded();
    await f.locator("body").evaluate(() => {
      document.getElementById("final").scrollIntoView({ behavior: "auto", block: "start" });
      window.dispatchEvent(new Event("scroll"));
    });
    await expect(page.locator('#outlineList .outline-item.active .outline-name')).toHaveText("Desenlace");

    // Atajos de teclado con el foco dentro del marco (zoom y paleta de búsqueda).
    await f.locator("#foco").scrollIntoViewIfNeeded();
    await f.locator("#foco").click();
    await page.keyboard.press("Control+=");
    await expect(page.locator("#zoomLabel")).toHaveText("115%");
    await page.keyboard.press("Control+0");
    await expect(page.locator("#zoomLabel")).toHaveText("100%");
    await page.keyboard.press("Control+f");
    await expect(page.locator("#palette")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#palette")).toBeHidden();

    // Búsqueda en Original desde la paleta.
    await page.click("#paletteBtn");
    await page.fill("#paletteInput", "esmeralda");
    await expect(page.locator("#paletteList")).toContainText("Coincidencia 1");
    await page.keyboard.press("Enter");
    await expect(f.locator("mark[data-paper-hit]")).toHaveCount(2);
    await expect(page.locator("#searchCounter")).toHaveText("1 / 2");
    await expect(f.locator('mark[data-paper-hit="0"]')).toHaveClass(/paper-hit-active/);
    await page.click("#searchNext");
    await expect(page.locator("#searchCounter")).toHaveText("2 / 2");
    await expect(f.locator('mark[data-paper-hit="1"]')).toHaveClass(/paper-hit-active/);

    // Al cambiar a Lectura conserva los resultados y resalta allí.
    await page.click("#appearanceBtn");
    await page.click('#appearancePopover [data-reading-mode="reflow"]');
    await page.keyboard.press("Escape");
    await expect(page.locator("#reflowReader.is-html mark.search-hit")).toHaveCount(2);
    await expect(page.locator('#reflowReader.is-html mark.search-hit[data-hit-index="0"]')).toHaveClass(/active/);
    await page.click("#searchNext");
    await expect(page.locator("#searchCounter")).toHaveText("2 / 2");
    await expect(page.locator('#reflowReader.is-html mark.search-hit[data-hit-index="1"]')).toHaveClass(/active/);
    await page.click("#searchPrev");
    await expect(page.locator('#reflowReader.is-html mark.search-hit[data-hit-index="0"]')).toHaveClass(/active/);
    await expect(page.locator("#searchCounter")).toHaveText("1 / 2");
  });

  test("descubre encabezados creados con JavaScript cuando el HTML estático no tiene", async ({ page }) => {
    const body = `<!doctype html><html><head><meta charset="utf-8"><title>Generada con JS</title></head><body>
<main id="app"></main>
<script>
  document.getElementById("app").innerHTML = "<h1>Sección dinámica</h1><p>Contenido.</p><h2>Subsección dinámica</h2><p>Más texto.</p>";
</script></body></html>`;
    await openHtml(page, { name: "dinamica.html", body });
    await expect(page.locator("#outlineList .outline-name")).toHaveText(["Sección dinámica", "Subsección dinámica"]);
  });

  test("selector Original/Lectura, oculta controles PDF, barra flotante y marcadores de posición", async ({ page }) => {
    const body = `<!doctype html><html><head><meta charset="utf-8"><title>Documento de prueba</title></head><body>
<h1>Inicio</h1>${filler(8)}
<h2>Desarrollo</h2><p>Aquí aparece la palabra clave <b>esmeralda</b> por primera vez.</p>${filler(12)}
<h2 id="final">Desenlace</h2><p>Aquí reaparece esmeralda al final.</p>${filler(10)}
</body></html>`;
    await openHtml(page, { name: "controles.html", body });
    await expect(page.locator("#loader")).toBeHidden();
    const f = frame(page);

    // Selector rápido en el pie y controles de paginación PDF ocultos.
    await expect(page.locator("#htmlModeSwitch")).toBeVisible();
    await expect(page.locator('#htmlModeSwitch [data-html-view="original"]')).toHaveAttribute("aria-checked", "true");
    await expect(page.locator("#prevBtn")).toBeHidden();
    await expect(page.locator("#nextBtn")).toBeHidden();
    await expect(page.locator("#toolbarPrev")).toBeHidden();
    await expect(page.locator("#toolbarNext")).toBeHidden();

    await page.click('#htmlModeSwitch [data-html-view="reflow"]');
    await expect(page.locator("#reflowReader.is-html")).toBeVisible();
    await expect(page.locator('#htmlModeSwitch [data-html-view="reflow"]')).toHaveAttribute("aria-checked", "true");
    await page.click('#htmlModeSwitch [data-html-view="original"]');
    await expect(page.locator("body.html-original iframe.html-frame")).toBeVisible();
    await expect(page.locator('#htmlModeSwitch [data-html-view="original"]')).toHaveAttribute("aria-checked", "true");

    // Barra flotante de búsqueda activa y botón de cierre.
    await page.click("#paletteBtn");
    await page.fill("#paletteInput", "esmeralda");
    await page.keyboard.press("Enter");
    await expect(page.locator("#findBar")).toBeVisible();
    await expect(page.locator("#findBarQuery")).toHaveText("esmeralda");
    await expect(page.locator("#findBarCount")).toHaveText("1 / 2");
    await page.click("#findBarNext");
    await expect(page.locator("#findBarCount")).toHaveText("2 / 2");
    await expect(f.locator('mark[data-paper-hit="1"]')).toHaveClass(/paper-hit-active/);
    await page.click("#findBarClose");
    await expect(page.locator("#findBar")).toBeHidden();
    await expect(f.locator("mark[data-paper-hit]")).toHaveCount(0);

    // Marcadores por posición en HTML.
    await f.locator("#final").scrollIntoViewIfNeeded();
    await f.locator("body").evaluate(() => {
      document.getElementById("final").scrollIntoView({ behavior: "auto", block: "start" });
      window.dispatchEvent(new Event("scroll"));
    });
    await expect(page.locator('#outlineList .outline-item.active .outline-name')).toHaveText("Desenlace");
    await page.click("#mobileMoreBtn");
    await page.click('[data-mm="bookmark"]');
    await expect(page.locator("#bookmarkBtn")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#bookmarkList .bookmark")).toHaveCount(1);

    await f.locator("body").evaluate(() => {
      window.scrollTo(0, 0);
      window.dispatchEvent(new Event("scroll"));
    });
    await expect(page.locator('#outlineList .outline-item.active .outline-name')).toHaveText("Inicio");
    await page.click("#bookmarkList .bookmark");
    await expect(page.locator('#outlineList .outline-item.active .outline-name')).toHaveText("Desenlace");
  });
});
