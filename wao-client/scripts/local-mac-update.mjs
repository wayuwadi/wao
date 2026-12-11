// Only the explicit local-update build uses this key. Never ship it in a release.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const dir = join(homedir(), 'Library/Application Support/WAO-Local-Updater')
mkdirSync(dir, { recursive: true, mode: 0o700 })
function privatePath(path, directory) {
  const stat = lstatSync(path)
  if (!(directory ? stat.isDirectory() : stat.isFile()) || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error('本机更新目录或密钥权限异常')
}
privatePath(dir, true)
const keyFile = join(dir, 'signing.pem')
if (!existsSync(keyFile)) {
  if (existsSync(join(dir, 'latest.json'))) throw Error('本机签名密钥丢失，需重新安装本机基础包')
  const key = generateKeyPairSync('ed25519').privateKey
  writeFileSync(keyFile, key.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' })
}
privatePath(keyFile, false)
const key = createPrivateKey(readFileSync(keyFile))
const publicKey = createPublicKey(key)
const jwk = publicKey.export({ format: 'jwk' })
if (jwk.crv !== 'Ed25519') throw Error('签名密钥类型不匹配')
const pin = Buffer.from(jwk.x, 'base64url').toString('hex')
const manifest = join(dir, 'latest.json')
const archive = join(dir, 'update.zip')
const sha256Of = file => createHash('sha256').update(readFileSync(file)).digest('hex')

if (process.argv[2] === 'public') {
  console.log(pin)
} else if (process.argv[2] === 'ready') {
  const [, , , version, commit] = process.argv
  try {
    const { payload, signature } = JSON.parse(readFileSync(manifest, 'utf8'))
    const release = JSON.parse(payload)
    if (!/^[a-f0-9]{40}$/.test(commit ?? '') ||
        release.commit !== commit || release.version !== version ||
        !verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, 'hex')) ||
        release.sha256 !== sha256Of(archive)) process.exitCode = 1
  } catch {
    process.exitCode = 1
  }
} else if (process.argv[2] === 'stage') {
  const [, , , app, version, notes, commit] = process.argv
  if (process.env.WAO_LOCAL_UPDATE_PIN !== pin || !/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(version) ||
      (commit !== undefined && !/^[a-f0-9]{40}$/.test(commit)))
    throw Error('本机更新公钥或版本不匹配')
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  const zip = join(dir, 'pending-' + process.pid + '.zip')
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, zip])
  const payload = JSON.stringify({ version, commit, sha256: sha256Of(zip), notes: notes || '本机试用版更新' })
  const signature = sign(null, Buffer.from(payload), key).toString('hex')
  const temp = join(dir, 'latest-' + process.pid + '.tmp')
  writeFileSync(temp, JSON.stringify({ payload, signature }), { mode: 0o600, flag: 'wx' })
  renameSync(zip, archive)
  renameSync(temp, manifest)
  console.log('已准备本机更新', version)
} else throw Error('使用 public、ready 或 stage')
