import { Hono } from 'hono'
import type { Environment, Scope } from '../../../config/worker_types'
import { first, sql } from '../../models/application_record'
import { jsonObject, type AppContext } from '../application_controller'
import {
  applicationScopes, clientCredentials, clientCredentialsSupplied, digest, effectiveOAuthScope, redirectUriMatches,
  rotateOAuthToken, scopeIsAllowed, scopeLegacy, scopeParts, scopeValue, scopesNarrowTo, tokenPair,
} from '../concerns/authentication'

export const tokenRoutes = new Hono<Environment>()

type Token = {
  access_hash:string; client_id:string|null; scope:Scope; created_at:number; expires_at:number
}
type CredentialKind = 'access'|'refresh'|'either'

const tokenQuery = `SELECT t.access_hash,t.client_id,COALESCE(t.scopes,t.scope) AS scope,t.created_at,t.expires_at FROM oauth_tokens t
  JOIN users u ON u.id=t.user_id JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id WHERE u.active=1 AND `

function findToken(db:D1Database,hash:string|null,kind:CredentialKind) {
  if (!hash) return null
  if (kind==='either') return first<Token>(db,tokenQuery+'(t.access_hash=? OR t.refresh_hash=?) ORDER BY t.access_hash=? DESC LIMIT 1',hash,hash,hash)
  return first<Token>(db,tokenQuery+(kind==='refresh'?'t.refresh_hash':'t.access_hash')+'=?',hash)
}

function tokenHash(value:unknown) {
  return typeof value==='string' && value.length>0 && value.length<=256 ? digest(value) : null
}

function introspectionError(c:AppContext,error:'invalid_request'|'invalid_client'|'invalid_token',message:string) {
  c.header('Cache-Control','no-store')
  c.header('WWW-Authenticate',`Bearer realm="Doorkeeper", error="${error}", error_description="${message}"`)
  return c.json({error,error_description:message,...(error==='invalid_token'?{state:'unauthorized'}:{})},error==='invalid_request'?400:401)
}

const unauthorizedRequest = 'Request need to be authorized. Required parameter for authorizing request is missing or invalid.'
const invalidClient = 'Client authentication failed due to unknown client, no client authentication included, or unsupported authentication method.'
const oauthTokenLifetime = 365.2425 * 24 * 3600
const now = () => Math.floor(Date.now() / 1000)

const oauthTokenErrors = {
  invalidRequest: 'Request need to be authorized. Required parameter for authorizing request is missing or invalid.',
  missingGrantType: 'Missing required parameter: grant_type.',
  missingRefreshToken: 'Missing required parameter: refresh_token.',
  missingCode: 'Missing required parameter: code.',
  missingRedirectUri: 'Missing required parameter: redirect_uri.',
  missingCodeVerifier: 'Missing required parameter: code_verifier.',
  invalidClient: 'Client authentication failed due to unknown client, no client authentication included, or unsupported authentication method.',
  invalidGrant: 'The provided authorization grant is invalid, expired, revoked, does not match the redirection URI used in the authorization request, or was issued to another client.',
  unsupportedGrant: 'The authorization grant type is not supported by the authorization server.',
  invalidScope: 'The requested scope is invalid, unknown, or malformed.',
  unauthorizedClient: 'The client is not authorized to perform this request using this method.',
}

function oauthBlank(value: unknown) {
  if (value === undefined || value === null || value === false) return true
  if (typeof value === 'string') return !value.trim()
  if (Array.isArray(value)) return value.length === 0
  if (typeof value === 'object') return Object.keys(value).length === 0
  return false
}

function oauthTokenFailure(c: AppContext, error: 'invalid_request' | 'invalid_client' | 'unauthorized_client' | 'invalid_grant' | 'unsupported_grant_type' | 'invalid_scope', description: string) {
  const status = error === 'invalid_client' || error === 'unauthorized_client' ? 401 : 400
  c.header('Cache-Control', 'no-store, no-cache')
  c.header('WWW-Authenticate', `Bearer realm="Doorkeeper", error="${error}", error_description="${description}"`)
  return c.json({ error, error_description: description }, status)
}

function oauthTokenSuccess(c: AppContext, body: unknown) {
  c.header('Cache-Control', 'no-store, no-cache')
  c.header('Pragma', 'no-cache')
  return c.json(body)
}

async function oauthParameters(c: AppContext): Promise<Record<string, unknown>> {
  const body = c.req.header('content-type')?.toLowerCase().includes('application/json')
    ? await jsonObject(c, 400_000) : await c.req.parseBody()
  return { ...body, ...c.req.query() }
}

