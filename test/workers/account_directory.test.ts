/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { familyToday, first, sql, touchLedger } from '../../app/models/application_record'
import { insertEntry, saveAccount, saveTransaction } from '../../app/models/ledger'
import { shiftDate } from '../../app/models/period'
import type { Bindings } from '../../config/worker_types'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const app = (workerExports as unknown as {default:Fetcher}).default
const host = 'http://accounts-directory.test'

test('renders Rails balances and subtype labels across all published account states',async()=>{
  const db = env.DB
  await applyD1Migrations(db,env.TEST_MIGRATIONS)
  const password = 'account-directory-test-password'
  const hash = await env.COMPUTE.getByName('passwords').hash(password)
  await sql(db,`INSERT INTO users(id,email,name,password_hash,role,onboarded_at)
    VALUES ('directory-owner','owner@accounts-directory.test','Owner',?,'owner','2026-01-01')`,hash).run()
  const login = await app.fetch(host+'/sessions',{method:'POST',redirect:'manual',headers:{Origin:host},
    body:new URLSearchParams({email:'owner@accounts-directory.test',password})})
  expect(login.status).toBe(303)
  const cookie = login.headers.get('Set-Cookie')!.split(';')[0]
  const web = (path:string,method='GET',fields?:Record<string,string>)=>app.fetch(host+path,{method,redirect:'manual',
    headers:{Origin:host,Cookie:cookie},body:fields&&new URLSearchParams(fields)})

  const now = await familyToday(db)
  const opening = shiftDate(now,-5)
  const alpha = await saveAccount(db,{name:'Alpha USD wallet',type:'depository',currency:'USD',opening_date:opening,opening_balance:'9'})
  const pending = await saveAccount(db,{name:'Zulu pending cash',type:'depository',currency:'VND',opening_date:opening,opening_balance:'350000'})
  const beta = await saveAccount(db,{name:'beta health wallet',type:'depository',currency:'VND',opening_date:opening,opening_balance:'110000'})
  const disabled = await saveAccount(db,{name:'disabled bank wallet',type:'depository',currency:'VND',opening_date:opening,opening_balance:'90000',active:false})
  const draft = await saveAccount(db,{name:'Home in progress',type:'property',currency:'VND',opening_date:opening})
  const loan = await saveAccount(db,{name:'Mortgage',type:'loan',currency:'VND',opening_date:opening,opening_balance:'55000'})
  const unpublished = await saveAccount(db,{name:'Unpublished cash account',type:'depository',currency:'VND',opening_date:opening,opening_balance:'700000'})
  const outside = await saveAccount(db,{name:'Cash of another household',type:'depository',currency:'VND',opening_date:opening,opening_balance:'900000'})
  const date = shiftDate(now,-2)
  await saveTransaction(db,{account_id:pending,name:'Prior cash withdrawal',date,amount:'50000',currency:'VND'})
  await db.batch([
    sql(db,"UPDATE accounts SET subtype='money_market' WHERE id=?",alpha),
    sql(db,"UPDATE accounts SET subtype='cd',status='pending_deletion',deletion_status='pending_deletion' WHERE id=?",pending),
    sql(db,"UPDATE accounts SET subtype='hsa' WHERE id=?",beta),
    sql(db,"UPDATE accounts SET subtype='checking' WHERE id=?",disabled),
    sql(db,"UPDATE accounts SET subtype='condominium',status='draft',active=0 WHERE id=?",draft),
    sql(db,"UPDATE accounts SET subtype='student' WHERE id=?",loan),
    sql(db,`INSERT INTO imports(id,owner_id,kind,filename,status,headers)
      VALUES ('directory-import','directory-owner','accounts','pending.csv','processing','[]')`),
    sql(db,"UPDATE accounts SET import_id='directory-import' WHERE id=?",unpublished),
    sql(db,"UPDATE accounts SET family_id='another-directory-family' WHERE id=?",outside),
    insertEntry(db,'unpublished-directory-entry',{accountId:pending,date,name:'Unpublished cash withdrawal',amount:'111111',currency:'VND',importId:'directory-import'}),
    touchLedger(db),
  ])

  const response = await web('/accounts')
  expect(response.status).toBe(200)
  const markup = await response.text()
  const frame = (id:string)=>markup.match(new RegExp(`<turbo-frame id="account_${id}"[^>]*>([\\s\\S]*?)</turbo-frame>`))?.[1]
  // The pinned Rails manual account index includes all four published balances in this group.
  expect(markup).toMatch(/<p>Cash<\/p><span[^>]*>·<\/span><p>4<\/p><p[^>]*>\$9\.00 \| 500\.000 ₫<\/p>/)
  expect([...markup.matchAll(/<turbo-frame id="account_([^"]+)"/g)].map((match)=>match[1]))
    .toEqual([alpha,pending,beta,disabled,loan,draft])
  expect(frame(pending)).toContain('(deletion in progress...)')
  expect(frame(pending)).toContain('300.000 ₫')
  expect(frame(pending)).not.toContain(`href="/accounts/${pending}"`)
  expect(frame(pending)).not.toContain('toggle_active')
  expect(frame(alpha)).toContain('Money Market')
  expect(frame(beta)).toContain('Health Savings Account')
  expect(frame(disabled)).toContain('90.000 ₫')
  expect(frame(loan)).toContain('Student Loan')
  expect(frame(draft)).toContain('Condominium')
  expect(frame(draft)).toContain('Complete setup')
  expect(frame(draft)).not.toContain('0 ₫')
  expect(markup).not.toContain('Unpublished cash account')
  expect(markup).not.toContain('Cash of another household')

  const dashboard = await (await web('/')).text()
  for (const label of ['MM','HSA','Student','Condo']) {
    expect(dashboard).toContain(`class="text-sm text-secondary truncate">${label}</p>`)
  }
  expect(dashboard).not.toContain('Zulu pending cash')
  expect(dashboard).not.toContain('disabled bank wallet')
  const before = await first(db,'SELECT status,active,updated_at FROM accounts WHERE id=?',draft)
  const ignored = await web('/accounts/'+draft+'/toggle_active','PATCH')
  expect(ignored.status).toBe(303)
  expect(await first(db,'SELECT status,active,updated_at FROM accounts WHERE id=?',draft)).toEqual(before)
  const toggles = await Promise.all([1,2].map(()=>web('/accounts/'+beta+'/toggle_active','POST',{_method:'patch'})))
  expect(toggles.map(({status})=>status)).toEqual([303,303])
  expect(await first(db,'SELECT status,active FROM accounts WHERE id=?',beta)).toEqual({status:'active',active:1})

  const disposable = await saveAccount(db,{name:'Method override deletion test',type:'depository',currency:'VND'})
  expect((await web('/accounts/'+disposable,'POST',{_method:'patch'})).status).toBe(404)
  const deletion = await web('/accounts/'+disposable,'POST',{_method:'delete'})
  expect(deletion.status).toBe(303)
  expect(deletion.headers.get('Location')).toBe('/accounts?notice=Account+scheduled+for+deletion')
  expect(await first(db,"SELECT kind FROM jobs WHERE ref=? AND kind='account_delete'",disposable)).toEqual({kind:'account_delete'})
})
