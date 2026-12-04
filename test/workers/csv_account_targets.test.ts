/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import type { Bindings } from '../../config/worker_types'
import { createImport, getImport, importValues, inspectImportRows, processJob, submitImport } from '../../app/jobs/application_job'
import { familyToday, first, minimumEntryDate, rows, sql } from '../../app/models/application_record'
import { importMappingSteps, importMapKey } from '../../app/models/import/mapping'
import { accountInput, insertAccount, openingAnchorStatement, saveAccount } from '../../app/models/ledger'
import { shiftDate } from '../../app/models/period'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const app = (workerExports as unknown as {default:Fetcher}).default
const host = 'http://csv-account-targets.test'
const owner = 'csv-target-owner'
let cookie:string

function request(path:string,method='GET',data?:Record<string,string>) {
  return app.fetch(host+path,{method,redirect:'manual',headers:{Origin:host,Cookie:cookie??''},
    body:data&&new URLSearchParams(data)})
}

const displayDate = (iso:string)=>iso.split('-').reverse().join('/')

async function uploadAndConfigure(id:string,csv:string,fields:Record<string,string>={}) {
  expect((await request(`/imports/${id}/upload`,'PATCH',{'import[raw_file_str]':csv,'import[col_sep]':';'})).status).toBe(303)
  const configuration = await request(`/imports/${id}/configuration`,'PATCH',{
    'import[date_col_label]':'Date','import[amount_col_label]':'Amount','import[name_col_label]':'Description',
    'import[account_col_label]':'Account','import[date_format]':'%d/%m/%Y','import[signage_convention]':'inflows_negative',...fields,
  })
  expect(configuration.status).toBe(303)
}

async function publish(id:string,target:'complete'|'failed'='complete') {
  expect((await request(`/imports/${id}/publish`,'POST',{})).status).toBe(303)
  const job = await first<{id:string}>(env.DB,"SELECT id FROM jobs WHERE kind='import' AND ref=?",id)
  for (let i=0;i<20;i++) {
    if ((await getImport(env.DB,id)).status===target) break
    await processJob(env,job!.id)
  }
  expect((await getImport(env.DB,id)).status).toBe(target)
}

beforeAll(async()=>{
  await applyD1Migrations(env.DB,env.TEST_MIGRATIONS)
  const email = 'owner@csv-account-targets.test'
  const password = 'csv-account-targets-password'
  const hash = await env.COMPUTE.getByName('passwords').hash(password)
  await sql(env.DB,`INSERT INTO users(id,email,name,password_hash,role,onboarded_at)
    VALUES (?,?,?,?,'owner','2026-01-01')`,owner,email,'Owner',hash).run()
  const login = await request('/sessions','POST',{email,password})
  expect(login.status).toBe(303)
  cookie = login.headers.get('Set-Cookie')!.split(';')[0]
})

test('publishes Rails account mappings with exact names, disabled targets and compact account IDs',async()=>{
  const db = env.DB
  const savings = await saveAccount(db,{name:'Savings',type:'depository',currency:'VND'})
  const disabled = await saveAccount(db,{name:'Disabled bank',type:'depository',currency:'VND',active:false})
  const longName = 'Tài khoản nhận thanh toán '+ 'x'.repeat(92)
  const date = shiftDate(await familyToday(db),-1)
  const stamp = displayDate(date)
  const id = await createImport(db,owner,'transactions')
  const page = await (await request(`/imports/${id}/upload`)).text()
  expect(page).toContain(`<option value="${disabled}">Disabled bank</option>`)
  const lines = [`Date;Amount;Description;Account;Tags`,
    `${stamp} 15:34:22;12345;Timestamp row;savings;A||B|`,
    `${stamp} memo;9876;Disabled account;Disabled bank;`,
    `${stamp};100;Explicit new;Savings;`,
    ...Array.from({length:17},(_,i)=>`${stamp};10;Long destination ${i};${longName};`),
  ]
  await uploadAndConfigure(id,lines.join('\n'),{'import[tags_col_label]':'Tags'})
  const draft = await getImport(db,id)
  const catalog = await importValues(db,draft)
  expect(catalog.counts.tags).toMatchObject({A:1,B:1,'':20})
  const step = importMappingSteps(draft,catalog,{}).find(({field})=>field==='account')!
  expect(step.rows.find(({key})=>key==='savings')?.value).toBe('__new__')
  expect(step.rows.find(({key})=>key==='Savings')?.value).toBe(savings)
  expect(step.rows.find(({key})=>key==='Disabled bank')?.value).toBe(disabled)
  expect((await request(`/imports/${id}/mappings/${importMapKey('account','Savings')}`,'PATCH',{
    'import_mapping[mappable_id]':'internal_new_resource',
  })).status).toBe(303)
  expect((await inspectImportRows(db,draft)).invalidCount).toBe(0)
  await publish(id)

  const ledger = await rows<{name:string;date:string;account_id:string;account_name:string;status:string}>(db,`
    SELECT e.name,e.date,e.account_id,a.name AS account_name,a.status FROM ledger e JOIN accounts a ON a.id=e.account_id
    WHERE e.import_id=? ORDER BY e.name`,id)
  expect(ledger).toHaveLength(20)
  expect(ledger.find(({name})=>name==='Disabled account')).toMatchObject({account_id:disabled,status:'disabled',date})
  expect(ledger.find(({name})=>name==='Timestamp row')).toMatchObject({account_name:'savings',status:'active',date})
  expect(ledger.find(({name})=>name==='Explicit new')).toMatchObject({account_name:'Savings',status:'active',date})
  expect(ledger.some(({account_id})=>account_id===savings)).toBe(false)
  const imported = ledger.filter(({account_name})=>account_name===longName)
  expect(imported).toHaveLength(17)
  const accountId = imported[0].account_id
  expect(new Set(imported.map(({account_id})=>account_id))).toEqual(new Set([accountId]))
  expect(accountId.length).toBeLessThanOrEqual(64)
  expect((await request('/accounts/'+accountId)).status).toBe(200)
})

