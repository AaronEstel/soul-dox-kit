# Copies every local browser history database into _raw/browser-history/pc-YYYY-MM-DD/,
# so the archive keeps them past the browsers' ~90-day retention. Brave's copy also carries
# the phone's browsing, which arrives through Brave Sync.
# Meant to run from a scheduled task (every four weeks works well).
# Parse the result with: node --experimental-sqlite scripts/parse-browser-history.js pc-YYYY-MM-DD
# The data repo is -Data, else $env:SOULDOX_DATA, else the folder above scripts/.

param([string]$Data = '')
if (-not $Data) { $Data = if ($env:SOULDOX_DATA) { $env:SOULDOX_DATA } else { Split-Path -Parent $PSScriptRoot } }
$dest = Join-Path $Data ('_raw\browser-history\pc-' + (Get-Date -Format 'yyyy-MM-dd'))
New-Item -ItemType Directory -Force -Path $dest | Out-Null
$log = Join-Path $dest 'snapshot.log'
"Snapshot started $(Get-Date -Format 'yyyy-MM-dd HH:mm')" | Set-Content -Path $log

function Save-Copy($from, $name) {
  try {
    Copy-Item -LiteralPath $from -Destination (Join-Path $dest $name) -Force -ErrorAction Stop
    "copied $name" | Add-Content -Path $log
  } catch {
    "FAILED $name ($($_.Exception.Message))" | Add-Content -Path $log
  }
}

# Chromium browsers: one History file per profile, named like the existing snapshots
# (edge-default-History, chrome-profile1-History).
$chromium = @(
  @{ Name = 'brave';  Root = "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\User Data" },
  @{ Name = 'edge';   Root = "$env:LOCALAPPDATA\Microsoft\Edge\User Data" },
  @{ Name = 'chrome'; Root = "$env:LOCALAPPDATA\Google\Chrome\User Data" }
)
foreach ($b in $chromium) {
  if (-not (Test-Path $b.Root)) { continue }
  Get-ChildItem -Path $b.Root -Directory |
    Where-Object { $_.Name -eq 'Default' -or $_.Name -match '^Profile \d+$' } |
    ForEach-Object {
      $hist = Join-Path $_.FullName 'History'
      if (Test-Path $hist) {
        $prof = if ($_.Name -eq 'Default') { 'default' } else { 'profile' + ($_.Name -replace '\D', '') }
        Save-Copy $hist "$($b.Name)-$prof-History"
      }
    }
}

# Firefox: places.sqlite per profile
$ffProfiles = @(Get-ChildItem "$env:APPDATA\Mozilla\Firefox\Profiles" -Directory -ErrorAction SilentlyContinue |
  Where-Object { Test-Path (Join-Path $_.FullName 'places.sqlite') })
foreach ($p in $ffProfiles) {
  $name = if ($ffProfiles.Count -eq 1) { 'firefox-places.sqlite' } else { "firefox-$($p.Name -replace '^[^.]*\.', '')-places.sqlite" }
  Save-Copy (Join-Path $p.FullName 'places.sqlite') $name
}

"Snapshot finished $(Get-Date -Format 'yyyy-MM-dd HH:mm')" | Add-Content -Path $log
