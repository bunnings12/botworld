# Optional extra layer for the LimeLabs Python sandbox.
# Run this script once from PowerShell opened as Administrator.
# It affects only the separate sandbox copy of Python, not your normal Python.
$ErrorActionPreference = "Stop"
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Error "Open PowerShell as Administrator, then run this script again."
    exit 1
}

$program = 'D:\AI\LimeLabs-Sandbox-Python\python.exe'
if (-not (Test-Path -LiteralPath $program)) {
    $program = Join-Path $env:LOCALAPPDATA 'LimeLabs-Sandbox-Python\python.exe'
}
if (-not (Test-Path -LiteralPath $program)) {
    Write-Error "The sandbox Python copy does not exist yet. Run the sandbox once in LimeLabs, then try again."
    exit 1
}

foreach ($direction in @('Outbound', 'Inbound')) {
    $name = "LimeLabs-Python-Sandbox-Block-$direction"
    Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    New-NetFirewallRule -Name $name -DisplayName "LimeLabs Python Sandbox - block $direction" -Direction $direction -Action Block -Program $program -Profile Any -Enabled True | Out-Null
}
Write-Output "Firewall blocks are set for $program"
