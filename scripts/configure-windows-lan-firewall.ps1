param([switch]$Disable)
$ErrorActionPreference = 'Stop'
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Open PowerShell as Administrator and run this script again. Windows requires administrator rights to change firewall rules.'
}
$ruleName = 'MedAI-Pulse-LAN'
$existing = Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue
if ($Disable) {
    if ($existing) { Disable-NetFirewallRule -Name $ruleName | Out-Null }
    Write-Host 'The MedAI LAN firewall rule is disabled.'
    exit 0
}
$projectRoot = Split-Path $PSScriptRoot -Parent
$python = Join-Path $projectRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python)) { throw 'The project Python environment does not exist.' }
# The Windows venv launcher delegates the server to its base interpreter.
$runtimePython = & $python -c 'import sys; print(sys._base_executable)'
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $runtimePython)) {
    throw 'Cannot determine the server Python runtime executable.'
}
$parameters = @{
    Name = $ruleName
    DisplayName = 'MedAI Pulse (LAN only)'
    Direction = 'Inbound'
    Action = 'Allow'
    Enabled = 'True'
    Protocol = 'TCP'
    LocalPort = '8765'
    Program = $runtimePython
    RemoteAddress = 'LocalSubnet'
    Profile = 'Any'
    EdgeTraversalPolicy = 'Block'
}
if ($existing) {
    Set-NetFirewallRule @parameters | Out-Null
} else {
    New-NetFirewallRule @parameters | Out-Null
}
Write-Host 'MedAI TCP 8765 is allowed from the local subnet for the server Python runtime.'
