/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv } from 'cloudflare:workers'
import { applyD1Migrations, createExecutionContext, createMessageBatch, waitOnExecutionContext } from 'cloudflare:test'
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { enqueueSync, processJob, scheduleJobs } from '../../app/jobs/application_job'
import { first, InputError, rows, sql, today } from '../../app/models/application_record'
import { saveAccount, saveTransaction } from '../../app/models/ledger'
import { saveRule } from '../../app/models/rule'
import { commitAccountWrites, expiredSync } from '../../app/models/sync'
import worker from '../../config/routes'
import type { Bindings, JobMessage } from '../../config/worker_types'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const db = env.DB
const origin = 'http://sync.test'
const queued:string[] = []
const manual = {...env,JOBS:{
  send:async({id}:JobMessage)=>{queued.push(id)},
  sendBatch:async(messages:Iterable<{body:JobMessage}>)=>{for (const {body} of messages) queued.push(body.id)},
} as unknown as Bindings['JOBS']}
let cookie:string
let family:string
let cash:string
let bank:string

const request = async (path:string,method='GET',body?:URLSearchParams,headers?:HeadersInit) => {
  const ctx = createExecutionContext()
  const result = await worker.fetch(new Request(origin+path,{
    method,body,headers:{Cookie:cookie??'',Origin:origin,...headers},redirect:'manual',
  }),manual,ctx)
  await waitOnExecutionContext(ctx)
  return result
}

async function deliver(id:string,bindings:Bindings=manual) {
  const ctx = createExecutionContext()
  const batch = createMessageBatch('ifinance-jobs',[{id,timestamp:new Date(),attempts:1,body:{id}}])
  await worker.queue(batch,bindings,ctx)
  await waitOnExecutionContext(ctx)
}

const state = (id:string)=>first<{state:string;lease:number;cursor:string;error:string|null;attempts:number}>(
  db,'SELECT state,lease,cursor,error,attempts FROM jobs WHERE id=?',id)
const revision = async ()=>(await first<{revision:number}>(db,'SELECT revision FROM ledger_revision WHERE id=1'))!.revision
const disabled = (markup:string,label:string)=>new RegExp(`aria-label="${label}" disabled(?:=""|(?=[ />]))`).test(markup)

beforeAll(async()=>{
  await applyD1Migrations(db,env.TEST_MIGRATIONS)
  const hash = await env.COMPUTE.getByName('passwords').hash('sync-password')
  await sql(db,`INSERT INTO users(id,name,email,password_hash,role,onboarded_at)
    VALUES ('sync-owner','Owner','owner@sync.test',?,'owner','2026-01-01')`,hash).run()
  const login = await request('/sessions','POST',new URLSearchParams({email:'owner@sync.test',password:'sync-password'}))
  expect(login.status).toBe(303)
  cookie = login.headers.get('Set-Cookie')!.split(';')[0]
  family = (await first<{family_id:string}>(db,'SELECT family_id FROM family_preferences WHERE id=1'))!.family_id
})

beforeEach(async()=>{
  queued.length = 0
  cash = await saveAccount(db,{name:'Cash for sync',type:'depository',currency:'VND',opening_balance:'500000'})
  bank = await saveAccount(db,{name:'Bank for sync',type:'depository',currency:'VND',opening_balance:'750000'})
})

afterEach(async()=>{
  await db.batch([sql(db,'DELETE FROM jobs'),sql(db,'DELETE FROM rules'),sql(db,'DELETE FROM transfers'),sql(db,'DELETE FROM accounts WHERE family_id=?',family)])
})

test('deduplicates an account refresh and broadcasts completion to open tabs',async()=>{
  const path = '/accounts/'+cash
  const originRevision = await revision()
  const upgrade = await request('/ledger_updates','GET',undefined,{Upgrade:'websocket'})
  expect(upgrade.status).toBe(101)
  const socket = upgrade.webSocket!
  const updates:number[] = []
  socket.addEventListener('message',(event)=>{updates.push(Number(event.data))})
  socket.accept()
  try {
    const requests = await Promise.all([request(path+'/sync','POST'),request(path+'/sync','POST')])
    expect(requests.map((result)=>result.headers.get('Location'))).toEqual([path,path])
    expect(queued).toHaveLength(1)
    const queuedVersion = await revision()
    await expect.poll(()=>updates).toContain(queuedVersion)
    expect(queuedVersion).toBeGreaterThan(originRevision)
    expect(disabled(await (await request(path)).text(),'Sync account')).toBe(true)
    expect(disabled(await (await request('/accounts/'+bank)).text(),'Sync account')).toBe(false)
    expect(await (await request('/accounts')).text()).toContain('aria-label="Syncing balance"')

    const payment = await saveTransaction(db,{account_id:cash,name:'Manual transfer out',amount:'198764',date:today(),nature:'expense'})
    await saveTransaction(db,{account_id:bank,name:'Manual transfer in',amount:'198764',date:today(),nature:'income'})
    await deliver(queued[0])
    expect((await state(queued[0]))?.state).toBe('complete')
    expect(await first(db,'SELECT kind FROM entries WHERE id=?',payment)).toEqual({kind:'transfer'})
    const finished = await revision()
    await expect.poll(()=>updates).toContain(finished)
    expect(finished).toBeGreaterThan(queuedVersion)
    expect(disabled(await (await request(path)).text(),'Sync account')).toBe(false)
    expect(await (await request('/accounts')).text()).not.toContain('aria-label="Syncing balance"')
    await deliver(queued[0])
    expect(await revision()).toBe(finished)
    expect((await state(queued[0]))?.attempts).toBe(1)
  } finally {
    socket.close(1000)
  }
})

