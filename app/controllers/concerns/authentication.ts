import { type Context, type MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { Secret, TOTP } from 'otpauth'
import { first, InputError, optional, required, sql } from '../../models/application_record'
import { passwordNeedsRehash } from '../../models/user/password.mjs'
import type { Bindings, Environment, ImpersonationContext, Scope, User } from '../../../config/worker_types'

type Ctx = Context<Environment>
type UserRow = User & { password_hash: string; otp_last_counter: number | null }
const cookieName = 'ifinance_session'
const hour = 3600
const month = 30 * 24 * hour
const maxCookieAge = 400 * 24 * hour
const permanentSessionLifetime = Math.floor(20 * 365.2425 * 24 * hour)
const now = () => Math.floor(Date.now() / 1000)
const emailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/

export function randomToken() {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
}

export async function digest(value: string) {
  return Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))).toString('base64url')
}

export function emailAddress(input: unknown) {
  const email = required(input, 'Email', 400_000).toLowerCase()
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
  const trueUser = value && await first<User & { session_id:string;family_id:string;sidebar_tab: string|null; previous_path:string|null; ledger_revision:number }>(c.env.DB,`SELECT s.id AS session_id,u.id,u.email,u.name,u.first_name,u.last_name,u.role,u.active,u.otp_secret,u.otp_required,u.theme,u.show_sidebar,u.default_period,
    u.onboarded_at,u.goals,u.set_onboarding_preferences_at,u.set_onboarding_goals_at,u.rule_prompts_disabled,u.rule_prompt_dismissed_at,
    u.family_id,
    COALESCE(json_extract(s.settings,'$.tab_preferences.account_sidebar_tab'),json_extract(s.settings,'$.account_sidebar_tab')) AS sidebar_tab,
    json_extract(s.settings,'$.return_to') AS previous_path,l.revision AS ledger_revision,f.locale AS family_locale
    FROM sessions s JOIN users u ON u.id=s.user_id JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    CROSS JOIN ledger_revision l WHERE l.id=1 AND s.digest=? AND s.expires_at>? AND u.active=1`,sessionDigest,now())
  if (!trueUser) {
    const url = new URL(c.req.url)
    const next = url.pathname === '/oauth/authorize' && c.req.method === 'GET' ? '?next=' + encodeURIComponent(url.pathname + url.search) : ''
    return c.redirect('/sessions/new' + next, url.pathname==='/oauth/authorize/native'?302:303)
  }
  const [active,impersonation] = await loadImpersonationContext(c.env.DB,trueUser,sessionDigest)
  const user = active ? {...active,
    family_id:trueUser.family_id,sidebar_tab:trueUser.sidebar_tab,previous_path:trueUser.previous_path,ledger_revision:trueUser.ledger_revision,
  } : trueUser
  c.set('trueUser',trueUser)
  c.set('user', user)
  c.set('impersonation',impersonation)
  c.set('sessionId',trueUser.session_id)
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
  const response=await next()
  const activeSession=await first<{id:string}>(c.env.DB,`SELECT i.id FROM sessions s JOIN impersonation_sessions i
    ON i.id=s.active_impersonator_session_id AND i.impersonator_id=s.user_id AND i.status='in_progress'
    JOIN users u ON u.id=i.impersonated_id AND u.active=1 WHERE s.digest=?`,sessionDigest)
  if(activeSession) {
    const url=new URL(c.req.url),path=url.pathname+url.search,nowStamp=new Date().toISOString()
    await sql(c.env.DB,`INSERT INTO impersonation_session_logs(id,impersonation_session_id,controller,action,path,method,ip_address,user_agent,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`,crypto.randomUUID(),activeSession.id,path.split('/').filter(Boolean)[0]??'pages',c.req.method.toLowerCase(),path,
      c.req.method,c.req.header('cf-connecting-ip')??c.req.header('x-forwarded-for')??'',c.req.header('user-agent')??'',nowStamp,nowStamp).run()
  }
  return response
}

