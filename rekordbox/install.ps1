# Installs StemMixer (proxy version.dll) into a rekordbox 7.2.19 or 7.2.20 folder (one DLL for both; LEDroom needs 7.2.20).
# Settings come from the ledroom-app root .env (see its .env.sample); -RekordboxDir overrides REKORDBOX_DIR.
param([string]$RekordboxDir)
$ErrorActionPreference = "Stop"
. "$PSScriptRoot\env.ps1"
$envVars = Get-DotEnv
if (-not $RekordboxDir) { $RekordboxDir = $envVars["REKORDBOX_DIR"] }
if (-not $RekordboxDir) { throw "Set REKORDBOX_DIR in .env or pass -RekordboxDir." }
if (-not (Test-Path "$RekordboxDir\rekordbox.exe")) { throw "No rekordbox.exe in '$RekordboxDir' - fix REKORDBOX_DIR in .env (rekordbox may have updated to a new folder)." }
if (Get-Process rekordbox -ErrorAction SilentlyContinue) { throw "Close rekordbox first." }
Copy-Item "$PSScriptRoot\build\version.dll" "$RekordboxDir\version.dll" -Force
$ini = "$RekordboxDir\StemMixer.ini"
if (-not (Test-Path $ini)) { Copy-Item "$PSScriptRoot\StemMixer.ini" $ini }
# Watch folder import settings from .env (only the keys that are set).
for ($i = 1; $i -le 9; $i++) {
  $dir = $envVars["WATCH_FOLDER_$i"]
  if ($dir) { Set-IniValue $ini "Import" "WatchFolder$i" $dir }
}
if ($envVars.ContainsKey("IMPORT_PLAYLIST")) { Set-IniValue $ini "Import" "Playlist" $envVars["IMPORT_PLAYLIST"] }
Write-Host "StemMixer installed to $RekordboxDir. Log: $env:LOCALAPPDATA\StemMixer.log"
