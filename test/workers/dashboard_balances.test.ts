/// <reference types="@cloudflare/vitest-plugin/types" />
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { strFromU8, unzipSync } from 'fflate'
import { expect, test } from 'vitest'
import type { Bindings } from '../../config/worker_types'
import { digest } from '../../app/controllers/concerns/authentication'
import { familyExportMessage, processFamilyExport } from '../../app/jobs/family_data_export_job'
import { familyToday, first, sql, touchLedger } from '../../app/models/application_record'
import { createFamilyExport, downloadFamilyExport } from '../../app/models/family_export'
import { rateStatement, saveAccount, saveSecurity, saveTrade, saveTransaction } from '../../app/models/ledger'
import { shiftDate } from '../../app/models/period'
import { priceStatement } from '../../app/models/security'
import { Money } from '../../lib/money'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const app = (workerExports as unknown as {default:Fetcher}).default
const host = 'http://dashboard-balances.test'

test('matches the Rails latest closing balances and limits chart history to the selected end date',async()=>{
  const db = env.DB
  await applyD1Migrations(db,env.TEST_MIGRATIONS)
  const owner = 'dashboard-balance-owner'
  const email = 'owner@dashboard-balances.test'
  const password = 'dashboard-balances-password'
  const apiKey = 'dashboard-balances-api-key'
  const hash = await env.COMPUTE.getByName('passwords').hash(password)
  await db.batch([
    sql(db,'INSERT INTO users(id,email,name,password_hash,role,onboarded_at) VALUES (?,?,?,?,?,?)',
      owner,email,'Owner',hash,'owner','2026-01-01'),
    sql(db,"INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,'dashboard-balances-key',?,'Balance test','read')",
      await digest(apiKey),owner),
  ])
  const login = await app.fetch(host+'/sessions',{method:'POST',redirect:'manual',headers:{Origin:host},
    body:new URLSearchParams({email,password})})
  expect(login.status).toBe(303)
  const cookie = login.headers.get('Set-Cookie')!.split(';')[0]
  const web = (path:string)=>app.fetch(host+path,{headers:{Cookie:cookie}})
  const read = (path:string)=>app.fetch(host+path,{headers:{'X-API-Key':apiKey}})
  const day = await familyToday(db)
  const tomorrow = shiftDate(day,1)
  const opening = shiftDate(day,-2)
  const compute = env.COMPUTE.getByName('report')
  const staged = await saveAccount(db,{name:'Unpublished cash account',type:'depository',currency:'VND',opening_date:opening,opening_balance:'9999'})
  await db.batch([
    sql(db,"INSERT INTO imports(id,owner_id,kind,filename,status,headers) VALUES ('dashboard-staged',?,'accounts','staged.csv','processing','[]')",owner),
    sql(db,"UPDATE accounts SET import_id='dashboard-staged' WHERE id=?",staged),touchLedger(db),
  ])
  const noAccounts = await (await web('/')).text()
  expect(noAccounts).toContain('Add accounts to display net worth data')
  expect(noAccounts).not.toContain('id="netWorthChart"')

  const cash = await saveAccount(db,{name:'FX future cash',type:'depository',currency:'USD',opening_date:opening,opening_balance:'100'})
  const debt = await saveAccount(db,{name:'Future debt',type:'credit_card',currency:'VND',opening_date:opening,opening_balance:'300000'})
  const investment = await saveAccount(db,{name:'Future trade',type:'investment',currency:'VND',opening_date:opening,opening_balance:'200000'})
  await saveSecurity(db,{name:'Future fixture',ticker:'FUTUREORACLE',currency:'VND'})
  const security = (await first<{id:string;currency:string}>(db,"SELECT id,currency FROM securities WHERE ticker='FUTUREORACLE'"))!
  const rates = [[shiftDate(day,-1),'24000'],[day,'25000'],[tomorrow,'28000']]
  await db.batch([
    ...rates.map(([date,rate])=>rateStatement(db,{date,rate,from_currency:'USD',to_currency:'VND'})),
    priceStatement(db,security,{date:day,price:'2500',currency:'VND'}),touchLedger(db),
  ])
  await saveTransaction(db,{account_id:cash,date:tomorrow,name:'Future incoming funds',amount:'-50',currency:'USD'})
  await saveTransaction(db,{account_id:debt,date:tomorrow,name:'Future charge',amount:'100000',currency:'VND'})
  await saveTrade(db,{account_id:investment,security_id:security.id,date:day,side:'buy',quantity:'5',price:'2000',currency:'VND'})
  await saveTrade(db,{account_id:investment,security_id:security.id,date:tomorrow,side:'buy',quantity:'2',price:'3500',currency:'VND'})

  const scoped = await compute.reportAt(day)
  expect(scoped.net).toBe('2402500')
  expect(scoped.accounts.find(({id})=>id===cash)?.balance).toBe('100')
  await sql(db,`INSERT INTO snapshots(id,revision,data) SELECT ?,revision,? FROM ledger_revision WHERE id=1
    ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data`,day,JSON.stringify({version:1,report:scoped})).run()
  const latest = await compute.report()
  expect(latest.net).toBe('3533000')
  expect(latest.accounts).toEqual(expect.arrayContaining([
    expect.objectContaining({id:cash,balance:'150',converted:'3750000'}),
    expect.objectContaining({id:debt,balance:'400000'}),
    expect.objectContaining({id:investment,balance:'183000',cash:'183000',holdings:[expect.objectContaining({quantity:'5',value:'12500'})]}),
  ]))
  expect(latest.trends.at(-1)).toEqual({date:day,value:'2402500',previous:'2400000'})
  const investmentChart = await compute.dashboard('last_7_days','last_30_days',investment)
  expect(investmentChart.trends.at(-1)).toEqual({date:day,value:'202500',previous:'200000'})

  const api = await read('/api/v1/accounts.json')
  expect(await api.json()).toMatchObject({accounts:expect.arrayContaining([
    expect.objectContaining({id:cash,balance:'$150.00'}),
    expect.objectContaining({id:debt,balance:'400.000 ₫'}),
    expect.objectContaining({id:investment,balance:'183.000 ₫'}),
  ])})
  const accountIndex = await (await web('/accounts')).text()
  expect(accountIndex).toContain('$150.00')
  expect(accountIndex).toContain('400.000 ₫')
  const accountPage = await (await web('/accounts/'+investment+'?period=last_7_days')).text()
  expect(accountPage).toContain('183.000 ₫')
  const holding = await (await web('/holdings/'+investment+'~'+security.id)).text()
  expect(holding).toMatch(/Portfolio Weight<\/dt><dd[^>]*>6\.83%/)
  await sql(db,`INSERT INTO jobs(id,kind,ref,sync_scope,sync_family_id)
    SELECT 'dashboard-visible-sync','rebuild',?,'account',family_id FROM family_preferences WHERE id=1`,cash).run()
  const dashboard = await (await web('/?period=last_7_days')).text()
  const chart = dashboard.match(/id="netWorthChart"[^>]*data-time-series-chart-data-value="([^"]+)"/)?.[1]
  const series = JSON.parse(chart!.replaceAll('&quot;','"'))
  expect(series.end_date).toBe(day)
  expect(series.trend).toMatchObject({current:{amount:'2402500'},percent:null,percent_formatted:'＋∞'})
  expect(dashboard).toContain('text-3xl font-medium animate-pulse">2.402.500 ₫')

  const exportId = await createFamilyExport(db,owner)
  await processFamilyExport(env,familyExportMessage(exportId))
  const archive = await downloadFamilyExport(db,exportId)
  const zip = unzipSync(new Uint8Array(await new Response(archive!.body).arrayBuffer()))
  expect(strFromU8(zip['accounts.csv'])).toContain('FX future cash,Depository,,150.0,USD')
  expect(strFromU8(zip['accounts.csv'])).toContain('Future trade,Investment,,183000.0,VND')
  expect(strFromU8(zip['transactions.csv'])).toContain(`${tomorrow},FX future cash,-50.0,Future incoming funds`)

  const transport = new StreamableHTTPClientTransport(new URL(host+'/mcp'),{
    requestInit:{headers:{'X-API-Key':apiKey}},fetch:(input,init)=>app.fetch(new Request(input,init)),
  })
  const client = new Client({name:'balance-history-fixture',version:'1.0.0'})
  await client.connect(transport)
  try {
    const accounts = await client.callTool({name:'get_accounts',arguments:{}})
    const {accounts:personal} = accounts.structuredContent as {
      accounts:{name:string;balance:string;historical_balances:{values:string[]}}[]
    }
    expect(personal.find(({name})=>name==='FX future cash')).toMatchObject({balance:'150'})
    expect(personal.find(({name})=>name==='FX future cash')?.historical_balances.values.at(-1)).toBe('$100.00')
    const balanceSheet = await client.callTool({name:'get_balance_sheet',arguments:{}})
    const {net_worth:net} = balanceSheet.structuredContent as {net_worth:{current:string;monthly_history:{values:string[]}}}
    expect(net.current).toBe('3.533.000 ₫')
    expect(net.monthly_history.values.at(-1)).toBe('2.402.500 ₫')
  } finally {
    await client.close()
  }
})

