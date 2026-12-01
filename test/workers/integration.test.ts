/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, describe, expect, test } from 'vitest'
import { digest } from '../../app/controllers/concerns/authentication'
import { first, rows, sql, today } from '../../app/models/application_record'
import { shiftDate } from '../../app/models/period'
import { appendDraft, createDraft, importMapKey, processJob, submitImport } from '../../app/jobs/application_job'
import { familyExportMessage, processFamilyExport } from '../../app/jobs/family_data_export_job'
import { unzipSync, strFromU8 } from 'fflate'
import { formatMoney } from '../../lib/money'
import { buildFamilyArchive } from '../../app/models/family/data_exporter'
import { insertEntry, saveAccount, saveBudget, saveBudgetCategory, saveLabel, saveSecurity, saveTrade, saveTransaction, saveValuation } from '../../app/models/ledger'
import type { Bindings } from '../../config/worker_types'

const env = workerEnv as unknown as Bindings & { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }
const host = 'http://ifinance.test'
const app = (workerExports as unknown as { default: Fetcher }).default
const web = (path: string, cookie?: string) => app.fetch(host + path, {
  redirect: 'manual', headers: cookie ? { Cookie: cookie } : {},
})
const form = (path: string, fields: Record<string, string>, cookie?: string) => app.fetch(host + path, {
  method: 'POST', redirect: 'manual',
  headers: { Origin: host, ...(cookie ? { Cookie: cookie } : {}) },
  body: new URLSearchParams(fields),
})
const json = (path: string, body: unknown, headers: Record<string, string> = {}) => app.fetch(host + path, {
  method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', Origin: host, ...headers }, body: JSON.stringify(body),
})
async function cookie(email: string, password: string) {
  const result = await form('/sessions', { email, password })
  expect(result.status).toBe(303)
  return result.headers.get('set-cookie')!.split(';')[0]
}
async function finishOnboarding(session:string) {
  expect((await form('/onboarding',{name:'Test member',family_name:'Test household'},session)).status).toBe(303)
  expect((await form('/onboarding/preferences',{date_format:'%m-%d-%Y',theme:'system',default_period:'last_30_days'},session)).status).toBe(303)
  expect((await form('/onboarding/goals',{goals:'cashflow'},session)).status).toBe(303)
}

let owner: string
const device = { device_id: 'local-phone', device_name: 'Phone', device_type: 'android', os_version: '15', app_version: '1.0' }

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
  const hash = await env.COMPUTE.getByName('passwords').hash('test-password')
  await sql(env.DB, "INSERT INTO users(id,email,name,password_hash,role,onboarded_at) VALUES ('owner','owner@test.local','Chủ nhà',?,'owner',?)", hash, new Date().toISOString()).run()
  owner = await cookie('owner@test.local', 'test-password')
}, 20_000)