tokenRoutes.post('/oauth/token', async (c) => {
  const body = await oauthParameters(c)
  const grantType = body.grant_type
  // Doorkeeper resolves the grant strategy before authenticating the client.
  // A blank grant_type therefore has its own missing-parameter response.
  if (oauthBlank(grantType)) return oauthTokenFailure(c, 'invalid_request', oauthTokenErrors.missingGrantType)
  if (typeof grantType !== 'string' || !['refresh_token', 'client_credentials', 'authorization_code'].includes(grantType))
    return oauthTokenFailure(c, 'unsupported_grant_type', oauthTokenErrors.unsupportedGrant)
  if (grantType === 'refresh_token' && oauthBlank(body.refresh_token))
    return oauthTokenFailure(c, 'invalid_request', oauthTokenErrors.missingRefreshToken)
  const refreshRecord = grantType === 'refresh_token' && typeof body.refresh_token === 'string'
    ? await first<{ client_credentials: number; refresh_expires_at: number | null; client_id: string | null; scopes: string }>(c.env.DB, `SELECT t.client_credentials,t.refresh_expires_at,t.client_id,
        COALESCE(t.scopes,t.scope) AS scopes FROM oauth_tokens t
      JOIN users u ON u.id=t.user_id JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
      WHERE t.refresh_hash=? AND u.active=1`, await digest(body.refresh_token))
    : null
  if (grantType === 'refresh_token' && (!refreshRecord || refreshRecord.client_credentials ||
      (refreshRecord.refresh_expires_at !== null && refreshRecord.refresh_expires_at <= now())))
    return oauthTokenFailure(c, 'invalid_grant', oauthTokenErrors.invalidGrant)
  if (grantType === 'authorization_code' && oauthBlank(body.code))
    return oauthTokenFailure(c, 'invalid_request', oauthTokenErrors.missingCode)
  const codeDigest = grantType === 'authorization_code' && typeof body.code === 'string' ? await digest(body.code) : null
  const codeRecord = codeDigest ? await first<{ challenge: string; redirect_uri: string; scopes: string; client_id: string; expires_at: number }>(c.env.DB,
    'SELECT challenge,redirect_uri,COALESCE(scopes,scope) AS scopes,client_id,expires_at FROM oauth_codes WHERE digest=?', codeDigest) : null
  const credentialsSupplied = clientCredentialsSupplied(c, body)
  const client = await clientCredentials(c, body)
  c.header('Cache-Control', 'no-store')
  if (grantType === 'authorization_code') {
    const missingVerifier = (Boolean(codeRecord?.challenge) || Boolean(client && !client.confidential)) && oauthBlank(body.code_verifier)
    if (missingVerifier) return oauthTokenFailure(c, 'invalid_request', oauthTokenErrors.missingCodeVerifier)
    if (oauthBlank(body.redirect_uri)) return oauthTokenFailure(c, 'invalid_request', oauthTokenErrors.missingRedirectUri)
  }
  if (grantType === 'refresh_token') {
    if (typeof body.refresh_token !== 'string' || !refreshRecord) return oauthTokenFailure(c, 'invalid_grant', oauthTokenErrors.invalidGrant)
    if (!client && credentialsSupplied) return oauthTokenFailure(c, 'invalid_client', oauthTokenErrors.invalidClient)
    if (refreshRecord.client_id !== null && (!client || client.id !== refreshRecord.client_id))
      return oauthTokenFailure(c, 'invalid_grant', oauthTokenErrors.invalidGrant)
    const requestedScopes = body.scope ?? body.scopes
    let tokenScopes = refreshRecord.scopes
    if (!oauthBlank(requestedScopes)) {
      if (typeof requestedScopes !== 'string' || /[\r\n\t]/.test(requestedScopes))
        return oauthTokenFailure(c, 'invalid_scope', oauthTokenErrors.invalidScope)
      const narrowed = scopeValue(requestedScopes)
      if (!scopesNarrowTo(narrowed, refreshRecord.scopes)) return oauthTokenFailure(c, 'invalid_scope', oauthTokenErrors.invalidScope)
      tokenScopes = narrowed
    }
    const result = await rotateOAuthToken(c.env, body.refresh_token, refreshRecord.client_id, null, oauthTokenLifetime, tokenScopes)
    return result ? oauthTokenSuccess(c, result) : oauthTokenFailure(c, 'invalid_grant', oauthTokenErrors.invalidGrant)
  }
  if (!client) return oauthTokenFailure(c, 'invalid_client', oauthTokenErrors.invalidClient)
  if (grantType === 'client_credentials') {
    if (!client.confidential) return oauthTokenFailure(c, 'unauthorized_client', oauthTokenErrors.unauthorizedClient)
    if (body.scope !== undefined && typeof body.scope !== 'string') return oauthTokenFailure(c, 'invalid_scope', oauthTokenErrors.invalidScope)
    const clientScope = applicationScopes(client)
    const scope = effectiveOAuthScope(clientScope, body.scope)
    if (!scopeIsAllowed(scope, clientScope) || (typeof body.scope === 'string' && /[\r\n\t]/.test(body.scope)))
      return oauthTokenFailure(c, 'invalid_scope', oauthTokenErrors.invalidScope)
    const pair = await tokenPair(oauthTokenLifetime)
    const created = await sql(c.env.DB, `INSERT INTO oauth_tokens (access_hash,refresh_hash,user_id,client_id,device_id,scope,created_at,expires_at,refresh_expires_at,client_credentials,scopes)
      SELECT ?,?,c.owner_id,c.id,NULL,?,?,?,?,1,? FROM oauth_clients c JOIN users u ON u.id=c.owner_id
      WHERE c.id=? AND c.confidential=1 AND c.secret_hash=? AND u.active=1`, pair.access, pair.refresh, scopeLegacy(scope), pair.response.created_at,
    pair.expires, pair.expires, scope, client.id, client.secret_hash).run()
    if (!created.meta.changes) return oauthTokenFailure(c, 'invalid_client', oauthTokenErrors.invalidClient)
    return oauthTokenSuccess(c, { access_token: pair.response.access_token, token_type: 'Bearer', expires_in: pair.response.expires_in, scope, created_at: pair.response.created_at })
  }
  if (typeof body.code !== 'string' || typeof body.redirect_uri !== 'string')
    return oauthTokenFailure(c, 'invalid_grant', oauthTokenErrors.invalidGrant)
  const code = codeDigest!
  const db = c.env.DB
  if (!codeRecord || codeRecord.expires_at <= now() || codeRecord.client_id !== client.id || !redirectUriMatches(body.redirect_uri, codeRecord.redirect_uri))
    return oauthTokenFailure(c, 'invalid_grant', oauthTokenErrors.invalidGrant)
  if (codeRecord.challenge) {
    if (typeof body.code_verifier !== 'string') return oauthTokenFailure(c, 'invalid_grant', oauthTokenErrors.invalidGrant)
    const plainChallenge = codeRecord.challenge.startsWith('plain:') ? codeRecord.challenge.slice('plain:'.length) : null
    const expected = plainChallenge ?? codeRecord.challenge
    const actual = plainChallenge !== null ? body.code_verifier : await digest(body.code_verifier)
    if (actual !== expected) return oauthTokenFailure(c, 'invalid_grant', oauthTokenErrors.invalidGrant)
  } else if (!oauthBlank(body.code_verifier)) return oauthTokenFailure(c, 'invalid_grant', oauthTokenErrors.invalidGrant)
  const pair = await tokenPair(oauthTokenLifetime)
  const [inserted] = await db.batch([
    sql(db, `INSERT INTO oauth_tokens(access_hash,refresh_hash,user_id,client_id,device_id,scope,created_at,expires_at,refresh_expires_at,scopes)
      SELECT ?, ?, oauth_codes.user_id, oauth_codes.client_id, NULL, oauth_codes.scope, ?, ?, NULL,COALESCE(oauth_codes.scopes,oauth_codes.scope) FROM oauth_codes
      JOIN users u ON u.id=oauth_codes.user_id AND u.active=1
      WHERE oauth_codes.digest = ? AND oauth_codes.client_id = ? AND oauth_codes.expires_at > ?
      RETURNING scopes`, pair.access, pair.refresh, pair.response.created_at, pair.expires, code, client.id, now()),
    sql(db, 'DELETE FROM oauth_codes WHERE digest = ? AND EXISTS(SELECT 1 FROM oauth_tokens WHERE access_hash = ?)', code, pair.access),
  ])
  if (inserted.meta.changes !== 1) return oauthTokenFailure(c, 'invalid_grant', oauthTokenErrors.invalidGrant)
  const scope = (inserted.results[0] as { scopes?: Scope } | undefined)?.scopes ?? codeRecord.scopes
  return oauthTokenSuccess(c, { ...pair.response, scope })
})