test('gap-fills family chart dates and carries asset and liability balances forward like Rails',async()=>{
  const db=env.DB
  await applyD1Migrations(db,env.TEST_MIGRATIONS)
  const day=await familyToday(db)
  const opening=shiftDate(day,-3)
  const compute=env.COMPUTE.getByName('report')
  const before=await compute.dashboard('last_7_days','last_30_days')
  const asset=await saveAccount(db,{name:'Chart gap-fill asset',type:'depository',currency:'VND',opening_date:opening,opening_balance:'500'})
  const liability=await saveAccount(db,{name:'Chart gap-fill liability',type:'credit_card',currency:'VND',opening_date:opening,opening_balance:'200'})
  try {
    await saveTransaction(db,{account_id:asset,name:'Chart gap-fill deposit',date:shiftDate(day,-1),amount:'-500',currency:'VND'})
    await saveTransaction(db,{account_id:liability,name:'Chart gap-fill payment',date:day,amount:'-100',currency:'VND'})
    const after=await compute.dashboard('last_7_days','last_30_days')
    const expected=new Map([
      [opening,{current:'300',previous:'300'}],
      [shiftDate(day,-2),{current:'300',previous:'300'}],
      [shiftDate(day,-1),{current:'800',previous:'300'}],
      [day,{current:'900',previous:'300'}],
    ])
    for(const [date,change] of expected) {
      const old=before.trends.find((point)=>point.date===date)!
      const current=after.trends.find((point)=>point.date===date)!
      expect(current.value).toBe(new Money(old.value).plus(change.current).toFixed())
      expect(current.previous).toBe(new Money(old.previous).plus(change.previous).toFixed())
    }
    const beforeOpening=after.trends.find((point)=>point.date===shiftDate(opening,-1))!
    const originalBeforeOpening=before.trends.find((point)=>point.date===beforeOpening.date)!
    expect(beforeOpening).toEqual(originalBeforeOpening)
  } finally {
    await db.batch([sql(db,'DELETE FROM accounts WHERE id IN (?,?)',asset,liability),touchLedger(db)])
  }
})

