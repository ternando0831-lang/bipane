# The update installer on its own (no window): where an update goes when the copy that runs is not the registered one
# (build/installer.nsh, customInit and customInstall; 2026-10-15). Uses build.mjs's BipaneTest installers: their own
# appId (GUID 2af4a3c7-...), update cache and folders under -Root. The user's Bipane is not touched. ASCII only.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\e2e\update\installers.ps1 [-Root <dir>] [T1 T2 ...]
#
# Cases ending in "old" use out-v2old (build.mjs --old <ref>) and are meant to FAIL: the same case without the change.
[CmdletBinding(PositionalBinding = $false)]
param([string]$Root = (Join-Path $env:TEMP 'bipane-e2e\update'), [Parameter(ValueFromRemainingArguments = $true)][string[]]$Cases = @())
$ErrorActionPreference = 'Stop'
$GUID = '2af4a3c7-a925-5d7e-a72f-9699939594d0'
$KeyI = "HKCU:\Software\$GUID"
$KeyU = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$GUID"
$One = Join-Path $Root 'Copy One'
$Two = Join-Path $Root 'CopyTwo'
$Def = Join-Path $env:LOCALAPPDATA 'Programs\BipaneTest'
$Lnk = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\BipaneTest.lnk'
$Cache = Join-Path $env:LOCALAPPDATA 'bipane-insttest-updater'
$Log = Join-Path $Root 'launch.log'
$V1 = Join-Path $Root 'out-v1\BipaneTest-Setup-1.0.1.exe'
$V2 = Join-Path $Root 'out-v2\BipaneTest-Setup-1.0.2.exe'
$V2old = Join-Path $Root 'out-v2old\BipaneTest-Setup-1.0.2.exe'
$script:fails = 0
$sh = New-Object -ComObject WScript.Shell

# the installer with these arguments as they are (/D= last and unquoted, as NSIS wants it), and the folder the app would
# say it runs from (EXPLOREME_UPDATE_DIR) or none
function Run($exe, [string]$argline, $envDir) {
  if ($envDir) { $env:EXPLOREME_UPDATE_DIR = $envDir } else { Remove-Item Env:EXPLOREME_UPDATE_DIR -ErrorAction SilentlyContinue }
  $p = Start-Process -FilePath $exe -ArgumentList $argline -Wait -PassThru
  Remove-Item Env:EXPLOREME_UPDATE_DIR -ErrorAction SilentlyContinue
  return $p.ExitCode
}

function Reset {
  foreach ($d in @($One, $Two, $Def, $Cache)) { if (Test-Path -LiteralPath $d) { Remove-Item -LiteralPath $d -Recurse -Force } }
  foreach ($k in @($KeyI, $KeyU)) { if (Test-Path $k) { Remove-Item $k -Recurse -Force } }
  if (Test-Path -LiteralPath $Lnk) { Remove-Item -LiteralPath $Lnk -Force }
  if (Test-Path -LiteralPath $Log) { Remove-Item -LiteralPath $Log -Force }
}

# the case seen on 2026-10-15: one copy (One) that lost its registration, and a second one (Two) installed and
# registered later (the start menu's shortcut is Two's)
function TwoCopies {
  Reset
  [void](Run $V1 "/S /currentuser /D=$One" $null)
  foreach ($k in @($KeyI, $KeyU)) { Remove-Item $k -Recurse -Force }
  [void](Run $V1 "/S /currentuser /D=$Two" $null)
  Start-Sleep -Milliseconds 300
}

function Marker($d) { $m = Join-Path $d 'marker.txt'; if (Test-Path -LiteralPath $m) { (Get-Content -LiteralPath $m -Raw).Trim() } elseif (Test-Path -LiteralPath $d) { 'empty' } else { '-' } }
function Created($d) { if (Test-Path -LiteralPath $d) { (Get-Item -LiteralPath $d).CreationTime.ToString('HH:mm:ss.fff') } else { '-' } }
function RegVal($k, $n) { if (Test-Path $k) { (Get-ItemProperty $k).$n } else { $null } }

