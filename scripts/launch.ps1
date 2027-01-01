$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$AppName = "LimeLab"
$FirstPort = 47380
$LastPort = 47399
$Url = $null
$LogDir = Join-Path $Root "data"
$LaunchLog = Join-Path $LogDir "launch.log"

function Write-LaunchLog([string]$Message) {
  if (-not (Test-Path $LogDir)) {
    New-Item -ItemType Directory -Path $LogDir | Out-Null
  }
  $line = "[{0}] {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Message
  Add-Content -Path $LaunchLog -Value $line -Encoding UTF8
}

function Show-Message([string]$Text, [string]$Title = "LimeLab") {
  Add-Type -AssemblyName System.Windows.Forms | Out-Null
  [System.Windows.Forms.MessageBox]::Show($Text, $Title, "OK", "Information") | Out-Null
}

function Find-CommandPath([string]$Name) {
  $cmd = Get-Command $Name -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}

# Asks whatever is on the port who it is. Returns BotWorld's details, or $null for anything else.
function Get-BotWorldInfo([int]$Port) {
  $response = $null
  try {
    $request = [System.Net.WebRequest]::Create("http://127.0.0.1:$Port/api/app")
    $request.Proxy = $null
    $request.Timeout = 1500
    $request.ReadWriteTimeout = 1500
    $request.AllowAutoRedirect = $false
    $response = $request.GetResponse()
    $reader = New-Object System.IO.StreamReader($response.GetResponseStream())
    $buffer = New-Object char[] 4096
    $length = $reader.ReadBlock($buffer, 0, $buffer.Length)
    $info = (New-Object string($buffer, 0, $length)) | ConvertFrom-Json
    if ($info.name -eq $AppName) { return $info }
  } catch {
  } finally {
    if ($response) { $response.Close() }
  }
  return $null
}

# Ports in use on any address, IPv4 or IPv6.
function Get-UsedPorts {
  $listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
  return @($listeners | ForEach-Object { $_.Port } | Sort-Object -Unique)
}

# Looks for a running BotWorld on the port it last used, then on every port it could have moved to.
function Find-RunningBotWorld {
  $candidates = @()
  $portFile = Join-Path $LogDir "port.txt"
  if (Test-Path $portFile) {
    $saved = 0
    if ([int]::TryParse([string](Get-Content -Path $portFile -TotalCount 1), [ref]$saved) -and $saved -gt 0 -and $saved -lt 65536) {
      $candidates += $saved
    }
  }
  $candidates += $FirstPort..$LastPort
  $used = Get-UsedPorts
  foreach ($candidate in ($candidates | Select-Object -Unique)) {
    if ($used -notcontains $candidate) { continue }
    if (Get-BotWorldInfo $candidate) { return $candidate }
  }
  return 0
}

# True when a server can really take the port. Windows can also reserve ports that show no listener.
function Test-PortFree([int]$Port) {
  if ((Get-UsedPorts) -contains $Port) { return $false }
  $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
  try {
    $listener.Start()
    return $true
  } catch {
    return $false
  } finally {
    $listener.Stop()
  }
}

# Starts the server on the first free port and returns that port once BotWorld answers there.
function Start-BotWorldServer([string]$Node) {
  for ($candidate = $FirstPort; $candidate -le $LastPort; $candidate++) {
    if (-not (Test-PortFree $candidate)) {
      Write-LaunchLog "Port $candidate is used by another app, trying the next one"
      continue
    }
    Write-LaunchLog "Starting hidden server on port $candidate"
    $env:PORT = "$candidate"
    $startOptions = @{
      FilePath = $Node
      ArgumentList = "server.js --watch-client --log"
      WorkingDirectory = $Root
      PassThru = $true
    }
    if ($env:OS -eq "Windows_NT") { $startOptions.WindowStyle = "Hidden" }
    $server = Start-Process @startOptions
    for ($i = 0; $i -lt 60; $i++) {
      if (Get-BotWorldInfo $candidate) { return $candidate }
      if ($server.HasExited) { break }
      Start-Sleep -Milliseconds 250
    }
    if (-not $server.HasExited) {
      # Still running but silent. Stop it, so it can't become a second copy later.
      Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
      throw "$AppName started, but the local window did not become ready. See data\launch.log and data\botworld.log."
    }
    if (Test-PortFree $candidate) {
      # The port is fine, so the server failed for some other reason. Other ports won't help.
      throw "$AppName could not start its local server. See data\botworld.log."
    }
    Write-LaunchLog "Port $candidate was taken while starting, trying the next one"
  }
  throw "Ports $FirstPort to $LastPort are all in use by other apps. Close one of them and open $AppName again."
}

