import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'

function parseVersion(version) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-alpha\.(0|[1-9]\d*))?$/.exec(version)
  if (!match) throw Error('无法识别 Mac 版本：' + version)
  const [, major, minor, patch, alpha] = match
  return [Number(major), Number(minor), Number(patch), alpha === undefined ? Infinity : Number(alpha)]
}

export function newerVersion(version, installed) {
  const current = parseVersion(installed)
  const next = parseVersion(version)
  const difference = next.findIndex((part, index) => part !== current[index])
  return difference !== -1 && next[difference] > current[difference]
}

export function mainVersion(base, sequence, installed) {
  if (!/^[1-9]\d*$/.test(sequence ?? '')) throw Error('无法确定 main 的构建序号')
  const [major, minor, patch, alpha] = parseVersion(base)
  const version = `${major}.${minor}.${alpha === Infinity ? patch + 1 : patch}-alpha.${sequence}`

  if (installed !== undefined && !newerVersion(version, installed)) {
    throw Error(`main 构建版本 ${version} 需要高于本机已安装版本 ${installed}`)
  }
  return version
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = JSON.parse(readFileSync(new URL('../src-tauri/tauri.macos.conf.json', import.meta.url), 'utf8'))
  console.log(mainVersion(config.version, process.argv[2], process.argv[3]))
}
