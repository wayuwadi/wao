#!/usr/bin/env python3
"""Static lexical, contract, and PowerShell 5.1 behavioral tests for Windows2 auto-deploy scripts."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
AUTODEPLOY = ROOT / 'deploy/scripts/watch-windows-main-autodeploy.ps1'
INSTALLER = ROOT / 'deploy/scripts/install-windows-main-autodeploy-task.ps1'
OPERATIONS = ROOT / 'deploy/scripts/watch-windows-operations.ps1'
BUILD_DEPLOY = ROOT / 'deploy/jenkins/windows-build-deploy.ps1'
EXAMPLE_CONFIG = ROOT / 'deploy/scripts/windows-main-autodeploy.config.example.json'
WAO_WEB_PACKAGE = ROOT / 'wao-web/package.json'


def find_windows_powershell():
    if os.name != 'nt':
        return None
    system_ps = Path(os.environ.get('WINDIR', r'C:\Windows')) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
    if system_ps.is_file():
        return str(system_ps)
    return shutil.which('powershell.exe')


def scan_powershell(text):
    """Strip comments/strings/here-strings, track bracket balance, and collect bare code."""
    i = 0
    n = len(text)
    stack = []
    code_chars = []
    pairs = {')': '(', '}': '{', ']': '['}
    line = 1
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ''
        if ch == '\n':
            line += 1
            code_chars.append(ch)
            i += 1
            continue
        # Block comment <# ... #>
        if ch == '<' and nxt == '#':
            end = text.find('#>', i + 2)
            if end == -1:
                raise AssertionError(f'Unclosed block comment starting at line {line}')
            line += text[i:end + 2].count('\n')
            i = end + 2
            code_chars.append(' ')
            continue
        # Line comment # ...
        if ch == '#':
            end = text.find('\n', i)
            if end == -1:
                break
            i = end
            continue
        # Single-quoted here-string @' ... '@
        if ch == '@' and nxt == "'" and (i + 2 < n and text[i + 2] in '\r\n'):
            match = re.search(r"(?m)^'@", text[i + 2:])
            if not match:
                raise AssertionError(f'Unclosed single-quoted here-string at line {line}')
            end = i + 2 + match.end()
            line += text[i:end].count('\n')
            i = end
            code_chars.append('""')
            continue
        # Double-quoted here-string @" ... "@
        if ch == '@' and nxt == '"' and (i + 2 < n and text[i + 2] in '\r\n'):
            match = re.search(r'(?m)^"@', text[i + 2:])
            if not match:
                raise AssertionError(f'Unclosed double-quoted here-string at line {line}')
            end = i + 2 + match.end()
            line += text[i:end].count('\n')
            i = end
            code_chars.append('""')
            continue
        # Single-quoted string ('' escapes ')
        if ch == "'":
            i += 1
            while i < n:
                if text[i] == '\n':
                    line += 1
                if text[i] == "'":
                    if i + 1 < n and text[i + 1] == "'":
                        i += 2
                        continue
                    i += 1
                    break
                i += 1
            else:
                raise AssertionError(f'Unclosed single-quoted string near line {line}')
            code_chars.append("''")
            continue
        # Double-quoted string (` escapes next char; "" escapes ")
        if ch == '"':
            i += 1
            while i < n:
                if text[i] == '\n':
                    line += 1
                if text[i] == '`':
                    if i + 1 < n and text[i + 1] == '\n':
                        line += 1
                    i += 2
                    continue
                if text[i] == '"':
                    if i + 1 < n and text[i + 1] == '"':
                        i += 2
                        continue
                    i += 1
                    break
                i += 1
            else:
                raise AssertionError(f'Unclosed double-quoted string near line {line}')
            code_chars.append('""')
            continue
        if ch in '({[':
            stack.append((ch, line))
        elif ch in ')}]':
            if not stack or stack[-1][0] != pairs[ch]:
                raise AssertionError(f'Unmatched {ch!r} at line {line}; stack={stack}')
            stack.pop()
        code_chars.append(ch)
        i += 1
    if stack:
        raise AssertionError(f'Unclosed delimiters: {stack}')
    return ''.join(code_chars)


class WindowsAutodeployScriptsTest(unittest.TestCase):
    def read_utf8(self, path):
        return path.read_text(encoding='utf-8-sig')

    def test_all_ps1_files_are_valid_utf8_balanced_and_ps51_compatible(self):
        for path in (AUTODEPLOY, INSTALLER, OPERATIONS, BUILD_DEPLOY):
            with self.subTest(script=path.name):
                content = self.read_utf8(path)
                bare = scan_powershell(content)
                for forbidden in ('??=', '??', '&&', '||', '-AsHashtable'):
                    self.assertNotIn(forbidden, bare, f'{path.name} uses PS7-only token {forbidden}')
                self.assertIsNone(
                    re.search(r'(?<!\$)\?\s+[^=\r\n]+\s+:', bare),
                    f'{path.name} must not use PS7 ternary ? : syntax',
                )
                self.assertIsNone(
                    re.search(r'https://(?:open\.)?(?:feishu\.cn|larksuite\.com)/open-apis/bot/v2/hook/[0-9a-fA-F-]{36}', content),
                    f'{path.name} must not contain Feishu webhook credentials',
                )
                self.assertNotIn('BEGIN PRIVATE KEY', content)

    def test_example_config_is_valid_json_without_secrets(self):
        raw = self.read_utf8(EXAMPLE_CONFIG)
        cfg = json.loads(raw)
        for key in (
            'sourceRoot', 'runtimeRoot', 'gitRemote', 'gitBranch', 'gitProxy',
            'runtimeServiceName', 'debounceSeconds', 'failureBackoffMinutes',
            'deployTimeoutMinutes', 'minFreeDiskGb', 'operationsInbox',
            'backupDir', 'mysqlBinDir', 'mysqlSecretsPath', 'backupRetentionCount',
            'localReadyUrl', 'publicReadyUrl', 'publicVersionUrl', 'deployablePaths',
        ):
            self.assertIn(key, cfg)
        self.assertEqual('', cfg['gitProxy'])
        self.assertEqual(20, cfg['debounceSeconds'])
        self.assertIn('deploy/ai-runner/', cfg['deployablePaths'])
        self.assertNotIn('open.feishu.cn', raw)
        self.assertNotIn('password', raw.lower())
        self.assertNotIn('token', raw.lower())

    def test_autodeploy_daemon_contracts(self):
        text = self.read_utf8(AUTODEPLOY)
        for required in (
            '[switch]$RunOnce',
            '[switch]$DryRun',
            '[switch]$SkipDebounce',
            "Get-Prop $config 'debounceSeconds' 20",
            '(-not $SkipDebounce) -and ($debounceElapsed -lt $debounceSeconds)',
            '-SkipDebounce:$SkipDebounce',
            'autodeploy.lock',
            'autodeploy-state.json',
            "'http.proxy=' + $GitProxy",
            "'https.proxy=' + $GitProxy",
            'Env:MYSQL_PWD',
            'deployableDriftSince',
            'failureBackoffMinutes',
            'debounceSeconds',
            'minFreeDiskGb',
            'backupRetentionCount',
            'production-build.private.json',
            'windows-build-deploy.ps1',
            '-DeployTimeoutMinutes $deployTimeoutMinutes',
            'Write-OperationAlert',
            'RECOVERY',
            'FAILURE',
        ):
            self.assertIn(required, text)
        self.assertNotIn("Get-Prop $config 'debounceSeconds' 120", text)
        # Ensure daemon never sets global HTTP_PROXY / HTTPS_PROXY env vars.
        self.assertNotRegex(text, r'\$env:HTTP_PROXY\s*=')
        self.assertNotRegex(text, r'\$env:HTTPS_PROXY\s*=')
        self.assertIn('Format-ShortSha', text)
        self.assertNotIn('迁移数：', text)

    def test_installer_registers_non_interactive_task(self):
        text = self.read_utf8(INSTALLER)
        for required in (
            "TaskName = 'WAO-Main-AutoDeploy'",
            '[ValidateRange(1,60)][int]$IntervalMinutes = 2',
            'NT AUTHORITY\\SYSTEM',
            '-LogonType ServiceAccount',
            '-LogonType S4U',
            '-RunOnce',
            '-AtStartup',
            'MultipleInstances IgnoreNew',
        ):
            self.assertIn(required, text)
        self.assertNotIn('$IntervalMinutes = 5', text)
        self.assertNotIn('-LogonType Interactive', text)

    def test_operations_monitor_contracts(self):
        text = self.read_utf8(OPERATIONS)
        for required in (
            'Resolve-WaoQueueDirectory',
            "deploy/data/windows-server/queue",
            "Join-Path $RuntimeRoot 'queue'",
            "-Method $httpMethod",
            "if ($httpMethod -eq 'HEAD') { return $true }",
            "not [string]::IsNullOrWhiteSpace($jenkinsAccessPath) -and -not [string]::IsNullOrWhiteSpace($jenkinsJobUrl)",
            'autodeployStatePath',
            'driftAlertMinutes',
            'autodeployStaleMinutes',
            'autoRestartServices',
            'autoRestartCooldownMinutes',
            'Test-ForbiddenDatabaseServiceName',
            '(?i)(mysql|mariadb|db)',
            'lastRestarts',
            'self-heal.events.jsonl',
            'Format-ShortSha',
        ):
            self.assertIn(required, text)
        self.assertNotIn('监控不会强制重启数据库或覆盖部署', text)

    def test_windows_build_deploy_hardening_contracts(self):
        text = self.read_utf8(BUILD_DEPLOY)
        self.assertIn('[ValidateRange(1,60)][int]$DeployTimeoutMinutes=6', text)
        self.assertIn('deploy/ai-runner/wao-ai-runner.py', text)
        self.assertIn('AddMinutes($DeployTimeoutMinutes)', text)
        self.assertNotIn('AddMinutes(6)', text)

    def test_windows_build_deploy_incremental_reuse_and_fallback_contracts(self):
        text = self.read_utf8(BUILD_DEPLOY)
        for required in (
            'function Test-PreviousBackendReusable',
            'function Get-VerifiedPreviousPrefixFiles',
            'function Copy-VerifiedRelativeFiles',
            '$prevFiles.PSObject.Properties',
            'if($verified.Count -eq 0){return $null}',
            '-- wao-server wao-gateway pom.xml deploy/ai-runner/wao-ai-runner.py',
            '-- wao-game',
            '-- wao-web',
            "-Prefix 'games/'",
            "-Prefix 'web/'",
            'skipping mvn clean verify',
            'skipping npm ci and game builds',
            'skipping install, tests and build',
            'falling back to full backend build',
            'falling back to full wao-game build',
            'falling back to full wao-web build',
            "javaTests='passed'",
            "source='GitHub main'",
            'backendSha=$backendSha',
            'backendChanged=$backendChanged',
            'V33__task_completed_at_and_webhook_switch.sql',
        ):
            self.assertIn(required, text)

    def test_windows_build_deploy_lockfile_cache_contracts(self):
        text = self.read_utf8(BUILD_DEPLOY)
        for required in (
            'function Get-ComponentLockHash',
            'function Ensure-NodeModules',
            'package-lock.json',
            'scripts/patch-excalidraw-text.mjs',
            '.wao-lock-sha256',
            "'--prefer-offline'",
            "'--registry=https://registry.npmmirror.com'",
            '"--cache=$NpmCacheDir"',
            "'--no-audit'",
            "'--no-fund'",
        ):
            self.assertIn(required, text)

    def test_windows_build_deploy_parallel_web_gate_and_timing_contracts(self):
        text = self.read_utf8(BUILD_DEPLOY)
        for required in (
            "$env:UV_THREADPOOL_SIZE='4'",
            'function Get-MergedVitestArguments',
            'function Invoke-ParallelNodeTasks',
            "@('test:stability','test:resources','test:task-experience')",
            'node_modules/vitest/vitest.mjs',
            'node_modules/vue-tsc/bin/vue-tsc.js',
            'node_modules/vite/bin/vite.js',
            'Start-Process',
            '-RedirectStandardOutput',
            '-RedirectStandardError',
            '[void]$proc.Handle',
            '$item.proc.WaitForExit()',
            'wao-web parallel gate failed:',
            'Stage timing summary: backend={0} ({1}s), game={2} ({3}s), web={4} ({5}s), total={6}s',
            "if($backendChanged){'rebuilt'}else{'reused'}",
            "if($gameChanged){'rebuilt'}else{'reused'}",
            "if($webChanged){'rebuilt'}else{'reused'}",
        ):
            self.assertIn(required, text)

        pkg = json.loads(self.read_utf8(WAO_WEB_PACKAGE))
        scripts = pkg['scripts']
        for name in ('test:stability', 'test:resources', 'test:task-experience'):
            self.assertIn(name, scripts)
            self.assertTrue(scripts[name].startswith('vitest run '), f'{name} must start with vitest run')

    def test_powershell_51_ast_parse_on_windows(self):
        ps = find_windows_powershell()
        if not ps:
            self.skipTest('Windows PowerShell 5.1 not available on this platform')
        scripts = [str(BUILD_DEPLOY), str(AUTODEPLOY), str(INSTALLER)]
        ps_code = (
            "$ErrorActionPreference='Stop'; "
            "$files = @(" + ",".join(f"'{p}'" for p in scripts) + "); "
            "foreach ($f in $files) { "
            "  $tokens = $null; $errors = $null; "
            "  [void][System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$tokens, [ref]$errors); "
            "  if ($errors -and $errors.Count -gt 0) { "
            "    $msg = ($errors | ForEach-Object { $_.ToString() }) -join '; '; "
            "    throw ('Parse error in ' + $f + ': ' + $msg) "
            "  } "
            "}"
        )
        proc = subprocess.run([ps, '-NoProfile', '-Command', ps_code], capture_output=True, text=True)
        self.assertEqual(proc.returncode, 0, f'AST parse failed:\nSTDOUT: {proc.stdout}\nSTDERR: {proc.stderr}')

    def test_windows_build_deploy_helpers_behavioral_on_windows(self):
        ps = find_windows_powershell()
        if not ps:
            self.skipTest('Windows PowerShell 5.1 not available on this platform')

        text = self.read_utf8(BUILD_DEPLOY)
        # Extract helper function definitions before the main try block.
        marker = '\ntry {'
        idx = text.find(marker)
        self.assertGreater(idx, 0, 'Expected main try block in windows-build-deploy.ps1')
        helpers_start = text.find('function Get-Prop(')
        self.assertGreater(helpers_start, 0)
        helpers_code = text[helpers_start:idx]

        pkg = json.loads(self.read_utf8(WAO_WEB_PACKAGE))
        expected_specs = []
        for name in ('test:stability', 'test:resources', 'test:task-experience'):
            for tok in pkg['scripts'][name].split()[2:]:
                if not tok.startswith('-') and tok not in expected_specs:
                    expected_specs.append(tok)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            helpers_file = tmp_path / 'helpers.ps1'
            helpers_file.write_text(helpers_code, encoding='utf-8')

            # Build fake previous release directory with valid & invalid cases.
            prev_id = 'a' * 40 + '-20261230000000000'
            rel_dir = tmp_path / 'base' / 'releases' / prev_id
            files_content = {
                'server.jar': b'fake-server-jar',
                'gateway.jar': b'fake-gateway-jar',
                'web/index.html': b'<html>web</html>',
                'web/edge-bootstrap.js': b'console.log(1)',
                'games/dino/index.html': b'dino',
                'games/rift/index.html': b'rift',
                'games/starfield/index.html': b'starfield',
                'games/beasts/index.html': b'beasts',
                'games/camp/index.html': b'camp',
            }
            hashes = {}
            for rel, data in files_content.items():
                p = rel_dir / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_bytes(data)
                hashes[rel] = hashlib.sha256(data).hexdigest().upper()

            prev_manifest = {
                'id': prev_id,
                'sha': 'a' * 40,
                'serverHash': hashes['server.jar'],
                'gatewayHash': hashes['gateway.jar'],
                'files': hashes,
            }
            (tmp_path / 'prev_ok.json').write_text(json.dumps(prev_manifest), encoding='utf-8')

            prev_empty_games = {
                **prev_manifest,
                'files': {k: v for k, v in hashes.items() if not k.startswith('games/')},
            }
            (tmp_path / 'prev_empty_games.json').write_text(json.dumps(prev_empty_games), encoding='utf-8')

            prev_empty_web = {
                **prev_manifest,
                'files': {k: v for k, v in hashes.items() if not k.startswith('web/')},
            }
            (tmp_path / 'prev_empty_web.json').write_text(json.dumps(prev_empty_web), encoding='utf-8')

            prev_bad_hash = {
                **prev_manifest,
                'serverHash': '0' * 64,
                'files': {**hashes, 'web/index.html': '0' * 64},
            }
            (tmp_path / 'prev_bad_hash.json').write_text(json.dumps(prev_bad_hash), encoding='utf-8')

            # Fake lockfile + patch script for lock hash test.
            web_dir = tmp_path / 'wao-web'
            (web_dir / 'scripts').mkdir(parents=True)
            (web_dir / 'package-lock.json').write_text('{"lock":1}', encoding='utf-8')
            (web_dir / 'scripts' / 'patch-excalidraw-text.mjs').write_text('// patch v1', encoding='utf-8')

            driver = tmp_path / 'driver.ps1'
            driver.write_text(
                f"""$ErrorActionPreference = 'Stop'
