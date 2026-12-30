// Linze, el motor propio, dibuja las páginas; pdf.js queda de respaldo.
import { test, expect, devices } from "@playwright/test";
import { offlineCdn, openDoc, openSingleDoc } from "./helpers.mjs";

// Píxeles oscuros del lienzo de la página.
const tinta = (page) =>
  page.evaluate(() => {
    const c = document.querySelector("#continuousView .cont-page:first-child > canvas:first-child");
    if (!c?.width || !c.height) return 0;
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 300) n++;
    return n / (c.width * c.height);
  });
// Apunta en window.__linze el diagnóstico de cada documento abierto.
async function espiar(context) {
  await context.route(/\/linze\.js\?v=/, (route, request) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `import { conLinze as real } from "${request.url().replace("?v=", "?real=")}";
export { motorElegido, elegirMotor } from "${request.url().replace("?v=", "?real=")}";
window.__linze = [];
export function conLinze(...args) {
  const doc = real(...args);
  if (doc.linze) window.__linze.push(doc.linze);
  return doc;
}`,
    }),
  );
}
const cuenta = (page) =>
  page.evaluate(() => ({ dibujadas: window.__linze.reduce((s, d) => s + d.dibujadas, 0), respaldos: window.__linze.flatMap((d) => d.respaldos) }));

for (const [nombre, opciones] of [["escritorio", {}], ["móvil", devices["iPhone 13"]]]) {
  test.describe(nombre, () => {
    const { defaultBrowserType, ...uso } = opciones;
    test.use(uso);
    test.beforeEach(({ context }) => offlineCdn(context));

    test("las páginas las dibuja Linze, sin recurrir a pdf.js", async ({ page, context }) => {
      await espiar(context);
      await openDoc(page, "paper.pdf");
      await expect.poll(async () => (await cuenta(page)).dibujadas).toBeGreaterThan(0);
      expect((await cuenta(page)).respaldos).toEqual([]);
      await expect.poll(() => tinta(page)).toBeGreaterThan(0.005);
    });

    test("si el motor no se puede descargar, dibuja pdf.js", async ({ page, context }) => {
      await espiar(context);
      await context.route(/linze\.wasm/, (route) => route.fulfill({ status: 404 }));
      await openDoc(page, "paper.pdf");
      await expect.poll(() => tinta(page)).toBeGreaterThan(0.005);
      const c = await cuenta(page);
      expect(c.dibujadas).toBe(0);
      expect(c.respaldos.length).toBeGreaterThan(0);
    });

    test("el ajuste «pdfjs» vuelve al motor anterior", async ({ page, context }) => {
      await espiar(context);
      const peticiones = [];
      page.on("request", (r) => { if (/linze\.wasm|linze-worker/.test(r.url())) peticiones.push(r.url()); });
      await context.addInitScript(() => localStorage.setItem("paper-motor", "pdfjs"));
      await openDoc(page, "paper.pdf");
      await expect.poll(() => tinta(page)).toBeGreaterThan(0.005);
      expect(await cuenta(page)).toEqual({ dibujadas: 0, respaldos: [] });
      expect(peticiones).toEqual([]);
    });

    test("el valor antiguo «lince» en localStorage vale como «linze»", async ({ page, context }) => {
      await espiar(context);
      await context.addInitScript(() => localStorage.setItem("paper-motor", "lince"));
      await openDoc(page, "paper.pdf");
      await expect.poll(async () => (await cuenta(page)).dibujadas).toBeGreaterThan(0);
      expect((await cuenta(page)).respaldos).toEqual([]);
      await page.click("#appearanceBtn");
      await expect(page.locator('[data-draw-engine="linze"]')).toHaveAttribute("aria-checked", "true");
    });

    test("el motor se elige en «Vista», cambia al momento y se recuerda", async ({ page, context }) => {
      await espiar(context);
      await openDoc(page, "paper.pdf");
      const dibujadas = async () => (await cuenta(page)).dibujadas;
      await expect.poll(dibujadas).toBeGreaterThan(0);
      const opcion = (id) => page.locator(`[data-draw-engine="${id}"]`);
      await page.click("#appearanceBtn");
      await expect(opcion("linze")).toHaveAttribute("aria-checked", "true");
      // Con pdf.js: la página se repinta y Linze no dibuja nada más.
      await page.waitForTimeout(600);
      const antes = await dibujadas();
      await page.evaluate(() => {
        const c = document.querySelector("#continuousView .cont-page:first-child > canvas:first-child");
        c.getContext("2d").clearRect(0, 0, c.width, c.height);
      });
      await opcion("pdfjs").click();
      await expect(opcion("pdfjs")).toHaveAttribute("aria-checked", "true");
      await expect.poll(() => tinta(page)).toBeGreaterThan(0.005);
      expect(await dibujadas()).toBe(antes);
      await page.reload();
      await expect.poll(() => tinta(page)).toBeGreaterThan(0.005);
      expect(await dibujadas()).toBe(0);
      // Y de vuelta a Linze, con el documento abierto cuando estaba pdf.js.
      await page.click("#appearanceBtn");
      await expect(opcion("pdfjs")).toHaveAttribute("aria-checked", "true");
      await opcion("linze").click();
      await expect.poll(dibujadas).toBeGreaterThan(0);
      expect((await cuenta(page)).respaldos).toEqual([]);
    });
  });
}

