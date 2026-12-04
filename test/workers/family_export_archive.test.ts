/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { sql } from '../../app/models/application_record'
import { buildFamilyArchive } from '../../app/models/family/data_exporter'
import { accountableTypeNames } from '../../app/models/account/accountable'
import { parseImportCsv } from '../../app/models/import/csv'
import { insertEntry, saveAccount } from '../../app/models/ledger'
import { amountKey } from '../../lib/money'
import fixture from '../fixtures/files/rails_family_export.json'
import type { Bindings } from '../../config/worker_types'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const db = env.DB

type RecordRow = {id:string}&Record<string,unknown>
const records = fixture.records as {type:string;data:RecordRow}[]
const byType = (type:string)=>records.filter((row)=>row.type===type).map(({data})=>data)

function insert(table:string,data:Record<string,unknown>) {
  const columns = Object.keys(data)
  const values = Object.values(data).map((value)=>value==null?null:typeof value==='object'?JSON.stringify(value):String(value))
  return sql(db,`INSERT INTO ${table}(${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`,...values)
}

test('matches the Rails fixture CSVs and every NDJSON record in export order',async()=>{
  await applyD1Migrations(db,env.TEST_MIGRATIONS)
  await sql(db,'UPDATE family_preferences SET family_id=?,currency=? WHERE id=1',fixture.family_id,fixture.currency).run()

  const accountAmounts:Record<string,{balance:string;cash:string}> = {}
  const statements:D1PreparedStatement[] = []
  for (const account of byType('Account')) {
    const {id,created_at,updated_at,...details} = account.accountable as RecordRow
    const type = Object.entries(accountableTypeNames).find(([,name])=>name===account.accountable_type)![0]
    accountAmounts[account.id] = {balance:String(account.balance),cash:String(account.cash_balance)}
    statements.push(insert('accounts',{
      id:account.id,type,name:account.name,family_id:account.family_id,created_at:account.created_at,updated_at:account.updated_at,
      classification:account.classification,currency:account.currency,subtype:account.subtype,status:account.status,
      opening_date:'2000-01-01',opening_balance:account.balance,locked_attributes:account.locked_attributes,details,
      accountable_id:id,accountable_created_at:created_at,accountable_updated_at:updated_at,
    }))
  }
  const categories = byType('Category').sort((a,b)=>Number(Boolean(a.parent_id))-Number(Boolean(b.parent_id)))
  for (const {lucide_icon,...category} of categories) statements.push(insert('categories',{...category,icon:lucide_icon}))
  for (const tag of byType('Tag')) statements.push(insert('tags',tag))
  for (const merchant of byType('Merchant')) statements.push(insert('merchants',merchant))
  for (const trade of byType('Trade')) statements.push(insert('securities',{
    id:trade.security_id,name:trade.ticker,ticker:trade.ticker,currency:trade.currency,
  }))
  for (const record of records) {
    const kind = record.type.toLowerCase()
    if (!['transaction','trade','valuation'].includes(kind)) continue
    const row = record.data
    statements.push(insert('entries',{
      id:row.entry_id,kind,account_id:row.account_id,[kind+'_id']:row.id,date:row.date,currency:row.currency,amount:row.amount,
      amount_key:amountKey(String(row.amount)),name:row.name??row.ticker,created_at:row.created_at,updated_at:row.updated_at,
      [kind+'_created_at']:row.created_at,[kind+'_updated_at']:row.updated_at,
      ...(kind==='transaction'?{
        transaction_kind:row.kind,notes:row.notes,excluded:Number(row.excluded),category_id:row.category_id,merchant_id:row.merchant_id,
      }:kind==='trade'?{security_id:row.security_id,quantity:row.qty,price:row.price,trade_currency:row.currency}:{}),
    }))
    if (Array.isArray(row.tag_ids)) {
      for (const tagId of row.tag_ids) statements.push(insert('entry_tags',{entry_id:row.entry_id,tag_id:tagId}))
    }
  }
  const budgets = new Map<string,string>()
  for (const budget of byType('Budget')) {
    const month = String(budget.start_date).slice(0,7)
    budgets.set(budget.id,month)
    statements.push(insert('budgets',{...budget,month}))
  }
  for (const {budget_id,budgeted_spending,...allocation} of byType('BudgetCategory')) {
    statements.push(insert('budget_categories',{...allocation,month:budgets.get(String(budget_id)),amount:budgeted_spending}))
  }
  await db.batch(statements)
  const files = unzipSync(await buildFamilyArchive(db,'2026-12-02T00:00:00Z',accountAmounts))
  expect(Object.keys(files)).toEqual([...Object.keys(fixture.csv),'all.ndjson'])
  for (const [name,expected] of Object.entries(fixture.csv)) {
    expect(strFromU8(files[name]),name).toBe(expected)
  }
  expect(strFromU8(files['all.ndjson']).split('\n').map((line)=>JSON.parse(line))).toEqual(fixture.records)
})

