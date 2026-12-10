// The stable shell has its own version:set command. Only touch the two PC overrides.
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const platforms = ['macos', 'windows']
export function pcVersion(next, directory = new URL('../src-tauri/', import.meta.url)) {
  const configs = platforms.map(platform => {
    const file = new URL(`tauri.${platform}.conf.json`, directory)
    const source = readFileSync(file, 'utf8')
    const { version } = JSON.parse(source)
    if (!version || !source.includes(`"version": "${version}"`)) throw Error('请检查平台配置 ' + platform)
    return { file, source, version }
  })
  if (next !== undefined) {
    const parts = value => {
      const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-alpha\.(0|[1-9]\d*))?$/.exec(value)
      if (!match) throw Error('请填写有效版本，如 2.0.0-alpha.35')
      return match.slice(1).map(v => v === undefined ? Infinity : Number(v))
    }
    const target = parts(next)
    for (const { version } of configs) {
      const old = parts(version)
      const i = target.findIndex((v, index) => v !== old[index])
      if (i >= 0 && target[i] < old[i]) throw Error('不允许降低桌面版本')
    }
    for (const { file, source, version } of configs) {
      writeFileSync(file, source.replace(`"version": "${version}"`, `"version": "${next}"`))
    }
    return next
  }
  if (configs[0].version !== configs[1].version)
    throw Error('Mac 与 Windows 版本不同，请使用 npm run pc:version -- <版本> 同步更新')
  return configs[0].version
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let version = process.argv[2]
  if (version === '--main-build') {
    const count = execFileSync('git', ['rev-list', '--first-parent', '--count', 'HEAD'], { encoding: 'utf8' }).trim()
    if (!/^[1-9]\d*$/.test(count)) throw Error('无法确定 main 构建序号')
    const configured = pcVersion()
    const [major, minor, patch] = configured.split('-')[0].split('.')
    const base = configured.includes('-') ? configured.split('-')[0] : [major, minor, Number(patch) + 1].join('.')
    if (process.env.WAO_FROZEN_UI && configured.includes('-')) throw Error('定版时请同步设置两端正式版本号')
    version = process.env.WAO_FROZEN_UI ? configured.split('-')[0] : base + '-alpha.' + count
  }
  console.log(pcVersion(version))
}
