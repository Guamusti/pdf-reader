// Añadir desde un enlace, «Sin márgenes», pasar página tocando los bordes y
// modo oscuro que no invierte las fotos.
import { test, expect, devices } from "@playwright/test";
import { offlineCdn, openSingleDoc, stylus, FIXTURES } from "./helpers.mjs";

const { defaultBrowserType, ...iphone } = devices["iPhone 13"];

test.beforeEach(async ({ context }) => {
  await offlineCdn(context);
});

test.describe("añadir desde un enlace", () => {
  test.use({ viewport: { width: 1300, height: 900 } });

  test("un identificador de arXiv descarga el PDF y le pone su título", async ({ page, context }) => {
    await context.route(/arxiv\.org\/pdf\/2004\.05150/, (route) => route.fulfill({ path: `${FIXTURES}/refs.pdf`, contentType: "application/pdf", headers: { "access-control-allow-origin": "*" } }));
    await context.route(/doi\.org\/10\.48550\/arXiv\.2004\.05150/i, (route) =>
      route.fulfill({
        contentType: "application/vnd.citationstyles.csl+json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({ title: "Longformer: The Long-Document Transformer", author: [{ family: "Beltagy", given: "Iz" }], issued: { "date-parts": [[2020]] }, DOI: "10.48550/arXiv.2004.05150" }),
      }),
    );
    await page.goto("/");
    await page.waitForSelector("#fileInput", { state: "attached" });
    await page.evaluate(() => document.getElementById("homeBtn").click());
    await page.click("#libraryAddMore");
    await page.locator("#libraryMenu button", { hasText: "enlace" }).click();
    await page.fill("#libraryLinkInput", "https://arxiv.org/abs/2004.05150v2");
    await page.keyboard.press("Enter");
    await expect(page.locator("#docTitle")).toHaveText("Longformer The Long-Document Transformer.pdf");
    await expect(page.locator("#libraryPanel")).toBeHidden();
  });

  test("un enlace a una página web (no a un PDF) se explica", async ({ page, context }) => {
    await context.route("https://example.org/articulo", (route) => route.fulfill({ contentType: "text/html", body: "<html>hola</html>", headers: { "access-control-allow-origin": "*" } }));
    await page.goto("/");
    await page.waitForSelector("#fileInput", { state: "attached" });
    await page.evaluate(() => document.getElementById("homeBtn").click());
    await page.click("#libraryAddMore");
    await page.locator("#libraryMenu button", { hasText: "enlace" }).click();
    await page.fill("#libraryLinkInput", "https://example.org/articulo");
    await page.keyboard.press("Enter");
    await expect(page.locator("#toast")).toContainText("no lleva a un PDF");
  });
});

test.describe("móvil", () => {
  test.use({ ...iphone });

  test("«Sin márgenes» amplía hasta que el texto llena el ancho", async ({ page }) => {
    await openSingleDoc(page, "margins.pdf");
    const before = parseInt(await page.locator("#zoomLabel").textContent(), 10);
    await page.click("#zoomLabel");
    await page.click('#zoomMenu [data-zoom-mode="crop"]');
    await expect.poll(async () => parseInt(await page.locator("#zoomLabel").textContent(), 10)).toBeGreaterThan(before * 1.5);
    // La primera palabra queda pegada al borde izquierdo de la pantalla.
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const span = [...document.querySelectorAll("#textLayer span")].find((s) => s.textContent.includes("Margins"));
          return span ? Math.round(span.getBoundingClientRect().left) : -1;
        }),
      )
      .toBeLessThan(40);
    await expect.poll(async () => page.evaluate(() => Math.round(document.querySelector("#textLayer span").getBoundingClientRect().left))).toBeGreaterThanOrEqual(0);
  });

  test("tocar el borde derecho avanza y el centro muestra u oculta la interfaz", async ({ page }) => {
    await openSingleDoc(page, "margins.pdf");
    const { width, height } = page.viewportSize();
    for (let i = 0; i < 6 && (await page.locator("#pageJump").inputValue()) === "1"; i++) {
      await page.touchscreen.tap(width - 20, height / 2);
      await page.waitForTimeout(500);
    }
    await expect(page.locator("#pageJump")).toHaveValue("2");
    await expect(page.locator("body")).not.toHaveClass(/reader-chrome-hidden/);
    await page.touchscreen.tap(20, height / 2);
    await page.waitForTimeout(500);
    await page.touchscreen.tap(20, height / 2);
    await expect(page.locator("#pageJump")).toHaveValue("1");
    await page.touchscreen.tap(width / 2, height / 2);
    await expect(page.locator("body")).toHaveClass(/reader-chrome-hidden/);
  });
});

