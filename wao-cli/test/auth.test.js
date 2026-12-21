import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildMacKeychainAddCommand,
  readMacCredential,
  writeMacCredential,
} from '../src/auth.js'

const exec = promisify(execFile)
const TEST_SERVICE = 'cn.wayuwa.wao.test-keychain'
const TEST_ACCOUNT = 'test-token'
const VALID_TOKEN = 'wao_orca_relay_' + 'K'.repeat(43)

test('buildMacKeychainAddCommand hex-encodes secret for security -i and rejects control characters', () => {
  const cmd = buildMacKeychainAddCommand(TEST_SERVICE, TEST_ACCOUNT, VALID_TOKEN, { replace: true })
  assert.ok(cmd.startsWith('add-generic-password '))
  assert.ok(cmd.includes(' -U '))
  assert.ok(cmd.includes(`-X ${Buffer.from(VALID_TOKEN, 'utf8').toString('hex')}`))
  assert.ok(!cmd.includes(VALID_TOKEN))
  assert.throws(() => buildMacKeychainAddCommand('bad\nservice', 'acct', VALID_TOKEN), /无效/)
  assert.throws(() => buildMacKeychainAddCommand('svc', 'acct', ''), /不能为空/)
})

test('writeMacCredential writes and updates exact token via security -i in isolated temporary keychain without TTY prompt', { skip: process.platform !== 'darwin' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wao-kc-test-'))
  const kc = join(dir, 'test.keychain-db')
  try {
    await exec('/usr/bin/security', ['create-keychain', '-p', 'testpass', kc])
    await exec('/usr/bin/security', ['unlock-keychain', '-p', 'testpass', kc])

    await writeMacCredential(TEST_SERVICE, TEST_ACCOUNT, VALID_TOKEN, { replace: true, keychain: kc })
    const got1 = await readMacCredential(TEST_SERVICE, TEST_ACCOUNT, { keychain: kc })
    assert.equal(got1, VALID_TOKEN)

    // Duplicate without replace fails cleanly
    await assert.rejects(
      writeMacCredential(TEST_SERVICE, TEST_ACCOUNT, VALID_TOKEN, { replace: false, keychain: kc }),
      /无法写入 macOS 钥匙串/,
    )

    // Update with replace succeeds and preserves exact new token
    const token2 = 'wao_orca_relay_' + 'Z'.repeat(43)
    await writeMacCredential(TEST_SERVICE, TEST_ACCOUNT, token2, { replace: true, keychain: kc })
    const got2 = await readMacCredential(TEST_SERVICE, TEST_ACCOUNT, { keychain: kc })
    assert.equal(got2, token2)
  } finally {
    try { await exec('/usr/bin/security', ['delete-keychain', kc]) } catch { /* ignore */ }
    await rm(dir, { recursive: true, force: true })
  }
})
