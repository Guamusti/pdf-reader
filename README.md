# Paper Reader

PWA local con motor Linze para leer, estudiar y anotar PDFs con una experiencia limpia en escritorio y móvil.

Los PDF se guardan en IndexedDB del navegador. La aplicación no los sube a ningún servidor.

Dónde abrirla:

- **GitHub Pages:** https://guamusti.github.io/pdf-reader/ (se publica sola con cada cambio en `main`).
- **Vercel:** https://pdf-reader-beta-orcin.vercel.app. En España, algunas operadoras bloquean las direcciones de Vercel durante los partidos de LaLiga y la web no carga (`ERR_CONNECTION_TIMED_OUT`); entonces usa la de GitHub Pages.

La app usa rutas relativas, así que funciona igual en la raíz de un dominio que en una subcarpeta. Los documentos se guardan por dirección: cada sitio tiene su propia biblioteca.

Incluye:

- Biblioteca local, búsqueda de texto, marcadores y reanudación automática.
- Zoom, ajuste al ancho y atajos de teclado para navegar sin fricción.
- Temas oscuro, claro y sepia; tamaño ajustable para los controles de la aplicación.
- Resaltado en amarillo, verde o rosa, subrayado y notas vinculadas al fragmento. Las anotaciones se guardan localmente por documento y página, se pueden borrar desde la barra lateral y exportar en JSON o Markdown.
- Asistente de lectura con IA local: consulta una selección sin enviar el PDF ni el fragmento a una API. Usa la IA integrada del navegador cuando está disponible o un modelo local WebGPU; el primer uso de este último descarga aproximadamente 900 MB.
- Panel de IA de lectura: fragmento y pregunta claramente separados, accesos de resumen, explicación o estudio y respuestas formateadas en títulos y listas en vez de Markdown en bruto.
- Rotulador directo: activa el modo, selecciona texto y el resaltado se guarda al soltar. La biblioteca se abre desde Home para preservar una barra lateral centrada en el documento.
- Recorte visual para IA: permite capturar una zona concreta del PDF sin subirla. Cuando el equipo tiene WebGPU y unos 4,5 GB libres, se descarga bajo demanda Phi-3.5 Vision y analiza el recorte de forma local.
- Selección nativa azul como previsualización, índice navegable cuando el PDF lo ofrece, salto directo de página y resultados de búsqueda con coincidencias señaladas en la página.
- Modo enfoque, búsqueda cíclica entre todas las coincidencias y renderizado cancelable para una navegación más fluida.
- Índice editorial con jerarquía y página activa, más una tira inferior de miniaturas con carga diferida para recorrer el documento visualmente.
- Los PDF se abren y reabren en vista continua vertical, en la última página leída. En «Vista» puedes elegir «Una» o «Doble» mientras el documento está abierto.
- Modo presentación a pantalla completa: avanza con flechas, barra espaciadora o clic (mitad derecha/izquierda), con una barra de control y salida con Esc.
- Historial de vistas atrás/adelante para volver al punto anterior tras saltar desde el índice, un enlace, la búsqueda o un marcador (botones en la barra, Alt+←/→ y botones laterales del ratón).
- Enlaces del PDF clicables: los internos saltan a su sección y las direcciones web se abren en una pestaña nueva.
- Copia del texto seleccionado desde el menú de selección.
- Búsqueda avanzada: distinguir mayúsculas, palabra completa y expresiones regulares, con contador de coincidencias y navegación anterior/siguiente entre todas las apariciones.
- Búsqueda en toda la biblioteca: encuentra un término en el texto de todos los PDFs guardados, con resultados agrupados por documento; al pulsar uno se abre el documento en la página correspondiente.
- Lectura en voz alta (Text-to-Speech) con la voz local del navegador: barra con reproducir/pausar, frase anterior/siguiente, velocidad y selección de voz. Lee frase a frase mostrando la actual como subtítulo y pasa de página automáticamente al terminar.

### Novedades v3

- **Paleta de comandos** (`Ctrl/⌘ + K`, `Ctrl/⌘ + F` o `/`): busca en el texto del documento mientras escribes, salta a una página («p 12») o a una sección del índice, abre documentos de la biblioteca y ejecuta cualquier acción. Respeta las opciones de mayúsculas, palabra completa y expresiones regulares.
- **Notas adhesivas** (`N`): pega una nota en cualquier punto de la página, arrástrala para moverla y cámbiale el color. Se incluyen en la lista de anotaciones, en el deshacer y en las exportaciones.
- **Cuaderno** (`C`): apuntes libres para cada página, que siguen a la página que lees, más una nota general del documento y una vista con todas las notas. Las miniaturas marcan las páginas con notas.
- **Regla de lectura** (`G`): oscurece todo menos una franja que sigue al puntero; avanza con `↑`/`↓`.
- **Desplazamiento automático** (`A`): diez velocidades, pausa con espacio y cambio de página automático.
- **Estudio con repaso espaciado** (`E`): tarjetas creadas solas desde tus resaltados (ejercicios de huecos), desde notas escritas como `pregunta :: respuesta` (también en el cuaderno), desde una selección o generadas por la IA local; se programan con el algoritmo SM-2.
- **IA en un paso**: resumir la página, explicar la selección o generar tarjetas desde la paleta.
- **Página actual**: guardarla como PNG, copiar su imagen o su texto. El pie muestra el tiempo de lectura restante según tu ritmo.
- **Atajos** (`?`) y `Ctrl/⌘ + Z` para deshacer anotaciones.

