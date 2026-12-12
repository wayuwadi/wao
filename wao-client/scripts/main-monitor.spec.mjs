import { expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { monitor } from './main-monitor.mjs'
import { cleanUpdateFiles } from './mac-update-files.mjs'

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
      case 'log': return 'feat(mac): 新功能\nfix: 修复缺陷'
      case 'status': case 'fetch': case 'merge': case 'merge-base': return ''
      default: throw Error(command)
    }
  })
  return { root, git, read, write, request, remote, exists }
}

it('定时检查不合并不构建，重复检查相同提交只查询远程指针', ctx => {
  const { root, git, read, request, exists } = fixture(ctx)
  const build = vi.fn()
  monitor(root, git, build)
  monitor(root, git, build)
  expect(read('available.json')).toMatchObject({ version: '2.0.0-alpha.105', changes: ['新功能', '修复缺陷'] })
  expect(git.mock.calls.filter(([command]) => command === 'fetch')).toHaveLength(1)
  expect(git.mock.calls.some(([command]) => command === 'merge')).toBe(false)
  expect(build).not.toHaveBeenCalled()
  expect(exists('progress.json')).toBe(false)
  request()
  monitor(root, git, build)
  expect(read('progress.json')).toEqual({ id: 'e'.repeat(64), stage: 'sync' })
  expect(build).toHaveBeenCalledWith(expect.objectContaining({ commit: 'a'.repeat(40) }), 'e'.repeat(64))
  expect(exists('request')).toBe(false)
  expect(read('result.json').commit).toBe('a'.repeat(40))
  monitor(root, git, build)
  expect(build).toHaveBeenCalledOnce()
})
it('打包时 main 前进只重试一次，结果与本次请求和实际提交对应', ctx => {
  const { root, git, read, request, remote } = fixture(ctx)
  request()
  const build = vi.fn().mockImplementationOnce(() => { remote.commit = 'b'.repeat(40); throw Error('已更新') })
  monitor(root, git, build)
  expect(build).toHaveBeenCalledTimes(2)
  expect(read('result.json')).toEqual({ id: 'e'.repeat(64), commit: remote.commit })
  expect(read('available.json').version).toBe('2.0.0-alpha.106')
})
it('失败任务报告原因且不会每分钟反复打包', ctx => {
  const { root, git, read, request } = fixture(ctx)
  request()
  const build = vi.fn(() => { throw Error('打包失败') })
  expect(() => monitor(root, git, build)).toThrow()
  expect(read('result.json').error).toContain('构建失败')
  monitor(root, git, build)
  expect(build).toHaveBeenCalledOnce()
})
it.skipIf(process.platform !== 'darwin')('只回收已安装的更新与遗留临时包，保留回退包、签名与非更新文件', ctx => {
  const { root, write, exists } = fixture(ctx)
  const plist = join(root, 'Info.plist')
  const installed = sha => write('Info.plist', `<?xml version="1.0"?><plist version="1.0"><dict><key>WAOMainCommit</key><string>${sha}</string></dict></plist>`)
  const keep = ['previous.zip', 'signing.pem', 'history.zip', 'latest.json']
  for (const name of [...keep, 'pending-42.zip', 'latest-42.tmp', 'update.zip']) write(name, 'test')
  write('latest.json', JSON.stringify({payload:JSON.stringify({commit:'b'.repeat(40)})}))
  installed('a'.repeat(40))
  cleanUpdateFiles(root, plist)
  expect(exists('pending-42.zip')).toBe(false)
  expect(exists('latest-42.tmp')).toBe(false)
  expect(exists('update.zip')).toBe(true)
  installed('b'.repeat(40))
  cleanUpdateFiles(root, plist)
  expect(exists('update.zip')).toBe(false)
  for (const name of keep) expect(exists(name)).toBe(true)
})
