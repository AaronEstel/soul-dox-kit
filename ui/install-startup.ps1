# Adds a shortcut to start-souldox.vbs in your Startup folder so the viewer runs at login.
# -Data sets SOULDOX_DATA (your user environment) to the archive the viewer should open.
param([string]$Data = '')
if ($Data) {
  [Environment]::SetEnvironmentVariable('SOULDOX_DATA', (Resolve-Path $Data).Path, 'User')
  Write-Host "SOULDOX_DATA set to $((Resolve-Path $Data).Path)"
}
$startup = [Environment]::GetFolderPath('Startup')
$lnk = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $startup 'Soul Dox.lnk'))
$lnk.TargetPath = Join-Path $PSScriptRoot 'start-souldox.vbs'
$lnk.WorkingDirectory = $PSScriptRoot
$lnk.Save()
Write-Host "Installed: $($lnk.FullName)"