tokenRoutes.post('/oauth/revoke', async (c) => {
  const data = await oauthParameters(c)
  const client = await clientCredentials(c, data)
  const unauthorized = () => c.json({ error: 'unauthorized_client', error_description: 'You are not authorized to revoke this token' }, 403)
  if (!client) return unauthorized()
  if (typeof data.token !== 'string' || !data.token || data.token.length > 256) return c.json({})

  const hash = await digest(data.token)
  const lookup = (column: 'access_hash' | 'refresh_hash') => first<{
    access_hash: string; client_id: string | null; expires_at: number
  }>(c.env.DB, `SELECT t.access_hash,t.client_id,t.expires_at FROM oauth_tokens t
    JOIN users u ON u.id=t.user_id JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    WHERE u.active=1 AND t.${column}=?`, hash)
  let token: { access_hash: string; client_id: string | null; expires_at: number } | null = null
  let refresh = false
  if (data.token_type_hint === 'refresh_token') {
    token = await lookup('refresh_hash')
    refresh = Boolean(token)
  } else {
    token = await lookup('access_hash')
    if (!token) {
      token = await lookup('refresh_hash')
      refresh = Boolean(token)
    }
  }
  if (!token) return c.json({})
  if (token.client_id) {
    const owner = await first<{ confidential: number }>(c.env.DB, 'SELECT confidential FROM oauth_clients WHERE id=?', token.client_id)
    if (owner?.confidential === 1 && token.client_id !== client.id) return unauthorized()
  }
  // Doorkeeper only revokes an access token while it is accessible. A refresh
  // token can still be revoked after its paired access token has expired.
  if (refresh || token.expires_at > now()) await sql(c.env.DB, 'DELETE FROM oauth_tokens WHERE access_hash=?', token.access_hash).run()
  return c.json({})
})

