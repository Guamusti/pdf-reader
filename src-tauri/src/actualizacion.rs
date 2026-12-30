//! Actualización en el sitio para Windows sin instalador y sin cerrar una sesión abierta a la fuerza.
//!
//! Flujo:
//! - Si la app está cerrada, `scripts/actualizar.ps1` copia el ejecutable directamente encima de
//!   `%LOCALAPPDATA%\Paper Reader\paper-reader.exe`.
//! - Si la app está abierta, el script deja el binario nuevo junto al actual como
//!   `paper-reader.exe.nueva` y avisa a la instancia activa.
//! - Al pulsar «Reiniciar para actualizar» (o en el siguiente arranque cuando no haya otra instancia),
//!   este módulo aprovecha que Windows permite renombrar un `.exe` en ejecución:
//!   1) `paper-reader.exe` → `paper-reader.exe.anterior`
//!   2) `paper-reader.exe.nueva` → `paper-reader.exe`
//!   3) lanza el nuevo `paper-reader.exe` con `--esperar-pid <pid>` y cierra el antiguo.
//! - En el siguiente arranque, el binario nuevo borra `paper-reader.exe.anterior`.

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

pub const FLAG_ESPERAR_PID: &str = "--esperar-pid";

fn ruta_con_sufijo(exe: &Path, sufijo: &str) -> PathBuf {
    let mut os = OsString::from(exe.as_os_str());
    os.push(sufijo);
    PathBuf::from(os)
}

pub fn ruta_actual() -> Option<PathBuf> {
    std::env::current_exe().ok()
}

pub fn ruta_nueva() -> Option<PathBuf> {
    ruta_actual().map(|exe| ruta_con_sufijo(&exe, ".nueva"))
}

fn ruta_anterior() -> Option<PathBuf> {
    ruta_actual().map(|exe| ruta_con_sufijo(&exe, ".anterior"))
}

/// Indica si hay un binario nuevo preparado junto al ejecutable actual.
pub fn hay_actualizacion_pendiente() -> bool {
    let Some(nueva) = ruta_nueva() else {
        return false;
    };
    fs::metadata(&nueva)
        .map(|m| m.is_file() && m.len() > 0)
        .unwrap_or(false)
}

/// Borra restos de un ejecutable anterior ya sustituido.
pub fn limpiar_anterior() {
    if let Some(anterior) = ruta_anterior()
        && anterior.exists()
    {
        let _ = fs::remove_file(&anterior);
    }
}

/// Espera brevemente a que termine el proceso anterior tras un reinicio de actualización,
/// para que libere el Named Pipe de instancia única y el archivo `.anterior`.
#[cfg(windows)]
pub fn esperar_proceso_anterior(pid: u32) {
    use std::ffi::c_void;

    type Handle = *mut c_void;
    const SYNCHRONIZE: u32 = 0x0010_0000;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> Handle;
        fn WaitForSingleObject(h_handle: Handle, dw_milliseconds: u32) -> u32;
        fn CloseHandle(h_object: Handle) -> i32;
    }

    unsafe {
        let handle = OpenProcess(SYNCHRONIZE, 0, pid);
        if !handle.is_null() {
            let _ = WaitForSingleObject(handle, 5000);
            let _ = CloseHandle(handle);
        }
    }
}

#[cfg(not(windows))]
pub fn esperar_proceso_anterior(_pid: u32) {}

/// Realiza el intercambio atómico `.exe` ↔ `.exe.nueva` y lanza la versión nueva.
pub fn sustituir_y_relanzar(args_usuario: &[String]) -> Result<(), String> {
    let actual = ruta_actual().ok_or_else(|| "No se pudo determinar la ruta del ejecutable".to_string())?;
    let nueva = ruta_con_sufijo(&actual, ".nueva");
    let anterior = ruta_con_sufijo(&actual, ".anterior");

    if !fs::metadata(&nueva).map(|m| m.is_file() && m.len() > 0).unwrap_or(false) {
        return Err("No hay ninguna actualización preparada".to_string());
    }

    if anterior.exists() {
        let _ = fs::remove_file(&anterior);
    }

    fs::rename(&actual, &anterior)
        .map_err(|e| format!("No se pudo apartar el ejecutable actual: {e}"))?;

    if let Err(e) = fs::rename(&nueva, &actual) {
        // Deshacer si algo falló al colocar el nuevo ejecutable.
        let _ = fs::rename(&anterior, &actual);
        return Err(format!("No se pudo colocar el ejecutable nuevo: {e}"));
    }

    let pid = std::process::id().to_string();
    let mut cmd = Command::new(&actual);
    cmd.arg(FLAG_ESPERAR_PID).arg(pid);
    for arg in args_usuario {
        cmd.arg(arg);
    }
    cmd.spawn().map_err(|e| {
        // Si no se puede arrancar la nueva versión, restauramos la anterior.
        let _ = fs::rename(&actual, &nueva);
        let _ = fs::rename(&anterior, &actual);
        format!("No se pudo iniciar la nueva versión: {e}")
    })?;

    Ok(())
}

/// Aplica una actualización preparada al iniciar (cuando no hay otra instancia abierta).
/// Devuelve `true` si ya relanzó la nueva versión y este proceso debe salir.
pub fn aplicar_al_arrancar(args_usuario: &[String]) -> bool {
    if !hay_actualizacion_pendiente() {
        return false;
    }
    sustituir_y_relanzar(args_usuario).is_ok()
}
