import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { redirect, render, enqueueReport, returnPath } from './application_controller'
import { accountTypes, pendingDeletionAccounts, queryEntries, firstAccountValuation, getAccount, type Account } from '../models/ledger'
import { scheduleAccountDeletion } from '../jobs/application_job'
import { accountables } from '../models/account/accountable'
import { propertyAddress } from '../models/property'
import { accountTypeTitle, AccountTypePicker } from '../views/accounts/new'
import { first, InputError, required, rows, sql, touchLedger } from '../models/application_record'
import { Buttonish, Dialog, Icon, TurboFrame } from '../components/DS/buttonish'
import { formatMoney, Money } from '../../lib/money'
import { chartSeries } from '../views/pages/dashboard'
import { Empty, Field, Heading, Panel, Select } from '../views/layouts/application'
import { ActivityFeed, activityFrameId } from '../components/UI/account/activity_feed'
import { Tabs } from '../components/DS/tabs'
import { periods, periodKey, type PeriodKey } from '../models/period'
import { TrendChange } from '../views/shared/_trend_change'
import type { AccountBalance, AccountChartView, ChartPoint } from '../services/finance_compute'
import { PropertyOverview } from '../views/properties/tabs/_overview'
import { holdingsFrameId } from '../views/holdings/index'
import { LoanOverview } from '../views/loans/tabs/_overview'
import { VehicleOverview } from '../views/vehicles/tabs/_overview'
import { Sparkline } from '../views/shared/_sparkline'
import { cachedSparkline } from './concerns/sparkline_cache'

function AccountChart({ account, points, view, period, householdCurrency }: {
  account: AccountBalance; points: ChartPoint[]; view: string; period: PeriodKey; householdCurrency: string
}) {
  const investment = account.type === 'investment'
  const investmentValue = investment || account.type === 'crypto'
  const detailLabels: Record<string, string> = {
    balance: investmentValue ? 'Total account value' : ['property','vehicle'].includes(account.type) ? `Estimated ${account.type} value` : account.type === 'loan' ? 'Remaining principal balance' : ['credit_card','other_liability'].includes(account.type) ? 'Debt balance' : 'Balance',
    holdings_balance: 'Holdings value', cash_balance: 'Cash value',
  }
  const actual = view === 'cash_balance' ? account.cash : view === 'holdings_balance'
    ? new Money(account.balance).minus(account.cash).toFixed() : account.balance
  const compared = account.currency !== householdCurrency ? formatMoney(account.converted ?? account.balance, householdCurrency) : undefined
  const series = chartSeries(points, account.currency, account.classification === 'liability' ? 'down' : 'up')
  return <section class="bg-container shadow-border-xs rounded-xl space-y-2" id={`account_${account.id}_chart`}>
    <div class="flex justify-between flex-col-reverse lg:flex-row gap-2 px-4 pt-4 mb-2">
        <div class="space-y-2 w-full"><p class="text-sm font-medium text-secondary">{detailLabels[investmentValue ? view : 'balance'] ?? detailLabels.balance}</p>
        <div class="flex flex-row gap-2 items-baseline"><p class="text-primary text-3xl font-medium truncate">{formatMoney(actual,account.currency)}</p>
          {compared && <p class="text-sm font-medium text-secondary">{compared}</p>}</div>
        {account.pricesMissing.length > 0 && <p class="text-sm text-secondary">Some investment prices are unavailable.</p>}
      </div>
      <form action={`/accounts/${account.id}`} method="get" data-controller="auto-submit-form" class="flex items-center gap-2">
        {investment && <Select label="Chart view" name="chart_view" selected={view} data-auto-submit-form-target="auto" options={[
          {value:'balance',label:'Total value'},{value:'holdings_balance',label:'Holdings'},{value:'cash_balance',label:'Cash'}]} />}
        <Select label="Period" name="period" selected={period} data-auto-submit-form-target="auto"
          options={Object.entries(periods).map(([value, [label]]) => ({ value, label }))} />
      </form>
    </div>
    <TurboFrame id={`account_${account.id}_chart_details`}>
      <div class="px-4"><TrendChange trend={series.trend} comparison={periods[period][1]} /></div>
      <div class="h-64 pb-4">{points.length ? <div id="lineChart" class="w-full h-full" data-controller="time-series-chart"
        data-time-series-chart-data-value={JSON.stringify(series)} /> :
        <div class="w-full h-full flex items-center justify-center"><p class="text-secondary text-sm">No data available</p></div>}</div>
    </TurboFrame>
  </section>
}

