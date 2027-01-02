$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$info = Join-Path $repo "P03_HANDOFF\beta_panel_preview\runtime\PREVIEW_URL.txt"
$url = (Get-Content $info | Where-Object { $_ -match '^PANEL_URL=' }) -replace '^PANEL_URL=', ''
if ($url -notmatch '^http://(127\.0\.0\.1|localhost):[0-9]+/login$') { throw 'Start the local preview first.' }
Push-Location (Join-Path $repo "station")
try {
  $hash = (Get-FileHash .\package-lock.json).Hash
  if (!(Test-Path .\node_modules\.bin\electron.cmd) -or !(Test-Path .\node_modules\.station-lock) -or (Get-Content .\node_modules\.station-lock) -ne $hash) {
    npm.cmd ci --no-fund --no-audit
    if ($LASTEXITCODE -ne 0) { throw 'Station installation failed' }
    Set-Content .\node_modules\.station-lock $hash
  }
  & .\node_modules\.bin\electron.cmd . $url
} finally { Pop-Location }
