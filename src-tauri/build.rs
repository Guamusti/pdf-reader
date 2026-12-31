fn main() {
    // Solo estos comandos existen para la página, y cada uno necesita su permiso
    // en capabilities/default.json.
    let comandos = tauri_build::AppManifest::new().commands(&[
        "archivos_pendientes",
        "leer_archivo_autorizado",
        "hay_actualizacion_pendiente",
        "reiniciar_para_actualizar",
        "crear_pdf",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(comandos))
        .expect("no se pudo preparar la compilación de Tauri");
}
