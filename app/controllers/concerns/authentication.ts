import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { Secret, TOTP } from 'otpauth'
import { first, InputError, optional, required, rows, sql } from '../../models/application_record'
import { validPassword } from '../../models/user/password.mjs'
import type { Bindings, Environment, Scope, User } from '../../../config/worker_types'

type Ctx = Context<Environment>
type UserRow = User & { password_hash: string; otp_last_counter: number | null }
const cookieName = 'ifinance_session'
const hour = 3600
const month = 30 * 24 * hour
const now = () => Math.floor(Date.now() / 1000)
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export const auth = new Hono<Environment>()

export function randomToken() {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
}

export async function digest(value: string) {
  return Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))).toString('base64url')
}

export function emailAddress(input: unknown) {
  const email = required(input, 'Email', 254).toLowerCase()
  if (!emailPattern.test(email)) throw new InputError('Enter a valid email address.')
  return email
}

function secureCookie(c: Ctx) {
  return new URL(c.req.url).protocol === 'https:'
}

export const sameOrigin: MiddlewareHandler<Environment> = async (c, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return next()
  if (c.req.header('origin') !== new URL(c.req.url).origin) throw new InputError('Invalid request origin.', 403)
  return next()
}

export const signedIn: MiddlewareHandler<Environment> = async (c, next) => {
  const value = getCookie(c, cookieName)
  const sessionDigest = value ? await digest(value) : ''
  const user = value && await first<User & { sidebar_tab: string | null }>(c.env.DB, `SELECT u.id, u.email, u.name, u.role, u.active, u.otp_secret, u.theme, u.show_sidebar, u.default_period,
    u.onboarded_at,u.goals,u.rule_prompts_disabled,u.rule_prompt_dismissed_at,json_extract(s.settings, '$.account_sidebar_tab') AS sidebar_tab
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.digest = ? AND s.expires_at > ? AND u.active=1`, sessionDigest, now())
  if (!user) {
    const url = new URL(c.req.url)
    const next = url.pathname === '/oauth/authorize' && c.req.method === 'GET' ? '?next=' + encodeURIComponent(url.pathname + url.search) : ''
    return c.redirect('/sessions/new' + next, 303)
  }
  c.set('user', user)
  c.set('sessionDigest', sessionDigest)
  c.set('sidebarTab', user.sidebar_tab ?? 'asset')
  c.header('Cache-Control', 'no-store')
  if (!user.onboarded_at && !c.req.path.startsWith('/onboarding')) return c.redirect('/onboarding',303)
  return next()
}

export const ownerOnly: MiddlewareHandler<Environment> = async (c, next) => {
  if (c.get('user').role !== 'owner') throw new InputError('Only the owner can perform this action.', 403)
  return next()
}

