import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { redirect, render, form, returnPath, syncVisibility } from './application_controller'
import { queryEntries, firstAccountValuation, getAccount, type Account } from '../models/ledger'
import { enqueueSync, scheduleAccountDeletion } from '../jobs/application_job'
import { accountables } from '../models/account/accountable'
import { propertyAddress } from '../models/property'
import { accountTypeTitle, AccountTypePicker } from '../views/accounts/new'
import { first, InputError, sql, touchLedger } from '../models/application_record'
import { TurboFrame } from '../components/DS/buttonish'
import { chartSeries } from '../views/pages/dashboard'
import { Panel } from '../views/layouts/application'
import { ActivityFeed, activityFrameId } from '../components/UI/account/activity_feed'
import { periodKey } from '../models/period'
import type { AccountBalance, AccountChartView } from '../services/finance_compute'
import { PropertyOverview } from '../views/properties/tabs/_overview'
import { holdingsFrameId } from '../views/holdings/index'
import { LoanOverview } from '../views/loans/tabs/_overview'
import { VehicleOverview } from '../views/vehicles/tabs/_overview'
import { Sparkline } from '../views/shared/_sparkline'
import { cachedSparkline } from './concerns/sparkline_cache'
import { AccountChart } from '../components/UI/account/chart'
import { AccountPage } from '../components/UI/account_page'
import { accountPageId } from '../helpers/accounts_helper'
import { AccountHeader } from '../views/accounts/show/_header'
import { AccountsIndex } from '../views/accounts/index'

export const accountRoutes = new Hono<Environment>()

accountRoutes.get('/accounts/new', (c) => render(c, accountTypeTitle,
  <AccountTypePicker classification={c.req.query('classification')} returnTo={returnPath(c.req.query('return_to'))} />, 200, { frame: 'modal' }))
accountRoutes.post('/accounts/sync_all', async (c) => {
  await enqueueSync(c.env)
  return redirect(c, '/accounts', 'Syncing accounts...')
})
accountRoutes.on(['PATCH','POST'],'/accounts/:id/toggle_active', async (c) => {
  if (c.req.method==='POST' && (await form(c))._method!=='patch') return c.notFound()
  const db = c.env.DB
  const account = await getAccount(db,c.req.param('id'))
  if (account.status==='active' || account.status==='disabled') {
    await db.batch([
      sql(db,`UPDATE accounts SET active=(status='disabled'),status=CASE status WHEN 'active' THEN 'disabled' ELSE 'active' END,
        updated_at=? WHERE id=? AND deletion_status='active' AND status IN ('active','disabled')
        AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`,new Date().toISOString(),account.id),
      touchLedger(db),
    ])
  }
  return redirect(c, '/accounts')
})
accountRoutes.on(['DELETE','POST'],'/accounts/:id',async(c)=>{
  if (c.req.method==='POST' && (await form(c))._method!=='delete') return c.notFound()
  await scheduleAccountDeletion(c.env, c.req.param('id'))
  return redirect(c, '/accounts', 'Account scheduled for deletion')
})

accountRoutes.get('/accounts/:id/sparkline', async (c) => {
  const account = await getAccount(c.env.DB,c.req.param('id'))
  return cachedSparkline(c,`account:${account.id}`,async({locale})=>{
    const report = await c.env.COMPUTE.getByName('report').dashboard('last_30_days','last_30_days',account.id,'balance',account.deletion_status==='pending_deletion')
    return <Sparkline id={`sparkline_account_${account.id}`} chartId={`sparkline_chart_account_${account.id}`}
      series={chartSeries(report.trends,account.currency,account.classification==='liability'?'down':'up',locale)} />
  })
})

accountRoutes.get('/accounts',async(c)=>{
  const [accounts,syncing] = await Promise.all([
    c.env.COMPUTE.getByName('report').manualAccounts(),syncVisibility(c),
  ])
  return render(c,'Accounts',<AccountsIndex accounts={accounts} syncing={syncing} locale={c.get('user').family_locale} />)
})