type ImpersonationActiveUser = User & {active_session_id:string}
async function loadImpersonationContext(db:D1Database,trueUser:User&{family_id:string},sessionDigest:string):Promise<[ImpersonationActiveUser|null,ImpersonationContext]> {
  const active=trueUser.role==='owner'?await first<ImpersonationActiveUser>(db,`SELECT u.id,u.email,u.name,u.first_name,u.last_name,u.role,u.active,u.otp_secret,u.otp_required,u.theme,
    u.show_sidebar,u.default_period,u.onboarded_at,u.goals,u.set_onboarding_preferences_at,u.set_onboarding_goals_at,u.rule_prompts_disabled,
    u.rule_prompt_dismissed_at,f.locale AS family_locale,i.id AS active_session_id
    FROM sessions s JOIN impersonation_sessions i ON i.id=s.active_impersonator_session_id AND i.status='in_progress' AND i.impersonator_id=s.user_id
    JOIN users u ON u.id=i.impersonated_id AND u.active=1 AND u.family_id=?
    JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    WHERE s.digest=? AND s.user_id=?`,trueUser.family_id,sessionDigest,trueUser.id):null
  if(trueUser.role==='owner') {
    if(active) return [active,{active:{id:active.active_session_id,name:active.name,email:active.email},joinable:[],members:[]}]
    const [sessions,members]=await db.batch([
      sql(db,`SELECT i.id,u.name,u.email FROM impersonation_sessions i JOIN users u ON u.id=i.impersonated_id
        WHERE i.impersonator_id=? AND i.status='in_progress' AND u.active=1 AND u.family_id=? ORDER BY i.created_at,i.id`,trueUser.id,trueUser.family_id),
      sql(db,`SELECT id,name,email FROM users WHERE family_id=? AND role='member' AND active=1 ORDER BY name,id`,trueUser.family_id),
    ])
    return [null,{joinable:sessions.results as ImpersonationContext['joinable'],members:members.results as ImpersonationContext['members']}]
  }
  const approval=await first<NonNullable<ImpersonationContext['approval']>>(db,`SELECT i.id,i.status,u.name AS ownerName,u.email AS ownerEmail
    FROM impersonation_sessions i JOIN users u ON u.id=i.impersonator_id
    WHERE i.impersonated_id=? AND i.status IN ('pending','in_progress') ORDER BY CASE i.status WHEN 'pending' THEN 0 ELSE 1 END,i.created_at,i.id LIMIT 1`,trueUser.id)
  return [null,{joinable:[],members:[],approval:approval?{id:approval.id,status:approval.status,ownerName:approval.ownerName,ownerEmail:approval.ownerEmail}:undefined}]
}

export const ownerOnly: MiddlewareHandler<Environment> = async (c, next) => {
  if (c.get('user').role !== 'owner') throw new InputError('Only the owner can perform this action.', 403)
  return next()
}