export const accountRoutes = new Hono<Environment>()

const accountDeleteConfirm = JSON.stringify({
  title: 'Delete Account?',
  body: 'Are you sure you want to delete account? This is not reversible.',
  confirmText: 'Delete Account',
  variant: 'destructive',
})

accountRoutes.get('/accounts/new', (c) => render(c, accountTypeTitle,
  <AccountTypePicker classification={c.req.query('classification')} returnTo={returnPath(c.req.query('return_to'))} />, 200, { frame: 'modal' }))
accountRoutes.post('/accounts/sync_all', async (c) => {
  await enqueueReport(c)
  return redirect(c, '/accounts', 'Accounts are syncing.')
})
accountRoutes.patch('/accounts/:id/toggle_active', async (c) => {
  const account = await getAccount(c.env.DB, c.req.param('id'))
  const status=account.status==='active'?'disabled':account.status==='disabled'?'active':account.status
  const active=Number(status==='active')
  await c.env.DB.batch([sql(c.env.DB, 'UPDATE accounts SET active=?,status=?,updated_at=? WHERE id=?', active,status,new Date().toISOString(),account.id), touchLedger(c.env.DB)])
  return redirect(c, '/accounts')
})
accountRoutes.delete('/accounts/:id', async (c) => {
  await scheduleAccountDeletion(c.env, c.req.param('id'))
  return redirect(c, '/accounts', 'Account scheduled for deletion')
})

accountRoutes.get('/accounts/:id/sparkline', async (c) => {
  const account = await first<Pick<Account,'id'|'currency'|'classification'>>(c.env.DB,`SELECT id,currency,classification
    FROM visible_accounts WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`,c.req.param('id'))
  if (!account) throw new InputError('Account not found.',404)
  return cachedSparkline(c,`account:${account.id}`,async()=>{
    const report = await c.env.COMPUTE.getByName('report').dashboard('last_30_days','last_30_days',account.id)
    return <Sparkline id={`sparkline_account_${account.id}`} chartId={`sparkline_chart_account_${account.id}`}
      series={chartSeries(report.trends,account.currency,account.classification==='liability'?'down':'up')} />
  })
})

