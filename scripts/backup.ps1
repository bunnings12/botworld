# Zips BotWorld and its data folder into a dated file. Run it before every update.
param(
  [string]$Destination
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
if (-not $Destination) {
  # Beside the project, not inside it, so replacing the project folder can't take the backups with it.
  $Destination = Join-Path (Join-Path (Split-Path -Parent $Root) "BotWorld") "backups"
}

$stamp = Get-Date -Format "yyyy-MM-dd-HHmmss"
$name = "botworld-$stamp"
$staging = Join-Path ([System.IO.Path]::GetTempPath()) $name
$zip = Join-Path $Destination "$name.zip"
$partial = "$zip.partial"

try {
  New-Item -ItemType Directory -Path $Destination -Force | Out-Null
  New-Item -ItemType Directory -Path $staging | Out-Null
  # node_modules can be downloaded again. Everything else is kept, including data.
  Get-ChildItem -LiteralPath $Root -Force |
    Where-Object { @("node_modules", "backups") -notcontains $_.Name } |
    ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $staging -Recurse -Force }

  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::CreateFromDirectory($staging, $partial)

  $store = Join-Path (Join-Path $staging "data") "store.json"
  if (Test-Path -LiteralPath $store) {
    $archive = [System.IO.Compression.ZipFile]::OpenRead($partial)
    try {
      $entry = $archive.Entries | Where-Object { $_.FullName.Replace("\", "/") -eq "data/store.json" }
      if (-not $entry -or $entry.Length -ne (Get-Item -LiteralPath $store).Length) { throw "Your chats are missing from the backup." }
    } finally {
      $archive.Dispose()
    }
  }
  Move-Item -LiteralPath $partial -Destination $zip
  Write-Host "Backed up to $zip"
} catch {
  if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force }
  Write-Host "Backup failed: $($_.Exception.Message)"
  exit 1
} finally {
  if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force }
}
