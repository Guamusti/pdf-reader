// ---- «Editar como documento»: elegir páginas, avisos y progreso ----
// Se carga al usarlo. La app pasa lo que necesita en `app` (ver
// editPdfAsDocument en app.js); el conversor está en pdf-to-doc.js.
import { ConversionCancelledError, NoTextError, analyzePdf, convertPdfToDocument } from "./pdf-to-doc.js?v=1";

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const count = (n, one, many) => (n ? `${n.toLocaleString("es")} ${n === 1 ? one : many}` : "");
const list = (parts) => (parts.length > 1 ? `${parts.slice(0, -1).join(", ")} y ${parts.at(-1)}` : parts[0] || "");

// ---- Lo que el usuario ha añadido encima del PDF ----
// No está en el PDF: nunca se convierte ni se deja fuera sin decirlo.
export function userAdditions({ marks = [], pageNotes = {}, docNote = "", board = false, form = false }, pages) {
  const chosen = new Set(pages);
  const own = marks.filter((mark) => !String(mark.sourceId || "").startsWith("pdf:") && chosen.has(Number(mark.page)));
  const notes = Object.entries(pageNotes || {})
    .map(([page, note]) => ({ page: Number(page), text: String(note?.text ?? note ?? "").trim() }))
    .filter((note) => note.text && chosen.has(note.page));
  const texts = own.filter((mark) => mark.type === "text" && String(mark.text || "").trim());
  const noted = own.filter((mark) => mark.type !== "text" && String(mark.note || "").trim());
  const written = [
    ...texts.map((mark) => ({ page: Number(mark.page), label: "Texto añadido", text: mark.text })),
    ...noted.map((mark) => ({ page: Number(mark.page), label: "Nota", text: mark.text && mark.text !== mark.note ? `${mark.note} («${mark.text}»)` : mark.note })),
    ...notes.map((note) => ({ page: note.page, label: "Apunte", text: note.text })),
  ].sort((a, b) => a.page - b.page);
  if (docNote.trim()) written.unshift({ page: 0, label: "Nota del documento", text: docNote });
  const summary = list(
    [
      count(texts.length, "texto añadido", "textos añadidos"),
      count(noted.length, "nota", "notas"),
      count(own.length - texts.length - noted.length, "marca o dibujo", "marcas o dibujos"),
      count(notes.length, "página con apuntes", "páginas con apuntes"),
      docNote.trim() && "una nota del documento",
      board && "una pizarra",
      form && "datos escritos en el formulario",
    ].filter(Boolean),
  );
  return { summary, written };
}
export function additionBlocks(written) {
  if (!written.length) return [];
  const lines = (text) => String(text).trim().split(/\r?\n/).flatMap((line, index) => [...(index ? [{ type: "hardBreak" }] : []), ...(line ? [{ type: "text", text: line }] : [])]);
  return [
    { type: "horizontalRule" },
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Mis notas sobre el PDF" }] },
    ...written.map(({ page, label, text }) => ({ type: "paragraph", content: [{ type: "text", text: `${label}${page ? ` (página ${page})` : ""}: `, marks: [{ type: "bold" }] }, ...lines(text)] })),
  ];
}

// ---- Diálogos ----
function dialog(label, body, onClose) {
  document.querySelector(".p2d-dialog")?.remove();
  const node = document.createElement("div");
  node.className = "lib-dialog p2d-dialog";
  node.innerHTML = `<div class="lib-dialog-card" role="dialog" aria-modal="true" aria-label="${label}">${body}</div>`;
  const onKey = (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };
  window.addEventListener("keydown", onKey, true);
  document.body.append(node);
  return {
    node,
    find: (selector) => node.querySelector(selector),
    close() {
      window.removeEventListener("keydown", onKey, true);
      node.remove();
    },
  };
}