test.describe("modo oscuro", () => {
  test.use({ viewport: { width: 1300, height: 900 } });

  test("la página se invierte pero la foto conserva sus colores", async ({ page }) => {
    await openSingleDoc(page, "margins.pdf");
    await page.evaluate(() => document.querySelector('[data-page-color="night"]').click());
    await expect(page.locator("html")).toHaveAttribute("data-page-dark", "");
    const patch = page.locator("#canvasWrap > .img-patches canvas");
    await expect(patch).toHaveCount(1);
    const result = await patch.evaluate((canvas) => {
      const [r, g, b] = canvas.getContext("2d").getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data;
      return { r, g, b, filter: getComputedStyle(canvas).filter, layer: getComputedStyle(canvas.parentElement).filter };
    });
    // Rojo original (no el cian del negativo) y sin filtro encima.
    expect(result.r).toBeGreaterThan(180);
    expect(result.g).toBeLessThan(80);
    expect(result.filter).toBe("none");
    expect(result.layer).toBe("none");
    // Al volver al blanco no queda nada encima.
    await page.evaluate(() => document.querySelector('[data-page-color="paper"]').click());
    await expect(page.locator("#canvasWrap > .img-patches")).toBeHidden();
  });
});

test.describe("móvil: gestos juntos", () => {
  test.use({ ...iphone });

  test("dos toques en el borde pasan dos veces y en el centro amplían; «Sin márgenes» se desliza", async ({ page, context }) => {
    await openSingleDoc(page, "refs.pdf");
    // El cambio de diseño mueve el visor. Durante 250 ms, tocar frena la inercia.
    await page.waitForTimeout(300);
    const { width, height } = page.viewportSize();
    const zoomBefore = await page.locator("#zoomLabel").textContent();
    await page.touchscreen.tap(width - 20, height / 2);
    await expect(page.locator("#pageJump")).toHaveValue("2");
    await page.touchscreen.tap(width - 20, height / 2);
    await expect(page.locator("#pageJump")).toHaveValue("3");
    await expect(page.locator("#zoomLabel")).toHaveText(zoomBefore);
    await page.waitForTimeout(500);
    await page.touchscreen.tap(width / 2, height / 2);
    await page.waitForTimeout(80);
    await page.touchscreen.tap(width / 2, height / 2);
    await expect.poll(async () => parseInt(await page.locator("#zoomLabel").textContent())).toBe(parseInt(zoomBefore) * 2);
    await page.click("#zoomLabel");
    await page.click('#zoomMenu [data-zoom-mode="crop"]');
    await page.waitForTimeout(800);
    const { touch } = await stylus(context, page);
    await touch("touchStart", [[80, 400]]);
    for (let i = 1; i <= 6; i++) await touch("touchMove", [[80 + i * 40, 400]]);
    await touch("touchEnd");
    await expect(page.locator("#pageJump")).toHaveValue("2");
  });
});

test.describe("móvil: toques y desplazamiento", () => {
  test.use({ ...iphone });

  test("un toque justo después de moverse la propia app cuenta; el que frena la inercia, no", async ({ page, context }) => {
    await openSingleDoc(page, "refs.pdf");
    await page.waitForTimeout(300);
    const { width, height } = page.viewportSize();
    const tapAfterScroll = () => page.evaluate(([x, y]) => new Promise((resolve) => {
      const viewer = document.getElementById("viewer");
      viewer.addEventListener("scroll", () => {
        const target = document.elementFromPoint(x, y);
        for (const type of ["pointerdown", "pointerup"]) target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: "touch", clientX: x, clientY: y, button: 0 }));
        resolve();
      }, { once: true });
      viewer.scrollTop += viewer.scrollTop ? -4 : 4;
    }), [width - 20, height / 2]);
    await tapAfterScroll();
    await expect(page.locator("#pageJump")).toHaveValue("2");
    // El navegador toma el gesto para desplazar (pointercancel) y sigue la inercia.
    await page.evaluate(() => document.getElementById("viewer").dispatchEvent(new PointerEvent("pointercancel", { pointerId: 8, pointerType: "touch" })));
    await tapAfterScroll();
    await page.waitForTimeout(400);
    await expect(page.locator("#pageJump")).toHaveValue("2");
  });
});

test("pegar un identificador de arXiv en la biblioteca lo descarga", async ({ page, context }) => {
  await context.route(/arxiv\.org\/pdf\/2004\.05150/, (route) => route.fulfill({ path: `${FIXTURES}/refs.pdf`, contentType: "application/pdf", headers: { "access-control-allow-origin": "*" } }));
  await context.route(/doi\.org/, (route) => route.abort());
  await page.goto("/");
  await page.waitForSelector("#fileInput", { state: "attached" });
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text", "2004.05150");
    document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(page.locator("#docTitle")).toHaveText("arXiv 2004.05150.pdf");
});
