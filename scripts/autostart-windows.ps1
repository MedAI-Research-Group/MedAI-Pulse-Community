param([switch]$Disable)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$startupDir = [Environment]::GetFolderPath('Startup')
if (-not $startupDir) { throw 'The current Windows user has no Startup folder.' }
$shortcutPath = Join-Path $startupDir 'MedAI Research Group.lnk'
if ($Disable) {
    if (Test-Path -LiteralPath $shortcutPath) { Remove-Item -LiteralPath $shortcutPath }
    Write-Host 'MedAI automatic startup is disabled. Existing data and the running service are kept.'
    exit 0
}
$startScript = Join-Path $PSScriptRoot 'start-windows.ps1'
if (-not (Test-Path -LiteralPath (Join-Path $projectRoot '.venv\Scripts\python.exe'))) {
    throw 'Create the project Python environment before enabling automatic startup.'
}
if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'data\windows-settings.xml'))) {
    throw 'Configure the local database and initial credentials before enabling automatic startup.'
}
New-Item -ItemType Directory -Path $startupDir -Force | Out-Null
$shell = New-Object -ComObject WScript.Shell
try {
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $shortcut.Arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $startScript + '" -NoBrowser'
    $shortcut.WorkingDirectory = $projectRoot
    $shortcut.WindowStyle = 7
    $shortcut.Description = 'Start the local MedAI platform in the background when this user signs in.'
    $shortcut.Save()
    Write-Host 'MedAI will start in the background when the current Windows user signs in.'
} finally {
    if ($shortcut) { [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($shortcut) }
    [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell)
}
