# Removes StemMixer from a rekordbox folder (rekordbox itself is never modified).
param([string]$RekordboxDir)
$ErrorActionPreference = "Stop"
. "$PSScriptRoot\env.ps1"
if (-not $RekordboxDir) { $RekordboxDir = (Get-DotEnv)["REKORDBOX_DIR"] }
if (-not $RekordboxDir) { throw "Set REKORDBOX_DIR in .env or pass -RekordboxDir." }
if (Get-Process rekordbox -ErrorAction SilentlyContinue) { throw "Close rekordbox first." }
Remove-Item "$RekordboxDir\version.dll", "$RekordboxDir\StemMixer.ini" -ErrorAction SilentlyContinue
Write-Host "StemMixer removed."