# Brings an open BotWorld window to the front. Returns $false if there isn't one to be found.
function Add-WindowCalls {
  if (-not ("BotWorldNative" -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class BotWorldNative {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string className, string title);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr window, bool restore);
}
"@
  }
}

function Show-ExistingWindow {
  try {
    Add-WindowCalls
    # Edge and Chrome windows share this class, and an --app window is titled after its page.
    $window = [BotWorldNative]::FindWindow("Chrome_WidgetWin_1", $AppName)
    if ($window -eq [IntPtr]::Zero) { return $false }
    if ([BotWorldNative]::IsIconic($window)) { [void][BotWorldNative]::ShowWindow($window, 9) }
    if (-not [BotWorldNative]::SetForegroundWindow($window)) { [BotWorldNative]::SwitchToThisWindow($window, $true) }
    return $true
  } catch {
    Write-LaunchLog "Could not look for an open window: $($_.Exception.Message)"
    return $false
  }
}

function Open-BotWorldWindow {
  $edge = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe"
  ) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

  if ($edge) {
    Start-Process -FilePath $edge -ArgumentList "--app=$Url"
    return
  }

  $chrome = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
  ) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

  if ($chrome) {
    Start-Process -FilePath $chrome -ArgumentList "--app=$Url"
    return
  }

  Start-Process $Url
}

# The seven-floor office needs a wide window to show at double size, so a new window opens maximized.
function Expand-NewWindow {
  try {
    Add-WindowCalls
    for ($try = 0; $try -lt 40; $try++) {
      $window = [BotWorldNative]::FindWindow("Chrome_WidgetWin_1", $AppName)
      if ($window -ne [IntPtr]::Zero) {
        [void][BotWorldNative]::ShowWindow($window, 3)
        return
      }
      Start-Sleep -Milliseconds 250
    }
  } catch {
    Write-LaunchLog "Could not maximize the window: $($_.Exception.Message)"
  }
}

function Install-Dependencies {
  Add-Type -AssemblyName System.Windows.Forms | Out-Null
  Add-Type -AssemblyName System.Drawing | Out-Null

  $form = New-Object System.Windows.Forms.Form
  $form.Text = "LimeLab"
  $form.Width = 460
  $form.Height = 190
  $form.StartPosition = "CenterScreen"
  $form.FormBorderStyle = "FixedDialog"
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.BackColor = [System.Drawing.Color]::FromArgb(22, 24, 29)
  $form.ForeColor = [System.Drawing.Color]::FromArgb(243, 238, 230)
  $iconPath = Join-Path $Root "assets\botworld.ico"
  if (Test-Path $iconPath) {
    try { $form.Icon = New-Object System.Drawing.Icon($iconPath) } catch {}
  }

  $title = New-Object System.Windows.Forms.Label
  $title.Text = "Getting LimeLab ready"
  $title.Font = New-Object System.Drawing.Font("Segoe UI", 14, [System.Drawing.FontStyle]::Bold)
  $title.AutoSize = $true
  $title.Location = New-Object System.Drawing.Point(24, 22)

  $detail = New-Object System.Windows.Forms.Label
  $detail.Text = "Installing a few local files. This only happens the first time."
  $detail.Font = New-Object System.Drawing.Font("Segoe UI", 10)
  $detail.AutoSize = $true
  $detail.Location = New-Object System.Drawing.Point(26, 62)

  $bar = New-Object System.Windows.Forms.ProgressBar
  $bar.Style = "Marquee"
  $bar.MarqueeAnimationSpeed = 30
  $bar.Width = 390
  $bar.Height = 16
  $bar.Location = New-Object System.Drawing.Point(26, 100)

  $form.Controls.AddRange(@($title, $detail, $bar))
  $form.Show()
  $form.Refresh()

  $npm = Find-CommandPath "npm.cmd"
  if (-not $npm) { $npm = Find-CommandPath "npm" }
  if (-not $npm) {
    $form.Close()
    throw "npm was not found. Reinstall Node.js from https://nodejs.org and try again."
  }

  $startInfo = New-Object System.Diagnostics.ProcessStartInfo
  $startInfo.FileName = $npm
  $startInfo.Arguments = "install --omit=dev"
  $startInfo.WorkingDirectory = $Root
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  $startInfo.RedirectStandardOutput = $true
  $startInfo.RedirectStandardError = $true

  $process = [System.Diagnostics.Process]::Start($startInfo)
  # Read while npm runs. Waiting until the end can fill the pipe and hang npm.
  $stdoutTask = $process.StandardOutput.ReadToEndAsync()
  $stderrTask = $process.StandardError.ReadToEndAsync()
  while (-not $process.HasExited) {
    [System.Windows.Forms.Application]::DoEvents()
    Start-Sleep -Milliseconds 80
  }
  $stdout = $stdoutTask.Result
  $stderr = $stderrTask.Result
  $form.Close()

  if ($process.ExitCode -ne 0) {
    Write-LaunchLog "npm install failed: $stderr $stdout"
    throw "LimeLab could not install its local files. Check your internet connection and try again."
  }
}

