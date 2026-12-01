import type { AccountBalance, Dashboard } from '../../services/finance_compute'
import { Buttonish, FilledIcon, Icon, TurboFrame } from '../../components/DS/buttonish'
import { accountables } from '../../models/account/accountable'
import { periods, type PeriodKey } from '../../models/period'
import { formatMoney, Money } from '../../../lib/money'
import { AccountLogo } from '../accounts/_account_sidebar_tabs'

export type ChartPoint = { date: string; value: string }

export function chartSeries(points: ChartPoint[], currency = 'VND') {
  function money(amount: string) { return { amount, currency, formatted: formatMoney(amount, currency) } }
  function trend(current: string, previous: string) {
    const change = new Money(current).minus(previous)
    const base = new Money(previous)
    return {
      current: money(current), previous: money(previous), value: money(change.toFixed()),
      color: change.isZero() ? 'var(--color-gray)' : change.gt(0) ? 'var(--color-success)' : 'var(--color-destructive)',
      percent_formatted: base.isZero() ? (change.isZero() ? '0.0%' : '＋∞') : change.div(base).times(100).toFixed(1) + '%',
      icon: change.isZero() ? 'minus' : change.gt(0) ? 'arrow-up' : 'arrow-down',
    }
  }
  return {
    start_date: points[0]?.date,
    end_date: points.at(-1)?.date,
    trend: trend(points.at(-1)?.value ?? '0', points[0]?.value ?? '0'),
    values: points.map((point, index) => ({
      date: point.date, date_formatted: new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(point.date + 'T00:00:00Z')),
      value: money(point.value), trend: trend(point.value, points[index - 1]?.value ?? point.value),
    })),
  }
}

function SelectPeriod({ period, name }: { period: PeriodKey; name: 'period' | 'cashflow_period' }) {
  return <form action="/" method="get" data-controller="auto-submit-form" data-turbo-frame={name === 'cashflow_period' ? 'cashflow_sankey_section' : undefined}>
    <select name={name} data-auto-submit-form-target="auto" aria-label={name === 'period' ? 'Net worth period' : 'Cashflow period'}
      class="bg-container border border-secondary font-medium rounded-lg px-3 py-2 text-sm pr-7 cursor-pointer text-primary focus:outline-hidden focus:ring-0">
      {Object.entries(periods).map(([value, [label]]) => <option value={value} selected={period === value}>{label}</option>)}
    </select>
  </form>
}

function NetWorthChart({ report, period }: { report: Dashboard; period: PeriodKey }) {
  const series = chartSeries(report.trends)
  return <div id="net-worth-chart">
    <div class="flex justify-between gap-4 px-4">
      <div class="space-y-2"><div class="space-y-2">
        <div class="flex items-center gap-2"><p class="text-sm text-secondary font-medium">Net Worth</p></div>
        <p class="text-primary -space-x-0.5 text-3xl font-medium">{series.trend.current.formatted}</p>
        <p class="text-sm text-secondary"><span style={`color:${series.trend.color}`}>{series.trend.value.formatted} ({series.trend.percent_formatted})</span> {periods[period][1]}</p>
      </div></div>
      <SelectPeriod name="period" period={period} />
    </div>
    {series.values.length ? <div id="netWorthChart" class="w-full flex-1 min-h-52" data-controller="time-series-chart"
      data-time-series-chart-data-value={JSON.stringify(series)} /> : <div class="w-full h-full flex items-center justify-center"><p class="text-secondary text-sm">Data not available for the selected period</p></div>}
  </div>
}

function GroupWeight({ weight, color }: { weight: number; color: string }) {
  return <div class="w-full flex items-center justify-between gap-2">
    <div class="flex gap-[3px]">{Array.from({ length: 10 }, (_, index) => <div
      class={`w-0.5 h-2.5 rounded-lg ${index < Math.ceil(weight / 10) ? '' : 'opacity-20'}`}
      style={`background-color:${color}`} />)}</div><p class="text-sm">{weight.toFixed(2)}%</p>
  </div>
}

