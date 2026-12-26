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
trap { Stop-WithMessage "$_" } # the window would close before the error can be read

# from the exe itself: a folder can have any name
function Get-RekordboxVersion([string]$dir) {
  $exe = Join-Path $dir "rekordbox.exe"
  if (-not (Test-Path -LiteralPath $exe)) { return "" }
  [regex]::Match((Get-Item -LiteralPath $exe).VersionInfo.FileVersion, '\d+\.\d+\.\d+').Value
}

if (-not $RekordboxDir) {
  # wherever Windows says it is installed (as stemmixer.ts windowsRekordboxes), and the usual place
  $listed = 'HKLM:\SOFTWARE\Microsoft', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft', 'HKCU:\SOFTWARE\Microsoft' |
    ForEach-Object { Get-ItemProperty "$_\Windows\CurrentVersion\Uninstall\*" -ErrorAction SilentlyContinue } |
    Where-Object { $_.DisplayName -like 'rekordbox*' -and $_.DisplayIcon } |
    ForEach-Object { ($_.DisplayIcon -replace ',-?\d+$', '').Trim('"') } |
    Where-Object { $_ -like '*\rekordbox.exe' } | ForEach-Object { Split-Path $_ }
  $usual = Get-ChildItem (Join-Path $env:ProgramFiles "rekordbox") -Directory -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty FullName
  $RekordboxDir = @($listed) + @($usual) | Where-Object { $_ -and (Get-RekordboxVersion $_) } |
    Sort-Object { (Get-RekordboxVersion $_) -eq $supported }, { [version](Get-RekordboxVersion $_) } -Descending |
    Select-Object -First 1
}
if (-not $RekordboxDir) { Stop-WithMessage "rekordbox was not found on this computer." }
$version = Get-RekordboxVersion $RekordboxDir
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
  foreach ($name in "version.dll", "StemMixer.ini") {
    $file = Join-Path $RekordboxDir $name
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
  }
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
