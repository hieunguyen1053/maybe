/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import { digest } from '../../app/controllers/concerns/authentication'
import { sql } from '../../app/models/application_record'
import type { Bindings } from '../../config/worker_types'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const app = (workerExports as unknown as {default:Fetcher}).default
const host = 'http://oauth-routes.test'
const native = '/oauth/authorize/native'
const nativeRedirect = 'urn:ietf:wg:oauth:2.0:oob'
const clientSecret = 'local-oauth-client-secret'
let cookie:string

function request(path:string,method='GET',body?:Record<string,string>,headers?:Record<string,string>) {
  return app.fetch(host+path,{method,redirect:'manual',headers:{Origin:host,...headers},body:body&&new URLSearchParams(body)})
}

const clients = {client_id:'native-app',client_secret:clientSecret}
const authorize = {client_id:'native-app',redirect_uri:nativeRedirect,response_type:'code',scope:'read',state:'fixture-state'}

async function nativeCode() {
  const response = await request('/oauth/authorize','POST',{...authorize,approval:'allow'},{Cookie:cookie})
  expect(response.status).toBe(302)
  const target = new URL(response.headers.get('Location')!,host)
  expect(target.pathname).toBe(native)
  expect(target.searchParams.has('state')).toBe(false)
  return {path:target.pathname+target.search,code:target.searchParams.get('code')!}
}

async function exchangeNativeCode(code:string) {
  const minted = await request('/oauth/token','POST',{...clients,grant_type:'authorization_code',redirect_uri:nativeRedirect,code})
  expect(minted.status).toBe(200)
  return minted.json<{access_token:string;refresh_token:string;expires_in:number;created_at:number}>()
}

beforeAll(async()=>{
  await applyD1Migrations(env.DB,env.TEST_MIGRATIONS)
  const password = 'oauth-route-fixture-password'
  const passwordHash = await env.COMPUTE.getByName('passwords').hash(password)
  const secretHash = await digest(clientSecret)
  await env.DB.batch([
    sql(env.DB,`INSERT INTO users(id,name,email,password_hash,role,onboarded_at)
      VALUES ('oauth-route-owner','OAuth owner','owner@oauth-routes.test',?,'owner','2026-01-01')`,passwordHash),
    sql(env.DB,`INSERT INTO oauth_clients(id,owner_id,name,secret_hash,redirect_uri,scope,confidential)
      VALUES ('native-app','oauth-route-owner','Native',?,?,'read',1),
      ('other-app','oauth-route-owner','Other',?,'https://other.example.test/callback','read',1),
      ('public-app','oauth-route-owner','Public',?,?,'read',0)`,secretHash,nativeRedirect,secretHash,secretHash,nativeRedirect),
  ])
  const login = await request('/sessions','POST',{email:'owner@oauth-routes.test',password})
  expect(login.status).toBe(303)
  cookie = login.headers.get('Set-Cookie')!.split(';')[0]
})

test('renders the Rails native authorization code page and completes a one-time exchange',async()=>{
  const anonymous = await request(native+'?code=fixture')
  expect(anonymous.status).toBe(302)
  expect(anonymous.headers.get('Location')).toBe('/sessions/new')
  const issued = await nativeCode()
  const page = await request(issued.path,'GET',undefined,{Cookie:cookie})
  expect(page.status).toBe(200)
  expect(page.headers.get('Cache-Control')).toBe('no-store')
  expect(page.headers.get('Referrer-Policy')).toBe('no-referrer')
  const markup = await page.text()
  expect(markup).toContain(`id="authorization_code" class="block text-sm font-mono text-primary break-all">${issued.code}</code>`)
  expect(markup).toContain('Copy this code and paste it into the application.')
  expect((await exchangeNativeCode(issued.code)).access_token).toBeTruthy()
  const reused = await request('/oauth/token','POST',{...clients,grant_type:'authorization_code',redirect_uri:nativeRedirect,code:issued.code})
  expect(await reused.json()).toEqual({error:'invalid_grant'})
  const denied = await request('/oauth/authorize','DELETE',authorize,{Cookie:cookie})
  expect(denied.status).toBe(400)
  expect(await denied.json()).toMatchObject({error:'access_denied',state:'fixture-state'})
})

test('matches the Turbo Native historical navigation endpoints',async()=>{
  for (const [action,message] of [['recede','Going back…'],['resume','Staying put…'],['refresh','Refreshing…']]) {
    const response = await request(`/${action}_historical_location`)
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toContain('text/html')
    expect(await response.text()).toBe(message)
  }
})

