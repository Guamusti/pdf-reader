// Conversor de «Editar como documento», con páginas inventadas: sin navegador
// ni pdf.js. Con PDF de verdad se prueba en tests/e2e/convert.spec.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { ConversionCancelledError, NoTextError, analyzePdf, cleanPdfText, fontTraits, convertPdfToDocument, joinSpans } from "../pdf-to-doc.js";
import { additionBlocks, userAdditions } from "../pdf-to-doc-ui.js";

const WIDTH = 600, HEIGHT = 800;
// t("texto", x, y desde arriba, { size, bold, turn: 90 })
const t = (str, x, y, { size = 11, font = "Texto", turn = 0, width = str.length * size * 0.5 } = {}) => {
  const a = (turn * Math.PI) / 180;
  return { str, dir: "ltr", width, height: size, fontName: font, transform: [size * Math.cos(a), size * Math.sin(a), -size * Math.sin(a), size * Math.cos(a), x, HEIGHT - y], hasEOL: true };
};
const lines = (texts, x, y, options = {}) => texts.map((text, index) => t(text, x, y + index * (options.step || 14), options));
function fakePdf(pages, extra = {}) {
  return {
    numPages: pages.length,
    ...extra,
    async getPage(number) {
      const page = pages[number - 1];
      const { items = page, annotations = [], ops = [], xfa = null } = Array.isArray(page) ? {} : page;
      return {
        rotate: 0,
        commonObjs: { has: () => true, get: (name) => ({ name, bold: /Bold/.test(name), italic: /Italic/.test(name) }) },
        getViewport: () => ({ width: WIDTH, height: HEIGHT, transform: [1, 0, 0, -1, 0, HEIGHT], convertToViewportRectangle: ([a, b, c, d]) => [a, HEIGHT - b, c, HEIGHT - d] }),
        getTextContent: async () => ({ items, styles: Object.fromEntries(items.map((item) => [item.fontName, { fontFamily: "serif", ascent: 0.8, descent: -0.2 }])) }),
        getAnnotations: async () => annotations,
        getOperatorList: async () => ({ fnArray: ops.map(([fn]) => fn), argsArray: ops.map(([, args]) => args) }),
        getXfa: async () => xfa,
        cleanup() {},
      };
    },
  };
}
const PNG = new Blob([new Uint8Array(4)], { type: "image/png" });
const convert = (pages, options = {}) => convertPdfToDocument(fakePdf(pages), pages.map((_, index) => index + 1), { renderRegion: async () => PNG, ...options });
const plain = (node) => (node.type === "text" ? node.text : node.type === "hardBreak" ? "\n" : (node.content || []).map(plain).join(""));
const texts = (doc) => doc.content.map(plain);

const LONG = "Este renglón ocupa casi todo el ancho disponible de la página y sigue";
const body = (n, y = 100) => lines(Array.from({ length: n }, () => LONG), 60, y);

test("limpia ligaduras, guiones blandos y caracteres de control", () => {
  assert.equal(cleanPdfText("eﬁcaz ﬂor"), "eficaz flor");
  assert.equal(cleanPdfText("mun\u0303eca\u0000"), "muñeca");
});

test("solo es código lo que está en una letra de código", () => {
  assert.equal(fontTraits("g1", { fontFamily: "monospace" }, { name: "ABCDEF+ArialMT", isMonospace: true }).mono, false);
  assert.equal(fontTraits("g1", { fontFamily: "monospace" }, { name: "ABCDEF+CourierNewPSMT", isMonospace: true }).mono, true);
  assert.equal(fontTraits("g1", { fontFamily: "monospace" }).mono, true);
  assert.deepEqual(fontTraits("g1", null, { name: "XYZABC+CMBX10" }), { bold: true, italic: false, mono: false, math: false });
});

test("une los renglones de un párrafo y recompone las palabras partidas", async () => {
  const { doc } = await convert([lines([`${LONG} con la docu-`, "mentación del proyecto y también con el árbol, la canción y el pin-", "güino."], 60, 100)]);
  assert.equal(doc.content.length, 1);
  assert.match(texts(doc)[0], /la documentación del proyecto .* el pingüino\.$/);
});

test("un guion de verdad se conserva si la palabra aparece así en otro sitio", () => {
  const span = (text) => [{ text }];
  const joined = joinSpans(span("la relación franco-"), span("alemana"), { hyphenated: new Set(["franco-alemana"]) });
  assert.equal(joined.map((part) => part.text).join(""), "la relación franco-alemana");
});

