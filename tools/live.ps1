# Fixed steps of an unattended live test against the installed rekordbox
# (REKORDBOX_DIR in .env). Every step writes into work\live\<step>-<time>\ and
# prints one result line; exit 0 = ok.
#
#   powershell -ExecutionPolicy Bypass -File tools\live.ps1 deploy   # close rekordbox, build (no warnings), install, hash check
#   powershell -ExecutionPolicy Bypass -File tools\live.ps1 start    # archive the old log, launch, wait for StemMixer's startup lines
#   powershell -ExecutionPolicy Bypass -File tools\live.ps1 gate     # log gate: required lines present, no disabled/failed/unexpected
#   powershell -ExecutionPolicy Bypass -File tools\live.ps1 stop     # WM_CLOSE rekordbox and wait (never kills it)
#   powershell -ExecutionPolicy Bypass -File tools\live.ps1 cycle    # deploy + start + gate
#
# rekordbox is launched through explorer.exe: started as a child of a script
# shell it cannot reach rekordboxAgent ("Communication with rekordboxAgent failed").
param([Parameter(Mandatory = $true)][ValidateSet('deploy', 'start', 'gate', 'stop', 'cycle')][string]$Step)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
. (Join-Path $root 'env.ps1')
$envVars = Get-DotEnv
$rbDir = $envVars['REKORDBOX_DIR']
$log = Join-Path $env:LOCALAPPDATA 'StemMixer.log'
$out = Join-Path $root ('work\live\' + $Step + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force $out | Out-Null
function Result($ok, $msg) {
  $line = ('{0} {1}: {2}' -f $(if ($ok) { 'OK  ' } else { 'FAIL' }), $Step, $msg)
  Add-Content (Join-Path $out 'result.txt') $line
  Write-Host $line
  if (-not $ok) { exit 1 }
}

function Stop-Rb {
  $r = & py tools/rbwin.py close 120 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) { Result $false "rekordbox did not close: $($r.Trim())" }
}

function Deploy {
  Stop-Rb
  $build = cmd /c "src\build.bat 2>&1" | Out-String
  Set-Content (Join-Path $out 'build.txt') $build
  $warn = ([regex]::Matches($build, 'warning C\d+|warning LNK\d+')).Count
  $err = ([regex]::Matches($build, 'error C\d+|error LNK\d+|fatal error')).Count
  if ($LASTEXITCODE -ne 0 -or $err -or $warn) { Result $false "build: exit $LASTEXITCODE, $err error(s), $warn warning(s) (see $out\build.txt)" }
  & powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -RekordboxDir $rbDir *> (Join-Path $out 'install.txt')
  if ($LASTEXITCODE -ne 0) { Result $false "install failed (see $out\install.txt)" }
  $a = (Get-FileHash build\version.dll).Hash; $b = (Get-FileHash (Join-Path $rbDir 'version.dll')).Hash
  if ($a -ne $b) { Result $false 'installed version.dll differs from build\version.dll' }
  Result $true "built clean and installed $(git rev-parse --short HEAD) into $rbDir"
}

function Start-Rb {
  & py tools/rbwin.py status *> $null
  if ($LASTEXITCODE -eq 0) { Result $false 'rekordbox is already running; run stop first' }
  if (Test-Path $log) { Move-Item $log (Join-Path $out 'previous-StemMixer.log') }
  Start-Process explorer.exe -ArgumentList "`"$(Join-Path $rbDir 'rekordbox.exe')`""
  $w = & py tools/rbwin.py wait 240 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) { Result $false "no main window within 240 s: $($w.Trim())" }
  # StemMixer's UI thread logs the deck count once the main window is up; rekordbox
  # then replaces its first big window, so give it time to settle afterwards
  $end = (Get-Date).AddSeconds(120)
  while ((Get-Date) -lt $end -and -not ((Test-Path $log) -and (Select-String $log -Pattern 'layout has \d+ decks' -Quiet))) { Start-Sleep 3 }
  Start-Sleep 20
  if (-not (Test-Path $log)) { Result $false 'no StemMixer.log: the DLL did not load' }
  Copy-Item $log (Join-Path $out 'StemMixer.log')
  Result $true "rekordbox running, $($w.Trim())"
}

function Gate {
  if (-not (Test-Path $log)) { Result $false 'no StemMixer.log' }
  $text = Get-Content $log -Raw
  $text = $text.Substring([Math]::Max(0, $text.LastIndexOf('StemMixer loaded')))  # latest session only
  Set-Content (Join-Path $out 'StemMixer.log') $text
  $missing = @('StemMixer loaded, image base', 'hooks installed', 'audio graph [0-9A-F]+ registered',
    'rekordbox main window', 'layout has \d+ decks') | Where-Object { $text -notmatch $_ }
  $bad = ($text -split "`r?`n") | Where-Object { $_ -match 'disabled|failed|unexpected' }
  if ($missing -or $bad) { Result $false ("missing: [" + ($missing -join '; ') + "] bad lines: [" + ($bad -join ' | ') + "]") }
  Result $true 'all startup lines present, no disabled/failed/unexpected'
}

switch ($Step) {
  'deploy' { Deploy }
  'start' { Start-Rb }
  'gate' { Gate }
  'stop' { Stop-Rb; Result $true 'rekordbox closed' }
  'cycle' { Deploy; Start-Rb; Gate }
}
