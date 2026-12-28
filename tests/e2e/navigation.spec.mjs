import { test, expect } from "@playwright/test";
import { offlineCdn, openDoc, openSingleDoc } from "./helpers.mjs";

// Dónde está cada cosa: «Buscar» (Ctrl F) y «Acciones» (Ctrl K) por separado,
// y un menú «⋯» con todas las funciones.
test.use({ viewport: { width: 1400, height: 850 } });
test.beforeEach(async ({ context }) => {
  await offlineCdn(context);
});
const groups = (page) => page.locator("#paletteList .palette-group");
const tab = (page, mode) => page.locator(`[data-palette-mode="${mode}"]`);

test("Ctrl F busca en el documento y Ctrl K lista acciones, sin mezclarse", async ({ page }) => {
  await openDoc(page, "paper.pdf");
  // El campo de la barra y Ctrl F abren «Buscar».
  await page.click("#paletteBtn");
  await expect(tab(page, "search")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.type("hook");
  await expect(groups(page).first()).toHaveText("En este documento");
  await expect(page.locator("#paletteList")).not.toContainText("Imprimir");
  // «girar» no está en el texto: se avisa de que hay acciones con ese nombre.
  await page.locator("#paletteInput").fill("girar");
  await expect(page.locator("#paletteList")).toContainText("acción coincide");
  await page.keyboard.press("Enter");
  await expect(tab(page, "actions")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#paletteList")).toContainText("Girar página");
  await page.keyboard.press("Escape");

  // Ctrl K: el catálogo de acciones por temas, sin resultados de texto.
  await page.keyboard.press("Control+k");
  await expect(tab(page, "actions")).toHaveAttribute("aria-selected", "true");
  await expect(groups(page)).toHaveText(["Asistente IA", "Documento", "Anotar y estudiar", "Vista", "Navegar", "Herramientas"]);
  await expect(page.locator(".palette-opts")).toBeHidden();
  await page.keyboard.type("hook");
  await expect(page.locator("#paletteList")).not.toContainText("Página 1");
  await expect(page.locator("#paletteList")).toContainText("Buscar «hook» en el documento");
  // Tab cambia de pestaña y conserva lo escrito.
  await page.keyboard.press("Tab");
  await expect(tab(page, "search")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#paletteInput")).toHaveValue("hook");
  await expect(page.locator("#paletteList")).toContainText("Página 1");
  // Ctrl K con la paleta abierta pasa a «Acciones»; otra vez, la cierra.
  await page.keyboard.press("Control+k");
  await expect(tab(page, "actions")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+k");
  await expect(page.locator("#palette")).toBeHidden();
});

test("el menú «⋯» tiene todas las funciones, con atajos, y cabe en pantalla", async ({ page }) => {
  await openDoc(page, "paper.pdf");
  // En un portátil los accesos principales llevan nombre.
  for (const [id, label] of [["captureBtn", "Asistente"], ["markerModeBtn", "Anotar"], ["appearanceBtn", "Vista"]]) await expect(page.locator(`#${id} .btn-label`)).toBeVisible();
  await expect(page.locator("#markerModeBtn")).toContainText("Anotar");
  await page.click("#mobileMoreBtn");
  const sheet = page.locator(".mm-sheet");
  await expect(page.locator("#mobileMore .mm-title")).toHaveText(["Documento", "Vista", "Anotar", "Estudiar e IA", "Herramientas", "Paper Reader"]);
  expect(await page.locator("#mobileMore [data-mm]").count()).toBeGreaterThan(28);
  await expect(page.locator('[data-mm="rotate"] kbd')).toHaveText("R");
  // Ningún nombre queda cortado y el menú no se sale de la ventana.
  await page.waitForTimeout(300);
  const state = await page.evaluate(() => {
    const box = document.querySelector(".mm-sheet").getBoundingClientRect();
    const clipped = [...document.querySelectorAll("#mobileMore [data-mm] > span")].filter((span) => span.scrollWidth > span.clientWidth + 1).map((span) => span.textContent);
    return { clipped, inside: box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight };
  });
  expect(state.clipped).toEqual([]);
  expect(state.inside).toBe(true);
  // Funciones que antes solo estaban en Ctrl K.
  await page.click('[data-mm="shortcuts"]');
  await expect(page.locator("#shortcutsPanel")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.click("#mobileMoreBtn");
  await page.click('[data-mm="actions"]');
  await expect(tab(page, "actions")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await page.click("#mobileMoreBtn");
  await page.click('[data-mm="thumbs"]');
  await expect(page.locator("#thumbnailRail")).toBeVisible();
});

test("el tema se cambia desde Vista, la biblioteca y el menú; «Automático» sigue al sistema", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openDoc(page, "paper.pdf");
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  expect(await theme()).toBe("light");
  // Menú Vista.
  await page.click("#appearanceBtn");
  await page.click('#viewThemeSwitch [data-app-theme="dark"]');
  expect(await theme()).toBe("dark");
  await page.click('#viewThemeSwitch [data-app-theme="auto"]');
  expect(await theme()).toBe("dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(theme).toBe("light");
  await page.keyboard.press("Escape");
  // Biblioteca.
  await page.click("#homeBtn");
  await page.click("#librarySettingsBtn");
  await expect(page.locator("#libraryMenu button.is-checked").first()).toHaveText("Automático");
  // Los temas de color se eligen en «Temas y ajustes», agrupados en claros y oscuros.
  await page.locator("#libraryMenu button", { hasText: "Temas de color" }).click();
  await expect(page.locator("#themeSheet .theme-card")).toHaveCount(17);
  await page.click('#themeSheet .theme-card[data-app-theme="sepia"]');
  expect(await theme()).toBe("sepia");
  await expect(page.locator('#themeSheet .theme-card[data-app-theme="sepia"]')).toHaveAttribute("aria-checked", "true");
  // Un tema oscuro de color: base oscura y su paleta aplicada a los tokens.
  await page.click('#themeSheet .theme-card[data-app-theme="nordico"]');
  expect(await theme()).toBe("dark");
  expect(await page.evaluate(() => document.documentElement.dataset.palette)).toBe("nordico");
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--chrome").trim())).toBe("#2b303b");
  await expect(page.locator('#themeSheet [data-app-theme="dark"]')).toHaveAttribute("aria-checked", "true");
  // Se recuerda al recargar.
  await page.waitForTimeout(800);
  await page.reload();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.palette)).toBe("nordico");
  // Volver a Claro quita la paleta.
  await page.evaluate(() => document.querySelector('#viewThemeSwitch [data-app-theme="light"]').click());
  expect(await theme()).toBe("light");
  expect(await page.evaluate(() => document.documentElement.dataset.palette)).toBeUndefined();
});

test("Ctrl F resalta la coincidencia exacta en el PDF (página única y scroll continuo)", async ({ page }) => {
  await openSingleDoc(page, "refs.pdf");
  await expect(page.locator("#textLayer span").first()).toBeAttached();

  // En página única (vista por defecto), resalta en la página actual sin requerir cambio de página.
  await page.keyboard.press("Control+f");
  await page.fill("#paletteInput", "hook");
  await expect(page.locator("#paletteList")).toContainText("Página 1");
  await page.keyboard.press("Enter");
  await expect(page.locator("#findBar")).toBeVisible();
  await expect(page.locator("#findBarCount")).toHaveText("1 / 3");
  const activeSingle = page.locator("#textLayer mark.search-hit.active");
  await expect(activeSingle).toHaveCount(1);
  await expect(activeSingle).toHaveText(/^hook$/i);
  await expect(activeSingle).toHaveAttribute("data-search-page", "1");

  // Avanzar salta a la página 2 y mueve el resaltado activo entre las dos apariciones de esa página.
  await page.click("#findBarNext");
  await expect(page.locator("#findBarCount")).toHaveText("2 / 3");
  await expect(page.locator("#textLayer mark.search-hit")).toHaveCount(2);
  await expect(activeSingle).toHaveAttribute("data-search-page", "2");
  await expect(activeSingle).toHaveAttribute("data-search-occ", "0");

  await page.click("#findBarNext");
  await expect(page.locator("#findBarCount")).toHaveText("3 / 3");
  await expect(activeSingle).toHaveAttribute("data-search-page", "2");
  await expect(activeSingle).toHaveAttribute("data-search-occ", "1");

  await page.click("#findBarClose");
  await expect(page.locator("#findBar")).toBeHidden();
  await expect(page.locator("#textLayer mark.search-hit")).toHaveCount(0);

  // En modo scroll continuo también resalta en su sitio y salta entre páginas y ocurrencias.
  await page.click("#appearanceBtn");
  await page.click('#appearancePopover [data-view-mode="continuous"]');
  await page.keyboard.press("Escape");
  await expect(page.locator('#continuousView .cont-page[data-page="2"] .textLayer span').first()).toBeAttached();

  await page.keyboard.press("Control+f");
  await page.fill("#paletteInput", "hook");
  await expect(page.locator("#paletteList")).toContainText("Página 1");
  await page.keyboard.press("Enter");
  await expect(page.locator("#findBar")).toBeVisible();
  await expect(page.locator("#findBarCount")).toHaveText("1 / 3");
  const activeCont = page.locator("#continuousView .textLayer mark.search-hit.active");
  await expect(activeCont).toHaveCount(1);
  await expect(activeCont).toHaveText(/^hook$/i);
  await expect(activeCont).toHaveAttribute("data-search-page", "1");
  await page.click("#findBarNext");
  await expect(page.locator("#findBarCount")).toHaveText("2 / 3");
  await expect(activeCont).toHaveAttribute("data-search-page", "2");
  await expect(activeCont).toHaveAttribute("data-search-occ", "0");
  await page.click("#findBarNext");
  await expect(page.locator("#findBarCount")).toHaveText("3 / 3");
  await expect(activeCont).toHaveAttribute("data-search-page", "2");
  await expect(activeCont).toHaveAttribute("data-search-occ", "1");
  await page.click("#findBarClose");
  await expect(page.locator("#continuousView .textLayer mark.search-hit")).toHaveCount(0);
});

test("con el índice de texto a medias, elegir un resultado lleva a ese y no a otro", async ({ page }) => {
  // La lectura del índice guardado no contesta: queda pendiente toda la prueba.
  await page.addInitScript(() => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (...args) {
      return this.name === "texts" ? new EventTarget() : get.apply(this, args);
    };
  });
  await openSingleDoc(page, "refs.pdf");
  await expect(page.locator("#textLayer span").first()).toBeAttached();
  await page.keyboard.press("ArrowRight");
  const results = page.locator("#paletteList .palette-item", { hasText: /Página \d/ });
  const find = async () => {
    await page.keyboard.press("Control+f");
    await page.fill("#paletteInput", "hook");
  };
  // Las dos páginas ya se han visto, así que salen sus tres coincidencias.
  await expect(async () => {
    await find();
    await expect(results).toHaveCount(3, { timeout: 500 });
  }).toPass();
  await expect(page.locator("#paletteList")).toContainText("Indexando… 0/3");
  const active = page.locator("#textLayer mark.search-hit.active");
  // Desde la página 2, la de la página 1.
  await results.nth(0).click();
  await expect(page.locator("#findBarCount")).toHaveText("1 / 3");
  await expect(active).toHaveAttribute("data-search-page", "1");
  // La misma búsqueda otra vez, ahora la segunda de la página 2.
  await find();
  await results.nth(2).click();
  await expect(page.locator("#findBarCount")).toHaveText("3 / 3");
  await expect(active).toHaveAttribute("data-search-page", "2");
  await expect(active).toHaveAttribute("data-search-occ", "1");
});
