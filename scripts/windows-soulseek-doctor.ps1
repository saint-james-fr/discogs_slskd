#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Collects (and optionally repairs) darksoulseek + slskd on Windows.

.DESCRIPTION
  The in-app Diagnostics page runs the same checks automatically (see src/doctor/host.ts).
  Use this script when you need Admin (firewall) or terminal support; otherwise export Diagnostics.

  Run while darksoulseek is open so the built-in watchdog can restart slskd after a fix.
  Writes a text report on the Desktop. No passwords are included.

  Examples:
    powershell -ExecutionPolicy Bypass -File .\windows-soulseek-doctor.ps1
    powershell -ExecutionPolicy Bypass -File .\windows-soulseek-doctor.ps1 -Fix
#>
param(
  [switch]$Fix
)

$ErrorActionPreference = "Continue"
$HttpPort = 5030
$ListenPort = 50300
$AppPort = 3847
$DataDir = Join-Path $env:APPDATA "darksoulseek"
$ReportPath = Join-Path ([Environment]::GetFolderPath("Desktop")) ("darksoulseek-windows-doctor-{0:yyyy-MM-dd_HH-mm-ss}.txt" -f (Get-Date))

$lines = [System.Collections.Generic.List[string]]::new()
function Say([string]$Text) {
  $lines.Add($Text)
  Write-Host $Text
}

function Read-DotEnv([string]$Path) {
  $map = @{}
  if (-not (Test-Path -LiteralPath $Path)) { return $map }
  foreach ($raw in Get-Content -LiteralPath $Path -Encoding UTF8) {
    $line = $raw.Trim()
    if ($line -eq "" -or $line.StartsWith("#")) { continue }
    $eq = $line.IndexOf("=")
    if ($eq -lt 1) { continue }
    $key = $line.Substring(0, $eq).Trim()
    $val = $line.Substring($eq + 1)
    if ($val.Length -ge 2 -and $val.StartsWith('"') -and $val.EndsWith('"')) {
      $val = $val.Substring(1, $val.Length - 2)
    }
    $map[$key] = $val
  }
  return $map
}

function Test-FolderRW([string]$Path) {
  if ([string]::IsNullOrWhiteSpace($Path)) { return "missing path" }
  if (-not (Test-Path -LiteralPath $Path)) { return "folder does not exist" }
  $probe = Join-Path $Path (".darksoulseek-write-test-{0}" -f ([guid]::NewGuid().ToString("N")))
  try {
    [System.IO.File]::WriteAllText($probe, "ok")
    Remove-Item -LiteralPath $probe -Force
    return "writable"
  } catch {
    return "not writable: $($_.Exception.Message)"
  }
}

function Get-SlskdServerState([string]$BaseUrl, [string]$ApiKey) {
  try {
    $headers = @{ "X-API-Key" = $ApiKey }
    $response = Invoke-RestMethod -Uri "$BaseUrl/api/v0/server" -Headers $headers -TimeoutSec 8
    return [ordered]@{
      reachable = $true
      state     = [string]$response.state
      loggedIn  = ($response.isConnected -eq $true -and $response.isLoggedIn -eq $true)
      isConnected = $response.isConnected
      isLoggedIn  = $response.isLoggedIn
      isConnecting = $response.isConnecting
      isLoggingIn  = $response.isLoggingIn
    }
  } catch {
    return [ordered]@{
      reachable = $false
      error     = $_.Exception.Message
    }
  }
}

function Invoke-SlskdConnect([string]$BaseUrl, [string]$ApiKey) {
  try {
    $headers = @{ "X-API-Key" = $ApiKey }
    Invoke-WebRequest -Uri "$BaseUrl/api/v0/server" -Method Put -Headers $headers -TimeoutSec 15 | Out-Null
    return "PUT /api/v0/server succeeded"
  } catch {
    return "PUT /api/v0/server failed: $($_.Exception.Message)"
  }
}

Say "darksoulseek Windows doctor"
Say "Generated: $(Get-Date -Format o)"
Say "Fix mode: $Fix"
Say ""
Say "=== Machine ==="
Say "Computer: $env:COMPUTERNAME"
Say "User: $env:USERNAME"
Say "OS: $(([System.Environment]::OSVersion.VersionString))"
Say ""

