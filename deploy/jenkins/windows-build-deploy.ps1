param([string]$SourceRoot=$env:WORKSPACE,[Parameter(Mandatory)][string]$RuntimeRoot,[switch]$StageOnly,[ValidateRange(1,60)][int]$DeployTimeoutMinutes=6)
$ErrorActionPreference='Stop'
$env:PSModulePath="$PSHOME/Modules;$env:ProgramFiles/WindowsPowerShell/Modules"
$runtimeRoot=[IO.Path]::GetFullPath($RuntimeRoot)
$base=Join-Path $runtimeRoot 'deploy/data/windows-server'
Import-Module (Join-Path $PSScriptRoot 'WindowsBuildInputs.psm1') -Force
$git="$runtimeRoot/work/tools/mingit/cmd/git.exe"
$lock=$null

function Run([string]$exe,[string[]]$arguments){
  & $exe @arguments
  if($LASTEXITCODE -ne 0){throw "Build command failed ($LASTEXITCODE): $exe"}
}

function Atomic($path,$value){
  $temp="$path.$([Guid]::NewGuid().ToString('N')).tmp"
  $value|ConvertTo-Json -Depth 20|Set-Content $temp -Encoding UTF8
  Move-Item $temp $path -Force
}

function Get-Prop($Object,[string]$Name,$Default=$null){
  if($null -eq $Object){return $Default}
  $prop=$Object.PSObject.Properties[$Name]
  if($null -eq $prop -or $null -eq $prop.Value){return $Default}
  return $prop.Value
}

