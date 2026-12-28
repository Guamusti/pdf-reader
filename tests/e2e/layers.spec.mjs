import { test, expect } from "@playwright/test";
import { stat } from "node:fs/promises";
import { offlineCdn, selectSinglePage, openDoc, openSingleDoc, FIXTURES } from "./helpers.mjs";

// Capas de planos y dibujos técnicos, y apertura rápida de PDFs grandes.
test.use({ viewport: { width: 1400, height: 900 } });
test.beforeEach(async ({ context }) => {
  await offlineCdn(context);
});
// Tinta (píxeles oscuros) en una franja horizontal de la página, de 0 a 1.
const ink = (page, from, to) =>
  page.evaluate(([from, to]) => {
    const canvas = document.querySelector("#pdfCanvas");
    const y0 = Math.floor(canvas.height * from);
    const data = canvas.getContext("2d").getImageData(0, y0, canvas.width, Math.floor(canvas.height * to) - y0).data;
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] < 110 && data[i + 3] > 200) dark++;
    return dark;
  }, [from, to]);

test("capas: se listan, se apagan y encienden, y se recuerdan", async ({ page }) => {
  await openSingleDoc(page, "layers.pdf");
  const rows = page.locator("#layerList .layer-row");
  await expect(page.locator("#layersSection")).toBeVisible();
  await expect(rows).toHaveText(["Cotas", "Notas"]);
  await expect(page.locator("#layerCount")).toHaveText("2 de 2");
  // «Cotas» está en la franja del 20–35 % de la página; «Notas», en el 60–68 %.
  expect(await ink(page, 0.2, 0.35)).toBeGreaterThan(200);
  expect(await ink(page, 0.6, 0.68)).toBeGreaterThan(200);
  await rows.filter({ hasText: "Cotas" }).locator("input").uncheck();
  await expect.poll(() => ink(page, 0.2, 0.35)).toBe(0);
  expect(await ink(page, 0.6, 0.68)).toBeGreaterThan(200);
  expect(await ink(page, 0.02, 0.12)).toBeGreaterThan(100);
  await expect(page.locator("#layerCount")).toHaveText("1 de 2");
  // Se recuerda al volver a abrir.
  await page.waitForTimeout(800);
  await page.reload();
  await selectSinglePage(page);
  await expect(page.locator('#layerList [data-layer]').first()).not.toBeChecked();
  await expect.poll(() => ink(page, 0.6, 0.68)).toBeGreaterThan(200);
  expect(await ink(page, 0.2, 0.35)).toBe(0);
  // «Ninguna» y «Todas».
  await page.click('[data-layers-all="off"]');
  await expect.poll(() => ink(page, 0.6, 0.68)).toBe(0);
  await page.click('[data-layers-all="on"]');
  await expect.poll(() => ink(page, 0.2, 0.35)).toBeGreaterThan(200);
  // También desde el menú; un PDF sin capas no lo ofrece.
  await page.click("#mobileMoreBtn");
  await expect(page.locator('[data-mm="layers"]')).toHaveText("Capas");
  await page.keyboard.press("Escape");
  await page.setInputFiles("#fileInput", [`${FIXTURES}/paper.pdf`]);
  await expect(page.locator("#docTitle")).toContainText(/paper/i);
  await expect(page.locator("#layersSection")).toBeHidden();
});

test("un PDF grande se abre por trozos y el resto se lee después en bloques grandes", async ({ page }) => {
  const size = (await stat(`${FIXTURES}/big.pdf`)).size;
  expect(size).toBeGreaterThan(3 * 1024 * 1024);
  await page.addInitScript(() => {
    window.__slices = [];
    const slice = Blob.prototype.slice;
    Blob.prototype.slice = function (start = 0, end = this.size, ...rest) {
      if (this.size > 3 * 1024 * 1024) window.__slices.push(Math.max(0, Math.min(end, this.size) - start));
      return slice.call(this, start, end, ...rest);
    };
  });
  await openSingleDoc(page, "big.pdf");
  await expect(page.locator("#toolbarPageCount")).toHaveText("/ 3");
  await expect(page.locator("#textLayer")).toContainText("Documento grande, pagina 1");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#textLayer")).toContainText("pagina 2");
  // Para abrir basta el primer trozo, no el archivo entero.
  expect(await page.evaluate(() => window.__slices[0])).toBeLessThanOrEqual(256 * 1024);
  // Después el resto llega en pocos bloques grandes (no en decenas de trozos
  // pedidos de uno en uno) y no se lee dos veces.
  const total = () => page.evaluate(() => window.__slices.reduce((sum, bytes) => sum + bytes, 0));
  await expect.poll(total).toBeGreaterThanOrEqual(size);
  expect(await total()).toBeLessThan(size * 1.5);
  expect(await page.evaluate(() => window.__slices.length)).toBeLessThan(size / (256 * 1024) / 2);
});

