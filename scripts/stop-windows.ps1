$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$pidFile = Join-Path $projectRoot 'data\server.pid'
$serverPath = Join-Path $projectRoot 'app\server.py'
if (-not (Test-Path -LiteralPath $pidFile)) {
    Write-Host 'Zhixing is not running through this launcher.'
    return
}

function Test-ServerProcess($Process) {
    $Process.CommandLine -and $Process.CommandLine.IndexOf($serverPath, [StringComparison]::OrdinalIgnoreCase) -ge 0
}

$serverProcessId = [int](Get-Content -LiteralPath $pidFile -Raw)
$snapshot = @(Get-CimInstance Win32_Process)
$recorded = $snapshot | Where-Object ProcessId -eq $serverProcessId
if ($recorded -and -not $recorded.CommandLine) {
    throw "Cannot verify the recorded Zhixing process (PID $serverProcessId). The PID file is still present."
}
if (Test-ServerProcess $recorded) {
    $roots = @($recorded)
} else {
    # A venv launcher can exit while its base Python process keeps running.
    $roots = @($snapshot | Where-Object {
        $_.ParentProcessId -eq $serverProcessId -and
        (-not $recorded -or $_.CreationDate -lt $recorded.CreationDate) -and (Test-ServerProcess $_)
    })
}
if (-not $roots.Count) {
    Remove-Item -LiteralPath $pidFile
    Write-Host 'The recorded Zhixing process is no longer running.'
    return
}

$tree = @($roots)
$tracked = @{}
for ($index = 0; $index -lt $tree.Count; $index++) {
    $parent = $tree[$index]
    $tracked[$parent.ProcessId] = $parent
    $tree += @($snapshot | Where-Object {
        $_.ParentProcessId -eq $parent.ProcessId -and $_.CreationDate -ge $parent.CreationDate -and
        $_.ProcessId -notin $tree.ProcessId
    })
}
$taskkill = Join-Path $env:SystemRoot 'System32\taskkill.exe'
foreach ($entry in $tree) {
    $current = Get-CimInstance Win32_Process -Filter "ProcessId = $($entry.ProcessId)"
    if ($current -and $current.CreationDate -eq $entry.CreationDate) {
        Start-Process -FilePath $taskkill -ArgumentList @('/F', '/T', '/PID', $entry.ProcessId) -WindowStyle Hidden -Wait
    }
}
Wait-Process -Id $tree.ProcessId -Timeout 10 -ErrorAction SilentlyContinue
$remaining = @(Get-CimInstance Win32_Process | Where-Object {
    $original = $tracked[$_.ProcessId]
    $parent = $tracked[$_.ParentProcessId]
    ($original -and $_.CreationDate -eq $original.CreationDate) -or
    ($parent -and $_.CreationDate -ge $parent.CreationDate)
})
if ($remaining.Count) {
    throw "Failed to stop the Zhixing process tree. Still running PIDs $($remaining.ProcessId -join ', '). The PID file is still present."
}
Remove-Item -LiteralPath $pidFile
Write-Host 'Zhixing stopped. Your data has been kept.'