export const apiAuth: MiddlewareHandler<Environment> = async (c, next) => {
  const bearer = /^Bearer ([\w.-]{1,256})$/i.exec(c.req.header('authorization') ?? '')?.[1]
  const key = c.req.header('x-api-key')
  const db = c.env.DB
  const value = bearer ?? key
  if (!value || value.length > 256) return c.json({ error: 'unauthorized', message: 'Access token or API key is invalid, expired, or missing' }, 401)

  type Credential = User & { scope: Scope; key_name?: string; key_created_at?: string; last_used_at?: string | null }
  const hashed = await digest(value)
  const result = bearer
    ? await first<Credential>(db, `SELECT u.id, u.email, u.name, u.role, u.active, u.otp_secret, u.theme, u.show_sidebar, u.default_period,u.onboarded_at,u.goals,u.rule_prompts_disabled,u.rule_prompt_dismissed_at,t.scope FROM oauth_tokens t
      JOIN users u ON u.id = t.user_id WHERE t.access_hash = ? AND t.expires_at > ? AND u.active=1`, hashed, now())
    : await first<Credential>(db, `SELECT u.id, u.email, u.name, u.role, u.active, u.otp_secret, u.theme, u.show_sidebar, u.default_period,u.onboarded_at,u.goals,u.rule_prompts_disabled,u.rule_prompt_dismissed_at,k.scope,
      k.name AS key_name, k.created_at AS key_created_at, k.last_used_at FROM api_keys k
      JOIN users u ON u.id = k.user_id WHERE k.digest = ? AND u.active=1`, hashed)
  if (!result) return c.json({ error: 'unauthorized', message: 'Access token or API key is invalid, expired, or missing' }, 401)
  if (!['GET', 'HEAD'].includes(c.req.method) && result.scope !== 'read_write')
    return c.json({ error: 'insufficient_scope', message: 'This action requires write access' }, 403)

  c.set('user', result)
  c.set('apiScope', result.scope)
  c.set('apiKey', null)
  c.header('Cache-Control', 'no-store')
  if (result.key_name && result.key_created_at) {
    const at = new Date().toISOString()
    await sql(db, 'UPDATE api_keys SET last_used_at = ? WHERE digest = ?', at, hashed).run()
    c.set('apiKey', { name: result.key_name, created_at: result.key_created_at, last_used_at: at })
  }
  return next()
}

function totp(user: Pick<User, 'email'>, secret: string) {
  return new TOTP({ issuer: 'iFinance', label: user.email, secret: Secret.fromBase32(secret) })
}

function counterFor(user: Pick<User, 'email'>, secret: string, code: string) {
  const timestamp = Date.now()
  const offset = totp(user, secret).validate({ token: code, timestamp, window: 1 })
  return offset === null ? null : Math.floor(timestamp / 30000) + offset
}

export function newMfaSetup(user: User) {
  const secret = new Secret({ size: 20 }).base32
  return { secret, uri: totp(user, secret).toString() }
}

export async function enableMfa(env: Bindings, user: User, password: unknown, secret: unknown, token: unknown) {
  const account = await authenticatePassword(env, user.email, password)
  if (!account || account.id !== user.id || account.otp_secret) throw new InputError('Unable to enable MFA.', 403)
  if (typeof secret !== 'string' || !/^[A-Z2-7]{32}$/.test(secret) || typeof token !== 'string')
    throw new InputError('Invalid MFA code.')
  const counter = counterFor(user, secret, token.trim())
  if (counter === null) throw new InputError('Invalid MFA code.')
  const codes = Array.from({ length: 8 }, () => Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString('hex'))
  const hashedCodes = await Promise.all(codes.map(digest))
  await env.DB.batch([
    sql(env.DB, 'UPDATE users SET otp_secret = ?, otp_last_counter = ? WHERE id = ?', secret, counter, user.id),
    sql(env.DB, 'DELETE FROM recovery_codes WHERE user_id = ?', user.id),
    ...hashedCodes.map((hash) => sql(env.DB, 'INSERT INTO recovery_codes(user_id, digest) VALUES (?, ?)', user.id, hash)),
  ])
  return codes
}

async function verifyMfa(db: D1Database, user: UserRow, code: unknown) {
  if (!user.otp_secret) return true
  if (typeof code !== 'string') return false
  const token = code.trim()
  if (/^[0-9]{6}$/.test(token)) {
    const counter = counterFor(user, user.otp_secret, token)
    if (counter === null) return false
    const updated = await sql(db, `UPDATE users SET otp_last_counter = ? WHERE id = ? AND otp_secret = ?
      AND (otp_last_counter IS NULL OR otp_last_counter < ?)`, counter, user.id, user.otp_secret, counter).run()
    return updated.meta.changes === 1
  }
  if (!/^[a-f0-9]{16}$/.test(token)) return false
  return (await sql(db, 'DELETE FROM recovery_codes WHERE user_id = ? AND digest = ?', user.id, await digest(token)).run()).meta.changes === 1
}

