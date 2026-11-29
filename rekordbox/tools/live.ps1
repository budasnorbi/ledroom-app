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
#
# -RbDir <folder> targets another install than REKORDBOX_DIR (e.g. the 7.2.19
# one). Only one rekordbox runs at a time (single instance): stop it first.
param([Parameter(Mandatory = $true)][ValidateSet('deploy', 'start', 'gate', 'stop', 'cycle')][string]$Step,
      [string]$RbDir)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
. (Join-Path $root 'env.ps1')
$envVars = Get-DotEnv
$rbDir = if ($RbDir) { $RbDir } else { $envVars['REKORDBOX_DIR'] }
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

# .NET instead of Get-FileHash: that cmdlet is missing when Windows PowerShell
# inherits a PowerShell 7 PSModulePath (Crush's shell, 2026-11-28).
function Get-Sha256($path) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes((Resolve-Path $path)))) -replace '-', '' } finally { $sha.Dispose() }
}

function Deploy {
  Stop-Rb
  # 'Upmgr rekordbox.exe' (rekordbox's update manager, same folder) also loads the
  # proxy version.dll (StemMixer stays inert there: IsRekordbox) and keeps it locked
  # after rekordbox has closed; it is a helper, so end it before installing.
  $upmgr = @(Get-Process -Name 'Upmgr rekordbox' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($rbDir) })
  if ($upmgr) {
    $upmgr | Stop-Process -Force -ErrorAction SilentlyContinue
    Add-Content (Join-Path $out 'result.txt') "ended Upmgr rekordbox pids $($upmgr.Id -join ', ') (held version.dll)"
    Start-Sleep 2
  }
  $build = cmd /c "src\build.bat 2>&1" | Out-String
  Set-Content (Join-Path $out 'build.txt') $build
  $warn = ([regex]::Matches($build, 'warning C\d+|warning LNK\d+')).Count
  $err = ([regex]::Matches($build, 'error C\d+|error LNK\d+|fatal error')).Count
  if ($LASTEXITCODE -ne 0 -or $err -or $warn) { Result $false "build: exit $LASTEXITCODE, $err error(s), $warn warning(s) (see $out\build.txt)" }
  & powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -RekordboxDir $rbDir *> (Join-Path $out 'install.txt')
  if ($LASTEXITCODE -ne 0) { Result $false "install failed (see $out\install.txt)" }
  $a = Get-Sha256 build\version.dll; $b = Get-Sha256 (Join-Path $rbDir 'version.dll')
  if ($a -ne $b) { Result $false 'installed version.dll differs from build\version.dll' }
  Result $true "built clean and installed $(git rev-parse --short HEAD) into $rbDir"
}

function Start-Rb {
  & py tools/rbwin.py status *> $null
  if ($LASTEXITCODE -eq 0) { Result $false 'rekordbox is already running; run stop first' }
  # rekordboxAgent helpers left behind by a rekordbox that is gone: give them a
  # minute to exit, then end them (they are helpers, not rekordbox itself; a
  # start next to them is what showed 'Unexpected application error', 2026-11-28)
  $end = (Get-Date).AddSeconds(60)
  do { & py tools/rbwin.py agents *> $null; $orphans = $LASTEXITCODE -ne 0; if ($orphans) { Start-Sleep 5 } } while ($orphans -and (Get-Date) -lt $end)
  if ($orphans) {
    $ids = @(Get-Process rekordboxAgent -ErrorAction SilentlyContinue).Id
    Stop-Process -Id $ids -Force -ErrorAction SilentlyContinue
    Add-Content (Join-Path $out 'result.txt') "ended orphaned rekordboxAgent pids $($ids -join ', ')"
    Start-Sleep 3
  }
  if (Test-Path $log) { Move-Item $log (Join-Path $out 'previous-StemMixer.log') }
  Start-Process explorer.exe -ArgumentList "`"$(Join-Path $rbDir 'rekordbox.exe')`""
  # Done = StemMixer's UI thread logged the deck count (it only gets there once it
  # found the real main window). Fail early on a rekordbox error dialog: that
  # window is also titled 'rekordbox' and used to pass for the main window.
  $end = (Get-Date).AddSeconds(240)
  $up = $false
  while ((Get-Date) -lt $end) {
    if ((Test-Path $log) -and (Select-String $log -Pattern 'layout has \d+ decks' -Quiet)) { $up = $true; break }
    $d = & py tools/rbwin.py dialogs 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) {
      & py tools/ui.py shot (Join-Path $out 'dialog.png') *> $null
      & py tools/rbwin.py dismiss *> $null
      if (Test-Path $log) { Copy-Item $log (Join-Path $out 'StemMixer.log') }
      Result $false "rekordbox showed a dialog during startup ($($d.Trim())); pressed OK, see $out\dialog.png. Run start again."
    }
    Start-Sleep 3
  }
  if (-not (Test-Path $log)) { Result $false 'no StemMixer.log: the DLL did not load' }
  if (-not $up) { Copy-Item $log (Join-Path $out 'StemMixer.log'); Result $false "StemMixer never saw the main window within 240 s (no 'layout has N decks' line; see $out\StemMixer.log)" }
  # rekordbox replaces its first big window a few seconds later; let it settle, and
  # with [Midi] Replay=1 wait for the replay pipe (tools/live_check.py needs it)
  Start-Sleep 20
  $ini = Join-Path $rbDir 'StemMixer.ini'
  if ((Test-Path $ini) -and (Select-String $ini -Pattern '^\s*Replay\s*=\s*1' -Quiet)) {
    $end = (Get-Date).AddSeconds(60)
    while ((Get-Date) -lt $end -and -not (Select-String $log -Pattern 'MIDI replay: pipe' -Quiet)) { Start-Sleep 2 }
  }
  Copy-Item $log (Join-Path $out 'StemMixer.log')
  $w = & py tools/rbwin.py status 2>&1 | Out-String
  Result $true "rekordbox running, $($w.Trim())"
}

function Gate {
  if (-not (Test-Path $log)) { Result $false 'no StemMixer.log' }
  $text = Get-Content $log -Raw
  # latest session only: it opens with the table selection line (SelectTable)
  $i = $text.LastIndexOf('rekordbox build ')
  if ($i -lt 0) { $i = $text.LastIndexOf('StemMixer loaded') }
  $text = $text.Substring([Math]::Max(0, $i))
  Set-Content (Join-Path $out 'StemMixer.log') $text
  $missing = @('rekordbox build [\d.]+ \(stamp 0x[0-9a-f]+, size 0x[0-9a-f]+\) -> table [\d.]+',
    'StemMixer loaded, image base', 'hooks installed', 'audio graph [0-9A-F]+ registered',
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