// Devuelve { action: "convert" | "ocr", pages, notes } o null si se cancela.
function askPlan({ title, pdf, app, additionsOf, getPageOcr }) {
  return new Promise((resolve) => {
    const total = pdf.numPages;
    const all = Array.from({ length: total }, (_, index) => index + 1);
    let pages = all;
    let analysis = null;
    let timer = 0;
    const finish = (plan) => {
      analysis?.abort();
      clearTimeout(timer);
      ui.close();
      resolve(plan);
    };
    const ui = dialog(
      "Editar como documento",
      `<strong>Editar como documento</strong>
      <p class="lib-dialog-text">Se crea un documento nuevo con el texto de «${escapeHtml(title)}». El PDF original no se toca.</p>
      ${total > 1 ? `<div class="p2d-pages" role="radiogroup" aria-label="Páginas">
        <label><input type="radio" name="p2dScope" value="all" checked><span>Todas las páginas (${total.toLocaleString("es")})</span></label>
        <label><input type="radio" name="p2dScope" value="some"><span>Solo algunas</span></label>
        <input type="text" name="p2dRange" value="${app.currentPage || 1}" placeholder="1-3, 7, 10-" aria-label="Páginas que quieres convertir" aria-describedby="p2dRangeError" autocomplete="off" hidden>
        <p class="p2d-error" id="p2dRangeError" role="alert" hidden></p>
      </div>` : ""}
      <div class="p2d-notices" aria-live="polite"></div>
      <div data-p2d-mine></div>
      <div class="lib-dialog-actions"><button type="button" data-p2d-cancel>Cancelar</button><button type="button" class="is-primary" data-p2d-go disabled>Convertir</button></div>`,
      () => finish(null),
    );
    const go = ui.find("[data-p2d-go]"), range = ui.find('[name="p2dRange"]'), error = ui.find(".p2d-error"), notices = ui.find(".p2d-notices"), mine = ui.find("[data-p2d-mine]");
    const show = (items) => (notices.innerHTML = items.map(({ level, code, text }) => `<p class="p2d-notice is-${level}" data-notice="${code}">${escapeHtml(text)}</p>`).join(""));
    const refresh = async () => {
      analysis?.abort();
      const { signal } = (analysis = new AbortController());
      go.disabled = true;
      go.textContent = "Convertir";
      go.dataset.action = "convert";
      pages = range?.hidden === false ? app.parsePageRange(range.value, total) : all;
      if (error) {
        error.hidden = Boolean(pages);
        error.textContent = pages ? "" : `Escribe páginas de 1 a ${total}. Por ejemplo: 1-3, 7`;
      }
      if (!pages) return show([]);
      const keep = mine.querySelector("input")?.checked;
      const { summary, written } = additionsOf(pages);
      mine.innerHTML = summary
        ? `<p class="p2d-notice is-warn" data-notice="mine">Has añadido a este PDF ${escapeHtml(summary)}. Se quedan en el PDF y no pasan al documento${written.length ? ", salvo que lo marques aquí" : ""}.</p>${written.length ? `<label class="p2d-check"><input type="checkbox" name="p2dNotes"${keep ? " checked" : ""}><span>Copiar mis notas y textos al final del documento</span></label>` : ""}`
        : "";
      show([{ level: "info", code: "wait", text: "Mirando cómo es el PDF…" }]);
      try {
        const found = await analyzePdf(pdf, pages, { signal, getPageOcr });
        if (signal.aborted) return;
        show(found.notices.length ? found.notices : [{ level: "info", code: "simple", text: "Pasarán el texto, los títulos, las listas, los enlaces y las imágenes. Los márgenes y el tipo de letra serán los de la hoja del editor." }]);
        if (found.scanned) {
          go.dataset.action = "ocr";
          go.textContent = "Reconocer texto (OCR)";
        }
      } catch (problem) {
        if (signal.aborted || problem instanceof ConversionCancelledError) return;
        console.warn("No se pudo mirar el PDF antes de convertirlo", problem);
        show([{ level: "warn", code: "unknown", text: "No se ha podido comprobar cómo es este PDF. Puedes convertirlo, pero revisa el resultado." }]);
      }
      go.disabled = false;
      if (!ui.node.contains(document.activeElement) || document.activeElement === document.body) go.focus();
    };
    ui.node.addEventListener("change", (event) => {
      if (event.target.name !== "p2dScope") return;
      range.hidden = event.target.value !== "some";
      if (!range.hidden) range.select();
      refresh();
    });
    range?.addEventListener("input", () => {
      go.disabled = true;
      clearTimeout(timer);
      timer = setTimeout(refresh, 250);
    });
    range?.addEventListener("keydown", (event) => event.key === "Enter" && !go.disabled && go.click());
    ui.node.addEventListener("click", (event) => {
      if (event.target === ui.node || event.target.closest("[data-p2d-cancel]")) finish(null);
      else if (event.target.closest("[data-p2d-go]") && pages) finish({ action: go.dataset.action, pages, all: pages === all, notes: Boolean(mine.querySelector("input")?.checked) });
    });
    refresh();
  });
}

