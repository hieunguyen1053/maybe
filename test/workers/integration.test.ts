/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations, createExecutionContext, createMessageBatch, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { digest } from '../../app/controllers/concerns/authentication'
import { Secret, TOTP } from 'otpauth'
import { first, minimumEntryDate, rows, sql, today, touchLedger } from '../../app/models/application_record'
import { monthlyObservationDates, periodDays, shiftDate } from '../../app/models/period'
import { appendDraft, createDraft, getImport, importDate, importMapKey, inspectImportRows, processJob, revertImport, runRule, submitImport } from '../../app/jobs/application_job'
import { ruleStep } from '../../app/jobs/rule_job'
import { familyExportMessage, processFamilyExport } from '../../app/jobs/family_data_export_job'
import { budgetEstimates, budgetParam, categoryBudgetEstimates, oldestBudgetMonth, shiftBudgetMonth, uncategorizedBudgetCategoryId } from '../../app/models/budget'
import { familyMerchantColors } from '../../app/models/category'
import { unzipSync, strFromU8 } from 'fflate'
import { formatMoney, Money } from '../../lib/money'
import { buildFamilyArchive } from '../../app/models/family/data_exporter'
import type { SankeyData } from '../../app/models/income_statement/cashflow_sankey'
import { insertEntry, queryEntries, saveAccount, saveBudget, saveBudgetCategory, saveLabel, saveSecurity, saveTrade, saveTransaction, saveTransfer, saveValuation } from '../../app/models/ledger'
import { holdingAverageCosts, holdingTrend, holdingWeight } from '../../app/models/holding'
import { autoMatchTransfer } from '../../app/models/transfer/matcher'
import { actionsFor, findRule, groupsFor, saveRule, type Rule } from '../../app/models/rule'
import type { Bindings } from '../../config/worker_types'
import worker from '../../config/routes'
import railsServiceWorker from '../../app/views/pwa/service-worker-source.txt?raw'

const env = workerEnv as unknown as Bindings & { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }
const host = 'http://ifinance.test'
const app = (workerExports as unknown as { default: Fetcher }).default
const web = (path: string, cookie?: string) => app.fetch(host + path, {
  redirect: 'manual', headers: cookie ? { Cookie: cookie } : {},
})
const form = (path: string, fields: Record<string, string>, cookie?: string) => app.fetch(host + path, {
  method: 'POST', redirect: 'manual',
  headers: { Origin: host, ...(cookie ? { Cookie: cookie } : {}) },
  body: new URLSearchParams(fields),
})
const json = (path: string, body: unknown, headers: Record<string, string> = {}) => app.fetch(host + path, {
  method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', Origin: host, ...headers }, body: JSON.stringify(body),
})
async function cookie(email: string, password: string) {
  const result = await form('/sessions', { email, password })
  expect(result.status).toBe(303)
  return result.headers.get('set-cookie')!.split(';')[0]
}
async function finishOnboarding(session:string) {
  expect((await form('/onboarding',{name:'Test member',family_name:'Test household'},session)).status).toBe(303)
  expect((await form('/onboarding/preferences',{date_format:'%m-%d-%Y',theme:'system',default_period:'last_30_days'},session)).status).toBe(303)
  expect((await form('/onboarding/goals',{goals:'cashflow'},session)).status).toBe(303)
}

let owner: string
const device = { device_id: 'local-phone', device_name: 'Phone', device_type: 'android', os_version: '15', app_version: '1.0' }

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
  const hash = await env.COMPUTE.getByName('passwords').hash('test-password')
  await sql(env.DB, "INSERT INTO users(id,email,name,password_hash,role,onboarded_at) VALUES ('owner','owner@test.local','Chủ nhà',?,'owner',?)", hash, new Date().toISOString()).run()
  owner = await cookie('owner@test.local', 'test-password')
}, 20_000)

describe('iFinance in the Workers runtime', () => {
  test('serves the Rails PWA service worker source',async()=>{
    const response=await app.fetch(host+'/service-worker')
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('text/javascript')
    expect(await response.text()).toBe(railsServiceWorker)
  })

  test('keeps public registration, invitations, email confirmation and in-app chat out of the Worker routes',async()=>{
    const excluded:[string,string][]=[
      ['GET','/registration/new'],['POST','/registration'],
      ['GET','/invitations/new'],['GET','/invite_codes'],['GET','/email_confirmation/new'],
      ['GET','/chats'],['POST','/chats'],['POST','/api/v1/auth/signup'],['GET','/api/v1/chats'],['POST','/api/v1/chats'],
    ]
    for(const [method,path] of excluded) {
      const response=await app.fetch(host+path,{method,redirect:'manual',headers:{Origin:host,Cookie:owner}})
      expect(response.status,`${method} ${path}`).toBe(404)
    }
    const signIn=await web('/sessions/new')
    expect(await signIn.text()).not.toMatch(/href=["'][^"']*(?:registration|signup|invite)/i)
  })

  test('sends committed ledger revisions to authenticated tabs and disconnects revoked sessions', async () => {
    const db = env.DB
    const secondSession = await cookie('owner@test.local','test-password')
    const secondDigest = await digest(secondSession.slice(secondSession.indexOf('=')+1))
    const queuedAccount = await saveAccount(db,{name:'Queued ledger update',type:'depository',currency:'VND'})
    const jobId = crypto.randomUUID()
    const sockets: WebSocket[] = []
    let account: string|undefined
    const revision = async () => (await first<{revision:number}>(db,'SELECT revision FROM ledger_revision WHERE id=1'))!.revision
    const upgrade = (session?:string,origin=host)=>app.fetch(host+'/ledger_updates',{redirect:'manual',headers:{
      Origin:origin,Upgrade:'websocket',...(session?{Cookie:session}:{}),
    }})
    async function openSocket(session:string) {
      const response = await upgrade(session)
      expect(response.status).toBe(101)
      const socket = response.webSocket!
      const received: number[] = []
      const closed: number[] = []
      sockets.push(socket)
      socket.addEventListener('message',(event)=>{ received.push(Number(event.data)) })
      socket.addEventListener('close',(event)=>{ closed.push(event.code) })
      socket.accept()
      return {received,closed}
    }

    try {
      expect((await upgrade()).status).toBe(303)
      expect((await upgrade(owner,'https://other.test')).status).toBe(403)
      const initial = await revision()
      const tab1 = await openSocket(owner)
      const tab2 = await openSocket(secondSession)
      await expect.poll(()=>tab1.received).toContain(initial)
      await expect.poll(()=>tab2.received).toContain(initial)
      const dashboard = await web('/',owner)
      expect(await dashboard.text()).toContain(`data-ledger-updates-revision-value="${initial}"`)

      const created = await form('/depositories',{'account[name]':'Multi-tab ledger update','account[balance]':'3000','account[currency]':'VND'},owner)
      expect(created.status).toBe(303)
      account = created.headers.get('Location')!.split('?')[0].split('/').pop()!
      const afterWrite = await revision()
      expect(afterWrite).toBeGreaterThan(initial)
      await expect.poll(()=>tab1.received).toContain(afterWrite)
      await expect.poll(()=>tab2.received).toContain(afterWrite)

      await sql(db,'DELETE FROM sessions WHERE digest=?',secondDigest).run()
      await db.batch([
        sql(db,"UPDATE accounts SET deletion_status='pending_deletion',status='pending_deletion' WHERE id=?",queuedAccount),
        sql(db,"INSERT INTO jobs(id,kind,ref) VALUES (?,'account_delete',?)",jobId,queuedAccount),
      ])
      const batch = createMessageBatch('ifinance-jobs',[{id:'message',timestamp:new Date(),attempts:1,body:{id:jobId}}])
      const context = createExecutionContext()
      await worker.queue(batch,env,context)
      await waitOnExecutionContext(context)
      const afterJob = await revision()
      expect(afterJob).toBeGreaterThan(afterWrite)
      expect(await first(db,'SELECT id FROM accounts WHERE id=?',queuedAccount)).toBeNull()
      await expect.poll(()=>tab1.received).toContain(afterJob)
      await expect.poll(()=>tab2.closed).toContain(4001)
      expect(tab2.received).not.toContain(afterJob)
    } finally {
      for (const connection of sockets) if (connection.readyState===WebSocket.OPEN) connection.close(1000)
      await db.batch([
        sql(db,'DELETE FROM sessions WHERE digest=?',secondDigest),
        sql(db,'DELETE FROM accounts WHERE id IN (?,?)',queuedAccount,account??''),
        sql(db,'DELETE FROM jobs WHERE id=?',jobId),touchLedger(db),
      ])
    }
  })

  test('revalidates the private account and group sparklines and refreshes their trends after data changes', async () => {
    const db = env.DB
    const preferences = (await first<{currency:string}>(db,'SELECT currency FROM family_preferences WHERE id=1'))!
    const account = await saveAccount(db,{name:'Sparkline cache fixture',type:'depository',currency:'VND',opening_balance:'100'})
    const accountPath = `/accounts/${account}/sparkline`
    const groupPath = '/accountable_sparklines/depository'
    const fetchChart = (path:string,headers:Record<string,string>={})=>app.fetch(host+path,{headers:{Cookie:owner,...headers}})

    try {
      const firstAccount = await fetchChart(accountPath)
      const firstGroup = await fetchChart(groupPath)
      expect(firstAccount.status).toBe(200)
      expect(firstGroup.status).toBe(200)
      expect(await firstAccount.text()).toContain(`id="sparkline_chart_account_${account}"`)
      const groupHtml = await firstGroup.text()
      expect(groupHtml).toContain('id="depository_sparkline"')
      expect(groupHtml).toContain('id="sparkline_chart_depository"')
      expect(groupHtml).toContain('data-time-series-chart-stroke-width-value="1"')
      expect(groupHtml).toContain('>0.0%</p>')
      const accountTag = firstAccount.headers.get('etag')!
      const groupTag = firstGroup.headers.get('etag')!
      const modified = firstAccount.headers.get('last-modified')!
      expect(accountTag).toMatch(/^W\/"[0-9a-f]+"$/)
      expect(groupTag).not.toBe(accountTag)
      expect(Date.parse(modified)).toBeGreaterThan(0)
      expect(firstAccount.headers.get('cache-control')).toContain('private')
      expect(firstAccount.headers.get('vary')).toContain('Cookie')

      for (const [path,tag] of [[accountPath,accountTag],[groupPath,groupTag]]) {
        const cached = await fetchChart(path,{'If-None-Match':`"unrelated", ${tag}`,'If-Modified-Since':modified})
        expect(cached.status).toBe(304)
        expect(cached.headers.get('etag')).toBe(tag)
        expect(cached.headers.get('last-modified')).toBe(modified)
        expect(await cached.text()).toBe('')
      }
      expect((await fetchChart(accountPath,{'If-Modified-Since':modified})).status).toBe(304)
      const oldDate = new Date(0).toUTCString()
      expect((await fetchChart(accountPath,{'If-None-Match':accountTag,'If-Modified-Since':oldDate})).status).toBe(304)
      expect((await fetchChart(accountPath,{'If-None-Match':`"unrelated", ${accountTag}`,'If-Modified-Since':oldDate})).status).toBe(200)
      expect((await fetchChart('/accountable_sparklines/depositories',{'If-None-Match':groupTag})).status).toBe(304)
      expect((await fetchChart('/accountable_sparklines/unknown',{'If-None-Match':'*'})).status).toBe(404)
      expect((await app.fetch(host+accountPath,{redirect:'manual',headers:{'If-None-Match':accountTag}})).status).toBe(303)

      await saveTransaction(db,{name:'Sparkline income',account_id:account,date:today(),amount:'-25',currency:'VND'})
      const freshAccount = await fetchChart(accountPath,{'If-None-Match':accountTag})
      expect(freshAccount.status).toBe(200)
      expect(freshAccount.headers.get('etag')).not.toBe(accountTag)
      expect(await freshAccount.text()).toContain('>25.0%</p>')
      const freshGroup = await fetchChart(groupPath,{'If-None-Match':groupTag})
      expect(freshGroup.status).toBe(200)
      expect(freshGroup.headers.get('etag')).not.toBe(groupTag)

      const nextCurrency = preferences.currency === 'EUR' ? 'USD' : 'EUR'
      await sql(db,'UPDATE family_preferences SET currency=? WHERE id=1',nextCurrency).run()
      const converted = await fetchChart(groupPath,{'If-None-Match':freshGroup.headers.get('etag')!})
      expect(converted.status).toBe(200)
      expect(converted.headers.get('etag')).not.toBe(freshGroup.headers.get('etag'))
      expect(await converted.text()).toContain(`&quot;currency&quot;:&quot;${nextCurrency}&quot;`)
    } finally {
      await db.batch([sql(db,'UPDATE family_preferences SET currency=? WHERE id=1',preferences.currency),
        sql(db,'DELETE FROM accounts WHERE id=?',account),touchLedger(db)])
    }
  })

  test('uses the start of the current chart day when the ledger was last written earlier', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'Idle sparkline',type:'crypto',currency:'VND',opening_balance:'100'})
    try {
      const old = new Date(Date.now()-48*60*60*1000)
      await sql(db,'UPDATE ledger_revision SET updated_at=? WHERE id=1',old.toISOString()).run()
      const path = host+`/accounts/${account}/sparkline`
      const chart = await app.fetch(path,{headers:{Cookie:owner,'If-Modified-Since':old.toUTCString()}})
      expect(chart.status).toBe(200)
      const modified = chart.headers.get('last-modified')!
      expect(Date.parse(modified)).toBeGreaterThan(old.getTime())
      expect(Date.parse(modified)).toBeLessThanOrEqual(Date.now())
      expect((await app.fetch(path,{headers:{Cookie:owner,'If-Modified-Since':modified}})).status).toBe(304)
    } finally {
      await db.batch([sql(db,'DELETE FROM accounts WHERE id=?',account),touchLedger(db)])
    }
  })

  test('accepts manual VND transaction amounts in one-dong increments', async () => {
    const db = env.DB
    const account = await saveAccount(db, { name:'VND amount test', type:'depository', currency:'VND' })
    const name = 'Internet bill amount test'

    try {
      const currency = await web('/currencies/VND.json', owner)
      expect(currency.status).toBe(200)
      expect(await currency.json()).toMatchObject({ iso_code:'VND', default_precision:0, smallest_denomination:100, step:1 })

      const newTransaction = await web(`/transactions/new?account_id=${account}`, owner)
      expect(newTransaction.status).toBe(200)
      expect(await newTransaction.text()).toMatch(/<input[^>]*name="entry\[amount\]"[^>]*type="number"[^>]*step="1"(?:\s|>)/)

      const created = await form('/transactions', {
        'entry[account_id]':account, 'entry[name]':name, 'entry[date]':today(),
        'entry[amount]':'218950', 'entry[currency]':'VND', 'entry[nature]':'outflow',
      }, owner)
      expect(created.status).toBe(303)
      const entry = await first<{ id: string; amount: string }>(db, 'SELECT id, amount FROM entries WHERE account_id=? AND name=?', account, name)
      expect(entry?.amount).toBe('218950')

      const detail = await web(`/transactions/${entry!.id}`, owner)
      expect(detail.status).toBe(200)
      expect(await detail.text()).toMatch(/<input[^>]*name="entry\[amount\]"[^>]*value="218950"[^>]*min="0"[^>]*step="1"(?:\s|>)/)
      expect((await form(`/transactions/${entry!.id}`, { _method:'patch', amount:'218999', currency:'VND' }, owner)).status).toBe(303)
      expect(await first(db, 'SELECT amount FROM entries WHERE id=?', entry!.id)).toEqual({ amount:'218999' })
    } finally {
      await sql(db, 'DELETE FROM accounts WHERE id=?', account).run()
      await touchLedger(db)
    }
  })

  test('uses the Rails presence validation message for a blank transaction name',async()=>{
    const account=await saveAccount(env.DB,{name:'Blank transaction name',type:'depository',currency:'VND'})
    try {
      const response=await form('/transactions',{'entry[account_id]':account,'entry[name]':'   ',
        'entry[date]':today(),'entry[amount]':'1200','entry[currency]':'VND','entry[nature]':'outflow'},owner)
      expect(response.status).toBe(422)
      const blankNameMarkup=await response.text()
      expect(blankNameMarkup.replaceAll('&#39;',"'")).toContain("Name can't be blank")

      const missingDate=await form('/transactions',{'entry[account_id]':account,'entry[name]':'Missing date',
        'entry[amount]':'1200','entry[currency]':'VND','entry[nature]':'outflow'},owner)
      expect(missingDate.status).toBe(422)
      expect((await missingDate.text()).replaceAll('&#39;',"'")).toContain("Date can't be blank")

      const missingAmount=await form('/transactions',{'entry[account_id]':account,'entry[name]':'Missing amount',
        'entry[date]':today(),'entry[currency]':'VND','entry[nature]':'outflow'},owner)
      expect(missingAmount.status).toBe(422)
      expect((await missingAmount.text()).replaceAll('&#39;',"'")).toContain("Amount can't be blank")
    } finally {
      await sql(env.DB,'DELETE FROM accounts WHERE id=?',account).run()
      await touchLedger(env.DB)
    }
  })

  test('changes a transaction account in place and refreshes both balances and Activity', async () => {
    const db = env.DB
    const compute = env.COMPUTE.getByName('report')
    const day = today()
    const source = await saveAccount(db, { name:'Source wallet', type:'depository', currency:'VND' })
    const destination = await saveAccount(db, { name:'Destination wallet', type:'depository', currency:'VND', opening_balance:'200000' })
    const category = await saveLabel(db, 'categories', { name:'Account change expense', classification:'expense' })
    const merchant = await saveLabel(db, 'merchants', { name:'Account change merchant' })
    const tag = await saveLabel(db, 'tags', { name:'Account change tag' })
    const name = 'Account change grocery payment'
    const amount = '137563'
    const search = 'tab=activity&per_page=10&q%5Bsearch%5D=Account+change+grocery'
    const activity = `/accounts/${source}?${search}`

    try {
      const entry = await saveTransaction(db, { account_id:source, name, currency:'VND', amount, date:day,
        category_id:category, merchant_id:merchant, tag_ids:[tag], transaction_kind:'one_time', excluded:true })
      await sql(db, 'UPDATE entries SET notes=? WHERE id=?', '  Keep original spacing  ', entry).run()
      await saveTransaction(db, { account_id:source, name:'Same amount inflow', currency:'VND', amount:`-${amount}`, date:day })
      const original = await first<Record<string, unknown>>(db, 'SELECT * FROM entries WHERE id=?', entry)
      const before = await compute.report()
      expect(before.accounts.find(({ id }) => id === source)?.balance).toBe('0')
      expect(before.accounts.find(({ id }) => id === destination)?.balance).toBe('200000')

      const path = `/transactions/${entry}`
      const drawer = await app.fetch(host + path, { headers:{ Cookie:owner, 'Turbo-Frame':'drawer' } })
      expect(await drawer.text()).toMatch(new RegExp(`href="${path}/account/edit"[^>]*data-turbo-frame="modal">Change account</a>`))
      const modal = await app.fetch(host + `${path}/account/edit`, { headers:{ Cookie:owner, 'Turbo-Frame':'modal' } })
      expect(modal.status).toBe(200)
      const modalMarkup = await modal.text()
      expect(modalMarkup).toContain('<turbo-frame id="modal">')
      expect(modalMarkup).toContain('Current account · Source wallet')
      expect(modalMarkup).toContain(`name="current_account_id" value="${source}"`)
      expect(modalMarkup).toContain(`<option value="${destination}">Destination wallet · VND</option>`)

      const moved = await app.fetch(host + `${path}/account`, { method:'POST', redirect:'manual',
        headers:{ Cookie:owner, Origin:host, Referer:host + activity, Accept:'text/vnd.turbo-stream.html, text/html' },
        body:new URLSearchParams({ current_account_id:source, account_id:destination }) })
      expect(moved.status).toBe(303)
      expect(moved.headers.get('Location')).toBe(`${activity}&notice=Transaction+moved+to+Destination+wallet`)
      expect(await first(db, 'SELECT * FROM entries WHERE id=?', entry)).toEqual({ ...original,
        account_id:destination, updated_at:expect.any(String) })
      expect(await rows(db, 'SELECT tag_id FROM entry_tags WHERE entry_id=?', entry)).toEqual([{ tag_id:tag }])

      const row = `id="entry_${entry}"`
      const sourceActivity = await (await web(moved.headers.get('Location')!, owner)).text()
      expect(sourceActivity).toContain('Transaction moved to Destination wallet')
      expect(sourceActivity).not.toContain(row)
      const destinationActivity = await (await web(`/accounts/${destination}?${search}`, owner)).text()
      expect(destinationActivity.split(row)).toHaveLength(2)
      const after = await compute.report()
      expect(after.accounts.find(({ id }) => id === source)?.balance).toBe(amount)
      expect(after.accounts.find(({ id }) => id === destination)?.balance).toBe('62437')
    } finally {
      await db.batch([sql(db, 'DELETE FROM accounts WHERE id IN (?,?)', source, destination),
        sql(db, 'DELETE FROM categories WHERE id=?', category), sql(db, 'DELETE FROM merchants WHERE id=?', merchant),
        sql(db, 'DELETE FROM tags WHERE id=?', tag), touchLedger(db)])
    }
  })

  test('rejects ineligible or stale transaction account changes and protects linked transfers', async () => {
    const db = env.DB
    const addAccount = (name: string, currency = 'VND') => saveAccount(db, { name, type:'depository', currency })
    const source = await addAccount('Account change original')
    const firstTarget = await addAccount('Account change first target')
    const secondTarget = await addAccount('Account change second target')
    const foreignCurrency = await addAccount('Account change foreign currency', 'USD')
    const disabled = await addAccount('Account change disabled')
    const otherHousehold = await addAccount('Account change other household')
    const day = today()
    const stream = 'text/vnd.turbo-stream.html'

    try {
      const otherEntry = await saveTransaction(db, { account_id:otherHousehold, name:'Account change outside household', amount:'50', date:day })
      await db.batch([
        sql(db, "UPDATE accounts SET status='disabled',active=0 WHERE id=?", disabled),
        sql(db, "UPDATE accounts SET family_id='another-family' WHERE id=?", otherHousehold),
      ])
      const entry = await saveTransaction(db, { account_id:source, name:'Account change validations', currency:'VND', amount:'43493', date:day })
      const path = `/transactions/${entry}/account`
      const modal = await app.fetch(host + `${path}/edit`, { headers:{ Cookie:owner, 'Turbo-Frame':'modal' } })
      const markup = await modal.text()
      const submit = (account_id: string) => app.fetch(host + path, { method:'POST', redirect:'manual',
        headers:{ Cookie:owner, Origin:host, Accept:`${stream}, text/html` },
        body:new URLSearchParams({ current_account_id:source, account_id }) })
      const revision = (await first<{ revision:number }>(db, 'SELECT revision FROM ledger_revision WHERE id=1'))!.revision

      for (const unavailable of [source, foreignCurrency, disabled, otherHousehold]) {
        expect(markup).not.toContain(`<option value="${unavailable}"`)
        const rejected = await submit(unavailable)
        expect(rejected.status).toBe(422)
        expect(rejected.headers.get('Content-Type')).toContain(stream)
        expect(await rejected.text()).toContain('Choose another active VND account.')
      }
      expect((await web(`/transactions/${otherEntry}/account/edit`, owner)).status).toBe(404)
      expect((await form(`/transactions/${otherEntry}/account`, { current_account_id:otherHousehold, account_id:firstTarget }, owner)).status).toBe(404)
      expect((await form(`/transactions/${entry}`, { _method:'patch', account_id:firstTarget }, owner)).status).toBe(422)
      expect(await first(db, 'SELECT account_id FROM entries WHERE id=?', entry)).toEqual({ account_id:source })
      expect(await first(db, 'SELECT revision FROM ledger_revision WHERE id=1')).toEqual({ revision })

      const attempts = await Promise.all([submit(firstTarget), submit(secondTarget)])
      expect(attempts.map(({ status }) => status).sort()).toEqual([303, 409])
      const movedTo = attempts[0].status === 303 ? firstTarget : secondTarget
      const stale = attempts.find(({ status }) => status === 409)!
      const staleMarkup = await stale.text()
      expect(staleMarkup).toContain('action="replace" target="modal"')
      expect(staleMarkup).toContain(`name="current_account_id" value="${movedTo}"`)
      expect(await first(db, 'SELECT account_id FROM entries WHERE id=?', entry)).toEqual({ account_id:movedTo })
      expect(await first(db, 'SELECT revision FROM ledger_revision WHERE id=1')).toEqual({ revision:revision + 1 })

      const transfer = await saveTransfer(db, { from_account_id:source, to_account_id:firstTarget, amount:'69154', date:day })
      const leg = (await first<{ outflow_entry_id: string }>(db, 'SELECT outflow_entry_id FROM transfers WHERE id=?', transfer))!.outflow_entry_id
      const linked = await form(`/transactions/${leg}/account`, { current_account_id:source, account_id:secondTarget }, owner)
      expect(linked.status).toBe(409)
      expect(await linked.text()).toContain('Use Change accounts on the transfer.')
      expect(await first(db, 'SELECT account_id,transfer_id FROM entries WHERE id=?', leg)).toEqual({ account_id:source, transfer_id:transfer })
    } finally {
      await db.batch([sql(db, 'DELETE FROM transfers WHERE outflow_entry_id IN (SELECT id FROM entries WHERE account_id=?)', source),
        sql(db, 'DELETE FROM accounts WHERE id IN (?,?,?,?,?,?)', source, firstTarget, secondTarget, foreignCurrency, disabled, otherHousehold),
        touchLedger(db)])
    }
  })

  test('paginates account Activity and serves its search frame and entry drawers', async () => {
    const db = env.DB
    const day = today()
    const account = await saveAccount(db, { name:'Activity paging account', type:'investment', currency:'VND' })
    const foreign = await saveAccount(db, { name:'Other activity account', type:'depository', currency:'VND' })
    await saveSecurity(db, { name:'Activity test security', ticker:'ACTPAGE', currency:'VND' })
    const security = (await first<{ id: string }>(db, "SELECT id FROM securities WHERE ticker='ACTPAGE'"))!.id
    const merchant=await saveLabel(db,'merchants',{name:'Activity logo merchant'})
    const merchantLogo='https://example.com/activity-merchant.png'
    await sql(db,'UPDATE merchants SET logo_url=? WHERE id=?',merchantLogo,merchant).run()
    const frame = `entries_account_${account}`
    const path = `/accounts/${account}`
    const text = 'Activity 100%_'
    const params = new URLSearchParams({ 'q[search]':text, period:'last_7_days', chart_view:'cash_balance', tab:'activity', per_page:'2' })

    try {
      const deposit = await saveTransaction(db, { account_id:account, name:`${text} deposit`, currency:'VND', amount:'-50', date:day,
        merchant_id:merchant,transaction_kind:'one_time' })
      await saveValuation(db, { account_id:account, name:`${text} balance`, amount:'300', date:day })
      await saveTrade(db, { account_id:account, name:`${text} purchase`, security_id:security, currency:'VND', price:'25', quantity:'2', side:'buy', date:shiftDate(day,-1) })
      await saveTransaction(db, { account_id:foreign, name:`${text} unrelated account`, currency:'VND', amount:'10', date:day })
      await saveTransaction(db, { account_id:account, name:'Activity 100XA decoy', currency:'VND', amount:'10', date:day })
      const valuation = (await first<{ id: string }>(db, "SELECT id FROM entries WHERE account_id=? AND kind='valuation' AND date=?", account, day))!.id
      const trade = (await first<{ id: string }>(db, "SELECT id FROM entries WHERE account_id=? AND kind='trade'", account))!.id

      const firstPage = await web(`${path}?${params}&account_id=${foreign}&type=expense&search=ignored`, owner)
      expect(firstPage.status).toBe(200)
      const markup = await firstPage.text()
      expect(markup).toContain(`<turbo-frame id="${frame}">`)
      expect(markup).toContain('Delete Entry?')
      expect(markup).toContain('aria-label="Rows per page"')
      expect(markup).toContain(`href="/valuations/${valuation}" data-turbo-frame="drawer"`)
      expect(markup).toContain(`href="/transactions/${deposit}" data-turbo-frame="drawer"`)
      expect(markup).toContain(`src="${merchantLogo}"`)
      expect(markup).toContain('One-time income (excluded from averages)')
      expect(markup).toContain(`href="/accounts/${account}?tab=transactions"`)
      expect(markup.indexOf(`id="entry_${valuation}"`)).toBeLessThan(markup.indexOf(`id="entry_${deposit}"`))
      expect(markup).not.toContain('unrelated account')
      expect(markup).not.toContain('Activity 100XA decoy')
      expect(markup).not.toContain(`id="entry_${trade}"`)

      const transactionsPage=await web(`/transactions?q[search]=${encodeURIComponent(`${text} deposit`)}`,owner)
      expect(transactionsPage.status).toBe(200)
      const transactionMarkup=await transactionsPage.text()
      expect(transactionMarkup).toContain(`src="${merchantLogo}"`)
      expect(transactionMarkup).toContain('One-time income (excluded from averages)')
      expect(transactionMarkup).toContain(`href="/accounts/${account}?tab=transactions"`)
      expect(transactionMarkup).toContain('data-turbo-confirm="true"')

      const next = markup.match(/href="([^"]+)" aria-label="Next"/)?.[1]
      expect(next).toBeDefined()
      const nextPath = new URL(next!.replaceAll('&amp;', '&'), host)
      for (const key of ['q[search]', 'period', 'chart_view', 'tab', 'per_page']) expect(nextPath.searchParams.get(key)).toBe(params.get(key))
      expect(nextPath.searchParams.get('page')).toBe('2')
      const second = await app.fetch(nextPath.toString(), { headers:{ Cookie:owner, 'Turbo-Frame':frame } })
      expect(second.status).toBe(200)
      const secondMarkup = await second.text()
      expect(secondMarkup).toContain(`href="/trades/${trade}" data-turbo-frame="drawer"`)
      expect(secondMarkup).not.toContain('<!doctype html>')
      expect(secondMarkup).not.toContain('id="lineChart"')

      nextPath.searchParams.set('page', '9999999')
      const overflow = await app.fetch(nextPath.toString(), { headers:{ Cookie:owner, 'Turbo-Frame':frame } })
      const lastPage = await overflow.text()
      expect(overflow.status).toBe(200)
      expect(lastPage).toContain(`id="entry_${trade}"`)
      expect(lastPage).not.toContain('aria-label="Next"')

      const opened = await app.fetch(host + `/valuations/${valuation}`, { headers:{ Cookie:owner, 'Turbo-Frame':'drawer' } })
      expect(opened.status).toBe(200)
      const drawer = await opened.text()
      expect(drawer).toContain('<turbo-frame id="drawer">')
      expect(drawer).toContain(`action="/valuations/${valuation}/confirm_update" data-turbo-frame="modal"`)
      const modal = await app.fetch(host + `/valuations/${valuation}/confirm_update`, { method:'POST', headers:{ Cookie:owner, Origin:host, 'Turbo-Frame':'modal' },
        body:new URLSearchParams({ 'entry[date]':day, 'entry[amount]':'350' }) })
      expect(modal.status).toBe(200)
      expect(await modal.text()).toContain('<turbo-frame id="modal">')
    } finally {
      await db.batch([
        sql(db, 'DELETE FROM accounts WHERE id IN (?,?)', account, foreign),
        sql(db, 'DELETE FROM merchants WHERE id=?',merchant),
        sql(db, 'DELETE FROM securities WHERE id=?', security), touchLedger(db),
      ])
    }
  })

  test('restores transaction filters and pagination only in the session that set them', async () => {
    const db = env.DB
    const session = await cookie('owner@test.local', 'test-password')
    const otherSession = await cookie('owner@test.local', 'test-password')
    const account = await saveAccount(db, { name:'Remembered view account', currency:'VND', type:'depository' })
    const day = today()
    const filters = new URLSearchParams([['q[search]', 'Remembered view'], ['q[types][]', 'expense'], ['q[types][]', 'income']])
    const location = (response: Response) => {
      expect(response.status).toBe(303)
      return new URL(response.headers.get('location')!, host)
    }

    try {
      for (let index = 0; index < 3; index++) {
        await saveTransaction(db, { name:`Remembered view expense ${index}`, amount:'10', date:shiftDate(day, -index),
          account_id:account, currency:'VND' })
      }
      expect((await web(`/transactions?${filters}`, session)).status).toBe(200)
      const defaults = location(await web('/transactions', session)).searchParams
      expect(defaults.get('page')).toBe('1')
      expect(defaults.get('per_page')).toBe('50')

      const paged = new URLSearchParams(filters)
      paged.set('page', '2')
      paged.set('per_page', '2')
      paged.set('q[amount_operator]', 'equal')
      paged.set('q[unknown_filter]', 'ignored')
      const second = await web(`/transactions?${paged}`, session)
      expect(second.status).toBe(200)
      const secondMarkup = await second.text()
      expect(secondMarkup).toContain('Remembered view expense 2')
      expect(secondMarkup).toContain('aria-label="Rows per page"')
      expect(secondMarkup).toContain('action="/transactions/clear_filter?')

      const restored = location(await web('/transactions', session)).searchParams
      expect(restored.get('q[search]')).toBe('Remembered view')
      expect(restored.getAll('q[types][]')).toEqual(['expense', 'income'])
      expect(restored.get('page')).toBe('2')
      expect(restored.get('per_page')).toBe('2')
      expect(restored.has('q[amount_operator]')).toBe(false)
      expect(restored.has('q[unknown_filter]')).toBe(false)
      expect((await web('/transactions', otherSession)).status).toBe(200)

      const differentSize = new URLSearchParams(restored)
      differentSize.set('per_page', '10')
      expect((await web(`/transactions?${differentSize}`, session)).status).toBe(200)
      const resized = location(await web('/transactions', session)).searchParams
      expect(resized.get('page')).toBe('2')
      expect(resized.get('per_page')).toBe('10')
      expect(resized.getAll('q[types][]')).toEqual(['expense', 'income'])

      const overflow = new URLSearchParams(restored)
      overflow.set('page', '9999999')
      const lastPage = await web(`/transactions?${overflow}`, session)
      expect(lastPage.status).toBe(200)
      expect(await lastPage.text()).toContain('Remembered view expense 2')

      const removeType = new URLSearchParams(restored)
      removeType.set('param_key', 'types')
      removeType.set('param_value', 'income')
      const updated = location(await form(`/transactions/clear_filter?${removeType}`, { _method:'delete' }, session)).searchParams
      expect(updated.getAll('q[types][]')).toEqual(['expense'])
      expect(updated.get('q[search]')).toBe('Remembered view')
      expect(updated.get('page')).toBe('2')
      expect(updated.get('per_page')).toBe('2')
      expect(updated.has('filter_cleared')).toBe(false)

      updated.set('param_key', 'search')
      const lastFilter = location(await app.fetch(host + `/transactions/clear_filter?${updated}`, {
        method:'DELETE', redirect:'manual', headers:{ Cookie:session, Origin:host },
      })).searchParams
      expect(lastFilter.has('q[search]')).toBe(false)
      lastFilter.set('param_key', 'types')
      lastFilter.set('param_value', 'expense')
      const cleared = location(await form(`/transactions/clear_filter?${lastFilter}`, { _method:'delete' }, session)).searchParams
      expect(cleared.get('filter_cleared')).toBe('1')
      expect(cleared.has('q[types][]')).toBe(false)
      expect(location(await web('/transactions', session)).searchParams.get('per_page')).toBe('2')
      expect((await web('/transactions?clear_filters=true', session)).status).toBe(200)
      expect((await web('/transactions', session)).status).toBe(200)
    } finally {
      await db.batch([sql(db, 'DELETE FROM accounts WHERE id=?', account), touchLedger(db)])
    }
  })

  test('uses the Rails search scope and household rates for the transaction summary', async () => {
    const db = env.DB
    const day = today()
    const previous = (await first<{ currency: string }>(db, 'SELECT currency FROM family_preferences WHERE id=1'))!.currency
    const active = await saveAccount(db, { name:'Transaction summary account', currency:'USD', type:'depository' })
    const disabled = await saveAccount(db, { name:'Disabled summary account', currency:'USD', type:'depository', active:false })
    const prefix = 'Mẫu_100% ASCII_100%'
    const entry = (name: string, amount: string, extra: Record<string, unknown> = {}) =>
      saveTransaction(db, { name:`${prefix} ${name}`, amount, account_id:active, currency:'USD', date:day, ...extra })

    try {
      await sql(db, "UPDATE family_preferences SET currency='USD' WHERE id=1").run()
      expect((await form('/exchange_rates', { from_currency:'EUR', to_currency:'USD', date:day, rate:'1.25' }, owner)).status).toBe(303)
      await entry('income', '-80.4', { currency:'EUR' })
      await entry('one time', '4.51', { transaction_kind:'one_time' })
      await entry('excluded entry', '2.01', { excluded:true })
      await entry('loan payment', '10.02', { currency:'EUR', transaction_kind:'loan_payment' })
      await entry('card payment', '50', { transaction_kind:'cc_payment' })
      await entry('funds movement', '40', { currency:'EUR', transaction_kind:'funds_movement' })
      await entry('hidden expense', '5000', { account_id:disabled })
      await entry('decoy', '700', { name:'MẫuX100Z ASCIIX100Z', notes:prefix })

      const expected = { currency:'USD', income:'101', expenses:'19' }
      for (const search of ['MẪU_100%', 'ascii_100%']) {
        const list = await web(`/transactions?${new URLSearchParams({ 'q[search]':search, per_page:'2', page:'2' })}`, owner)
        expect(list.status).toBe(200)
        const markup = await list.text()
        expect(markup).toContain('id="total-transactions">6</p>')
        expect(markup).toContain('id="total-income">$101.00</p>')
        expect(markup).toContain('id="total-expense">$19.00</p>')
        expect((await queryEntries(db, { search }, {}, false, { web:true })).totals).toEqual(expected)
      }
      const transfersAndIncome = await queryEntries(db, { search:prefix }, { types:['income', 'transfer'] }, false, { web:true })
      expect(transfersAndIncome.pagination.total_count).toBe(4)
      expect(transfersAndIncome.totals).toMatchObject({ income:'101', expenses:'13' })
      const includeDisabled = await queryEntries(db, { search:prefix, active_accounts_only:'0' }, {}, false, { web:true })
      expect(includeDisabled.pagination.total_count).toBe(7)
      expect(includeDisabled.totals.expenses).toBe('5019')
    } finally {
      await db.batch([
        sql(db, 'UPDATE family_preferences SET currency=? WHERE id=1', previous),
        sql(db, 'DELETE FROM accounts WHERE id IN (?,?)', active, disabled),
        sql(db, "DELETE FROM exchange_rates WHERE from_currency='EUR' AND to_currency='USD' AND date=?", day),
        touchLedger(db),
      ])
    }
  })

  test('keeps daily transaction totals in their own currencies and shows one side of each visible transfer', async () => {
    const day = today()
    const from = await saveAccount(env.DB, { name:'Grouped USD source', currency:'USD', type:'depository' })
    const to = await saveAccount(env.DB, { name:'Grouped EUR destination', currency:'EUR', type:'depository' })
    let transfer: string | undefined
    try {
      expect((await form('/exchange_rates', { from_currency:'USD', to_currency:'EUR', date:day, rate:'2' }, owner)).status).toBe(303)
      await saveTransaction(env.DB, { name:'Grouped EUR expense', amount:'3', date:day, account_id:to, currency:'EUR' })
      await saveTransaction(env.DB, { name:'Grouped USD income', amount:'-8', date:day, account_id:from, currency:'USD' })
      transfer = await saveTransfer(env.DB, { amount:'10', date:day, from_account_id:from, to_account_id:to })

      const query = new URLSearchParams([['q[account_ids][]', from], ['q[account_ids][]', to]])
      const list = await web(`/transactions?${query}`, owner)
      expect(list.status).toBe(200)
      const markup = await list.text()
      expect(markup).toContain('id="total-transactions">4</p>')
      expect(markup).toContain('Transfer to Grouped EUR destination')
      expect(markup).not.toContain('Transfer from Grouped USD source')
      const daily = markup.match(new RegExp(`id="entry-group-${day}-totals">([^<]+)`))?.[1]
      expect(daily?.split(' | ').sort()).toEqual([formatMoney('-2', 'USD'), formatMoney('-3', 'EUR')].sort())

      const incoming = await web(`/transactions?${new URLSearchParams([['q[account_ids][]', to]])}`, owner)
      const incomingMarkup = await incoming.text()
      expect(incomingMarkup).toContain('Transfer from Grouped USD source')
      expect(incomingMarkup).toContain(`id="entry-group-${day}-totals">${formatMoney('17', 'EUR')}</div>`)
    } finally {
      await env.DB.batch([
        ...(transfer ? [sql(env.DB, 'DELETE FROM transfers WHERE id=?', transfer)] : []),
        sql(env.DB, 'DELETE FROM accounts WHERE id IN (?,?)', from, to),
        sql(env.DB, "DELETE FROM exchange_rates WHERE from_currency='USD' AND to_currency='EUR' AND date=?", day),
        touchLedger(env.DB),
      ])
    }
  })

  test('shows full daily calendar totals while filtering and paging the selected day', async () => {
    const db = env.DB
    const day = '2024-02-29'
    const earlier = '2024-02-28'
    const previous = (await first<{ currency: string }>(db, 'SELECT currency FROM family_preferences WHERE id=1'))!.currency
    const from = await saveAccount(db, { name: 'Calendar Mẫu checking', currency: 'USD', type: 'depository' })
    const savings = await saveAccount(db, { name: 'Calendar Mẫu savings', currency: 'USD', type: 'depository' })
    const card = await saveAccount(db, { name: 'Calendar Mẫu credit card', currency: 'USD', type: 'credit_card' })
    const transfers: string[] = []
    const entry = (name: string, amount: string, date = day, currency = 'USD') =>
      saveTransaction(db, { name: 'Calendar Mẫu ' + name, amount, date, currency, account_id: from })
    const cell = (markup: string, date: string) =>
      markup.match(new RegExp('<a[^>]+data-calendar-date="' + date + '"[^>]*>[\\s\\S]*?</a>'))?.[0] ?? ''
    const entryCount = (markup: string) =>
      markup.match(/<aside id="transaction-calendar-day"[\s\S]*?<\/aside>/)?.[0].match(/data-turbo-frame="drawer"/g)?.length

    try {
      await sql(db, "UPDATE family_preferences SET currency='USD' WHERE id=1").run()
      expect((await form('/exchange_rates', { from_currency: 'EUR', to_currency: 'USD', date: day, rate: '1.25' }, owner)).status).toBe(303)
      await entry('foreign income', '-80.4', day, 'EUR')
      await entry('earlier expense', '7', earlier)
      await entry('next month expense', '999', '2024-03-01')
      await saveTransaction(db, { name: 'Unrelated expense', amount: '9999', date: day, currency: 'USD', account_id: from })
      for (let index = 1; index <= 21; index++) await entry('lunch ' + index, '2')
      transfers.push(await saveTransfer(db, { amount: '40', date: day, from_account_id: from, to_account_id: savings }))
      transfers.push(await saveTransfer(db, { amount: '30', date: day, from_account_id: from, to_account_id: card }))

      for (const search of ['calendar', 'MẪU']) {
        const params = new URLSearchParams({ view: 'calendar', month: '2024-02', day, per_page: '1', 'q[search]': search })
        params.append('q[account_ids][]', from)
        const path = '/transactions?' + params
        const initial = await web(path, owner)
        expect(initial.status).toBe(200)
        const firstPage = await initial.text()
        const secondPage = await (await web(path + '&page=2', owner)).text()
        expect(firstPage).toMatch(/<\/main>\s*<aside id="transaction-calendar-day"[^>]*data-ledger-updates-panel="true"/)
        expect(firstPage.match(/data-calendar-date=/g)).toHaveLength(29)
        expect(firstPage).toContain('February 2024')
        expect(cell(firstPage, day)).toContain('aria-current="true"')
        expect(cell(firstPage, day)).toContain('title="$101.00"><span class="sr-only">Income</span>')
        expect(cell(firstPage, day)).toContain('title="$42.00"><span class="sr-only">Expenses</span>')
        expect(cell(secondPage, day)).toBe(cell(firstPage, day))
        expect(cell(firstPage, earlier)).toContain('title="$7.00"')
        expect(entryCount(firstPage)).toBe(20)
        expect(entryCount(secondPage)).toBe(4)
        expect(firstPage).toContain('Page 1 of 2')
        expect(secondPage).toContain('Page 2 of 2')
        const dayDetails = firstPage + secondPage
        expect(dayDetails).toContain('Calendar Mẫu foreign income')
        expect(dayDetails).toContain(formatMoney('80.4', 'EUR'))
        expect(dayDetails).toContain('Transfer to Calendar Mẫu savings')
        expect(dayDetails).toContain('Payment to Calendar Mẫu credit card')
        expect(dayDetails).not.toContain('earlier expense')
        expect(dayDetails).not.toContain('next month expense')
        expect(dayDetails).not.toContain('Unrelated expense')

        params.set('q[start_date]', day)
        params.set('day', earlier)
        const excludedDay = await (await web('/transactions?' + params, owner)).text()
        expect(excludedDay).toContain('No transactions for this day')
        expect(cell(excludedDay, earlier)).toContain('title="$0.00"')
        expect(cell(excludedDay, day)).toContain('title="$42.00"')
      }
    } finally {
      await db.batch([
        sql(db, 'UPDATE family_preferences SET currency=? WHERE id=1', previous),
        sql(db, 'DELETE FROM transfers WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(transfers)),
        sql(db, 'DELETE FROM accounts WHERE id IN (?,?,?)', from, savings, card),
        sql(db, "DELETE FROM exchange_rates WHERE from_currency='EUR' AND to_currency='USD' AND date=?", day),
        touchLedger(db),
      ])
    }
  })

  test('preserves calendar navigation and returns to the selected day after drawer changes', async () => {
    const db = env.DB
    const account = await saveAccount(db, { name: 'Calendar navigation account', currency: 'VND', type: 'depository' })
    const session = await cookie('owner@test.local', 'test-password')
    const month = '2023-12'
    const day = month + '-31'
    const params = new URLSearchParams({ view: 'calendar', month, day, 'q[search]': 'Calendar navigation', per_page: '10' })
    const path = '/transactions?' + params
    const selected = (markup: string, date: string) => markup.includes('data-calendar-date="' + date + '" aria-current="true"')
    const link = (markup: string, label: string) => new URL(markup.match(new RegExp('<a[^>]*href="([^"]+)"[^>]*aria-label="' + label + '"'))![1]
      .replaceAll('&amp;', '&'), host)
    try {
      const entry = await saveTransaction(db, { name: 'Calendar navigation original', amount: '24', date: day, account_id: account })
      const list = await web('/transactions?per_page=30&page=2', session)
      expect(await list.text()).not.toContain('id="transaction-calendar-day"')
      const markup = await (await web(path, session)).text()
      expect(selected(markup, day)).toBe(true)
      expect(markup).toContain('data-bulk-select-target="page"')
      expect(markup).toContain('data-bulk-select-target="row"')
      expect(markup).toContain('aria-label="Change category for Calendar navigation original"')
      expect(markup).toContain('id="bulk_transaction_edit_drawer"')
      const next = link(markup, 'Next month')
      expect(next.searchParams.get('month')).toBe('2024-01')
      expect(next.searchParams.get('day')).toBe('2024-01-01')
      expect(next.searchParams.get('q[search]')).toBe('Calendar navigation')
      expect(next.searchParams.get('per_page')).toBe('10')
      expect(markup).toMatch(/href="\/transactions\?q%5Bsearch%5D=Calendar\+navigation&amp;per_page=10"[^>]*>List<\/a>/)
      const restoredList = await web('/transactions', session)
      expect(new URL(restoredList.headers.get('Location')!, host).searchParams.get('per_page')).toBe('30')

      const outOfMonth = await (await web('/transactions?view=calendar&month=2024-02&day=2024-02-30', session)).text()
      expect(selected(outOfMonth, '2024-02-01')).toBe(true)
      const invalidMonth = await (await web('/transactions?view=calendar&month=2024-22&day=foo', session)).text()
      expect(selected(invalidMonth, today())).toBe(true)
      const cleared = await form('/transactions/clear_filter?' + params + '&param_key=search&param_value=Calendar+navigation', { _method: 'delete' }, session)
      const clearedParams = new URL(cleared.headers.get('location')!, host).searchParams
      expect(clearedParams.get('day')).toBe(day)
      expect(clearedParams.get('view')).toBe('calendar')
      expect(clearedParams.has('q[search]')).toBe(false)

      const drawer = await app.fetch(host + '/transactions/' + entry, { headers: { Cookie: session, 'Turbo-Frame': 'drawer' } })
      expect(await drawer.text()).toContain('Calendar navigation original')
      const mutate = (fields: Record<string, string>) => app.fetch(host + '/transactions/' + entry, {
        method: 'POST', redirect: 'manual', body: new URLSearchParams(fields),
        headers: { Cookie: session, Origin: host, Referer: host + path, 'Turbo-Frame': 'drawer', Accept: 'text/vnd.turbo-stream.html' },
      })
      const saved = await mutate({ _method: 'patch', name: 'Calendar navigation edited', amount: '40' })
      expect(saved.headers.get('content-type')).toContain('text/vnd.turbo-stream.html')
      expect(await saved.text()).toContain('notice=Transaction+updated#transaction-calendar-day')
      const refreshed = await (await web(path, session)).text()
      expect(refreshed).toContain('Calendar navigation edited')
      expect(refreshed).toContain('title="Expenses ' + formatMoney('40', 'VND') + '"')
      const deleted = await mutate({ _method: 'delete' })
      expect(await deleted.text()).toContain('notice=Transaction+deleted#transaction-calendar-day')
      expect(await (await web(path, session)).text()).toContain('No transactions for this day')

      const bulkEntry = await saveTransaction(db, { name: 'Calendar navigation bulk', amount: '10', date: day, account_id: account })
      const bulk = (action: string, fields: Record<string, string>) => app.fetch(host + '/transactions/' + action, {
        method: 'POST', redirect: 'manual', body: new URLSearchParams(fields),
        headers: { Cookie: session, Origin: host, Referer: host + path },
      })
      const updated = await bulk('bulk_update', { 'bulk_update[entry_ids][]': bulkEntry, 'bulk_update[notes]': 'Edited from Calendar' })
      expect(updated.status).toBe(303)
      const updatedUrl = new URL(updated.headers.get('Location')!, host)
      expect(updatedUrl.searchParams.get('q[search]')).toBe('Calendar navigation')
      expect(updatedUrl.searchParams.get('day')).toBe(day)
      expect(updatedUrl.hash).toBe('#transaction-calendar-day')
      const updatedDrawer = await app.fetch(host + '/transactions/' + bulkEntry, { headers: { Cookie: session, 'Turbo-Frame': 'drawer' } })
      expect(await updatedDrawer.text()).toContain('Edited from Calendar')

      const removed = await bulk('bulk_deletion', { 'bulk_delete[entry_ids][]': bulkEntry })
      expect(removed.status).toBe(303)
      expect(removed.headers.get('Location')).toContain('notice=1+transaction+deleted#transaction-calendar-day')
      expect(await (await web(path, session)).text()).toContain('No transactions for this day')
    } finally {
      await db.batch([sql(db, 'DELETE FROM accounts WHERE id=?', account), touchLedger(db)])
    }
  })

  test('uses the household denomination for the balance sheet and the chart rates independently', async () => {
    const db = env.DB
    const day = today()
    const priorDay = shiftDate(day, -1)
    const month = day.slice(0, 7)
    const previous = (await first<{ currency: string }>(db, 'SELECT currency FROM family_preferences WHERE id=1'))!.currency
    const usd = await saveAccount(db, { name:'USD balance sheet', currency:'USD', type:'depository', opening_balance:'100.25' })
    const vnd = await saveAccount(db, { name:'VND balance sheet', currency:'VND', type:'depository', opening_balance:'1000' })
    const debt = await saveAccount(db, { name:'EUR balance sheet debt', currency:'EUR', type:'credit_card', opening_balance:'20.5' })
    const hidden = await saveAccount(db, { name:'Disabled balance sheet', currency:'USD', type:'depository', opening_balance:'999', active:false })
    const category = await saveLabel(db, 'categories', { name:'Household currency budget category', classification:'expense' })
    try {
      expect((await form('/exchange_rates', { from_currency:'VND', to_currency:'USD', date:priorDay, rate:'0.01' }, owner)).status).toBe(303)
      expect((await form('/exchange_rates', { from_currency:'EUR', to_currency:'USD', date:day, rate:'2' }, owner)).status).toBe(303)
      const compute = env.COMPUTE.getByName('report')
      expect((await compute.report()).currency).toBe(previous)
      await sql(db, "UPDATE family_preferences SET currency='USD' WHERE id=1").run()

      const report = await compute.report()
      expect(report).toMatchObject({ currency:'USD', assets:'1100.25', liabilities:'41', net:'1059.25' })
      expect(report.trends.at(-1)?.value).toBe('69.25')
      expect(report.accounts).toEqual(expect.arrayContaining([
        expect.objectContaining({ id:vnd, currency:'VND', balance:'1000', converted:'1000' }),
        expect.objectContaining({ id:debt, currency:'EUR', balance:'20.5', converted:'41' }),
      ]))

      const dashboard = await web('/', owner)
      expect(dashboard.status).toBe(200)
      const markup = await dashboard.text()
      expect(markup).toContain('>$69.25</p>')
      expect(markup).toContain('text-lg">$1,100</span>')
      expect(markup).toContain('>$1,100.25</p>')
      expect(markup).toContain('>9.11%</p>')
      expect(markup).toContain('>1.000 ₫</p>')
      expect(markup).not.toContain('Disabled balance sheet')

      await saveBudget(db, { month, expected_income:'100', budgeted_spending:'50' })
      await saveBudgetCategory(db, { month, category_id:category, amount:'15' })
      await saveTransaction(db, { account_id:usd, name:'Uncategorized USD purchase', currency:'USD', date:day, amount:'12.34' })
      expect(await first(db, 'SELECT currency FROM budgets WHERE month=?', month)).toEqual({ currency:'USD' })
      expect(await first(db, 'SELECT currency FROM budget_categories WHERE month=? AND category_id=?', month, category)).toEqual({ currency:'USD' })
      const budget = await web(`/budgets/${budgetParam(month)}`, owner)
      expect(budget.status).toBe(200)
      const budgetMarkup = await budget.text()
      const uncategorized = budgetMarkup.match(new RegExp(`<turbo-frame id="budget_category_${uncategorizedBudgetCategoryId}"[^>]*>([\\s\\S]*?)<\\/turbo-frame>`))?.[1]
      expect(uncategorized).toContain('Uncategorized')
      expect(uncategorized).toContain('$12.34')
    } finally {
      await db.batch([
        sql(db, 'UPDATE family_preferences SET currency=? WHERE id=1', previous),
        sql(db, 'DELETE FROM budgets WHERE month=?', month),
        sql(db, 'DELETE FROM categories WHERE id=?', category),
        sql(db, 'DELETE FROM accounts WHERE id IN (?,?,?,?)', usd, vnd, debt, hidden),
        sql(db, "DELETE FROM exchange_rates WHERE to_currency='USD' AND ((from_currency='VND' AND date=?) OR (from_currency='EUR' AND date=?))", priorDay, day),
        touchLedger(db),
      ])
    }
  })

  test('edits a disabled account using its actual ledger balance', async () => {
    const db = env.DB
    const id = await saveAccount(db, { name:'Disabled editable cash', type:'depository', currency:'VND', opening_balance:'25000', active:false })
    try {
      await saveTransaction(db, { account_id:id, name:'Deposit in disabled cash account', amount:'-3000', currency:'VND', date:today() })
      const edit = await web(`/depositories/${id}/edit`, owner)
      expect(edit.status).toBe(200)
      expect(await edit.text()).toMatch(/name="account\[balance\]"[^>]*value="28000"/)

      expect((await form(`/depositories/${id}`, { 'account[balance]':'40000', 'account[name]':'Disabled editable cash' }, owner)).status).toBe(303)
      const compute = env.COMPUTE.getByName('report')
      expect((await compute.accountsById([id]))[0]).toMatchObject({ balance:'40000', status:'disabled' })
      expect((await compute.report()).accounts.some((account) => account.id === id)).toBe(false)
    } finally {
      await db.batch([sql(db, 'DELETE FROM accounts WHERE id=?', id), touchLedger(db)])
    }
  })

  test('builds the Rails cashflow graph with rounded roots, household currency and surplus only', async () => {
    const db = env.DB
    const day = today()
    const previousCurrency = await first<{ currency: string }>(db, 'SELECT currency FROM family_preferences WHERE id=1')
    const account = await saveAccount(db, { name:'Cashflow account', currency:'USD', type:'depository' })
    const hidden = await saveAccount(db, { name:'Disabled cashflow account', currency:'USD', type:'depository', active:false })
    const root = await saveLabel(db, 'categories', { name:'Project work', classification:'income', color:'#6471eb' })
    const child = await saveLabel(db, 'categories', { name:'Project work child', classification:'income', parent_id:root })
    const loan = await saveLabel(db, 'categories', { name:'Cashflow loan', color:'#db5a54' })
    const tiny = await saveLabel(db, 'categories', { name:'Cashflow tiny expense', color:'#61c9ea' })
    const entry = (name: string, amount: string, options: Record<string, unknown> = {}) =>
      saveTransaction(db, { account_id:account, name, date:day, currency:'USD', amount, ...options })

    async function renderGraph(frame = true) {
      const response = await app.fetch(host + '/?cashflow_period=last_day', { headers:{ Cookie:owner,
        ...(frame ? { 'Turbo-Frame':'cashflow_sankey_section' } : {}),
      } })
      expect(response.status).toBe(200)
      const markup = await response.text()
      expect(markup).toContain('data-sankey-chart-currency-symbol-value="$"')
      if (frame) expect(markup).not.toContain('net-worth-chart')
      const value = markup.match(/data-sankey-chart-data-value="([^"]+)"/)?.[1]
      expect(value).toBeDefined()
      return JSON.parse(value!.replaceAll('&quot;', '"')) as SankeyData
    }

    try {
      await sql(db, "UPDATE family_preferences SET currency='USD' WHERE id=1").run()
      expect((await form('/exchange_rates', { from_currency:'VND', to_currency:'USD', date:day, rate:'0.00001' }, owner)).status).toBe(303)
      await entry('Foreign child income', '-100400', { currency:'VND', category_id:child })
      await entry('Loan payment', '0.33', { category_id:loan, transaction_kind:'loan_payment' })
      await entry('Uncategorized expense without a dated rate', '0.005', { currency:'CAD' })
      await entry('Rounds to zero', '0.001', { category_id:tiny })
      await entry('Outside period', '-999', { date:shiftDate(day, -2) })
      await entry('Ignored one-time income', '-999', { transaction_kind:'one_time' })
      await entry('Ignored card payment', '999', { transaction_kind:'cc_payment' })
      await entry('Ignored funds movement', '999', { transaction_kind:'funds_movement' })
      await entry('Excluded expense', '999', { excluded:true })
      await entry('Disabled account income', '-999', { account_id:hidden })

      const surplus = await renderGraph()
      expect(surplus.currency_symbol).toBe('$')
      expect(surplus.nodes).toEqual([
        { name:'Cash Flow', value:1, percentage:100, color:'var(--color-success)' },
        { name:'Project work', value:1, percentage:100, color:'#6471eb' },
        { name:'Cashflow loan', value:0.33, percentage:97.1, color:'#db5a54' },
        { name:'Uncategorized', value:0.01, percentage:2.9, color:'#737373' },
        { name:'Surplus', value:0.66, percentage:66, color:'var(--color-success)' },
      ])
      expect(surplus.links.map(({ source, target }) => [source, target])).toEqual([[1,0], [0,2], [0,3], [0,4]])
      expect(await renderGraph(false)).toEqual(surplus)

      await entry('Expense beyond income', '1', { category_id:loan })
      const deficit = await renderGraph()
      expect(deficit.nodes.map(({ name }) => name)).toEqual(['Cash Flow', 'Project work', 'Cashflow loan', 'Uncategorized'])
      expect(deficit.links.find((link) => link.target === 2)).toMatchObject({ source:0, value:1.33, percentage:99.3 })

      await db.batch([sql(db, "UPDATE accounts SET status='disabled',active=0 WHERE id=?", account), touchLedger(db)])
      const emptyCashflow = await (await web('/', owner)).text()
      expect(emptyCashflow).toContain('id="net-worth-chart"')
      expect(emptyCashflow).toContain('No cash flow data for this time period')
    } finally {
      await db.batch([
        sql(db, 'UPDATE family_preferences SET currency=? WHERE id=1', previousCurrency!.currency),
        sql(db, 'DELETE FROM accounts WHERE id IN (?,?)', account, hidden),
        sql(db, 'DELETE FROM categories WHERE id IN (?,?,?,?)', root, child, loan, tiny),
        sql(db, "DELETE FROM exchange_rates WHERE from_currency='VND' AND to_currency='USD' AND date=?", day),
        touchLedger(db),
      ])
    }
  })

  test('isolates registration, chat and member password resets', async () => {
    expect((await web('/api/v1/auth/signup')).status).toBe(404)
    expect((await web('/api/v1/chats')).status).toBe(404)
    expect((await web('/chats')).status).toBe(404)
    expect((await web('/registration/new')).status).toBe(404)
    const tooLongPassword='p'.repeat(73)
    const boundaryPassword='r'.repeat(72)
    const longMember=await form('/settings/members', { name:'Long password',email:'long-pass@test.local',password:tooLongPassword },owner)
    expect(longMember.status).toBe(422)
    expect(await longMember.text()).toContain('Password is too long')
    expect((await form('/settings/members', { name: 'Thành viên', email: 'member@test.local', password: 'initial-pass' }, owner)).status).toBe(303)
    expect((await form('/settings/members', { name: 'Thành viên 2', email: 'member2@test.local', password: 'other-password' }, owner)).status).toBe(303)
    const member = await cookie('member@test.local', 'initial-pass')
    expect((await web('/',member)).headers.get('location')).toBe('/onboarding')
    await finishOnboarding(member)
    expect((await form('/settings/members', {}, member)).status).toBe(403)
    expect((await web('/settings/preferences',owner)).status).toBe(200)
    expect((await form('/settings/preferences',{date_format:'%d/%m/%Y',theme:'dark',default_period:'current_month'},owner)).status).toBe(303)
    expect(await first(env.DB,'SELECT date_format FROM family_preferences WHERE id=1')).toEqual({date_format:'%d/%m/%Y'})
    await form('/settings/preferences',{date_format:'%m-%d-%Y'},owner)
    const longChange=await form('/password',{'user[password_challenge]':'initial-pass','user[password]':tooLongPassword,
      'user[password_confirmation]':tooLongPassword},member)
    expect(longChange.status).toBe(422)
    expect(await longChange.text()).toContain('Password is too long')
    expect((await form('/password', { 'user[password_challenge]': 'initial-pass', 'user[password]': 'changed-pass',
      'user[password_confirmation]': 'changed-pass' }, member)).status).toBe(303)
    expect((await form('/sessions', { email: 'member@test.local', password: 'initial-pass' })).status).toBe(401)
    expect((await web('/password/edit',member)).status).toBe(200)
    const railsPassword=await app.fetch(host+'/password',{
      method:'PATCH',redirect:'manual',headers:{Origin:host,Cookie:member,'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({'user[password_challenge]':'changed-pass','user[password]':'rails-pass','user[password_confirmation]':'rails-pass'}),
    })
    expect(railsPassword.status).toBe(303)
    expect((await form('/sessions',{email:'member@test.local',password:'changed-pass'})).status).toBe(401)
    const incompleteMobile = await json('/api/v1/auth/login', {
      email: 'member@test.local', password: 'rails-pass', device: { device_id: device.device_id },
    })
    expect(incompleteMobile.status).toBe(400)
    const mobile = await form('/api/v1/auth/login', {
      email: 'member@test.local', password: 'rails-pass',
      'device[device_id]': device.device_id, 'device[device_name]': device.device_name,
      'device[device_type]': device.device_type, 'device[os_version]': device.os_version,
      'device[app_version]': device.app_version,
    })
    expect(mobile.status).toBe(200)
    let tokens = await mobile.json<{ access_token: string; refresh_token: string; expires_in:number }>()
    expect(tokens.expires_in).toBe(2592000)
    const mobileDeviceRow=await first<{device_id:string;device_name:string;device_type:string;os_version:string;app_version:string;last_seen_at:string;oauth_client_id:string|null}>(env.DB, `SELECT device_id,device_name,device_type,os_version,app_version,last_seen_at,oauth_client_id
      FROM mobile_devices WHERE device_id=?`, device.device_id)
    expect(mobileDeviceRow).toMatchObject({
      device_id:device.device_id,device_name:device.device_name,device_type:device.device_type,
      os_version:device.os_version,app_version:device.app_version,last_seen_at:expect.any(String),
    })
    expect(mobileDeviceRow!.oauth_client_id).toBeTruthy()
    expect(await first(env.DB,'SELECT client_id FROM oauth_tokens WHERE refresh_hash=?',await digest(tokens.refresh_token)))
      .toEqual({client_id:mobileDeviceRow!.oauth_client_id})
    expect((await web('/api/v1/accounts')).status).toBe(401)
    expect((await app.fetch(host + '/api/v1/accounts', { headers: { Authorization: 'Bearer ' + tokens.access_token } })).status).toBe(200)
    const refreshHash=await digest(tokens.refresh_token)
    await sql(env.DB,'UPDATE oauth_tokens SET expires_at=unixepoch()-1 WHERE refresh_hash=?',refreshHash).run()
    expect(await first(env.DB,'SELECT refresh_expires_at FROM oauth_tokens WHERE refresh_hash=?',refreshHash))
      .toEqual({refresh_expires_at:null})
    const refresh = await json('/api/v1/auth/refresh', { refresh_token: tokens.refresh_token, device })
    expect(refresh.status).toBe(200)
    tokens = await refresh.json<{ access_token: string; refresh_token: string; expires_in:number }>()
    expect(tokens.expires_in).toBe(2592000)
    expect((await app.fetch(host + '/api/v1/accounts', { headers: { Authorization: 'Bearer ' + tokens.access_token } })).status).toBe(200)
    const memberRow = await first<{ id: string }>(env.DB, "SELECT id FROM users WHERE email='member@test.local'")
    const oversizedReset=await app.fetch(host+`/users/${memberRow!.id}/reset`,{method:'POST',redirect:'manual',
      headers:{Origin:host,Cookie:owner,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({password:tooLongPassword})})
    expect(oversizedReset.status).toBe(422)
    expect(await oversizedReset.text()).toContain('Password is too long')
    const reset=await app.fetch(host+`/users/${memberRow!.id}/reset`,{method:'DELETE',redirect:'manual',
      headers:{Origin:host,Cookie:owner,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({password:boundaryPassword})})
    expect(reset.status).toBe(303)
    expect((await web('/', member)).headers.get('location')).toBe('/sessions/new')
    expect((await json('/api/v1/auth/refresh', { refresh_token: tokens.refresh_token, device })).status).toBe(401)
    const missingRefresh=await json('/api/v1/auth/refresh',{device})
    expect(missingRefresh.status).toBe(400)
    expect(await missingRefresh.json()).toMatchObject({error:'Refresh token is required'})
    expect((await app.fetch(host + '/api/v1/accounts', { headers: { Authorization: 'Bearer ' + tokens.access_token } })).status).toBe(401)
    expect(await cookie('member@test.local', boundaryPassword)).toContain('ifinance_session=')
    expect((await form('/settings/members', { name: 'Remove me', email: 'remove@test.local', password: 'remove-pass' }, owner)).status).toBe(303)
    const removable = await first<{ id:string }>(env.DB,"SELECT id FROM users WHERE email='remove@test.local'")
    const removedSession=await cookie('remove@test.local','remove-pass')
    const deactivate=await app.fetch(host+`/users/${removable!.id}`,{method:'DELETE',redirect:'manual',headers:{Origin:host,Cookie:owner}})
    expect(deactivate.status).toBe(303)
    expect((await web('/',removedSession)).headers.get('location')).toBe('/sessions/new')
    expect((await form('/sessions',{email:'remove@test.local',password:'remove-pass'})).status).toBe(401)
  }, 20_000)

  test('matches Rails API key show, regenerate, and revoke routes with one active key', async () => {
    const empty=await web('/settings/api_key',owner)
    expect(empty.status).toBe(200)
    expect(await empty.text()).toContain('Create your API key')
    expect((await web('/settings/api_key/new',owner)).status).toBe(200)
    const create=await form('/settings/api_key',{'api_key[name]':'Rails style key','api_key[scopes]':'read'},owner)
    expect(create.headers.get('location')).toContain('/settings/api_key')
    const readCreated=await web('/settings/api_key',owner)
    const readMarkup=await readCreated.text()
    const keyIn = (markup:string)=>/<code id="api-key-display"[^>]*>([^<]+)<\/code>/.exec(markup)?.[1]
    const readKey = keyIn(readMarkup)
    expect(readKey).toMatch(/^[a-f0-9]{64}$/)
    expect(readMarkup).toContain('Copy API Key')
    expect(readMarkup).toContain('Rails style key')
    expect(readMarkup).toContain('href="/settings/api_key/new?regenerate=true"')
    expect(readMarkup).toContain('Revoke Key')
    const redisplayed=await web('/settings/api_key',owner)
    expect(keyIn(await redisplayed.text())).toBe(readKey)
    const sealed=await first<{display_ciphertext:string;display_iv:string}>(env.DB,"SELECT display_ciphertext,display_iv FROM api_keys WHERE user_id='owner' AND revoked_at IS NULL")
    expect(sealed?.display_ciphertext).toBeTruthy()
    expect(sealed?.display_iv).toBeTruthy()
    expect((await web('/settings/api_key/new',owner)).headers.get('location')).toBe('/settings/api_key')
    const replacement=await web('/settings/api_key/new?regenerate=1',owner)
    expect(replacement.status).toBe(200)
    const invalid = await form('/settings/api_key',{'api_key[name]':'Retry replacement'},owner)
    expect(invalid.status).toBe(422)
    expect(await invalid.text()).toContain('value="Retry replacement"')
    expect((await app.fetch(host+'/api/v1/accounts',{headers:{'X-Api-Key':readKey!}})).status).toBe(200)
    await form('/settings/api_key',{'api_key[name]':'Replacement key','api_key[scopes]':'read_write'},owner)
    const replacementPage=await web('/settings/api_key',owner)
    const replacementKey=keyIn(await replacementPage.text())
    expect(replacementKey).toMatch(/^[a-f0-9]{64}$/)
    expect(await rows(env.DB,"SELECT name FROM api_keys WHERE user_id='owner' AND revoked_at IS NULL")).toEqual([{name:'Replacement key'}])
    expect((await app.fetch(host+'/api/v1/accounts',{headers:{'X-Api-Key':readKey!}})).status).toBe(401)
    expect((await app.fetch(host+'/api/v1/accounts',{headers:{'X-Api-Key':replacementKey!}})).status).toBe(200)
    const revokeKey=await app.fetch(host+'/settings/api_key',{method:'DELETE',redirect:'manual',headers:{Origin:host,Cookie:owner}})
    expect(revokeKey.status).toBe(303)
    expect((await app.fetch(host+'/api/v1/accounts',{headers:{'X-Api-Key':replacementKey!}})).status).toBe(401)
  })

  test('preserves the separate MFA verification step and consumes backup codes', async () => {
    const memberHash=await env.COMPUTE.getByName('passwords').hash('other-password')
    await sql(env.DB,"INSERT OR IGNORE INTO users(id,email,name,password_hash,role,onboarded_at) VALUES ('member2','member2@test.local','Member 2',?,'member',?)",
      memberHash,new Date().toISOString()).run()
    const member = await first<{ id: string }>(env.DB, "SELECT id FROM users WHERE email='member2@test.local'")
    const id = member!.id
    const recovery = 'abcdeeff'
    await env.DB.batch([
      sql(env.DB, "UPDATE users SET otp_secret='JBSWY3DPEHPK3PXP',otp_required=1 WHERE id=?", id),
      sql(env.DB, 'INSERT INTO recovery_codes(user_id,digest) VALUES (?,?)', id, await digest(recovery)),
    ])
    const login = await form('/sessions', { email: 'member2@test.local', password: 'other-password' })
    expect(login.headers.get('location')).toBe('/mfa/verify')
    const challenge = login.headers.get('set-cookie')!.split(';')[0]
    expect(challenge).toContain('ifinance_mfa=')
    expect((await web('/', challenge)).headers.get('location')).toBe('/sessions/new')
    expect((await web('/mfa/verify', challenge)).status).toBe(200)
    expect((await form('/mfa/verify', { code: '0000' }, challenge)).status).toBe(422)
    const verified = await form('/mfa/verify', { code: recovery }, challenge)
    expect(verified.headers.get('location')).toBe('/')
    expect(verified.headers.get('set-cookie')).toContain('ifinance_session=')
    expect((await form('/mfa/verify', { code: recovery }, challenge)).headers.get('location')).toBe('/sessions/new')
  })

  test('preserves the Rails MFA setup and disable routes', async () => {
    const setup=await web('/mfa/new',owner)
    expect(setup.status).toBe(200)
    const pending=await first<{otp_secret:string;otp_required:number}>(env.DB,"SELECT otp_secret,otp_required FROM users WHERE id='owner'")
    expect(pending).toMatchObject({otp_required:0,otp_secret:expect.any(String)})
    const code=new TOTP({issuer:'iFinance',label:'owner@test.local',secret:Secret.fromBase32(pending!.otp_secret)}).generate()
    const enabled=await form('/mfa',{code},owner)
    expect(enabled.status).toBe(200)
    expect(await enabled.text()).toContain('Backup codes')
    expect(await first(env.DB,"SELECT otp_required FROM users WHERE id='owner'")).toEqual({otp_required:1})
    const disabled=await app.fetch(host+'/mfa/disable',{method:'DELETE',redirect:'manual',headers:{Origin:host,Cookie:owner}})
    expect(disabled.status).toBe(303)
    expect(await first(env.DB,"SELECT otp_secret,otp_required FROM users WHERE id='owner'")).toEqual({otp_secret:null,otp_required:0})
  })

  test('records fees, income and atomic transfers in VND', async () => {
    const a = await form('/depositories', { 'account[name]': 'Tiền mặt', 'account[balance]': '1250000', 'account[currency]': 'VND' }, owner)
    const b = await form('/depositories', { 'account[name]': 'Ví phụ', 'account[balance]': '0', 'account[currency]': 'VND' }, owner)
    expect(a.status).toBe(303)
    expect(b.status).toBe(303)
    const from = new URL(a.headers.get('location')!, host).pathname.split('/').pop()!
    const to = new URL(b.headers.get('location')!, host).pathname.split('/').pop()!
    const key = 'test-read-only'
    await sql(env.DB, 'INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,?,?,?,?)', await digest(key), 'read-key', 'owner', 'Test', 'read').run()
    const write = (name: string, amount: string, nature: string) => form('/transactions',
      { name, amount, nature, account_id: from, date: today() }, owner)
    expect((await write('Ăn trưa', '50000', 'expense')).status).toBe(303)
    expect((await write('Lương', '350000', 'income')).status).toBe(303)
    expect((await form('/transfers', { from_account_id: from, to_account_id: to, amount: '100000', date: today() }, owner)).status).toBe(303)
    const report = await env.COMPUTE.getByName('report').report()
    expect(report).toMatchObject({ assets: '1550000', net: '1550000', income: '350000', expenses: '50000' })
    expect(report.accounts.find((a) => a.id === from)?.balance).toBe('1450000')
    expect(report.accounts.find((a) => a.id === to)?.balance).toBe('100000')
    expect(formatMoney('1250000')).toBe('1.250.000 ₫')
    expect(await rows(env.DB, "SELECT id FROM ledger WHERE kind='transfer'")).toHaveLength(2)
    expect((await web('/', owner)).status).toBe(200)
    const transactions = await app.fetch(host + '/api/v1/transactions?type=income&search=L%C6%B0%C6%A1ng&page=99&per_page=2', { headers: { 'X-Api-Key': key } })
    expect(transactions.status).toBe(200)
    const apiBody=await transactions.json<{transactions:Record<string,any>[];pagination:Record<string,number>}>()
    expect(apiBody).toMatchObject({ transactions: [{ name: 'Lương', classification: 'income' }],
      pagination: { page: 1, per_page: 2, total_count: 1, total_pages: 1 } })
    const incomeEntry=await first<{id:string;transaction_id:string}>(env.DB,"SELECT id,transaction_id FROM entries WHERE name='Lương'")
    expect(apiBody.transactions[0].id).toBe(incomeEntry!.transaction_id)
    const byRailsId=await app.fetch(host+`/api/v1/transactions/${incomeEntry!.transaction_id}`,{headers:{'X-Api-Key':key}})
    expect(await byRailsId.json()).toMatchObject({id:incomeEntry!.transaction_id,name:'Lương'})
    expect(incomeEntry!.id).not.toBe(incomeEntry!.transaction_id)
    expect(Object.keys(apiBody.transactions[0]).sort()).toEqual([
      'account','amount','category','classification','created_at','currency','date','id','merchant','name','notes','tags','transfer','updated_at',
    ])
    expect(apiBody.transactions[0]).toMatchObject({account:{id:from,name:'Tiền mặt',account_type:'depository'},category:null,merchant:null,tags:[],transfer:null})
    expect((await json('/api/v1/transactions', { transaction: {} }, { 'X-Api-Key': key })).status).toBe(403)
    await sql(env.DB,'DELETE FROM api_keys WHERE id=?','read-key').run()
  })

  test('defaults a new manual account opening anchor to two years ago', async () => {
    const id=await saveAccount(env.DB,{name:'Default opening date account',type:'depository',currency:'VND'})
    const current=today()
    const year=String(Number(current.slice(0,4))-2)
    const monthDay=current.slice(4)==='-02-29'?'-02-28':current.slice(4)
    expect(await first(env.DB,'SELECT opening_date FROM accounts WHERE id=?',id)).toEqual({opening_date:year+monthDay})
    expect(await first(env.DB,"SELECT date FROM entries WHERE account_id=? AND kind='valuation' AND valuation_type='opening_anchor'",id))
      .toEqual({date:year+monthDay})
  })

  test('rounds account balances to the Rails four-decimal ledger scale', async () => {
    const db=env.DB
    const accountId=await saveAccount(db,{name:'Four decimal balance account',type:'depository',currency:'VND',opening_balance:'0'})
    const day=today()
    await sql(db,`INSERT INTO exchange_rates(from_currency,to_currency,date,rate) VALUES ('MZN','VND',?, '1.23456')
      ON CONFLICT(from_currency,to_currency,date) DO UPDATE SET rate=excluded.rate`,day).run()
    try {
      await saveTransaction(db,{account_id:accountId,name:'Sub-cent inflow',date:day,amount:'1',currency:'MZN',nature:'income'})
      const report=await env.COMPUTE.getByName('report').report()
      expect(report.accounts.find((account)=>account.id===accountId)).toMatchObject({balance:'1.2346',cash:'1.2346',converted:'1.2346'})
    } finally {
      await db.batch([sql(db,'DELETE FROM accounts WHERE id=?',accountId),
        sql(db,"DELETE FROM exchange_rates WHERE from_currency='MZN' AND to_currency='VND' AND date=?",day),touchLedger(db)])
    }
  })

  test('preserves Rails transaction kinds separately from entry exclusions and transfer links', async () => {
    const accountId=await saveAccount(env.DB,{name:'Transaction kind account',type:'depository',currency:'VND'})
    const category=await saveLabel(env.DB,'categories',{name:'Transaction kind budget',classification:'expense'})
    const standard=await saveTransaction(env.DB,{name:'Kind parity standard',account_id:accountId,date:today(),amount:'100',nature:'expense',category_id:category})
    const oneTime=await saveTransaction(env.DB,{name:'Kind parity one time',account_id:accountId,date:today(),amount:'50',nature:'expense',transaction_kind:'one_time',category_id:category})
    const excluded=await saveTransaction(env.DB,{name:'Kind parity excluded',account_id:accountId,date:today(),amount:'25',nature:'expense',excluded:true,category_id:category})
    const loanPayment=await saveTransaction(env.DB,{name:'Kind parity loan payment',account_id:accountId,date:today(),amount:'75',nature:'expense',transaction_kind:'loan_payment',category_id:category})
    const expense=await queryEntries(env.DB,{search:'Kind parity'},{types:['expense']},false,{web:true})
    const transfers=await queryEntries(env.DB,{search:'Kind parity'},{types:['transfer']},false,{web:true})
    expect(expense.entries.map((entry)=>entry.id).sort()).toEqual([standard,oneTime,excluded].sort())
    expect(transfers.entries.map((entry)=>entry.id)).toEqual([loanPayment])
    expect(await first(env.DB,'SELECT transaction_kind,excluded FROM entries WHERE id=?',oneTime)).toEqual({transaction_kind:'one_time',excluded:0})
    expect(await first(env.DB,'SELECT transaction_kind,excluded FROM entries WHERE id=?',excluded)).toEqual({transaction_kind:'standard',excluded:1})
    const report=await env.COMPUTE.getByName('report').report(today().slice(0,7))
    expect(report.spent[category]).toBe('175')
  })

  test('renders per-category median monthly spending guidance in budget setup', async () => {
    const db=env.DB
    const accountId=await saveAccount(db,{name:'Median guidance account',type:'depository',currency:'VND'})
    const category=await saveLabel(db,'categories',{name:'Median guidance category',classification:'expense'})
    const current=today()
    const months=[-2,-1,0].map((offset)=>new Date(Date.UTC(Number(current.slice(0,4)),Number(current.slice(5,7))-1+offset,15)).toISOString().slice(0,10))
    const entryIds:string[]=[]
    try {
      for(const [index,amount] of ['0','3000','5000'].entries()) entryIds.push(await saveTransaction(db,{
        account_id:accountId,name:'Median guidance '+index,date:months[index],amount,nature:'expense',category_id:category,
      }))
      const estimate = (await categoryBudgetEstimates(db,[category])).get(category)!
      expect(estimate.median).toBe('3000')
      expect(new Money(estimate.average).toFixed(4)).toBe('2666.6667')
      const month=current.slice(0,7),path=`/budgets/${budgetParam(month)}/budget_categories`
      const page=await web(path,owner)
      expect(page.status).toBe(200)
      const markup=await page.text()
      expect(markup).toContain(`${formatMoney('3000','VND')}/m avg`)
      expect(markup).toContain('data-controller="auto-submit-form"')
      expect(markup).toContain('data-auto-submit-form-target="auto"')
      expect(markup).toMatch(/<button[^>]*disabled[^>]*>Confirm<\/button>/)
      const detail=await web(`${path}/${category}`,owner)
      expect(detail.status).toBe(200)
      const detailMarkup=await detail.text()
      expect(detailMarkup).toContain('Monthly average spending')
      expect(detailMarkup).toContain('Monthly median spending')
      expect(detailMarkup).toContain('Recent Transactions')
      expect(detailMarkup).toContain('Median guidance 2')
      const overview=await web(`/budgets/${budgetParam(month)}`,owner)
      expect(await overview.text()).toContain(`/budgets/${budgetParam(month)}/budget_categories/${uncategorizedBudgetCategoryId}`)
      const uncategorized=await web(`${path}/${uncategorizedBudgetCategoryId}`,owner)
      expect(uncategorized.status).toBe(200)
      expect(await uncategorized.text()).toContain('Uncategorized')
      await saveBudget(db,{month,expected_income:'10000',budgeted_spending:'9000'})
      await saveBudgetCategory(db,{month,category_id:category,amount:'9000'})
      const completed=await web(path,owner)
      const completedMarkup=await completed.text()
      expect(completedMarkup).toContain('100% set')
      expect(completedMarkup).toContain(`href="/budgets/${budgetParam(month)}"`)
      await form(`/budgets/${budgetParam(month)}`,{_method:'patch','budget[expected_income]':'-100','budget[budgeted_spending]':'-900'},owner)
      expect(await first(db,'SELECT expected_income,budgeted_spending FROM budgets WHERE month=?',month))
        .toEqual({expected_income:'-100',budgeted_spending:'-900'})
      await form(`${path}/${category}`,{_method:'patch','budget_category[budgeted_spending]':'-50'},owner)
      expect(await first(db,'SELECT amount FROM budget_categories WHERE month=? AND category_id=?',month,category)).toEqual({amount:'-50'})
    } finally {
      if(entryIds.length) await sql(db,'DELETE FROM entries WHERE id IN (SELECT value FROM json_each(?))',JSON.stringify(entryIds)).run()
      await db.batch([sql(db,'DELETE FROM categories WHERE id=?',category),sql(db,'DELETE FROM accounts WHERE id=?',accountId),touchLedger(db)])
    }
  })

  test('updates the month-owned budget allocation and dependent controls with Turbo', async () => {
    const db = env.DB
    const month = shiftBudgetMonth(today().slice(0,7),-10)
    const otherMonth = shiftBudgetMonth(month,-1)
    const path = `/budgets/${budgetParam(month)}`
    const wizard = path+'/budget_categories'
    const root = await saveLabel(db,'categories',{name:'Allocation Parent',classification:'expense'})
    const child = await saveLabel(db,'categories',{name:'Allocation Child',classification:'expense',parent_id:root})
    const sibling = await saveLabel(db,'categories',{name:'Allocation Sibling',classification:'expense',parent_id:root})
    const account = await saveAccount(db,{name:'Allocation activity',type:'depository',currency:'VND'})
    const stream = 'text/vnd.turbo-stream.html'
    const patch = (url:string,amount:string)=>app.fetch(host+url,{method:'PATCH',headers:{Cookie:owner,Origin:host,Accept:stream},
      body:new URLSearchParams({'budget_category[budgeted_spending]':amount})})

    try {
      await saveBudget(db,{month,expected_income:'15000',budgeted_spending:'10000'})
      await saveTransaction(db,{account_id:account,name:'Allocation test expense',amount:'300',date:month+'-15',currency:'VND',category_id:child})
      const partial = await form(path,{_method:'patch','budget[expected_income]':'16000'},owner)
      expect(partial.status).toBe(303)
      const budget = (await first<{id:string;expected_income:string;budgeted_spending:string}>(db,
        'SELECT id,expected_income,budgeted_spending FROM budgets WHERE month=?',month))!
      expect(budget).toMatchObject({expected_income:'16000',budgeted_spending:'10000'})
      const page = await web(wizard,owner)
      expect(page.status).toBe(200)
      const allocations = await rows<{id:string;category_id:string}>(db,'SELECT id,category_id FROM budget_categories WHERE month=?',month)
      const id = (category:string)=>allocations.find(({category_id})=>category_id===category)!.id
      const parentId = id(root), childId = id(child), siblingId = id(sibling)
      expect(parentId).not.toBe(root)
      const markup = await page.text()
      expect(markup).toContain('Allocation Parent')
      expect(markup).toContain('Allocation Child')
      expect(markup).toContain(`action="${wizard}/${parentId}"`)
      expect(markup).toMatch(new RegExp(`id="budgeted_spending_budget_category_${childId}"[^>]*max="0"[^>]*step="1"`))

      const parent = await patch(`${wizard}/${parentId}`,'4000')
      expect(parent.status).toBe(200)
      expect(parent.headers.get('content-type')).toContain(stream)
      const parentUpdate = await parent.text()
      expect(parentUpdate).toContain(`target="allocation_progress_budget_${budget.id}"`)
      expect(parentUpdate).toContain('40% set')
      expect(parentUpdate).toContain('6.000 ₫')
      expect(parentUpdate).toContain(`target="confirm_button_budget_${budget.id}"`)
      expect(parentUpdate).toContain(`href="${path}"`)
      expect(parentUpdate).toContain(`target="budgeted_spending_budget_category_${childId}" data-max="4000"`)
      expect(parentUpdate).toContain(`target="budgeted_spending_budget_category_${siblingId}" data-max="4000"`)
      const childUpdate = await patch(`${wizard}/${childId}`,'1000')
      expect(childUpdate.status).toBe(200)
      expect(await childUpdate.text()).toContain(`target="budgeted_spending_budget_category_${siblingId}" data-max="3000"`)
      const invalid = await patch(`${wizard}/${siblingId}`,'invalid')
      expect(invalid.status).toBe(422)
      expect(await invalid.text()).toContain(`target="error_budget_category_${siblingId}"`)
      expect(await first(db,'SELECT amount FROM budget_categories WHERE id=?',siblingId)).toEqual({amount:'0'})
      const wrongMonth = `/budgets/${budgetParam(otherMonth)}/budget_categories/${childId}`
      expect((await patch(wrongMonth,'2000')).status).toBe(404)
      expect((await web(wrongMonth,owner)).status).toBe(404)
      expect(await first(db,'SELECT amount FROM budget_categories WHERE id=?',childId)).toEqual({amount:'1000'})
      expect((await form('/budgets/jan-1901',{_method:'patch','budget[budgeted_spending]':'10'},owner)).status).toBe(404)

      const overview = await (await web(path,owner)).text()
      expect(overview).toContain(`href="${wizard}/${parentId}" data-turbo-frame="drawer"`)
      expect(overview).toContain('from 4.000 ₫')
      expect(overview).toContain('300 ₫ spent')
      expect(overview).toContain('9.700 ₫ left')
      expect(overview).toContain('Allocation Parent</span><span class="text-primary">100%</span>')
      const donut = overview.match(/data-donut-chart-segments-value="([^"]*)"/)?.[1]
      expect(JSON.parse(donut!.replaceAll('&quot;','"'))).toEqual(expect.arrayContaining([
        expect.objectContaining({id:parentId,amount:'300'}),expect.objectContaining({id:childId,amount:'300'}),
        expect.objectContaining({id:'unused',amount:'9700'}),
      ]))
      const drawer = await app.fetch(host+`${wizard}/${parentId}`,{headers:{Cookie:owner,'Turbo-Frame':'drawer'}})
      expect(drawer.status).toBe(200)
      const detail = await drawer.text()
      expect(detail).toContain('Allocation test expense')
      expect(detail).toMatch(/3\.700 ₫\s*<span>left<\/span>/)
      expect(detail).toMatch(/data-turbo-frame="_top"[^>]*>View all category transactions/)
    } finally {
      await db.batch([sql(db,'DELETE FROM accounts WHERE id=?',account),sql(db,'DELETE FROM categories WHERE id IN (?,?,?)',child,sibling,root),
        sql(db,'DELETE FROM budgets WHERE month IN (?,?)',month,otherMonth),touchLedger(db)])
    }
  })

  test('keeps unset and zero budget amounts distinct in the wizard, projections and export', async () => {
    const db = env.DB
    const current = today().slice(0,7)
    const incomeMonth = shiftBudgetMonth(current,-15)
    const spendingMonth = shiftBudgetMonth(current,-16)
    const clearedMonth = shiftBudgetMonth(current,-17)
    const path = (month:string)=>'/budgets/'+budgetParam(month)
    const category = await saveLabel(db,'categories',{name:'Budget amount preservation',classification:'expense'})
    const update = (month:string,fields:Record<string,string>)=>form(path(month),{_method:'patch',...fields},owner)
    const amounts = (month:string)=>first(db,'SELECT expected_income,budgeted_spending,initialized FROM budgets WHERE month=?',month)

    try {
      const blankForm = await (await web(`${path(incomeMonth)}/edit`,owner)).text()
      expect(blankForm).toMatch(/name="budget\[expected_income\]"[^>]*value=""/)
      expect(blankForm).toMatch(/name="budget\[budgeted_spending\]"[^>]*value=""/)
      expect(await amounts(incomeMonth)).toEqual({expected_income:null,budgeted_spending:null,initialized:0})

      expect((await update(incomeMonth,{'budget[expected_income]':'0'})).status).toBe(303)
      expect(await amounts(incomeMonth)).toEqual({expected_income:'0',budgeted_spending:null,initialized:0})
      const incomeForm = await (await web(`${path(incomeMonth)}/edit`,owner)).text()
      expect(incomeForm).toMatch(/name="budget\[expected_income\]"[^>]*value="0"/)
      expect(incomeForm).toMatch(/name="budget\[budgeted_spending\]"[^>]*value=""/)

      expect((await update(spendingMonth,{'budget[budgeted_spending]':'500'})).status).toBe(303)
      expect(await amounts(spendingMonth)).toEqual({expected_income:null,budgeted_spending:'500',initialized:1})
      const overview = await web(path(spendingMonth),owner)
      expect(overview.status).toBe(200)
      expect(await overview.text()).toContain('aria-label="Amount not set">—')
      expect((await update(spendingMonth,{'budget[budgeted_spending]':'0'})).status).toBe(303)
      expect(await amounts(spendingMonth)).toEqual({expected_income:null,budgeted_spending:'0',initialized:1})

      await saveBudget(db,{month:clearedMonth,expected_income:'15000',budgeted_spending:'9000'})
      await saveBudgetCategory(db,{month:clearedMonth,category_id:category,amount:'1200'})
      const allocation = await first(db,'SELECT id,amount FROM budget_categories WHERE month=? AND category_id=?',clearedMonth,category)
      expect((await update(clearedMonth,{'budget[budgeted_spending]':'   '})).status).toBe(303)
      expect(await amounts(clearedMonth)).toEqual({expected_income:'15000',budgeted_spending:null,initialized:0})
      expect(await first(db,'SELECT id,amount FROM budget_categories WHERE month=? AND category_id=?',clearedMonth,category)).toEqual(allocation)
      const bad = await update(clearedMonth,{'budget[expected_income]':'bad amount','budget[budgeted_spending]':'50'})
      expect(bad.status).toBe(422)
      expect(await amounts(clearedMonth)).toEqual({expected_income:'15000',budgeted_spending:null,initialized:0})

      const archive = await buildFamilyArchive(db,new Date().toISOString(),{})
      const records = strFromU8(unzipSync(archive)['all.ndjson']).trim().split('\n').map((line)=>JSON.parse(line) as {
        type:string;data:{start_date?:string;expected_income?:string|null;budgeted_spending?:string|null}
      })
      const budget = (month:string)=>records.find(({type,data})=>type==='Budget'&&data.start_date===month+'-01')?.data
      expect(budget(incomeMonth)).toMatchObject({expected_income:'0.0',budgeted_spending:null})
      expect(budget(spendingMonth)).toMatchObject({expected_income:null,budgeted_spending:'0.0'})
      expect(budget(clearedMonth)).toMatchObject({expected_income:'15000.0',budgeted_spending:null})
      expect((await update(clearedMonth,{'budget[expected_income]':''})).status).toBe(303)
      expect(await amounts(clearedMonth)).toEqual({expected_income:null,budgeted_spending:null,initialized:0})
    } finally {
      await db.batch([sql(db,'DELETE FROM budgets WHERE month IN (?,?,?)',incomeMonth,spendingMonth,clearedMonth),
        sql(db,'DELETE FROM categories WHERE id=?',category),touchLedger(db)])
    }
  })

  test('keeps staged imports out of budget history until their entries are published', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'Budget published records',type:'depository',currency:'VND'})
    const category = await saveLabel(db,'categories',{name:'Published budget category',classification:'expense'})
    const importId = await createDraft(db,'owner',{kind:'transactions',filename:'staged-budget.csv',headers:['date','amount']})
    const oldDate = shiftDate(minimumEntryDate(),1)
    try {
      await saveTransaction(db,{account_id:account,name:'Published expense',amount:'1000',date:today(),currency:'VND',category_id:category})
      const before = await budgetEstimates(db)
      const earliest = await oldestBudgetMonth(db)
      await db.batch([
        sql(db,"UPDATE imports SET status='processing' WHERE id=?",importId),
        insertEntry(db,crypto.randomUUID(),{accountId:account,category,date:oldDate,name:'Staged expense',amount:'9000',currency:'VND',importId}),
        touchLedger(db),
      ])
      const guess = async()=> (await categoryBudgetEstimates(db,[category])).get(category)
      expect(await budgetEstimates(db)).toEqual(before)
      expect(await oldestBudgetMonth(db)).toBe(earliest)
      expect(await guess()).toEqual({median:'1000',average:'1000'})

      await sql(db,"UPDATE imports SET status='failed',failure_kind='import' WHERE id=?",importId).run()
      expect(await guess()).toEqual({median:'1000',average:'1000'})
      await db.batch([sql(db,"UPDATE imports SET status='complete',failure_kind=NULL WHERE id=?",importId),touchLedger(db)])
      expect(await guess()).toEqual({median:'5000',average:'5000'})
      expect(await oldestBudgetMonth(db)).toBe(oldDate.slice(0,7))
      await sql(db,"UPDATE imports SET status='failed',failure_kind='revert' WHERE id=?",importId).run()
      expect(await guess()).toEqual({median:'5000',average:'5000'})
    } finally {
      await db.batch([sql(db,'DELETE FROM accounts WHERE id=?',account),sql(db,'DELETE FROM imports WHERE id=?',importId),
        sql(db,'DELETE FROM categories WHERE id=?',category),touchLedger(db)])
    }
  })

  test('uses Rails transaction IDs in API create, show, update and delete routes', async () => {
    const accountId=await saveAccount(env.DB,{name:'Rails API identity account',type:'depository',currency:'VND',opening_balance:'0'})
    const key='transaction-id-write-key'
    await sql(env.DB,'INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,?,?,?,?)',await digest(key),'transaction-id-key','owner','Transaction ID test','read_write').run()
    const created=await json('/api/v1/transactions',{transaction:{account_id:accountId,name:'API domain identity',date:today(),amount:'1000',nature:'expense'}},{'X-Api-Key':key})
    expect(created.status).toBe(201)
    const body=await created.json<{id:string;name:string;created_at:string}>()
    expect(body.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    const row=await first<{id:string;transaction_id:string}>(env.DB,"SELECT id,transaction_id FROM entries WHERE name='API domain identity'")
    expect(body.id).toBe(row!.transaction_id)
    expect(body.id).not.toBe(row!.id)
    expect(await first(env.DB,'SELECT name_locked FROM entries WHERE id=?',row!.id)).toEqual({name_locked:1})
    const updated=await app.fetch(host+`/api/v1/transactions/${body.id}`,{
      method:'PATCH',headers:{'X-Api-Key':key},
      body:new URLSearchParams({'transaction[name]':'Updated API identity','transaction[nature]':'income','transaction[notes]':'Rails resource ID'}),
    })
    expect(updated.status).toBe(200)
    expect(await updated.json()).toMatchObject({id:body.id,name:'Updated API identity',notes:'Rails resource ID',classification:'expense'})
    expect(await first(env.DB,'SELECT amount FROM entries WHERE id=?',row!.id)).toEqual({amount:'1000'})
    const shown=await app.fetch(host+`/api/v1/transactions/${body.id}`,{headers:{'X-Api-Key':key}})
    expect(await shown.json()).toMatchObject({id:body.id,name:'Updated API identity'})
    const removed=await app.fetch(host+`/api/v1/transactions/${body.id}`,{method:'DELETE',headers:{Origin:host,'X-Api-Key':key}})
    expect(removed.status).toBe(200)
    expect(await first(env.DB,'SELECT id FROM entries WHERE id=?',row!.id)).toBeNull()
    await sql(env.DB,'DELETE FROM api_keys WHERE id=?','transaction-id-key').run()
  })

  test('uses Rails transaction validation, dates and amount filters without normalizing saved text', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'API request validation',type:'depository',currency:'VND'})
    const key = 'api-validation-key'
    const keyId = 'api-validation-test'
    const headers = {'X-Api-Key':key}
    const url = '/api/v1/transactions'
    const date = shiftDate(today(),-1)
    const [year,month,day] = date.split('-')
    const create = (transaction:Record<string,unknown>)=>json(url,{transaction:{account_id:account,...transaction}},headers)
    const patch = (id:string,transaction:Record<string,unknown>)=>app.fetch(host+`${url}/${id}`,{
      method:'PATCH',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({transaction}),
    })
    await sql(db,'INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,?,?,?,?)',await digest(key),keyId,'owner','API validation','read_write').run()

    try {
      const missing = await create({})
      expect(missing.status).toBe(422)
      expect(await missing.json()).toEqual({error:'validation_failed',message:'Transaction could not be created',
        errors:["Date can't be blank","Name can't be blank","Date can't be blank"]})
      const tooOld = await create({name:'Old transaction',date:minimumEntryDate()})
      expect(await tooOld.json()).toEqual({error:'validation_failed',message:'Transaction could not be created',
        errors:[`Date must be greater than ${minimumEntryDate()}`]})
      const malformed = await json(url,{name:'unwrapped'},headers)
      expect(malformed.status).toBe(400)
      expect(await malformed.json()).toEqual({error:'bad_request',message:'Required parameters are missing or invalid'})

      const created = await create({description:'  API supplied description  ',notes:'  Line one\nLine two  ',date:`${day}/${month}/${year}`})
      expect(created.status).toBe(201)
      const transaction = await created.json<{id:string;date:string;amount:string;name:string;notes:string}>()
      expect(transaction).toMatchObject({date,amount:'0 ₫',name:'  API supplied description  ',notes:'  Line one\nLine two  '})

      const invalid = await patch(transaction.id,{name:'',date:'not a date'})
      expect(invalid.status).toBe(422)
      expect(await invalid.json()).toEqual({error:'validation_failed',message:'Transaction could not be updated',
        errors:["Date can't be blank","Name can't be blank","Date can't be blank"]})
      const revised = await patch(transaction.id,{notes:'',date:`${year}-${Number(month)}-${Number(day)}`})
      expect(revised.status).toBe(200)
      expect(await revised.json()).toMatchObject({date,notes:'',name:'  API supplied description  '})

      await saveTransaction(db,{account_id:account,name:'Above zero',amount:'0.0001',currency:'VND',date})
      const list = await app.fetch(host+url+'?'+new URLSearchParams({account_id:account,start_date:`${day}/${month}/${year}`,
        end_date:`${year}-${Number(month)}-${Number(day)}`,min_amount:'0.00001 VND'}),{headers})
      expect(list.status).toBe(200)
      const data = await list.json<{transactions:{name:string}[];pagination:{total_count:number}}>()
      expect(data.pagination.total_count).toBe(1)
      expect(data.transactions.map(({name})=>name)).toEqual(['Above zero'])
      await saveTransaction(db,{account_id:account,name:'Below zero',amount:'-0.0001',currency:'VND',date})
      const upper = await app.fetch(host+url+'?'+new URLSearchParams({account_id:account,max_amount:'-0.00001'}),{headers})
      expect(await upper.json()).toMatchObject({transactions:[{name:'Below zero'}],pagination:{total_count:1}})
      const invalidDate=await app.fetch(host+url+'?start_date=invalid',{headers})
      expect(invalidDate.status).toBe(500)
      expect(await invalidDate.json()).toEqual({error:'internal_server_error',message:'Error: invalid date'})

      await sql(db,"UPDATE api_keys SET scope='read' WHERE id=?",keyId).run()
      const forbidden = await patch(transaction.id,{name:'Forbidden'})
      expect(forbidden.status).toBe(403)
      expect(await forbidden.json()).toEqual({error:'insufficient_scope',message:"This action requires the 'write' scope"})
      const invalidBearer = await app.fetch(host+url,{headers:{...headers,Authorization:'Bearer no-valid-token'}})
      expect(invalidBearer.status).toBe(401)
      expect(await invalidBearer.json()).toEqual({error:'unauthorized',message:'Access token is invalid, expired, or missing required scope'})
    } finally {
      await db.batch([sql(db,'DELETE FROM accounts WHERE id=?',account),sql(db,'DELETE FROM api_keys WHERE id=?',keyId),touchLedger(db)])
    }
  })

  test('mirrors Rails tag-filter projection and pagination for large and repeated API query parameters', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'API filter fixture',type:'depository',currency:'VND'})
    const labels = await Promise.all(['Một','Hai','Khác'].map((name)=>saveLabel(db,'tags',{name:`API tag ${name}`})))
    const [one,two,other] = labels
    const key = 'api-collection-filter-key'
    const keyId = 'api-collection-filter'
    const base = '/api/v1/transactions'
    const get = (path:string)=>app.fetch(host+path,{headers:{'X-Api-Key':key}})
    await sql(db,'INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,?,?,?,?)',await digest(key),keyId,'owner','API collection filters','read').run()
    try {
      const examples = [
        {name:'Chi phí một',tag_ids:[one]}, {name:'Chi phí hai',tag_ids:[one,two]}, {name:'Chi phí khác',tag_ids:[other]},
      ]
      const entries:string[] = []
      for (const [index,example] of examples.entries()) {
        entries.push(await saveTransaction(db,{...example,account_id:account,date:shiftDate(today(),index-3),currency:'VND',amount:'1'}))
      }
      const detail = async(index:number)=>{
        const entry = await first<{transaction_id:string}>(db,'SELECT transaction_id FROM ledger WHERE id=?',entries[index])
        return get(`${base}/${entry!.transaction_id}`)
      }
      const list = async(params:URLSearchParams)=>{
        const response = await get(`${base}?${params}`)
        expect(response.status).toBe(200)
        return response.json<{transactions:{name:string;tags:{id:string}[]}[];pagination:{page:number;per_page:number;total_count:number;total_pages:number}}>()
      }
      const select = new URLSearchParams([['account_id',account],['tag_ids[]',one],['tag_ids[]',two],['per_page','1']])
      for (const search of ['', 'CHI PHÍ']) {
        select.set('search',search)
        for (const [requestedPage,expectedPage,expectedName,expectedTags] of [
          ['1',1,examples[1].name,[one,two]], ['2',2,examples[0].name,[one]], ['4',2,examples[0].name,[one]],
        ] as const) {
          select.set('page',requestedPage)
          const data = await list(select)
          expect(data.pagination).toEqual({page:expectedPage,per_page:1,total_count:2,total_pages:2})
          expect(data.transactions.map(({name,tags})=>({name,ids:tags.map(({id})=>id).sort()})))
            .toEqual([{name:expectedName,ids:[...expectedTags].sort()}])
        }
      }
      const repeated = await list(new URLSearchParams([['account_id',account],['tag_ids',two],['tag_ids',one]]))
      expect(repeated.transactions.map(({name,tags})=>({name,ids:tags.map(({id})=>id)})))
        .toEqual([{name:examples[1].name,ids:[one]},{name:examples[0].name,ids:[one]}])
      expect(await (await detail(1)).json()).toMatchObject({tags:expect.arrayContaining([{id:two,name:'API tag Hai',color:'#e99537'}])})

      const large = new URLSearchParams([['account_id',' ']])
      for (const id of [...Array.from({length:26},()=>crypto.randomUUID()),account]) large.append('account_ids[]',id)
      expect((await list(large)).pagination.total_count).toBe(3)
      expect((await list(new URLSearchParams([['account_id[]',account],['tag_ids[]','']]))).transactions).toEqual([])
      expect((await list(new URLSearchParams([['account_id[]',account]]))).pagination.total_count).toBe(3)
      const accounts = await get('/api/v1/accounts?per_page=100&per_page=2')
      expect(await accounts.json()).toMatchObject({pagination:{per_page:2}})
    } finally {
      await db.batch([sql(db,'DELETE FROM accounts WHERE id=?',account),sql(db,'DELETE FROM tags WHERE id IN (SELECT value FROM json_each(?))',JSON.stringify(labels)),
        sql(db,'DELETE FROM api_keys WHERE id=?',keyId),touchLedger(db)])
    }
  })

  test('preserves long Rails API transaction text and applies large tag sets atomically', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'Long API transaction fixture',type:'depository',currency:'VND'})
    const labels = await Promise.all(Array.from({length:27},(_,index)=>saveLabel(db,'tags',{name:`Large API tag ${index}`})))
    const key = 'api-large-entry-write-key'
    const keyId = 'api-large-entry-write'
    const headers = {'X-Api-Key':key}
    const url = '/api/v1/transactions'
    const name = 'n'.repeat(300)
    const notes = 'm'.repeat(5000)
    await sql(db,'INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,?,?,?,?)',await digest(key),keyId,'owner','API large entry','read_write').run()
    try {
      const response = await json(url,{transaction:{account_id:account,date:today(),name,notes,tag_ids:['',...labels]}},headers)
      expect(response.status).toBe(201)
      const created = await response.json<{id:string;name:string;notes:string;tags:{id:string}[]}>()
      expect(created.name).toBe(name)
      expect(created.notes).toBe(notes)
      expect(created.tags.map(({id})=>id).sort()).toEqual([...labels].sort())
      const patch = async(transaction:Record<string,unknown>)=>app.fetch(host+`${url}/${created.id}`,{
        method:'PATCH',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({transaction}),
      })
      const unchanged = await patch({amount:'219000',tag_ids:[]})
      expect(unchanged.status).toBe(200)
      expect(await unchanged.json()).toMatchObject({name,notes,amount:'219.000 ₫',tags:created.tags})
      const cleared = await patch({tag_ids:['']})
      expect(cleared.status).toBe(200)
      expect(await cleared.json()).toMatchObject({name,notes,tags:[]})
    } finally {
      await db.batch([sql(db,'DELETE FROM accounts WHERE id=?',account),sql(db,'DELETE FROM tags WHERE id IN (SELECT value FROM json_each(?))',JSON.stringify(labels)),
        sql(db,'DELETE FROM api_keys WHERE id=?',keyId),touchLedger(db)])
    }
  })

  test('scopes account pages and transaction IDs to the authenticated household', async () => {
    const db = env.DB
    const own = await Promise.all(['000 API Alpha','000 API beta','000 API Zulu'].map((name)=>saveAccount(db,{name,type:'depository',currency:'VND'})))
    const other = await saveAccount(db,{name:'000 API A foreign household',type:'depository',currency:'VND'})
    const foreignFamily = crypto.randomUUID()
    const foreignEntry = await saveTransaction(db,{account_id:other,name:'Foreign transaction',amount:'100',currency:'VND',date:today()})
    const foreignId = (await first<{transaction_id:string}>(db,'SELECT transaction_id FROM entries WHERE id=?',foreignEntry))!.transaction_id
    const category = await saveLabel(db,'categories',{name:'Foreign API category',classification:'expense'})
    const key = 'api-family-boundary-key'
    const keyId = 'api-family-boundary-test'
    const headers = {'X-Api-Key':key}
    await db.batch([sql(db,'UPDATE accounts SET family_id=? WHERE id=?',foreignFamily,other),
      sql(db,'UPDATE categories SET family_id=? WHERE id=?',foreignFamily,category),
      sql(db,'INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,?,?,?,?)',await digest(key),keyId,'owner','API scope','read_write'),touchLedger(db)])
    try {
      const accounts = await app.fetch(host+'/api/v1/accounts.json?per_page=3',{headers})
      expect(accounts.status).toBe(200)
      const data = await accounts.json<{accounts:{name:string}[]}>()
      expect(data.accounts.map(({name})=>name)).toEqual(['000 API Alpha','000 API Zulu','000 API beta'])
      const transactions = await app.fetch(host+`/api/v1/transactions?account_id=${other}`,{headers})
      expect(await transactions.json()).toMatchObject({transactions:[],pagination:{total_count:0}})
      for (const method of ['GET','PATCH','DELETE']) {
        const response = await app.fetch(host+`/api/v1/transactions/${foreignId}`,{method,headers})
        expect(response.status).toBe(404)
        expect(await response.json()).toEqual({error:'not_found',message:'Transaction not found'})
      }
      expect(await first(db,'SELECT name FROM entries WHERE id=?',foreignEntry)).toEqual({name:'Foreign transaction'})
      const outsideAccount = await json('/api/v1/transactions',{transaction:{account_id:other,name:'Unowned account',date:today()}},headers)
      expect(outsideAccount.status).toBe(500)
      expect(await outsideAccount.json()).toEqual({error:'internal_server_error',message:`Error: Couldn't find Account with 'id'=${other}`})
      const outsideCategory = await json('/api/v1/transactions',{transaction:{account_id:own[0],category_id:category,name:'Unowned category',date:today()}},headers)
      expect(outsideCategory.status).toBe(422)
      expect(await outsideCategory.json()).toMatchObject({error:'validation_failed',errors:['Category not found.']})
    } finally {
      await db.batch([sql(db,'DELETE FROM accounts WHERE id IN (SELECT value FROM json_each(?))',JSON.stringify([...own,other])),
        sql(db,'DELETE FROM categories WHERE id=?',category),sql(db,'DELETE FROM api_keys WHERE id=?',keyId),touchLedger(db)])
    }
  })

  test('reconciles balances through preview and confirmation routes', async () => {
    const accountId=await saveAccount(env.DB,{name:'Reconciliation cash',type:'depository',opening_balance:'100000',currency:'VND',opening_date:'2024-01-01'})
    expect((await web(`/valuations/new?account_id=${accountId}`,owner)).status).toBe(200)
    const preview=await form('/valuations/confirm_create',{
      'entry[account_id]':accountId,'entry[date]':today(),'entry[amount]':'150000',
    },owner)
    expect(preview.status).toBe(200)
    expect(await preview.text()).toContain('Confirm new balance')
    expect((await form('/valuations',{
      'entry[account_id]':accountId,'entry[date]':today(),'entry[amount]':'150000',
    },owner)).status).toBe(303)
    const valuation=await first<{id:string}>(env.DB,"SELECT id FROM entries WHERE account_id=? AND kind='valuation' AND valuation_type='reconciliation' ORDER BY date DESC",accountId)
    const updatePreview=await form(`/valuations/${valuation!.id}/confirm_update`,{
      'entry[account_id]':accountId,'entry[date]':today(),'entry[amount]':'175000',
    },owner)
    expect(updatePreview.status).toBe(200)
    expect((await form(`/valuations/${valuation!.id}`,{
      'entry[account_id]':accountId,'entry[date]':today(),'entry[amount]':'175000',
    },owner)).status).toBe(303)
    expect(await first(env.DB,'SELECT amount FROM entries WHERE id=?',valuation!.id)).toEqual({amount:'175000'})
    const deleteDate=shiftDate(today(),-1)
    const secondValuation=await form('/valuations',{account_id:accountId,date:deleteDate,amount:'160000'},owner)
    expect(secondValuation.status).toBe(303)
    const secondValuationId=(await first<{id:string}>(env.DB,"SELECT id FROM entries WHERE account_id=? AND kind='valuation' AND date=?",accountId,deleteDate))!.id
    const detail=await web(`/valuations/${secondValuationId}`,owner)
    expect(await detail.text()).toContain(`action="/valuations/${secondValuationId}"`)
    const deleted=await app.fetch(host+`/valuations/${secondValuationId}`,{method:'DELETE',redirect:'manual',headers:{Origin:host,Cookie:owner}})
    expect(deleted.status).toBe(303)
    expect(await first(env.DB,'SELECT id FROM entries WHERE id=?',secondValuationId)).toBeNull()
  })

  test('keeps the Rails account detail route and activity available during scheduled deletion',async()=>{
    const db=env.DB
    const account=await saveAccount(db,{name:'Pending deletion account detail',type:'depository',currency:'VND',opening_balance:'50000'})
    const entry='pending-deletion-account-detail-entry'
    await db.batch([
      insertEntry(db,entry,{accountId:account,date:today(),name:'Visible until account deletion',amount:'-12500',currency:'VND'}),
      sql(db,"UPDATE accounts SET status='pending_deletion',deletion_status='pending_deletion' WHERE id=?",account),
      touchLedger(db),
    ])
    try {
      const response=await web(`/accounts/${account}`,owner)
      expect(response.status).toBe(200)
      const markup=await response.text()
      expect(markup).toContain('Pending deletion account detail')
      expect(markup).toContain('Visible until account deletion')
    } finally {
      await db.batch([sql(db,'DELETE FROM accounts WHERE id=?',account),touchLedger(db)])
    }
  })

  test('keeps valuation and holdings flows available for accounts pending deletion',async()=>{
    const db=env.DB
    const account=await saveAccount(db,{name:'Pending investment detail',type:'investment',currency:'VND',opening_balance:'0'})
    await saveSecurity(db,{ticker:'PEND',name:'Pending security',currency:'VND'})
    const security=(await first<{id:string}>(db,"SELECT id FROM securities WHERE ticker='PEND'"))!.id
    await saveTrade(db,{account_id:account,security_id:security,date:today(),quantity:'2',price:'50000',side:'buy',currency:'VND'})
    await sql(db,"UPDATE accounts SET status='pending_deletion',deletion_status='pending_deletion' WHERE id=?",account).run()
    try {
      const holdings=await web(`/holdings?account_id=${account}`,owner)
      expect(holdings.status).toBe(200)
      expect(await holdings.text()).toContain('PEND')

      const holding=await web(`/holdings/${encodeURIComponent(account+'~'+security)}`,owner)
      expect(holding.status).toBe(200)
      expect(await holding.text()).toContain('Pending security')

      const values={'entry[account_id]':account,'entry[date]':today(),'entry[amount]':'125000'}
      const preview=await form('/valuations/confirm_create',values,owner)
      expect(preview.status).toBe(200)
      expect((await form('/valuations',values,owner)).status).toBe(303)
      const valuation=(await first<{id:string}>(db,"SELECT id FROM entries WHERE account_id=? AND kind='valuation' AND valuation_type='reconciliation'",account))!
      expect(await first(db,'SELECT amount FROM entries WHERE id=?',valuation.id)).toEqual({amount:'125000'})
      const updatePreview=await form(`/valuations/${valuation.id}/confirm_update`,{
        'entry[date]':today(),'entry[amount]':'130000',
      },owner)
      expect(updatePreview.status).toBe(200)
      expect((await form(`/valuations/${valuation.id}`,{'entry[date]':today(),'entry[amount]':'130000'},owner)).status).toBe(303)
      expect(await first(db,'SELECT amount FROM entries WHERE id=?',valuation.id)).toEqual({amount:'130000'})
      expect((await app.fetch(host+`/valuations/${valuation.id}`,{method:'DELETE',redirect:'manual',headers:{Origin:host,Cookie:owner}})).status).toBe(303)
      expect(await first(db,'SELECT id FROM entries WHERE id=?',valuation.id)).toBeNull()

      const holdingPath=`/holdings/${encodeURIComponent(account+'~'+security)}`
      expect((await app.fetch(host+holdingPath,{method:'DELETE',redirect:'manual',headers:{Origin:host,Cookie:owner}})).status).toBe(303)
      expect(await first(db,"SELECT id FROM entries WHERE account_id=? AND kind='trade' AND security_id=?",account,security)).toBeNull()
    } finally {
      await db.batch([sql(db,'DELETE FROM accounts WHERE id=?',account),touchLedger(db)])
      await sql(db,'DELETE FROM securities WHERE id=?',security).run()
    }
  })

  test('formats valuation confirmation dates like Rails regardless of household locale',async()=>{
    const db=env.DB
    const account=await saveAccount(db,{name:'Valuation locale fixture',type:'depository',currency:'VND'})
    await sql(db,"UPDATE family_preferences SET locale='fr' WHERE id=1").run()
    try {
      const preview=await form('/valuations/confirm_create',{
        'entry[account_id]':account,'entry[date]':'2024-03-05','entry[amount]':'1200',
      },owner)
      expect(preview.status).toBe(200)
      expect(await preview.text()).toContain('March 05, 2024')
    } finally {
      await db.batch([
        sql(db,"UPDATE family_preferences SET locale='en' WHERE id=1"),
        sql(db,'DELETE FROM accounts WHERE id=?',account),
        touchLedger(db),
      ])
    }
  })

  test('pins valuation previews and updates to the owning account and preserves Rails conflict status', async () => {
    const firstId=await saveAccount(env.DB,{name:'Pinned valuation account',type:'investment',opening_balance:'0',currency:'VND',opening_date:'2024-01-01'})
    const secondId=await saveAccount(env.DB,{name:'Forged valuation account',type:'investment',opening_balance:'0',currency:'VND',opening_date:'2024-01-01'})
    await form('/valuations',{account_id:firstId,date:today(),amount:'1000'},owner)
    const valuation=await first<{id:string}>(env.DB,"SELECT id FROM entries WHERE account_id=? AND kind='valuation' AND valuation_type='reconciliation'",firstId)
    const preview=await form(`/valuations/${valuation!.id}/confirm_update`,{
      'entry[account_id]':secondId,'entry[date]':today(),'entry[amount]':'2000',
    },owner)
    expect(await preview.text()).toContain('Pinned valuation account')
    const update=await form(`/valuations/${valuation!.id}`,{
      'entry[account_id]':secondId,'entry[date]':today(),'entry[amount]':'2000',
    },owner)
    expect(update.headers.get('location')?.split('?')[0]).toBe(`/accounts/${firstId}`)
    expect(await first(env.DB,'SELECT account_id,amount,currency FROM entries WHERE id=?',valuation!.id))
      .toEqual({account_id:firstId,amount:'2000',currency:'VND'})
    const oldDate=shiftDate(today(),-1)
    await form('/valuations',{account_id:firstId,date:oldDate,amount:'1500'},owner)
    const streamType = 'text/vnd.turbo-stream.html'
    const source = { Cookie:owner, Origin:host, Accept:`${streamType}, text/html` }
    const invalidFields = { 'entry[account_id]':firstId, 'entry[date]':oldDate, 'entry[amount]':'not an amount' }
    const invalidPreview = await app.fetch(host + '/valuations/confirm_create', {
      method:'POST', headers:{ ...source, 'Turbo-Frame':'modal' }, body:new URLSearchParams(invalidFields),
    })
    expect(invalidPreview.status).toBe(422)
    expect(invalidPreview.headers.get('Content-Type')).toContain('text/html')
    const invalidModal = await invalidPreview.text()
    expect(invalidModal).toContain('<turbo-frame id="modal">')
    expect(invalidModal).toContain('action="/valuations/confirm_create"')
    expect(invalidModal).toContain('role="alert"')
    expect(invalidModal).toContain('value="not an amount"')

    const invalidCommit = await app.fetch(host + '/valuations', {
      method:'POST', headers:source, body:new URLSearchParams(invalidFields),
    })
    expect(invalidCommit.status).toBe(422)
    expect(invalidCommit.headers.get('Content-Type')).toContain(streamType)
    expect(await invalidCommit.text()).toContain('action="replace" target="modal"')

    const collision=await app.fetch(host + `/valuations/${valuation!.id}`, {
      method:'POST', headers:source,
      body:new URLSearchParams({ _method:'patch', 'entry[date]':oldDate, 'entry[amount]':'3000', 'entry[notes]':'Saved independently' }),
    })
    expect(collision.status).toBe(422)
    expect(collision.headers.get('Content-Type')).toContain(streamType)
    const conflictDrawer = await collision.text()
    expect(conflictDrawer).toContain('action="update" target="modal"')
    expect(conflictDrawer).toContain('action="replace" target="drawer"')
    expect(conflictDrawer).toContain('This account already has a valuation for this date.')
    expect(conflictDrawer).toContain(`value="${oldDate}"`)
    expect(conflictDrawer).toContain('value="3000"')
    expect(await first(env.DB, 'SELECT date, amount, notes FROM entries WHERE id=?', valuation!.id))
      .toEqual({ date:today(), amount:'2000', notes:'Saved independently' })
  })

  test('redirects Turbo valuation creates back to Activity and updates the drawer and row on edits', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'Turbo valuation fixture',type:'depository',currency:'VND',opening_balance:'100000'})
    const activity = `/accounts/${account}?tab=activity`
    const headers = {Cookie:owner,Origin:host,Referer:host+activity,Accept:'text/vnd.turbo-stream.html, text/html'}
    const submit = (path:string,method:string,fields:Record<string,string>,extra:Record<string,string>={})=>app.fetch(host+path,{
      method,redirect:'manual',headers:{...headers,...extra},body:new URLSearchParams(fields),
    })

    try {
      const created = await submit('/valuations','POST',{'entry[account_id]':account,'entry[date]':today(),'entry[amount]':'150000'},{'Turbo-Frame':'modal'})
      expect(created.status).toBe(200)
      expect(created.headers.get('Content-Type')).toContain('text/vnd.turbo-stream.html')
      expect(await created.text()).toContain(`action="redirect" target="${activity}&amp;notice=Account+updated"`)
      const row = (await first<{id:string;valuation_id:string}>(db,"SELECT id,valuation_id FROM entries WHERE account_id=? AND valuation_type='reconciliation'",account))!
      const path = `/valuations/${row.id}`
      const drawer = await app.fetch(host+path,{headers:{Cookie:owner,'Turbo-Frame':'drawer'}})
      expect(await drawer.text()).toContain(`<header id="header_entry_${row.id}"`)

      const movedDate = shiftDate(today(),-1)
      const preview = await submit(`${path}/confirm_update`,'POST',{'entry[date]':movedDate,'entry[amount]':'175000'},{'Turbo-Frame':'modal'})
      const previewMarkup = await preview.text()
      expect(previewMarkup).toContain('turbo:submit-end-&gt;DS--dialog#closeOnSuccess')
      expect(previewMarkup).toContain(`data-account-page-id-value="container_account_${account}"`)
      const updated = await submit(path,'PATCH',{'entry[date]':movedDate,'entry[amount]':'175000'})
      expect(updated.status).toBe(200)
      expect(updated.headers.get('Content-Type')).toContain('text/vnd.turbo-stream.html')
      const replacement = await updated.text()
      expect(replacement).toContain(`action="replace" target="header_entry_${row.id}"`)
      expect(replacement).toContain(`action="replace" target="entry_${row.id}"`)
      expect(replacement).toContain(`id="valuation_${row.valuation_id}"`)
      expect(replacement.match(/175\.000 ₫/g)).toHaveLength(2)

      const accountPageId = `container_account_${account}`
      const page = await app.fetch(host+activity,{headers:{Cookie:owner,'Turbo-Frame':accountPageId}})
      const refreshedPage = await page.text()
      expect(refreshedPage).toMatch(/^<turbo-frame id="container_account_[^"]+"/)
      expect(refreshedPage).toContain(`id="entries_${movedDate}_account_${account}"`)
      expect(refreshedPage).toContain('175.000 ₫')

      const notes = await submit(path,'PATCH',{'entry[date]':today(),'entry[notes]':'  Saved on blur  '},{'Turbo-Frame':'drawer'})
      expect(notes.status).toBe(200)
      expect(await notes.text()).toContain(`action="replace" target="entry_${row.id}"`)
      expect(await first(db,'SELECT date,amount,notes FROM entries WHERE id=?',row.id))
        .toEqual({date:movedDate,amount:'175000',notes:'  Saved on blur  '})
      const removed = await submit(path,'DELETE',{})
      expect(removed.status).toBe(303)
      expect(removed.headers.get('Location')).toBe(`${activity}&notice=Entry+deleted`)
    } finally {
      await db.batch([sql(db,'DELETE FROM accounts WHERE id=?',account),touchLedger(db)])
    }
  })

  test('adjusts cash opening anchors by delta when reconciling depository and card accounts', async () => {
    const checking=await form('/depositories',{'account[name]':'Cash anchor fixture','account[balance]':'1000','account[currency]':'VND'},owner)
    const card=await form('/credit_cards',{'account[name]':'Card anchor fixture','account[balance]':'1000','account[currency]':'VND'},owner)
    const checkingId=checking.headers.get('location')!.split('?')[0].split('/').pop()!
    const cardId=card.headers.get('location')!.split('?')[0].split('/').pop()!
    await form('/transactions',{name:'Cash anchor expense',account_id:checkingId,date:today(),amount:'100',nature:'expense'},owner)
    await form('/transactions',{name:'Card anchor expense',account_id:cardId,date:today(),amount:'100',nature:'expense'},owner)
    expect((await env.COMPUTE.getByName('report').report()).accounts.find((account)=>account.id===checkingId)?.balance).toBe('900')
    expect((await env.COMPUTE.getByName('report').report()).accounts.find((account)=>account.id===cardId)?.balance).toBe('1100')
    expect((await form(`/depositories/${checkingId}`,{'account[name]':'Cash anchor fixture','account[balance]':'1000'},owner)).status).toBe(303)
    expect((await form(`/credit_cards/${cardId}`,{'account[name]':'Card anchor fixture','account[balance]':'1000'},owner)).status).toBe(303)
    expect(await first(env.DB,"SELECT amount FROM entries WHERE account_id=? AND kind='valuation' AND valuation_type='opening_anchor'",checkingId)).toEqual({amount:'1100'})
    expect(await first(env.DB,"SELECT amount FROM entries WHERE account_id=? AND kind='valuation' AND valuation_type='opening_anchor'",cardId)).toEqual({amount:'900'})
    expect(await first(env.DB,"SELECT COUNT(*) AS count FROM entries WHERE account_id IN (?,?) AND kind='valuation' AND valuation_type='reconciliation'",checkingId,cardId))
      .toEqual({count:0})
    const report=await env.COMPUTE.getByName('report').report()
    expect(report.accounts.find((account)=>account.id===checkingId)?.balance).toBe('1000')
    expect(report.accounts.find((account)=>account.id===cardId)?.balance).toBe('1000')
  })

  test('edits credit card details with Rails decimal precision and saves reconciliation atomically', async () => {
    const db = env.DB
    const newCard = await app.fetch(host+'/credit_cards/new',{headers:{Cookie:owner,'Turbo-Frame':'modal'}})
    expect(newCard.status).toBe(200)
    const markup = await newCard.text()
    expect(markup).toContain('Enter credit card details')
    expect(markup).toContain('Available credit')
    expect(markup).toContain('Minimum payment')
    expect(markup).toMatch(/name="account\[accountable_attributes\]\[apr\]"[^>]*step="0\.01"/)
    expect(markup).toMatch(/name="account\[accountable_attributes\]\[expiration_date\]" type="date"/)

    const created = await form('/credit_cards',{
      'account[name]':'Card form validation fixture','account[balance]':'1000','account[currency]':'USD',
      'account[accountable_attributes][available_credit]':'5000.126','account[accountable_attributes][minimum_payment]':'25.505',
      'account[accountable_attributes][apr]':'15.985','account[accountable_attributes][expiration_date]':'2030-12-01',
      'account[accountable_attributes][annual_fee]':'99.005',
    },owner)
    expect(created.status).toBe(303)
    const id = created.headers.get('Location')!.split('?')[0].split('/').at(-1)!
    try {
      const stored = (await first<{accountable_id:string;details:string}>(db,'SELECT accountable_id,details FROM accounts WHERE id=?',id))!
      expect(JSON.parse(stored.details)).toMatchObject({available_credit:'5000.13',minimum_payment:'25.51',apr:'15.99',
        expiration_date:'2030-12-01',annual_fee:'99.01'})
      const editor = await app.fetch(host+`/credit_cards/${id}/edit`,{headers:{Cookie:owner,'Turbo-Frame':'modal'}})
      expect(await editor.text()).toContain(`name="account[accountable_attributes][id]" value="${stored.accountable_id}"`)
      await saveValuation(db,{account_id:id,date:shiftDate(today(),-1),amount:'1500'})

      const accountPage = `/accounts/${id}?per_page=10`
      const patch = (fields:Record<string,string>) => app.fetch(host+`/credit_cards/${id}`,{method:'PATCH',redirect:'manual',
        headers:{Cookie:owner,Origin:host,Referer:host+accountPage,'Turbo-Frame':'modal'},
        body:new URLSearchParams({'account[accountable_attributes][id]':stored.accountable_id,...fields})})
      const invalid = await patch({'account[name]':'Uncommitted name','account[balance]':'2000','account[accountable_attributes][expiration_date]':'2030-02-30'})
      expect(invalid.status).toBe(422)
      const retry = await invalid.text()
      expect(retry).toContain('Enter a valid date in YYYY-MM-DD format.')
      expect(retry).toContain('value="2030-02-30"')
      expect(await first(db,'SELECT name FROM accounts WHERE id=?',id)).toEqual({name:'Card form validation fixture'})
      expect(await first(db,"SELECT id FROM ledger WHERE account_id=? AND kind='valuation' AND date=?",id,today())).toBeNull()

      const updated = await patch({'account[name]':'Updated credit card','account[balance]':'2000','account[currency]':'VND',
        'account[accountable_attributes][apr]':'14.995','account[accountable_attributes][expiration_date]':'','account[accountable_attributes][annual_fee]':'0'})
      expect(updated.headers.get('Location')).toBe(accountPage+'&notice=Credit+card+account+updated')
      expect(await first(db,'SELECT name,currency,opening_balance FROM accounts WHERE id=?',id))
        .toEqual({name:'Updated credit card',currency:'USD',opening_balance:'1000'})
      expect(await first(db,"SELECT amount,valuation_type FROM ledger WHERE account_id=? AND kind='valuation' AND date=?",id,today()))
        .toEqual({amount:'2000',valuation_type:'reconciliation'})
      const archive = unzipSync(await buildFamilyArchive(db,new Date().toISOString(),{}))
      const saved = strFromU8(archive['all.ndjson']).trim().split('\n').map((line)=>JSON.parse(line))
        .find((record)=>record.type==='Account' && record.data.id===id)
      expect(saved.data.accountable).toMatchObject({id:stored.accountable_id,available_credit:'5000.13',minimum_payment:'25.51',
        apr:'15.0',expiration_date:null,annual_fee:'0.0',locked_attributes:{annual_fee:expect.any(String)}})
    } finally {
      await db.batch([sql(db,'DELETE FROM accounts WHERE id=?',id),touchLedger(db)])
    }
  })

  test('rebuilds a missing credit card opening anchor from the ledger delta', async () => {
    const db = env.DB
    const day = shiftDate(today(),-1200)
    const id = await saveAccount(db,{name:'Legacy card without anchor',type:'credit_card',currency:'VND',opening_balance:'9999'},undefined,{createOpeningAnchor:false})
    try {
      await saveTransaction(db,{account_id:id,name:'Legacy card expense',date:day,amount:'100',currency:'VND'})
      const target = await form(`/credit_cards/${id}`,{'account[balance]':'200'},owner)
      expect(target.status).toBe(303)
      expect(await first(db,"SELECT amount,date FROM ledger WHERE account_id=? AND valuation_type='opening_anchor'",id))
        .toEqual({amount:'100',date:shiftDate(day,-1)})
      const [balance] = await env.COMPUTE.getByName('report').accountsById([id])
      expect(balance.balance).toBe('200')
    } finally {
      await db.batch([sql(db,'DELETE FROM accounts WHERE id=?',id),touchLedger(db)])
    }
  })

  test('lists Rails holding metrics, links to a drawer and deletes only that account and security’s trades', async () => {
    const db = env.DB
    const account = await saveAccount(db, { name:'Holdings test brokerage', type:'investment', opening_balance:'200000', currency:'VND' })
    const other = await saveAccount(db, { name:'Holdings test second brokerage', type:'investment', currency:'VND' })
    const day = today()
    const buyDay = shiftDate(day, -2)
    const ticker = 'POSITIONPARITY'
    await saveSecurity(db, { name:'Position Parity Security', ticker, currency:'SEK' })
    const security = (await first<{ id: string }>(db, 'SELECT id FROM securities WHERE ticker=?', ticker))!.id
    const frame = `holdings_account_${account}`
    const importId = crypto.randomUUID()
    const stagedTrade = crypto.randomUUID()

    try {
      expect((await form('/exchange_rates', { from_currency:'SEK', to_currency:'VND', date:buyDay, rate:'30' }, owner)).status).toBe(303)
      expect((await form('/exchange_rates', { from_currency:'SEK', to_currency:'VND', date:day, rate:'32' }, owner)).status).toBe(303)
      await saveTrade(db, { account_id:account, security_id:security, side:'buy', date:buyDay, quantity:'10', price:'10', currency:'SEK' })
      await saveTrade(db, { account_id:account, security_id:security, side:'buy', date:shiftDate(day,-1), quantity:'20', price:'100', currency:'VND' })
      await saveTrade(db, { account_id:account, security_id:security, side:'sell', date:day, quantity:'5', price:'200', currency:'VND' })
      await saveTrade(db, { account_id:account, security_id:security, side:'buy', date:shiftDate(day,1), quantity:'7', price:'1000', currency:'VND' })
      await saveTrade(db, { account_id:other, security_id:security, side:'buy', date:day, quantity:'2', price:'200', currency:'VND' })
      await db.batch([
        sql(db, "INSERT INTO imports(id,owner_id,kind,filename,status,headers,account_id) VALUES (?,'owner','trades','pending.csv','processing','[]',?)",
          importId, account),
        insertEntry(db,stagedTrade,{accountId:account,date:day,name:'Unpublished CSV trade',kind:'trade',security,importId,
          amount:'30000',currency:'VND',quantity:'30',price:'1000'}),
      ])

      const accountPage = await web(`/accounts/${account}?tab=holdings`, owner)
      expect(accountPage.status).toBe(200)
      expect(await accountPage.text()).toContain(`id="${frame}" src="/holdings?account_id=${account}"`)
      const listing = await web(`/holdings?account_id=${account}`, owner)
      expect(listing.status).toBe(200)
      const listMarkup = await listing.text()
      expect(listMarkup).toContain(`<turbo-frame id="${frame}">`)
      expect(listMarkup).toContain('Brokerage cash')
      expect(listMarkup.match(/<a href="([^"]+)"[^>]*data-turbo-frame="_top">Market data<\/a>/)?.[1])
        .toBe(`/investments?return_to=${encodeURIComponent(`/accounts/${account}?tab=holdings`)}#security-prices`)
      expect(listMarkup).toContain('Position Parity Security')
      expect(listMarkup).toContain('25.0 shares')
      const holdingPath = listMarkup.match(/href="(\/holdings\/[^"?]+)" data-turbo-frame="drawer"/)?.[1]
      expect(holdingPath).toBeDefined()
      const before = await web(holdingPath!, owner)
      expect(before.status).toBe(200)
      const beforeMarkup = await before.text()
      expect(beforeMarkup).toMatch(/Current Market Price<\/dt><dd[^>]*>Unknown<\/dd>/)
      expect(beforeMarkup).toMatch(/Average Cost<\/dt><dd[^>]*>200 ₫<\/dd>/)
      expect(beforeMarkup).toContain('no change')
      expect(beforeMarkup).toContain(`-5 shares of ${ticker} at 200 ₫`)
      expect(beforeMarkup).toContain('Record price')

      expect((await form('/security_prices', { security_id:security, date:day, price:'15' }, owner)).status).toBe(303)
      const priced = await app.fetch(host + holdingPath, { headers:{ Cookie:owner, 'Turbo-Frame':'drawer' } })
      expect(priced.status).toBe(200)
      const pricedMarkup = await priced.text()
      expect(pricedMarkup).toContain('<turbo-frame id="drawer">')
      expect(pricedMarkup).toContain(formatMoney('15','SEK'))
      expect(pricedMarkup).toContain('6.35%')
      expect(pricedMarkup).toContain('7.000 ₫')
      expect(pricedMarkup).toContain('140.0%')
      expect(await (await web(`/holdings?account_id=${account}`,owner)).text()).toContain('(140.0%)')
      expect((await web(`/holdings/${security}?account_id=${account}`, owner)).status).toBe(200)
      expect((await form(holdingPath!, { account_id:other }, owner)).status).toBe(404)

      const removed = await app.fetch(host + holdingPath, { method:'DELETE', headers:{ Cookie:owner, Origin:host, Accept:'text/vnd.turbo-stream.html' } })
      expect(removed.status).toBe(200)
      expect(removed.headers.get('Content-Type')).toContain('text/vnd.turbo-stream.html')
      expect(await removed.text()).toContain(`action="redirect" target="/accounts/${account}?notice=Holding+deleted"`)
      expect(await rows(db, "SELECT account_id FROM ledger WHERE security_id=? AND kind='trade'", security)).toEqual([{ account_id:other }])
      expect(await first(db,'SELECT import_id,account_id FROM entries WHERE id=?',stagedTrade)).toEqual({import_id:importId,account_id:account})
      expect((await web(holdingPath!, owner)).status).toBe(404)
      await db.batch([sql(db, "UPDATE accounts SET status='disabled', active=0 WHERE id=?", other), touchLedger(db)])
      const disabled = await web(`/holdings?account_id=${other}`, owner)
      expect(disabled.status).toBe(200)
      expect(await disabled.text()).toContain('Position Parity Security')
    } finally {
      await db.batch([
        sql(db, 'DELETE FROM accounts WHERE id IN (?,?)', account, other),
        sql(db, 'DELETE FROM imports WHERE id=?', importId),
        sql(db, 'DELETE FROM securities WHERE id=?', security),
        sql(db, "DELETE FROM exchange_rates WHERE from_currency='SEK' AND to_currency='VND' AND date IN (?,?)", buyDay, day),
        touchLedger(db),
      ])
    }
  })

  test('keeps quote currencies independent from security defaults and uses the same quote in holdings and trade drawers', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'Portfolio with independent quote currency',type:'investment',currency:'VND',opening_balance:'1000000'})
    const day = today()
    const ticker = 'QUOTECURRENCY'
    await saveSecurity(db,{ticker,name:'Independent quote currency',currency:'USD'})
    const security = (await first<{id:string}>(db,'SELECT id FROM securities WHERE ticker=?',ticker))!.id
    const previous = await first<{rate:string}>(db,"SELECT rate FROM exchange_rates WHERE from_currency='USD' AND to_currency='VND' AND date=?",day)
    const compute = env.COMPUTE.getByName('report')
    const quote = (price:string,currency?:string,date=day)=>form('/security_prices',{
      security_id:security,date,price,...(currency?{currency}:{}),
    },owner)
    const currentPosition = async()=> (await compute.report()).accounts.find(({id})=>id===account)?.holdings[0]

    try {
      expect((await form('/exchange_rates',{from_currency:'USD',to_currency:'VND',date:day,rate:'25000'},owner)).status).toBe(303)
      await saveTrade(db,{account_id:account,security_id:security,side:'buy',date:shiftDate(day,-2),quantity:'2',price:'100000',currency:'VND'})
      const entry = (await first<{id:string}>(db,"SELECT id FROM entries WHERE account_id=? AND kind='trade'",account))!.id
      expect((await quote('10')).status).toBe(303)
      expect(await currentPosition()).toMatchObject({quantity:'2',price:'250000',value:'500000',currency:'VND'})

      expect((await quote('12','VND')).status).toBe(303)
      expect((await form(`/securities/${security}`,{ticker,name:'Independent quote currency',currency:'GBP'},owner)).status).toBe(303)
      expect((await quote('1',undefined,shiftDate(day,-1))).status).toBe(303)
      expect(await rows(db,'SELECT date,currency,price,quote_rank FROM market_prices WHERE security_id=? ORDER BY date,quote_rank',security)).toEqual([
        {date:shiftDate(day,-1),currency:'GBP',price:'1',quote_rank:1},
        {date:day,currency:'USD',price:'10',quote_rank:1},
        {date:day,currency:'VND',price:'12',quote_rank:2},
      ])
      expect(await currentPosition()).toMatchObject({price:'250000',value:'500000'})
      const holdingPage = await (await web(`/holdings/${account}~${security}`,owner)).text()
      const tradePage = await (await web(`/trades/${entry}`,owner)).text()
      for (const markup of [holdingPage,tradePage]) expect(markup).toContain(formatMoney('10','USD'))
      expect(holdingPage).toMatch(/Average Cost<\/dt><dd[^>]*>100\.000 ₫<\/dd>/)
      expect(holdingPage).toContain('150.0%')
      const returnTo = `/accounts/${account}?tab=holdings`
      const marketPath = `/investments?return_to=${encodeURIComponent(returnTo)}&amp;security_id=${security}#security-prices`
      expect(holdingPage.match(/<a href="([^"]+)"[^>]*data-turbo-frame="_top">Edit price<\/a>/)?.[1]).toBe(marketPath)
      const quoteForm = await (await web(marketPath.replace('&amp;','&'),owner)).text()
      expect(quoteForm).toContain(`name="return_to" value="${returnTo}"`)
      expect(quoteForm).toContain(`name="security_id" value="${security}"`)
      expect(quoteForm).toMatch(/<input[^>]*name="price"[^>]*value="10"/)
      expect(quoteForm).toContain('<option value="USD" selected="">')
      const quoteFields = {security_id:security,date:day,currency:'USD',return_to:returnTo}
      const invalid = await form('/security_prices',{...quoteFields,price:'invalid price'},owner)
      expect(invalid.status).toBe(422)
      const draft = await invalid.text()
      expect(draft).toContain('Price is invalid.')
      expect(draft).toContain(`name="return_to" value="${returnTo}"`)
      expect(draft).toMatch(/<input[^>]*name="price"[^>]*value="invalid price"/)
      const edited = await form('/security_prices',{...quoteFields,price:'11'},owner)
      expect(edited.status).toBe(303)
      expect(edited.headers.get('Location')).toBe(returnTo+'&notice=Price+saved')
      expect(await currentPosition()).toMatchObject({price:'275000',value:'550000'})
      const investments = await (await web('/investments',owner)).text()
      expect(investments).toContain('Quote currency')
      expect(investments).toContain(formatMoney('12','VND'))

      expect((await quote('0','USD')).status).toBe(303)
      expect(await currentPosition()).toMatchObject({quantity:'2',price:'0',value:'0'})
      expect(await rows(db,'SELECT currency,price FROM market_prices WHERE security_id=? AND date=? ORDER BY quote_rank',security,day))
        .toEqual([{currency:'USD',price:'0'},{currency:'VND',price:'12'}])
      const worthless = await (await web(`/holdings?account_id=${account}`,owner)).text()
      expect(worthless).toContain('(-100.0%)')
      expect(worthless).not.toContain('Missing data')
      expect((await quote('0','EUR')).status).toBe(303)
      expect(await first(db,'SELECT currency,price FROM market_prices WHERE security_id=? AND date=? AND quote_rank=1',security,day))
        .toEqual({currency:'EUR',price:'0'})
    } finally {
      await db.batch([
        sql(db,'DELETE FROM accounts WHERE id=?',account),sql(db,'DELETE FROM securities WHERE id=?',security),
        previous ? sql(db,"UPDATE exchange_rates SET rate=? WHERE from_currency='USD' AND to_currency='VND' AND date=?",previous.rate,day)
          : sql(db,"DELETE FROM exchange_rates WHERE from_currency='USD' AND to_currency='VND' AND date=?",day),
        touchLedger(db),
      ])
    }
  })

  test('mirrors the Rails account picker and form steps for cash, investments, crypto and other accounts', async () => {
    const modal = (path:string) => app.fetch(host+path,{headers:{Cookie:owner,'Turbo-Frame':'modal'}})
    const picker = await modal('/accounts/new')
    expect(picker.status).toBe(200)
    const choices = await picker.text()
    expect(choices).toContain('What would you like to add?')
    expect(choices).toContain('data-controller="list-keyboard-navigation"')
    expect([...choices.matchAll(/href="\/([a-z_]+)\/new\?step=method_select/g)].map((match)=>match[1])).toEqual([
      'depositories','investments','cryptos','properties','vehicles','credit_cards','loans','other_assets','other_liabilities',
    ])
    const importPath = '/imports?import%5Btype%5D=AccountImport'
    expect(choices).toContain(`method="post" action="${importPath}" data-turbo-frame="_top"`)
    const imported = await form(importPath,{},owner)
    expect(imported.status).toBe(303)
    const importId = imported.headers.get('Location')!.split('/')[2]
    try {
      expect(imported.headers.get('Location')).toBe(`/imports/${importId}/upload`)
      expect(await first(env.DB,'SELECT kind,status FROM imports WHERE id=?',importId)).toEqual({kind:'accounts',status:'draft'})
    } finally {
      await sql(env.DB,'DELETE FROM imports WHERE id=?',importId).run()
    }
    const assetChoices = await (await modal('/accounts/new?classification=asset&return_to=%2Ftransactions')).text()
    expect(assetChoices).toContain('href="/other_assets/new?step=method_select&amp;return_to=%2Ftransactions"')
    expect(assetChoices).not.toContain('/other_liabilities/new')
    expect(assetChoices).not.toContain('Import accounts')

    for (const [path,type,heading,subtypePrompt] of [
      ['depositories','Depository','Enter account balance','Select account type'],
      ['investments','Investment','Enter account balance','Select investment type'],
      ['cryptos','Crypto','Enter account balance',null],
      ['other_assets','OtherAsset','Enter asset details',null],
      ['other_liabilities','OtherLiability','Enter liability details',null],
    ] as const) {
      const firstStep = await modal(`/${path}/new?step=method_select&return_to=%2Ftransactions`)
      expect(firstStep.status).toBe(200)
      const firstMarkup = await firstStep.text()
      let editor = firstMarkup
      if (type==='Depository' || type==='Investment' || type==='Crypto') {
        expect(firstMarkup).toContain('How would you like to add it?')
        expect(firstMarkup).toContain(`href="/${path}/new?return_to=%2Ftransactions"`)
        expect(firstMarkup).toContain('href="/accounts/new?return_to=%2Ftransactions"')
        editor = await (await modal(`/${path}/new?return_to=%2Ftransactions`)).text()
      } else {
        expect(firstMarkup).not.toContain('How would you like to add it?')
      }
      expect(editor).toContain(heading)
      expect(editor).toContain(`name="account[accountable_type]" value="${type}"`)
      expect(editor).toContain('name="account[return_to]" value="/transactions"')
      expect(editor).toContain('Create Account')
      if (subtypePrompt) {
        expect(editor).toContain(`<option value="">${subtypePrompt}</option>`)
        expect(editor).toContain('<option value="">None</option>')
      } else {
        expect(editor).not.toContain('name="account[subtype]"')
      }
    }
  })

  test('saves ordinary account forms with household currency and Rails balance semantics', async () => {
    const db = env.DB
    const prior = await first<{currency:string}>(db,'SELECT currency FROM family_preferences WHERE id=1')
    const ids: string[] = []
    try {
      await sql(db,"UPDATE family_preferences SET currency='USD' WHERE id=1").run()
      expect(await (await web('/depositories/new',owner)).text()).toMatch(/<option value="USD" selected="">USD<\/option>/)
      const created = await form('/depositories',{
        'account[name]':'Manual cash parity','account[balance]':'1000','account[subtype]':'checking',
      },owner)
      expect(created.status).toBe(303)
      expect(created.headers.get('Location')).toContain('notice=Depository+account+created')
      const cashId = created.headers.get('Location')!.split('?')[0].split('/').pop()!
      ids.push(cashId)
      const cash = await first<{currency:string;subtype:string;accountable_updated_at:string}>(db,
        'SELECT currency,subtype,accountable_updated_at FROM accounts WHERE id=?',cashId)
      expect(cash).toMatchObject({currency:'USD',subtype:'checking'})
      await saveTransaction(db,{name:'Cash withdrawal',account_id:cashId,date:today(),amount:'50',currency:'USD'})
      const patchCash = (fields:Record<string,string>)=>app.fetch(host+`/depositories/${cashId}`,{
        method:'PATCH',redirect:'manual',headers:{Origin:host,Cookie:owner,Referer:host+'/accounts?source=cash','Turbo-Frame':'modal'},
        body:new URLSearchParams(fields),
      })
      const invalid = await patchCash({'account[name]':'','account[balance]':'900','account[subtype]':'savings'})
      expect(invalid.status).toBe(422)
      expect(await invalid.text()).toMatch(/name="account\[balance\]"[^>]*value="900\.00"/)
      expect(await first(db,'SELECT name,opening_balance,subtype FROM accounts WHERE id=?',cashId))
        .toEqual({name:'Manual cash parity',opening_balance:'1000',subtype:'checking'})
      const updated = await patchCash({'account[name]':'Renamed cash','account[balance]':'900','account[currency]':'EUR','account[subtype]':'savings'})
      expect(updated.status).toBe(303)
      expect(updated.headers.get('Location')).toBe('/accounts?source=cash&notice=Depository+account+updated')
      expect(await first(db,'SELECT currency,subtype,accountable_updated_at FROM accounts WHERE id=?',cashId))
        .toMatchObject({...cash,subtype:'savings'})
      expect(await rows(db,"SELECT name,amount,valuation_type FROM ledger WHERE account_id=? AND kind='valuation'",cashId))
        .toEqual([{name:'Opening balance',amount:'950',valuation_type:'opening_anchor'}])

      for (const [path,openName,changeName] of [
        ['investments','Opening account value','Manual value update'],
        ['cryptos','Opening account value','Manual value update'],
        ['other_assets','Opening account value','Manual value update'],
        ['other_liabilities','Opening balance','Manual balance update'],
      ] as const) {
        const result = await form(`/${path}`,{'account[name]':`Parity ${path}`,'account[balance]':'500','account[currency]':'VND'},owner)
        expect(result.status).toBe(303)
        const id = result.headers.get('Location')!.split('?')[0].split('/').pop()!
        ids.push(id)
        expect((await form(`/${path}/${id}`,{'account[balance]':'500'},owner)).status).toBe(303)
        expect(await rows(db,"SELECT name,amount,valuation_type FROM ledger WHERE account_id=? AND kind='valuation' ORDER BY date",id)).toEqual([
          {name:openName,amount:'500',valuation_type:'opening_anchor'}, {name:changeName,amount:'500',valuation_type:'reconciliation'},
        ])
      }
    } finally {
      await db.batch([sql(db,'UPDATE family_preferences SET currency=? WHERE id=1',prior!.currency),
        ...ids.map((id)=>sql(db,'DELETE FROM accounts WHERE id=?',id)),touchLedger(db)])
    }
  })

  test('creates properties through Rails overview, value and address steps', async () => {
    const modal = (path:string) => app.fetch(host+path,{headers:{Cookie:owner,'Turbo-Frame':'modal'}})
    const formPage=await modal('/properties/new?step=method_select')
    expect(formPage.status).toBe(200)
    const newDetails = await formPage.text()
    expect(newDetails).toContain('Property type')
    expect(newDetails).toContain('placeholder="Vacation home"')
    expect(newDetails).toContain('<option value="sqft" selected="">Square Feet</option>')
    expect(newDetails).not.toContain('Add manually')
    const created=await form('/properties',{
      'account[name]':'Hanoi home','account[subtype]':'single_family_home',
      'account[accountable_attributes][year_built]':'2010','account[accountable_attributes][area_value]':'90',
      'account[accountable_attributes][area_unit]':'sqm',
    },owner)
    expect(created.headers.get('location')).toMatch(/^\/properties\/.+\/balances$/)
    const accountId=created.headers.get('location')!.split('/')[2]
    expect(await first(env.DB,'SELECT status,active,subtype FROM accounts WHERE id=?',accountId))
      .toEqual({status:'draft',active:0,subtype:'single_family_home'})
    expect(await first(env.DB,'SELECT opening_date FROM accounts WHERE id=?',accountId)).toEqual({opening_date:today()})
    expect(await first(env.DB,"SELECT COUNT(*) AS count FROM entries WHERE account_id=? AND kind='valuation' AND valuation_type='opening_anchor'",accountId))
      .toEqual({count:0})
    const propertyPath = `/properties/${accountId}`
    const balanceForm = await modal(`${propertyPath}/balances`)
    expect(balanceForm.status).toBe(200)
    const balanceMarkup = await balanceForm.text()
    expect(balanceMarkup).toContain('Estimated market value')
    expect(balanceMarkup).toContain('role="tooltip"')
    const value=await form(`/properties/${accountId}/update_balances`,{'account[balance]':'2500000000'},owner)
    expect(value.headers.get('location')).toBe(`/properties/${accountId}/address`)
    expect(await first(env.DB,"SELECT amount FROM entries WHERE account_id=? AND kind='valuation' AND valuation_type='reconciliation'",accountId))
      .toEqual({amount:'2500000000'})
    const draftReport=await env.COMPUTE.getByName('report').report()
    expect(draftReport.accounts.find((account)=>account.id===accountId)).toMatchObject({status:'draft',balance:'2500000000'})
    const accountIndex = await (await web('/accounts',owner)).text()
    expect(accountIndex).toContain('Hanoi home')
    expect(accountIndex).toMatch(new RegExp(`href="${propertyPath}/edit\\?return_to=%2Faccounts"[^>]+data-turbo-frame="modal"[^>]*>Complete setup`))
    const draftPage = await (await web(`/accounts/${accountId}`,owner)).text()
    expect(draftPage).toMatch(new RegExp(`href="${propertyPath}/edit"[^>]+data-turbo-frame="modal"[^>]*>Complete setup`))
    const apiKey='draft-account-read-key'
    await sql(env.DB,'INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,?,?,?,?)',await digest(apiKey),'draft-account-list','owner','Draft account list','read').run()
    const accountList=await app.fetch(host+'/api/v1/accounts',{headers:{'X-Api-Key':apiKey}})
    expect((await accountList.json<{accounts:{id:string}[]}>()).accounts.some((account)=>account.id===accountId)).toBe(true)
    const addressForm = await modal(`${propertyPath}/address`)
    expect(addressForm.status).toBe(200)
    expect(await addressForm.text()).toMatch(/<form[^>]+data-turbo-frame="_top"/)
    const address=await form(`/properties/${accountId}/update_address`,{
      'property[address_attributes][line1]':'12 Example Street','property[address_attributes][locality]':'Hà Nội',
      'property[address_attributes][region]':'Hoàn Kiếm','property[address_attributes][postal_code]':'100000',
      'property[address_attributes][country]':'Vietnam',
    },owner)
    expect(address.headers.get('location')).toBe(`/accounts/${accountId}`)
    expect(await first(env.DB,'SELECT status,active,details FROM accounts WHERE id=?',accountId)).toMatchObject({
      status:'active',active:1,details:expect.stringContaining('Hà Nội'),
    })
    const report=await env.COMPUTE.getByName('report').report()
    expect(report.accounts.find((account)=>account.id===accountId)?.balance).toBe('2500000000')

    const overviewPath = `/accounts/${accountId}?tab=overview`
    const overview = async () => (await web(overviewPath,owner)).text()
    expect(await overview()).toMatch(/Purchase Price<\/h4><div[^>]*>2\.500\.000\.000 ₫/)
    await saveValuation(env.DB,{account_id:accountId,date:shiftDate(today(),-1),amount:'2200000000'})
    const patch = (path:string,fields:Record<string,string>,accept?:string) => app.fetch(host+propertyPath+path,{
      method:'PATCH',redirect:'manual',headers:{Origin:host,Cookie:owner,'Turbo-Frame':'modal',...(accept?{Accept:accept}:{})},
      body:new URLSearchParams(fields),
    })
    const rejected = await patch('',{'account[name]':'Uncommitted name','account[accountable_attributes][year_built]':'2147483648'})
    expect(rejected.status).toBe(422)
    expect(await rejected.text()).toContain('value="2147483648"')
    expect(await first(env.DB,'SELECT name FROM accounts WHERE id=?',accountId)).toEqual({name:'Hanoi home'})
    const renamed = await patch('',{'account[name]':'Hanoi renovated home','account[subtype]':'condo',
      'account[accountable_attributes][area_value]':'92','account[accountable_attributes][purchase_price]':'2'})
    expect(renamed.status).toBe(200)
    expect(await renamed.text()).toContain('Property details updated successfully.')
    expect(await first(env.DB,'SELECT subtype FROM accounts WHERE id=?',accountId)).toEqual({subtype:'condo'})

    const invalidBalance = await patch('/update_balances',{'account[balance]':'invalid amount'})
    expect(invalidBalance.status).toBe(422)
    expect(await invalidBalance.text()).toContain('value="invalid amount"')
    expect(await first(env.DB,'SELECT amount FROM ledger WHERE account_id=? AND date=?',accountId,today())).toEqual({amount:'2500000000'})
    const revalued = await patch('/update_balances',{'account[balance]':'2750000000','account[currency]':'USD'})
    expect(revalued.status).toBe(200)
    expect(await revalued.text()).toContain('Balance updated successfully.')
    expect(await first(env.DB,'SELECT amount,currency FROM ledger WHERE account_id=? AND date=?',accountId,today())).toEqual({amount:'2750000000',currency:'VND'})

    const updatedAddress = await patch('/update_address',{'property[address_attributes][line2]':'Unit 4',
      'property[address_attributes][postal_code]':'0100000'},'text/vnd.turbo-stream.html')
    expect(updatedAddress.status).toBe(200)
    expect(await updatedAddress.text()).toContain('Address updated successfully.')
    const after = await overview()
    expect(after).toContain('12 Example Street Unit 4, Hà Nội, Hoàn Kiếm 100000 Vietnam')
    expect(after).toMatch(/Market Value<\/h4><div[^>]*>2\.750\.000\.000 ₫/)
    expect(after).toMatch(/Purchase Price<\/h4><div[^>]*>2\.200\.000\.000 ₫/)
    expect(after).toMatch(/Living Area<\/h4><div[^>]*>92 sqm/)
    expect(after).toMatch(/color: var\(--color-success\)[^>]*><span>550\.000\.000 ₫<\/span><span[^>]*>\(25\.0%\)/)

    const disable=await form(`/accounts/${accountId}/toggle_active`,{_method:'patch',active:'0'},owner)
    expect(disable.status).toBe(303)
    expect(await first(env.DB,'SELECT status FROM accounts WHERE id=?',accountId)).toEqual({status:'disabled'})
    expect((await web(`/accounts/${accountId}`,owner)).status).toBe(200)
    expect((await env.COMPUTE.getByName('report').report()).accounts.some((account)=>account.id===accountId)).toBe(false)
    const hiddenList=await app.fetch(host+'/api/v1/accounts',{headers:{'X-Api-Key':apiKey}})
    expect((await hiddenList.json<{accounts:{id:string}[]}>()).accounts.some((account)=>account.id===accountId)).toBe(false)
    await sql(env.DB,'DELETE FROM api_keys WHERE id=?','draft-account-list').run()
    const enable=await app.fetch(host+`/accounts/${accountId}/toggle_active`,{method:'PATCH',redirect:'manual',headers:{Origin:host,Cookie:owner}})
    expect(enable.status).toBe(303)
    expect(await first(env.DB,'SELECT status FROM accounts WHERE id=?',accountId)).toEqual({status:'active'})
  })

  test('uses the property address Turbo redirect when activating a draft', async () => {
    const created = await form('/properties',{'account[name]':'Turbo address property'},owner)
    expect(created.status).toBe(303)
    const id = created.headers.get('location')!.split('/')[2]
    try {
      expect((await form(`/properties/${id}/update_balances`,{'account[balance]':''},owner)).headers.get('Location')).toBe(`/properties/${id}/address`)
      expect(await first(env.DB,'SELECT amount FROM entries WHERE account_id=?',id)).toEqual({amount:'0'})
      const saved = await app.fetch(host+`/properties/${id}/update_address`,{method:'PATCH',redirect:'manual',
        headers:{Origin:host,Cookie:owner,Accept:'text/vnd.turbo-stream.html'},
        body:new URLSearchParams({'property[address_attributes][line1]':'123 Example Road'}),
      })
      expect(saved.status).toBe(200)
      expect(saved.headers.get('content-type')).toContain('text/vnd.turbo-stream.html')
      expect(await saved.text()).toContain(`action="redirect" target="/accounts/${id}"`)
      expect(await first(env.DB,'SELECT status,active FROM accounts WHERE id=?',id)).toEqual({status:'active',active:1})
      await sql(env.DB,"UPDATE accounts SET details=json_remove(details,'$.line1','$.address_set') WHERE id=?",id).run()
      const withoutAddress = await app.fetch(host+`/properties/${id}/address`,{headers:{Cookie:owner,'Turbo-Frame':'modal'}})
      expect(withoutAddress.status).toBe(200)
      expect(await withoutAddress.text()).not.toMatch(/<form[^>]+data-turbo-frame="_top"/)
    } finally {
      await env.DB.batch([sql(env.DB,'DELETE FROM accounts WHERE id=?',id),touchLedger(env.DB)])
    }
  })

  test('creates and confirms a counterpart atomically when two matcher requests race', async () => {
    const fromId=await saveAccount(env.DB,{name:'Transfer source',type:'depository',opening_balance:'1000000000',currency:'VND',opening_date:'2024-01-01'})
    const toId=await saveAccount(env.DB,{name:'Transfer destination',type:'depository',opening_balance:'0',currency:'VND',opening_date:'2024-01-01'})
    const expense=await form('/transactions',{name:'Transfer candidate',account_id:fromId,date:today(),amount:'987654321',nature:'expense'},owner)
    const entryId=expense.headers.get('location')!.split('/').pop()!
    expect(expense.status).toBe(303)
    const path=`/transactions/${entryId}/transfer_match`
    const drawer=await web(`/transactions/${entryId}`,owner)
    expect(await drawer.text()).toContain(`href="${path}/new"`)
    const modal=await app.fetch(host+path+'/new',{headers:{Cookie:owner,'Turbo-Frame':'modal'}})
    const markup=await modal.text()
    expect(modal.status).toBe(200)
    expect(markup).toContain('<turbo-frame id="modal">')
    expect(markup).toContain('From account: Transfer source')
    expect(markup).toContain('name="transfer_match[method]" value="new"')
    const body={'transfer_match[method]':'new','transfer_match[target_account_id]':toId}
    const returnTo=`/accounts/${fromId}?tab=activity`
    const requests=await Promise.all(Array.from({length:2},()=>app.fetch(host+path,{
      method:'POST', redirect:'manual', headers:{Cookie:owner,Origin:host,Referer:host+returnTo,Accept:'text/vnd.turbo-stream.html, text/html'},
      body:new URLSearchParams(body),
    })))
    expect(requests.map(({ status })=>status).sort()).toEqual([303,409])
    const success=requests.find(({ status })=>status===303)!
    expect(success.headers.get('location')).toBe(returnTo+'&notice=Transfer+created')
    const conflict=requests.find(({ status })=>status===409)!
    expect(conflict.headers.get('content-type')).toContain('text/vnd.turbo-stream.html')
    expect(await conflict.text()).toContain('target="modal"')
    const legs=await rows(env.DB,`SELECT account_id,name,amount,kind FROM entries WHERE account_id IN (?,?) AND kind<>'valuation' ORDER BY amount_key`,fromId,toId)
    expect(legs).toEqual([{account_id:toId,name:'Transfer to Transfer destination',amount:'-987654321',kind:'transfer'},
      {account_id:fromId,name:'Transfer candidate',amount:'987654321',kind:'transfer'}])
    expect(await first(env.DB,"SELECT status,outflow_entry_id FROM transfers WHERE id=(SELECT transfer_id FROM entries WHERE id=?)",entryId))
      .toEqual({status:'confirmed',outflow_entry_id:entryId})
    const activity=await web(returnTo,owner)
    expect(await activity.text()).toContain('Transfer is confirmed')
  })

  test('auto-matches the family-wide candidate set by date distance before consuming pairs', async () => {
    const source=await saveAccount(env.DB,{name:'Global match source',type:'depository',currency:'VND'})
    const destination=await saveAccount(env.DB,{name:'Global match destination',type:'credit_card',currency:'VND'})
    const amount='91827364500123'
    const outflow0='global-outflow-day-0',outflow3='global-outflow-day-3'
    const inflow1='global-inflow-day-1',inflow4='global-inflow-day-4'
    await env.DB.batch([
      insertEntry(env.DB,outflow0,{accountId:source,date:shiftDate(today(),-4),name:'Outflow day zero',amount,currency:'VND'}),
      insertEntry(env.DB,outflow3,{accountId:source,date:shiftDate(today(),-1),name:'Outflow day three',amount,currency:'VND'}),
      insertEntry(env.DB,inflow1,{accountId:destination,date:shiftDate(today(),-3),name:'Inflow day one',amount:'-'+amount,currency:'VND'}),
      insertEntry(env.DB,inflow4,{accountId:destination,date:today(),name:'Inflow day four',amount:'-'+amount,currency:'VND'}),
    ])
    await autoMatchTransfer(env.DB,outflow0)
    const pairs=await rows<{outflow_id:string;inflow_id:string}>(env.DB,`SELECT o.id AS outflow_id,i.id AS inflow_id FROM transfers t
      JOIN entries o ON o.transfer_id=t.id AND o.amount_key>'10000000000000000000'
      JOIN entries i ON i.transfer_id=t.id AND i.amount_key<'10000000000000000000'
      WHERE o.id IN (?,?) AND i.id IN (?,?) ORDER BY o.id`,outflow0,outflow3,inflow1,inflow4)
    expect(pairs).toEqual([
      {outflow_id:outflow0,inflow_id:inflow1},
      {outflow_id:outflow3,inflow_id:inflow4},
    ])
  })

  test('uses decimal arithmetic for automatic FX match tolerance boundaries', async () => {
    const source=await saveAccount(env.DB,{name:'FX boundary match source',type:'depository',currency:'USD'})
    const destination=await saveAccount(env.DB,{name:'FX boundary match destination',type:'credit_card',currency:'CAD'})
    const day=today(),base=new Money('45678912300000'),rate=new Money('1.4')
    expect((await form('/exchange_rates',{from_currency:'USD',to_currency:'CAD',date:day,rate:rate.toFixed()},owner)).status).toBe(303)
    const exactOut='fx-boundary-out',exactIn='fx-boundary-in',outsideOut='fx-outside-out',outsideIn='fx-outside-in'
    const exactOutAmount=base.toFixed(),exactInAmount=base.times(rate).times('0.95').toFixed()
    const outsideOutAmount=base.times(10).toFixed(),outsideInAmount=base.times(10).times(rate).times('0.949').toFixed()
    await env.DB.batch([
      insertEntry(env.DB,exactOut,{accountId:source,date:day,name:'Exact 5 percent outflow',amount:exactOutAmount,currency:'USD'}),
      insertEntry(env.DB,exactIn,{accountId:destination,date:day,name:'Exact 5 percent inflow',amount:new Money(exactInAmount).negated().toFixed(),currency:'CAD'}),
      insertEntry(env.DB,outsideOut,{accountId:source,date:day,name:'Outside 5 percent outflow',amount:outsideOutAmount,currency:'USD'}),
      insertEntry(env.DB,outsideIn,{accountId:destination,date:day,name:'Outside 5 percent inflow',amount:new Money(outsideInAmount).negated().toFixed(),currency:'CAD'}),
    ])
    await autoMatchTransfer(env.DB,exactOut)
    const matched=await first<{transfer_id:string|null}>(env.DB,'SELECT transfer_id FROM entries WHERE id=?',exactOut)
    const counterpart=await first<{transfer_id:string|null}>(env.DB,'SELECT transfer_id FROM entries WHERE id=?',exactIn)
    const excluded=await rows<{transfer_id:string|null}>(env.DB,'SELECT transfer_id FROM entries WHERE id IN (?,?)',outsideOut,outsideIn)
    expect(matched?.transfer_id).toBeTruthy()
    expect(counterpart?.transfer_id).toBe(matched!.transfer_id)
    expect(excluded).toEqual([{transfer_id:null},{transfer_id:null}])
  })

  test('filters transfer candidates before collecting the complete match list', async () => {
    const fromId=await saveAccount(env.DB,{name:'Candidate limit source',type:'depository',opening_balance:'50000',currency:'VND'})
    const toId=await saveAccount(env.DB,{name:'Candidate limit destination',type:'depository',opening_balance:'0',currency:'VND'})
    const day=today()
    const source='source-transfer-limit'
    await insertEntry(env.DB,source,{accountId:fromId,date:day,name:'Candidate limit source entry',amount:'1000',currency:'VND'}).run()
    for(let index=0;index<21;index++) await insertEntry(env.DB,`candidate-${String(index).padStart(3,'0')}`,{
      accountId:toId,date:day,name:`Wrong amount candidate ${index}`,amount:'-'+String(2000+index),currency:'VND',
    }).run()
    await insertEntry(env.DB,'z-valid-candidate',{accountId:toId,date:day,name:'Valid amount candidate',amount:'-1000',currency:'VND'}).run()
    const choices=await web(`/transactions/${source}/transfer_match/new`,owner)
    expect(choices.status).toBe(200)
    expect(await choices.text()).toContain('Valid amount candidate')
    await sql(env.DB,'DELETE FROM entries WHERE id IN (SELECT value FROM json_each(?))',
      JSON.stringify([source,...Array.from({length:21},(_,index)=>`candidate-${String(index).padStart(3,'0')}`),'z-valid-candidate'])).run()
  })

  test('shows auto-matches as pending, rejects explicitly, and lets deleted matches be retried', async () => {
    const fromId=await saveAccount(env.DB,{name:'Rejected match source',type:'depository',opening_balance:'100000',currency:'VND',opening_date:'2024-01-01'})
    const toId=await saveAccount(env.DB,{name:'Rejected match destination',type:'depository',opening_balance:'0',currency:'VND',opening_date:'2024-01-01'})
    const outflow=await form('/transactions',{name:'Rejected candidate outflow',account_id:fromId,date:today(),amount:'16000',nature:'expense'},owner)
    const inflow=await form('/transactions',{name:'Rejected candidate inflow',account_id:toId,date:today(),amount:'16000',nature:'income'},owner)
    const outflowId=outflow.headers.get('location')!.split('/').pop()!,inflowId=inflow.headers.get('location')!.split('/').pop()!
    const transfer=await first<{id:string;status:string;source:string}>(env.DB,
      'SELECT t.id,t.status,t.source FROM transfers t JOIN entries e ON e.transfer_id=t.id WHERE e.id=?',outflowId)
    expect(transfer).toEqual({id:expect.any(String),status:'pending',source:'match'})
    expect(await rows(env.DB,'SELECT id,name FROM entries WHERE id IN (?,?) ORDER BY id',outflowId,inflowId))
      .toEqual(expect.arrayContaining([{id:outflowId,name:'Rejected candidate outflow'},{id:inflowId,name:'Rejected candidate inflow'}]))
    const index=await web('/transactions?q%5Bsearch%5D=Rejected%20candidate',owner)
    expect(await index.text()).toContain('Auto-matched')
    const rejected=await form(`/transfers/${transfer!.id}`,{'_method':'patch','transfer[status]':'rejected'},owner)
    expect(rejected.status).toBe(303)
    expect(await first(env.DB,'SELECT COUNT(*) AS count FROM rejected_transfers WHERE outflow_entry_id=? AND inflow_entry_id=?',outflowId,inflowId))
      .toEqual({count:1})
    const choices=await web(`/transactions/${outflowId}/transfer_match/new`,owner)
    expect(choices.status).toBe(200)
    expect(await choices.text()).toContain('Rejected candidate inflow')

    const nextOutflow=await form('/transactions',{name:'Deleted match outflow',account_id:fromId,date:today(),amount:'17000',nature:'expense'},owner)
    const nextInflow=await form('/transactions',{name:'Deleted match inflow',account_id:toId,date:today(),amount:'17000',nature:'income'},owner)
    const nextOutflowId=nextOutflow.headers.get('location')!.split('/').pop()!
    const nextTransfer=await first<{id:string}>(env.DB,'SELECT transfer_id AS id FROM entries WHERE id=?',nextOutflowId)
    expect((await form(`/transfers/${nextTransfer!.id}`,{_method:'delete'},owner)).status).toBe(303)
    expect(await first(env.DB,'SELECT COUNT(*) AS count FROM rejected_transfers WHERE outflow_entry_id=?',nextOutflowId))
      .toEqual({count:0})
    expect((await web(`/transactions/${nextOutflowId}/transfer_match/new`,owner)).status).toBe(200)
    expect(await (await web(`/transactions/${nextOutflowId}/transfer_match/new`,owner)).text()).toContain('Deleted match inflow')
    expect(nextInflow.status).toBe(303)
  })

  test('keeps loan and credit-card payment transfer semantics', async () => {
    const source=await saveAccount(env.DB,{name:'Payment source cash',type:'depository',opening_balance:'1000000',currency:'VND'})
    const loanId=await saveAccount(env.DB,{name:'Payment mortgage',type:'loan',opening_balance:'500000',currency:'VND'})
    const cardId=await saveAccount(env.DB,{name:'Payment credit card',type:'credit_card',opening_balance:'150000',currency:'VND'})
    expect((await form('/transfers',{from_account_id:source,to_account_id:loanId,amount:'75000',date:today()},owner)).status).toBe(303)
    expect((await form('/transfers',{from_account_id:source,to_account_id:cardId,amount:'25000',date:today()},owner)).status).toBe(303)
    const payments=await rows<{payment_type:string;transaction_kind:string;amount:string;account_id:string}>(env.DB,
      "SELECT t.payment_type,e.transaction_kind,e.amount,e.account_id FROM transfers t JOIN entries e ON e.transfer_id=t.id WHERE t.payment_type IN ('loan_payment','cc_payment') AND e.amount_key>'10000000000000000000'")
    expect(payments).toEqual(expect.arrayContaining([
      {payment_type:'loan_payment',transaction_kind:'loan_payment',amount:'75000',account_id:source},
      {payment_type:'cc_payment',transaction_kind:'cc_payment',amount:'25000',account_id:source},
    ]))
    expect((await web('/transactions?q%5Btypes%5D%5B%5D=transfer',owner)).status).toBe(200)
  })

  test('matches Rails transfer selection and lookup for accounts pending deletion',async()=>{
    const db=env.DB
    const pending=await saveAccount(db,{name:'Transfer pending deletion',type:'depository',currency:'VND'})
    const active=await saveAccount(db,{name:'Transfer active destination',type:'depository',currency:'VND'})
    try {
      await sql(db,"UPDATE accounts SET status='pending_deletion',deletion_status='pending_deletion' WHERE id=?",pending).run()
      const modal=await web('/transfers/new',owner)
      expect(modal.status).toBe(200)
      expect(await modal.text()).toContain(`value="${pending}"`)

      const created=await form('/transfers',{from_account_id:pending,to_account_id:active,amount:'1200',date:today()},owner)
      expect(created.status).toBe(303)
      expect(await first(db,'SELECT t.id FROM transfers t JOIN entries e ON e.transfer_id=t.id WHERE e.account_id=? LIMIT 1',pending))
        .toEqual({id:expect.any(String)})
    } finally {
      await db.batch([
        sql(db,'DELETE FROM transfers WHERE id IN (SELECT transfer_id FROM entries WHERE account_id IN (?,?))',pending,active),
        sql(db,'DELETE FROM accounts WHERE id IN (?,?)',pending,active),
        touchLedger(db),
      ])
    }
  })

  test('creates, edits and removes transfers through the Rails modal and drawer routes', async () => {
    const db = env.DB
    const source = await saveAccount(db, { name:'Drawer cash account', type:'depository', currency:'VND' })
    const loan = await saveAccount(db, { name:'Drawer loan account', type:'loan', currency:'VND' })
    const category = await saveLabel(db, 'categories', { name:'Drawer loan expense', classification:'expense' })
    const day = today()
    const activity = `/accounts/${source}?tab=activity&per_page=10`
    const stream = 'text/vnd.turbo-stream.html'
    const headers = { Accept:`${stream}, text/html`, Cookie:owner, Origin:host, Referer:host + activity }
    const fields = { 'transfer[from_account_id]':source, 'transfer[to_account_id]':loan, 'transfer[amount]':'218950', 'transfer[date]':day }

    try {
      const newModal = await app.fetch(host + '/transfers/new', { headers:{ Cookie:owner, 'Turbo-Frame':'modal' } })
      expect(newModal.status).toBe(200)
      const newMarkup = await newModal.text()
      expect(newMarkup).toContain('<turbo-frame id="modal">')
      expect(newMarkup).toContain('name="transfer[from_account_id]"')
      expect(newMarkup).toMatch(/name="transfer\[amount\]" type="number"[^>]*step="0\.00000001"/)

      const invalid = await app.fetch(host + '/transfers', {
        method:'POST', headers, body:new URLSearchParams({ ...fields, 'transfer[to_account_id]':source }),
      })
      expect(invalid.status).toBe(422)
      expect(invalid.headers.get('content-type')).toContain(stream)
      const invalidMarkup = await invalid.text()
      expect(invalidMarkup).toContain('action="replace" target="modal"')
      expect(invalidMarkup).toContain('Must be from different accounts')
      expect(invalidMarkup).toContain('value="218950"')
      expect(invalidMarkup.match(new RegExp(`value="${source}" selected`, 'g'))).toHaveLength(2)
      expect(await rows(db, "SELECT id FROM entries WHERE account_id=? AND kind='transfer'", source)).toEqual([])

      const created = await app.fetch(host + '/transfers', { method:'POST', headers, body:new URLSearchParams(fields) })
      expect(created.status).toBe(200)
      expect(created.headers.get('content-type')).toContain(stream)
      expect(await created.text()).toContain(`action="redirect" target="/accounts/${source}?tab=activity&amp;per_page=10&amp;notice=Transfer+created"`)
      const transfer = (await first<{ id: string; inflow_entry_id: string; outflow_entry_id: string }>(db, `SELECT t.id,t.inflow_entry_id,t.outflow_entry_id
        FROM transfers t JOIN entries e ON e.id=t.outflow_entry_id WHERE e.account_id=?`, source))!
      const path = `/transfers/${transfer.id}`
      const drawer = await app.fetch(host + path, { headers:{ Cookie:owner, 'Turbo-Frame':'drawer' } })
      expect(drawer.status).toBe(200)
      const drawerMarkup = await drawer.text()
      expect(drawerMarkup).toContain('>Overview</summary>')
      expect(drawerMarkup).toContain('-218.950 ₫')
      expect(drawerMarkup).toContain('+218.950 ₫')
      expect(drawerMarkup).toContain(`href="/accounts/${source}" data-turbo-frame="_top"`)
      expect(drawerMarkup).toContain('Both transactions will remain in their accounts.')

      const updated = await app.fetch(host + path, { method:'PATCH', headers:{ ...headers, 'Turbo-Frame':'drawer' }, body:new URLSearchParams({
        'transfer[notes]':'Loan note', 'transfer[category_id]':category,
      }) })
      expect(updated.status).toBe(200)
      expect(updated.headers.get('content-type')).toContain(stream)
      const updates = await updated.text()
      for (const leg of [transfer.outflow_entry_id, transfer.inflow_entry_id]) expect(updates).toContain(`action="replace" target="entry_${leg}"`)
      expect(updates).toContain('Drawer loan expense')
      expect(updates).not.toContain('target="drawer"')
      expect(await first(db, 'SELECT notes FROM transfers WHERE id=?', transfer.id)).toEqual({ notes:'Loan note' })
      expect(await first(db, 'SELECT category_id FROM entries WHERE id=?', transfer.outflow_entry_id)).toEqual({ category_id:category })
      expect(await first(db, 'SELECT category_id FROM entries WHERE id=?', transfer.inflow_entry_id)).toEqual({ category_id:null })

      const removed = await app.fetch(host + path, { method:'DELETE', headers, redirect:'manual' })
      expect(removed.status).toBe(303)
      expect(removed.headers.get('location')).toBe(activity + '&notice=Transfer+removed')
      expect(await first(db, 'SELECT id FROM transfers WHERE id=?', transfer.id)).toBeNull()
      expect(await rows(db, 'SELECT amount,transfer_id,transaction_kind FROM entries WHERE id IN (?,?) ORDER BY amount_key', transfer.inflow_entry_id, transfer.outflow_entry_id))
        .toEqual([{ amount:'-218950',transfer_id:null,transaction_kind:'standard' }, { amount:'218950',transfer_id:null,transaction_kind:'standard' }])

      expect((await form('/transfers', { ...fields, 'transfer[amount]':'0' }, owner)).status).toBe(303)
      expect(await rows(db, 'SELECT amount FROM entries WHERE account_id IN (?,?) AND transfer_id IS NOT NULL', source, loan))
        .toEqual([{ amount:'0' }, { amount:'0' }])
    } finally {
      await db.batch([
        sql(db, 'DELETE FROM transfers WHERE id IN (SELECT transfer_id FROM entries WHERE account_id IN (?,?))', source, loan),
        sql(db, 'DELETE FROM accounts WHERE id IN (?,?)', source, loan),
        sql(db, 'DELETE FROM categories WHERE id=?', category),
        touchLedger(db),
      ])
    }
  })

  test('uses the Rails fallback for reverse-only FX and rounds manual transfer legs after conversion', async () => {
    const sourceId=await saveAccount(env.DB,{name:'Reverse-rate MZN source',type:'depository',opening_balance:'0',currency:'MZN'})
    const destinationId=await saveAccount(env.DB,{name:'Reverse-rate VND destination',type:'depository',opening_balance:'0',currency:'VND'})
    const day=today()
    expect((await form('/exchange_rates',{from_currency:'VND',to_currency:'MZN',rate:'0.00004',date:day},owner)).status).toBe(303)
    expect((await form('/transfers',{from_account_id:sourceId,to_account_id:destinationId,amount:'100',date:day},owner)).status).toBe(303)
    const transfers=await rows<{amount:string;currency:string}>(env.DB,`SELECT amount,currency FROM entries
      WHERE account_id IN (?,?) AND transfer_id IS NOT NULL`,sourceId,destinationId)
    expect(transfers).toEqual(expect.arrayContaining([
      {amount:'100',currency:'MZN'},{amount:'-100',currency:'VND'},
    ]))
    expect((await form('/exchange_rates',{from_currency:'MZN',to_currency:'VND',rate:'10000',date:day},owner)).status).toBe(303)
    expect((await form('/transfers',{from_account_id:sourceId,to_account_id:destinationId,amount:'0.00006',date:day},owner)).status).toBe(303)
    expect(await rows(env.DB, `SELECT amount,currency FROM entries WHERE account_id IN (?,?) AND transfer_id IS NOT NULL
      AND amount IN ('0.0001','-0.6')`, sourceId, destinationId)).toEqual(expect.arrayContaining([
      {amount:'0.0001',currency:'MZN'},{amount:'-0.6',currency:'VND'},
    ]))
  })

  test('keeps loan principal history and shows the Rails monthly payment and term', async () => {
    const newLoan = await app.fetch(host+'/loans/new',{headers:{Cookie:owner,'Turbo-Frame':'modal'}})
    expect(newLoan.status).toBe(200)
    const newMarkup = await newLoan.text()
    expect(newMarkup).toContain('Enter loan details')
    expect(newMarkup).toContain('Original loan balance')
    expect(newMarkup).toMatch(/name="account\[accountable_attributes\]\[initial_balance\]"[^>]*type="number"[^>]*step="1"/)
    expect(newMarkup).toContain('step="0.005"')
    expect(newMarkup).toContain('placeholder="360"')
    const created=await form('/loans',{
      'account[name]':'Mortgage current principal','account[balance]':'450000','account[currency]':'VND',
      'account[subtype]':'mortgage','account[accountable_attributes][initial_balance]':'500000',
      'account[accountable_attributes][interest_rate]':'3.5','account[accountable_attributes][rate_type]':'fixed',
      'account[accountable_attributes][term_months]':'360',
    },owner)
    expect(created.status).toBe(303)
    const accountId=created.headers.get('location')!.split('?')[0].split('/').pop()!
    expect(await first(env.DB,'SELECT opening_balance FROM accounts WHERE id=?',accountId)).toEqual({opening_balance:'500000'})
    const valuationIds = () => rows<{id:string;amount:string;valuation_type:string}>(env.DB,
      "SELECT id,amount,valuation_type FROM entries WHERE account_id=? AND kind='valuation' ORDER BY date,id",accountId)
    expect(await valuationIds()).toEqual([{id:accountId+':opening',amount:'500000',valuation_type:'opening_anchor'}])
    const compute = env.COMPUTE.getByName('report')
    const balance = async () => (await compute.accountsById([accountId]))[0]?.balance
    expect(await balance()).toBe('500000')
    const overview = `/accounts/${accountId}?tab=overview`
    const details = await (await web(overview,owner)).text()
    expect(details).toMatch(/Original Principal<\/h4><div[^>]*>500\.000 ₫/)
    expect(details).toMatch(/Remaining Principal<\/h4><div[^>]*>500\.000 ₫/)
    expect(details).toMatch(/Monthly Payment<\/h4><div[^>]*>2\.245 ₫/)
    expect(details).toContain('3.500%')
    expect(details).toContain('30 years')

    const edited = await app.fetch(host+`/loans/${accountId}/edit`,{headers:{Cookie:owner,'Turbo-Frame':'modal'}})
    const markup = await edited.text()
    const detailId = markup.match(/name="account\[accountable_attributes\]\[id\]" value="([^"]+)"/)?.[1]
    expect(detailId).toBeTruthy()
    expect(markup).toContain('Original loan balance')
    const patch = (fields:Record<string,string>) => app.fetch(host+`/loans/${accountId}`,{method:'PATCH',redirect:'manual',
      headers:{Origin:host,Cookie:owner,Referer:host+overview,'Turbo-Frame':'modal'},
      body:new URLSearchParams({'account[accountable_attributes][id]':detailId!,...fields})})
    const invalid = await patch({'account[name]':'Unexpected rename','account[balance]':'300000','account[accountable_attributes][term_months]':'11.5'})
    expect(invalid.status).toBe(422)
    const retry = await invalid.text()
    expect(retry).toContain('<turbo-frame id="modal">')
    expect(retry).toContain('Term (months) must be a whole number.')
    expect(retry).toContain('value="11.5"')
    expect(await first(env.DB,'SELECT name FROM accounts WHERE id=?',accountId)).toEqual({name:'Mortgage current principal'})
    expect(await first(env.DB,"SELECT amount FROM ledger WHERE account_id=? AND valuation_type='reconciliation'",accountId)).toBeNull()

    const updated = await patch({'account[balance]':'400000','account[accountable_attributes][initial_balance]':'800000',
      'account[accountable_attributes][interest_rate]':'0','account[accountable_attributes][term_months]':'11'})
    expect(updated.headers.get('Location')).toContain(overview+'&notice=Loan+account+updated')
    const stored = await first<{details:string}>(env.DB,'SELECT details FROM accounts WHERE id=?',accountId)
    expect(JSON.parse(stored!.details)).toMatchObject({initial_balance:'800000',interest_rate:'0',term_months:'11'})
    const [anchor,reconciliation] = await valuationIds()
    expect(reconciliation).toMatchObject({amount:'400000',valuation_type:'reconciliation'})
    expect(await balance()).toBe('400000')
    const reopened = await app.fetch(host+`/loans/${accountId}/edit`,{headers:{Cookie:owner,'Turbo-Frame':'modal'}})
    expect(await reopened.text()).toMatch(/name="account\[accountable_attributes\]\[initial_balance\]"[^>]*value="800000"[^>]*step="1"/)
    const after = await (await web(overview,owner)).text()
    expect(after).toMatch(/Original Principal<\/h4><div[^>]*>500\.000 ₫/)
    expect(after).toMatch(/Remaining Principal<\/h4><div[^>]*>400\.000 ₫/)
    expect(after).toMatch(/Monthly Payment<\/h4><div[^>]*>45\.455 ₫/)
    expect(after).toContain('11 months')
    expect(after).toContain('0.000%')
    expect((await patch({'account[accountable_attributes][rate_type]':'variable'})).status).toBe(303)
    const variable = await (await web(overview,owner)).text()
    expect(variable).toMatch(/Monthly Payment<\/h4><div[^>]*>N\/A/)
    await saveValuation(env.DB,{account_id:accountId,date:shiftDate(today(),-1100),amount:'200000'})
    expect(await (await web(overview,owner)).text()).toMatch(/Original Principal<\/h4><div[^>]*>200\.000 ₫/)
    const historical = (await valuationIds())[0]
    expect(await balance()).toBe('400000')
    const remove = (id:string) => app.fetch(host+`/valuations/${id}`,{
      method:'DELETE',redirect:'manual',headers:{Cookie:owner,Origin:host},
    })
    for (const id of [historical.id,reconciliation.id]) expect((await remove(id)).status).toBe(303)
    expect(await valuationIds()).toEqual([anchor])
    expect(await balance()).toBe('500000')
    expect((await remove(anchor.id)).status).toBe(303)
    expect(await valuationIds()).toEqual([])
    expect(await balance()).toBe('0')
  })

  test('edits vehicle details and derives purchase price and trend from valuation history', async () => {
    const db = env.DB
    const modal = (path:string) => app.fetch(host+path,{headers:{Cookie:owner,'Turbo-Frame':'modal'}})
    const newVehicle = await modal('/vehicles/new?step=method_select')
    expect(newVehicle.status).toBe(200)
    const newMarkup = await newVehicle.text()
    expect(newMarkup).toContain('Enter vehicle details')
    expect(newMarkup).not.toContain('Add manually')
    expect(newMarkup).toContain('placeholder="Toyota"')
    expect(newMarkup).toContain('placeholder="Camry"')
    expect(newMarkup).toMatch(/\[year\]" type="number"[^>]*min="1900"[^>]*max="\d{4}"/)
    expect(newMarkup).toMatch(/\[mileage_value\]" type="number"[^>]*min="0"/)
    expect(newMarkup).toContain('<option value="mi" selected="">Miles</option>')
    expect(newMarkup).toContain('<option value="km">Kilometers</option>')

    const created = await form('/vehicles', {
      'account[name]':'Vehicle valuation fixture','account[balance]':'300000','account[currency]':'VND',
      'account[accountable_attributes][make]':'Toyota','account[accountable_attributes][model]':'Camry',
      'account[accountable_attributes][year]':'2020','account[accountable_attributes][mileage_value]':'15000',
    },owner)
    expect(created.status).toBe(303)
    const accountId = created.headers.get('location')!.split('?')[0].split('/').pop()!
    const overviewPath = `/accounts/${accountId}?tab=overview`
    const opening = await first<{date:string}>(db,"SELECT date FROM ledger WHERE account_id=? AND valuation_type='opening_anchor'",accountId)
    const before = await (await web(overviewPath,owner)).text()
    expect(before).toMatch(/Make &amp; Model<\/h4><div[^>]*>Toyota Camry/)
    expect(before).toMatch(/Mileage<\/h4><div[^>]*>15000 mi/)
    expect(before).toMatch(/Purchase Price<\/h4><div[^>]*>300\.000 ₫/)
    expect(before).toContain('(0.0%)')
    expect(before).toContain(`href="/vehicles/${accountId}/edit"`)

    const editor = await modal(`/vehicles/${accountId}/edit`)
    expect(editor.status).toBe(200)
    const markup = await editor.text()
    const detailsId = markup.match(/name="account\[accountable_attributes\]\[id\]" value="([^"]+)"/)?.[1]
    expect(detailsId).toBeTruthy()
    expect(markup).toMatch(/\[mileage_value\]"[^>]*value="15000"/)
    expect(markup).toContain('<option value="mi" selected="">Miles</option>')
    const patch = (fields:Record<string,string>) => app.fetch(host+`/vehicles/${accountId}`,{
      method:'PATCH',redirect:'manual',headers:{Origin:host,Cookie:owner,Referer:host+overviewPath,'Turbo-Frame':'modal'},
      body:new URLSearchParams({'account[accountable_attributes][id]':detailsId!,...fields}),
    })
    const invalid = await patch({'account[name]':'Uncommitted vehicle','account[balance]':'240000',
      'account[accountable_attributes][mileage_value]':'2147483648'})
    expect(invalid.status).toBe(422)
    const retry = await invalid.text()
    expect(retry).toContain('Mileage is outside the supported range.')
    expect(retry).toContain('value="2147483648"')
    expect(await first(db,'SELECT name FROM accounts WHERE id=?',accountId)).toEqual({name:'Vehicle valuation fixture'})
    expect(await rows(db,'SELECT amount FROM ledger WHERE account_id=?',accountId)).toEqual([{amount:'300000'}])

    const updated = await patch({'account[balance]':'240000','account[currency]':'USD',
      'account[accountable_attributes][make]':'Honda','account[accountable_attributes][model]':'Accord',
      'account[accountable_attributes][year]':'2021','account[accountable_attributes][mileage_value]':'0',
      'account[accountable_attributes][mileage_unit]':'km','account[accountable_attributes][purchase_price]':'320000'})
    expect(updated.status).toBe(303)
    expect(updated.headers.get('location')).toContain(overviewPath+'&notice=Vehicle+account+updated')
    expect(await rows(db,'SELECT amount,currency,valuation_type FROM ledger WHERE account_id=? ORDER BY date',accountId)).toEqual([
      {amount:'300000',currency:'VND',valuation_type:'opening_anchor'},
      {amount:'240000',currency:'VND',valuation_type:'reconciliation'},
    ])
    const after = await (await web(overviewPath,owner)).text()
    expect(after).toMatch(/Make &amp; Model<\/h4><div[^>]*>Honda Accord/)
    expect(after).toMatch(/Year<\/h4><div[^>]*>2021/)
    expect(after).toMatch(/Mileage<\/h4><div[^>]*>0 km/)
    expect(after).toMatch(/Purchase Price<\/h4><div[^>]*>300\.000 ₫/)
    expect(after).toMatch(/Current Price<\/h4><div[^>]*>240\.000 ₫/)
    expect(after).toMatch(/color: var\(--color-destructive\)[^>]*><span>-60\.000 ₫<\/span><span[^>]*>\(-20\.0%\)/)

    await saveValuation(db,{account_id:accountId,date:shiftDate(opening!.date,-1),amount:'0'})
    const earlier = await (await web(overviewPath,owner)).text()
    expect(earlier).toMatch(/Purchase Price<\/h4><div[^>]*>0 ₫/)
    expect(earlier).toMatch(/Current Price<\/h4><div[^>]*>240\.000 ₫/)
    expect(earlier).toContain('(Infinity%)')
  })

  test('serializes a cross-currency transfer in the inflow currency', async () => {
    const transferDay=shiftDate(today(),-2)
    const fromId=await saveAccount(env.DB,{name:'API USD source',type:'depository',opening_balance:'0',currency:'USD',opening_date:'2024-01-01'})
    const toId=await saveAccount(env.DB,{name:'API VND destination',type:'depository',opening_balance:'0',currency:'VND',opening_date:'2024-01-01'})
    expect((await form('/exchange_rates',{from_currency:'USD',to_currency:'VND',date:transferDay,rate:'25000'},owner)).status).toBe(303)
    expect((await form('/transfers',{from_account_id:fromId,to_account_id:toId,date:transferDay,amount:'100'},owner)).status).toBe(303)
    const outflow=await first<{id:string}>(env.DB,"SELECT id FROM entries WHERE account_id=? AND kind='transfer' AND amount_key>'10000000000000000000'",fromId)
    const key='cross-currency-transfer-key'
    await sql(env.DB,'INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,?,?,?,?)',await digest(key),'cross-currency-key','owner','Cross currency test','read_write').run()
    const response=await app.fetch(host+`/api/v1/transactions/${outflow!.id}`,{headers:{'X-Api-Key':key}})
    expect(response.status).toBe(200)
    const transaction=await response.json<{id:string}>()
    const transfer={amount:'2.500.000 ₫',currency:'VND',other_account:{id:toId}}
    expect(transaction).toMatchObject({transfer})
    const updated=await app.fetch(host+`/api/v1/transactions/${transaction.id}`,{
      method:'PATCH',headers:{'Content-Type':'application/json','X-Api-Key':key},
      body:JSON.stringify({transaction:{amount:'100',nature:'inflow'}}),
    })
    expect(updated.status).toBe(200)
    expect(await updated.json()).toMatchObject({classification:'income',transfer})
    await sql(env.DB,'DELETE FROM api_keys WHERE id=?','cross-currency-key').run()
  })

  test('matches existing cross-currency transfers within the dated rate tolerance', async () => {
    const fromId=await saveAccount(env.DB,{name:'Matched USD source',type:'depository',opening_balance:'0',currency:'USD',opening_date:'2024-01-01'})
    const toId=await saveAccount(env.DB,{name:'Matched VND destination',type:'depository',opening_balance:'0',currency:'VND',opening_date:'2024-01-01'})
    await form('/exchange_rates',{from_currency:'USD',to_currency:'VND',date:today(),rate:'25000'},owner)
    const outflow='matched-usd-outflow',inflow='matched-vnd-inflow'
    await env.DB.batch([
      insertEntry(env.DB,outflow,{accountId:fromId,date:today(),name:'USD transfer',amount:'100',currency:'USD'}),
      insertEntry(env.DB,inflow,{accountId:toId,date:today(),name:'VND transfer',amount:'-2520000',currency:'VND'}),
    ])
    const candidates=await app.fetch(host+`/transactions/${outflow}/transfer_match/new`,{headers:{Cookie:owner,'Turbo-Frame':'modal'}})
    expect(candidates.status).toBe(200)
    const choices=await candidates.text()
    expect(choices).toContain('VND transfer')
    expect(choices).toContain('Matching method')
    expect(choices).toContain('Match existing transaction (recommended)')
    expect(choices).toMatch(/data-transfer-match-target="newSelect" class="hidden" disabled/)
    expect((await form(`/transactions/${outflow}/transfer_match`,{
      'transfer_match[method]':'existing','transfer_match[matched_entry_id]':inflow,
    },owner)).status).toBe(303)
    expect(await first(env.DB,'SELECT source,status FROM transfers WHERE id=(SELECT transfer_id FROM entries WHERE id=?)',outflow))
      .toEqual({source:'match',status:'confirmed'})
  })

  test('validates explicit existing transfer links separately from FX suggestions', async () => {
    const db=env.DB
    const source=await saveAccount(db,{name:'Manual match loan source',type:'loan',currency:'AUD'})
    const target=await saveAccount(db,{name:'Manual match cash destination',type:'depository',currency:'VND'})
    const day=today(), outflow='explicit-fx-outflow', inflow='explicit-fx-inflow', expired='explicit-fx-too-old'
    try {
      await db.batch([
        insertEntry(db,outflow,{accountId:source,date:day,name:'Explicit AUD debit',amount:'22',currency:'AUD'}),
        insertEntry(db,inflow,{accountId:target,date:day,name:'Explicit VND credit',amount:'-249999',currency:'VND'}),
        insertEntry(db,expired,{accountId:target,date:shiftDate(day,-5),name:'Expired VND credit',amount:'-22',currency:'VND'}),
        touchLedger(db),
      ])
      const path=`/transactions/${outflow}/transfer_match`
      const choices=await web(path+'/new',owner)
      expect(await choices.text()).not.toContain('Explicit VND credit')
      const attempt=(id:string)=>form(path,{'transfer_match[method]':'existing','transfer_match[matched_entry_id]':id},owner)
      const failed=await attempt(expired)
      expect(failed.status).toBe(422)
      expect(await failed.text()).toContain('Must be within 4 days.')
      expect((await attempt(inflow)).status).toBe(303)
      const transfer=await first(db,`SELECT status,payment_type,inflow_entry_id,outflow_entry_id FROM transfers
        WHERE id=(SELECT transfer_id FROM entries WHERE id=?)`,outflow)
      expect(transfer).toEqual({status:'confirmed',payment_type:'loan_payment',inflow_entry_id:inflow,outflow_entry_id:outflow})
      expect((await attempt(inflow)).status).toBe(303)
      expect(await first(db,'SELECT count(*) AS total FROM transfers WHERE outflow_entry_id=?',outflow)).toEqual({total:1})
    } finally {
      await db.batch([sql(db,'DELETE FROM transfers WHERE outflow_entry_id=?',outflow),
        sql(db,'DELETE FROM accounts WHERE id IN (?,?)',source,target),touchLedger(db)])
    }
  })

  test('reassigns transactions and tags before deleting categories or tags', async () => {
    const account=await first<{id:string}>(env.DB,"SELECT id FROM accounts WHERE name='Tiền mặt'")
    const oldCategory='delete-category-old',newCategory='delete-category-new'
    const oldTag='delete-tag-old',newTag='delete-tag-new'
    await env.DB.batch([
      sql(env.DB,"INSERT INTO categories(id,name,classification) VALUES (?,'Old food','expense')",oldCategory),
      sql(env.DB,"INSERT INTO categories(id,name,classification) VALUES (?,'New food','expense')",newCategory),
      sql(env.DB,"INSERT INTO tags(id,name) VALUES (?,'Old tag')",oldTag),
      sql(env.DB,"INSERT INTO tags(id,name) VALUES (?,'New tag')",newTag),
    ])
    const entry=await import('../../app/models/ledger').then(({saveTransaction})=>saveTransaction(env.DB,{
      name:'Reassigned transaction',account_id:account!.id,date:today(),amount:'1234',nature:'expense',category_id:oldCategory,tag_ids:[oldTag],
    }))
    expect((await form(`/categories/${oldCategory}/deletions`,{replacement_category_id:newCategory},owner)).status).toBe(303)
    expect((await form(`/tags/${oldTag}/deletions`,{replacement_tag_id:newTag},owner)).status).toBe(303)
    expect(await first(env.DB,'SELECT category_id FROM entries WHERE id=?',entry)).toEqual({category_id:newCategory})
    expect(await first(env.DB,'SELECT tag_id FROM entry_tags WHERE entry_id=?',entry)).toEqual({tag_id:newTag})
  })

  test('matches Rails nested family merchant CRUD fields and verbs', async () => {
    const created=await form('/family_merchants',{'family_merchant[name]':'Cửa hàng mẫu','family_merchant[color]':'#113355'},owner)
    expect(created.headers.get('location')).toBe('/family_merchants')
    const merchant=await first<{id:string;color:string}>(env.DB,"SELECT id,color FROM merchants WHERE name='Cửa hàng mẫu'")
    expect(familyMerchantColors).toContain(merchant?.color)
    expect((await web(`/family_merchants/${merchant!.id}/edit`,owner)).status).toBe(200)
    const updated=await app.fetch(host+`/family_merchants/${merchant!.id}`,{
      method:'PATCH',redirect:'manual',headers:{Origin:host,Cookie:owner,'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({'family_merchant[name]':'Cửa hàng mẫu mới','family_merchant[color]':'#224466'}),
    })
    expect(updated.status).toBe(303)
    const updatedMerchant=await first<{name:string;color:string}>(env.DB,'SELECT name,color FROM merchants WHERE id=?',merchant!.id)
    expect(updatedMerchant?.name).toBe('Cửa hàng mẫu mới')
    expect(familyMerchantColors).toContain(updatedMerchant?.color)
    const deleted=await app.fetch(host+`/family_merchants/${merchant!.id}`,{method:'DELETE',redirect:'manual',headers:{Origin:host,Cookie:owner}})
    expect(deleted.status).toBe(303)
    expect(await first(env.DB,'SELECT id FROM merchants WHERE id=?',merchant!.id)).toBeNull()
  })

  test('renders the category dropdown and accepts the nested Rails category route', async () => {
    const accountId=await saveAccount(env.DB,{name:'Category route account',type:'depository',currency:'VND'})
    const categoryResponse=await form('/categories',{'category[name]':'Rails category','category[classification]':'expense'},owner)
    expect(categoryResponse.status).toBe(303)
    const category=await first<{id:string}>(env.DB,"SELECT id FROM categories WHERE name='Rails category'")
    const transaction=await form('/transactions',{name:'Category route transaction',account_id:accountId,date:today(),amount:'2000',nature:'expense'},owner)
    const id=transaction.headers.get('location')!.split('/').pop()!
    const dropdown=await web(`/category/dropdown?category_id=${category!.id}&transaction_id=${id}`,owner)
    expect(dropdown.status).toBe(200)
    expect(await dropdown.text()).toContain('Rails category')
    const update=await app.fetch(host+`/transactions/${id}/category`,{
      method:'PATCH',redirect:'manual',headers:{Origin:host,Cookie:owner,'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({'entry[entryable_type]':'Transaction','entry[entryable_attributes][id]':id,
        'entry[entryable_attributes][category_id]':category!.id}),
    })
    expect(update.status).toBe(303)
    expect(await first(env.DB,'SELECT category_id,category_locked FROM entries WHERE id=?',id)).toEqual({category_id:category!.id,category_locked:1})
  })

  test('enforces Rails entry minimum date and exposes its transaction form bound', async () => {
    const accountId=await saveAccount(env.DB,{name:'Entry date boundary',type:'depository',currency:'VND'})
    const minimum=minimumEntryDate()
    const tooOld=await form('/transactions',{account_id:accountId,name:'Too old entry',date:minimum,amount:'1',nature:'expense'},owner)
    expect(tooOld.status).toBe(422)
    const tooOldForm=await form('/transactions',{'entry[account_id]':accountId,'entry[name]':'Old nested entry',
      'entry[date]':minimum,'entry[amount]':'1','entry[currency]':'VND','entry[nature]':'outflow'},owner)
    expect(tooOldForm.status).toBe(422)
    const tooOldMarkup=(await tooOldForm.text()).replaceAll('&#39;',"'")
    expect(tooOldMarkup).toContain(`Date must be greater than ${minimum}`)
    expect(tooOldMarkup).not.toContain(`Date must be greater than ${minimum}.`)
    const allowedDate=shiftDate(minimum,1)
    const allowed=await form('/transactions',{account_id:accountId,name:'Supported entry',date:allowedDate,amount:'1',nature:'expense'},owner)
    expect(allowed.status).toBe(303)
    const markup=await (await web(`/transactions/new?account_id=${accountId}`,owner)).text()
    expect(markup).toContain(`min="${minimum}"`)
  })

  test('bulk transaction editor mirrors Rails date, category, merchant, tag, and note fields', async () => {
    const accountId=await saveAccount(env.DB,{name:'Bulk update account',type:'depository',currency:'VND'})
    const category=await saveLabel(env.DB,'categories',{name:'Bulk update category',classification:'expense'})
    const merchant=await saveLabel(env.DB,'merchants',{name:'Bulk update merchant'})
    const tag=await saveLabel(env.DB,'tags',{name:'Bulk update tag'})
    const entryId=await saveTransaction(env.DB,{account_id:accountId,name:'Before bulk edit',date:today(),amount:'3000',nature:'expense'})
    const markup=await (await web('/transactions/bulk_update/new',owner)).text()
    expect(markup).toContain('<turbo-frame id="bulk_transaction_edit_drawer">')
    expect(markup).toContain('>Cancel</button>')
    expect(markup).toMatch(/<input type="hidden" name="bulk_update\[tag_ids\]\[\]" value=""\s*\/?\s*>/)
    for(const field of ['bulk_update[date]','bulk_update[category_id]','bulk_update[merchant_id]','bulk_update[tag_ids][]','bulk_update[notes]'])
      expect(markup).toContain(`name="${field}"`)
    const result=await form('/transactions/bulk_update',{
      'bulk_update[entry_ids][]':entryId,'bulk_update[date]':shiftDate(today(),-1),'bulk_update[category_id]':category,
      'bulk_update[merchant_id]':merchant,'bulk_update[tag_ids][]':tag,'bulk_update[notes]':'Updated in bulk',
    },owner)
    expect(result.status).toBe(303)
    expect(result.headers.get('location')).toBe('/transactions?notice=1+transactions+updated')
    expect(await first(env.DB,'SELECT date,category_id,merchant_id,notes FROM entries WHERE id=?',entryId))
      .toEqual({date:shiftDate(today(),-1),category_id:category,merchant_id:merchant,notes:'Updated in bulk'})
    expect(await first(env.DB,'SELECT tag_id FROM entry_tags WHERE entry_id=?',entryId)).toEqual({tag_id:tag})
  })

  test('bulk edits apply Rails blank and lock semantics and count only household entries', async () => {
    const db=env.DB
    const source=await saveAccount(db,{name:'Bulk semantics account',type:'depository',currency:'VND'})
    const other=await saveAccount(db,{name:'Foreign bulk semantics account',type:'depository',currency:'VND'})
    const tag=await saveLabel(db,'tags',{name:'Bulk semantics tag'})
    const category=await saveLabel(db,'categories',{name:'Bulk semantics category'})
    const day=today(), tagged='bulk-semantics-tagged', untagged='bulk-semantics-untagged', foreign='bulk-semantics-foreign'
    const anchor=(await first<{id:string}>(db,"SELECT id FROM entries WHERE account_id=? AND valuation_type='opening_anchor'",source))!.id
    const referer='/transactions?q%5Bsearch%5D=bulk&per_page=50'
    const request=(path:string,fields:[string,string][])=>app.fetch(host+path,{
      method:'POST',redirect:'manual',headers:{Origin:host,Cookie:owner,Referer:host+referer},body:new URLSearchParams(fields),
    })
    const entryField='bulk_update[entry_ids][]'
    const updatePath='/transactions/bulk_update'
    const deletePath='/transactions/bulk_deletion'

    try {
      await db.batch([
        insertEntry(db,tagged,{accountId:source,date:day,name:'Tagged bulk entry',amount:'15',currency:'VND',category,categoryLocked:false}),
        insertEntry(db,untagged,{accountId:source,date:day,name:'Untagged bulk entry',amount:'15',currency:'VND'}),
        insertEntry(db,foreign,{accountId:other,date:day,name:'Foreign bulk entry',amount:'15',currency:'VND',notes:'Protected'}),
        sql(db,'INSERT INTO entry_tags(entry_id,tag_id) VALUES (?,?)',tagged,tag),
        sql(db,"UPDATE accounts SET family_id='bulk-foreign-family' WHERE id=?",other),
        touchLedger(db),
      ])
      expect((await request(updatePath,[])).status).toBe(400)
      expect((await request(deletePath,[])).status).toBe(400)
      const invalid=await request(updatePath,[[entryField,tagged],['bulk_update[notes]','Must not save'],['bulk_update[tag_ids][]','nonexistent-tag']])
      expect(invalid.status).toBe(422)
      expect(await first(db,'SELECT notes FROM entries WHERE id=?',tagged)).toEqual({notes:null})
      const blank=await request(updatePath,[[entryField,tagged],['bulk_update[notes]','  '],['bulk_update[date]','']])
      expect(blank.headers.get('Location')).toBe(referer+'&notice=0+transactions+updated')

      const note=await request(updatePath,[[entryField,tagged],[entryField,tagged],[entryField,foreign],
        [entryField,'nonexistent-entry'],['bulk_update[notes]','  keep spaces  '],['bulk_update[category_id]',category]])
      expect(note.headers.get('Location')).toBe(referer+'&notice=1+transactions+updated')
      expect(await first(db,'SELECT notes,category_locked,tag_locked FROM entries WHERE id=?',tagged))
        .toEqual({notes:'  keep spaces  ',category_locked:0,tag_locked:1})
      expect(await first(db,'SELECT tag_id FROM entry_tags WHERE entry_id=?',tagged)).toEqual({tag_id:tag})
      expect(await first(db,'SELECT notes FROM entries WHERE id=?',foreign)).toEqual({notes:'Protected'})

      const clear=await request(updatePath,[[entryField,tagged],[entryField,untagged],['bulk_update[tag_ids][]','']])
      expect(clear.headers.get('Location')).toBe(referer+'&notice=2+transactions+updated')
      expect(await first(db,'SELECT tag_id FROM entry_tags WHERE entry_id=?',tagged)).toBeNull()
      expect(await first(db,'SELECT tag_locked FROM entries WHERE id=?',untagged)).toEqual({tag_locked:0})

      const newDate=shiftDate(day,-2)
      const mixed=await request(updatePath,[[entryField,anchor],[entryField,untagged],['bulk_update[date]',newDate]])
      expect(mixed.headers.get('Location')).toBe(referer+'&notice=2+transactions+updated')
      expect(await first(db,'SELECT opening_date FROM accounts WHERE id=?',source)).toEqual({opening_date:newDate})
      const deleted=await request(deletePath,[['bulk_delete[entry_ids][]',anchor],['bulk_delete[entry_ids][]',foreign],
        ['bulk_delete[entry_ids][]','nonexistent-entry']])
      expect(deleted.headers.get('Location')).toBe(referer+'&notice=1+transaction+deleted')
      expect(await first(db,'SELECT id FROM entries WHERE id=?',anchor)).toBeNull()
      expect(await first(db,'SELECT notes FROM entries WHERE id=?',foreign)).toEqual({notes:'Protected'})
      await sql(db,'INSERT INTO entry_tags(entry_id,tag_id) VALUES (?,?)',tagged,tag).run()
      const deletedWithTag=await request(deletePath,[['bulk_delete[entry_ids][]',tagged]])
      expect(deletedWithTag.headers.get('Location')).toBe(referer+'&notice=1+transaction+deleted')
      expect(await first(db,'SELECT tag_id FROM entry_tags WHERE entry_id=?',tagged)).toBeNull()
    } finally {
      await db.batch([sql(db,'DELETE FROM accounts WHERE id IN (?,?)',source,other),sql(db,'DELETE FROM tags WHERE id=?',tag),
        sql(db,'DELETE FROM categories WHERE id=?',category),touchLedger(db)])
    }
  })

  test('creates missing local security metadata while importing portfolio trades', async () => {
    const accountId=await saveAccount(env.DB,{name:'CSV portfolio',type:'investment',opening_balance:'0',currency:'VND',opening_date:'2024-01-01'})
    const id=await createDraft(env.DB,'owner',{kind:'trades',filename:'portfolio.csv',headers:['date','ticker','exchange_operating_mic','currency','qty','price','account','name']})
    await appendDraft(env.DB,id,{start:1,rows:[
      [today(),'CSVNEW','XTEST','VND','2','5000','CSV portfolio','Local security buy'],
      [today(),'CSVZERO','XTEST','VND','0','0','CSV portfolio','Zero value trade'],
    ]})
    const background={...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    await submitImport(background,id,{map_date:'0',map_ticker:'1',map_exchange_operating_mic:'2',map_currency:'3',map_qty:'4',map_price:'5',
      map_account:'6',map_name:'7',account_id:accountId,date_format:'%Y-%m-%d',number_format:'1,234.56',signage_convention:'inflows_positive'})
    const job=await first<{id:string}>(env.DB,"SELECT id FROM jobs WHERE ref=? AND kind='import'",id)
    await processJob(background,job!.id)
    await processJob(background,job!.id)
    expect(await first(env.DB,"SELECT ticker,name FROM securities WHERE ticker='CSVNEW'")).toEqual({ticker:'CSVNEW',name:'CSVNEW'})
    expect(await first(env.DB,"SELECT COUNT(*) AS count FROM entries WHERE import_id=? AND kind='trade'",id)).toEqual({count:2})
    expect(await first(env.DB,"SELECT quantity,price,amount FROM entries WHERE import_id=? AND name='Zero value trade'",id))
      .toEqual({quantity:'0',price:'0',amount:'0'})
  })

  test('keeps Rails trade model presence-only validation for zero quantity and price', async () => {
    const accountId=await saveAccount(env.DB,{name:'Zero trade portfolio',type:'investment',opening_balance:'0',currency:'VND',opening_date:'2024-01-01'})
    const result=await form('/trades',{account_id:accountId,'model[type]':'buy','model[manual_ticker]':'ZERO','model[qty]':'0','model[price]':'0','model[date]':today()},owner)
    expect(result.status).toBe(303)
    expect(await first(env.DB,"SELECT quantity,price,amount FROM entries WHERE account_id=? AND kind='trade'",accountId))
      .toEqual({quantity:'0',price:'0',amount:'0'})
  })

  test('supports local ticker trades, interest, deposits and investment withdrawals', async () => {
    const investmentId=await saveAccount(env.DB,{name:'Trade activity portfolio',type:'investment',opening_balance:'1000000',currency:'VND',opening_date:'2024-01-01'})
    const cashId=await saveAccount(env.DB,{name:'Trade activity cash',type:'depository',opening_balance:'100000',currency:'VND',opening_date:'2024-01-01'})
    expect((await web(`/trades/new?account_id=${investmentId}`,owner)).status).toBe(200)
    const trade=await form(`/trades?account_id=${investmentId}`,{
      account_id:investmentId,'model[type]':'buy','model[manual_ticker]':'VNM','model[qty]':'2','model[price]':'50000','model[date]':today(),
    },owner)
    expect(trade.headers.get('location')?.split('?')[0]).toBe(`/accounts/${investmentId}`)
    const entry=await first<{id:string;name:string;amount:string;security_id:string}>(env.DB,
      "SELECT id,name,amount,security_id FROM entries WHERE account_id=? AND kind='trade'",investmentId)
    expect(entry).toMatchObject({name:'Buy 2.0 shares of VNM',amount:'100000'})
    expect(await first(env.DB,'SELECT ticker FROM securities WHERE id=?',entry!.security_id)).toEqual({ticker:'VNM'})
    expect((await web('/securities?q=VNM',owner)).status).toBe(200)
    const interest=await form('/trades',{account_id:investmentId,'model[type]':'interest','model[amount]':'10000','model[date]':today()},owner)
    expect(interest.status).toBe(303)
    expect(await first(env.DB,"SELECT amount FROM entries WHERE account_id=? AND name='Interest payment'",investmentId)).toEqual({amount:'-10000'})
    await form('/trades',{account_id:investmentId,'model[type]':'deposit','model[amount]':'200000','model[date]':today()},owner)
    expect(await first(env.DB,"SELECT amount FROM entries WHERE account_id=? AND name='Deposit to Trade activity portfolio'",investmentId)).toEqual({amount:'-200000'})
    const withdrawal=await form('/trades',{account_id:investmentId,'model[type]':'withdrawal','model[amount]':'50000',
      'model[transfer_account_id]':cashId,'model[date]':today()},owner)
    expect(withdrawal.status).toBe(303)
    expect(await rows(env.DB,"SELECT amount FROM entries WHERE transfer_id=(SELECT id FROM transfers ORDER BY rowid DESC LIMIT 1) ORDER BY amount_key"))
      .toHaveLength(2)
    const updated=await app.fetch(host+`/trades/${entry!.id}`,{
      method:'PATCH',redirect:'manual',headers:{Origin:host,Cookie:owner,'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({'entry[nature]':'outflow','entry[date]':today(),'entry[entryable_attributes][qty]':'3',
        'entry[entryable_attributes][price]':'60000','entry[notes]':'updated trade'}),
    })
    expect(updated.status).toBe(303)
    expect(await first(env.DB,'SELECT amount,quantity,notes FROM entries WHERE id=?',entry!.id))
      .toEqual({amount:'180000',quantity:'3',notes:'updated trade'})
  })

  test('looks up local tickers on demand and retains the selected security when validating a trade', async () => {
    const db=env.DB
    const account=await saveAccount(db,{name:'Local ticker search portfolio',type:'investment',currency:'VND'})
    const foreign=await saveAccount(db,{name:'Foreign ticker search portfolio',type:'investment',currency:'VND'})
    const fixtures = [
      ['picker-prefix','PICKERBETA','HNX','Picker company'],
      ['picker-exact','PICKER','HOSE','Picker company exact'],
      ['picker-literal','PICKER%','UPCOM','Percent ticker'],
    ]
    const todayDate=today()
    const path=`/trades?account_id=${account}`
    const search=async(q:string)=>{
      const reply=await app.fetch(host+'/securities?'+new URLSearchParams({q}),{headers:{Cookie:owner,Accept:'application/json'}})
      expect(reply.status).toBe(200)
      return (await reply.json<{securities:{id:string}[]}>()).securities.map(({id})=>id)
    }
    try {
      await db.batch(fixtures.map(([id,ticker,exchange,name])=>sql(db,
        "INSERT INTO securities(id,ticker,exchange,name,currency) VALUES (?,?,?,?,'VND')",id,ticker,exchange,name)))
      expect((await search('picker')).slice(0,3)).toEqual(['picker-exact','picker-literal','picker-prefix'])
      expect(await search('PICKER%')).toEqual(['picker-literal'])
      const setup=await app.fetch(host+`/trades/new?account_id=${account}`,{headers:{Cookie:owner,'Turbo-Frame':'modal'}})
      const setupMarkup=await setup.text()
      expect(setupMarkup).toContain('role="combobox"')
      expect(setupMarkup).toContain('data-security-picker-url-value="/securities"')
      expect(setupMarkup).not.toContain('Picker company exact')
      const data={'model[type]':'buy','model[manual_ticker]':'PICKER',security_id:'picker-exact','model[qty]':'2',
        'model[price]':'121000','model[currency]':'VND','model[date]':todayDate}
      const malformed=await form(path,{...data,'model[type]':'unknown'},owner)
      expect(malformed.status).toBe(422)
      expect(await malformed.text()).toContain('Select a valid transaction type.')
      expect((await form(path,{...data,security_id:'picker-missing'},owner)).status).toBe(422)
      const invalidPrice=await form(path,{...data,'model[price]':'invalid'},owner)
      expect(invalidPrice.status).toBe(422)
      expect(await invalidPrice.text()).toContain('name="security_id" value="picker-exact"')
      expect((await form(path,data,owner)).status).toBe(303)
      expect(await first(db,"SELECT security_id,amount,quantity FROM ledger WHERE account_id=? AND kind='trade'",account))
        .toEqual({security_id:'picker-exact',amount:'242000',quantity:'2'})
      await saveTrade(db,{account_id:foreign,security_id:'picker-exact',side:'buy',date:todayDate,quantity:'1',price:'10'})
      const hiddenTrade=(await first<{id:string}>(db,"SELECT id FROM entries WHERE account_id=? AND kind='trade'",foreign))!.id
      await sql(db,"UPDATE accounts SET family_id='different-holding-family' WHERE id=?",foreign).run()
      expect((await web('/trades/'+hiddenTrade,owner)).status).toBe(404)
      expect((await web('/holdings?account_id='+foreign,owner)).status).toBe(404)
      const investments = await (await web('/investments',owner)).text()
      expect(investments).toContain('PICKER · Bought 2')
      expect(investments).not.toContain(`href="/trades/${hiddenTrade}"`)
    } finally {
      await db.batch([sql(db,'DELETE FROM accounts WHERE id IN (?,?)',account,foreign),
        sql(db,'DELETE FROM securities WHERE id IN (?,?,?)',...fixtures.map(([id])=>id)),touchLedger(db)])
    }
  })

  test('keeps trade modal errors in place and updates the Rails drawer and Activity entry', async () => {
    const db = env.DB
    const account = await saveAccount(db, { name:'Trade drawer brokerage', type:'investment', currency:'VND' })
    const other = await saveAccount(db, { name:'Other trade drawer brokerage', type:'investment', currency:'VND' })
    const ticker = 'DRAWERPARITY'
    const day = today()
    const activity = `/accounts/${account}?tab=activity`
    const stream = 'text/vnd.turbo-stream.html'
    const headers = { Accept:`${stream}, text/html`, Cookie:owner, Origin:host, Referer:host + activity }
    const newPath = `/trades?account_id=${account}`
    const fields = { account_id:other, 'model[type]':'sell', 'model[manual_ticker]':ticker, 'model[qty]':'2', 'model[price]':'10',
      'model[currency]':'USD', 'model[date]':day }

    try {
      const modal = await app.fetch(host + `/trades/new?account_id=${account}`, { headers:{ Cookie:owner, 'Turbo-Frame':'modal' } })
      expect(modal.status).toBe(200)
      const modalMarkup = await modal.text()
      expect(modalMarkup).toContain(`action="${newPath}"`)
      expect(modalMarkup).not.toContain('name="account_id"')

      const failed = await app.fetch(host + newPath, { method:'POST', headers:{ ...headers, 'Turbo-Frame':'modal' },
        body:new URLSearchParams({ ...fields, 'model[price]':'broken' }) })
      expect(failed.status).toBe(422)
      const retryMarkup = await failed.text()
      expect(retryMarkup).toContain('<turbo-frame id="modal">')
      expect(retryMarkup).toContain('Trade price is invalid')
      expect(retryMarkup).toContain('value="broken"')
      expect(await first(db, 'SELECT id FROM securities WHERE ticker=?', ticker)).toBeNull()

      const created = await app.fetch(host + newPath, { method:'POST', headers, body:new URLSearchParams(fields) })
      expect(created.status).toBe(200)
      expect(created.headers.get('Content-Type')).toContain(stream)
      expect(await created.text()).toContain(`target="${activity}&amp;notice=Entry+created"`)
      const entry = (await first<{ id: string; trade_id: string; security_id: string; amount: string; quantity: string; currency: string; trade_currency: string }>(db,
        "SELECT id,trade_id,security_id,amount,quantity,currency,trade_currency FROM entries WHERE account_id=? AND kind='trade'", account))!
      expect(entry).toMatchObject({ amount:'-20', quantity:'-2', currency:'USD', trade_currency:'USD' })
      expect(await first(db, 'SELECT currency FROM securities WHERE id=?', entry.security_id)).toEqual({ currency:'USD' })
      expect((await form('/security_prices', { security_id:entry.security_id, date:day, price:'15' }, owner)).status).toBe(303)

      const path = `/trades/${entry.id}`
      const drawer = await app.fetch(host + path, { headers:{ Cookie:owner, 'Turbo-Frame':'drawer' } })
      expect(drawer.status).toBe(200)
      const drawerMarkup = await drawer.text()
      expect(drawerMarkup).toContain(`id="header_entry_${entry.id}"`)
      expect(drawerMarkup).toContain('Current Market Price')
      expect(drawerMarkup).not.toContain('Purchase Quantity')
      expect(drawerMarkup).toContain(`name="entry[entryable_attributes][id]" value="${entry.trade_id}"`)

      const update = (fields: Record<string, string>) => app.fetch(host + path, { method:'PATCH', redirect:'manual',
        headers:{ ...headers, 'Turbo-Frame':'drawer' }, body:new URLSearchParams(fields) })
      const switched = await update({ 'entry[nature]':'outflow', 'entry[currency]':'VND', 'entry[entryable_attributes][qty]':'2',
        'entry[entryable_attributes][price]':'10', 'entry[entryable_attributes][id]':entry.trade_id })
      expect(switched.status).toBe(200)
      expect(switched.headers.get('Content-Type')).toContain(stream)
      const updates = await switched.text()
      expect(updates).toContain(`action="replace" target="header_entry_${entry.id}"`)
      expect(updates).toContain(`action="replace" target="entry_${entry.id}"`)
      expect(updates).toContain('Purchase Quantity')
      expect(updates).toContain('50.0%')
      expect(await first(db, 'SELECT amount,quantity,currency,trade_currency FROM entries WHERE id=?', entry.id))
        .toEqual({ amount:'20', quantity:'2', currency:'VND', trade_currency:'USD' })

      expect((await update({ 'entry[entryable_attributes][price]':'12.34', 'entry[notes]':'  brokerage note  ' })).status).toBe(200)
      expect(await first(db, 'SELECT amount,price,notes FROM entries WHERE id=?', entry.id))
        .toEqual({ amount:'20', price:'12.34', notes:'  brokerage note  ' })
      const invalid = await update({ 'entry[entryable_attributes][qty]':'broken quantity' })
      expect(invalid.status).toBe(422)
      expect(await invalid.text()).toContain('value="broken quantity"')

      const excluded = await app.fetch(host + path, { method:'POST', headers, body:new URLSearchParams([
        ['_method','patch'], ['entry[excluded]','0'], ['entry[excluded]','1'],
      ]) })
      expect(excluded.status).toBe(200)
      expect(await first(db, 'SELECT excluded FROM entries WHERE id=?', entry.id)).toEqual({ excluded:1 })
      const archive = unzipSync(await buildFamilyArchive(db, new Date().toISOString(), {}))
      const exported = strFromU8(archive['all.ndjson']).split('\n').find((line) => line.includes(entry.trade_id))
      expect(JSON.parse(exported!).data).toMatchObject({ currency:'USD', price:'12.34' })
      const removed = await app.fetch(host + path, { method:'DELETE', headers, redirect:'manual' })
      expect(removed.headers.get('Location')).toBe(`${activity}&notice=Entry+deleted`)
      expect(await first(db, 'SELECT id FROM entries WHERE id=?', entry.id)).toBeNull()
    } finally {
      await db.batch([sql(db, 'DELETE FROM accounts WHERE id IN (?,?)', account, other),
        sql(db, 'DELETE FROM securities WHERE ticker=?', ticker), touchLedger(db)])
    }
  })

  test('imports accounts with an opening valuation anchor', async () => {
    const db=env.DB
    const background={...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    const id=await createDraft(db,'owner',{kind:'accounts',filename:'accounts.csv',headers:['type','name','amount','currency']})
    await appendDraft(db,id,{start:1,rows:[['Depository','Imported checking','250000','VND']]})
    const typeField=importMapKey('entity_type','Depository')
    await submitImport(background,id,{
      map_entity_type:'0',map_name:'1',map_amount:'2',map_currency:'3',[typeField]:'depository',
    })
    const job=await first<{id:string}>(db,"SELECT id FROM jobs WHERE ref=? AND kind='import'",id)
    await processJob(background,job!.id)
    await processJob(background,job!.id)
    const account=await first<{id:string;opening_balance:string}>(db,"SELECT id,opening_balance FROM accounts WHERE import_id=?",id)
    expect(account).toMatchObject({opening_balance:'250000'})
    expect(await first(db,"SELECT valuation_type,amount FROM entries WHERE account_id=? AND kind='valuation'",account!.id))
      .toEqual({valuation_type:'opening_anchor',amount:'250000'})
  })

  test('imports Mint debit and credit rows with category and label mappings', async () => {
    const accountId=await saveAccount(env.DB,{name:'Mint import account',type:'depository',currency:'VND',opening_balance:'0',opening_date:'2024-01-01'})
    const id=await createDraft(env.DB,'owner',{kind:'mint',filename:'mint.csv',headers:[
      'Date','Amount','Account Name','Description','Category','Labels','Currency','Notes','Transaction Type',
    ]})
    await appendDraft(env.DB,id,{start:1,rows:[
      ['05.01.2024','50.000,00','Checking','Mint groceries','Mint Food','Mint label','VND','Weekly shopping','debit'],
      ['06.01.2024','100.000,00','Checking','Mint salary','Mint Income','','VND','Monthly salary','credit'],
    ]})
    const background={...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    await submitImport(background,id,{
      map_date:'0',map_amount:'1',map_name:'3',map_category:'4',map_tags:'5',map_currency:'6',map_notes:'7',map_entity_type:'8',
      account_id:accountId,date_format:'%d.%m.%Y',number_format:'1.234,56',signage_convention:'inflows_positive',
    })
    const job=await first<{id:string}>(env.DB,"SELECT id FROM jobs WHERE ref=? AND kind='import'",id)
    await processJob(background,job!.id)
    await processJob(background,job!.id)
    expect(await rows(env.DB,'SELECT name,amount FROM ledger WHERE import_id=? ORDER BY date',id)).toEqual([
      {name:'Mint groceries',amount:'50000'},{name:'Mint salary',amount:'-100000'},
    ])
    expect(await first(env.DB,"SELECT c.name,c.classification,t.name AS tag FROM entries e JOIN categories c ON c.id=e.category_id JOIN entry_tags et ON et.entry_id=e.id JOIN tags t ON t.id=et.tag_id WHERE e.import_id=? AND e.name='Mint groceries'",id))
      .toEqual({name:'Mint Food',classification:'expense',tag:'Mint label'})
    expect(await first(env.DB,"SELECT category_locked,merchant_locked,tag_locked,name_locked FROM entries WHERE import_id=? AND name='Mint groceries'",id))
      .toEqual({category_locked:0,merchant_locked:0,tag_locked:0,name_locked:0})
  })

  test('parses configured date separators exactly', () => {
    expect(importDate('31.01.2024','%d.%m.%Y')).toBe('2024-01-31')
    expect(()=>importDate('31x01x2024','%d.%m.%Y')).toThrow('Date must exactly match the format: %d.%m.%Y.')
    expect(()=>importDate(shiftDate(today(),1),'%Y-%m-%d')).toThrow('Date must be between')
  })

  test('blocks CSV confirmation until invalid dates and numbers are corrected', async () => {
    const db=env.DB
    const account=await saveAccount(db,{name:'CSV validation account',type:'depository',currency:'VND'})
    const id=await createDraft(db,'owner',{kind:'transactions',filename:'validation.csv',headers:['date','name','amount']})
    try {
      await appendDraft(db,id,{start:1,rows:[['31x01x2024','Bad date row','1.000,00'],['01.02.2024','Bad amount row','invalid']]})
      const configured=await form(`/imports/${id}/configuration`,{
        map_date:'0',map_name:'1',map_amount:'2',account_id:account,date_format:'%d.%m.%Y',number_format:'1.234,56',
      },owner)
      expect(configured.headers.get('location')).toBe(`/imports/${id}/clean`)
      const validation=await inspectImportRows(db,await getImport(db,id),1,false)
      expect(validation.invalidCount).toBe(2)
      expect(validation.rows[0].errors[0]).toContain('Date must exactly match the format: %d.%m.%Y.')
      expect(validation.rows[1].fieldErrors.amount).toBe('amount is required.')
      const clean=await web(`/imports/${id}/clean`,owner)
      const cleanMarkup=await clean.text()
      expect(cleanMarkup).toContain('2 rows have errors')
      expect(cleanMarkup).toContain('Date must exactly match the format: %d.%m.%Y.')
      expect(cleanMarkup).toContain('amount is required.')
      const blocked=await web(`/imports/${id}/confirm`,owner)
      expect(blocked.headers.get('location')).toMatch(new RegExp(`^/imports/${id}/clean\\?view=errors`))
      await form(`/imports/${id}/rows/1`,{cell_0:'31.01.2024'},owner)
      await form(`/imports/${id}/rows/2`,{cell_2:'2.000,00'},owner)
      const cleaned=await web(`/imports/${id}/clean`,owner)
      expect(await cleaned.text()).toContain('Your data has been cleaned.')
      expect((await web(`/imports/${id}/confirm`,owner)).status).toBe(200)
    } finally {
      await sql(db,'DELETE FROM imports WHERE id=?',id).run()
      await sql(db,'DELETE FROM accounts WHERE id=?',account).run()
      await touchLedger(db).run()
    }
  })

  test('saves logical import fields independently and publishes the cleaned values', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'Inline CSV import account',type:'depository',currency:'VND'})
    const id = await createDraft(db,'owner',{kind:'transactions',filename:'inline.csv',headers:['Raw date header','Unused source column','Raw amount header']})
    const path = `/imports/${id}`
    const background = {...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    const patch = (row:number, field:string, value:string) => app.fetch(host+`${path}/rows/${row}`, {
      method:'PATCH', redirect:'manual', headers:{Origin:host,Cookie:owner,'Turbo-Frame':`${field}_import_row_${row}`},
      body:new URLSearchParams({[`import_row[${field}]`]:value}),
    })

    try {
      await appendDraft(db,id,{start:1,rows:[['bad date','Hidden raw value','1.234,56'],['01.02.2024','Other hidden value','invalid']]})
      expect((await form(`${path}/configuration`,{map_date:'0',map_amount:'2',account_id:account,date_format:'%d.%m.%Y',number_format:'1.234,56'},owner)).status).toBe(303)
      const clean = await web(`${path}/clean?view=errors&per_page=1`,owner)
      expect(clean.status).toBe(200)
      const firstPage = await clean.text()
      expect(firstPage).toContain('2 rows have errors')
      expect(firstPage).toContain('id="date_import_row_1"')
      expect(firstPage).not.toContain('id="date_import_row_2"')
      expect(firstPage).not.toContain('Unused source column')
      expect(firstPage).toContain('value="1234.56"')
      expect(firstPage).toContain('value="VND"')
      expect(firstPage).toContain('aria-invalid="true"')
      expect(firstPage).toContain('view=errors&amp;page=2')
      expect(await (await web(`${path}/clean?view=errors&per_page=1&page=999`,owner)).text()).toContain('id="date_import_row_2"')

      const changes = await Promise.all([patch(1,'date','31.01.2024'),patch(1,'category','Inline imported category'),patch(1,'name','Inline imported transaction')])
      expect(changes.map(({status})=>status)).toEqual([303,303,303])
      expect(changes.map((response)=>response.headers.get('Location'))).toEqual(Array(3).fill(`${path}/rows/1`))
      const stored = await first<{cells:string;edits:string}>(db,'SELECT cells,edits FROM import_rows WHERE import_id=? AND position=1',id)
      expect(JSON.parse(stored!.cells)).toEqual(['bad date','Hidden raw value','1.234,56'])
      expect(JSON.parse(stored!.edits)).toEqual({date:'31.01.2024',category:'Inline imported category',name:'Inline imported transaction'})
      const row = await app.fetch(host+`${path}/rows/1`,{headers:{Cookie:owner,'Turbo-Frame':'date_import_row_1'}})
      expect(await row.text()).not.toContain('aria-invalid="true"')
      const remaining = await web(`${path}/clean?view=errors`,owner)
      const remainingMarkup = await remaining.text()
      expect(remainingMarkup).toContain('1 row has errors')
      expect(remainingMarkup).not.toContain('id="date_import_row_1"')
      expect((await patch(2,'amount','2000.01')).status).toBe(303)

      const status = await app.fetch(host+`${path}/clean?view=errors&per_page=1`,{headers:{Cookie:owner,'Turbo-Frame':'import_clean_status'}})
      const statusMarkup = await status.text()
      expect(statusMarkup).toContain('Your data has been cleaned.')
      expect(statusMarkup).not.toContain('id="date_import_row_1"')
      const maps = await web(`${path}/confirm`,owner)
      expect(maps.status).toBe(200)
      expect(await maps.text()).toContain('Inline imported category')

      await submitImport(background,id,{[importMapKey('category','Inline imported category')]:'__new__'})
      const job = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE ref=? AND kind='import'",id))!.id
      await processJob(background,job)
      await processJob(background,job)
      expect((await getImport(db,id)).status).toBe('complete')
      expect(await rows(db,`SELECT e.date,e.name,e.amount,e.currency,c.name AS category FROM entries e
        LEFT JOIN categories c ON c.id=e.category_id WHERE e.import_id=? ORDER BY e.date`,id)).toEqual([
        {date:'2024-01-31',name:'Inline imported transaction',amount:'-1234.56',currency:'VND',category:'Inline imported category'},
        {date:'2024-02-01',name:'Imported item',amount:'-2000.01',currency:'VND',category:null},
      ])
      expect((await patch(1,'name','Attempt after publishing')).status).toBe(409)
    } finally {
      await db.batch([sql(db,'DELETE FROM jobs WHERE ref IN (?,?)',id,`import:${id}`),sql(db,'DELETE FROM imports WHERE id=?',id),
        sql(db,'DELETE FROM accounts WHERE id=?',account),sql(db,'DELETE FROM categories WHERE name=?','Inline imported category'),touchLedger(db)])
    }
  })

  test('persists each Rails import mapping and publishes with explicit unassigned choices', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'Persisted map account',type:'depository',currency:'VND'})
    const foreign = await saveAccount(db,{name:'Other household map account',type:'depository',currency:'VND'})
    const sourceCategory = await saveLabel(db,'categories',{name:'Existing CSV category',classification:'income'})
    const sourceTag = await saveLabel(db,'tags',{name:'Existing CSV tag'})
    const targetTag = await saveLabel(db,'tags',{name:'Tag for blank CSV rows'})
    const id = await createDraft(db,'owner',{kind:'transactions',filename:'map.csv',headers:['date','amount','name','category','tags','account']})
    const path = `/imports/${id}`
    const background = {...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    const patchMapping = (field:string, key:string, value:string, step:number) => app.fetch(host+`${path}/mappings/${importMapKey(field,key)}`,{
      method:'PATCH',redirect:'manual',headers:{Cookie:owner,Origin:host,Referer:host+`${path}/confirm?step=${step}`},
      body:new URLSearchParams({'import_mapping[key]':key,'import_mapping[mappable_id]':value}),
    })
    try {
      await sql(db,"UPDATE accounts SET family_id='foreign-import-test-household' WHERE id=?",foreign).run()
      await appendDraft(db,id,{start:1,rows:[
        ['2024-04-01','12501','Map first row','Existing CSV category','Existing CSV tag',''],
        ['2024-04-02','12502','Map second row','Existing CSV category','Existing CSV tag','Persisted map account'],
        ['2024-04-03','12503','Map third row','New CSV category','',''],
      ]})
      expect((await form(`${path}/configuration`,{map_date:'0',map_amount:'1',map_name:'2',map_category:'3',map_tags:'4',map_account:'5',
        date_format:'%Y-%m-%d'},owner)).status).toBe(303)
      const firstPage = await (await web(`${path}/confirm`,owner)).text()
      expect(firstPage).toContain('Assign your categories</h1>')
      expect(firstPage).toContain('import_mapping[mappable_id]')
      expect(firstPage).toContain(`value="${sourceCategory}" selected`)
      expect(firstPage).toContain('class="justify-self-end">2</span>')
      expect(firstPage).not.toContain('Existing CSV tag')
      const required = await web(path,owner)
      expect(required.headers.get('Location')).toContain(`${path}/confirm?step=3`)
      expect((await form(`${path}/publish`,{},owner)).status).toBe(422)
      expect(await first(db,"SELECT id FROM jobs WHERE kind='import' AND ref=?",id)).toBeNull()
      expect((await patchMapping('account','',foreign,3)).status).toBe(422)

      const choices = await Promise.all([patchMapping('category','Existing CSV category','',1),patchMapping('tags','Existing CSV tag','',2),
        patchMapping('tags','',targetTag,2),patchMapping('account','',account,3)])
      expect(choices.map((response)=>response.status)).toEqual([303,303,303,303])
      expect(choices[2].headers.get('Location')).toBe(`${path}/confirm?step=2`)
      const tagPage = await (await web(`${path}/confirm?step=2`,owner)).text()
      expect(tagPage).toContain('Assign your tags</h1>')
      expect(tagPage).toContain(`value="${targetTag}" selected`)
      expect(tagPage).toMatch(/value="" selected(?:="")?>Leave unassigned/)
      const ready = await web(path,owner)
      expect(ready.status).toBe(200)
      const summary = await ready.text()
      expect(summary).toContain('Confirm your import data')
      expect(summary).toContain('Categories</dt><dd>1</dd>')
      expect(summary).toContain('Publish import')

      await submitImport(background,id,{})
      const job = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE ref=? AND kind='import'",id))!.id
      await processJob(background,job)
      await processJob(background,job)
      expect((await getImport(db,id)).status).toBe('complete')
      expect(await rows(db,`SELECT e.name,e.account_id,c.name AS category,et.tag_id FROM entries e
        LEFT JOIN categories c ON c.id=e.category_id LEFT JOIN entry_tags et ON et.entry_id=e.id WHERE e.import_id=? ORDER BY e.date`,id)).toEqual([
        {name:'Map first row',account_id:account,category:null,tag_id:null},
        {name:'Map second row',account_id:account,category:null,tag_id:null},
        {name:'Map third row',account_id:account,category:'New CSV category',tag_id:targetTag},
      ])
      expect((await patchMapping('tags','',sourceTag,2)).status).toBe(409)
    } finally {
      await db.batch([sql(db,'DELETE FROM jobs WHERE ref IN (?,?)',id,`import:${id}`),sql(db,'DELETE FROM imports WHERE id=?',id),
        sql(db,'DELETE FROM accounts WHERE id IN (?,?)',account,foreign),sql(db,"DELETE FROM categories WHERE id=? OR name='New CSV category'",sourceCategory),
        sql(db,'DELETE FROM tags WHERE id IN (?,?)',sourceTag,targetTag),touchLedger(db)])
    }
  })

  test('maps a trade CSV with no account column to an existing cash account', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'Account for unassigned CSV trades',type:'depository',currency:'VND'})
    const id = await createDraft(db,'owner',{kind:'trades',filename:'unassigned-trade.csv',headers:['date','ticker','qty','price','currency']})
    const path = `/imports/${id}`
    const background = {...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    try {
      await appendDraft(db,id,{start:1,rows:[['2024-04-05','CSVMAPPED','2','30','USD']]})
      expect((await form(`${path}/configuration`,{map_date:'0',map_ticker:'1',map_qty:'2',map_price:'3',map_currency:'4',date_format:'%Y-%m-%d'},owner)).status).toBe(303)
      const page = await (await web(`${path}/confirm`,owner)).text()
      expect(page).toContain('Assign your accounts')
      expect(page).toContain('(unassigned)')
      expect((await form(`${path}/mappings/${importMapKey('account','')}`,{'import_mapping[mappable_id]':account},owner)).status).toBe(303)
      await submitImport(background,id,{})
      const job = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE ref=? AND kind='import'",id))!.id
      await processJob(background,job)
      await processJob(background,job)
      expect((await getImport(db,id)).status).toBe('complete')
      expect(await first(db,"SELECT kind,account_id,amount,currency FROM entries WHERE import_id=?",id))
        .toEqual({kind:'trade',account_id:account,amount:'60',currency:'USD'})
    } finally {
      await db.batch([sql(db,'DELETE FROM jobs WHERE ref IN (?,?)',id,`import:${id}`),sql(db,'DELETE FROM imports WHERE id=?',id),
        sql(db,'DELETE FROM accounts WHERE id=?',account),sql(db,"DELETE FROM securities WHERE ticker='CSVMAPPED'"),touchLedger(db)])
    }
  })

  test('requires an account type mapping even when the uploaded account CSV omits that column', async () => {
    const db = env.DB
    const id = await createDraft(db,'owner',{kind:'accounts',filename:'unassigned-types.csv',headers:['name','amount']})
    const path = `/imports/${id}`
    const background = {...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    try {
      await appendDraft(db,id,{start:1,rows:[['CSV Card Without Type','400000']]})
      expect((await form(`${path}/configuration`,{map_name:'0',map_amount:'1'},owner)).status).toBe(303)
      expect((await web(path,owner)).headers.get('Location')).toContain(`${path}/confirm?step=1`)
      expect(await (await web(`${path}/confirm`,owner)).text()).toContain('Assign your account types')
      expect((await form(`${path}/mappings/${importMapKey('entity_type','')}`,{'import_mapping[value]':'CreditCard'},owner)).status).toBe(303)
      await submitImport(background,id,{})
      const job = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE ref=? AND kind='import'",id))!.id
      await processJob(background,job)
      await processJob(background,job)
      expect(await first(db,'SELECT type,opening_balance,currency FROM accounts WHERE import_id=?',id))
        .toEqual({type:'credit_card',opening_balance:'400000',currency:'VND'})
    } finally {
      await db.batch([sql(db,'DELETE FROM jobs WHERE ref IN (?,?)',id,`import:${id}`),sql(db,'DELETE FROM imports WHERE id=?',id),touchLedger(db)])
    }
  })

  test('suggests the latest completed CSV template for the same kind and account', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'CSV template account',type:'depository',currency:'VND'})
    const other = await saveAccount(db,{name:'Other template account',type:'depository',currency:'VND'})
    const fixtures: string[] = []
    const completed = async (date:string, dateFormat:string, accountId:string, options: { kind?:'transactions'|'trades'; foreign?:boolean; draft?:boolean }={}) => {
      const id = await createDraft(db,'owner',{kind:options.kind ?? 'transactions',filename:'older.csv',headers:['Amount','Category','Date','Transaction name']})
      fixtures.push(id)
      const mapping = {amount:0,category:1,date:2,name:3,__configuration:{dateFormat,numberFormat:'1.234,56',signageConvention:'inflows_negative',
        amountTypeStrategy:'custom_column',amountTypeInflowValue:'old rule'},__resources:{category:{}}}
      await sql(db,`UPDATE imports SET account_id=?,status=?,created_at=?,mapping=?,family_id=CASE WHEN ? THEN 'foreign-template-household' ELSE family_id END
        WHERE id=?`,accountId,options.draft ? 'draft' : 'complete',date,JSON.stringify(mapping),Number(Boolean(options.foreign)),id).run()
      return id
    }
    const request = (path:string, method:string, fields?:Record<string,string>) => app.fetch(host+path,{
      method,redirect:'manual',headers:{Cookie:owner,Origin:host},...(fields ? {body:new URLSearchParams(fields)} : {}),
    })
    try {
      await completed('2024-01-01','%Y-%m-%d',account)
      await completed('2024-01-02','%d/%m/%Y',account)
      const wrong = await completed('2024-01-03','%m/%d/%Y',other)
      await completed('2024-01-04','%Y-%m-%d',account,{kind:'trades'})
      await completed('2024-01-05','%Y-%m-%d',account,{foreign:true})
      await completed('2024-01-06','%Y-%m-%d',account,{draft:true})
      const created = await form('/imports',{'import[type]':'TransactionImport','import[account_id]':account},owner)
      const path = created.headers.get('Location')!.replace(/\/upload$/,'')
      const id = path.split('/').at(-1)!
      fixtures.push(id)
      expect((await getImport(db,id)).account_id).toBe(account)
      const sample = await web(path+'/upload/sample_csv',owner)
      expect(sample.headers.get('Content-Disposition')).toContain('transaction_sample.csv')
      const boundHeader = (await sample.text()).split('\r\n')[0].split(',')
      expect(boundHeader).not.toContain('account')

      const csv = 'Date;Description;Category;Amount\n05/04/2024;First upload row;Meals;1.234,56\n06/04/2024;Second upload row;Meals;2.345,67'
      const uploaded = await request(path+'/upload','PATCH',{'import[col_sep]':';','import[raw_file_str]':csv,'import[account_id]':account})
      expect(uploaded.headers.get('Location')).toBe(path+'/configuration?template_hint=true&notice=CSV+uploaded+successfully.')
      const invalid = await request(path+'/upload','PATCH',{'import[col_sep]':';','import[raw_file_str]':'Date;Amount'})
      expect(invalid.status).toBe(422)
      expect(await invalid.text()).toContain('Must be valid CSV with headers and at least one row of data')
      expect((await getImport(db,id)).row_count).toBe(2)
      const hint = await (await web(path+'/configuration?template_hint=true',owner)).text()
      expect(hint).toContain('Template configuration found')
      expect(hint).toContain('Manually configure')
      expect(hint).toContain('Apply template')
      const manual = await (await web(path+'/configuration',owner)).text()
      expect(manual).toContain('Sample data from your uploaded CSV')
      expect(manual).toContain('Second upload row')
      expect(manual).not.toContain('Template configuration found')
      const rejected = await request(path+'/apply_template','PUT',{template_id:wrong})
      expect(rejected.headers.get('Location')).toContain('No+template+found')
      const applied = await request(path+'/apply_template','PUT')
      expect(applied.headers.get('Location')).toBe(path+'/configuration?notice=Template+applied.')
      const stored = JSON.parse((await getImport(db,id)).mapping)
      expect(stored).toMatchObject({date:0,category:2,amount:3,__configuration:{dateFormat:'%d/%m/%Y',numberFormat:'1.234,56',signageConvention:'inflows_negative'}})
      expect(stored.name).toBeUndefined()
      expect(stored.__configuration.amountTypeStrategy).toBeUndefined()
      expect(stored.__resources).toBeUndefined()
      const configure = await (await web(path+'/configuration',owner)).text()
      expect(configure).toMatch(/name="map_name"[^>]*><option value="" selected/)
      expect((await web(path+'/clean',owner)).headers.get('Location')).toContain(path+'/configuration')
      expect((await form(path+'/publish',{},owner)).status).toBe(409)

      const saved = await request(path+'/configuration','PATCH',{'import[date_col_label]':'Date','import[amount_col_label]':'Amount','import[name_col_label]':'Description'})
      expect(saved.headers.get('Location')).toBe(path+'/clean?notice=Import+configured+successfully.')
      const configured = await getImport(db,id)
      expect(configured.account_id).toBe(account)
      expect(JSON.parse(configured.mapping)).toMatchObject({name:1,__upload:{separator:';'}})
      const clean = await (await web(path+'/clean',owner)).text()
      expect(clean).toContain('Your data has been cleaned.')
      expect(clean).toContain('value="1234.56"')
    } finally {
      await db.batch([sql(db,'DELETE FROM imports WHERE id IN (SELECT value FROM json_each(?))',JSON.stringify(fixtures)),
        sql(db,'DELETE FROM accounts WHERE id IN (?,?)',account,other),touchLedger(db)])
    }
  })

  test('guards configuration against incomplete and superseded chunked CSV uploads', async () => {
    const db = env.DB
    const id = await createDraft(db,'owner',{kind:'transactions',filename:'before.csv',headers:['date','amount']})
    const path = `/imports/${id}`
    const start = async (filename:string) => {
      const response = await app.fetch(host+path+'/upload',{method:'PUT',headers:{Origin:host,Cookie:owner,'Content-Type':'application/json'},
        body:JSON.stringify({filename,expectedRows:2,separator:',',headers:['date','amount']})})
      expect(response.status).toBe(200)
      return (await response.json<{uploadId:string}>()).uploadId
    }
    const append = (uploadId:string,position:number,amount:string) => json(path+'/rows',{uploadId,start:position,rows:[['2024-05-05',amount]]},{Cookie:owner})
    try {
      const previous = await start('before.csv')
      expect((await append(previous,1,'111')).status).toBe(200)
      expect((await web(path+'/configuration',owner)).headers.get('Location')).toBe(path+'/upload')
      expect((await form(path+'/configuration',{map_date:'0',map_amount:'1'},owner)).status).toBe(409)
      const current = await start('after.csv')
      expect((await append(previous,2,'112')).status).toBe(409)
      expect((await append(current,1,'221')).status).toBe(200)
      expect((await append(current,1,'221')).status).toBe(200)
      expect((await getImport(db,id)).row_count).toBe(1)
      expect((await append(current,2,'222')).status).toBe(200)
      expect((await web(path+'/configuration',owner)).status).toBe(200)
      expect((await rows<{cells:string}>(db,'SELECT cells FROM import_rows WHERE import_id=? ORDER BY position',id)).map(({cells})=>JSON.parse(cells)))
        .toEqual([['2024-05-05','221'],['2024-05-05','222']])
    } finally {
      await sql(db,'DELETE FROM imports WHERE id=?',id).run()
    }
  })

  test('configures custom transaction signs with values from the selected source column', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'Custom CSV signage',type:'depository',currency:'VND'})
    const id = await createDraft(db,'owner',{kind:'transactions',filename:'bank.csv',headers:['date','amount','Direction','Direction','name']})
    const path = `/imports/${id}`
    const background = {...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    const values = (column:string) => app.fetch(host+`${path}/configuration/amount_type_values?column=${column}`,{
      headers:{Cookie:owner,Accept:'application/json'},redirect:'manual',
    })
    try {
      await appendDraft(db,id,{start:1,rows:[['2024-03-01','100',' debit ','Wrong column value','First bank row'],
        ['2024-03-02','200','credit','','Second bank row'],['2024-03-03','300',' debit ','Wrong column value','Third bank row'],
        ['2024-03-04','400','THU phí','Other direction','Last bank row']]})
      expect(await (await values('2')).json()).toEqual({values:['debit','credit','THU phí']})
      expect(await (await values('3')).json()).toEqual({values:['Wrong column value','Other direction']})
      expect((await values('5')).status).toBe(422)
      expect((await values('')).status).toBe(422)
      const initial = await (await web(`${path}/configuration`,owner)).text()
      expect(initial).toMatch(/<fieldset[^>]*hidden[^>]*disabled[^>]*data-import-configuration-target="custom"/)
      const config = {map_date:'0',map_amount:'1',map_entity_type:'2',map_name:'4',account_id:account,
        'import[date_format]':'%Y-%m-%d','import[amount_type_strategy]':'custom_column','import[signage_convention]':''}
      const invalid = await form(`${path}/configuration`,{...config,'import[amount_type_inflow_value]':'Wrong column value'},owner)
      expect(invalid.status).toBe(422)
      expect(await invalid.text()).toContain('Select an income value found in the mapped CSV column.')
      expect((await form(`${path}/configuration`,{...config,'import[amount_type_inflow_value]':'THU phí'},owner)).status).toBe(303)
      const configured = await (await web(`${path}/configuration`,owner)).text()
      expect(configured).toMatch(/<fieldset[^>]*hidden[^>]*disabled[^>]*data-import-configuration-target="signed"/)
      expect(configured).toContain('value="THU phí" selected')

      expect((await form(`${path}/rows/1`,{'import_row[entity_type]':'Edited value'},owner)).status).toBe(303)
      await expect(submitImport(background,id,{amount_type_inflow_value:'Edited value'}))
        .rejects.toThrow('Select an income value found in the mapped CSV column.')
      await submitImport(background,id,{})
      const job = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE ref=? AND kind='import'",id))!.id
      await processJob(background,job)
      await processJob(background,job)
      expect((await getImport(db,id)).status).toBe('complete')
      expect(await rows(db,'SELECT name,amount FROM entries WHERE import_id=? ORDER BY date',id)).toEqual([
        {name:'First bank row',amount:'100'},{name:'Second bank row',amount:'200'},{name:'Third bank row',amount:'300'},
        {name:'Last bank row',amount:'-400'},
      ])
    } finally {
      await db.batch([sql(db,'DELETE FROM jobs WHERE ref IN (?,?)',id,`import:${id}`),sql(db,'DELETE FROM imports WHERE id=?',id),
        sql(db,'DELETE FROM accounts WHERE id=?',account),touchLedger(db)])
    }
  })

  test('shows household import history, resumes the latest draft and allows failed publish corrections', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'Import history cash',type:'depository',currency:'VND'})
    const background = {...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    const draft = await createDraft(db,'owner',{kind:'transactions',filename:'resume.csv',headers:['date','amount']})
    const active = await createDraft(db,'owner',{kind:'trades',filename:'processing.csv',headers:['date','amount']})
    const foreign = await createDraft(db,'owner',{kind:'transactions',filename:'foreign.csv',headers:['date','amount']})
    const failed = await createDraft(db,'owner',{kind:'transactions',filename:'needs-correction.csv',headers:['date','amount','name']})
    const path = `/imports/${failed}`
    try {
      await db.batch([
        sql(db,"UPDATE imports SET account_id=?,created_at='2090-01-01T00:00:00Z',updated_at='2024-06-05T12:00:00Z' WHERE id=?",account,draft),
        sql(db,"UPDATE imports SET status='processing' WHERE id=?",active),
        sql(db,"UPDATE imports SET created_at='2091-01-01T00:00:00Z',family_id='other-history-household' WHERE id=?",foreign),
      ])
      const modal = await app.fetch(host+'/imports/new?type=TransactionImport', {headers:{Cookie:owner,'Turbo-Frame':'modal'}})
      const source = await modal.text()
      expect(source).toContain(`<a href="/imports/${draft}" data-turbo="false"`)
      expect(source).toContain('Resume Transaction import')
      expect(source).toContain('value="MintImport"')
      expect(source).not.toContain(foreign)
      expect((await web(`/imports/${draft}`,owner)).headers.get('Location')).toContain(`/imports/${draft}/upload`)
      expect((await web(`/imports/${foreign}`,owner)).status).toBe(404)

      const history = await (await web('/imports',owner)).text()
      expect(history).toContain(`id="import_${draft}"`)
      expect(history).toContain('Import history cash Transaction import: Jun 5, 2024 at 7:00 PM')
      expect(history).not.toContain(`id="import_${foreign}"`)
      const activeRow = history.split(`id="import_${active}"`)[1].split('id="import_')[0]
      expect(activeRow).toContain('Processing rows')
      expect(activeRow).not.toContain('data-turbo-method="delete"')
      const locked = await app.fetch(host+`/imports/${active}`, {method:'DELETE',headers:{Cookie:owner,Origin:host},redirect:'manual'})
      expect(locked.status).toBe(409)
      expect((await getImport(db,active)).status).toBe('processing')

      await appendDraft(db,failed,{start:1,rows:[['2024-04-01','wrong amount','Retried after CSV correction']]})
      expect((await form(`${path}/configuration`,{map_date:'0',map_amount:'1',map_name:'2',account_id:account,date_format:'%Y-%m-%d'},owner)).status).toBe(303)
      await sql(db,"UPDATE imports SET status='failed',failure_kind='import',error='Row 1: Amount is invalid.' WHERE id=?",failed).run()
      const failedPage = await (await web(path,owner)).text()
      expect(failedPage).toContain('Row 1: Amount is invalid.')
      expect(failedPage).toContain(`href="${path}/clean"`)
      const edit = await form(`${path}/rows/1`,{'import_row[amount]':'40'},owner)
      expect(edit.status).toBe(303)
      await submitImport(background,failed,{})
      const job = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE ref=? AND kind='import'",failed))!.id
      await processJob(background,job)
      await processJob(background,job)
      expect(await first(db,'SELECT name,amount FROM ledger WHERE import_id=?',failed)).toEqual({name:'Retried after CSV correction',amount:'-40'})
      expect(await (await web(path+'/status',owner)).json()).toEqual({active:false})
    } finally {
      await db.batch([sql(db,'DELETE FROM jobs WHERE ref IN (?,?)',failed,`import:${failed}`),
        sql(db,'DELETE FROM imports WHERE id IN (?,?,?,?)',draft,active,foreign,failed),
        sql(db,'DELETE FROM accounts WHERE id=?',account),touchLedger(db)])
    }
  })

  test('reverts imported transfer entries while preserving the manually entered counterpart', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'Transfer revert source',type:'depository',currency:'VND'})
    const other = await saveAccount(db,{name:'Transfer revert destination',type:'depository',currency:'VND'})
    const id = await createDraft(db,'owner',{kind:'transactions',filename:'transfer.csv',headers:['date','amount']})
    const background = {...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    const imported = 'revert-transfer-imported', counterpart = 'revert-transfer-manual'
    let transfer: string | undefined
    try {
      await appendDraft(db,id,{start:1,rows:[[today(),'717979193']]})
      await db.batch([sql(db,"UPDATE imports SET status='complete' WHERE id=?",id),
        insertEntry(db,imported,{accountId:account,date:today(),name:'Imported transfer leg',amount:'717979193',currency:'VND',importId:id}),
        insertEntry(db,counterpart,{accountId:other,date:today(),name:'Manual transfer leg',amount:'-717979193',currency:'VND'}),touchLedger(db)])
      await autoMatchTransfer(db,imported)
      transfer = (await first<{transfer_id:string}>(db,'SELECT transfer_id FROM entries WHERE id=?',counterpart))?.transfer_id
      expect(transfer).toBeTruthy()
      const scheduled = await Promise.allSettled([revertImport(background,id),revertImport(background,id)])
      expect(scheduled.map(({status})=>status).sort()).toEqual(['fulfilled','rejected'])
      expect((await getImport(db,id)).status).toBe('reverting')
      const active = await app.fetch(host+`/imports/${id}`,{method:'DELETE',headers:{Cookie:owner,Origin:host},redirect:'manual'})
      expect(active.status).toBe(409)
      const job = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE ref=? AND kind='revert'",id))!.id
      await processJob(background,job)
      expect((await getImport(db,id)).status).toBe('draft')
      expect(await first(db,'SELECT id FROM entries WHERE id=?',imported)).toBeNull()
      expect(await first(db,'SELECT name,amount,kind,transaction_kind,transfer_id FROM ledger WHERE id=?',counterpart))
        .toEqual({name:'Manual transfer leg',amount:'-717979193',kind:'transaction',transaction_kind:'funds_movement',transfer_id:null})
      expect(await first(db,'SELECT id FROM transfers WHERE id=?',transfer!)).toBeNull()
      expect(await first(db,'SELECT cells FROM import_rows WHERE import_id=?',id)).toBeTruthy()
    } finally {
      await db.batch([sql(db,'DELETE FROM jobs WHERE ref IN (?,?)',id,`revert:${id}`),sql(db,'DELETE FROM imports WHERE id=?',id),
        sql(db,'DELETE FROM accounts WHERE id IN (?,?)',account,other),sql(db,'DELETE FROM transfers WHERE id=?',transfer ?? null),touchLedger(db)])
    }
  })

  test('moves a published CSV transaction and reverts it through its original import', async () => {
    const db = env.DB
    const background = { ...env, JOBS:{ send:async()=>{} } as unknown as Bindings['JOBS'] }
    const source = await saveAccount(db, { name:'CSV move source', type:'depository', currency:'VND' })
    const destination = await saveAccount(db, { name:'CSV move destination', type:'depository', currency:'VND' })
    const importId = await createDraft(db, 'owner', { kind:'transactions', filename:'move-transaction.csv', headers:['date','name','amount'] })
    try {
      await appendDraft(db, importId, { start:1, rows:[[today(),'Imported expense to move','913431']] })
      await submitImport(background, importId, {
        map_date:'0', map_name:'1', map_amount:'2', account_id:source, date_format:'%Y-%m-%d',
      })
      const job = await first<{ id:string }>(db, "SELECT id FROM jobs WHERE ref=? AND kind='import'", importId)
      await processJob(background, job!.id)
      await processJob(background, job!.id)
      expect((await getImport(db, importId)).status).toBe('complete')
      const imported = (await first<{ id:string; transaction_id:string }>(db,
        'SELECT id,transaction_id FROM ledger WHERE import_id=? AND account_id=?', importId, source))!
      const path = `/transactions/${imported.id}/account`
      const listing = '/transactions?q%5Bsearch%5D=Imported+expense+to+move'
      const moved = await app.fetch(host + path, { method:'POST', redirect:'manual',
        headers:{ Cookie:owner, Origin:host, Referer:host + listing },
        body:new URLSearchParams({ current_account_id:source, account_id:destination }) })
      expect(moved.status).toBe(303)
      expect(moved.headers.get('location')).toBe(`${listing}&notice=Transaction+moved+to+CSV+move+destination`)
      expect(await first(db, 'SELECT id,transaction_id,account_id,import_id FROM ledger WHERE id=?', imported.id))
        .toEqual({ ...imported, account_id:destination, import_id:importId })

      await revertImport(background, importId)
      expect((await web(`${path}/edit`, owner)).status).toBe(404)
      const revert = await first<{ id:string }>(db, "SELECT id FROM jobs WHERE ref=? AND kind='revert'", importId)
      await processJob(background, revert!.id)
      expect((await getImport(db, importId)).status).toBe('draft')
      expect(await first(db, 'SELECT id FROM entries WHERE id=?', imported.id)).toBeNull()
      expect(await first(db, 'SELECT id FROM accounts WHERE id=?', destination)).toEqual({ id:destination })
    } finally {
      await db.batch([sql(db, 'DELETE FROM jobs WHERE ref=?', importId), sql(db, 'DELETE FROM imports WHERE id=?', importId),
        sql(db, 'DELETE FROM accounts WHERE id IN (?,?)', source, destination), touchLedger(db)])
    }
  })

  test('keeps imported rows visible when a revert fails and protects manual account data on retry', async () => {
    const db = env.DB
    const id = await createDraft(db,'owner',{kind:'transactions',filename:'new-account.csv',headers:['date','amount','account']})
    const account = await saveAccount(db,{name:'Account created by transaction CSV',type:'depository',currency:'VND'})
    const background = {...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    const imported = 'protected-imported-entry', manual = 'protected-manual-entry'
    try {
      await appendDraft(db,id,{start:1,rows:[[today(),'300','Account created by transaction CSV']]})
      await db.batch([sql(db,"UPDATE imports SET status='complete' WHERE id=?",id),
        sql(db,'UPDATE accounts SET import_id=? WHERE id=?',id,account),sql(db,'UPDATE entries SET import_id=? WHERE account_id=?',id,account),
        insertEntry(db,imported,{accountId:account,date:today(),name:'Imported expense',amount:'300',currency:'VND',importId:id}),touchLedger(db)])
      await revertImport(background,id)
      await insertEntry(db,manual,{accountId:account,date:today(),name:'Manual expense',amount:'777',currency:'VND'}).run()
      const job = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE ref=? AND kind='revert'",id))!.id
      await processJob(background,job)
      expect(await getImport(db,id)).toMatchObject({status:'failed',failure_kind:'revert'})
      expect(await rows(db,'SELECT id FROM ledger WHERE id IN (?,?) ORDER BY id',imported,manual)).toEqual([{id:imported},{id:manual}])
      expect(await first(db,'SELECT id FROM visible_accounts WHERE id=?',account)).toEqual({id:account})
      expect(await (await web(`/imports/${id}`,owner)).text()).toContain('Accounts created by this import have other transactions')
      await expect(revertImport(background,id)).rejects.toThrow('Accounts created by this import have other transactions')
      await sql(db,'DELETE FROM entries WHERE id=?',manual).run()
      await revertImport(background,id)
      const retry = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE ref=? AND kind='revert' AND state='pending'",id))!.id
      await processJob(background,retry)
      expect((await getImport(db,id)).status).toBe('draft')
      expect(await first(db,'SELECT id FROM accounts WHERE id=?',account)).toBeNull()
    } finally {
      await db.batch([sql(db,'DELETE FROM jobs WHERE ref IN (?,?)',id,`revert:${id}`),sql(db,'DELETE FROM imports WHERE id=?',id),
        sql(db,'DELETE FROM accounts WHERE id=?',account),touchLedger(db)])
    }
  })

  test('stages CSV rows in D1 and supports deterministic retry and reversal', async () => {
    const account = await first<{ id: string }>(env.DB, 'SELECT id FROM accounts ORDER BY created_at LIMIT 1')
    const started = await json('/imports/drafts', {
      kind: 'transactions', filename: 'test.csv', headers: ['date', 'name', 'amount'],
    }, { Cookie: owner })
    expect(started.status).toBe(201)
    const { id } = await started.json<{ id: string }>()
    const push = { start: 1, rows: [[today(), 'CSV expense', '1234'], [today(), 'CSV income', '-4321']] }
    expect((await json('/imports/' + id + '/rows', push, { Cookie: owner })).status).toBe(200)
    expect((await json('/imports/' + id + '/rows', push, { Cookie: owner })).status).toBe(200)
    const draft = await web('/imports/' + id, owner)
    expect(draft.status).toBe(303)
    expect(draft.headers.get('location')).toBe('/imports/' + id + '/configuration')
    expect((await form('/imports/' + id + '/publish', { map_date: '0', map_name: '1', map_amount: '2', account_id: account!.id, date_format: '%Y-%m-%d' }, owner)).status).toBe(303)
    const job = await first<{ id: string }>(env.DB, "SELECT id FROM jobs WHERE ref=? AND kind='import'", id)
    await processJob(env, job!.id)
    await processJob(env, job!.id)
    await processJob(env, job!.id)
    expect(await rows(env.DB, 'SELECT * FROM ledger WHERE import_id=?', id)).toHaveLength(2)
    expect((await form('/family_exports', {}, owner)).status).toBe(303)
    const batch = await first<{ id: string }>(env.DB, 'SELECT id FROM family_exports ORDER BY created_at DESC LIMIT 1')
    await processFamilyExport(env, familyExportMessage(batch!.id))
    const download = '/family_exports/' + batch!.id + '/download'
    const exportResult = await web(download, owner)
    expect(exportResult.status).toBe(200)
    const archive = new Uint8Array(await exportResult.arrayBuffer())
    expect(strFromU8(unzipSync(archive)['transactions.csv'])).toContain('CSV income')
    const ndjson=strFromU8(unzipSync(archive)['all.ndjson']).trim().split('\n').map((line)=>JSON.parse(line) as {type:string;data:Record<string,unknown>})
    expect(ndjson.some((row)=>row.type==='Account' && row.data.accountable)).toBe(true)
    expect(ndjson.find((row)=>row.type==='Transaction' && row.data.name==='CSV income')?.data).toMatchObject({entry_id:expect.any(String),kind:'standard'})
    expect(ndjson.some((row)=>['Entry','Transfer','Security','Tagging'].includes(row.type))).toBe(false)
    expect((await app.fetch(host + '/imports/' + id + '/revert', {
      method: 'PUT', redirect: 'manual', headers: { Origin: host, Cookie: owner },
    })).status).toBe(303)
    expect(await rows(env.DB, 'SELECT * FROM ledger WHERE import_id=?', id)).toHaveLength(0)
    const revert = await first<{ id: string }>(env.DB, "SELECT id FROM jobs WHERE ref=? AND kind='revert'", id)
    await processJob(env, revert!.id)
    await processJob(env, revert!.id)
    expect(await first(env.DB, 'SELECT status FROM imports WHERE id=?', id)).toMatchObject({ status: 'draft' })
    const repeated = new Uint8Array(await (await web(download, owner)).arrayBuffer())
    expect(repeated).toEqual(archive)
  })

  test('exports all Rails domain record types and CSV layouts', async () => {
    const db=env.DB
    const cash=await saveAccount(db,{name:'Export checking',type:'depository',currency:'VND',opening_balance:'50000',opening_date:'2024-01-01'})
    const portfolio=await saveAccount(db,{name:'Export portfolio',type:'investment',currency:'VND',opening_balance:'100000',opening_date:'2024-01-01'})
    const property=await saveAccount(db,{name:'Export home',type:'property',currency:'VND',opening_balance:'2500000000',opening_date:'2024-01-01'})
    const vehicle=await saveAccount(db,{name:'Export vehicle',type:'vehicle',currency:'VND',opening_balance:'800000000',opening_date:'2024-01-01'})
    const card=await saveAccount(db,{name:'Export card',type:'credit_card',currency:'VND',opening_balance:'120000',opening_date:'2024-01-01'})
    const loan=await saveAccount(db,{name:'Export loan',type:'loan',currency:'VND',opening_balance:'450000',opening_date:'2024-01-01'})
    const cryptoAccount=await saveAccount(db,{name:'Export crypto',type:'crypto',currency:'VND',opening_balance:'75000',opening_date:'2024-01-01'})
    const otherAsset=await saveAccount(db,{name:'Export other asset',type:'other_asset',currency:'VND',opening_balance:'85000',opening_date:'2024-01-01'})
    const otherLiability=await saveAccount(db,{name:'Export other liability',type:'other_liability',currency:'VND',opening_balance:'95000',opening_date:'2024-01-01'})
    const cashAccountableId=(await first<{accountable_id:string}>(db,'SELECT accountable_id FROM accounts WHERE id=?',cash))!.accountable_id
    const propertyAccountableId=(await first<{accountable_id:string}>(db,'SELECT accountable_id FROM accounts WHERE id=?',property))!.accountable_id
    await sql(db,'UPDATE accounts SET subtype=?,details=?,updated_at=? WHERE id=?','condominium',JSON.stringify({year_built:'2010',area_value:'90',area_unit:'sqm',
      line1:'1 Export Street',locality:'Hà Nội',region:'Ba Đình',postal_code:'100000',country:'Vietnam'}),new Date().toISOString(),property).run()
    await sql(db,'UPDATE accounts SET details=?,updated_at=? WHERE id=?',JSON.stringify({year:'2020',make:'Toyota',model:'Vios',mileage_value:'45000',mileage_unit:'km'}),new Date().toISOString(),vehicle).run()
    await sql(db,'UPDATE accounts SET details=?,updated_at=? WHERE id=?',JSON.stringify({available_credit:'5000000',minimum_payment:'120000',apr:'18.5',
      expiration_date:'2030-12-01',annual_fee:'500000'}),new Date().toISOString(),card).run()
    await sql(db,'UPDATE accounts SET details=?,updated_at=? WHERE id=?',JSON.stringify({initial_balance:'500000',interest_rate:'5.5',rate_type:'fixed',term_months:'120'}),new Date().toISOString(),loan).run()
    const category=await saveLabel(db,'categories',{name:'Export food',classification:'expense',color:'#112233'})
    const tag=await saveLabel(db,'tags',{name:'Export tag',color:'#334455'})
    await saveLabel(db,'merchants',{name:'Export merchant',color:'#445566'})
    await saveTransaction(db,{account_id:cash,name:'Export transaction',date:today(),amount:'1250',nature:'expense',category_id:category,tag_ids:[tag],notes:'csv note'})
    await saveSecurity(db,{ticker:'EXPT',name:'Export security',exchange:'XTEST',currency:'VND'})
    const security=await first<{id:string}>(db,"SELECT id FROM securities WHERE ticker='EXPT'")
    await saveTrade(db,{account_id:portfolio,security_id:security!.id,date:today(),quantity:'2',price:'5000',side:'buy'})
    await saveValuation(db,{account_id:portfolio,date:today(),amount:'110000'})
    const month=today().slice(0,7)
    await saveBudget(db,{month,expected_income:'200000',budgeted_spending:'100000'})
    await saveBudgetCategory(db,{month,category_id:category,amount:'25000'})
    const bytes=await buildFamilyArchive(db,new Date().toISOString(),{[cash]:'50000',[portfolio]:{balance:'110000',cash:'90000'},[property]:'2500000000'})
    const zip=unzipSync(bytes)
    const csvRows=strFromU8(zip['accounts.csv']).split('\n')
    expect(csvRows[0]).toBe('id,name,type,subtype,balance,currency,created_at')
    expect(csvRows.some((line)=>line.includes('Export checking,Depository,,50000.0,VND'))).toBe(true)
    expect(csvRows.some((line)=>line.includes('Export vehicle,Vehicle,,800000000.0,VND'))).toBe(true)
    expect(csvRows.some((line)=>line.includes('Export card,CreditCard,,120000.0,VND'))).toBe(true)
    expect(strFromU8(zip['transactions.csv']).split('\n')[0]).toBe('date,account_name,amount,name,category,tags,notes,currency')
    expect(strFromU8(zip['transactions.csv'])).toContain(`${today()},Export checking,1250.0,Export transaction`)
    expect(strFromU8(zip['trades.csv']).split('\n')[0]).toBe('date,account_name,ticker,quantity,price,amount,currency')
    expect(strFromU8(zip['trades.csv'])).toContain(`${today()},Export portfolio,EXPT,2.0,5000.0,10000.0,VND`)
    expect(strFromU8(zip['categories.csv']).split('\n')[0]).toBe('name,color,parent_category,classification')
    const records=strFromU8(zip['all.ndjson']).trim().split('\n').map((line)=>JSON.parse(line) as {type:string;data:Record<string,unknown>})
    const household=await first<{family_id:string}>(db,'SELECT family_id FROM family_preferences WHERE id=1')
    expect(new Set(records.map((record)=>record.type))).toEqual(new Set(['Account','Category','Tag','Merchant','Transaction','Trade','Valuation','Budget','BudgetCategory']))
    const exportedAccount=records.find((record)=>record.type==='Account'&&record.data.id===cash)?.data
    expect(Object.keys(exportedAccount!).sort()).toEqual([
      'accountable','accountable_id','accountable_type','balance','cash_balance','classification','created_at','currency',
      'family_id','id','import_id','locked_attributes','name','plaid_account_id','status','subtype','updated_at',
    ])
    expect(exportedAccount).toMatchObject({name:'Export checking',balance:'50000.0',cash_balance:'50000.0',currency:'VND',
      accountable_type:'Depository',accountable_id:cashAccountableId,
      accountable:{id:cashAccountableId,created_at:expect.any(String),updated_at:expect.any(String),locked_attributes:{}},status:'active'})
    expect(exportedAccount!.family_id).toBe(household!.family_id)
    const propertyRecord=records.find((record)=>record.type==='Account'&&record.data.id===property)?.data
    expect(propertyRecord).toMatchObject({subtype:'condominium',accountable_type:'Property',accountable:{
      id:propertyAccountableId,year_built:2010,area_value:90,area_unit:'sqm',
    }})
    expect(Object.keys(propertyRecord!.accountable as Record<string,unknown>).sort()).toEqual([
      'area_unit','area_value','created_at','id','locked_attributes','updated_at','year_built',
    ])
    const vehicleRecord=records.find((record)=>record.type==='Account'&&record.data.id===vehicle)?.data
    expect(vehicleRecord).toMatchObject({accountable:{
      year:2020,make:'Toyota',model:'Vios',mileage_value:45000,mileage_unit:'km',
    }})
    expect(Object.keys(vehicleRecord!.accountable as Record<string,unknown>).sort()).toEqual([
      'created_at','id','locked_attributes','make','mileage_unit','mileage_value','model','updated_at','year',
    ])
    const cardRecord=records.find((record)=>record.type==='Account'&&record.data.id===card)?.data
    expect(cardRecord).toMatchObject({accountable:{
      available_credit:'5000000.0',minimum_payment:'120000.0',apr:'18.5',expiration_date:'2030-12-01',annual_fee:'500000.0',
    }})
    expect(Object.keys(cardRecord!.accountable as Record<string,unknown>).sort()).toEqual([
      'annual_fee','apr','available_credit','created_at','expiration_date','id','locked_attributes','minimum_payment','updated_at',
    ])
    const loanRecord=records.find((record)=>record.type==='Account'&&record.data.id===loan)?.data
    expect(loanRecord).toMatchObject({accountable:{
      initial_balance:'500000.0',interest_rate:'5.5',rate_type:'fixed',term_months:120,
    }})
    expect(Object.keys(loanRecord!.accountable as Record<string,unknown>).sort()).toEqual([
      'created_at','id','initial_balance','interest_rate','locked_attributes','rate_type','term_months','updated_at',
    ])
    for(const [id,type,classification] of [[portfolio,'Investment','asset'],[cryptoAccount,'Crypto','asset'],
      [otherAsset,'OtherAsset','asset'],[otherLiability,'OtherLiability','liability']] as const) {
      const accountRecord=records.find((record)=>record.type==='Account'&&record.data.id===id)?.data
      expect(accountRecord).toMatchObject({accountable_type:type,classification,accountable:{
        id:expect.any(String),created_at:expect.any(String),updated_at:expect.any(String),locked_attributes:{},
      }})
      expect(Object.keys(accountRecord!.accountable as Record<string,unknown>).sort())
        .toEqual(['created_at','id','locked_attributes','updated_at'])
    }
    expect(records.find((record)=>record.type==='Category'&&record.data.id===category)?.data)
      .toMatchObject({name:'Export food',color:'#112233',classification:'expense'})
    expect(records.find((record)=>record.type==='Tag'&&record.data.name==='Export tag')?.data).toMatchObject({color:'#334455'})
    const categoryRecord=records.find((record)=>record.type==='Category'&&record.data.id===category)?.data
    const tagRecord=records.find((record)=>record.type==='Tag'&&record.data.name==='Export tag')?.data
    const merchantRecord=records.find((record)=>record.type==='Merchant'&&record.data.name==='Export merchant')?.data
    expect(categoryRecord!.family_id).toBe(household!.family_id)
    expect(tagRecord!.family_id).toBe(household!.family_id)
    expect(merchantRecord!.family_id).toBe(household!.family_id)
    expect(Object.keys(categoryRecord!).sort()).toEqual([
      'classification','color','created_at','family_id','id','lucide_icon','name','parent_id','updated_at',
    ])
    expect(Object.keys(tagRecord!).sort()).toEqual(['color','created_at','family_id','id','name','updated_at'])
    expect(Object.keys(merchantRecord!).sort()).toEqual([
      'color','created_at','family_id','id','logo_url','name','provider_merchant_id','source','updated_at','website_url',
    ])
    expect(merchantRecord).toMatchObject({name:'Export merchant'})
    expect(familyMerchantColors).toContain(merchantRecord?.color)
    const transactionRecord=records.find((record)=>record.type==='Transaction'&&record.data.name==='Export transaction')?.data
    const tradeRecord=records.find((record)=>record.type==='Trade'&&record.data.ticker==='EXPT')?.data
    const transactionIds=await first<{id:string;transaction_id:string}>(db,"SELECT id,transaction_id FROM entries WHERE name='Export transaction'")
    const tradeIds=await first<{id:string;trade_id:string}>(db,"SELECT id,trade_id FROM entries WHERE kind='trade' AND account_id=?",portfolio)
    expect(Object.keys(transactionRecord!).sort()).toEqual([
      'account_id','amount','category_id','created_at','currency','date','entry_id','excluded','id','kind','merchant_id','name','notes','tag_ids','updated_at',
    ])
    expect(Object.keys(tradeRecord!).sort()).toEqual([
      'account_id','amount','created_at','currency','date','entry_id','id','price','qty','security_id','ticker','updated_at',
    ])
    expect(transactionRecord).toMatchObject({account_id:cash,category_id:category,merchant_id:null,tag_ids:[tag],notes:'csv note',kind:'standard',amount:'1250.0',excluded:false})
    expect(transactionRecord).toMatchObject({id:transactionIds!.transaction_id,entry_id:transactionIds!.id})
    const transactionTimes=await first<{transaction_created_at:string;transaction_updated_at:string}>(db,
      'SELECT transaction_created_at,transaction_updated_at FROM entries WHERE id=?',transactionIds!.id)
    expect(transactionRecord).toMatchObject({created_at:transactionTimes!.transaction_created_at,updated_at:transactionTimes!.transaction_updated_at})
    expect(tradeRecord).toMatchObject({security_id:security!.id,ticker:'EXPT',qty:'2.0',price:'5000.0',amount:'10000.0'})
    expect(tradeRecord).toMatchObject({id:tradeIds!.trade_id,entry_id:tradeIds!.id})
    const tradeTimes=await first<{trade_created_at:string;trade_updated_at:string}>(db,
      'SELECT trade_created_at,trade_updated_at FROM entries WHERE id=?',tradeIds!.id)
    expect(tradeRecord).toMatchObject({created_at:tradeTimes!.trade_created_at,updated_at:tradeTimes!.trade_updated_at})
    const valuationRecord=records.find((record)=>record.type==='Valuation'&&record.data.account_id===portfolio&&record.data.name==='Manual value update')?.data
    expect(Object.keys(valuationRecord!).sort()).toEqual(['account_id','amount','created_at','currency','date','entry_id','id','name','updated_at'])
    expect(valuationRecord).toMatchObject({amount:'110000.0',currency:'VND'})
    const valuationTimes=await first<{created_at:string;updated_at:string}>(db,
      "SELECT created_at,updated_at FROM entries WHERE kind='valuation' AND account_id=? AND name='Manual value update'",portfolio)
    expect(valuationRecord).toMatchObject(valuationTimes!)
    const budgetRecord=records.find((record)=>record.type==='Budget'&&record.data.start_date===`${month}-01`)?.data
    const budgetCategoryRecord=records.find((record)=>record.type==='BudgetCategory'&&record.data.category_id===category)?.data
    expect(Object.keys(budgetRecord!).sort()).toEqual([
      'budgeted_spending','created_at','currency','end_date','expected_income','family_id','id','start_date','updated_at',
    ])
    expect(budgetRecord).toMatchObject({currency:'VND',expected_income:'200000.0',budgeted_spending:'100000.0'})
    expect(Object.keys(budgetCategoryRecord!).sort()).toEqual([
      'budget_id','budgeted_spending','category_id','created_at','currency','id','updated_at',
    ])
    expect(budgetCategoryRecord).toMatchObject({budgeted_spending:'25000.0',currency:'VND',budget_id:budgetRecord!.id})
  })
  test('retains account and accountable locks from user-created accounts in family exports', async () => {
    const cash=await form('/depositories',{'account[name]':'Locked export cash','account[balance]':'45000','account[currency]':'VND','account[subtype]':'checking'},owner)
    const vehicle=await form('/vehicles',{
      'account[name]':'Locked export vehicle','account[balance]':'80000000','account[currency]':'VND',
      'account[accountable_attributes][make]':'Honda','account[accountable_attributes][model]':'City',
      'account[accountable_attributes][year]':'2023','account[accountable_attributes][mileage_value]':'25000',
      'account[accountable_attributes][mileage_unit]':'km',
    },owner)
    expect(cash.status).toBe(303)
    expect(vehicle.status).toBe(303)
    const cashId=cash.headers.get('location')!.split('?')[0].split('/').pop()!,vehicleId=vehicle.headers.get('location')!.split('?')[0].split('/').pop()!
    const cashRow=await first<{locked_attributes:string}>(env.DB,'SELECT locked_attributes FROM accounts WHERE id=?',cashId)
    const vehicleRow=await first<{locked_attributes:string;details:string}>(env.DB,'SELECT locked_attributes,details FROM accounts WHERE id=?',vehicleId)
    expect(vehicleRow).toBeTruthy()
    expect(vehicleRow!.details).toBeTruthy()
    expect(vehicleRow!.details).toMatch(/^\{/)
    const cashLocks=JSON.parse(cashRow!.locked_attributes) as Record<string,string>
    const vehicleLocks=JSON.parse(vehicleRow!.locked_attributes) as Record<string,string>
    const vehicleDetails=JSON.parse(vehicleRow!.details) as {locked_attributes:Record<string,string>|null}
    expect(cashLocks).toMatchObject({name:expect.any(String),balance:expect.any(String),currency:expect.any(String),subtype:expect.any(String)})
    expect(vehicleLocks).toMatchObject({name:expect.any(String),balance:expect.any(String),currency:expect.any(String)})
    expect(vehicleDetails).toMatchObject({locked_attributes:{make:expect.any(String),model:expect.any(String),year:expect.any(String),mileage_value:expect.any(String),mileage_unit:expect.any(String)}})
    const archive=await buildFamilyArchive(env.DB,new Date().toISOString(),{[cashId]:'45000',[vehicleId]:'80000000'})
    const records=strFromU8(unzipSync(archive)['all.ndjson']).trim().split('\n').map((line)=>JSON.parse(line) as {type:string;data:Record<string,any>})
    expect(records.find((record)=>record.type==='Account'&&record.data.id===cashId)?.data.locked_attributes)
      .toMatchObject({name:expect.any(String),balance:expect.any(String),currency:expect.any(String),subtype:expect.any(String)})
    expect(records.find((record)=>record.type==='Account'&&record.data.id===vehicleId)?.data.accountable.locked_attributes)
      .toMatchObject({make:expect.any(String),model:expect.any(String),year:expect.any(String),mileage_value:expect.any(String)})
  })

  test('uses exact-date FX for balances and preceding-date FX for net-worth trends', async () => {
    await sql(env.DB, 'DELETE FROM exchange_rates').run()
    const foreignId=await saveAccount(env.DB,{ name: 'Cash MZN', opening_balance: '100', currency: 'MZN' })
    const investmentId=await saveAccount(env.DB,{ name: 'Đầu tư thử', type: 'investment', opening_balance: '1000000' })
    const day = today()
    const before = await env.COMPUTE.getByName('report').report()
    expect(before.accounts.find((a) => a.id === foreignId)?.converted).toBe('100')
    const previousRate=await first<{rate:string}>(env.DB,`SELECT rate FROM market_rates
      WHERE from_currency='MZN' AND to_currency='VND' AND date<=? ORDER BY date DESC LIMIT 1`,day)
    const foreignExposure=before.accounts.filter((account)=>account.currency==='MZN'&&['active','draft'].includes(account.status))
      .reduce((sum,account)=>sum.plus(account.classification==='asset'?account.balance:new Money(account.balance).negated()),new Money(0))
    const oldTrend=new Money(before.trends.at(-1)?.value??0)
    expect((await form('/exchange_rates', { from_currency: 'MZN', to_currency: 'VND', rate: '25000', date: shiftDate(day,-1) }, owner)).status).toBe(303)
    expect((await form('/securities', { ticker: 'TEST', name: 'Test security', currency: 'VND' }, owner)).status).toBe(303)
    const security = await first<{ id: string }>(env.DB, "SELECT id FROM securities WHERE ticker='TEST'")
    expect((await form('/trades', { account_id: investmentId, security_id: security!.id, side: 'buy', quantity: '10', price: '10000', date: day }, owner)).status).toBe(303)
    expect((await form('/security_prices', { security_id: security!.id, price: '12000', date: day }, owner)).status).toBe(303)
    const marked = await env.COMPUTE.getByName('report').report()
    expect(marked.accounts.find((a) => a.id === investmentId)).toMatchObject({ balance: '1020000', cash: '900000', holdings: [{ quantity: '10', value: '120000' }] })
    expect(marked.accounts.find((a) => a.id === foreignId)?.converted).toBe('100')
    const priorRate=previousRate?.rate??'1'
    const investmentChange=new Money(marked.accounts.find((a)=>a.id===investmentId)!.balance)
      .minus(before.accounts.find((a)=>a.id===investmentId)!.balance)
    const precedingRateTrend=oldTrend.plus(investmentChange)
      .plus(foreignExposure.times(new Money('25000').minus(priorRate))).toFixed()
    expect(marked.trends.at(-1)?.value).toBe(precedingRateTrend)
    const markedExposure=marked.accounts.filter((account)=>account.currency==='MZN'&&['active','draft'].includes(account.status))
      .reduce((sum,account)=>sum.plus(account.classification==='asset'?account.balance:new Money(account.balance).negated()),new Money(0))
    expect((await form('/exchange_rates', { from_currency: 'MZN', to_currency: 'VND', rate: '26000', date: day }, owner)).status).toBe(303)
    const exactDate=await env.COMPUTE.getByName('report').report()
    expect(exactDate.accounts.find((a) => a.id === foreignId)?.converted).toBe('2600000')
    expect(exactDate.trends.at(-1)?.value).toBe(new Money(marked.trends.at(-1)?.value??0)
      .plus(markedExposure.times(1000)).toFixed())
    const preview = await form('/valuations/confirm_create', {
      'entry[account_id]': investmentId, 'entry[amount]': '1030000', 'entry[date]': day,
    }, owner)
    expect(preview.status).toBe(200)
    const previewMarkup = await preview.text()
    expect(previewMarkup).toContain('Holdings value</dt><dd>120.000 ₫')
    expect(previewMarkup).toContain('910.000 ₫')
    expect((await form('/valuations', { account_id: investmentId, amount: '1030000', date: day }, owner)).status).toBe(303)
    const valued = await env.COMPUTE.getByName('report').report()
    expect(valued.accounts.find((a) => a.id === investmentId)).toMatchObject({ balance: '1030000', cash: '910000' })
  })

  test('converts ledger entries into account currency using exact-date rates and the Rails rate-one fallback', async () => {
    const end=today(),accountId=await saveAccount(env.DB,{name:'Historical FX ledger account',type:'depository',currency:'USD',
      opening_balance:'100',opening_date:shiftDate(end,-4)})
    const rateDate=shiftDate(end,-1)
    expect((await form('/exchange_rates',{from_currency:'EUR',to_currency:'USD',date:rateDate,rate:'1.2'},owner)).status).toBe(303)
    await saveTransaction(env.DB,{account_id:accountId,name:'USD inflow one',date:shiftDate(end,-3),amount:'100',nature:'income',currency:'USD'})
    await saveTransaction(env.DB,{account_id:accountId,name:'USD inflow two',date:shiftDate(end,-2),amount:'300',nature:'income',currency:'USD'})
    await saveTransaction(env.DB,{account_id:accountId,name:'Dated EUR inflow',date:rateDate,amount:'500',nature:'income',currency:'EUR'})
    await saveTransaction(env.DB,{account_id:accountId,name:'Undated EUR inflow',date:end,amount:'50',nature:'income',currency:'EUR'})
    for (const name of ['Small EUR inflow', 'Second small EUR inflow']) {
      await saveTransaction(env.DB,{account_id:accountId,name,date:rateDate,amount:'0.0002',nature:'income',currency:'EUR'})
    }
    const compute = env.COMPUTE.getByName('report')
    const report = await compute.reportAt(end)
    expect(report.accounts.find((account)=>account.id===accountId)).toMatchObject({balance:'1150.0005',cash:'1150.0005'})
    const activity = await compute.accountActivityBalances(accountId, [rateDate, end])
    expect(activity[rateDate]).toMatchObject({ start_cash_balance:'500', cash_inflows:'600.0005', cash_adjustments:'0', end_cash_balance:'1100.0005' })
    expect(activity[end]).toMatchObject({ start_cash_balance:'1100.0005', cash_inflows:'50', cash_adjustments:'0', end_cash_balance:'1150.0005' })
  })

  test('matches Rails foreign holding marks across price gaps, reports and Activity', async () => {
    const db = env.DB
    const end = today()
    const firstBuy = shiftDate(end, -4)
    const gap = shiftDate(end, -3)
    const marketDay = shiftDate(end, -2)
    const finalGap = shiftDate(end, -1)
    const accountId = await saveAccount(db, { name:'Foreign holding valuation', type:'investment', currency:'VND',
      opening_date:shiftDate(end, -5), opening_balance:'1000' })
    const ticker = 'FXPARITY'
    await saveSecurity(db, { ticker, name:'Foreign valuation test security', currency:'SEK' })
    const securityId = (await first<{ id: string }>(db, 'SELECT id FROM securities WHERE ticker=?', ticker))!.id
    const compute = env.COMPUTE.getByName('report')

    try {
      for (const [date, rate] of [[firstBuy,'2'], [gap,'99'], [marketDay,'4'], [end,'3.14159']]) {
        expect((await form('/exchange_rates', { from_currency:'SEK', to_currency:'VND', date, rate }, owner)).status).toBe(303)
      }
      const trade = (date: string, quantity: string, price: string) => saveTrade(db, {
        account_id:accountId, security_id:securityId, side:'buy', currency:'SEK', date, quantity, price,
      })
      await trade(firstBuy, '2', '7.1234')
      await trade(firstBuy, '1', '9')
      await trade(marketDay, '1', '12')
      await sql(db, `UPDATE entries SET created_at=? || CASE price WHEN '7.1234' THEN 'T01:00:00Z' ELSE 'T02:00:00Z' END
        WHERE account_id=? AND kind='trade' AND date=?`, firstBuy, accountId, firstBuy).run()
      expect((await form('/security_prices', { security_id:securityId, date:marketDay, price:'10.1234' }, owner)).status).toBe(303)

      // An existing cache calculated by the previous implementation must be rebuilt even at the same ledger revision.
      await sql(db, `INSERT INTO snapshots(id,revision,data) SELECT ?,revision,? FROM ledger_revision WHERE id=1
        ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data`, end, JSON.stringify({ currency:'VND', accounts:[] })).run()
      const dates = [firstBuy, gap, marketDay, finalGap, end]
      const reports = await Promise.all(dates.map((date) => compute.reportAt(date)))
      const balances = reports.map(({ accounts }) => accounts.find(({ id }) => id === accountId)!)
      // Values from the pinned Rails Holding and Balance materializers for the same fixture.
      expect(balances.map(({ holdings }) => holdings.map(({ quantity, price, value }) => [quantity, price, value]))).toEqual([
        [['3','22.3788','67.1364']], [['3','22.3788','67.1364']], [['4','31.8036','127.2144']],
        [['4','31.8036','127.2144']], [['4','31.8036','127.2144']],
      ])
      expect(balances.map(({ cash, balance }) => [cash,balance])).toEqual([
        ['953.5064','1020.6428'], ['953.5064','1020.6428'], ['905.5064','1032.7208'],
        ['905.5064','1032.7208'], ['905.5064','1032.7208'],
      ])
      const activity = await compute.accountActivityBalances(accountId, dates)
      expect(dates.map((date) => activity[date]?.net_market_flows)).toEqual(['20.6428','0','12.078','0','0'])
      expect(activity[marketDay]).toMatchObject({ cash_outflows:'48', start_non_cash_balance:'67.1364', end_non_cash_balance:'127.2144' })
      const chart = await compute.dashboard('last_7_days', 'last_7_days', accountId, 'holdings_balance')
      expect(chart.trends.filter(({ date }) => dates.includes(date))).toEqual([
        { date:firstBuy, value:'67.1364', previous:'0' }, { date:gap, value:'67.1364', previous:'67.1364' },
        { date:marketDay, value:'127.2144', previous:'67.1364' }, { date:finalGap, value:'127.2144', previous:'127.2144' },
        { date:end, value:'127.2144', previous:'127.2144' },
      ])

      await db.batch([sql(db, "DELETE FROM exchange_rates WHERE from_currency='SEK' AND to_currency='VND' AND date=?", end), touchLedger(db)])
      const noSyncRate = (await compute.report()).accounts.find(({ id }) => id === accountId)
      expect(noSyncRate).toMatchObject({ cash:'905.5064', holdings:[{ price:'10.1234', value:'40.4936' }] })
    } finally {
      await db.batch([
        sql(db, 'DELETE FROM accounts WHERE id=?', accountId), sql(db, 'DELETE FROM securities WHERE id=?', securityId),
        sql(db, "DELETE FROM exchange_rates WHERE from_currency='SEK' AND to_currency='VND' AND date IN (?,?,?,?)", firstBuy, gap, marketDay, end),
        touchLedger(db),
      ])
    }
  })

  test('matches Rails position valuation and average cost across purchases, a sale, and missing FX', async () => {
    const db = env.DB
    const end = today()
    const day = (offset:number) => shiftDate(end,offset)
    const accountId = await saveAccount(db,{name:'Cross-currency cost basis',type:'investment',currency:'VND',
      opening_balance:'5000000',opening_date:day(-6)})
    const ticker = 'FXORACLE'
    await saveSecurity(db,{ticker,name:'FX fixture',currency:'USD'})
    const securityId = (await first<{id:string}>(db,'SELECT id FROM securities WHERE ticker=?',ticker))!.id
    const rates = [
      [-4,'CAD','18500.75'],[-3,'USD','25750.3125'],[-2,'USD','26111'],[0,'USD','26789.1234'],
    ] as const
    const existing = await Promise.all(rates.map(([offset,code])=>first<{rate:string}>(db,
      "SELECT rate FROM exchange_rates WHERE from_currency=? AND to_currency='VND' AND date=?",code,day(offset))))
    const compute = env.COMPUTE.getByName('report')
    try {
      for (const [offset,code,rate] of rates) {
        expect((await form('/exchange_rates',{from_currency:code,to_currency:'VND',date:day(offset),rate},owner)).status).toBe(303)
      }
      for (const [offset,code,side,quantity,price] of [
        [-4,'CAD','buy','3','10'],[-3,'USD','buy','7','6'],[-2,'USD','sell','2','8'],
      ] as const) {
        await saveTrade(db,{account_id:accountId,security_id:securityId,currency:code,date:day(offset),side,quantity,price})
      }
      expect((await form('/security_prices',{security_id:securityId,date:end,price:'12.34567',currency:'USD'},owner)).status).toBe(303)
      const reports = await Promise.all([-4,-3,-2,-1,0].map(async(offset)=>{
        const {accounts} = await compute.reportAt(day(offset))
        const account = accounts.find(({id})=>id===accountId)!
        const position = account.holdings[0]
        const average = (await holdingAverageCosts(db,account,[position],day(offset))).get(securityId)!
        const trend = holdingTrend(position,average)!
        return {quantity:position.quantity,price:position.price,value:position.value,average,gain:trend.value.amount,
          percent:trend.percent_formatted,cash:account.cash,balance:account.balance}
      }))
      // The pinned Rails Balance::Materializer and Holding model produced these values from the same entries.
      expect(reports).toEqual([
        {quantity:'3',price:'10',value:'30',average:'185007.5',gain:'-554992.5',percent:'-100.0%',cash:'4444977.5',balance:'4445007.5'},
        {quantity:'10',price:'160734.7404',value:'1607347.404',average:'169754.6875',gain:'-90199.471',percent:'-5.3%',cash:'3363464.375',balance:'4970811.779'},
        {quantity:'8',price:'214312.9872',value:'1714503.8976',average:'169754.6875',gain:'356466.3976',percent:'26.2%',cash:'3781240.375',balance:'5495744.2726'},
        {quantity:'8',price:'214312.9872',value:'1714503.8976',average:'169754.6875',gain:'356466.3976',percent:'26.2%',cash:'3781240.375',balance:'5495744.2726'},
        {quantity:'8',price:'330730.4808',value:'2645843.8464',average:'169754.6875',gain:'1287806.3464',percent:'94.8%',cash:'3781240.375',balance:'6427084.2214'},
      ])
      const last = reports[4]
      expect(holdingWeight(last.value,last.balance)?.toFixed(8)).toBe('41.16709468')
    } finally {
      await db.batch([
        sql(db,'DELETE FROM accounts WHERE id=?',accountId),
        sql(db,'DELETE FROM securities WHERE id=?',securityId),
        ...rates.map(([offset,code],index)=>{
          const previous = existing[index]
          return previous?sql(db,"UPDATE exchange_rates SET rate=? WHERE from_currency=? AND to_currency='VND' AND date=?",
            previous.rate,code,day(offset)):sql(db,"DELETE FROM exchange_rates WHERE from_currency=? AND to_currency='VND' AND date=?",code,day(offset))
        }),
        touchLedger(db),
      ])
    }
  })

  test('derives the opening date and starts from zero when the ledger lacks an opening anchor', async () => {
    const end = today()
    const movementDate = shiftDate(end, -3)
    const accountId = await saveAccount(env.DB, { name:'Missing opening anchor fixture', type:'depository', currency:'USD',
      opening_date:end, opening_balance:'2500' }, undefined, { createOpeningAnchor:false })
    await saveTransaction(env.DB, { account_id:accountId, name:'First cash deposit', date:movementDate, amount:'1000', nature:'income' })
    const compute = env.COMPUTE.getByName('report')
    const report = await compute.reportAt(end)
    expect(report.accounts.find((account) => account.id === accountId)).toMatchObject({
      opening_date:shiftDate(movementDate, -1), opening_balance:'0', balance:'1000', cash:'1000',
    })
    const activity = await compute.accountActivityBalances(accountId, [movementDate])
    expect(activity[movementDate]).toMatchObject({ start_cash_balance:'0', cash_inflows:'1000', cash_adjustments:'0', end_cash_balance:'1000' })
  })

  test('uses the Rails materialized closing balance when holdings change on the opening date', async () => {
    const todayDate = today()
    const openingDate = shiftDate(todayDate, -2)
    const beforeOpening = shiftDate(openingDate, -1)
    const nextDay = shiftDate(openingDate, 1)
    const accountId = await saveAccount(env.DB, { name:'Opening day investment', type:'investment', currency:'USD',
      opening_date:openingDate, opening_balance:'5000' })
    await saveSecurity(env.DB, { ticker:'OPENING', name:'Opening day holdings', currency:'USD' })
    const securityId = (await first<{ id:string }>(env.DB, 'SELECT id FROM securities WHERE ticker=?', 'OPENING'))!.id
    const compute = env.COMPUTE.getByName('report')
    const price = (date: string, amount: string) => form('/security_prices', { security_id:securityId, date, price:amount }, owner)

    try {
      await saveTrade(env.DB, { account_id:accountId, security_id:securityId, date:beforeOpening, quantity:'10', price:'100', side:'buy' })
      await saveTrade(env.DB, { account_id:accountId, security_id:securityId, date:openingDate, quantity:'10', price:'110', side:'buy' })
      expect((await price(openingDate, '110')).status).toBe(303)
      expect((await price(nextDay, '120')).status).toBe(303)

      const reports = await Promise.all([beforeOpening, openingDate, nextDay].map((date) => compute.reportAt(date)))
      expect(reports.map((report) => report.accounts.find((account) => account.id === accountId)?.balance)).toEqual(['0', '6200', '5200'])
      const activity = await compute.accountActivityBalances(accountId, [beforeOpening, openingDate, nextDay])
      expect(activity[beforeOpening]).toBeNull()
      expect(activity[openingDate]).toMatchObject({ start_balance:'5000', start_cash_balance:'2800', start_non_cash_balance:'2200',
        cash_outflows:'1100', non_cash_inflows:'1100', cash_adjustments:'1100', net_market_flows:'100',
        end_cash_balance:'2800', end_non_cash_balance:'3400', end_balance:'6200' })
      expect(activity[nextDay]).toMatchObject({ start_balance:'5000', start_non_cash_balance:'2200',
        net_market_flows:'200', end_non_cash_balance:'2400', end_balance:'5200' })

      const chart = await compute.dashboard('last_7_days', 'last_7_days', accountId, 'holdings_balance')
      expect(chart.trends.filter((point) => [beforeOpening, openingDate, nextDay].includes(point.date))).toEqual([
        { date:beforeOpening, value:'0', previous:'0' }, { date:openingDate, value:'3400', previous:'2200' },
        { date:nextDay, value:'2400', previous:'2200' },
      ])
    } finally {
      await env.DB.batch([sql(env.DB, 'DELETE FROM accounts WHERE id=?', accountId),
        sql(env.DB, 'DELETE FROM securities WHERE id=?', securityId), touchLedger(env.DB)])
    }
  })

  test('uses Rails anchored monthly intervals in history responses', async () => {
    expect(monthlyObservationDates('2024-01-31','2024-05-31')).toEqual([
      '2024-01-31','2024-02-29','2024-03-29','2024-04-29','2024-05-29','2024-05-31',
    ])
    const end=today()
    const [year,month]=end.split('-').map(Number)
    const start=new Date(Date.UTC(year-1,month-1,15)).toISOString().slice(0,10)
    const expected=[start]
    for(let index=1;index<14;index++) {
      const next=new Date(Date.UTC(year-1,month-1+index,15)).toISOString().slice(0,10)
      if(next>=end) break
      expected.push(next)
    }
    if(expected.at(-1)!==end) expected.push(end)
    const report=await env.COMPUTE.getByName('report').reportWithHistory(start)
    expect(report.history?.map((point)=>point.date)).toEqual(expected)
  })

  test('uses the observed balance start for weekly tooltips and carries it forward with the last balance', async () => {
    const todayDate = today()
    const dates = periodDays(todayDate, 'last_5_years')
    const earlierSample = dates.at(-3)!
    const observed = dates.at(-2)!
    const accountId = await saveAccount(env.DB, { name:'Weekly tooltip account', type:'depository', currency:'VND',
      opening_date:shiftDate(earlierSample, -1), opening_balance:'100' })

    try {
      await saveTransaction(env.DB, { account_id:accountId, name:'Between weekly observations', date:shiftDate(earlierSample, 2),
        amount:'250', nature:'income', currency:'VND' })
      await saveTransaction(env.DB, { account_id:accountId, name:'On weekly observation', date:observed,
        amount:'50', nature:'income', currency:'VND' })

      const response = await web(`/accounts/${accountId}?period=last_5_years`, owner)
      expect(response.status).toBe(200)
      const markup = await response.text()
      const dataValue = markup.match(/id="lineChart"[^>]*data-time-series-chart-data-value="([^"]+)"/)?.[1]
      expect(dataValue).toBeDefined()
      const series = JSON.parse(dataValue!.replaceAll('&quot;', '"'))
      expect(series.interval).toBe('1 week')
      const dataPoint = (day: string) => series.values.find((point: { date: string }) => point.date === day)
      expect(dataPoint(earlierSample)).toMatchObject({ value:{ amount:'100' } })
      for (const day of [observed, todayDate]) {
        expect(dataPoint(day)).toMatchObject({ value:{ amount:'400' }, trend:{ previous:{ amount:'350' }, value:{ amount:'50' } } })
      }
      expect(series.trend).toMatchObject({ previous:{ amount:'0' }, current:{ amount:'400' } })

      const netWorth = await web('/?period=last_5_years', owner)
      expect(netWorth.status).toBe(200)
      const netWorthData = (await netWorth.text()).match(/id="netWorthChart"[^>]*data-time-series-chart-data-value="([^"]+)"/)?.[1]
      expect(netWorthData).toBeDefined()
      const netWorthSeries = JSON.parse(netWorthData!.replaceAll('&quot;', '"'))
      expect(netWorthSeries.interval).toBe('1 day')
      expect(netWorthSeries.values.map((point: { date: string }) => point.date)).toEqual(periodDays(todayDate, 'last_5_years', 1))
    } finally {
      await env.DB.batch([sql(env.DB, 'DELETE FROM accounts WHERE id=?', accountId), touchLedger(env.DB)])
    }
  })

  test('exchanges OAuth codes once with PKCE and rotates refresh tokens', async () => {
    const client = 'test-client'
    const secret = 'test-client-secret'
    const redirectUri = 'https://client.test/callback'
    const verifier = 'a'.repeat(43)
    await sql(env.DB, "INSERT INTO oauth_clients(id,owner_id,name,secret_hash,redirect_uri,scope,client_kind) VALUES (?,?,?,?,?,?,'user')",
      client, 'owner', 'Test client', await digest(secret), redirectUri, 'read').run()
    const authorization = await form('/oauth/authorize', {
      client_id: client, response_type: 'code', redirect_uri: redirectUri, code_challenge_method: 'S256',
      code_challenge: await digest(verifier), state: 'request', scope: 'read', approval: 'allow',
    }, owner)
    expect(authorization.status).toBe(303)
    const target = new URL(authorization.headers.get('location')!)
    expect(target.searchParams.get('state')).toBe('request')
    const authorizationCode=target.searchParams.get('code')!
    const codeRecord=await first<{expires_at:number}>(env.DB,'SELECT expires_at FROM oauth_codes WHERE digest=?',await digest(authorizationCode))
    expect(codeRecord!.expires_at-Math.floor(Date.now()/1000)).toBeGreaterThan(590)
    const grant = { grant_type: 'authorization_code', client_id: client, client_secret: secret, redirect_uri: redirectUri,
      code: authorizationCode, code_verifier: verifier }
    const access = await form('/oauth/token', grant)
    expect(access.status).toBe(200)
    const tokens = await access.json<{ access_token: string; refresh_token: string; scope:string; expires_in:number }>()
    expect(tokens).toMatchObject({scope:'read',expires_in:31556952})
    expect(await first(env.DB,'SELECT expires_at-created_at AS lifetime FROM oauth_tokens WHERE access_hash=?',await digest(tokens.access_token)))
      .toEqual({lifetime:31556952})
    expect((await form('/oauth/token', grant)).status).toBe(400)
    expect((await app.fetch(host + '/api/v1/accounts', { headers: { Authorization: 'Bearer ' + tokens.access_token } })).status).toBe(200)
    const rotate = { grant_type: 'refresh_token', client_id: client, client_secret: secret, refresh_token: tokens.refresh_token }
    const rotated=await form('/oauth/token',rotate)
    expect(rotated.status).toBe(200)
    expect(await rotated.json()).toMatchObject({expires_in:31556952})
    expect((await form('/oauth/token', rotate)).status).toBe(400)
    const machine=await form('/oauth/token',{grant_type:'client_credentials',client_id:client,client_secret:secret,scope:'read'})
    expect(machine.status).toBe(200)
    expect(await machine.json()).toMatchObject({expires_in:31556952,scope:'read'})
    const invalidScope=await form('/oauth/token',{grant_type:'client_credentials',client_id:client,client_secret:secret,scope:'admin'})
    expect(invalidScope.status).toBe(400)
    expect(await invalidScope.json()).toMatchObject({error:'invalid_scope'})
    const invalidClient=await form('/oauth/token',{grant_type:'authorization_code',client_id:'missing-client',client_secret:'bad-secret'})
    expect(invalidClient.status).toBe(401)
    expect(await invalidClient.json()).toMatchObject({error:'invalid_client'})
    const unsupported=await form('/oauth/token',{grant_type:'password',client_id:client,client_secret:secret})
    expect(unsupported.status).toBe(400)
    expect(await unsupported.json()).toMatchObject({error:'unsupported_grant_type'})
    const withoutPkce=await form('/oauth/authorize',{client_id:client,response_type:'code',redirect_uri:redirectUri,state:'confidential',approval:'allow'},owner)
    expect(withoutPkce.status).toBe(303)
    const withoutPkceCode=new URL(withoutPkce.headers.get('location')!).searchParams.get('code')!
    const confidentialGrant=await form('/oauth/token',{grant_type:'authorization_code',client_id:client,client_secret:secret,
      redirect_uri:redirectUri,code:withoutPkceCode})
    expect(confidentialGrant.status).toBe(200)
    const plainVerifier='.~'.repeat(22)
    const plainAuthorization=await form('/oauth/authorize',{client_id:client,response_type:'code',redirect_uri:redirectUri,
      scope:'read',code_challenge_method:'plain',code_challenge:plainVerifier,approval:'allow'},owner)
    expect(plainAuthorization.status).toBe(303)
    const plainCode=new URL(plainAuthorization.headers.get('location')!).searchParams.get('code')!
    expect((await form('/oauth/token',{grant_type:'authorization_code',client_id:client,client_secret:secret,
      redirect_uri:redirectUri,code:plainCode,code_verifier:plainVerifier})).status).toBe(200)
  })

  test('uses the saved account chart period and renders the Rails account frame, view controls and investment tooltip', async () => {
    const db = env.DB
    const accountId = await saveAccount(db,{name:'Chart selector account',type:'investment',currency:'VND',opening_balance:'123456'})
    const path = `/accounts/${accountId}`
    const {default_period} = (await first<{default_period:string}>(db,"SELECT default_period FROM users WHERE id='owner'"))!
    try {
      await sql(db,"UPDATE users SET default_period='current_month' WHERE id='owner'").run()
      const saved = await (await web(path,owner)).text()
      expect(saved).toContain('<option value="current_month" selected')
      expect(saved).toContain(`<turbo-frame id="container_account_${accountId}"`)
      expect(saved).toContain(`<turbo-frame id="chart_details_account_${accountId}"`)
      expect(saved).toContain('data-testid="account-menu"')
      expect(saved).toContain(`href="/imports?import%5Btype%5D=TradeImport&amp;import%5Baccount_id%5D=${accountId}"`)
      expect(saved).toContain('Portfolio balance')
      expect(saved).toContain('123.456 ₫')
      const invalid = await (await web(path+'?period=bad-period',owner)).text()
      expect(invalid).toContain('<option value="last_30_days" selected')

      const response = await app.fetch(host+path+'?period=last_7_days&chart_view=cash_balance',{
        headers:{Cookie:owner,'Turbo-Frame':'container_account_'+accountId},
      })
      expect(response.status).toBe(200)
      const markup=await response.text()
      expect(markup).toMatch(/^<turbo-frame id="container_account_[^"]+"/)
      expect(markup).toMatch(/<select name="chart_view"[^>]*data-auto-submit-form-target="auto"/)
      expect(markup).toMatch(/<select name="period"[^>]*data-auto-submit-form-target="auto"/)
      expect(markup).toContain('<option value="last_7_days" selected')
      expect(markup).toContain('<option value="cash_balance" selected')
      expect(markup).toContain('vs. last week')
    } finally {
      await db.batch([sql(db,"UPDATE users SET default_period=? WHERE id='owner'",default_period),
        sql(db,'DELETE FROM accounts WHERE id=?',accountId),touchLedger(db)])
    }
  })

  test('converts each account in a group chart and colors a falling liability as favorable', async () => {
    const todayDate = today()
    const priorDay = shiftDate(todayDate, -1)
    const openingDate = shiftDate(todayDate, -3)
    const chf = await saveAccount(env.DB, { name:'CHF debt chart', type:'credit_card', currency:'CHF', opening_date:openingDate, opening_balance:'100' })
    const vnd = await saveAccount(env.DB, { name:'VND debt chart', type:'credit_card', currency:'VND', opening_date:openingDate, opening_balance:'500' })
    try {
      expect((await form('/exchange_rates', { from_currency:'CHF', to_currency:'VND', date:priorDay, rate:'25000' }, owner)).status).toBe(303)
      await saveTransaction(env.DB, { account_id:chf, name:'Debt payment', date:todayDate, amount:'20', nature:'income', currency:'CHF' })
      const points = await env.COMPUTE.getByName('report').accountGroupTrend([chf, vnd], { currency:'VND', favorableDirection:'down' })
      const values = new Map(points.map((point) => [point.date, point.value]))
      expect(values.get(openingDate)).toBe('600')
      expect(values.get(priorDay)).toBe('2500500')
      expect(values.get(todayDate)).toBe('2000500')
      expect(points.find((point) => point.date === priorDay)?.previous).toBe('2500500')
      expect(points.find((point) => point.date === todayDate)?.previous).toBe('2500500')

      const response = await web(`/accounts/${chf}?period=last_day`, owner)
      expect(response.status).toBe(200)
      const markup = await response.text()
      expect(markup).toContain('style="color:var(--color-success)"')
      expect(markup).toContain('vs. yesterday')
    } finally {
      await env.DB.batch([sql(env.DB, 'DELETE FROM accounts WHERE id IN (?,?)', chf, vnd),
        sql(env.DB, "DELETE FROM exchange_rates WHERE from_currency='CHF' AND to_currency='VND' AND date=?", priorDay), touchLedger(env.DB)])
    }
  })

  test('uses the original account, transaction, budget and import route contracts', async () => {
    const modal = await app.fetch(host + '/accounts/new', { headers: { Cookie: owner, 'Turbo-Frame': 'modal' } })
    expect((await modal.text())).toContain('<turbo-frame id="modal"')
    const account = await form('/depositories', {
      'account[name]': 'Parity checking', 'account[balance]': '200000', 'account[currency]': 'VND', 'account[subtype]': 'checking',
    }, owner)
    expect(account.status).toBe(303)
    const accountId = account.headers.get('location')!.split('?')[0].split('/').pop()!
    const create = await form('/transactions', {
      'entry[name]': 'Parity groceries', 'entry[account_id]': accountId, 'entry[date]': shiftDate(today(),-10),
      'entry[amount]': '10000', 'entry[nature]': 'outflow',
    }, owner)
    expect(create.headers.get('location')).toContain('/accounts/' + accountId)
    const list = await web('/transactions?q%5Bsearch%5D=Parity%20groceries', owner)
    expect(list.status).toBe(200)
    expect(await list.text()).toContain('id="total-expense">10.000 ₫')
    const budget = await web('/budgets', owner)
    expect(budget.headers.get('location')).toMatch(/^\/budgets\/[a-z]{3}-\d{4}$/)
    expect((await web(budget.headers.get('location')!, owner)).status).toBe(200)
    const imported = await form('/imports', { 'import[type]': 'TransactionImport' }, owner)
    expect(imported.headers.get('location')).toMatch(/^\/imports\/[^/]+\/upload$/)
  })

  test('uses compound conditions and ordered actions for the same rule', async () => {
    const db = env.DB
    const account = await first<{ id: string }>(db, "SELECT id FROM accounts WHERE name='Tiền mặt'")
    const category = 'test-food-category'
    await sql(db, "INSERT INTO categories(id,name,classification) VALUES (?,'Food','expense')", category).run()
    const date = today()
    for (const [name, amount] of [['market fresh','90000'],['groceries','70000'],['coffee','2500']]) {
      expect((await form('/transactions', { name, amount, date, nature: 'expense', account_id: account!.id }, owner)).status).toBe(303)
    }
    await sql(db,"UPDATE entries SET name_locked=0 WHERE account_id=? AND name IN ('market fresh','groceries')",account!.id).run()
    const rule = await form('/rules', { name: 'Groceries parity', effective_date: date,
      group_0_operator: 'or', condition_0_0_field: 'name', condition_0_0_operator: 'contains', condition_0_0_value: 'market',
      condition_0_1_field: 'amount', condition_0_1_operator: '=', condition_0_1_value: '70000',
      action_kind_0: 'category', action_value_0_category: category, action_kind_1: 'rename', action_value_1_rename: 'Matched groceries',
    }, owner)
    expect(rule.status).toBe(303)
    expect(rule.headers.get('location')).toMatch(/^\/rules\/.+\/confirm$/)
    expect(await rows(db,'SELECT id,name FROM rules')).toHaveLength(1)
    const r = await first<{ id: string }>(db, "SELECT id FROM rules WHERE name='Groceries parity'")
    expect((await form('/rules/' + r!.id + '/apply', {}, owner)).status).toBe(303)
    const job = await first<{ id: string }>(db, "SELECT id FROM jobs WHERE ref=? AND kind='rule'", r!.id)
    for (let step=0;step<100;step++) {
      if ((await first<{state:string}>(db,'SELECT state FROM jobs WHERE id=?',job!.id))?.state==='complete') break
      await processJob(env,job!.id)
    }
    expect(await first(db, "SELECT COUNT(*) AS n FROM entries WHERE name='Matched groceries' AND category_id=?", category)).toEqual({ n: 2 })
    expect(await first(db, "SELECT category_id FROM entries WHERE name='coffee'")).toEqual({ category_id: null })
  })

  test('edits Rails nested rule fields and activates a new rule only after confirmation', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'Nested rule test account',type:'depository',currency:'VND'})
    const entry = crypto.randomUUID()
    let ruleId:string|undefined
    try {
      await insertEntry(db,entry,{accountId:account,name:'Nested rule matching fixture',date:today(),amount:'42',currency:'VND'}).run()
      const empty = await app.fetch(host+'/rules',{method:'POST',headers:{Cookie:owner,Origin:host,'Turbo-Frame':'modal'},
        body:new URLSearchParams({'rule[resource_type]':'transaction','rule[name]':'Rule requiring an action'})})
      expect(empty.status).toBe(422)
      const error = await empty.text()
      expect(error).toContain('<turbo-frame id="modal">')
      expect(error).toContain('Every rule must have at least 1 action.')
      expect(error).toContain('value="Rule requiring an action"')

      const input:Record<string,string> = {'rule[resource_type]':'transaction','rule[name]':'',
        'rule[actions_attributes][0][action_type]':'set_transaction_name','rule[actions_attributes][0][value]':'Nested rule approved name'}
      for (let index=0;index<5;index++) {
        const prefix = `rule[conditions_attributes][${index}]`
        input[`${prefix}[condition_type]`] = 'transaction_name'
        input[`${prefix}[operator]`] = 'like'
        input[`${prefix}[value]`] = 'Nested rule matching fixture'
      }
      const compound = 'rule[conditions_attributes][5]'
      input[`${compound}[condition_type]`] = 'compound'
      input[`${compound}[operator]`] = 'or'
      input[`${compound}[sub_conditions_attributes][0][condition_type]`] = 'transaction_amount'
      input[`${compound}[sub_conditions_attributes][0][operator]`] = '='
      input[`${compound}[sub_conditions_attributes][0][value]`] = '42'
      input[`${compound}[sub_conditions_attributes][1][condition_type]`] = 'transaction_name'
      input[`${compound}[sub_conditions_attributes][1][operator]`] = '='
      input[`${compound}[sub_conditions_attributes][1][value]`] = 'No match'
      const created = await form('/rules',input,owner)
      expect(created.status).toBe(303)
      ruleId = created.headers.get('Location')!.split('/')[2]
      const saved = (await findRule(db,ruleId))!
      expect(saved).toMatchObject({name:null,effective_date:null,active:0})
      const groups = groupsFor(saved)
      expect(groups).toHaveLength(6)
      expect(groups[5]).toMatchObject({compound:true,operator:'or'})
      expect(groups[5].conditions).toHaveLength(2)
      const confirmation = await app.fetch(host+`/rules/${ruleId}/confirm`,{headers:{Cookie:owner,'Turbo-Frame':'modal'}})
      expect(await confirmation.text()).toContain('>1 transactions</span>')
      expect(await first(db,"SELECT id FROM jobs WHERE kind='rule' AND ref=?",ruleId)).toBeNull()
      expect(await first(db,'SELECT name FROM entries WHERE id=?',entry)).toEqual({name:'Nested rule matching fixture'})

      const action = actionsFor(saved)[0]
      const edited = await form(`/rules/${ruleId}`,{
        'rule[name]':'Approved rule',
        'rule[conditions_attributes][0][id]':groups[0].id,'rule[conditions_attributes][0][_destroy]':'1',
        'rule[actions_attributes][0][id]':action.id,'rule[actions_attributes][0][value]':'Revised action result',
      },owner)
      expect(edited.status).toBe(303)
      const revised = (await findRule(db,ruleId))!
      expect(revised).toMatchObject({name:'Approved rule',active:0})
      expect(groupsFor(revised).map(({id})=>id)).toEqual(groups.slice(1).map(({id})=>id))
      expect(actionsFor(revised)).toEqual([{id:action.id,kind:'rename',value:'Revised action result'}])

      expect((await form(`/rules/${ruleId}/apply`,{},owner)).status).toBe(303)
      expect((await findRule(db,ruleId))?.active).toBe(1)
      const job = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE kind='rule' AND ref=?",ruleId))!
      for (let step=0;step<20;step++) {
        await processJob(env,job.id)
        const state = await first<{state:string}>(db,'SELECT state FROM jobs WHERE id=?',job.id)
        if (state?.state==='complete') break
      }
      expect(await first(db,'SELECT name FROM entries WHERE id=?',entry)).toEqual({name:'Revised action result'})
    } finally {
      await db.batch([sql(db,'DELETE FROM jobs WHERE ref=?',ruleId??''),sql(db,'DELETE FROM rules WHERE id=?',ruleId??''),
        sql(db,'DELETE FROM accounts WHERE id=?',account),touchLedger(db)])
    }
  })

  test('queues category enrichment independently and locks only eligible transactions after a successful response', async () => {
    const db = env.DB
    const account = await saveAccount(db,{name:'AI category account',type:'depository',currency:'VND'})
    const category = await saveLabel(db,'categories',{name:'AI category child',classification:'expense'})
    const name = 'AI category original'
    const renamed = 'AI category updated 123456789'
    const prefix = crypto.randomUUID()
    const fixtures = Array.from({length:25},(_,index)=>`${prefix}-${String(index).padStart(2,'0')}`)
    const deliveries:string[] = []
    const fetch = vi.fn(async (_url:string,options:RequestInit)=>{
      const data = JSON.parse(JSON.parse(String(options.body)).input)
      expect(data.candidates).toContainEqual({id:category,name:'AI category child',classification:'expense',parent_id:null,is_subcategory:false})
      expect(data.entries.every(({description}: {description:string})=>description==='AI category updated [redacted]')).toBe(true)
      const categorizations = data.entries.filter(({id}: {id:string})=>id===fixtures[0]+'-txn')
        .map(({id}: {id:string})=>({transaction_id:id,category_name:'AI category child'}))
      return Response.json({object:'response',status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({categorizations})}]}]})
    })
    const background = {...env, OPENAI_API_KEY:{get:async()=>'test-key'}, JOBS:{send:async({id}:{id:string})=>{deliveries.push(id)}} as unknown as Bindings['JOBS']}
    vi.stubGlobal('fetch',fetch)
    let rule = '', parent = ''
    try {
      await db.batch(fixtures.map((id,index)=>insertEntry(db,id,{accountId:account,domainId:id+'-txn',date:today(),name,amount:'10',currency:'VND',
        category:index===1?category:null,categoryLocked:index===24})))
      rule = await saveRule(db,{name:'AI category queue test',active:'1',effective_date:today(),
        condition_0_0_field:'name',condition_0_0_operator:'=',condition_0_0_value:name,
        action_kind_0:'ai_category',action_kind_1:'rename',action_value_1_rename:renamed})
      await runRule(background,rule)
      parent = deliveries.shift()!
      for (let step=0;step<120;step++) {
        await processJob(background,parent)
        if ((await first<{state:string}>(db,'SELECT state FROM jobs WHERE id=?',parent))?.state==='complete') break
      }
      expect(await first(db,'SELECT state FROM jobs WHERE id=?',parent)).toEqual({state:'complete'})
      expect(fetch).not.toHaveBeenCalled()
      const children = deliveries.filter((id)=>id!==parent)
      expect(children).toHaveLength(2)
      const queued = await Promise.all(children.map((id)=>first<{kind:string;state:string;payload:string}>(db,'SELECT kind,state,payload FROM jobs WHERE id=?',id)))
      expect(queued.map((job)=>JSON.parse(job!.payload).length)).toEqual([20,4])
      expect(queued.every((job)=>job?.kind==='auto_categorize'&&job.state==='pending')).toBe(true)
      await db.batch([sql(db,'DELETE FROM rules WHERE id=?',rule),sql(db,'UPDATE entries SET category_locked=1 WHERE id=?',fixtures[2])])
      for (const id of [...children,...children]) await processJob(background,id)
      expect(fetch).toHaveBeenCalledTimes(2)
      const results = await rows<{category_id:string|null;category_locked:number}>(db,
        'SELECT category_id,category_locked FROM entries WHERE account_id=? AND name=? ORDER BY id',account,renamed)
      expect(results).toHaveLength(25)
      expect(results.slice(0,5)).toEqual([
        {category_id:category,category_locked:1}, {category_id:category,category_locked:0},
        {category_id:null,category_locked:1}, {category_id:null,category_locked:1}, {category_id:null,category_locked:1},
      ])
      const requested = fetch.mock.calls.flatMap(([,options])=>JSON.parse(JSON.parse(String(options.body)).input).entries.map(({id}: {id:string})=>id))
      expect(requested).toEqual(fixtures.filter((_,index)=>![1,2,24].includes(index)).map((id)=>id+'-txn'))
      expect(await first(db,"SELECT COUNT(*) AS count FROM data_enrichments WHERE enrichable_id LIKE ? AND enrichable_type='Entry' AND source='rule' AND attribute_name='name' AND value=json_quote(?)",
        prefix+'-%',renamed)).toEqual({count:25})
      expect(await rows(db,"SELECT enrichable_id,attribute_name,value FROM data_enrichments WHERE enrichable_id LIKE ? AND enrichable_type='Transaction' AND source='ai'",
        prefix+'-%')).toEqual([{enrichable_id:fixtures[0]+'-txn',attribute_name:'category_id',value:JSON.stringify(category)}])
    } finally {
      vi.unstubAllGlobals()
      await db.batch([sql(db,'DELETE FROM jobs WHERE id=? OR id LIKE ?',parent,parent+':%'),sql(db,'DELETE FROM rules WHERE id=?',rule),
        sql(db,'DELETE FROM accounts WHERE id=?',account),sql(db,'DELETE FROM categories WHERE id=?',category),
        sql(db,'DELETE FROM data_enrichments WHERE enrichable_id LIKE ?',prefix+'-%'),touchLedger(db)])
    }
  })

  test('uses the household merchant or an AI provider merchant and preserves eligible fields after an AI failure', async () => {
    const db = env.DB
    const family = (await first<{family_id:string}>(db,'SELECT family_id FROM family_preferences WHERE id=1'))!.family_id
    const account = await saveAccount(db,{name:'AI merchant account',type:'depository',currency:'VND'})
    const manual = await saveLabel(db,'merchants',{name:'AI sample local merchant'})
    const prefix = crypto.randomUUID()
    const fixtures = ['matched','provider','without-domain','during-call'].map((key)=>prefix+'-'+key)
    const name = 'AI sample recognized brand'
    const older = crypto.randomUUID()
    const categorize = crypto.randomUUID(), detect = crypto.randomUUID()
    const background = {...env,OPENAI_API_KEY:{get:async()=>'test-key'}}
    const fetch = vi.fn(async (_url:string,options:RequestInit)=>{
      const data = JSON.parse(String(options.body))
      if (data.text.format.name==='auto_categorize_personal_finance_transactions') return new Response('{}',{status:503})
      expect(JSON.parse(data.input).candidates).toContainEqual({id:manual,name:'AI sample local merchant'})
      expect(JSON.parse(data.input).candidates).not.toContainEqual({id:older,name})
      await sql(db,'UPDATE entries SET merchant_id=?,merchant_locked=1 WHERE id=?',manual,fixtures[3]).run()
      const merchants = [
        {transaction_id:fixtures[0]+'-txn',business_name:'AI sample local merchant',business_url:null},
        {transaction_id:fixtures[1]+'-txn',business_name:name,business_url:'example.test'},
        {transaction_id:fixtures[2]+'-txn',business_name:'Unverified business',business_url:null},
        {transaction_id:fixtures[3]+'-txn',business_name:'AI attempt on locked transaction',business_url:'locked.test'},
      ]
      return Response.json({object:'response',status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({merchants})}]}]})
    })
    vi.stubGlobal('fetch',fetch)
    try {
      await db.batch([
        sql(db,"INSERT INTO merchants(id,name,type,source,family_id) VALUES (?,?,'ProviderMerchant','plaid',NULL)",older,name),
        ...fixtures.map((id)=>insertEntry(db,id,{accountId:account,domainId:id+'-txn',date:today(),name:'AI merchant example',amount:'10',currency:'VND'})),
        sql(db,"INSERT INTO jobs(id,kind,ref,payload) VALUES (?,'auto_detect_merchants',?,?),(?,'auto_categorize',?,?)",
          detect,family,JSON.stringify(fixtures.map((id)=>id+'-txn')),categorize,family,JSON.stringify([fixtures[0]+'-txn'])),
      ])
      await processJob(background,detect)
      const provider = await first<{id:string;website_url:string;family_id:string|null}>(db,
        "SELECT id,website_url,family_id FROM merchants WHERE type='ProviderMerchant' AND source='ai' AND name=?",name)
      expect(provider).toMatchObject({website_url:'example.test',family_id:null})
      expect(await first(db,"SELECT id FROM merchants WHERE name='AI attempt on locked transaction'")).toBeNull()
      expect(await Promise.all(fixtures.map((id)=>first(db,'SELECT merchant_id,merchant_locked FROM entries WHERE id=?',id)))).toEqual([
        {merchant_id:manual,merchant_locked:1},{merchant_id:provider!.id,merchant_locked:1},
        {merchant_id:null,merchant_locked:1},{merchant_id:manual,merchant_locked:1},
      ])
      await processJob(background,categorize)
      expect(await first(db,'SELECT category_id,category_locked FROM entries WHERE id=?',fixtures[0])).toEqual({category_id:null,category_locked:0})
      expect(await first(db,'SELECT state,attempts FROM jobs WHERE id=?',categorize)).toEqual({state:'complete',attempts:1})
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(await rows(db,'SELECT enrichable_id,attribute_name,value FROM data_enrichments WHERE enrichable_id LIKE ? ORDER BY enrichable_id',prefix+'-%')).toEqual([
        {enrichable_id:fixtures[0]+'-txn',attribute_name:'merchant_id',value:JSON.stringify(manual)},
        {enrichable_id:fixtures[1]+'-txn',attribute_name:'merchant_id',value:JSON.stringify(provider!.id)},
      ])
    } finally {
      vi.unstubAllGlobals()
      await db.batch([sql(db,'DELETE FROM jobs WHERE id IN (?,?)',detect,categorize),sql(db,'DELETE FROM accounts WHERE id=?',account),
        sql(db,'DELETE FROM merchants WHERE id IN (?,?) OR name=?',manual,older,name),
        sql(db,'DELETE FROM data_enrichments WHERE enrichable_id LIKE ?',prefix+'-%'),touchLedger(db)])
    }
  })

  test('honors Rails attribute locks and replaces tags when a rule runs', async () => {
    const accountId=await saveAccount(env.DB,{name:'Rule lock account',type:'depository',currency:'VND'})
    const originalCategory=await saveLabel(env.DB,'categories',{name:'Rule lock original',classification:'expense'})
    const targetCategory=await saveLabel(env.DB,'categories',{name:'Rule lock target',classification:'expense'})
    const originalTag=await saveLabel(env.DB,'tags',{name:'Rule lock original tag'})
    const targetTag=await saveLabel(env.DB,'tags',{name:'Rule lock target tag'})
    const entryId=await saveTransaction(env.DB,{name:'Rule lock candidate',account_id:accountId,date:today(),amount:'900',nature:'expense',
      category_id:originalCategory,tag_ids:[originalTag]})
    const unlocked = crypto.randomUUID()
    await env.DB.batch([
      insertEntry(env.DB,unlocked,{accountId,date:today(),name:'Rule lock candidate',amount:'900',currency:'VND',category:originalCategory,categoryLocked:false}),
      sql(env.DB,'INSERT INTO entry_tags(entry_id,tag_id) VALUES (?,?)',unlocked,originalTag),
    ])
    expect(await first(env.DB,'SELECT name_locked,category_locked,tag_locked FROM entries WHERE id=?',entryId))
      .toEqual({name_locked:1,category_locked:1,tag_locked:1})
    await form('/rules',{
      name:'Ignore locked transaction fields',effective_date:today(),condition_0_0_field:'name',condition_0_0_operator:'contains',
      condition_0_0_value:'Rule lock candidate',action_kind_0:'category',action_value_0_category:targetCategory,
      action_kind_1:'tag',action_value_1_tag:targetTag,action_kind_2:'rename',action_value_2_rename:'Rule renamed candidate',
    },owner)
    const rule=await first<{id:string;name:string;active:number;conditions:string;action:string;effective_date:string}>(env.DB,
      "SELECT * FROM rules WHERE name='Ignore locked transaction fields'")
    const background={...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    const apply=async(jobId:string,ignoreAttributeLocks:boolean)=>{
      await sql(env.DB,"INSERT INTO jobs(id,kind,ref,payload) VALUES (?,'rule',?,?)",jobId,rule!.id,JSON.stringify({rule,ignoreAttributeLocks})).run()
      for(let attempt=0;attempt<1000;attempt++) {
        const state=await first<{state:string}>(env.DB,'SELECT state FROM jobs WHERE id=?',jobId)
        if(state?.state==='complete'||state?.state==='failed') break
        await processJob(background,jobId)
      }
      expect(await first(env.DB,'SELECT state FROM jobs WHERE id=?',jobId)).toEqual({state:'complete'})
    }
    await apply('rule-respect-locks',false)
    expect(await first(env.DB,'SELECT name,category_id FROM entries WHERE id=?',entryId))
      .toEqual({name:'Rule lock candidate',category_id:originalCategory})
    expect(await first(env.DB,'SELECT tag_id FROM entry_tags WHERE entry_id=?',entryId)).toEqual({tag_id:originalTag})
    await apply('rule-ignore-locks',true)
    expect(await first(env.DB,'SELECT name,category_id FROM entries WHERE id=?',entryId))
      .toEqual({name:'Rule lock candidate',category_id:originalCategory})
    expect(await first(env.DB,'SELECT tag_id FROM entry_tags WHERE entry_id=?',entryId)).toEqual({tag_id:originalTag})
    expect(await first(env.DB,'SELECT name,category_id FROM entries WHERE id=?',unlocked))
      .toEqual({name:'Rule renamed candidate',category_id:targetCategory})
    expect(await first(env.DB,'SELECT tag_id FROM entry_tags WHERE entry_id=?',unlocked)).toEqual({tag_id:targetTag})
  })

  test('loads a queued rule at execution and finishes each action across batches before advancing', async () => {
    const db = env.DB
    const background = {...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    const account = await saveAccount(db,{name:'Ordered rule job account',type:'depository',currency:'VND'})
    const category = await saveLabel(db,'categories',{name:'Job action ordering',classification:'expense'})
    const candidate = 'Job action ordering candidate'
    const date = today()
    const count = async(column:'name'|'category_id',value:string)=>
      (await first<{n:number}>(db,`SELECT COUNT(*) AS n FROM entries WHERE account_id=? AND ${column}=?`,account,value))!.n
    await db.batch(Array.from({length:26},(_,index)=>insertEntry(db,`!order-rule-${String(index).padStart(2,'0')}`,{
      accountId:account,date, name:candidate,amount:'47',currency:'VND',
    })))
    const rule = await saveRule(db,{name:'Queue editable definition',active:'1',effective_date:date,
      condition_0_0_field:'name',condition_0_0_operator:'=',condition_0_0_value:candidate,
      action_kind_0:'category',action_value_0_category:category,action_kind_1:'rename',action_value_1_rename:'Queued name'})
    const rename = actionsFor((await findRule(db,rule))!)[1]
    const changeName = (value:string)=>saveRule(db,{'rule[actions_attributes][0][id]':rename.id,'rule[actions_attributes][0][value]':value},rule)

    try {
      await runRule(background,rule)
      const job = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE kind='rule' AND ref=?",rule))!.id
      await changeName('Name at start')
      for(let step=0;step<100;step++) {
        await processJob(background,job)
        const queuedJob=await first<{cursor:string;payload:string}>(db,'SELECT cursor,payload FROM jobs WHERE id=?',job)
        const execution=JSON.parse(queuedJob!.payload) as {actionScopeReady?:boolean}
        if(execution.actionScopeReady===true&&queuedJob!.cursor==='') break
      }
      expect(await count('category_id',category)).toBe(0)
      await processJob(background,job)
      expect(await count('category_id',category)).toBe(20)
      expect(await count('name',candidate)).toBe(26)
      const started = (await first<{id:string;ref:string;cursor:string;payload:string;state:string}>(db,
        'SELECT id,ref,cursor,payload,state FROM jobs WHERE id=?',job))!
      expect(started.state).toBe('pending')
      const snapshot = JSON.parse(started.payload) as {version:number;actionIndex:number;rule:Rule}
      expect(snapshot).toMatchObject({version:1,actionIndex:0})
      expect(actionsFor(snapshot.rule)[1].value).toBe('Name at start')

      // A processor which no longer owns the running record cannot advance the cursor or mutate the remaining rows.
      expect(await ruleStep(background,{...started,lease:0})).toEqual([])
      expect(await count('category_id',category)).toBe(20)
      expect(await first(db,'SELECT cursor,payload,state FROM jobs WHERE id=?',job))
        .toEqual({cursor:started.cursor,payload:started.payload,state:'pending'})

      await changeName('Name after start')
      for (let step=0;step<100;step++) {
        if ((await first<{state:string}>(db,'SELECT state FROM jobs WHERE id=?',job))?.state==='complete') break
        await processJob(background,job)
        if (await count('name','Name at start')) expect(await count('category_id',category)).toBe(26)
      }
      expect(await first(db,'SELECT state FROM jobs WHERE id=?',job)).toEqual({state:'complete'})
      expect(await count('name','Name at start')).toBe(26)
      expect(await count('name','Queued name')).toBe(0)
      expect(await count('name','Name after start')).toBe(0)
    } finally {
      await db.batch([sql(db,'DELETE FROM jobs WHERE ref=?',rule),sql(db,'DELETE FROM rules WHERE id=?',rule),
        sql(db,'DELETE FROM accounts WHERE id=?',account),sql(db,'DELETE FROM categories WHERE id=?',category),touchLedger(db)])
    }
  })

  test('resumes legacy rule cursors without replay and skips a queued rule that was deleted', async () => {
    const db = env.DB
    const background = {...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    const account = await saveAccount(db,{name:'Legacy rule cursor account',type:'depository',currency:'VND'})
    const earlier = '!legacy-rule-a'
    const remaining = '!legacy-rule-b'
    const deletedEntry = '!legacy-rule-c'
    const candidate = 'Legacy rule checkpoint candidate'
    const date = today()
    for (const [id,name] of [[earlier,candidate],[remaining,candidate],[deletedEntry,'Deleted rule candidate']]) {
      await insertEntry(db,id,{accountId:account,date,name,amount:'45',currency:'VND'}).run()
    }
    const rule = await saveRule(db,{name:'Legacy cursor definition',effective_date:date,active:'1',
      condition_0_0_field:'name',condition_0_0_operator:'=',condition_0_0_value:candidate,
      action_kind_0:'rename',action_value_0_rename:'Legacy snapshot result'})
    const deletedRule = await saveRule(db,{name:'Rule to delete',active:'1',effective_date:date,
      condition_0_0_field:'name',condition_0_0_operator:'=',condition_0_0_value:'Deleted rule candidate',
      action_kind_0:'rename',action_value_0_rename:'Unexpected mutation'})
    const snapshot = (await findRule(db,rule))!
    const job = crypto.randomUUID()
    try {
      await sql(db,"INSERT INTO jobs(id,kind,ref,payload,cursor) VALUES (?,'rule',?,?,?)",job,rule,JSON.stringify({rule:snapshot}),earlier).run()
      await saveRule(db,{'rule[actions_attributes][0][id]':actionsFor(snapshot)[0].id,
        'rule[actions_attributes][0][value]':'New definition after legacy work'},rule)
      await processJob(background,job)
      expect(await first(db,'SELECT name FROM entries WHERE id=?',earlier)).toEqual({name:candidate})
      expect(await first(db,'SELECT name FROM entries WHERE id=?',remaining)).toEqual({name:'Legacy snapshot result'})

      await runRule(background,deletedRule)
      const pending = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE ref=? AND kind='rule'",deletedRule))!.id
      await sql(db,'DELETE FROM rules WHERE id=?',deletedRule).run()
      await processJob(background,pending)
      expect(await first(db,'SELECT state FROM jobs WHERE id=?',pending)).toEqual({state:'complete'})
      expect(await first(db,'SELECT name FROM entries WHERE id=?',deletedEntry)).toEqual({name:'Deleted rule candidate'})
    } finally {
      await db.batch([sql(db,'DELETE FROM jobs WHERE ref IN (?,?)',rule,deletedRule),sql(db,'DELETE FROM rules WHERE id IN (?,?)',rule,deletedRule),
        sql(db,'DELETE FROM accounts WHERE id=?',account),touchLedger(db)])
    }
  })

  test('rechecks rule conditions between ordered actions and does not turn rule changes into user locks', async () => {
    const accountId=await saveAccount(env.DB,{name:'Rule sequencing account',type:'depository',currency:'VND'})
    const firstCategory=await saveLabel(env.DB,'categories',{name:'Rule sequencing first category',classification:'expense'})
    const secondCategory=await saveLabel(env.DB,'categories',{name:'Rule sequencing second category',classification:'expense'})
    const entryId='rule-sequence-entry'
    await insertEntry(env.DB,entryId,{accountId,date:today(),name:'CAFÉ purchase',amount:'1200',currency:'VND'}).run()
    const background={...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    const apply=async(name:string,fields:Record<string,string>)=>{
      const ruleId=await saveRule(env.DB,{name,effective_date:today(),...fields})
      const rule=await first<{id:string;name:string;active:number;conditions:string;action:string;effective_date:string}>(env.DB,
        'SELECT * FROM rules WHERE id=?',ruleId)
      const jobId='rule-sequence:'+crypto.randomUUID()
      await sql(env.DB,"INSERT INTO jobs(id,kind,ref,payload) VALUES (?,'rule',?,?)",jobId,ruleId,JSON.stringify({rule,ignoreAttributeLocks:false})).run()
      for(let attempt=0;attempt<1000;attempt++) {
        const state=await first<{state:string}>(env.DB,'SELECT state FROM jobs WHERE id=?',jobId)
        if(state?.state==='complete'||state?.state==='failed') break
        await processJob(background,jobId)
      }
      expect(await first(env.DB,'SELECT state FROM jobs WHERE id=?',jobId)).toEqual({state:'complete'})
    }
    await apply('Rename before category',{
      condition_0_0_field:'name',condition_0_0_operator:'contains',condition_0_0_value:'café',
      action_kind_0:'rename',action_value_0_rename:'Renamed by first action',
      action_kind_1:'category',action_value_1_category:firstCategory,
    })
    expect(await first(env.DB,'SELECT name,category_id,name_locked,category_locked FROM entries WHERE id=?',entryId))
      .toEqual({name:'Renamed by first action',category_id:null,name_locked:0,category_locked:0})
    await apply('Case sensitive exact name',{
      condition_0_0_field:'name',condition_0_0_operator:'=',condition_0_0_value:'RENAMED BY FIRST ACTION',
      action_kind_0:'category',action_value_0_category:firstCategory,
    })
    expect(await first(env.DB,'SELECT category_id FROM entries WHERE id=?',entryId)).toEqual({category_id:null})
    await apply('Later rule can replace enrichment',{
      condition_0_0_field:'name',condition_0_0_operator:'=',condition_0_0_value:'Renamed by first action',
      action_kind_0:'category',action_value_0_category:secondCategory,
    })
    expect(await first(env.DB,'SELECT category_id,category_locked FROM entries WHERE id=?',entryId))
      .toEqual({category_id:secondCategory,category_locked:0})
  })

  test('offers the category rule prompt and honors dismissal settings', async () => {
    await sql(env.DB,'UPDATE users SET rule_prompts_disabled=0,rule_prompt_dismissed_at=NULL WHERE id=?','owner').run()
    const account=await first<{id:string}>(env.DB,"SELECT id FROM accounts WHERE name='Tiền mặt'")
    const category='prompt-category'
    await sql(env.DB,"INSERT INTO categories(id,name,classification) VALUES (?,'Prompt category','expense')",category).run()
    const created=await form('/transactions',{name:'Prompt candidate',account_id:account!.id,date:today(),amount:'7500',nature:'expense'},owner)
    const id=created.headers.get('location')!.split('/').pop()!
    const updated=await form('/transactions/'+id,{_method:'patch',category_id:category},owner)
    expect(updated.headers.get('location')).toContain('cta_category_id='+category)
    const newRule=await web(`/rules/new?resource_type=transaction&action_type=set_transaction_category&action_value=${category}`,owner)
    expect(newRule.status).toBe(200)
    expect(await newRule.text()).toContain(`value="${category}" selected`)
    expect((await form('/users/owner/rule_prompt_settings',{
      'user[rule_prompts_disabled]':'1','user[rule_prompt_dismissed_at]':new Date().toISOString(),
    },owner)).status).toBe(303)
    await sql(env.DB,"INSERT INTO categories(id,name,classification) VALUES (?,'Another category','expense')",'prompt-category-2').run()
    const hidden=await form('/transactions/'+id,{_method:'patch',category_id:'prompt-category-2'},owner)
    expect(hidden.headers.get('location')).not.toContain('cta_category_id')
  })

  test('publishes a 10,000-row import and rejects rows beyond the limit', async () => {
    const account = await first<{ id: string }>(env.DB, "SELECT id FROM accounts WHERE name='Tiền mặt'")
    const db = env.DB
    const background = { ...env, DB: db, JOBS: { send: async () => {} } as unknown as Bindings['JOBS'] }
    const id = await createDraft(db, 'owner', { kind: 'transactions', filename: 'large.csv', headers: ['date', 'name', 'amount'] })
    const day = today()
    for (let offset = 0; offset < 10000; offset += 50) {
      await appendDraft(db, id, {
        start: offset + 1, rows: Array.from({ length: 50 }, (_, index) => [day, 'Chi ' + (offset + index), '10']),
      })
    }
    await expect(appendDraft(db, id, { start: 10001, rows: [[day, 'Extra', '10']] })).rejects.toThrow('10000')
    await submitImport(background, id, { map_date: '0', map_name: '1', map_amount: '2', account_id: account!.id, date_format: '%Y-%m-%d' })
    const job = await first<{ id: string }>(db, "SELECT id FROM jobs WHERE ref=? AND kind='import'", id)
    for (let step = 0; step <= Math.ceil(10000 / 15); step++) await processJob(background, job!.id)
    expect(await first(db, 'SELECT status,processed FROM imports WHERE id=?', id)).toEqual({ status: 'complete', processed: 10000 })
    expect(await first(db, 'SELECT COUNT(*) AS count FROM ledger WHERE import_id=?', id)).toEqual({ count: 10000 })
  }, 60_000)

  test('queues and applies active family rules after an import publishes', async () => {
    const db=env.DB
    const account=await first<{id:string}>(db,"SELECT id FROM accounts WHERE name='Tiền mặt'")
    const family = (await first<{family_id:string}>(db,'SELECT family_id FROM family_preferences WHERE id=1'))!.family_id
    const priorRules=await rows<{id:string;active:number}>(db,'SELECT id,active FROM rules')
    await sql(db,'UPDATE rules SET active=0').run()
    const category=await saveLabel(db,'categories',{name:'Import auto category',classification:'expense'})
    const rule=await saveRule(db,{
      name:'Categorize imported target',active:'1',condition_0_0_field:'name',condition_0_0_operator:'contains',
      condition_0_0_value:'scheduled rule category target',action_kind_0:'category',action_value_0_category:category,
    })
    const importId=await createDraft(db,'owner',{kind:'transactions',filename:'rule-sync.csv',headers:['date','name','amount']})
    const background={...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
    let syncId:string|undefined
    try {
      await appendDraft(db,importId,{start:1,rows:[[today(),'scheduled rule category target','-31337']]})
      await submitImport(background,importId,{map_date:'0',map_name:'1',map_amount:'2',account_id:account!.id,date_format:'%Y-%m-%d'})
      const importJob=await first<{id:string}>(db,"SELECT id FROM jobs WHERE ref=? AND kind='import'",importId)
      for(let step=0;step<10;step++) {
        await processJob(background,importJob!.id)
        const state=await first<{state:string}>(db,'SELECT state FROM jobs WHERE id=?',importJob!.id)
        if(state?.state==='complete') break
      }
      expect(await first(db,'SELECT status FROM imports WHERE id=?',importId)).toEqual({status:'complete'})
      const household=await first<{id:string}>(db,`SELECT id FROM jobs WHERE sync_scope='family' AND sync_family_id=?
        AND state IN ('pending','running')`,family)
      expect(household?.id).toBeTruthy()
      syncId = household!.id
      await processJob(background,syncId)
      const sync=await first<{id:string;payload:string}>(db,"SELECT id,payload FROM jobs WHERE kind='rebuild' AND ref=? AND state='pending'",`refresh:${family}`)
      expect(JSON.parse(sync!.payload)).toEqual({kind:'rule_sync'})
      for(let step=0;step<10;step++) {
        await processJob(background,sync!.id)
        const state=await first<{state:string}>(db,'SELECT state FROM jobs WHERE id=?',sync!.id)
        if(state?.state==='complete') break
      }
      expect(await first(db,'SELECT state FROM jobs WHERE id=?',sync!.id)).toEqual({state:'complete'})
      const ruleJob=await first<{id:string}>(db,"SELECT id FROM jobs WHERE kind='rule' AND ref=?",rule)
      for(let step=0;step<1000;step++) {
        await processJob(background,ruleJob!.id)
        const state=await first<{state:string}>(db,'SELECT state FROM jobs WHERE id=?',ruleJob!.id)
        if(state?.state==='complete') break
      }
      expect(await first(db,'SELECT state FROM jobs WHERE id=?',ruleJob!.id)).toEqual({state:'complete'})
      expect(await first(db,"SELECT category_id,category_locked FROM entries WHERE import_id=? AND name='scheduled rule category target'",importId))
        .toEqual({category_id:category,category_locked:0})
    } finally {
      await db.batch([
        sql(db,'DELETE FROM jobs WHERE id=? OR sync_parent_id=? OR ref IN (?,?,?)',syncId??'',syncId??'',importId,rule,`refresh:${family}`),
        sql(db,'DELETE FROM imports WHERE id=?',importId),
        sql(db,'DELETE FROM rules WHERE id=?',rule),
        sql(db,'DELETE FROM categories WHERE id=?',category),
        ...priorRules.map(({id,active})=>sql(db,'UPDATE rules SET active=? WHERE id=?',active,id)),
        touchLedger(db),
      ])
    }
  },60_000)

})