export async function authenticatePassword(env: Bindings, email: string, password: unknown) {
  if (typeof password !== 'string' || new TextEncoder().encode(password).length > 256) return null
  const user = await first<UserRow>(env.DB, `SELECT id, email, name, role, active, password_hash, otp_secret, otp_last_counter, theme, show_sidebar, default_period,onboarded_at,goals,rule_prompts_disabled,rule_prompt_dismissed_at
    FROM users WHERE email = ? AND active=1`, email)
  const verified = await env.COMPUTE.getByName('passwords').verify(password, user?.password_hash ?? '')
  return verified ? user : null
}

async function guardAttempts(c: Ctx, identity: string) {
  const time = now()
  const window = Math.floor(time / 900)
  const address = c.req.header('cf-connecting-ip') ?? 'local'
  const [byAddress, byUser] = await Promise.all([digest(`address:${window}:${address}`), digest(`login:${window}:${address}:${identity}`)])
  const statement = `INSERT INTO login_attempts(bucket,count,expires_at) VALUES (?,1,?)
    ON CONFLICT(bucket) DO UPDATE SET count = count + 1 WHERE count < ? RETURNING count`
  const results = await c.env.DB.batch([
    sql(c.env.DB, statement, byAddress, (window + 1) * 900, 40),
    sql(c.env.DB, statement, byUser, (window + 1) * 900, 10),
  ])
  if (results.some((result) => !result.results.length)) throw new InputError('Too many attempts. Try again later.', 429)
}

async function verifiedLoginPassword(c: Ctx, data: Record<string, unknown>) {
  const email = emailAddress(data.email)
  await guardAttempts(c, email)
  const user = await authenticatePassword(c.env, email, data.password)
  if (!user) throw new InputError('Invalid email or password.', 401)
  return user
}

export async function loginUser(c: Ctx, data: Record<string, unknown>) {
  const user = await verifiedLoginPassword(c, data)
  if (!await verifyMfa(c.env.DB, user, data.otp_code))
    throw new InputError('Two-factor authentication required.', 401)
  return user
}

const challengeCookie = 'ifinance_mfa'
export async function startWebLogin(c: Ctx, data: Record<string, unknown>, next?: string) {
  const user = await verifiedLoginPassword(c, data)
  if (!user.otp_secret) {
    await createSession(c, user)
    return false
  }
  const token = randomToken()
  await sql(c.env.DB, 'INSERT INTO mfa_challenges(digest,user_id,password_hash,next,expires_at) VALUES (?,?,?,?,?)',
    await digest(token), user.id, user.password_hash, next ?? null, now() + 300).run()
  setCookie(c, challengeCookie, token, { path: '/mfa/verify', httpOnly: true, secure: secureCookie(c), sameSite: 'Lax', maxAge: 300 })
  return true
}

async function mfaChallenge(c: Ctx) {
  const token = getCookie(c, challengeCookie)
  if (!token) return null
  return first<UserRow & { challenge_digest: string; next: string | null }>(c.env.DB,
    `SELECT u.*, m.digest AS challenge_digest, m.next FROM mfa_challenges m JOIN users u ON u.id=m.user_id
       WHERE m.digest=? AND m.expires_at>? AND u.password_hash=m.password_hash AND u.otp_secret IS NOT NULL AND u.active=1`, await digest(token), now())
}

export async function hasMfaChallenge(c: Ctx) { return Boolean(await mfaChallenge(c)) }

export async function finishWebLogin(c: Ctx, code: unknown) {
  const user = await mfaChallenge(c)
  if (!user) throw new InputError('Sign in to your account again.', 401)
  await guardAttempts(c, 'mfa:' + user.id)
  if (!await verifyMfa(c.env.DB, user, code)) throw new InputError('Invalid verification code.', 422)
  const consumed = await sql(c.env.DB, 'DELETE FROM mfa_challenges WHERE digest=?', user.challenge_digest).run()
  if (consumed.meta.changes !== 1) throw new InputError('Sign in to your account again.', 401)
  deleteCookie(c, challengeCookie, { path: '/mfa/verify', httpOnly: true, secure: secureCookie(c), sameSite: 'Lax' })
  await createSession(c, user)
  return user.next ?? '/'
}