test('keeps settled disabled accounts in net worth history through the settlement day',async()=>{
  const db = env.DB
  await applyD1Migrations(db,env.TEST_MIGRATIONS)
  const day = await familyToday(db)
  const opening = shiftDate(day,-3)
  const settlement = shiftDate(day,-1)
  const compute = env.COMPUTE.getByName('report')
  const baseline = await compute.dashboard('last_7_days','last_30_days')
  const savings = await saveAccount(db,{name:'Settled savings',type:'depository',currency:'VND',opening_date:opening,opening_balance:'500'})
  const excluded = await saveAccount(db,{name:'Excluded savings',type:'depository',currency:'VND',opening_date:opening,opening_balance:'900'})
  try {
    await saveTransaction(db,{account_id:savings,name:'Savings settlement',date:settlement,amount:'500',currency:'VND'})
    await db.batch([
      sql(db,"UPDATE accounts SET status='disabled',active=0 WHERE id IN (?,?)",savings,excluded),
      touchLedger(db),
    ])
    const report = await compute.dashboard('last_7_days','last_30_days')
    expect(report.net).toBe(baseline.net)
    expect(report.accounts.map(({id})=>id)).not.toContain(savings)
    expect(report.trends).toEqual(baseline.trends.map((point)=>{
      if (point.date < opening || point.date > settlement) return point
      return {
        ...point,
        value:new Money(point.value).plus(point.date < settlement ? 500 : 0).toFixed(),
        previous:new Money(point.previous).plus(500).toFixed(),
      }
    }))
  } finally {
    await db.batch([sql(db,'DELETE FROM accounts WHERE id IN (?,?)',savings,excluded),touchLedger(db)])
  }
})
