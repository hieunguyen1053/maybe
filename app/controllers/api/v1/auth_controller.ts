import { Hono } from 'hono'
import { digest, loginApiUser, randomToken, tokenPair } from '../../concerns/authentication'
import { InputError, sql } from '../../../models/application_record'
import { form, jsonObject, type AppContext } from '../../application_controller'
import type { Environment } from '../../../../config/worker_types'

export const authApi = new Hono<Environment>()

type MobileDeviceInfo = { device_id: string; device_name: string; device_type: 'ios' | 'android'; os_version: string; app_version: string }

function nestedParameters(flat: Record<string, unknown>) {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(flat)) {
    const nested = /^([^\[\]]+)\[([^\[\]]+)\]$/.exec(key)
    if (!nested) {
      result[key] = value
      continue
    }
    const root = nested[1]
    const previous = result[root]
    const object = previous && typeof previous === 'object' && !Array.isArray(previous)
      ? previous as Record<string, unknown>
      : {}
    object[nested[2]] = value
    result[root] = object
  }
  return result
}

async function requestParameters(c: AppContext): Promise<Record<string, unknown>> {
  let body: Record<string, unknown>
  if ((c.req.header('content-type') ?? '').toLowerCase().includes('application/json')) body = await jsonObject(c)
  else {
    const flat = await form(c, 128_000)
    body = nestedParameters(Object.fromEntries(Object.entries(flat).map(([key, value]) => [key, Array.isArray(value) ? value.at(-1) : value])))
  }
  const query = Object.fromEntries(Object.entries(c.req.queries()).map(([key, values]) => [key, values.at(-1)]))
  return { ...body, ...nestedParameters(query) }
}

function mobileDeviceInfo(input: unknown): MobileDeviceInfo {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InputError('Device information is required', 400)
  const data = input as Record<string, unknown>
  const fields = ['device_id', 'device_name', 'device_type', 'os_version', 'app_version'] as const
  const normalized = {} as Record<(typeof fields)[number], string>
  for (const field of fields) {
    const value = data[field]
    if (value === undefined || value === null || value === false || typeof value === 'string' && !value.trim())
      throw new InputError('Device information is required', 400)
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')
      throw new InputError('Device information is required', 400)
    normalized[field] = String(value)
  }
  if (normalized.device_type !== 'ios' && normalized.device_type !== 'android')
    throw new InputError('Device information is required', 400)
  return normalized as MobileDeviceInfo
}

function mobileDeviceId(input: unknown): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const deviceId = (input as Record<string, unknown>).device_id
  if (deviceId === undefined || deviceId === null || deviceId === false) return null
  if (typeof deviceId === 'string') return deviceId
  if (typeof deviceId === 'number' || typeof deviceId === 'boolean') return String(deviceId)
  return null
}

async function rotateMobile(env: Environment['Bindings'], old: string, deviceId: string | null) {
  const pair = await tokenPair()
  const timestamp = new Date().toISOString()
  const db = env.DB
  const [rotated] = await db.batch([
    sql(db, `UPDATE oauth_tokens SET access_hash=?,refresh_hash=?,created_at=?,expires_at=?
      WHERE refresh_hash=? AND client_credentials=0
        AND EXISTS(SELECT 1 FROM users u WHERE u.id=oauth_tokens.user_id AND u.active=1) RETURNING access_hash`,
    pair.access, pair.refresh, pair.response.created_at, pair.expires, await digest(old)),
    sql(db, `UPDATE mobile_devices SET last_seen_at=? WHERE device_id=?
      AND user_id=(SELECT user_id FROM oauth_tokens WHERE access_hash=?)`, timestamp, deviceId, pair.access),
  ])
  return rotated.results.length === 1 ? pair.response : null
}

