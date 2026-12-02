import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { form, redirect, render, enqueueReport } from './application_controller'
import { accountTypes, pendingDeletionAccounts, queryEntries, getAccount, lockAccountAttributes, saveAccount, saveValuation, updateCurrentBalance, type Entry, type Account } from '../models/ledger'
import { scheduleAccountDeletion } from '../jobs/application_job'
import { accountDetailFields, accountDetailName, accountables } from '../models/account/accountable'
import { AccountForm, AccountMethodPicker, AccountTypePicker } from '../views/accounts/new'
import { familyToday, first, InputError, optional, required, rows, sql, touchLedger } from '../models/application_record'
import { Buttonish, Dialog, Icon, TurboFrame } from '../components/DS/buttonish'
import { formatMoney, decimal, Money } from '../../lib/money'
import { chartSeries } from '../views/pages/dashboard'
import { Empty, Field, Heading, Panel, Select } from '../views/layouts/application'
import { ActivityFeed, activityFrameId } from '../components/UI/account/activity_feed'
import { Tabs } from '../components/DS/tabs'
import { periods, periodKey, type PeriodKey } from '../models/period'
import { TrendChange } from '../views/shared/_trend_change'
import type { AccountBalance, AccountChartView, ChartPoint } from '../services/finance_compute'
import { PropertyAddressForm, PropertyBalanceForm, PropertyOverviewForm } from '../views/accounts/property'
import { holdingsFrameId } from '../views/holdings/index'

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

accountRoutes.get('/accounts/new', (c) => render(c, 'New account',
  <AccountTypePicker classification={c.req.query('classification')} returnTo={c.req.query('return_to')} />, 200, { frame: 'modal' }))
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

function sparkline(id: string, data: ReturnType<typeof chartSeries>) {
  return <TurboFrame id={id}><div class="w-10 h-4 ml-auto" data-controller="time-series-chart"
    data-time-series-chart-data-value={JSON.stringify(data)} data-time-series-chart-use-labels-value="false" data-time-series-chart-use-tooltip-value="false" /></TurboFrame>
}

accountRoutes.get('/accounts/:id/sparkline', async (c) => {
  const account = await getAccount(c.env.DB, c.req.param('id'))
  const report = await c.env.COMPUTE.getByName('report').dashboard('last_30_days', 'last_30_days', account.id)
  return c.html(sparkline('sparkline_account_' + account.id,
    chartSeries(report.trends, account.currency, account.classification === 'liability' ? 'down' : 'up')))
})

accountRoutes.get('/accountable_sparklines/:id', async (c) => {
  const type = c.req.param('id')
  const compute = c.env.COMPUTE.getByName('report')
  const [group, household] = await Promise.all([
    rows<Pick<Account, 'id' | 'classification'>>(c.env.DB, `SELECT id,classification FROM visible_accounts
      WHERE type=? AND status IN ('active','draft') AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`, type),
    first<{ currency: string }>(c.env.DB, 'SELECT currency FROM family_preferences WHERE id=1'),
  ])
  if (!group.length) return c.html(<TurboFrame id={type + '_sparkline'} />)
  const currency = household?.currency ?? 'VND'
  const favorableDirection = group[0].classification === 'liability' ? 'down' : 'up'
  const points = await compute.accountGroupTrend(group.map((account) => account.id), { currency, favorableDirection })
  return c.html(sparkline(type + '_sparkline', chartSeries(points, currency, favorableDirection)))
})

function accountDetails(type: EntryAccountType, input: Record<string, string | string[]>, previous: string = '{}') {
  const details = JSON.parse(previous) as Record<string, unknown>
  const locks=details.locked_attributes&&typeof details.locked_attributes==='object'&&!Array.isArray(details.locked_attributes)
    ? {...details.locked_attributes as Record<string,unknown>} : {}
  for (const field of accountDetailFields[type] ?? []) {
    const name = accountDetailName(field)
    if (Object.hasOwn(input,name)) {
      const value=optional(input[name],field.label)
      if(!field.address&&details[field.key]!==value) locks[field.key]=new Date().toISOString()
      details[field.key]=value
    }
  }
  details.locked_attributes=locks
  return JSON.stringify(details)
}
type EntryAccountType = typeof accountables[number]['type']