. '{helpers_file}'
$baseDir = '{tmp_path / 'base'}'
$prevOk = Get-Content -LiteralPath '{tmp_path / 'prev_ok.json'}' -Raw | ConvertFrom-Json
$prevEmptyGames = Get-Content -LiteralPath '{tmp_path / 'prev_empty_games.json'}' -Raw | ConvertFrom-Json
$prevEmptyWeb = Get-Content -LiteralPath '{tmp_path / 'prev_empty_web.json'}' -Raw | ConvertFrom-Json
$prevBad = Get-Content -LiteralPath '{tmp_path / 'prev_bad_hash.json'}' -Raw | ConvertFrom-Json

$reqGames = @('games/dino/index.html','games/rift/index.html','games/starfield/index.html','games/beasts/index.html','games/camp/index.html')
$reqWeb = @('web/index.html','web/edge-bootstrap.js')

$backendOk = Test-PreviousBackendReusable -BaseDir $baseDir -Previous $prevOk
$backendBad = Test-PreviousBackendReusable -BaseDir $baseDir -Previous $prevBad
$backendMissing = Test-PreviousBackendReusable -BaseDir $baseDir -Previous ([pscustomobject]@{{}})

$gamesOk = Get-VerifiedPreviousPrefixFiles -BaseDir $baseDir -Previous $prevOk -Prefix 'games/' -RequiredFiles $reqGames
$gamesEmpty = Get-VerifiedPreviousPrefixFiles -BaseDir $baseDir -Previous $prevEmptyGames -Prefix 'games/' -RequiredFiles $reqGames
$webOk = Get-VerifiedPreviousPrefixFiles -BaseDir $baseDir -Previous $prevOk -Prefix 'web/' -RequiredFiles $reqWeb
$webEmpty = Get-VerifiedPreviousPrefixFiles -BaseDir $baseDir -Previous $prevEmptyWeb -Prefix 'web/' -RequiredFiles $reqWeb
$webBad = Get-VerifiedPreviousPrefixFiles -BaseDir $baseDir -Previous $prevBad -Prefix 'web/' -RequiredFiles $reqWeb

