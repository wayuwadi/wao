[CmdletBinding()]
param(
    [string]$Server = 'https://wao.wayuwa.cn',
    [string]$Label = $env:COMPUTERNAME,
    [string]$TaskName = 'WAO-Orca-Relay',
    [string]$WaoCliEntry = '',
    [string]$NodePath = '',
    [string]$OrcaPath = '',
    [int]$PollMs = 5000,
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if ($Uninstall) {
    $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($null -eq $existing) {
        Write-Host "Scheduled task not found: $TaskName"
        exit 0
    }
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "Removed scheduled task: $TaskName"
    exit 0
}

if ([string]::IsNullOrWhiteSpace($NodePath)) {
    $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $nodeCmd) { $NodePath = $nodeCmd.Source }
}
if ([string]::IsNullOrWhiteSpace($NodePath) -or -not (Test-Path -LiteralPath $NodePath -PathType Leaf)) {
    throw '未找到 node.exe，请安装 Node.js 22+ 或显式传入 -NodePath。'
}
$resolvedNode = (Resolve-Path -LiteralPath $NodePath).Path

if ([string]::IsNullOrWhiteSpace($WaoCliEntry)) {
    $repoEntry = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'wao-cli\bin\wao.js'
    if (Test-Path -LiteralPath $repoEntry -PathType Leaf) {
        $WaoCliEntry = $repoEntry
    } else {
        $globalEntry = Join-Path (Split-Path -Parent $resolvedNode) 'node_modules\@wayuwa\wao-cli\bin\wao.js'
        if (Test-Path -LiteralPath $globalEntry -PathType Leaf) {
            $WaoCliEntry = $globalEntry
        }
    }
}
if ([string]::IsNullOrWhiteSpace($WaoCliEntry) -or -not (Test-Path -LiteralPath $WaoCliEntry -PathType Leaf)) {
    throw '未找到 wao-cli 入口文件（wao-cli\bin\wao.js），请传入 -WaoCliEntry。'
}
$resolvedEntry = (Resolve-Path -LiteralPath $WaoCliEntry).Path

if ([string]::IsNullOrWhiteSpace($OrcaPath)) {
    $defaultOrca = Join-Path $env:LOCALAPPDATA 'Programs\orca\resources\bin\orca.exe'
    if (Test-Path -LiteralPath $defaultOrca -PathType Leaf) {
        $OrcaPath = $defaultOrca
    } else {
        $orcaCmd = Get-Command orca.exe -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $orcaCmd) { $OrcaPath = $orcaCmd.Source }
    }
}

# 启动前核对本机是否已通过 wao relay login 保存 DPAPI 凭据（不读取或打印明文）。
$dpapiTokenFile = Join-Path $env:APPDATA 'WAO\orca-relay-token.dpapi'
if (-not (Test-Path -LiteralPath $dpapiTokenFile -PathType Leaf)) {
    throw "未检测到本机接力凭据（$dpapiTokenFile）。请先在当前 Windows 用户下运行：node `"$resolvedEntry`" relay login --url `"$Server`""
}

$logDir = Join-Path $env:LOCALAPPDATA 'WAO\logs'
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$wrapperScript = Join-Path $logDir 'run-orca-relay.ps1'

$wrapperLines = @(
    '$ErrorActionPreference = ''Continue'''
    ('$env:WAO_ORCA_RELAY_URL = ''{0}''' -f $Server.Replace("'", "''"))
)
if (-not [string]::IsNullOrWhiteSpace($OrcaPath)) {
    $wrapperLines += ('$env:WAO_ORCA_CLI = ''{0}''' -f ((Resolve-Path -LiteralPath $OrcaPath).Path).Replace("'", "''"))
}
$wrapperLines += @(
    ('$logFile = Join-Path ''{0}'' ''orca-relay.log''' -f $logDir.Replace("'", "''"))
    ('while ($true) {')
    ('  Add-Content -LiteralPath $logFile -Value ("[{0}] starting wao relay ({1})" -f (Get-Date -Format o), ''{1}'')' -f '{0}', $Label.Replace("'", "''"))
    ('  & ''{0}'' ''{1}'' relay start --url ''{2}'' --label ''{3}'' --poll-ms {4} *>> $logFile' -f `
        $resolvedNode.Replace("'", "''"), `
        $resolvedEntry.Replace("'", "''"), `
        $Server.Replace("'", "''"), `
        $Label.Replace("'", "''"), `
        $PollMs)
    ('  Add-Content -LiteralPath $logFile -Value ("[{0}] wao relay exited ($LASTEXITCODE), retrying in 10s" -f (Get-Date -Format o))')
    ('  Start-Sleep -Seconds 10')
    ('}')
)
[IO.File]::WriteAllText($wrapperScript, ($wrapperLines -join "`r`n") + "`r`n", (New-Object Text.UTF8Encoding($false)))

$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$taskArgs = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$wrapperScript`""
$action = New-ScheduledTaskAction -Execute $psExe -Argument $taskArgs -WorkingDirectory $logDir
$triggers = @(
    (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME),
    (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650))
)
$settings = New-ScheduledTaskSettingsSet `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -RestartCount 6 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries

# 使用当前交互式用户身份，确保可以解密当前用户的 Windows DPAPI 凭据并访问本机 Orca 运行时。
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$task = New-ScheduledTask -Action $action -Trigger $triggers -Settings $settings -Principal $principal `
    -Description "WAO Orca Relay ($Label): 7x24 headless Orca dispatch relay node using DPAPI credentials."

Register-ScheduledTask -TaskName $TaskName -InputObject $task -Force -ErrorAction Stop | Out-Null
Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop

Write-Host "Scheduled task installed and started: $TaskName"
Write-Host "Label: $Label | Server: $Server"
Write-Host "Node: $resolvedNode | Entry: $resolvedEntry"
Write-Host "Wrapper: $wrapperScript | Logs: $(Join-Path $logDir 'orca-relay.log')"
