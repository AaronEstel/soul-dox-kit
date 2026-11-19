# Sets up a Windows scheduled task that runs `node scripts/upkeep.js --run` for an archive: it fetches what the
# kit can fetch by itself (photos from Immich, Claude Code prompts, browser history, the viewer's own log, …), adds
# the day lines for anything new in _raw/, masks identifiers and refreshes the search index. Nothing is committed.
# The viewer's Upkeep page shows what each run did; the log is _raw/upkeep/upkeep.log.
#
#   powershell -ExecutionPolicy Bypass -File scripts\install-upkeep.ps1 -Data C:\path\to\archive [-At 04:30] [-EveryDays 1]
#   powershell -ExecutionPolicy Bypass -File scripts\install-upkeep.ps1 -Remove
#
# It runs as you, only while you're signed in, and catches up after the computer was off at the set time.
param([string]$Data = '', [string]$At = '04:30', [int]$EveryDays = 1, [switch]$Remove)

$name = 'Soul Dox upkeep'
if ($Remove) {
  Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "Removed the scheduled task '$name' (if it was there)."
  exit 0
}
if (-not $Data) { $Data = $env:SOULDOX_DATA }
if (-not $Data -or -not (Test-Path (Join-Path $Data 'soul-dox.config.js'))) { Write-Error 'Give the archive with -Data (the folder that holds soul-dox.config.js).'; exit 1 }
$Data = (Resolve-Path $Data).Path
$node = (Get-Command node -ErrorAction Stop).Source
$script = Join-Path $PSScriptRoot 'upkeep.js'

# wscript runs it with no console window; the script's own log has the output
$launcher = Join-Path $PSScriptRoot 'run-upkeep.vbs'
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$launcher`" `"$node`" `"$script`" `"$Data`"" -WorkingDirectory $Data
$trigger = New-ScheduledTaskTrigger -Daily -DaysInterval $EveryDays -At $At
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 4) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Description 'Fetches what soul-dox-kit can fetch by itself and refreshes the archive (scripts/upkeep.js --run).' -Force | Out-Null
Write-Host "Scheduled '$name': every $EveryDays day(s) at $At for $Data"
Write-Host "Run it now with:  Start-ScheduledTask -TaskName '$name'    Remove it with:  install-upkeep.ps1 -Remove"
