# Paper Reader de escritorio: instalación, datos y actualizaciones

## Ruta instalada y actualización local

- **Ejecutable fijo**: `%LOCALAPPDATA%\Paper Reader\paper-reader.exe`
- **Acceso directo**: `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Paper Reader (Escritorio).lnk` (AUMID `dev.guamusti.paper-reader`)
- **Datos de la app (WebView2, IndexedDB y ajustes)**: `%LOCALAPPDATA%\dev.guamusti.paper-reader\EBWebView`
- **Asociación en Windows**: registrada solo en «Abrir con» (`HKCU\Software\Classes`) para `.pdf`, `.epub`, `.md` y `.markdown`, sin cambiar el lector de PDF predeterminado.

Para compilar y actualizar sin instalador y sin perder datos ni el anclado:

```powershell
npm run actualizar
```

- Si Paper Reader está cerrado, sustituye `paper-reader.exe` directamente.
- Si Paper Reader está abierto, **no lo cierra**: deja `paper-reader.exe.nueva` preparada y muestra el aviso **«Reiniciar para actualizar»** dentro de la app (o se aplica sola la próxima vez que la abras).

---

## Traer tu biblioteca y notas desde la PWA de Chrome

La app de escritorio usa su propio almacenamiento local (no toca el perfil de Chrome ni borra la PWA). Tienes dos formas limpias de traer tus documentos y notas:

### Opción A — Copia de seguridad completa (`.paperbackup`, la más rápida para una sola migración)
1. Abre la **PWA de Paper Reader en Chrome**.
2. Ve a **Biblioteca → Ajustes → Copia de seguridad y sincronización** (o `Ctrl+K` → *Copia de seguridad y sincronización*).
3. Pulsa **Exportar copia completa** (incluye PDFs, anotaciones, notas, pizarra, tarjetas, carpetas y ajustes; opcionalmente cifrada). Guarda el archivo `.paperbackup`.
4. Abre **Paper Reader (Escritorio)** → **Biblioteca → Ajustes → Copia de seguridad y sincronización** → **Restaurar copia** y elige ese `.paperbackup`.

### Opción B — Sincronización por carpeta (para mantener PWA y escritorio sincronizados)
1. En la **PWA de Chrome**, ve a **Copia de seguridad y sincronización** → **Sincronizar con una carpeta** y elige una carpeta local (o de Dropbox/Drive/OneDrive).
2. Espera a que termine la primera sincronización.
3. En **Paper Reader (Escritorio)**, abre el mismo panel, elige **la misma carpeta** (y la misma contraseña si activaste cifrado) y pulsa **Sincronizar ahora**.

---

## Actualización automática desde GitHub Releases (documentación, NO activada)

> **Estado actual**: desactivada a propósito. No se han creado claves de firma ni workflows de publicación.

Cuando decidas activar actualizaciones automáticas desde GitHub Releases en una fase futura:

1. **Generar un par de claves de firma (`minisign`)** fuera del repositorio (la clave privada nunca se sube a git; solo se guarda como secreto `TAURI_SIGNING_PRIVATE_KEY` en GitHub Actions):
   ```powershell
   npx --prefix desktop tauri signer generate -w "$env:USERPROFILE\.tauri\paper-reader.key"
   ```
2. **Añadir el plugin oficial `tauri-plugin-updater`** en `src-tauri/Cargo.toml` y habilitar `"createUpdaterArtifacts": true` en `bundle` de `src-tauri/tauri.conf.json`.
3. **Configurar el endpoint en `src-tauri/tauri.conf.json`**:
   ```json
   "plugins": {
     "updater": {
       "active": true,
       "pubkey": "<CLAVE_PUBLICA_MINISIGN>",
       "endpoints": [
         "https://github.com/Guamusti/pdf-reader/releases/latest/download/latest.json"
       ]
     }
   }
   ```
4. **Permisos**: añadir `"updater:default"` únicamente en `src-tauri/capabilities/default.json` (solo ventana `"main"`).
5. **Flujo de publicación**: un workflow de GitHub Actions en etiquetas `v*` compila con `tauri-apps/tauri-action`, firma el binario con `TAURI_SIGNING_PRIVATE_KEY` y sube el instalador/binario junto con `latest.json` a GitHub Releases.
6. **Comportamiento en la app**: al arrancar en segundo plano consulta `latest.json`, descarga y verifica la firma antes de ofrecer **«Reiniciar para actualizar»**.
