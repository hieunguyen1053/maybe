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
const oauthTokenLifetime = 365.2425 * 24 * hour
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
  const user = value && await first<User & { sidebar_tab: string|null; previous_path:string|null; ledger_revision:number }>(c.env.DB,`SELECT u.id,u.email,u.name,u.first_name,u.last_name,u.role,u.active,u.otp_secret,u.otp_required,u.theme,u.show_sidebar,u.default_period,
    u.onboarded_at,u.goals,u.set_onboarding_preferences_at,u.set_onboarding_goals_at,u.rule_prompts_disabled,u.rule_prompt_dismissed_at,
    COALESCE(json_extract(s.settings,'$.tab_preferences.account_sidebar_tab'),json_extract(s.settings,'$.account_sidebar_tab')) AS sidebar_tab,
    json_extract(s.settings,'$.return_to') AS previous_path,l.revision AS ledger_revision,f.locale AS family_locale
    FROM sessions s JOIN users u ON u.id=s.user_id JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    CROSS JOIN ledger_revision l WHERE l.id=1 AND s.digest=? AND s.expires_at>? AND u.active=1`,sessionDigest,now())
  if (!user) {
    const url = new URL(c.req.url)
    const next = url.pathname === '/oauth/authorize' && c.req.method === 'GET' ? '?next=' + encodeURIComponent(url.pathname + url.search) : ''
    return c.redirect('/sessions/new' + next, url.pathname==='/oauth/authorize/native'?302:303)
  }
  c.set('user', user)
  c.set('sessionDigest', sessionDigest)
  c.set('ledgerRevision',user.ledger_revision)
  c.set('sidebarTab', user.sidebar_tab && ['asset','liability','all'].includes(user.sidebar_tab) ? user.sidebar_tab : 'asset')
  c.header('Cache-Control', 'no-store')
  if (!user.onboarded_at && !/^\/(?:onboarding|settings|users|oauth)(?:\/|$)/.test(c.req.path)) return c.redirect('/onboarding',303)
  if (user.previous_path) {
    const url = new URL(c.req.url)
    if (c.req.method==='GET' && url.pathname+url.search===user.previous_path)
      await sql(c.env.DB,"UPDATE sessions SET settings=json_remove(settings,'$.return_to') WHERE digest=? AND json_extract(settings,'$.return_to')=?",sessionDigest,user.previous_path).run()
    else c.set('previousPath',user.previous_path)
  }
  return next()
}

export const ownerOnly: MiddlewareHandler<Environment> = async (c, next) => {
  if (c.get('user').role !== 'owner') throw new InputError('Only the owner can perform this action.', 403)
  return next()
}

export const apiAuth: MiddlewareHandler<Environment> = async (c, next) => {
  const authorization = c.req.header('authorization')
  const bearer = /^Bearer ([\w.-]{1,256})$/i.exec(authorization ?? '')?.[1]
  const key = c.req.header('x-api-key')
  const db = c.env.DB
  const value = authorization ? bearer : key
  const authenticationError = authorization
    ? 'Access token is invalid, expired, or missing required scope' : 'Access token or API key is invalid, expired, or missing'
  if (!value || value.length > 256) return c.json({error:'unauthorized',message:authenticationError},401)

  type Credential = User & { family_id:string;scope: Scope; client_credentials?:number;key_name?: string; key_created_at?: string; last_used_at?: string | null }
  const hashed = await digest(value)
  const result = bearer
    ? await first<Credential>(db, `SELECT u.id, u.email, u.name, u.role, u.active, u.otp_secret,u.otp_required, u.theme, u.show_sidebar, u.default_period,u.onboarded_at,u.goals,u.rule_prompts_disabled,u.rule_prompt_dismissed_at,u.family_id,t.scope,t.client_credentials FROM oauth_tokens t
      JOIN users u ON u.id=t.user_id JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
      WHERE t.access_hash=? AND t.expires_at>? AND u.active=1`,hashed,now())
    : await first<Credential>(db, `SELECT u.id, u.email, u.name, u.role, u.active, u.otp_secret,u.otp_required, u.theme, u.show_sidebar, u.default_period,u.onboarded_at,u.goals,u.rule_prompts_disabled,u.rule_prompt_dismissed_at,u.family_id,k.scope,
      k.name AS key_name, k.created_at AS key_created_at, k.last_used_at FROM api_keys k
      JOIN users u ON u.id=k.user_id JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
      WHERE k.digest=? AND k.revoked_at IS NULL AND u.active=1`,hashed)
  if (!result) return c.json({error:'unauthorized',message:authenticationError},401)
  if (result.client_credentials) return c.json({error:'unauthorized',message:'Access token is invalid - missing resource owner'},401)

  c.set('user', result)
  c.set('apiScope', result.scope)
  c.set('apiFamilyId',result.family_id)
  c.set('apiKey', null)
  c.header('Cache-Control', 'no-store')
  if (result.key_name && result.key_created_at) {
    const at = new Date().toISOString()
    await sql(db, 'UPDATE api_keys SET last_used_at = ? WHERE digest = ? AND revoked_at IS NULL', at, hashed).run()
    c.set('apiKey', { name: result.key_name, created_at: result.key_created_at, last_used_at: at })
    c.header('X-RateLimit-Limit', 'Infinity')
    c.header('X-RateLimit-Remaining', 'Infinity')
    c.header('X-RateLimit-Reset', '0')
  }
  if (!['GET', 'HEAD'].includes(c.req.method) && result.scope !== 'read_write')
    return c.json({error:'insufficient_scope',message:"This action requires the 'write' scope"},403)
  return next()
}