### Novedades v5

- **Modo lectura continuo** (`L`): todo el PDF se convierte en texto adaptable que se lee de corrido; la tipografía, el interlineado, el ancho y las columnas se aplican al documento entero y conservan tu posición.
- **Asistente IA rediseñado** (`I`): ventana con conversación, ámbito visible (selección, página, todo el PDF o recorte) y acciones que se ejecutan con un toque: resumir, explicar, ideas clave, términos, preguntas y traducir.
- **Selección en cualquier vista**: el menú de selección con Explicar, Resumir y Preguntar funciona en página, doble página, scroll continuo y modo lectura.
- **Longitud controlada**: cada acción tiene un límite de palabras proporcional al texto; un resumen nunca es más largo que el original y la respuesta se recorta si el modelo se excede.
- Citas `p. N` clicables, copiar, guardar la respuesta en las notas de la página, regenerar, convertir preguntas en tarjetas de estudio y detener la respuesta en cualquier momento. La descarga del modelo local solo se hace tras pedir permiso.
- **Biblioteca renovada**: portadas reales (primera página de cada PDF), bloque «Continuar leyendo», filtros por estado (leyendo, sin empezar, terminados), vista de cuadrícula o lista, orden por fecha de apertura o de alta, añadir varios archivos a la vez y arrastrar PDFs o Markdown a cualquier parte de la ventana.

### Novedades v6

- **Tus datos, a salvo**: anotaciones, notas, tarjetas y ajustes se guardan en IndexedDB (antes en `localStorage`, que se llenaba con ~5 MB y dejaba de guardar sin avisar). Los datos de versiones anteriores se trasladan solos al abrir la app. Si una escritura falla, se avisa y se reintenta.
- **Cada PDF se reconoce por su contenido** (huella SHA-256): renombrarlo o volver a descargarlo ya no lo separa de sus anotaciones. Si tenías el mismo PDF dos veces, sus notas se combinan.
- **Almacenamiento protegido**: la app pide al navegador que no borre la biblioteca para liberar espacio.
- **Copia de seguridad completa** (biblioteca → icono de base de datos): un solo archivo `.paperbackup` con documentos, notas, tarjetas y ajustes, opcionalmente cifrado con contraseña, o solo las notas. Restaurar combina sin borrar nada.
- **Sincronización entre dispositivos** (Chrome/Edge de escritorio): a través de una carpeta que ya sincronice tu nube (Dropbox, Drive, OneDrive, iCloud), cifrada de extremo a extremo si quieres. Los cambios de dos dispositivos se combinan y los borrados se propagan.
- **Índice de texto guardado**: cada documento se analiza una vez; buscar en un libro de 1.000 páginas o en toda la biblioteca es instantáneo.
- **Vista previa al pasar el ratón** por enlaces internos, citas (`[12]`, «Smith et al., 2019»), figuras y tablas, sin salir de la página.
- **Citas** (panel lateral): título, autores, DOI y arXiv del documento; bibliografía extraída con enlaces a DOI/arXiv/Scholar; copiar cita o BibTeX; exportar `.bib` y `.ris` (Zotero, Mendeley, EndNote) o copiar los DOI para «Añadir por identificador» en Zotero. «Completar con doi.org» consulta solo el DOI.
- **Vista dividida** (`D`): un segundo lector a la derecha con otro documento o el mismo en otra página.
- **Abrir con Paper Reader**: instalada, aparece en «Abrir con» para PDF y Markdown y como destino al compartir en el móvil.
- **Móvil**: el scroll continuo ya no vuelve a la primera página al ampliar, girar u ocultarse la barra de direcciones; las páginas ampliadas no se deforman; deslizar solo pasa página cuando el gesto es claramente horizontal; tocar la página muestra u oculta los controles en cualquier modo y hay un botón fijo para salir del modo inmersivo.

### Novedades v7

