/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import type { Bindings } from '../../config/worker_types'
import { digest } from '../../app/controllers/concerns/authentication'
import { createDraft, processJob, scheduleAccountDeletion } from '../../app/jobs/application_job'
import { familyToday, first, rows, sql } from '../../app/models/application_record'
import { insertEntry, rateStatement, saveAccount, saveLabel, saveTransfer } from '../../app/models/ledger'
import { autoMatchTransfer } from '../../app/models/transfer/matcher'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const app = (workerExports as unknown as {default:Fetcher}).default
const host = 'http://transfer-workflow.test'
const stream = 'text/vnd.turbo-stream.html'
let cookie:string
let from:string
let to:string
let day:string

function request(path:string,method='GET',body?:Record<string,string>,headers?:Record<string,string>) {
  return app.fetch(host+path,{method,redirect:'manual',headers:{Cookie:cookie??'',Origin:host,...headers},
    body:body===undefined?undefined:new URLSearchParams(body)})
}

beforeAll(async()=>{
  await applyD1Migrations(env.DB,env.TEST_MIGRATIONS)
  const hash = await env.COMPUTE.getByName('passwords').hash('transfer-workflow-password')
  await sql(env.DB,"INSERT INTO users(id,email,name,password_hash,role,onboarded_at) VALUES ('transfer-owner','owner@transfer.test','Owner',?,'owner','2026-01-01')",hash).run()
  const login = await request('/sessions','POST',{email:'owner@transfer.test',password:'transfer-workflow-password'})
  expect(login.status).toBe(303)
  cookie = login.headers.get('Set-Cookie')!.split(';')[0]
  from = await saveAccount(env.DB,{name:'USD cash',type:'depository',currency:'USD'})
  to = await saveAccount(env.DB,{name:'Home loan',type:'loan',currency:'VND'})
  day = await familyToday(env.DB)
  await rateStatement(env.DB,{from_currency:'USD',to_currency:'VND',date:day,rate:'25000'}).run()
})

test('accepts Rails query parameters for confirmation and replaces both legs and row controls',async()=>{
  const db = env.DB
  const category = await saveLabel(db,'categories',{name:'Mortgage installments',classification:'expense'})
  const id = await saveTransfer(db,{from_account_id:from,to_account_id:to,date:day,amount:'8.758'})
  const href = '/transfers/'+id
  await sql(db,"UPDATE transfers SET status='pending',notes='Original note' WHERE id=?",id).run()
  const legs = await rows<{id:string;transaction_id:string;account_id:string}>(db,
    'SELECT id,transaction_id,account_id FROM entries WHERE transfer_id=?',id)
  const listing = await (await request('/transactions')).text()
  expect(listing).toContain(`action="${href}?transfer%5Bstatus%5D=confirmed"`)
  expect(listing).toContain(`action="${href}?transfer%5Bstatus%5D=rejected" data-turbo="false"`)
  const drawer = await (await request(href,'GET',undefined,{'Turbo-Frame':'drawer'})).text()
  expect(drawer).toContain('Payment to Home loan')
  expect(drawer).toContain('-$8.76')
  expect(drawer).toContain('+218.950 ₫')

  const headers = {Accept:stream,Referer:host+'/accounts/'+from}
  const invalid = await request(href,'PATCH',{'transfer[status]':'confirmed','transfer[category_id]':'bad-category'},headers)
  expect(invalid.status).toBe(422)
  expect(await invalid.text()).toContain(`target="transfer_error_${id}"`)
  expect(await first(db,'SELECT status,notes FROM transfers WHERE id=?',id)).toEqual({status:'pending',notes:'Original note'})

  const query = new URLSearchParams({'transfer[status]':'confirmed','transfer[notes]':'  First payment  ','transfer[category_id]':category})
  const confirmed = await request(href+'?'+query,'PATCH',{'transfer[status]':'rejected'},headers)
  expect(confirmed.status).toBe(200)
  expect(confirmed.headers.get('Content-Type')).toContain(stream)
  const markup = await confirmed.text()
  for (const leg of legs) {
    expect(markup).toContain(`target="entry_${leg.id}"`)
    expect(markup).toContain(`target="category_menu_transaction_${leg.transaction_id}"`)
    expect(markup).toContain(`target="transfer_match_transaction_${leg.transaction_id}"`)
  }
  expect(markup).toContain('Payment is confirmed')
  expect(await first(db,'SELECT status,notes FROM transfers WHERE id=?',id)).toEqual({status:'confirmed',notes:'  First payment  '})
  expect(await first(db,'SELECT category_id FROM entries WHERE transfer_id=? AND account_id=?',id,from)).toEqual({category_id:category})
})

