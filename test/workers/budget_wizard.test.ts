/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import type { Bindings } from '../../config/worker_types'
import { familyToday, first, rows, sql } from '../../app/models/application_record'
import { budgetMonthName, budgetParam, categoryBudgetEstimates, shiftBudgetMonth } from '../../app/models/budget'
import { rateStatement, saveAccount, saveLabel, saveTransaction } from '../../app/models/ledger'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const app = (workerExports as unknown as {default:Fetcher}).default
const host = 'http://budget-wizard.test'
let cookie:string

async function request(path:string,method='GET',data?:Record<string,string>,headers?:Record<string,string>) {
  return app.fetch(host+path,{method,redirect:'manual',headers:{Cookie:cookie??'',Origin:host,...headers},
    body:data?new URLSearchParams(data):undefined})
}

const setupParams = (html:string,field:string) => {
  const encoded = html.match(new RegExp(`data-budget-form-${field}-param="([^"]+)"`))?.[1]
  return JSON.parse(encoded!.replaceAll('&quot;','"'))
}

beforeAll(async()=>{
  await applyD1Migrations(env.DB,env.TEST_MIGRATIONS)
  const hash = await env.COMPUTE.getByName('passwords').hash('budget-wizard-password')
  await sql(env.DB,"INSERT INTO users(id,email,name,password_hash,role,onboarded_at) VALUES ('wizard-owner','owner@budget.test','Owner',?,'owner','2026-01-01')",hash).run()
  const login = await request('/sessions','POST',{email:'owner@budget.test',password:'budget-wizard-password'})
  expect(login.status).toBe(303)
  cookie = login.headers.get('Set-Cookie')!.split(';')[0]
})

test('renders the two Rails wizard steps and suggests valid whole dong amounts',async()=>{
  const db = env.DB
  const today = await familyToday(db)
  const path = '/budgets/'+budgetParam(today.slice(0,7))
  const allocation = path+'/budget_categories'
  const plain = await (await request(path+'/edit')).text()
  expect(plain).toContain('aria-label="Budget setup"')
  expect(plain).toContain(`href="${path}/edit" aria-current="step"`)
  expect(plain).toContain('aria-label="Cancel"')
  expect(setupParams(plain,'income')).toEqual({key:'budget_expected_income',value:'0'})
  expect(setupParams(plain,'spending')).toEqual({key:'budget_budgeted_spending',value:'0'})

  const empty = await (await request(allocation)).text()
  expect(empty).toContain('Use defaults (recommended)')
  expect(empty).toContain('href="/categories/new"')
  expect(empty).toContain(`href="${allocation}" aria-current="step"`)
  await saveLabel(db,'categories',{name:'Food & Drink',classification:'income'})
  expect(await (await request(allocation)).text()).toContain('left to allocate')
  const defaults = await request('/categories/bootstrap','POST',{}, {Referer:host+allocation})
  expect(defaults.headers.get('Location')).toMatch(new RegExp(`^${allocation}\\?notice=`))
  expect(await rows(db,"SELECT classification FROM categories WHERE name='Food & Drink'")).toEqual([{classification:'income'}])

  const account = await saveAccount(db,{name:'USD savings',type:'depository',currency:'USD'})
  await rateStatement(db,{date:today,from_currency:'USD',to_currency:'VND',rate:'219000.499'}).run()
  await saveTransaction(db,{name:'Expense at a fractional exchange rate',account_id:account,date:today,currency:'USD',amount:'1'})
  const filled = await (await request(path+'/edit')).text()
  expect(filled).toMatch(/id="budget_budgeted_spending"[^>]*step="1"/)
  expect(setupParams(filled,'spending')).toEqual({key:'budget_budgeted_spending',value:'219000'})
  expect(setupParams(filled,'income').value).toBe('0')
})

test('orders the three recent entries by exact magnitude across both signs',async()=>{
  const db = env.DB
  const today = await familyToday(db)
  const category = await saveLabel(db,'categories',{name:'Exact recent amounts',classification:'expense'})
  const account = await saveAccount(db,{name:'Exact ranking account',type:'depository',currency:'VND'})
  const orderedRows = [
    ['Largest income','-148000000000000.0004'],['Second expense','148000000000000.0003'],
    ['Third income','-148000000000000.0002'],['Fourth expense','148000000000000.0001'],
  ]
  for (const [name,amount] of orderedRows) await saveTransaction(db,{name,account_id:account,date:today,amount,category_id:category})
  const response = await request(`/budgets/${budgetParam(today.slice(0,7))}/budget_categories/${category}`,'GET',undefined,{'Turbo-Frame':'drawer'})
  expect(response.status).toBe(200)
  const markup = await response.text()
  expect([...markup.matchAll(/data-turbo-frame="_top">(Largest income|Second expense|Third income)<\/a>/g)].map((match)=>match[1]))
    .toEqual(['Largest income','Second expense','Third income'])
  expect(markup).not.toContain('Fourth expense')
})

