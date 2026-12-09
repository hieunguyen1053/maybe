import type { MiddlewareHandler } from 'hono'
import type { Environment, Scope, User } from '../../../../config/worker_types'
import { first, sql } from '../../../models/application_record'
import { digest, scopeParts } from '../../concerns/authentication'

export const apiAuth: MiddlewareHandler<Environment> = async (c, next) => {
  const authorization = c.req.header('authorization')
  const authorizationToken = authorization?.trim().split(/\s+/).at(-1)
  const oauth = Boolean(authorization?.trim())
  const key = c.req.header('x-api-key')
  const db = c.env.DB
  const value = oauth ? authorizationToken : key
  const authenticationError = oauth
    ? 'Access token is invalid, expired, or missing required scope' : 'Access token or API key is invalid, expired, or missing'
  if (!value || value.length > 256) return c.json({ error: 'unauthorized', message: authenticationError }, 401)

  type Credential = User & { family_id: string; scope: Scope; client_credentials?: number; key_name?: string; key_created_at?: string; last_used_at?: string | null }
  const hashed = await digest(value)
  const result = oauth
    ? await first<Credential>(db, `SELECT u.id, u.email, u.name, u.role, u.active, u.otp_secret,u.otp_required, u.theme, u.show_sidebar, u.default_period,u.onboarded_at,u.goals,u.rule_prompts_disabled,u.rule_prompt_dismissed_at,u.family_id,COALESCE(t.scopes,t.scope) AS scope,t.client_credentials FROM oauth_tokens t
      JOIN users u ON u.id=t.user_id JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
      WHERE t.access_hash=? AND t.expires_at>? AND u.active=1`, hashed, Math.floor(Date.now() / 1000))
    : await first<Credential>(db, `SELECT u.id, u.email, u.name, u.role, u.active, u.otp_secret,u.otp_required, u.theme, u.show_sidebar, u.default_period,u.onboarded_at,u.goals,u.rule_prompts_disabled,u.rule_prompt_dismissed_at,u.family_id,k.scope,
      k.name AS key_name, k.created_at AS key_created_at, k.last_used_at FROM api_keys k
      JOIN users u ON u.id=k.user_id JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
      WHERE k.digest=? AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR julianday(k.expires_at)>julianday('now')) AND u.active=1`, hashed)
  if (!result) return c.json({ error: 'unauthorized', message: authenticationError }, 401)
  const grantedScopes = scopeParts(result.scope)
  if (oauth && !grantedScopes.includes('read') && !grantedScopes.includes('read_write'))
    return c.json({ error: 'unauthorized', message: authenticationError }, 401)
  if (result.client_credentials) return c.json({ error: 'unauthorized', message: 'Access token is invalid - missing resource owner' }, 401)

  c.set('user', result)
  c.set('apiScope', result.scope)
  c.set('apiFamilyId', result.family_id)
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
  if (!['GET', 'HEAD'].includes(c.req.method) && !grantedScopes.includes('read_write'))
    return c.json({ error: 'insufficient_scope', message: "This action requires the 'write' scope" }, 403)
  return next()
}