// Cuenta las veces que se dibuja cada página a tamaño completo, con Lince o con
// pdf.js (lienzos de más de 400 px: no cuentan portadas ni miniaturas).
async function countFullRenders(context) {
  await context.route(/\/lince\.js\?v=/, (route, request) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `import { conLince as real } from "${request.url().replace("?v=", "?real=")}";
export { motorElegido, elegirMotor } from "${request.url().replace("?v=", "?real=")}";
window.__fullRenders = {};
export function conLince(...args) {
  const doc = real(...args);
  const getPage = doc.getPage.bind(doc);
  doc.getPage = (n) => getPage(n).then((page) => {
    if (!page.__counted) {
      page.__counted = true;
      const render = page.render;
      page.render = function (params) {
        if (params.canvasContext.canvas.width > 400) window.__fullRenders[page.pageNumber] = (window.__fullRenders[page.pageNumber] || 0) + 1;
        return render.call(this, params);
      };
    }
    return page;
  });
  return doc;
}`,
    }),
  );
}

// Volver al mismo par de páginas desde el teclado. Medimos desde la orden
// hasta el cambio de imagen, sin incluir el tiempo que se queda leyendo.
for (const archivo of ["refs.pdf", "heavy.pdf"]) {
  test(`volver a páginas recientes sin repetir el dibujo en ${archivo}`, async ({ page, context }) => {
    await countFullRenders(context);
    await openSingleDoc(page, archivo);
    await page.waitForFunction(() => document.getElementById("pdfCanvas").dataset.page?.endsWith(":1"));
    const resultado = await page.evaluate(async () => {
      const lienzo = document.getElementById("pdfCanvas");
      const cambiar = (numero) => new Promise((resolver) => {
        const observador = new MutationObserver(() => {
          if (!lienzo.dataset.page?.endsWith(":" + numero)) return;
          observador.disconnect();
          resolver(performance.now() - inicio);
        });
        observador.observe(lienzo, { attributes: true, attributeFilter: ["data-page"] });
        const inicio = performance.now();
        document.dispatchEvent(new KeyboardEvent("keydown", { key: numero === 1 ? "ArrowLeft" : "ArrowRight", bubbles: true }));
      });
      const pausa = () => new Promise((resolver) => setTimeout(resolver, 100));
      const muestras = [];
      // Verificar también los píxeles de ambas páginas antes y después.
      const muestra = document.createElement("canvas");
      muestra.width = muestra.height = 96;
      const imagen = () => {
        muestra.getContext("2d").drawImage(lienzo, 0, 0, 96, 96);
        return muestra.toDataURL();
      };
      const primera = imagen();
      await cambiar(2);
      await pausa();
      const segunda = imagen();
      const dibujos = () => [window.__fullRenders[1], window.__fullRenders[2]];
      const antes = dibujos();
      for (let i = 0; i < 10; i++) {
        muestras.push(await cambiar(i % 2 ? 2 : 1));
        await pausa();
      }
      const coincideSegunda = segunda === imagen();
      await cambiar(1);
      return { antes, despues: dibujos(), muestras, iguales: coincideSegunda && primera === imagen() && primera !== segunda };
    });
    await test.info().attach("Tiempos de navegación en ms", { contentType: "application/json", body: JSON.stringify(resultado) });
    expect(resultado.iguales).toBe(true);
    expect(resultado.antes.every((n) => n > 0)).toBe(true);
    expect(resultado.despues).toEqual(resultado.antes);
  });
}

test("plano pesado: al volver a una hoja ya vista no se redibuja, salvo si cambian las capas", async ({ page, context }) => {
  await countFullRenders(context);
  // Verificar también la caché de páginas lentas con el otro motor.
  await context.addInitScript(() => localStorage.setItem("paper-motor", "pdfjs"));
  // CPU 4 veces más lenta: cada hoja tarda en dibujarse lo bastante (más de
  // 400 ms) para guardarse, sea cual sea la máquina que pasa la prueba.
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await openSingleDoc(page, "heavy.pdf");
  const renders = (n) => page.evaluate((n) => window.__fullRenders[n] || 0, n);
  // Hoja 1 terminada (un dibujo interrumpido no se guarda).
  await page.waitForFunction(() => document.querySelector("#pdfCanvas").dataset.page?.endsWith(":1"), null, { timeout: 30000 });
  const iniciales = await renders(1);
  expect(iniciales).toBeGreaterThan(0);
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#toolbarPage")).toHaveValue("2");
  await page.waitForFunction(() => document.querySelector("#pdfCanvas").dataset.page?.endsWith(":2"));
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#toolbarPage")).toHaveValue("1");
  await page.waitForFunction(() => document.querySelector("#pdfCanvas").dataset.page?.endsWith(":1"));
  // La hoja 1 aparece de nuevo, completa, sin que pdf.js la vuelva a dibujar.
  await expect.poll(() => ink(page, 0.15, 0.9)).toBeGreaterThan(2000);
  expect(await renders(1)).toBe(iniciales);
  // Apagar una capa invalida lo guardado: se redibuja y los muros desaparecen.
  await page.locator("#layerList .layer-row").filter({ hasText: "Muros" }).locator("input").uncheck();
  await expect.poll(() => renders(1)).toBe(iniciales + 1);
  await expect.poll(() => ink(page, 0.15, 0.9)).toBeLessThan(500);
  // Y al pasar de hoja y volver tampoco reaparecen los muros de antes.
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction(() => document.querySelector("#pdfCanvas").dataset.page?.endsWith(":2"));
  await page.keyboard.press("ArrowLeft");
  await page.waitForFunction(() => document.querySelector("#pdfCanvas").dataset.page?.endsWith(":1"));
  await page.waitForTimeout(300);
  expect(await ink(page, 0.15, 0.9)).toBeLessThan(500);
});

