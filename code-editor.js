// Editor y visor ligero de código, LaTeX, Markdown y tablas (CSV/TSV).
// Módulo independiente cargado bajo demanda: no pesa nada mientras solo se leen PDFs.

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (ch) => ESC[ch]);
}

export const CODE_FILE_RE = /\.(tex|sty|cls|bib|py|pyw|c|h|cpp|cc|cxx|hpp|hh|java|cs|go|rs|js|mjs|cjs|jsx|ts|tsx|css|scss|json|ya?ml|xml|toml|ini|sql|sh|bash|zsh|ps1|csv|tsv|txt)$/i;

const LANG_MAP = {
  md: { id: "markdown", label: "Markdown", badge: "MD" },
  markdown: { id: "markdown", label: "Markdown", badge: "MD" },
  tex: { id: "latex", label: "LaTeX", badge: "TEX" },
  sty: { id: "latex", label: "LaTeX", badge: "STY" },
  cls: { id: "latex", label: "LaTeX", badge: "CLS" },
  bib: { id: "latex", label: "BibTeX", badge: "BIB" },
  py: { id: "python", label: "Python", badge: "PY" },
  pyw: { id: "python", label: "Python", badge: "PY" },
  c: { id: "clike", label: "C", badge: "C" },
  h: { id: "clike", label: "C/C++", badge: "H" },
  cpp: { id: "clike", label: "C++", badge: "CPP" },
  cc: { id: "clike", label: "C++", badge: "CPP" },
  cxx: { id: "clike", label: "C++", badge: "CPP" },
  hpp: { id: "clike", label: "C++", badge: "HPP" },
  hh: { id: "clike", label: "C++", badge: "HH" },
  java: { id: "clike", label: "Java", badge: "JAVA" },
  cs: { id: "clike", label: "C#", badge: "CS" },
  go: { id: "clike", label: "Go", badge: "GO" },
  rs: { id: "clike", label: "Rust", badge: "RS" },
  js: { id: "javascript", label: "JavaScript", badge: "JS" },
  mjs: { id: "javascript", label: "JavaScript", badge: "MJS" },
  cjs: { id: "javascript", label: "JavaScript", badge: "CJS" },
  jsx: { id: "javascript", label: "JSX", badge: "JSX" },
  ts: { id: "javascript", label: "TypeScript", badge: "TS" },
  tsx: { id: "javascript", label: "TSX", badge: "TSX" },
  css: { id: "css", label: "CSS", badge: "CSS" },
  scss: { id: "css", label: "SCSS", badge: "SCSS" },
  json: { id: "json", label: "JSON", badge: "JSON" },
  yaml: { id: "yaml", label: "YAML", badge: "YAML" },
  yml: { id: "yaml", label: "YAML", badge: "YML" },
  xml: { id: "xml", label: "XML", badge: "XML" },
  html: { id: "xml", label: "HTML", badge: "HTML" },
  htm: { id: "xml", label: "HTML", badge: "HTML" },
  xhtml: { id: "xml", label: "XHTML", badge: "HTML" },
  toml: { id: "yaml", label: "TOML", badge: "TOML" },
  ini: { id: "yaml", label: "INI", badge: "INI" },
  sql: { id: "sql", label: "SQL", badge: "SQL" },
  sh: { id: "shell", label: "Shell", badge: "SH" },
  bash: { id: "shell", label: "Bash", badge: "SH" },
  zsh: { id: "shell", label: "Zsh", badge: "SH" },
  ps1: { id: "shell", label: "PowerShell", badge: "PS1" },
  csv: { id: "csv", label: "CSV", badge: "CSV" },
  tsv: { id: "tsv", label: "TSV", badge: "TSV" },
  txt: { id: "plain", label: "Texto", badge: "TXT" },
};

export function isCodeFileName(name = "") {
  return CODE_FILE_RE.test(String(name || ""));
}

export function detectCodeLanguage(name = "") {
  const raw = String(name || "").toLowerCase().trim();
  const ext = raw.includes(".") ? raw.match(/\.([a-z0-9]+)$/)?.[1] || "" : raw;
  const aliases = { python: "py", javascript: "js", typescript: "ts", latex: "tex", rust: "rs", golang: "go", csharp: "cs", shell: "sh", plaintext: "txt", text: "txt" };
  const key = aliases[ext] || ext;
  return LANG_MAP[key] || { id: "plain", label: "Texto", badge: ext ? ext.slice(0, 4).toUpperCase() : "TXT" };
}

