# Repeatable local build of the LimeLab desktop app.
# Copies the local Electron runtime and the app, including its dependencies.
# Does not download anything and does not touch BotWorld or Bot Labs.
param(
  [string]$Destination
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
if (-not $Destination) { $Destination = Join-Path $Root "release" }
$Version = "0.6.0"

if (-not (Test-Path (Join-Path $Root "runtime\LimeLab.exe"))) {
  throw "Could not find runtime\LimeLab.exe in $Root"
}

New-Item -ItemType Directory -Force $Destination | Out-Null

# Keep any data, logs and workshop files already in the installed app.
$keep = @("data", "logs", "workshop", "tasks-in", "tasks-out")
Get-ChildItem -LiteralPath $Destination -Force | Where-Object { $keep -notcontains $_.Name } | Remove-Item -Recurse -Force

robocopy (Join-Path $Root "runtime") $Destination /E /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "Could not copy the LimeLab runtime." }

foreach ($dir in @("electron", "public", "server", "maps", "assets", "scripts", "node_modules")) {
  $src = Join-Path $Root $dir
  if (Test-Path $src) {
    robocopy $src (Join-Path $Destination $dir) /E /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Could not copy $dir." }
  }
}

foreach ($file in @("server.js", "package.json", "package-lock.json", "LimeLab.vbs", "README.md")) {
  $src = Join-Path $Root $file
  if (Test-Path $src) { Copy-Item -LiteralPath $src -Destination (Join-Path $Destination $file) -Force }
}

foreach ($dir in @("data", "logs", "logs\archive", "workshop", "workshop\cad", "tasks-in", "tasks-out")) {
  New-Item -ItemType Directory -Force (Join-Path $Destination $dir) | Out-Null
}

$stamp = [ordered]@{
  name = "LimeLab"
  version = $Version
  builtAt = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
  source = $Root
}
$json = $stamp | ConvertTo-Json
Set-Content -LiteralPath (Join-Path $Root "build-info.json") -Value $json -Encoding utf8
Set-Content -LiteralPath (Join-Path $Destination "build-info.json") -Value $json -Encoding utf8

Set-Content -LiteralPath (Join-Path $Destination 'resources\app\index.cjs') -Value "const path=require('path'); require(path.resolve(__dirname,'../../electron/main.cjs'));" -Encoding ascii
Write-Output "LimeLab $Version built in $Destination"
