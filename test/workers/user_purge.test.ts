/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations, createExecutionContext, createMessageBatch, waitOnExecutionContext } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { createMember, digest } from '../../app/controllers/concerns/authentication'
import { createDraft } from '../../app/jobs/application_job'
import { first, sql, today } from '../../app/models/application_record'
import { insertEntry, saveAccount, saveLabel, saveSecurity } from '../../app/models/ledger'
import { saveRule } from '../../app/models/rule'
import worker from '../../config/routes'
import type { Bindings } from '../../config/worker_types'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const app = (workerExports as unknown as {default:Fetcher}).default
const host = 'http://user-purge.test'

test('purges members and the final owner in separate jobs and reopens an empty household through bootstrap',async()=>{
  const db = env.DB
  await applyD1Migrations(db,env.TEST_MIGRATIONS)
  const password = 'purge-test-password'
  const hash = await env.COMPUTE.getByName('passwords').hash(password)
  await sql(db,`INSERT INTO users(id,name,email,password_hash,role,onboarded_at) VALUES
    ('purge-owner','Owner','owner@purge.test',?,'owner','2026-01-01'),
    ('purge-member','Member','member@purge.test',?,'member','2026-01-01')`,hash,hash).run()
  const family = (await first<{family_id:string}>(db,'SELECT family_id FROM family_preferences WHERE id=1'))!.family_id
  const request = (path:string,cookie='',method='GET',fields?:Record<string,string>)=>app.fetch(host+path,{
    redirect:'manual',method,headers:{Origin:host,Cookie:cookie},body:fields ? new URLSearchParams(fields) : undefined,
  })
  const signedIn = async (email:string)=>{
    const login = await request('/sessions','','POST',{email,password})
    expect(login.status).toBe(303)
    return login.headers.get('Set-Cookie')!.split(';')[0]
  }
  const owner = await signedIn('owner@purge.test')
  const member = await signedIn('member@purge.test')
  const job = (id:string)=>first(db,'SELECT state FROM jobs WHERE id=?',`user-purge:${id}`)
  async function deliver(id:string) {
    const ctx = createExecutionContext()
    await worker.queue(createMessageBatch('ifinance-jobs',[{id:'delivery-'+id,timestamp:new Date(),attempts:1,body:{id:`user-purge:${id}`}}]),env,ctx)
    await waitOnExecutionContext(ctx)
    expect(await job(id)).toEqual({state:'complete'})
  }
  const account = await saveAccount(db,{name:'Purge account',type:'depository',currency:'VND'})
  const category = await saveLabel(db,'categories',{name:'Purge expense',classification:'expense'})
  await saveSecurity(db,{ticker:'PURGE',name:'Manual quote',currency:'VND'})
  const security = (await first<{id:string}>(db,"SELECT id FROM securities WHERE ticker='PURGE'"))!.id
  const importId = await createDraft(db,'purge-member',{kind:'transactions',filename:'daily.csv',headers:['date','name','amount']})
  const exportId = 'purge-export'
  const entry = 'purge-entry'
  const token = 'purge-owner-api-credential'
  const rule = await saveRule(db,{name:'Purge rule',action_kind_0:'rename',action_value_0_rename:'Changed'})
  await db.batch([
    insertEntry(db,entry,{accountId:account,date:today(),name:'Transaction',amount:'218950',currency:'VND',category}),
    sql(db,"UPDATE imports SET status='complete',row_count=1,updated_at='2026-01-02T00:00:00Z' WHERE id=?",importId),
    sql(db,"INSERT INTO import_rows(import_id,position,cells) VALUES (?,1,json_array('2026-01-01','name','218950'))",importId),
    sql(db,"INSERT INTO family_exports(id,owner_id,status,size) VALUES (?,'purge-member','completed',3)",exportId),
    sql(db,'INSERT INTO family_export_chunks(export_id,position,contents) VALUES (?,0,?)',exportId,Uint8Array.of(1,2,3)),
    sql(db,"INSERT INTO security_prices(security_id,date,currency,price) VALUES (?,'2026-01-01','VND','12000')",security),
    sql(db,"INSERT INTO exchange_rates(from_currency,to_currency,date,rate) VALUES ('USD','VND','2026-01-01','25000')"),
    sql(db,"INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,'purge-key','purge-owner','Purge test','read')",await digest(token)),
    sql(db,"INSERT INTO jobs(id,kind,ref) VALUES ('purge-pending-rule','rule',?)",rule),
  ])
  const report = env.COMPUTE.getByName('report')
  expect((await report.report()).accounts.map(({id})=>id)).toContain(account)
  const profile = await (await request('/settings/profile',owner)).text()
  expect(profile).toContain('href="/users/purge-owner"')
  expect(profile).toContain('permanently delete your sign-in and all data')
  const blocked = await request('/users/purge-owner',owner,'DELETE')
  expect(blocked.status).toBe(303)
  expect(blocked.headers.get('Location')).toMatch(/^\/settings\/profile\?alert=/)
  expect(await job('purge-owner')).toBeNull()
  expect((await request('/users/purge-member',member,'DELETE')).headers.get('Location')).toMatch(/^\/\?notice=/)
  expect((await request('/settings/profile',member)).headers.get('Location')).toBe('/sessions/new')
  expect(await first(db,"SELECT active FROM users WHERE id='purge-member'")).toEqual({active:0})
  expect(await job('purge-member')).toEqual({state:'pending'})
  expect((await request('/users/purge-owner',owner,'DELETE')).headers.get('Location')).toMatch(/^\/settings\/profile\?alert=/)

  await deliver('purge-member')
  expect(await first(db,"SELECT id FROM users WHERE id='purge-member'")).toBeNull()
  expect(await first(db,'SELECT owner_id,filename,updated_at FROM imports WHERE id=?',importId))
    .toEqual({owner_id:null,filename:'daily.csv',updated_at:'2026-01-02T00:00:00Z'})
  expect(await first(db,'SELECT owner_id,status FROM family_exports WHERE id=?',exportId)).toEqual({owner_id:null,status:'completed'})
  expect(await first(db,'SELECT position FROM family_export_chunks WHERE export_id=?',exportId)).toEqual({position:0})
  expect(await first(db,'SELECT position FROM import_rows WHERE import_id=?',importId)).toEqual({position:1})
  expect((await request('/imports/'+importId,owner)).status).toBe(200)
  expect((await app.fetch(host+'/api/v1/accounts',{headers:{'X-API-Key':token}})).status).toBe(200)

  const deleted = await request('/users/purge-owner',owner,'DELETE')
  expect(deleted.headers.get('Location')).toMatch(/^\/\?notice=/)
  expect(deleted.headers.get('Set-Cookie')).toContain('Max-Age=0')
  expect(await job('purge-owner')).toEqual({state:'pending'})
  expect(await first(db,"SELECT active FROM users WHERE id='purge-owner'")).toEqual({active:0})
  expect((await app.fetch(host+'/api/v1/accounts',{headers:{'X-API-Key':token}})).status).toBe(401)
  await expect(createMember(env,'purge-owner',{name:'Racing member',email:'race@purge.test',password})).rejects.toMatchObject({status:403})

  await db.batch([
    sql(db,'CREATE TABLE purge_retry_fixture(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT) STRICT'),
    sql(db,"INSERT INTO purge_retry_fixture(user_id) VALUES ('purge-owner')"),
  ])
  const retryContext = createExecutionContext()
  await worker.queue(createMessageBatch('ifinance-jobs',[{id:'transient-failure',timestamp:new Date(),attempts:1,body:{id:'user-purge:purge-owner'}}]),env,retryContext)
  await waitOnExecutionContext(retryContext)
  expect(await job('purge-owner')).toEqual({state:'pending'})
  expect(await first(db,'SELECT id FROM accounts WHERE id=?',account)).toEqual({id:account})
  expect(await first(db,'SELECT family_id FROM family_preferences WHERE id=1')).toEqual({family_id:family})
  await sql(db,'DROP TABLE purge_retry_fixture').run()
  await deliver('purge-owner')
  await deliver('purge-owner')
  for (const table of ['users','accounts','entries','categories','imports','import_rows','family_exports','family_export_chunks',
    'rules','exchange_rates','securities','security_prices','snapshots','family_preferences','sessions','api_keys'])
    expect(await first(db,`SELECT COUNT(*) AS count FROM ${table}`)).toEqual({count:0})
  expect(await first(db,"SELECT id FROM jobs WHERE id='purge-pending-rule'")).toBeNull()
  expect((await request('/up')).status).toBe(200)
  expect((await request('/registration/new')).status).toBe(404)

  const nextFamily = crypto.randomUUID()
  await db.batch([
    sql(db,'INSERT INTO family_preferences(id,family_id) VALUES (1,?) ON CONFLICT(id) DO NOTHING',nextFamily),
    sql(db,"INSERT INTO users(id,name,email,password_hash,role) VALUES ('new-owner','Owner','owner@purge.test',?,'owner')",hash),
    sql(db,`INSERT INTO accounts(id,name,type,classification,currency,opening_balance,opening_date,family_id)
      VALUES ('foreign-account','Other household','depository','asset','VND','1200','2026-01-01',?)`,family),
  ])
  expect(nextFamily).not.toBe(family)
  expect(await first(db,'SELECT family_id,currency FROM family_preferences WHERE id=1')).toEqual({family_id:nextFamily,currency:'VND'})
  const replacement = await signedIn('owner@purge.test')
  expect((await request('/',replacement)).headers.get('Location')).toBe('/onboarding')
  expect((await request('/settings/profile',owner)).headers.get('Location')).toBe('/sessions/new')
  expect((await report.report()).accounts).toHaveLength(0)
  await sql(db,"UPDATE users SET onboarded_at='2026-01-01' WHERE id='new-owner'").run()
  expect((await request('/accounts/foreign-account',replacement)).status).toBe(404)
},30_000)
