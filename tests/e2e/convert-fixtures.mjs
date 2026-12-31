// Generador de PDFs de prueba para la conversión de documentos.
// Crea 9 documentos sintéticos (HTML→PDF con Playwright Chromium y pdf-lib)
// que cubren columnas, listas, tablas, imágenes, cabeceras repetidas,
// escaneos sin capa de texto, gráficos/fórmulas complejas y extensión larga.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export const CONVERT_FIXTURES = {
  unaColumna: {
    archivo: "conv-una-columna.pdf",
    descripcion:
      "Documento de 2 páginas en una columna con jerarquía H1/H2/H3, estilos, enlaces, tildes, guiones al final de línea y un párrafo partido entre las dos páginas.",
    paginas: 2,
    titulos: [
      { nivel: 1, texto: "Guía práctica de conversión documental" },
      { nivel: 2, texto: "Caracteres del español y estilos tipográficos" },
      { nivel: 3, texto: "Enlaces clicables y palabras partidas" },
      { nivel: 2, texto: "Continuidad del texto entre páginas" },
      { nivel: 3, texto: "Notas finales de comprobación" },
    ],
    frasesClave: [
      "Guía práctica de conversión documental",
      "árbol, canción, pingüino, España, ¿cómo estás?, ¡niño!",
      "texto destacado en negrita",
      "énfasis en cursiva",
      "https://ejemplo.com/guia",
      "contacto@ejemplo.com",
      "documentación",
      "automático",
      "Este párrafo comienza en la parte inferior de la primera página",
      "continúa sin interrupción al principio de la segunda página",
      "Con este bloque final comprobamos el cierre limpio del documento.",
    ],
    palabrasConGuion: [
      { cortada: ["docu-", "mentación"], unida: "documentación" },
      { cortada: ["auto-", "mático"], unida: "automático" },
    ],
    enlaces: ["https://ejemplo.com/guia", "mailto:contacto@ejemplo.com"],
    parrafoPartido: {
      inicioPagina1: "Este párrafo comienza en la parte inferior de la primera página",
      continuacionPagina2: "continúa sin interrupción al principio de la segunda página",
    },
    cabecerasRepetidas: [],
    piesRepetidos: [],
  },
  dosColumnas: {
    archivo: "conv-dos-columnas.pdf",
    descripcion:
      "Documento de 2 páginas con título y subtítulo a ancho completo y texto en dos columnas claramente numeradas para validar el orden de lectura izquierda→derecha.",
    paginas: 2,
    frasesClave: [
      "Análisis editorial a dos columnas",
      "Estudio de maquetación comparada con bloques independientes",
      "Columna izquierda uno:",
      "Columna izquierda dos:",
      "Columna derecha uno:",
      "Columna derecha dos:",
      "Columna izquierda tres:",
      "Columna izquierda cuatro:",
      "Columna derecha tres:",
      "Columna derecha cuatro:",
    ],
    palabrasConGuion: [{ cortada: ["comu-", "nicación"], unida: "comunicación" }],
    cabecerasRepetidas: [],
    piesRepetidos: [],
  },
  listas: {
    archivo: "conv-listas.pdf",
    descripcion:
      "Documento de 1 página con lista de viñetas (elemento largo multilínea y sublista anidada) y lista numerada de 4 elementos.",
    paginas: 1,
    frasesClave: [
      "Organización de tareas y procedimientos",
      "Este documento reúne una lista con viñetas",
      "Preparación inicial del entorno de trabajo",
      "Revisión minuciosa de la documentación técnica del proyecto",
      "Subpunto sobre validación tipográfica y tildes",
      "Subpunto sobre comprobación de márgenes y sangrías",
      "Recopilar los archivos fuente del repositorio",
      "Ejecutar la conversión completa a texto estructurado",
      "Verificar encabezados, viñetas y numeración",
      "Exportar el resultado definitivo para publicación",
      "Con estos pasos queda concluida la comprobación de listas",
    ],
    cabecerasRepetidas: [],
    piesRepetidos: [],
  },
  tabla: {
    archivo: "conv-tabla.pdf",
    descripcion:
      "Documento de 1 página con tabla delimitada con bordes, cabecera sombreada en negrita y 4 columnas × 5 filas de datos variados.",
    paginas: 1,
    tabla: {
      columnas: 4,
      filasDatos: 5,
      cabeceras: ["Región", "Unidades", "Facturación", "Variación"],
    },
    frasesClave: [
      "Resumen trimestral de indicadores",
      "A continuación se presenta el desglose operativo por territorio",
      "Región",
      "Unidades",
      "Facturación",
      "Variación",
      "Andalucía",
      "Cataluña",
      "Galicia",
      "País Vasco",
      "Aragón",
      "Las cifras consolidadas confirman la tendencia positiva del ejercicio",
    ],
    cabecerasRepetidas: [],
    piesRepetidos: [],
  },
  imagenes: {
    archivo: "conv-imagenes.pdf",
    descripcion:
      "Documento de 1 página con dos imágenes PNG a color embebidas intercaladas entre párrafos.",
    paginas: 1,
    imagenesEsperadas: 2,
    frasesClave: [
      "Catálogo visual de ilustraciones embebidas",
      "El primer párrafo introduce una composición cromática",
      "Entre ambas ilustraciones aparece este párrafo intermedio",
      "El documento concluye tras la segunda imagen con este cierre.",
    ],
    cabecerasRepetidas: [],
    piesRepetidos: [],
  },
  cabeceraRepetida: {
    archivo: "conv-cabecera-repetida.pdf",
    descripcion:
      "Documento de 4 páginas con cabecera y pie fijos repetidos en todas las páginas, título H1 único en la primera página y contenido distinto en cada hoja.",
    paginas: 4,
    tituloUnico: "Memoria general del ejercicio",
    frasesClave: [
      "Memoria general del ejercicio",
      "1. Contexto y objetivos estratégicos",
      "2. Metodología y criterios de evaluación",
      "3. Resultados cuantitativos obtenidos",
      "4. Conclusiones y líneas futuras",
    ],
    cabecerasRepetidas: ["Informe Técnico Anual 2026"],
    piesRepetidos: [
      "Confidencial — Página 1 de 4",
      "Confidencial — Página 2 de 4",
      "Confidencial — Página 3 de 4",
      "Confidencial — Página 4 de 4",
    ],
    patronPieRepetido: /^Confidencial — Página \d+ de 4$/,
  },
  escaneado: {
    archivo: "conv-escaneado.pdf",
    descripcion:
      "Documento de 2 páginas formado únicamente por imágenes JPEG rasterizadas sin capa de texto.",
    paginas: 2,
    escaneado: true,
    frasesClave: [],
    cabecerasRepetidas: [],
    piesRepetidos: [],
  },
  complejo: {
    archivo: "conv-complejo.pdf",
    descripcion:
      "Documento de 1 página con diagrama vectorial SVG (cajas, flechas curvas, círculos y gráfico de barras) y fórmula matemática multinivel.",
    paginas: 1,
    complejo: true,
    frasesClave: [
      "Arquitectura de procesado y formulación analítica",
      "El diagrama siguiente ilustra un flujo vectorial de tres etapas",
      "Este párrafo final confirma la recuperación del texto normal",
    ],
    cabecerasRepetidas: [],
    piesRepetidos: [],
  },
  doscientasPaginas: {
    archivo: "conv-200-paginas.pdf",
    descripcion:
      "Documento extenso de 200 páginas generado con pdf-lib, cabecera repetida, pie numérico 1..200 y títulos de capítulo cada 20 páginas.",
    paginas: 200,
    capitulos: 10,
    cadaCuantasPaginasCapitulo: 20,
    frasesClave: [
      "Capítulo 1: Fundamentos de arquitectura documental",
      "Capítulo 5: Gestión de tablas y listas complejas",
      "Capítulo 10: Validación final y rendimiento",
    ],
    cabecerasRepetidas: ["Manual Extenso de Referencia"],
    piesRepetidos: ["1", "2", "200"],
    patronPieRepetido: /^\d+$/,
  },
};

