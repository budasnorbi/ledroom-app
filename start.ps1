# Starts the song request server for guests on the same WiFi.
# Usage: powershell -ExecutionPolicy Bypass -File start.ps1

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

# Pick up yt-dlp installed with `pip install --user` (no admin needed).
$pyScripts = Get-ChildItem "$env:APPDATA\Python\Python*\Scripts" -Directory -ErrorAction SilentlyContinue
$env:PATH = ((@($pyScripts | ForEach-Object FullName)) + $env:PATH) -join ';'

foreach ($cmd in 'node', 'yt-dlp', 'ffmpeg') {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
        Write-Host "Missing '$cmd'. See README.md for setup." -ForegroundColor Red
        exit 1
    }
}

if (-not (Test-Path node_modules)) { npm install }

Write-Host 'Updating yt-dlp (YouTube breaks old versions often)...'
try {
    if ((Get-Command yt-dlp).Source -like '*Python*') { python -m pip install -U -q yt-dlp }
    else { yt-dlp -U | Out-Host }
} catch { Write-Host 'yt-dlp update failed, continuing.' -ForegroundColor Yellow }

$env:OPEN_BROWSER = '1'
node server.js
