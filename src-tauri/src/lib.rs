//! Capa nativa mínima de Paper Reader en Tauri v2.
//!
//! Principios de seguridad:
//! - El frontend nunca puede pedir rutas arbitrarias del disco: Rust solo entrega archivos que el
//!   sistema operativo ha autorizado explícitamente (argumentos de arranque, segunda instancia o
//!   arrastrar y soltar sobre la ventana) mediante identificadores opacos de un solo uso.
//! - Los documentos HTML y PDF viven aislados del canal IPC nativo.

mod actualizacion;
mod instancia;
mod pdf;
mod respaldo;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;
use tauri::{AppHandle, DragDropEvent, Emitter, Manager, State, WindowEvent};

use instancia::{MensajeInstancia, iniciar_servidor_instancia, notificar_instancia_existente};

/// Identificador estable del proceso en Windows (barra de tareas, Smooth y menú Inicio).
pub const AUMID: &str = "dev.guamusti.paper-reader";

/// Tope defensivo para evitar lecturas desmedidas de memoria al importar un archivo local.
const MAX_TAMANO_ARCHIVO: u64 = 512 * 1024 * 1024;

/// Extensiones que Paper Reader sabe abrir (coinciden con el selector de archivos del lector).
const EXTENSIONES_ADMITIDAS: &[&str] = &[
    "pdf", "epub", "md", "markdown", "html", "htm", "xhtml", "tex", "sty", "cls", "bib", "txt",
    "csv", "tsv", "json", "yaml", "yml", "xml", "toml", "ini", "sql", "py", "pyw", "c", "h", "cpp",
    "cc", "cxx", "hpp", "hh", "java", "cs", "go", "rs", "js", "mjs", "cjs", "jsx", "ts", "tsx",
    "css", "scss", "sh", "bash", "zsh", "ps1", "paperbackup", "paperdoc",
];

/// Imágenes que se pueden soltar sobre un documento abierto en el editor.
const EXTENSIONES_IMAGEN: &[&str] = &["png", "jpg", "jpeg", "gif", "webp"];

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchivoAutorizado {
    pub token: String,
    pub nombre: String,
    pub tipo: String,
    pub tamano: u64,
}

/// Imágenes soltadas sobre la ventana y punto donde se soltaron, en píxeles físicos.
#[derive(Clone, Debug, Serialize)]
struct ImagenesSoltadas {
    archivos: Vec<ArchivoAutorizado>,
    x: f64,
    y: f64,
}

struct EstadoApp {
    autorizados: Mutex<HashMap<String, PathBuf>>,
    pendientes: Mutex<Vec<ArchivoAutorizado>>,
    secuencia: AtomicU64,
    semilla: u64,
}

impl EstadoApp {
    fn nuevo() -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        let semilla = nanos ^ ((std::process::id() as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15));
        Self {
            autorizados: Mutex::new(HashMap::new()),
            pendientes: Mutex::new(Vec::new()),
            secuencia: AtomicU64::new(1),
            semilla,
        }
    }

    fn autorizar_rutas(&self, rutas: &[PathBuf]) -> Vec<ArchivoAutorizado> {
        self.autorizar(rutas, EXTENSIONES_ADMITIDAS)
    }

    fn autorizar(&self, rutas: &[PathBuf], extensiones: &[&str]) -> Vec<ArchivoAutorizado> {
        let mut lista = Vec::new();
        for ruta in rutas {
            let Ok(canon) = fs::canonicalize(ruta) else {
                continue;
            };
            let Ok(meta) = fs::metadata(&canon) else {
                continue;
            };
            if !meta.is_file() || meta.len() > MAX_TAMANO_ARCHIVO {
                continue;
            }
            if !extension_en(&canon, extensiones) {
                continue;
            }
            let Some(nombre) = canon.file_name().and_then(|n| n.to_str()).map(str::to_string) else {
                continue;
            };
            let tipo = mime_por_extension(&canon).to_string();
            let seq = self.secuencia.fetch_add(1, Ordering::Relaxed);
            let token = format!("{:016x}-{seq}", self.semilla ^ seq.wrapping_mul(0x517C_C1B7_2722_0A95));
            if let Ok(mut mapa) = self.autorizados.lock() {
                mapa.insert(token.clone(), canon);
            }
            lista.push(ArchivoAutorizado {
                token,
                nombre,
                tipo,
                tamano: meta.len(),
            });
        }
        lista
    }

    fn encolar_pendientes(&self, archivos: Vec<ArchivoAutorizado>) {
        if archivos.is_empty() {
            return;
        }
        if let Ok(mut cola) = self.pendientes.lock() {
            cola.extend(archivos);
        }
    }

    fn tomar_pendientes(&self) -> Vec<ArchivoAutorizado> {
        self.pendientes
            .lock()
            .map(|mut cola| std::mem::take(&mut *cola))
            .unwrap_or_default()
    }

    fn consumir_token(&self, token: &str) -> Option<PathBuf> {
        self.autorizados.lock().ok()?.remove(token)
    }
}

