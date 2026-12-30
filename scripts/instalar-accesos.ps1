# Crea el acceso directo en el menú Inicio (con AppUserModelID estable) y registra
# Paper Reader en «Abrir con» (HKCU) para PDF, EPUB y Markdown, sin tocar el
# lector de PDF predeterminado del usuario.
param(
    [string]$Ejecutable = (Join-Path $env:LOCALAPPDATA "Paper Reader\paper-reader.exe"),
    [string]$Aumid = "dev.guamusti.paper-reader"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $Ejecutable)) {
    throw "No existe el ejecutable en $Ejecutable"
}

$carpetaApp = Split-Path -Parent $Ejecutable
$menuInicio = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
$accesoDirecto = Join-Path $menuInicio "Paper Reader (Escritorio).lnk"

# Crear acceso directo en el menú Inicio distinguible de la PWA de Chrome.
$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut($accesoDirecto)
$lnk.TargetPath = $Ejecutable
$lnk.WorkingDirectory = $carpetaApp
$lnk.IconLocation = "$Ejecutable,0"
$lnk.Description = "Paper Reader (app de escritorio con motor Linze)"
$lnk.Save()

# Fijar System.AppUserModel.ID en el .lnk para que Windows y Smooth agrupen
# la ventana abierta con el icono anclado.
Add-Type -Language CSharp -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class AccesoDirectoAumid
{
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct PropertyKey
    {
        public Guid fmtid;
        public uint pid;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct PropVariant
    {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr pointerValue;
    }

    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLink {}

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("0000010b-0000-0000-C000-000000000046")]
    private interface IPersistFile
    {
        void GetClassID(out Guid pClassID);
        [PreserveSig] int IsDirty();
        void Load([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, uint dwMode);
        void Save([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, [MarshalAs(UnmanagedType.Bool)] bool fRemember);
        void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string pszFileName);
        void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string ppszFileName);
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    private interface IPropertyStore
    {
        void GetCount(out uint cProps);
        void GetAt(uint iProp, out PropertyKey pkey);
        void GetValue(ref PropertyKey key, out PropVariant pv);
        void SetValue(ref PropertyKey key, ref PropVariant pv);
        void Commit();
    }

    [DllImport("shell32.dll")]
    private static extern void SHChangeNotify(uint wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

    public static void Fijar(string rutaLnk, string aumid)
    {
        var link = new ShellLink();
        var file = (IPersistFile)link;
        file.Load(rutaLnk, 2);
        var store = (IPropertyStore)link;
        var key = new PropertyKey { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
        var ptr = Marshal.StringToCoTaskMemUni(aumid);
        try
        {
            var pv = new PropVariant { vt = 31, pointerValue = ptr };
            store.SetValue(ref key, ref pv);
            store.Commit();
            file.Save(rutaLnk, true);
        }
        finally
        {
            Marshal.FreeCoTaskMem(ptr);
        }
    }

    public static void NotificarAsociaciones()
    {
        SHChangeNotify(0x08000000, 0x0000, IntPtr.Zero, IntPtr.Zero);
    }
}
"@

[AccesoDirectoAumid]::Fijar($accesoDirecto, $Aumid)

# Registro en «Abrir con» (solo HKCU; no toca UserChoice ni cambia el lector predeterminado).
$comando = "`"$Ejecutable`" `"%1`""
$icono = "`"$Ejecutable`",0"
$progId = "PaperReader.Document"
$extensiones = @(".pdf", ".epub", ".md", ".markdown")

$baseApp = "HKCU:\Software\Classes\Applications\paper-reader.exe"
New-Item -Path "$baseApp\DefaultIcon" -Force | Out-Null
New-Item -Path "$baseApp\shell\open\command" -Force | Out-Null
New-Item -Path "$baseApp\SupportedTypes" -Force | Out-Null
Set-ItemProperty -Path $baseApp -Name "FriendlyAppName" -Value "Paper Reader"
Set-ItemProperty -Path "$baseApp\DefaultIcon" -Name "(Default)" -Value $icono
Set-ItemProperty -Path "$baseApp\shell\open" -Name "FriendlyAppName" -Value "Paper Reader"
Set-ItemProperty -Path "$baseApp\shell\open\command" -Name "(Default)" -Value $comando

$baseProgId = "HKCU:\Software\Classes\$progId"
New-Item -Path "$baseProgId\DefaultIcon" -Force | Out-Null
New-Item -Path "$baseProgId\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path $baseProgId -Name "(Default)" -Value "Documento de Paper Reader"
Set-ItemProperty -Path "$baseProgId\DefaultIcon" -Name "(Default)" -Value $icono
Set-ItemProperty -Path "$baseProgId\shell\open\command" -Name "(Default)" -Value $comando

foreach ($ext in $extensiones) {
    Set-ItemProperty -Path "$baseApp\SupportedTypes" -Name $ext -Value ""
    $openWith = "HKCU:\Software\Classes\$ext\OpenWithProgids"
    New-Item -Path $openWith -Force | Out-Null
    Set-ItemProperty -Path $openWith -Name $progId -Value ""
}

[AccesoDirectoAumid]::NotificarAsociaciones()
Write-Output "Acceso directo creado en: $accesoDirecto"
Write-Output "Registrado en 'Abrir con' (HKCU) para: $($extensiones -join ', ')"