const ESTILO_BASE = `
  @page { size: A4; margin: 22mm 20mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: "Liberation Serif", Georgia, "Times New Roman", serif;
    font-size: 11pt;
    line-height: 1.48;
    color: #1a1a1a;
  }
  h1 { font-size: 22pt; line-height: 1.2; margin: 0 0 12pt; color: #111827; }
  h2 { font-size: 16pt; line-height: 1.25; margin: 16pt 0 8pt; color: #1f2937; }
  h3 { font-size: 13pt; line-height: 1.3; margin: 12pt 0 6pt; color: #374151; }
  p { margin: 0 0 10pt; text-align: left; }
  a { color: #1d4ed8; text-decoration: underline; }
`;

const HTML_UNA_COLUMNA = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<style>
  ${ESTILO_BASE}
  p { orphans: 2; widows: 2; }
  .bloque-guiones { width: 420pt; }
</style>
</head>
<body>
  <h1>Guía práctica de conversión documental</h1>
  <p>Este documento sirve para verificar la extracción fiel de texto en una sola columna, respetando la jerarquía de títulos, los estilos en línea, los enlaces y la continuidad de los párrafos cuando saltan de una hoja a la siguiente.</p>

  <h2>Caracteres del español y estilos tipográficos</h2>
  <p>La codificación debe conservar sin alteraciones todas las tildes, eñes, diéresis y signos de apertura o cierre propios del idioma: árbol, canción, pingüino, España, ¿cómo estás?, ¡niño! También se emplea <strong>texto destacado en negrita</strong> junto con <em>énfasis en cursiva</em> dentro de la misma oración para comprobar los cambios de fuente.</p>
  <p>Una maquetación limpia mantiene proporciones estables entre el cuerpo de lectura y los encabezados de distinto nivel. En documentos académicos y manuales técnicos resulta habitual combinar explicaciones detalladas con ejemplos breves que facilitan la revisión visual del resultado convertido.</p>
  <p>Cuando se analizan varias secciones consecutivas conviene disponer de suficiente densidad textual en la primera página. De este modo la tipografía natural ocupa casi toda la caja de impresión y permite probar saltos de página reales sin cortes artificiales en mitad de un enunciado.</p>

  <h3>Enlaces clicables y palabras partidas</h3>
  <p>Para consultar la referencia en línea se puede visitar la página oficial en <a href="https://ejemplo.com/guia">https://ejemplo.com/guia</a> o escribir directamente al correo de soporte <a href="mailto:contacto@ejemplo.com">contacto@ejemplo.com</a> indicando el número de versión.</p>
  <p class="bloque-guiones">El motor de lectura analiza toda la docu-<br>mentación disponible y aplica un reensamblado auto-<br>mático de las palabras cortadas al final de cada renglón.</p>
  <p>Además del tratamiento de guiones de partición, es imprescindible mantener separados los términos compuestos que llevan guion propio en mitad de una línea, como teórico-práctico o físico-químico, para no distorsionar el vocabulario original del texto.</p>

  <h2>Continuidad del texto entre páginas</h2>
  <p>Antes del salto hacia la segunda hoja incluimos un párrafo de contexto sobre edición digital, revisión ortográfica, normalización Unicode, conservación de estilos tipográficos y reconstrucción de bloques de texto en archivos procedentes de distintos programas de maquetación, composición editorial, impresión profesional y publicación electrónica en entornos académicos y administrativos.</p>
  <p>Este párrafo comienza en la parte inferior de la primera página sin punto final en su última línea visible, describiendo con claridad cómo un lector humano avanza por una oración extensa mientras pasa la hoja sin percibir ruptura semántica ni tipográfica, y continúa sin interrupción al principio de la segunda página para comprobar que el conversor une ambos fragmentos en un único bloque coherente que mantiene intacta la estructura argumental del discurso original.</p>
  <p>Una vez completada la transición a la segunda hoja, conviene incluir otro bloque independiente que demuestre que el siguiente párrafo sí se mantiene separado del anterior. Así se verifica que la unión entre páginas no fusiona párrafos distintos por exceso.</p>
  <h3>Notas finales de comprobación</h3>
  <p>Con este bloque final comprobamos el cierre limpio del documento. Todos los caracteres especiales, los estilos tipográficos y los enlaces deben seguir presentes y legibles tras la conversión.</p>
