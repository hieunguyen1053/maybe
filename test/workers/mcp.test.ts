/// <reference types="@cloudflare/vitest-plugin/types" />
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, describe, expect, test } from 'vitest'
import { digest } from '../../app/controllers/concerns/authentication'
import { first, sql, today, touchLedger } from '../../app/models/application_record'
import { insertEntry, saveAccount, saveTransaction, saveTransfer } from '../../app/models/ledger'
import { shiftDate } from '../../app/models/period'
import type { Bindings } from '../../config/worker_types'

const env = workerEnv as unknown as Bindings & { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }
const host = 'http://ifinance.test'
const apiKey = 'mcp-test-api-key'
const writeKey = 'mcp-test-write-key'
const worker = (workerExports as unknown as { default: Fetcher }).default
let accountId: string

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
  const password = await env.COMPUTE.getByName('passwords').hash('mcp-test-password')
  await sql(env.DB, "INSERT INTO users(id,email,name,password_hash,role,onboarded_at) VALUES ('mcp-owner','mcp-owner@test.local','MCP Owner',?,'owner',?)", password, new Date().toISOString()).run()
  await sql(env.DB, 'INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,?,?,?,?)', await digest(apiKey), 'mcp-test-key', 'mcp-owner', 'MCP test key', 'read').run()
  await sql(env.DB, "INSERT INTO users(id,email,name,password_hash,role,onboarded_at) VALUES ('mcp-writer','mcp-writer@test.local','MCP Writer',?,'member',?)", password, new Date().toISOString()).run()
  await sql(env.DB, 'INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,?,?,?,?)', await digest(writeKey), 'mcp-writer-key', 'mcp-writer', 'MCP writer key', 'read_write').run()
  await env.DB.batch([
    sql(env.DB, "INSERT INTO categories(id,name,classification) VALUES ('mcp-food','Food','expense')"),
    sql(env.DB, "INSERT INTO categories(id,name,classification,parent_id) VALUES ('mcp-coffee','Coffee','expense','mcp-food')"),
    sql(env.DB, "INSERT INTO categories(id,name,classification) VALUES ('mcp-salary','Salary','income')"),
    sql(env.DB, "INSERT INTO tags(id,name) VALUES ('mcp-tag-food','Food')"),
    sql(env.DB, "INSERT INTO merchants(id,name) VALUES ('mcp-merchant-cafe','Local Cafe')"),
  ])
  accountId = await saveAccount(env.DB, {
    name: 'MCP Checking', type: 'depository', opening_balance: '1000000', currency: 'VND', opening_date: '2024-01-01',
  })
  await saveTransaction(env.DB, {
    name: 'Coffee Shop', account_id: accountId, date: today(), amount: '50000', nature: 'expense',
    category_id: 'mcp-coffee', merchant_id: 'mcp-merchant-cafe', tag_ids: ['mcp-tag-food'],
  })
  await saveTransaction(env.DB, {
    name: 'Monthly Salary', account_id: accountId, date: today(), amount: '500000', nature: 'income', category_id: 'mcp-salary',
  })
}, 20_000)

async function mcpClient(headers: Record<string, string>) {
  const transport = new StreamableHTTPClientTransport(new URL(`${host}/mcp`), {
    requestInit: { headers },
    fetch: (input, init) => worker.fetch(new Request(input, init)),
  })
  const client = new Client({ name: 'iFinance MCP integration test', version: '1.0.0' })
  await client.connect(transport)
  return client
}