test('opens accounts created with legacy long IDs and keeps the Rails Mint publishing cutoff',async()=>{
  const db = env.DB
  const today = await familyToday(db)
  const legacyName = 'Legacy long import account '+ 'x'.repeat(75)
  const accountId = '00000000-0000-4000-8000-000000000001:account:'+Buffer.from(legacyName).toString('hex')
  const account = accountInput({name:legacyName,type:'depository',currency:'VND',opening_date:shiftDate(today,-2)})
  await db.batch([insertAccount(db,accountId,account),openingAnchorStatement(db,accountId,account)])
  expect((await request('/accounts/'+accountId)).status).toBe(200)
  expect((await request('/transactions','POST',{
    'entry[account_id]':accountId,'entry[name]':'Manual on older account','entry[date]':today,'entry[amount]':'10','entry[currency]':'VND',
  })).status).toBe(303)
  expect(await first(db,"SELECT account_id FROM ledger WHERE name='Manual on older account'")).toEqual({account_id:accountId})

  const boundary = minimumEntryDate()
  const stamp = displayDate(boundary)
  const bulk = await createImport(db,owner,'transactions',accountId)
  await uploadAndConfigure(bulk,`Date;Amount;Description;Account\n${stamp};10;Bulk at minimum;${legacyName}`)
  expect((await inspectImportRows(db,await getImport(db,bulk))).invalidCount).toBe(0)
  await publish(bulk)
  expect(await first(db,'SELECT date,account_id FROM ledger WHERE import_id=?',bulk)).toEqual({date:boundary,account_id:accountId})

  const mint = await createImport(db,owner,'mint')
  await uploadAndConfigure(mint,`Date;Amount;Description;Account;Transaction Type\n${stamp};10;Mint at minimum;${legacyName};debit`,
    {'import[entity_type_col_label]':'Transaction Type'})
  expect((await inspectImportRows(db,await getImport(db,mint))).invalidCount).toBe(0)
  await publish(mint,'failed')
  expect((await getImport(db,mint)).error).toContain(`Date must be greater than ${boundary}`)
  expect(await rows(db,'SELECT id FROM ledger WHERE import_id=?',mint)).toEqual([])
  const retryUpload = await (await request(`/imports/${mint}/upload?tab=csv-paste`)).text()
  const textarea = retryUpload.match(/<textarea[^>]*aria-label="CSV data"[^>]*>/)?.[0]
  expect(textarea).toBeDefined()
  expect(textarea).not.toContain('disabled')
})

test('resumes a queued import that used the older case-insensitive account mapping',async()=>{
  const db = env.DB
  const account = await saveAccount(db,{name:'Old destination',type:'depository',currency:'VND'})
  const day = shiftDate(await familyToday(db),-1)
  const stamps = Array.from({length:16},(_,index)=>`${displayDate(day)};10;Legacy row ${index};old destination`)
  const id = await createImport(db,owner,'transactions')
  await uploadAndConfigure(id,['Date;Amount;Description;Account',...stamps].join('\n'))
  const background = {...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
  await submitImport(background,id,{})
  const job = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE kind='import' AND ref=?",id))!.id
  await sql(db,"UPDATE jobs SET payload=json_remove(payload,'$.exactAccountMapping') WHERE id=?",job).run()
  await processJob(background,job)
  expect((await getImport(db,id)).processed).toBe(15)
  await processJob(background,job)
  await processJob(background,job)
  expect((await getImport(db,id)).status).toBe('complete')
  expect(await first(db,'SELECT COUNT(*) AS count FROM ledger WHERE import_id=? AND account_id=?',id,account)).toEqual({count:16})
})