export async function editAsDocument(record, app) {
  const { toast } = app;
  const title = app.title(record);
  const getPageOcr = (number) => app.pageOcr(number, record.id);
  const additionsOf = (pages) => userAdditions(app.additions(record.id), pages);
  let pdf = null;
  let ui = null;
  try {
    // Se abre una copia aparte: el visor sigue con la suya y cancelar la suelta.
    app.loader(true, "Abriendo el PDF…", title);
    try {
      pdf = await app.openPdf(record);
    } finally {
      app.loader(false);
    }
    const plan = await askPlan({ title, pdf, app, additionsOf, getPageOcr });
    if (!plan) return null;
    if (plan.action === "ocr") return void (await app.recognize(record.id, plan.all ? "all" : plan.pages));

    const control = new AbortController();
    ui = dialog(
      "Convirtiendo el PDF",
      `<strong>Convirtiendo a documento…</strong>
      <div class="p2d-bar" role="progressbar" aria-label="Progreso" aria-valuemin="0" aria-valuemax="100"><i></i></div>
      <p class="lib-dialog-text" data-p2d-status>Preparando…</p>
      <div class="lib-dialog-actions"><button type="button" data-p2d-abort>Cancelar</button></div>`,
      () => control.abort(),
    );
    ui.find("[data-p2d-abort]").addEventListener("click", () => control.abort());
    ui.find("[data-p2d-abort]").focus();
    const bar = ui.find(".p2d-bar");
    const result = await convertPdfToDocument(pdf, plan.pages, {
      signal: control.signal,
      getPageOcr,
      extra: plan.notes ? additionBlocks(additionsOf(plan.pages).written) : [],
      onProgress({ part, message }) {
        ui.find("[data-p2d-status]").textContent = message;
        bar.setAttribute("aria-valuenow", String(Math.round(part * 100)));
        bar.firstElementChild.style.width = `${part * 100}%`;
      },
    });
    if (control.signal.aborted) throw new ConversionCancelledError();
    const id = await app.save(record, result);
    ui.close();
    await app.open(id);
    const lost = result.stats.lostImages;
    const trimmed = result.stats.dropped.length ? ". Se han quitado las cabeceras, pies o números que se repetían" : "";
    toast(lost ? `Documento creado, pero ${count(lost, "imagen no se ha podido copiar", "imágenes no se han podido copiar")}` : `Documento creado. El PDF original sigue igual${trimmed}`, 6000, { label: "Ver el PDF", run: () => app.open(record.id) });
    return id;
  } catch (error) {
    if (error instanceof ConversionCancelledError) toast("Conversión cancelada: no se ha creado nada");
    else if (error instanceof NoTextError) toast("Este PDF no tiene texto que se pueda editar: reconoce antes el texto (OCR)", 5000);
    else throw error;
    return null;
  } finally {
    ui?.close();
    pdf?.destroy().catch(() => {});
  }
}
