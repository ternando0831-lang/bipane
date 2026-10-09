# Real mouse input on the test instance's window (what CDP's synthetic events cannot do: OLE drag and drop, the
# double-click timing of Windows).
#   mouse.ps1 -ProcessId <pid> -Action click|double|right -X <css px> -Y <css px> -Scale <devicePixelRatio>
#   mouse.ps1 -ProcessId <pid> -Action drag -X .. -Y .. -ToX .. -ToY .. -Scale .. [-HoldMs 0]
# X / Y are page coordinates (getBoundingClientRect); the window is frameless, so the page starts at its top left.
# After the action the cursor rests on the title bar (a tooltip under it would cover the next screenshot).
param([int]$ProcessId, [string]$Action, [double]$X, [double]$Y, [double]$ToX = 0, [double]$ToY = 0, [double]$Scale = 1, [int]$HoldMs = 0, [string]$Title = 'Bipane')
Add-Type -Path (Join-Path $PSScriptRoot 'win.cs')
[EmWin]::SetProcessDPIAware() | Out-Null
$h = [EmWin]::Find([uint32]$ProcessId, $Title)
if ($h -eq [IntPtr]::Zero) { 'NO_WINDOW'; exit 1 }
[EmWin]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 200
$r = [EmWin]::Bounds($h)
$sx = [int][Math]::Round($r.L + $X * $Scale)
$sy = [int][Math]::Round($r.T + $Y * $Scale)
if ($Action -eq 'drag') {
  $tx = [int][Math]::Round($r.L + $ToX * $Scale)
  $ty = [int][Math]::Round($r.T + $ToY * $Scale)
  [EmWin]::Drag($sx, $sy, $tx, $ty, $HoldMs)
} else {
  [EmWin]::Click($sx, $sy, $Action)
}
Start-Sleep -Milliseconds 150
[EmWin]::Move([int]($r.L + 300 * $Scale), [int]($r.T + 12 * $Scale))
'ok'
