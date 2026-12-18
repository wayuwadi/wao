// The LaunchAgent runs in its own clean checkout under watch.lock. Monitoring
// prepares a signed package. Only an explicit app request may proceed to installation.
import { execFileSync } from 'node:child_process'
import { closeSync, existsSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { mainVersion, newerVersion } from './mac-main-version.mjs'
import { cleanUpdateFiles, installedVersion, packageStamp } from './mac-update-files.mjs'

function read(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null }
}
function publish(path, value) {
  writeFileSync(path + '.tmp', JSON.stringify(value), { mode: 0o600 })
  renameSync(path + '.tmp', path)
}
export function monitor(root, git, build, { installed, stamp }) {
  const available = join(root, 'available.json')
  const request = join(root, 'request')
  const result = join(root, 'result.json')
  const status = text => writeFileSync(join(root, 'status'), text + '\n')
  function pending() {
    const id = existsSync(request) ? readFileSync(request, 'utf8').trim() : ''
    if (!/^[a-f0-9]{64}$/.test(id)) return ''
    if (read(result)?.id !== id) return id
    // Recover if the previous run stopped after publishing its result.
    unlinkSync(request)
    return ''
  }
  // A click during a background build joins it. Never manufacture an install request.
  function finish(outcome) {
    const id = pending()
    if (!id) return
    publish(result, { id, ...outcome })
    if (existsSync(request) && readFileSync(request, 'utf8').trim() === id) unlinkSync(request)
  }
  function check() {
    const id = pending()
    if (id) {
      try { publish(join(root, 'progress.json'), { id, stage: 'sync' }) } catch {}
    }
    const remote = git('ls-remote', '--exit-code', 'origin', 'refs/heads/main').split(/\s/)[0]
    if (!/^[a-f0-9]{40}$/.test(remote)) throw Error('远端版本异常')
    const previous = read(available)
    if (previous?.commit === remote && Array.isArray(previous?.changeTimes) && Array.isArray(previous?.changeAuthors) && !id) return previous
    git('fetch', '--quiet', '--no-tags', 'origin', 'refs/heads/main:refs/remotes/origin/main')
    const commit = git('rev-parse', 'refs/remotes/origin/main')
    git('merge-base', '--is-ancestor', 'HEAD', commit)
    const count = git('rev-list', '--first-parent', '--count', commit)
    const config = JSON.parse(git('show', commit + ':wao-client/src-tauri/tauri.macos.conf.json'))
    const version = mainVersion(config.version, count)
    const entries = git('log', '--first-parent', '-30', '--format=%ct%x09%an%x09%s', commit)
      .split('\n')
      .filter(Boolean)
      .map(line => {
        const threePart = /^(\d+)\t([^\t]*)\t(.*)$/.exec(line)
        if (threePart) {
          const time = Number(threePart[1])
          const author = threePart[2].trim().slice(0, 32)
          const title = threePart[3].replace(/^[a-z]+(?:\([^)]+\))?!?[:：]\s*/i, '').slice(0, 180)
          return { time: Number.isFinite(time) ? time : 0, author, title }
        }
        const twoPart = /^(\d+)\t(.*)$/.exec(line)
        const time = twoPart ? Number(twoPart[1]) : 0
        const rawTitle = twoPart ? twoPart[2] : line
        const title = rawTitle.replace(/^[a-z]+(?:\([^)]+\))?!?[:：]\s*/i, '').slice(0, 180)
        return { time: Number.isFinite(time) ? time : 0, author: '', title }
      })
    const changes = entries.map(entry => entry.title)
    const changeTimes = entries.map(entry => entry.time)
    const changeAuthors = entries.map(entry => entry.author)
    const target = { commit, version, changes, changeTimes, changeAuthors }
    publish(available, target)
    return target
  }
  let preparing
  let failure = '本机构建目录需要干净的官方 main，请检查本机跟进设置'
  try {
    if (git('remote', 'get-url', 'origin') !== 'https://github.com/wayuwadi/wao.git' ||
        git('symbolic-ref', '--quiet', '--short', 'HEAD') !== 'main' || git('status', '--porcelain')) {
      throw Error(failure)
    }
    failure = '同步 main 失败，请检查网络后重试'
    const { packageId, failedAt, ...tip } = check()
    let target = tip
    if (installed && !newerVersion(target.version, installed)) {
      status('本机已是最新版本 · ' + installed)
      finish({ error: '本机已安装此版本，请重新打开 WAO' })
      return
    }
    if (!pending()) {
      if (packageId && packageId === stamp()) {
        status('本机更新已就绪 · ' + target.version)
        return
      }
      if (failedAt && Date.now() - failedAt < 30 * 60_000) {
        status('后台准备失败，可点击重试 · ' + target.version)
        return
      }
    }
    // One bounded retry if main advanced during packaging. Never publish an
    // old package as the result of a request for a newer tip.
    for (let attempt = 0; attempt < 2; attempt++) {
      // Never fast-forward from cached metadata alone.
      if (git('rev-parse', 'refs/remotes/origin/main') !== target.commit) throw Error('本机跟进分支不同')
      git('merge', '--quiet', '--ff-only', target.commit)
      if (git('rev-parse', 'HEAD') !== target.commit) throw Error('本机构建分支不同')
      preparing = target
      publish(available, target)
      status('正在后台准备 · ' + target.version)
      failure = '本机构建失败，请重试或查看 WAO-Main-Build/build.log'
      try {
        build(target, pending())
      } catch (error) {
        if (attempt) throw error
        const latest = check()
        if (latest.commit === target.commit) throw error
        preparing = undefined
        target = latest
        continue
      }
      const prepared = stamp()
      if (!prepared) throw Error('未找到更新包')
      publish(available, { ...target, packageId: prepared })
      finish({ commit: target.commit })
      status('本机更新已就绪 · ' + target.version)
      return
    }
  } catch (error) {
    if (preparing) publish(available, { ...preparing, failedAt: Date.now() })
    finish({ error: failure })
    status(failure)
    throw error
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = join(homedir(), 'Library/Application Support/WAO-Main-Build')
  if (resolve('.') !== join(root, 'repo')) throw Error('只允许在本机跟进目录运行')
  const git = (...args) => execFileSync('/usr/bin/git', args, { encoding: 'utf8', timeout: 90_000 }).trim()
  const dir = join(root, '../WAO-Local-Updater')
  const plist = '/Applications/WAO Mac.app/Contents/Info.plist'
  cleanUpdateFiles(dir, plist)
  monitor(root, git, (_, id) => {
    const log = openSync(join(root, 'build.log'), 'w')
    try {
      execFileSync('/bin/bash', ['wao-client/scripts/build-mac.sh', 'main-update'], {
        env: { ...process.env, WAO_MAC_SYNC_DEPS: '1', WAO_MAIN_REQUEST_ID: id }, stdio: ['ignore', log, log],
      })
    } finally { closeSync(log) }
  }, { installed: installedVersion(plist), stamp: () => packageStamp(dir) })
}