export const oauthAdminOnly:MiddlewareHandler<Environment> = async(c,next)=>{
  if((c.get('trueUser')??c.get('user')).role!=='owner') return c.body(null,403)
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
    WHERE k.digest = ? AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR julianday(k.expires_at)>julianday('now')) AND u.active=1`, hashed)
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
  const authenticator = totp(user, secret)
  const currentCounter = Math.floor(timestamp / 30000)
  const currentOffset = authenticator.validate({ token: code, timestamp, window: 0 })
  if (currentOffset !== null) return currentCounter + currentOffset
  const previousTimestamp = timestamp - 15000
  const previousCounter = Math.floor(previousTimestamp / 30000)
  if (previousCounter === currentCounter) return null
  const previousOffset = authenticator.validate({ token: code, timestamp: previousTimestamp, window: 0 })
  return previousOffset === null ? null : previousCounter + previousOffset
}

export function newMfaSetup(user: User, secret = new Secret({ size: 20 }).base32) {
  return { secret, uri: totp(user, secret).toString() }
}

export async function enablePendingMfa(env:Bindings,user:User,token:unknown) {
  const current=await first<UserRow>(env.DB,`SELECT id,email,name,role,active,password_hash,otp_secret,otp_required,otp_last_counter,theme,show_sidebar,
    default_period,onboarded_at,goals,rule_prompts_disabled,rule_prompt_dismissed_at FROM users WHERE id=? AND active=1`,user.id)
  if(!current?.otp_secret || current.otp_required || typeof token!=='string') throw new InputError('MFA setup is no longer available.',403)
  const counter=counterFor(current,current.otp_secret,token)
  if(counter===null) throw new InputError('Invalid MFA code.')
  const codes=Array.from({length:8},()=>Buffer.from(crypto.getRandomValues(new Uint8Array(4))).toString('hex'))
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
  const token = code
  if (/^[0-9]{6}$/.test(token)) {
    return counterFor(user, user.otp_secret, token) !== null
  }
  if (!/^(?:[a-f0-9]{8}|[a-f0-9]{16})$/.test(token)) return false
  return (await sql(db, 'DELETE FROM recovery_codes WHERE user_id = ? AND digest = ?', user.id, await digest(token)).run()).meta.changes === 1
}

export async function authenticatePassword(env: Bindings, email: string, password: unknown) {
  if (typeof password !== 'string' || new TextEncoder().encode(password).length > 256) return null
  const user = await first<UserRow>(env.DB, `SELECT id, email, name, role, active, password_hash, otp_secret, otp_required, otp_last_counter, theme, show_sidebar, default_period,onboarded_at,goals,rule_prompts_disabled,rule_prompt_dismissed_at
    FROM users WHERE email=? AND active=1 AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`, email)
  const verified = await env.COMPUTE.getByName('passwords').verify(password, user?.password_hash ?? '')
  if (!verified || !user) return null
  if (passwordNeedsRehash(user.password_hash)) {
    const upgraded = await env.COMPUTE.getByName('passwords').hash(password)
    const saved = await sql(env.DB,`UPDATE users SET password_hash=? WHERE id=? AND password_hash=? AND active=1
      AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`,upgraded,user.id,user.password_hash).run()
    if (saved.meta.changes===1) user.password_hash=upgraded
    else {
      const current=await first<{password_hash:string}>(env.DB,`SELECT password_hash FROM users WHERE id=? AND active=1
        AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`,user.id)
      if (!current || !await env.COMPUTE.getByName('passwords').verify(password,current.password_hash)) return null
      user.password_hash=current.password_hash
    }
  }
  return user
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

export async function loginApiUser(env: Bindings, data: Record<string, unknown>) {
  let email: string
  try { email = emailAddress(data.email) }
  catch (error) {
    if (error instanceof InputError) throw new InputError('Invalid email or password.', 401)
    throw error
  }
  const user = await authenticatePassword(env, email, data.password)
  if (!user) throw new InputError('Invalid email or password.', 401)
  if (!await verifyMfa(env.DB, user, data.otp_code))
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
  const id = crypto.randomUUID()
  const token = randomToken()
  const expiresAt = now() + permanentSessionLifetime
  const stored = await sql(c.env.DB, 'INSERT INTO sessions(id,digest,user_id,expires_at) SELECT ?,?,id,? FROM users WHERE id=? AND password_hash=? AND active=1',
    id, await digest(token), expiresAt, user.id, user.password_hash).run()
  if (stored.meta.changes !== 1) throw new InputError('Your session changed. Try again.', 401)
  setCookie(c, cookieName, token, { path: '/', httpOnly: true, secure: secureCookie(c), sameSite: 'Lax', maxAge: Math.min(maxCookieAge,permanentSessionLifetime) })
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
  if (typeof input!=='string' || !input) throw new InputError("Password can't be blank.")
  if (Buffer.byteLength(input)>72) throw new InputError('Password is too long.')
  return input as string
}

export async function changePassword(env: Bindings, user: User, data: Record<string, unknown>) {
  const old = await authenticatePassword(env, user.email, data.current_password)
  if (!old) throw new InputError('Current password is incorrect.', 403)
  if (data.password===undefined || data.password==='') return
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
  if (typeof data.name!=='string' || !data.name.trim()) throw new InputError("Name can't be blank.")
  const name = data.name
  const scope = data.scope
  if (scope!=='read'&&scope!=='read_write') throw new InputError('Select an API key permission level.')
  const source = data.source===undefined?'web':data.source
  if (source!=='web'&&source!=='mobile') throw new InputError('Select a valid API key source.')
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')
  const tokenDigest = await digest(token)
  const sealed=await encryptApiKeyDisplay(env,token)
  const db=env.DB,created=new Date().toISOString()
  const active = `SELECT u.id FROM users u JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id WHERE u.id=? AND u.active=1`
  const [,inserted] = await db.batch([
    sql(db,`UPDATE api_keys SET revoked_at=? WHERE revoked_at IS NULL
      AND (expires_at IS NULL OR julianday(expires_at)>julianday(?)) AND user_id IN (${active})`,created,created,user.id),
    sql(db,`INSERT INTO api_keys(digest,id,user_id,name,scope,display_ciphertext,display_iv,source)
      SELECT ?,?,u.id,?,?,?,?,? FROM (${active}) u`,tokenDigest,crypto.randomUUID(),name,scope,sealed?.ciphertext??null,sealed?.iv??null,source,user.id),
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
  return typeof value==='string'?value.trim().split(/\s+/).filter(Boolean).filter((scope,index,scopes)=>scopes.indexOf(scope)===index).join(' '):''
}

export function scopeParts(value:string) {
  return value.trim().split(/\s+/).filter(Boolean).filter((scope,index,scopes)=>scopes.indexOf(scope)===index)
}

export function scopeLegacy(value:string):Scope {
  const parts=scopeParts(value)
  return parts.includes('read_write')?'read_write':'read'
}

function defaultOAuthScope(scopes:string|null) {
  const app=scopeParts(scopes??'')
  return !app.length||app.includes('read')?'read':''
}

export function effectiveOAuthScope(scopes:string|null,requested:unknown) {
  return typeof requested==='string'&&requested.trim()?scopeValue(requested):defaultOAuthScope(scopes)
}

export function scopeIsAllowed(requested:string,appScopes:string|null) {
  if(/[\r\n\t]/.test(requested)) return false
  const requestedParts=scopeParts(requested)
  const configuredParts=scopeParts(appScopes??'')
  const allowed=new Set(configuredParts.length?configuredParts:['read','read_write'])
  return requestedParts.length>0&&requestedParts.every((scope)=>allowed.has(scope))
}

export function scopesNarrowTo(requested:string,available:string) {
  const requestedParts=scopeParts(requested)
  const availableParts=new Set(scopeParts(available))
  return requestedParts.length>0&&requestedParts.every((scope)=>availableParts.has(scope))
}

type Client = { id: string; rails_id?:number|null; owner_id: string; name: string; secret_hash: string; redirect_uri: string; scope: Scope; scopes:string|null; confidential:number;
  client_kind:'user'|'mobile'; created_at:number|null; updated_at:number|null }
export type OAuthApplicationFieldErrors = Partial<Record<'name'|'redirect_uri'|'confidential'|'scopes',string[]>>

export class OAuthApplicationValidationError extends InputError {
  readonly errors:string[]
  constructor(readonly fieldErrors:OAuthApplicationFieldErrors) {
    const errors=Object.values(fieldErrors).flat()
    super(errors[0]??'OAuth application is invalid.')
    this.errors=errors
  }
}
export const applicationScopes = (client:Client) => client.scopes??client.scope

function railsString(value:unknown) {
  if(typeof value==='string') return value
  if(typeof value==='number') return String(value)
  if(typeof value==='boolean') return value?'t':'f'
  return undefined
}

export class OAuthAuthorizationError extends InputError {
  constructor(readonly code:string,message:string,status:400|401=400) { super(message,status) }
}

function redirectUri(value:unknown):{value:string|null;errors:string[]} {
  if(value===undefined||value===null) return {value:null,errors:["Redirect URI can't be blank"]}
  const submitted=railsString(value)
  if(submitted===undefined) return {value:null,errors:['Redirect URI must be a valid URI.']}
  if(!submitted.trim()) return {value:submitted,errors:["Redirect URI can't be blank"]}
  const errors:string[]=[]
  for(const item of submitted.split(/\s+/).filter(Boolean)) {
    if(item==='urn:ietf:wg:oauth:2.0:oob') continue
    let scheme:string|undefined
    let opaque=false
    const schemeMatch=/^([A-Za-z][A-Za-z0-9+.-]*):/.exec(item)
    if(schemeMatch) {
      scheme=schemeMatch[1].toLowerCase()
      opaque=!item.slice(schemeMatch[0].length).startsWith('/')
    }
    if(scheme==='javascript') errors.push('Redirect URI is forbidden by the server.')
    if(item.includes('#')) errors.push("Redirect URI can't contain a fragment.")
    if(scheme==='localhost'||opaque) errors.push('Redirect URI must specify a scheme.')
    if(!scheme&&!item.startsWith('//')) errors.push('Redirect URI must be an absolute URI.')
    if((scheme&&opaque)||(!scheme&&!item.startsWith('//'))) continue
    let parsed:URL
    try { parsed=new URL(item.startsWith('//')?'https:'+item:item) }
    catch { errors.push('Redirect URI must be a valid URI.');continue }
    if((parsed.protocol==='http:'||parsed.protocol==='https:')&&!parsed.hostname)
      errors.push('Redirect URI must be a valid URI.')
  }
  return {value:submitted,errors}
}

const nativeRedirectUri='urn:ietf:wg:oauth:2.0:oob'

function validAuthorizationRedirectUri(value:string) {
  if(value===nativeRedirectUri) return true
  const scheme=/^([A-Za-z][A-Za-z0-9+.-]*):/.exec(value)
  if(!scheme||scheme[1].toLowerCase()==='localhost'||value.includes('#')||/[\u0000-\u0020]/.test(value)) return false
  const remainder=value.slice(scheme[0].length)
  if(!remainder.startsWith('/')) return false
  try {
    const uri=new URL(value)
    return !['http:','https:'].includes(uri.protocol)||Boolean(uri.hostname&&remainder.startsWith('//'))
  } catch { return false }
}

function redirectUriQuery(value:string) {
  const fragment=value.indexOf('#')
  const uri=fragment<0?value:value.slice(0,fragment)
  const query=uri.indexOf('?')
  return query<0?null:uri.slice(query+1)
}

function sameAuthorizationRedirectUri(requested:string,registered:string) {
  if(!validAuthorizationRedirectUri(requested)||!validAuthorizationRedirectUri(registered)) return false
  if(requested===nativeRedirectUri||registered===nativeRedirectUri) return requested===registered
  const requestedQuery=redirectUriQuery(requested)
  const registeredQuery=redirectUriQuery(registered)
  if(registeredQuery!==null) {
    const bothBlank=!registeredQuery.trim()&&!(requestedQuery??'').trim()
    if(!bothBlank) {
      if(requestedQuery===null||registeredQuery.split('&').sort().join('&')!==requestedQuery.split('&').sort().join('&')) return false
    }
  }
  try {
    const requestedUri=new URL(requested),registeredUri=new URL(registered)
    requestedUri.search=''
    registeredUri.search=''
    const loopback=(host:string)=>{
      const normalized=host.startsWith('[')&&host.endsWith(']')?host.slice(1,-1):host
      if(normalized==='::1') return true
      const octets=normalized.split('.').map(Number)
      return octets.length===4&&octets[0]===127&&octets.every((octet)=>Number.isInteger(octet)&&octet>=0&&octet<=255)
    }
    if(loopback(requestedUri.hostname)&&loopback(registeredUri.hostname)) {
      requestedUri.port=''
      registeredUri.port=''
    }
    return requestedUri.href===registeredUri.href
  } catch { return false }
}

export function redirectUriMatches(requested:unknown,registeredList:string) {
  return typeof requested==='string'&&requested.length>0&&registeredList.split(/\s+/).some((registered)=>
    registered.length>0&&sameAuthorizationRedirectUri(requested,registered))
}

const falseBooleanValues=new Set<unknown>([false,0,'0','f','F','false','FALSE','off','OFF'])
function oauthApplicationAttributes(data:Record<string,unknown>,existing?:Client) {
  const errors:OAuthApplicationFieldErrors={}
  let name=existing?.name??''
  if(data.name!==undefined||!existing) {
    const submitted=railsString(data.name)
    if(!submitted||!submitted.trim()) errors.name=["Name can't be blank"]
    else name=submitted
  }
  let confidential=existing?.confidential??1
  if(data.confidential!==undefined) {
    if(data.confidential===null||data.confidential==='') errors.confidential=['Confidential is not included in the list']
    else confidential=Number(!falseBooleanValues.has(data.confidential))
  }
  let uri=existing?.redirect_uri??''
  if(data.redirect_uri!==undefined||!existing) {
    const result=redirectUri(data.redirect_uri)
    uri=result.value??''
    if(result.errors.length) errors.redirect_uri=result.errors
  }
  let scopes=existing?applicationScopes(existing):''
  if(data.scope!==undefined) {
    const submitted=railsString(data.scope)
    if(submitted!==undefined) scopes=submitted
    else errors.scopes=['Scopes is invalid']
  }
  if(Object.keys(errors).length) throw new OAuthApplicationValidationError(errors)
  return {name,redirect_uri:uri,scopes,confidential}
}

export async function createOAuthClient(env: Bindings, user: User, data: Record<string, unknown>) {
  const attributes=oauthApplicationAttributes(data)
  const secret = randomToken()
  const id = crypto.randomUUID()
  const created = await sql(env.DB,`INSERT INTO oauth_clients(id,owner_id,name,secret_hash,redirect_uri,scope,client_kind,confidential,scopes)
    SELECT ?,u.id,?,?,?,?,'user',?,? FROM users u JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    WHERE u.id=? AND u.active=1 AND u.role='owner'`,id,attributes.name,await digest(secret),
    attributes.redirect_uri,scopeLegacy(attributes.scopes),attributes.confidential,attributes.scopes,user.id).run()
  if (!created.meta.changes) throw new InputError('Only the owner can perform this action.',403)
  return { id, secret }
}

export async function updateOAuthClient(env:Bindings,user:User,id:string,data:Record<string,unknown>) {
  const existing=await first<Client>(env.DB,"SELECT * FROM oauth_clients WHERE id=? AND owner_id=? AND client_kind='user'",id,user.id)
  if(!existing) throw new InputError('OAuth application not found.',404)
  const attributes=oauthApplicationAttributes(data,existing)
  const result=await sql(env.DB,"UPDATE oauth_clients SET name=?,redirect_uri=?,scope=?,scopes=?,confidential=?,updated_at=unixepoch() WHERE id=? AND owner_id=? AND client_kind='user'",
    attributes.name,attributes.redirect_uri,scopeLegacy(attributes.scopes),attributes.scopes,attributes.confidential,id,user.id).run()
  if(result.meta.changes!==1) throw new InputError('OAuth application not found.',404)
}

export async function oauthApplication(env:Bindings,user:User,id:string) {
  const railsId=/^\d+$/.test(id)?Number(id):-1
  const client=await first<Client>(env.DB,`SELECT * FROM oauth_clients WHERE (id=? OR rails_id=?) AND owner_id=? AND client_kind='user'
    ORDER BY CASE WHEN id=? THEN 0 ELSE 1 END LIMIT 1`,id,railsId,user.id,id)
  return client?{...client,scope:applicationScopes(client)}:null
}

function webOAuthClient(db:D1Database,id:string) {
  return first<Client>(db,`SELECT c.* FROM oauth_clients c JOIN users u ON u.id=c.owner_id
    JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    WHERE c.id=? AND c.client_kind='user' AND u.active=1`,id)
}

export async function authorizeClient(c: Ctx, data: Record<string, string>) {
  if(!data.client_id?.trim()) throw new OAuthAuthorizationError('invalid_request','Missing required parameter: client_id.')
  const client = await webOAuthClient(c.env.DB,data.client_id)
  if(!client) throw new OAuthAuthorizationError('invalid_client','Client authentication failed due to unknown client, no client authentication included, or unsupported authentication method.',401)
  if(!redirectUriMatches(data.redirect_uri,client.redirect_uri))
    throw new OAuthAuthorizationError('invalid_redirect_uri',"The requested redirect uri is malformed or doesn't match client redirect URI.")
  if(!data.response_type?.trim()) throw new OAuthAuthorizationError('invalid_request','Missing required parameter: response_type.')
  if(data.response_type!=='code') throw new OAuthAuthorizationError('unsupported_response_type','The authorization server does not support this response type.')
  const responseMode=data.response_mode?.trim()?data.response_mode:'query'
  if(data.response_mode?.trim() && !['query','fragment','form_post'].includes(data.response_mode))
    throw new OAuthAuthorizationError('unsupported_response_mode','The authorization server does not support this response mode.')
  const clientScope=applicationScopes(client)
  const requestedScope=effectiveOAuthScope(clientScope,data.scope)
  if((typeof data.scope==='string'&&/[\r\n\t]/.test(data.scope))||!scopeIsAllowed(requestedScope,clientScope))
    throw new OAuthAuthorizationError('invalid_scope','The requested scope is invalid, unknown, or malformed.')
  const challenge=data.code_challenge ?? ''
  const challengeMethod=data.code_challenge_method
  const hasChallenge=Boolean(challenge.trim())
  if(!client.confidential&&!hasChallenge) throw new OAuthAuthorizationError('invalid_request','Code challenge is required.')
  if(hasChallenge&&(!challengeMethod?.trim()||!['plain','S256'].includes(challengeMethod)))
    throw new OAuthAuthorizationError('invalid_code_challenge_method','The code_challenge_method must be one of plain, S256.')
  return {...client,authorizationScope:requestedScope,authorizationResponseMode:responseMode}
}

export async function issueCode(c: Ctx, client: Client & {authorizationScope?:string;authorizationResponseMode?:string}, data: Record<string, string>) {
  const code = randomToken()
  const rawChallenge=data.code_challenge ?? ''
  const challenge=rawChallenge.trim()?rawChallenge:''
  const rawChallengeMethod=data.code_challenge_method ?? ''
  const challengeMethod=rawChallengeMethod.trim()?rawChallengeMethod:''
  const storedChallenge=challenge && (challengeMethod || 'plain')==='plain' ? 'plain:'+challenge : challenge
  const scopes=client.authorizationScope??effectiveOAuthScope(applicationScopes(client),data.scope)
  await sql(c.env.DB, 'INSERT INTO oauth_codes(digest,user_id,client_id,scope,challenge,expires_at,redirect_uri,scopes) VALUES (?,?,?,?,?,?,?,?)',
    await digest(code), (c.get('trueUser')??c.get('user')).id, client.id, scopeLegacy(scopes), storedChallenge, now() + 600,data.redirect_uri,scopes).run()
  return code
}

export async function tokenPair(accessLifetime = month) {
  const access_token = randomToken()
  const refresh_token = randomToken()
  const [access, refresh] = await Promise.all([digest(access_token), digest(refresh_token)])
  const created_at = now()
  return {
    access, refresh, expires: created_at + accessLifetime,
    response: { access_token, refresh_token, token_type: 'Bearer', expires_in: accessLifetime, created_at },
  }
}

export async function rotateOAuthToken(env: Bindings, old: string, clientId: string | null, device: string | null, accessLifetime: number, scopes:string) {
  const pair = await tokenPair(accessLifetime)
  const result = await sql(env.DB, `UPDATE oauth_tokens SET access_hash = ?, refresh_hash = ?, created_at = ?, expires_at = ?, scope=?,scopes=?
    WHERE refresh_hash = ? AND client_id IS ? AND device_id IS ? AND client_credentials=0
      AND EXISTS(SELECT 1 FROM users u WHERE u.id=oauth_tokens.user_id AND u.active=1) RETURNING COALESCE(scopes,scope) AS scopes`,
    pair.access, pair.refresh, pair.response.created_at, pair.expires,scopeLegacy(scopes),scopes,await digest(old), clientId, device).first<{ scopes: Scope }>()
  return result ? { ...pair.response, scope: result.scopes } : null
}

function basicClientCredential(c:Ctx) {
  // Match Doorkeeper 5.8.2's case-sensitive /^Basic (.*)/m extraction.
  const basic = /^Basic ([\s\S]*)/.exec(c.req.header('authorization') ?? '')
  if(!basic) return null
  const credentials=Buffer.from(basic[1],'base64').toString()
  const separator=credentials.indexOf(':')
  return {clientId:separator<0?credentials:credentials.slice(0,separator),clientSecret:separator<0?'':credentials.slice(separator+1)}
}

export function clientCredentialsSupplied(c:Ctx,body:Record<string,unknown>) {
  const basic=basicClientCredential(c)
  return Boolean(basic&&!oauthBlank(basic.clientId))||!oauthBlank(body.client_id)
}

export async function clientCredentials(c:Ctx,body:Record<string,unknown>,{allowPublicBasic=false}={}) {
  let clientId = String(body.client_id ?? '')
  let clientSecret = String(body.client_secret ?? '')
  const basic=basicClientCredential(c)
  const basicSupplied=Boolean(basic&&!oauthBlank(basic.clientId))
  if (basicSupplied&&basic) {
    clientId = basic.clientId
    clientSecret = basic.clientSecret
  }
  const client=await webOAuthClient(c.env.DB,clientId)
  if(!client) return null
  if(!client.confidential&&((basicSupplied&&!allowPublicBasic)||clientSecret.length>0)) return null
  if(client.confidential&&await digest(clientSecret)!==client.secret_hash) return null
  return client
}

function oauthBlank(value:unknown) {
  if(value===undefined||value===null||value===false) return true
  if(typeof value==='string') return !value.trim()
  if(Array.isArray(value)) return value.length===0
  if(typeof value==='object') return Object.keys(value).length===0
  return false
}

export async function revoke(env: Bindings, target: 'key' | 'client', id: string, user: User) {
  if (target === 'key') await sql(env.DB, 'UPDATE api_keys SET revoked_at=? WHERE id = ? AND user_id = ? AND revoked_at IS NULL', new Date().toISOString(),id,user.id).run()
  else await sql(env.DB, "DELETE FROM oauth_clients WHERE id = ? AND owner_id = ? AND client_kind='user'", id, user.id).run()
}