</body>
</html>`;

const HTML_DOS_COLUMNAS = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<style>
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: "Liberation Serif", Georgia, "Times New Roman", serif;
    font-size: 10.5pt;
    line-height: 1.45;
    color: #1a1a1a;
  }
  .pg {
    width: 210mm;
    height: 296mm;
    padding: 18mm 18mm;
    page-break-after: always;
    overflow: hidden;
  }
  .pg:last-child { page-break-after: auto; }
  .cabecera-titulo {
    border-bottom: 1.5pt solid #1f2937;
    padding-bottom: 10pt;
    margin-bottom: 16pt;
  }
  h1 { font-size: 21pt; margin: 0 0 6pt; color: #111827; }
  .subtitulo { font-size: 12.5pt; color: #4b5563; margin: 0; }
  .cols {
    display: flex;
    gap: 12mm;
    align-items: flex-start;
  }
  .col { flex: 1; }
  .col h2 { font-size: 13pt; margin: 0 0 8pt; color: #1f2937; }
  .col p { margin: 0 0 11pt; }
</style>
</head>
<body>
  <section class="pg">
    <div class="cabecera-titulo">
      <h1>Análisis editorial a dos columnas</h1>
      <p class="subtitulo">Estudio de maquetación comparada con bloques independientes en español</p>
    </div>
    <div class="cols">
      <div class="col">
        <h2>Primera columna (página 1)</h2>
        <p><strong>Columna izquierda uno:</strong> En las publicaciones académicas y revistas técnicas de España es frecuente distribuir la prosa en dos columnas paralelas para acortar la longitud de línea y facilitar el barrido visual durante la lectura prolongada.</p>
        <p><strong>Columna izquierda dos:</strong> Este segundo párrafo de la columna izquierda incluye una palabra cortada con guion sobre comu-<br>nicación científica, además de tildes y eñes como diseño, año, investigación y solución.</p>
      </div>
      <div class="col">
        <h2>Segunda columna (página 1)</h2>
        <p><strong>Columna derecha uno:</strong> Solo después de terminar todos los párrafos situados a la izquierda debe comenzar la lectura de esta columna derecha, conservando el orden lógico previsto por la maquetación original.</p>
        <p><strong>Columna derecha dos:</strong> El cierre de la columna derecha en la primera página agrupa conclusiones parciales sobre legibilidad, separación entre canales verticales y alineación de márgenes.</p>
      </div>
    </div>
  </section>
  <section class="pg">
    <div class="cols">
      <div class="col">
        <h2>Primera columna (página 2)</h2>
        <p><strong>Columna izquierda tres:</strong> Al iniciar la segunda hoja vuelve a aplicarse la misma regla de lectura secuencial: primero se recorre por completo la columna izquierda desde su borde superior hasta el final.</p>
        <p><strong>Columna izquierda cuatro:</strong> Aquí añadimos notas complementarias sobre catálogos bibliográficos, reseñas históricas y ediciones críticas publicadas en español durante el último decenio.</p>
      </div>
      <div class="col">
        <h2>Segunda columna (página 2)</h2>
        <p><strong>Columna derecha tres:</strong> Una vez completada la mitad izquierda de la segunda hoja, el lector pasa a la columna derecha para revisar los resultados finales y las recomendaciones prácticas.</p>
        <p><strong>Columna derecha cuatro:</strong> Con este último párrafo concluye el documento a dos columnas, verificando que ningún fragmento de la derecha se intercala con los bloques de la izquierda.</p>
      </div>
    </div>
  </section>
</body>
</html>`;

const HTML_LISTAS = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<style>
  ${ESTILO_BASE}
  ul, ol { margin: 8pt 0 14pt; padding-left: 22pt; }
  li { margin-bottom: 6pt; }
  ul ul { margin-top: 6pt; margin-bottom: 4pt; }