function Snap {
  $l = if (Test-Path -LiteralPath $Lnk) { $sh.CreateShortcut($Lnk).TargetPath } else { '-' }
  $lt = if (Test-Path -LiteralPath $Lnk) { (Get-Item -LiteralPath $Lnk).LastWriteTime.ToString('HH:mm:ss.fff') } else { '-' }
  [pscustomobject]@{
    One = Marker $One; Two = Marker $Two; Def = Marker $Def
    OneCreated = Created $One; TwoCreated = Created $Two
    InstallLocation = RegVal $KeyI 'InstallLocation'; KeepShortcuts = RegVal $KeyI 'KeepShortcuts'
    UninstallString = RegVal $KeyU 'UninstallString'; DisplayVersion = RegVal $KeyU 'DisplayVersion'
    Link = $l; LinkWritten = $lt
    Launched = if (Test-Path -LiteralPath $Log) { (Get-Content -LiteralPath $Log) -join ' | ' } else { '-' }
  }
}

function Check($name, [bool]$ok, $detail) {
  if ($ok) { "  PASS  $name" } else { "  FAIL  $name   ($detail)"; $script:fails++ }
}

function Show($before, $after) {
  "  before: One=$($before.One) Two=$($before.Two) Programs=$($before.Def) registered=$($before.InstallLocation)"
  "  after : One=$($after.One) Two=$($after.Two) Programs=$($after.Def) registered=$($after.InstallLocation) keep=$($after.KeepShortcuts)"
  "          uninstall=$($after.UninstallString)"
  "          shortcut=$($after.Link) (written $($before.LinkWritten) -> $($after.LinkWritten))  started=$($after.Launched)"
}

function Want($t) { return ($Cases.Count -eq 0 -and $t -notlike '*old') -or ($Cases -contains $t) }

if (Want 'T1') {
  "T1 two copies, Two registered, One running: the update goes into One, Two is left alone"
  TwoCopies; $b = Snap
  $code = Run $V2 '--updated /S' $One; $a = Snap; Show $b $a; "  exit $code"
  Check 'One got 1.0.2' ($a.One -eq '1.0.2') $a.One
  Check 'Two left as it was' (($a.Two -eq '1.0.1') -and ($a.TwoCreated -eq $b.TwoCreated)) "$($a.Two) $($b.TwoCreated)->$($a.TwoCreated)"
  Check 'registration points at One' ($a.InstallLocation -eq $One) $a.InstallLocation
  Check 'the uninstaller registered is One''s' ($a.UninstallString -like "*Copy One\Uninstall BipaneTest.exe*") $a.UninstallString
  Check 'shortcut not rewritten' ($a.LinkWritten -eq $b.LinkWritten) "$($b.LinkWritten) -> $($a.LinkWritten)"
  Check 'nothing in Programs' ($a.Def -eq '-') $a.Def
}

if (Want 'T1old') {
  "T1old T1 without the change (expected to FAIL: the update goes into Two)"
  TwoCopies; $b = Snap
  $code = Run $V2old '--updated /S' $One; $a = Snap; Show $b $a; "  exit $code"
  Check 'One got 1.0.2' ($a.One -eq '1.0.2') $a.One
}

if (Want 'T2') {
  "T2 two copies, the registration lost, One running: the update goes into One, not a third copy in Programs"
  TwoCopies; foreach ($k in @($KeyI, $KeyU)) { Remove-Item $k -Recurse -Force }; $b = Snap
  $code = Run $V2 '--updated /S' $One; $a = Snap; Show $b $a; "  exit $code"
  Check 'One got 1.0.2' ($a.One -eq '1.0.2') $a.One
  Check 'Two left as it was' (($a.Two -eq '1.0.1') -and ($a.TwoCreated -eq $b.TwoCreated)) $a.Two
  Check 'nothing in Programs' ($a.Def -eq '-') $a.Def
  Check 'registration points at One' ($a.InstallLocation -eq $One) $a.InstallLocation
  Check 'shortcut not rewritten' ($a.LinkWritten -eq $b.LinkWritten) "$($b.LinkWritten) -> $($a.LinkWritten)"
}