const TOKENIZERS = {
  javascript: /(?<com>\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(?<str>`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(?<kw>\b(?:async|await|break|case|catch|class|const|continue|default|delete|do|else|export|extends|false|finally|for|from|function|if|import|in|instanceof|interface|let|new|null|of|return|static|super|switch|this|throw|true|try|type|typeof|undefined|var|void|while|yield)\b)|(?<num>\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b)/g,
  python: /(?<com>#[^\n]*)|(?<str>"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(?<kw>\b(?:and|as|assert|async|await|break|class|continue|def|del|elif|else|except|False|finally|for|from|global|if|import|in|is|lambda|None|nonlocal|not|or|pass|raise|return|True|try|while|with|yield)\b)|(?<cmd>@[A-Za-z_]\w*)|(?<num>\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b)/g,
  clike: /(?<com>\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(?<cmd>^\s*#\s*[a-zA-Z_]\w*)|(?<str>"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(?<kw>\b(?:auto|bool|break|case|catch|char|class|const|continue|default|delete|do|double|else|enum|extern|false|float|fn|for|func|go|if|impl|import|int|interface|let|long|match|mut|namespace|new|nil|null|nullptr|package|private|protected|pub|public|return|short|signed|sizeof|static|struct|switch|template|this|throw|true|try|typedef|typename|unsigned|using|var|virtual|void|volatile|while)\b)|(?<num>\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?[uUlLfF]*)\b)/gm,
  latex: /(?<com>%[^\n]*)|(?<str>\$\$[\s\S]*?\$\$|\$(?:\\.|[^$\n])+\$)|(?<cmd>\\[a-zA-Z@]+|\\[^a-zA-Z\s])|(?<key>\{[^{}\n]{1,64}\})|(?<num>\b\d+(?:\.\d+)?\b)/g,
  json: /(?<key>"(?:\\.|[^"\\\n])*"(?=\s*:))|(?<str>"(?:\\.|[^"\\\n])*")|(?<kw>\b(?:true|false|null)\b)|(?<num>-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g,
  css: /(?<com>\/\*[\s\S]*?\*\/)|(?<str>"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(?<cmd>@[a-zA-Z-]+)|(?<key>--?[a-zA-Z-]+(?=\s*:))|(?<num>#[\da-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|s|ms|deg)?\b)/g,
  sql: /(?<com>--[^\n]*|\/\*[\s\S]*?\*\/)|(?<str>'(?:''|[^'])*')|(?<kw>\b(?:ADD|ALL|ALTER|AND|AS|ASC|BETWEEN|BY|CASE|CREATE|DELETE|DESC|DISTINCT|DROP|ELSE|END|EXISTS|FROM|FULL|GROUP|HAVING|IN|INDEX|INNER|INSERT|INTO|IS|JOIN|KEY|LEFT|LIKE|LIMIT|NOT|NULL|ON|OR|ORDER|OUTER|PRIMARY|RIGHT|SELECT|SET|TABLE|THEN|UNION|UNIQUE|UPDATE|VALUES|VIEW|WHEN|WHERE)\b)|(?<num>\b\d+(?:\.\d+)?\b)/gi,
  shell: /(?<com>#[^\n]*)|(?<str>"(?:\\.|[^"\\])*"|'[^']*')|(?<cmd>\$(?:\{[^}]+\}|\w+))|(?<kw>\b(?:case|do|done|elif|else|esac|export|fi|for|function|if|in|local|return|then|until|while)\b)|(?<num>\b\d+\b)/g,
  yaml: /(?<com>#[^\n]*)|(?<key>^\s*[\w.-]+(?=\s*:))|(?<str>"(?:\\.|[^"\\\n])*"|'[^'\n]*')|(?<kw>\b(?:true|false|null|yes|no)\b)|(?<num>\b\d+(?:\.\d+)?\b)/gm,
  xml: /(?<com><!--[\s\S]*?-->)|(?<tag><\/?[a-zA-Z_][\w:.-]*|\/?>)|(?<str>"[^"]*"|'[^']*')|(?<key>\b[a-zA-Z_:][\w:.-]*(?=\s*=))/g,
  markdown: /(?<head>^#{1,6}\s[^\n]*$)|(?<com>^```[^\n]*$)|(?<str>`[^`\n]+`)|(?<cmd>\$\$[\s\S]*?\$\$|\$[^$\n]+\$)|(?<kw>\*\*[^*\n]+\*\*|__[^_\n]+__)|(?<key>\[[^\]\n]+\]\([^)\n]+\))/gm,
};

function findSearchRanges(source, searchRegex) {
  if (!searchRegex) return [];
  const flags = searchRegex.flags.includes("g") ? searchRegex.flags : `${searchRegex.flags}g`;
  const matcher = new RegExp(searchRegex.source, flags);
  const ranges = [];
  let match,
    guard = 0;
  while ((match = matcher.exec(source)) && guard++ < 5000) {
    if (match.index === matcher.lastIndex) matcher.lastIndex++;
    if (!match[0]) continue;
    ranges.push([match.index, match.index + match[0].length]);
  }
  return ranges;
}

function renderWithSearch(text, baseOffset, ranges, activeIndex) {
  if (!ranges.length) return escapeHtml(text);
  const endOffset = baseOffset + text.length;
  let out = "";
  let cursor = baseOffset;
  for (let i = 0; i < ranges.length; i++) {
    const [rStart, rEnd] = ranges[i];
    if (rEnd <= cursor) continue;
    if (rStart >= endOffset) break;
    const from = Math.max(cursor, rStart);
    const to = Math.min(endOffset, rEnd);
    if (from > cursor) out += escapeHtml(text.slice(cursor - baseOffset, from - baseOffset));
    if (to > from) {
      out += `<mark class="search-hit${i === activeIndex ? " active" : ""}" data-hit-index="${i}">${escapeHtml(text.slice(from - baseOffset, to - baseOffset))}</mark>`;
      cursor = to;
    }
  }
  if (cursor < endOffset) out += escapeHtml(text.slice(cursor - baseOffset));
  return out;
}

export function highlightCode(source, langId = "plain", searchRegex = null, activeIndex = -1) {
  const text = String(source ?? "");
  const ranges = findSearchRanges(text, searchRegex);
  const basePattern = TOKENIZERS[langId];
  if (!basePattern) return renderWithSearch(text, 0, ranges, activeIndex);
  const pattern = new RegExp(basePattern.source, basePattern.flags);
  let out = "";
  let last = 0;
  let match;
  while ((match = pattern.exec(text))) {
    if (match.index === pattern.lastIndex) {
      pattern.lastIndex++;
      continue;
    }
    if (match.index > last) {
      out += renderWithSearch(text.slice(last, match.index), last, ranges, activeIndex);
    }
    const groups = match.groups || {};
    const kind = Object.keys(groups).find((k) => groups[k] !== undefined);
    const chunk = renderWithSearch(match[0], match.index, ranges, activeIndex);
    out += kind ? `<span class="tok-${kind}">${chunk}</span>` : chunk;
    last = match.index + match[0].length;
  }
  if (last < text.length) out += renderWithSearch(text.slice(last), last, ranges, activeIndex);
  return out;
}

export function extractCodeOutline(source, langId = "plain") {
  const lines = String(source ?? "").replace(/\r/g, "").split("\n");
  const items = [];
  let inFence = false;
  for (let i = 0; i < lines.length && items.length < 180; i++) {
    const line = lines[i];
    const lineNumber = i + 1;
    if (langId === "markdown") {
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const m = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
      if (m) items.push({ title: m[2].trim(), level: m[1].length, line: lineNumber });
      continue;
    }
    if (langId === "latex") {
      const m = line.match(/^\s*\\(part|chapter|section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\{([^}]+)\}/);
      if (m) {
        const levels = { part: 1, chapter: 1, section: 1, subsection: 2, subsubsection: 3 };
        items.push({ title: m[2].trim(), level: levels[m[1]] || 1, line: lineNumber });
      }
      continue;
    }
    if (langId === "python") {
      const m = line.match(/^(\s*)(?:async\s+)?(class|def)\s+([A-Za-z_]\w*)/);
      if (m) items.push({ title: `${m[2]} ${m[3]}`, level: m[1].length > 0 ? 2 : 1, line: lineNumber });
      continue;
    }
    if (langId === "javascript") {
      const m =
        line.match(/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(class|function)\s+([A-Za-z_$][\w$]*)/) ||
        line.match(/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/);
      if (m) {
        const title = m[2] ? `${m[1]} ${m[2]}` : m[1];
        items.push({ title, level: /^\s{2,}/.test(line) ? 2 : 1, line: lineNumber });
      }
      continue;
    }
    if (langId === "clike") {
      const m =
        line.match(/^\s*(?:pub\s+|public\s+|private\s+|protected\s+|static\s+)*(class|struct|enum|interface|fn|func)\s+([A-Za-z_]\w*)/) ||
        line.match(/^(?:[A-Za-z_][\w:*&<>\s]+)\s+([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:const\s*)?\{?\s*$/);
      if (m && !/^(if|for|while|switch|catch|else|return)$/.test(m[2] || m[1])) {
        const title = m[2] ? `${m[1]} ${m[2]}` : `${m[1]}()`;
        items.push({ title, level: /^\s{2,}/.test(line) ? 2 : 1, line: lineNumber });
      }
      continue;
    }
    if (langId === "sql") {
      const m = line.match(/^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(TABLE|VIEW|FUNCTION|PROCEDURE|INDEX)\s+(?:IF\s+NOT\s+EXISTS\s+)?([^\s(;]+)/i);
      if (m) items.push({ title: `${m[1].toUpperCase()} ${m[2]}`, level: 1, line: lineNumber });
      continue;
    }
    if (langId === "json") {
      const m = line.match(/^  "([^"]{1,60})"\s*:/);
      if (m) items.push({ title: m[1], level: 1, line: lineNumber });
    }
  }
  return items;
}

function renderInlineMarkdown(text) {
  const tokens = [];
  const stash = (html) => {
    const id = `\u0000T${tokens.length}\u0000`;
    tokens.push(html);
    return id;
  };
  let s = String(text ?? "");
  // Código en línea primero para no alterar su interior.
  s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`));
  // Fórmulas en línea $...$ (sin espacios sueltos alrededor para no romper precios).
  s = s.replace(/\$([^\s$](?:[^$\n]*[^\s$])?)\$/g, (_, math) =>
    stash(`<span class="md-math" data-math="${escapeHtml(math)}">$${escapeHtml(math)}$</span>`),
  );
  // Enlaces seguros.
  s = s.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, (_, label, href) => {
    const clean = href.trim();
    if (/^(https?:|mailto:|#)/i.test(clean)) {
      const ext = /^https?:/i.test(clean) ? ' target="_blank" rel="noopener noreferrer"' : "";
      return stash(`<a href="${escapeHtml(clean)}"${ext}>${escapeHtml(label)}</a>`);
    }
    return escapeHtml(label);
  });
  s = escapeHtml(s)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/__(.+?)__/g, "<strong>$1</strong>")
    .replace(/~~(.+?)~~/g, "<del>$1</del>")
    .replace(/(^|[^\w*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/(^|[^\w_])_([^_\n]+)_(?!_)/g, "$1<em>$2</em>");
  return s.replace(/\u0000T(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] || "");
}

export function renderRichMarkdown(source) {
  const lines = String(source ?? "").replace(/\r/g, "").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    // Bloque de código cercado ```lang
    const fence = line.match(/^\s*```([a-zA-Z0-9_-]*)\s*$/);
    if (fence) {
      const langHint = fence[1] ? detectCodeLanguage(`file.${fence[1]}`).id : "plain";
      const buf = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      out.push(`<pre class="md-code-block"><code data-lang="${escapeHtml(langHint)}">${highlightCode(buf.join("\n"), langHint)}</code></pre>`);
      continue;
    }
    // Bloque matemático $$ ... $$
    if (/^\s*\$\$\s*$/.test(line)) {
      const buf = [];
      i++;
      while (i < lines.length && !/^\s*\$\$\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const math = buf.join("\n").trim();
      out.push(`<div class="md-math-block" data-math="${escapeHtml(math)}">$$${escapeHtml(math)}$$</div>`);
      continue;
    }
    // Encabezados
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (heading) {
      const lvl = heading[1].length;
      out.push(`<h${lvl} data-md-line="${i + 1}">${renderInlineMarkdown(heading[2])}</h${lvl}>`);
      i++;
      continue;
    }
    // Separador horizontal
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      out.push("<hr>");
      i++;
      continue;
    }
    // Tabla GFM
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1])) {
      const splitRow = (row) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      const headers = splitRow(line);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        bodyRows.push(splitRow(lines[i]));
        i++;
      }
      out.push(
        `<div class="md-table-wrap"><table><thead><tr>${headers.map((h) => `<th>${renderInlineMarkdown(h)}</th>`).join("")}</tr></thead><tbody>${bodyRows
          .map((row) => `<tr>${headers.map((_, idx) => `<td>${renderInlineMarkdown(row[idx] || "")}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`,
      );
      continue;
    }
    // Cita >
    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      out.push(`<blockquote>${quoteLines.map((l) => `<p>${renderInlineMarkdown(l)}</p>`).join("")}</blockquote>`);
      continue;
    }
    // Lista no ordenada / tareas
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const rawItem = lines[i].replace(/^\s*[-*+]\s+/, "");
        const task = rawItem.match(/^\[([ xX])\]\s+(.+)$/);
        if (task) {
          const checked = task[1].toLowerCase() === "x";
          items.push(`<li class="md-task"><input type="checkbox" disabled${checked ? " checked" : ""}><span>${renderInlineMarkdown(task[2])}</span></li>`);
        } else {
          items.push(`<li>${renderInlineMarkdown(rawItem)}</li>`);
        }
        i++;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }
    // Lista ordenada
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${renderInlineMarkdown(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
        i++;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }
    // Párrafo
    if (line.trim()) {
      const para = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,6}\s|```|\$\$|\s*>\s?|\s*[-*+]\s+|\s*\d+\.\s+|\s*(?:---+|\*\*\*+|___+)\s*$)/.test(lines[i])
      ) {
        para.push(lines[i]);
        i++;
      }
      out.push(`<p>${renderInlineMarkdown(para.join(" "))}</p>`);
      continue;
    }
    i++;
  }
  return out.join("") || "<p>Documento Markdown vacío.</p>";
}

