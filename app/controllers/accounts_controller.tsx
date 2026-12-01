import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { form, redirect, render, enqueueReport } from './application_controller'
import { accountTypes, pendingDeletionAccounts, queryEntries, getAccount, saveAccount, updateCurrentBalance, type Entry, type Account } from '../models/ledger'
import { scheduleAccountDeletion } from '../jobs/application_job'
import { accountDetailFields, accountDetailName, accountables } from '../models/account/accountable'
import { AccountForm, AccountMethodPicker, AccountTypePicker } from '../views/accounts/new'
import { first, InputError, optional, required, sql, today, touchLedger } from '../models/application_record'
import { Buttonish, Dialog, Icon, TurboFrame } from '../components/DS/buttonish'
import { formatMoney, decimal, Money } from '../../lib/money'
import { chartSeries, type ChartPoint } from '../views/pages/dashboard'
import { AccountFields, Empty, Field, Heading, Panel, Select } from '../views/layouts/application'
import { Pagination, TransactionsTable } from '../views/transactions/_table'
import { Tabs } from '../components/DS/tabs'
import type { AccountBalance } from '../services/finance_compute'
import { PropertyAddressForm, PropertyBalanceForm, PropertyOverviewForm } from '../views/accounts/property'

function AccountChart({ account, points, view, period }: {
  account: AccountBalance; points: ChartPoint[]; view: string; period: string
}) {
  const investment = account.type === 'investment'
  const detailLabels: Record<string, string> = {
    balance: investment ? 'Total account value' : ['property','vehicle'].includes(account.type) ? `Estimated ${account.type} value` : account.type === 'loan' ? 'Remaining principal balance' : ['credit_card','other_liability'].includes(account.type) ? 'Debt balance' : 'Balance',
    holdings_balance: 'Holdings value', cash_balance: 'Cash value',
  }
  const actual = view === 'cash_balance' ? account.cash : account.balance
  const compared = account.currency !== 'VND' ? formatMoney(account.converted ?? actual, 'VND') : undefined
  return <section class="bg-container shadow-border-xs rounded-xl space-y-2" id={`account_${account.id}_chart`}>
    <div class="flex justify-between flex-col-reverse lg:flex-row gap-2 px-4 pt-4 mb-2">
      <div class="space-y-2 w-full"><p class="text-sm font-medium text-secondary">{detailLabels[view] ?? detailLabels.balance}</p>
        <div class="flex flex-row gap-2 items-baseline"><p class="text-primary text-3xl font-medium truncate">{formatMoney(actual,account.currency)}</p>
          {compared && <p class="text-sm font-medium text-secondary">{compared}</p>}</div>
        {account.pricesMissing.length > 0 && <p class="text-sm text-secondary">Some investment prices are unavailable.</p>}
      </div>
      <form action={`/accounts/${account.id}`} method="get" data-controller="auto-submit-form" class="flex items-center gap-2">
        {investment && <Select label="Chart view" name="chart_view" selected={view} options={[
          {value:'balance',label:'Total value'},{value:'holdings_balance',label:'Holdings'},{value:'cash_balance',label:'Cash'}]} />}
        <Select label="Period" name="period" selected={period} options={[
          ['last_day','1D'],['current_week','WTD'],['last_7_days','7D'],['current_month','MTD'],['last_30_days','30D'],
          ['last_90_days','90D'],['current_year','YTD'],['last_365_days','365D'],['last_5_years','5Y']].map(([value,label])=>({value,label}))} />
      </form>
    </div>
    <TurboFrame id={`account_${account.id}_chart_details`}>
      <div class="px-4"><p class="text-sm text-secondary">{points.length > 1 ? `${formatMoney(new Money(points.at(-1)!.value).minus(points[0].value),account.currency)} · vs. selected period` : ''}</p></div>
      <div class="h-64 pb-4">{points.length ? <div id="lineChart" class="w-full h-full" data-controller="time-series-chart"
        data-time-series-chart-data-value={JSON.stringify(chartSeries(points,account.currency))} /> :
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
accountRoutes.get('/accounts/sync_all', async (c) => c.notFound())
accountRoutes.patch('/accounts/:id/toggle_active', async (c) => {
  const account = await getAccount(c.env.DB, c.req.param('id'))
  const enable = account.status !== 'active'
  await c.env.DB.batch([sql(c.env.DB, 'UPDATE accounts SET active=?,status=? WHERE id=?', Number(enable), enable ? 'active' : 'disabled', account.id), touchLedger(c.env.DB)])
  return redirect(c, '/accounts/' + account.id)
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
  return c.html(sparkline('sparkline_account_' + account.id, chartSeries(report.trends, account.currency)))
})

accountRoutes.get('/accountable_sparklines/:id', async (c) => {
  const type = c.req.param('id')
  const data = await c.env.COMPUTE.getByName('report').report()
  const group = data.accounts.filter((account) => account.type === type && account.active)
  if (!group.length) return c.html(<TurboFrame id={type + '_sparkline'} />)
  const charts = await Promise.all(group.map((account) =>
    c.env.COMPUTE.getByName('report').dashboard('last_30_days', 'last_30_days', account.id)))
  const points = data.trends.map((point, index) => ({ date: point.date,
    value: charts.reduce((sum, report) => sum + Number(report.trends[index]?.value ?? 0), 0).toString() }))
  return c.html(sparkline(type + '_sparkline', chartSeries(points)))
})

function accountDetails(type: EntryAccountType, input: Record<string, string | string[]>, previous: string = '{}') {
  const details = JSON.parse(previous) as Record<string, string | null>
  for (const field of accountDetailFields[type] ?? []) {
    const name = accountDetailName(field)
    if (Object.hasOwn(input,name)) details[field.key] = optional(input[name], field.label)
  }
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
    const balance = (await c.env.COMPUTE.getByName('report').report()).accounts.find(({ id }) => id === account.id)?.balance
    return render(c, 'Edit ' + account.name, <AccountForm item={item} account={account} balance={balance} />, 200, { frame: 'modal' })
  })
  if (item.type === 'property') {
    accountRoutes.get('/properties/:id/balances', async (c) => {
      const account = await getAccount(c.env.DB, c.req.param('id'))
      if (account.type !== 'property') return c.notFound()
      const balance = (await c.env.COMPUTE.getByName('report').report()).accounts.find(({ id }) => id === account.id)?.balance
      return render(c, 'Property value', <PropertyBalanceForm account={account} balance={balance ?? account.opening_balance} />, 200, { frame: 'modal' })
    })
    accountRoutes.on(['PATCH', 'PUT', 'POST'], '/properties/:id/update_balances', async (c) => {
      const account = await getAccount(c.env.DB, c.req.param('id'))
      if (account.type !== 'property') return c.notFound()
      const data = await form(c)
      const raw = data['account[balance]'] ?? data.balance
      const target = required(raw, 'Estimated market value', 40)
      const amount = decimal(target, 'Estimated market value')
      if (amount.isNegative()) throw new InputError('Estimated market value cannot be negative.')
      const current = (await c.env.COMPUTE.getByName('report').report()).accounts.find(({ id }) => id === account.id)?.balance ?? account.opening_balance
      await updateCurrentBalance(c.env.DB, account.id, current, amount.toFixed())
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
      await c.env.DB.batch([
        sql(c.env.DB, 'UPDATE accounts SET details=?,active=?,status=? WHERE id=?', JSON.stringify(details),
          activate ? 1 : account.active, activate ? 'active' : account.status, account.id),
        touchLedger(c.env.DB),
      ])
      return activate ? redirect(c, `/accounts/${account.id}`) :
        render(c, 'Property address', <PropertyAddressForm account={{ ...account, details: JSON.stringify(details) }} notice="Address updated successfully." />, 200, { frame: 'modal' })
    })
  }
  accountRoutes.post(path, async (c) => {
    const data = await form(c)
    const day = today()
    const details = accountDetails(item.type,data)
    const metadata = JSON.parse(details) as { initial_balance?: string }
    if (item.type === 'property') {
      const subtype = required(data['account[subtype]'], 'Property type', 40)
      if (!['single_family_home','multi_family_home','condominium','townhouse','investment_property','second_home'].includes(subtype))
        throw new InputError('Select a valid property type.')
      const household = await first<{ currency: string }>(c.env.DB, 'SELECT currency FROM family_preferences WHERE id=1')
      const id = await saveAccount(c.env.DB, { name: data['account[name]'], type: 'property', currency: household?.currency ?? 'VND',
        opening_balance: '0', opening_date: '1900-01-01', active: '0' })
      await c.env.DB.batch([
        sql(c.env.DB, "UPDATE accounts SET subtype=?,details=?,status='draft',active=0 WHERE id=?", subtype, details, id),
        touchLedger(c.env.DB),
      ])
      return redirect(c, `/properties/${id}/balances`)
    }
    const id = await saveAccount(c.env.DB, { type: item.type, name: data['account[name]'], currency: data['account[currency]'],
      opening_balance: metadata.initial_balance ?? data['account[balance]'], opening_date: String(Number(day.slice(0,4)) - 2) + (day.endsWith('-02-29') ? '-02-28' : day.slice(4)) })
    await c.env.DB.batch([
      sql(c.env.DB, 'UPDATE accounts SET subtype=?,details=? WHERE id=?',
        typeof data['account[subtype]'] === 'string' ? data['account[subtype]'] || null : null, details, id),
      touchLedger(c.env.DB),
    ])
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
      await c.env.DB.batch([
        sql(c.env.DB, 'UPDATE accounts SET name=?,subtype=?,details=? WHERE id=?', required(data['account[name]'] ?? account.name, 'Name', 120), subtype, details, account.id),
        touchLedger(c.env.DB),
      ])
      return account.status === 'draft' ? redirect(c, `/properties/${account.id}/balances`) : redirect(c, `/accounts/${account.id}`)
    }
    const amount = typeof data['account[balance]'] === 'string' ? decimal(data['account[balance]']).toFixed() : null
    if (amount !== null) {
      const current = (await c.env.COMPUTE.getByName('report').report()).accounts.find(({ id }) => id === account.id)?.balance ?? account.opening_balance
      if (new Money(current).eq(amount) === false) {
        await updateCurrentBalance(c.env.DB,account.id,current,amount)
      }
    }
    await saveAccount(c.env.DB, { name: data['account[name]'] }, account.id)
    await c.env.DB.batch([
      sql(c.env.DB, 'UPDATE accounts SET subtype=?,details=? WHERE id=?',
        typeof data['account[subtype]'] === 'string' ? data['account[subtype]'] || null : null, details, account.id),
      touchLedger(c.env.DB),
    ])
    return redirect(c, '/accounts/' + account.id, item.singular + ' account updated')
  })
}