test('rejects query-only matches atomically and streams the restored transactions',async()=>{
  const db = env.DB
  const id = await saveTransfer(db,{from_account_id:from,to_account_id:to,date:day,amount:'4.5'})
  await sql(db,"UPDATE transfers SET status='pending' WHERE id=?",id).run()
  const href = '/transfers/'+id
  const {inflow_entry_id,outflow_entry_id} = (await first<{inflow_entry_id:string;outflow_entry_id:string}>(
    db,'SELECT inflow_entry_id,outflow_entry_id FROM transfers WHERE id=?',id))!
  const updated = await request(href+'?transfer%5Bstatus%5D=rejected','PATCH',undefined,{Accept:stream,Referer:host+'/transactions'})
  expect(updated.status).toBe(200)
  const markup = await updated.text()
  expect(markup).toContain(`target="entry_${inflow_entry_id}"`)
  expect(markup).toContain(`target="entry_${outflow_entry_id}"`)
  expect(await first(db,'SELECT id FROM transfers WHERE id=?',id)).toBeNull()
  expect(await first(db,'SELECT 1 AS rejected FROM rejected_transfers WHERE inflow_entry_id=? AND outflow_entry_id=?',inflow_entry_id,outflow_entry_id))
    .toEqual({rejected:1})
  expect(await rows(db,'SELECT amount,kind,transaction_kind,transfer_id FROM entries WHERE id IN (?,?) ORDER BY amount_key',inflow_entry_id,outflow_entry_id))
    .toEqual([{amount:'-112500',kind:'transaction',transaction_kind:'standard',transfer_id:null},
      {amount:'4.5',kind:'transaction',transaction_kind:'standard',transfer_id:null}])
})

test('recovers the direction of older zero-value transfers from their entry roles',async()=>{
  const db = env.DB
  const savings = await saveAccount(db,{name:'USD savings',type:'depository',currency:'USD'})
  const id = await saveTransfer(db,{from_account_id:from,to_account_id:savings,date:day,amount:'0'})
  const href = '/transfers/'+id
  // The sign-based backfill can mistake the first zero-valued entry for the outflow.
  await sql(db,"UPDATE transfers SET inflow_entry_id=NULL,outflow_entry_id=? WHERE id=?",id+':in',id).run()
  const drawer = await request(href,'GET',undefined,{'Turbo-Frame':'drawer'})
  expect(drawer.status).toBe(200)
  const markup = await drawer.text()
  expect(markup.indexOf('USD cash')).toBeLessThan(markup.indexOf('USD savings</a>'))
  const removed = await request(href,'DELETE',undefined,{Referer:host+href})
  expect(removed.headers.get('Location')).toBe('/transactions?notice=Transfer+removed')
  expect(await rows(db,'SELECT transfer_id,amount FROM entries WHERE id IN (?,?)',id+':in',id+':out'))
    .toEqual([{transfer_id:null,amount:'0'},{transfer_id:null,amount:'0'}])
})

test('deleting one transaction keeps the other leg outside the income total and exposes it without a transfer',async()=>{
  const db = env.DB
  const id = await saveTransfer(db,{from_account_id:from,to_account_id:to,date:day,amount:'8.76'})
  const kept = id+':in'
  const timestamp = '2026-01-02T03:04:05.000Z'
  await sql(db,'UPDATE entries SET transaction_updated_at=? WHERE id=?',timestamp,kept).run()
  const transaction = (await first<{transaction_id:string}>(db,'SELECT transaction_id FROM entries WHERE id=?',kept))!.transaction_id
  const apiKey = 'transfer-workflow-write-token'
  await sql(db,`INSERT INTO api_keys(digest,id,user_id,name,scope)
    VALUES (?,'transfer-key','transfer-owner','Transfer workflow','read_write')`,await digest(apiKey)).run()
  const removed = await request('/transactions/'+id+':out','DELETE')
  expect(removed.status).toBe(303)
  expect(await first(db,'SELECT id FROM entries WHERE id=?',id+':out')).toBeNull()
  expect(await first(db,'SELECT id FROM transfers WHERE id=?',id)).toBeNull()
  expect(await first(db,'SELECT kind,amount,transaction_kind,transfer_id,transaction_updated_at FROM entries WHERE id=?',kept))
    .toEqual({kind:'transaction',amount:'-219000',transaction_kind:'funds_movement',transfer_id:null,transaction_updated_at:timestamp})

  const api = await request('/api/v1/transactions/'+transaction,'GET',undefined,{'X-Api-Key':apiKey})
  expect(api.status).toBe(200)
  expect(await api.json()).toMatchObject({amount:'-219.000 ₫',transfer:null,updated_at:'2026-01-02T03:04:05Z'})
  const query = new URLSearchParams({'q[search]':'Payment from USD cash','q[amount]':'219000','q[amount_operator]':'equal'})
  const list = await (await request('/transactions?'+query)).text()
  expect(list).toContain('id="total-income">0 ₫</p>')
  expect(list).toContain(`href="/transactions/${kept}"`)
  expect(list).toContain('Transfer • Home loan')
  expect(list).toContain('+/- 219.000 ₫')
  const drawer = await (await request('/transactions/'+kept,'GET',undefined,{'Turbo-Frame':'drawer'})).text()
  expect(drawer).toContain('Open matcher')
  expect(drawer).toContain('name="entry[notes]"')
  expect(drawer).not.toContain('name="entry[amount]"')
})