const returnPath = (value: string | string[] | undefined) => typeof value === 'string' && /^\/(?!\/)[^\\\r\n]*$/.test(value) ? value : undefined
for (const item of accountables) {
  const path = '/' + item.path
  accountRoutes.get(path + '/new', (c) => {
    const returnTo = returnPath(c.req.query('return_to'))
    const content = c.req.query('step') === 'method_select' ? <AccountMethodPicker item={item} returnTo={returnTo} /> :
      item.type === 'property' ? <PropertyOverviewForm returnTo={returnTo} /> : <AccountForm item={item} returnTo={returnTo} />
    return render(c, 'New ' + item.singular.toLowerCase(), content, 200, { frame: 'modal' })
  })
  accountRoutes.get(path + '/:id/edit', async (c) => {
    const account = await getAccount(c.env.DB, c.req.param('id'))
    if (account.type !== item.type) return c.notFound()
    if (item.type === 'property') return render(c, 'Edit ' + account.name, <PropertyOverviewForm account={account} />, 200, { frame: 'modal' })
    const [current] = await c.env.COMPUTE.getByName('report').accountsById([account.id])
    return render(c, 'Edit ' + account.name, <AccountForm item={item} account={account} balance={current?.balance} />, 200, { frame: 'modal' })
  })
  if (item.type === 'property') {
    accountRoutes.get('/properties/:id/balances', async (c) => {
      const account = await getAccount(c.env.DB, c.req.param('id'))
      if (account.type !== 'property') return c.notFound()
      const [current] = await c.env.COMPUTE.getByName('report').accountsById([account.id])
      return render(c, 'Property value', <PropertyBalanceForm account={account} balance={current?.balance ?? account.opening_balance} />, 200, { frame: 'modal' })
    })
    accountRoutes.on(['PATCH', 'PUT', 'POST'], '/properties/:id/update_balances', async (c) => {
      const account = await getAccount(c.env.DB, c.req.param('id'))
      if (account.type !== 'property') return c.notFound()
      const data = await form(c)
      const raw = data['account[balance]'] ?? data.balance
      const target = required(raw, 'Estimated market value', 40)
      const amount = decimal(target, 'Estimated market value')
      if (amount.isNegative()) throw new InputError('Estimated market value cannot be negative.')
      const [current] = await c.env.COMPUTE.getByName('report').accountsById([account.id])
      await updateCurrentBalance(c.env.DB, account.id, current?.balance ?? account.opening_balance, amount.toFixed())
      if (account.status !== 'active') return redirect(c, `/properties/${account.id}/address`)
      return render(c, 'Property value', <PropertyBalanceForm account={account} balance={amount.toFixed()} notice="Balance updated successfully." />, 200, { frame: 'modal' })
    })
    accountRoutes.get('/properties/:id/address', async (c) => {
      const account = await getAccount(c.env.DB, c.req.param('id'))
      if (account.type !== 'property') return c.notFound()
      return render(c, 'Property address', <PropertyAddressForm account={account} />, 200, { frame: 'modal' })
    })
    accountRoutes.on(['PATCH', 'PUT', 'POST'], '/properties/:id/update_address', async (c) => {
      const account = await getAccount(c.env.DB, c.req.param('id'))
      if (account.type !== 'property') return c.notFound()
      const data = await form(c)
      const details = JSON.parse(account.details ?? '{}') as Record<string, string | null>
      for (const key of ['line1', 'line2', 'locality', 'region', 'postal_code', 'country']) {
        const value = data[`property[address_attributes][${key}]`]
        if (typeof value === 'string') details[key] = optional(value, key)
      }
      const activate = account.status === 'draft'
      const timestamp=new Date().toISOString()
      await c.env.DB.batch([
        activate
          ? sql(c.env.DB, "UPDATE accounts SET details=?,active=1,status='active',updated_at=?,accountable_updated_at=? WHERE id=?",JSON.stringify(details),timestamp,timestamp,account.id)
          : sql(c.env.DB, 'UPDATE accounts SET details=?,accountable_updated_at=? WHERE id=?',JSON.stringify(details),timestamp,account.id),
        touchLedger(c.env.DB),
      ])
      return activate ? redirect(c, `/accounts/${account.id}`) :
        render(c, 'Property address', <PropertyAddressForm account={{ ...account, details: JSON.stringify(details) }} notice="Address updated successfully." />, 200, { frame: 'modal' })
    })
  }
  accountRoutes.post(path, async (c) => {
    const data = await form(c)
    const day = await familyToday(c.env.DB)
    const details = accountDetails(item.type,data)
    const metadata = JSON.parse(details) as { initial_balance?: string }
    if (item.type === 'property') {
      const subtype = required(data['account[subtype]'], 'Property type', 40)
      if (!['single_family_home','multi_family_home','condominium','townhouse','investment_property','second_home'].includes(subtype))
        throw new InputError('Select a valid property type.')
      const household = await first<{ currency: string }>(c.env.DB, 'SELECT currency FROM family_preferences WHERE id=1')
      const id = await saveAccount(c.env.DB, { name: data['account[name]'], type: 'property', currency: household?.currency ?? 'VND',
        opening_balance: '0', opening_date: day, active: '0' },undefined,{createOpeningAnchor:false,lockAttributes:true})
      await c.env.DB.batch([
        sql(c.env.DB, "UPDATE accounts SET subtype=?,details=?,status='draft',active=0 WHERE id=?", subtype, details, id),
        touchLedger(c.env.DB),
      ])
      await lockAccountAttributes(c.env.DB,id,['subtype'])
      return redirect(c, `/properties/${id}/balances`)
    }
    const currentBalance=decimal(data['account[balance]'] ?? metadata.initial_balance ?? '0').toFixed()
    const openingBalance=decimal(metadata.initial_balance ?? currentBalance).toFixed()
    const id = await saveAccount(c.env.DB, { type: item.type, name: data['account[name]'], currency: data['account[currency]'],
      opening_balance: openingBalance, opening_date: String(Number(day.slice(0,4)) - 2) + (day.endsWith('-02-29') ? '-02-28' : day.slice(4)) },undefined,{lockAttributes:true})
    const subtype=typeof data['account[subtype]']==='string'?data['account[subtype]']||null:null
    await c.env.DB.batch([
      sql(c.env.DB, 'UPDATE accounts SET subtype=?,details=? WHERE id=?',subtype,details,id),
      touchLedger(c.env.DB),
    ])
    if(subtype) await lockAccountAttributes(c.env.DB,id,['subtype'])
    if(item.type==='loan' && !new Money(currentBalance).eq(openingBalance))
      await saveValuation(c.env.DB,{account_id:id,date:day,amount:currentBalance})
    return redirect(c, returnPath(data['account[return_to]']) ?? '/accounts/' + id, item.singular + ' account created')
  })
  accountRoutes.on(['PUT', 'PATCH', 'POST'], path + '/:id', async (c) => {
    const account = await getAccount(c.env.DB, c.req.param('id'))
    if (account.type !== item.type) return c.notFound()
    const data = await form(c)
    const details = accountDetails(item.type,data,account.details)
    if (item.type === 'property') {
      const subtype = required(data['account[subtype]'] ?? account.subtype, 'Property type', 40)
      if (!['single_family_home','multi_family_home','condominium','townhouse','investment_property','second_home'].includes(subtype))
        throw new InputError('Select a valid property type.')
      const timestamp=new Date().toISOString()
      await c.env.DB.batch([
        sql(c.env.DB, 'UPDATE accounts SET name=?,subtype=?,details=?,updated_at=?,accountable_updated_at=? WHERE id=?', required(data['account[name]'] ?? account.name, 'Name', 120), subtype, details,timestamp,timestamp, account.id),
        touchLedger(c.env.DB),
      ])
      const locks=[]
      if(data['account[name]']!==undefined&&data['account[name]']!==account.name) locks.push('name')
      if(subtype!==account.subtype) locks.push('subtype')
      await lockAccountAttributes(c.env.DB,account.id,locks)
      return account.status === 'draft' ? redirect(c, `/properties/${account.id}/balances`) : redirect(c, `/accounts/${account.id}`)
    }
    const amount = typeof data['account[balance]'] === 'string' ? decimal(data['account[balance]']).toFixed() : null
    if (amount !== null) {
      const [calculated] = await c.env.COMPUTE.getByName('report').accountsById([account.id])
      const current = calculated?.balance ?? account.opening_balance
      if (new Money(current).eq(amount) === false) {
        await updateCurrentBalance(c.env.DB,account.id,current,amount)
      }
    }
    await saveAccount(c.env.DB, { name: data['account[name]'] }, account.id,{lockAttributes:true})
    const subtype: string|null=typeof data['account[subtype]']==='string'?data['account[subtype]']||null:account.subtype??null
    const accountableTimestamp=new Date().toISOString()
    await c.env.DB.batch([
      sql(c.env.DB, 'UPDATE accounts SET subtype=?,details=?,accountable_updated_at=? WHERE id=?',subtype,details,accountableTimestamp, account.id),
      touchLedger(c.env.DB),
    ])
    if(subtype!==account.subtype&&subtype) await lockAccountAttributes(c.env.DB,account.id,['subtype'])
    return redirect(c, '/accounts/' + account.id, item.singular + ' account updated')
  })
}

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
  const [series, activityContent] = await Promise.all([accountReport.dashboard(period,'last_30_days',account.id,validView), activity])
  const balance = series.accounts.find((item) => item.id === account.id)
  const displayBalance: AccountBalance = balance ?? {
    ...account, balance: account.opening_balance, cash: account.opening_balance,
    converted: account.opening_balance, pricesMissing: [], holdings: [],
  }
  const type = account.type
  const data = JSON.parse(account.details ?? '{}') as Record<string,string>
  const subtitle = type === 'property' ? [data.line1,data.locality,data.region,data.postal_code,data.country].filter(Boolean).join(', ') : undefined
  const selectedTab = c.req.query('tab')
  const tabs = type === 'investment' ? ['activity','holdings'] : ['property','vehicle','loan'].includes(type) ? ['activity','overview'] : ['activity']
  const overview = <AccountOverview account={displayBalance} details={data} />
  const holdings = <TurboFrame id={holdingsFrameId(account.id)} source={`/holdings?account_id=${account.id}`}>
    <Panel><p class="text-sm text-secondary">Loading holdings…</p></Panel></TurboFrame>
  const tabContent: Record<string, import('hono/jsx').Child> = { activity:activityContent, holdings, overview }
  return render(c, account.name, <div class="space-y-4 pb-32" id={`account_${account.id}_container`}>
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
  </div>)
})

