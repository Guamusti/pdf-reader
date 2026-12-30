# Compila Paper Reader de escritorio y actualiza %LOCALAPPDATA%\Paper Reader\paper-reader.exe
# sin instalador, sin perder datos y sin cerrar la app de golpe si está abierta.
param(
    [switch]$SinCompilar
)

$ErrorActionPreference = "Stop"

$raiz = Split-Path -Parent $PSScriptRoot
Push-Location $raiz
try {
    $tauriCmd = Join-Path $raiz "desktop\node_modules\.bin\tauri.cmd"
    if (-not (Test-Path -LiteralPath $tauriCmd)) {
        Write-Output "Instalando dependencias de escritorio (desktop/)..."
        & npm --prefix desktop install
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }

    if (-not $SinCompilar) {
        & $tauriCmd build --no-bundle
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }

    $binarioCompilado = Join-Path $raiz "src-tauri\target\release\paper-reader.exe"
    if (-not (Test-Path -LiteralPath $binarioCompilado)) {
        throw "No se encontró el binario compilado en $binarioCompilado"
    }

    $carpetaDestino = Join-Path $env:LOCALAPPDATA "Paper Reader"
    $destino = Join-Path $carpetaDestino "paper-reader.exe"
    $destinoNueva = "$destino.nueva"
    $destinoAnterior = "$destino.anterior"

    New-Item -ItemType Directory -Force -Path $carpetaDestino | Out-Null

    $abierta = Get-Process -Name "paper-reader" -ErrorAction SilentlyContinue
    if ($abierta) {
        # No cerramos la ventana de golpe: dejamos la versión nueva preparada y avisamos a la app.
        Copy-Item -LiteralPath $binarioCompilado -Destination $destinoNueva -Force

        try {
            $pipe = New-Object System.IO.Pipes.NamedPipeClientStream(".", "PaperReader.SingleInstance.v1", [System.IO.Pipes.PipeDirection]::Out)
            $pipe.Connect(1500)
            $writer = New-Object System.IO.StreamWriter($pipe)
            $writer.AutoFlush = $true
            $writer.WriteLine('{"archivos":[],"actualizacion":true}')
            $writer.Dispose()
            $pipe.Dispose()
        } catch {
            # Si la instancia no respondió al aviso instantáneo, lo detectará al recuperar el foco o al reiniciar.
        }

        Write-Output "Paper Reader está abierto: versión nueva preparada en $destinoNueva."
        Write-Output "Usa el botón «Reiniciar para actualizar» dentro de la app, o se aplicará en el próximo arranque."
    } else {
        Copy-Item -LiteralPath $binarioCompilado -Destination $destino -Force
        if (Test-Path -LiteralPath $destinoNueva) { Remove-Item -LiteralPath $destinoNueva -Force -ErrorAction SilentlyContinue }
        if (Test-Path -LiteralPath $destinoAnterior) { Remove-Item -LiteralPath $destinoAnterior -Force -ErrorAction SilentlyContinue }
        Write-Output "Paper Reader actualizado en $destino"
    }

    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "instalar-accesos.ps1") -Ejecutable $destino
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}