export async function createSession(c: Ctx, user: UserRow) {
  const token = randomToken()
  const expiresAt = now() + month
  const stored = await sql(c.env.DB, 'INSERT INTO sessions(digest,user_id,expires_at) SELECT ?,id,? FROM users WHERE id=? AND password_hash=? AND active=1',
    await digest(token), expiresAt, user.id, user.password_hash).run()
  if (stored.meta.changes !== 1) throw new InputError('Your session changed. Try again.', 401)
  setCookie(c, cookieName, token, { path: '/', httpOnly: true, secure: secureCookie(c), sameSite: 'Lax', maxAge: month })
}

export async function signOut(c: Ctx) {
  const token = getCookie(c, cookieName)
  if (token) await sql(c.env.DB, 'DELETE FROM sessions WHERE digest = ?', await digest(token)).run()
  deleteCookie(c, cookieName, { path: '/', httpOnly: true, secure: secureCookie(c), sameSite: 'Lax' })
}

export async function createMember(env: Bindings, data: Record<string, unknown>) {
  const email = emailAddress(data.email)
  const name = required(data.name, 'Name', 120)
  if (await first(env.DB, 'SELECT id FROM users WHERE email = ?', email)) throw new InputError('An account already uses this email.', 409)
  const password = validNewPassword(data.password)
  const hash = await env.COMPUTE.getByName('passwords').hash(password)
  await sql(env.DB, `INSERT INTO users(id, email, name, password_hash) VALUES (?, ?, ?, ?)`, crypto.randomUUID(), email, name, hash).run()
}

function validNewPassword(input: unknown) {
  if (!validPassword(input)) throw new InputError('Password must be at least 8 characters and no more than 256 bytes.')
  return input as string
}

export async function changePassword(env: Bindings, user: User, data: Record<string, unknown>) {
  const old = await authenticatePassword(env, user.email, data.current_password)
  if (!old) throw new InputError('Current password is incorrect.', 403)
  const next = await env.COMPUTE.getByName('passwords').hash(validNewPassword(data.password))
  const saved = await sql(env.DB, 'UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?',
    next, user.id, old.password_hash).run()
  if (saved.meta.changes !== 1) throw new InputError('The password changed. Try again.', 409)
}

export async function resetMember(env: Bindings, id: string, password: unknown) {
  if (!await first(env.DB, "SELECT id FROM users WHERE id = ? AND role = 'member' AND active=1", id))
    throw new InputError('Member not found.', 404)
  const next = await env.COMPUTE.getByName('passwords').hash(validNewPassword(password))
  const db = env.DB
  await db.batch([
    sql(db, "UPDATE users SET password_hash = ? WHERE id = ? AND role = 'member' AND active=1", next, id),
    sql(db, 'DELETE FROM sessions WHERE user_id = ?', id),
    sql(db, 'DELETE FROM oauth_tokens WHERE user_id = ?', id),
    sql(db, 'DELETE FROM oauth_codes WHERE user_id = ?', id),
    sql(db, 'DELETE FROM mfa_challenges WHERE user_id = ?', id),
  ])
}