describe('iFinance in the Workers runtime', () => {
  test('isolates registration, chat and member password resets', async () => {
    expect((await web('/api/v1/auth/signup')).status).toBe(404)
    expect((await web('/api/v1/chats')).status).toBe(404)
    expect((await web('/chats')).status).toBe(404)
    expect((await web('/registration/new')).status).toBe(404)
    expect((await form('/settings/members', { name: 'A', email: 'a@test.local', password: 'initial-pass' })).status).toBe(303)
    expect((await form('/settings/members', { name: 'Thành viên', email: 'member@test.local', password: 'initial-pass' }, owner)).status).toBe(303)
    expect((await form('/settings/members', { name: 'Thành viên 2', email: 'member2@test.local', password: 'other-password' }, owner)).status).toBe(303)
    const member = await cookie('member@test.local', 'initial-pass')
    expect((await web('/',member)).headers.get('location')).toBe('/onboarding')
    await finishOnboarding(member)
    expect((await form('/settings/members', {}, member)).status).toBe(403)
    expect((await web('/settings/preferences',owner)).status).toBe(200)
    expect((await form('/settings/preferences',{date_format:'%d/%m/%Y',theme:'dark',default_period:'current_month'},owner)).status).toBe(303)
    expect(await first(env.DB,'SELECT date_format FROM family_preferences WHERE id=1')).toEqual({date_format:'%d/%m/%Y'})
    await form('/settings/preferences',{date_format:'%m-%d-%Y'},owner)
    expect((await form('/settings/password', { current_password: 'initial-pass', password: 'changed-pass' }, member)).status).toBe(303)
    expect((await form('/sessions', { email: 'member@test.local', password: 'initial-pass' })).status).toBe(401)
    const mobile = await json('/api/v1/auth/login', { email: 'member@test.local', password: 'changed-pass', device })
    expect(mobile.status).toBe(200)
    const tokens = await mobile.json<{ access_token: string; refresh_token: string }>()
    expect((await web('/api/v1/accounts')).status).toBe(401)
    expect((await app.fetch(host + '/api/v1/accounts', { headers: { Authorization: 'Bearer ' + tokens.access_token } })).status).toBe(200)
    const memberRow = await first<{ id: string }>(env.DB, "SELECT id FROM users WHERE email='member@test.local'")
    expect((await form('/settings/members/' + memberRow!.id + '/reset', { password: 'reset-pass' }, owner)).status).toBe(303)
    expect((await web('/', member)).headers.get('location')).toBe('/sessions/new')
    expect((await json('/api/v1/auth/refresh', { refresh_token: tokens.refresh_token, device })).status).toBe(401)
    expect((await app.fetch(host + '/api/v1/accounts', { headers: { Authorization: 'Bearer ' + tokens.access_token } })).status).toBe(401)
    expect(await cookie('member@test.local', 'reset-pass')).toContain('ifinance_session=')
    expect((await form('/settings/members', { name: 'Remove me', email: 'remove@test.local', password: 'remove-pass' }, owner)).status).toBe(303)
    const removable = await first<{ id:string }>(env.DB,"SELECT id FROM users WHERE email='remove@test.local'")
    const removedSession=await cookie('remove@test.local','remove-pass')
    expect((await form(`/settings/members/${removable!.id}/delete`,{},owner)).status).toBe(303)
    expect((await web('/',removedSession)).headers.get('location')).toBe('/sessions/new')
    expect((await form('/sessions',{email:'remove@test.local',password:'remove-pass'})).status).toBe(401)
  }, 20_000)

  test('preserves the separate MFA verification step and consumes backup codes', async () => {
    const member = await first<{ id: string }>(env.DB, "SELECT id FROM users WHERE email='member2@test.local'")
    const id = member!.id
    const recovery = 'abcdeeff01020304'
    await env.DB.batch([
      sql(env.DB, "UPDATE users SET otp_secret='JBSWY3DPEHPK3PXP' WHERE id=?", id),
      sql(env.DB, 'INSERT INTO recovery_codes(user_id,digest) VALUES (?,?)', id, await digest(recovery)),
    ])
    const login = await form('/sessions', { email: 'member2@test.local', password: 'other-password' })
    expect(login.headers.get('location')).toBe('/mfa/verify')
    const challenge = login.headers.get('set-cookie')!.split(';')[0]
    expect(challenge).toContain('ifinance_mfa=')
    expect((await web('/', challenge)).headers.get('location')).toBe('/sessions/new')
    expect((await web('/mfa/verify', challenge)).status).toBe(200)
    expect((await form('/mfa/verify', { code: '0000' }, challenge)).status).toBe(422)
    const verified = await form('/mfa/verify', { code: recovery }, challenge)
    expect(verified.headers.get('location')).toBe('/')
    expect(verified.headers.get('set-cookie')).toContain('ifinance_session=')
    expect((await form('/mfa/verify', { code: recovery }, challenge)).headers.get('location')).toBe('/sessions/new')
  })

  test('records fees, income and atomic transfers in VND', async () => {
    const a = await form('/accounts', { name: 'Tiền mặt', opening_balance: '1250000', currency: 'VND' }, owner)
    const b = await form('/accounts', { name: 'Ví phụ', opening_balance: '0', currency: 'VND' }, owner)
    expect(a.status).toBe(303)
    expect(b.status).toBe(303)
    const from = a.headers.get('location')!.split('/').pop()!
    const to = b.headers.get('location')!.split('/').pop()!
    const key = 'test-read-only'
    await sql(env.DB, 'INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,?,?,?,?)', await digest(key), 'read-key', 'owner', 'Test', 'read').run()
    const write = (name: string, amount: string, nature: string) => form('/transactions',
      { name, amount, nature, account_id: from, date: today() }, owner)
    expect((await write('Ăn trưa', '50000', 'expense')).status).toBe(303)
    expect((await write('Lương', '350000', 'income')).status).toBe(303)
    expect((await form('/transfers', { from_account_id: from, to_account_id: to, amount: '100000', date: today() }, owner)).status).toBe(303)
    const report = await env.COMPUTE.getByName('report').report()
    expect(report).toMatchObject({ assets: '1550000', net: '1550000', income: '350000', expenses: '50000' })
    expect(report.accounts.find((a) => a.id === from)?.balance).toBe('1450000')
    expect(report.accounts.find((a) => a.id === to)?.balance).toBe('100000')
    expect(formatMoney('1250000')).toBe('1.250.000 ₫')
    expect(await rows(env.DB, "SELECT id FROM ledger WHERE kind='transfer'")).toHaveLength(2)
    expect((await web('/', owner)).status).toBe(200)
    const transactions = await app.fetch(host + '/api/v1/transactions?type=income&search=L%C6%B0%C6%A1ng', { headers: { 'X-Api-Key': key } })
    expect(transactions.status).toBe(200)
    const apiBody=await transactions.json<{transactions:Record<string,any>[];pagination:Record<string,number>}>()
    expect(apiBody).toMatchObject({ transactions: [{ name: 'Lương', classification: 'income' }], pagination: { total_count: 1 } })
    expect(Object.keys(apiBody.transactions[0]).sort()).toEqual([
      'account','amount','category','classification','created_at','currency','date','id','merchant','name','notes','tags','transfer','updated_at',
    ])
    expect(apiBody.transactions[0]).toMatchObject({account:{id:from,name:'Tiền mặt',account_type:'depository'},category:null,merchant:null,tags:[],transfer:null})
    expect((await json('/api/v1/transactions', { transaction: {} }, { 'X-Api-Key': key })).status).toBe(403)
  })

  test('reconciles balances through preview and confirmation routes', async () => {
    const created=await form('/accounts',{name:'Reconciliation cash',type:'depository',opening_balance:'100000',currency:'VND',opening_date:'2024-01-01'},owner)
    expect(created.status).toBe(303)
    const accountId=created.headers.get('location')!.split('/').pop()!
    expect((await web(`/valuations/new?account_id=${accountId}`,owner)).status).toBe(200)
    const preview=await form('/valuations/confirm_create',{
      'entry[account_id]':accountId,'entry[date]':today(),'entry[amount]':'150000',
    },owner)
    expect(preview.status).toBe(200)
    expect(await preview.text()).toContain('Confirm balance adjustment')
    expect((await form('/valuations',{
      'entry[account_id]':accountId,'entry[date]':today(),'entry[amount]':'150000',
    },owner)).status).toBe(303)
    const valuation=await first<{id:string}>(env.DB,"SELECT id FROM entries WHERE account_id=? AND kind='valuation' AND valuation_type='reconciliation' ORDER BY date DESC",accountId)
    const updatePreview=await form(`/valuations/${valuation!.id}/confirm_update`,{
      'entry[account_id]':accountId,'entry[date]':today(),'entry[amount]':'175000',
    },owner)
    expect(updatePreview.status).toBe(200)
    expect((await form(`/valuations/${valuation!.id}`,{
      'entry[account_id]':accountId,'entry[date]':today(),'entry[amount]':'175000',
    },owner)).status).toBe(303)
    expect(await first(env.DB,'SELECT amount FROM entries WHERE id=?',valuation!.id)).toEqual({amount:'175000'})
  })

  test('lists, opens and deletes holdings from ledger trades', async () => {
    const accountResponse=await form('/accounts',{name:'Portfolio test',type:'investment',opening_balance:'200000',currency:'VND',opening_date:'2024-01-01'},owner)
    const accountId=accountResponse.headers.get('location')!.split('/').pop()!
    expect(accountResponse.status).toBe(303)
    expect((await form('/securities',{ticker:'PARITY',name:'Parity Security',currency:'VND'},owner)).status).toBe(303)
    const security=await first<{id:string}>(env.DB,"SELECT id FROM securities WHERE ticker='PARITY'")
    expect((await form('/security_prices',{security_id:security!.id,date:today(),price:'10000'},owner)).status).toBe(303)
    expect((await form('/trades',{account_id:accountId,security_id:security!.id,side:'buy',date:today(),quantity:'10',price:'10000'},owner)).status).toBe(303)
    const listing=await web(`/holdings?account_id=${accountId}`,owner)
    expect(listing.status).toBe(200)
    expect(await listing.text()).toContain('Parity Security')
    expect((await web(`/holdings/${security!.id}?account_id=${accountId}`,owner)).status).toBe(200)
    expect((await form(`/holdings/${security!.id}?account_id=${accountId}`,{account_id:accountId,_method:'delete'},owner)).status).toBe(303)
    expect(await first(env.DB,"SELECT COUNT(*) AS count FROM entries WHERE account_id=? AND security_id=? AND kind='trade'",accountId,security!.id)).toEqual({count:0})
  })

  test('creates properties through Rails overview, value and address steps', async () => {
    const formPage=await web('/properties/new',owner)
    expect(formPage.status).toBe(200)
    expect(await formPage.text()).toContain('Property type')
    const created=await form('/properties',{
      'account[name]':'Hanoi home','account[subtype]':'single_family_home',
      'account[accountable_attributes][year_built]':'2010','account[accountable_attributes][area_value]':'90',
      'account[accountable_attributes][area_unit]':'sqm',
    },owner)
    expect(created.headers.get('location')).toMatch(/^\/properties\/.+\/balances$/)
    const accountId=created.headers.get('location')!.split('/')[2]
    expect(await first(env.DB,'SELECT status,active,subtype FROM accounts WHERE id=?',accountId))
      .toEqual({status:'draft',active:0,subtype:'single_family_home'})
    expect((await web(`/properties/${accountId}/balances`,owner)).status).toBe(200)
    const value=await form(`/properties/${accountId}/update_balances`,{'account[balance]':'2500000000'},owner)
    expect(value.headers.get('location')).toBe(`/properties/${accountId}/address`)
    expect(await first(env.DB,"SELECT amount FROM entries WHERE account_id=? AND kind='valuation' AND valuation_type='reconciliation'",accountId))
      .toEqual({amount:'2500000000'})
    expect((await web(`/properties/${accountId}/address`,owner)).status).toBe(200)
    const address=await form(`/properties/${accountId}/update_address`,{
      'property[address_attributes][line1]':'12 Example Street','property[address_attributes][locality]':'Hà Nội',
      'property[address_attributes][region]':'Hoàn Kiếm','property[address_attributes][postal_code]':'100000',
      'property[address_attributes][country]':'Vietnam',
    },owner)
    expect(address.headers.get('location')).toBe(`/accounts/${accountId}`)
    expect(await first(env.DB,'SELECT status,active,details FROM accounts WHERE id=?',accountId)).toMatchObject({
      status:'active',active:1,details:expect.stringContaining('Hà Nội'),
    })
    const report=await env.COMPUTE.getByName('report').report()
    expect(report.accounts.find((account)=>account.id===accountId)?.balance).toBe('2500000000')
  })

  test('creates a new transfer match from a transaction', async () => {
    const from=await form('/accounts',{name:'Transfer source',type:'depository',opening_balance:'1000000000',currency:'VND',opening_date:'2024-01-01'},owner)
    const to=await form('/accounts',{name:'Transfer destination',type:'depository',opening_balance:'0',currency:'VND',opening_date:'2024-01-01'},owner)
    const fromId=from.headers.get('location')!.split('/').pop()!
    const toId=to.headers.get('location')!.split('/').pop()!
    const expense=await form('/transactions',{name:'Transfer candidate',account_id:fromId,date:today(),amount:'987654321',nature:'expense'},owner)
    const entryId=expense.headers.get('location')!.split('/').pop()!
    expect(expense.status).toBe(303)
    expect((await form(`/transactions/${entryId}/transfer_match`,{
      'transfer_match[method]':'new','transfer_match[target_account_id]':toId,
    },owner)).status).toBe(303)
    expect(await first(env.DB,"SELECT COUNT(*) AS count FROM entries WHERE transfer_id IS NOT NULL AND kind='transfer' AND account_id IN (?,?)",fromId,toId)).toEqual({count:2})
  })

  test('serializes a cross-currency transfer in the inflow currency', async () => {
    const transferDay=shiftDate(today(),-2)
    const from=await form('/accounts',{name:'API USD source',type:'depository',opening_balance:'0',currency:'USD',opening_date:'2024-01-01'},owner)
    const to=await form('/accounts',{name:'API VND destination',type:'depository',opening_balance:'0',currency:'VND',opening_date:'2024-01-01'},owner)
    const fromId=from.headers.get('location')!.split('/').pop()!,toId=to.headers.get('location')!.split('/').pop()!
    expect((await form('/exchange_rates',{from_currency:'USD',to_currency:'VND',date:transferDay,rate:'25000'},owner)).status).toBe(303)
    expect((await form('/transfers',{from_account_id:fromId,to_account_id:toId,date:transferDay,amount:'100'},owner)).status).toBe(303)
    const outflow=await first<{id:string}>(env.DB,"SELECT id FROM entries WHERE account_id=? AND kind='transfer' AND amount_key>'10000000000000000000'",fromId)
    const response=await app.fetch(host+`/api/v1/transactions/${outflow!.id}`,{headers:{'X-Api-Key':'test-read-only'}})
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({transfer:{amount:'2.500.000 ₫',currency:'VND',other_account:{id:toId}}})
  })

  test('matches existing cross-currency transfers within the dated rate tolerance', async () => {
    const from=await form('/accounts',{name:'Matched USD source',type:'depository',opening_balance:'0',currency:'USD',opening_date:'2024-01-01'},owner)
    const to=await form('/accounts',{name:'Matched VND destination',type:'depository',opening_balance:'0',currency:'VND',opening_date:'2024-01-01'},owner)
    const fromId=from.headers.get('location')!.split('/').pop()!,toId=to.headers.get('location')!.split('/').pop()!
    await form('/exchange_rates',{from_currency:'USD',to_currency:'VND',date:today(),rate:'25000'},owner)
    const outflow='matched-usd-outflow',inflow='matched-vnd-inflow'
    await env.DB.batch([
      insertEntry(env.DB,outflow,{accountId:fromId,date:today(),name:'USD transfer',amount:'100',currency:'USD'}),
      insertEntry(env.DB,inflow,{accountId:toId,date:today(),name:'VND transfer',amount:'-2520000',currency:'VND'}),
    ])
    const candidates=await web(`/transactions/${outflow}/transfer_match/new`,owner)
    expect(candidates.status).toBe(200)
    expect(await candidates.text()).toContain('VND transfer')
    expect((await form(`/transactions/${outflow}/transfer_match`,{
      'transfer_match[method]':'existing','transfer_match[matched_entry_id]':inflow,
    },owner)).status).toBe(303)
    expect(await first(env.DB,'SELECT source FROM transfers WHERE id=(SELECT transfer_id FROM entries WHERE id=?)',outflow)).toEqual({source:'match'})
  })

  test('reassigns transactions and tags before deleting categories or tags', async () => {
    const account=await first<{id:string}>(env.DB,"SELECT id FROM accounts WHERE name='Tiền mặt'")
    const oldCategory='delete-category-old',newCategory='delete-category-new'
    const oldTag='delete-tag-old',newTag='delete-tag-new'
    await env.DB.batch([
      sql(env.DB,"INSERT INTO categories(id,name,classification) VALUES (?,'Old food','expense')",oldCategory),
      sql(env.DB,"INSERT INTO categories(id,name,classification) VALUES (?,'New food','expense')",newCategory),
      sql(env.DB,"INSERT INTO tags(id,name) VALUES (?,'Old tag')",oldTag),
      sql(env.DB,"INSERT INTO tags(id,name) VALUES (?,'New tag')",newTag),
    ])
    const entry=await import('../../app/models/ledger').then(({saveTransaction})=>saveTransaction(env.DB,{
      name:'Reassigned transaction',account_id:account!.id,date:today(),amount:'1234',nature:'expense',category_id:oldCategory,tag_ids:[oldTag],
    }))
    expect((await form(`/categories/${oldCategory}/deletions`,{replacement_category_id:newCategory},owner)).status).toBe(303)
    expect((await form(`/tags/${oldTag}/deletions`,{replacement_tag_id:newTag},owner)).status).toBe(303)
    expect(await first(env.DB,'SELECT category_id FROM entries WHERE id=?',entry)).toEqual({category_id:newCategory})
    expect(await first(env.DB,'SELECT tag_id FROM entry_tags WHERE entry_id=?',entry)).toEqual({tag_id:newTag})
  })

  test('matches Rails nested family merchant CRUD fields and verbs', async () => {
    const created=await form('/family_merchants',{'family_merchant[name]':'Cửa hàng mẫu','family_merchant[color]':'#113355'},owner)
    expect(created.headers.get('location')).toBe('/family_merchants')
    const merchant=await first<{id:string;color:string}>(env.DB,"SELECT id,color FROM merchants WHERE name='Cửa hàng mẫu'")
    expect(merchant?.color).toBe('#113355')
    expect((await web(`/family_merchants/${merchant!.id}/edit`,owner)).status).toBe(200)
    const updated=await app.fetch(host+`/family_merchants/${merchant!.id}`,{
      method:'PATCH',redirect:'manual',headers:{Origin:host,Cookie:owner,'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({'family_merchant[name]':'Cửa hàng mẫu mới','family_merchant[color]':'#224466'}),
    })
    expect(updated.status).toBe(303)
    expect(await first(env.DB,'SELECT name,color FROM merchants WHERE id=?',merchant!.id))
      .toEqual({name:'Cửa hàng mẫu mới',color:'#224466'})
    const deleted=await app.fetch(host+`/family_merchants/${merchant!.id}`,{method:'DELETE',redirect:'manual',headers:{Origin:host,Cookie:owner}})
    expect(deleted.status).toBe(303)
    expect(await first(env.DB,'SELECT id FROM merchants WHERE id=?',merchant!.id)).toBeNull()
  })

  test('creates missing local security metadata while importing portfolio trades', async () => {
    const account=await form('/accounts',{name:'CSV portfolio',type:'investment',opening_balance:'0',currency:'VND',opening_date:'2024-01-01'},owner)
    const accountId=account.headers.get('location')!.split('/').pop()!
    const id=await createDraft(env.DB,'owner',{kind:'trades',filename:'portfolio.csv',headers:['date','ticker','exchange_operating_mic','currency','qty','price','account','name']})
    await appendDraft(env.DB,id,{start:1,rows:[[today(),'CSVNEW','XTEST','VND','2','5000','CSV portfolio','Local security buy']]})
    const background={...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    await submitImport(background,id,{map_date:'0',map_ticker:'1',map_exchange_operating_mic:'2',map_currency:'3',map_qty:'4',map_price:'5',
      map_account:'6',map_name:'7',account_id:accountId,date_format:'%Y-%m-%d',number_format:'1,234.56',signage_convention:'inflows_positive'})
    const job=await first<{id:string}>(env.DB,"SELECT id FROM jobs WHERE ref=? AND kind='import'",id)
    await processJob(background,job!.id)
    await processJob(background,job!.id)
    expect(await first(env.DB,"SELECT ticker,name FROM securities WHERE ticker='CSVNEW'")).toEqual({ticker:'CSVNEW',name:'CSVNEW'})
    expect(await first(env.DB,"SELECT COUNT(*) AS count FROM entries WHERE import_id=? AND kind='trade'",id)).toEqual({count:1})
  })

  test('imports accounts with an opening valuation anchor', async () => {
    const db=env.DB
    const background={...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    const id=await createDraft(db,'owner',{kind:'accounts',filename:'accounts.csv',headers:['type','name','amount','currency']})
    await appendDraft(db,id,{start:1,rows:[['Depository','Imported checking','250000','VND']]})
    const typeField=importMapKey('entity_type','Depository')
    await submitImport(background,id,{
      map_entity_type:'0',map_name:'1',map_amount:'2',map_currency:'3',[typeField]:'depository',
    })
    const job=await first<{id:string}>(db,"SELECT id FROM jobs WHERE ref=? AND kind='import'",id)
    await processJob(background,job!.id)
    await processJob(background,job!.id)
    const account=await first<{id:string;opening_balance:string}>(db,"SELECT id,opening_balance FROM accounts WHERE import_id=?",id)
    expect(account).toMatchObject({opening_balance:'250000'})
    expect(await first(db,"SELECT valuation_type,amount FROM entries WHERE account_id=? AND kind='valuation'",account!.id))
      .toEqual({valuation_type:'opening_anchor',amount:'250000'})
  })

  test('stages CSV rows in D1 and supports deterministic retry and reversal', async () => {
    const account = await first<{ id: string }>(env.DB, 'SELECT id FROM accounts ORDER BY created_at LIMIT 1')
    const started = await json('/imports/drafts', {
      kind: 'transactions', filename: 'test.csv', headers: ['date', 'name', 'amount'],
    }, { Cookie: owner })
    expect(started.status).toBe(201)
    const { id } = await started.json<{ id: string }>()
    const push = { start: 1, rows: [[today(), 'CSV expense', '1234'], [today(), 'CSV income', '-4321']] }
    expect((await json('/imports/' + id + '/rows', push, { Cookie: owner })).status).toBe(200)
    expect((await json('/imports/' + id + '/rows', push, { Cookie: owner })).status).toBe(200)
    const draft = await web('/imports/' + id, owner)
    expect(draft.status).toBe(303)
    expect(draft.headers.get('location')).toBe('/imports/' + id + '/configuration')
    expect((await form('/imports/' + id + '/publish', { map_date: '0', map_name: '1', map_amount: '2', account_id: account!.id, date_format: '%Y-%m-%d' }, owner)).status).toBe(303)
    const job = await first<{ id: string }>(env.DB, "SELECT id FROM jobs WHERE ref=? AND kind='import'", id)
    await processJob(env, job!.id)
    await processJob(env, job!.id)
    await processJob(env, job!.id)
    expect(await rows(env.DB, 'SELECT * FROM ledger WHERE import_id=?', id)).toHaveLength(2)
    expect((await form('/family_exports', {}, owner)).status).toBe(303)
    const batch = await first<{ id: string }>(env.DB, 'SELECT id FROM family_exports ORDER BY created_at DESC LIMIT 1')
    await processFamilyExport(env, familyExportMessage(batch!.id))
    const download = '/family_exports/' + batch!.id + '/download'
    const exportResult = await web(download, owner)
    expect(exportResult.status).toBe(200)
    const archive = new Uint8Array(await exportResult.arrayBuffer())
    expect(strFromU8(unzipSync(archive)['transactions.csv'])).toContain('CSV income')
    const ndjson=strFromU8(unzipSync(archive)['all.ndjson']).trim().split('\n').map((line)=>JSON.parse(line) as {type:string;data:Record<string,unknown>})
    expect(ndjson.some((row)=>row.type==='Account' && row.data.accountable)).toBe(true)
    expect(ndjson.find((row)=>row.type==='Transaction' && row.data.name==='CSV income')?.data).toMatchObject({entry_id:expect.any(String),kind:'standard'})
    expect(ndjson.some((row)=>['Entry','Transfer','Security','Tagging'].includes(row.type))).toBe(false)
    expect((await form('/imports/' + id + '/revert', {}, owner)).status).toBe(303)
    expect(await rows(env.DB, 'SELECT * FROM ledger WHERE import_id=?', id)).toHaveLength(0)
    const revert = await first<{ id: string }>(env.DB, "SELECT id FROM jobs WHERE ref=? AND kind='revert'", id)
    await processJob(env, revert!.id)
    await processJob(env, revert!.id)
    expect(await first(env.DB, 'SELECT status FROM imports WHERE id=?', id)).toMatchObject({ status: 'draft' })
    const repeated = new Uint8Array(await (await web(download, owner)).arrayBuffer())
    expect(repeated).toEqual(archive)
  })

  test('exports all Rails domain record types and CSV layouts', async () => {
    const db=env.DB
    const cash=await saveAccount(db,{name:'Export checking',type:'depository',currency:'VND',opening_balance:'50000',opening_date:'2024-01-01'})
    const portfolio=await saveAccount(db,{name:'Export portfolio',type:'investment',currency:'VND',opening_balance:'100000',opening_date:'2024-01-01'})
    const category=await saveLabel(db,'categories',{name:'Export food',classification:'expense',color:'#112233'})
    const tag=await saveLabel(db,'tags',{name:'Export tag',color:'#334455'})
    await saveLabel(db,'merchants',{name:'Export merchant'})
    await saveTransaction(db,{account_id:cash,name:'Export transaction',date:today(),amount:'1250',nature:'expense',category_id:category,tag_ids:[tag],notes:'csv note'})
    await saveSecurity(db,{ticker:'EXPT',name:'Export security',exchange:'XTEST',currency:'VND'})
    const security=await first<{id:string}>(db,"SELECT id FROM securities WHERE ticker='EXPT'")
    await saveTrade(db,{account_id:portfolio,security_id:security!.id,date:today(),quantity:'2',price:'5000',side:'buy'})
    await saveValuation(db,{account_id:portfolio,date:today(),amount:'110000'})
    const month=today().slice(0,7)
    await saveBudget(db,{month,expected_income:'200000',budgeted_spending:'100000'})
    await saveBudgetCategory(db,{month,category_id:category,amount:'25000'})
    const bytes=await buildFamilyArchive(db,new Date().toISOString(),{[cash]:'50000',[portfolio]:'110000'})
    const zip=unzipSync(bytes)
    const csvRows=strFromU8(zip['accounts.csv']).split('\n')
    expect(csvRows[0]).toBe('id,name,type,subtype,balance,currency,created_at')
    expect(csvRows.some((line)=>line.includes('Export checking,Depository,,50000,VND'))).toBe(true)
    expect(strFromU8(zip['transactions.csv']).split('\n')[0]).toBe('date,account_name,amount,name,category,tags,notes,currency')
    expect(strFromU8(zip['trades.csv']).split('\n')[0]).toBe('date,account_name,ticker,quantity,price,amount,currency')
    expect(strFromU8(zip['categories.csv']).split('\n')[0]).toBe('name,color,parent_category,classification')
    const records=strFromU8(zip['all.ndjson']).trim().split('\n').map((line)=>JSON.parse(line) as {type:string;data:Record<string,unknown>})
    expect(new Set(records.map((record)=>record.type))).toEqual(new Set(['Account','Category','Tag','Merchant','Transaction','Trade','Valuation','Budget','BudgetCategory']))
    expect(records.find((record)=>record.type==='Account'&&record.data.id===cash)?.data)
      .toMatchObject({name:'Export checking',balance:'50000',currency:'VND',accountable_type:'Depository',accountable:{}})
    expect(records.find((record)=>record.type==='Category'&&record.data.id===category)?.data)
      .toMatchObject({name:'Export food',color:'#112233',classification:'expense'})
    expect(records.find((record)=>record.type==='Tag'&&record.data.name==='Export tag')?.data).toMatchObject({color:'#334455'})
    expect(records.find((record)=>record.type==='Merchant'&&record.data.name==='Export merchant')?.data).toMatchObject({name:'Export merchant'})
    expect(records.find((record)=>record.type==='Transaction'&&record.data.name==='Export transaction')?.data)
      .toMatchObject({account_id:cash,category_id:category,merchant_id:null,tag_ids:[tag],notes:'csv note',kind:'standard'})
    expect(records.find((record)=>record.type==='Trade'&&record.data.ticker==='EXPT')?.data).toMatchObject({security_id:security!.id,ticker:'EXPT',qty:'2',price:'5000'})
    expect(records.find((record)=>record.type==='Valuation'&&record.data.account_id===portfolio&&record.data.kind==='reconciliation')?.data)
      .toMatchObject({amount:'110000',currency:'VND'})
    expect(records.find((record)=>record.type==='Budget'&&record.data.id===month)?.data).toMatchObject({currency:'VND',expected_income:'200000',budgeted_spending:'100000'})
    expect(records.find((record)=>record.type==='BudgetCategory'&&record.data.category_id===category)?.data)
      .toMatchObject({budget_id:month,budgeted_spending:'25000',currency:'VND'})
  })
  test('quotes assets and investment holdings with Rails’ per-report fallback', async () => {
    await sql(env.DB, 'DELETE FROM exchange_rates').run()
    const foreign = await form('/accounts', { name: 'Cash USD', opening_balance: '100', currency: 'USD' }, owner)
    const investment = await form('/accounts', { name: 'Đầu tư thử', type: 'investment', opening_balance: '1000000' }, owner)
    const foreignId = foreign.headers.get('location')!.split('/').pop()!
    const investmentId = investment.headers.get('location')!.split('/').pop()!
    const day = today()
    const before = await env.COMPUTE.getByName('report').report()
    expect(before.accounts.find((a) => a.id === foreignId)?.converted).toBe('100')
    expect((await form('/exchange_rates', { from_currency: 'USD', to_currency: 'VND', rate: '25000', date: day }, owner)).status).toBe(303)
    expect((await form('/securities', { ticker: 'TEST', name: 'Test security', currency: 'VND' }, owner)).status).toBe(303)
    const security = await first<{ id: string }>(env.DB, "SELECT id FROM securities WHERE ticker='TEST'")
    expect((await form('/trades', { account_id: investmentId, security_id: security!.id, side: 'buy', quantity: '10', price: '10000', date: day }, owner)).status).toBe(303)
    expect((await form('/security_prices', { security_id: security!.id, price: '12000', date: day }, owner)).status).toBe(303)
    const marked = await env.COMPUTE.getByName('report').report()
    expect(marked.accounts.find((a) => a.id === investmentId)).toMatchObject({ balance: '1020000', cash: '900000', holdings: [{ quantity: '10', value: '120000' }] })
    expect(marked.accounts.find((a) => a.id === foreignId)?.converted).toBe('2500000')
    expect((await form('/valuations', { account_id: investmentId, amount: '1030000', date: day }, owner)).status).toBe(303)
    const valued = await env.COMPUTE.getByName('report').report()
    expect(valued.accounts.find((a) => a.id === investmentId)).toMatchObject({ balance: '1030000', cash: '910000' })
  })

  test('exchanges OAuth codes once with PKCE and rotates refresh tokens', async () => {
    const client = 'test-client'
    const secret = 'test-client-secret'
    const redirectUri = 'https://client.test/callback'
    const verifier = 'a'.repeat(43)
    await sql(env.DB, 'INSERT INTO oauth_clients VALUES (?,?,?,?,?,?)', client, 'owner', 'Test client', await digest(secret), redirectUri, 'read').run()
    const authorization = await form('/oauth/authorize', {
      client_id: client, response_type: 'code', redirect_uri: redirectUri, code_challenge_method: 'S256',
      code_challenge: await digest(verifier), state: 'request', scope: 'read', approval: 'allow',
    }, owner)
    expect(authorization.status).toBe(303)
    const target = new URL(authorization.headers.get('location')!)
    expect(target.searchParams.get('state')).toBe('request')
    const grant = { grant_type: 'authorization_code', client_id: client, client_secret: secret, redirect_uri: redirectUri,
      code: target.searchParams.get('code')!, code_verifier: verifier }
    const access = await form('/oauth/token', grant)
    expect(access.status).toBe(200)
    const tokens = await access.json<{ access_token: string; refresh_token: string }>()
    expect((await form('/oauth/token', grant)).status).toBe(400)
    expect((await app.fetch(host + '/api/v1/accounts', { headers: { Authorization: 'Bearer ' + tokens.access_token } })).status).toBe(200)
    const rotate = { grant_type: 'refresh_token', client_id: client, client_secret: secret, refresh_token: tokens.refresh_token }
    expect((await form('/oauth/token', rotate)).status).toBe(200)
    expect((await form('/oauth/token', rotate)).status).toBe(400)
  })

  test('uses the original account, transaction, budget and import route contracts', async () => {
    const modal = await app.fetch(host + '/accounts/new', { headers: { Cookie: owner, 'Turbo-Frame': 'modal' } })
    expect((await modal.text())).toContain('<turbo-frame id="modal"')
    const account = await form('/depositories', {
      'account[name]': 'Parity checking', 'account[balance]': '200000', 'account[currency]': 'VND', 'account[subtype]': 'checking',
    }, owner)
    expect(account.status).toBe(303)
    const accountId = account.headers.get('location')!.split('?')[0].split('/').pop()!
    const create = await form('/transactions', {
      'entry[name]': 'Parity groceries', 'entry[account_id]': accountId, 'entry[date]': today(),
      'entry[amount]': '10000', 'entry[nature]': 'outflow',
    }, owner)
    expect(create.headers.get('location')).toContain('/accounts/' + accountId)
    const list = await web('/transactions?q%5Bsearch%5D=Parity%20groceries', owner)
    expect(list.status).toBe(200)
    expect(await list.text()).toContain('id="total-expense">10.000 ₫')
    const budget = await web('/budgets', owner)
    expect(budget.headers.get('location')).toMatch(/^\/budgets\/[a-z]{3}-\d{4}$/)
    expect((await web(budget.headers.get('location')!, owner)).status).toBe(200)
    const imported = await form('/imports', { 'import[type]': 'TransactionImport' }, owner)
    expect(imported.headers.get('location')).toMatch(/^\/imports\/[^/]+\/upload$/)
  })

  test('uses compound conditions and ordered actions for the same rule', async () => {
    const db = env.DB
    const account = await first<{ id: string }>(db, "SELECT id FROM accounts WHERE name='Tiền mặt'")
    const category = 'test-food-category'
    await sql(db, "INSERT INTO categories(id,name,classification) VALUES (?,'Food','expense')", category).run()
    const date = today()
    for (const [name, amount] of [['market fresh','90000'],['groceries','70000'],['coffee','2500']]) {
      expect((await form('/transactions', { name, amount, date, nature: 'expense', account_id: account!.id }, owner)).status).toBe(303)
    }
    const rule = await form('/rules', { name: 'Groceries parity', effective_date: date,
      group_0_operator: 'or', condition_0_0_field: 'name', condition_0_0_operator: 'contains', condition_0_0_value: 'market',
      condition_0_1_field: 'amount', condition_0_1_operator: '=', condition_0_1_value: '70000',
      action_kind_0: 'category', action_value_0_category: category, action_kind_1: 'rename', action_value_1_rename: 'Matched groceries',
    }, owner)
    expect(rule.status).toBe(303)
    expect(rule.headers.get('location')).toMatch(/^\/rules\/.+\/confirm$/)
    expect(await rows(db,'SELECT id,name FROM rules')).toHaveLength(1)
    const r = await first<{ id: string }>(db, "SELECT id FROM rules WHERE name='Groceries parity'")
    expect((await form('/rules/' + r!.id + '/apply', {}, owner)).status).toBe(303)
    const job = await first<{ id: string }>(db, "SELECT id FROM jobs WHERE ref=? AND kind='rule'", r!.id)
    for (let index = 0; index < 3; index++) await processJob(env, job!.id)
    expect(await first(db, "SELECT COUNT(*) AS n FROM entries WHERE name='Matched groceries' AND category_id=?", category)).toEqual({ n: 2 })
    expect(await first(db, "SELECT category_id FROM entries WHERE name='coffee'")).toEqual({ category_id: null })
  })

  test('offers the category rule prompt and honors dismissal settings', async () => {
    await sql(env.DB,'UPDATE users SET rule_prompts_disabled=0,rule_prompt_dismissed_at=NULL WHERE id=?','owner').run()
    const account=await first<{id:string}>(env.DB,"SELECT id FROM accounts WHERE name='Tiền mặt'")
    const category='prompt-category'
    await sql(env.DB,"INSERT INTO categories(id,name,classification) VALUES (?,'Prompt category','expense')",category).run()
    const created=await form('/transactions',{name:'Prompt candidate',account_id:account!.id,date:today(),amount:'7500',nature:'expense'},owner)
    const id=created.headers.get('location')!.split('/').pop()!
    const updated=await form('/transactions/'+id,{_method:'patch',category_id:category},owner)
    expect(updated.headers.get('location')).toContain('cta_category_id='+category)
    const newRule=await web(`/rules/new?resource_type=transaction&action_type=set_transaction_category&action_value=${category}`,owner)
    expect(newRule.status).toBe(200)
    expect(await newRule.text()).toContain(`value="${category}" selected`)
    expect((await form('/users/owner/rule_prompt_settings',{
      'user[rule_prompts_disabled]':'1','user[rule_prompt_dismissed_at]':new Date().toISOString(),
    },owner)).status).toBe(303)
    await sql(env.DB,"INSERT INTO categories(id,name,classification) VALUES (?,'Another category','expense')",'prompt-category-2').run()
    const hidden=await form('/transactions/'+id,{_method:'patch',category_id:'prompt-category-2'},owner)
    expect(hidden.headers.get('location')).not.toContain('cta_category_id')
  })

  test('publishes a 10,000-row import and rejects rows beyond the limit', async () => {
    const account = await first<{ id: string }>(env.DB, "SELECT id FROM accounts WHERE name='Tiền mặt'")
    const db = env.DB
    const background = { ...env, DB: db, JOBS: { send: async () => {} } as unknown as Bindings['JOBS'] }
    const id = await createDraft(db, 'owner', { kind: 'transactions', filename: 'large.csv', headers: ['date', 'name', 'amount'] })
    const day = today()
    for (let offset = 0; offset < 10000; offset += 50) {
      await appendDraft(db, id, {
        start: offset + 1, rows: Array.from({ length: 50 }, (_, index) => [day, 'Chi ' + (offset + index), '10']),
      })
    }
    await expect(appendDraft(db, id, { start: 10001, rows: [[day, 'Extra', '10']] })).rejects.toThrow('10000')
    await submitImport(background, id, { map_date: '0', map_name: '1', map_amount: '2', account_id: account!.id, date_format: '%Y-%m-%d' })
    const job = await first<{ id: string }>(db, "SELECT id FROM jobs WHERE ref=? AND kind='import'", id)
    for (let step = 0; step <= Math.ceil(10000 / 15); step++) await processJob(background, job!.id)
    expect(await first(db, 'SELECT status,processed FROM imports WHERE id=?', id)).toEqual({ status: 'complete', processed: 10000 })
    expect(await first(db, 'SELECT COUNT(*) AS count FROM ledger WHERE import_id=?', id)).toEqual({ count: 10000 })
  }, 60_000)

})