export const apiKeyAuth: MiddlewareHandler<Environment> = async (c, next) => {
  const bearer = /^Bearer ([\w.-]{1,256})$/i.exec(c.req.header('authorization') ?? '')?.[1]
  const headerKey = c.req.header('x-api-key')
  const value = bearer ?? headerKey
  if (!value || value.length > 256 || !/^[\w.-]+$/.test(value))
    return c.json({ error: 'unauthorized', message: 'A valid API key is required' }, 401)

  type Credential = User & { family_id:string;scope: Scope; key_name: string; key_created_at: string; last_used_at: string | null }
  const hashed = await digest(value)
  const result = await first<Credential>(c.env.DB, `SELECT u.id, u.email, u.name, u.role, u.active, u.otp_secret,u.otp_required, u.theme, u.show_sidebar, u.default_period,
    u.onboarded_at,u.goals,u.rule_prompts_disabled,u.rule_prompt_dismissed_at,u.family_id,k.scope,
    k.name AS key_name, k.created_at AS key_created_at, k.last_used_at
    FROM api_keys k JOIN users u ON u.id=k.user_id JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    WHERE k.digest = ? AND k.revoked_at IS NULL AND u.active=1`, hashed)
  if (!result) return c.json({ error: 'unauthorized', message: 'A valid API key is required' }, 401)

  const lastUsedAt = new Date().toISOString()
  await sql(c.env.DB, 'UPDATE api_keys SET last_used_at = ? WHERE digest = ? AND revoked_at IS NULL', lastUsedAt, hashed).run()
  c.set('user', result)
  c.set('apiScope', result.scope)
  c.set('apiFamilyId',result.family_id)
  c.set('apiKey', { name: result.key_name, created_at: result.key_created_at, last_used_at: lastUsedAt })
  c.header('Cache-Control', 'no-store')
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

export function newMfaSetup(user: User, secret = new Secret({ size: 20 }).base32) {
  return { secret, uri: totp(user, secret).toString() }
}

export async function enableMfa(env: Bindings, user: User, password: unknown, secret: unknown, token: unknown) {
  const account = await authenticatePassword(env, user.email, password)
  if (!account || account.id !== user.id || account.otp_required) throw new InputError('Unable to enable MFA.', 403)
  if (typeof secret !== 'string' || !/^[A-Z2-7]{32}$/.test(secret) || typeof token !== 'string')
    throw new InputError('Invalid MFA code.')
  const counter = counterFor(user, secret, token.trim())
  if (counter === null) throw new InputError('Invalid MFA code.')
  const codes = Array.from({ length: 8 }, () => Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString('hex'))
  const hashedCodes = await Promise.all(codes.map(digest))
  await env.DB.batch([
    sql(env.DB, 'UPDATE users SET otp_secret = ?, otp_required=1, otp_last_counter = ? WHERE id = ?', secret, counter, user.id),
    sql(env.DB, 'DELETE FROM recovery_codes WHERE user_id = ?', user.id),
    ...hashedCodes.map((hash) => sql(env.DB, 'INSERT INTO recovery_codes(user_id, digest) VALUES (?, ?)', user.id, hash)),
  ])
  return codes
}

export async function enablePendingMfa(env:Bindings,user:User,token:unknown) {
  const current=await first<UserRow>(env.DB,`SELECT id,email,name,role,active,password_hash,otp_secret,otp_required,otp_last_counter,theme,show_sidebar,
    default_period,onboarded_at,goals,rule_prompts_disabled,rule_prompt_dismissed_at FROM users WHERE id=? AND active=1`,user.id)
  if(!current?.otp_secret || current.otp_required || typeof token!=='string') throw new InputError('MFA setup is no longer available.',403)
  const counter=counterFor(current,current.otp_secret,token.trim())
  if(counter===null) throw new InputError('Invalid MFA code.')
  const codes=Array.from({length:8},()=>Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString('hex'))
  const hashes=await Promise.all(codes.map(digest))
  const updated=await sql(env.DB,'UPDATE users SET otp_required=1,otp_last_counter=? WHERE id=? AND otp_secret=? AND otp_required=0',counter,user.id,current.otp_secret).run()
  if(updated.meta.changes!==1) throw new InputError('MFA setup is no longer available.',409)
  await env.DB.batch([
    sql(env.DB,'DELETE FROM recovery_codes WHERE user_id=?',user.id),
    ...hashes.map((hash)=>sql(env.DB,'INSERT INTO recovery_codes(user_id,digest) VALUES (?,?)',user.id,hash)),
  ])
  return codes
}

export async function clearMfa(env:Bindings,user:User) {
  await env.DB.batch([
    sql(env.DB,'UPDATE users SET otp_secret=NULL,otp_required=0,otp_last_counter=NULL WHERE id=?',user.id),
    sql(env.DB,'DELETE FROM recovery_codes WHERE user_id=?',user.id),
    sql(env.DB,'DELETE FROM mfa_challenges WHERE user_id=?',user.id),
  ])
}

async function verifyMfa(db: D1Database, user: UserRow, code: unknown) {
  if (!user.otp_required) return true
  if (!user.otp_secret) return false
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
  const user = await first<UserRow>(env.DB, `SELECT id, email, name, role, active, password_hash, otp_secret, otp_required, otp_last_counter, theme, show_sidebar, default_period,onboarded_at,goals,rule_prompts_disabled,rule_prompt_dismissed_at
    FROM users WHERE email=? AND active=1 AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`, email)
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
  if (!user.otp_required) {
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
       WHERE m.digest=? AND m.expires_at>? AND u.password_hash=m.password_hash AND u.otp_required=1 AND u.active=1`, await digest(token), now())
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

export async function createMember(env: Bindings, ownerId:string, data: Record<string, unknown>) {
  const email = emailAddress(data.email)
  const name = required(data.name, 'Name', 120)
  const [firstName,...lastNameParts]=name.split(/\s+/)
  const lastName=lastNameParts.join(' ')||null
  if (await first(env.DB, 'SELECT id FROM users WHERE email = ?', email)) throw new InputError('An account already uses this email.', 409)
  const password = validNewPassword(data.password)
  const hash = await env.COMPUTE.getByName('passwords').hash(password)
  const saved = await sql(env.DB, `INSERT INTO users(id,email,name,first_name,last_name,password_hash,family_id)
    SELECT ?,?,?,?,?,?,u.family_id FROM users u JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    WHERE u.id=? AND u.active=1 AND u.role='owner'`,crypto.randomUUID(),email,name,firstName,lastName,hash,ownerId).run()
  if (!saved.meta.changes) throw new InputError('Only the owner can perform this action.',403)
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
  if (!await first(env.DB, `SELECT id FROM users WHERE id=? AND role='member' AND active=1
    AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`, id))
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

export async function createApiKey(env: Bindings, user: User, data: Record<string, unknown>) {
  const name = required(data.name,'API key name',120)
  const scope = data.scope
  if (scope!=='read'&&scope!=='read_write') throw new InputError('Select an API key permission level.')
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')
  const tokenDigest = await digest(token)
  const sealed=await encryptApiKeyDisplay(env,token)
  const db=env.DB,created=new Date().toISOString()
  const active = `SELECT u.id FROM users u JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id WHERE u.id=? AND u.active=1`
  const [,inserted] = await db.batch([
    sql(db,`UPDATE api_keys SET revoked_at=? WHERE revoked_at IS NULL AND user_id IN (${active})`,created,user.id),
    sql(db,`INSERT INTO api_keys(digest,id,user_id,name,scope,display_ciphertext,display_iv)
      SELECT ?,?,u.id,?,?,?,? FROM (${active}) u`,tokenDigest,crypto.randomUUID(),name,scope,sealed?.ciphertext??null,sealed?.iv??null,user.id),
  ])
  if (!inserted.meta.changes) throw new InputError('This account is no longer active.',403)
  return {token,tokenDigest,sealed:Boolean(sealed)}
}

export async function encryptApiKeyDisplay(env:Bindings,token:string) {
  const configured=env.API_KEY_ENCRYPTION_KEY
  const secret=typeof configured==='string'?configured:await configured?.get()
  if(!secret) return null
  const keyMaterial=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(secret))
  const key=await crypto.subtle.importKey('raw',keyMaterial,{name:'AES-GCM'},false,['encrypt'])
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode(token))
  return {ciphertext:Buffer.from(ciphertext).toString('base64url'),iv:Buffer.from(iv).toString('base64url')}
}

export async function decryptApiKeyDisplay(env:Bindings,ciphertext:string|null|undefined,iv:string|null|undefined) {
  const configured=env.API_KEY_ENCRYPTION_KEY
  if(!configured||!ciphertext||!iv) return null
  try {
    const secret=typeof configured==='string'?configured:await configured.get()
    if(!secret) return null
    const keyMaterial=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(secret))
    const key=await crypto.subtle.importKey('raw',keyMaterial,{name:'AES-GCM'},false,['decrypt'])
    const plaintext=await crypto.subtle.decrypt({name:'AES-GCM',iv:Buffer.from(iv,'base64url')},key,Buffer.from(ciphertext,'base64url'))
    return new TextDecoder().decode(plaintext)
  } catch { return null }
}

export function scopeValue(value: unknown): Scope {
  return value === 'read_write' ? 'read_write' : 'read'
}

type Client = { id: string; owner_id: string; name: string; secret_hash: string; redirect_uri: string; scope: Scope; confidential:number;
  client_kind:'user'|'mobile'; created_at:number|null; updated_at:number|null }
function redirectUri(value: unknown) {
  const target = required(value, 'Redirect URI', 2000)
  const targets=target.split(/\s+/).filter(Boolean)
  if(!targets.length) throw new InputError('Invalid redirect URI.')
  for(const item of targets) {
    if(item==='urn:ietf:wg:oauth:2.0:oob') continue
    let parsed:URL
    try { parsed=new URL(item) } catch { throw new InputError('Invalid redirect URI.') }
    if(parsed.hash||parsed.username||parsed.password||!parsed.protocol||
      ['javascript:','vbscript:','data:'].includes(parsed.protocol)||
      (parsed.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(parsed.hostname)))
      throw new InputError('Redirect URI is invalid or insecure.')
  }
  return targets.join('\n')
}

function confidentialValue(value:unknown, fallback=true) {
  if(value===undefined) return Number(fallback)
  const values=Array.isArray(value)?value:[value]
  return Number(values.some((item)=>item==='1'||item===true||item==='true'))
}

export async function createOAuthClient(env: Bindings, user: User, data: Record<string, unknown>) {
  const secret = randomToken()
  const id = crypto.randomUUID()
  const confidential=confidentialValue(data.confidential)
  const created = await sql(env.DB,`INSERT INTO oauth_clients(id,owner_id,name,secret_hash,redirect_uri,scope,client_kind,confidential)
    SELECT ?,u.id,?,?,?,?,'user',? FROM users u JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    WHERE u.id=? AND u.active=1 AND u.role='owner'`,id,required(data.name,'Application name',120),await digest(secret),
    redirectUri(data.redirect_uri),scopeValue(data.scope),confidential,user.id).run()
  if (!created.meta.changes) throw new InputError('Only the owner can perform this action.',403)
  return { id, secret }
}

export async function updateOAuthClient(env:Bindings,user:User,id:string,data:Record<string,unknown>) {
  const existing=await first<Client>(env.DB,"SELECT * FROM oauth_clients WHERE id=? AND owner_id=? AND client_kind='user'",id,user.id)
  if(!existing) throw new InputError('OAuth application not found.',404)
  const confidential=confidentialValue(data.confidential,Boolean(existing.confidential))
  const result=await sql(env.DB,"UPDATE oauth_clients SET name=?,redirect_uri=?,scope=?,confidential=?,updated_at=unixepoch() WHERE id=? AND owner_id=? AND client_kind='user'",
    required(data.name,'Application name',120),redirectUri(data.redirect_uri),scopeValue(data.scope),confidential,id,user.id).run()
  if(result.meta.changes!==1) throw new InputError('OAuth application not found.',404)
}

export async function oauthApplication(env:Bindings,user:User,id:string) {
  return first<Client>(env.DB,"SELECT * FROM oauth_clients WHERE id=? AND owner_id=? AND client_kind='user'",id,user.id)
}

function webOAuthClient(db:D1Database,id:string) {
  return first<Client>(db,`SELECT c.* FROM oauth_clients c JOIN users u ON u.id=c.owner_id
    JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    WHERE c.id=? AND c.client_kind='user' AND u.active=1`,id)
}

export async function authorizeClient(c: Ctx, data: Record<string, string>) {
  const client = await webOAuthClient(c.env.DB,data.client_id??'')
  const challenge=data.code_challenge ?? ''
  const challengeMethod=data.code_challenge_method || (challenge ? 'plain' : '')
  const requestedScope=data.scope || 'read'
  const responseMode=data.response_mode||'query'
  if (!client || !client.redirect_uri.split(/\s+/).includes(data.redirect_uri) || data.response_type !== 'code' ||
    (!client.confidential&&!challenge) ||
    (challenge ? (!/^[\w.~\-]{43,128}$/.test(challenge) || !['plain','S256'].includes(challengeMethod)) : Boolean(challengeMethod)) ||
    !['query','fragment','form_post'].includes(responseMode) ||
    !['read', 'read_write'].includes(requestedScope) || (requestedScope === 'read_write' && client.scope !== 'read_write'))
    throw new InputError('Invalid OAuth request.', 400)
  return client
}

export async function issueCode(c: Ctx, client: Client, data: Record<string, string>) {
  const code = randomToken()
  const challenge=data.code_challenge ?? ''
  const storedChallenge=challenge && (data.code_challenge_method || 'plain')==='plain' ? 'plain:'+challenge : challenge
  await sql(c.env.DB, 'INSERT INTO oauth_codes(digest,user_id,client_id,scope,challenge,expires_at,redirect_uri) VALUES (?,?,?,?,?,?,?)',
    await digest(code), c.get('user').id, client.id, scopeValue(data.scope), storedChallenge, now() + 600,data.redirect_uri).run()
  return code
}

async function tokenPair(accessLifetime = month) {
  const access_token = randomToken()
  const refresh_token = randomToken()
  const [access, refresh] = await Promise.all([digest(access_token), digest(refresh_token)])
  const created_at = now()
  return {
    access, refresh, expires: created_at + accessLifetime,
    response: { access_token, refresh_token, token_type: 'Bearer', expires_in: accessLifetime, created_at },
  }
}

async function rotate(env: Bindings, old: string, clientId: string | null, device: string | null, accessLifetime = month) {
  const pair = await tokenPair(accessLifetime)
  const result = await sql(env.DB, `UPDATE oauth_tokens SET access_hash = ?, refresh_hash = ?, created_at = ?, expires_at = ?
    WHERE refresh_hash = ? AND client_id IS ? AND device_id IS ? AND client_credentials=0
      AND EXISTS(SELECT 1 FROM users u WHERE u.id=oauth_tokens.user_id AND u.active=1) RETURNING scope`,
    pair.access, pair.refresh, pair.response.created_at, pair.expires, await digest(old), clientId, device).first<{ scope: Scope }>()
  return result ? { ...pair.response, scope: result.scope } : null
}

async function rotateMobile(env:Bindings,old:string,deviceId:string) {
  const pair=await tokenPair()
  const timestamp = new Date().toISOString()
  const db = env.DB
  const [rotated] = await db.batch([
    sql(db,`UPDATE oauth_tokens SET access_hash=?,refresh_hash=?,created_at=?,expires_at=?
      WHERE refresh_hash=? AND device_id=? AND client_credentials=0
        AND (client_id IS NULL OR client_id IN (SELECT id FROM oauth_clients WHERE client_kind='mobile'))
        AND EXISTS(SELECT 1 FROM users u WHERE u.id=oauth_tokens.user_id AND u.active=1) RETURNING access_hash`,
    pair.access,pair.refresh,pair.response.created_at,pair.expires,await digest(old),deviceId),
    sql(db,`UPDATE mobile_devices SET last_seen_at=?,updated_at=? WHERE device_id=?
      AND user_id=(SELECT user_id FROM oauth_tokens WHERE access_hash=?)`,timestamp,timestamp,deviceId,pair.access),
  ])
  return rotated.results.length===1?pair.response:null
}

type MobileDeviceInfo = {device_id:string;device_name:string;device_type:'ios'|'android';os_version:string;app_version:string}

function mobileDeviceInfo(input: unknown):MobileDeviceInfo {
  if (!input || typeof input !== 'object') throw new InputError('Device information is required', 400)
  const data = input as Record<string, unknown>
  const fields={device_id:180,device_name:180,device_type:32,os_version:80,app_version:80} as const
  const result=Object.fromEntries(Object.entries(fields).map(([key,max])=>{
    const value=data[key]
    if(typeof value!=='string'||!value.trim()||value.trim().length>max) throw new InputError('Device information is required',400)
    return [key,value.trim()]
  })) as Omit<MobileDeviceInfo,'device_type'> & {device_type:string}
  if(result.device_type!=='ios'&&result.device_type!=='android') throw new InputError('Device information is required',400)
  return result as MobileDeviceInfo
}

function mobileDeviceId(input:unknown) {
  if(!input||typeof input!=='object') throw new InputError('Device information is required',400)
  const deviceId=(input as Record<string,unknown>).device_id
  if(typeof deviceId!=='string'||!deviceId.trim()||deviceId.trim().length>180)
    throw new InputError('Device information is required',400)
  return deviceId.trim()
}

async function issueMobileTokens(db:D1Database,user:UserRow,device:MobileDeviceInfo) {
  const timestamp = new Date().toISOString()
  const clientId = crypto.randomUUID()
  const pair = await tokenPair()
  const actor = 'SELECT id FROM users WHERE id=? AND password_hash=? AND active=1'
  const actorBindings = [user.id,user.password_hash] as const
  const savedClient = 'SELECT oauth_client_id FROM mobile_devices WHERE user_id=? AND device_id=?'
  const deviceBindings = [user.id,device.device_id] as const
  const [,,,issued] = await db.batch([
    sql(db,`INSERT INTO oauth_clients(id,owner_id,name,secret_hash,redirect_uri,scope,client_kind,confidential)
      SELECT ?,u.id,?,?,'maybe://oauth/callback','read_write','mobile',0 FROM (${actor}) u WHERE (${savedClient}) IS NULL`,
      clientId,'Mobile App - '+device.device_id,await digest(randomToken()),...actorBindings,...deviceBindings),
    sql(db,`INSERT INTO mobile_devices(id,user_id,device_id,device_name,device_type,os_version,app_version,last_seen_at,created_at,updated_at,oauth_client_id)
      SELECT ?,u.id,?,?,?,?,?,?,?,?,COALESCE((${savedClient}),?) FROM (${actor}) u WHERE 1=1
      ON CONFLICT(user_id,device_id) DO UPDATE SET device_name=excluded.device_name,device_type=excluded.device_type,
        os_version=excluded.os_version,app_version=excluded.app_version,last_seen_at=excluded.last_seen_at,
        updated_at=excluded.updated_at,oauth_client_id=excluded.oauth_client_id`,
      crypto.randomUUID(),device.device_id,device.device_name,device.device_type,device.os_version,device.app_version,
      timestamp,timestamp,timestamp,...deviceBindings,clientId,...actorBindings),
    sql(db,`DELETE FROM oauth_tokens WHERE user_id=? AND device_id=? AND EXISTS(${actor})`,...deviceBindings,...actorBindings),
    sql(db,`INSERT INTO oauth_tokens(access_hash,refresh_hash,user_id,client_id,device_id,scope,created_at,expires_at,refresh_expires_at)
      SELECT ?,?,u.id,d.oauth_client_id,d.device_id,'read_write',?,?,NULL FROM mobile_devices d JOIN (${actor}) u ON u.id=d.user_id
      WHERE d.device_id=? AND d.oauth_client_id IS NOT NULL`,pair.access,pair.refresh,pair.response.created_at,pair.expires,...actorBindings,device.device_id),
  ])
  return issued.meta.changes===1?pair.response:null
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
  const device = mobileDeviceInfo(data.device)
  const issued = await issueMobileTokens(c.env.DB,user,device)
  if (!issued) return c.json({ error: 'Invalid email or password' }, 401)
  c.header('Cache-Control', 'no-store')
  const first_name=user.first_name??null
  const last_name=user.last_name??null
  return c.json({ ...issued, user: { id: user.id, email: user.email, first_name, last_name } })
})

auth.post('/api/v1/auth/refresh', async (c) => {
  const data = await c.req.json<Record<string, unknown>>()
  if (typeof data.refresh_token !== 'string' || !data.refresh_token.trim())
    return c.json({ error: 'Refresh token is required' }, 400)
  const token = data.refresh_token.trim()
  if (token.length > 256) return c.json({ error: 'Invalid refresh token' }, 401)
  const deviceId=mobileDeviceId(data.device)
  const result=await rotateMobile(c.env,token,deviceId)
  c.header('Cache-Control', 'no-store')
  return result ? c.json(result) : c.json({ error: 'Invalid refresh token' }, 401)
})

export async function clientCredentials(c:Ctx,body:Record<string,unknown>,{allowPublicBasic=false}={}) {
  let clientId = String(body.client_id ?? '')
  let clientSecret = String(body.client_secret ?? '')
  const basic = /^Basic (\S+)$/i.exec(c.req.header('authorization') ?? '')
  if (basic) {
    const credentials = Buffer.from(basic[1], 'base64').toString().split(':')
    clientId = credentials[0]
    clientSecret = credentials[1] ?? ''
  }
  const client=await webOAuthClient(c.env.DB,clientId)
  if(!client) return null
  if(!client.confidential&&((basic&&!allowPublicBasic)||clientSecret.length>0)) return null
  if(client.confidential&&await digest(clientSecret)!==client.secret_hash) return null
  return client
}

auth.post('/oauth/token', async (c) => {
  const body = await c.req.parseBody()
  const client = await clientCredentials(c, body)
  c.header('Cache-Control', 'no-store')
  if (!client) return c.json({ error: 'invalid_client' }, 401)
  if (body.grant_type === 'refresh_token') {
    if (typeof body.refresh_token !== 'string' || !body.refresh_token.trim()) return c.json({ error: 'invalid_request' }, 400)
    const result = await rotate(c.env, body.refresh_token, client.id, null, oauthTokenLifetime)
    return result ? c.json(result) : c.json({ error: 'invalid_grant' }, 400)
  }
  if (body.grant_type === 'client_credentials') {
    if(!client.confidential) return c.json({error:'unauthorized_client'},400)
    const rawScope = body.scope === undefined || body.scope === '' ? 'read' : body.scope
    if (typeof rawScope !== 'string' || !['read','read_write'].includes(rawScope))
      return c.json({ error: 'invalid_scope' }, 400)
    const scope = rawScope as Scope
    if (scope === 'read_write' && client.scope !== 'read_write') return c.json({ error: 'invalid_scope' }, 400)
    const pair = await tokenPair(oauthTokenLifetime)
    const created = await sql(c.env.DB,`INSERT INTO oauth_tokens (access_hash,refresh_hash,user_id,client_id,device_id,scope,created_at,expires_at,refresh_expires_at,client_credentials)
      SELECT ?,?,c.owner_id,c.id,NULL,?,?,?,?,1 FROM oauth_clients c JOIN users u ON u.id=c.owner_id
      WHERE c.id=? AND c.confidential=1 AND c.secret_hash=? AND u.active=1`,pair.access,pair.refresh,scope,pair.response.created_at,
      pair.expires,pair.expires,client.id,client.secret_hash).run()
    if (!created.meta.changes) return c.json({error:'invalid_client'},401)
    return c.json({access_token:pair.response.access_token,token_type:'Bearer',expires_in:pair.response.expires_in,scope,created_at:pair.response.created_at})
  }
  if (body.grant_type !== 'authorization_code') return c.json({ error: 'unsupported_grant_type' }, 400)
  if (typeof body.code !== 'string' || typeof body.redirect_uri!=='string' ||
      !client.redirect_uri.split(/\s+/).includes(body.redirect_uri)) return c.json({ error: 'invalid_grant' }, 400)
  const code = await digest(body.code)
  const db = c.env.DB
  const codeRecord=await first<{challenge:string;redirect_uri:string}>(db,'SELECT challenge,redirect_uri FROM oauth_codes WHERE digest=? AND client_id=? AND expires_at> ?',code,client.id,now())
  if(!codeRecord||body.redirect_uri!==codeRecord.redirect_uri) return c.json({error:'invalid_grant'},400)
  if(codeRecord.challenge) {
    if(typeof body.code_verifier!=='string'||!/^[\w.~\-]{43,128}$/.test(body.code_verifier))
      return c.json({error:'invalid_grant'},400)
    const plainChallenge=codeRecord.challenge.startsWith('plain:')?codeRecord.challenge.slice('plain:'.length):null
    const expected=plainChallenge ?? codeRecord.challenge
    const actual=plainChallenge!==null?body.code_verifier:await digest(body.code_verifier)
    if(actual!==expected) return c.json({error:'invalid_grant'},400)
  }
  const pair = await tokenPair(oauthTokenLifetime)
  const [inserted] = await db.batch([
    sql(db, `INSERT INTO oauth_tokens(access_hash,refresh_hash,user_id,client_id,device_id,scope,created_at,expires_at,refresh_expires_at)
      SELECT ?, ?, oauth_codes.user_id, oauth_codes.client_id, NULL, oauth_codes.scope, ?, ?, NULL FROM oauth_codes
      JOIN users u ON u.id=oauth_codes.user_id AND u.active=1
      WHERE oauth_codes.digest = ? AND oauth_codes.client_id = ? AND oauth_codes.expires_at > ?
      RETURNING scope`,
    pair.access, pair.refresh, pair.response.created_at, pair.expires, code, client.id, now()),
    sql(db, 'DELETE FROM oauth_codes WHERE digest = ? AND EXISTS(SELECT 1 FROM oauth_tokens WHERE access_hash = ?)', code, pair.access),
  ])
  if (inserted.meta.changes !== 1) return c.json({ error: 'invalid_grant' }, 400)
  const scope=(inserted.results[0] as {scope?:Scope}|undefined)?.scope ?? scopeValue(body.scope)
  return c.json({ ...pair.response, scope })
})

auth.post('/oauth/revoke', async (c) => {
  const data = await c.req.parseBody()
  const client = await clientCredentials(c, data)
  const unauthorized = () => c.json({error:'unauthorized_client',error_description:'You are not authorized to revoke this token'},403)
  if (!client) return unauthorized()
  if (typeof data.token !== 'string' || !data.token || data.token.length > 256) return c.json({})

  const hash=await digest(data.token)
  const lookup=(column:'access_hash'|'refresh_hash')=>first<{
    access_hash:string;client_id:string|null;expires_at:number
  }>(c.env.DB,`SELECT t.access_hash,t.client_id,t.expires_at FROM oauth_tokens t
    JOIN users u ON u.id=t.user_id JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    WHERE u.active=1 AND t.${column}=?`,hash)
  let token:{access_hash:string;client_id:string|null;expires_at:number}|null=null
  let refresh=false
  if(data.token_type_hint==='refresh_token') {
    token=await lookup('refresh_hash')
    refresh=Boolean(token)
  } else {
    token=await lookup('access_hash')
    if(!token) {
      token=await lookup('refresh_hash')
      refresh=Boolean(token)
    }
  }
  if(!token) return c.json({})

  if(token.client_id) {
    const owner=await first<{confidential:number}>(c.env.DB,'SELECT confidential FROM oauth_clients WHERE id=?',token.client_id)
    if(owner?.confidential===1&&token.client_id!==client.id) return unauthorized()
  }

  // Doorkeeper only revokes an access token while it is accessible. A refresh
  // token can still be revoked after its paired access token has expired.
  if(refresh||token.expires_at>now())
    await sql(c.env.DB,'DELETE FROM oauth_tokens WHERE access_hash=?',token.access_hash).run()
  return c.json({})
})

auth.get('/oauth/token/info',async(c)=>{
  const tokenValue = /^Bearer ([\w.-]+)$/i.exec(c.req.header('Authorization')??'')?.[1]??
    c.req.query('access_token')??c.req.query('bearer_token')
  const time = now()
  const token = tokenValue&&tokenValue.length<=256&&await first<{user_id:string;client_id:string|null;scope:Scope;created_at:number;
    expires_at:number;client_credentials:number}>(c.env.DB,`SELECT t.user_id,t.client_id,t.scope,t.created_at,t.expires_at,t.client_credentials
    FROM oauth_tokens t JOIN users u ON u.id=t.user_id JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    WHERE t.access_hash=? AND t.expires_at>? AND u.active=1`,await digest(tokenValue),time)
  c.header('Cache-Control','no-store, no-cache')
  if (!token) {
    const message = 'The access token is invalid'
    c.header('WWW-Authenticate',`Bearer realm="Doorkeeper", error="invalid_token", error_description="${message}"`)
    return c.json({error:'invalid_token',error_description:message},401)
  }
  return c.json({resource_owner_id:token.client_credentials?null:token.user_id,scope:[token.scope],expires_in:token.expires_at-time,
    application:{uid:token.client_id},created_at:token.created_at})
})

export async function securitySettings(env: Bindings, user: User) {
  const keys = await rows<{ id: string; name: string; scope: Scope }>(env.DB, 'SELECT id,name,scope FROM api_keys WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC', user.id)
  const clients = await rows<Client>(env.DB, "SELECT id,name,scope,redirect_uri,client_kind FROM oauth_clients WHERE owner_id = ? AND client_kind='user'", user.id)
  return { keys, clients }
}

export async function revoke(env: Bindings, target: 'key' | 'client', id: string, user: User) {
  if (target === 'key') await sql(env.DB, 'UPDATE api_keys SET revoked_at=? WHERE id = ? AND user_id = ? AND revoked_at IS NULL', new Date().toISOString(),id,user.id).run()
  else await sql(env.DB, "DELETE FROM oauth_clients WHERE id = ? AND owner_id = ? AND client_kind='user'", id, user.id).run()
}

export async function disableMfa(env: Bindings, user: User, password: unknown, token: unknown) {
  const current = await authenticatePassword(env, user.email, password)
  if (!current || !await verifyMfa(env.DB, current, token)) throw new InputError('Password or verification code is incorrect.', 403)
  await env.DB.batch([
    sql(env.DB, 'UPDATE users SET otp_secret = NULL, otp_required=0, otp_last_counter = NULL WHERE id = ?', user.id),
    sql(env.DB, 'DELETE FROM recovery_codes WHERE user_id = ?', user.id),
  ])
}
