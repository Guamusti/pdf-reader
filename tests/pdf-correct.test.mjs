// Piezas del motor de corrección que no necesitan pdf-lib. Lo que toca archivos
// PDF de verdad se prueba en tests/e2e/correct.spec.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { codigoWinAnsi, comprobarTexto, emparejar, leerOperadores, leerToUnicode, letraDeNombre, mismaPagina, nombreCorregido, sinHuecos } from "../pdf-correct-core.js";

const bytes = (texto) => Uint8Array.from(texto, (c) => c.charCodeAt(0) & 255);

test("lee los operadores con su sitio exacto en el contenido", () => {
  const texto = "BT /F1 12 Tf (Hola \\(tú\\)) Tj [(a) -20 <62>] TJ ET";
  const operadores = leerOperadores(bytes(texto));
  assert.deepEqual(operadores.map((o) => o.op), ["BT", "Tf", "Tj", "TJ", "ET"]);
  assert.equal(operadores[1].args[0].n, "/F1");
  assert.equal(operadores[1].args[1], 12);
});

test("no confunde los datos de una imagen incrustada con operadores", () => {
  const operadores = leerOperadores(bytes("q BI /W 2 /H 1 /BPC 8 /CS /G ID (] EI Q (fin) Tj"));
  assert.equal(operadores.at(-1).op, "Tj");
});

test("nombres de glifo, WinAnsi y ToUnicode", () => {
  assert.equal(letraDeNombre("ntilde"), "ñ");
  assert.equal(letraDeNombre("uni00E1"), "á");
  assert.equal(letraDeNombre("fi"), "fi");
  assert.equal(letraDeNombre(".notdef"), null);
  assert.equal(codigoWinAnsi("€"), 0x80);
  const mapa = leerToUnicode("1 beginbfchar <0003> <00F1> endbfchar 1 beginbfrange <0010> <0012> <0061> endbfrange");
  assert.equal(mapa.get(3), "ñ");
  assert.equal(mapa.get(0x11), "b");
});

test("empareja las letras que siguen igual", () => {
  assert.deepEqual(emparejar([..."casa"], [..."caza"]), [0, 1, -1, 3]);
  assert.deepEqual(emparejar([..."ab"], [..."aXb"]), [0, -1, 1]);
});

test("comprueba que lo antiguo se ha ido y lo nuevo está", () => {
  const cambio = [{ antes: "una herrata", ahora: "una errata" }];
  assert.equal(comprobarTexto(cambio, "Hay una herrata aquí", "Hay una errata aquí", []), "");
  assert.match(comprobarTexto(cambio, "Hay una herrata aquí", "Hay una errata aquí una herrata", []), /sigue estando/);
  assert.match(comprobarTexto(cambio, "Hay una herrata aquí", "Hay aquí", []), /no se encuentra/);
  // Repetida en la página y corregida solo una vez: la otra debe seguir.
  assert.equal(comprobarTexto(cambio, "una herrata y una herrata", "una errata y una herrata", []), "");
  // Lo nuevo contiene a lo antiguo.
  assert.equal(comprobarTexto([{ antes: "215,50 €", ahora: "1.215,50 €" }], "Total 215,50 €", "Total 1.215,50 €", []), "");
});

test("detecta que los dos lectores no ven la misma página", () => {
  const lineas = [{ texto: "Contrato firmado entre ambas partes" }];
  assert.equal(mismaPagina(lineas, "Contrato fir mado entre ambas partes"), true);
  assert.equal(mismaPagina(lineas, "Versión nueva del documento"), false);
  assert.equal(sinHuecos("ﬁn de línea"), "findelínea");
});

test("numera las copias corregidas", () => {
  assert.equal(nombreCorregido("Acta.pdf"), "Acta (corregido).pdf");
  assert.equal(nombreCorregido("Acta (corregido).pdf", ["acta (corregido).pdf"]), "Acta (corregido 2).pdf");
  assert.equal(nombreCorregido("Acta.pdf", ["Acta (corregido).pdf", "Acta (corregido 2).pdf"]), "Acta (corregido 3).pdf");
});
