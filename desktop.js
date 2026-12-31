// Capa opcional para Paper Reader de escritorio (Tauri v2).
// En la PWA (navegador, móvil, iPhone) no hace nada: el mismo código sirve para todo.

export const esEscritorio = () => Boolean(globalThis.__TAURI__?.core?.invoke);

const invoke = (cmd, args) => globalThis.__TAURI__.core.invoke(cmd, args);
const listen = (event, handler) => globalThis.__TAURI__.event.listen(event, handler);

async function leerArchivoAutorizado(item) {
  const bytes = await invoke("leer_archivo_autorizado", { token: item.token });
  return new File([bytes], item.nombre, { type: item.tipo || "application/octet-stream" });
}

export async function conectarEscritorio({ alAbrirArchivos, alHaberActualizacion, alCambiarArrastre, alSoltarImagenes } = {}) {
  if (!esEscritorio()) {
    return {
      activo: false,
      reiniciarParaActualizar: async () => false,
    };
  }

  let procesando = Promise.resolve();
  const entregar = (lista) => {
    if (!Array.isArray(lista) || !lista.length) return Promise.resolve(false);
    const tarea = procesando.then(async () => {
      const archivos = [];
      for (const item of lista) {
        try {
          archivos.push(await leerArchivoAutorizado(item));
        } catch (error) {
          console.warn("No se pudo abrir un archivo desde el sistema", error);
        }
      }
      if (!archivos.length) return false;
      await alAbrirArchivos?.(archivos);
      return true;
    });
    procesando = tarea.catch(() => false);
    return tarea;
  };

  let avisada = false;
  const avisarActualizacion = () => {
    if (avisada) return;
    avisada = true;
    alHaberActualizacion?.();
  };

  await listen("paper:abrir-archivos", (evento) => {
    entregar(evento.payload);
  }).catch(() => {});

  await listen("paper:actualizacion-lista", () => {
    avisarActualizacion();
  }).catch(() => {});

  await listen("paper:arrastre-sobre", (evento) => {
    alCambiarArrastre?.(Boolean(evento.payload));
  }).catch(() => {});

  // Imágenes soltadas sobre la ventana: van al documento abierto, si lo hay.
  await listen("paper:soltar-imagenes", async (evento) => {
    const { archivos = [], x = 0, y = 0 } = evento.payload || {};
    const imagenes = [];
    for (const item of archivos) {
      try {
        imagenes.push(await leerArchivoAutorizado(item));
      } catch (error) {
        console.warn("No se pudo leer una imagen soltada", error);
      }
    }
    if (imagenes.length) alSoltarImagenes?.(imagenes, x / devicePixelRatio, y / devicePixelRatio);
  }).catch(() => {});

  const iniciales = await invoke("archivos_pendientes").catch(() => []);
  if (iniciales?.length) {
    await entregar(iniciales);
  }

  if (await invoke("hay_actualizacion_pendiente").catch(() => false)) {
    avisarActualizacion();
  }

  return {
    activo: true,
    // Bytes del PDF de lo que la página tiene preparado para imprimir.
    imprimirPdf: () => invoke("crear_pdf"),
    reiniciarParaActualizar: async () => {
      await invoke("reiniciar_para_actualizar");
      return true;
    },
  };
}