</style>
</head>
<body>
  <h1>Organización de tareas y procedimientos</h1>
  <p>Este documento reúne una lista con viñetas —incluyendo un elemento extenso de varias líneas y una sublista anidada— junto con una lista numerada de cuatro pasos ordenados.</p>

  <h2>Lista de comprobación con viñetas</h2>
  <ul>
    <li>Preparación inicial del entorno de trabajo y revisión de permisos locales.</li>
    <li>Revisión minuciosa de la documentación técnica del proyecto para asegurar que todos los términos en español, las referencias cruzadas, las notas aclaratorias y los ejemplos prácticos quedan descritos con total precisión antes de iniciar la validación automática.</li>
    <li>Control de calidad por áreas específicas:
      <ul>
        <li>Subpunto sobre validación tipográfica y tildes en títulos y cuerpo.</li>
        <li>Subpunto sobre comprobación de márgenes y sangrías coherentes.</li>
      </ul>
    </li>
    <li>Archivo ordenado de las evidencias generadas durante la revisión.</li>
  </ul>

  <h2>Secuencia numerada de ejecución</h2>
  <ol>
    <li>Recopilar los archivos fuente del repositorio y verificar su integridad.</li>
    <li>Ejecutar la conversión completa a texto estructurado sin pérdida de formato.</li>
    <li>Verificar encabezados, viñetas y numeración en la salida resultante.</li>
    <li>Exportar el resultado definitivo para publicación y archivo histórico.</li>
  </ol>

  <p>Con estos pasos queda concluida la comprobación de listas simples, anidadas y numeradas en una sola página.</p>
</body>
</html>`;

const HTML_TABLA = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<style>
  ${ESTILO_BASE}
  table {
    width: 100%;
    border-collapse: collapse;
    border: 1px solid #333;
    margin: 14pt 0 16pt;
    font-size: 10.5pt;
  }
  th, td {
    border: 1px solid #333;
    padding: 7pt 9pt;
    text-align: left;
  }
  thead th {
    background-color: #eef0f4;
    font-weight: 700;
    color: #111827;
  }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }
</style>
</head>
<body>
  <h1>Resumen trimestral de indicadores</h1>
  <p>A continuación se presenta el desglose operativo por territorio correspondiente al cierre del segundo trimestre, incluyendo volumen de unidades, facturación en euros y variación interanual.</p>

  <table>
    <thead>
      <tr>
        <th>Región</th>
        <th class="num">Unidades</th>
        <th class="num">Facturación</th>
        <th class="num">Variación</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td>Andalucía</td>
        <td class="num">1.420</td>
        <td class="num">84.500 €</td>
        <td class="num">+12,4 %</td>
      </tr>
      <tr>
        <td>Cataluña</td>
        <td class="num">1.985</td>
        <td class="num">126.340 €</td>
        <td class="num">+8,7 %</td>
      </tr>
      <tr>
        <td>Galicia</td>
        <td class="num">875</td>
        <td class="num">51.920 €</td>
        <td class="num">+5,1 %</td>
      </tr>
      <tr>
        <td>País Vasco</td>
        <td class="num">1.110</td>
        <td class="num">73.800 €</td>
        <td class="num">-1,8 %</td>
      </tr>
      <tr>
        <td>Aragón</td>
        <td class="num">640</td>
        <td class="num">39.410 €</td>
        <td class="num">+14,2 %</td>
      </tr>
    </tbody>
  </table>

  <p>Las cifras consolidadas confirman la tendencia positiva del ejercicio y permiten contrastar con claridad el comportamiento de cada zona geográfica.</p>
</body>
</html>`;

