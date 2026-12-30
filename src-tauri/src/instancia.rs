//! Instancia única en Windows mediante Named Pipe ligero.
//! Si Paper Reader ya está abierto, reenvía los archivos recibidos (o el aviso de actualización)
//! a la ventana abierta y sale de inmediato.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct MensajeInstancia {
    #[serde(default)]
    pub archivos: Vec<String>,
    #[serde(default)]
    pub actualizacion: bool,
}

#[cfg(windows)]
mod imp {
    use std::ffi::{OsStr, c_void};
    use std::io::Write;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use std::thread;

    use super::MensajeInstancia;

    #[cfg(debug_assertions)]
    const NOMBRE_PIPE: &str = r"\\.\pipe\PaperReader.Dev.SingleInstance.v1";
    #[cfg(not(debug_assertions))]
    const NOMBRE_PIPE: &str = r"\\.\pipe\PaperReader.SingleInstance.v1";

    type Handle = *mut c_void;
    const INVALID_HANDLE_VALUE: Handle = -1isize as Handle;
    const PIPE_ACCESS_INBOUND: u32 = 0x0000_0001;
    const PIPE_TYPE_BYTE: u32 = 0x0000_0000;
    const PIPE_READMODE_BYTE: u32 = 0x0000_0000;
    const PIPE_WAIT: u32 = 0x0000_0000;
    const ERROR_PIPE_CONNECTED: i32 = 535;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateNamedPipeW(
            lp_name: *const u16,
            dw_open_mode: u32,
            dw_pipe_mode: u32,
            n_max_instances: u32,
            n_out_buffer_size: u32,
            n_in_buffer_size: u32,
            n_default_time_out: u32,
            lp_security_attributes: *const c_void,
        ) -> Handle;
        fn ConnectNamedPipe(h_named_pipe: Handle, lp_overlapped: *mut c_void) -> i32;
        fn DisconnectNamedPipe(h_named_pipe: Handle) -> i32;
        fn ReadFile(
            h_file: Handle,
            lp_buffer: *mut u8,
            n_number_of_bytes_to_read: u32,
            lp_number_of_bytes_read: *mut u32,
            lp_overlapped: *mut c_void,
        ) -> i32;
        fn CloseHandle(h_object: Handle) -> i32;
    }

    fn a_wide_z(s: &str) -> Vec<u16> {
        let mut v: Vec<u16> = OsStr::new(s).encode_wide().collect();
        v.push(0);
        v
    }

    /// Intenta avisar a una instancia ya abierta de Paper Reader.
    /// Devuelve `true` si se entregó el mensaje (el proceso actual debe salir).
    pub fn notificar_instancia_existente(mensaje: &MensajeInstancia) -> bool {
        let Ok(mut pipe) = std::fs::OpenOptions::new().write(true).open(NOMBRE_PIPE) else {
            return false;
        };
        let Ok(json) = serde_json::to_string(mensaje) else {
            return false;
        };
        let _ = pipe.write_all(json.as_bytes());
        let _ = pipe.write_all(b"\n");
        let _ = pipe.flush();
        true
    }

    /// Lanza un hilo en segundo plano que recibe peticiones de nuevas instancias o del script de actualización.
    pub fn iniciar_servidor_instancia<F>(al_recibir: F)
    where
        F: Fn(MensajeInstancia) + Send + Sync + 'static,
    {
        let wide = a_wide_z(NOMBRE_PIPE);
        thread::spawn(move || {
            loop {
                let handle = unsafe {
                    CreateNamedPipeW(
                        wide.as_ptr(),
                        PIPE_ACCESS_INBOUND,
                        PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
                        4,
                        0,
                        65536,
                        0,
                        ptr::null(),
                    )
                };
                if handle == INVALID_HANDLE_VALUE {
                    thread::sleep(std::time::Duration::from_millis(500));
                    continue;
                }

                let conectado = unsafe { ConnectNamedPipe(handle, ptr::null_mut()) };
                let last_err = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
                if conectado != 0 || last_err == ERROR_PIPE_CONNECTED {
                    let mut acumulado = Vec::new();
                    let mut buf = [0u8; 4096];
                    loop {
                        let mut leidos: u32 = 0;
                        let ok = unsafe {
                            ReadFile(
                                handle,
                                buf.as_mut_ptr(),
                                buf.len() as u32,
                                &mut leidos,
                                ptr::null_mut(),
                            )
                        };
                        if ok == 0 || leidos == 0 {
                            break;
                        }
                        acumulado.extend_from_slice(&buf[..leidos as usize]);
                        if acumulado.len() > 256 * 1024 {
                            break;
                        }
                    }

                    let texto = String::from_utf8_lossy(&acumulado).trim().to_string();
                    if let Ok(msg) = serde_json::from_str::<MensajeInstancia>(&texto) {
                        al_recibir(msg);
                    } else if !texto.is_empty() {
                        al_recibir(MensajeInstancia {
                            archivos: vec![texto],
                            actualizacion: false,
                        });
                    } else {
                        al_recibir(MensajeInstancia::default());
                    }

                    unsafe { DisconnectNamedPipe(handle) };
                }

                unsafe { CloseHandle(handle) };
            }
        });
    }
}

#[cfg(not(windows))]
mod imp {
    use super::MensajeInstancia;

    pub fn notificar_instancia_existente(_mensaje: &MensajeInstancia) -> bool {
        false
    }

    pub fn iniciar_servidor_instancia<F>(_al_recibir: F)
    where
        F: Fn(MensajeInstancia) + Send + Sync + 'static,
    {
    }
}

pub use imp::{iniciar_servidor_instancia, notificar_instancia_existente};