function BalanceSheet({ accounts }: { accounts: AccountBalance[] }) {
  const classes = [{ kind: 'asset', name: 'Assets' }, { kind: 'liability', name: 'Liabilities' }] as const
  return <div class="space-y-4" id="balance-sheet">
    {classes.map(({ kind, name }) => {
      const grouped = accountables.filter((a) => a.classification === kind).map((type) => {
        const list = accounts.filter((a) => a.active && a.type === type.type)
        return { ...type, list, value: list.reduce((sum, a) => sum.plus(a.converted ?? 0), new Money(0)) }
      }).filter((type) => type.list.length)
      const total = grouped.reduce((sum, item) => sum.plus(item.value), new Money(0))
      const weight = (value: string | InstanceType<typeof Money>) => total.isZero() ? 0 : new Money(value).div(total).times(100).toNumber()
      return <div class="bg-container shadow-border-xs rounded-xl space-y-4 p-4">
        <div class="flex items-center gap-2"><h2 class="text-lg font-medium inline-flex items-center gap-1.5"><span>{name}</span>
          {!!grouped.length && <><span class="text-secondary">·</span><span class="text-secondary font-medium text-lg">{formatMoney(total)}</span></>}</h2></div>
        {grouped.length ? <>
          <div class="space-y-4">
            <div class="flex gap-1">{grouped.map((type) => <div class="h-1.5 rounded-sm" style={`width:${weight(type.value)}%;background-color:${type.color}`} />)}</div>
            <div class="flex flex-wrap gap-4">{grouped.map((type) => <div class="flex items-center gap-2 text-sm">
              <div class="h-2.5 w-2.5 rounded-full" style={`background-color:${type.color}`} />
              <p class="text-secondary">{type.group}</p><p class="text-primary font-mono">{weight(type.value).toFixed(0)}%</p>
            </div>)}</div>
          </div>
          <div class="bg-surface rounded-xl p-1 space-y-1 overflow-x-auto">
            <div class="px-4 py-2 flex items-center uppercase text-xs font-medium text-secondary"><div class="w-40">Name</div>
              <div class="ml-auto text-right flex items-center gap-6"><p class="w-24">Weight</p><p class="w-40">Value</p></div></div>
            <div class="shadow-border-xs rounded-lg bg-container font-medium text-sm min-w-fit">
              {grouped.map((type, index) => <><details class={`group open:bg-surface ${index === 0 ? 'rounded-t-lg' : ''} ${index === grouped.length - 1 ? 'rounded-b-lg' : ''}`}>
                <summary class="cursor-pointer p-4 group-open:bg-surface rounded-lg flex items-center justify-between">
                  <div class="w-40 shrink-0 flex items-center gap-4"><span class="group-open:rotate-90"><Icon name="chevron-right" /></span><p>{type.group}</p></div>
                  <div class="flex items-center justify-between text-right gap-6">
                    <div class="w-28 shrink-0 flex items-center justify-end gap-2"><GroupWeight weight={weight(type.value)} color={type.color} /></div>
                    <div class="w-40 shrink-0"><p>{formatMoney(type.value)}</p></div>
                  </div>
                </summary>
                <div>{type.list.map((account, i) => <><div class="pl-12 pr-4 py-3 flex items-center justify-between text-sm font-medium">
                  <div class="flex items-center gap-3"><AccountLogo name={account.name} color={type.color} /><a href={'/accounts/' + account.id}>{account.name}</a></div>
                  <div class="ml-auto flex items-center text-right gap-6">
                    <div class="w-28 shrink-0 flex items-center justify-end gap-2"><GroupWeight weight={weight(account.converted ?? '0')} color={type.color} /></div>
                    <div class="w-40 shrink-0"><p>{formatMoney(account.balance, account.currency)}</p></div>
                  </div>
                </div>{i < type.list.length - 1 && <hr class="border-tertiary ml-21 mr-4" />}</>)}</div>
              </details>{index < grouped.length - 1 && <hr class="border-tertiary mx-4 group-ruler" />}</>)}
            </div>
          </div>
        </> : <div class="py-10 flex flex-col items-center"><FilledIcon icon={kind === 'asset' ? 'layers' : 'credit-card'} />
          <p class="text-primary text-sm font-medium mb-1 mt-4">No {name} yet</p>
          <p class="text-secondary text-sm text-center">Add your {name} accounts to see a full breakdown</p></div>}
      </div>
    })}
  </div>
}