export async function deactivateMember(env:Bindings,id:string) {
  const member=await first<{id:string;email:string;role:string;active:number}>(env.DB,'SELECT id,email,role,active FROM users WHERE id=?',id)
  if(!member || member.role!=='member' || !member.active) throw new InputError('Member not found.',404)
  const [local,domain]=member.email.split('@')
  const maskedEmail=`${local}-deactivated-${crypto.randomUUID()}@${domain}`
  const db=env.DB
  await db.batch([
    sql(db,'UPDATE users SET active=0,email=? WHERE id=? AND role=\'member\' AND active=1',maskedEmail,id),
    sql(db,'DELETE FROM sessions WHERE user_id=?',id),
    sql(db,'DELETE FROM oauth_tokens WHERE user_id=?',id),
    sql(db,'DELETE FROM oauth_codes WHERE user_id=?',id),
    sql(db,'DELETE FROM oauth_clients WHERE owner_id=?',id),
    sql(db,'DELETE FROM api_keys WHERE user_id=?',id),
    sql(db,'DELETE FROM recovery_codes WHERE user_id=?',id),
    sql(db,'DELETE FROM mfa_challenges WHERE user_id=?',id),
    sql(db,'DELETE FROM avatars WHERE user_id=?',id),
  ])
}

export async function createApiKey(env: Bindings, user: User, data: Record<string, unknown>) {
  const token = randomToken()
  await sql(env.DB, 'INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,?,?,?,?)',
    await digest(token), crypto.randomUUID(), user.id, required(data.name, 'API key name', 120), scopeValue(data.scope)).run()
  return token
}

export function scopeValue(value: unknown): Scope {
  return value === 'read_write' ? 'read_write' : 'read'
}

type Client = { id: string; owner_id: string; name: string; secret_hash: string; redirect_uri: string; scope: Scope }
function redirectUri(value: unknown) {
  const target = required(value, 'Redirect URI', 500)
  let parsed: URL
  try { parsed = new URL(target) } catch { throw new InputError('Invalid redirect URI.') }
  if (parsed.hash || parsed.username || parsed.password || !(parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))))
    throw new InputError('Redirect URI must use HTTPS or localhost.')
  return target
}

export async function createOAuthClient(env: Bindings, user: User, data: Record<string, unknown>) {
  const secret = randomToken()
  const id = crypto.randomUUID()
  await sql(env.DB, 'INSERT INTO oauth_clients(id,owner_id,name,secret_hash,redirect_uri,scope) VALUES (?,?,?,?,?,?)',
    id, user.id, required(data.name, 'Application name', 120), await digest(secret), redirectUri(data.redirect_uri), scopeValue(data.scope)).run()
  return { id, secret }
}

export async function authorizeClient(c: Ctx, data: Record<string, string>) {
  const client = await first<Client>(c.env.DB, 'SELECT * FROM oauth_clients WHERE id = ?', data.client_id ?? '')
  if (!client || client.redirect_uri !== data.redirect_uri || data.response_type !== 'code' ||
    data.code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(data.code_challenge ?? '') ||
    !['read', 'read_write'].includes(data.scope ?? 'read') || (data.scope === 'read_write' && client.scope !== 'read_write'))
    throw new InputError('Invalid OAuth request.', 400)
  return client
}

export async function issueCode(c: Ctx, client: Client, data: Record<string, string>) {
  const code = randomToken()
  await sql(c.env.DB, 'INSERT INTO oauth_codes(digest,user_id,client_id,scope,challenge,expires_at) VALUES (?,?,?,?,?,?)',
    await digest(code), c.get('user').id, client.id, scopeValue(data.scope), data.code_challenge, now() + 300).run()
  const uri = new URL(client.redirect_uri)
  uri.searchParams.set('code', code)
  if (data.state) uri.searchParams.set('state', data.state)
  return uri.toString()
}

async function tokenPair() {
  const access_token = randomToken()
  const refresh_token = randomToken()
  const [access, refresh] = await Promise.all([digest(access_token), digest(refresh_token)])
  const created_at = now()
  return {
    access, refresh, expires: created_at + month, refreshExpires: created_at + 90 * 86400,
    response: { access_token, refresh_token, token_type: 'Bearer', expires_in: month, created_at },
  }
}