test("títulos por tamaño, negrita y cursiva", async () => {
  const { doc, stats } = await convert([[t("Memoria del ejercicio", 60, 60, { size: 24, font: "Texto-Bold" }), t("Contexto", 60, 110, { size: 16, font: "Texto-Bold" }), ...body(4, 140), t("Una palabra ", 60, 230), t("fuerte", 126, 230, { font: "Texto-Bold", width: 33 }), t(" y otra ", 159, 230), t("suave", 203, 230, { font: "Texto-Italic" })]]);
  assert.deepEqual(doc.content.slice(0, 2).map((node) => [node.type, node.attrs.level, plain(node)]), [["heading", 1, "Memoria del ejercicio"], ["heading", 2, "Contexto"]]);
  assert.equal(stats.headings, 2);
  const marked = doc.content.at(-1).content.filter((node) => node.marks).map((node) => [node.text, node.marks[0].type]);
  assert.deepEqual(marked, [["fuerte", "bold"], ["suave", "italic"]]);
});

test("dos y tres columnas salen en orden de lectura", async () => {
  for (const count of [2, 3]) {
    const span = 520 / count;
    const items = [t("Título de lado a lado de la página", 60, 60, { size: 22 })];
    // El PDF las trae mezcladas por renglones: el orden lo da la posición.
    for (let row = 0; row < 12; row++) for (let col = 0; col < count; col++) items.push(t(`c${col}r${row} texto de la columna`, 40 + col * span, 110 + row * 14, { width: span - 25 }));
    const { doc, stats } = await convert([items]);
    const order = texts(doc).join(" ").match(/c\dr\d+/g);
    const expected = Array.from({ length: count }, (_, col) => Array.from({ length: 12 }, (_, row) => `c${col}r${row}`)).flat();
    assert.deepEqual(order, expected);
    assert.equal(stats.columnPages, 1);
  }
});

test("listas con viñetas y numeradas, con renglones de continuación", async () => {
  const { doc, stats } = await convert([[...body(3, 60), t("• Primero de la lista", 80, 130), t("• Segundo, que", 80, 144), t("continúa abajo", 91, 158), ...body(2, 190), t("3. Tercer paso", 80, 240), t("4. Cuarto paso", 80, 254)]]);
  const [bullets, ordered] = doc.content.filter((node) => /List$/.test(node.type));
  assert.deepEqual([bullets.type, bullets.content.map(plain)], ["bulletList", ["Primero de la lista", "Segundo, que continúa abajo"]]);
  assert.deepEqual([ordered.type, ordered.attrs.start, ordered.content.map(plain)], ["orderedList", 3, ["Tercer paso", "Cuarto paso"]]);
  assert.equal(stats.lists, 2);
});

test("quita cabeceras y números solo si se repiten de verdad", async () => {
  const pages = [1, 2, 3, 4].map((n) => [t("Informe anual", 60, 30, { size: 9 }), t(`Ejercicio ${n * 3}`, 60, 80), ...body(5, 110), t(`Página ${n} de 4`, 270, 780, { size: 9 })]);
  const { doc, stats } = await convert(pages);
  const all = texts(doc).join("\n");
  assert.doesNotMatch(all, /Informe anual|Página/);
  assert.deepEqual(all.match(/Ejercicio \d+/g), ["Ejercicio 3", "Ejercicio 6", "Ejercicio 9", "Ejercicio 12"]);
  assert.equal(stats.dropped.length, 8);
  // Una sola página no se puede comparar con ninguna: se queda todo.
  assert.match(texts((await convert([pages[0]])).doc).join("\n"), /Informe anual[\s\S]*Página 1 de 4/);
});

test("el párrafo que sigue en la página siguiente queda entero", async () => {
  const { doc } = await convert([lines([LONG, `${LONG} hasta`], 60, 740), [t("terminar en la otra página.", 60, 60), ...body(1, 100)]]);
  assert.match(texts(doc)[0], /hasta terminar en la otra página\.$/);
});

test("el texto girado y lo escrito en los campos no se pierden", async () => {
  const field = { subtype: "Widget", rect: [60, 500, 300, 516], fieldValue: "Ana Muñoz" };
  const check = { subtype: "Widget", checkBox: true, rect: [60, 470, 72, 482], fieldValue: "Sí", exportValue: "Sí" };
  const { doc } = await convert([{ items: [...body(3), t("Eje vertical", 30, 400, { turn: 90 })], annotations: [field, check] }]);
  const all = texts(doc).join("\n");
  for (const expected of ["Eje vertical", "Ana Muñoz", "☒"]) assert.ok(all.includes(expected), `falta ${expected}`);
});

