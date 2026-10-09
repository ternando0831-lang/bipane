# Real key presses into the test instance's window, with scan codes (KeyboardEvent.code is filled in; SendKeys left it
# empty and Ctrl+Shift+2 looked broken). Prefer CDP's Input.dispatchKeyEvent; this is for what must come from Windows.
#   keys.ps1 -ProcessId <pid> -Combo "ctrl+shift+2" [-Combo2 ...]
param([int]$ProcessId, [string[]]$Combo, [string]$Title = 'Bipane')
Add-Type -Path (Join-Path $PSScriptRoot 'win.cs')
$h = [EmWin]::Find([uint32]$ProcessId, $Title)
if ($h -eq [IntPtr]::Zero) { 'NO_WINDOW'; exit 1 }
[EmWin]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 200
# name -> vk, scan, extended
$map = @{
  ctrl = @(0x11, 0x1D, $false); shift = @(0x10, 0x2A, $false); alt = @(0x12, 0x38, $false)
  enter = @(0x0D, 0x1C, $false); esc = @(0x1B, 0x01, $false); space = @(0x20, 0x39, $false); tab = @(0x09, 0x0F, $false)
  backspace = @(0x08, 0x0E, $false); delete = @(0x2E, 0x53, $true); home = @(0x24, 0x47, $true); end = @(0x23, 0x4F, $true)
  up = @(0x26, 0x48, $true); down = @(0x28, 0x50, $true); left = @(0x25, 0x4B, $true); right = @(0x27, 0x4D, $true)
  pageup = @(0x21, 0x49, $true); pagedown = @(0x22, 0x51, $true)
}
$digitScan = @(0x0B, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A)
$letterScan = @{ a=0x1E; b=0x30; c=0x2E; d=0x20; e=0x12; f=0x21; g=0x22; h=0x23; i=0x17; j=0x24; k=0x25; l=0x26; m=0x32; n=0x31; o=0x18; p=0x19; q=0x10; r=0x13; s=0x1F; t=0x14; u=0x16; v=0x2F; w=0x11; x=0x2D; y=0x15; z=0x2C }
# (the leading comma keeps each triple whole: PowerShell unrolls an array returned into a pipeline)
function KeyOf([string]$name) {
  $n = $name.ToLower()
  if ($map.ContainsKey($n)) { return ,$map[$n] }
  if ($n -match '^[0-9]$') { return ,@((0x30 + [int]$n), $digitScan[[int]$n], $false) }
  if ($n -match '^[a-z]$') { return ,@([int][char]$n.ToUpper(), $letterScan[$n], $false) }
  if ($n -match '^f([0-9]{1,2})$') { $i = [int]$Matches[1]; $sc = @(0, 0x3B, 0x3C, 0x3D, 0x3E, 0x3F, 0x40, 0x41, 0x42, 0x43, 0x44, 0x57, 0x58)[$i]; return ,@((0x6F + $i), $sc, $false) }
  throw "unknown key: $name"
}
foreach ($c in $Combo) {
  $keys = @($c.Split('+') | ForEach-Object { KeyOf $_ })
  foreach ($k in $keys) { [EmWin]::Key([byte]$k[0], [byte]$k[1], $false, [bool]$k[2]); Start-Sleep -Milliseconds 15 }
  [array]::Reverse($keys)
  foreach ($k in $keys) { [EmWin]::Key([byte]$k[0], [byte]$k[1], $true, [bool]$k[2]); Start-Sleep -Milliseconds 15 }
  Start-Sleep -Milliseconds 120
}
'ok'