test("la paleta de comandos encuentra Linze al buscar «lince»", async ({ context, page }) => {
  await offlineCdn(context);
  await context.addInitScript(() => localStorage.setItem("paper-motor", "pdfjs"));
  await openDoc(page, "paper.pdf");
  await page.keyboard.press("Control+k");
  await page.fill("#paletteInput", "lince");
  await expect(page.locator("#paletteList")).toContainText("Dibujar los PDF con Linze");
});

test("sin abrir un PDF prepara un hilo y comparte una compilación entre tres", async ({ context, page }) => {
  await offlineCdn(context);
  const descargas = [];
  page.on("request", (r) => { if (r.url().includes("linze.wasm")) descargas.push(r.url()); });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "hardwareConcurrency", { value: 4 });
    window.__modulos = new Set();
    window.__listos = 0;
    window.__compilaciones = 0;
    const compilar = WebAssembly.compileStreaming;
    WebAssembly.compileStreaming = (...args) => {
      window.__compilaciones++;
      return compilar(...args);
    };
    const enviar = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (datos, ...resto) {
      if (datos?.tipo === "preparar") {
        window.__modulos.add(datos.modulo);
        this.addEventListener("message", ({ data }) => {
          if (data.tipo === "listo") window.__listos++;
        });
      }
      return enviar.call(this, datos, ...resto);
    };
  });
  await page.goto("/");
  await page.waitForFunction(() => window.__listos === 1);
  const motores = await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").find((r) => r.name.includes("/pdf-engine.js?")).name;
    const { openPdfBlob } = await import(url);
    const doc = await openPdfBlob(await (await fetch("/tests/e2e/.fixtures/paper.pdf")).blob());
    const pagina = await doc.getPage(1);
    const resultado = await Promise.all([1, 2, 3].map(async () => {
      const canvas = document.createElement("canvas");
      const tarea = pagina.render({ canvasContext: canvas.getContext("2d"), viewport: pagina.getViewport({ scale: 0.2 }) });
      await tarea.promise;
      return tarea.motor;
    }));
    await doc.destroy();
    return resultado;
  });
  expect(motores).toEqual(["linze", "linze", "linze"]);
  expect(descargas).toHaveLength(1);
  expect(await page.evaluate(() => [window.__listos, window.__modulos.size, window.__compilaciones])).toEqual([3, 1, 1]);
});

