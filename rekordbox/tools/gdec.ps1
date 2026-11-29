# Ghidra pseudocode / references from the pre-analysed project of RB_EXE, read-only.
# REA cannot reuse an existing Ghidra project on Windows, and a fresh import of
# rekordbox.exe takes ~25 min, so this calls Ghidra headless directly.
#
#   powershell -File tools\gdec.ps1 0x2eeda20 [0x... ...]        # decompile (RVA or VA)
#   powershell -File tools\gdec.ps1 -Xrefs 0x61ee8e0             # references to an address
#   ... -Out work\rea\name.txt                                   # default: work\ghidra-out\<first addr>.txt
#
# Project: GHIDRA_PROJECT (environment or .env) or work\port720\ghidra\rb720.gpr. Build one per exe version:
#   analyzeHeadless <dir> <name> -import <exe> -loader-loadLocalLibraries false (GHIDRA_MAXMEM=12G, ~25 min)
[CmdletBinding(PositionalBinding = $false)]
param(
  [switch]$Xrefs,
  [string]$Out = '',
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest
)
$ErrorActionPreference = 'Stop'
$Address = @($Rest | ForEach-Object { "$_" -split '[,\s]+' } | Where-Object { $_ })
if (-not $Address) { throw 'usage: gdec.ps1 [-Xrefs] [-Out file] <address> [address ...]' }
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'env.ps1')
$envVars = Get-DotEnv
$gpr = $env:GHIDRA_PROJECT
if (-not $gpr) { $gpr = $envVars['GHIDRA_PROJECT'] }
if (-not $gpr) { $gpr = Join-Path $root 'work\port720\ghidra\rb720.gpr' }
if (-not (Test-Path $gpr)) { throw "Ghidra project not found: $gpr" }
$ghidra = $env:GHIDRA_INSTALL_DIR
if (-not $ghidra) { $ghidra = [Environment]::GetEnvironmentVariable('GHIDRA_INSTALL_DIR', 'User') }
if (-not $ghidra) { throw 'GHIDRA_INSTALL_DIR is not set' }
if (-not $Out) {
  New-Item -ItemType Directory -Force (Join-Path $root 'work\ghidra-out') | Out-Null
  $Out = Join-Path $root ('work\ghidra-out\' + ($(if ($Xrefs) { 'xrefs_' } else { '' })) + $Address[0] + '.txt')
}
if (-not [IO.Path]::IsPathRooted($Out)) { $Out = Join-Path (Get-Location) $Out }  # Java's cwd differs
if (Test-Path $Out) { Remove-Item $Out }  # never report a stale result
$scriptArgs = @($Out); if ($Xrefs) { $scriptArgs += 'xrefs' }; $scriptArgs += $Address
$env:GHIDRA_MAXMEM = '8G'
$log = & "$ghidra\support\analyzeHeadless.bat" (Split-Path -Parent $gpr) ([IO.Path]::GetFileNameWithoutExtension($gpr)) `
  -process rekordbox.exe -noanalysis -readOnly -scriptPath (Join-Path $PSScriptRoot 'ghidra') `
  -postScript Decomp.java @scriptArgs 2>&1 | Out-String
if (-not (Test-Path $Out)) { Set-Content -Path $Out -Value (@('no script output; Ghidra log tail:') + ($log -split "`r?`n" | Select-Object -Last 25)) -Encoding utf8 }
Write-Host "wrote $Out ($((Get-Content $Out).Count) lines)"
