# Editor de documentos

Escribir desde cero en una hoja A4 y guardarlo como PDF. Funciona igual en la PWA y en la app de escritorio; solo cambia cómo se crea el PDF.

## Piezas

| Archivo | Qué hace |
| --- | --- |
| `doc-format.js` | Formato `.paperdoc`: escribir, leer, sanear, texto plano y portada. Lo carga siempre la app; es pequeño y no necesita el editor. |
| `doc-editor.js`, `doc-editor.css` | Hoja, barra, guardado automático y PDF. Se cargan al abrir el primer documento. |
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
