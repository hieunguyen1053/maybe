/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env as workerEnv } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { afterEach, beforeAll, expect, test } from 'vitest'
import Papa from 'papaparse'
import transactions from '../fixtures/files/imports/transactions.csv?raw'
import mint from '../fixtures/files/imports/mint.csv?raw'
import trades from '../fixtures/files/imports/trades.csv?raw'
import accounts from '../fixtures/files/imports/accounts.csv?raw'
import oracle from '../fixtures/files/rails_csv_imports.json'
import type { Bindings } from '../../config/worker_types'
import { appendDraft, configureImport, createDraft, getImport, importDate, inspectImportRow, processJob, setDraftRow, setImportFile, submitImport, type ImportKind } from '../../app/jobs/application_job'
import { familyToday, first, rows, sql } from '../../app/models/application_record'
import { accountableTypeNames } from '../../app/models/account/accountable'
import { importMapKey } from '../../app/models/import/mapping'
import { sanitizeImportNumber } from '../../app/models/import/row'
import { parseImportCsv } from '../../app/models/import/csv'
import { saveAccount, type Account } from '../../app/models/ledger'
import { Money } from '../../lib/money'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const db = env.DB
const owner = 'csv-fixture-owner'
const background = {...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
const numeric = (value:unknown)=>new Money(String(value)).toFixed()

test('keeps Rails whitespace handling for French grouped number formats',()=>{
  expect(sanitizeImportNumber('1 234,56','1 234,56')).toBe('1234.56')
  expect(sanitizeImportNumber('1\u202f234,56','1 234,56')).toBe('')
})

test('matches Rails strptime year widths and reports normalized year range errors',()=>{
  expect(importDate('02024-3-5','%Y-%m-%d','2024-12-31')).toBe('2024-03-05')
  expect(importDate('+2024-3-5','%Y-%m-%d','2024-12-31')).toBe('2024-03-05')
  expect(()=>importDate('999-1-1','%Y-%m-%d','2024-12-31')).toThrow('Date must be between 1994-12-31 and 2024-12-31.')
  expect(()=>importDate('-1-1-1','%Y-%m-%d','2024-12-31')).toThrow('Date must be between 1994-12-31 and 2024-12-31.')
  expect(()=>importDate('10000-1-1','%Y-%m-%d','2024-12-31')).toThrow('Date must be between 1994-12-31 and 2024-12-31.')
  expect(()=>importDate('2024-13-01','%Y-%m-%d','2024-12-31')).toThrow('Date must exactly match the format: %Y-%m-%d.')
  expect(()=>importDate('10000-13-01','%Y-%m-%d','2024-12-31')).toThrow('Date must exactly match the format: %Y-%m-%d.')
})

const fixtures = [
  {kind:'transactions',csv:transactions,format:'%Y-%m-%d',signage:'inflows_positive',fields:{
    date:'Date',name:'Name',amount:'Amount',category:'Category',tags:'Tags',account:'Account',notes:'Notes',
  }},
  {kind:'mint',csv:mint,format:'%m/%d/%Y',signage:'inflows_positive',fields:{
    date:'Date',name:'Description',amount:'Amount',category:'Category',tags:'Labels',account:'Account Name',notes:'Notes',entity_type:'Transaction Type',
  }},
  {kind:'trades',csv:trades,format:'%Y-%m-%d',signage:'inflows_negative',fields:{
    date:'date',ticker:'ticker',qty:'qty',price:'price',name:'name',account:'account',
  }},
  {kind:'accounts',csv:accounts,format:'%m/%d/%Y',signage:'inflows_positive',fields:{
    entity_type:'type',name:'name',amount:'amount',currency:'currency',
  }},
] as const

beforeAll(async()=>{
  await applyD1Migrations(db,env.TEST_MIGRATIONS)
  await sql(db,'INSERT INTO users(id,email,name,password_hash,role) VALUES (?,?,?,?,?)',
    owner,'owner@csv-fixtures.test','Owner','unused-credential','owner').run()
})

afterEach(async()=>{
  await db.batch([
    sql(db,'DELETE FROM jobs'),sql(db,'DELETE FROM transfers'),sql(db,'DELETE FROM imports'),
    sql(db,'DELETE FROM accounts'),sql(db,'DELETE FROM categories'),sql(db,'DELETE FROM tags'),
  ])
})

async function stage(kind:ImportKind,csv:string) {
  const parsed = Papa.parse<string[]>(csv.trim())
  expect(parsed.errors).toEqual([])
  const [headers,...data] = parsed.data
  const id = await createDraft(db,owner,{kind,filename:kind+'.csv',headers})
  await appendDraft(db,id,{start:1,rows:data})
  return {id,headers}
}

async function importJob(id:string) {
  return (await first<{id:string}>(db,"SELECT id FROM jobs WHERE kind='import' AND ref=? AND state='pending'",id))!.id
}

function openingDate(today:string) {
  const [year,month,day] = today.split('-').map(Number)
  const last = new Date(Date.UTC(year-2,month,0)).getUTCDate()
  return new Date(Date.UTC(year-2,month-1,Math.min(day,last))).toISOString().slice(0,10)
}

for (const fixture of fixtures) {
  test(`matches the Rails ${fixture.kind} CSV fixture in the ledger`,async()=>{
    const {id,headers} = await stage(fixture.kind,fixture.csv)
    const options = Object.fromEntries(Object.entries(fixture.fields).map(([key,label])=>['map_'+key,String(headers.indexOf(label))]))
    await submitImport(background,id,{...options,date_format:fixture.format,signage_convention:fixture.signage,
      [importMapKey('entity_type','Checking')]:'Depository',[importMapKey('entity_type','Savings')]:'Depository',
      [importMapKey('entity_type','Credit Card')]:'CreditCard',[importMapKey('entity_type','Investment')]:'Investment',
    })
    const job = await importJob(id)
    await processJob(background,job)
    await processJob(background,job)
    expect(await first(db,'SELECT status,error FROM imports WHERE id=?',id)).toEqual({status:'complete',error:null})
    const expected = oracle.results[fixture.kind]
    const snapshot = await rows<{name:string;type:Account['type'];currency:string;opening_balance:string;anchor:string|null}>(db,
      `SELECT a.name,a.type,a.currency,a.opening_balance,e.date AS anchor FROM accounts a
        LEFT JOIN entries e ON e.account_id=a.id AND e.valuation_type='opening_anchor'
        WHERE a.import_id=? ORDER BY a.name`,id)
    const today = await familyToday(db)
    expect(snapshot.map((account)=>({...account,type:accountableTypeNames[account.type]}))).toEqual(expected.accounts.map((account)=>({
      ...account,opening_balance:numeric(account.opening_balance),anchor:account.anchor?openingDate(today):null,
    })))
    expect(await rows(db,'SELECT name,classification FROM categories ORDER BY name')).toEqual(expected.categories)
    expect((await rows<{name:string}>(db,'SELECT name FROM tags ORDER BY name')).map(({name})=>name)).toEqual(expected.tags)
    const posted = await rows<Record<string,string|null>>(db,`
      SELECT e.name,a.name AS account,e.date,e.amount,e.currency,c.name AS category,e.notes,s.ticker,e.quantity AS qty,e.price,
        (SELECT json_group_array(name) FROM (
          SELECT t.name FROM entry_tags et JOIN tags t ON t.id=et.tag_id WHERE et.entry_id=e.id ORDER BY et.rowid
        )) AS tags
      FROM ledger e JOIN accounts a ON a.id=e.account_id LEFT JOIN categories c ON c.id=e.category_id
      LEFT JOIN securities s ON s.id=e.security_id WHERE e.import_id=? AND e.kind<>'valuation' ORDER BY e.date,e.name`,id)
    expect(posted.map(({name,account,date,amount,currency,category,notes,ticker,qty,price,tags})=>({
      name,account,date,amount,currency,...(fixture.kind==='trades'?{ticker,qty,price}:{category,notes,tags:JSON.parse(tags??'[]')}),
    }))).toEqual(expected.entries.map((entry)=>({
      ...entry,amount:numeric(entry.amount),...('qty' in entry?{qty:numeric(entry.qty),price:numeric(entry.price)}:{}),
    })))
  })
}

test('keeps labels staged after a failed chunk and adds them with their entries on retry',async()=>{
  const today = await familyToday(db)
  const firstAccount = await saveAccount(db,{name:'Cash fixture',type:'depository',currency:'VND'})
  const other = await saveAccount(db,{name:'Second fixture',type:'depository',currency:'VND'})
  const headers = ['Date','Amount','Account','Category','Tags','Name']
  const id = await createDraft(db,owner,{kind:'transactions',filename:'staged-labels.csv',headers})
  const data = Array.from({length:16},(_,index)=>[today,'-1234',index===15?'Second fixture':'Cash fixture','CSV utilities','Recurring','Bill '+index])
  const config = {map_date:'0',map_amount:'1',map_account:'2',map_category:'3',map_tags:'4',map_name:'5',date_format:'%Y-%m-%d'}
  await appendDraft(db,id,{start:1,rows:data})
  await submitImport(background,id,config)
  const job = await importJob(id)
  await processJob(background,job)
  expect(await first(db,'SELECT COUNT(*) AS count FROM import_entry_labels')).toEqual({count:15})
  expect(await rows(db,'SELECT id FROM categories')).toEqual([])
  expect(await rows(db,'SELECT id FROM tags')).toEqual([])
  expect(await rows(db,'SELECT id FROM ledger WHERE import_id=?',id)).toEqual([])
  await sql(db,"UPDATE accounts SET status='pending_deletion',deletion_status='pending_deletion' WHERE id=?",other).run()
  await processJob(background,job)
  expect(await first(db,'SELECT status FROM imports WHERE id=?',id)).toEqual({status:'failed'})
  expect(await rows(db,'SELECT id FROM categories')).toEqual([])
  expect(await rows(db,'SELECT id FROM tags')).toEqual([])
  await sql(db,"UPDATE accounts SET status='active',deletion_status='active' WHERE id=?",other).run()
  await submitImport(background,id,config)
  const retry = await importJob(id)
  for (let step=0;step<3;step++) await processJob(background,retry)
  expect(await first(db,'SELECT status FROM imports WHERE id=?',id)).toEqual({status:'complete'})
  expect(await first(db,'SELECT COUNT(*) AS count FROM ledger WHERE import_id=? AND account_id=?',id,firstAccount)).toEqual({count:15})
  expect(await first(db,'SELECT COUNT(*) AS count FROM ledger WHERE import_id=? AND category_id IS NOT NULL',id)).toEqual({count:16})
  expect(await rows(db,'SELECT name FROM categories')).toEqual([{name:'CSV utilities'}])
  expect(await rows(db,'SELECT name FROM tags')).toEqual([{name:'Recurring'}])
  expect(await first(db,'SELECT COUNT(*) AS count FROM import_entry_labels')).toEqual({count:0})
})

test('computes trade amounts with full precision before storing the rounded quantity',async()=>{
  const today = await familyToday(db)
  const account = await saveAccount(db,{name:'Fractional portfolio',type:'investment',currency:'VND'})
  const {id} = await stage('trades',`Date,Ticker,Qty,Price\n${today},TINY,0.00004,50000`)
  await submitImport(background,id,{account_id:account,map_date:'0',map_ticker:'1',map_qty:'2',map_price:'3',
    date_format:'%Y-%m-%d',signage_convention:'inflows_negative'})
  const job = await importJob(id)
  await processJob(background,job)
  await processJob(background,job)
  expect(await first(db,'SELECT quantity,price,amount FROM ledger WHERE import_id=?',id))
    .toEqual({quantity:'0',price:'50000',amount:'-2'})
})

const longName='Giao dịch ngân hàng '.repeat(32)+'đã đối chiếu'
const longNotes='Nội dung "giao dịch"\r\n'+ 'Chi tiết dài, giữ nguyên dấu tiếng Việt. '.repeat(144)+'Kết thúc'
const csvField=(value:string)=>'"'+value.replaceAll('"','""')+'"'

async function uploadText(kind:ImportKind,text:string,separator=',',chunked=false) {
  const {headers,rows:cells,valid}=parseImportCsv(text,separator)
  expect(valid).toBe(true)
  const id=await createDraft(db,owner,{kind,filename:`${kind}-text.csv`,headers})
  const input={headers,filename:`${kind}-text.csv`,separator,preserveEmptyCells:true}
  if (chunked) {
    const uploadId=await setImportFile(db,id,{...input,expectedRows:cells.length})
    await appendDraft(db,id,{start:1,rows:cells,uploadId})
  } else await setImportFile(db,id,input,cells)
  return {id,cells}
}

async function publish(id:string,config:Record<string,string>={}) {
  await submitImport(background,id,config)
  const job=await importJob(id)
  await processJob(background,job)
  await processJob(background,job)
  return getImport(db,id)
}

test('distinguishes omitted and quoted empty cells and keeps long multiline text through Clean and Publish',async()=>{
  const day=await familyToday(db)
  const account=await saveAccount(db,{name:'CSV text checking',type:'depository',currency:'VND'})
  const {id,cells}=await uploadText('transactions',[
    'Date;Amount;Name;Currency;Notes',
    `${day};10;;;${csvField('  '+longNotes+'  ')}`,
    `${day};20;"";;`,
    `${day};30;"  ";;`,
    `${day};40;${csvField(longName)};"";`,
    `${day};50;Clear this name`,
    `${day};60;Replace name and notes;;`,
  ].join('\r\n'),';',true)
  expect(cells.map((row)=>row.slice(2,4))).toEqual([[null,null],['',null],['',null],[longName,''],['Clear this name'],['Replace name and notes',null]])
  const config={account_id:account,map_date:'0',map_amount:'1',map_name:'2',map_currency:'3',map_notes:'4',
    date_format:'%Y-%m-%d',signage_convention:'inflows_negative'}
  await configureImport(db,id,config)
  const clean=async(position:number)=>inspectImportRow(db,await getImport(db,id),position)
  expect(await clean(1)).toMatchObject({values:{name:'Imported item',currency:'VND',notes:longNotes}})
  expect(await clean(2)).toMatchObject({values:{name:'',currency:'VND'},fieldErrors:{}})
  expect(await clean(4)).toMatchObject({values:{name:longName,currency:''},fieldErrors:{currency:expect.any(String)}})
  await setDraftRow(db,id,4,{'import_row[currency]':'VND'})
  await setDraftRow(db,id,5,{'import_row[name]':''})
  await setDraftRow(db,id,6,{'import_row[name]':`  ${longName}  `,'import_row[notes]':longNotes})
  expect((await publish(id)).status).toBe('complete')
  expect(await rows(db,'SELECT amount,name,notes,currency FROM ledger WHERE import_id=? ORDER BY amount_key',id)).toEqual([
    {amount:'10',name:'Imported item',notes:longNotes,currency:'VND'},
    {amount:'20',name:'',notes:'',currency:'VND'},
    {amount:'30',name:'',notes:'',currency:'VND'},
    {amount:'40',name:longName,notes:'',currency:'VND'},
    {amount:'50',name:'',notes:'',currency:'VND'},
    {amount:'60',name:`  ${longName}  `,notes:longNotes,currency:'VND'},
  ])
})

test('matches the distinct name rules in Mint, trade and account imports',async()=>{
  const day=await familyToday(db)
  const [year,month,date]=day.split('-')
  const mintDay=`${month}/${date}/${year}`
  const account=await saveAccount(db,{name:'Checking text',type:'investment',currency:'VND'})
  const mintHeader='Date,Amount,Account Name,Description,Category,Labels,Currency,Notes,Transaction Type'
  const mintConfig={map_date:'0',map_amount:'1',map_account:'2',map_name:'3',map_currency:'6',map_notes:'7',map_entity_type:'8',date_format:'%m/%d/%Y'}
  const mint=await uploadText('mint',`${mintHeader}\n${mintDay},15,Checking text,,,,,${csvField(longNotes)},debit`)
  expect((await publish(mint.id,mintConfig)).status).toBe('complete')
  expect(await first(db,'SELECT name,notes FROM ledger WHERE import_id=?',mint.id)).toEqual({name:'Imported item',notes:longNotes})
  const emptyMint=await uploadText('mint',`${mintHeader}\n${mintDay},15,Checking text,"",,,,,debit`)
  expect(await publish(emptyMint.id,mintConfig)).toMatchObject({status:'failed',error:"Row 1: Name can't be blank."})

  const trade=await uploadText('trades',`Date,Ticker,Qty,Price,Name\n${day},VNIX,1,1000,""`)
  expect((await publish(trade.id,{account_id:account,map_date:'0',map_ticker:'1',map_qty:'2',map_price:'3',map_name:'4',
    date_format:'%Y-%m-%d'})).status).toBe('complete')
  expect(await first(db,'SELECT name,notes FROM ledger WHERE import_id=?',trade.id)).toEqual({name:'',notes:null})

  const accounts=await uploadText('accounts',`Type,Name,Amount\nChecking,,250000\nChecking,${csvField(longName)},219000`)
  expect((await publish(accounts.id,{map_entity_type:'0',map_name:'1',map_amount:'2',
    [importMapKey('entity_type','Checking')]:'Depository'})).status).toBe('complete')
  expect(await rows(db,'SELECT name,opening_balance FROM visible_accounts WHERE import_id=? ORDER BY name',accounts.id)).toEqual([
    {name:longName,opening_balance:'219000'},
    {name:'Imported item',opening_balance:'250000'},
  ])
})