function AccountOverview({ account, details }: { account: AccountBalance; details: Record<string,string> }) {
  const type=account.type
  const title=type==='property' ? 'Market value' : type==='vehicle' ? 'Current price' : type==='loan' ? 'Remaining principal' : 'Account details'
  const first=type==='property' ? ['purchase_price','Purchase price',details.purchase_price] : type==='vehicle' ? ['purchase_price','Purchase price',details.purchase_price] : ['original_balance','Original principal',details.initial_balance]
  const fields=type==='property' ? [['year_built','Year built'],['area_value','Living area'],['area_unit','Area unit']] : type==='vehicle' ? [['make','Make/model'],['year','Year'],['mileage_value','Mileage'],['mileage_unit','Mileage unit']] : type==='loan' ? [['interest_rate','Interest rate'],['term_months','Term'],['rate_type','Type']] : []
  return <div class="grid grid-cols-1 md:grid-cols-3 gap-2">{[[title,formatMoney(account.balance,account.currency)],[first[1],first[2] ?? 'Unknown'],...fields.map(([key,label])=>[label,details[key]||'Unknown'])].map(([label,value]) =>
    <Panel title={label}><p>{value}</p></Panel>)}
    <div class="col-span-full flex justify-center py-8"><Buttonish href={`/${accountables.find((entry) => entry.type===type)?.path}/${account.id}/edit`} variant="ghost" frame="modal">Edit account details</Buttonish></div>
  </div>
}