accountRoutes.get('/accounts/empty', (c) => render(c, 'Accounts', <div class="flex justify-center items-center h-[800px] text-sm">
  <div class="text-center flex flex-col items-center max-w-[300px]"><p class="text-primary mb-1 font-medium">No accounts</p>
    <p class="text-secondary mb-4">Add your first account to get started.</p><Buttonish href="/accounts/new" frame="modal">New account</Buttonish></div>
</div>))

accountRoutes.get('/accounts', async (c) => {
  const [{ accounts }, pending] = await Promise.all([
    c.env.COMPUTE.getByName('report').report(), pendingDeletionAccounts(c.env.DB),
  ])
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

accountRoutes.post('/accounts', async (c) => {
  const id = await saveAccount(c.env.DB, await form(c))
  return redirect(c, `/accounts/${id}`)
})

accountRoutes.get('/accounts/:id/edit', async (c) => {
  const account = await getAccount(c.env.DB, c.req.param('id'))
  return render(c, 'Edit account', <><Heading title="Edit account" />
    <Panel><form method="post" action={`/accounts/${account.id}`} class="grid max-w-3xl gap-4 sm:grid-cols-2">
      <AccountFields account={account} /><div><button class="button">Save changes</button></div>
    </form></Panel>
  </>)
})
accountRoutes.post('/accounts/:id', async (c) => {
  const id = await saveAccount(c.env.DB, await form(c), c.req.param('id'))
  return redirect(c, `/accounts/${id}`)
})
accountRoutes.post('/accounts/:id/sync', async (c) => {
  await getAccount(c.env.DB, c.req.param('id'))
  await enqueueReport(c)
  return redirect(c, `/accounts/${c.req.param('id')}`, 'Account is syncing.')
})
accountRoutes.get('/accounts/:id', async (c) => {
  const account = await getAccount(c.env.DB, c.req.param('id'))
  const accountReport = c.env.COMPUTE.getByName('report')
  const { periodKey } = await import('../models/period')
  const view = c.req.query('chart_view') ?? 'balance'
  const validView = ['balance','holdings_balance','cash_balance'].includes(view) ? view : 'balance'
  const period = periodKey(c.req.query('period') ?? 'last_30_days')
  const [report, series, history, details] = await Promise.all([
    accountReport.report(), accountReport.dashboard(period,'last_30_days',account.id),
    queryEntries(c.env.DB, { ...c.req.query(), account_id: account.id }, {}, true),
    import('../models/application_record').then(async ({ first }) => first<{ entries: string }>(c.env.DB,
      'SELECT details AS entries FROM accounts WHERE id=?',account.id)),
  ])
  const balance = report.accounts.find((item) => item.id === account.id)
  const displayBalance: AccountBalance = balance ?? {
    ...account, balance: account.opening_balance, cash: account.opening_balance,
    converted: account.opening_balance, pricesMissing: [], holdings: [],
  }
  const type = account.type
  const data = JSON.parse(details?.entries ?? '{}') as Record<string,string>
  const subtitle = type === 'property' ? [data.line1,data.locality,data.region,data.postal_code,data.country].filter(Boolean).join(', ') : undefined
  const selectedTab = c.req.query('tab')
  const tabs = type === 'investment' ? ['activity','holdings'] : ['property','vehicle','loan'].includes(type) ? ['activity','overview'] : ['activity']
  const activity = <AccountActivity account={account} entries={history.entries} pagination={history.pagination} query={c.req.query()} />
  const overview = <AccountOverview account={displayBalance} details={data} />
  const holdings = <TurboFrame id={`account_${account.id}_holdings`} source={`/holdings?account_id=${account.id}`}>
    <Panel><p class="text-sm text-secondary">Loading holdings…</p></Panel></TurboFrame>
  const tabContent: Record<string, import('hono/jsx').Child> = { activity, holdings, overview }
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
        <a class="block rounded-lg px-3 py-2 text-sm hover:bg-container-hover" href={`/accounts/${account.id}/toggle_active`} data-turbo-method="patch">{account.active ? 'Disable' : 'Enable'} account</a>
        <a class="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-red-600 hover:bg-container-hover" href={`/accounts/${account.id}`}
          data-turbo-method="delete" data-turbo-confirm={accountDeleteConfirm} data-turbo-frame="_top">
          <Icon name="trash-2" size="sm" />Delete account
        </a>
      </div></details>
    </div></div></header>
    <AccountChart account={displayBalance} points={series.trends} view={validView} period={period} />
    <section class="min-h-[800px]" data-testid="account-details">
      {tabs.length > 1 ? <Tabs active={tabs.includes(selectedTab ?? '') ? selectedTab! : tabs[0]} urlParamKey="tab"
        tabs={tabs.map((tab) => ({ id:tab, name:tab[0].toUpperCase()+tab.slice(1), content:tabContent[tab] }))} /> : activity}
    </section>
  </div>)
})

function AccountActivity({ account, entries, pagination, query }: { account: Account; entries: Awaited<ReturnType<typeof queryEntries>>['entries']; pagination: Awaited<ReturnType<typeof queryEntries>>['pagination']; query: Record<string,string> }) {
  const encode = (page: number) => { const params=new URLSearchParams(query); params.set('page',String(page)); return `/accounts/${account.id}?${params.toString()}` }
  return <div class="bg-container p-5 shadow-border-xs rounded-xl">
    <div class="flex items-center justify-between mb-4"><h2 class="font-medium text-lg">Activity</h2><details class="relative"><summary class="button-secondary list-none cursor-pointer">New</summary>
      <div class="absolute z-20 right-0 mt-2 w-48 rounded-lg bg-container shadow-border-xs p-1">
        <a href={`/valuations/new?account_id=${account.id}`} data-turbo-frame="modal" class="block p-2 text-sm hover:bg-container-hover">New balance</a>
        {account.type !== 'crypto' && <a href={`${account.type === 'investment' ? '/trades/new' : '/transactions/new'}?account_id=${account.id}`} data-turbo-frame="modal" class="block p-2 text-sm hover:bg-container-hover">New transaction</a>}
      </div>
    </details></div>
    <form action={`/accounts/${account.id}`} id="entries-search" method="get" data-controller="auto-submit-form" class="mb-4 flex gap-2">
      <input type="hidden" name="account_id" value={account.id} /><input name="q[search]" aria-label="Search entries by name" placeholder="Search entries by name" value={query.search}
        class="form-field__input placeholder:text-sm placeholder:text-secondary" data-auto-submit-form-target="auto" />
    </form>
    {entries.length ? <><TransactionsTable entries={entries} /><Pagination info={pagination} path={`/accounts/${account.id}`} query={query} /></> : <p class="text-secondary text-sm p-4">No entries yet</p>}
  </div>
}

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

