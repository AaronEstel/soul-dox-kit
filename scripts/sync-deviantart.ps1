# Daily DeviantArt sync: new deviations and favorites from the API, their tags and folders, the new images
# downloaded and sent to Immich, and the gallery's new deviations added to the timeline. Every step only takes
# what's new, so a quiet day costs a handful of API calls. Meant for a scheduled task; the log is
# _raw/deviantart/sync.log in the data repo. Stops at the first failing step (exit code in the log), and if the
# DeviantArt login needs renewing it says so instead of opening a browser.
# The data repo is -Data, else $env:SOULDOX_DATA, else the folder above scripts/.

param([string]$Data = '')
if (-not $Data) { $Data = if ($env:SOULDOX_DATA) { $env:SOULDOX_DATA } else { Split-Path -Parent $PSScriptRoot } }
$kit = Split-Path -Parent $PSScriptRoot
$log = Join-Path $Data '_raw\deviantart\sync.log'
New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null
Set-Location $Data
function Say($msg) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $msg" | Add-Content -Path $log -Encoding utf8 }

$steps = @(
  @('new deviations and favorites', 'scripts/fetch-deviantart.js', '--incremental', '--unattended'),
  @('their tags', 'scripts/fetch-deviantart-tags.js'),
  @('folders (for Immich albums)', 'scripts/fetch-deviantart-folders.js'),
  @('download new images', 'scripts/build-deviantart-metadata.js'),
  @('upload new images to Immich', 'scripts/immich-upload.js', '_raw/deviantart/images', '--metadata=meta/upload-metadata-deviantart.json'),
  @('timeline', 'scripts/parse-deviantart.js'),
  @('search index', 'scripts/build-index.js', '--quick')
)
Say 'sync started'
foreach ($s in $steps) {
  $name, $script = $s[0], $s[1]
  $rest = @($s | Select-Object -Skip 2)   # always an array, so a lone flag splats too
  $out = & node (Join-Path $kit $script) @rest 2>&1
  $code = $LASTEXITCODE
  # progress lines end in carriage returns; keep the last state of each line, and only the tail of a long run
  $lines = @($out | ForEach-Object { ("$_" -split "`r")[-1] } | Where-Object { $_.Trim() })
  $lines | Select-Object -Last 12 | ForEach-Object { "    $_" } | Add-Content -Path $log -Encoding utf8
  if ($code -ne 0) { Say "FAILED at '$name' (exit $code)"; exit $code }
  Say "ok: $name"
}
Say 'sync finished'
