param(
    [Parameter(Mandatory=$true)][string]$ConfigPath,
    [string]$TaskName = 'WAO-Main-AutoDeploy',
    [ValidateRange(1,60)][int]$IntervalMinutes = 5,
    [ValidateRange(5,120)][int]$ExecutionTimeLimitMinutes = 45,
    [string]$RunAsUser = '',
    [string]$InstallDirectory = '',
    [switch]$RegisterOnly
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$resolvedConfig = (Resolve-Path -LiteralPath $ConfigPath).Path
$watcherSource = Join-Path $PSScriptRoot 'watch-windows-main-autodeploy.ps1'
if (!(Test-Path -LiteralPath $watcherSource -PathType Leaf)) {
    throw 'watch-windows-main-autodeploy.ps1 not found alongside installer'
}

$watcherPath = $watcherSource
if (-not [string]::IsNullOrWhiteSpace($InstallDirectory)) {
    $targetDir = [IO.Path]::GetFullPath($InstallDirectory)
    if (!(Test-Path -LiteralPath $targetDir)) {
        New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
    }
    $watcherPath = Join-Path $targetDir 'watch-windows-main-autodeploy.ps1'
    if ([IO.Path]::GetFullPath($watcherSource) -ne [IO.Path]::GetFullPath($watcherPath)) {
        Copy-Item -LiteralPath $watcherSource -Destination $watcherPath -Force
    }
}

$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing) {
    $backupDir = Split-Path -Parent $resolvedConfig
    $backupXml = Join-Path $backupDir ($TaskName + '.backup-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ') + '.xml')
    [IO.File]::WriteAllText($backupXml, (Export-ScheduledTask -TaskName $TaskName), (New-Object Text.UTF8Encoding($false)))
}

$systemPowerShell = Join-Path $env:WINDIR 'System32/WindowsPowerShell/v1.0/powershell.exe'
$workingDir = Split-Path -Parent $watcherPath
$arguments = "-NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File `"$watcherPath`" -ConfigPath `"$resolvedConfig`" -RunOnce"
$action = New-ScheduledTaskAction -Execute $systemPowerShell -Argument $arguments -WorkingDirectory $workingDir
$triggers = @(
    (New-ScheduledTaskTrigger -AtStartup),
    (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes))
)
$settings = New-ScheduledTaskSettingsSet `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Minutes $ExecutionTimeLimitMinutes) `
    -StartWhenAvailable `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 2)

# 非交互式注册：默认使用 SYSTEM；指定账号时使用 S4U，确保重启无人登录桌面仍可持续执行。
$principal = if ([string]::IsNullOrWhiteSpace($RunAsUser)) {
    New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\SYSTEM' -LogonType ServiceAccount -RunLevel Highest
} else {
    New-ScheduledTaskPrincipal -UserId $RunAsUser -LogonType S4U -RunLevel Highest
}

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $triggers `
    -Settings $settings `
    -Principal $principal `
    -Description 'WAO Windows2 main branch non-interactive auto-deploy daemon with debounce, backoff and pre-migration backup' `
    -Force | Out-Null

if ($RegisterOnly) {
    Disable-ScheduledTask -TaskName $TaskName | Out-Null
}

$registered = Get-ScheduledTask -TaskName $TaskName
[pscustomobject]@{
    task = $TaskName
    state = $registered.State.ToString()
    userId = $registered.Principal.UserId
    logonType = $registered.Principal.LogonType.ToString()
    runLevel = $registered.Principal.RunLevel.ToString()
    intervalMinutes = $IntervalMinutes
    watcher = $watcherPath
    config = $resolvedConfig
} | ConvertTo-Json -Compress