test.describe("instalación de la PWA", () => {
  test.use({ serviceWorkers: "allow" });
  test("la primera preparación deja Linze disponible al volver sin conexión y limpia la caché antigua de lince.wasm", async ({ context, page }) => {
    await offlineCdn(context);
    await page.goto("/pdf-reader/manifest.json");
    await page.evaluate(async () => {
      const vieja = new URL("lince.wasm?v=8", location.href).href;
      const c = await caches.open(vieja);
      await c.put(vieja, new Response("old"));
    });
    await page.goto("/pdf-reader/");
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await page.waitForFunction(async () => {
      const motor = performance.getEntriesByType("resource").find((r) => r.name.includes("/linze.wasm?"))?.name;
      const claves = await caches.keys();
      return Boolean(motor && await caches.match(motor) && !claves.some((k) => k.includes("lince.wasm")));
    });
    await page.addInitScript(() => {
      const enviar = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (datos, ...resto) {
        if (datos?.tipo === "preparar") this.addEventListener("message", ({ data }) => {
          if (data.tipo === "listo") window.__preparado = true;
        });
        return enviar.call(this, datos, ...resto);
      };
    });
    await context.setOffline(true);
    await page.reload();
    await page.waitForFunction(() => window.__preparado === true);
  });

  test("con pdf.js el service worker tampoco descarga el WASM", async ({ context, page }) => {
    await offlineCdn(context);
    await context.addInitScript(() => localStorage.setItem("paper-motor", "pdfjs"));
    const descargas = [];
    context.on("request", (r) => { if (r.url().includes("linze.wasm")) descargas.push(r.url()); });
    await page.goto("/");
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    expect(descargas).toEqual([]);
  });
});

// Un solo hilo, como en el móvil. Se retiene un envío para controlar la cola
// sin depender de cuánto tarde el ordenador en dibujar la primera página.
async function retenerDibujo(context) {
  await offlineCdn(context);
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "hardwareConcurrency", { value: 2 });
    window.__envios = [];
    const enviar = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (datos, ...resto) {
      if (datos?.pagina && datos?.ancho) {
        window.__envios.push(datos.ancho);
        if (window.__retener) {
          window.__retener = false;
          window.__soltar = () => enviar.call(this, datos, ...resto);
          return;
        }
      }
      return enviar.call(this, datos, ...resto);
    };
  });
}

test("la cola adelanta las visibles, elimina las canceladas y reanuda el fondo", async ({ context, page }) => {
  await retenerDibujo(context);
  await page.goto("/");
  const resultado = await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").find((r) => r.name.includes("/pdf-engine.js?")).name;
    const { openPdfBlob } = await import(url);
    const doc = await openPdfBlob(await (await fetch("/tests/e2e/.fixtures/paper.pdf")).blob());
    const pagina = await doc.getPage(1);
    const dibujar = (ancho, prioridad) => {
      const canvas = document.createElement("canvas");
      canvas.width = ancho;
      return pagina.render({ canvasContext: canvas.getContext("2d"), viewport: pagina.getViewport({ scale: 0.2 }), prioridad });
    };
    const esperarEnvio = async () => {
      while (!window.__soltar) await new Promise(requestAnimationFrame);
    };
    window.__retener = true;
    const primera = dibujar(101, "visible");
    await esperarEnvio();
    const miniatura = dibujar(102, "miniatura");
    const vieja = dibujar(103, "visible");
    const vecina = dibujar(104, "precarga");
    const visible = dibujar(105, "visible");
    await Promise.resolve();
    const motivo = vieja.promise.catch((error) => error.name);
    vieja.cancel();
    window.__soltar();
    await Promise.all([primera.promise, miniatura.promise, vecina.promise, visible.promise]);
    // Incluso un hilo ocupado con una miniatura cede el sitio y se recupera.
    window.__soltar = null;
    window.__retener = true;
    const fondo = dibujar(106, "miniatura");
    await esperarEnvio();
    await dibujar(107, "visible").promise;
    await fondo.promise;
    await doc.destroy();
    return { envios: window.__envios, motivo: await motivo, respaldos: doc.linze.respaldos };
  });
  expect(resultado).toEqual({ envios: [101, 105, 104, 102, 106, 107, 106], motivo: "RenderingCancelledException", respaldos: [] });
});

