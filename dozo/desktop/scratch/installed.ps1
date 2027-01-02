# TEMPORARY: silent install, the try, silent uninstall, and what is left.
param([string]$Setup, [string]$Out)
$ErrorActionPreference = 'Stop'
$null = New-Item -ItemType Directory -Force $Out; $Out = (Resolve-Path $Out).Path
$stub = (Get-Content -Raw ../e2e/model-stub.mjs) -replace 'if \(import\.meta\.url === `file://\$\{process\.argv\[1\]\}`\)', ''
Set-Content scratch/stub.mjs $stub; $env:PORT = '8787'
$model = Start-Process node -ArgumentList scratch/stub.mjs -PassThru -NoNewWindow
npm install --no-save --prefix scratch playwright-core@1.66.0 2>&1 | Select-Object -Last 2
"installer: $((Get-Item $Setup).Length) bytes, signature: $((Get-AuthenticodeSignature $Setup).Status)"
$run = Start-Process $Setup -ArgumentList '/S' -Wait -PassThru; "installer exit: $($run.ExitCode)"
$key = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' | Where-Object { $_.DisplayName -eq 'Dozo' }
"installed: $($key.DisplayName) $($key.DisplayVersion) in $($key.InstallLocation)"
$folder = "$($key.InstallLocation)".Trim('"'); Get-ChildItem $folder | ForEach-Object { "  $($_.Name) $($_.Length)" }
$exe = Get-ChildItem $folder -Filter *.exe | Where-Object { $_.Name -ne 'uninstall.exe' } | Select-Object -First 1
$env:DOZO_SERVER_MANIFEST = 'https://github.com/SSilistre-dev/dozo/releases/download/server-v0.51.0-24/manifest.json'
node scratch/installed.mjs $exe.FullName $Out; $code = $LASTEXITCODE
Start-Sleep 5
"processes of the app left: $(@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$folder\*" -or $_.CommandLine -like '*dev.ssilistre.dozo*' } | ForEach-Object { $_.Name }) -join ', ')"
$off = Start-Process "$folder\uninstall.exe" -ArgumentList '/S' -Wait -PassThru; Start-Sleep 5
"uninstaller exit: $($off.ExitCode); program folder left: $(Test-Path "$folder\$($exe.Name)"); uninstall entry left: $([bool](Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' | Where-Object { $_.DisplayName -eq 'Dozo' }))"
"shortcuts left: $(@(Get-ChildItem "$env:USERPROFILE\Desktop", "$env:APPDATA\Microsoft\Windows\Start Menu" -Recurse -Filter Dozo*.lnk -ErrorAction SilentlyContinue).Count); data kept: $(@("$env:APPDATA\dev.ssilistre.dozo", "$env:LOCALAPPDATA\dev.ssilistre.dozo" | Where-Object { Test-Path $_ }) -join ', ')"
Stop-Process -Id $model.Id -Force -ErrorAction SilentlyContinue
exit $code
