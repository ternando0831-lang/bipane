# Real mouse input on the test instance's window (what CDP's synthetic events cannot do: OLE drag and drop, the
# double-click timing of Windows).
#   mouse.ps1 -ProcessId <pid> -Action click|double|right -X <css px> -Y <css px> -Scale <devicePixelRatio>
#   mouse.ps1 -ProcessId <pid> -Action drag -X .. -Y .. -ToX .. -ToY .. -Scale .. [-HoldMs 0] [-DropPid <pid>]
#   mouse.ps1 -ProcessId <pid> -Action front                 (the window to the foreground, no input)
# X / Y are page coordinates (getBoundingClientRect); the window is frameless, so the page starts at its top left.
# After the action the cursor rests on the title bar (a tooltip under it would cover the next screenshot).
# Nothing is pressed unless the window under the press is the test instance's, and under the drop the test
# instance's (or -DropPid's, when given): "COVERED ..." instead. Another app in front of the test window took a whole
# drag (2026-10-22, r5: the window of the Claude app, in front and over both points).
param([int]$ProcessId, [string]$Action, [double]$X, [double]$Y, [double]$ToX = 0, [double]$ToY = 0, [double]$Scale = 1, [int]$HoldMs = 0, [string]$Title = 'Bipane', [int]$DropPid = 0)
Add-Type -Path (Join-Path $PSScriptRoot 'win.cs')
[EmWin]::SetProcessDPIAware() | Out-Null
$h = [EmWin]::Find([uint32]$ProcessId, $Title)
if ($h -eq [IntPtr]::Zero) { 'NO_WINDOW'; exit 1 }
[EmWin]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 200
$r = [EmWin]::Bounds($h)
$sx = [int][Math]::Round($r.L + $X * $Scale)
$sy = [int][Math]::Round($r.T + $Y * $Scale)
function OwnerName([uint32]$owner) {
  if ($owner -eq 0) { return 'none' }
  $p = Get-Process -Id $owner -ErrorAction SilentlyContinue
  if ($p) { return $p.ProcessName } else { return "pid $owner" }
}
# -Action front: only that, no input ("ok", "ok from <the app in front before>", or "NOT_FRONT <what was refused>")
if ($Action -eq 'front') {
  $was = [EmWin]::ForegroundOwner()
  $refused = [EmWin]::Front($h, $r.L, $r.T)
  if ($refused) { "NOT_FRONT $refused" } elseif ($was -ne $ProcessId) { "ok from $(OwnerName $was)" } else { 'ok' }
  exit 0
}
$under = [EmWin]::OwnerAt($sx, $sy)
if ($under -ne $ProcessId) {
  # the SetForegroundWindow above was refused (not every time; why, not looked into): see EmWin.Front
  $refused = [EmWin]::Front($h, $r.L, $r.T)
  Start-Sleep -Milliseconds 200
  $under = [EmWin]::OwnerAt($sx, $sy)
}
if ($under -ne $ProcessId) { "COVERED press=$(OwnerName $under) $refused"; exit 0 }
if ($Action -eq 'drag') {
  $tx = [int][Math]::Round($r.L + $ToX * $Scale)
  $ty = [int][Math]::Round($r.T + $ToY * $Scale)
  $landing = [EmWin]::OwnerAt($tx, $ty)
  $meant = if ($DropPid -ne 0) { $DropPid } else { $ProcessId }
  if ($landing -ne $meant) { "COVERED drop=$(OwnerName $landing)"; exit 0 }
  [EmWin]::Drag($sx, $sy, $tx, $ty, $HoldMs)
} else {
  [EmWin]::Click($sx, $sy, $Action)
}
Start-Sleep -Milliseconds 150
[EmWin]::Move([int]($r.L + 300 * $Scale), [int]($r.T + 12 * $Scale))
'ok'