- **Recorte en cualquier vista** (`X`): selecciona una fórmula, tabla o párrafo arrastrando sobre la página, también en doble página y en scroll continuo. La zona queda marcada con un recuadro numerado mientras está adjunta.
- **Menú de preguntas junto al recorte**: preguntas preparadas para artículos científicos (explicar paso a paso, definir los símbolos y su papel, por qué es importante en el argumento, en qué supuestos se basa y qué consecuencias tiene), «Añadir otra área» y «Preguntar otra cosa…». Se puede cambiar a un juego general (explicar, resumir, términos, traducir). El mismo menú está en «Más ▾» al seleccionar texto.
- **Varias áreas a la vez** (hasta 4): el asistente muestra «N áreas adjuntas» con miniaturas que se pueden quitar o ampliar. El modelo visual las recibe numeradas junto con el texto que el PDF tiene en esa zona; si el navegador no tiene IA con visión, se trabaja con ese texto.
- **Pizarra** (`W` o el botón junto al cuaderno): un panel a la derecha del documento para resolver ejercicios a mano mientras lees. Fondo oscuro o claro, liso, con puntos, rayado o cuadrícula; lápiz con presión en cinco colores y tres grosores, goma de trazos, deshacer/rehacer (`Ctrl+Z` / `Ctrl+Shift+Z`) y crece hacia abajo al escribir. Con lápiz óptico, el dedo desplaza y la palma no escribe. Pega recortes del PDF (botón de recorte, «Pegar en la pizarra» en el menú de un área o `Ctrl+V` con una imagen), que se mueven y se escalan con la herramienta de mover. Se guarda por documento, entra en copias y sincronización y se exporta como PNG. Comparte el ancho con la vista dividida y en móvil ocupa toda la pantalla.
- **Fórmulas bien escritas**: las respuestas muestran el LaTeX (`$…$`, `$$…$$`) con KaTeX, que se carga solo cuando aparece una fórmula.

### Novedades v8

- **Referencias matemáticas vivas**: al pasar el ratón (o tocar, en móvil y tableta) por «(6.1)», «Eq. 3», «Theorem 2.3», «Lema 4.1», «Definition 2», «Proposición 5», «Section 3.2» o «§4», aparece la ecuación, el enunciado o la sección tal como están en el PDF, sin salir de la página. Se distingue el enunciado («Theorem 2.3. Let…») de las menciones («by Theorem 2.3»), y la ecuación con su etiqueta a la derecha de la prosa que la cita.
- **Vistas previas al tocar**: citas, figuras, tablas y referencias internas se previsualizan también con el dedo; antes solo con ratón.
- **Volver**: tras saltar desde una vista previa aparece «Volver a la p. N» para regresar a donde leías.
- **Recortes nítidos**: la zona recortada se vuelve a dibujar desde el PDF a unos 1600 px de ancho, así que la IA y la pizarra reciben fórmulas legibles aunque la página se vea con poco zoom.

### Novedades v9

- **Pizarra enlazada al PDF** (al estilo LiquidText): cada recorte que pegas en la pizarra recuerda su página y su zona. Su pastilla «p. N ↗» te lleva al original, que parpadea al llegar; y en el PDF, las zonas que tienes en la pizarra llevan una marca que abre la pizarra justo en ese recorte.
- **PDF anotado** (barra lateral → Portabilidad → «⇩ PDF anotado», la paleta o «Más» en el móvil): guarda una copia del PDF con tus anotaciones dentro como anotaciones PDF estándar y editables (resaltado, subrayado, tachado, ondulado, trazos, recuadros, flechas y notas con su texto), que se ven en Acrobat, Preview, Zotero, GoodNotes o el visor de Chrome. La pizarra se añade como páginas al final. En el móvil se ofrece compartir el archivo directamente. Todo ocurre en el dispositivo; el PDF original no se modifica.

### Novedades v10 (todo gratis, sin API)

- **Motor de IA a elegir** (pulsa el indicador bajo «Asistente»): Ligero (Llama 3.2 1B, 0,9 GB), Equilibrado (Qwen 3.5 2B, 2,2 GB), Avanzado (Qwen 3.5 4B, 3,9 GB) o Máximo (Qwen 3.5 9B, 6,4 GB), todos dentro del navegador; o **tu ordenador** con Ollama o LM Studio, con un modelo de texto y otro visual para recortes de fórmulas. Nada sale del dispositivo y no hay coste por uso.
- **OCR de PDFs escaneados**: en una página sin texto aparece «Reconocer texto»; también para todo el documento. Tesseract (español e inglés) funciona en el navegador y crea una capa de texto invisible: ya se puede seleccionar, resaltar, buscar, escuchar y preguntar a la IA sobre libros y apuntes escaneados.
- **Resultados y notación** (Contenido): lista de teoremas, lemas, definiciones…, de las ecuaciones numeradas y de los símbolos que define el texto («Let λ be…», «Sea n…», «Denotamos por…»), con vista previa y salto directo.
- **La pizarra sigue tu lectura**: lo que escribes queda unido a la página que lees; con «Seguir la lectura» la pizarra se desplaza sola a tus apuntes de cada página y los marca con «p. N».

