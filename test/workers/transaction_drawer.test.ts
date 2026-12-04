/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import type { Bindings } from '../../config/worker_types'
import { familyToday, first, sql, touchLedger } from '../../app/models/application_record'
import { saveAccount, saveLabel, saveTransaction } from '../../app/models/ledger'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const app = (workerExports as unknown as {default:Fetcher}).default
const host = 'http://transaction-drawer.test'
const stream = 'text/vnd.turbo-stream.html'
let cookie:string
let account:string
let day:string

async function request(path:string,method='GET',body?:Record<string,string>|URLSearchParams,headers?:Record<string,string>) {
  return app.fetch(host+path,{method,redirect:'manual',headers:{Cookie:cookie??'',Origin:host,...headers},
    body:body instanceof URLSearchParams?body:body?new URLSearchParams(body):undefined})
}

beforeAll(async()=>{
  await applyD1Migrations(env.DB,env.TEST_MIGRATIONS)
  const hash = await env.COMPUTE.getByName('passwords').hash('transaction-drawer-password')
  await sql(env.DB,"INSERT INTO users(id,email,name,password_hash,role,onboarded_at) VALUES ('transaction-owner','owner@transaction.test','Owner',?,'owner','2026-01-01')",hash).run()
  const login = await request('/sessions','POST',{email:'owner@transaction.test',password:'transaction-drawer-password'})
  expect(login.status).toBe(303)
  cookie = login.headers.get('Set-Cookie')!.split(';')[0]
  account = await saveAccount(env.DB,{name:'Drawer account',type:'depository',currency:'VND'})
  day = await familyToday(env.DB)
})

test('persists nested drawer fields and returns targeted Turbo updates for the account activity row',async()=>{
  const db = env.DB
  const tag = await saveLabel(db,'tags',{name:'Existing transaction tag'})
  const id = await saveTransaction(db,{name:'Drawer transaction original',account_id:account,date:day,amount:'100000',tag_ids:[tag]})
  const path = '/transactions/'+id
  const {transaction_id} = (await first<{transaction_id:string}>(db,'SELECT transaction_id FROM entries WHERE id=?',id))!
  const headers = {'Turbo-Frame':'drawer',Accept:stream,Referer:host+'/accounts/'+account}
  const drawer = await (await request(path,'GET',undefined,{'Turbo-Frame':'drawer'})).text()
  expect(drawer).toContain(`id="header_entry_${id}"`)
  expect(drawer).toContain(`name="entry[entryable_attributes][id]" value="${transaction_id}"`)
  expect(drawer).toMatch(/name="entry\[amount\]"[^>]*min="0"[^>]*step="1"/)

  const saved = await request(path,'PATCH',{'entry[name]':'Drawer transaction edited','entry[nature]':'inflow',
    'entry[amount]':'219000','entry[currency]':'VND','entry[entryable_type]':'Transaction','entry[entryable_attributes][id]':transaction_id},headers)
  expect(saved.status).toBe(200)
  expect(saved.headers.get('Content-Type')).toContain(stream)
  const updates = await saved.text()
  expect(updates).toContain(`action="replace" target="header_entry_${id}"`)
  expect(updates).toContain(`action="replace" target="entry_${id}"`)
  expect(updates).toContain(`id="transaction_${transaction_id}"`)
  expect(updates).toContain('219.000 ₫')
  expect(updates).toContain('Drawer transaction edited')

  const inputs = new URLSearchParams({'entry[notes]':'  Notes stay verbatim  ','entry[entryable_attributes][tag_ids][]':'',
    'entry[excluded]':'0','entry[entryable_attributes][kind]':'standard'})
  inputs.append('entry[excluded]','1')
  inputs.append('entry[entryable_attributes][kind]','one_time')
  expect((await request(path,'PATCH',inputs,headers)).status).toBe(200)
  expect(await first(db,'SELECT amount,notes,excluded,transaction_kind FROM entries WHERE id=?',id)).toEqual({
    amount:'-219000',notes:'  Notes stay verbatim  ',excluded:1,transaction_kind:'one_time',
  })
  expect(await first(db,'SELECT tag_id FROM entry_tags WHERE entry_id=?',id)).toBeNull()
  const invalid = await request(path,'PATCH',{'entry[amount]':'invalid'},headers)
  expect(invalid.status).toBe(422)
  expect(await invalid.text()).toContain(`action="update" target="transaction_error_${id}"`)
  expect(await first(db,'SELECT amount FROM entries WHERE id=?',id)).toEqual({amount:'-219000'})
})

test('replaces the inline category menu and shows the rule prompt without navigating',async()=>{
  const db = env.DB
  const id = await saveTransaction(db,{name:'Change category on this row',account_id:account,date:day,amount:'7000'})
  const wanted = await saveLabel(db,'categories',{name:'Chi phí Internet',classification:'expense'})
  const {transaction_id} = (await first<{transaction_id:string}>(db,'SELECT transaction_id FROM entries WHERE id=?',id))!
  const list = '/transactions?q%5Bsearch%5D=Change+category+on+this+row'
  const frame = `category_dropdown_${id}`
  const listing = await (await request(list)).text()
  expect(listing).toContain(`id="category_menu_transaction_${transaction_id}"`)
  expect(listing).toContain(`id="${frame}" src="/category/dropdown?transaction_id=${transaction_id}"`)
  const dropdown = await request(`/category/dropdown?transaction_id=${transaction_id}`,'GET',undefined,{'Turbo-Frame':frame})
  expect(await dropdown.text()).toContain(`data-filter-name="Chi phí Internet"`)
  const updated = await request(`/transactions/${id}/category`,'PATCH',{
    'entry[entryable_type]':'Transaction','entry[entryable_attributes][id]':transaction_id,'entry[entryable_attributes][category_id]':wanted,
  },{Accept:stream,Referer:host+list})
  expect(updated.status).toBe(200)
  const html = await updated.text()
  expect(html).toContain(`action="replace" target="category_menu_transaction_${transaction_id}"`)
  expect(html).toContain('action="replace" target="cta"')
  expect(html).toContain('Updated to Chi phí Internet')
  expect(await first(db,'SELECT category_id,category_locked FROM entries WHERE id=?',id)).toEqual({category_id:wanted,category_locked:1})
  const dismissed = await request('/users/transaction-owner/rule_prompt_settings','PATCH',{'user[rule_prompt_dismissed_at]':new Date().toISOString()},{Accept:stream})
  expect(await dismissed.text()).toContain('action="update" target="cta"')
})

test('orders transaction drawer categories alphabetically across classifications like Rails',async()=>{
  const db=env.DB
  const income=await saveLabel(db,'categories',{name:'Alpha income drawer choice',classification:'income'})
  const expense=await saveLabel(db,'categories',{name:'Zulu expense drawer choice',classification:'expense'})
  const entry=await saveTransaction(db,{name:'Alphabetic category drawer',account_id:account,date:day,amount:'1000'})
  try {
    const response=await request(`/transactions/${entry}`,'GET',undefined,{'Turbo-Frame':'drawer'})
    expect(response.status).toBe(200)
    const markup=await response.text()
    const select=markup.match(/<select[^>]*name="entry\[entryable_attributes\]\[category_id\]"[\s\S]*?<\/select>/)?.[0]
    expect(select).toBeDefined()
    expect(select!.indexOf(`value="${income}"`)).toBeLessThan(select!.indexOf(`value="${expense}"`))
  } finally {
    await db.batch([sql(db,'DELETE FROM entries WHERE id=?',entry),sql(db,'DELETE FROM categories WHERE id IN (?,?)',income,expense),touchLedger(db)])
  }
})
