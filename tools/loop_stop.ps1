# Stop the unattended loop: crush.exe first (the run in progress), then every
# port_loop.ps1 PowerShell, then clean up what a killed loop leaves behind (its
# pre-push hook, which otherwise keeps blocking git push). Never touches
# rekordbox: close it with tools\live.ps1 stop if a live task had started it.
#
#   powershell -ExecutionPolicy Bypass -File tools\loop_stop.ps1
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$crush = @(Get-Process crush -ErrorAction SilentlyContinue)
foreach ($c in $crush) { Stop-Process -Id $c.Id -Force -ErrorAction SilentlyContinue; Write-Output "stopped crush pid $($c.Id)" }
$loops = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' or Name='pwsh.exe'" |
  Where-Object { $_.CommandLine -match 'port_loop\.ps1' })
foreach ($l in $loops) { Stop-Process -Id $l.ProcessId -Force -ErrorAction SilentlyContinue; Write-Output "stopped loop pid $($l.ProcessId)" }
if (-not $crush -and -not $loops) { Write-Output 'nothing was running' }
$hook = Join-Path $root '.git\hooks\pre-push'
if ((Test-Path $hook) -and ((Get-Content $hook -Raw) -match 'push blocked: tools/port_loop\.ps1')) {
  Remove-Item $hook -Force
  Write-Output 'removed the loop''s pre-push hook (git push works again)'
}
Get-ChildItem work\*-loop\* -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1 | ForEach-Object {
  Add-Content (Join-Path $_.FullName 'summary.txt') "$(Get-Date -Format 'HH:mm:ss') end: stopped by tools\loop_stop.ps1"
}
if (Get-Process rekordbox -ErrorAction SilentlyContinue) { Write-Output 'rekordbox is still running (close it with: powershell -ExecutionPolicy Bypass -File tools\live.ps1 stop)' }
