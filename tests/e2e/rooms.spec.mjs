// «Leer juntos»: varias personas (navegadores distintos) en el mismo PDF, con
// el servidor de verdad y el almacén en memoria.
import { test, expect, devices } from "@playwright/test";
import { offlineCdn, openDoc } from "./helpers.mjs";

const { defaultBrowserType, ...iphone } = devices["iPhone 13"];

async function person(browser, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: "block", baseURL: `http://localhost:${process.env.PORT || 8791}`, permissions: ["clipboard-read", "clipboard-write"], ...options });
  await offlineCdn(context);
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error.message));
  return page;
}
async function addNote(page, text, x = 200, y = 200) {
  await page.keyboard.press("n");
  const box = await page.locator("#canvasWrap").boundingBox();
  await page.mouse.click(box.x + x, box.y + y);
  await page.keyboard.type(text);
}
const notes = (page) => page.locator("#stickyLayer .sticky-pin");
const noteField = (page) => page.locator("#notesBody [data-note-text]").first();
async function createRoom(page, name, { marks = false } = {}) {
  await page.click("#appearanceBtn");
  await page.click("#shareBtn");
  await page.click('[data-choose="room"]');
  await page.fill('.room-dialog input[name="who"]', name);
  if (marks) await page.check('.room-dialog input[name="marks"]');
  await page.click('.room-dialog button[type="submit"]');
  await expect(page.locator("#roomPanel")).toBeVisible();
  const copy = async (kind) => {
    await page.click(`#roomPanel [data-room="${kind}"]`);
    await expect(page.locator("#toast")).toContainText("copiado");
    return page.evaluate(() => navigator.clipboard.readText());
  };
  const links = { edit: await copy("edit"), view: await copy("view") };
  await page.click('#roomPanel [data-room="close"]');
  return links;
}
async function join(page, link, name) {
  await page.goto(link);
  await expect(page.locator(".room-dialog")).toContainText("refs");
  expect(new URL(page.url()).hash).toBe("");
  await page.fill('.room-dialog input[name="who"]', name);
  await page.click('.room-dialog button[type="submit"]');
  await page.waitForSelector("#canvasWrap:not([hidden]) canvas, #continuousView:not([hidden]) .cont-page canvas");
  await expect(page.locator("#roomChip")).toBeVisible();
  await expect(page.locator("#roomChip")).not.toHaveClass(/is-offline/);
}

test("dos personas: invitar, ver las marcas del otro, escribir en la misma nota y deshacer solo lo propio", async ({ browser }) => {
  const ana = await person(browser);
  await openDoc(ana, "refs.pdf");
  await addNote(ana, "Privada de Ana");
  await ana.waitForTimeout(600);
  const links = await createRoom(ana, "Ana");
  expect(links.edit).not.toBe(links.view);

  const luis = await person(browser);
  await join(luis, links.edit, "Luis");
  await expect(ana.locator("#roomChip .room-avatar")).toHaveCount(1);
  await expect(ana.locator("#roomChip")).toHaveAttribute("aria-label", "Leyendo con Luis");
  // Lo que Ana ya tenía no se comparte sin pedirlo.
  await luis.waitForTimeout(800);
  await expect(notes(luis)).toHaveCount(0);

  await addNote(luis, "Nota de Luis", 300, 300);
  await expect(notes(ana)).toHaveCount(2);
  await expect(ana.locator("#annotationList")).toContainText("Luis · p. 1");
  await ana.click("#openSidebar, #roomChip >> visible=true").catch(() => {});
  await ana.keyboard.press("Escape");

  // Los dos escriben en la misma nota: Luis al final, Ana al principio.
  await notes(ana).nth(1).click();
  const shared = ana.locator("#notesBody [data-note-text]").filter({ hasText: /./ }).last();
  const field = ana.locator(`#notesBody [data-note-text="${await notes(ana).nth(1).getAttribute("data-sticky-id")}"]`);
  await expect(field).toHaveValue("Nota de Luis");
  await field.focus();
  await ana.keyboard.press("Control+Home");
  await Promise.all([ana.keyboard.type("Ojo: ", { delay: 60 }), luis.keyboard.type(" y sigue", { delay: 60 })]);
  await expect(field).toHaveValue("Ojo: Nota de Luis y sigue");
  await expect(noteField(luis)).toHaveValue("Ojo: Nota de Luis y sigue");
  expect(await shared.count()).toBe(1);

  // Deshacer en el lado de Luis no borra lo que hizo Ana.
  await ana.keyboard.press("Escape");
  await ana.evaluate(() => document.activeElement?.blur());
  await addNote(ana, "Otra de Ana", 120, 420);
  await expect(notes(luis)).toHaveCount(2);
  await luis.evaluate(() => document.activeElement?.blur());
  await luis.keyboard.press("Control+z");
  await expect(notes(luis)).toHaveCount(1);
  await expect(notes(ana)).toHaveCount(2);

  // Compartir después las privadas.
  await ana.evaluate(() => document.activeElement?.blur());
  await ana.click("#roomChip");
  await expect(ana.locator("#roomPanel")).toContainText("Luis");
  await ana.click('#roomPanel [data-room="mine"]');
  await expect(notes(luis)).toHaveCount(2);
  expect([...ana.errors, ...luis.errors]).toEqual([]);
});

