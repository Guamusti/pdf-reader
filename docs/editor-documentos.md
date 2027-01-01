# Editor de documentos

Escribir desde cero en una hoja A4 y guardarlo como PDF. Funciona igual en la PWA y en la app de escritorio; solo cambia cómo se crea el PDF.

## Piezas

| Archivo | Qué hace |
| --- | --- |
| `doc-format.js` | Formato `.paperdoc`: escribir, leer, sanear, texto plano y portada. Lo carga siempre la app; es pequeño y no necesita el editor. |
| `doc-editor.js`, `doc-editor.css` | Hoja, barra, guardado automático y PDF. Se cargan al abrir el primer documento. |
| `pdf-to-doc-ui.js` | «Editar como documento»: diálogo, avisos, progreso y notas propias. Se carga al usarlo. |
| `pdf-to-doc.js` | Conversor de PDF a documento. No toca la página ni el almacenamiento, salvo un lienzo para recortar imágenes; también funciona en Node. |
| `editor/` | Paquete **generado**: TipTap/ProseMirror y KaTeX con sus fuentes y `LICENCIAS.txt` (todo MIT). No se edita a mano. |
| `editor-src/` | Origen del paquete, con las versiones fijadas en `package-lock.json`. |
| `src-tauri/src/pdf.rs` | Comando `crear_pdf`: impresión de WebView2 a bytes. |

Para regenerar el paquete:

```bash
cd editor-src
npm ci
npm run build
```

Después hay que subir `?v=` de `editor/editor.js` y `editor/katex.css` en `doc-editor.js` y `sw.js`, el de `doc-editor.js` en `app.js` y `sw.js`, y `CACHE` en `sw.js`.

## Formato `.paperdoc`

JSON con `format`, `version`, `rev`, `savedAt`, `page`, `doc` (el árbol del editor) e `images` (en base64; en `doc` solo va su identificador). Al leerlo solo se aceptan los bloques, formatos y atributos conocidos, enlaces `http`, `https`, `mailto` y `tel`, e imágenes PNG, JPEG, GIF y WebP reconocidas por sus bytes. Una versión posterior a la que entiende la app se rechaza con un aviso, sin tocar el archivo.

## Guardado

- **Diario** (`meta` → `doc-draft:<id>`): el texto, un cuarto de segundo después de dejar de escribir y como mucho cada segundo.
- **Archivo completo** (`pdfs`): al parar 1,5 s, cada 8 s si se escribe sin parar, al insertar una imagen, al cambiar de documento y al ocultar la ventana.
- Al arrancar se incorpora el diario que haya quedado suelto. En un corte de luz se puede perder el último segundo.
- Un documento se edita en una sola ventana a la vez (Web Locks); en las demás se puede leer.

## Sincronización

El id de un documento no cambia al editarlo; cambia `rev`. Si solo ha cambiado en un dispositivo, viaja al otro. Si ha cambiado en los dos, se queda el más reciente y el otro se guarda como «… (copia en conflicto)». Editar gana a borrar. Las versiones de la app anteriores al editor no entienden estos archivos: hay que actualizar todos los dispositivos antes de sincronizar documentos.

## PDF

Se imprime una copia fija de la hoja (`#docPrint`) con las reglas de `doc-editor.css`: el texto es texto, los enlaces funcionan, las filas, imágenes y fórmulas no se parten y un título no se queda solo al final de la página. Una fila o una imagen más alta que una página sí se tiene que partir o reducir.

- **Escritorio**: `crear_pdf` devuelve los bytes a la página; no recibe rutas ni escribe archivos. Los comandos nativos están declarados en `build.rs` y permitidos uno a uno en `capabilities/default.json`.
- **PWA**: el navegador no deja crear el PDF sin su diálogo, así que se explican los pasos y después se añade el archivo con «Añadir el PDF guardado…». Los números de página necesitan Chrome o Edge 131 o posterior; Safari y Firefox los omiten.

El PDF y el documento se enlazan con las claves `paper.<documento>.pdf` y `paper.<pdf>.source`.

## Editar un PDF como documento

`editPdfAsDocument` (en `app.js`) abre una copia aparte del PDF con pdf.js y se la pasa a `editAsDocument`. El resultado pasa por `sanitizeDoc` y se guarda como un documento nuevo; el PDF solo se lee.

El conversor trabaja página a página: texto con su posición, imágenes y trazos → cabeceras repetidas → tablas con bordes, dibujos y fórmulas → columnas → títulos, listas y párrafos → unión de lo que sigue en la página siguiente. La regla es que **ante la duda, el texto se queda como texto**:

- Una cabecera, un pie o un número solo se quita si se repite en el mismo sitio de varias páginas y, si lleva un número, avanza con ellas.
- Una zona solo entra como imagen si tiene trazos y poco texto. Su texto va en la descripción de la imagen, y vuelve como texto si la imagen no se puede copiar.
- Una tabla solo es tabla si sus líneas (o sus huecos) lo dejan claro; si no, sus filas pasan como texto.
- Sin texto (escaneado) no se crea nada: se ofrece el OCR, y lo que ya se reconoció antes sirve.

El documento recuerda su PDF con `paper.<documento>.origin-pdf` y el PDF, su último documento con `paper.<pdf>.converted-doc`. Son claves distintas de `pdf` y `source` a propósito: «Guardar como PDF» sustituye el PDF enlazado con esas, y así nunca puede sustituir el original.

Al cambiar uno de los dos archivos hay que subir su `?v=` (`pdf-to-doc-ui.js` en `app.js` y `sw.js`; `pdf-to-doc.js` en `pdf-to-doc-ui.js` y `sw.js`) y `CACHE` en `sw.js`.

Pruebas: `tests/pdf-to-doc.test.mjs` (páginas inventadas) y `tests/e2e/convert.spec.mjs` (PDF de `convert-fixtures.mjs`, dentro de la app). Para medir otros PDF: `cd tests/e2e && node medir-conversion.mjs [--ver] archivo.pdf…`.
