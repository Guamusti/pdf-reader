//! PDF de un documento propio con la impresión de WebView2: un clic, sin diálogos y con texto real.
//!
//! La página prepara antes la hoja que se va a imprimir (`#docPrint`); aquí solo se piden los bytes
//! y se devuelven en memoria, sin escribir ningún archivo.

/// Tope de espera: un documento largo con muchas imágenes tarda unos segundos.
#[cfg(windows)]
const ESPERA: std::time::Duration = std::time::Duration::from_secs(120);

#[cfg(windows)]
pub async fn imprimir(ventana: tauri::WebviewWindow) -> Result<Vec<u8>, String> {
    let (enviar, recibir) = std::sync::mpsc::channel::<Result<Vec<u8>, String>>();
    ventana
        .with_webview(move |vista| {
            let aviso = enviar.clone();
            if let Err(error) = unsafe { iniciar(&vista.controller(), enviar) } {
                let _ = aviso.send(Err(format!("WebView2 no pudo crear el PDF: {error}")));
            }
        })
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        recibir
            .recv_timeout(ESPERA)
            .map_err(|_| "El PDF está tardando demasiado".to_string())?
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
unsafe fn iniciar(
    controlador: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    enviar: std::sync::mpsc::Sender<Result<Vec<u8>, String>>,
) -> windows::core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_2, ICoreWebView2_16, ICoreWebView2Environment6,
    };
    use webview2_com::PrintToPdfStreamCompletedHandler;
    use windows::core::Interface;

    unsafe {
        let vista = controlador.CoreWebView2()?;
        let entorno: ICoreWebView2Environment6 =
            vista.cast::<ICoreWebView2_2>()?.Environment()?.cast()?;
        let ajustes = entorno.CreatePrintSettings()?;
        ajustes.SetShouldPrintBackgrounds(true)?;
        ajustes.SetShouldPrintHeaderAndFooter(false)?;
        // A4 en pulgadas; los márgenes son los de la regla `@page` (25 mm), que aquí se repiten.
        ajustes.SetPageWidth(210.0 / 25.4)?;
        ajustes.SetPageHeight(297.0 / 25.4)?;
        let margen = 25.0 / 25.4;
        ajustes.SetMarginTop(margen)?;
        ajustes.SetMarginBottom(margen)?;
        ajustes.SetMarginLeft(margen)?;
        ajustes.SetMarginRight(margen)?;
        let al_terminar = PrintToPdfStreamCompletedHandler::create(Box::new(move |resultado, flujo| {
            let bytes = resultado
                .and_then(|()| flujo.ok_or_else(windows::core::Error::empty))
                .and_then(|flujo| leer_flujo(&flujo))
                .map_err(|e| format!("WebView2 no pudo crear el PDF: {e}"));
            let _ = enviar.send(bytes);
            Ok(())
        }));
        vista.cast::<ICoreWebView2_16>()?.PrintToPdfStream(&ajustes, &al_terminar)
    }
}

#[cfg(windows)]
fn leer_flujo(flujo: &windows::Win32::System::Com::IStream) -> windows::core::Result<Vec<u8>> {
    use windows::Win32::System::Com::STREAM_SEEK_SET;

    let mut bytes = Vec::new();
    let mut trozo = vec![0u8; 256 * 1024];
    unsafe {
        flujo.Seek(0, STREAM_SEEK_SET, None)?;
        loop {
            let mut leidos = 0u32;
            flujo
                .Read(trozo.as_mut_ptr().cast(), trozo.len() as u32, Some(&mut leidos))
                .ok()?;
            if leidos == 0 {
                return Ok(bytes);
            }
            bytes.extend_from_slice(&trozo[..leidos as usize]);
        }
    }
}

#[cfg(not(windows))]
pub async fn imprimir(_ventana: tauri::WebviewWindow) -> Result<Vec<u8>, String> {
    Err("Crear el PDF con un clic solo está disponible en Windows".to_string())
}
