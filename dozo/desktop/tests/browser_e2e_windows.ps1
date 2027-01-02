# End-to-end test of the bots' own browser on Windows (src/browser_e2e.rs), with the real Chrome
# and Edge of this computer in real windows: what step 0 of tests/stack_e2e_native.sh does on Linux
# and macOS. Each test runs in both browsers at once. Then the app is killed with a browser open,
# and no process of that browser may be left. On a CI runner only, the browsers also get policies
# that lead around the app's network guard: a site Edge is told to open in Internet Explorer mode
# must stay behind it, and a browser told to use no proxy must not start.
# Usage: pwsh browser_e2e_windows.ps1 -Out <dir for logs and screenshots>
# Needs Rust (rust-toolchain.toml), the internet (nip.io names, Microsoft's sign-in pages) and a
# desktop. Runs as the CI job dozo-desktop-windows "Bot browser e2e windows".
# Last line: DESKTOP BROWSER E2E (windows): PASS|FAIL. Exit 0 pass, 2 fail, 64 usage.
param([string]$Out)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (-not $Out) {
  Write-Error 'usage: browser_e2e_windows.ps1 -Out <dir>' -ErrorAction Continue
  exit 64
}
$Out = (New-Item -ItemType Directory -Force $Out).FullName
$Here = Split-Path -Parent $PSScriptRoot
$Scratch = Join-Path ([IO.Path]::GetTempPath()) "dozo-browser-e2e-script-$PID"
$Browsers = 'chrome.exe', 'msedge.exe'
$script:failed = @()

function Say([string]$line) { Write-Output "[e2e] $line" }

function Start-Test([string]$name, [string]$browser) {
  $env:DOZO_BROWSER_E2E_PROGRAM = $browser
  $env:DOZO_BROWSER_E2E_SHOT = Join-Path $Out "page-$browser.png"
  $log = Join-Path $Out "$($name -replace '::', '-')-$browser.log"
  $test = Start-Process -FilePath $script:Bin -PassThru -NoNewWindow `
    -ArgumentList '--ignored', '--exact', "browser::e2e::$name", '--nocapture' `
    -RedirectStandardOutput $log -RedirectStandardError "$log.err"
  $null = $test.Handle # keeps the exit code readable after it ends
  @{ Test = $test; Name = $name; Browser = $browser; Log = $log }
}

function Show([hashtable]$run) {
  Get-Content $run.Log, "$($run.Log).err" -ErrorAction SilentlyContinue |
    Where-Object { $_ -match 'E2E: [a-zA-Z]|panicked|assert|left:|right:|test result' } |
    ForEach-Object { "  $($run.Browser): $_" }
}

# One test in each browser at once, at most five minutes.
function Run([string]$name, [string[]]$in = $Browsers) {
  Say $name
  $runs = $in | ForEach-Object { Start-Test $name $_ }
  $deadline = (Get-Date).AddMinutes(5)
  foreach ($run in $runs) {
    $left = [Math]::Max(0, ($deadline - (Get-Date)).TotalMilliseconds)
    $ended = $run.Test.WaitForExit([int]$left)
    if (-not $ended) { Stop-Process -Id $run.Test.Id -Force -ErrorAction SilentlyContinue }
    Show $run
    if (-not $ended -or $run.Test.ExitCode -ne 0) { $script:failed += "$name in $($run.Browser)" }
  }
}

function Save-Screen([string]$name) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $area = [Windows.Forms.SystemInformation]::VirtualScreen
  $picture = New-Object Drawing.Bitmap $area.Width, $area.Height
  $graphics = [Drawing.Graphics]::FromImage($picture)
  $graphics.CopyFromScreen($area.Location, [Drawing.Point]::Empty, $area.Size)
  $picture.Save((Join-Path $Out "$name.png"))
}

# The process and everything it started, as pid and start time: a pid is given out again.
function Get-Tree([int]$root) {
  $all = Get-CimInstance Win32_Process
  $found = @($all | Where-Object ProcessId -EQ $root)
  for ($at = 0; $at -lt $found.Count; $at++) {
    $found += @($all | Where-Object { $_.ParentProcessId -eq $found[$at].ProcessId -and $_.ProcessId -ne $_.ParentProcessId })
  }
  $found | ForEach-Object { "$($_.ProcessId) $($_.CreationDate.Ticks) $($_.Name)" }
}

