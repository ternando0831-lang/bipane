# Explorer's own Type column for every item of a folder, as Shell.Application gives it (GetDetailsOf column 2),
# printed as one JSON array of [name, type] in the shell's order, every non-ASCII character escaped (\uXXXX): the
# output stays ASCII. (A list, not an object: the shell names "x." as "x" - it drops the trailing dot from the path -
# so two items can share a name.)
# A console process gets an English-speaking thread (conhost picks a language its code page can show), so the
# thread is first set to the user's own UI language, as Explorer's is. ASCII only (PowerShell 5.1 reads a file
# without a BOM as cp932).
param([Parameter(Mandatory = $true)][string]$Folder)

Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class UiLang {
  [DllImport("kernel32.dll")] public static extern ushort GetUserDefaultUILanguage();
  [DllImport("kernel32.dll")] public static extern ushort SetThreadUILanguage(ushort id);
}
'@
[void][UiLang]::SetThreadUILanguage([UiLang]::GetUserDefaultUILanguage())

function Esc([string]$s) {
  $sb = New-Object System.Text.StringBuilder
  foreach ($c in $s.ToCharArray()) {
    $n = [int]$c
    if ($c -eq '"' -or $c -eq '\') { [void]$sb.Append('\').Append($c) }
    elseif ($n -lt 0x20 -or $n -gt 0x7e) { [void]$sb.Append(('\u{0:x4}' -f $n)) }
    else { [void]$sb.Append($c) }
  }
  return $sb.ToString()
}

$shell = New-Object -ComObject Shell.Application
$ns = $shell.Namespace($Folder)
if ($ns -eq $null) { Write-Output 'NO_FOLDER'; exit 1 }
$parts = @()
foreach ($item in $ns.Items()) {
  # the name as it is on disk (Name is the shown one: without the extension when Explorer hides them)
  $name = [System.IO.Path]::GetFileName($item.Path)
  $parts += ('["' + (Esc $name) + '","' + (Esc $ns.GetDetailsOf($item, 2)) + '"]')
}
Write-Output ('[' + ($parts -join ',') + ']')