accountRoutes.get('/accounts', async (c) => {
  const [{ accounts:visible }, pending, disabled] = await Promise.all([
    c.env.COMPUTE.getByName('report').report(), pendingDeletionAccounts(c.env.DB),
    rows<Account>(c.env.DB,"SELECT * FROM visible_accounts WHERE status='disabled' ORDER BY name COLLATE NOCASE"),
  ])
  const disabledBalances=await c.env.COMPUTE.getByName('report').accountsById(disabled.map((account)=>account.id))
  const accounts=[...visible,...disabledBalances]
  const kinds = [...accountables].sort((a,b) => a.group.localeCompare(b.group))
  const hasAccounts = accounts.length > 0 || pending.length > 0
  return render(c, 'Accounts', <>
    <header class="flex justify-between items-center text-primary font-medium"><h1 class="text-xl">Accounts</h1><div class="flex items-center gap-5"><div class="flex items-center gap-2">
      <form method="post" action="/accounts/sync_all"><Buttonish type="submit" variant="icon" icon="refresh-cw" label="Refresh accounts" /></form>
      <Buttonish href="/accounts/new?return_to=/accounts" icon="plus" frame="modal">New account</Buttonish>
    </div></div></header>
    {hasAccounts ? <details open class="group bg-container p-4 shadow-border-xs rounded-xl">
      <summary class="flex items-center gap-2 focus-visible:outline-hidden"><Icon name="chevron-right" />
        <span class="flex items-center justify-center h-8 w-8 rounded-full bg-black/5"><Icon name="wallet" /></span>
        <span class="mr-auto text-sm font-medium text-primary">Other accounts</span></summary>
      <div class="space-y-4 mt-4">{kinds.flatMap((kind) => {
        const group = accounts.filter((account) => account.type === kind.type).sort((a,b) => a.name.localeCompare(b.name))
        const pendingGroup = pending.filter((account) => account.type === kind.type).sort((a,b) => a.name.localeCompare(b.name))
        const items = [
          ...group.map((account) => ({ account, pending: false as const })),
          ...pendingGroup.map((account) => ({ account, pending: true as const })),
        ].sort((a,b) => a.account.name.localeCompare(b.account.name))
        if (!items.length) return []
        const totals = new Map<string, AccountBalance[]>()
        for (const account of group) totals.set(account.currency, [...totals.get(account.currency) ?? [], account])
        return [<div class="bg-container-inset p-1 rounded-xl">
          <div class="flex items-center px-4 py-2 text-xs font-medium text-secondary"><p>{kind.group}</p><span class="text-subdued mx-2">·</span><p>{items.length}</p>
            <p class="ml-auto">{[...totals].map(([code, list]) => formatMoney(list.reduce((sum,account)=>sum.plus(account.balance),new Money(0)),code)).join(' | ')}</p></div>
          <div class="bg-container rounded-lg shadow-border-xs">{items.map((item,index) => <>
            {item.pending ? <div class="flex items-center gap-2 px-3 py-2 rounded-lg" title={item.account.name}>
              <div class="flex items-center justify-center shrink-0 w-6 h-6 rounded-full bg-container-inset" style={'color:'+kind.color}><Icon name="wallet" size="sm" color="current" /></div>
              <div class="min-w-0 grow"><p class="text-sm text-primary font-medium truncate">{item.account.name}</p>
                <p class="text-sm text-red-500 animate-pulse">(deletion in progress...)</p></div>
            </div> : <a href={'/accounts/'+item.account.id} class="block flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-surface-hover" title={item.account.name}>
              <div class="flex items-center justify-center shrink-0 w-6 h-6 rounded-full bg-container-inset" style={'color:'+kind.color}><Icon name="wallet" size="sm" color="current" /></div>
              <div class="min-w-0 grow"><p class="text-sm text-primary font-medium truncate">{item.account.name}</p>
                <p class="text-sm text-secondary truncate">{item.account.subtype ?? accountTypes[item.account.type]}</p></div>
              <div class="ml-auto text-right grow h-10"><p class="text-sm font-medium text-primary whitespace-nowrap">{formatMoney(item.account.balance,item.account.currency)}</p>
                <TurboFrame id={'sparkline_account_'+item.account.id} source={'/accounts/'+item.account.id+'/sparkline'} loading="lazy"><div class="h-4 w-8 ml-auto" /></TurboFrame></div>
            </a>}{index < items.length-1 && <hr class="border-tertiary mx-4" />}</>)}</div>
        </div>]
      })}</div>
    </details> : <div class="flex justify-center items-center h-[800px] text-sm"><div class="text-center flex flex-col items-center max-w-[300px]">
      <p class="text-primary mb-1 font-medium">No accounts yet</p><p class="text-secondary mb-4">Add your first accounts to start tracking your finances.</p>
      <Buttonish href="/accounts/new" frame="modal">New account</Buttonish></div></div>}
  </>)
})