### Novedades v11: lápiz (Apple Pencil) fluido y sin marcas de la mano

- **Rechazo de la palma** en la pizarra, la tinta sobre el PDF y las notas: mientras el lápiz toca la pantalla se ignora cualquier otro contacto; los contactos anchos (la mano) nunca escriben; si la palma se apoya un instante antes que el lápiz, el desplazamiento que provocó se deshace. La palma ya no puede sustituir ni cortar el trazo del lápiz, y si iPadOS cancela el gesto se conserva lo dibujado.
- **«Solo lápiz»** (icono de la mano en la pizarra): se activa solo la primera vez que usas un lápiz; entonces el dedo desplaza y no dibuja. Se puede desactivar para dibujar con el dedo.
- **Trazo inmediato**: el trazo en curso va en una capa propia que se dibuja en el mismo evento del lápiz (sin esperar al siguiente fotograma), con todos los puntos intermedios y la predicción del navegador. El resto de la pizarra no se redibuja mientras escribes.
- **Sin tirón al levantar el lápiz**: deshacer ya no copia la pizarra entera, el guardado se agrupa y nunca ocurre en mitad de un trazo, y los recortes para fondo oscuro se preparan una sola vez. En una pizarra con 300 trazos y la CPU ralentizada ×6, el trabajo por movimiento pasa de 5,3 ms a 1,2 ms y el de terminar un trazo de 27–37 ms a 2,5 ms.

### Novedades v12: enlaces internos y carpetas

- **Vista previa de enlaces internos** («[2.1]», «(3.4)», «[12]», como los de hyperref): dice qué hay en el destino («Teorema 2.1 · página 5», «Ecuación (3.4)», «Referencia [12]», «Sección 3.2 · Título») y muestra la página entera, desplazable y ampliada a la columna de texto, empezando en el destino y con él marcado. En iPad, el primer toque abre la vista previa y el segundo (o «Ir») salta. El salto va al punto exacto, lo resalta y ofrece «Volver a la p. N».
- **Carpetas en la biblioteca**, con subcarpetas: «Nueva carpeta», el botón de carpeta de cada documento («Mover a…»), o arrastrar el documento hasta una carpeta o hasta la ruta de arriba. Lo que añades estando dentro de una carpeta se queda en ella. Al buscar o filtrar se ve en qué carpeta está cada documento. Eliminar una carpeta nunca borra documentos: suben a la carpeta de arriba. Las carpetas viajan en la copia de seguridad y la sincronización.

### Rendimiento

- El motor PDF se importa bajo demanda: la biblioteca y los documentos Markdown funcionan sin esperar a PDF.js. La PWA conserva el precaché del motor para abrir PDFs sin conexión.
- Mientras lees, la biblioteca oculta no reconstruye tarjetas ni inicia la generación de sus portadas. Al abrirla se consultan los datos actuales.
- La comprobación de migraciones lee solo los identificadores; el arranque de una biblioteca ya migrada hace una sola lectura completa de documentos.
- Buscar por nombre agrupa las pulsaciones durante 120 ms y descarta renders obsoletos para evitar consultas y reconstrucciones repetidas.

### Novedades v13: libros EPUB, temas de lectura y bloqueo de eje

- **Libros EPUB**: se añaden como cualquier documento (botón, arrastrar o «Compartir»). Se leen en el lector adaptable con índice (incluidas subsecciones), portada en la biblioteca, título y autor, imágenes que se cargan al acercarse, notas al pie con vista previa (en iPad, primer toque) y la posición guardada. Las flechas pasan de capítulo y la biblioteca muestra «cap. N de M» y el filtro «Libros». El libro se limpia al abrirlo: sin scripts, eventos ni estilos propios. Todo funciona sin conexión: el ZIP se lee con el descompresor del propio navegador.
- **Temas y ajustes** (Vista, menú «⋯» o paleta), como en Libros de Apple, con vista previa en vivo del propio texto: seis temas (Original, Silencio, Papel, Negrita, Calma, Enfoque) y ajustes de letra (con muestras), tamaño, negrita, interlineado, espacio entre letras y palabras, ancho de línea, alineación, separación de palabras, columnas, papel, color de las páginas del PDF y tema de la interfaz.
- **Bloqueo de eje** al desplazar con el dedo una página ampliada: un gesto casi vertical ya no mueve la página de lado (ni uno casi horizontal en vertical); en diagonal se mueve libre.

### Novedades v14: formularios XFA

