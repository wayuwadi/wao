// The LaunchAgent runs in its own clean checkout under watch.lock. Monitoring
// advances only the tracking ref. Only a user request may change the worktree.
import { execFileSync } from 'node:child_process'
import { closeSync, existsSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { mainVersion } from './mac-main-version.mjs'
import { cleanUpdateFiles } from './mac-update-files.mjs'

function read(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null }
}
function publish(path, value) {
  writeFileSync(path + '.tmp', JSON.stringify(value), { mode: 0o600 })
  renameSync(path + '.tmp', path)
}
export function monitor(root, git, build) {
  const available = join(root, 'available.json')
  const request = join(root, 'request')
  const result = join(root, 'result.json')
  const status = text => writeFileSync(join(root, 'status'), text + '\n')
  const id = existsSync(request) ? readFileSync(request, 'utf8').trim() : ''
  const requested = /^[a-f0-9]{64}$/.test(id) && read(result)?.id !== id
  function check() {
    if (requested) {
      // Progress is advisory. Failure to report it must not block a build.
      try { publish(join(root, 'progress.json'), { id, stage: 'sync' }) } catch {}
    }
    const remote = git('ls-remote', '--exit-code', 'origin', 'refs/heads/main').split(/\s/)[0]
    if (!/^[a-f0-9]{40}$/.test(remote)) throw Error('远端版本异常')
    const previous = read(available)
    if (previous?.commit === remote && !requested) return previous
    git('fetch', '--quiet', '--no-tags', 'origin', 'refs/heads/main:refs/remotes/origin/main')
    const commit = git('rev-parse', 'refs/remotes/origin/main')
    git('merge-base', '--is-ancestor', 'HEAD', commit)
    const count = git('rev-list', '--first-parent', '--count', commit)
    const config = JSON.parse(git('show', commit + ':wao-client/src-tauri/tauri.macos.conf.json'))
    const version = mainVersion(config.version, count)
    const changes = git('log', '--first-parent', '-30', '--format=%s', commit)
      .split('\n').map(title => title.replace(/^[a-z]+(?:\([^)]+\))?!?[:：]\s*/i, '').slice(0, 180))
    const target = { commit, version, changes }
    publish(available, target)
    return target
  }
  let failure = '同步 main 失败，请检查网络后重试'
  try {
    failure = '本机构建目录需要干净的官方 main，请检查本机跟进设置'
    if (git('remote', 'get-url', 'origin') !== 'https://github.com/wayuwadi/wao.git' ||
        git('symbolic-ref', '--quiet', '--short', 'HEAD') !== 'main' || git('status', '--porcelain')) {
      throw Error(failure)
    }
    failure = '同步 main 失败，请检查网络后重试'
    let target = check()
    if (!requested) {
      status('已检查 main，等待按需更新 · ' + target.version)
      return
    }
    // One bounded retry if main advanced during packaging. Never publish an
    // old package as the result of a request for a newer tip.
    for (let attempt = 0; attempt < 2; attempt++) {
      git('merge', '--quiet', '--ff-only', target.commit)
      if (git('rev-parse', 'HEAD') !== target.commit) throw Error('本机构建分支不同')
      status('正在构建 · ' + target.version)
      failure = '本机构建失败，请重试或查看 WAO-Main-Build/build.log'
      try {
        build(target, id)
        publish(result, { id, commit: target.commit })
        status('本机更新已就绪 · ' + target.version)
        return
      } catch (error) {
        if (attempt) throw error
        const latest = check()
        if (latest.commit === target.commit) throw error
        target = latest
      }
    }
  } catch (error) {
    if (requested) publish(result, { id, error: failure })
    status(failure)
    throw error
  } finally {
    if (id && existsSync(request) && readFileSync(request, 'utf8').trim() === id) unlinkSync(request)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = join(homedir(), 'Library/Application Support/WAO-Main-Build')
  if (resolve('.') !== join(root, 'repo')) throw Error('只允许在本机跟进目录运行')
  const git = (...args) => execFileSync('/usr/bin/git', args, { encoding: 'utf8', timeout: 90_000 }).trim()
  const dir = join(root, '../WAO-Local-Updater')
  cleanUpdateFiles(dir, '/Applications/WAO Mac.app/Contents/Info.plist')
  monitor(root, git, (_, id) => {
    const log = openSync(join(root, 'build.log'), 'w')
    try {
      execFileSync('/bin/bash', ['wao-client/scripts/build-mac.sh', 'main-update'], {
        env: { ...process.env, WAO_MAC_SYNC_DEPS: '1', WAO_MAIN_REQUEST_ID: id }, stdio: ['ignore', log, log],
      })
    } finally { closeSync(log) }
  })
}