type SankeyData = { nodes: { name: string; value: number; percentage: number; color: string }[];
  links: { source: number; target: number; value: number; percentage: number; color: string }[] }

export function CashflowSankey({ period, data }: { period: PeriodKey; data: SankeyData }) {
  return <TurboFrame id="cashflow_sankey_section"><section class="bg-container py-4 rounded-xl shadow-border-xs">
    <div id="cashflow-sankey-chart">
      <div class="flex justify-between items-center gap-4 px-4 mb-4"><h2 class="text-lg font-medium inline-flex items-center gap-1.5">Cashflow</h2>
        <SelectPeriod name="cashflow_period" period={period} /></div>
      {data.links.length ? <div class="w-full h-96"><div data-controller="sankey-chart" data-sankey-chart-data-value={JSON.stringify(data)}
        data-sankey-chart-currency-symbol-value="₫" class="w-full h-full" /></div> :
        <div class="h-[300px] lg:h-[340px] bg-container py-4 flex flex-col items-center justify-center">
          <div class="space-y-3 text-center flex flex-col items-center"><FilledIcon icon="activity" />
            <p class="text-sm font-medium text-primary">No cash flow data for this time period</p>
            <p class="text-secondary text-sm">Add transactions to display cash flow data or expand the time period</p>
            <Buttonish icon="plus" href="/transactions/new" frame="modal">Add transaction</Buttonish></div>
        </div>}
    </div>
  </section></TurboFrame>
}

export function DashboardView({ report, firstName, period, cashflowPeriod, cashflow }: {
  report: Dashboard; firstName: string; period: PeriodKey; cashflowPeriod: PeriodKey; cashflow: SankeyData
}) {
  return <>
    <div class="space-y-1 mb-6 flex gap-4 justify-between items-center lg:items-start">
      <div class="space-y-1"><h1 class="text-xl lg:text-3xl font-medium text-primary">Welcome back, {firstName}</h1>
        <p class="text-sm lg:text-base text-secondary">Here's what's happening with your finances</p></div>
      <Buttonish icon="plus" href="/accounts/new" frame="modal" classes="hidden lg:inline-flex">New</Buttonish>
      <Buttonish icon="plus" href="/accounts/new" frame="modal" variant="icon_inverse" classes="rounded-full lg:hidden" label="New account" />
    </div>
    <div class="w-full space-y-6 pb-24">
      {report.accounts.length ? <>
        <section class="bg-container py-4 rounded-xl shadow-border-xs"><NetWorthChart report={report} period={period} /></section>
        <section><BalanceSheet accounts={report.accounts} /></section>
        <CashflowSankey period={cashflowPeriod} data={cashflow} />
      </> : <section><div class="h-[300px] lg:h-[340px] bg-container shadow-border-xs rounded-xl py-4 flex flex-col items-center justify-center">
        <div class="space-y-3 text-center flex flex-col items-center"><FilledIcon icon="layers" />
          <p class="text-sm font-medium text-primary">No accounts yet</p>
          <p class="text-secondary text-sm">Add accounts to display net worth data</p>
          <Buttonish icon="plus" href="/accounts/new" frame="modal">Add account</Buttonish>
        </div>
      </div></section>}
    </div>
  </>
}