- **Formularios XFA dinámicos** (los de muchas administraciones, como la AEAT, que en otros visores solo muestran «Please wait… your PDF viewer may not be able to display this type of document»): se abren con su contenido real y sus campos se pueden rellenar. Lo escrito se guarda en el dispositivo y se recupera al volver a abrirlos; «Guardar formulario» (menú «⋯») descarga el PDF con los datos dentro. En la biblioteca tienen portada propia (FORM). Funciona en una página, doble página y scroll continuo, y con la pluma se puede dibujar encima.

### Novedades v15: texto y firma

- **Texto** (barra Ink, «T»): toca la página y escribe; botón «Fecha de hoy», tamaño y color. Se arrastra para moverlo y el tirador de la esquina cambia el ancho.
- **Firma** (barra Ink): la primera vez se dibuja con el dedo o el Apple Pencil (se guarda solo en este dispositivo); después se coloca con un toque, se mueve y se redimensiona. «Cambiar firma» la vuelve a dibujar.
- Ambos se **incrustan** en el «PDF anotado» como contenido de la página (se ven en cualquier visor).
- **Formularios XFA → «PDF para enviar»**: un PDF normal, sin XFA, con el formulario tal como se ve, los datos escritos, el texto y la firma; se abre en cualquier visor y el texto sigue siendo seleccionable. «Formulario editable (XFA)» sigue disponible para seguir rellenándolo.
- No es una firma electrónica con certificado: para eso, firma después el PDF con AutoFirma o Adobe.

### Novedades v16: documentos HTML y planos pesados

- **Documentos HTML** (`.html`, `.htm`, `.xhtml`): páginas guardadas, informes y exportaciones se añaden como cualquier documento. Dos vistas en el menú «Vista»: **Original**, la página tal cual (con su CSS y sus scripts) en un marco aislado sin acceso a la biblioteca ni a las notas; y **Lectura**, solo el texto, limpio, con los temas y ajustes de la app. Índice a partir de los encabezados, posición recordada en las dos vistas, distintivo y filtro «HTML» en la biblioteca y respeto de codificaciones antiguas (windows-1252, ISO-8859-1). Las imágenes y hojas de estilo enlazadas con rutas relativas no se cargan (el archivo llega solo, sin su carpeta): para conservarlas, guarda la página como «archivo único».
- **PDF pesados**: tras abrir por trozos, el resto del archivo se lee en bloques grandes en segundo plano, y las hojas que tardan en dibujarse (planos con muchas capas e imágenes) se guardan ya dibujadas para volver a ellas al instante.

### Novedades v17: editar HTML y crear archivos sin sustos

- **Vista «Código»** en los documentos HTML, junto a «Original» y «Lectura» (pie de página, menú «Vista», menú «⋯» o Ctrl+K): el mismo editor que el resto de archivos, con resaltado, buscar y reemplazar y Ctrl+S. «Original» y «Lectura» enseñan lo escrito aunque aún no se haya guardado. Las páginas en codificaciones antiguas se guardan en UTF-8 con la declaración corregida.
- **Un HTML nuevo se abre en «Código»**, listo para escribir.
- **Crear un archivo nunca sustituye a otro**: si el nombre ya existe en la carpeta, se abre el que había; y dos archivos que nacen iguales (por ejemplo, dos `.py` vacíos) son documentos distintos.

### Novedades v18: paneles laterales y repaso de detalles

- **Panel izquierdo** (`Ctrl/⌘ + B`): se contrae y la página ocupa su sitio. El ancho se cambia arrastrando el borde (doble clic: ancho normal; arrastrado hasta el lado, se cierra). Se recuerda en ese dispositivo.
- **Panel derecho** (`Ctrl/⌘ + Mayús + B`): el asistente y las notas, en dos pestañas, acoplados junto a la página en vez de tapándola. Convive con la pizarra y la vista dividida, se puede ensanchar y vuelve como estaba al abrir la app. El botón de la flecha los separa en ventanas flotantes. Si no cabe (tableta en vertical) flotan, y en el móvil siguen siendo hojas inferiores.
- **Cerrar el panel no corta la respuesta**: sigue en segundo plano y un punto en «Asistente» avisa cuando llega.
- **Móvil**: el asistente ya no saca el teclado al abrirse, el pie dice cuántas páginas hay y el aviso de «Página escaneada» no tapa el texto con una columna.
- **Retoques**: iconos de historial y de conversación nueva que no se confunden con deshacer y borrar, avisos centrados en la zona de lectura, miniaturas a todo el ancho, atajos en columnas y pestañas que se recorren con las flechas.

### Novedades v19: comodidades del día a día