$hash1 = Get-ComponentLockHash -ComponentDir '{web_dir}' -ComponentName 'wao-web'
[IO.File]::WriteAllText('{web_dir / 'scripts' / 'patch-excalidraw-text.mjs'}', '// patch v2')
$hash2 = Get-ComponentLockHash -ComponentDir '{web_dir}' -ComponentName 'wao-web'

$vitestArgs = Get-MergedVitestArguments '{WAO_WEB_PACKAGE}'

# Test parallel runner failure blocking using powershell.exe as dummy executable.
$parallelPassed = $false
Invoke-ParallelNodeTasks -WorkingDirectory '{tmp_path}' -NodeExe '{ps}' -Tasks @(
  @{{ name='ok1'; args=@('-NoProfile','-Command','exit 0') }},
  @{{ name='ok2'; args=@('-NoProfile','-Command','exit 0') }}
)
$parallelPassed = $true

$parallelBlocked = $false
try {{
  Invoke-ParallelNodeTasks -WorkingDirectory '{tmp_path}' -NodeExe '{ps}' -Tasks @(
    @{{ name='ok1'; args=@('-NoProfile','-Command','exit 0') }},
    @{{ name='fail1'; args=@('-NoProfile','-Command','Write-Error boom; exit 7') }}
  )
}} catch {{
  if ($_.Exception.Message -like '*fail1(7)*') {{ $parallelBlocked = $true }}
}}

