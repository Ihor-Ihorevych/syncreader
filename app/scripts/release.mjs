// Steps of .github/workflows/release.yml:
//   node scripts/release.mjs config                      writes src-tauri/release.conf.json, which turns updates on
//   node scripts/release.mjs manifest <folder> <code>    checks the files there and writes latest.json beside them
import { createHash, createPublicKey, verify } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const app = join(import.meta.dirname, '..')
const keys = JSON.parse(readFileSync(join(app, 'src-tauri/release-keys.json'), 'utf8'))
const { version } = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))

/** Whether `signature` (minisign, as Tauri writes it) was made for `file` by the owner of `publicKey`. */
export function isSignedBy(publicKey, signature, file) {
  const line = (text, n) => Buffer.from(Buffer.from(text, 'base64').toString().split('\n')[n], 'base64')
  const key = line(publicKey, 1), made = line(signature, 1)
  if (made.toString('latin1', 0, 2) !== 'ED' || !made.subarray(2, 10).equals(key.subarray(2, 10))) return false
  const ed25519 = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: key.subarray(10).toString('base64url') } })
  return verify(null, createHash('blake2b512').update(file).digest(), ed25519, made.subarray(10))
}

function config() {
  writeFileSync(join(app, 'src-tauri/release.conf.json'), JSON.stringify({
    bundle: { createUpdaterArtifacts: process.platform === 'win32' },
    plugins: { updater: {
      pubkey: keys.windows,
      endpoints: [process.env.UPDATE_URL ?? `https://github.com/${process.env.GITHUB_REPOSITORY}/releases/latest/download/latest.json`],
      requireSignedVersion: true,
    } },
  }, null, 2))
}

function manifest(folder, versionCode) {
  const files = readdirSync(folder)
  const installer = files.find(f => f.endsWith('-setup.exe')), apk = files.find(f => f.endsWith('.apk'))
  if (!installer || !apk || !(versionCode > 0)) throw new Error(`Something is missing: ${files}, version code ${versionCode}`)
  const signature = readFileSync(join(folder, `${installer}.sig`), 'utf8').trim()
  if (!isSignedBy(keys.windows, signature, readFileSync(join(folder, installer)))) {
    throw new Error('The installer is not signed with the key in release-keys.json, so installed apps would refuse it')
  }
  const base = process.env.DOWNLOAD_URL ?? `https://github.com/${process.env.GITHUB_REPOSITORY}/releases/download/v${version}`
  writeFileSync(join(folder, 'latest.json'), JSON.stringify({
    version,
    pub_date: new Date().toISOString(),
    platforms: { 'windows-x86_64': { url: `${base}/${installer}`, signature } },
    android: { url: `${base}/${apk}`, versionCode: Number(versionCode) },
  }, null, 2))
}

const [step, ...rest] = process.argv.slice(2)
if (step === 'config') config()
else if (step === 'manifest') manifest(...rest)