fn extension_en(ruta: &Path, extensiones: &[&str]) -> bool {
    let Some(ext) = ruta.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    let lower = ext.to_ascii_lowercase();
    extensiones.contains(&lower.as_str())
}

fn mime_por_extension(ruta: &Path) -> &'static str {
    let ext = ruta
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "pdf" => "application/pdf",
        "epub" => "application/epub+zip",
        "md" | "markdown" => "text/markdown",
        "html" | "htm" => "text/html",
        "xhtml" => "application/xhtml+xml",
        "json" => "application/json",
        "csv" => "text/csv",
        "txt" => "text/plain",
        "paperdoc" => "application/vnd.paper-reader.document+json",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        _ => "application/octet-stream",
    }
}

/// Fija el AppUserModelID en Windows para que la barra de tareas y Smooth agrupen la ventana
/// con el acceso directo anclado de Paper Reader.
#[cfg(windows)]
fn establecer_aumid_windows() {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SetCurrentProcessExplicitAppUserModelID(app_id: *const u16) -> i32;
    }

    let mut wide: Vec<u16> = OsStr::new(AUMID).encode_wide().collect();
    wide.push(0);
    unsafe {
        let _ = SetCurrentProcessExplicitAppUserModelID(wide.as_ptr());
    }
}

#[cfg(not(windows))]
fn establecer_aumid_windows() {}

struct ArgumentosArranque {
    esperar_pid: Option<u32>,
    archivos: Vec<String>,
}

fn leer_argumentos() -> ArgumentosArranque {
    let mut esperar_pid = None;
    let mut archivos = Vec::new();
    let mut it = std::env::args().skip(1);
    while let Some(arg) = it.next() {
        if arg == actualizacion::FLAG_ESPERAR_PID {
            if let Some(valor) = it.next() {
                esperar_pid = valor.parse::<u32>().ok();
            }
            continue;
        }
        let limpio = arg.trim().trim_matches('"');
        if limpio.is_empty() || limpio.starts_with("--") {
            continue;
        }
        let pb = PathBuf::from(limpio);
        if pb.is_file() {
            archivos.push(limpio.to_string());
        }
    }
    ArgumentosArranque {
        esperar_pid,
        archivos,
    }
}

/// Devuelve los archivos que llegaron antes de que el frontend terminara de arrancar.
#[tauri::command]
fn archivos_pendientes(estado: State<'_, EstadoApp>) -> Vec<ArchivoAutorizado> {
    estado.tomar_pendientes()
}

/// Lee los bytes de un archivo previamente autorizado por el sistema operativo.
/// El token es de un solo uso y nunca acepta rutas proporcionadas por JavaScript.
#[tauri::command]
async fn leer_archivo_autorizado(
    token: String,
    estado: State<'_, EstadoApp>,
) -> Result<tauri::ipc::Response, String> {
    let Some(ruta) = estado.consumir_token(&token) else {
        return Err("Archivo no autorizado o ya leído".to_string());
    };
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let meta = fs::metadata(&ruta).map_err(|e| format!("No se pudo inspeccionar el archivo: {e}"))?;
        if !meta.is_file() {
            return Err("La ruta no corresponde a un archivo".to_string());
        }
        if meta.len() > MAX_TAMANO_ARCHIVO {
            return Err("El archivo supera el tamaño máximo admitido".to_string());
        }
        fs::read(&ruta).map_err(|e| format!("No se pudo leer el archivo: {e}"))
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(tauri::ipc::Response::new(bytes))
}

