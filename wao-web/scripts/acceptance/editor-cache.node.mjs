import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { resolveConfig } from 'vite'

test('网页与 Mac 开发版同时运行时不会覆盖对方预构建的 Vue 和编辑器依赖', async () => {
  const root = resolve(import.meta.dirname, '../..')
  const previous = process.env.WAO_BUNDLED_WORKSPACE
  try {
    delete process.env.WAO_BUNDLED_WORKSPACE
    const web = await resolveConfig({ root }, 'serve')
    process.env.WAO_BUNDLED_WORKSPACE = '1'
    const desktop = await resolveConfig({ root }, 'serve')
    assert.notEqual(web.cacheDir, desktop.cacheDir)
  } finally {
    if (previous === undefined) delete process.env.WAO_BUNDLED_WORKSPACE
    else process.env.WAO_BUNDLED_WORKSPACE = previous
  }
})