test('deleting an account through the job keeps the other account’s loan payment',async()=>{
  const db = env.DB
  const removedAccount = await saveAccount(db,{name:'Loan scheduled for deletion',type:'loan',currency:'USD'})
  const id = await saveTransfer(db,{from_account_id:from,to_account_id:removedAccount,date:day,amount:'475'})
  const background = {...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
  await scheduleAccountDeletion(background,removedAccount)
  const job = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE kind='account_delete' AND ref=?",removedAccount))!.id
  await processJob(background,job)
  expect(await first(db,'SELECT state FROM jobs WHERE id=?',job)).toEqual({state:'complete'})
  expect(await first(db,'SELECT id FROM accounts WHERE id=?',removedAccount)).toBeNull()
  expect(await first(db,'SELECT id FROM entries WHERE id=?',id+':in')).toBeNull()
  expect(await first(db,'SELECT id FROM transfers WHERE id=?',id)).toBeNull()
  expect(await first(db,'SELECT kind,amount,transaction_kind,transfer_id FROM entries WHERE id=?',id+':out'))
    .toEqual({kind:'transaction',amount:'475',transaction_kind:'loan_payment',transfer_id:null})
})

test('replacing a transfer and bulk deleting both legs still removes both original rows',async()=>{
  const db = env.DB
  const input = {from_account_id:from,to_account_id:to,date:day,amount:'99'}
  const id = await saveTransfer(db,input)
  await saveTransfer(db,{...input,amount:'100'},id)
  expect(await rows(db,'SELECT amount FROM entries WHERE transfer_id=? ORDER BY amount_key',id))
    .toEqual([{amount:'-2500000'},{amount:'100'}])
  const removed = await app.fetch(host+'/transactions/bulk_deletion',{method:'POST',redirect:'manual',
    headers:{Cookie:cookie,Origin:host,Referer:host+'/transactions'},
    body:new URLSearchParams([['bulk_delete[entry_ids][]',id+':in'],['bulk_delete[entry_ids][]',id+':out']])})
  expect(removed.headers.get('Location')).toBe('/transactions?notice=2+transactions+deleted')
  expect(await first(db,'SELECT id FROM transfers WHERE id=?',id)).toBeNull()
  expect(await rows(db,'SELECT id FROM entries WHERE id IN (?,?)',id+':in',id+':out')).toEqual([])
})

function accountChangeFields(currentFrom:string,currentTo:string,from:string,to:string) {
  return {'transfer[current_from_account_id]':currentFrom,'transfer[current_to_account_id]':currentTo,
    'transfer[from_account_id]':from,'transfer[to_account_id]':to}
}

test('changes From, To and both accounts on a manual transfer without recreating the entries',async()=>{
  const db = env.DB
  const source = await saveAccount(db,{name:'Move USD source',type:'depository',currency:'USD'})
  const newSource = await saveAccount(db,{name:'Move USD replacement',type:'depository',currency:'USD'})
  const destination = await saveAccount(db,{name:'Move VND cash',type:'depository',currency:'VND'})
  const loan = await saveAccount(db,{name:'Move VND loan',type:'loan',currency:'VND'})
  const id = await saveTransfer(db,{from_account_id:source,to_account_id:destination,date:day,amount:'2.5'})
  const href = `/transfers/${id}`
  const transferRow = ()=>first(db,'SELECT id,name,payment_type,notes,status,source,inflow_entry_id,outflow_entry_id FROM transfers WHERE id=?',id)
  const legs = ()=>rows<{id:string;account_id:string;name:string;transaction_kind:string}>(db,
    `SELECT id,account_id,transaction_id,transfer_id,date,currency,amount,name,notes,transaction_kind
     FROM entries WHERE transfer_id=? ORDER BY id`,id)
  await db.batch([
    sql(db,"UPDATE transfers SET notes='Keep transfer note' WHERE id=?",id),
    sql(db,"UPDATE entries SET name='Renamed manually',name_locked=1,notes='Keep entry note' WHERE id=?",id+':out'),
  ])
  const original = await legs()
  expect(original).toMatchObject([{amount:'-62500',currency:'VND'},{amount:'2.5',currency:'USD'}])
  const drawer = await (await request(href,'GET',undefined,{'Turbo-Frame':'drawer'})).text()
  expect(drawer).toMatch(new RegExp(`href="${href}/accounts/edit"[^>]*data-turbo-frame="modal">Change accounts</a>`))
  const modal = await request(`${href}/accounts/edit`,'GET',undefined,{'Turbo-Frame':'modal'})
  expect(modal.status).toBe(200)
  const markup = await modal.text()
  const fromOptions = markup.match(/<select name="transfer\[from_account_id\]"[\s\S]*?<\/select>/)?.[0]
  const toOptions = markup.match(/<select name="transfer\[to_account_id\]"[\s\S]*?<\/select>/)?.[0]
  expect(fromOptions).toContain(`<option value="${source}" selected="">Move USD source · USD</option>`)
  expect(fromOptions).not.toContain(destination)
  expect(toOptions).toContain(`<option value="${destination}" selected="">Move VND cash · VND</option>`)
  expect(toOptions).not.toContain(source)

  const activity = `/accounts/${source}?tab=activity&q%5Bsearch%5D=Renamed+manually`
  const moved = await request(`${href}/accounts`,'POST',accountChangeFields(source,destination,newSource,destination),
    {Accept:stream,Referer:host+activity})
  expect(moved.status).toBe(303)
  expect(moved.headers.get('Location')).toBe(`${activity}&notice=Transfer+accounts+updated`)
  expect(await legs()).toEqual([
    {...original[0],name:'Transfer from Move USD replacement'}, {...original[1],account_id:newSource},
  ])
  expect(await (await request(activity)).text()).not.toContain(`id="entry_${id}:out"`)
  expect(await (await request(`/accounts/${newSource}?tab=activity`)).text()).toContain(`id="entry_${id}:out"`)

  expect((await request(`${href}/accounts`,'POST',accountChangeFields(newSource,destination,newSource,loan))).status).toBe(303)
  expect(await transferRow()).toEqual({id,name:'Payment to Move VND loan',payment_type:'loan_payment',notes:'Keep transfer note',
    status:'confirmed',source:'manual',inflow_entry_id:id+':in',outflow_entry_id:id+':out'})
  expect(await legs()).toEqual([
    {...original[0],account_id:loan,name:'Payment from Move USD replacement'},
    {...original[1],account_id:newSource,transaction_kind:'loan_payment'},
  ])
  const balances = async()=>Object.fromEntries((await env.COMPUTE.getByName('report').accountsById([source,newSource,destination]))
    .map(({id,balance})=>[id,balance]))
  expect(await balances()).toEqual({[source]:'0',[newSource]:'-2.5',[destination]:'0'})

  expect((await request(`${href}/accounts`,'POST',accountChangeFields(newSource,loan,source,destination))).status).toBe(303)
  expect(await legs()).toEqual(original)
  expect(await balances()).toEqual({[source]:'-2.5',[newSource]:'0',[destination]:'62500'})
  expect(await transferRow()).toMatchObject({name:'Transfer to Move VND cash',payment_type:'funds_movement',notes:'Keep transfer note'})
})

test('keeps a pending match, its original names and its CSV transaction when moving an endpoint',async()=>{
  const db = env.DB
  const source = await saveAccount(db,{name:'Matched USD source',type:'depository',currency:'USD'})
  const destination = await saveAccount(db,{name:'Matched USD destination',type:'depository',currency:'USD'})
  const creditCard = await saveAccount(db,{name:'Matched USD card',type:'credit_card',currency:'USD'})
  const importId = await createDraft(db,'transfer-owner',{kind:'transactions',filename:'matched-transfer.csv',headers:['date','amount']})
  const imported = 'transfer-move-imported', counterpart = 'transfer-move-counterpart'
  await db.batch([
    sql(db,"UPDATE imports SET status='complete' WHERE id=?",importId),
    insertEntry(db,imported,{accountId:source,date:day,name:'Original CSV name',amount:'16.4826',currency:'USD',importId}),
    insertEntry(db,counterpart,{accountId:destination,date:day,name:'Original counterpart name',amount:'-16.4826',currency:'USD'}),
  ])
  await autoMatchTransfer(db,imported)
  const match = (await first<{id:string}>(db,'SELECT id FROM transfers WHERE outflow_entry_id=? AND inflow_entry_id=?',imported,counterpart))!
  expect(match).toBeTruthy()
  expect((await request(`/transfers/${match.id}/accounts`,'POST',accountChangeFields(source,destination,creditCard,destination))).status).toBe(303)
  expect(await first(db,'SELECT status,source,payment_type,inflow_entry_id,outflow_entry_id FROM transfers WHERE id=?',match.id))
    .toEqual({status:'pending',source:'match',payment_type:'cc_payment',inflow_entry_id:counterpart,outflow_entry_id:imported})
  expect(await rows(db,'SELECT id,name,account_id,import_id,transaction_kind FROM entries WHERE transfer_id=? ORDER BY id',match.id)).toEqual([
    {id:counterpart,name:'Original counterpart name',account_id:destination,import_id:null,transaction_kind:'funds_movement'},
    {id:imported,name:'Original CSV name',account_id:creditCard,import_id:importId,transaction_kind:'cc_payment'},
  ])
})

test('rejects invalid and stale destinations for both legs without partially moving a transfer',async()=>{
  const db = env.DB
  const account = (name:string,currency='USD')=>saveAccount(db,{name,type:'depository',currency})
  const source = await account('Concurrent transfer source')
  const destination = await account('Concurrent transfer destination')
  const firstFrom = await account('Concurrent first source')
  const firstTo = await account('Concurrent first destination')
  const secondFrom = await account('Concurrent second source')
  const secondTo = await account('Concurrent second destination')
  const foreign = await account('Concurrent other household')
  const disabled = await account('Concurrent disabled')
  const otherCurrency = await account('Concurrent other currency','VND')
  await db.batch([
    sql(db,"UPDATE accounts SET family_id='another-household' WHERE id=?",foreign),
    sql(db,"UPDATE accounts SET status='disabled',active=0 WHERE id=?",disabled),
  ])
  const id = await saveTransfer(db,{from_account_id:source,to_account_id:destination,date:day,amount:'17.4'})
  const path = `/transfers/${id}/accounts`
  const submit = (from:string,to:string)=>request(path,'POST',accountChangeFields(source,destination,from,to),{Accept:stream})
  const endpoints = ()=>rows(db,'SELECT id,account_id FROM entries WHERE transfer_id=? ORDER BY id',id)
  const revision = ()=>first<{revision:number}>(db,'SELECT revision FROM ledger_revision WHERE id=1')
  const originalRevision = (await revision())!.revision
  for (const invalidTo of [firstFrom,foreign,disabled,otherCurrency]) {
    const response = await submit(firstFrom,invalidTo)
    expect(response.status).toBe(422)
    expect(await response.text()).toContain('action="replace" target="modal"')
  }
  expect(await endpoints()).toEqual([{id:id+':in',account_id:destination},{id:id+':out',account_id:source}])
  expect(await revision()).toEqual({revision:originalRevision})

  const attempts = await Promise.all([submit(firstFrom,firstTo),submit(secondFrom,secondTo)])
  expect(attempts.map(({status})=>status).sort()).toEqual([303,409])
  const [movedFrom,movedTo] = attempts[0].status === 303 ? [firstFrom,firstTo] : [secondFrom,secondTo]
  const stale = await attempts.find(({status})=>status === 409)!.text()
  expect(stale).toContain('action="replace" target="modal"')
  expect(stale).toContain(`name="transfer[current_from_account_id]" value="${movedFrom}"`)
  expect(stale).toContain(`name="transfer[current_to_account_id]" value="${movedTo}"`)
  expect(await endpoints()).toEqual([{id:id+':in',account_id:movedTo},{id:id+':out',account_id:movedFrom}])
  expect(await revision()).toEqual({revision:originalRevision + 1})
})
