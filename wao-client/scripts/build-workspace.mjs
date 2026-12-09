import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { pcVersion } from './pc-version.mjs'
pcVersion()
const web = fileURLToPath(new URL('../../wao-web/', import.meta.url))
process.chdir(web)
process.env.WAO_BUNDLED_WORKSPACE = '1'
const { build } = await import('../../wao-web/node_modules/vite/dist/node/index.js')
await build({ root: web, configFile: resolve(web, 'vite.config.ts'),
  build: { outDir: resolve(web, '../wao-client/dist'), emptyOutDir: true, target: ['safari16','chrome111'] } })
