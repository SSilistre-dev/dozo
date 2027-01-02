# TEMPORARY: what a managed Edge does with the switches the bot's browser starts with. Removed
# before review.
$ErrorActionPreference = 'Continue'
$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$temp = $env:RUNNER_TEMP
$hits = "$temp\hits.txt"; '' | Set-Content $hits
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0); $listener.Start()
$port = $listener.LocalEndpoint.Port
$server = Start-ThreadJob {
  param($listener, $hits)
  while ($true) {
    $c = $listener.AcceptTcpClient(); $s = $c.GetStream(); $b = New-Object byte[] 4096; $n = $s.Read($b, 0, 4096)
    $line = [Text.Encoding]::ASCII.GetString($b, 0, $n) -split "`r`n" | Where-Object { $_ -match '^(GET|POST|User-Agent)' }
    Add-Content $hits ($line -join ' | ')
    $r = [Text.Encoding]::ASCII.GetBytes("HTTP/1.1 200 OK`r`ncontent-type: text/html`r`ncontent-length: 11`r`nconnection: close`r`n`r`n<p>hello</p>"); $s.Write($r, 0, $r.Length); $c.Close()
  }
} -ArgumentList $listener, $hits
function Try-Edge([string]$label, [string[]]$extra, [string[]]$urls = @("http://127.0.0.1.nip.io:$port/$label"), [int]$wait = 10) {
  $dir = "$temp\edge-$label"
  $args = @("--user-data-dir=$dir", '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check') + $extra + 'about:blank'
  $null = Start-Process $edge -ArgumentList $args -PassThru
  for ($i = 0; $i -lt 80 -and -not (Test-Path "$dir\DevToolsActivePort"); $i++) { Start-Sleep -Milliseconds 250 }
  $dev = Get-Content "$dir\DevToolsActivePort" -TotalCount 1
  foreach ($u in $urls) { $null = Invoke-RestMethod -Method Put "http://127.0.0.1:$dev/json/new?$u" }
  Start-Sleep $wait
  $tabs = (Invoke-RestMethod "http://127.0.0.1:$dev/json/list") | Where-Object type -EQ page | ForEach-Object { "$($_.url) [$($_.title)]" }
  $mine = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like "*$dir*" -and $_.CommandLine -notlike '*--type=*' } | Select-Object -First 1
  $mods = (Get-Process -Id $mine.ProcessId).Modules.ModuleName | Where-Object { $_ -match 'TokenProvider|ieframe|mshtml|ie_to_edge|dualengine' } | Sort-Object -Unique
  "== $label"; "  tabs: $($tabs -join ' ; ')"; "  hits: $(@(Get-Content $hits | Where-Object { $_ -match "/$label" }) -join ' ; ')"; "  modules: $($mods -join ', ')"
  "  iexplore: $(@(Get-CimInstance Win32_Process -Filter "Name='iexplore.exe'" | ForEach-Object CommandLine) -join ' ; ')"
  Get-Process msedge, iexplore -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 1
}
"Edge $((Get-Item $edge).VersionInfo.ProductVersion); $((Get-CimInstance Win32_OperatingSystem).Caption)"
$login = 'https://login.live.com/', 'https://login.microsoftonline.com/'
Try-Edge 'account-default' @() $login 8
Try-Edge 'account-off' @('--disable-features=msSsoByHttpDefer') $login 8
$proxy = '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=<-loopback>'
Try-Edge 'nopolicy' $proxy
$key = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge'
$sites = "$temp\sites.xml"
"<site-list version=`"1`"><created-by><tool>t</tool><version>1</version><date-created>01/01/2027 00:00:00</date-created></created-by><site url=`"127.0.0.1.nip.io`"><compat-mode>Default</compat-mode><open-in>IE11</open-in></site><site url=`"127.0.0.1.nip.io:$port`"><compat-mode>Default</compat-mode><open-in>IE11</open-in></site></site-list>" | Set-Content $sites
$null = New-Item -Force $key
$null = New-ItemProperty $key -Name InternetExplorerIntegrationLevel -PropertyType DWord -Value 1
$null = New-ItemProperty $key -Name InternetExplorerIntegrationSiteList -Value ("file:///" + $sites.Replace('\', '/'))
Try-Edge 'ie-policy' $proxy @("http://127.0.0.1.nip.io:$port/ie-policy") 25
Try-Edge 'ie-none' ($proxy + '--internet-explorer-integration=none') @("http://127.0.0.1.nip.io:$port/ie-none") 25
Try-Edge 'ie-again' $proxy @("http://127.0.0.1.nip.io:$port/ie-again") 25
Remove-Item -Recurse $key
'all hits:'; Get-Content $hits
Get-Job | Stop-Job
exit 0