if (Want 'T2old') {
  "T2old T2 without the change (expected to FAIL: a third copy in Programs, the shortcut moved there)"
  TwoCopies; foreach ($k in @($KeyI, $KeyU)) { Remove-Item $k -Recurse -Force }; $b = Snap
  $code = Run $V2old '--updated /S' $One; $a = Snap; Show $b $a; "  exit $code"
  Check 'One got 1.0.2' ($a.One -eq '1.0.2') $a.One
  Check 'nothing in Programs' ($a.Def -eq '-') $a.Def
}

if (Want 'T3') {
  "T3 no folder given (an app from before the change): as before, into the registered copy"
  TwoCopies; $b = Snap
  $code = Run $V2 '--updated /S' $null; $a = Snap; Show $b $a; "  exit $code"
  Check 'Two got 1.0.2' ($a.Two -eq '1.0.2') $a.Two
  Check 'One left as it was' ($a.One -eq '1.0.1') $a.One
}

if (Want 'T4') {
  "T4 one copy, registered and running: an ordinary update"
  Reset; [void](Run $V1 "/S /currentuser /D=$One" $null); Start-Sleep -Milliseconds 300; $b = Snap
  $code = Run $V2 '--updated /S' $One; $a = Snap; Show $b $a; "  exit $code"
  Check 'One got 1.0.2' ($a.One -eq '1.0.2') $a.One
  Check 'registration points at One' ($a.InstallLocation -eq $One) $a.InstallLocation
  Check 'shortcut not rewritten' ($a.LinkWritten -eq $b.LinkWritten) "$($b.LinkWritten) -> $($a.LinkWritten)"
  Check 'nothing in Programs' ($a.Def -eq '-') $a.Def
}

if (Want 'T5') {
  "T5 restart to update (--force-run) from One while the start menu's shortcut is Two's: One starts"
  TwoCopies; $b = Snap
  $code = Run $V2 '--updated /S --force-run' $One; Start-Sleep -Seconds 3; $a = Snap; Show $b $a; "  exit $code"
  Check 'One got 1.0.2' ($a.One -eq '1.0.2') $a.One
  Check 'started from One' ($a.Launched -like "*Copy One\BipaneTest.exe*") $a.Launched
}

if (Want 'T5old') {
  "T5old T5 without the change (expected to FAIL: the shortcut starts Two)"
  TwoCopies; $b = Snap
  $code = Run $V2old '--updated /S --force-run' $One; Start-Sleep -Seconds 3; $a = Snap; Show $b $a; "  exit $code"
  Check 'started from One' ($a.Launched -like "*Copy One\BipaneTest.exe*") $a.Launched
}

if (Want 'T6') {
  "T6 electron-updater's own installDirectory (/D=, spawned as it does) instead: the update lands in One, but the"
  "   registered copy's uninstaller still runs and takes Two away (why the app passes its folder another way)"
  TwoCopies; $b = Snap
  & node (Join-Path $PSScriptRoot 'spawn-like-updater.mjs') $V2 $One
  Start-Sleep -Milliseconds 500; $a = Snap; Show $b $a
}

# the state seen on 2026-09-26: one copy, its files whole, both keys gone (an update cut off between the old
# uninstaller removing them and the new installer writing them again), so not in Settings > Apps
function LostOne {
  Reset
  [void](Run $V1 "/S /currentuser /D=$One" $null)
  Start-Sleep -Milliseconds 300
  foreach ($k in @($KeyI, $KeyU)) { Remove-Item $k -Recurse -Force }
}

