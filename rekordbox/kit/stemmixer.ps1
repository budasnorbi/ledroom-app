# StemMixer for LEDroom users without the repo: installs or removes version.dll and
# StemMixer.ini (both next to this script) in the rekordbox folder.
# Started by "Install StemMixer.cmd" / "Uninstall StemMixer.cmd"; asks for admin rights
# when rekordbox is in Program Files.
param([switch]$Uninstall, [string]$RekordboxDir)
$ErrorActionPreference = "Stop"
$supported = "7.2.20" # the one version LEDroom works with (stemmixer.ts REKORDBOX_VERSION)

function Stop-WithMessage([string]$msg) {
  Write-Host $msg -ForegroundColor Red
  Read-Host "Press Enter to close"
  exit 1
}

if (-not $RekordboxDir) {
  $root = Join-Path $env:ProgramFiles "rekordbox"
  $RekordboxDir = Get-ChildItem $root -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '(\d+\.\d+\.\d+)' -and (Test-Path (Join-Path $_.FullName "rekordbox.exe")) } |
    Sort-Object { $_.Name -match [regex]::Escape($supported) }, { [version]([regex]::Match($_.Name, '\d+\.\d+\.\d+').Value) } -Descending |
    Select-Object -First 1 -ExpandProperty FullName
}
if (-not $RekordboxDir) { Stop-WithMessage "rekordbox was not found in $env:ProgramFiles\rekordbox." }
$version = [regex]::Match((Split-Path $RekordboxDir -Leaf), '\d+\.\d+\.\d+').Value
if (-not $Uninstall -and $version -ne $supported) {
  Stop-WithMessage "rekordbox $version is not supported. LEDroom works with rekordbox $supported only."
}
if (Get-Process rekordbox -ErrorAction SilentlyContinue) { Stop-WithMessage "Close rekordbox first." }

# Program Files needs admin rights: start again elevated
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
$probe = Join-Path $RekordboxDir ".ledroom-write-test"
try { [IO.File]::WriteAllText($probe, ""); Remove-Item $probe } catch {
  if ($admin) { Stop-WithMessage "Cannot write to $RekordboxDir." }
  $argList = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -RekordboxDir `"$RekordboxDir`""
  if ($Uninstall) { $argList += " -Uninstall" }
  Start-Process powershell -Verb RunAs -ArgumentList $argList
  exit
}

if ($Uninstall) {
  Remove-Item (Join-Path $RekordboxDir "version.dll"), (Join-Path $RekordboxDir "StemMixer.ini") -ErrorAction SilentlyContinue
  Write-Host "StemMixer removed from $RekordboxDir." -ForegroundColor Green
} else {
  Copy-Item (Join-Path $PSScriptRoot "version.dll") (Join-Path $RekordboxDir "version.dll") -Force
  $ini = Join-Path $RekordboxDir "StemMixer.ini"
  # an existing StemMixer.ini keeps the user's settings
  if (-not (Test-Path $ini)) { Copy-Item (Join-Path $PSScriptRoot "StemMixer.ini") $ini }
  Write-Host "StemMixer installed in rekordbox $version ($RekordboxDir)." -ForegroundColor Green
  Write-Host "Settings: $ini   Log: $env:LOCALAPPDATA\StemMixer.log"
}
Read-Host "Press Enter to close"
