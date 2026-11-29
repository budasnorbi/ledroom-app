# Loads KEY=VALUE lines into a hashtable: rekordbox\.env next to this script (optional,
# wins), then the ledroom-app root .env one folder up. Empty values don't count.
function Get-DotEnv {
  $vars = @{}
  foreach ($path in @((Join-Path $PSScriptRoot ".env"), (Join-Path (Split-Path $PSScriptRoot -Parent) ".env"))) {
    if (-not (Test-Path $path)) { continue }
    foreach ($line in Get-Content $path) {
      if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$' -and $Matches[2] -and -not $vars.ContainsKey($Matches[1])) {
        $vars[$Matches[1]] = $Matches[2]
      }
    }
  }
  return $vars
}

# Sets key=value in one [section] of an ini file, adding the section or key when missing.
function Set-IniValue([string]$Path, [string]$Section, [string]$Key, [string]$Value) {
  $lines = [System.Collections.Generic.List[string]](Get-Content $Path)
  $start = $lines.FindIndex({ param($l) $l.Trim() -eq "[$Section]" })
  if ($start -lt 0) { $lines.Add(""); $lines.Add("[$Section]"); $lines.Add("$Key=$Value"); Set-Content $Path $lines; return }
  $end = $lines.Count
  for ($i = $start + 1; $i -lt $lines.Count; $i++) { if ($lines[$i].TrimStart().StartsWith("[")) { $end = $i; break } }
  for ($i = $start + 1; $i -lt $end; $i++) {
    if ($lines[$i] -match "^\s*$([regex]::Escape($Key))\s*=") { $lines[$i] = "$Key=$Value"; Set-Content $Path $lines; return }
  }
  $lines.Insert($end, "$Key=$Value")
  Set-Content $Path $lines
}
