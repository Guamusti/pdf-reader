// Documentos HTML: detección, codificación, título y marco «Original». node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { isHtmlFile, decodeHtml, encodeHtml, htmlEncoding, htmlTitle, originalHtmlDocument, looksScriptRendered, validHtmlStorage, BRIDGE_ATTR, FRAME_SANDBOX } from "../html-doc.js";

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
  for (const flag of ["allow-modals", "allow-downloads", "allow-forms"]) assert.ok(FRAME_SANDBOX.includes(flag), flag);
});

test("detecta páginas que se construyen con JavaScript", () => {
  assert.ok(looksScriptRendered('<div id="root"></div><script src="app.js"></script>', "Cargando…"));
  assert.ok(!looksScriptRendered("<p>texto</p>", ""));
  assert.ok(!looksScriptRendered("<script></script>", "palabra ".repeat(60)));
});

test("el almacenamiento de la página viaja incrustado sin romper el script", () => {
  const html = originalHtmlDocument("<head></head>", { storage: { tema: "</script><img src=x onerror=alert(1)>" }, zoom: 1.5 });
  const script = html.match(/<script data-paper-bridge>([\s\S]*?)<\/script>/)[1];
  assert.ok(!script.includes("</script"));
  assert.doesNotThrow(() => new Function(script));
  assert.match(script, /"zoom":1.5/);
  assert.deepEqual(validHtmlStorage({ a: "1", b: "dos" }), { a: "1", b: "dos" });
  assert.equal(validHtmlStorage({ a: 1 }), null);
  assert.equal(validHtmlStorage(["a"]), null);
  assert.equal(validHtmlStorage({ grande: "x".repeat(5 * 1024 * 1024) }), null);
});

test("el puente incluye búsqueda, encabezados, impresión y atajos y compila limpio", () => {
  const html = originalHtmlDocument("<head></head>", { storage: {}, zoom: 1 });
  const script = html.match(/<script data-paper-bridge>([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(script));
  for (const token of ["findResult", "findClear", "findGo", "headings", "shortcut", "print", "data-paper-hit"]) {
    assert.ok(script.includes(token), token);
  }
});

test("guardar en UTF-8 sin romper las tildes de páginas antiguas", () => {
  const latin1 = (text) => Uint8Array.from(text, (ch) => ch.charCodeAt(0));
  const roundTrip = (bytes) => {
    const payload = encodeHtml(decodeHtml(bytes), htmlEncoding(bytes));
    return [payload, decodeHtml(new Uint8Array(Buffer.from(payload, "utf8")))];
  };
  const [declared, again] = roundTrip(latin1('<meta charset="iso-8859-1"><p>España</p>'));
  assert.equal(declared, '<meta charset="utf-8"><p>España</p>');
  assert.equal(again, declared);
  // Sin declarar y en windows-1252: se lee bien y al guardar lleva BOM.
  const [undeclared, reread] = roundTrip(latin1("<p>Año</p>"));
  assert.equal(undeclared, "\ufeff<p>Año</p>");
  assert.equal(reread, "<p>Año</p>");
  // Lo que ya era UTF-8 no se toca.
  const plain = Buffer.from('<meta charset="UTF-8"><p>Año</p>');
  assert.equal(roundTrip(plain)[0], '<meta charset="UTF-8"><p>Año</p>');
  assert.equal(roundTrip(Buffer.from("<p>Año</p>"))[0], "<p>Año</p>");
});
