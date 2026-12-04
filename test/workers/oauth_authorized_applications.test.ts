/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { digest } from '../../app/controllers/concerns/authentication'
import { first, sql } from '../../app/models/application_record'
import type { Bindings } from '../../config/worker_types'

const env = workerEnv as unknown as Bindings&{TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const app = (workerExports as unknown as {default:Fetcher}).default
const origin = 'http://oauth.test'

test('lists and revokes only personal authorizations, preserving other users and service tokens',async()=>{
  const db = env.DB
  await applyD1Migrations(db,env.TEST_MIGRATIONS)
  const password = 'oauth-fixture-password'
  const hash = await env.COMPUTE.getByName('passwords').hash(password)
  await sql(db,`INSERT INTO users(id,name,email,password_hash,role,onboarded_at) VALUES
    ('oauth-owner','Owner','owner@oauth.test',?,'owner','2026-01-01'),
    ('oauth-member','Member','member@oauth.test',?,'member',NULL)`,hash,hash).run()
  const request = (path:string,cookie='',options:RequestInit={})=>app.fetch(origin+path,{
    redirect:'manual',...options,headers:{Origin:origin,Cookie:cookie,...options.headers},
  })
  const form = (path:string,fields:Record<string,string>,cookie='')=>request(path,cookie,{method:'POST',body:new URLSearchParams(fields)})
  const json = (path:string,body:unknown)=>request(path,'',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  const bearer = (path:string,token:string)=>request(path,'',{headers:{Authorization:'Bearer '+token}})
  async function signIn(email:string) {
    const response = await form('/sessions',{email,password})
    expect(response.status).toBe(303)
    return response.headers.get('Set-Cookie')!.split(';')[0]
  }
  const owner=await signIn('owner@oauth.test')
  const member=await signIn('member@oauth.test')
  expect((await request('/oauth/authorized_applications')).headers.get('Location')).toBe('/sessions/new')

  const secret = 'local-fixture-secret'
  const redirect = 'https://oauth-client.example.test/callback'
  for (const [id,name] of [['shared-client','Shared authorization'],['code-only','Pending code only'],['machine-only','Service automation']]) {
    await sql(db,`INSERT INTO oauth_clients(id,owner_id,name,secret_hash,redirect_uri,scope,client_kind)
      VALUES (?,'oauth-owner',?,?,?,'read','user')`,id,name,await digest(secret),redirect).run()
  }
  expect(await first(db,"SELECT created_at IS NOT NULL AS stamped FROM oauth_clients WHERE id='shared-client'")).toEqual({stamped:1})
  await sql(db,"UPDATE oauth_clients SET created_at=1748739723,updated_at=1748739723 WHERE id='shared-client'").run()

  async function grant(clientId:string,cookie:string) {
    const response=await form('/oauth/authorize',{client_id:clientId,response_type:'code',redirect_uri:redirect,scope:'read',approval:'allow'},cookie)
    expect(response.status).toBe(303)
    return new URL(response.headers.get('Location')!).searchParams.get('code')!
  }
  const exchange = (code:string)=>form('/oauth/token',{grant_type:'authorization_code',client_id:'shared-client',client_secret:secret,
    redirect_uri:redirect,code})
  const token=(response:Response)=>response.json<{access_token:string;refresh_token:string;created_at:number}>()
  const personal=await token(await exchange(await grant('shared-client',member)))
  const other=await token(await exchange(await grant('shared-client',owner)))
  const pending=await grant('shared-client',member)
  const otherPending=await grant('shared-client',owner)
  await grant('code-only',member)
  const machineResponse=await form('/oauth/token',{grant_type:'client_credentials',client_id:'machine-only',client_secret:secret,scope:'read'})
  expect(machineResponse.status,'issue service token').toBe(200)
  const machine=await machineResponse.json<{access_token:string;refresh_token?:string;created_at:number}>()
  expect(machine.refresh_token).toBeUndefined()
  expect(machine.created_at).toBeGreaterThan(1748739723)

  const machineInfo=await bearer('/oauth/token/info.json',machine.access_token)
  expect(await machineInfo.json()).toMatchObject({resource_owner_id:null,application:{uid:'machine-only'},scope:['read']})
  const machineAccounts=await bearer('/api/v1/accounts',machine.access_token)
  expect(machineAccounts.status).toBe(401)
  expect(await machineAccounts.json()).toEqual({error:'unauthorized',message:'Access token is invalid - missing resource owner'})
  const info=await bearer('/oauth/token/info',personal.access_token)
  expect(info.status,'read personal token info').toBe(200)
  expect(await info.json()).toMatchObject({resource_owner_id:'oauth-member',application:{uid:'shared-client'},scope:['read'],
    created_at:personal.created_at,expires_in:expect.any(Number)})

  await sql(db,'UPDATE oauth_tokens SET expires_at=unixepoch()-1 WHERE user_id=? AND client_id=?','oauth-member','shared-client').run()
  const list=await (await request('/oauth/authorized_applications',member)).text()
  expect(list).toContain('Your authorized applications')
  expect(list).toContain('2025-06-01 01:02:03')
  expect(list).toContain('Shared authorization')
  expect(list).not.toContain('Pending code only')
  expect(list).not.toContain('Service automation')
  const memberJson=await (await request('/oauth/authorized_applications.json',member)).json()
  expect(memberJson).toEqual([{id:'shared-client',name:'Shared authorization',created_at:'2025-06-01T01:02:03.000Z'}])
  const ownerJson=await (await request('/oauth/authorized_applications',owner,{headers:{Accept:'application/json'}})).json<Record<string,unknown>[]>()
  expect(ownerJson).toHaveLength(1)
  expect(ownerJson[0]).toMatchObject({id:'shared-client',owner_id:'oauth-owner',confidential:true})
  expect(ownerJson[0]).not.toHaveProperty('secret')
  expect(ownerJson[0]).not.toHaveProperty('secret_hash')

  const expired=await bearer('/oauth/token/info',personal.access_token)
  expect(expired.status).toBe(401)
  expect(expired.headers.get('WWW-Authenticate')).toContain('error="invalid_token"')
  const refresh=await form('/oauth/token',{grant_type:'refresh_token',client_id:'shared-client',client_secret:secret,refresh_token:personal.refresh_token})
  expect(refresh.status,'refresh expired access').toBe(200)
  const rotated=await token(refresh)
  expect((await bearer('/api/v1/accounts',rotated.access_token)).status,'use the rotated personal token').toBe(200)

  const revoked=await request('/oauth/authorized_applications/shared-client.json',member,{method:'DELETE'})
  expect(revoked.status).toBe(204)
  expect(await (await request('/oauth/authorized_applications.json',member)).json()).toEqual([])
  expect((await bearer('/oauth/token/info',rotated.access_token)).status).toBe(401)
  expect((await exchange(pending)).status).toBe(400)
  expect((await form('/oauth/token',{grant_type:'refresh_token',client_id:'shared-client',client_secret:secret,
    refresh_token:rotated.refresh_token})).status).toBe(400)
  expect((await bearer('/oauth/token/info',other.access_token)).status,'keep the other user’s token').toBe(200)
  expect((await exchange(otherPending)).status,'keep the other user’s code').toBe(200)
  expect((await bearer('/oauth/token/info',machine.access_token)).status,'keep service tokens').toBe(200)

  const device={device_id:'fixture-phone',device_name:'Phone',device_type:'android',os_version:'15',app_version:'1.0'}
  const logins=await Promise.all([1,2].map(()=>json('/api/v1/auth/login',{email:'member@oauth.test',password,device})))
  expect(logins.map(({status})=>status)).toEqual([200,200])
  const mobileTokens=await Promise.all(logins.map(token))
  const statuses=await Promise.all(mobileTokens.map(async({access_token})=>(await bearer('/oauth/token/info',access_token)).status))
  expect(statuses.toSorted()).toEqual([200,401])
  expect(await first(db,"SELECT COUNT(*) AS count FROM oauth_clients WHERE owner_id='oauth-member' AND client_kind='mobile'")).toEqual({count:1})
  const mobile=mobileTokens[statuses.indexOf(200)]
  const mobileListing=await (await request('/oauth/authorized_applications.json',member)).json<Record<string,unknown>[]>()
  expect(mobileListing).toHaveLength(1)
  expect(mobileListing[0]).toMatchObject({name:'Mobile App - fixture-phone',uid:expect.any(String)})
  const mobileWithUnregisteredDevice=await json('/api/v1/auth/refresh',{
    refresh_token:mobile.refresh_token,device:{...device,device_id:'different-phone'},
  })
  expect(mobileWithUnregisteredDevice.status,'Rails refreshes the token even when the supplied device is not registered').toBe(200)
  const mobileAfterUnregisteredDevice=await token(mobileWithUnregisteredDevice)
  expect((await json('/api/v1/auth/refresh',{refresh_token:other.refresh_token,device})).status,
    'Rails does not bind the mobile refresh action to a mobile client').toBe(200)
  const mobileRotated=await json('/api/v1/auth/refresh',{refresh_token:mobileAfterUnregisteredDevice.refresh_token,device})
  expect(mobileRotated.status,'refresh the token for the registered device').toBe(200)
  const mobileId=String(mobileListing[0].uid)
  const result=await form('/oauth/authorized_applications/'+mobileId,{_method:'delete'},member)
  expect(result.headers.get('Location')).toBe('/oauth/authorized_applications?notice=Application+revoked.')
  expect((await bearer('/oauth/token/info',(await token(mobileRotated)).access_token)).status).toBe(401)
},30_000)
