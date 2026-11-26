# Unattended port loop: runs Crush again and again, one plan task per run, each
# run with a fresh context (the plan file and the commits carry the progress),
# until the static checker is green or the agent stops making progress.
#
#   powershell -ExecutionPolicy Bypass -File tools\port_loop.ps1 `
#     -Plan .hermes\plans\2026-11-26_port-rekordbox-7-2-20.md
#
# Stops when: checker exits 0 and the build is clean (done), MaxRuns reached,
# or MaxIdle runs in a row without a new commit and without fewer failures.
# Logs: work\port-loop\<start time>\ (run-NN.log per run, summary.txt).
# Safety: crush -y (no prompts, dangerous commands still blocked); a temporary
# pre-push hook refuses every push while the loop runs.
param(
  [Parameter(Mandatory = $true)][string]$Plan,
  [int]$MaxRuns = 40,
  [int]$MaxIdle = 3,
  [int]$RunTimeoutMinutes = 120
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
if (-not (Test-Path $Plan)) { throw "plan not found: $Plan" }
$crush = Join-Path $env:ProgramFiles 'nodejs\node_modules\@charmland\crush\bin\crush.exe'
if (-not (Test-Path $crush)) { $crush = (Get-Command crush.exe -ErrorAction Stop).Source }

$logDir = Join-Path $root ("work\port-loop\" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force $logDir | Out-Null
$summary = Join-Path $logDir 'summary.txt'
function Say($msg) { $line = "$(Get-Date -Format 'HH:mm:ss') $msg"; Write-Host $line; Add-Content $summary $line }

function Get-Failures {
  $out = & py tools/check_offsets.py 2>&1 | Out-String
  $m = [regex]::Match($out, 'checks failed:\s*(\d+)')
  if ($m.Success) { [int]$m.Groups[1].Value } else { 9999 }
}

# keep the PC from sleeping while the loop runs (the display may still turn off)
Add-Type -Namespace PortLoop -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
$ES_CONTINUOUS = [uint32]'0x80000000'; $ES_SYSTEM_REQUIRED = [uint32]1
[void][PortLoop.Power]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED)

# block pushes while unattended
$hook = Join-Path $root '.git\hooks\pre-push'
$ownHook = $false
if (-not (Test-Path $hook)) {
  Set-Content $hook "#!/bin/sh`necho 'push blocked: tools/port_loop.ps1 is running' >&2`nexit 1`n" -NoNewline
  $ownHook = $true
}

$prompt = @"
You are running unattended: no human will answer questions or approve anything.
Read AGENTS.md (the "Evidence rules for offsets" and "Git" sections are mandatory)
and the plan $Plan.

Do exactly ONE task in this run: the first task in the plan that is not ticked
(or the one that is partly done). For it:
- find each value with evidence from the tools (disassembly / bytes / RTTI /
  xrefs), never by guessing;
- after each value: run py tools/check_offsets.py; when that value passes,
  commit it (explicit paths only) with the evidence in the commit message;
- when all checker lines of the task pass, tick the task in the plan and commit
  the plan;
- if a value cannot be proven, write it under the task as UNKNOWN with what you
  tried, commit the plan, and go on with the next value.
Never push, never install anything, never start rekordbox, never change the
evidence rules. When the task is finished (or every remaining value of it is
UNKNOWN), stop and end your reply with one line: TASK DONE <number>.
"@

try {
  $fails = Get-Failures
  Say "start: plan $Plan, checker failures $fails, HEAD $(git rev-parse --short HEAD)"
  $idle = 0
  for ($run = 1; $run -le $MaxRuns; $run++) {
    if ($fails -eq 0) { break }
    $before = git rev-parse HEAD
    $log = Join-Path $logDir ('run-{0:D2}.log' -f $run)
    Say "run $run started (log $log)"
    $p = Start-Process -FilePath $crush -ArgumentList @('run', '-y', '--quiet', $prompt) `
      -WorkingDirectory $root -NoNewWindow -PassThru `
      -RedirectStandardOutput $log -RedirectStandardError "$log.err"
    if (-not $p.WaitForExit($RunTimeoutMinutes * 60 * 1000)) {
      Stop-Process -Id $p.Id -Force
      Say "run $run killed after $RunTimeoutMinutes min"
    }
    $after = git rev-parse HEAD
    $commits = [int](git rev-list --count "$before..$after")
    $newFails = Get-Failures
    $tail = (Get-Content $log -Tail 3 -ErrorAction SilentlyContinue) -join ' | '
    Say "run $run ended: $commits new commit(s), failures $fails -> $newFails; last output: $tail"
    if ($commits -eq 0 -and $newFails -ge $fails) { $idle++ } else { $idle = 0 }
    $fails = $newFails
    if ($idle -ge $MaxIdle) { Say "stopping: $MaxIdle runs in a row without progress"; break }
  }
  if ($fails -eq 0) {
    $build = cmd /c src\build.bat 2>&1 | Out-String
    $warn = ([regex]::Matches($build, 'warning C\d+')).Count
    $err = ([regex]::Matches($build, 'error C\d+|fatal error')).Count
    Say "checker green; build: $err error(s), $warn warning(s)"
  }
  Say "end: failures $fails, HEAD $(git rev-parse --short HEAD), uncommitted: $((git status --short | Measure-Object).Count) file(s)"
}
finally {
  if ($ownHook) { Remove-Item $hook -Force -ErrorAction SilentlyContinue }
  [void][PortLoop.Power]::SetThreadExecutionState($ES_CONTINUOUS)
}
