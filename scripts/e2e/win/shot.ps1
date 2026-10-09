# Screenshot of the test instance's window, as the screen shows it (Mica and all), at its physical size.
#   shot.ps1 -ProcessId <pid> -Out <file.png> [-Title Bipane]
# SetProcessDPIAware and DWM's bounds: without them the right side was cut off at 125 %.
param([int]$ProcessId, [string]$Out, [string]$Title = 'Bipane')
Add-Type -AssemblyName System.Drawing
Add-Type -Path (Join-Path $PSScriptRoot 'win.cs')
[EmWin]::SetProcessDPIAware() | Out-Null
$h = [EmWin]::Find([uint32]$ProcessId, $Title)
if ($h -eq [IntPtr]::Zero) { 'NO_WINDOW'; exit 1 }
[EmWin]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 400
$r = [EmWin]::Bounds($h)
$bmp = New-Object System.Drawing.Bitmap ($r.R - $r.L), ($r.B - $r.T)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($r.L, $r.T, 0, 0, $bmp.Size)
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
'saved'
