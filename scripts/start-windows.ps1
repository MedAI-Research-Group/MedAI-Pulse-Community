param([switch]$NoBrowser, [switch]$Lan, [switch]$LocalOnly)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$python = Join-Path $projectRoot '.venv\Scripts\python.exe'
$dataDir = Join-Path $projectRoot 'data'
$serverPath = Join-Path $projectRoot 'app\server.py'
$url = 'http://127.0.0.1:8765'

if (-not (Test-Path -LiteralPath $python)) {
    throw 'Create the Python 3.11+ environment first: uv venv .venv --python 3.12'
}
New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
$networkFile = Join-Path $dataDir 'windows-listen-address.txt'
if ($Lan -and $LocalOnly) { throw 'Use either -Lan or -LocalOnly, not both.' }
$listenAddress = '127.0.0.1'
if (Test-Path -LiteralPath $networkFile) {
    $listenAddress = (Get-Content -LiteralPath $networkFile -Raw).Trim()
    if ($listenAddress -notin @('127.0.0.1', '0.0.0.0')) { throw 'Invalid saved listen address.' }
}
if ($Lan) { $listenAddress = '0.0.0.0' }
if ($LocalOnly) { $listenAddress = '127.0.0.1' }
$pidFile = Join-Path $dataDir 'server.pid'
$running = $null
if (Test-Path -LiteralPath $pidFile) {
    $serverProcessId = [int](Get-Content -LiteralPath $pidFile -Raw)
    $running = Get-CimInstance Win32_Process -Filter "ProcessId = $serverProcessId" |
        Where-Object { $_.CommandLine -and $_.CommandLine.Contains($serverPath) }
}
if ($running) {
    # Windows venv python.exe can launch the base interpreter as a child process.
    $serverChildren = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $serverProcessId" |
        Where-Object { $_.CommandLine -and $_.CommandLine.Contains($serverPath) })
    $serverProcessIds = @($serverProcessId) + @($serverChildren.ProcessId)
    $listener = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue |
        Where-Object { $_.OwningProcess -in $serverProcessIds }
    if ($listener -and $listenAddress -notin @($listener.LocalAddress)) {
        & (Join-Path $PSScriptRoot 'stop-windows.ps1')
        $running = $null
    }
}
if (-not $running) {
    if (Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue) {
        throw 'Port 8765 is already in use. Stop that application before starting Zhixing.'
    }
    $settingsFile = Join-Path $dataDir 'windows-settings.xml'
    if (-not (Test-Path -LiteralPath $settingsFile)) {
        throw 'Missing data\windows-settings.xml. See the Windows deployment instructions in WINDOWS.md.'
    }
    $settings = Import-Clixml -LiteralPath $settingsFile
    $cookieSecure = if ($env:ZHIXING_COOKIE_SECURE -eq '1') { '1' } else { '0' }
    if ($listenAddress -ne '127.0.0.1' -and $cookieSecure -ne '1') {
        Write-Warning 'LAN access uses plain HTTP, which exposes credentials and session cookies to network observers. For shared LAN use, configure TLS on a reverse proxy and set ZHIXING_COOKIE_SECURE=1.'
    }
    $environment = @{
        ZHIXING_HOST = $listenAddress
        ZHIXING_PORT = '8765'
        ZHIXING_DB_PATH = (Join-Path $dataDir 'zhixing.db')
        ZHIXING_ATTACHMENTS_PATH = (Join-Path $dataDir 'attachments')
        ZHIXING_COOKIE_SECURE = $cookieSecure
        ZHIXING_TEACHER_PASSWORD = $settings.Teacher.GetNetworkCredential().Password
        ZHIXING_STUDENT_PASSWORD = $settings.Student.GetNetworkCredential().Password
        PYTHONUTF8 = '1'
        PYTHONUNBUFFERED = '1'
    }
    $previous = @{}
    try {
        foreach ($key in $environment.Keys) {
            $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
            [Environment]::SetEnvironmentVariable($key, $environment[$key], 'Process')
        }
        $process = Start-Process -FilePath $python -ArgumentList @('-u', ('"' + $serverPath + '"')) `
            -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput (Join-Path $dataDir 'server.log') `
            -RedirectStandardError (Join-Path $dataDir 'server-error.log')
        Set-Content -LiteralPath $pidFile -Value $process.Id -Encoding ASCII
    } finally {
        foreach ($key in $previous.Keys) {
            [Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process')
        }
    }
}
$healthy = $false
for ($attempt = 0; $attempt -lt 40; $attempt++) {
    try {
        $health = Invoke-RestMethod "$url/api/health" -TimeoutSec 2
        if ($health.ok -and $health.service -eq 'zhixing') { $healthy = $true; break }
    } catch { }
    Start-Sleep -Milliseconds 250
}
if (-not $healthy) { throw 'Startup failed. Check data\server-error.log.' }
$bound = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalAddress -eq $listenAddress }
if (-not $bound) { throw 'The running service is not listening on the requested address. Check data\server-error.log.' }
Set-Content -LiteralPath $networkFile -Value $listenAddress -Encoding ASCII
Write-Host "Zhixing is running: $url/"
if ($listenAddress -eq '0.0.0.0') {
    Write-Host 'LAN access is enabled on TCP 8765. Other devices use http://<this-PC-LAN-IP>:8765/.'
    Write-Host 'Windows Firewall must allow this port from LocalSubnet; see WINDOWS.md.'
}
if (-not $NoBrowser) { Start-Process "$url/" }