function Get-Sha256Text([string]$Text){
  $bytes=[Text.Encoding]::UTF8.GetBytes($Text)
  $digest=[Security.Cryptography.SHA256]::Create()
  try{
    return ([BitConverter]::ToString($digest.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()
  }finally{
    $digest.Dispose()
  }
}

function Test-PreviousBackendReusable([string]$BaseDir,$Previous){
  $prevId=[string](Get-Prop $Previous 'id' '')
  $prevServerHash=[string](Get-Prop $Previous 'serverHash' '')
  $prevGatewayHash=[string](Get-Prop $Previous 'gatewayHash' '')
  if([string]::IsNullOrWhiteSpace($prevId) -or $prevServerHash -notmatch '^[0-9A-Fa-f]{64}$' -or $prevGatewayHash -notmatch '^[0-9A-Fa-f]{64}$'){
    return $false
  }
  $prevDir=Join-Path "$BaseDir/releases" $prevId
  $pairs=@(
    @{ file='server.jar'; expected=$prevServerHash },
    @{ file='gateway.jar'; expected=$prevGatewayHash }
  )
  foreach($pair in $pairs){
    $existing=Join-Path $prevDir $pair.file
    if(!(Test-Path -LiteralPath $existing -PathType Leaf)){return $false}
    if((Get-FileHash -LiteralPath $existing -Algorithm SHA256).Hash -ne $pair.expected){return $false}
  }
  return $true
}

function Get-VerifiedPreviousPrefixFiles([string]$BaseDir,$Previous,[string]$Prefix,[string[]]$RequiredFiles){
  $prevId=[string](Get-Prop $Previous 'id' '')
  $prevFiles=Get-Prop $Previous 'files' $null
  if([string]::IsNullOrWhiteSpace($prevId) -or $null -eq $prevFiles){return $null}
  $prevReleaseDir=Join-Path "$BaseDir/releases" $prevId
  if(!(Test-Path -LiteralPath $prevReleaseDir -PathType Container)){return $null}

  $verified=New-Object Collections.Generic.List[string]
  $verifiedSet=@{}
  foreach($prop in $prevFiles.PSObject.Properties){
    $relPath=[string]$prop.Name
    if(!$relPath.StartsWith($Prefix,[StringComparison]::OrdinalIgnoreCase)){continue}
    if($relPath.Contains('..') -or $relPath.StartsWith('/') -or $relPath.StartsWith('\')){return $null}
    $expectedHash=[string]$prop.Value
    if($expectedHash -notmatch '^[0-9A-Fa-f]{64}$'){return $null}
    $fullPath=Join-Path $prevReleaseDir ($relPath.Replace('/',[IO.Path]::DirectorySeparatorChar))
    if(!(Test-Path -LiteralPath $fullPath -PathType Leaf)){return $null}
    if((Get-FileHash -LiteralPath $fullPath -Algorithm SHA256).Hash -ne $expectedHash){return $null}
    $verified.Add($relPath)
    $verifiedSet[$relPath.ToLowerInvariant()]=$true
  }

  if($verified.Count -eq 0){return $null}
  foreach($required in $RequiredFiles){
    if(!$verifiedSet.ContainsKey($required.ToLowerInvariant())){return $null}
  }
  return ,@($verified.ToArray())
}

function Copy-VerifiedRelativeFiles([string]$SourceReleaseDir,[string]$TargetReleaseDir,[string[]]$RelativePaths){
  foreach($relPath in $RelativePaths){
    $osRel=$relPath.Replace('/',[IO.Path]::DirectorySeparatorChar)
    $src=Join-Path $SourceReleaseDir $osRel
    $dst=Join-Path $TargetReleaseDir $osRel
    $dstDir=Split-Path -Parent $dst
    if($dstDir -and !(Test-Path -LiteralPath $dstDir)){
      New-Item -ItemType Directory -Path $dstDir -Force|Out-Null
    }
    Copy-Item -LiteralPath $src -Destination $dst -Force
  }
}

function Get-ComponentLockHash([string]$ComponentDir,[string]$ComponentName){
  $lockPath=Join-Path $ComponentDir 'package-lock.json'
  if(!(Test-Path -LiteralPath $lockPath -PathType Leaf)){throw "Missing package-lock.json in $ComponentName"}
  $lockSha=(Get-FileHash -LiteralPath $lockPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if($ComponentName -eq 'wao-web'){
    $patchPath=Join-Path $ComponentDir 'scripts/patch-excalidraw-text.mjs'
    if(!(Test-Path -LiteralPath $patchPath -PathType Leaf)){throw 'Missing scripts/patch-excalidraw-text.mjs in wao-web'}
    $patchSha=(Get-FileHash -LiteralPath $patchPath -Algorithm SHA256).Hash.ToLowerInvariant()
    return Get-Sha256Text ($lockSha + "`n" + $patchSha)
  }
  return $lockSha
}

function Ensure-NodeModules([string]$ComponentDir,[string]$ComponentName,[string]$NodeRoot,[string]$NpmCacheDir){
  $expectedHash=Get-ComponentLockHash -ComponentDir $ComponentDir -ComponentName $ComponentName
  $nodeModulesDir=Join-Path $ComponentDir 'node_modules'
  $stampPath=Join-Path $nodeModulesDir '.wao-lock-sha256'
  $cacheHit=$false
  if((Test-Path -LiteralPath $nodeModulesDir -PathType Container) -and (Test-Path -LiteralPath $stampPath -PathType Leaf)){
    $cachedHash=(Get-Content -LiteralPath $stampPath -Raw -Encoding UTF8).Trim()
    if($cachedHash -eq $expectedHash){$cacheHit=$true}
  }
  if($cacheHit){
    Write-Host "[$ComponentName] Reusing cached node_modules (lockfile hash matched)"
    if($ComponentName -eq 'wao-web'){
      Run "$NodeRoot/node.exe" @('scripts/patch-excalidraw-text.mjs')
    }
    return
  }
  Write-Host "[$ComponentName] Installing dependencies via npm ci (cache miss)"
  Run "$NodeRoot/npm.cmd" @('ci','--prefer-offline','--registry=https://registry.npmmirror.com',"--cache=$NpmCacheDir",'--no-audit','--no-fund')
  [IO.File]::WriteAllText($stampPath,$expectedHash,(New-Object Text.UTF8Encoding($false)))
}

function Get-MergedVitestArguments([string]$PackageJsonPath){
  $pkg=Get-Content -LiteralPath $PackageJsonPath -Raw -Encoding UTF8|ConvertFrom-Json
  $scriptsObj=Get-Prop $pkg 'scripts' $null
  if($null -eq $scriptsObj){throw 'Missing scripts section in wao-web/package.json'}
  $specs=New-Object Collections.Generic.List[string]
  $specSeen=@{}
  $flags=New-Object Collections.Generic.List[string]
  $flagSeen=@{}
  foreach($scriptName in @('test:stability','test:resources','test:task-experience')){
    $cmd=[string](Get-Prop $scriptsObj $scriptName '')
    if([string]::IsNullOrWhiteSpace($cmd)){throw "Missing npm script in wao-web/package.json: $scriptName"}
    $tokens=@($cmd.Trim() -split '\s+')
    if($tokens.Count -lt 3 -or $tokens[0] -ne 'vitest' -or $tokens[1] -ne 'run'){
      throw "Unexpected vitest script format for ${scriptName}: $cmd"
    }
    for($i=2;$i -lt $tokens.Count;$i++){
      $tok=$tokens[$i]
      if($tok.StartsWith('-')){
        if(!$flagSeen.ContainsKey($tok)){
          $flagSeen[$tok]=$true
          $flags.Add($tok)
        }
      }else{
        if(!$specSeen.ContainsKey($tok)){
          $specSeen[$tok]=$true
          $specs.Add($tok)
        }
      }
    }
  }
  if($specs.Count -eq 0){throw 'No vitest spec files resolved from wao-web/package.json'}
  $result=New-Object Collections.Generic.List[string]
  $result.Add('node_modules/vitest/vitest.mjs')
  $result.Add('run')
  foreach($s in $specs){$result.Add($s)}
  foreach($f in $flags){$result.Add($f)}
  return ,@($result.ToArray())
}

function Format-ProcessArguments([string[]]$Arguments){
  $quoted=@()
  foreach($arg in $Arguments){
    if($arg -match '[\s"]'){
      $escaped=$arg.Replace('"','\"')
      $quoted+=('"' + $escaped + '"')
    }else{
      $quoted+=$arg
    }
  }
  return ($quoted -join ' ')
}

function Invoke-ParallelNodeTasks([string]$WorkingDirectory,[string]$NodeExe,[hashtable[]]$Tasks){
  $logDir=Join-Path ([IO.Path]::GetTempPath()) ('wao-web-gates-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $logDir -Force|Out-Null
  $running=@()
  try{
    foreach($task in $Tasks){
      $stdout=Join-Path $logDir ($task.name + '.stdout.log')
      $stderr=Join-Path $logDir ($task.name + '.stderr.log')
      $argString=Format-ProcessArguments $task.args
      $sw=[Diagnostics.Stopwatch]::StartNew()
      $proc=Start-Process -FilePath $NodeExe -ArgumentList $argString -WorkingDirectory $WorkingDirectory -NoNewWindow -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
      # Access Handle before WaitForExit so PowerShell 5.1 always populates ExitCode.
      [void]$proc.Handle
      $running+=@{ name=$task.name; proc=$proc; stdout=$stdout; stderr=$stderr; timer=$sw }
    }
    $failures=@()
    foreach($item in $running){
      $item.proc.WaitForExit()
      $item.timer.Stop()
      $code=$item.proc.ExitCode
      $elapsed=[Math]::Round($item.timer.Elapsed.TotalSeconds,1)
      if($null -eq $code -or $code -ne 0){
        $failures+=$item
        Write-Host ("[wao-web] Gate FAILED: {0} (exit={1}, {2}s)" -f $item.name,$code,$elapsed)
        if(Test-Path -LiteralPath $item.stdout -PathType Leaf){
          $outText=Get-Content -LiteralPath $item.stdout -Raw -ErrorAction SilentlyContinue
          if(-not [string]::IsNullOrWhiteSpace($outText)){Write-Host ("--- {0} stdout ---`n{1}" -f $item.name,$outText)}
        }
        if(Test-Path -LiteralPath $item.stderr -PathType Leaf){
          $errText=Get-Content -LiteralPath $item.stderr -Raw -ErrorAction SilentlyContinue
          if(-not [string]::IsNullOrWhiteSpace($errText)){Write-Host ("--- {0} stderr ---`n{1}" -f $item.name,$errText)}
        }
      }else{
        Write-Host ("[wao-web] Gate passed: {0} ({1}s)" -f $item.name,$elapsed)
      }
    }
    if($failures.Count -gt 0){
      $names=($failures | ForEach-Object { $_.name + '(' + $_.proc.ExitCode + ')' }) -join ', '
      throw "wao-web parallel gate failed: $names"
    }
  }finally{
    foreach($item in $running){
      try{
        if($null -ne $item.proc -and !$item.proc.HasExited){$item.proc.Kill()}
      }catch{}
      try{if($null -ne $item.proc){$item.proc.Dispose()}}catch{}
    }
    if(Test-Path -LiteralPath $logDir){
      Remove-Item -LiteralPath $logDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

try {
  $totalTimer=[Diagnostics.Stopwatch]::StartNew()
  $lock=[IO.File]::Open("$base/deploy.lock",'OpenOrCreate','ReadWrite','None')
  if(!$SourceRoot -or !(Test-Path "$SourceRoot/.git")){throw 'A full, independent Git checkout is required'}
  $SourceRoot=[IO.Path]::GetFullPath($SourceRoot)
  if($SourceRoot -eq $runtimeRoot){throw 'The snapshot and private runtime directory cannot be used as the SCM workspace'}
  Set-Location $SourceRoot
  $sha=(& $git rev-parse HEAD).Trim();if($LASTEXITCODE -ne 0 -or $sha -notmatch '^[a-f0-9]{40}$'){throw 'Invalid Git commit'}
  if($env:GIT_COMMIT -and $env:GIT_COMMIT -ne $sha){throw 'Jenkins checkout SHA mismatch'}
  Run $git @('diff','--exit-code','HEAD','--')
  $env:JAVA_HOME="$runtimeRoot/work/tools/jdk-17.0.20.1+1"
  $nodeRoot="$runtimeRoot/work/tools/node-v24.21.0-win-x64"
  $npmCacheDir="$runtimeRoot/work/npm-cache"
  $env:Path="$env:JAVA_HOME/bin;$nodeRoot;$runtimeRoot/work/tools/mingit/cmd;$env:Path"
  $env:UV_THREADPOOL_SIZE='4';$env:WAO_GIT_SHA=$sha;$env:WAO_VUE_DEVTOOLS='false'
  Remove-Item Env:WAO_GIT_HISTORY -ErrorAction SilentlyContinue
  $previous=Get-Content "$base/active.json" -Raw|ConvertFrom-Json
  $commitMap=Join-Path $base 'open-source-commit-map.private'
  $changeBase=Resolve-WaoReleaseBase $git $SourceRoot $previous.sha $commitMap
  $env:WAO_CHANGE_BASE=$changeBase
  $legacyArgument=Get-WaoLegacyMigrationArguments (Join-Path $base 'production-build.private.json') $SourceRoot

  $backendChanges=@(& $git diff --name-only $changeBase $sha -- wao-server wao-gateway pom.xml deploy/ai-runner/wao-ai-runner.py | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  if($LASTEXITCODE -ne 0){throw 'Backend change planning failed'}
  $backendChanged=$backendChanges.Count -gt 0
  if(!$backendChanged){
    if(!(Test-PreviousBackendReusable -BaseDir $base -Previous $previous)){
      Write-Host 'Previous backend artifacts missing or hash mismatch; falling back to full backend build'
      $backendChanged=$true
    }
  }
  $backendSha=if($backendChanged){$sha}elseif(Get-Prop $previous 'backendSha' ''){[string](Get-Prop $previous 'backendSha' '')}else{[string](Get-Prop $previous 'sha' '')}

  $gameChanges=@(& $git diff --name-only $changeBase $sha -- wao-game | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  if($LASTEXITCODE -ne 0){throw 'Game change planning failed'}
  $gameChanged=$gameChanges.Count -gt 0
  $verifiedGameFiles=$null
  $requiredGameFiles=@('games/dino/index.html','games/rift/index.html','games/starfield/index.html','games/beasts/index.html','games/camp/index.html')
  if(!$gameChanged){
    $verifiedGameFiles=Get-VerifiedPreviousPrefixFiles -BaseDir $base -Previous $previous -Prefix 'games/' -RequiredFiles $requiredGameFiles
    if($null -eq $verifiedGameFiles -or $verifiedGameFiles.Count -eq 0){
      Write-Host 'Previous game artifacts missing, empty or hash mismatch; falling back to full wao-game build'
      $gameChanged=$true
    }
  }

  $webChanges=@(& $git diff --name-only $changeBase $sha -- wao-web | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  if($LASTEXITCODE -ne 0){throw 'Web change planning failed'}
  $webChanged=$webChanges.Count -gt 0
  $verifiedWebFiles=$null
  $requiredWebFiles=@('web/index.html','web/edge-bootstrap.js')
  if(!$webChanged){
    $verifiedWebFiles=Get-VerifiedPreviousPrefixFiles -BaseDir $base -Previous $previous -Prefix 'web/' -RequiredFiles $requiredWebFiles
    if($null -eq $verifiedWebFiles -or $verifiedWebFiles.Count -eq 0){
      Write-Host 'Previous web artifacts missing, empty or hash mismatch; falling back to full wao-web build'
      $webChanged=$true
    }
  }

  $backendPlan=if($backendChanged){'rebuild'}else{'reuse'}
  $gamePlan=if($gameChanged){'rebuild'}else{'reuse'}
  $webPlan=if($webChanged){'rebuild'}else{'reuse'}
  Write-Host ("Testing and building Git commit {0} (backend={1}, game={2}, web={3})" -f $sha,$backendPlan,$gamePlan,$webPlan)

  $backendTimer=[Diagnostics.Stopwatch]::StartNew()
  $backendMode=if($backendChanged){'rebuilt'}else{'reused'}
  if($backendChanged){
    Run "$runtimeRoot/work/tools/apache-maven-3.9.9/bin/mvn.cmd" @('-s',"$runtimeRoot/work/maven-settings.xml",'-B','-pl','wao-server,wao-gateway','-am',$legacyArgument,'clean','verify')
  }else{
    Write-Host 'Backend unchanged and previous jars verified; skipping mvn clean verify'
  }
  $backendTimer.Stop()

  $gameTimer=[Diagnostics.Stopwatch]::StartNew()
  $gameMode=if($gameChanged){'rebuilt'}else{'reused'}
  if($gameChanged){
    $gameDir="$SourceRoot/wao-game"
    Set-Location $gameDir
    Ensure-NodeModules -ComponentDir $gameDir -ComponentName 'wao-game' -NodeRoot $nodeRoot -NpmCacheDir $npmCacheDir
    foreach($game in @('dino','rift','starfield','beasts','camp')){
      Run "$nodeRoot/npm.cmd" @('run',"build:$game")
    }
  }else{
    Write-Host 'wao-game unchanged and previous game artifacts verified; skipping npm ci and game builds'
  }
  $gameTimer.Stop()

  $webTimer=[Diagnostics.Stopwatch]::StartNew()
  $webMode=if($webChanged){'rebuilt'}else{'reused'}
  if($webChanged){
    $webDir="$SourceRoot/wao-web"
    Set-Location $webDir
    Ensure-NodeModules -ComponentDir $webDir -ComponentName 'wao-web' -NodeRoot $nodeRoot -NpmCacheDir $npmCacheDir
    $vitestArgs=Get-MergedVitestArguments (Join-Path $webDir 'package.json')
    $webTasks=@(
      @{ name='type-check'; args=@('node_modules/vue-tsc/bin/vue-tsc.js','--build') },
      @{ name='vitest'; args=$vitestArgs },
      @{ name='vite-build'; args=@('node_modules/vite/bin/vite.js','build') }
    )
    Invoke-ParallelNodeTasks -WorkingDirectory $webDir -NodeExe "$nodeRoot/node.exe" -Tasks $webTasks
  }else{
    Write-Host 'wao-web unchanged and previous web artifacts verified; skipping install, tests and build'
  }
  $webTimer.Stop()

  Set-Location $SourceRoot
  if((& $git rev-parse HEAD).Trim() -ne $sha){throw 'Source commit changed during build'}
  if($backendChanged){
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive=[IO.Compression.ZipFile]::OpenRead("$SourceRoot/wao-server/target/wao-server-0.1.0-SNAPSHOT.jar")
    try {
      $entry=$archive.GetEntry('BOOT-INF/classes/db/migration/V33__task_completed_at_and_webhook_switch.sql')
      if(!$entry){throw 'Packaged legacy migration is missing'}
      $stream=$entry.Open();$digest=[Security.Cryptography.SHA256]::Create()
      try{$packagedHash=([BitConverter]::ToString($digest.ComputeHash($stream))).Replace('-','')}finally{$digest.Dispose();$stream.Dispose()}
      $protected=Get-Content (Join-Path $base 'production-build.private.json') -Raw|ConvertFrom-Json
      if($packagedHash -ne $protected.legacyMigrationSha256){throw 'Packaged migration checksum changed; deployment is blocked'}
    } finally {$archive.Dispose()}
  }

  $id=$sha+'-'+[DateTime]::UtcNow.ToString('yyyyMMddHHmmssfff')
  $release="$base/releases/$id"
  if(Test-Path $release){throw 'Immutable release already exists'}
  New-Item -ItemType Directory -Path "$release/web","$release/games"|Out-Null
  $prevReleaseDir="$base/releases/$($previous.id)"

  if($backendChanged){
    Copy-Item "$SourceRoot/wao-server/target/wao-server-0.1.0-SNAPSHOT.jar" "$release/server.jar"
    Copy-Item "$SourceRoot/wao-gateway/target/wao-gateway-0.1.0-SNAPSHOT.jar" "$release/gateway.jar"
  }else{
    foreach($name in @('server','gateway')){
      $existing="$prevReleaseDir/$name.jar"
      if((Get-FileHash $existing -Algorithm SHA256).Hash -ne $previous.($name+'Hash')){throw 'Previous backend artifact checksum mismatch'}
      Copy-Item $existing "$release/$name.jar"
    }
    Write-Host 'Static-only changes: reuse verified backend artifacts and keep backend processes running'
  }

  $desktopConfigs = 'wao-client/src-tauri'
  New-Item -ItemType Directory -Path "$release/$desktopConfigs" | Out-Null
  foreach ($name in @('tauri.conf.json', 'tauri.macos.conf.json', 'tauri.windows.conf.json')) {
    Copy-Item -LiteralPath "$SourceRoot/$desktopConfigs/$name" -Destination "$release/$desktopConfigs/$name" -ErrorAction Stop
  }

  if($webChanged){
    Copy-Item "$SourceRoot/wao-web/dist/*" "$release/web" -Recurse
  }else{
    Copy-VerifiedRelativeFiles -SourceReleaseDir $prevReleaseDir -TargetReleaseDir $release -RelativePaths $verifiedWebFiles
  }

  if($gameChanged){
    Copy-Item "$SourceRoot/wao-game/dist/*" "$release/games" -Recurse
  }else{
    Copy-VerifiedRelativeFiles -SourceReleaseDir $prevReleaseDir -TargetReleaseDir $release -RelativePaths $verifiedGameFiles
  }

  foreach($file in @('server.jar','gateway.jar','web/index.html','web/edge-bootstrap.js','games/dino/index.html','games/rift/index.html','games/starfield/index.html','games/beasts/index.html','games/camp/index.html')){if(!(Test-Path "$release/$file")){throw "Missing artifact: $file"}}
  $hashes=@{}
  Get-ChildItem $release -File -Recurse|ForEach-Object {$relative=$_.FullName.Substring([IO.Path]::GetFullPath($release).Length+1).Replace('\','/');$hashes[$relative]=(Get-FileHash $_.FullName -Algorithm SHA256).Hash}
  $manifest=@{id=$id;sha=$sha;created=[DateTime]::UtcNow.ToString('o');serverHash=$hashes['server.jar'];gatewayHash=$hashes['gateway.jar'];files=$hashes;javaTests='passed';source='GitHub main';buildNumber=$env:BUILD_NUMBER;backendSha=$backendSha;backendChanged=$backendChanged}
  Atomic "$release/manifest.json" $manifest

  $backendSec=[Math]::Round($backendTimer.Elapsed.TotalSeconds,1)
  $gameSec=[Math]::Round($gameTimer.Elapsed.TotalSeconds,1)
  $webSec=[Math]::Round($webTimer.Elapsed.TotalSeconds,1)
  $buildTotalSec=[Math]::Round($totalTimer.Elapsed.TotalSeconds,1)
  Write-Host ("Stage timing summary: backend={0} ({1}s), game={2} ({3}s), web={4} ({5}s), total={6}s" -f $backendMode,$backendSec,$gameMode,$gameSec,$webMode,$webSec,$buildTotalSec)

  if($StageOnly){Atomic "$base/staged.json" $manifest;Write-Host "Staged $id";exit 0}
  Atomic "$base/queue/request.json" $manifest
  Write-Host "Waiting for verified deployment: $id"
  $deadline=(Get-Date).AddMinutes($DeployTimeoutMinutes)
  do {
    Start-Sleep -Seconds 2
    if(Test-Path "$base/queue/result.json"){
      $result=Get-Content "$base/queue/result.json" -Raw|ConvertFrom-Json
      if($result.id -eq $id){
        if($result.status -ne 'SUCCESS'){throw ('Deployment failed: '+$result.message)}
        $totalTimer.Stop()
        Write-Host ("SUCCESS: deployed Git SHA {0} (total={1}s)" -f $sha,[Math]::Round($totalTimer.Elapsed.TotalSeconds,1))
        exit 0
      }
    }
  }while((Get-Date) -lt $deadline)
  throw 'Deployment confirmation timed out'
}finally{if($lock){$lock.Dispose()}}