# Runs once for each place BotWorld is installed, so a shortcut you delete or rename stays that way.
function Ensure-DesktopShortcut {
  $marker = Join-Path $LogDir "shortcut.txt"
  try {
    if ((Test-Path $marker) -and (([string](Get-Content -Path $marker -TotalCount 1 -Encoding UTF8)).Trim() -eq $Root)) { return }
    & (Join-Path $PSScriptRoot "install-shortcut.ps1") -Quiet
    Set-Content -Path $marker -Value $Root -Encoding UTF8
  } catch {
    Write-LaunchLog "Could not create the desktop shortcut: $($_.Exception.Message)"
  }
}

function Start-BotWorld {
  Set-Location $Root
  Write-LaunchLog "Launch requested"

  $node = Find-CommandPath "node.exe"
  if (-not $node) { $node = Find-CommandPath "node" }
  if (-not $node) {
    throw "Node.js is required to run LimeLab.`n`nInstall the LTS version from https://nodejs.org, then open LimeLab again."
  }

  $express = Join-Path $Root "node_modules\express\package.json"
  if (-not (Test-Path $express)) {
    Write-LaunchLog "First run: installing dependencies"
    Install-Dependencies
  }

  $port = Find-RunningBotWorld
  if ($port) {
    Write-LaunchLog "Server already running on port $port"
  } else {
    $port = Start-BotWorldServer $node
  }
  $script:Url = "http://127.0.0.1:$port"

  Ensure-DesktopShortcut
  $info = Get-BotWorldInfo $port
  if ($info -and $info.windows -gt 0 -and (Show-ExistingWindow)) {
    Write-LaunchLog "Brought the open window to the front"
    return
  }
  Open-BotWorldWindow
  Write-LaunchLog "Opened app window"
  Expand-NewWindow
}

try {
  # One launcher at a time, so a double double-click can't start two servers.
  $launchLock = New-Object System.Threading.Mutex($false, "Local\BotWorldLauncher")
  $ownsLock = $false
  try {
    try {
      $ownsLock = $launchLock.WaitOne([TimeSpan]::FromMinutes(5))
    } catch [System.Threading.AbandonedMutexException] {
      $ownsLock = $true
    }
    if (-not $ownsLock) { throw "LimeLab is already being opened." }
    Start-BotWorld
  } finally {
    if ($ownsLock) { $launchLock.ReleaseMutex() }
    $launchLock.Dispose()
  }
} catch {
  # The lock is free again here, so an open message box can't hold up the next launch.
  Write-LaunchLog $_.Exception.Message
  Show-Message $_.Exception.Message
  exit 1
}
