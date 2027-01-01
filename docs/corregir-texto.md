# Corregir texto del PDF

Con un PDF abierto, «Corregir texto» (menú «Vista», menú «⋯» o Ctrl+K) deja pulsar una línea, cambiarla y guardar el resultado como una **copia nueva**: «… (corregido).pdf». El original no se toca nunca.

## Piezas

| Archivo | Qué hace |
| --- | --- |
| `pdf-correct-core.js` | El motor, sin interfaz: lee los operadores de texto, los agrupa en líneas y reescribe solo los de la línea corregida. Usa pdf-lib. |
| `pdf-correct.js`, `pdf-correct.css` | Líneas sobre la página, ficha, barra, vista previa, comprobación y guardado. Se cargan al usarlo. |
| `tests/pdf-correct.test.mjs` | Piezas del motor que no necesitan pdf-lib. |
| `tests/e2e/correct.spec.mjs`, `tests/e2e/corregir/` | Pruebas en la app, con PDF propios que genera `generar.py`. |

Al cambiar cualquiera hay que subir su `?v=` (en quien lo carga y en `sw.js`) y `CACHE` en `sw.js`.

## Cómo se corrige

- **La unidad es la línea** (o el trozo de línea, si hay columnas o casillas). Los párrafos no se recolocan.
- El texto antiguo **sale del contenido**, no se tapa. Cada operador reescrito termina donde terminaba el original, así que lo que viene detrás no se mueve.
- Las letras que no cambian conservan su sitio y su separación. Las nuevas usan la fuente, el tamaño y el color de sus vecinas.
- Si a la fuente incrustada le falta una letra, se busca en otra copia de la misma fuente dentro del PDF y, si no, se escribe la palabra entera con la estándar más parecida (Helvetica, Times o Courier). La ficha lo dice **antes** de aplicar.
- La línea crece hacia donde está alineada (un importe a la derecha, un título centrado). Si no cabe, se ofrece reducir la letra, como mucho hasta el 80 %.
- Si la línea está en una cabecera o un sello compartido por varias páginas, solo cambia en la página corregida.
- Al guardar se borra también lo que podría conservar el texto antiguo: contenidos y versiones anteriores del archivo, miniaturas, datos privados del programa que lo creó y texto alternativo de la línea.

## Qué se comprueba antes de guardar

La copia se vuelve a abrir con pdf.js, que no tiene relación con quien la ha escrito, y solo se guarda si:

1. tiene las mismas páginas;
2. en las corregidas ya no está el texto antiguo y sí el nuevo;
3. dibujadas las dos versiones, no cambia nada fuera de las líneas corregidas.

Si algo falla, se explica y no se guarda nada. Si el texto antiguo sigue en las propiedades, el índice, las notas o los adjuntos del PDF, se avisa: esos sitios no se cambian.

## Qué no se puede corregir

Se avisa y no se permite:

- PDF protegidos, formularios XFA, archivos dañados y los de más de 150 MB;
- páginas escaneadas, aunque lleven texto reconocido (OCR);
- líneas en Type 3, en vertical o en escrituras como el árabe, el hebreo o el devanagari;
- líneas cuya fuente no dice qué letras son, no trae sus medidas o usa una codificación compuesta que no es Identity-H;
- líneas tapadas por una imagen, o usadas como recorte;
- borrar una línea entera.

Límites que conviene conocer:

- Un subrayado es un dibujo aparte y no cambia de largo (se avisa). La zona de un enlace tampoco se mueve.
- Un párrafo justificado puede quedar con esa línea algo más corta o más larga que las demás.
- Un PDF firmado pierde la firma en la copia. Se avisa al entrar.
- Las notas y lo rellenado en la app se quedan en el original.