test('hides older requests, deduplicates incomplete jobs and permits retry after expiry',async()=>{
  const path = '/accounts/'+cash
  await request(path+'/sync','POST')
  const [id] = queued
  await sql(db,'UPDATE jobs SET created_at=unixepoch()-301 WHERE id=?',id).run()
  expect(disabled(await (await request(path)).text(),'Sync account')).toBe(false)
  await request(path+'/sync','POST')
  expect(queued).toEqual([id])
  await sql(db,'UPDATE jobs SET created_at=unixepoch()-86401 WHERE id=?',id).run()
  await request(path+'/sync','POST')
  expect(queued).toHaveLength(2)
  expect(await state(id)).toMatchObject({state:'failed',error:expiredSync})
  await processJob(manual,id)
  expect((await state(id))?.attempts).toBe(0)
  expect(disabled(await (await request(path)).text(),'Sync account')).toBe(true)
})

test('starts household rules and account children, then propagates a child failure to the parent',async()=>{
  await sql(db,"UPDATE accounts SET status='disabled',active=0 WHERE id=?",bank).run()
  const rule = await saveRule(db,{name:'Household refresh rule',active:'1',condition_0_0_field:'name',condition_0_0_operator:'contains',
    condition_0_0_value:'To recategorize',action_kind_0:'rename',action_value_0_rename:'Updated during refresh'})
  const entry = await saveTransaction(db,{account_id:cash,name:'To recategorize',amount:'7000',date:today(),nature:'expense'})
  await sql(db,'UPDATE entries SET name_locked=0 WHERE id=?',entry).run()
  const firstResponse = await request('/accounts/sync_all','POST')
  expect(firstResponse.headers.get('Location')).toBe('/accounts?notice=Syncing+accounts...')
  await request('/accounts/sync_all','POST')
  expect(queued).toHaveLength(1)
  const [parent] = queued
  expect(disabled(await (await request('/accounts')).text(),'Refresh accounts')).toBe(true)
  await deliver(parent)
  const children = await rows<{id:string;ref:string}>(db,'SELECT id,ref FROM jobs WHERE sync_parent_id=? ORDER BY ref',parent)
  expect(children.map(({ref})=>ref)).toEqual([cash,bank].sort())
  expect(await state(parent)).toMatchObject({state:'running',cursor:'children',lease:0,attempts:1})
  await deliver(parent)
  expect((await state(parent))?.attempts).toBe(1)

  const rules = (await first<{id:string}>(db,'SELECT id FROM jobs WHERE ref=?','refresh:'+family))!.id
  await deliver(rules)
  const ruleJob=(await first<{id:string}>(db,"SELECT id FROM jobs WHERE kind='rule' AND ref=?",rule))!.id
  for(let step=0;step<10&&(await state(ruleJob))?.state!=='complete';step++) await deliver(ruleJob)
  expect(await first(db,'SELECT name FROM entries WHERE id=?',entry)).toEqual({name:'Updated during refresh'})

  await deliver(children[0].id)
  expect((await state(parent))?.state).toBe('running')
  const failedCompute = {getByName(name:string) {
    if (name==='report') return {report:async()=>{throw new InputError('Refresh fixture failure.')}}
    return env.COMPUTE.getByName(name)
  }} as Bindings['COMPUTE']
  await deliver(children[1].id,{...manual,COMPUTE:failedCompute})
  expect((await state(children[1].id))?.state).toBe('failed')
  expect(queued.at(-1)).toBe(parent)
  await deliver(parent)
  expect(await state(parent)).toMatchObject({state:'failed',error:'An account refresh failed.'})
  expect(disabled(await (await request('/accounts')).text(),'Refresh accounts')).toBe(false)
})

