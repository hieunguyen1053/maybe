import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { hashPassword, validPassword } from '../app/models/user/password.mjs'

const destination = process.argv.includes('--remote') ? '--remote' : '--local'
const stateFlag = process.argv.indexOf('--persist-to')
const state = stateFlag >= 0 ? process.argv[stateFlag + 1] : undefined
const input = createInterface({ input: process.stdin, output: process.stdout })
const email = (process.env.IFINANCE_ADMIN_EMAIL ?? await input.question('Email chủ nhà: ')).trim().toLowerCase()
const name = (process.env.IFINANCE_ADMIN_NAME ?? 'Chủ nhà').trim()
let password = process.env.IFINANCE_ADMIN_PASSWORD
if (password === undefined && process.stdin.isTTY) {
  password = await new Promise((accept, reject) => {
    const stdin = process.stdin
    process.stdout.write('Mật khẩu chủ nhà: ')
    input.pause()
    stdin.setRawMode(true)
    stdin.resume()
    let value = ''
    function finish(error) {
      stdin.removeListener('data', onData)
      stdin.setRawMode(false)
      process.stdout.write('\n')
      if (error) reject(error)
      else accept(value)
    }
    function onData(chunk) {
      for (const key of chunk.toString()) {
        if (key === '\r' || key === '\n') return finish()
        if (key === '\u0003') return finish(new Error('Đã hủy.'))
        if (key === '\u007f') value = Array.from(value).slice(0, -1).join('')
        else value += key
      }
    }
    stdin.on('data', onData)
  })
}
input.close()
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !name || name.length > 120 || !validPassword(password)) {
  process.stderr.write('Cần email hợp lệ và mật khẩu tối thiểu 8 ký tự (tối đa 256 byte).\n')
  process.exit(1)
}

const quote = (value) => "'" + value.replaceAll("'", "''") + "'"
const digest = await hashPassword(password)
const dir = mkdtempSync(resolve(tmpdir(), 'ifinance-admin-'))
try {
  const file = resolve(dir, 'admin.sql')
  writeFileSync(file, `INSERT INTO family_preferences(id,family_id) VALUES (1,${quote(randomUUID())}) ON CONFLICT(id) DO NOTHING;
INSERT INTO users (id, email, name, password_hash, role) VALUES (${[randomUUID(), email, name, digest, 'owner'].map(quote).join(', ')});\n`, { mode: 0o600 })
  const run = spawnSync('node', [
    'node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'DB', destination, '--file', file, '--json', ...(state ? ['--persist-to', state] : []),
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (run.status !== 0) throw new Error('Không tạo được chủ nhà. Kiểm tra migrations và tài khoản chủ nhà hiện có.')
  process.stdout.write(`Đã tạo tài khoản chủ nhà ${email}.\n`)
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
} finally {
  rmSync(dir, { recursive: true, force: true })
}
