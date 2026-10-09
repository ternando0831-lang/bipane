# A JPEG with an EXIF orientation tag, for the rotate check (Windows' own wallpapers carry none).
#   oriented-jpeg.ps1 -Src <jpg> -Out <jpg> [-Orientation 1]
param([string]$Src, [string]$Out, [int]$Orientation = 1)
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile($Src)
# PropertyItem has no public constructor: one made without it, then filled in (the GDI+ way)
$item = [System.Runtime.Serialization.FormatterServices]::GetUninitializedObject([System.Drawing.Imaging.PropertyItem])
$item.Id = 0x0112
$item.Type = 3
$item.Len = 2
$item.Value = [byte[]]@($Orientation, 0)
$img.SetPropertyItem($item)
$img.Save($Out, [System.Drawing.Imaging.ImageFormat]::Jpeg)
$img.Dispose()
'saved'