- **Burbuja del asistente movible**: arrástrala (ratón, dedo o flechas del teclado) y se queda pegada al lado que elijas; soltada en la ✕, se cierra.
- **Hojas del móvil** (asistente y notas): arrastra la cabecera hacia arriba para ocupar toda la pantalla y hacia abajo para cerrar.
- **Doble toque** en la página: amplía donde tocas y, repetido, vuelve al zoom de antes.
- **Pantalla encendida mientras lees** en el móvil: hasta cuatro minutos después del último toque.
- **«Deshacer» en el propio aviso** al borrar una anotación, un marcador o la conversación con la IA.
- **Copiar con cita**: tras copiar, el aviso ofrece «Con cita» → «texto» (Título, p. N).
- **Escuchar desde aquí**: en el menú de la selección. La voz y la velocidad se recuerdan, y la lectura puede pararse sola al acabar la página o a los 15, 30 o 60 minutos.
- **Marcadores con nombre**, que se renombran y se quitan desde la lista.
- **Numeración impresa**: si el libro empieza en «i, ii…», el pie muestra la página impresa, `Ctrl/⌘ + F` → «p 42» lleva a ella y las citas la usan.
- **Pegar un archivo** copiado (`Ctrl/⌘ + V`) lo añade a la biblioteca.
- **La pregunta a medio escribir** al asistente se guarda con cada documento.

### Novedades v20: leer con menos estorbos

- **Añadir desde un enlace o arXiv** (biblioteca → «Añadir ▾», pegando el enlace o compartiéndolo con la app): basta el identificador (`2004.05150`). Se descarga directamente en el dispositivo y los de arXiv llegan con título y autores (doi.org). Si la web no permite descargarlo desde otra página, se explica.
- **Zoom «Sin márgenes»** (menú del zoom): mide dónde está el contenido y lo amplía hasta llenar el ancho. Deslizar sigue pasando página.
- **Tocar los bordes** de la página con el dedo avanza o retrocede; si la página ampliada sigue por debajo, primero baja una pantalla. El centro muestra u oculta los controles y, con dos toques, amplía.
- **Fotos y figuras en color sin negativo** en los tonos oscuros. Las páginas escaneadas y los esquemas en blanco y negro se oscurecen con el texto.

### Novedades v21: la IA de tu suscripción, sin clave de API

En el motor de IA (el indicador bajo «Asistente») hay una opción nueva, **«Tu suscripción»**, que usa el plan que ya pagas de ChatGPT, Claude o Google. Ninguno deja que una web entre con tu plan, así que hace falta un pequeño programa en tu ordenador: `puente-ia/puente.mjs`, sin dependencias.

1. Instala Node.js y la herramienta oficial de tu plan, e inicia sesión: `codex login` (ChatGPT), `claude` (Claude Code) o `agy login` (Antigravity CLI, para Gemini).
2. Ejecuta `node puente-ia/puente.mjs` (en Windows, doble clic en `puente-ia/iniciar-puente.cmd`) y déjalo abierto.
3. Elige «Tu suscripción» en la app, pulsa «Conectar» y escoge modelo.

- **Qué hace el puente**: por cada pregunta ejecuta la herramienta oficial sin modificar. No lee ni guarda credenciales, y quita del entorno las claves de API para que no haya cobros por uso.
- **Privacidad**: el texto que consultas se envía al proveedor. Con los demás motores, nada sale del dispositivo.
- **Seguridad**: solo escucha en `localhost` y solo responde a Paper Reader (`--origen https://…` añade otra dirección). Los modelos arrancan sin acceso a archivos, comandos ni web; si aun así intentan usar una herramienta, la respuesta se corta.
- **Recortes**: los leen ChatGPT y Claude. La herramienta de Gemini solo acepta texto.
- **Móvil**: `node puente-ia/puente.mjs --movil` muestra una clave; publica el puerto con HTTPS en tu red privada (por ejemplo, `tailscale serve 8765`) y escribe la dirección y la clave en la app.
- **Condiciones de uso**: es para uso personal, cada uno con su cuenta y en su ordenador. Los proveedores no permiten compartir una suscripción ni ofrecer su inicio de sesión dentro de otra app, y pueden cambiar estas reglas.

### Novedades v22: compartir el PDF

- **Compartir PDF** («⋯», menú «Vista», Ctrl+K o el menú de cada documento en la biblioteca) abre el menú de compartir del sistema: WhatsApp, correo, AirDrop, Drive… Si el navegador no sabe compartir archivos, se descarga.
- **Con lo tuyo o sin ello**: si el PDF tiene anotaciones, notas, pizarra o datos de formulario, se pregunta si van dentro o se envía el original, y se dice qué se incluye.
- Cancelar el menú de compartir ya no descarga el archivo al imprimir o guardar un formulario en el móvil.

### Novedades v23: leer juntos

Varias personas en el mismo PDF a la vez, como en un documento compartido: «Compartir PDF» → **«Leer juntos»** crea un enlace.

