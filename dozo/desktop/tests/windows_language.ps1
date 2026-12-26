# Keeps pictures of the app's own screens in Turkish and in English (src/words.rs, ui/words.js):
# the server on this computer that could not be downloaded, the screen to choose a server, and a
# server out of reach. Each screen must look different in the two languages. The language is the
# one the web app reports (`language=` in the settings file): a runner's Windows display language
# changes only at the next sign-in, so the system's own cannot be switched here.
# Usage: pwsh tests/windows_language.ps1 <dozo-desktop.exe> <folder for the pictures>
param([string]$Binary, [string]$Shots)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public struct Box { public int Left, Top, Right, Bottom; }
public static class Window {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Box box);
}
"@
New-Item -ItemType Directory -Force $Shots | Out-Null
$config = Join-Path $env:APPDATA "dev.ssilistre.dozo"
# Nothing listens on the discard port: the download and the server are refused.
$closed = "http://127.0.0.1:9"
$env:DOZO_SERVER_MANIFEST = "$closed/manifest.json"

# The app's window only, and not the taskbar over it: the clock changes by itself.
function Shot([string]$name, $app) {
  $app.Refresh()
  $box = New-Object Box
  [Window]::GetWindowRect($app.MainWindowHandle, [ref]$box) | Out-Null
  $desk = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  $left = [Math]::Max($box.Left, $desk.Left)
  $top = [Math]::Max($box.Top, $desk.Top)
  $size = New-Object System.Drawing.Size `
    ([Math]::Min($box.Right, $desk.Right) - $left), ([Math]::Min($box.Bottom, $desk.Bottom) - $top)
  $picture = New-Object System.Drawing.Bitmap $size.Width, $size.Height
  $pen = [System.Drawing.Graphics]::FromImage($picture)
  $pen.CopyFromScreen($left, $top, 0, 0, $size)
  $path = Join-Path $Shots "$name.png"
  $picture.Save($path)
  $pen.Dispose()
  $picture.Dispose()
  (Get-FileHash $path).Hash
}

function Launch([string]$settings) {
  New-Item -ItemType Directory -Force $config | Out-Null
  Set-Content -Path (Join-Path $config "server") -Value "$closed/`n$settings" -NoNewline
  Start-Process -FilePath $Binary -PassThru
}

$seen = @{}
foreach ($lang in "tr", "en") {
  $app = Launch "this_computer=true`nlanguage=$lang`n"
  Start-Sleep 15
  $seen["$lang-local-failed"] = Shot "$lang-local-failed" $app
  # Change server is the failed screen's second button.
  (New-Object -ComObject WScript.Shell).AppActivate($app.Id) | Out-Null
  Start-Sleep 1
  [System.Windows.Forms.SendKeys]::SendWait("{TAB}{TAB}{ENTER}")
  Start-Sleep 3
  $seen["$lang-choose"] = Shot "$lang-choose" $app
  Stop-Process -Id $app.Id -Force
  Start-Sleep 2
  $app = Launch "language=$lang`n"
  Start-Sleep 15
  $seen["$lang-unreachable"] = Shot "$lang-unreachable" $app
  Stop-Process -Id $app.Id -Force
  Start-Sleep 2
}
foreach ($screen in "local-failed", "choose", "unreachable") {
  if ($seen["tr-$screen"] -eq $seen["en-$screen"]) {
    Write-Output "FAIL: the $screen screen is the same in Turkish and English"
    exit 2
  }
  Write-Output "ok: the $screen screen differs in Turkish and English"
}