test('exports large transaction notes across byte-bounded pages in Rails order',async()=>{
  await applyD1Migrations(db,env.TEST_MIGRATIONS)
  await sql(db,"UPDATE family_preferences SET family_id='long-export-fixture',currency='VND' WHERE id=1").run()
  const account=await saveAccount(db,{name:'CSV export text fixture',currency:'VND',type:'depository'})
  const longNote='Ghi chú "điện, nước", Việt Nam\r\n'.repeat(6500)
  const entries=Array.from({length:13},(_,index)=>({
    id:'a6000000-0000-4000-8000-'+String(index).padStart(12,'0'),
    name:index===1?'':'CSV row '+index,
    notes:index===0?null:index===1?'':longNote+'Đoạn cuối '+index,
    amount:String(index+1),
  }))
  await db.batch([...entries].reverse().map(({id,name,notes,amount})=>insertEntry(db,crypto.randomUUID(),{
    accountId:account,domainId:id,name,notes,amount,date:'2026-01-09',currency:'VND',
  })))

  const encoder=new TextEncoder()
  const notePages:number[]=[]
  const monitored={
    prepare(query:string) {
      const prepared=db.prepare(query)
      return {bind:(...args:Parameters<D1PreparedStatement['bind']>)=>({
        all:async()=>{
          const result=await prepared.bind(...args).all<{notes?:string|null}>()
          if (query.includes('e.notes') && result.results.length)
            notePages.push(result.results.reduce((sum,{notes})=>sum+encoder.encode(notes??'').byteLength,0))
          return result
        },
      })}
    },
  } as unknown as D1Database
  const files=unzipSync(await buildFamilyArchive(monitored,'2026-12-02T00:00:00Z',{}))
  expect(notePages.length).toBeGreaterThanOrEqual(4)
  expect(Math.max(...notePages)).toBeLessThanOrEqual(2_000_000)
  const transactionCsv=files['transactions.csv']
  // Pinned with Family::DataExporter from Rails 77b54698 for these 13 entries.
  expect(createHash('sha256').update(transactionCsv).digest('hex')).toBe('5c917b3f2ef421a216e66d4f437b1667a0c8f2f241a2cc85389ea7ec363d92ef')
  const csv=parseImportCsv(strFromU8(transactionCsv),',')
  expect(csv.valid).toBe(true)
  expect(csv.rows.map((row)=>({name:row[3],notes:row[6],amount:row[2]}))).toEqual(entries.map(({name,notes,amount})=>({name,notes,amount:amount+'.0'})))
  const serialized=strFromU8(files['all.ndjson']).split('\n').map((line)=>JSON.parse(line)).filter(({type})=>type==='Transaction')
  expect(serialized.map(({data:{id,name,notes,amount}})=>({id,name,notes,amount})))
    .toEqual(entries.map(({id,name,notes,amount})=>({id,name,notes,amount:amount+'.0'})))
})