- **En vivo**: quién está (en la barra), por qué página va cada uno («Ir a su página») y las marcas y notas de todos con su nombre. Si dos personas escriben en la misma nota, se conserva lo de las dos. Deshacer solo deshace lo tuyo.
- **Chat**: en el panel derecho, junto a «Asistente» y «Notas» (en el móvil, una hoja que se abre desde el botón de quién está). Cada mensaje guarda la página en la que estabas y se puede saltar a ella. También pueden escribir quienes entran con «Solo ver». Los mensajes no se editan ni se borran sueltos: desaparecen al cerrar la sesión.
- **Sin coincidir**: quien entra después lo encuentra todo, y lo hecho sin conexión se envía al volver.
- **Dos enlaces**: «Pueden anotar» y «Solo ver». Quien creó la sesión puede cerrarla para todos, y el PDF se borra del servidor; si nadie entra en 60 días, caduca sola.
- **Lo tuyo sigue siendo tuyo**: las marcas que ya tenías solo se comparten si lo pides. No se comparten la pizarra, la nota general del documento, las tarjetas, los marcadores ni los formularios.
- **Cifrado de extremo a extremo**: el PDF, las marcas y los nombres se cifran en el dispositivo (AES-GCM) con una clave que va en el enlace tras `#`, que el navegador no envía al servidor. Cualquiera que tenga el enlace puede entrar. El servidor sí ve tamaños, horas y direcciones IP.
- **En el iPhone**, un enlace abre Safari y no la app instalada: para usar la app, pégalo en la biblioteca → «Añadir ▾» → «Desde un enlace».

El servidor es una función de Vercel (`api/sala.js`; lógica en `api/_salas/`, cliente en `salas.js`). Necesita, conectados al proyecto, un **Redis** (`REDIS_URL` o `KV_URL`) y un **Vercel Blob privado** (`BLOB_READ_WRITE_TOKEN`). La copia de GitHub Pages usa el servidor de Vercel. Límites: 59 MB por PDF, 700 MB en total, 20 sesiones nuevas al día por conexión y 30 personas a la vez.

**Coste cero.** Todo cabe en los planes gratuitos (Vercel Hobby y Upstash Free), que no cobran al pasarse: cortan el servicio. Como ese corte afectaría a los demás proyectos de la cuenta, el servidor lleva sus propios topes al mes (`MONTHLY` en `api/_salas/nucleo.js`): 100 horas con alguien conectado, 1.500 partes subidas, 2.000 bajadas y 300.000 órdenes de Redis. Al llegar, «Leer juntos» se para hasta el mes siguiente y el resto de la app sigue igual. Si faltan Redis o Blob, la app no ofrece la opción (`/api/sala?a=estado`).

### Novedades v24: escribir documentos y guardarlos como PDF

- **«Nuevo documento»** (pantalla de inicio, biblioteca → «Añadir ▾», menú «⋯» o Ctrl+K) abre una hoja A4 en blanco para escribir directamente, como en Word. Los archivos `.md`, `.html`, `.py`… se crean con «Nuevo archivo de texto o código…».
- **Formato**: títulos, negrita, cursiva, subrayado, tachado, color, resaltado, listas, tareas, alineación, enlaces, tablas, imágenes (botón, pegar o arrastrar), citas, líneas, fórmulas en LaTeX y saltos de página, con los atajos de Word. Lo que se pega de Word, Google Docs o una web llega limpio.
- **Se guarda solo** mientras escribes y se recupera si la app se cierra de golpe. Entra en la biblioteca (distintivo DOC y filtro «Mis documentos»), en la copia de seguridad (también en la de «solo notas») y en la sincronización.
- **«Guardar como PDF»** (`Ctrl/⌘ + P`): A4 con texto que se puede buscar, enlaces que funcionan y números de página opcionales. En la app de escritorio es un clic; en el navegador se explican los pasos. El PDF queda unido a su original y, al repetirlo, se actualiza el mismo; si tiene anotaciones tuyas, avisa y ofrece crear otro.
- El editor va incluido en la app (TipTap y KaTeX, licencia MIT), funciona sin conexión y solo se carga al abrir un documento. Detalles en `docs/editor-documentos.md`.

### Novedades v25: editar un PDF como documento

- **«Editar como documento»** (menú «⋯», Ctrl+K o el menú de cada PDF en la biblioteca) crea un documento nuevo con el contenido del PDF, entero o solo de las páginas que elijas. **El PDF original no se toca nunca**, tampoco al «Guardar como PDF»; desde el documento se vuelve a él con «Abrir el PDF original».
- **Pasa todo el texto en orden de lectura**, también a varias columnas, con los párrafos y las palabras partidas unidos; títulos, negrita, cursiva, enlaces, listas, tablas con bordes e imágenes. Los dibujos y las fórmulas de varias líneas entran como imagen. Las cabeceras, pies y números de página que se repiten se quitan.
- **Avisa antes** si el PDF está escaneado (y ofrece reconocer el texto), si es un formulario, si tiene un diseño complicado o si has añadido notas, que puedes copiar al final del documento.
- Todo se hace en el dispositivo, con progreso y botón de cancelar.

