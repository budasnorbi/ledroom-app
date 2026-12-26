# Removes StemMixer from a rekordbox folder (rekordbox itself is never modified).
param([string]$RekordboxDir)
$ErrorActionPreference = "Stop"
. "$PSScriptRoot\env.ps1"
if (-not $RekordboxDir) { $RekordboxDir = (Get-DotEnv)["REKORDBOX_DIR"] }
if (-not $RekordboxDir) { throw "Set REKORDBOX_DIR in .env or pass -RekordboxDir." }
if (Get-Process rekordbox -ErrorAction SilentlyContinue) { throw "Close rekordbox first." }
foreach ($file in "$RekordboxDir\version.dll", "$RekordboxDir\StemMixer.ini") {
  if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
}
Write-Host "StemMixer removed."
