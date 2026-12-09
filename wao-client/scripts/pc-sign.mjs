import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../../deploy/jenkins/client/pc-release.py', import.meta.url))
const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
  [script, 'sign', ...process.argv.slice(2)], { stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
