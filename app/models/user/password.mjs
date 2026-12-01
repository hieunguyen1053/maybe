import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
const dummySalt = Buffer.from('ifinance-password', 'utf8')

export function validPassword(password) {
  return typeof password === 'string' && Array.from(password).length >= 8 && Buffer.byteLength(password) <= 256
}

function derive(password, salt) {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, options, (error, key) => error ? reject(error) : resolve(key))
  })
}

export async function hashPassword(password) {
  const salt = randomBytes(16)
  const key = await derive(password, salt)
  return `scrypt:${salt.toString('hex')}:${key.toString('hex')}`
}

export async function verifyPassword(password, hash) {
  const match = /^scrypt:([0-9a-f]{32}):([0-9a-f]{64})$/.exec(hash)
  const salt = match ? Buffer.from(match[1], 'hex') : dummySalt
  const key = await derive(password, salt)
  const stored = match ? Buffer.from(match[2], 'hex') : Buffer.alloc(32)
  return timingSafeEqual(key, stored) && Boolean(match)
}