test("en continuo un salto y varios zooms descartan el dibujo anterior", async ({ context, page }) => {
  await retenerDibujo(context);
  await espiar(context);
  await openDoc(page, "heavy.pdf");
  await page.evaluate(() => {
    window.__retener = true;
    document.querySelector('[data-view-mode="continuous"]').click();
  });
  await page.waitForFunction(() => !!window.__soltar);
  await page.evaluate(() => {
    for (let i = 0; i < 4; i++) document.getElementById("zoomIn").click();
  });
  await page.waitForFunction(() => {
    const slot = document.querySelector("#continuousView .cont-page");
    return slot.querySelector("canvas").width && !slot.dataset.stale;
  });
  await page.evaluate(() => {
    const visor = document.getElementById("viewer");
    visor.scrollTop = visor.scrollHeight;
  });
  await expect(page.locator("#toolbarPage")).toHaveValue("4");
  await page.waitForFunction(() => {
    const slot = document.querySelector('#continuousView [data-page="4"]');
    const canvas = slot.querySelector("canvas");
    return canvas.width && !slot.dataset.stale && Math.abs(canvas.width - slot.offsetWidth) < 3;
  });
  expect((await cuenta(page)).respaldos).toEqual([]);
});

test("el diagnóstico distingue el respaldo en pantalla de una comparación posterior", async ({ context, page }) => {
  await offlineCdn(context);
  const motor = /linze\.wasm/;
  await context.route(motor, (ruta) => ruta.fulfill({ status: 404 }));
  await openDoc(page, "paper.pdf");
  await expect.poll(() => tinta(page)).toBeGreaterThan(0.005);
  // Ya se puede descargar el motor. La medición nueva no debe ocultar el
  // error del dibujo que está viendo el lector. Se prueba también sin MIME.
  await context.unroute(motor);
  await context.route(motor, async (ruta) => {
    const respuesta = await ruta.fetch();
    await ruta.fulfill({ response: respuesta, contentType: "application/octet-stream" });
  });
  await page.click("#mobileMoreBtn");
  await page.click('[data-mm="diagnose"]');
  const texto = page.locator(".choose-dialog p");
  await expect(texto).toContainText(/En pantalla: pdf\.js · \d+ ms de dibujo/);
  await expect(texto).toContainText("Respaldo de Linze a pdf.js: No se pudo descargar el motor (404)");
  await expect(texto).toContainText(/Motores: Linze \d+ ms · pdf\.js \d+ ms \(en uso: pdf\.js\)/);
});

test("una página lenta conserva la anterior hasta que llegan píxeles", async ({ context, page }) => {
  await retenerDibujo(context);
  await openSingleDoc(page, "refs.pdf");
  await page.waitForFunction(() => document.getElementById("pdfCanvas").dataset.page?.endsWith(":1"));
  await page.evaluate(() => {
    window.__retener = true;
    window.__anterior = document.getElementById("pdfCanvas").toDataURL();
    // Se salta la segunda página porque puede estar precargada.
    document.getElementById("pageJump").value = "3";
    document.getElementById("pageJump").dispatchEvent(new Event("change"));
  });
  await page.waitForFunction(() => !!window.__soltar);
  // El espejo de páginas lentas se activa a los 320 ms y repite a los 220 ms.
  await page.waitForTimeout(650);
  expect(await page.evaluate(() => document.getElementById("pdfCanvas").toDataURL() === window.__anterior)).toBe(true);
  await page.evaluate(() => window.__soltar());
  await page.waitForFunction(() => document.getElementById("pdfCanvas").dataset.page?.endsWith(":3"));
  await expect(page.locator("#textLayer")).toContainText("Combining");
});