describe('iFinance MCP server', () => {
  test('lists and calls the four read-only finance tools with a read-only API key', async () => {
    const before = await first<{ revision: number }>(env.DB, 'SELECT revision FROM ledger_revision WHERE id=1')
    const client = await mcpClient({ 'X-API-Key': apiKey })
    try {
      const listed = await client.listTools()
      expect(listed.tools.every((tool)=>tool.annotations?.readOnlyHint)).toBe(true)
      expect(listed.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining([
        'list_transactions', 'get_accounts', 'get_balance_sheet', 'get_income_statement',
      ]))
      expect(listed.tools.map(({name})=>name)).not.toContain('get_transactions')
      const blocked=await client.callTool({name:'delete_transaction',arguments:{transaction_id:'missing'}}).catch(()=>({isError:true}))
      expect(blocked.isError).toBe(true)

      const transactions = await client.callTool({ name: 'list_transactions', arguments: { search: 'Coffee', page: 1, order: 'desc' } })
      expect(transactions.isError).not.toBe(true)
      expect(transactions.structuredContent).toMatchObject({
        transactions: [{ date: today(), currency: 'VND', formatted_amount: '50.000 ₫', classification: 'expense',
          account: 'MCP Checking', category: 'Coffee', merchant: 'Local Cafe', tags: ['Food'], is_transfer: false }],
        total_results: 1, page: 1, page_size: 50,
      })

      const accounts = await client.callTool({ name: 'get_accounts', arguments: {} })
      expect(accounts.isError).not.toBe(true)
      expect(accounts.structuredContent).toMatchObject({
        accounts: [{ name: 'MCP Checking', balance: '1450000', balance_formatted: '1.450.000 ₫',
          historical_balances: { end_date: today(), interval: '1 month', values: expect.arrayContaining(['1.450.000 ₫']) } }],
      })

      const balanceSheet = await client.callTool({ name: 'get_balance_sheet', arguments: {} })
      expect(balanceSheet.isError).not.toBe(true)
      expect(balanceSheet.structuredContent).toMatchObject({
        currency: 'VND', net_worth: { current: '1.450.000 ₫' },
        assets: { current: '1.450.000 ₫' }, liabilities: { current: '0 ₫' },
      })

      const incomeStatement = await client.callTool({
        name: 'get_income_statement', arguments: { start_date: today(), end_date: today() },
      })
      expect(incomeStatement.isError).not.toBe(true)
      expect(incomeStatement.structuredContent).toMatchObject({
        income: { total: '500.000 ₫' }, expense: { total: '50.000 ₫' },
        insights: { net_income: '450.000 ₫', savings_rate: '90%', median_monthly_income: '500.000 ₫',
          median_monthly_expenses: '50.000 ₫', avg_monthly_expenses: '50.000 ₫' },
      })
      expect(JSON.stringify(incomeStatement.structuredContent)).toContain('Coffee')
      expect(JSON.stringify(incomeStatement.structuredContent)).toContain('Food')

      const after = await first<{ revision: number }>(env.DB, 'SELECT revision FROM ledger_revision WHERE id=1')
      expect(after).toEqual(before)
    } finally {
      await client.close()
    }
  }, 30_000)

  test('starts monthly histories at each account’s entry date and keeps inactive accounts out of household totals',async()=>{
    const db = env.DB
    const year = Number(today().slice(0,4))-1
    const opened = `${year}-02-01`
    const februaryEnd = new Date(Date.UTC(year,2,0)).toISOString().slice(0,10)
    const marchDay = `${year}-03-${februaryEnd.slice(-2)}`
    const asset = await saveAccount(db,{name:'Month-end dollar account',type:'depository',currency:'USD',opening_date:opened,opening_balance:'100'})
    const loan = await saveAccount(db,{name:'Disabled monthly loan',type:'loan',currency:'VND',opening_date:`${year}-03-17`,opening_balance:'250000',active:false})
    const waiting = await saveAccount(db,{name:'Pending monthly loan',type:'loan',currency:'VND',opening_date:`${year}-04-05`,opening_balance:'900000'})
    const draft = await saveAccount(db,{name:'Unpublished history account',type:'depository',currency:'VND',opening_date:'2000-01-01',opening_balance:'999999'})
    const fxDate = `${year}-03-01`
    let client:Client|undefined
    try {
      await db.batch([
        insertEntry(db,'month-end-observation',{accountId:asset,date:marchDay,name:'Monthly observation fixture',amount:'-20',currency:'USD'}),
        sql(db,"INSERT INTO exchange_rates(from_currency,to_currency,date,rate) VALUES ('USD','VND',?,'2')",fxDate),
        sql(db,"UPDATE accounts SET status='pending_deletion',deletion_status='pending_deletion' WHERE id=?",waiting),
        sql(db,"INSERT INTO imports(id,owner_id,kind,filename,headers,status) VALUES ('mcp-stage-history','mcp-owner','accounts','unpublished.csv','[]','processing')"),
        sql(db,"UPDATE accounts SET import_id='mcp-stage-history' WHERE id=?",draft),
        sql(db,"UPDATE entries SET import_id='mcp-stage-history' WHERE account_id=?",draft),
        touchLedger(db),
      ])
      client = await mcpClient({'X-API-Key':apiKey})
      const accounts = await client.callTool({name:'get_accounts',arguments:{}})
      expect(accounts.isError).not.toBe(true)
      const list = (accounts.structuredContent as {accounts:{name:string;historical_balances:{values:string[]}}[]}).accounts
      const checking = list.find(({name})=>name==='Month-end dollar account')
      expect(checking).toMatchObject({type:'Depository',start_date:`${year}-01-31`,balance:'120',historical_balances:{start_date:`${year}-01-31`,end_date:today()}})
      expect(checking?.historical_balances.values.slice(0,3)).toEqual(['$0.00','$100.00','$120.00'])
      expect(checking?.historical_balances.values.at(-1)).toBe('$120.00')
      const archived = list.find(({name})=>name==='Disabled monthly loan')
      expect(archived).toMatchObject({type:'Loan',status:'disabled',classification:'liability',balance:'250000',start_date:`${year}-03-16`,
        historical_balances:{start_date:`${year}-03-16`,end_date:today()}})
      expect(archived?.historical_balances.values.slice(0,2)).toEqual(['0 ₫','250.000 ₫'])
      expect(list.find(({name})=>name==='Pending monthly loan')).toMatchObject({status:'pending_deletion',balance:'900000'})
      expect(list.some(({name})=>name==='Unpublished history account')).toBe(false)

      const sheet = await client.callTool({name:'get_balance_sheet',arguments:{}})
      expect(sheet.isError).not.toBe(true)
      expect(sheet.structuredContent).toMatchObject({
        assets:{current:'1.450.120 ₫'},liabilities:{current:'0 ₫',monthly_history:{values:[]}},
      })
      const { assets }=sheet.structuredContent as {assets:{monthly_history:{values:string[]}}}
      expect(assets.monthly_history.values.at(-1)).toBe('1.450.240 ₫')
    } finally {
      await client?.close()
      await db.batch([sql(db,'DELETE FROM accounts WHERE id IN (?,?,?,?)',asset,loan,waiting,draft),
        sql(db,"DELETE FROM imports WHERE id='mcp-stage-history'"),
        sql(db,"DELETE FROM exchange_rates WHERE from_currency='USD' AND to_currency='VND' AND date=?",fxDate),touchLedger(db)])
    }
  })

  test('scopes tool results to the household and uses disabled history only in monthly statistics',async()=>{
    const db = env.DB
    const day = shiftDate(today().slice(0,7)+'-01',-4)
    const disabled = await saveAccount(db,{name:'Disabled history account',type:'depository',currency:'VND',opening_date:'2023-01-01',active:false})
    const foreign = await saveAccount(db,{name:'Foreign account fixture',type:'depository',currency:'VND',opening_date:'2001-01-01'})
    const fixtures = [
      ['statement-earned',accountId,'250000','income','mcp-salary'],
      ['statement-food',accountId,'9000','expense','mcp-coffee'],
      ['statement-saved',disabled,'100000','income','mcp-salary'],
      ['statement-disabled',disabled,'21000','expense','mcp-coffee'],
    ] as const
    let client:Client|undefined
    try {
      await db.batch([
        sql(db,"UPDATE accounts SET family_id='other-statement-family' WHERE id=?",foreign),
        sql(db,"INSERT INTO categories(id,name,classification,family_id) VALUES ('private-category','Private category fixture','expense','other-statement-family')"),
        sql(db,"INSERT INTO merchants(id,name,family_id) VALUES ('private-merchant','Private merchant fixture','other-statement-family')"),
        sql(db,"INSERT INTO tags(id,name,family_id) VALUES ('private-tag','Private tag fixture','other-statement-family')"),
        ...fixtures.map(([name,account,amount,direction,category])=>insertEntry(db,name,{accountId:account,date:day,name,
          amount:direction==='income'?'-'+amount:amount,currency:'VND',category})),
        insertEntry(db,'statement-foreign',{accountId:foreign,date:day,name:'Foreign transaction fixture',amount:'880000',currency:'VND',category:'private-category'}),
        insertEntry(db,'statement-label',{accountId,date:day,name:'Local entry with stale labels',amount:'1000',currency:'VND',
          category:'private-category',merchant:'private-merchant'}),
        sql(db,"INSERT INTO entry_tags(entry_id,tag_id) VALUES ('statement-label','private-tag')"),
        touchLedger(db),
      ])
      client = await mcpClient({'X-API-Key':apiKey})
      const statement = await client.callTool({name:'get_income_statement',arguments:{start_date:day,end_date:day}})
      expect(statement.isError).not.toBe(true)
      expect(statement.structuredContent).toMatchObject({
        income:{total:'250.000 ₫'},expense:{total:'10.000 ₫',by_category:expect.arrayContaining([
          {name:'Food',total:'9.000 ₫',percentage_of_total:'90.0%',subcategory_totals:[{name:'Coffee',total:'9.000 ₫',percentage_of_total:'90.0%'}]},
          {name:'Uncategorized',total:'1.000 ₫',percentage_of_total:'10.0%',subcategory_totals:[]},
        ])},
        insights:{net_income:'240.000 ₫',savings_rate:'96%',median_monthly_income:'425.000 ₫',
          median_monthly_expenses:'40.500 ₫',avg_monthly_expenses:'40.500 ₫'},
      })
      expect(JSON.stringify(statement.structuredContent)).not.toContain('Private category fixture')
      const entries = await client.callTool({name:'list_transactions',arguments:{start_date:day,end_date:day}})
      expect(entries.structuredContent).toMatchObject({
        total_results:3,transactions:expect.arrayContaining([expect.objectContaining({amount:'1000',category:null,merchant:null,tags:[]})]),
      })
      expect(JSON.stringify(entries.structuredContent)).not.toMatch(/Foreign account fixture|Private (category|merchant|tag) fixture|Disabled history account/)
      const balance = await client.callTool({name:'get_balance_sheet',arguments:{}})
      expect(balance.structuredContent).toMatchObject({oldest_account_start_date:'2023-01-01'})
    } finally {
      await client?.close()
      await db.batch([sql(db,"DELETE FROM entries WHERE id LIKE 'statement-%'"),sql(db,'DELETE FROM accounts WHERE id IN (?,?)',disabled,foreign),
        sql(db,"DELETE FROM categories WHERE id='private-category'"),sql(db,"DELETE FROM merchants WHERE id='private-merchant'"),
        sql(db,"DELETE FROM tags WHERE id='private-tag'"),touchLedger(db)])
    }
  })

  test('paginates transactions in either date order and applies amount filters', async () => {
    await env.DB.batch([
      ...Array.from({ length: 51 }, (_, index) => insertEntry(env.DB, `mcp-page-${String(index).padStart(2, '0')}`, {
        accountId, date: today(), name: 'Pagination row', amount: String(index + 1), currency: 'VND',
      })),
      touchLedger(env.DB),
    ])
    const client = await mcpClient({ 'X-API-Key': apiKey })
    try {
      const firstPage = await client.callTool({
        name: 'list_transactions', arguments: { search: 'Pagination row', page: 1, order: 'asc' },
      })
      const lastPage = await client.callTool({
        name: 'list_transactions', arguments: { search: 'Pagination row', page: 2, order: 'asc' },
      })
      expect(firstPage.structuredContent).toMatchObject({ total_results: 51, page: 1, page_size: 50, total_pages: 2 })
      expect((firstPage.structuredContent as { transactions: { amount: string }[] }).transactions).toHaveLength(50)
      expect((firstPage.structuredContent as { transactions: { amount: string }[] }).transactions[0].amount).toBe('1')
      expect(lastPage.structuredContent).toMatchObject({ total_results: 51, page: 2, page_size: 50, total_pages: 2 })
      expect((lastPage.structuredContent as { transactions: { amount: string }[] }).transactions).toHaveLength(1)
      expect((lastPage.structuredContent as { transactions: { amount: string }[] }).transactions[0].amount).toBe('51')

      const greaterThan = await client.callTool({
        name: 'list_transactions',
        arguments: { search: 'Pagination row', amount: '50', amount_operator: 'greater', order: 'asc' },
      })
      expect(greaterThan.structuredContent).toMatchObject({ total_results: 1, transactions: [{ amount: '51' }] })
    } finally {
      await client.close()
    }
  })

  test('excludes marked transactions and ordinary transfers while counting loan payments as expenses', async () => {
    const loan = await saveAccount(env.DB, {
      name: 'MCP Loan', type: 'loan', opening_balance: '0', currency: 'VND', opening_date: '2024-01-01',
    })
    const savings = await saveAccount(env.DB, {
      name: 'MCP Savings', type: 'depository', opening_balance: '0', currency: 'VND', opening_date: '2024-01-01',
    })
    await saveTransfer(env.DB, { from_account_id: accountId, to_account_id: loan, amount: '100000', date: today() })
    await saveTransfer(env.DB, { from_account_id: accountId, to_account_id: savings, amount: '25000', date: today() })
    await saveTransaction(env.DB, {
      name: 'Excluded MCP expense', account_id: accountId, date: today(), amount: '700000', nature: 'expense', excluded: true,
    })

    const client = await mcpClient({ Authorization: `Bearer ${apiKey}` })
    try {
      const result = await client.callTool({
        name: 'get_income_statement', arguments: { start_date: today(), end_date: today() },
      })
      expect(result.structuredContent).toMatchObject({
        income: { total: '500.000 ₫' }, expense: { total: '151.326 ₫' },
        insights: { net_income: '348.674 ₫', savings_rate: '69.73%' },
      })
      expect(JSON.stringify(result.structuredContent)).not.toContain('700.000')
    } finally {
      await client.close()
    }
  })

  test('accepts bearer API keys and rejects missing, revoked, and inactive-user keys', async () => {
    const authorized = await worker.fetch(`${host}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: {} }),
    })
    expect(authorized.status).toBe(200)

    const missing = await worker.fetch(`${host}/mcp`, { method: 'POST', body: '{}' })
    expect(missing.status).toBe(401)

    const inactivePassword = await env.COMPUTE.getByName('passwords').hash('unused-password')
    await sql(env.DB, "INSERT INTO users(id,email,name,password_hash,role,active,onboarded_at) VALUES ('mcp-inactive','inactive@test.local','Inactive',?,'member',0,?)", inactivePassword, new Date().toISOString()).run()
    await sql(env.DB, 'INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,?,?,?,?)', await digest('inactive-api-key'), 'mcp-inactive-key', 'mcp-inactive', 'Inactive key', 'read').run()
    const inactive = await worker.fetch(`${host}/mcp`, { method: 'POST', headers: { 'X-API-Key': 'inactive-api-key' }, body: '{}' })
    expect(inactive.status).toBe(401)

    const revokedKey = 'revoked-mcp-api-key'
    await sql(env.DB, 'INSERT INTO api_keys(digest,id,user_id,name,scope,revoked_at) VALUES (?,?,?,?,?,?)',
      await digest(revokedKey), 'mcp-revoked-key', 'mcp-owner', 'Revoked key', 'read', new Date().toISOString()).run()
    const revoked = await worker.fetch(`${host}/mcp`, { method: 'POST', headers: { 'X-API-Key': revokedKey }, body: '{}' })
    expect(revoked.status).toBe(401)
  })

  test('returns tool-level validation errors without exposing server internals', async () => {
    const client = await mcpClient({ Authorization: `Bearer ${apiKey}` })
    try {
      const result = await client.callTool({ name: 'get_income_statement', arguments: { start_date: '2026-02-30', end_date: '2026-03-01' } })
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain('valid date')
      expect(JSON.stringify(result.content)).not.toContain('SQL')
    } finally {
      await client.close()
    }
  })
})

test('handles transaction writes, retry, account moves and batch validation over MCP',async()=>{
  const client=await mcpClient({'Authorization':`Bearer ${writeKey}`})
  try {
    const listed=await client.listTools()
    expect(listed.tools.find(({name})=>name==='delete_transaction')?.annotations?.destructiveHint).toBe(true)
    expect(listed.tools.some(({name})=>['sync_accounts','reconcile_account_balance','prepare_delete_transaction'].includes(name))).toBe(false)
    async function call(name:string,args:Record<string,unknown>) {
      const result=await client.callTool({name,arguments:args})
      expect(result.isError,JSON.stringify(result.content)).not.toBe(true)
      return result.structuredContent as {id:string}
    }
    const source=await call('create_account',{name:'MCP Source',type:'depository',request_id:'source'})
    const target=await call('create_account',{name:'MCP Destination',type:'depository',request_id:'target'})
    const input={account_id:source.id,name:'MCP Cashback',date:today(),amount:'1000',classification:'income',request_id:'cashback'}
    const [created,retry]=await Promise.all([call('create_transaction',input),call('create_transaction',input)])
    expect(created.id).toEqual(retry.id)
    const conflicting=await client.callTool({name:'create_transaction',arguments:{...input,amount:'99'}})
    expect(conflicting.isError).toBe(true)
    const changed=await call('update_transaction',{transaction_id:created.id,account_id:target.id,amount:'2000',category_id:'mcp-salary'})
    expect(changed).toMatchObject({transaction_ids:[created.id]})
    const record=await call('get_transaction',{transaction_id:created.id})
    expect(record).toMatchObject({classification:'income',amount:'2000',account:{id:target.id}})
    expect(await call('get_account',{account_id:source.id})).toMatchObject({balance:'0'})
    expect(await call('get_account',{account_id:target.id})).toMatchObject({balance:'2000'})
    const invalid=await client.callTool({name:'update_transaction',arguments:{transaction_ids:[created.id,'unknown'],notes:'Must not be saved'}})
    expect(invalid.isError).toBe(true)
    expect(await call('get_transaction',{transaction_id:created.id})).toMatchObject({notes:null})
    await call('update_transaction',{transaction_ids:[created.id],notes:'Batch note',tag_ids:['mcp-tag-food']})
    await call('delete_transaction',{transaction_id:created.id})
    expect(await call('get_account',{account_id:target.id})).toMatchObject({balance:'0'})
    await call('update_account',{account_id:target.id,active:false})
    expect(await call('get_account',{account_id:target.id})).toMatchObject({active:false})
  } finally {
    await client.close()
  }
},30_000)

test('exposes financial resource workflows through MCP',async()=>{
  const client=await mcpClient({'X-API-Key':writeKey})
  try {
    async function call(name:string,args:Record<string,unknown>={}) {
      const result=await client.callTool({name,arguments:args})
      expect(result.isError,JSON.stringify(result.content)).not.toBe(true)
      return result.structuredContent as {id:string;operation_id:string}
    }
    const source=await call('create_account',{name:'MCP Transfer Source',type:'depository',request_id:'transfer-source',opening_balance:'2000'})
    const target=await call('create_account',{name:'MCP Investment',type:'investment',request_id:'investment'})
    const transfer=await call('create_transfer',{request_id:'investment-transfer',transfer:{method:'new',from_account_id:source.id,
      to_account_id:target.id,date:today(),amount:'900'}})
    expect(await call('list_transfers')).toMatchObject({items:expect.arrayContaining([expect.objectContaining({id:transfer.id})])})
    expect(await call('get_transfer',{transfer_id:transfer.id})).toMatchObject({status:'confirmed',outflow:{account_id:source.id},inflow:{account_id:target.id}})
    await call('update_transfer',{transfer_id:transfer.id,notes:'Contribution'})
    await call('delete_transfer',{transfer_id:transfer.id})
    const category=await call('create_category',{name:'MCP Research',classification:'expense',request_id:'research-category'})
    const month=today().slice(0,7)
    await call('update_budget',{month,categories:[{category_id:category.id,amount:'600'}]})
    expect(await call('get_budget',{month})).toMatchObject({categories:expect.arrayContaining([expect.objectContaining({id:category.id,amount:'600'})])})
    const rule=await call('create_rule',{name:'Research rule',request_id:'research-rule',
      conditions:[{operator:'and',conditions:[{field:'name',operator:'contains',value:'Coffee'}]}],
      actions:[{kind:'category',value:category.id}]})
    expect(await call('preview_rule',{rule_id:rule.id})).toMatchObject({count:expect.any(Number)})
    const applied=await call('apply_rule',{rule_id:rule.id,request_id:'research-apply'})
    expect(await call('get_operation_status',{operation_id:applied.operation_id})).toMatchObject({operation:{kind:'rule'}})
    const security=await call('create_security',{name:'MCP Security',ticker:'MCP',currency:'VND',request_id:'mcp-security'})
    await call('update_security_price',{security_id:security.id,date:today(),currency:'VND',price:'250'})
    await call('update_exchange_rate',{from_currency:'EUR',to_currency:'VND',date:today(),rate:'30000'})
    expect(await call('get_exchange_rate',{from_currency:'EUR',to_currency:'VND',date:today()})).toMatchObject({quote:{rate:'30000'}})
    const trade=await call('create_trade',{account_id:target.id,date:today(),side:'buy',quantity:'2',price:'250',
      security_id:security.id,request_id:'mcp-trade'})
    expect(await call('get_trade',{trade_id:trade.id})).toMatchObject({quantity:'2',amount:'500'})
    await call('update_trade',{trade_id:trade.id,quantity:'3'})
    expect(await call('get_trade',{trade_id:trade.id})).toMatchObject({quantity:'3',amount:'750'})
    expect(await call('list_holdings',{account_id:target.id})).toMatchObject({items:[expect.objectContaining({id:security.id,quantity:'3'})]})
    const valuation=await call('create_valuation',{account_id:source.id,date:today(),amount:'1300',request_id:'mcp-valuation'})
    await call('update_valuation',{valuation_id:valuation.id,amount:'1400'})
    expect(await call('get_valuation',{valuation_id:valuation.id})).toMatchObject({amount:'1400'})
    await call('delete_valuation',{valuation_id:valuation.id})
    await call('delete_trade',{trade_id:trade.id})
  } finally {
    await client.close()
  }
},30_000)

test('rejects revoked write keys and direct edits using IDs from another household',async()=>{
  const client=await mcpClient({'X-API-Key':writeKey})
  try {
    const foreign=await saveAccount(env.DB,{name:'Other household account',type:'depository',currency:'VND'})
    const foreignEntry=await saveTransaction(env.DB,{name:'Other household transaction',account_id:foreign,date:today(),amount:'50'})
    const entry=await first<{transaction_id:string}>(env.DB,'SELECT transaction_id FROM entries WHERE id=?',foreignEntry)
    await sql(env.DB,"UPDATE accounts SET family_id='outside-household' WHERE id=?",foreign).run()
    const update=await client.callTool({name:'update_transaction',arguments:{transaction_id:entry!.transaction_id,notes:'Denied'}})
    expect(update.isError).toBe(true)
    const deletion=await client.callTool({name:'delete_transaction',arguments:{transaction_id:entry!.transaction_id}})
    expect(deletion.isError).toBe(true)
    expect(await first(env.DB,'SELECT notes FROM entries WHERE id=?',foreignEntry)).toMatchObject({notes:null})
    await sql(env.DB,"UPDATE api_keys SET revoked_at=datetime('now') WHERE id='mcp-writer-key'").run()
    try {
      const response=await worker.fetch(new Request(`${host}/mcp`,{headers:{'X-API-Key':writeKey}}))
      expect(response.status).toBe(401)
    } finally {
      await sql(env.DB,"UPDATE api_keys SET revoked_at=NULL WHERE id='mcp-writer-key'").run()
    }
  } finally {
    await client.close()
  }
})
