# Copies a memory card (or any small USB disk) sector by sector into _raw/old-devices/sd-cards/, without
# writing to it, so a card whose filesystem won't open can be examined and recovered from the copy instead.
# Unreadable sectors are retried one at a time and zero-filled; their offsets go in the .log next to the image.
# Raw disk access needs an elevated PowerShell (Run as administrator).
#
# Usage:
#   .\scripts\image-sd-card.ps1                      # list USB disks and their numbers
#   .\scripts\image-sd-card.ps1 -Disk 2 -Name found-8gb
# The data repo is -Data, else $env:SOULDOX_DATA, else the folder above scripts/.

param([int]$Disk = -1, [string]$Name = '', [string]$Data = '')
$ErrorActionPreference = 'Stop'

if (-not $Data) { $Data = if ($env:SOULDOX_DATA) { $env:SOULDOX_DATA } else { Split-Path -Parent $PSScriptRoot } }
$raw = Join-Path $Data '_raw'
$usb = Get-Disk | Where-Object { $_.BusType -eq 'USB' }

if ($Disk -lt 0 -or -not $Name) {
  $usb | Select-Object Number, FriendlyName, @{ n = 'GB'; e = { [math]::Round($_.Size / 1GB, 1) } }, PartitionStyle | Format-Table -AutoSize
  'Run again with -Disk <Number> -Name <short-name> from an elevated PowerShell.'
  return
}

$d = $usb | Where-Object { $_.Number -eq $Disk }
if (-not $d) { throw "Disk $Disk is not a USB disk; refusing." }
if ($d.Size -gt 256GB) { throw "Disk $Disk is larger than 256 GB; refusing, since this is meant for memory cards." }
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { throw 'Raw disk reads need an elevated PowerShell (Run as administrator).' }

$outDir = Join-Path $raw 'old-devices\sd-cards'
New-Item -ItemType Directory -Force $outDir | Out-Null
$img = Join-Path $outDir "$Name.img"
$log = Join-Path $outDir "$Name.log"
if (Test-Path $img) { throw "$img already exists." }

$size = [int64]$d.Size
$chunk = [int64]4MB
$sector = [int64]512
"Imaging disk $Disk ($($d.FriendlyName), $size bytes) to $img" | Tee-Object -FilePath $log
$src = [System.IO.File]::Open("\\.\PhysicalDrive$Disk", 'Open', 'Read', 'ReadWrite')
$dst = [System.IO.File]::Open($img, 'CreateNew', 'Write', 'None')
$buf = New-Object byte[] ([int]$chunk)
$one = New-Object byte[] ([int]$sector)
$bad = 0
$pos = [int64]0
$sw = [Diagnostics.Stopwatch]::StartNew()
try {
  while ($pos -lt $size) {
    $len = [int][math]::Min([int64]$chunk, [int64]($size - $pos))
    try {
      $src.Position = $pos
      $got = 0
      while ($got -lt $len) { $n = $src.Read($buf, $got, $len - $got); if ($n -le 0) { throw 'short read' }; $got += $n }
      $dst.Write($buf, 0, $len)
    } catch {
      # fall back to single sectors for this chunk, zero-filling the ones that fail
      for ($s = [int64]0; $s -lt $len; $s += $sector) {
        try {
          $src.Position = $pos + $s
          if ($src.Read($one, 0, [int]$sector) -ne $sector) { throw 'short read' }
        } catch {
          [Array]::Clear($one, 0, [int]$sector)
          $bad++
          "bad sector at byte offset $($pos + $s)" | Add-Content $log
        }
        $dst.Write($one, 0, [int]$sector)
      }
    }
    $pos += $len
    if (($pos / $chunk) % 64 -eq 0) { Write-Progress -Activity "Imaging disk $Disk" -Status "$([math]::Round($pos / 1MB)) of $([math]::Round($size / 1MB)) MB" -PercentComplete ($pos * 100 / $size) }
  }
} finally {
  $src.Close()
  $dst.Close()
}
$hash = (Get-FileHash $img -Algorithm SHA256).Hash
"Done in $([math]::Round($sw.Elapsed.TotalMinutes, 1)) min: $bad unreadable sectors (zero-filled). SHA-256 $hash" | Tee-Object -FilePath $log -Append