[pscustomobject]@{{
  backendOk = $backendOk
  backendBad = $backendBad
  backendMissing = $backendMissing
  gamesOkCount = if ($null -eq $gamesOk) {{ 0 }} else {{ $gamesOk.Count }}
  gamesEmptyNull = ($null -eq $gamesEmpty)
  webOkCount = if ($null -eq $webOk) {{ 0 }} else {{ $webOk.Count }}
  webEmptyNull = ($null -eq $webEmpty)
  webBadNull = ($null -eq $webBad)
  lockHashChangedOnPatch = ($hash1 -ne $hash2)
  vitestArgs = $vitestArgs
  parallelPassed = $parallelPassed
  parallelBlocked = $parallelBlocked
}} | ConvertTo-Json -Depth 5 -Compress
""",
                encoding='utf-8',
            )
            proc = subprocess.run([ps, '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', str(driver)], capture_output=True, text=True)
            self.assertEqual(proc.returncode, 0, f'Behavioral test failed:\nSTDOUT: {proc.stdout}\nSTDERR: {proc.stderr}')
            # Last line of stdout is our JSON object.
            lines = [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()]
            result = json.loads(lines[-1])
            self.assertTrue(result['backendOk'])
            self.assertFalse(result['backendBad'])
            self.assertFalse(result['backendMissing'])
            self.assertEqual(5, result['gamesOkCount'])
            self.assertTrue(result['gamesEmptyNull'])
            self.assertEqual(2, result['webOkCount'])
            self.assertTrue(result['webEmptyNull'])
            self.assertTrue(result['webBadNull'])
            self.assertTrue(result['lockHashChangedOnPatch'])
            self.assertTrue(result['parallelPassed'])
            self.assertTrue(result['parallelBlocked'])

            vitest_args = result['vitestArgs']
            self.assertEqual(['node_modules/vitest/vitest.mjs', 'run'], vitest_args[:2])
            self.assertIn('--maxWorkers=2', vitest_args)
            for spec in expected_specs:
                self.assertIn(spec, vitest_args)


if __name__ == '__main__':
    unittest.main()
