# Unattended Crush loop: runs Crush again and again, one plan task per run, each
# run with a fresh context (the plan file and the commits carry the progress).
#
#   powershell -ExecutionPolicy Bypass -File tools\port_loop.ps1 `
#     -Plan ..\.hermes\plans\2026-11-26_port-rekordbox-7-2-20.md
#   powershell -ExecutionPolicy Bypass -File tools\port_loop.ps1 -Mode live `
#     -Plan ..\.hermes\plans\2026-11-26_live-test-7-2-20.md
#
# -Mode port (default): until the static checker is green.
# -Mode live: drives the installed rekordbox through tools/live.ps1 and tools/ui.py
#   until every "- [ ]" box in the plan is ticked; the checker must stay green.
#   Keeps the display on (synthetic input needs an unlocked desktop: do not lock
#   the PC) and closes rekordbox at the end.
# -Mode feature: implements a feature plan task by task (static code tasks and
#   tasks marked LIVE, which use rekordbox like live mode), until every "- [ ]"
#   box is ticked; the checker must stay green and src\build.bat warning-free.
#
# Stops when: checker exits 0 and the build is clean (done), MaxRuns reached,
# or MaxIdle runs in a row without verified progress. After every run the new
# commits go through tools/check_evidence.py (quoted disassembly must match the
# exe) and tools/sigport.py (no value may contradict the signature port from
# OLD_RB_EXE); a failure is fed into the next run's prompt to fix first and
# does not count as progress.
# Logs: work\port-loop\<start time>\ (run-NN.log per run, summary.txt).
# Safety: crush -y (no prompts, dangerous commands still blocked); a temporary
# pre-push hook refuses every push while the loop runs.
param(
  [Parameter(Mandatory = $true)][string]$Plan,
  [ValidateSet('port', 'live', 'feature')][string]$Mode = 'port',
  [int]$MaxRuns = 40,
  [int]$MaxIdle = 3,
  [int]$RunTimeoutMinutes = 120,
  # verify the commits <VerifyFrom>..HEAD before the first run (e.g. the plan's
  # baseline commit when restarting), so earlier failures get fixed first
  [string]$VerifyFrom = '',
  # last line of every commit message the agent writes (it otherwise copies
  # whatever trailer the latest commits carry, e.g. another model's)
  [string]$Trailer = 'Assisted-by: Crush:qwen3.8-flash-next-unsloth-ud-q4_k_xl',
  # pre-analysed Ghidra project (.gpr) of RB_EXE, queried through tools/gdec.ps1
  # (REA cannot reuse an existing project on Windows; a cold import takes ~25 min)
  [string]$GhidraProject = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
if (-not (Test-Path $Plan)) { throw "plan not found: $Plan" }
# one loop per checkout: two loops (2026-11-28: one started while the previous
# one's run was still going) fight over the working tree and halve the model
# server's speed
$others = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' or Name='pwsh.exe'" |
  Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -match 'port_loop\.ps1' })
if ($others) { throw "another port_loop.ps1 is running (pid $($others.ProcessId -join ', ')): stop it with tools\loop_stop.ps1" }
$crush = Join-Path $env:ProgramFiles 'nodejs\node_modules\@charmland\crush\bin\crush.exe'
if (-not (Test-Path $crush)) { $crush = (Get-Command crush.exe -ErrorAction Stop).Source }