Say "=== Data directory ==="
Say "Path: $DataDir"
Say "Exists: $(Test-Path -LiteralPath $DataDir)"
$envPath = Join-Path $DataDir ".env"
$envMap = Read-DotEnv $envPath
Say ".env exists: $(Test-Path -LiteralPath $envPath)"
Say "SLSKD_SLSK_USERNAME set: $(if ($envMap['SLSKD_SLSK_USERNAME']) { 'yes (' + $envMap['SLSKD_SLSK_USERNAME'] + ')' } else { 'NO' })"
Say "SLSKD_SLSK_PASSWORD set: $(if ($envMap['SLSKD_SLSK_PASSWORD']) { 'yes (hidden)' } else { 'NO' })"
Say "SLSKD_API_KEY set: $(if ($envMap['SLSKD_API_KEY']) { 'yes' } else { 'NO' })"
Say "Downloads: $($envMap['SLSKD_DOWNLOADS_HOST_DIR'])"
Say "Incomplete: $($envMap['SLSKD_INCOMPLETE_HOST_DIR'])"
Say ""

Say "=== Folder permissions ==="
foreach ($name in @("downloads", "incomplete")) {
  $key = if ($name -eq "downloads") { "SLSKD_DOWNLOADS_HOST_DIR" } else { "SLSKD_INCOMPLETE_HOST_DIR" }
  Say "$name`: $(Test-FolderRW $envMap[$key])"
}
Say ""

Say "=== Processes ==="
$app = Get-Process -Name "darksoulseek" -ErrorAction SilentlyContinue
$engine = Get-Process -Name "slskd" -ErrorAction SilentlyContinue
Say "darksoulseek.exe: $(if ($app) { 'running (PID ' + ($app.Id -join ', ') + ')' } else { 'not running' })"
Say "slskd.exe: $(if ($engine) { 'running (PID ' + ($engine.Id -join ', ') + ')' } else { 'not running' })"
$pidFile = Join-Path $DataDir ".slskd.pid"
if (Test-Path -LiteralPath $pidFile) {
  Say ".slskd.pid: $(Get-Content -LiteralPath $pidFile -Raw)"
} else {
  Say ".slskd.pid: missing"
}
Say ""

Say "=== Ports (local listeners) ==="
foreach ($port in @($HttpPort, $ListenPort, $AppPort)) {
  $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
  if ($listeners.Count -eq 0) {
    Say "TCP $port`: nothing listening"
  } else {
    $names = foreach ($listenerPid in $listeners) {
      $p = Get-Process -Id $listenerPid -ErrorAction SilentlyContinue
      if ($p) { "$listenerPid ($($p.ProcessName))" } else { "$listenerPid" }
    }
    Say "TCP $port`: $($names -join ', ')"
  }
}
Say ""

Say "=== Windows Firewall (inbound TCP $ListenPort) ==="
# Listing every rule can take minutes and looks like a hang; only check the rule -Fix creates.
$namedRule = Get-NetFirewallRule -DisplayName "darksoulseek TCP $ListenPort" -ErrorAction SilentlyContinue
if ($namedRule) {
  Say "Rule: darksoulseek TCP $ListenPort | enabled=$($namedRule.Enabled) | action=$($namedRule.Action)"
} else {
  Say "No 'darksoulseek TCP $ListenPort' rule yet. Run with -Fix as Administrator, or add inbound TCP $ListenPort in Windows Defender Firewall."
}
Say ""

$baseUrl = "http://127.0.0.1:$HttpPort"
$apiKey = $envMap["SLSKD_API_KEY"]
$server = $null

Say "=== slskd API ($baseUrl) ==="
if ([string]::IsNullOrWhiteSpace($apiKey)) {
  Say "Cannot query slskd: SLSKD_API_KEY missing in .env"
} else {
  $server = Get-SlskdServerState $baseUrl $apiKey
  if ($server.reachable) {
    Say "reachable: yes"
    Say "state: $($server.state)"
    Say "logged in: $($server.loggedIn)"
    Say "isConnected: $($server.isConnected) | isLoggedIn: $($server.isLoggedIn)"
    Say "isConnecting: $($server.isConnecting) | isLoggingIn: $($server.isLoggingIn)"
  } else {
    Say "reachable: no"
    Say "error: $($server.error)"
  }
}
Say ""

Say "=== darksoulseek app API (http://127.0.0.1:$AppPort) ==="
try {
  $health = Invoke-RestMethod -Uri "http://127.0.0.1:$AppPort/api/health" -TimeoutSec 8
  Say "GET /api/health: ok"
  Say ("health: " + ($health | ConvertTo-Json -Compress))
} catch {
  Say "GET /api/health failed: $($_.Exception.Message)"
}
Say ""