accountRoutes.post('/accounts/:id/sync', async (c) => {
  await getAccount(c.env.DB, c.req.param('id'))
  await enqueueReport(c)
  return redirect(c, `/accounts/${c.req.param('id')}`, 'Account is syncing.')
})
accountRoutes.get('/accounts/:id', async (c) => {
  const account = await getAccount(c.env.DB, c.req.param('id'))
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
      { web:true, includeDisabled:true, defaultPerPage:10, lastPageOnOverflow:true })
    const dates = [...new Set(history.entries.map((entry) => entry.date))]
    const balances = await accountReport.accountActivityBalances(account.id, dates)
    return <ActivityFeed account={account} entries={history.entries} pagination={history.pagination} params={params} search={search} balances={balances} />
  })()
  if (c.req.header('Turbo-Frame') === activityFrameId(account.id)) return c.html(await activity)

  const view = c.req.query('chart_view') ?? 'balance'
  const validView:AccountChartView = ['balance','holdings_balance','cash_balance'].includes(view) ? view as AccountChartView : 'balance'
  const period = periodKey(c.req.query('period') ?? 'last_30_days')
  const [series, activityContent, valuation] = await Promise.all([
    accountReport.dashboard(period,'last_30_days',account.id,validView), activity,
    ['loan','vehicle','property'].includes(account.type) ? firstAccountValuation(c.env.DB,account.id) : null,
  ])
  const balance = series.accounts.find((item) => item.id === account.id)
  const displayBalance: AccountBalance = balance ?? {
    ...account, balance: account.opening_balance, cash: account.opening_balance,
    converted: account.opening_balance, pricesMissing: [], holdings: [],
  }
  const type = account.type
  const subtitle = type==='property' ? propertyAddress(JSON.parse(account.details ?? '{}')) : undefined
  const selectedTab = c.req.query('tab')
  const tabs = type === 'investment' ? ['activity','holdings'] : ['property','vehicle','loan'].includes(type) ? ['activity','overview'] : ['activity']
  const overview = type==='loan' ? <LoanOverview account={displayBalance} valuation={valuation} />
    : type==='vehicle' ? <VehicleOverview account={displayBalance} valuation={valuation} />
    : type==='property' ? <PropertyOverview account={displayBalance} valuation={valuation} /> : null
  const holdings = <TurboFrame id={holdingsFrameId(account.id)} source={`/holdings?account_id=${account.id}`}>
    <Panel><p class="text-sm text-secondary">Loading holdings…</p></Panel></TurboFrame>
  const tabContent: Record<string, import('hono/jsx').Child> = { activity:activityContent, holdings, overview }
  const pageId = `account_${account.id}_container`
  const content = <div class="space-y-4 pb-32" id={pageId}>
    <header class="space-y-4"><div class="flex items-center gap-4"><div class="flex items-center gap-3 overflow-hidden">
      <div class="flex h-9 w-9 items-center justify-center rounded-full bg-container-inset text-secondary"><Icon name={accountables.find((item) => item.type === type)?.type === 'depository' ? 'wallet' : 'layers'} /></div>
      <div class="truncate"><h2 class="font-medium text-xl truncate">{account.name}</h2>{subtitle && <p class="text-sm text-secondary">{subtitle}</p>}</div>
    </div><div class="flex items-center gap-1 ml-auto">
      <form method="post" action={`/accounts/${account.id}/sync`}><Buttonish type="submit" icon="refresh-cw" variant="icon" label="Sync account" /></form>
      <details class="relative"><summary aria-label="Account menu" class="inline-flex h-9 w-9 cursor-pointer list-none items-center justify-center rounded-lg hover:bg-gray-100 focus-visible:outline-hidden theme-dark:hover:bg-gray-700">
        <Icon name="ellipsis" />
      </summary><div class="absolute right-0 z-20 w-48 rounded-xl bg-container shadow-border-xs p-1">
        <a class="block rounded-lg px-3 py-2 text-sm hover:bg-container-hover" href={`/${accountables.find((item) => item.type === type)?.path}/${account.id}/edit`} data-turbo-frame="modal">Edit account</a>
        {account.status!=='draft' && <a class="block rounded-lg px-3 py-2 text-sm hover:bg-container-hover" href={`/accounts/${account.id}/toggle_active`} data-turbo-method="patch">{account.status==='active'?'Disable':'Enable'} account</a>}
        <a class="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-red-600 hover:bg-container-hover" href={`/accounts/${account.id}`}
          data-turbo-method="delete" data-turbo-confirm={accountDeleteConfirm} data-turbo-frame="_top">
          <Icon name="trash-2" size="sm" />Delete account
        </a>
      </div></details>
    </div></div></header>
    <AccountChart account={displayBalance} points={series.trends} view={validView} period={period} householdCurrency={series.currency} />
    <section class="min-h-[800px]" data-testid="account-details">
      {tabs.length > 1 ? <Tabs active={tabs.includes(selectedTab ?? '') ? selectedTab! : tabs[0]} urlParamKey="tab"
        tabs={tabs.map((tab) => ({ id:tab, name:tab[0].toUpperCase()+tab.slice(1), content:tabContent[tab] }))} /> : activityContent}
    </section>
  </div>
  if (c.req.header('Turbo-Frame') === pageId) return c.html(content,200,{'Cache-Control':'no-store',Vary:'Turbo-Frame'})
  return render(c,account.name,content)
})