tokenRoutes.get('/oauth/token/info', async (c) => {
  const tokenValue = /^Bearer ([\w.-]+)$/i.exec(c.req.header('Authorization') ?? '')?.[1] ??
    c.req.query('access_token') ?? c.req.query('bearer_token')
  const time = now()
  const token = tokenValue && tokenValue.length <= 256 && await first<{ user_id: string; client_id: string | null; scope: Scope; created_at: number;
    expires_at: number; client_credentials: number }>(c.env.DB, `SELECT t.user_id,t.client_id,COALESCE(t.scopes,t.scope) AS scope,t.created_at,t.expires_at,t.client_credentials
    FROM oauth_tokens t JOIN users u ON u.id=t.user_id JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    WHERE t.access_hash=? AND t.expires_at>? AND u.active=1`, await digest(tokenValue), time)
  c.header('Cache-Control', 'no-store, no-cache')
  if (!token) {
    const message = 'The access token is invalid'
    c.header('WWW-Authenticate', `Bearer realm="Doorkeeper", error="invalid_token", error_description="${message}"`)
    return c.json({ error: 'invalid_token', error_description: message }, 401)
  }
  return c.json({ resource_owner_id: token.client_credentials ? null : token.user_id, scope: scopeParts(token.scope), expires_in: token.expires_at - time,
    application: { uid: token.client_id }, created_at: token.created_at })
})

tokenRoutes.post('/oauth/introspect',async(c)=>{
  const body = c.req.header('Content-Type')?.includes('application/json') ? await jsonObject(c) : await c.req.parseBody()
  const query = c.req.query()
  const parameters = {...body,...query}
  const authorization = c.req.header('Authorization')??''
  const db = c.env.DB
  const at = Math.floor(Date.now()/1000)
  const targetHash = await tokenHash(parameters.token)
  const targetKind = parameters.token_type_hint==='refresh_token'?'refresh':'either'
  let target:Token|null
  if (/^Basic \S+$/i.test(authorization) || parameters.client_id) {
    const client = await clientCredentials(c,parameters,{allowPublicBasic:true})
    if (!client) return introspectionError(c,'invalid_client',invalidClient)
    target = await findToken(db,targetHash,targetKind)
    if (target?.client_id && target.client_id!==client.id) target = null
  } else {
    const bearer = /^Bearer ([\w.-]+)$/i.exec(authorization)?.[1]??parameters.access_token??parameters.bearer_token
    const authorizerHash = await tokenHash(bearer)
    const authorizer = await findToken(db,authorizerHash,'access')
    if (!authorizer) {
      const revoked = authorizerHash && await first(db,'SELECT 1 FROM oauth_revoked_access_tokens WHERE access_hash=?',authorizerHash)
      if (revoked) return introspectionError(c,'invalid_token','The access token was revoked')
      return introspectionError(c,'invalid_request',unauthorizedRequest)
    }
    if (authorizer.expires_at<=at) return introspectionError(c,'invalid_token','The access token expired')
    target = await findToken(db,targetHash,targetKind)
    if (authorizer.access_hash===target?.access_hash || authorizer.client_id!==(target?.client_id??null)) {
      return introspectionError(c,'invalid_token','The access token is invalid')
    }
  }
  c.header('Cache-Control','max-age=0, private, must-revalidate')
  return target && target.expires_at>at
    ? c.json({active:true,scope:target.scope,client_id:target.client_id,token_type:'Bearer',exp:target.expires_at,iat:target.created_at})
    : c.json({active:false})
})
