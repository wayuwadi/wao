param(
    [Parameter(Mandatory=$true)][string]$ConfigPath,
    [switch]$TestNotification
)
$ErrorActionPreference = 'Stop'
# Scheduled once a minute under SYSTEM. Config/state/inbox must be private, never in the source checkout.
function Get-Prop {
    param($Object, [string]$Name, $Default = $null)
    if ($null -eq $Object) { return $Default }
    $prop = $Object.PSObject.Properties[$Name]
    if ($null -eq $prop -or $null -eq $prop.Value) { return $Default }
    return $prop.Value
}
function Write-AtomicJson($Path, $Value) {
    $temporary = "$Path.$([guid]::NewGuid().ToString('N')).tmp"
    [IO.File]::WriteAllText($temporary, ($Value | ConvertTo-Json -Depth 15), (New-Object Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $temporary -Destination $Path -Force
}
function Resolve-WaoQueueDirectory([string]$RuntimeRoot) {
    $nested = Join-Path $RuntimeRoot 'deploy/data/windows-server/queue'
    $direct = Join-Path $RuntimeRoot 'queue'
    if (Test-Path -LiteralPath $nested) { return $nested }
    if (Test-Path -LiteralPath $direct) { return $direct }
    return $nested
}
function Test-ForbiddenDatabaseServiceName([string]$ServiceName) {
    # 硬拒绝任何数据库相关服务名，防止故障自愈意外重启数据库。
    return ($ServiceName -match '(?i)(mysql|mariadb|db)')
}
function Test-Endpoint([string]$Url, [string]$Kind, [string]$Method = 'GET') {
    try {
        $httpMethod = if ([string]::IsNullOrWhiteSpace($Method)) { 'GET' } else { $Method.Trim().ToUpperInvariant() }
        $response = Invoke-WebRequest -UseBasicParsing -Method $httpMethod -Uri $Url -TimeoutSec 8
        if ($response.StatusCode -ne 200) { return $false }
        if ($httpMethod -eq 'HEAD') { return $true }
        $content = if ($response.Content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($response.Content) } else { $response.Content }
        if ($Kind -eq 'edge') {
            $payload = $content | ConvertFrom-Json
            return ($payload.code -eq 0 -and $payload.data.protocol -eq 1)
        }
        if ($Kind -eq 'actuator') { return (($content | ConvertFrom-Json).status -eq 'UP') }
        return $true
    } catch { return $false }
}
function Format-ShortSha([string]$Sha) {
    if ([string]::IsNullOrWhiteSpace($Sha)) { return '未知' }
    $trimmed = $Sha.Trim()
    if ($trimmed.Length -gt 8) { return $trimmed.Substring(0, 8) }
    return $trimmed
}
function Add-Event([string]$Status, [string]$Title, [string]$Body) {
    $script:state.pending = @($script:state.pending) + @(@{
        id=[guid]::NewGuid().ToString(); status=$Status; title=$Title; body=($env:COMPUTERNAME+"`n"+$Body);
        occurredAt=[DateTimeOffset]::UtcNow.ToString('o')
    })
}
$config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
$directory = Split-Path -Parent ([IO.Path]::GetFullPath($ConfigPath))
$statePath = Join-Path $directory 'state.json'
$lock = $null
try {
    $lock = [IO.File]::Open((Join-Path $directory 'monitor.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    if (Test-Path $statePath) {
        $saved = Get-Content $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
        $script:state = @{ checks=@{}; pending=@($saved.pending); lastBuild=(Get-Prop $saved 'lastBuild' ''); lastRestarts=@{} }
        foreach ($p in $saved.checks.PSObject.Properties) {
            $script:state.checks[$p.Name] = @{ failures=$p.Value.failures; successes=$p.Value.successes; alerted=$p.Value.alerted }
        }
        $savedRestarts = Get-Prop $saved 'lastRestarts' $null
        if ($null -ne $savedRestarts) {
            foreach ($p in $savedRestarts.PSObject.Properties) {
                $script:state.lastRestarts[$p.Name] = [string]$p.Value
            }
        }
    } else { $script:state = @{ checks=@{}; pending=@(); lastBuild=''; lastRestarts=@{} } }
    $details = @{}
    if ($TestNotification) {
        Add-Event 'TEST' 'WAO 运维通知链路测试' '这是明确标记的测试通知。用于验证 Windows 监控到既有告警群的持久化投递，不代表服务故障。'
    } else {
        $checks = @{}
        $services = @(Get-Prop $config 'services' @())
        foreach ($name in $services) {
            $service = Get-Service -Name $name -ErrorAction SilentlyContinue
            $checks["服务 $name"] = ($null -ne $service -and $service.Status -eq 'Running')
        }
        $deploying = $false
        $queueDir = Resolve-WaoQueueDirectory ([string](Get-Prop $config 'runtimeRoot' ''))
        $requestPath = Join-Path $queueDir 'request.json'
        $resultPath = Join-Path $queueDir 'result.json'
        if (Test-Path -LiteralPath $requestPath) {
            $request = Get-Content -LiteralPath $requestPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $result = if (Test-Path -LiteralPath $resultPath) { Get-Content -LiteralPath $resultPath -Raw -Encoding UTF8 | ConvertFrom-Json } else { $null }
            $requestId = [string](Get-Prop $request 'id' '')
            $resultId = if ($null -ne $result) { [string](Get-Prop $result 'id' '') } else { '' }
            $deploying = ($requestId -ne $resultId -and (Get-Item -LiteralPath $requestPath).LastWriteTimeUtc -gt [DateTime]::UtcNow.AddMinutes(-10))
            if ($result -and [string](Get-Prop $result 'status' '') -eq 'FAILED') { $checks['最近一次部署'] = $false }
            elseif ($result -and [string](Get-Prop $result 'status' '') -eq 'SUCCESS') { $checks['最近一次部署'] = $true }
        }
        foreach ($endpoint in @(Get-Prop $config 'endpoints' @())) {
            if ($deploying -and [bool](Get-Prop $endpoint 'deploymentSensitive' $false)) { continue }
            $endpointMethod = [string](Get-Prop $endpoint 'method' 'GET')
            $checks[$endpoint.name] = Test-Endpoint $endpoint.url $endpoint.kind $endpointMethod
        }
        # Jenkins 探活严格 opt-in：必须同时配置凭据路径与 Job 地址。
        $jenkinsAccessPath = [string](Get-Prop $config 'jenkinsAccessPath' '')
        $jenkinsJobUrl = [string](Get-Prop $config 'jenkinsJobUrl' '')
        if (-not [string]::IsNullOrWhiteSpace($jenkinsAccessPath) -and -not [string]::IsNullOrWhiteSpace($jenkinsJobUrl)) {
            $headers = $null; $encoded = $null; $access = $null
            try {
                $access = Get-Content -LiteralPath $jenkinsAccessPath -Raw -Encoding UTF8 | ConvertFrom-Json
                $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($access.username + ':' + $access.password))
                $headers = @{ Authorization="Basic $encoded" }
                $job = Invoke-RestMethod -Uri ($jenkinsJobUrl.TrimEnd('/') + '/lastCompletedBuild/api/json?tree=number,result') -Headers $headers -TimeoutSec 8
                $checks['Jenkins 构建状态读取'] = $true
                $checks['最近一次 Jenkins 构建'] = ($job.result -eq 'SUCCESS' -or $job.result -eq 'ABORTED' -or $job.result -eq 'NOT_BUILT')
                $script:state.lastBuild = [string]$job.number
            } catch { $checks['Jenkins 构建状态读取'] = $false }
            finally { $headers=$null; $encoded=$null; $access=$null }
        }
        # 自动部署守护心跳、连续失败与线上可部署版本漂移告警（按配置启用）。
        $autodeployStatePath = [string](Get-Prop $config 'autodeployStatePath' '')
        if (-not [string]::IsNullOrWhiteSpace($autodeployStatePath)) {
            $driftAlertMinutes = [int](Get-Prop $config 'driftAlertMinutes' 120)
            $staleMinutes = [int](Get-Prop $config 'autodeployStaleMinutes' 30)
            try {
                if (!(Test-Path -LiteralPath $autodeployStatePath -PathType Leaf)) { throw 'state file missing' }
                $ad = Get-Content -LiteralPath $autodeployStatePath -Raw -Encoding UTF8 | ConvertFrom-Json
                $lastCheckedRaw = [string](Get-Prop $ad 'lastCheckedAt' '')
                $stale = $true
                if (-not [string]::IsNullOrWhiteSpace($lastCheckedRaw)) {
                    $lastCheckedAt = [DateTimeOffset]::Parse($lastCheckedRaw)
                    $ageMinutes = ([DateTimeOffset]::UtcNow - $lastCheckedAt).TotalMinutes
                    $stale = ($ageMinutes -gt $staleMinutes)
                    if ($stale) {
                        $details['自动部署守护心跳'] = ("最后心跳距今 {0:N0} 分钟（阈值 {1} 分钟）" -f $ageMinutes, $staleMinutes)
                    }
                } else {
                    $details['自动部署守护心跳'] = '缺少 lastCheckedAt 字段'
                }
                $checks['自动部署守护心跳'] = (-not $stale)

                $consecutive = [int](Get-Prop $ad 'consecutiveFailures' 0)
                $failedOk = ($consecutive -lt 2)
                $checks['自动部署连续失败'] = $failedOk
                if (-not $failedOk) {
                    $details['自动部署连续失败'] = ("连续失败 {0} 次（目标 {1}）；原因：{2}" -f $consecutive, (Format-ShortSha ([string](Get-Prop $ad 'failedSha' ''))), [string](Get-Prop $ad 'lastError' ''))
                }

                $drift = [bool](Get-Prop $ad 'deployableDrift' $false)
                $driftExceeded = $false
                if ($drift) {
                    $driftSinceRaw = [string](Get-Prop $ad 'deployableDriftSince' '')
                    if (-not [string]::IsNullOrWhiteSpace($driftSinceRaw)) {
                        $driftSince = [DateTimeOffset]::Parse($driftSinceRaw)
                        $driftMinutes = ([DateTimeOffset]::UtcNow - $driftSince).TotalMinutes
                        if ($driftMinutes -gt $driftAlertMinutes) {
                            $driftExceeded = $true
                            $details['线上版本漂移'] = ("线上 {0} 落后 main {1} 已 {2:N0} 分钟（阈值 {3} 分钟）" -f (Format-ShortSha ([string](Get-Prop $ad 'activeSha' ''))), (Format-ShortSha ([string](Get-Prop $ad 'remoteMainSha' ''))), $driftMinutes, $driftAlertMinutes)
                        }
                    }
                }
                $checks['线上版本漂移'] = (-not $driftExceeded)
            } catch {
                $checks['自动部署守护心跳'] = $false
                $details['自动部署守护心跳'] = '无法读取自动部署守护状态文件'
            }
        }
        foreach ($key in $checks.Keys) {
            if (!$script:state.checks.ContainsKey($key)) { $script:state.checks[$key] = @{ failures=0; successes=0; alerted=$false } }
            $check = $script:state.checks[$key]
            if ($checks[$key]) {
                $check.failures=0; $check.successes++
                if ($check.alerted -and $check.successes -ge 2) {
                    Add-Event 'RECOVERY' "已恢复：$key" '连续两次检查恢复正常。'
                    $check.alerted=$false
                }
            } else {
                $check.successes=0; $check.failures++
                if (!$check.alerted -and $check.failures -ge 2) {
                    $extra = if ($details.ContainsKey($key)) { "`n" + $details[$key] } else { '' }
                    Add-Event 'FAILURE' "异常：$key" ('连续 2 次检查异常，请查看服务器日志。' + $extra)
                    $check.alerted=$true
                }
            }
        }
        # 可选显式白名单服务自愈（硬拒绝数据库服务；冷却期持久化防重启风暴）。
        $restartAllowlist = @(Get-Prop $config 'autoRestartServices' @())
        $restartCooldownMinutes = [int](Get-Prop $config 'autoRestartCooldownMinutes' 20)
        $restartThreshold = [Math]::Max(3, [int](Get-Prop $config 'autoRestartFailureThreshold' 3))
        $healLogPath = Join-Path $directory 'self-heal.events.jsonl'
        if (-not $deploying -and $restartAllowlist.Count -gt 0) {
            foreach ($candidate in $restartAllowlist) {
                $svcName = ([string]$candidate).Trim()
                if ([string]::IsNullOrWhiteSpace($svcName)) { continue }
                if (Test-ForbiddenDatabaseServiceName $svcName) {
                    Add-Event 'FAILURE' "自愈配置被拒绝：$svcName" '严禁将数据库服务加入 autoRestartServices 白名单。'
                    continue
                }
                $checkKey = "服务 $svcName"
                if (!$script:state.checks.ContainsKey($checkKey)) { continue }
                if ([int]$script:state.checks[$checkKey].failures -lt $restartThreshold) { continue }
                $cooldownOk = $true
                if ($script:state.lastRestarts.ContainsKey($svcName) -and -not [string]::IsNullOrWhiteSpace($script:state.lastRestarts[$svcName])) {
                    $lastRestartAt = [DateTimeOffset]::Parse($script:state.lastRestarts[$svcName])
                    if (([DateTimeOffset]::UtcNow - $lastRestartAt).TotalMinutes -lt $restartCooldownMinutes) {
                        $cooldownOk = $false
                    }
                }
                if (-not $cooldownOk) { continue }
                # 先持久化冷却时间戳再执行重启，防止异常中断导致重启循环。
                $script:state.lastRestarts[$svcName] = [DateTimeOffset]::UtcNow.ToString('o')
                Write-AtomicJson $statePath $script:state
                try {
                    $svc = Get-Service -Name $svcName -ErrorAction Stop
                    if ($svc.Status -eq 'Stopped') { Start-Service -Name $svcName -ErrorAction Stop }
                    else { Restart-Service -Name $svcName -Force -ErrorAction Stop }
                    (@{ at=[DateTimeOffset]::UtcNow.ToString('o'); service=$svcName; action='restarted' } | ConvertTo-Json -Compress) | Add-Content -LiteralPath $healLogPath -Encoding UTF8
                    Add-Event 'FAILURE' "已触发白名单自愈：$svcName" ("连续异常已达 {0} 次，已尝试重启服务并进入 {1} 分钟冷却。" -f $script:state.checks[$checkKey].failures, $restartCooldownMinutes)
                } catch {
                    (@{ at=[DateTimeOffset]::UtcNow.ToString('o'); service=$svcName; action='restart_failed'; error=$_.Exception.GetType().Name } | ConvertTo-Json -Compress) | Add-Content -LiteralPath $healLogPath -Encoding UTF8
                    Add-Event 'FAILURE' "白名单自愈失败：$svcName" ("重启失败（{0}），已进入 {1} 分钟冷却。" -f $_.Exception.GetType().Name, $restartCooldownMinutes)
                }
            }
        }
    }
    # Persist transition and stable event IDs before delivery. A crash can replay, never lose, an event.
    Write-AtomicJson $statePath $script:state
    foreach ($event in @($script:state.pending)) {
        Write-AtomicJson (Join-Path $config.inbox ($event.id + '.json')) $event
    }
    $script:state.pending=@()
    Write-AtomicJson $statePath $script:state
} finally { if ($lock) { $lock.Dispose() } }
if (Get-Prop $config 'webhookCredentialPath' $null) {
    & (Join-Path $PSScriptRoot 'send-windows-operation-alerts.ps1') -ConfigPath $ConfigPath
}
