import { expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { monitor } from './main-monitor.mjs'
import { cleanUpdateFiles, installedInfoPlist, packageStamp } from './mac-update-files.mjs'

function fixture({ onTestFinished }) {
  const root = mkdtempSync(join(tmpdir(), 'wao-monitor-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const write = (name, value) => writeFileSync(join(root, name), value)
  const read = name => JSON.parse(readFileSync(join(root, name), 'utf8'))
  const exists = name => existsSync(join(root, name))
  const request = () => write('request', 'e'.repeat(64))
  const remote = { commit: 'a'.repeat(40) }
  const git = vi.fn(command => {
    switch (command) {
      case 'remote': return 'https://github.com/wayuwadi/wao.git'
      case 'symbolic-ref': return 'main'
      case 'ls-remote': case 'rev-parse': return remote.commit
      case 'rev-list': return remote.commit[0] === 'a' ? '105' : '106'
      case 'show': return '{"version":"2.0.0-alpha.3"}'
      case 'log': return '1700000200\twage\tfeat(mac): 新功能\n1700000100\t娃弟\tfix: 修复缺陷'
      case 'status': case 'fetch': case 'merge': case 'merge-base': return ''
      default: throw Error(command)
    }
  })
  const local = { installed: '2.0.0-alpha.104', stamp: () => 'signed-v1' }
  const run = build => monitor(root, git, build, local)
  return { root, git, read, write, request, remote, exists, local, run }
}

it('首次检测就提前准备，不生成重启请求，已就绪时不会重复构建', ctx => {
  const { git, read, exists, run, local } = fixture(ctx)
  const build = vi.fn()
  run(build)
  run(build)
  expect(read('available.json')).toMatchObject({
    version: '2.0.0-alpha.105',
    changes: ['新功能', '修复缺陷'],
    changeTimes: [1700000200, 1700000100],
    changeAuthors: ['wage', '娃弟'],
  })
  expect(git.mock.calls.filter(([command]) => command === 'fetch')).toHaveLength(1)
  expect(git.mock.calls.filter(([command]) => command === 'merge')).toHaveLength(1)
  expect(build).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ commit: 'a'.repeat(40) }), '')
  for (const path of ['request', 'progress.json', 'result.json']) expect(exists(path)).toBe(false)
  local.stamp = () => 'replaced'
  run(build)
  expect(build).toHaveBeenCalledTimes(2)
})
it('已安装相同或更高版本时不会重建，更新到新提交时自动跟进', ctx => {
  const { local, remote, run } = fixture(ctx)
  const build = vi.fn()
  local.installed = '2.0.0-alpha.106'
  run(build)
  local.installed = '2.0.0-alpha.105'
  run(build)
  expect(build).not.toHaveBeenCalled()
  remote.commit = 'b'.repeat(40)
  run(build)
  expect(build).toHaveBeenCalledOnce()
})
it('后台准备期间点击升级，复用同一构建并只向点击的请求报告结果', ctx => {
  const { run, request, read, exists, remote } = fixture(ctx)
  const build = vi.fn(request)
  run(build)
  expect(read('result.json')).toEqual({ id: 'e'.repeat(64), commit: remote.commit })
  expect(exists('request')).toBe(false)
  run(build)
  expect(build).toHaveBeenCalledOnce()
})
it('预构建失败后主动点击可立即重试，同一版本只写一次结果', ctx => {
  const { run, read, request, exists } = fixture(ctx)
  const build = vi.fn().mockImplementationOnce(() => { throw Error('失败') })
  expect(() => run(build)).toThrow()
  expect(read('available.json').failedAt).toBeGreaterThan(0)
  expect(exists('result.json')).toBe(false)
  run(build)
  expect(build).toHaveBeenCalledOnce()
  request()
  run(build)
  expect(read('progress.json')).toEqual({ id: 'e'.repeat(64), stage: 'sync' })
  expect(read('available.json').failedAt).toBeUndefined()
  expect(exists('request')).toBe(false)
  expect(read('result.json').commit).toBe('a'.repeat(40))
})
it('上次结果已经写入时回收遗留请求，避免把后续点击关联到旧包', ctx => {
  const { request, write, exists, read, run } = fixture(ctx)
  request()
  const last = { id: 'e'.repeat(64), commit: 'd'.repeat(40) }
  write('result.json', JSON.stringify(last))
  run(vi.fn())
  expect(exists('request')).toBe(false)
  expect(read('result.json')).toEqual(last)
})
it('不在有本地修改的目录中自动构建', ctx => {
  const { run, git } = fixture(ctx)
  const build = vi.fn()
  git.mockReturnValueOnce('https://github.com/wayuwadi/wao.git').mockReturnValueOnce('main').mockReturnValueOnce(' M file')
  expect(() => run(build)).toThrow()
  expect(build).not.toHaveBeenCalled()
})
it('打包时 main 前进只重试一次，结果与本次请求和实际提交对应', ctx => {
  const { run, read, request, remote } = fixture(ctx)
  request()
  const build = vi.fn().mockImplementationOnce(() => { remote.commit = 'b'.repeat(40); throw Error('已更新') })
  run(build)
  expect(build).toHaveBeenCalledTimes(2)
  expect(read('result.json')).toEqual({ id: 'e'.repeat(64), commit: remote.commit })
  expect(read('available.json').version).toBe('2.0.0-alpha.106')
})
it('失败任务报告原因且不会每分钟反复打包', ctx => {
  const { run, read, request } = fixture(ctx)
  request()
  const build = vi.fn(() => { throw Error('打包失败') })
  expect(() => run(build)).toThrow()
  expect(read('result.json').error).toContain('构建失败')
  run(build)
  expect(build).toHaveBeenCalledOnce()
})
it.skipIf(process.platform !== 'darwin')('只回收已安装的更新与遗留临时包，保留回退包、签名与非更新文件', ctx => {
  const { root, write, exists } = fixture(ctx)
  const plist = join(root, 'Info.plist')
  const installed = sha => write('Info.plist', `<?xml version="1.0"?><plist version="1.0"><dict><key>WAOMainCommit</key><string>${sha}</string></dict></plist>`)
  const keep = ['previous.zip', 'signing.pem', 'history.zip', 'latest.json']
  for (const name of [...keep, 'pending-42.zip', 'latest-42.tmp', 'update.zip']) write(name, 'test')
  write('latest.json', JSON.stringify({payload:JSON.stringify({commit:'b'.repeat(40)})}))
  expect(packageStamp(root)).toBeTruthy()
  installed('a'.repeat(40))
  cleanUpdateFiles(root, plist)
  expect(exists('pending-42.zip')).toBe(false)
  expect(exists('latest-42.tmp')).toBe(false)
  expect(exists('update.zip')).toBe(true)
  installed('b'.repeat(40))
  cleanUpdateFiles(root, plist)
  expect(exists('update.zip')).toBe(false)
  expect(packageStamp(root)).toBeUndefined()
  write('Info.plist', `<?xml version="1.0"?><plist version="1.0"><dict><key>WAOMainCommit</key><string>${'d'.repeat(40)}</string><key>CFBundleShortVersionString</key><string>2.0.0-alpha.107</string></dict></plist>`)
  write('update.zip', 'outdated')
  write('latest.json', JSON.stringify({payload:JSON.stringify({commit:'c'.repeat(40),version:'2.0.0-alpha.106'})}))
  cleanUpdateFiles(root, plist)
  expect(exists('update.zip')).toBe(false)
  for (const name of keep) expect(exists(name)).toBe(true)
})

it('优先检测 WAO.app，不存在时兼容旧版 WAO Mac.app', ctx => {
  const { root, write } = fixture(ctx)
  const newer = join(root, 'WAO.plist')
  const legacy = join(root, 'WAO-Mac.plist')
  expect(installedInfoPlist([newer, legacy])).toBe(newer)
  write('WAO-Mac.plist', 'legacy')
  expect(installedInfoPlist([newer, legacy])).toBe(legacy)
  write('WAO.plist', 'new')
  expect(installedInfoPlist([newer, legacy])).toBe(newer)
})