test("solo ver, seguir a otra persona de página y cerrar para todos", async ({ browser }) => {
  const ana = await person(browser);
  await openDoc(ana, "refs.pdf");
  await addNote(ana, "Importante");
  await ana.waitForTimeout(600);
  const { view } = await createRoom(ana, "Ana", { marks: true });
  const eva = await person(browser, iphone);
  await join(eva, view, "Eva");
  await expect(eva.locator("#stickyLayer .sticky-pin")).toHaveCount(1);
  await ana.evaluate(() => document.activeElement?.blur());
  await ana.keyboard.press("End");
  await eva.click("#roomChip");
  await expect(eva.locator("#roomPanel")).toContainText("solo ver");
  await expect(eva.locator('#roomPanel [data-room="edit"]')).toHaveCount(0);
  await expect(eva.locator('#roomPanel [data-room="end"]')).toHaveCount(0);
  await eva.locator("#roomPanel [data-room-page='3']").click();
  await expect(eva.locator("#toolbarPage")).toHaveValue("3");

  await ana.click("#roomChip");
  await ana.click('#roomPanel [data-room="end"]');
  await ana.click("[data-dialog-confirm]");
  await expect(ana.locator("#roomChip")).toBeHidden();
  await expect(eva.locator("#roomChip")).toBeHidden();
  await expect(eva.locator("#toast")).toContainText("La sesión ha terminado");
  await eva.waitForTimeout(300);
  await eva.goto("about:blank");
  await eva.goto(view);
  await expect(eva.locator("#toast")).toContainText("ya no existe");
  expect([...ana.errors, ...eva.errors]).toEqual([]);
});

test("sin conexión se sigue anotando y al volver se envía; la sesión sobrevive a recargar", async ({ browser }) => {
  const ana = await person(browser);
  await openDoc(ana, "refs.pdf");
  const { edit } = await createRoom(ana, "Ana");
  const luis = await person(browser);
  await join(luis, edit, "Luis");
  await luis.reload();
  await expect(ana.locator("#roomChip .room-avatar")).toHaveCount(1);
  await expect(luis.locator("#roomChip .room-avatar")).toHaveCount(1);
  // Se corta la conexión de Luis (y no puede volver a abrirla).
  await luis.evaluate(() => {
    window.__WebSocket = window.WebSocket;
    window.WebSocket = class {
      constructor() {
        setTimeout(() => this.onclose?.({ code: 1006, reason: "" }), 10);
      }
      close() {}
    };
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => window.__visible || "visible" });
    window.__visible = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    const now = Date.now;
    Date.now = () => now() + 30_000;
    window.__visible = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(luis.locator("#roomChip")).toHaveClass(/is-offline/);
  await expect(ana.locator("#roomChip .room-avatar")).toHaveCount(0);
  await addNote(luis, "En el metro");
  await luis.waitForTimeout(900);
  await expect(notes(ana)).toHaveCount(0);
  await luis.evaluate(() => {
    window.WebSocket = window.__WebSocket;
    window.dispatchEvent(new Event("online"));
  });
  await expect(notes(ana)).toHaveCount(1);
  expect([...ana.errors, ...luis.errors]).toEqual([]);
});

test("un enlace cortado o de una sesión inexistente se explica; pegarlo en la biblioteca también vale", async ({ browser }) => {
  const page = await person(browser);
  await page.goto("/#sala=roto");
  await expect(page.locator("#toast")).toContainText("incompleto");
  await openDoc(page, "refs.pdf");
  const { edit } = await createRoom(page, "Ana");
  const luis = await person(browser);
  await openDoc(luis, "paper.pdf");
  await luis.click("#homeBtn");
  await luis.click("#libraryAddMore");
  await luis.locator(".lib-menu").getByText("Desde un enlace").click();
  await luis.fill("#libraryLinkInput", edit);
  await luis.keyboard.press("Enter");
  await luis.fill('.room-dialog input[name="who"]', "Luis");
  await luis.click('.room-dialog button[type="submit"]');
  await expect(luis.locator("#docTitle")).toHaveText("refs.pdf");
  await expect(luis.locator("#roomChip .room-avatar")).toHaveCount(1);
});