test('matches Doorkeeper introspection for client and bearer credentials, expiry and revocation',async()=>{
  const target = await exchangeNativeCode((await nativeCode()).code)
  const checker = await exchangeNativeCode((await nativeCode()).code)
  const basic = 'Basic '+Buffer.from('native-app:'+clientSecret).toString('base64')
  const bearer = 'Bearer '+checker.access_token
  const check = (value:string,authorization?:string,parameters:Record<string,string>={})=>
    request('/oauth/introspect.json','POST',{token:value,...parameters},authorization?{Authorization:authorization}:undefined)
  const active = {active:true,scope:'read',client_id:'native-app',token_type:'Bearer',
    exp:target.created_at+target.expires_in,iat:target.created_at}
  expect(await (await check(target.access_token,basic)).json()).toEqual(active)
  expect(await (await check(target.access_token,undefined,clients)).json()).toEqual(active)
  expect(await (await check(target.refresh_token,basic,{token_type_hint:'refresh_token'})).json()).toEqual(active)
  expect(await (await check(target.access_token,basic,{token_type_hint:'refresh_token'})).json()).toEqual({active:false})
  expect(await (await check(target.access_token,bearer)).json()).toEqual(active)
  expect(await (await check(target.access_token,undefined,{client_id:'public-app'})).json()).toEqual({active:false})
  expect(await (await check('unknown-token',basic)).json()).toEqual({active:false})

  const foreign = await request('/oauth/token','POST',{grant_type:'client_credentials',client_id:'other-app',client_secret:clientSecret})
  const {access_token:foreignToken} = await foreign.json<{access_token:string}>()
  expect(await (await check(foreignToken,basic)).json()).toEqual({active:false})
  for (const value of [checker.access_token,foreignToken,'unknown-token']) {
    const denied = await check(value,bearer)
    expect(denied.status).toBe(401)
    expect(denied.headers.get('WWW-Authenticate')).toContain('error="invalid_token"')
    expect(await denied.json()).toEqual({error:'invalid_token',error_description:'The access token is invalid',state:'unauthorized'})
  }
  const invalid = await check(target.access_token,undefined,{...clients,client_secret:'wrong'})
  expect(invalid.status).toBe(401)
  expect(await invalid.json()).toMatchObject({error:'invalid_client'})
  const anonymous = await check(target.access_token)
  expect(anonymous.status).toBe(400)
  expect(await anonymous.json()).toMatchObject({error:'invalid_request'})

  await sql(env.DB,'UPDATE oauth_tokens SET expires_at=unixepoch()-1 WHERE access_hash=?',await digest(checker.access_token)).run()
  expect(await (await check(checker.access_token,basic)).json()).toEqual({active:false})
  expect(await (await check(target.access_token,bearer)).json()).toMatchObject({error_description:'The access token expired'})
  const rotated = await request('/oauth/token','POST',{...clients,grant_type:'refresh_token',refresh_token:checker.refresh_token})
  expect(rotated.status).toBe(200)
  expect(await (await check(target.access_token,bearer)).json()).toMatchObject({error_description:'The access token was revoked'})
  const revoke = await request('/oauth/revoke','POST',{...clients,token:target.access_token})
  expect(revoke.status).toBe(200)
  expect(await (await check(target.access_token,basic)).json()).toEqual({active:false})
  const revokedBearer = await check(foreignToken,'Bearer '+target.access_token)
  expect(revokedBearer.status).toBe(401)
  expect(await revokedBearer.json()).toMatchObject({error_description:'The access token was revoked'})
})

test('matches Doorkeeper token revocation ownership, public clients and token hints',async()=>{
  const foreign = await request('/oauth/token','POST',{grant_type:'client_credentials',client_id:'other-app',client_secret:clientSecret})
  const {access_token:foreignToken}=await foreign.json<{access_token:string}>()
  const denied=await request('/oauth/revoke','POST',{...clients,token:foreignToken})
  expect(denied.status).toBe(403)
  expect(await denied.json()).toEqual({error:'unauthorized_client',error_description:'You are not authorized to revoke this token'})

  const malformed=await request('/oauth/revoke','POST',{...clients,client_secret:'wrong',token:foreignToken})
  expect(malformed.status).toBe(403)
  expect(await malformed.json()).toEqual({error:'unauthorized_client',error_description:'You are not authorized to revoke this token'})

  const timestamp=Math.floor(Date.now()/1000)
  const publicAccess='public-token-to-revoke'
  const publicRefresh='public-refresh-to-revoke'
  const publicTokenHash=await digest(publicAccess)
  await sql(env.DB,`INSERT INTO oauth_tokens(access_hash,refresh_hash,user_id,client_id,scope,created_at,expires_at,refresh_expires_at)
    VALUES(?,?,?,'public-app','read',?,?,NULL)`,publicTokenHash,await digest(publicRefresh),'oauth-route-owner',timestamp,timestamp+3600).run()
  const revoked=await request('/oauth/revoke','POST',{...clients,token:publicAccess})
  expect(revoked.status).toBe(200)
  expect(await revoked.json()).toEqual({})
  expect(await sql(env.DB,'SELECT access_hash FROM oauth_tokens WHERE access_hash=?',publicTokenHash).first()).toBeNull()

  const expiredAccess='expired-access-token'
  const expiredRefresh='expired-refresh-token'
  const expiredAccessHash=await digest(expiredAccess)
  await sql(env.DB,`INSERT INTO oauth_tokens(access_hash,refresh_hash,user_id,client_id,scope,created_at,expires_at,refresh_expires_at)
    VALUES(?,?,?,'native-app','read',?,?,NULL)`,expiredAccessHash,await digest(expiredRefresh),'oauth-route-owner',timestamp-7200,timestamp-1).run()
  const expiredAccessRevoke=await request('/oauth/revoke','POST',{...clients,token:expiredAccess})
  expect(expiredAccessRevoke.status).toBe(200)
  expect(await expiredAccessRevoke.json()).toEqual({})
  expect(await sql(env.DB,'SELECT access_hash FROM oauth_tokens WHERE access_hash=?',expiredAccessHash).first()).not.toBeNull()

  const expiredRefreshRevoke=await request('/oauth/revoke','POST',{...clients,token:expiredRefresh,token_type_hint:'refresh_token'})
  expect(expiredRefreshRevoke.status).toBe(200)
  expect(await expiredRefreshRevoke.json()).toEqual({})
  expect(await sql(env.DB,'SELECT access_hash FROM oauth_tokens WHERE access_hash=?',expiredAccessHash).first()).toBeNull()
})