Say "=== Internet port check (TCP $ListenPort, same as in-app Check) ==="
try {
  $portCheck = Invoke-RestMethod -Uri "https://ifconfig.co/port/$ListenPort" -Headers @{ Accept = "application/json" } -TimeoutSec 15
  Say ("ifconfig.co: " + ($portCheck | ConvertTo-Json -Compress))
} catch {
  Say "ifconfig.co check failed: $($_.Exception.Message)"
}
Say ""

Say "=== slskd.log (last 40 lines, redacted) ==="
$logFile = Join-Path $DataDir "slskd.log"
if (Test-Path -LiteralPath $logFile) {
  $tail = Get-Content -LiteralPath $logFile -Tail 40 -Encoding UTF8
  foreach ($line in $tail) {
    $safe = $line -ireplace '(password|passwd|token|apikey)\s*[:=]\s*\S+', '$1=***'
    Say $safe
  }
} else {
  Say "No slskd.log at $logFile"
}
Say ""

if ($Fix) {
  Say "=== Fix attempts ==="
  if (-not $app) {
    Say "Note: darksoulseek is not running. Start it after this script so slskd can be spawned with your .env."
  }

  # Only the Soulseek listen port needs inbound from the internet. HTTP 5030 is localhost-only (slskd API).
  foreach ($port in @($ListenPort)) {
    $ruleName = "darksoulseek TCP $port"
    $existing = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
    if ($existing) {
      Say "Firewall rule already exists: $ruleName"
    } else {
      try {
        New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port -Profile Any | Out-Null
        Say "Added firewall rule: $ruleName"
      } catch {
        Say "Could not add firewall rule for $port`: $($_.Exception.Message)"
      }
    }
  }

  if (-not [string]::IsNullOrWhiteSpace($apiKey)) {
    Say (Invoke-SlskdConnect $baseUrl $apiKey)
    Start-Sleep -Seconds 5
    $after = Get-SlskdServerState $baseUrl $apiKey
    if ($after.reachable) {
      Say "After reconnect: state=$($after.state) loggedIn=$($after.loggedIn)"
    }

    if (-not $after.loggedIn) {
      Say "Still not signed in. Restarting slskd so it reloads credentials from .env (keep darksoulseek open)."
      $slskdPid = $null
      if (Test-Path -LiteralPath $pidFile) {
        $slskdPid = [int]((Get-Content -LiteralPath $pidFile -Raw).Trim())
      } elseif ($engine) {
        $slskdPid = $engine[0].Id
      }
      if ($slskdPid) {
        Stop-Process -Id $slskdPid -Force -ErrorAction SilentlyContinue
        Say "Stopped slskd (PID $slskdPid). Waiting 45s for darksoulseek to restart it..."
        Start-Sleep -Seconds 45
        $final = Get-SlskdServerState $baseUrl $apiKey
        if ($final.reachable) {
          Say "After restart: state=$($final.state) loggedIn=$($final.loggedIn)"
        } else {
          Say "slskd did not answer after restart: $($final.error)"
        }
      } else {
        Say "Could not find slskd PID to restart."
      }
    }
  } else {
    Say "Skipped slskd reconnect: no API key."
  }
  Say ""
}

Say "=== Summary ==="
if ($envMap["SLSKD_SLSK_USERNAME"] -and $envMap["SLSKD_SLSK_PASSWORD"] -and $envMap["SLSKD_API_KEY"]) {
  Say "Credentials in .env: present (username and password fields are set)."
} else {
  Say 'Credentials in .env: INCOMPLETE - run setup again in darksoulseek.'
}
$logFile = Join-Path $DataDir "slskd.log"
if (Test-Path -LiteralPath $logFile) {
  $logTail = Get-Content -LiteralPath $logFile -Tail 120 -Encoding UTF8 -ErrorAction SilentlyContinue
  if ($logTail -match 'INVALIDPASS|invalid username or password') {
    Say 'Soulseek login failed: INVALIDPASS (wrong Soulseek password for this username). Fix in Help -> setup, not router or firewall.'
  }
}
if ($server -and $server.reachable -and -not $server.loggedIn) {
  Say "Likely issue: slskd is running but Soulseek login is down (Disconnected). Port forwarding alone does not fix login."
  Say 'Try: run this script with -Fix, or fully quit and reopen darksoulseek. If still disconnected, wrong Soulseek password or account issue.'
} elseif ($server -and $server.loggedIn) {
  Say "Soulseek login looks good. If hunts still return nothing, focus on port $ListenPort reachability and firewall."
}

$lines | Set-Content -LiteralPath $ReportPath -Encoding UTF8
Say ""
Say "Report saved to: $ReportPath"
Say "Email this file back (it contains no password)."