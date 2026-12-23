#!/usr/bin/env python3
"""Static lexical and contract tests for Windows2 auto-deploy & monitoring PowerShell scripts."""
import json
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
AUTODEPLOY = ROOT / 'deploy/scripts/watch-windows-main-autodeploy.ps1'
INSTALLER = ROOT / 'deploy/scripts/install-windows-main-autodeploy-task.ps1'
OPERATIONS = ROOT / 'deploy/scripts/watch-windows-operations.ps1'
BUILD_DEPLOY = ROOT / 'deploy/jenkins/windows-build-deploy.ps1'
EXAMPLE_CONFIG = ROOT / 'deploy/scripts/windows-main-autodeploy.config.example.json'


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
                for forbidden in ('??', '&&', '||', '-AsHashtable'):
                    self.assertNotIn(forbidden, bare, f'{path.name} uses PS7-only token {forbidden}')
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
        self.assertIn('deploy/ai-runner/', cfg['deployablePaths'])
        self.assertNotIn('open.feishu.cn', raw)
        self.assertNotIn('password', raw.lower())
        self.assertNotIn('token', raw.lower())

    def test_autodeploy_daemon_contracts(self):
        text = self.read_utf8(AUTODEPLOY)
        for required in (
            '[switch]$RunOnce',
            '[switch]$DryRun',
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
        # Ensure daemon never sets global HTTP_PROXY / HTTPS_PROXY env vars.
        self.assertNotRegex(text, r'\$env:HTTP_PROXY\s*=')
        self.assertNotRegex(text, r'\$env:HTTPS_PROXY\s*=')
        self.assertIn('Format-ShortSha', text)
        self.assertNotIn('迁移数：', text)

    def test_installer_registers_non_interactive_task(self):
        text = self.read_utf8(INSTALLER)
        for required in (
            "TaskName = 'WAO-Main-AutoDeploy'",
            'NT AUTHORITY\\SYSTEM',
            '-LogonType ServiceAccount',
            '-LogonType S4U',
            '-RunOnce',
            '-AtStartup',
            'MultipleInstances IgnoreNew',
        ):
            self.assertIn(required, text)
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


if __name__ == '__main__':
    unittest.main()