async function rotate(env: Bindings, old: string, clientId: string | null, device: string | null) {
  const pair = await tokenPair()
  const result = await sql(env.DB, `UPDATE oauth_tokens SET access_hash = ?, refresh_hash = ?, created_at = ?, expires_at = ?
    WHERE refresh_hash = ? AND client_id IS ? AND device_id IS ? AND refresh_expires_at > ?
      AND EXISTS(SELECT 1 FROM users u WHERE u.id=oauth_tokens.user_id AND u.active=1) RETURNING scope`,
    pair.access, pair.refresh, pair.response.created_at, pair.expires, await digest(old), clientId, device, now()).first<{ scope: Scope }>()
  return result ? { ...pair.response, scope: result.scope } : null
}

function mobileDevice(input: unknown) {
  if (!input || typeof input !== 'object') throw new InputError('Device information is required', 400)
  const data = input as Record<string, unknown>
  return required(data.device_id, 'Device ID', 180)
}

auth.post('/api/v1/auth/login', async (c) => {
  const data = await c.req.json<Record<string, unknown>>()
  let user: UserRow
  try { user = await loginUser(c, data) } catch (error) {
    if (error instanceof InputError && error.status === 401)
      return c.json(error.message.startsWith('Two-factor')
        ? { error: 'Two-factor authentication required', mfa_required: true }
        : { error: 'Invalid email or password' }, 401)
    throw error
  }
  const device = mobileDevice(data.device)
  const pair = await tokenPair()
  const [, issued] = await c.env.DB.batch([
    sql(c.env.DB, `DELETE FROM oauth_tokens WHERE user_id = ? AND device_id = ? AND client_id IS NULL
      AND EXISTS(SELECT id FROM users WHERE id = ? AND password_hash = ? AND active=1)`, user.id, device, user.id, user.password_hash),
    sql(c.env.DB, 'INSERT INTO oauth_tokens SELECT ?,?,id,NULL,?,?,?,?,? FROM users WHERE id=? AND password_hash=? AND active=1',
      pair.access, pair.refresh, device, 'read_write', pair.response.created_at, pair.expires, pair.refreshExpires, user.id, user.password_hash),
  ])
  if (issued.meta.changes !== 1) return c.json({ error: 'Invalid email or password' }, 401)
  c.header('Cache-Control', 'no-store')
  const [first_name, ...rest] = user.name.split(' ')
  return c.json({ ...pair.response, user: { id: user.id, email: user.email, first_name, last_name: rest.join(' ') } })
})

auth.post('/api/v1/auth/refresh', async (c) => {
  const data = await c.req.json<Record<string, unknown>>()
  const token = required(data.refresh_token, 'Refresh token', 256)
  const result = await rotate(c.env, token, null, mobileDevice(data.device))
  c.header('Cache-Control', 'no-store')
  return result ? c.json(result) : c.json({ error: 'Invalid refresh token' }, 401)
})

async function clientCredentials(c: Ctx, body: Record<string, unknown>) {
  let clientId = String(body.client_id ?? '')
  let clientSecret = String(body.client_secret ?? '')
  const basic = /^Basic (\S+)$/i.exec(c.req.header('authorization') ?? '')
  if (basic) {
    const credentials = Buffer.from(basic[1], 'base64').toString().split(':')
    clientId = credentials[0]
    clientSecret = credentials[1] ?? ''
  }
  const hash = await digest(clientSecret)
  return first<Client>(c.env.DB, 'SELECT * FROM oauth_clients WHERE id = ? AND secret_hash = ?', clientId, hash)
}

