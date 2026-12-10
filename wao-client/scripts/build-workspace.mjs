import { fileURLToPath } from 'node:url'
import { writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { pcVersion } from './pc-version.mjs'
pcVersion()
const web = fileURLToPath(new URL('../../wao-web/', import.meta.url))
if (process.env.WAO_FROZEN_UI) {
  execFileSync(process.platform === 'win32' ? 'python' : 'python3', [
    'deploy/actions/desktop_ui.py', 'unpack', '--archive', process.env.WAO_FROZEN_UI,
  ], { cwd: resolve(web, '..'), stdio: 'inherit' })
  process.exit(0)
}
process.chdir(web)
process.env.WAO_BUNDLED_WORKSPACE = '1'
const { build } = await import('../../wao-web/node_modules/vite/dist/node/index.js')
await build({ root: web, configFile: resolve(web, 'vite.config.ts'),
  build: { outDir: resolve(web, '../wao-client/dist'), emptyOutDir: true, target: ['safari16','chrome111'] } })

const tool = resolve(web, '../deploy/actions/desktop_ui.py')
const metadata = execFileSync(process.platform === 'win32' ? 'python' : 'python3', [tool, 'metadata'], { cwd: resolve(web, '..') })
writeFileSync(resolve(web, '../wao-client/dist/wao-ui.json'), metadata)
