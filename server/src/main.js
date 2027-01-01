import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { APP_ORIGINS, createApp } from './app.js'
import { scheduleBackups } from './backup.js'
import { openDb } from './db.js'

const { PORT = '8080', HOST = '127.0.0.1', DATA_DIR = 'data', TRUST_PROXY, ALLOW_ORIGIN, INVITE_CODE, WEB_DIR = 'web' } = process.env

mkdirSync(DATA_DIR, { recursive: true })
const db = openDb(join(DATA_DIR, 'syncreader.db'))
const server = createApp({
  db, dir: DATA_DIR, trustProxy: TRUST_PROXY === '1', inviteCode: INVITE_CODE, webDir: WEB_DIR,
  origins: ALLOW_ORIGIN ? [...APP_ORIGINS, ALLOW_ORIGIN] : APP_ORIGINS,
})

server.listen(Number(PORT), HOST, () => {
  console.log(`SyncReader server on http://${HOST}:${server.address().port}`)
})
const backups = scheduleBackups(db, DATA_DIR, join(DATA_DIR, 'backup'))

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  clearInterval(backups)
  server.close(() => db.close())
  server.endLive()
  server.closeIdleConnections()
})