test("al reabrir un documento se pinta al instante la última página vista", async ({ page }) => {
  await openDoc(page, "refs.pdf");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#toolbarPage")).toHaveValue("2");
  await page.waitForTimeout(3200);
  const stored = await page.evaluate(async () => {
    const cache = await caches.open("paper-snapshots");
    const [request] = await cache.keys();
    const response = request && (await cache.match(request));
    return response ? { page: response.headers.get("X-Page"), type: response.headers.get("Content-Type"), size: (await response.blob()).size } : null;
  });
  expect(stored).toMatchObject({ page: "2", type: "image/jpeg" });
  expect(stored.size).toBeGreaterThan(2000);
  // Al volver a abrir la app (con el motor PDF aún descargándose) la página
  // guardada aparece enseguida y luego la sustituye la de verdad.
  await page.route(/pdf\.min\.mjs/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.fallback();
  });
  await page.reload();
  await expect(page.locator("#canvasWrap")).toHaveClass(/is-snapshot/, { timeout: 1200 });
  await expect(page.locator('#continuousView [data-page="2"] .textLayer')).not.toBeEmpty();
  await expect(page.locator("#canvasWrap")).not.toHaveClass(/is-snapshot/);
});

test("diagnóstico de la página: explica qué la hace lenta y se puede copiar", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openDoc(page, "heavy.pdf");
  await page.click("#mobileMoreBtn");
  await page.click('[data-mm="diagnose"]');
  const text = page.locator(".choose-dialog p");
  await expect(text).toContainText("Muchísimos trazos", { timeout: 60000 });
  await expect(text).toContainText("Tiene capas");
  // Con los dos motores, para saber cuál le va mejor a este documento.
  await expect(text).toContainText(/Motores: Lince \d+ ms · pdf\.js \d+ ms \(en uso: Lince\)/);
  await expect(text).toContainText("Operaciones de dibujo: 120.019");
  await page.click('[data-choose="copy"]');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("Página 1: 1191 × 842 pt");
});

test("scroll continuo rápido: las páginas por las que solo se pasa no se terminan de dibujar", async ({ page }) => {
  await openDoc(page, "heavy.pdf");
  await page.evaluate(() => document.querySelector('[data-view-mode="continuous"]').click());
  await page.waitForFunction(() => document.querySelector('#continuousView .cont-page[data-page="1"] canvas')?.width > 0);
  await page.mouse.move(700, 450);
  for (let i = 0; i < 10; i++) {
    await page.mouse.wheel(0, 1600);
    await page.waitForTimeout(30);
  }
  // Se llega al final y la última página se dibuja.
  await page.waitForFunction(() => {
    const slot = document.querySelector('#continuousView .cont-page[data-page="4"]');
    return slot?.querySelector("canvas").width > 0 && !slot.dataset.stale;
  }, null, { timeout: 30000 });
  await expect(page.locator("#toolbarPage")).toHaveValue("4");
});

test("reabrir un PDF en scroll continuo dibuja la página una sola vez y no reescribe el archivo en IndexedDB", async ({ page, context }) => {
  await countFullRenders(context);
  await openDoc(page, "refs.pdf");
  await page.evaluate(() => document.querySelector('[data-view-mode="continuous"]').click());
  await page.waitForFunction(() => document.querySelector('#continuousView .cont-page[data-page="1"] canvas')?.width > 0);
  await expect.poll(() => page.evaluate(() => new Promise((resolve) => {
    const req = indexedDB.open("paper-reader-db");
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("pdfs")) {
        db.close();
        return resolve(false);
      }
      const getAll = db.transaction("pdfs", "readonly").objectStore("pdfs").getAll();
      getAll.onsuccess = () => {
        const ready = (getAll.result || []).some((book) => Boolean(book?.cover) && Boolean(book?.pages));
        db.close();
        resolve(ready);
      };
      getAll.onerror = () => {
        db.close();
        resolve(false);
      };
    };
    req.onerror = () => resolve(false);
  }))).toBe(true);
  await page.addInitScript(() => {
    window.__pdfPuts = 0;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "pdfs") window.__pdfPuts++;
      return put.apply(this, args);
    };
  });
  await page.evaluate(() => { window.__fullRenders = {}; });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#continuousView .cont-page[data-page="1"] canvas')?.width > 0);
  await page.waitForTimeout(1700);
  expect(await page.evaluate(() => window.__fullRenders[1] || 0)).toBe(1);
  expect(await page.evaluate(() => window.__pdfPuts)).toBe(0);
});
