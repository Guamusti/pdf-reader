// Documentos HTML: detección, codificación, título y marco «Original». node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { isHtmlFile, decodeHtml, htmlTitle, originalHtmlDocument, looksScriptRendered, BRIDGE_ATTR, FRAME_SANDBOX } from "../html-doc.js";

test("reconoce archivos HTML por extensión o tipo", () => {
  assert.ok(isHtmlFile({ name: "informe.HTML" }));
  assert.ok(isHtmlFile({ name: "pagina.htm" }));
  assert.ok(isHtmlFile({ name: "cap.xhtml" }));
  assert.ok(isHtmlFile({ name: "sin-extension", type: "text/html" }));
  assert.ok(!isHtmlFile({ name: "libro.epub", type: "application/epub+zip" }));
  assert.ok(!isHtmlFile({ name: "notas.md" }));
  assert.ok(!isHtmlFile(null));
});

test("respeta la codificación declarada", () => {
  const utf8 = new TextEncoder().encode("<p>Año</p>");
  assert.equal(decodeHtml(utf8), "<p>Año</p>");
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]);
  assert.equal(decodeHtml(bom), "<p>Año</p>");
  const le = new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0xf1, 0x00]);
  assert.equal(decodeHtml(le), "Añ");
  // windows-1252: «ñ» es 0xF1 (el «€» de 0x80 lo comprueba la prueba del
  // navegador: el TextDecoder de Node lo trata como ISO-8859-1).
  const legacy = Buffer.from('<meta charset="windows-1252"><p>España</p>', "latin1");
  assert.equal(decodeHtml(legacy), '<meta charset="windows-1252"><p>España</p>');
  const httpEquiv = Buffer.from('<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1"><b>\xe9</b>', "latin1");
  assert.match(decodeHtml(httpEquiv), /<b>é<\/b>/);
});

test("título con entidades y espacios", () => {
  assert.equal(htmlTitle("<head><title>\n  Ventas &amp; costes &#8212; 2026 &aacute;\n</title>"), "Ventas & costes — 2026 &aacute;");
  assert.equal(htmlTitle("<p>sin título</p>"), "");
});

test("el puente se inserta sin romper el doctype", () => {
  const withHead = originalHtmlDocument('<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"></head><body>x</body></html>');
  assert.ok(withHead.startsWith('<!DOCTYPE html><html lang="es"><head><script ' + BRIDGE_ATTR + ">"));
  assert.ok(withHead.endsWith('<meta charset="utf-8"></head><body>x</body></html>'));
  const noHead = originalHtmlDocument("<!doctype html><html><body>y</body></html>");
  assert.match(noHead, /^<!doctype html><html><script data-paper-bridge>/);
  const bare = originalHtmlDocument("<!doctype html>\n<p>z</p>");
  assert.match(bare, /^<!doctype html><script data-paper-bridge>[\s\S]*<\/script>\n<p>z<\/p>$/);
  assert.match(originalHtmlDocument("<p>w</p>"), /^<script data-paper-bridge>[\s\S]*<\/script><p>w<\/p>$/);
  // <header> no es <head>.
  assert.match(originalHtmlDocument("<html><header>h</header></html>"), /^<html><script data-paper-bridge>/);
});

test("el marco no comparte origen con el lector", () => {
  assert.ok(FRAME_SANDBOX.includes("allow-scripts"));
  assert.ok(!FRAME_SANDBOX.includes("allow-same-origin"));
  assert.ok(!FRAME_SANDBOX.includes("allow-top-navigation"));
});

test("detecta páginas que se construyen con JavaScript", () => {
  assert.ok(looksScriptRendered('<div id="root"></div><script src="app.js"></script>', "Cargando…"));
  assert.ok(!looksScriptRendered("<p>texto</p>", ""));
  assert.ok(!looksScriptRendered("<script></script>", "palabra ".repeat(60)));
});
