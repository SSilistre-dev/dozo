# Keeps pictures of the app's own screens under a Turkish and an English Windows language
# (src/words.rs, ui/words.js): the server on this computer that could not be downloaded, the
# screen to choose a server, and a server out of reach. Each screen must look different in the two
# languages. Usage: pwsh tests/windows_language.ps1 <dozo-desktop.exe> <folder for the pictures>
param([string]$Binary, [string]$Shots)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
New-Item -ItemType Directory -Force $Shots | Out-Null
$config = Join-Path $env:APPDATA "dev.ssilistre.dozo"
# Nothing listens on the discard port: the download and the server are refused.
$closed = "http://127.0.0.1:9"
$env:DOZO_SERVER_MANIFEST = "$closed/manifest.json"

function Shot([string]$name) {
  $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $picture = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $pen = [System.Drawing.Graphics]::FromImage($picture)
  $pen.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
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
foreach ($lang in "tr-TR", "en-US") {
  # The language GetUserPreferredUILanguages reports, which the app reads at start.
  Set-WinUILanguageOverride -Language $lang
  Set-WinUserLanguageList -LanguageList $lang -Force
  Set-Culture $lang
  $app = Launch "this_computer=true`n"
  Start-Sleep 15
  $seen["$lang-local-failed"] = Shot "$lang-local-failed"
  # Change server is the failed screen's second button.
  (New-Object -ComObject WScript.Shell).AppActivate($app.Id) | Out-Null
  Start-Sleep 1
  [System.Windows.Forms.SendKeys]::SendWait("{TAB}{TAB}{ENTER}")
  Start-Sleep 3
  $seen["$lang-choose"] = Shot "$lang-choose"
  Stop-Process -Id $app.Id -Force
  Start-Sleep 2
  $app = Launch ""
  Start-Sleep 15
  $seen["$lang-unreachable"] = Shot "$lang-unreachable"
  Stop-Process -Id $app.Id -Force
  Start-Sleep 2
}
foreach ($screen in "local-failed", "choose", "unreachable") {
  if ($seen["tr-TR-$screen"] -eq $seen["en-US-$screen"]) {
    Write-Output "FAIL: the $screen screen is the same in Turkish and English"
    exit 2
  }
  Write-Output "ok: the $screen screen differs in Turkish and English"
}
