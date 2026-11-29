# One-screen status of the unattended loop, for a person or a supervising agent:
# is the loop / crush running, is its heartbeat fresh, the last summary lines,
# open boxes of its plan, the last commits and what the current Crush session
# did last.
#
#   powershell -ExecutionPolicy Bypass -File tools\loop_status.ps1 [-Steps 8]
param([int]$Steps = 8)
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$loops = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' or Name='pwsh.exe'" |
  Where-Object { $_.CommandLine -match 'port_loop\.ps1' })
$crush = @(Get-Process crush -ErrorAction SilentlyContinue)
Write-Output ("loop: " + $(if ($loops) { "RUNNING pid $($loops.ProcessId -join ', ')" } else { 'not running' }) +
  "   crush: " + $(if ($crush) { "pid $($crush.Id -join ', ')" } else { 'none' }))
if ($loops.Count -gt 1 -or $crush.Count -gt 1) { Write-Output 'WARNING: more than one loop/crush running - stop the extra ones (tools\loop_stop.ps1)' }
if (-not $loops -and $crush) { Write-Output 'WARNING: crush runs without a loop (orphan) - tools\loop_stop.ps1' }

$dir = Get-ChildItem work\*-loop -Directory -ErrorAction SilentlyContinue | Get-ChildItem -Directory |
  Sort-Object Name -Descending | Select-Object -First 1
if ($dir) {
  $sum = Join-Path $dir.FullName 'summary.txt'
  Write-Output "`nlog dir: $($dir.FullName)"
  if (Test-Path $sum) {
    $age = [int]((Get-Date) - (Get-Item $sum).LastWriteTime).TotalMinutes
    Get-Content $sum -Tail 6 | ForEach-Object { if ($_.Length -gt 220) { $_.Substring(0, 220) + '...' } else { $_ } }
    if ($loops -and $age -gt 7) { Write-Output "WARNING: summary.txt not written for $age min (heartbeat is every 5 min)" }
    if (-not $loops -and -not ((Get-Content $sum -Tail 3) -match ' end: ')) { Write-Output 'NOTE: the loop ended without its end line: it was killed from outside' }
    $plan = (Select-String -Path $sum -Pattern 'plan (\S+\.md)' | Select-Object -First 1).Matches.Groups[1].Value
    if ($plan -and (Test-Path $plan)) {
      $open = Select-String -Path $plan -Pattern '^### |^\s*- \[ \]' | ForEach-Object { $_.Line }
      $next = ($open | Select-String -Pattern '^\s*- \[ \]' | Select-Object -First 1)
      $idx = [array]::IndexOf($open, $next.Line)
      $task = if ($idx -gt 0) { $open[$idx - 1] } else { '-' }
      Write-Output "`nplan $plan : $(@($open | Select-String '^\s*- \[ \]').Count) open box(es), next: $task"
    }
  }
}
Write-Output "`nlast commits:"
git log --format='  %h %ad %s' --date=format:'%H:%M' -4
if (Test-Path .git\hooks\pre-push) { if ((Get-Content .git\hooks\pre-push -Raw) -match 'port_loop') { Write-Output "`n(git push is blocked by the loop's pre-push hook$(if (-not $loops) { ' - stale, tools\loop_stop.ps1 removes it' }))" } }
Write-Output "`ncrush session:"
& py tools/crushwatch.py --sessions 2>&1 | Select-Object -First 3
& py tools/crushwatch.py --last $Steps 2>&1 | ForEach-Object { if ($_.Length -gt 200) { $_.Substring(0, 200) + '...' } else { $_ } }