### Novedades v26: corregir texto del PDF

- **«Corregir texto»** (menú «Vista», menú «⋯» o Ctrl+K): pulsa una línea del PDF, cámbiala y guarda una copia, «… (corregido).pdf». El original no se toca. Se ve cómo queda en la propia página antes de aplicarlo, y se puede deshacer y rehacer.
- **El texto antiguo desaparece del archivo**: no se tapa, así que no sale al buscar, seleccionar ni copiar. Antes de guardar, la app abre la copia y comprueba que lo antiguo ya no está y que no ha cambiado nada fuera de esas líneas.
- **Mantiene la fuente, el tamaño y el color**. Si a la fuente del PDF le falta una letra, avisa antes de usar otra parecida; si el texto no cabe, ofrece reducirlo un poco.
- **No sirve** para páginas escaneadas, PDF protegidos ni formularios XFA, y no recoloca párrafos. Un PDF firmado pierde la firma en la copia. Detalles y límites en `docs/corregir-texto.md`.

### Pruebas

```bash
npm ci && node --test tests/*.test.mjs
```

Pruebas de navegador (incluyen arranque sin el CDN de PDF.js y una biblioteca de 81 documentos):

```bash
cd tests/e2e
npm ci
npx playwright install chromium
npx playwright test
```

Con `PORT=8823` usan otro puerto, para probar dos copias del repositorio a la vez. `node medir-conversion.mjs archivo.pdf…` dice qué parte del texto de un PDF llega al convertirlo en documento.

## Motor de dibujo

Las páginas las dibuja **Linze**, un motor de PDF propio escrito en Rust y compilado a WebAssembly (`linze.wasm`), en hilos de trabajo (`linze.js` y `linze-worker.js`). pdf.js sigue poniendo el texto seleccionable, los enlaces, el índice y los formularios, y dibuja él la página si Linze no puede con ella.

- **Elegir el motor**: «Vista → Motor de dibujo» (o los ajustes de la biblioteca, o Ctrl+K). Cambia al momento y se recuerda en ese dispositivo (`paper-motor` en `localStorage`).
- **Arranque y navegación**. Si has elegido Linze, la app aprovecha un momento libre para preparar un hilo. Los demás comparten el módulo compilado. Al hacer zoom o desplazarte, tienen prioridad las páginas visibles y se cancelan los dibujos que ya no sirven.
- **Volver atrás**. En página única y doble, el lector reutiliza hasta cuatro páginas recientes al mismo zoom y giro. Los planos lentos comparten el límite total de 40 megapíxeles en escritorio y 12 en móvil. Cambiar de documento, de capas o de motor vacía la caché. Los dibujos cancelados y los respaldos de Linze quedan fuera.
- **Zoom y vista dividida**. Al ampliar, el lector reutiliza la zona nítida mientras cubra la pantalla. Al cerrar o redimensionar el panel derecho, cancela sus dibujos pendientes. Si la página siguiente tarda en llegar, conserva la anterior hasta que haya píxeles nuevos.
- **Diagnóstico de la página**. Muestra qué motor dibujó la página que ves, cuánto tardó desde la solicitud hasta completar el lienzo y, si intervino pdf.js de respaldo, el motivo. Si la imagen estaba en caché, se indica el tiempo del dibujo original. Para comparar, se vuelve a dibujar con ambos motores al mismo zoom. Esta prueba explícita puede descargar Linze aunque uses pdf.js.

Las pruebas de navegación de `tests/e2e/layers.spec.mjs` alternan diez veces entre dos páginas ya visitadas. Adjuntan en milisegundos el tiempo desde la orden de teclado hasta actualizar el lienzo, sin incluir la composición de pantalla. Comprueban la imagen y el número de dibujos, sin imponer un tiempo fijo al equipo.

- Para actualizarlo: `cargo build --profile web -p linze-wasm --target wasm32-unknown-unknown` en el proyecto de Linze con `RUSTFLAGS="-C target-feature=+simd128"`, copiar aquí `linze_wasm.wasm` como `linze.wasm` y subir su `?v=` en `linze.js` y `sw.js`, y `CACHE` en `sw.js`.
- `linze.wasm` lleva dentro fuentes de Foxit, Liberation y BIZ UDGothic para los PDF que no incrustan las suyas, y los CMaps de Adobe; sus licencias están en `licencias/`.
