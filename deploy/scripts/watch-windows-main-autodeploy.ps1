param(
    [Parameter(Mandatory=$true)][string]$ConfigPath,
    [switch]$RunOnce,
    [switch]$DryRun,
    [switch]$SkipDebounce
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Get-Prop {
    param($Object, [string]$Name, $Default = $null)
    if ($null -eq $Object) { return $Default }
    $prop = $Object.PSObject.Properties[$Name]
    if ($null -eq $prop -or $null -eq $prop.Value) { return $Default }
    return $prop.Value
}

function Write-AtomicJson {
    param([string]$Path, $Value)
    $parent = Split-Path -Parent ([IO.Path]::GetFullPath($Path))
    if ($parent -and !(Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    $temporary = "$Path.$([guid]::NewGuid().ToString('N')).tmp"
    [IO.File]::WriteAllText($temporary, ($Value | ConvertTo-Json -Depth 15), (New-Object Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $temporary -Destination $Path -Force
}

function Write-OperationAlert {
    param([string]$InboxDir, [string]$Status, [string]$Title, [string]$Body)
    if ([string]::IsNullOrWhiteSpace($InboxDir)) { return }
    if (!(Test-Path -LiteralPath $InboxDir)) {
        New-Item -ItemType Directory -Path $InboxDir -Force | Out-Null
    }
    $eventId = [guid]::NewGuid().ToString()
    $event = @{
        id = $eventId
        status = $Status
        title = $Title
        body = ($env:COMPUTERNAME + "`n" + $Body)
        occurredAt = [DateTimeOffset]::UtcNow.ToString('o')
    }
    Write-AtomicJson -Path (Join-Path $InboxDir ($eventId + '.json')) -Value $event
}

function Test-PathDeployable {
    param([string]$RelativePath, [string[]]$DeployablePaths)
    $normalized = $RelativePath.Replace('\', '/').TrimStart('./')
    foreach ($entry in $DeployablePaths) {
        $rule = ([string]$entry).Replace('\', '/').Trim()
        if ([string]::IsNullOrWhiteSpace($rule)) { continue }
        if ($rule.EndsWith('/')) {
            if ($normalized.StartsWith($rule, [StringComparison]::OrdinalIgnoreCase)) { return $true }
        } else {
            if ($normalized.Equals($rule, [StringComparison]::OrdinalIgnoreCase) -or
                $normalized.StartsWith($rule + '/', [StringComparison]::OrdinalIgnoreCase)) { return $true }
        }
    }
    return $false
}

function Test-MigrationFile {
    param([string]$RelativePath)
    $normalized = $RelativePath.Replace('\', '/').TrimStart('./')
    return ($normalized -match '^wao-server/src/main/resources/db/migration/V\d+__.*\.sql$')
}

function Invoke-Git {
    param(
        [Parameter(Mandatory=$true)][string]$GitExe,
        [Parameter(Mandatory=$true)][string]$RepoPath,
        [Parameter(Mandatory=$true)][string[]]$GitArgs,
        [string]$GitProxy = ''
    )
    $fullArgs = New-Object Collections.Generic.List[string]
    if (-not [string]::IsNullOrWhiteSpace($GitProxy)) {
        # 仅对本次 git 命令注入代理，严禁修改进程级 HTTP_PROXY/HTTPS_PROXY 影响 Maven/npm 国内镜像。
        $fullArgs.Add('-c')
        $fullArgs.Add('http.proxy=' + $GitProxy)
        $fullArgs.Add('-c')
        $fullArgs.Add('https.proxy=' + $GitProxy)
    }
    $fullArgs.Add('-C')
    $fullArgs.Add($RepoPath)
    foreach ($arg in $GitArgs) { $fullArgs.Add([string]$arg) }

    $previousEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = @(& $GitExe @fullArgs 2>&1)
        $exitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousEap
    }
    $text = ($output | ForEach-Object { [string]$_ }) -join "`n"
    if ($exitCode -ne 0) {
        $compact = ($text -replace '\s+', ' ').Trim()
        if ($compact.Length -gt 240) { $compact = $compact.Substring(0, 240) }
        throw "Git command failed ($exitCode): $($GitArgs -join ' ') - $compact"
    }
    return $text
}

function Read-HttpUtf8 {
    param([string]$Url, [int]$TimeoutSeconds = 8, [hashtable]$Headers = $null)
    $params = @{
        UseBasicParsing = $true
        Uri = $Url
        TimeoutSec = $TimeoutSeconds
        Method = 'GET'
    }
    if ($null -ne $Headers) { $params['Headers'] = $Headers }
    $response = Invoke-WebRequest @params
    $content = if ($response.Content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($response.Content) } else { [string]$response.Content }
    return @{ status = [int]$response.StatusCode; content = $content }
}

function Test-EdgeReady {
    param([string]$Url, [int]$Attempts = 6, [int]$DelaySeconds = 5)
    for ($i = 1; $i -le $Attempts; $i++) {
        try {
            $res = Read-HttpUtf8 -Url $Url -TimeoutSeconds 8
            if ($res.status -eq 200) {
                $payload = $res.content | ConvertFrom-Json
                if ((Get-Prop $payload 'code' -1) -eq 0 -and (Get-Prop (Get-Prop $payload 'data') 'protocol' 0) -eq 1) {
                    return $true
                }
            }
        } catch {}
        if ($i -lt $Attempts) { Start-Sleep -Seconds $DelaySeconds }
    }
    return $false
}

function Test-PublicVersion {
    param([string]$Url, [string]$ExpectedShortSha, [int]$Attempts = 12, [int]$DelaySeconds = 5)
    for ($i = 1; $i -le $Attempts; $i++) {
        try {
            $sep = if ($Url.Contains('?')) { '&' } else { '?' }
            $probeUrl = $Url + $sep + 't=' + [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            $res = Read-HttpUtf8 -Url $probeUrl -TimeoutSeconds 8 -Headers @{ 'Cache-Control' = 'no-cache' }
            if ($res.status -eq 200) {
                $payload = $res.content | ConvertFrom-Json
                if ([string](Get-Prop $payload 'version' '') -eq $ExpectedShortSha) {
                    return $true
                }
            }
        } catch {}
        if ($i -lt $Attempts) { Start-Sleep -Seconds $DelaySeconds }
    }
    return $false
}

function Get-SafeErrorText {
    param([string]$Message)
    if ([string]::IsNullOrWhiteSpace($Message)) { return 'unknown_error' }
    $compact = ($Message -replace '\s+', ' ').Trim()
    if ($compact.Length -gt 300) { $compact = $compact.Substring(0, 300) }
    return $compact
}

function Format-ShortSha {
    param([string]$Sha)
    if ([string]::IsNullOrWhiteSpace($Sha)) { return '未知' }
    $trimmed = $Sha.Trim()
    if ($trimmed.Length -gt 8) { return $trimmed.Substring(0, 8) }
    return $trimmed
}

function Get-DriveFreeGb {
    param([string]$TargetPath)
    $root = [IO.Path]::GetPathRoot([IO.Path]::GetFullPath($TargetPath))
    $drive = New-Object IO.DriveInfo($root)
    return [Math]::Round(($drive.AvailableFreeSpace / 1GB), 2)
}

function Test-PathInside {
    param([string]$Child, [string]$Parent)
    $normChild = [IO.Path]::GetFullPath($Child).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    $normParent = [IO.Path]::GetFullPath($Parent).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    return $normChild.StartsWith($normParent, [StringComparison]::OrdinalIgnoreCase)
}

function Invoke-PreMigrationBackup {
    param(
        [string]$BackupDir,
        [string]$MysqlBinDir,
        [string]$MysqlSecretsPath,
        [string]$SourceRoot,
        [string]$TargetSha,
        [int]$RetentionCount = 3
    )
    if ([string]::IsNullOrWhiteSpace($BackupDir) -or [string]::IsNullOrWhiteSpace($MysqlBinDir) -or [string]::IsNullOrWhiteSpace($MysqlSecretsPath)) {
        return $null
    }
    if (Test-PathInside -Child $MysqlSecretsPath -Parent $SourceRoot) {
        throw 'mysqlSecretsPath must stay outside sourceRoot'
    }
    if (!(Test-Path -LiteralPath $MysqlSecretsPath -PathType Leaf)) {
        throw 'MySQL backup secrets file is missing'
    }
    $mysqldump = Join-Path $MysqlBinDir 'mysqldump.exe'
    if (!(Test-Path -LiteralPath $mysqldump -PathType Leaf)) {
        throw 'mysqldump.exe not found in mysqlBinDir'
    }
    if (!(Test-Path -LiteralPath $BackupDir)) {
        New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
    }
    $shortSha = $TargetSha.Substring(0, 7)
    $stamp = [DateTime]::UtcNow.ToString('yyyyMMddHHmmss')
    $finalPath = Join-Path $BackupDir ("wao-pre-migrate-" + $shortSha + "-" + $stamp + ".sql")
    $tempPath = $finalPath + '.tmp'
    $secret = $null
    $previousPwd = $env:MYSQL_PWD
    try {
        $secret = Get-Content -LiteralPath $MysqlSecretsPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $dbHost = [string](Get-Prop $secret 'host' '127.0.0.1')
        $dbPort = [int](Get-Prop $secret 'port' 3306)
        $dbUser = [string](Get-Prop $secret 'user' 'root')
        $dbName = [string](Get-Prop $secret 'database' 'wao')
        $dbPassword = [string](Get-Prop $secret 'password' '')
        if ([string]::IsNullOrEmpty($dbPassword)) {
            throw 'MySQL backup password is empty'
        }
        $env:MYSQL_PWD = $dbPassword
        $dumpArgs = @(
            "--host=$dbHost",
            "--port=$dbPort",
            "--user=$dbUser",
            '--single-transaction',
            '--routines',
            '--triggers',
            '--events',
            '--hex-blob',
            '--set-gtid-purged=OFF',
            '--default-character-set=utf8mb4',
            "--result-file=$tempPath",
            $dbName
        )
        & $mysqldump @dumpArgs
        $dumpExit = $LASTEXITCODE
        if ($dumpExit -ne 0 -or !(Test-Path -LiteralPath $tempPath -PathType Leaf) -or (Get-Item -LiteralPath $tempPath).Length -le 0) {
            throw "Pre-migration mysqldump failed ($dumpExit)"
        }
        Move-Item -LiteralPath $tempPath -Destination $finalPath -Force
    } finally {
        # 绝不将数据库密码留在环境变量或日志中。
        if ($null -eq $previousPwd) {
            Remove-Item Env:MYSQL_PWD -ErrorAction SilentlyContinue
        } else {
            $env:MYSQL_PWD = $previousPwd
        }
        $secret = $null
        if (Test-Path -LiteralPath $tempPath -PathType Leaf) {
            Remove-Item -LiteralPath $tempPath -Force -ErrorAction SilentlyContinue
        }
    }
    if ($RetentionCount -ge 1) {
        $existing = @(Get-ChildItem -LiteralPath $BackupDir -Filter 'wao-pre-migrate-*.sql' -File | Sort-Object LastWriteTimeUtc -Descending)
        if ($existing.Count -gt $RetentionCount) {
            for ($i = $RetentionCount; $i -lt $existing.Count; $i++) {
                Remove-Item -LiteralPath $existing[$i].FullName -Force -ErrorAction SilentlyContinue
            }
        }
    }
    return $finalPath
}

function Invoke-AutoDeployCycle {
    param(
        [Parameter(Mandatory=$true)][string]$ConfigPath,
        [switch]$DryRun,
        [switch]$SkipDebounce
    )
    $resolvedConfig = [IO.Path]::GetFullPath($ConfigPath)
    $config = Get-Content -LiteralPath $resolvedConfig -Raw -Encoding UTF8 | ConvertFrom-Json
    $configDir = Split-Path -Parent $resolvedConfig

    $sourceRoot = [IO.Path]::GetFullPath([string](Get-Prop $config 'sourceRoot' ''))
    $runtimeRoot = [IO.Path]::GetFullPath([string](Get-Prop $config 'runtimeRoot' ''))
    $base = Join-Path $runtimeRoot 'deploy/data/windows-server'
    $statePath = [string](Get-Prop $config 'statePath' (Join-Path $configDir 'autodeploy-state.json'))
    $lockPath = [string](Get-Prop $config 'lockPath' (Join-Path $configDir 'autodeploy.lock'))
    $gitRemote = [string](Get-Prop $config 'gitRemote' 'origin')
    $gitBranch = [string](Get-Prop $config 'gitBranch' 'main')
    $gitProxy = [string](Get-Prop $config 'gitProxy' '')
    $runtimeServiceName = [string](Get-Prop $config 'runtimeServiceName' 'WAO-Runtime')
    $debounceSeconds = [int](Get-Prop $config 'debounceSeconds' 20)
    $failureBackoffMinutes = [int](Get-Prop $config 'failureBackoffMinutes' 30)
    $deployTimeoutMinutes = [int](Get-Prop $config 'deployTimeoutMinutes' 10)
    $minFreeDiskGb = [double](Get-Prop $config 'minFreeDiskGb' 10)
    $operationsInbox = [string](Get-Prop $config 'operationsInbox' '')
    $backupDir = [string](Get-Prop $config 'backupDir' '')
    $mysqlBinDir = [string](Get-Prop $config 'mysqlBinDir' '')
    $mysqlSecretsPath = [string](Get-Prop $config 'mysqlSecretsPath' '')
    $backupRetentionCount = [int](Get-Prop $config 'backupRetentionCount' 3)
    $localReadyUrl = [string](Get-Prop $config 'localReadyUrl' 'http://127.0.0.1:19090/api/edge/ready')
    $publicReadyUrl = [string](Get-Prop $config 'publicReadyUrl' '')
    $publicVersionUrl = [string](Get-Prop $config 'publicVersionUrl' '')
    $configuredDeployable = Get-Prop $config 'deployablePaths' $null
    $deployablePaths = if ($null -ne $configuredDeployable -and @($configuredDeployable).Count -gt 0) {
        @($configuredDeployable | ForEach-Object { [string]$_ })
    } else {
        @('wao-server/', 'wao-gateway/', 'wao-web/', 'wao-game/', 'pom.xml', 'deploy/ai-runner/')
    }

    $configuredGitExe = [string](Get-Prop $config 'gitExe' '')
    $gitExe = if (-not [string]::IsNullOrWhiteSpace($configuredGitExe)) {
        $configuredGitExe
    } else {
        $runtimeGit = Join-Path $runtimeRoot 'work/tools/mingit/cmd/git.exe'
        if (Test-Path -LiteralPath $runtimeGit -PathType Leaf) { $runtimeGit } else { 'git' }
    }

    if (!(Test-Path -LiteralPath $configDir)) {
        New-Item -ItemType Directory -Path $configDir -Force | Out-Null
    }
    $lockStream = $null
    try {
        try {
            $lockStream = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        } catch [IO.IOException] {
            Write-Output '{"status":"locked"}'
            return 0
        }

        $now = [DateTimeOffset]::UtcNow
        $nowIso = $now.ToString('o')
        $state = [ordered]@{
            lastCheckedAt = $nowIso
            activeSha = ''
            remoteMainSha = ''
            deployableDrift = $false
            deployableDriftSince = $null
            pendingSha = $null
            pendingSince = $null
            lastResult = 'unknown'
            failedSha = $null
            lastFailureAt = $null
            consecutiveFailures = 0
            lastError = $null
            lastDeployedAt = $null
            lastDeployedSha = $null
        }
        if (Test-Path -LiteralPath $statePath -PathType Leaf) {
            try {
                $saved = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
                foreach ($key in @('activeSha','remoteMainSha','deployableDrift','deployableDriftSince','pendingSha','pendingSince','lastResult','failedSha','lastFailureAt','consecutiveFailures','lastError','lastDeployedAt','lastDeployedSha')) {
                    $value = Get-Prop $saved $key $null
                    if ($null -ne $value) { $state[$key] = $value }
                }
            } catch {}
        }
        $state.lastCheckedAt = $nowIso
        $targetSha = ''
        $alertOnFailure = $true

        try {
            if ([string]::IsNullOrWhiteSpace($sourceRoot) -or !(Test-Path -LiteralPath (Join-Path $sourceRoot '.git'))) {
                throw 'sourceRoot must be an independent Git checkout'
            }
            if ((Test-PathInside -Child $sourceRoot -Parent $runtimeRoot) -or (Test-PathInside -Child $runtimeRoot -Parent $sourceRoot)) {
                throw 'sourceRoot and runtimeRoot must be disjoint directories'
            }
            $activeJsonPath = Join-Path $base 'active.json'
            if (!(Test-Path -LiteralPath $activeJsonPath -PathType Leaf)) {
                throw 'Coordinator active.json is missing'
            }
            $active = Get-Content -LiteralPath $activeJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $activeSha = [string](Get-Prop $active 'sha' '')
            if ($activeSha -notmatch '^[a-f0-9]{40}$') {
                throw 'Invalid active release SHA'
            }
            $state.activeSha = $activeSha

            $modulePath = Join-Path $sourceRoot 'deploy/jenkins/WindowsBuildInputs.psm1'
            if (!(Test-Path -LiteralPath $modulePath -PathType Leaf)) {
                $modulePath = Join-Path $PSScriptRoot '../jenkins/WindowsBuildInputs.psm1'
            }
            Import-Module $modulePath -Force

            [void](Invoke-Git -GitExe $gitExe -RepoPath $sourceRoot -GitProxy $gitProxy -GitArgs @('fetch', $gitRemote, $gitBranch))
            $remoteMainSha = (Invoke-Git -GitExe $gitExe -RepoPath $sourceRoot -GitProxy $gitProxy -GitArgs @('rev-parse', "$gitRemote/$gitBranch")).Trim()
            if ($remoteMainSha -notmatch '^[a-f0-9]{40}$') {
                throw 'Invalid remote main SHA'
            }
            $state.remoteMainSha = $remoteMainSha
            $targetSha = $remoteMainSha

            if ($activeSha -eq $remoteMainSha) {
                $hadFailures = ([int]$state.consecutiveFailures -gt 0)
                $state.deployableDrift = $false
                $state.deployableDriftSince = $null
                $state.pendingSha = $null
                $state.pendingSince = $null
                $state.failedSha = $null
                $state.lastFailureAt = $null
                $state.consecutiveFailures = 0
                $state.lastError = $null
                $state.lastResult = 'up_to_date'
                if ($hadFailures -and !$DryRun) {
                    Write-OperationAlert -InboxDir $operationsInbox -Status 'RECOVERY' -Title '已恢复：WAO 自动部署已与 main 同步' -Body ("当前线上版本：" + (Format-ShortSha $activeSha))
                }
                Write-AtomicJson -Path $statePath -Value $state
                Write-Output (([pscustomobject]@{ status = 'up_to_date'; activeSha = $activeSha; remoteMainSha = $remoteMainSha }) | ConvertTo-Json -Compress)
                return 0
            }

            $commitMap = Join-Path $base 'open-source-commit-map.private'
            $diffBase = Resolve-WaoReleaseBase -Git $gitExe -SourceRoot $sourceRoot -PreviousSha $activeSha -CommitMap $commitMap
            $changedRaw = Invoke-Git -GitExe $gitExe -RepoPath $sourceRoot -GitArgs @('diff', '--name-only', $diffBase, $remoteMainSha)
            $changedFiles = @($changedRaw -split "`r?`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
            $deployableFiles = @($changedFiles | Where-Object { Test-PathDeployable -RelativePath $_ -DeployablePaths $deployablePaths })
            $migrationFiles = @($changedFiles | Where-Object { Test-MigrationFile -RelativePath $_ })

            if ($deployableFiles.Count -eq 0) {
                $state.deployableDrift = $false
                $state.deployableDriftSince = $null
                $state.pendingSha = $null
                $state.pendingSince = $null
                $state.lastResult = 'non_deployable_only'
                Write-AtomicJson -Path $statePath -Value $state
                Write-Output (([pscustomobject]@{ status = 'non_deployable_only'; activeSha = $activeSha; remoteMainSha = $remoteMainSha; changedCount = $changedFiles.Count }) | ConvertTo-Json -Compress)
                return 0
            }

            $state.deployableDrift = $true
            if ([string]::IsNullOrWhiteSpace([string]$state.deployableDriftSince)) {
                $state.deployableDriftSince = $nowIso
            }

            $inBackoff = $false
            if ([string]$state.failedSha -eq $remoteMainSha -and -not [string]::IsNullOrWhiteSpace([string]$state.lastFailureAt)) {
                $failedAt = [DateTimeOffset]::Parse([string]$state.lastFailureAt)
                if (($now - $failedAt).TotalMinutes -lt $failureBackoffMinutes) {
                    $inBackoff = $true
                }
            }
            if ($inBackoff -and !$DryRun) {
                $state.lastResult = 'backoff'
                Write-AtomicJson -Path $statePath -Value $state
                Write-Output (([pscustomobject]@{ status = 'backoff'; activeSha = $activeSha; remoteMainSha = $remoteMainSha }) | ConvertTo-Json -Compress)
                return 0
            }

            if ([string]$state.pendingSha -ne $remoteMainSha -or [string]::IsNullOrWhiteSpace([string]$state.pendingSince)) {
                $state.pendingSha = $remoteMainSha
                $state.pendingSince = $nowIso
            }
            $pendingSince = [DateTimeOffset]::Parse([string]$state.pendingSince)
            $debounceElapsed = ($now - $pendingSince).TotalSeconds
            $debouncing = (-not $SkipDebounce) -and ($debounceElapsed -lt $debounceSeconds)
            if ($debouncing -and !$DryRun) {
                $state.lastResult = 'debouncing'
                Write-AtomicJson -Path $statePath -Value $state
                Write-Output (([pscustomobject]@{ status = 'debouncing'; pendingSha = $remoteMainSha; remainingSeconds = [Math]::Ceiling($debounceSeconds - $debounceElapsed) }) | ConvertTo-Json -Compress)
                return 0
            }

            $dirty = (Invoke-Git -GitExe $gitExe -RepoPath $sourceRoot -GitArgs @('status', '--porcelain')).Trim()
            $cleanWorktree = [string]::IsNullOrEmpty($dirty)
            $v33Ok = $false
            $v33Error = ''
            try {
                [void](Get-WaoLegacyMigrationArguments -ConfigurationPath (Join-Path $base 'production-build.private.json') -SourceRoot $sourceRoot)
                $v33Ok = $true
            } catch {
                $v33Error = Get-SafeErrorText $_.Exception.Message
            }
            $runtimeService = Get-Service -Name $runtimeServiceName -ErrorAction SilentlyContinue
            $runtimeRunning = ($null -ne $runtimeService -and $runtimeService.Status -eq 'Running')
            $freeDiskGb = Get-DriveFreeGb -TargetPath $runtimeRoot
            $diskOk = ($freeDiskGb -ge $minFreeDiskGb)
            $backupConfigured = (-not [string]::IsNullOrWhiteSpace($backupDir) -and -not [string]::IsNullOrWhiteSpace($mysqlBinDir) -and -not [string]::IsNullOrWhiteSpace($mysqlSecretsPath))
            $willBackup = ($migrationFiles.Count -gt 0 -and $backupConfigured)

            if ($DryRun) {
                $alertOnFailure = $false
                $state.lastResult = 'dry_run'
                Write-AtomicJson -Path $statePath -Value $state
                $summary = [ordered]@{
                    status = 'dry_run'
                    activeSha = $activeSha
                    remoteMainSha = $remoteMainSha
                    deployableCount = $deployableFiles.Count
                    deployableSample = @($deployableFiles | Select-Object -First 20)
                    migrationFiles = $migrationFiles
                    willBackup = $willBackup
                    inBackoff = $inBackoff
                    debouncing = $debouncing
                    gates = [ordered]@{
                        cleanWorktree = $cleanWorktree
                        v33Valid = $v33Ok
                        v33Error = $v33Error
                        runtimeRunning = $runtimeRunning
                        freeDiskGb = $freeDiskGb
                        diskOk = $diskOk
                    }
                }
                Write-Output ($summary | ConvertTo-Json -Depth 6 -Compress)
                return 0
            }

            if (!$cleanWorktree) { throw 'Source worktree is dirty; refusing auto-deploy' }
            if (!$v33Ok) { throw ("V33 compatibility check failed: " + $v33Error) }
            if (!$runtimeRunning) { throw ("Runtime service is not running: " + $runtimeServiceName) }
            if (!$diskOk) { throw ("Insufficient disk space on runtime drive: " + $freeDiskGb + " GB < " + $minFreeDiskGb + " GB") }

            [void](Invoke-Git -GitExe $gitExe -RepoPath $sourceRoot -GitArgs @('checkout', $gitBranch))
            [void](Invoke-Git -GitExe $gitExe -RepoPath $sourceRoot -GitArgs @('merge', '--ff-only', "$gitRemote/$gitBranch"))
            $headSha = (Invoke-Git -GitExe $gitExe -RepoPath $sourceRoot -GitArgs @('rev-parse', 'HEAD')).Trim()
            if ($headSha -ne $remoteMainSha) { throw 'Checked-out HEAD does not match remote main SHA' }

            $backupFile = $null
            if ($willBackup) {
                $backupFile = Invoke-PreMigrationBackup -BackupDir $backupDir -MysqlBinDir $mysqlBinDir -MysqlSecretsPath $mysqlSecretsPath -SourceRoot $sourceRoot -TargetSha $remoteMainSha -RetentionCount $backupRetentionCount
            }

            $deployScript = Join-Path $sourceRoot 'deploy/jenkins/windows-build-deploy.ps1'
            if (!(Test-Path -LiteralPath $deployScript -PathType Leaf)) {
                throw 'deploy/jenkins/windows-build-deploy.ps1 is missing'
            }
            & $deployScript -SourceRoot $sourceRoot -RuntimeRoot $runtimeRoot -DeployTimeoutMinutes $deployTimeoutMinutes
            if (!$? -or ($LASTEXITCODE -and $LASTEXITCODE -ne 0)) {
                throw 'windows-build-deploy.ps1 failed'
            }

            $updatedActive = Get-Content -LiteralPath $activeJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ([string](Get-Prop $updatedActive 'sha' '') -ne $remoteMainSha) {
                throw 'active.json SHA does not match deployed commit'
            }
            if (-not [string]::IsNullOrWhiteSpace($localReadyUrl) -and !(Test-EdgeReady -Url $localReadyUrl)) {
                throw 'Local gateway readiness verification failed'
            }
            if (-not [string]::IsNullOrWhiteSpace($publicReadyUrl) -and !(Test-EdgeReady -Url $publicReadyUrl)) {
                throw 'Public gateway readiness verification failed'
            }
            if (-not [string]::IsNullOrWhiteSpace($publicVersionUrl) -and !(Test-PublicVersion -Url $publicVersionUrl -ExpectedShortSha $remoteMainSha.Substring(0, 7))) {
                throw 'Public frontend version convergence failed'
            }

            $hadFailures = ([int]$state.consecutiveFailures -gt 0)
            $state.activeSha = $remoteMainSha
            $state.deployableDrift = $false
            $state.deployableDriftSince = $null
            $state.pendingSha = $null
            $state.pendingSince = $null
            $state.failedSha = $null
            $state.lastFailureAt = $null
            $state.consecutiveFailures = 0
            $state.lastError = $null
            $state.lastResult = 'succeeded'
            $state.lastDeployedAt = [DateTimeOffset]::UtcNow.ToString('o')
            $state.lastDeployedSha = $remoteMainSha
            Write-AtomicJson -Path $statePath -Value $state
            if ($hadFailures) {
                $deployBody = "已上线版本：" + (Format-ShortSha $remoteMainSha)
                if ($migrationFiles.Count -gt 0) {
                    $deployBody += "`n含数据库迁移：" + $migrationFiles.Count + " 项"
                }
                Write-OperationAlert -InboxDir $operationsInbox -Status 'RECOVERY' -Title '已恢复：WAO 自动部署成功' -Body $deployBody
            }
            Write-Output (([pscustomobject]@{ status = 'succeeded'; deployedSha = $remoteMainSha; migrations = $migrationFiles.Count; backupCreated = [bool]$backupFile }) | ConvertTo-Json -Compress)
            return 0
        } catch {
            $safeErr = Get-SafeErrorText $_.Exception.Message
            $state.lastResult = 'failed'
            $state.lastError = $safeErr
            if ($alertOnFailure) {
                $state.consecutiveFailures = [int]$state.consecutiveFailures + 1
                $state.lastFailureAt = [DateTimeOffset]::UtcNow.ToString('o')
                if (-not [string]::IsNullOrWhiteSpace($targetSha)) { $state.failedSha = $targetSha }
                $failBody = ("目标版本：{0}｜当前线上：{1}｜连续失败：{2} 次`n原因：{3}" -f (Format-ShortSha $targetSha), (Format-ShortSha ([string]$state.activeSha)), $state.consecutiveFailures, $safeErr)
                Write-OperationAlert -InboxDir $operationsInbox -Status 'FAILURE' -Title '异常：WAO 自动部署失败' -Body $failBody
            }
            Write-AtomicJson -Path $statePath -Value $state
            Write-Error $safeErr
            return 1
        }
    } finally {
        if ($null -ne $lockStream) { $lockStream.Dispose() }
    }
}

$exitCode = 0
do {
    $exitCode = Invoke-AutoDeployCycle -ConfigPath $ConfigPath -DryRun:$DryRun -SkipDebounce:$SkipDebounce
    if (!$RunOnce -and !$DryRun) {
        Start-Sleep -Seconds 300
    }
} while (!$RunOnce -and !$DryRun)
exit $exitCode