accountRoutes.post('/accounts/:id/sync', async (c) => {
  const account = await getAccount(c.env.DB, c.req.param('id'))
  await enqueueSync(c.env,account.id)
  return redirect(c, `/accounts/${account.id}`)
})
accountRoutes.get('/accounts/:id', async (c) => {
  const account = await getAccount(c.env.DB, c.req.param('id'))
  const user = c.get('user')
  const locale = user.family_locale
  const accountReport = c.env.COMPUTE.getByName('report')
  const params = new URL(c.req.url).searchParams
  const search = params.get('q[search]') ?? ''
  const paging: Record<string, string> = {}
  for (const key of ['page', 'per_page']) {
    const value = params.get(key)
    if (value) paging[key] = value
  }
  const activity = (async () => {
    const history = await queryEntries(c.env.DB, { ...paging, search, account_id:account.id }, {}, true,
      { web:true, includeDisabled:true, defaultPerPage:10, lastPageOnOverflow:true,
        ...(account.deletion_status==='pending_deletion'?{pendingDeletionAccountId:account.id}:{}) })
    const dates = [...new Set(history.entries.map((entry) => entry.date))]
    const balances = await accountReport.accountActivityBalances(account.id, dates)
    return <ActivityFeed account={account} entries={history.entries} pagination={history.pagination} params={params} search={search} balances={balances} locale={locale} />
  })()
  if (c.req.header('Turbo-Frame') === activityFrameId(account.id)) return c.html(await activity)

  const view = c.req.query('chart_view') ?? 'balance'
  const validView:AccountChartView = ['balance','holdings_balance','cash_balance'].includes(view) ? view as AccountChartView : 'balance'
  const period = periodKey(c.req.query('period') ?? user.default_period)
  const [series, activityContent, valuation, syncing] = await Promise.all([
    accountReport.dashboard(period,'last_30_days',account.id,validView,account.deletion_status==='pending_deletion'), activity,
    ['loan','vehicle','property'].includes(account.type) ? firstAccountValuation(c.env.DB,account.id) : null,
    syncVisibility(c),
  ])
  const balance = series.accounts.find((item) => item.id === account.id)
  const displayBalance: AccountBalance = balance ?? {
    ...account, balance: account.opening_balance, cash: account.opening_balance,
    converted: account.opening_balance, pricesMissing: [], holdings: [],
  }
  const type = account.type
  const subtitle = type==='property' ? propertyAddress(JSON.parse(account.details ?? '{}')) : undefined
  const selectedTab = c.req.query('tab')
  const overview = type==='loan' ? <LoanOverview account={displayBalance} valuation={valuation} locale={locale} />
    : type==='vehicle' ? <VehicleOverview account={displayBalance} valuation={valuation} locale={locale} />
    : type==='property' ? <PropertyOverview account={displayBalance} valuation={valuation} locale={locale} /> : null
  const holdings = <TurboFrame id={holdingsFrameId(account.id)} source={`/holdings?account_id=${account.id}`} refresh="morph">
    <Panel><p class="text-sm text-secondary">Loading holdings…</p></Panel></TurboFrame>
  const kind = accountables.find((item)=>item.type===type)!
  const requestedFrame = c.req.header('Turbo-Frame')
  const legacyFrameId = requestedFrame===`account_${account.id}_container` ? requestedFrame : undefined
  const content = <AccountPage account={account} selectedTab={selectedTab} legacyFrameId={legacyFrameId}
    header={<AccountHeader account={account} subtitle={subtitle} editPath={`/${kind.path}/${account.id}/edit`} color={kind.color}
      syncing={syncing.accountIds.has(account.id)} />}
    chart={<AccountChart account={displayBalance} points={series.trends} view={validView} period={period} householdCurrency={series.currency} locale={locale} />}
    content={{activity:activityContent,holdings,overview}} />
  if (legacyFrameId || requestedFrame===accountPageId(account.id)) return c.html(content,200,{'Cache-Control':'no-store',Vary:'Turbo-Frame'})
  return render(c,account.name,content)
})