# The app is killed while a bot's browser is open: nothing of the browser may be left, and the next
# start on that profile works.
function Test-Killed([string]$browser) {
  Say "the app is killed with $browser open"
  $env:DOZO_BROWSER_E2E_ROOT = Join-Path $Scratch $browser
  $run = Start-Test 'e2e_browser_hold_until_killed' $browser
  for ($i = 0; $i -lt 240 -and -not $run.Test.HasExited; $i++) {
    if (Select-String -Path $run.Log -Pattern 'E2E: holding' -Quiet -ErrorAction SilentlyContinue) { break }
    Start-Sleep -Milliseconds 250
  }
  $held = Select-String -Path $run.Log -Pattern '^E2E: browser pid (\d+)' | Select-Object -First 1
  if (-not $held) { Show $run; $script:failed += "$browser did not start"; return }
  $tree = @(Get-Tree ([int]$held.Matches[0].Groups[1].Value))
  if ($tree.Count -lt 3) { $script:failed += "$browser started only $($tree.Count) processes" }
  Start-Sleep 2
  Save-Screen "window-$browser"
  Stop-Process -Id $run.Test.Id -Force
  $left = $tree
  for ($i = 0; $i -lt 40 -and $left.Count; $i++) {
    Start-Sleep -Milliseconds 250
    $now = @(Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CreationDate.Ticks) $($_.Name)" })
    $left = @($tree | Where-Object { $now -contains $_ })
  }
  if ($left.Count) { $script:failed += "$($browser): the killed app left $($left -join ', ')" }
  else { Say "all $($tree.Count) processes of $browser ended with the killed app" }
  Run 'e2e_browser_ends_what_a_crashed_app_left' $browser
  Remove-Item Env:DOZO_BROWSER_E2E_ROOT
}

# Policies are this computer's: added on a CI runner alone, which is thrown away after, to what its
# image has.
function Test-Policies {
  if ($env:GITHUB_ACTIONS -ne 'true') {
    Say 'skipped: policies are only set on a CI runner'
    return
  }
  $chrome, $edge = 'HKLM:\SOFTWARE\Policies\Google\Chrome', 'HKLM:\SOFTWARE\Policies\Microsoft\Edge'
  $chrome, $edge | Where-Object { -not (Test-Path $_) } | ForEach-Object { $null = New-Item -Force $_ }
  $null = New-Item -ItemType Directory -Force $Scratch
  $env:DOZO_BROWSER_E2E_SITES = Join-Path $Scratch 'sites.xml'
  $null = New-ItemProperty $edge -Name InternetExplorerIntegrationLevel -PropertyType DWord -Value 1
  $null = New-ItemProperty $edge -Name InternetExplorerIntegrationSiteList -Value ([uri]$env:DOZO_BROWSER_E2E_SITES).AbsoluteUri
  Run 'on_windows::e2e_browser_opens_no_site_around_the_guard' 'msedge.exe'
  $chrome, $edge | ForEach-Object { $null = New-ItemProperty $_ -Name ProxyMode -Value direct }
  Run 'on_windows::e2e_browser_does_not_start_around_the_guard'
}

try {
  Push-Location $Here
  $build = & { $ErrorActionPreference = 'Continue'; cargo test --locked --no-run 2>&1 }
  Pop-Location
  if ($LASTEXITCODE -ne 0) { $build | Select-Object -Last 30; throw 'the test build failed' }
  $line = $build | ForEach-Object { "$_" } | Where-Object { $_ -match 'Executable unittests src[\\/]main\.rs \((.*)\)' } | Select-Object -First 1
  if (-not ($line -match 'Executable unittests src[\\/]main\.rs \((.*)\)')) { throw 'no test binary' }
  $script:Bin = Join-Path $Here $Matches[1]

  $env:DOZO_BROWSER_E2E_WINDOW = '1'
  Run 'e2e_browser_page_tools_work_through_the_pipe_only'
  Run 'e2e_browser_guard_holds_in_windows_and_frames'
  Run 'e2e_browser_reaches_nothing_on_this_computer_or_its_network'
  Run 'e2e_browser_plain_requests_reach_only_their_own_site'
  Run 'e2e_browser_guarded_action'
  Run 'e2e_browser_sign_in_passes_nothing_on_until_the_person_is_done'
  Run 'e2e_browser_sign_in_leaves_one_page_when_home_does_not_come'
  Run 'e2e_browser_sign_in_ends_on_a_home_page_that_redirects'
  Run 'e2e_browser_sign_in_ends_on_home_whatever_the_page_starts'
  Run 'e2e_browser_sign_in_closes_what_it_opened'
  Run 'e2e_browser_clear_holds_while_commands_keep_coming'
  # One at a time: each covers the screen.
  foreach ($browser in $Browsers) { Run 'on_windows::e2e_browser_works_while_its_window_is_covered_or_minimized' $browser }
  Run 'e2e_browser_opens_nothing_it_had_open_when_it_ended'
  Run 'on_windows::e2e_browser_signs_in_nowhere_with_this_computer_s_account' 'msedge.exe'
  foreach ($browser in $Browsers) { Test-Killed $browser }
  Test-Policies
} catch {
  Say "stopped: $_"
  $script:failed += "$_"
} finally {
  Remove-Item -Recurse -Force $Scratch -ErrorAction SilentlyContinue
}
$script:failed | ForEach-Object { Say "FAILED: $_" }
Write-Output "DESKTOP BROWSER E2E (windows): $(if ($script:failed) { 'FAIL' } else { 'PASS' })"
exit $(if ($script:failed) { 2 } else { 0 })
