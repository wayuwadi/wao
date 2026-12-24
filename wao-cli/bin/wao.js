#!/usr/bin/env node
import { run } from '../src/cli.js'
import { redactRelaySecrets } from '../src/relay.js'

run(process.argv.slice(2)).catch(error => {
  process.stderr.write(`wao: ${redactRelaySecrets(error?.message || String(error))}\n`)
  process.exitCode = 1
})