test("un formulario XFA, sin posiciones, pasa por su árbol con los valores", async () => {
  const xfa = { name: "div", children: [{ name: "span", value: "Nombre" }, { name: "input", attributes: { value: "Leonhard" } }, { name: "input", attributes: { type: "checkbox", checked: true } }, { name: "textarea", attributes: { textContent: "Uno\nDos" } }, { name: "select", children: [{ name: "option", attributes: {}, value: "No" }, { name: "option", attributes: { selected: true }, value: "Quizá" }] }] };
  const { doc } = await convert([{ items: [{ str: "Nombre" }], xfa }]);
  assert.deepEqual(texts(doc), ["Nombre", "Leonhard", "☒", "Uno", "Dos", "Quizá"]);
});

test("los enlaces marcan solo su texto y no admiten javascript:", async () => {
  const link = (url, left, right) => ({ subtype: "Link", url, rect: [left, HEIGHT - 103, right, HEIGHT - 90] });
  const { doc } = await convert([{ items: [t("Mira la guía y avisa", 60, 100, { width: 200 })], annotations: [link("https://ejemplo.com/", 130, 170), link("javascript:alert(1)", 180, 260)] }]);
  const links = doc.content[0].content.filter((node) => node.marks?.some((mark) => mark.type === "link"));
  assert.deepEqual(links.map((node) => [node.text, node.marks[0].attrs.href]), [["guía", "https://ejemplo.com/"]]);
  assert.equal(plain(doc.content[0]), "Mira la guía y avisa");
});

test("si una imagen no se puede copiar, vuelve su texto y se avisa", async () => {
  const image = [[12, [300, 0, 0, 200, 100, 300]], [85, ["img"]]];
  const page = { items: [...body(4), t("Rótulo", 200, 400)], ops: [[10, null], ...image, [11, null]] };
  const good = await convert([page]);
  assert.equal(good.doc.content.filter((node) => node.type === "image").length, 1);
  assert.equal(good.images.size, 1);
  const bad = await convert([page], { renderRegion: async () => null });
  assert.equal(bad.stats.lostImages, 1);
  assert.equal(bad.doc.content.filter((node) => node.type === "image").length, 0);
  assert.ok(texts(bad.doc).includes("Rótulo"));
});

test("sin texto no hay documento; con OCR guardado, sí", async () => {
  await assert.rejects(convert([[], []]), NoTextError);
  assert.equal((await analyzePdf(fakePdf([[], []]), [1, 2])).scanned, true);
  const getPageOcr = (page) => (page === 2 ? { lines: [[["Capítulo", 0.1, 0.1, 0.2, 0.02], ["tres, por fin", 0.32, 0.1, 0.2, 0.02]]] } : null);
  assert.equal((await analyzePdf(fakePdf([[], []]), [1, 2], { getPageOcr })).scanned, false);
  assert.match(texts((await convert([[], []], { getPageOcr })).doc).join(" "), /Capítulo tres, por fin/);
});

test("se puede cancelar a medias", async () => {
  const control = new AbortController();
  const pages = Array.from({ length: 30 }, () => body(20));
  await assert.rejects(convert(pages, { signal: control.signal, onProgress: ({ part }) => part > 0.2 && control.abort() }), ConversionCancelledError);
});

test("lo añadido por el usuario se cuenta y, si lo pide, va al final", () => {
  const { summary, written } = userAdditions({ marks: [{ page: 1, type: "text", text: "Ojo\naquí" }, { page: 2, type: "highlight", text: "cita", note: "Revisar" }, { page: 2, type: "ink" }, { page: 9, type: "text", text: "otra página" }, { page: 1, type: "highlight", sourceId: "pdf:3" }], pageNotes: { 2: "Apunte de la dos" }, docNote: "General", form: true }, [1, 2]);
  assert.equal(summary, "1 texto añadido, 1 nota, 1 marca o dibujo, 1 página con apuntes, una nota del documento y datos escritos en el formulario");
  const blocks = additionBlocks(written).map(plain);
  assert.deepEqual(blocks, ["", "Mis notas sobre el PDF", "Nota del documento: General", "Texto añadido (página 1): Ojo\naquí", "Nota (página 2): Revisar («cita»)", "Apunte (página 2): Apunte de la dos"]);
  assert.deepEqual(additionBlocks([]), []);
});
