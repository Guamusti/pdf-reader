// Genera ../editor/: editor.js (TipTap y KaTeX en un módulo), katex.css con sus
// fuentes y las licencias. Reproducible: versiones fijadas en package-lock.json.
//   cd editor-src && npm ci && npm run build
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const out = path.join(here, "..", "editor");
const modules = path.join(here, "node_modules");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, "fonts"), { recursive: true });

const result = await build({
  entryPoints: [path.join(here, "src/index.js")],
  absWorkingDir: here,
  bundle: true,
  minify: true,
  format: "esm",
  target: ["es2022", "safari16"],
  legalComments: "none",
  charset: "utf8",
  metafile: true,
  banner: { js: "/* Editor de documentos de Paper Reader. Generado desde editor-src/: no editar a mano. Licencias en LICENCIAS.txt */" },
  outfile: path.join(out, "editor.js"),
});

// KaTeX: solo las fuentes woff2, que entienden todos los navegadores admitidos.
const katex = path.join(modules, "katex", "dist");
const css = fs.readFileSync(path.join(katex, "katex.min.css"), "utf8").replace(/,url\([^)]+\.(?:woff|ttf)\) format\("[^"]+"\)/g, "");
if (/\.(woff|ttf)\)/.test(css)) throw new Error("katex.css sigue citando fuentes que no se copian");
fs.writeFileSync(path.join(out, "katex.css"), css);
for (const file of fs.readdirSync(path.join(katex, "fonts")).sort()) if (file.endsWith(".woff2")) fs.copyFileSync(path.join(katex, "fonts", file), path.join(out, "fonts", file));

// Licencias de cada paquete que acaba dentro del archivo.
const packages = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
  const match = input.replaceAll("\\", "/").match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
  if (match) packages.add(match[1]);
}
const texts = new Map();
for (const name of [...packages].sort()) {
  const dir = path.join(modules, name);
  const info = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  if (!/^(MIT|ISC|BSD-[23]-Clause|Apache-2\.0|0BSD)$/.test(info.license)) throw new Error(`Licencia no permisiva: ${name} (${info.license})`);
  const file = fs.readdirSync(dir).find((entry) => /^licen[cs]e/i.test(entry));
  const text = file ? fs.readFileSync(path.join(dir, file), "utf8").trim().replace(/\r\n/g, "\n") : `(El paquete no trae el texto; declara la licencia ${info.license}.)`;
  if (!texts.has(text)) texts.set(text, []);
  texts.get(text).push(`${name} ${info.version} (${info.license})`);
}
const line = "=".repeat(72);
fs.writeFileSync(
  path.join(out, "LICENCIAS.txt"),
  `Software de terceros incluido en editor.js, katex.css y fonts/\n\n${[...texts].map(([text, names]) => `${line}\n${names.join("\n")}\n${line}\n\n${text}\n`).join("\n")}`,
);
const size = (file) => `${Math.round(fs.statSync(path.join(out, file)).size / 1024)} KB`;
console.log(`editor.js ${size("editor.js")} · ${packages.size} paquetes · ${fs.readdirSync(path.join(out, "fonts")).length} fuentes`);