auth.post('/oauth/token', async (c) => {
  const body = await c.req.parseBody()
  const client = await clientCredentials(c, body)
  c.header('Cache-Control', 'no-store')
  if (!client) return c.json({ error: 'invalid_client' }, 401)
  if (body.grant_type === 'refresh_token') {
    if (typeof body.refresh_token !== 'string') return c.json({ error: 'invalid_request' }, 400)
    const result = await rotate(c.env, body.refresh_token, client.id, null)
    return result ? c.json(result) : c.json({ error: 'invalid_grant' }, 400)
  }
  const pair = await tokenPair()
  if (body.grant_type === 'client_credentials') {
    const scope = body.scope === 'read_write' ? 'read_write' : 'read'
    if (scope === 'read_write' && client.scope !== 'read_write') return c.json({ error: 'invalid_scope' }, 400)
    await sql(c.env.DB, 'INSERT INTO oauth_tokens VALUES (?,?,?,?,NULL,?,?,?,?)',
      pair.access, pair.refresh, client.owner_id, client.id, scope, pair.response.created_at, pair.expires, 0).run()
    return c.json({ access_token: pair.response.access_token, token_type: 'Bearer', expires_in: month, scope })
  }
  if (body.grant_type !== 'authorization_code') return c.json({ error: 'unsupported_grant_type' }, 400)
  if (typeof body.code !== 'string' || typeof body.code_verifier !== 'string' || !/^[\w.~\-]{43,128}$/.test(body.code_verifier) ||
    body.redirect_uri !== client.redirect_uri) return c.json({ error: 'invalid_grant' }, 400)
  const code = await digest(body.code)
  const challenge = await digest(body.code_verifier)
  const db = c.env.DB
  const [inserted] = await db.batch([
    sql(db, `INSERT INTO oauth_tokens
      SELECT ?, ?, oauth_codes.user_id, oauth_codes.client_id, NULL, oauth_codes.scope, ?, ?, ? FROM oauth_codes
      JOIN users u ON u.id=oauth_codes.user_id AND u.active=1
      WHERE oauth_codes.digest = ? AND oauth_codes.client_id = ? AND oauth_codes.challenge = ? AND oauth_codes.expires_at > ?`,
    pair.access, pair.refresh, pair.response.created_at, pair.expires, pair.refreshExpires, code, client.id, challenge, now()),
    sql(db, 'DELETE FROM oauth_codes WHERE digest = ? AND EXISTS(SELECT 1 FROM oauth_tokens WHERE access_hash = ?)', code, pair.access),
  ])
  if (inserted.meta.changes !== 1) return c.json({ error: 'invalid_grant' }, 400)
  return c.json(pair.response)
})

auth.post('/oauth/revoke', async (c) => {
  const data = await c.req.parseBody()
  const client = await clientCredentials(c, data)
  if (!client) return c.json({ error: 'invalid_client' }, 401)
  if (typeof data.token === 'string') {
    const token = await digest(data.token)
    await sql(c.env.DB, 'DELETE FROM oauth_tokens WHERE client_id = ? AND (access_hash = ? OR refresh_hash = ?)', client.id, token, token).run()
  }
  return c.body(null, 200)
})

export async function securitySettings(env: Bindings, user: User) {
  const keys = await rows<{ id: string; name: string; scope: Scope }>(env.DB, 'SELECT id,name,scope FROM api_keys WHERE user_id = ?', user.id)
  const clients = await rows<Client>(env.DB, 'SELECT id,name,scope,redirect_uri FROM oauth_clients WHERE owner_id = ?', user.id)
  return { keys, clients }
}

export async function revoke(env: Bindings, target: 'key' | 'client', id: string, user: User) {
  if (target === 'key') await sql(env.DB, 'DELETE FROM api_keys WHERE id = ? AND user_id = ?', id, user.id).run()
  else await sql(env.DB, 'DELETE FROM oauth_clients WHERE id = ? AND owner_id = ?', id, user.id).run()
}

export async function disableMfa(env: Bindings, user: User, password: unknown, token: unknown) {
  const current = await authenticatePassword(env, user.email, password)
  if (!current || !await verifyMfa(env.DB, current, token)) throw new InputError('Password or verification code is incorrect.', 403)
  await env.DB.batch([
    sql(env.DB, 'UPDATE users SET otp_secret = NULL, otp_last_counter = NULL WHERE id = ?', user.id),
    sql(env.DB, 'DELETE FROM recovery_codes WHERE user_id = ?', user.id),
  ])
}