$logDir = Join-Path $root ("work\$Mode-loop\" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force $logDir | Out-Null
$summary = Join-Path $logDir 'summary.txt'
function Say($msg) { $line = "$(Get-Date -Format 'HH:mm:ss') $msg"; Write-Host $line; Add-Content $summary $line }

# live mode: unticked boxes left in the plan
function Get-Unticked { @(Select-String -Path $Plan -Pattern '^\s*- \[ \]').Count }

function Get-Failures {
  $out = & py tools/check_offsets.py 2>&1 | Out-String
  # one "table <v>: checks failed: N" line per table; a skipped table (no exe) counts as one failure
  $ms = [regex]::Matches($out, 'checks failed:\s*(\d+)')
  if ($ms.Count -eq 0) { return 9999 }
  $sum = 0; foreach ($m in $ms) { $sum += [int]$m.Groups[1].Value }
  $sum + ([regex]::Matches($out, '(?m)^SKIP table')).Count
}

# Independent verification of a run's commits (the checker alone only proves
# "pinned bytes are at the pinned RVA"): quoted evidence must match the exe
# (check_evidence.py) and no value may contradict the signature port from the
# old exe (sigport.py DIFFER). Returns '' when clean, else the failure lines.
function Get-Verification($range) {
  $msg = @()
  $ev = & py tools/check_evidence.py $range 2>&1
  if ($LASTEXITCODE -ne 0) { $msg += ($ev | Where-Object { $_ -match '^(FAIL|  WRONG)' }) }
  $sp = & py tools/sigport.py 2>&1
  if ($LASTEXITCODE -ne 0) { $msg += ($sp | Where-Object { $_ -match '^DIFFER' }) }
  ($msg -join "`n")
}

# keep the PC from sleeping while the loop runs (the display may still turn off)
Add-Type -Namespace PortLoop -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
$ES_CONTINUOUS = [uint32]'0x80000000'; $ES_SYSTEM_REQUIRED = [uint32]1; $ES_DISPLAY_REQUIRED = [uint32]2
$power = $ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED
if ($Mode -ne 'port') { $power = $power -bor $ES_DISPLAY_REQUIRED }  # synthetic input needs a live desktop
[void][PortLoop.Power]::SetThreadExecutionState($power)

# block pushes while unattended
$hook = Join-Path $root '.git\hooks\pre-push'
$ownHook = $false
# a hook left behind by a loop that was killed (its finally never ran) is ours
if ((Test-Path $hook) -and ((Get-Content $hook -Raw) -match 'push blocked: tools/port_loop\.ps1')) { Remove-Item $hook -Force }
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
- start with py tools/sigport.py <names of the task's kRva values>: it ports
  each value from the previous version's exe by masked byte signature. Its
  result is a suggestion and a second clue, not proof: confirm it in the
  disassembly yourself. If your value and sigport's differ, find out why
  before committing (sigport.py DIFFER fails this run);
- find each value with evidence from the tools (disassembly / bytes / RTTI /
  xrefs), never by guessing;
- after each value: run py tools/check_offsets.py; when that value passes,
  commit it (explicit paths only) with the evidence in the commit message.
  Quote at least one instruction or byte run per value in a checkable form,
  "0x<rva>: <mnemonic> <operands>" or "0x<rva>: <hex bytes>", copied from
  rb.dis() output (a vtable: the ctor's lea of it; a global: an instruction
  using it, with "-> 0x<target>"). py tools/check_evidence.py HEAD~1..HEAD
  compares every such quote with the exe; run it before going on;
- when all checker lines of the task pass, tick the task in the plan and commit
  the plan;
- if a value cannot be proven, write it under the task as UNKNOWN with what you
  tried, commit the plan, and go on with the next value.
End every commit message with exactly this trailer line and no other
attribution (no Co-Authored-By lines, even if earlier commits have them):
$Trailer
Never push, never install anything, never start rekordbox, never change the
evidence rules. Never edit the tools that verify you: tools/check_offsets.py,
tools/check_evidence.py, tools/sigport.py, tools/exeimg.py, tools/port_loop.ps1.
If one of them reports something you can show is wrong, write it in the plan
under the task as CHECKER BUG with the exact output and the exe bytes, commit
the plan, and go on; a human fixes the tool. When the task is finished (or every remaining value of it is
UNKNOWN), stop and end your reply with one line: TASK DONE <number>.
"@

if ($Mode -eq 'live') {
  $prompt = @"
You are running unattended: no human will answer questions or approve anything,
and nobody is at the PC. Read AGENTS.md (the "Evidence rules for offsets" and
"Git" sections are mandatory) and the plan $Plan, including its rules section.

Do exactly ONE task in this run: the first task in the plan whose box is not
ticked (or the one that is partly done). Drive rekordbox only as the plan says
(tools/live.ps1, tools/ui.py, tools/rbwin.py) and prove every effect with text
output (StemMixer.log, tools/gains.py, tools/rms.py, tools/jtree.py). Write the
evidence under the task, tick it and commit the plan (explicit path).
If a check fails because of StemMixer, fix it as the plan says: evidence rules
for any offset, commit, tools/live.ps1 cycle, redo the check. After a change to
src/offsets.h or src/offsets/, py tools/check_offsets.py must stay at 0 failures and quoted
evidence must pass py tools/check_evidence.py HEAD~1..HEAD.
If something cannot be done (a dialog you cannot close, no track to load),
write BLOCKED with the exact output under the task, commit the plan and stop.
End every commit message with exactly this trailer line and no other
attribution (no Co-Authored-By lines, even if earlier commits have them):
$Trailer
Never push, never install software, never kill rekordbox, never test the
watch-folder import. The running rekordbox is READ ONLY: never attach a
debugger, set breakpoints or thread contexts, suspend its threads or write its
memory; only read it with tools/mem.py. Never edit the tools that verify you or drive the test:
tools/check_offsets.py, tools/check_evidence.py, tools/sigport.py,
tools/exeimg.py, tools/port_loop.ps1, tools/live.ps1, tools/rbwin.py. If one
of them is wrong, write CHECKER BUG with the exact output under the task.
When the task is finished (or BLOCKED), stop and end your reply with one
line: TASK DONE <id>.
"@
}

if ($Mode -eq 'feature') {
  $prompt = @"
You are running unattended: no human will answer questions or approve anything.
AGENTS.md is already in your context (the "Evidence rules for offsets", "Patching
rules", "Architecture" and "Git" sections are mandatory).

Do exactly ONE task in this run: the first task in the plan $Plan whose box is not
ticked (or the one that is partly done). Read narrowly, the model server is slow:
- find it with: grep -n "^#\|- \[ \]" $Plan  (headings and open boxes, with line numbers);
- read only the plan's rules/design sections (top of the file) and YOUR task's
  section (view with offset/limit). Do not read the whole plan, other plans, or
  long evidence files unless your task names them;
- if the task names a ready-made script, run it instead of writing your own;
- run your first command that does the task's work within your first 10 tool calls.
Follow the plan's design; if you must deviate, write why under the task.
- Code tasks: after editing src/, run src\build.bat; it must finish with no
  errors and no warnings before you commit.
- Every new offset, slot or field value follows the evidence rules: quote
  "0x<rva>: <mnemonic> <operands>" lines copied from rb.dis() in the commit
  message, run py tools/check_offsets.py (must stay at 0 failures) and
  py tools/check_evidence.py HEAD~1..HEAD before going on. One value per commit.
  A value you cannot prove: write UNKNOWN and what you tried under the task.
- Tasks marked LIVE: rekordbox is started, stopped and redeployed ONLY with
  powershell -ExecutionPolicy Bypass -File tools/live.ps1 deploy|start|gate|stop|cycle;
  drive it only with tools/ui.py, tools/rbkeys.py, tools/rbwin.py, and prove every
  effect with text output (StemMixer.log, tools/mem.py, tools/gains.py,
  tools/jtree.py). Never kill rekordbox, never test the watch-folder import,
  never delete or edit tracks, playlists or preferences.
- The running rekordbox is READ ONLY: only read its memory (tools/mem.py).
  Never attach a debugger, never set breakpoints or thread contexts, never
  suspend its threads, never write its memory or PEB, never inject anything.
  Find who writes a field statically (rb.xrefs, tools/gdec.ps1, rb.dis).
  Press esc before you end so no menu or dialog stays open.
- Write the evidence (exact tool output lines) under the task, tick it (- [x])
  and commit the plan (explicit path).
If something cannot be done, write BLOCKED with the exact output under the task,
commit the plan and stop.
End every commit message with exactly this trailer line and no other
attribution (no Co-Authored-By lines, even if earlier commits have them):
$Trailer
Never push, never install software outside node/ (npm install there is allowed
when the task says so). Never edit the tools that verify you or drive the test:
tools/check_offsets.py, tools/check_evidence.py, tools/sigport.py,
tools/exeimg.py, tools/port_loop.ps1, tools/live.ps1, tools/rbwin.py. If one of
them is wrong, write CHECKER BUG with the exact output under the task.
When the task is finished (or BLOCKED), stop and end your reply with one
line: TASK DONE <id>.
"@
}

if ($GhidraProject) {
  if (-not (Test-Path $GhidraProject)) { throw "Ghidra project not found: $GhidraProject" }
  $env:GHIDRA_PROJECT = (Resolve-Path $GhidraProject).Path   # read by tools/gdec.ps1 in crush's shell
  $prompt += @"


Ghidra pseudocode of the current exe is available from a pre-analysed project
(read-only, about 10 s per call):
  powershell -ExecutionPolicy Bypass -File tools/gdec.ps1 0x<rva> [0x<rva> ...]
  powershell -ExecutionPolicy Bypass -File tools/gdec.ps1 -Xrefs 0x<rva>
It writes work/ghidra-out/<addr>.txt; grep that file instead of printing it.
Use it for what sigport cannot give: field offsets, slot indices, call and
register contracts, and to confirm a function's role. Pseudocode is a clue,
not proof: quote the instruction from rb.dis() as the evidence.
"@
}

try {
  $fails = Get-Failures
  $todo = if ($Mode -ne 'port') { Get-Unticked } else { $fails }
  Say "start ($Mode): plan $Plan, checker failures $fails, open: $todo, HEAD $(git rev-parse --short HEAD)"
  $idle = 0
  $feedback = if ($VerifyFrom) { Get-Verification "$VerifyFrom..HEAD" } else { '' }
  if ($feedback) { Say "verification of $VerifyFrom..HEAD failed, first run fixes it:`n$feedback" }
  for ($run = 1; $run -le $MaxRuns; $run++) {
    if ($todo -eq 0 -and -not $feedback) { break }
    $before = git rev-parse HEAD
    $log = Join-Path $logDir ('run-{0:D2}.log' -f $run)
    $runPrompt = $prompt
    if ($feedback) {
      $runPrompt += @"


FIRST fix what the verification of the previous run found, before any new task:
$feedback
A WRONG quote or a DIFFER value means the value may be wrong: re-derive it, and
if it was wrong commit the corrected value with new evidence. A commit "without
checkable evidence" is repaired by a new commit titled "evidence: <its sha>"
that quotes "0x<rva>: <instruction>" lines from rb.dis(). Never rewrite history.
"@
    }
    Say "run $run started (log $log)"
    # Start-Process (PS 5) wraps the argument in quotes without escaping inner ones:
    # a " in the prompt would split it into stray crush flags
    $runPrompt = $runPrompt.Replace('"', "'")
    $p = Start-Process -FilePath $crush -ArgumentList @('run', '-y', '--quiet', "`"$runPrompt`"") `
      -WorkingDirectory $root -NoNewWindow -PassThru `
      -RedirectStandardOutput $log -RedirectStandardError "$log.err"
    # wait in 5-minute slices and leave a heartbeat: a summary.txt whose last
    # line is older than ~6 min means the loop itself died (killed from outside)
    $runStart = Get-Date
    while (-not $p.WaitForExit(300000)) {
      $mins = [int]((Get-Date) - $runStart).TotalMinutes
      if ($mins -ge $RunTimeoutMinutes) {
        Stop-Process -Id $p.Id -Force
        Say "run $run killed after $RunTimeoutMinutes min"
        break
      }
      Say "run $run still running ($mins min; watch it: py tools/crushwatch.py)"
    }
    $after = git rev-parse HEAD
    $commits = [int](git rev-list --count "$before..$after")
    $newFails = Get-Failures
    $newTodo = if ($Mode -ne 'port') { Get-Unticked } else { $newFails }
    $tail = (Get-Content $log -Tail 3 -ErrorAction SilentlyContinue) -join ' | '
    Say "run $run ended: $commits new commit(s), failures $fails -> $newFails, open $todo -> $newTodo; last output: $tail"
    $feedback = if ($commits -gt 0) { Get-Verification "$before..$after" } else { $feedback }
    if ($Mode -ne 'port' -and $newFails -gt 0) {
      $feedback = (@($feedback, "py tools/check_offsets.py reports $newFails failure(s); it must stay at 0.") | Where-Object { $_ }) -join "`n"
    }
    if ($feedback) { Say "run $run failed verification:`n$feedback" }
    # progress = new commits or fewer open items, and the run's commits verified
    if (($commits -eq 0 -and $newTodo -ge $todo) -or $feedback) { $idle++ } else { $idle = 0 }
    $fails = $newFails
    $todo = $newTodo
    if ($idle -ge $MaxIdle) { Say "stopping: $MaxIdle runs in a row without verified progress"; break }
  }
  $sp = (& py tools/sigport.py 2>&1 | Select-Object -Last 1)
  $ev = (& py tools/check_evidence.py 2>&1 | Select-Object -Last 1)
  Say "final: $sp; $ev (main..HEAD)"
  if ($fails -eq 0 -and $Mode -eq 'port') {
    # redirect inside cmd: PowerShell 5 with ErrorAction Stop turns native stderr into a fatal error
    $build = cmd /c "src\build.bat 2>&1" | Out-String
    $warn = ([regex]::Matches($build, 'warning C\d+')).Count
    $err = ([regex]::Matches($build, 'error C\d+|fatal error')).Count
    Say "checker green; build: $err error(s), $warn warning(s)"
  }
  Say "end: open $todo, failures $fails, HEAD $(git rev-parse --short HEAD), uncommitted: $((git status --short | Measure-Object).Count) file(s)"
}
finally {
  if ($Mode -ne 'port') {
    $c = & py tools/rbwin.py close 120 2>&1 | Out-String  # leave the PC without a running rekordbox
    Add-Content $summary "$(Get-Date -Format 'HH:mm:ss') rekordbox at exit: $($c.Trim())"
  }
  if ($ownHook) { Remove-Item $hook -Force -ErrorAction SilentlyContinue }
  [void][PortLoop.Power]::SetThreadExecutionState($ES_CONTINUOUS)
}
