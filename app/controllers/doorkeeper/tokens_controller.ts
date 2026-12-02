import { Hono } from 'hono'
import type { Environment, Scope } from '../../../config/worker_types'
import { first } from '../../models/application_record'
import { jsonObject, type AppContext } from '../application_controller'
import { clientCredentials, digest } from '../concerns/authentication'

export const tokenRoutes = new Hono<Environment>()

type Token = {
  access_hash:string; client_id:string|null; scope:Scope; created_at:number; expires_at:number
}
type CredentialKind = 'access'|'refresh'|'either'

const tokenQuery = `SELECT t.access_hash,t.client_id,t.scope,t.created_at,t.expires_at FROM oauth_tokens t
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

tokenRoutes.post('/oauth/introspect',async(c)=>{
  const body = c.req.header('Content-Type')?.includes('application/json') ? await jsonObject(c) : await c.req.parseBody()
  const query = c.req.query()
  const parameters = {...query,...body}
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
