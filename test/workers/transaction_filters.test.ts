/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { expect, test } from 'vitest'
import type { Bindings } from '../../config/worker_types'
import { familyToday, first, sql } from '../../app/models/application_record'
import { bulkTransactions, insertEntry, saveAccount, saveLabel, saveTransaction } from '../../app/models/ledger'
import { shiftDate } from '../../app/models/period'
import { apiDate } from '../../app/controllers/api/v1/request_params'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const app = (workerExports as unknown as {default:Fetcher}).default
const host = 'http://transactions-filters.test'

test('accepts the compact and year-first named dates Rails Date.parse accepts',()=>{
  expect(apiDate('20241231')).toBe('2024-12-31')
  expect(apiDate('2024 December 31')).toBe('2024-12-31')
  expect(apiDate('2024-Jan-2')).toBe('2024-01-02')
})

test('matches Rails amount boundaries, name filters and tag counts on the transaction list',async()=>{
  const db = env.DB
  await applyD1Migrations(db,env.TEST_MIGRATIONS)
  const password = 'transactions-filter-password'
  const hash = await env.COMPUTE.getByName('passwords').hash(password)
  await sql(db,`INSERT INTO users(id,email,name,password_hash,role,onboarded_at)
    VALUES ('filter-owner','owner@transactions.test','Owner',?,'owner','2026-01-01')`,hash).run()
  const login = await app.fetch(host+'/sessions',{method:'POST',redirect:'manual',headers:{Origin:host},
    body:new URLSearchParams({email:'owner@transactions.test',password})})
  expect(login.status).toBe(303)
  const cookie = login.headers.get('Set-Cookie')!.split(';')[0]

  const day = shiftDate(await familyToday(db),-1)
  const accountName = 'Tài khoản '+'x'.repeat(95)
  const account = await saveAccount(db,{name:accountName,type:'depository',currency:'VND'})
  await saveAccount(db,{name:'Disabled filter account',type:'depository',currency:'VND',active:false})
  const category = await saveLabel(db,'categories',{name:'Đi chợ',classification:'expense'})
  const stagedMerchant = await saveLabel(db,'merchants',{name:'Unpublished filter merchant'})
  const publishedMerchant = await saveLabel(db,'merchants',{name:'Published filter merchant'})
  const [one,two,other] = await Promise.all(['Một','Hai','Khác'].map((name)=>saveLabel(db,'tags',{name})))
  const fixtures = [
    ['Mẫu giáp dưới','12.3456',[one,two,other]],['Mẫu giáp trên','12.3457',[one,other]],
    ['Mẫu ngoài lề','12.3557',[other]],['Mẫu lề dưới','-12.3356',[]],['Mẫu lề trong','-12.3357',[]],
  ] as const
  const ids = new Map<string,string>()
  for (const [name,amount,tag_ids] of fixtures) {
    ids.set(name,await saveTransaction(db,{name,amount,tag_ids:[...tag_ids],account_id:account,date:day,currency:'VND',
      category_id:category,merchant_id:publishedMerchant}))
  }
  await db.batch([
    sql(db,"INSERT INTO imports(id,owner_id,kind,filename,status,headers) VALUES ('filter-csv','filter-owner','transactions','pending.csv','processing','[]')"),
    insertEntry(db,'filter-staged',{accountId:account,date:day,name:'Staged expense',amount:'8000',currency:'VND',
      merchant:stagedMerchant,importId:'filter-csv'}),
  ])

  async function list(params:URLSearchParams) {
    const response = await app.fetch(host+'/transactions?'+params,{headers:{Cookie:cookie}})
    expect(response.status).toBe(200)
    const markup = await response.text()
    const total = (field:string)=>markup.match(new RegExp(`id="total-${field}">([^<]+)</p>`))?.[1]
    const names = [...ids].filter(([,id])=>markup.includes(`<turbo-frame id="entry_${id}"`)).map(([name])=>name)
    return {markup,names,totals:[total('transactions'),total('income'),total('expense')]}
  }
  for (const [operator,names,totals] of [
    ['greater',['Mẫu giáp trên','Mẫu ngoài lề'],['2','0 ₫','25 ₫']],
    ['less',['Mẫu giáp dưới','Mẫu lề dưới','Mẫu lề trong'],['3','25 ₫','12 ₫']],
    ['equal',['Mẫu giáp dưới','Mẫu giáp trên','Mẫu lề trong'],['3','12 ₫','25 ₫']],
  ] as const) {
    const result = await list(new URLSearchParams({'q[amount]':'12.34565 VND','q[amount_operator]':operator}))
    expect(result.names).toEqual(names)
    expect(result.totals).toEqual(totals)
  }
  const byAccount = await list(new URLSearchParams([['q[accounts][]',accountName]]))
  expect(byAccount.names).toEqual([...ids.keys()])
  expect(byAccount.markup).toContain('aria-label="Filter accounts"')
  expect(byAccount.markup).toContain('data-filter-name="Disabled filter account"')
  expect(byAccount.markup).toContain('data-filter-name="Published filter merchant"')
  expect(byAccount.markup).not.toContain('data-filter-name="Unpublished filter merchant"')
  const wrongCase = await list(new URLSearchParams([['q[categories][]','ĐI CHỢ']]))
  expect(wrongCase.names).toEqual([])
  const manyCategories = new URLSearchParams()
  for (const name of [...Array.from({length:26},(_,index)=>`Category ${index}`),'Đi chợ']) manyCategories.append('q[categories][]',name)
  expect((await list(manyCategories)).names).toEqual([...ids.keys()])

  const tagFilters = new URLSearchParams([['q[tags][]','Một'],['q[tags][]','Hai'],['per_page','1']])
  for (const search of ['', 'MẪU']) {
    tagFilters.set('q[search]',search)
    tagFilters.set('page','1')
    const firstPage = await list(tagFilters)
    tagFilters.set('page','2')
    const secondPage = await list(tagFilters)
    expect([...firstPage.names,...secondPage.names].sort()).toEqual(['Mẫu giáp dưới','Mẫu giáp trên'].sort())
    expect(firstPage.totals).toEqual(['3','0 ₫','37 ₫'])
    expect(secondPage.totals).toEqual(firstPage.totals)
  }
  tagFilters.set('view','calendar')
  tagFilters.set('month',day.slice(0,7))
  tagFilters.set('day',day)
  const calendar = await list(tagFilters)
  const activeDay = calendar.markup.match(new RegExp(`<a[^>]+data-calendar-date="${day}"[\\s\\S]*?</a>`))?.[0]
  expect(activeDay).toContain('title="25 ₫"')

  const largeTags=await Promise.all(Array.from({length:27},(_,index)=>
    saveLabel(db,'tags',{name:`Transaction tag limit ${index}`})))
  const created=await saveTransaction(db,{name:'Transaction with 27 tags',account_id:account,date:day,amount:'1000',tag_ids:largeTags})
  expect(await first(db,'SELECT COUNT(*) AS count FROM entry_tags WHERE entry_id=?',created)).toEqual({count:27})
  const untagged=await saveTransaction(db,{name:'Bulk add 27 tags',account_id:account,date:day,amount:'2000'})
  expect(await bulkTransactions(db,{ids:untagged,action:'update',tag_ids:largeTags})).toBe(1)
  expect(await first(db,'SELECT COUNT(*) AS count FROM entry_tags WHERE entry_id=?',untagged)).toEqual({count:27})
})
