// Formato de los documentos propios: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DOC_VERSION, DocumentError, docText, docTitle, documentRev, randomId, readDocument, safeLink, writeDocument } from "../doc-format.js";

const text = (value, marks) => ({ type: "text", text: value, ...(marks ? { marks } : {}) });
const paragraph = (...content) => ({ type: "paragraph", content });
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));

test("ida y vuelta con imágenes; las que ya no se usan no se guardan", async () => {
  const id = randomId();
  const doc = { type: "doc", content: [{ type: "heading", attrs: { level: 1 }, content: [text("Título")] }, { type: "image", attrs: { image: id, alt: "foto" } }, paragraph(text("fin", [{ type: "bold" }]))] };
  const image = new Blob([PNG], { type: "image/png" });
  const blob = await writeDocument({ doc, images: new Map([[id, image], ["suelta", image]]), page: { numbers: true }, rev: "abc", savedAt: 5 });
  const raw = JSON.parse(await blob.text());
  assert.equal(raw.version, DOC_VERSION);
  assert.equal(await documentRev(blob), "abc");
  const back = await readDocument(blob);
  assert.deepEqual([...back.images.keys()], [id]);
  assert.deepEqual(new Uint8Array(await back.images.get(id).arrayBuffer()), PNG);
  assert.equal(back.page.numbers, true);
  assert.equal(docTitle(back.doc), "Título");
  assert.match(docText(back.doc), /Título[\s\S]*fin/);
});

test("lo importado se sanea: enlaces peligrosos, nodos y formatos desconocidos", async () => {
  const doc = { type: "doc", content: [paragraph(text("a", [{ type: "link", attrs: { href: "javascript:alert(1)", onclick: "x" } }]), text("b", [{ type: "link", attrs: { href: "https://ejemplo.com" } }]), text("c", [{ type: "textStyle", attrs: { color: "red;background:url(//malo)" } }])), { type: "iframe", attrs: { src: "https://malo" } }] };
  const { doc: clean } = await readDocument(await writeDocument({ doc }));
  const json = JSON.stringify(clean);
  assert.doesNotMatch(json, /javascript|onclick|iframe|malo/);
  assert.match(json, /https:\/\/ejemplo\.com/);
  assert.equal(safeLink("  JaVaScRiPt:alert(1)"), "");
  assert.equal(safeLink("data:text/html,x"), "");
  assert.equal(safeLink("yo@ejemplo.com"), "mailto:yo@ejemplo.com");
});

test("un archivo ajeno, dañado o de una versión posterior se rechaza con un mensaje claro", async () => {
  const good = JSON.parse(await (await writeDocument({ doc: { type: "doc", content: [paragraph(text("x"))] } })).text());
  for (const bad of ["no es json", "{}", JSON.stringify({ ...good, version: DOC_VERSION + 1 })]) await assert.rejects(readDocument(new Blob([bad])), DocumentError);
});
