# Unattended Crush bug hunt: runs `crush run -y` again and again until the time
# is up (default 60 min). Each run finds ONE real bug in the app, fixes it, tests
# it, commits it and exits; the next run starts with a fresh context. A run whose
# context fills up writes a handoff (the handoff skill) instead of letting Crush
# summarize, and the next run continues from that handoff.
#
#   powershell -ExecutionPolicy Bypass -File tools\bugfix_loop.ps1 [-Minutes 60] [-RunTimeoutMinutes 20]
#
# Logs, findings and handoffs: .crush\bugfix-loop\<stamp>\ (gitignored).
# Watch: py rekordbox\tools\crushwatch.py   Stop: Ctrl+C in this window (or close it).
# Auto-summarize is off for this repo in crush.json (options.disable_auto_summarize).
param(
  [int]$Minutes = 60,
  [int]$RunTimeoutMinutes = 20,
  [string]$Trailer = 'Assisted-by: Crush:qwen3.8-flash-next-unsloth-ud-q5_k_xl'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$others = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' or Name='pwsh.exe'" |
  Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -match '(bugfix|port)_loop\.ps1' })
if ($others) { throw "another loop is running (pid $($others.ProcessId -join ', '))" }
if (Get-Process crush -ErrorAction SilentlyContinue) { throw 'crush.exe is already running; stop it first' }
$crush = Join-Path $env:ProgramFiles 'nodejs\node_modules\@charmland\crush\bin\crush.exe'
if (-not (Test-Path $crush)) { $crush = (Get-Command crush.exe -ErrorAction Stop).Source }

$logDir = Join-Path $root ('.crush\bugfix-loop\' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force $logDir | Out-Null
$summary = Join-Path $logDir 'summary.txt'
$findings = Join-Path $logDir 'findings.md'
$handoff = Join-Path $logDir 'handoff.md'
$skill = Join-Path $HOME '.config\crush\skills\handoff\SKILL.md'
Set-Content $findings "# Bug hunt $(Get-Date -Format s)`n"
function Say($msg) { $line = "$(Get-Date -Format 'HH:mm:ss') $msg"; Write-Host $line; Add-Content $summary $line }

# Typecheck + unit tests; '' when green, else the last lines of the failure.
function Get-Checks {
  $out = cmd /c 'pnpm run typecheck 2>&1 && pnpm test 2>&1'
  if ($LASTEXITCODE -eq 0) { return '' }
  ($out | Select-Object -Last 30) -join "`n"
}

# keep the PC awake; block pushes while unattended
Add-Type -Namespace BugfixLoop -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
[void][BugfixLoop.Power]::SetThreadExecutionState([uint32]'0x80000001')
$hook = Join-Path $root '.git\hooks\pre-push'
$ownHook = $false
if (-not (Test-Path $hook)) {
  Set-Content $hook "#!/bin/sh`necho 'push blocked: tools/bugfix_loop.ps1 is running' >&2`nexit 1`n" -NoNewline
  $ownHook = $true
}

$deadline = (Get-Date).AddMinutes($Minutes)
$feedback = ''
$run = 0
$startHead = git rev-parse HEAD
try {
  Say "start: $Minutes min until $($deadline.ToString('HH:mm')), HEAD $(git rev-parse --short HEAD), logs $logDir"
  while ((Get-Date) -lt $deadline) {
    $run++
    $left = [int][Math]::Ceiling(($deadline - (Get-Date)).TotalMinutes)
    $budget = [Math]::Min($left, $RunTimeoutMinutes)
    $resume = ''
    if (Test-Path $handoff) {
      $consumed = Join-Path $logDir "handoff-used-$run.md"
      Move-Item $handoff $consumed
      $resume = "A previous run ran out of context and left a handoff: read $consumed FIRST and finish that work before looking for a new bug."
    }
    $fix = if ($feedback) { "FIRST fix this, the loop's check after the previous run failed (pnpm run typecheck; pnpm test):`n$feedback" } else { '' }
    $prompt = @"
You are an unattended bug hunter in the LEDroom repo (read readme.md; AGENTS.md files where present). Run $run, you have about $budget minutes.
$fix
$resume
Do exactly ONE bug in this run:
1. Find a real bug in src/ or song-request/ (TypeScript: Electron + NestJS backend, React frontend): wrong logic, unhandled errors, races, broken edge cases, wrong types. Read code and tests; no style nits, no refactors, no new features, no dependency changes. Skip rekordbox/ and firmware/ (they need live hardware).
2. Check first that it is not already listed in $findings.
3. Fix it with the smallest change at the root cause; add or adjust a test in tests/ that fails without the fix.
4. Verify with PowerShell (vitest fails under Git Bash): powershell -NoProfile -Command 'pnpm run typecheck; pnpm test'. Both must pass.
5. Commit only the files you changed (git add <paths>, never git add -A or git add .), message: fix: <what>, a short why, last line: $Trailer
6. Append to ${findings}: ## <title>, file:line, the bug, the fix, the commit hash. Unfixed suspicions go there too, marked UNFIXED with the reason.
7. Stop. Do not push. Do not start a second bug.

Context rule: do NOT let your context fill up and get summarized. When it is about two thirds full (long file reads, many tool results, past ~60 tool calls), stop working and use the handoff skill: read $skill and follow it, but save the document to $handoff (not the temp folder). Write in it what you found, what you changed, what is left and the exact next step; commit nothing half done. Then stop: the next run continues from that file.
"@
    $prompt = $prompt.Replace('"', "'")  # Start-Process does not escape inner quotes
    $log = Join-Path $logDir ("run-{0:d2}.log" -f $run)
    $before = git rev-parse HEAD
    Say "run $run start ($budget min)$(if ($resume) { ', resuming from handoff' })"
    $p = Start-Process -FilePath $crush -ArgumentList @('run', '-y', '--quiet', "`"$prompt`"") `
      -WorkingDirectory $root -NoNewWindow -PassThru -RedirectStandardOutput $log -RedirectStandardError "$log.err"
    $runEnd = (Get-Date).AddMinutes($budget)
    while (-not $p.WaitForExit(60000)) {
      if ((Get-Date) -ge $runEnd) { Stop-Process -Id $p.Id -Force; Say "run $run killed after $budget min"; break }
    }
    $commits = [int](git rev-list --count "$before..HEAD")
    $feedback = if ($commits -gt 0) { Get-Checks } else { $feedback }
    $state = if ($feedback) { 'checks FAILED' } else { 'checks ok' }
    Say "run $run end: $commits commit(s), $state$(if (Test-Path $handoff) { ', handoff written' })"
  }
  Say "done: $run run(s), $(git rev-list --count "$startHead..HEAD") commit(s), findings in $findings"
}
finally {
  if ($ownHook -and (Test-Path $hook)) { Remove-Item $hook -Force }
  [void][BugfixLoop.Power]::SetThreadExecutionState([uint32]'0x80000000')
  Get-Process crush -ErrorAction SilentlyContinue | Stop-Process -Force
}
