import test from "node:test";
import assert from "node:assert/strict";
import {
  isCodeFileName,
  detectCodeLanguage,
  highlightCode,
  extractCodeOutline,
  renderRichMarkdown,
  parseCsv,
  renderCsvTable,
} from "../code-editor.js";

test("detecta lenguajes de código, LaTeX, datos y excluye binarios o auxiliares", () => {
  assert.equal(isCodeFileName("main.tex"), true);
  assert.equal(isCodeFileName("algoritmo.py"), true);
  assert.equal(isCodeFileName("lista.cpp"), true);
  assert.equal(isCodeFileName("datos.csv"), true);
  assert.equal(isCodeFileName("foto.jpg"), false);
  assert.equal(isCodeFileName("paper.aux"), false);
  assert.equal(isCodeFileName("paper.log"), false);
  assert.deepEqual(detectCodeLanguage("practica.tex"), { id: "latex", label: "LaTeX", badge: "TEX" });
  assert.deepEqual(detectCodeLanguage("script.py"), { id: "python", label: "Python", badge: "PY" });
  assert.deepEqual(detectCodeLanguage("datos.tsv"), { id: "tsv", label: "TSV", badge: "TSV" });
});

test("resalta sintaxis de forma segura (sin XSS) y superpone coincidencias de búsqueda", () => {
  const html = highlightCode('def suma(a, b):\n  return "<script>" # comentario', "python", /suma/gi, 0);
  assert.match(html, /tok-kw/);
  assert.match(html, /tok-com/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /<mark class="search-hit active" data-hit-index="0">suma<\/mark>/);
});

test("extrae índice automático para LaTeX, Python, JavaScript y Markdown", () => {
  const tex = extractCodeOutline("\\section{Introducción}\nTexto\n\\subsection*{Método}\n\\subsubsection[Corto]{Detalles}", "latex");
  assert.deepEqual(tex, [
    { title: "Introducción", level: 1, line: 1 },
    { title: "Método", level: 2, line: 3 },
    { title: "Detalles", level: 3, line: 4 },
  ]);
  const py = extractCodeOutline("class Grafo:\n  def bfs(self):\n    pass\ndef main():\n  pass", "python");
  assert.deepEqual(py, [
    { title: "class Grafo", level: 1, line: 1 },
    { title: "def bfs", level: 2, line: 2 },
    { title: "def main", level: 1, line: 4 },
  ]);
  const md = extractCodeOutline("# Título\n```py\n# no es encabezado\n```\n## Sección 2", "markdown");
  assert.deepEqual(md, [
    { title: "Título", level: 1, line: 1 },
    { title: "Sección 2", level: 2, line: 5 },
  ]);
});

test("renderiza Markdown enriquecido con bloques de código, tablas, tareas y matemáticas", () => {
  const md = `# Apuntes\n\nTexto con **negrita** y $x^2 + 1$.\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n- [x] Hecho\n- [ ] Pendiente\n\n\`\`\`python\ndef f(x):\n  return x\n\`\`\``;
  const html = renderRichMarkdown(md);
  assert.match(html, /<h1 data-md-line="1">Apuntes<\/h1>/);
  assert.match(html, /<strong>negrita<\/strong>/);
  assert.match(html, /class="md-math"/);
  assert.match(html, /<table><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead>/);
  assert.match(html, /type="checkbox" disabled checked/);
  assert.match(html, /class="md-code-block"/);
  assert.match(html, /tok-kw/);
});

test("parsea y renderiza CSV con comillas y comas internas", () => {
  const rows = parseCsv('Nombre,Nota,Comentario\n"Ana, M.",9.5,"Muy ""bien"""\nLuis,8,Correcto');
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1], ["Ana, M.", "9.5", 'Muy "bien"']);
  const table = renderCsvTable('Nombre,Nota\nAna,9.5');
  assert.match(table, /<table class="csv-table">/);
  assert.match(table, /<th>Nombre<\/th>/);
  assert.match(table, /<td>9\.5<\/td>/);
});
