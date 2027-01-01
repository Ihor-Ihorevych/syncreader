import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
// @ts-ignore: a plain script
import { isSignedBy } from '../scripts/release.mjs'

const pack = (...parts: (string | Buffer)[]) =>
  Buffer.from(`untrusted comment: x\n${Buffer.concat(parts.map(p => Buffer.from(p as string))).toString('base64')}\n`).toString('base64')

test('a release is only accepted when the right key signed exactly this file', () => {
  const owner = () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519'), id = randomBytes(8)
    return {
      key: pack('Ed', id, Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url')),
      sign: (file: Buffer) => pack('ED', id, sign(null, createHash('blake2b512').update(file).digest(), privateKey)),
    }
  }
  const mine = owner(), other = owner(), file = Buffer.from('installer')
  assert.equal(isSignedBy(mine.key, mine.sign(file), file), true)
  assert.equal(isSignedBy(mine.key, mine.sign(file), Buffer.from('changed')), false)
  assert.equal(isSignedBy(mine.key, other.sign(file), file), false)
})
