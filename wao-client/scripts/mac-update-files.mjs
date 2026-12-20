import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { newerVersion } from './mac-main-version.mjs'

export function installedInfoPlist(candidates = [
  '/Applications/WAO.app/Contents/Info.plist',
  '/Applications/WAO Mac.app/Contents/Info.plist',
]) {
  return candidates.find(path => existsSync(path)) ?? candidates[0]
}

export function installedVersion(plist) {
  if (!existsSync(plist)) return
  return execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist],
    { encoding: 'utf8' }).trim()
}

// Scheduling hint only. The app always verifies the signed manifest and the actual bytes.
export function packageStamp(dir) {
  const stats = ['latest.json', 'update.zip'].map(name => lstatSync(join(dir, name), { throwIfNoEntry: false }))
  if (stats.every(stat => stat?.isFile() && stat.size)) {
    return stats.map(stat => [stat.ino, stat.size, stat.ctimeMs].join(':')).join('/')
  }
}

// Only the two fixed archives and staging files belong to this updater.
// Never traverse into backups, compiler caches or a symlink.
export function cleanUpdateFiles(dir, installedPlist) {
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return
  const lock = join(dir, 'build.lock')
  if (lstatSync(lock, { throwIfNoEntry: false })?.isSymbolicLink()) return
  const regular = name => lstatSync(join(dir, name), { throwIfNoEntry: false })?.isFile()
  const leftovers = readdirSync(dir).filter(name => /^(pending-\d+\.zip|latest-\d+\.tmp)$/.test(name))
  if (!leftovers.length && !regular('update.zip')) return
  try {
    execFileSync('/usr/bin/shlock', ['-f', lock, '-p', String(process.pid)])
  } catch { return }
  try {
    for (const name of leftovers) if (regular(name)) unlinkSync(join(dir, name))
    if (!regular('update.zip') || !regular('latest.json') || !existsSync(installedPlist)) return
    const { payload } = JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8'))
    const { commit, version } = JSON.parse(payload)
    if (!/^[a-f0-9]{40}$/.test(commit)) return
    const installed = execFileSync('/usr/bin/plutil', ['-extract', 'WAOMainCommit', 'raw', installedPlist],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    // Keep the manifest as a guard against accidental key regeneration.
    if (installed === commit || (/^[a-f0-9]{40}$/.test(installed) && version && newerVersion(installedVersion(installedPlist), version))) {
      unlinkSync(join(dir, 'update.zip'))
    }
  } catch { /* Older installations have no commit marker. Keep the package. */ }
  finally { unlinkSync(lock) }
}