/// Bytes del PDF de lo que la ventana tiene preparado para imprimir. No recibe rutas ni opciones:
/// quien decide dónde se guarda es la propia biblioteca de la app.
#[tauri::command]
async fn crear_pdf(ventana: tauri::WebviewWindow) -> Result<tauri::ipc::Response, String> {
    pdf::imprimir(ventana).await.map(tauri::ipc::Response::new)
}

/// Indica si `npm run actualizar` ha dejado una versión nueva lista junto al ejecutable.
#[tauri::command]
fn hay_actualizacion_pendiente() -> bool {
    actualizacion::hay_actualizacion_pendiente()
}

/// Aplica la actualización preparada y reinicia Paper Reader conservando la biblioteca.
#[tauri::command]
fn reiniciar_para_actualizar(app: AppHandle) -> Result<(), String> {
    actualizacion::sustituir_y_relanzar(&[])?;
    app.exit(0);
    Ok(())
}

fn enfocar_ventana(app: &AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(win) = h.get_webview_window("main") {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    establecer_aumid_windows();

    let args = leer_argumentos();
    if let Some(pid) = args.esperar_pid {
        actualizacion::esperar_proceso_anterior(pid);
        // Recién actualizada desde una versión sin editor: copia de la biblioteca antes de abrirla.
        respaldo::copiar_biblioteca_una_vez();
    }
    actualizacion::limpiar_anterior();

    // Instancia única: si ya hay una ventana abierta, le enviamos los archivos y salimos.
    let mensaje_inicio = MensajeInstancia {
        archivos: args.archivos.clone(),
        actualizacion: false,
    };
    if notificar_instancia_existente(&mensaje_inicio) {
        return;
    }

    // Si hay una versión preparada (`.nueva`) y esta es la única instancia, la aplicamos antes de abrir la ventana.
    if actualizacion::aplicar_al_arrancar(&args.archivos) {
        return;
    }

    let estado = EstadoApp::nuevo();
    let iniciales: Vec<PathBuf> = args.archivos.iter().map(PathBuf::from).collect();
    let autorizados_inicio = estado.autorizar_rutas(&iniciales);
    estado.encolar_pendientes(autorizados_inicio);

    tauri::Builder::default()
        .manage(estado)
        .setup(|app| {
            let handle_pipe = app.handle().clone();
            iniciar_servidor_instancia(move |msg| {
                if msg.actualizacion {
                    let _ = handle_pipe.emit("paper:actualizacion-lista", ());
                    return;
                }
                enfocar_ventana(&handle_pipe);
                if !msg.archivos.is_empty() {
                    let rutas: Vec<PathBuf> = msg.archivos.iter().map(PathBuf::from).collect();
                    let estado = handle_pipe.state::<EstadoApp>();
                    let autorizados = estado.autorizar_rutas(&rutas);
                    if !autorizados.is_empty() {
                        let _ = handle_pipe.emit("paper:abrir-archivos", autorizados);
                    }
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::DragDrop(DragDropEvent::Enter { .. }) => {
                let _ = window.emit("paper:arrastre-sobre", true);
            }
            WindowEvent::DragDrop(DragDropEvent::Leave) => {
                let _ = window.emit("paper:arrastre-sobre", false);
            }
            WindowEvent::DragDrop(DragDropEvent::Drop { paths, position }) => {
                let _ = window.emit("paper:arrastre-sobre", false);
                let estado = window.state::<EstadoApp>();
                let autorizados = estado.autorizar_rutas(paths);
                if !autorizados.is_empty() {
                    let _ = window.emit("paper:abrir-archivos", autorizados);
                }
                let archivos = estado.autorizar(paths, EXTENSIONES_IMAGEN);
                if !archivos.is_empty() {
                    let soltadas = ImagenesSoltadas { archivos, x: position.x, y: position.y };
                    let _ = window.emit("paper:soltar-imagenes", soltadas);
                }
            }
            WindowEvent::Focused(true) if actualizacion::hay_actualizacion_pendiente() => {
                let _ = window.emit("paper:actualizacion-lista", ());
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            archivos_pendientes,
            leer_archivo_autorizado,
            hay_actualizacion_pendiente,
            reiniciar_para_actualizar,
            crear_pdf,
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar Paper Reader");
}
