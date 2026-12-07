# Start tools/port_loop.ps1 DETACHED and return at once. Safe to call from an
# agent's terminal tool (Hermes): the loop is launched through explorer.exe, so
# it is not a child of the calling shell and survives that shell, its job object
# and its timeout. Watch it with tools\loop_status.ps1 / py tools\crushwatch.py,
# stop it with tools\loop_stop.ps1.
#
#   powershell -ExecutionPolicy Bypass -File tools\loop_start.ps1 -Plan ..\.hermes\plans\<plan>.md
#     [-Mode feature|live|port] [-RunTimeoutMinutes 45] [-MaxIdle 2] [-GhidraProject <gpr>]
param(
  [Parameter(Mandatory = $true)][string]$Plan,
  [ValidateSet('port', 'live', 'feature')][string]$Mode = 'feature',
  [int]$RunTimeoutMinutes = 45,
  [int]$MaxIdle = 2,
  [string]$GhidraProject = 'work\port720\ghidra\rb720.gpr'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
if (-not (Test-Path $Plan)) { throw "plan not found: $Plan" }
$running = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' or Name='pwsh.exe'" |
  Where-Object { $_.CommandLine -match 'port_loop\.ps1' })
if ($running) { Write-Output "NOT STARTED: a loop is already running (pid $($running.ProcessId -join ', '))"; exit 1 }
$crush = @(Get-Process crush -ErrorAction SilentlyContinue)
if ($crush) { Write-Output "NOT STARTED: crush.exe is running without a loop (pid $($crush.Id -join ', ')); stop it first (tools\loop_stop.ps1)"; exit 1 }

$loopArgs = "-ExecutionPolicy Bypass -File `"$root\tools\port_loop.ps1`" -Mode $Mode -Plan `"$Plan`" -RunTimeoutMinutes $RunTimeoutMinutes -MaxIdle $MaxIdle"
if ($GhidraProject -and (Test-Path $GhidraProject)) { $loopArgs += " -GhidraProject `"$GhidraProject`"" }
New-Item -ItemType Directory -Force (Join-Path $root 'work') | Out-Null
$launcher = Join-Path $root 'work\loop_launch.cmd'
Set-Content $launcher "@echo off`r`ncd /d `"$root`"`r`ntitle port_loop $Mode $(Split-Path -Leaf $Plan)`r`npowershell.exe $loopArgs`r`n" -Encoding ASCII
Start-Process explorer.exe -ArgumentList "`"$launcher`""

# wait for it to appear, then report
$deadline = (Get-Date).AddSeconds(30)
do {
  Start-Sleep -Milliseconds 500
  $p = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -match 'port_loop\.ps1' } | Select-Object -First 1
} until ($p -or (Get-Date) -gt $deadline)
if (-not $p) { Write-Output "FAILED: the loop did not start within 30 s (see the window that opened)"; exit 1 }
Start-Sleep -Seconds 2
$dir = Get-ChildItem (Join-Path $root "work\$Mode-loop") -Directory | Sort-Object Name -Descending | Select-Object -First 1
@{ pid = $p.ProcessId; plan = $Plan; mode = $Mode; started = (Get-Date -Format s); logDir = $dir.FullName } |
  ConvertTo-Json | Set-Content (Join-Path $root "work\$Mode-loop\current.json")
Write-Output "STARTED: pid $($p.ProcessId), plan $Plan, logs $($dir.FullName)"
Write-Output "watch: powershell -ExecutionPolicy Bypass -File tools\loop_status.ps1   or   py tools\crushwatch.py"
