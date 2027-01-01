import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { Accounts } from './accounts.js'
import { backup } from './backup.js'
import { openDb } from './db.js'

const USAGE = `Usage: node src/cli.js <command>
  add-user <name>      create an account
  set-password <name>  change a password and log out all its devices
  list-users           show all accounts
  backup               back up now`

/** Asks without showing what is typed, or reads one line if input is piped in. */
async function readPassword() {
  if (process.stdin.isTTY) process.stderr.write('Password (hidden while you type): ')
  const hidden = new Writable({ write: (chunk, encoding, done) => done() })
  const input = createInterface({ input: process.stdin, output: hidden, terminal: process.stdin.isTTY })
  for await (const line of input) {
    if (process.stdin.isTTY) process.stderr.write('\n')
    return line
  }
  return ''
}

const [command, name] = process.argv.slice(2)
const dir = process.env.DATA_DIR ?? 'data'
const commands = {
  'add-user': name && (async (db, accounts) => {
    await accounts.create(name, await readPassword())
    console.log(`Created account "${name}"`)
  }),
  'set-password': name && (async (db, accounts) => {
    await accounts.setPassword(name, await readPassword())
    console.log(`Changed the password of "${name}" and logged out its devices`)
  }),
  'list-users': (db, accounts) => console.log(accounts.list().join('\n')),
  backup: db => backup(db, dir, join(dir, 'backup')),
}

try {
  if (!Object.hasOwn(commands, command ?? '') || !commands[command]) throw new Error(USAGE)
  mkdirSync(join(dir, 'books'), { recursive: true })
  const db = openDb(join(dir, 'syncreader.db'))
  try {
    await commands[command](db, new Accounts(db))
  } finally {
    db.close()
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
