/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import type { Bindings } from '../../config/worker_types'
import { appendDraft, createDraft, getImport, processJob, submitImport } from '../../app/jobs/application_job'
import { familyToday, first, rows, sql } from '../../app/models/application_record'
import { saveAccount, saveBudgetCategory, saveLabel, saveTransaction } from '../../app/models/ledger'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const app = (workerExports as unknown as {default:Fetcher}).default
const db = env.DB
const owner = 'label-names-owner'
const host = 'http://label-names.test'
const legacyCategory = 'legacy-import:category:'+Buffer.from('Legacy category with an older long imported ID').toString('hex')
const legacyTag = 'legacy-import:tag:'+Buffer.from('Legacy tag with an older long imported ID').toString('hex')
const transactionTime = '2025-01-02T03:04:05.000Z'
let entry:string
let account:string
let cookie:string
let allocation:unknown
let originalRevision:number

beforeAll(async()=>{
  await applyD1Migrations(db,env.TEST_MIGRATIONS.filter(({name})=>name<'0061_label_names.sql'))
  const email = 'owner@label-names.test'
  const password = 'label-names-password'
  const hash = await env.COMPUTE.getByName('passwords').hash(password)
  await db.batch([
    sql(db,`INSERT INTO users(id,email,name,password_hash,role,onboarded_at)
      VALUES (?,?,?,?,'owner','2026-01-01')`,owner,email,'Owner',hash),
    sql(db,`INSERT INTO categories(id,name,classification,billed_products,raw_payload)
      VALUES (?,'Legacy duplicate','expense','["asset"]','{"legacy":true}'),
      ('legacy-income','Legacy duplicate','income','[]','{}')`,legacyCategory),
    sql(db,"INSERT INTO categories(id,name,classification,parent_id) VALUES ('legacy-child','Legacy child','expense',?)",legacyCategory),
    sql(db,"INSERT INTO tags(id,name,color) VALUES (?,'Legacy tag','#eb5429')",legacyTag),
  ])
  const day = await familyToday(db)
  account = await saveAccount(db,{name:'Legacy label account',type:'depository',currency:'VND'})
  entry = await saveTransaction(db,{account_id:account,name:'Legacy categorized entry',date:day,amount:'10',category_id:legacyCategory,tag_ids:[legacyTag]})
  await sql(db,'UPDATE entries SET transaction_updated_at=? WHERE id=?',transactionTime,entry).run()
  await saveBudgetCategory(db,{month:day.slice(0,7),category_id:legacyCategory,amount:'219000'})
  allocation = await first(db,'SELECT * FROM budget_categories WHERE category_id=?',legacyCategory)
  originalRevision = (await first<{revision:number}>(db,'SELECT revision FROM ledger_revision WHERE id=1'))!.revision
  await applyD1Migrations(db,env.TEST_MIGRATIONS.filter(({name})=>name>='0061_label_names.sql'))
  const login = await app.fetch(host+'/sessions',{method:'POST',redirect:'manual',headers:{Origin:host},
    body:new URLSearchParams({email,password})})
  expect(login.status).toBe(303)
  cookie = login.headers.get('Set-Cookie')!.split(';')[0]
})

test('upgrades label collation without changing the old IDs, associations or timestamps',async()=>{
  expect(await rows(db,'PRAGMA foreign_key_check')).toEqual([])
  expect(await first(db,'SELECT revision FROM ledger_revision WHERE id=1')).toEqual({revision:originalRevision+1})
  expect(await first(db,'SELECT category_id,transaction_updated_at FROM entries WHERE id=?',entry))
    .toEqual({category_id:legacyCategory,transaction_updated_at:transactionTime})
  expect(await first(db,'SELECT tag_id FROM entry_tags WHERE entry_id=?',entry)).toEqual({tag_id:legacyTag})
  expect(await first(db,'SELECT * FROM budget_categories WHERE category_id=?',legacyCategory)).toEqual(allocation)
  expect(await first(db,"SELECT parent_id FROM categories WHERE id='legacy-child'")).toEqual({parent_id:legacyCategory})
  expect(await first(db,'SELECT billed_products,raw_payload FROM categories WHERE id=?',legacyCategory))
    .toEqual({billed_products:'["asset"]',raw_payload:'{"legacy":true}'})
  expect(await rows(db,"SELECT classification FROM categories WHERE name='Legacy duplicate' ORDER BY classification"))
    .toEqual([{classification:'expense'},{classification:'income'}])
  await saveLabel(db,'categories',{name:'Legacy duplicate',classification:'expense',color:'#805dee'},legacyCategory)
  const newEntry = await saveTransaction(db,{account_id:account,date:await familyToday(db),name:'Reuse older labels',
    amount:'219000',category_id:legacyCategory,tag_ids:[legacyTag]})
  expect(await first(db,'SELECT category_id FROM ledger WHERE id=?',newEntry)).toEqual({category_id:legacyCategory})
  expect(await first(db,'SELECT tag_id FROM entry_tags WHERE entry_id=?',newEntry)).toEqual({tag_id:legacyTag})
})