test('recovers an undelivered account refresh and does not queue a second child for it',async()=>{
  const offline = {...manual,JOBS:{...manual.JOBS,send:async()=>{throw new Error('Queue offline')}}}
  await enqueueSync(offline,cash)
  const existing = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE sync_scope='account' AND ref=?",cash))!.id
  expect((await state(existing))?.state).toBe('pending')
  expect(queued).toHaveLength(0)

  await request('/accounts/sync_all','POST')
  const [parent] = queued
  await deliver(parent)
  const children = await rows<{id:string;ref:string}>(db,'SELECT id,ref FROM jobs WHERE sync_parent_id=?',parent)
  expect(children.map(({ref})=>ref)).toEqual([bank])
  queued.length = 0
  await scheduleJobs(manual)
  expect(queued).toContain(existing)
  expect(queued).toContain(children[0].id)
  expect(queued).not.toContain(parent)
  await deliver(children[0].id)
  await deliver(parent)
  expect((await state(parent))?.state).toBe('complete')
  expect((await state(existing))?.state).toBe('pending')
  await deliver(existing)
  expect((await state(existing))?.state).toBe('complete')
})

test('queues committed account, reconciliation and transfer writes through the browser routes',async()=>{
  const post = (path:string,fields:Record<string,string>)=>request(path,'POST',new URLSearchParams(fields))
  const queuedAccounts = ()=>rows<{ref:string}>(db,`SELECT ref FROM jobs WHERE sync_scope='account' AND state='pending' ORDER BY ref`)
  const account = await post('/depositories',{'account[name]':'Synchronizing cash','account[balance]':'100000','account[currency]':'VND'})
  expect(account.status).toBe(303)
  const id = account.headers.get('Location')!.split('?')[0].split('/').at(-1)!
  expect(await queuedAccounts()).toEqual([{ref:id}])
  await deliver(queued[0])
  expect((await post('/depositories/'+id,{'account[name]':'Renamed cash'})).status).toBe(303)
  expect(await queuedAccounts()).toEqual([])

  const balance = {'entry[account_id]':cash,'entry[date]':today(),'entry[amount]':'250000'}
  expect((await post('/valuations/confirm_create',balance)).status).toBe(200)
  expect(await queuedAccounts()).toEqual([])
  expect((await post('/valuations',balance)).status).toBe(303)
  expect(await queuedAccounts()).toEqual([{ref:cash}])

  expect((await post('/transfers',{'transfer[from_account_id]':cash,'transfer[to_account_id]':bank,
    'transfer[date]':today(),'transfer[amount]':'219000'})).status).toBe(303)
  expect(await queuedAccounts()).toEqual([cash,bank].sort().map((ref)=>({ref})))
  expect(queued).toHaveLength(3)
})

test('rolls back the sync request with a failed write and repeats a leased sync after a new write',async()=>{
  await expect(commitAccountWrites(db,[
    sql(db,"UPDATE accounts SET name='Rolled back' WHERE id=?",cash),
    sql(db,"INSERT INTO jobs(id,kind,ref) VALUES ('invalid-job','invalid-kind',?)",cash),
  ],[cash],manual.JOBS)).rejects.toThrow()
  expect(await first(db,'SELECT name FROM accounts WHERE id=?',cash)).toEqual({name:'Cash for sync'})
  expect(await first(db,'SELECT id FROM jobs WHERE ref=?',cash)).toBeNull()
  expect(queued).toEqual([])

  await request('/accounts/'+cash+'/sync','POST')
  const id = queued[0]
  let start!:()=>void
  let release!:()=>void
  const started = new Promise<void>((resolve)=>{start=resolve})
  const paused = new Promise<void>((resolve)=>{release=resolve})
  const heldCompute = {getByName(name:string) {
    if (name!=='report') return env.COMPUTE.getByName(name)
    return {report:async()=>{start(); await paused}}
  }} as Bindings['COMPUTE']
  const job = processJob({...manual,COMPUTE:heldCompute},id)
  try {
    await started
    const saved = await request('/transactions','POST',new URLSearchParams({
      'entry[account_id]':cash,'entry[name]':'Saved during sync','entry[amount]':'219000','entry[nature]':'outflow','entry[date]':today(),
    }))
    expect(saved.status).toBe(303)
    expect(await state(id)).toMatchObject({state:'running',cursor:'1'})
    expect(queued).toEqual([id])
  } finally {
    release()
    await job
  }
  expect(await state(id)).toMatchObject({state:'pending',attempts:0})
  expect(queued).toEqual([id,id])
  await deliver(id)
  expect((await state(id))?.state).toBe('complete')
})