export function parseCsv(source, delimiter = ",") {
  const text = String(source ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 1 || (r[0] || "").trim() !== "");
}

export function renderCsvTable(source, delimiter = ",") {
  const rows = parseCsv(source, delimiter);
  if (!rows.length) return '<p class="csv-empty">Tabla vacía.</p>';
  const cols = Math.max(...rows.map((r) => r.length));
  const head = rows[0];
  const body = rows.slice(1, 2001);
  const truncated = rows.length - 1 > body.length;
  return `<div class="csv-table-wrap"><table class="csv-table"><thead><tr><th class="csv-rn">#</th>${Array.from(
    { length: cols },
    (_, c) => `<th>${escapeHtml(head[c] ?? "")}</th>`,
  ).join("")}</tr></thead><tbody>${body
    .map(
      (r, idx) =>
        `<tr><td class="csv-rn">${idx + 1}</td>${Array.from({ length: cols }, (_, c) => `<td>${escapeHtml(r[c] ?? "")}</td>`).join("")}</tr>`,
    )
    .join("")}</tbody></table>${truncated ? `<p class="csv-note">Mostrando las primeras ${body.length} filas de ${rows.length - 1}. Cambia a «Código» para editar el archivo completo.</p>` : ""}</div>`;
}

export function createCodeEditor(host, options = {}) {
  const state = {
    value: "",
    savedValue: "",
    lang: { id: "plain", label: "Texto", badge: "TXT" },
    kind: "code", // "markdown" | "code"
    mode: "code", // "code" | "split" | "preview" | "table"
    wrap: true,
    searchRegex: null,
    searchActive: -1,
    previewTimer: 0,
    onChange: options.onChange || (() => {}),
    onSave: options.onSave || (() => {}),
    onModeChange: options.onModeChange || (() => {}),
    onCursor: options.onCursor || (() => {}),
    onPreviewRendered: options.onPreviewRendered || (() => {}),
  };

  host.innerHTML = `
    <div class="ce-bar">
      <div class="ce-bar-left">
        <span class="ce-lang" data-ce-lang></span>
        <span class="ce-dirty" data-ce-dirty hidden>Sin guardar</span>
      </div>
      <div class="ce-modes" data-ce-modes role="radiogroup" aria-label="Modo del documento" hidden></div>
      <div class="ce-bar-right">
        <button type="button" class="ce-btn" data-ce-action="replace" title="Buscar y reemplazar (Ctrl+H)">Reemplazar</button>
        <button type="button" class="ce-btn" data-ce-action="wrap" aria-pressed="true" title="Ajuste de línea">Ajustar líneas</button>
        <button type="button" class="ce-btn is-save" data-ce-action="save" title="Guardar cambios (Ctrl+S)" disabled>Guardar</button>
      </div>
    </div>
    <div class="ce-replace" data-ce-replace hidden>
      <input type="text" data-ce-find placeholder="Buscar…" autocomplete="off" spellcheck="false" aria-label="Buscar en el editor" />
      <input type="text" data-ce-with placeholder="Reemplazar con…" autocomplete="off" spellcheck="false" aria-label="Texto de reemplazo" />
      <span class="ce-replace-count" data-ce-rcount>—</span>
      <button type="button" class="ce-btn" data-ce-r="prev" title="Anterior">↑</button>
      <button type="button" class="ce-btn" data-ce-r="next" title="Siguiente">↓</button>
      <button type="button" class="ce-btn" data-ce-r="one">Reemplazar</button>
      <button type="button" class="ce-btn" data-ce-r="all">Todo</button>
      <button type="button" class="ce-btn" data-ce-r="close" aria-label="Cerrar buscar y reemplazar">✕</button>
    </div>
    <div class="ce-body" data-ce-body>
      <div class="ce-editor-pane" data-ce-editor-pane>
        <div class="ce-gutter" data-ce-gutter aria-hidden="true"></div>
        <div class="ce-surface" data-ce-surface>
          <pre class="ce-highlight" data-ce-highlight aria-hidden="true"><code></code></pre>
          <textarea class="ce-input" data-ce-input spellcheck="false" autocomplete="off" autocapitalize="off" aria-label="Editor de texto"></textarea>
        </div>
      </div>
      <div class="ce-preview-pane reflow-reader" data-ce-preview hidden></div>
    </div>
  `;

  const q = (sel) => host.querySelector(sel);
  const langEl = q("[data-ce-lang]");
  const dirtyEl = q("[data-ce-dirty]");
  const modesEl = q("[data-ce-modes]");
  const saveBtn = q('[data-ce-action="save"]');
  const wrapBtn = q('[data-ce-action="wrap"]');
  const replaceBar = q("[data-ce-replace]");
  const findInput = q("[data-ce-find]");
  const withInput = q("[data-ce-with]");
  const rCountEl = q("[data-ce-rcount]");
  const bodyEl = q("[data-ce-body]");
  const editorPane = q("[data-ce-editor-pane]");
  const gutterEl = q("[data-ce-gutter]");
  const highlightEl = q("[data-ce-highlight]");
  const codeEl = highlightEl.querySelector("code");
  const textarea = q("[data-ce-input]");
  const previewEl = q("[data-ce-preview]");

  const isDirty = () => state.value !== state.savedValue;

  const updateDirtyUi = () => {
    const dirty = isDirty();
    dirtyEl.hidden = !dirty;
    saveBtn.disabled = !dirty;
    saveBtn.classList.toggle("is-dirty", dirty);
  };

  const renderGutter = () => {
    const count = Math.max(1, state.value.split("\n").length);
    let html = "";
    for (let i = 1; i <= count; i++) html += `<span>${i}</span>`;
    gutterEl.innerHTML = html;
  };

  const renderHighlight = () => {
    // Un salto de línea extra asegura que el <pre> tenga la misma altura si el texto acaba en \n.
    const highlighted = highlightCode(state.value, state.lang.id, state.searchRegex, state.searchActive);
    codeEl.innerHTML = `${highlighted}${state.value.endsWith("\n") ? "\n " : ""}`;
    renderGutter();
  };

  const renderPreview = () => {
    if (state.mode !== "split" && state.mode !== "preview" && state.mode !== "table") return;
    if (state.kind === "markdown") {
      previewEl.innerHTML = renderRichMarkdown(state.value);
      state.onPreviewRendered(previewEl);
    } else if (state.lang.id === "csv" || state.lang.id === "tsv") {
      previewEl.innerHTML = renderCsvTable(state.value, state.lang.id === "tsv" ? "\t" : ",");
    }
  };

  const schedulePreview = () => {
    clearTimeout(state.previewTimer);
    state.previewTimer = setTimeout(renderPreview, 130);
  };

  const emitCursor = () => {
    const pos = textarea.selectionStart || 0;
    const before = state.value.slice(0, pos);
    const lines = before.split("\n");
    const line = lines.length;
    const col = lines[lines.length - 1].length + 1;
    const totalLines = state.value.split("\n").length;
    state.onCursor({ line, col, lines: totalLines, chars: state.value.length, lang: state.lang.label, dirty: isDirty() });
  };

  const syncScroll = () => {
    highlightEl.scrollTop = textarea.scrollTop;
    highlightEl.scrollLeft = textarea.scrollLeft;
    gutterEl.scrollTop = textarea.scrollTop;
  };

  const updateModesUi = () => {
    let optionsList = [];
    if (state.kind === "markdown") {
      optionsList = [
        ["preview", "Lectura"],
        ["split", "Dividido"],
        ["code", "Código"],
      ];
    } else if (state.lang.id === "csv" || state.lang.id === "tsv") {
      optionsList = [
        ["table", "Tabla"],
        ["code", "Código"],
      ];
    }
    modesEl.hidden = !optionsList.length;
    modesEl.innerHTML = optionsList
      .map(([id, label]) => `<button type="button" role="radio" data-ce-mode="${id}" aria-checked="${state.mode === id}">${label}</button>`)
      .join("");
    const showEditor = state.mode === "code" || state.mode === "split";
    const showPreview = state.mode === "preview" || state.mode === "split" || state.mode === "table";
    editorPane.hidden = !showEditor;
    previewEl.hidden = !showPreview;
    bodyEl.dataset.mode = state.mode;
    bodyEl.classList.toggle("is-wrap", state.wrap);
    wrapBtn.setAttribute("aria-pressed", String(state.wrap));
    wrapBtn.hidden = !showEditor;
    q('[data-ce-action="replace"]').hidden = !showEditor;
    if (!showEditor) replaceBar.hidden = true;
    if (showPreview) renderPreview();
    if (showEditor) {
      renderHighlight();
      syncScroll();
    }
  };

  const setMode = (mode) => {
    state.mode = mode;
    updateModesUi();
    state.onModeChange(mode);
  };

  const updateReplaceSearch = () => {
    const raw = findInput.value;
    if (!raw) {
      state.searchRegex = null;
      state.searchActive = -1;
      rCountEl.textContent = "—";
      renderHighlight();
      return [];
    }
    const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    state.searchRegex = new RegExp(escaped, "gi");
    const ranges = findSearchRanges(state.value, state.searchRegex);
    if (!ranges.length) {
      state.searchActive = -1;
      rCountEl.textContent = "0";
    } else {
      if (state.searchActive < 0 || state.searchActive >= ranges.length) state.searchActive = 0;
      rCountEl.textContent = `${state.searchActive + 1} / ${ranges.length}`;
    }
    renderHighlight();
    return ranges;
  };

  const jumpToOffset = (offset, endOffset = offset) => {
    const line = state.value.slice(0, offset).split("\n").length;
    textarea.focus();
    textarea.setSelectionRange(offset, endOffset);
    const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 22;
    textarea.scrollTop = Math.max(0, (line - 5) * lineHeight);
    syncScroll();
    emitCursor();
  };

  const stepReplace = (dir) => {
    const ranges = updateReplaceSearch();
    if (!ranges.length) return;
    state.searchActive = (state.searchActive + dir + ranges.length) % ranges.length;
    rCountEl.textContent = `${state.searchActive + 1} / ${ranges.length}`;
    renderHighlight();
    const [start, end] = ranges[state.searchActive];
    jumpToOffset(start, end);
  };

  const applyValue = (nextValue, selectionStart = null, selectionEnd = null) => {
    state.value = nextValue;
    textarea.value = nextValue;
    if (selectionStart !== null) {
      textarea.setSelectionRange(selectionStart, selectionEnd ?? selectionStart);
    }
    renderHighlight();
    updateDirtyUi();
    schedulePreview();
    syncScroll();
    emitCursor();
    state.onChange(state.value);
  };

  textarea.addEventListener("input", () => {
    state.value = textarea.value;
    if (!replaceBar.hidden && findInput.value) updateReplaceSearch();
    else renderHighlight();
    updateDirtyUi();
    schedulePreview();
    syncScroll();
    emitCursor();
    state.onChange(state.value);
  });
  textarea.addEventListener("scroll", syncScroll);
  textarea.addEventListener("keyup", emitCursor);
  textarea.addEventListener("click", emitCursor);

  textarea.addEventListener("keydown", (event) => {
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === "s") {
      event.preventDefault();
      state.onSave(state.value);
      return;
    }
    if (mod && event.key.toLowerCase() === "h") {
      event.preventDefault();
      openReplace();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const val = state.value;
      if (event.shiftKey) {
        const lineStart = val.lastIndexOf("\n", start - 1) + 1;
        const selected = val.slice(lineStart, end);
        const unindented = selected.replace(/^(  |\t)/gm, "");
        const removedFirst = selected.match(/^(  |\t)/)?.[0].length || 0;
        const next = val.slice(0, lineStart) + unindented + val.slice(end);
        applyValue(next, Math.max(lineStart, start - removedFirst), lineStart + unindented.length);
      } else if (start !== end && val.slice(start, end).includes("\n")) {
        const lineStart = val.lastIndexOf("\n", start - 1) + 1;
        const selected = val.slice(lineStart, end);
        const indented = selected.replace(/^/gm, "  ");
        const next = val.slice(0, lineStart) + indented + val.slice(end);
        applyValue(next, start + 2, lineStart + indented.length);
      } else {
        const next = val.slice(0, start) + "  " + val.slice(end);
        applyValue(next, start + 2, start + 2);
      }
      return;
    }
    if (event.key === "Enter" && !mod && !event.altKey) {
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const val = state.value;
      const lineStart = val.lastIndexOf("\n", start - 1) + 1;
      const currentLine = val.slice(lineStart, start);
      const indent = currentLine.match(/^\s*/)?.[0] || "";
      const extra = /[:{]\s*$|\\begin\{[^}]+\}\s*$/.test(currentLine) ? "  " : "";
      event.preventDefault();
      const insertion = `\n${indent}${extra}`;
      const next = val.slice(0, start) + insertion + val.slice(end);
      applyValue(next, start + insertion.length, start + insertion.length);
    }
  });

  const openReplace = () => {
    if (state.mode !== "code" && state.mode !== "split") setMode("code");
    replaceBar.hidden = false;
    const sel = textarea.value.slice(textarea.selectionStart, textarea.selectionEnd);
    if (sel && !sel.includes("\n") && sel.length <= 80) findInput.value = sel;
    updateReplaceSearch();
    findInput.focus();
    findInput.select();
  };

  findInput.addEventListener("input", () => {
    state.searchActive = 0;
    updateReplaceSearch();
  });
  findInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      stepReplace(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      replaceBar.hidden = true;
      state.searchRegex = null;
      state.searchActive = -1;
      renderHighlight();
      textarea.focus();
    }
  });
  withInput.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      replaceBar.hidden = true;
      textarea.focus();
    }
  });

  host.addEventListener("click", (event) => {
    const modeBtn = event.target.closest("[data-ce-mode]");
    if (modeBtn) {
      setMode(modeBtn.dataset.ceMode);
      return;
    }
    const action = event.target.closest("[data-ce-action]")?.dataset.ceAction;
    if (action === "save") state.onSave(state.value);
    else if (action === "wrap") {
      state.wrap = !state.wrap;
      updateModesUi();
    } else if (action === "replace") {
      if (replaceBar.hidden) openReplace();
      else {
        replaceBar.hidden = true;
        state.searchRegex = null;
        state.searchActive = -1;
        renderHighlight();
      }
    }
    const rAct = event.target.closest("[data-ce-r]")?.dataset.ceR;
    if (!rAct) return;
    if (rAct === "close") {
      replaceBar.hidden = true;
      state.searchRegex = null;
      state.searchActive = -1;
      renderHighlight();
      textarea.focus();
    } else if (rAct === "prev") stepReplace(-1);
    else if (rAct === "next") stepReplace(1);
    else if (rAct === "one") {
      const ranges = updateReplaceSearch();
      if (!ranges.length) return;
      const idx = Math.max(0, state.searchActive);
      const [start, end] = ranges[idx];
      const replacement = withInput.value;
      const next = state.value.slice(0, start) + replacement + state.value.slice(end);
      applyValue(next, start + replacement.length, start + replacement.length);
      updateReplaceSearch();
    } else if (rAct === "all") {
      const ranges = updateReplaceSearch();
      if (!ranges.length) return;
      const replacement = withInput.value;
      const next = state.value.replace(state.searchRegex, () => replacement);
      applyValue(next, textarea.selectionStart, textarea.selectionStart);
      updateReplaceSearch();
    }
  });

  return {
    load({ value, name, kind = "code", mode = null }) {
      state.value = String(value ?? "");
      state.savedValue = state.value;
      state.kind = kind;
      state.lang = kind === "markdown" ? LANG_MAP.md : detectCodeLanguage(name);
      state.searchRegex = null;
      state.searchActive = -1;
      replaceBar.hidden = true;
      langEl.textContent = state.lang.label;
      textarea.value = state.value;
      textarea.scrollTop = 0;
      textarea.scrollLeft = 0;
      state.mode = mode || (kind === "markdown" ? "preview" : state.lang.id === "csv" || state.lang.id === "tsv" ? "table" : "code");
      updateDirtyUi();
      updateModesUi();
      emitCursor();
    },
    getValue: () => state.value,
    isDirty,
    markSaved(value = state.value) {
      state.savedValue = value;
      updateDirtyUi();
      emitCursor();
    },
    // Cambia el texto como si se hubiera escrito (queda «Sin guardar»).
    replaceValue(value) {
      applyValue(String(value ?? ""), Math.min(textarea.selectionStart, String(value ?? "").length));
    },
    refresh() {
      updateModesUi();
      emitCursor();
    },
    getMode: () => state.mode,
    setMode,
    openReplace,
    setSearch(regex, activeIndex = -1) {
      state.searchRegex = regex;
      state.searchActive = activeIndex;
      if (state.mode === "code" || state.mode === "split") {
        renderHighlight();
        if (regex && activeIndex >= 0) {
          const ranges = findSearchRanges(state.value, regex);
          if (ranges[activeIndex]) {
            const [start, end] = ranges[activeIndex];
            const line = state.value.slice(0, start).split("\n").length;
            const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 22;
            textarea.scrollTop = Math.max(0, (line - 6) * lineHeight);
            syncScroll();
            textarea.setSelectionRange(start, end);
          }
        }
      }
      return findSearchRanges(state.value, regex);
    },
    jumpToLine(line) {
      const target = Math.max(1, Number(line) || 1);
      if (state.mode === "preview" && state.kind === "markdown") {
        const el = previewEl.querySelector(`[data-md-line="${target}"]`);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "start" });
          return;
        }
      }
      if (state.mode !== "code" && state.mode !== "split") setMode("code");
      const lines = state.value.split("\n");
      let offset = 0;
      for (let i = 0; i < Math.min(target - 1, lines.length); i++) offset += lines[i].length + 1;
      jumpToOffset(offset, offset);
    },
    focus: () => textarea.focus(),
    destroy() {
      clearTimeout(state.previewTimer);
      host.replaceChildren();
    },
  };
}