async function issueMobileTokens(db: D1Database, user: Awaited<ReturnType<typeof loginApiUser>>, device: MobileDeviceInfo) {
  const timestamp = new Date().toISOString()
  const clientId = crypto.randomUUID()
  const pair = await tokenPair()
  const actor = 'SELECT id FROM users WHERE id=? AND password_hash=? AND active=1'
  const actorBindings = [user.id, user.password_hash] as const
  const savedClient = 'SELECT oauth_client_id FROM mobile_devices WHERE user_id=? AND device_id=?'
  const deviceBindings = [user.id, device.device_id] as const
  const [,,,issued] = await db.batch([
    sql(db, `INSERT INTO oauth_clients(id,owner_id,name,secret_hash,redirect_uri,scope,client_kind,confidential,scopes)
      SELECT ?,u.id,?,?,'maybe://oauth/callback','read_write','mobile',0,'read_write' FROM (${actor}) u WHERE (${savedClient}) IS NULL`,
    clientId, 'Mobile App - ' + device.device_id, await digest(randomToken()), ...actorBindings, ...deviceBindings),
    sql(db, `INSERT INTO mobile_devices(id,user_id,device_id,device_name,device_type,os_version,app_version,last_seen_at,created_at,updated_at,oauth_client_id)
      SELECT ?,u.id,?,?,?,?,?,?,?,?,COALESCE((${savedClient}),?) FROM (${actor}) u WHERE 1=1
      ON CONFLICT(user_id,device_id) DO UPDATE SET device_name=excluded.device_name,device_type=excluded.device_type,
        os_version=excluded.os_version,app_version=excluded.app_version,last_seen_at=excluded.last_seen_at,
        updated_at=excluded.updated_at,oauth_client_id=excluded.oauth_client_id`,
    crypto.randomUUID(), device.device_id, device.device_name, device.device_type, device.os_version, device.app_version,
    timestamp, timestamp, timestamp, ...deviceBindings, clientId, ...actorBindings),
    sql(db, `DELETE FROM oauth_tokens WHERE user_id=? AND device_id=? AND EXISTS(${actor})`, ...deviceBindings, ...actorBindings),
    sql(db, `INSERT INTO oauth_tokens(access_hash,refresh_hash,user_id,client_id,device_id,scope,created_at,expires_at,refresh_expires_at,scopes)
      SELECT ?,?,u.id,d.oauth_client_id,d.device_id,'read_write',?,?,NULL,'read_write' FROM mobile_devices d JOIN (${actor}) u ON u.id=d.user_id
      WHERE d.device_id=? AND d.oauth_client_id IS NOT NULL`, pair.access, pair.refresh, pair.response.created_at, pair.expires,
    ...actorBindings, device.device_id),
  ])
  return issued.meta.changes === 1 ? pair.response : null
}

authApi.post('/api/v1/auth/login', async (c) => {
  const data = await requestParameters(c)
  let user: Awaited<ReturnType<typeof loginApiUser>>
  try { user = await loginApiUser(c.env, data) } catch (error) {
    if (error instanceof InputError && error.status === 401)
      return c.json(error.message.startsWith('Two-factor')
        ? { error: 'Two-factor authentication required', mfa_required: true }
        : { error: 'Invalid email or password' }, 401)
    throw error
  }
  let device:MobileDeviceInfo
  try { device=mobileDeviceInfo(data.device) } catch (error) {
    if (error instanceof InputError && error.status===400) return c.json({error:error.message},400)
    throw error
  }
  const issued = await issueMobileTokens(c.env.DB, user, device)
  if (!issued) return c.json({ error: 'Invalid email or password' }, 401)
  c.header('Cache-Control', 'no-store')
  return c.json({ ...issued, user: { id: user.id, email: user.email, first_name: user.first_name ?? null, last_name: user.last_name ?? null } })
})

authApi.post('/api/v1/auth/refresh', async (c) => {
  const data = await requestParameters(c)
  if (typeof data.refresh_token !== 'string' || !data.refresh_token.trim())
    return c.json({ error: 'Refresh token is required' }, 400)
  const token = data.refresh_token
  if (token.length > 256) return c.json({ error: 'Invalid refresh token' }, 401)
  const deviceId = mobileDeviceId(data.device)
  const result = await rotateMobile(c.env, token, deviceId)
  c.header('Cache-Control', 'no-store')
  return result ? c.json(result) : c.json({ error: 'Invalid refresh token' }, 401)
})
