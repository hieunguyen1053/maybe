import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import bcrypt from 'bcryptjs'

const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
const dummySalt = Buffer.from('ifinance-password', 'utf8')
const scryptPattern = /^scrypt:([0-9a-f]{32}):([0-9a-f]{64})$/
const bcryptPattern = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/

export function validPassword(password) {
  return typeof password === 'string' && Array.from(password).length >= 8 && Buffer.byteLength(password) <= 72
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

export function passwordNeedsRehash(hash) {
  return bcryptPattern.test(hash)
}

export async function verifyPassword(password, hash) {
  if (bcryptPattern.test(hash)) {
    if (Buffer.byteLength(password)>72) return false
    return bcrypt.compare(password,hash)
  }
  const match = scryptPattern.exec(hash)
  const salt = match ? Buffer.from(match[1], 'hex') : dummySalt
  const key = await derive(password, salt)
  const stored = match ? Buffer.from(match[2], 'hex') : Buffer.alloc(32)
  return timingSafeEqual(key, stored) && Boolean(match)
}
