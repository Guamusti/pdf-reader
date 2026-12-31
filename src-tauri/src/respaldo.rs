//! Copia de la biblioteca justo después de actualizar a la primera versión con editor de documentos.
//!
//! Cuando la actualización se aplica con «Reiniciar para actualizar», nadie ha podido copiar antes
//! los datos con la app cerrada. Este es el momento: la versión anterior ya ha salido y la nueva aún
//! no ha abierto la biblioteca. Se hace una sola vez y nunca impide arrancar.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

const NOMBRE: &str = "biblioteca-antes-de-documentos";

/// Cachés que WebView2 vuelve a crear solo.
const PRESCINDIBLES: &[&str] = &["Cache", "Code Cache", "GPUCache", "GrShaderCache", "ShaderCache", "DawnWebGPUCache", "DawnGraphiteCache", "Crashpad"];

pub fn copiar_biblioteca_una_vez() {
    let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) else {
        return;
    };
    let origen = local.join(crate::AUMID);
    let destino = local.join("Paper Reader").join("copias").join(NOMBRE);
    if !origen.is_dir() || destino.exists() {
        return;
    }
    // WebView2 puede tardar un poco en soltar los archivos de la ventana anterior.
    let a_medias = destino.with_extension("a-medias");
    for intento in 0..8 {
        let _ = fs::remove_dir_all(&a_medias);
        match copiar(&origen, &a_medias) {
            Ok(()) => {
                let _ = fs::rename(&a_medias, &destino);
                return;
            }
            Err(_) if intento < 7 => thread::sleep(Duration::from_millis(500)),
            Err(error) => eprintln!("No se pudo copiar la biblioteca: {error}"),
        }
    }
    let _ = fs::remove_dir_all(&a_medias);
}

fn copiar(origen: &Path, destino: &Path) -> io::Result<()> {
    fs::create_dir_all(destino)?;
    for entrada in fs::read_dir(origen)? {
        let entrada = entrada?;
        let nombre = entrada.file_name();
        if nombre.to_str().is_some_and(|n| PRESCINDIBLES.contains(&n) || n == "lockfile") {
            continue;
        }
        let final_ = destino.join(&nombre);
        if entrada.file_type()?.is_dir() {
            copiar(&entrada.path(), &final_)?;
        } else {
            fs::copy(entrada.path(), &final_)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::copiar;
    use std::fs;

    #[test]
    fn copia_los_datos_y_salta_las_caches() {
        let base = std::env::temp_dir().join(format!("paper-respaldo-{}", std::process::id()));
        let (origen, destino) = (base.join("a"), base.join("b"));
        fs::create_dir_all(origen.join("IndexedDB/x")).unwrap();
        fs::create_dir_all(origen.join("Cache")).unwrap();
        fs::write(origen.join("IndexedDB/x/1.ldb"), b"datos").unwrap();
        fs::write(origen.join("Cache/f"), b"nada").unwrap();
        copiar(&origen, &destino).unwrap();
        assert_eq!(fs::read(destino.join("IndexedDB/x/1.ldb")).unwrap(), b"datos");
        assert!(!destino.join("Cache").exists());
        fs::remove_dir_all(&base).unwrap();
    }
}
