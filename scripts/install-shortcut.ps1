param(
  [switch]$Quiet
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Desktop = [Environment]::GetFolderPath("Desktop")
$ShortcutPath = Join-Path $Desktop "LimeLab.lnk"
$Launcher = Join-Path $Root "LimeLab.vbs"
$Icon = Join-Path $Root "assets\botworld.ico"
$Wscript = Join-Path $env:SystemRoot "System32\wscript.exe"

if (-not (Test-Path $Launcher)) {
  throw "Could not find LimeLab.vbs in $Root"
}
if (-not (Test-Path $Icon)) {
  throw "Could not find assets\botworld.ico in $Root"
}

foreach ($oldName in @()) { # leave old BotWorld shortcuts in place
  $oldPath = Join-Path $Desktop $oldName
  if (Test-Path $oldPath) {
    Remove-Item -LiteralPath $oldPath -Force
  }
}

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($ShortcutPath)
$shortcut.TargetPath = $Wscript
$shortcut.Arguments = "//nologo `"$Launcher`""
$shortcut.WorkingDirectory = $Root
$shortcut.WindowStyle = 7
$shortcut.IconLocation = "$Icon,0"
$shortcut.Description = "LimeLab - local office and Command Center"
$shortcut.Save()

if (-not $Quiet) {
  Add-Type -AssemblyName System.Windows.Forms | Out-Null
  [System.Windows.Forms.MessageBox]::Show("LimeLab is on your desktop.`n`nDouble-click the shortcut whenever you want to open the office.", "LimeLab", "OK", "Information") | Out-Null
}