test("«Abrir en la app» con Paper Reader ya abierta: el enlace llega sin recargar y no se pregunta dos veces", async ({ browser }) => {
  const ana = await person(browser);
  await openDoc(ana, "refs.pdf");
  const { edit } = await createRoom(ana, "Ana");
  const luis = await person(browser);
  await luis.addInitScript(() => {
    Object.defineProperty(window, "launchQueue", { configurable: true, value: { setConsumer: (consumer) => (window.__launch = consumer) } });
  });
  await openDoc(luis, "paper.pdf");
  await luis.evaluate((targetURL) => {
    window.__launch({ targetURL, files: [] });
    window.__launch({ targetURL, files: [] });
  }, edit);
  await expect(luis.locator(".room-dialog")).toHaveCount(1);
  await luis.fill('.room-dialog input[name="who"]', "Luis");
  await luis.click('.room-dialog button[type="submit"]');
  await expect(luis.locator("#docTitle")).toHaveText("refs.pdf");
  await expect(ana.locator("#roomChip .room-avatar")).toHaveCount(1);
  // Otra vez el mismo enlace: se dice que ya se está dentro.
  await luis.evaluate((targetURL) => window.__launch({ targetURL, files: [] }), edit);
  await expect(luis.locator("#toast")).toContainText("Ya estás en esta sesión");
  expect(luis.errors).toEqual([]);
});

test("chat en el panel derecho: aviso, sin leer, ir a la página y móvil de solo ver", async ({ browser }) => {
  const ana = await person(browser);
  await openDoc(ana, "refs.pdf");
  await expect(ana.locator("#dockTabChat")).toBeHidden();
  const { view } = await createRoom(ana, "Ana");
  const eva = await person(browser, iphone);
  await join(eva, view, "Eva");

  // Eva, desde el móvil y con enlace de solo ver.
  await eva.click("#roomChip");
  await eva.click('#roomPanel [data-room="chat"]');
  await expect(eva.locator("#roomChatList")).toContainText("Chat de la sesión");
  await eva.fill("#roomChatInput", "Mirad <img src=x onerror=alert(1)> https://example.org/a?b=1&c=2");
  await eva.click("#roomChatSend");
  await expect(eva.locator(".rc-msg.is-mine:not(.is-waiting)")).toHaveCount(1);

  // Ana no tenía el chat abierto: aviso con respuesta directa y punto rojo.
  await expect(ana.locator("#toast")).toContainText("Eva: Mirad");
  await expect(ana.locator("#roomChip")).toHaveClass(/has-unread/);
  await ana.click("#toast button");
  await expect(ana.locator("#dockTabChat")).toHaveAttribute("aria-selected", "true");
  await expect(ana.locator("#roomChat")).toHaveClass(/is-docked/);
  await expect(ana.locator("#roomChip")).not.toHaveClass(/has-unread/);
  await expect(ana.locator("#roomChatInput")).toBeFocused();
  await expect(ana.locator(".rc-msg img")).toHaveCount(0);
  await expect(ana.locator(".rc-msg a")).toHaveAttribute("href", "https://example.org/a?b=1&c=2");

  // Escribir no dispara los atajos del lector.
  await ana.evaluate(() => document.activeElement.blur());
  await ana.keyboard.press("End");
  await expect(ana.locator("#toolbarPage")).toHaveValue("3");
  await ana.locator("#roomChatInput").click();
  await ana.keyboard.type("nota b en la tres");
  await ana.keyboard.press("Shift+Enter");
  await ana.keyboard.type("y otra línea");
  await ana.keyboard.press("Enter");
  await expect(ana.locator("#roomChatInput")).toHaveValue("");
  await expect(eva.locator(".rc-msg")).toHaveCount(2);
  if (process.env.SHOTS) {
    await ana.screenshot({ path: `${process.env.SHOTS}/chat-pc.png` });
    await eva.screenshot({ path: `${process.env.SHOTS}/chat-movil.png` });
  }
  await eva.locator("[data-chat-page='3']").click();
  await expect(eva.locator("#toolbarPage")).toHaveValue("3");
  await expect(eva.locator("#roomChat")).toBeHidden();

  // Pestañas: el chat cede el sitio a las notas y al asistente, y vuelve.
  await ana.click("#dockTabNotes");
  await expect(ana.locator("#roomChat")).toBeHidden();
  await expect(ana.locator("#notebookPanel")).toBeVisible();
  await ana.click("#dockTabAssistant");
  await expect(ana.locator("#notebookPanel")).toBeHidden();
  await ana.click("#dockTabChat");
  await expect(ana.locator("#assistantPanel")).toBeHidden();
  await expect(ana.locator(".rc-msg")).toHaveCount(2);
  await ana.waitForTimeout(400);
  await ana.reload();
  await expect(ana.locator("#roomChat")).toBeVisible();
  await expect(ana.locator(".rc-msg")).toHaveCount(2);

  // Al terminar la sesión, el chat se va y el panel derecho se queda.
  await ana.click("#roomChip");
  await ana.click('#roomPanel [data-room="end"]');
  await ana.click("[data-dialog-confirm]");
  await expect(ana.locator("#dockTabChat")).toBeHidden();
  await expect(ana.locator("#roomChat")).toBeHidden();
  await expect(ana.locator("#assistantPanel")).toBeVisible();
  expect([...ana.errors, ...eva.errors]).toEqual([]);
});