test('accepts case variants and rejects exact name conflicts within the household',async()=>{
  const upper = await saveLabel(db,'categories',{name:'Groceries',classification:'expense'})
  const lower = await saveLabel(db,'categories',{name:'groceries',classification:'income'})
  expect(upper).not.toBe(lower)
  expect(await saveLabel(db,'tags',{name:'Groceries'})).not.toBe(await saveLabel(db,'tags',{name:'groceries'}))
  await expect(saveLabel(db,'tags',{name:'Groceries'})).rejects.toThrow('Name has already been taken.')
  await expect(saveLabel(db,'categories',{name:'Groceries',classification:'income'})).rejects.toThrow('Name has already been taken.')
  await expect(saveLabel(db,'categories',{name:'Groceries',classification:'income'},lower)).rejects.toThrow('Name has already been taken.')
  await db.batch([
    sql(db,`INSERT INTO categories(id,name,classification,family_id) VALUES ('foreign-label','Groceries','expense','other-label-household')`),
    sql(db,`INSERT INTO tags(id,name,family_id) VALUES ('foreign-tag','Groceries','other-label-household')`),
  ])
  await expect(sql(db,`INSERT INTO categories(id,name,classification)
    VALUES ('duplicate-category-at-db','Groceries','income')`).run()).rejects.toThrow('Category name has already been taken')
  await expect(sql(db,"INSERT INTO tags(id,name) VALUES ('duplicate-tag-at-db','Groceries')").run())
    .rejects.toThrow('UNIQUE constraint failed')
  const duplicate = await app.fetch(host+'/categories',{method:'POST',redirect:'manual',
    headers:{Cookie:cookie,Origin:host,'Turbo-Frame':'modal'},body:new URLSearchParams({name:'Groceries',classification:'income'})})
  expect(duplicate.status).toBe(422)
  const modal = await duplicate.text()
  expect(modal).toContain('<turbo-frame id="modal">')
  expect(modal).toContain('Name has already been taken.')
  expect(modal).toContain('value="Groceries"')
  const duplicateTag = await app.fetch(host+'/tags',{method:'POST',redirect:'manual',
    headers:{Cookie:cookie,Origin:host},body:new URLSearchParams({name:'Groceries'})})
  expect(duplicateTag.status).toBe(303)
  expect(duplicateTag.headers.get('Location')).toBe('/tags?alert=Error+creating+tag%3A+Name+has+already+been+taken.')
})

test('publishes new CSV label spellings and preserves the mapping mode of older queued jobs',async()=>{
  await saveLabel(db,'categories',{name:'Food',classification:'expense'})
  await saveLabel(db,'tags',{name:'Food'})
  const background = {...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
  const date = await familyToday(db)
  async function publish(label:string,legacy=false) {
    const id = await createDraft(db,owner,{kind:'transactions',filename:'label-case.csv',
      headers:['Date','Amount','Name','Category','Tags']})
    await appendDraft(db,id,{start:1,rows:[[date,'-100','Exact match','Food','Food'],[date,'-300','New spelling',label,label]]})
    await submitImport(background,id,{account_id:account,map_date:'0',map_amount:'1',map_name:'2',map_category:'3',map_tags:'4',date_format:'%Y-%m-%d'})
    const job = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE kind='import' AND ref=?",id))!.id
    if (legacy) await sql(db,"UPDATE jobs SET payload=json_remove(payload,'$.exactLabelMapping') WHERE id=?",job).run()
    await processJob(background,job)
    await processJob(background,job)
    expect((await getImport(db,id)).status).toBe('complete')
    return rows(db,`SELECT e.name,c.name AS category,t.name AS tag FROM ledger e
      LEFT JOIN categories c ON c.id=e.category_id LEFT JOIN entry_tags et ON et.entry_id=e.id
      LEFT JOIN tags t ON t.id=et.tag_id WHERE e.import_id=? ORDER BY e.name`,id)
  }

  expect(await publish('food')).toEqual([
    {name:'Exact match',category:'Food',tag:'Food'},
    {name:'New spelling',category:'food',tag:'food'},
  ])
  expect(await first(db,"SELECT length(id) AS length FROM categories WHERE name='food'")).toEqual({length:32})
  expect(await first(db,"SELECT length(id) AS length FROM tags WHERE name='food'")).toEqual({length:32})
  const legacy = await publish('FOOD',true)
  expect(legacy[0]).toMatchObject({name:'Exact match',category:'Food',tag:'Food'})
  expect(legacy[1]).toMatchObject({name:'New spelling',category:expect.stringMatching(/^food$/i),tag:expect.stringMatching(/^food$/i)})
  expect(await rows(db,"SELECT name FROM categories WHERE name='FOOD' UNION ALL SELECT name FROM tags WHERE name='FOOD'")).toEqual([])
})
