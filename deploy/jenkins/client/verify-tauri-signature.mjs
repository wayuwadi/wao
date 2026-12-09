// Tauri's minisign v1 prehashed format. Ed25519 and BLAKE2b are provided by Node.
import { createHash, createPublicKey, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'

const [publicPath, artifact, signaturePath] = process.argv.slice(2)
const lines = async path => (await readFile(path, 'utf8')).trimEnd().split(/\r?\n/)
function decode(text, length) {
  const bytes = Buffer.from(text, 'base64')
  if (bytes.length !== length || bytes.toString('base64') !== text)
    throw new Error('Invalid minisign packet')
  return bytes
}

const pub = await lines(publicPath)
const sig = await lines(signaturePath)
if (pub.length !== 2 || sig.length !== 4 || !pub[0].startsWith('untrusted comment: ') ||
    !sig[0].startsWith('untrusted comment: ') || !sig[2].startsWith('trusted comment: '))
  throw new Error('Invalid minisign envelope')

const pk = decode(pub[1], 42)
const packet = decode(sig[1], 74)
if (pk.toString('ascii', 0, 2) !== 'Ed' || packet.toString('ascii', 0, 2) !== 'ED' ||
    !pk.subarray(2, 10).equals(packet.subarray(2, 10)))
  throw new Error('Unexpected signature algorithm or key ID')

const key = createPublicKey({ format: 'jwk', key: {
  kty: 'OKP', crv: 'Ed25519', x: pk.subarray(10).toString('base64url'),
} })
const hash = createHash('blake2b512')
for await (const part of createReadStream(artifact)) hash.update(part)
const signature = packet.subarray(10)
const trusted = Buffer.from(sig[2].slice('trusted comment: '.length), 'utf8')
if (!verify(null, hash.digest(), key, signature) ||
    !verify(null, Buffer.concat([signature, trusted]), key, decode(sig[3], 64)))
  throw new Error('Invalid Tauri signature')
