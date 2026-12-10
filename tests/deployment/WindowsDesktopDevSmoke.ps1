$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$root = (Resolve-Path "$PSScriptRoot/../..").Path
$client = Join-Path $root 'wao-client'
$source = Join-Path $root 'wao-web/src/components/login/AuthDialog.vue'
$binary = Join-Path $client 'src-tauri/target/debug/wao-client.exe'
$stdout = Join-Path $env:RUNNER_TEMP 'desktop-dev.out.log'
$stderr = Join-Path $env:RUNNER_TEMP 'desktop-dev.err.log'
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--force-renderer-accessibility'
$original = [IO.File]::ReadAllText($source)
$label = '独立本地空间'
$marker = 'WAO desktop HMR smoke'
$before = ">$label</button>"
$after = ">$marker</button>"
if (!$original.Contains($before)) { throw 'Could not locate the login button' }

function Wait-ForButton([Diagnostics.Process]$App, [string]$Name, [int]$TimeoutMs) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $condition = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::NameProperty, $Name
    )
    while ($timer.ElapsedMilliseconds -lt $TimeoutMs) {
        $App.Refresh()
        if ($App.HasExited) { throw 'The desktop process exited during the smoke test' }
        if ($App.MainWindowHandle) {
            $window = [System.Windows.Automation.AutomationElement]::FromHandle($App.MainWindowHandle)
            if ($window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
                return $timer.ElapsedMilliseconds
            }
        }
        Start-Sleep -Milliseconds 100
    }
    throw "Did not see '$Name' in the Windows client after ${TimeoutMs}ms"
}

$launcher = Start-Process node -ArgumentList @('scripts/desktop.mjs', 'dev', '--exit-on-panic', '--', '--locked') `
    -WorkingDirectory $client -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
try {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (!$app -and $timer.Elapsed.TotalMinutes -lt 20 -and !$launcher.HasExited) {
        $app = Get-Process -Name wao-client -ErrorAction SilentlyContinue |
            Where-Object { $_.Path -eq $binary } | Select-Object -First 1
        if (!$app) { Start-Sleep -Seconds 1 }
    }
    if (!$app) { throw 'Could not start the Windows development client' }
    $null = Wait-ForButton $app $label 90000
    [IO.File]::WriteAllText($source, $original.Replace($before, $after))
    $elapsed = Wait-ForButton $app $marker 10000
    Write-Host "Windows WebView2 updated in ${elapsed}ms in the original PID $($app.Id)"
    [IO.File]::WriteAllText($source, $original)
    $null = Wait-ForButton $app $label 10000
} finally {
    [IO.File]::WriteAllText($source, $original)
    if (!$launcher.HasExited) { & taskkill.exe /PID $launcher.Id /T /F | Out-Null }
    Get-Content $stdout -Tail 35
    Get-Content $stderr -Tail 65
}
