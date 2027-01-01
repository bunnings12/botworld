# Creates the LimeLab desktop shortcut. Does not remove BotWorld or Bot Labs shortcuts.
param(
  [string]$AppRoot
)

$ErrorActionPreference = "Stop"
if (-not $AppRoot) { $AppRoot = Join-Path (Split-Path -Parent $PSScriptRoot) "release" }
$Desktop = [Environment]::GetFolderPath("Desktop")
$ShortcutPath = Join-Path $Desktop "LimeLab.lnk"
$Exe = Join-Path $AppRoot "LimeLab.exe"
$Icon = Join-Path $AppRoot "electron\icon.ico"

if (-not (Test-Path $Exe)) { throw "Could not find LimeLab.exe in $AppRoot. Run scripts\build-desktop.ps1 first." }
if (-not (Test-Path $Icon)) { $Icon = $Exe }

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($ShortcutPath)
$shortcut.TargetPath = $Exe
$shortcut.WorkingDirectory = $AppRoot
$shortcut.WindowStyle = 1
$shortcut.IconLocation = "$Icon,0"
$shortcut.Description = "LimeLab - local office and Command Center"
$shortcut.Save()
Write-Output "Shortcut: $ShortcutPath"
