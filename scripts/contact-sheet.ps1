# Builds labeled contact sheets (4 x 3 thumbnails each by default, EXIF orientation honored) from a folder of
# JPEGs and PNGs, so a small batch of photos can be looked through and described for the timeline. Sheets go to
# -Out (keep them out of the archive; a temp folder is fine). Files that won't decode are marked "unreadable".
# For phone screenshots, use fewer, taller cells so the text stays readable: -Cols 3 -Rows 1 -W 520 -H 1150.
#
# Usage: .\scripts\contact-sheet.ps1 -Src <folder> -Out <folder for sheets> [-Cols 4 -Rows 3 -W 480 -H 360]

param([Parameter(Mandatory)][string]$Src, [Parameter(Mandatory)][string]$Out, [int]$Cols = 4, [int]$Rows = 3, [int]$W = 480, [int]$H = 360)
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force $Out | Out-Null
$files = Get-ChildItem $Src -File | Where-Object { $_.Extension -in '.jpg', '.jpeg', '.png' } | Sort-Object Name
$cols = $Cols; $rows = $Rows; $tw = $W; $th = $H; $pad = 24
$font = New-Object System.Drawing.Font('Arial', 14, [System.Drawing.FontStyle]::Bold)
for ($s = 0; $s -lt $files.Count; $s += $cols * $rows) {
  $sheet = New-Object System.Drawing.Bitmap ($cols * $tw), ($rows * ($th + $pad))
  $g = [System.Drawing.Graphics]::FromImage($sheet)
  $g.Clear([System.Drawing.Color]::White)
  $g.InterpolationMode = 'HighQualityBicubic'
  $batch = $files[$s..([math]::Min($s + $cols * $rows, $files.Count) - 1)]
  for ($i = 0; $i -lt $batch.Count; $i++) {
    $x = ($i % $cols) * $tw; $y = [math]::Floor($i / $cols) * ($th + $pad)
    try {
      $img = [System.Drawing.Image]::FromFile($batch[$i].FullName)
      if ($img.PropertyIdList -contains 0x0112) {
        switch ([int]$img.GetPropertyItem(0x0112).Value[0]) { 3 { $img.RotateFlip('Rotate180FlipNone') } 6 { $img.RotateFlip('Rotate90FlipNone') } 8 { $img.RotateFlip('Rotate270FlipNone') } }
      }
      $scale = [math]::Min($tw / $img.Width, $th / $img.Height)
      $w = [int]($img.Width * $scale); $h = [int]($img.Height * $scale)
      $g.DrawImage($img, $x + [int](($tw - $w) / 2), $y + $pad + [int](($th - $h) / 2), $w, $h)
      $img.Dispose()
    } catch { $g.DrawString('unreadable', $font, [System.Drawing.Brushes]::Red, $x + 10, $y + 40) }
    $g.DrawString($batch[$i].BaseName, $font, [System.Drawing.Brushes]::Black, $x + 4, $y + 2)
  }
  $g.Dispose()
  $name = Join-Path $Out ('sheet-{0:d2}.jpg' -f ($s / ($cols * $rows) + 1))
  $sheet.Save($name, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  $sheet.Dispose()
  $name
}