test('matches Rails budget rounding, saved allocations and category display across real form routes',async()=>{
  const db = env.DB
  const month = shiftBudgetMonth((await familyToday(db)).slice(0,7),-4)
  const day = month+'-03'
  const path = '/budgets/'+budgetParam(month)
  const allocation = path+'/budget_categories'
  const parent = await saveLabel(db,'categories',{name:'Budget Zulu parity',classification:'expense'})
  const child = await saveLabel(db,'categories',{name:'Budget Child parity',classification:'expense',parent_id:parent})
  const other = await saveLabel(db,'categories',{name:'Budget beta parity',classification:'expense'})
  const account = await saveAccount(db,{name:'Fractional FX budget account',type:'depository',currency:'USD'})
  await rateStatement(db,{date:day,from_currency:'USD',to_currency:'VND',rate:'219000.49996'}).run()
  await saveTransaction(db,{account_id:account,date:day,currency:'USD',amount:'1',category_id:child,name:'Fractional exchange expense'})
  await saveTransaction(db,{account_id:account,date:day,currency:'USD',amount:'1',name:'Uncategorized FX expense'})

  const alias = '/budgets/'+budgetMonthName(month).replace(' ','-').toUpperCase()
  const monthly = await request(alias)
  expect(monthly.status).toBe(200)
  expect(await monthly.text()).toContain('438.001 ₫')
  const save = await app.fetch(host+path,{method:'PATCH',redirect:'manual',headers:{Cookie:cookie,Origin:host,'Content-Type':'application/json'},
    body:JSON.stringify({budget:{expected_income:'1500000',budgeted_spending:'1400000'}})})
  expect(save.status).toBe(303)
  expect(save.headers.get('Location')).toBe(allocation)
  const ids = new Map((await rows<{id:string;category_id:string}>(db,
    'SELECT category_id,id FROM budget_categories WHERE month=? AND category_id IN (?,?,?)',month,parent,child,other))
    .map(({id,category_id})=>[category_id,id]))
  const parentPath = allocation+'/'+ids.get(parent)
  const childPath = allocation+'/'+ids.get(child)
  expect((await request(parentPath,'PATCH',{'budget_category[budgeted_spending]':'500000'})).status).toBe(303)
  expect((await request(childPath,'PATCH',{'budget_category[budgeted_spending]':'219000.4999'})).status).toBe(303)
  await sql(db,"UPDATE budget_categories SET currency='USD' WHERE id=?",ids.get(other)!).run()

  const estimate = (await categoryBudgetEstimates(db,[child])).get(child)
  expect(estimate).toEqual({median:'219000.49996',average:'219000.49996'})
  const wizard = await (await request(allocation)).text()
  expect(wizard.indexOf('Budget Zulu parity')).toBeLessThan(wizard.indexOf('Budget beta parity'))
  expect(wizard).toMatch(/Budget Child parity<\/span><span[^>]*>219\.000 ₫\/m avg<\/span>/)
  expect(wizard).toMatch(/Budget beta parity<\/span><span[^>]*>\$0\/m avg<\/span>/)
  expect(wizard).toMatch(new RegExp(`id="budgeted_spending_budget_category_${ids.get(child)}"[^>]*step="1"[^>]*value="219000\.4999"`))
  expect(wizard).toContain('900.000 ₫')
  const drawer = await (await request(childPath,'GET',undefined,{'Turbo-Frame':'drawer'})).text()
  expect(drawer).toMatch(/Monthly average spending<\/dt><dd[^>]*>219\.000 ₫<\/dd>/)
  expect(drawer).toMatch(/Monthly median spending<\/dt><dd[^>]*>219\.000 ₫<\/dd>/)
  expect(drawer).toMatch(/<summary[^>]*>Overview<\/summary>/)
  expect(drawer).toMatch(/<summary[^>]*>Recent Transactions<\/summary>/)

  expect((await request(childPath,'PATCH',{amount:'0'})).status).toBe(400)
  expect(await first(db,'SELECT amount FROM budget_categories WHERE id=?',ids.get(child)!)).toEqual({amount:'219000.4999'})
  expect((await request(path,'PATCH',{amount:'0'})).status).toBe(400)
  expect(await first(db,'SELECT budgeted_spending FROM budgets WHERE month=?',month)).toEqual({budgeted_spending:'1400000'})
  const cleared = await app.fetch(host+childPath,{method:'PATCH',redirect:'manual',headers:{Cookie:cookie,Origin:host,'Content-Type':'application/json'},
    body:JSON.stringify({budget_category:{budgeted_spending:null}})})
  expect(cleared.status).toBe(303)
  expect(await first(db,'SELECT amount FROM budget_categories WHERE id=?',ids.get(child)!)).toEqual({amount:'0'})
  expect((await request(childPath,'PATCH',{'budget_category[budgeted_spending]':'219000.4999'})).status).toBe(303)
  expect((await request(childPath,'PATCH',{'budget_category[budgeted_spending]':''})).status).toBe(303)
  expect(await first(db,'SELECT amount FROM budget_categories WHERE id=?',ids.get(child)!)).toEqual({amount:'0'})
  expect((await request(parentPath,'PATCH',{'budget_category[budgeted_spending]':'1500000'})).status).toBe(303)
  const overshot = await (await request(path)).text()
  expect(overshot).toContain('You have over-allocated your budget.')
  expect(overshot).toContain('Fix allocations')
})

test('resolves category and tag collection actions before individual record routes',async()=>{
  const db = env.DB
  await saveLabel(db,'categories',{name:'Collection removal',classification:'expense'})
  await saveLabel(db,'tags',{name:'Collection tag'})
  await db.batch([
    sql(db,"INSERT INTO categories(id,name,classification,family_id) VALUES ('foreign-category','Foreign expense','expense','elsewhere')"),
    sql(db,"INSERT INTO tags(id,name,family_id) VALUES ('foreign-tag','Foreign tag','elsewhere')"),
  ])
  expect((await request('/categories/destroy_all','DELETE')).status).toBe(303)
  expect((await request('/tags/destroy_all','DELETE')).status).toBe(303)
  expect(await rows(db,'SELECT id FROM categories')).toEqual([{id:'foreign-category'}])
  expect(await rows(db,'SELECT id FROM tags')).toEqual([{id:'foreign-tag'}])
})
