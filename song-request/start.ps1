# Starts the song request server.
# Usage: powershell -ExecutionPolicy Bypass -File start.ps1
#
# If Tailscale is installed, the guest page is also published on a public HTTPS address
# (Tailscale Funnel), so guests can use mobile data and need no WiFi. Set TUNNEL=none in .env
# to turn that off, or set PUBLIC_URL yourself when using another tunnel (e.g. Cloudflare).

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

# Settings the script needs before node reads .env itself (real environment variables win).
function Get-Setting($name, $default) {
    $value = [Environment]::GetEnvironmentVariable($name)
    if (-not $value -and (Test-Path .env)) {
        $line = Get-Content .env | Where-Object { $_ -match "^\s*$name\s*=" } | Select-Object -Last 1
        if ($line) { $value = ($line -split '=', 2)[1].Trim() }
    }
    if ($value) { $value } else { $default }
}

$guestPort = Get-Setting 'GUEST_PORT' '3000'
$publicUrl = Get-Setting 'PUBLIC_URL' ''
$tunnel = Get-Setting 'TUNNEL' 'tailscale'

$tailscale = (Get-Command tailscale -ErrorAction SilentlyContinue).Source
if (-not $tailscale -and (Test-Path "$env:ProgramFiles\Tailscale\tailscale.exe")) {
    $tailscale = "$env:ProgramFiles\Tailscale\tailscale.exe"
}

$funnelOn = $false
if (-not $publicUrl -and $tunnel -eq 'tailscale') {
    if (-not $tailscale) {
        Write-Host 'Tailscale not installed: guests must be on the same WiFi (see README).' -ForegroundColor Yellow
    } else {
        try {
            $status = & $tailscale status --json | ConvertFrom-Json
            if ($status.BackendState -ne 'Running') { throw "Tailscale is $($status.BackendState). Open Tailscale and log in." }
            Write-Host 'Publishing the guest page with Tailscale Funnel...'
            Write-Host '(First time only: if a login.tailscale.com link appears, open it and click Enable.)'
            & $tailscale funnel --bg $guestPort | Out-Host
            if ($LASTEXITCODE -ne 0) { throw 'tailscale funnel failed' }
            $funnelOn = $true
            $publicUrl = 'https://' + $status.Self.DNSName.TrimEnd('.')
        } catch {
            Write-Host "Public HTTPS address not available ($($_.Exception.Message)). Guests must be on the same WiFi." -ForegroundColor Yellow
        }
    }
}

$env:PUBLIC_URL = $publicUrl
$env:OPEN_BROWSER = '1'
try {
    node server.js
} finally {
    # Stop publishing when the server stops, so nothing answers on the public address.
    if ($funnelOn) {
        & $tailscale funnel --https=443 off | Out-Null
        Write-Host 'Tailscale Funnel turned off.'
    }
}