function buildHtmlImagenes(img1, img2) {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<style>
  ${ESTILO_BASE}
  figure { margin: 14pt 0; text-align: center; }
  img { display: block; margin: 0 auto; border: 1px solid #cbd5e1; }
  figcaption { font-size: 9.5pt; color: #475569; margin-top: 5pt; }
</style>
</head>
<body>
  <h1>Catálogo visual de ilustraciones embebidas</h1>
  <p>El primer párrafo introduce una composición cromática generada en formato PNG a color, pensada para comprobar que el conversor detecta y conserva imágenes rasterizadas dentro del flujo del documento.</p>

  <figure>
    <img src="${img1}" width="360" height="200" alt="Composición cromática principal">
    <figcaption>Figura 1. Composición cromática principal (360 × 200 px).</figcaption>
  </figure>

  <p>Entre ambas ilustraciones aparece este párrafo intermedio que verifica la correcta separación vertical entre bloques gráficos y texto corrido sin superposiciones ni omisiones.</p>

  <figure>
    <img src="${img2}" width="220" height="140" alt="Muestra gráfica secundaria">
    <figcaption>Figura 2. Muestra gráfica secundaria (220 × 140 px).</figcaption>
  </figure>

  <p>El documento concluye tras la segunda imagen con este cierre. Ambas figuras deben quedar referenciadas en su posición relativa dentro de la página.</p>
</body>
</html>`;
}

function buildHtmlCabeceraRepetida() {
  const secciones = [
    {
      tituloH1: "Memoria general del ejercicio",
      subtitulo: "1. Contexto y objetivos estratégicos",
      parrafos: [
        "Durante el ejercicio 2026 se consolidaron los procesos de digitalización interna y mejora de la calidad editorial en todas las áreas técnicas de la organización.",
        "Este primer apartado expone los objetivos prioritarios definidos al inicio del año, haciendo especial hincapié en la accesibilidad, la fidelidad tipográfica y la conservación documental.",
        "La presencia de encabezados y pies idénticos en las cuatro hojas permite evaluar si el motor de conversión elimina los elementos repetitivos sin alterar el título principal de esta primera página.",
      ],
    },
    {
      subtitulo: "2. Metodología y criterios de evaluación",
      parrafos: [
        "La evaluación se realizó sobre una batería representativa de informes técnicos, artículos científicos y manuales administrativos escritos en español.",
        "Cada muestra se examinó atendiendo a la precisión del orden de lectura, la integridad de las tildes y la detección automática de bandas repetidas en los márgenes superior e inferior.",
        "Los criterios acordados garantizan que los resultados sean reproducibles en distintos sistemas operativos y navegadores modernos.",
      ],
    },
    {
      subtitulo: "3. Resultados cuantitativos obtenidos",
      parrafos: [
        "El análisis comparativo mostró una reducción sustancial de ruido estructural cuando se filtran automáticamente las cabeceras corrientes y la numeración de página.",
        "Asimismo, la recuperación de subtítulos de segundo nivel mantuvo una tasa de acierto superior al noventa y ocho por ciento en los documentos extensos revisados.",
        "Las incidencias residuales se concentraron en páginas con tablas muy densas y notas marginales de pequeño tamaño.",
      ],
    },
    {
      subtitulo: "4. Conclusiones y líneas futuras",
      parrafos: [
        "Las pruebas confirman la viabilidad del flujo propuesto para convertir documentos corporativos y técnicos manteniendo una estructura limpia y fácil de leer.",
        "Como siguiente paso se planifica ampliar la cobertura de gráficos vectoriales complejos, ecuaciones matemáticas y anexos con múltiples columnas.",
        "Con este cierre finaliza la memoria correspondiente a las cuatro páginas del informe.",
      ],
    },
  ];

  const paginasHtml = secciones
    .map(
      (sec, idx) => `
    <section class="pg">
      <header class="hdr">Informe Técnico Anual 2026</header>
      <main class="contenido">
        ${sec.tituloH1 ? `<h1>${sec.tituloH1}</h1>` : ""}
        <h2>${sec.subtitulo}</h2>
        ${sec.parrafos.map((p) => `<p>${p}</p>`).join("\n")}
      </main>
      <footer class="ftr">Confidencial — Página ${idx + 1} de 4</footer>
    </section>`,
    )
    .join("\n");

  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<style>
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: "Liberation Serif", Georgia, "Times New Roman", serif;
    font-size: 11pt;
    line-height: 1.5;
    color: #1a1a1a;
  }
  .pg {
    width: 210mm;
    height: 296mm;
    padding: 15mm 22mm;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    page-break-after: always;
    overflow: hidden;
  }
  .pg:last-child { page-break-after: auto; }
  .hdr {
    font-family: "Liberation Sans", Arial, sans-serif;
    font-size: 9.5pt;
    color: #4b5563;
    border-bottom: 0.75pt solid #cbd5e1;
    padding-bottom: 5pt;
  }
  .contenido {
    flex: 1;
    padding: 14mm 0;
  }
  h1 { font-size: 22pt; line-height: 1.2; margin: 0 0 14pt; color: #111827; }
  h2 { font-size: 15pt; line-height: 1.3; margin: 0 0 10pt; color: #1f2937; }
  p { margin: 0 0 11pt; }
  .ftr {
    font-family: "Liberation Sans", Arial, sans-serif;
    font-size: 9.5pt;
    color: #4b5563;
    border-top: 0.75pt solid #cbd5e1;
    padding-top: 5pt;
    text-align: center;
  }
</style>
</head>
<body>${paginasHtml}</body>
</html>`;
}

const HTML_COMPLEJO = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<style>
  ${ESTILO_BASE}
  .bloque-grafico {
    margin: 12pt 0 14pt;
    padding: 10pt;
    border: 1px solid #d1d5db;
    border-radius: 6pt;
    background: #f9fafb;
    text-align: center;
  }
  .bloque-formula {
    margin: 12pt 0 14pt;
    padding: 14pt 16pt;
    border: 1px solid #cbd5e1;
    border-radius: 6pt;
    background: #ffffff;
    display: flex;
    justify-content: center;
    align-items: center;
  }
</style>
</head>
<body>
  <h1>Arquitectura de procesado y formulación analítica</h1>
  <p>El diagrama siguiente ilustra un flujo vectorial de tres etapas conectado mediante flechas curvas junto con una gráfica de barras comparativa, seguido de una expresión matemática multinivel con sumatorio, integral y raíz cuadrada.</p>

  <div class="bloque-grafico">
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 220" width="520" height="190">
      <defs>
        <marker id="flecha" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#1d4ed8"/>
        </marker>
      </defs>
      <!-- Cajas y nodos del diagrama de flujo -->
      <rect x="14" y="24" width="118" height="44" rx="8" fill="#dbeafe" stroke="#1d4ed8" stroke-width="1.8"/>
      <text x="73" y="51" text-anchor="middle" font-family="Arial, sans-serif" font-size="12" font-weight="bold" fill="#1e3a8a">Entrada PDF</text>

      <rect x="182" y="24" width="136" height="44" rx="8" fill="#dcfce7" stroke="#15803d" stroke-width="1.8"/>
      <text x="250" y="51" text-anchor="middle" font-family="Arial, sans-serif" font-size="12" font-weight="bold" fill="#14532d">Análisis de bloques</text>

      <rect x="92" y="142" width="144" height="44" rx="8" fill="#fef3c7" stroke="#b45309" stroke-width="1.8"/>
      <text x="164" y="169" text-anchor="middle" font-family="Arial, sans-serif" font-size="12" font-weight="bold" fill="#78350f">Salida estructurada</text>

      <!-- Círculos auxiliares -->
      <circle cx="52" cy="120" r="18" fill="#ede9fe" stroke="#6d28d9" stroke-width="1.6"/>
      <text x="52" y="124" text-anchor="middle" font-family="Arial, sans-serif" font-size="11" fill="#4c1d95">N1</text>

      <circle cx="290" cy="128" r="18" fill="#fce7f3" stroke="#be185d" stroke-width="1.6"/>
      <text x="290" y="132" text-anchor="middle" font-family="Arial, sans-serif" font-size="11" fill="#831843">N2</text>

      <!-- Flechas curvas Bézier -->
      <path d="M 132 46 C 152 20, 162 20, 180 44" fill="none" stroke="#1d4ed8" stroke-width="2" marker-end="url(#flecha)"/>
      <path d="M 250 68 C 258 98, 266 106, 276 116" fill="none" stroke="#1d4ed8" stroke-width="2" marker-end="url(#flecha)"/>
      <path d="M 272 136 C 256 150, 248 158, 238 162" fill="none" stroke="#1d4ed8" stroke-width="2" marker-end="url(#flecha)"/>
      <path d="M 73 68 C 64 84, 58 92, 54 100" fill="none" stroke="#1d4ed8" stroke-width="1.8" marker-end="url(#flecha)"/>
      <path d="M 68 130 C 78 144, 84 152, 90 156" fill="none" stroke="#1d4ed8" stroke-width="1.8" marker-end="url(#flecha)"/>

      <!-- Gráfico de barras a la derecha -->
      <line x1="364" y1="24" x2="364" y2="182" stroke="#374151" stroke-width="1.5"/>
      <line x1="364" y1="182" x2="582" y2="182" stroke="#374151" stroke-width="1.5"/>
      <line x1="364" y1="142" x2="582" y2="142" stroke="#e5e7eb" stroke-width="1" stroke-dasharray="3,3"/>
      <line x1="364" y1="102" x2="582" y2="102" stroke="#e5e7eb" stroke-width="1" stroke-dasharray="3,3"/>
      <line x1="364" y1="62" x2="582" y2="62" stroke="#e5e7eb" stroke-width="1" stroke-dasharray="3,3"/>

      <rect x="382" y="114" width="34" height="68" fill="#3b82f6"/>
      <rect x="434" y="72" width="34" height="110" fill="#10b981"/>
      <rect x="486" y="48" width="34" height="134" fill="#f59e0b"/>
      <rect x="538" y="92" width="34" height="90" fill="#ef4444"/>

      <text x="399" y="198" text-anchor="middle" font-family="Arial, sans-serif" font-size="10" fill="#374151">T1</text>
      <text x="451" y="198" text-anchor="middle" font-family="Arial, sans-serif" font-size="10" fill="#374151">T2</text>
      <text x="503" y="198" text-anchor="middle" font-family="Arial, sans-serif" font-size="10" fill="#374151">T3</text>
      <text x="555" y="198" text-anchor="middle" font-family="Arial, sans-serif" font-size="10" fill="#374151">T4</text>
      <text x="474" y="18" text-anchor="middle" font-family="Arial, sans-serif" font-size="11" font-weight="bold" fill="#111827">Rendimiento por fase</text>
    </svg>
  </div>

  <h2>Expresión matemática multinivel</h2>
  <div class="bloque-formula">
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 460 156" width="430" height="146" font-family="Georgia, Times New Roman, serif">
      <!-- Lado izquierdo: E(λ) = -->
      <text x="20" y="83" font-size="20" font-style="italic" fill="#111827">E</text>
      <text x="34" y="83" font-size="20" fill="#111827">(λ) =</text>

      <!-- Barra horizontal principal de fracción -->
      <line x1="94" y1="76" x2="438" y2="76" stroke="#111827" stroke-width="1.8"/>

      <!-- Numerador: sumatorio con límites + integral con límites + integrando -->
      <text x="128" y="20" text-anchor="middle" font-size="12" font-style="italic" fill="#111827">n</text>
      <text x="128" y="50" text-anchor="middle" font-size="34" fill="#111827">∑</text>
      <text x="128" y="66" text-anchor="middle" font-size="11" fill="#111827">k = 1</text>

      <text x="180" y="20" text-anchor="middle" font-size="12" fill="#111827">∞</text>
      <text x="172" y="52" text-anchor="middle" font-size="38" fill="#111827">∫</text>
      <text x="174" y="67" text-anchor="middle" font-size="11" fill="#111827">0</text>

      <text x="204" y="47" font-size="19" font-style="italic" fill="#111827">x</text>
      <text x="215" y="36" font-size="12" font-style="italic" fill="#111827">k − 1</text>
      <text x="252" y="47" font-size="19" font-style="italic" fill="#111827">e</text>
      <text x="263" y="36" font-size="12" fill="#111827">−λx</text>
      <text x="296" y="47" font-size="18" fill="#111827">dx</text>
      <text x="328" y="47" font-size="18" fill="#111827">· w</text>
      <text x="353" y="53" font-size="12" font-style="italic" fill="#111827">k</text>

      <!-- Denominador: raíz cuadrada con sumatorio y subfracción -->
      <path d="M 116 118 L 124 114 L 134 142 L 150 88 L 414 88" fill="none" stroke="#111827" stroke-width="1.6"/>
      <text x="160" y="126" font-size="19" fill="#111827">1 +</text>

      <text x="214" y="102" text-anchor="middle" font-size="11" font-style="italic" fill="#111827">m</text>
      <text x="214" y="128" text-anchor="middle" font-size="28" fill="#111827">∑</text>
      <text x="214" y="144" text-anchor="middle" font-size="11" fill="#111827">j = 1</text>

      <!-- Paréntesis y fracción interna (α_j / β_j)^2 -->
      <path d="M 252 96 C 242 110, 242 132, 252 146" fill="none" stroke="#111827" stroke-width="1.5"/>
      <text x="278" y="114" text-anchor="middle" font-size="16" font-style="italic" fill="#111827">α</text>
      <text x="287" y="118" font-size="10" font-style="italic" fill="#111827">j</text>
      <line x1="258" y1="121" x2="302" y2="121" stroke="#111827" stroke-width="1.3"/>
      <text x="278" y="138" text-anchor="middle" font-size="16" font-style="italic" fill="#111827">β</text>
      <text x="287" y="142" font-size="10" font-style="italic" fill="#111827">j</text>
      <path d="M 308 96 C 318 110, 318 132, 308 146" fill="none" stroke="#111827" stroke-width="1.5"/>
      <text x="320" y="104" font-size="12" fill="#111827">2</text>

      <text x="342" y="126" font-size="17" fill="#111827">+ δ</text>
      <text x="369" y="132" font-size="11" fill="#111827">0</text>
    </svg>
  </div>

  <p>Este párrafo final confirma la recuperación del texto normal que rodea tanto al diagrama vectorial SVG como a la ecuación matemática compleja de varios niveles.</p>
</body>
</html>`;

async function generarImagenesColor(page) {
  return page.evaluate(() => {
    const crearImagen = (ancho, alto, dibujar) => {
      const canvas = document.createElement("canvas");
      canvas.width = ancho;
      canvas.height = alto;
      const ctx = canvas.getContext("2d");
      dibujar(ctx, ancho, alto);
      return canvas.toDataURL("image/png");
    };

    const img1 = crearImagen(360, 200, (ctx, w, h) => {
      const franjas = ["#1d4ed8", "#059669", "#d97706", "#dc2626"];
      franjas.forEach((color, i) => {
        ctx.fillStyle = color;
        ctx.fillRect((w / franjas.length) * i, 0, w / franjas.length, h);
      });
      ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
      ctx.beginPath();
      ctx.arc(95, 100, 52, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#111827";
      ctx.fillRect(175, 48, 150, 104);
      ctx.fillStyle = "#f8fafc";
      ctx.font = "bold 18px sans-serif";
      ctx.fillText("Figura 1", 214, 96);
      ctx.font = "13px sans-serif";
      ctx.fillText("Paleta cromática", 198, 122);
    });

    const img2 = crearImagen(220, 140, (ctx, w, h) => {
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, "#0f766e");
      grad.addColorStop(1, "#7c3aed");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#fde047";
      ctx.beginPath();
      ctx.moveTo(40, 110);
      ctx.lineTo(90, 30);
      ctx.lineTo(140, 110);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 16px sans-serif";
      ctx.fillText("Figura 2", 132, 68);
    });

    return { img1, img2 };
  });
}

async function generarPaginasEscaneadas(page) {
  return page.evaluate(() => {
    const renderizarHoja = (titulo, lineas) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1240;
      canvas.height = 1754;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#f7f4ec";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = "#d6d0c4";
      ctx.lineWidth = 3;
      ctx.strokeRect(70, 70, canvas.width - 140, canvas.height - 140);
      ctx.fillStyle = "#1c1917";
      ctx.font = "bold 46px serif";
      ctx.fillText(titulo, 120, 200);
      ctx.font = "31px serif";
      lineas.forEach((linea, idx) => {
        ctx.fillText(linea, 120, 300 + idx * 58);
      });
      return canvas.toDataURL("image/jpeg", 0.88);
    };

    return [
      renderizarHoja("Documento escaneado — Hoja 1", [
        "Esta página ha sido generada íntegramente como una imagen",
        "rasterizada en formato JPEG sin ninguna capa de texto PDF.",
        "",
        "Sirve para comprobar que el conversor detecta páginas",
        "escaneadas que requieren reconocimiento óptico de caracteres",
        "o un aviso claro al usuario antes de convertir.",
      ]),
      renderizarHoja("Documento escaneado — Hoja 2", [
        "Segunda hoja del archivo digitalizado sin texto embebido.",
        "Todos los trazos visibles pertenecen únicamente a los píxeles",
        "de la fotografía simulada de papel ligeramente envejecido.",
        "",
        "La extracción directa de texto debe devolver cero caracteres",
        "en ambas páginas del documento.",
      ]),
    ];
  });
}

async function build200PagesPdf() {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const titulosCapitulo = [
    "Fundamentos de arquitectura documental",
    "Estructura lógica y flujo de lectura",
    "Tipografía, márgenes y espaciado vertical",
    "Tratamiento de cabeceras y pies repetidos",
    "Gestión de tablas y listas complejas",
    "Imágenes embebidas y resolución óptima",
    "Criterios de codificación en español",
    "Normalización de párrafos entre páginas",
    "Estrategias de conversión por lotes",
    "Validación final y rendimiento",
  ];

  const ancho = 595.28;
  const alto = 841.89;
  const margenIzq = 58;
  const anchoTexto = ancho - margenIzq * 2;
  const grisSuave = rgb(0.42, 0.45, 0.5);
  const textoOscuro = rgb(0.1, 0.1, 0.12);
  const lineaSuave = rgb(0.82, 0.84, 0.88);

  for (let p = 1; p <= 200; p++) {
    const page = doc.addPage([ancho, alto]);

    // Cabecera repetida
    page.drawText("Manual Extenso de Referencia", {
      x: margenIzq,
      y: alto - 42,
      size: 9.5,
      font: regular,
      color: grisSuave,
    });
    page.drawLine({
      start: { x: margenIzq, y: alto - 50 },
      end: { x: ancho - margenIzq, y: alto - 50 },
      thickness: 0.6,
      color: lineaSuave,
    });

    let cursorY = alto - 88;
    if ((p - 1) % 20 === 0) {
      const cap = Math.floor((p - 1) / 20) + 1;
      const tituloCap = `Capítulo ${cap}: ${titulosCapitulo[cap - 1]}`;
      page.drawText(tituloCap, {
        x: margenIzq,
        y: cursorY,
        size: 16,
        font: bold,
        color: textoOscuro,
      });
      cursorY -= 34;
    }

    const numCap = Math.floor((p - 1) / 20) + 1;
    const parrafo1 = `Página ${p} del manual de referencia (sección correspondiente al capítulo ${numCap}). Este primer bloque desarrolla consideraciones prácticas sobre análisis documental, organización de contenidos extensos y conservación de acentos del español como ágil, técnico, edición, diseño y solución.`;
    const parrafo2 = `En este segundo párrafo de la página ${p} se documentan pautas de rendimiento para procesar volúmenes grandes sin bloquear la interfaz. Cada hoja mantiene la cabecera fija superior y la numeración correlativa en el pie para facilitar las pruebas de detección automática.`;

    page.drawText(parrafo1, {
      x: margenIzq,
      y: cursorY,
      size: 11,
      font: regular,
      color: textoOscuro,
      maxWidth: anchoTexto,
      lineHeight: 16,
    });

    page.drawText(parrafo2, {
      x: margenIzq,
      y: cursorY - 98,
      size: 11,
      font: regular,
      color: textoOscuro,
      maxWidth: anchoTexto,
      lineHeight: 16,
    });

    // Pie con número de página 1..200
    const pie = String(p);
    const anchoPie = regular.widthOfTextAtSize(pie, 9.5);
    page.drawLine({
      start: { x: margenIzq, y: 52 },
      end: { x: ancho - margenIzq, y: 52 },
      thickness: 0.6,
      color: lineaSuave,
    });
    page.drawText(pie, {
      x: (ancho - anchoPie) / 2,
      y: 36,
      size: 9.5,
      font: regular,
      color: grisSuave,
    });
  }

  return Buffer.from(await doc.save());
}

async function renderHtmlPdf(page, html, opciones = {}) {
  await page.setContent(html, { waitUntil: "load" });
  return page.pdf({
    format: "A4",
    printBackground: true,
    ...opciones,
  });
}

export async function buildConvertFixtures(page, outDir) {
  await mkdir(outDir, { recursive: true });

  await writeFile(
    join(outDir, CONVERT_FIXTURES.unaColumna.archivo),
    await renderHtmlPdf(page, HTML_UNA_COLUMNA),
  );

  await writeFile(
    join(outDir, CONVERT_FIXTURES.dosColumnas.archivo),
    await renderHtmlPdf(page, HTML_DOS_COLUMNAS, {
      margin: { top: 0, right: 0, bottom: 0, left: 0 },
    }),
  );

  await writeFile(
    join(outDir, CONVERT_FIXTURES.listas.archivo),
    await renderHtmlPdf(page, HTML_LISTAS),
  );

  await writeFile(
    join(outDir, CONVERT_FIXTURES.tabla.archivo),
    await renderHtmlPdf(page, HTML_TABLA),
  );

  const { img1, img2 } = await generarImagenesColor(page);
  await writeFile(
    join(outDir, CONVERT_FIXTURES.imagenes.archivo),
    await renderHtmlPdf(page, buildHtmlImagenes(img1, img2)),
  );

  await writeFile(
    join(outDir, CONVERT_FIXTURES.cabeceraRepetida.archivo),
    await renderHtmlPdf(page, buildHtmlCabeceraRepetida(), {
      margin: { top: 0, right: 0, bottom: 0, left: 0 },
    }),
  );

  const hojasEscaneadas = await generarPaginasEscaneadas(page);
  const htmlEscaneado = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><style>
  @page { size: A4; margin: 0; }
  body { margin: 0; }
  img { width: 210mm; height: 296mm; display: block; page-break-after: always; }
  img:last-child { page-break-after: auto; }
</style></head><body>${hojasEscaneadas.map((src) => `<img src="${src}">`).join("")}</body></html>`;
  await writeFile(
    join(outDir, CONVERT_FIXTURES.escaneado.archivo),
    await renderHtmlPdf(page, htmlEscaneado, {
      margin: { top: 0, right: 0, bottom: 0, left: 0 },
    }),
  );

  await writeFile(
    join(outDir, CONVERT_FIXTURES.complejo.archivo),
    await renderHtmlPdf(page, HTML_COMPLEJO),
  );

  await writeFile(
    join(outDir, CONVERT_FIXTURES.doscientasPaginas.archivo),
    await build200PagesPdf(),
  );
}
