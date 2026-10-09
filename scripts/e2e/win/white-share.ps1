# The share (0-1) of near-white pixels in a part of a PNG, the part given in fractions of its width and height.
#   white-share.ps1 -File <png> -Left 0.7 -Top 0.1 -Right 1 -Bottom 0.9
param([string]$File, [double]$Left, [double]$Top, [double]$Right, [double]$Bottom)
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap $File
$x0 = [int]($bmp.Width * $Left); $x1 = [int]($bmp.Width * $Right) - 1
$y0 = [int]($bmp.Height * $Top); $y1 = [int]($bmp.Height * $Bottom) - 1
$n = 0; $white = 0
for ($y = $y0; $y -le $y1; $y += 3) {
  for ($x = $x0; $x -le $x1; $x += 3) {
    $c = $bmp.GetPixel($x, $y)
    $n++
    if ($c.R -gt 240 -and $c.G -gt 240 -and $c.B -gt 240) { $white++ }
  }
}
$bmp.Dispose()
if ($n -eq 0) { '0' } else { [string]([Math]::Round($white / $n, 4)) }