if (Want 'T7') {
  "T7 one copy, the registration lost, One running: the next update writes the keys again in full, and the entry"
  "   Settings > Apps shows uninstalls that copy"
  LostOne; $b = Snap
  $code = Run $V2 '--updated /S' $One; $a = Snap; Show $b $a; "  exit $code"
  $name = RegVal $KeyU 'DisplayName'; $quiet = RegVal $KeyU 'QuietUninstallString'
  "          name=$name quiet=$quiet"
  Check 'One got 1.0.2' ($a.One -eq '1.0.2') $a.One
  Check 'nothing in Programs' ($a.Def -eq '-') $a.Def
  Check 'registration points at One' ($a.InstallLocation -eq $One) $a.InstallLocation
  Check 'listed again (DisplayName)' ($name -like 'BipaneTest*') $name
  Check 'listed with the new version' ($a.DisplayVersion -eq '1.0.2') $a.DisplayVersion
  Check 'the uninstaller registered is One''s' ($a.UninstallString -like "*Copy One\Uninstall BipaneTest.exe*") $a.UninstallString
  Check 'shortcut not rewritten' ($a.LinkWritten -eq $b.LinkWritten) "$($b.LinkWritten) -> $($a.LinkWritten)"
  # what Settings > Apps runs (its quiet form): the copy and the keys go
  if ($quiet -match '^"([^"]+)"\s*(.*)$') {
    [void](Run $Matches[1] $Matches[2] $null)
    for ($i = 0; $i -lt 40 -and (Test-Path -LiteralPath $One); $i++) { Start-Sleep -Milliseconds 250 }
  }
  $u = Snap
  "  uninstalled: One=$($u.One) registered=$($u.InstallLocation) uninstall=$($u.UninstallString) shortcut=$($u.Link)"
  Check 'its uninstall removes One' ($u.One -eq '-') $u.One
  Check 'its uninstall removes the keys' ((-not (Test-Path $KeyI)) -and (-not (Test-Path $KeyU))) "$($u.InstallLocation) $($u.UninstallString)"
  Check 'its uninstall removes the shortcut' ($u.Link -eq '-') $u.Link
}

if (Want 'T7old') {
  "T7old T7 without the change (expected to FAIL: a second copy in Programs, One stays on 1.0.1)"
  LostOne; $b = Snap
  $code = Run $V2old '--updated /S' $One; $a = Snap; Show $b $a; "  exit $code"
  Check 'One got 1.0.2' ($a.One -eq '1.0.2') $a.One
  Check 'nothing in Programs' ($a.Def -eq '-') $a.Def
}

# a packaged folder that was never installed (no uninstaller in it: dist\win-unpacked), running and saying where it
# runs, while One is the installed copy (2026-10-21, R5)
$Loose = Join-Path $Root 'Loose'
function LooseCopy {
  Reset
  if (Test-Path -LiteralPath $Loose) { Remove-Item -LiteralPath $Loose -Recurse -Force }
  [void](Run $V1 "/S /currentuser /D=$One" $null)
  Start-Sleep -Milliseconds 300
  Copy-Item -LiteralPath $One -Destination $Loose -Recurse
  Remove-Item -LiteralPath (Join-Path $Loose 'Uninstall BipaneTest.exe') -Force
}

if (Want 'T8') {
  "T8 a folder never installed (no uninstaller) running, One installed: the update goes into One, the folder and"
  "   the registration are left alone"
  LooseCopy; $b = Snap
  $code = Run $V2 '--updated /S' $Loose; $a = Snap; Show $b $a; "  exit $code"
  Check 'One got 1.0.2' ($a.One -eq '1.0.2') $a.One
  Check 'the loose folder left as it was' ((Marker $Loose) -eq '1.0.1') (Marker $Loose)
  Check 'registration still points at One' ($a.InstallLocation -eq $One) $a.InstallLocation
  Check 'the uninstaller registered is One''s' ($a.UninstallString -like "*Copy One\Uninstall BipaneTest.exe*") $a.UninstallString
  Check 'nothing in Programs' ($a.Def -eq '-') $a.Def
  if (Test-Path -LiteralPath $Loose) { Remove-Item -LiteralPath $Loose -Recurse -Force }
}

if (Want 'T8old') {
  "T8old T8 without the change (expected to FAIL: the registration is pointed at the loose folder)"
  LooseCopy; $b = Snap
  $code = Run $V2old '--updated /S' $Loose; $a = Snap; Show $b $a; "  exit $code"
  Check 'registration still points at One' ($a.InstallLocation -eq $One) $a.InstallLocation
  if (Test-Path -LiteralPath $Loose) { Remove-Item -LiteralPath $Loose -Recurse -Force }
}

Reset
"fails: $script:fails"
