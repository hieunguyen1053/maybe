import { formatMoney, Money } from '../../../../lib/money'
import { periods, type PeriodKey } from '../../../models/period'
import type { AccountBalance, AccountChartView, ChartPoint } from '../../../services/finance_compute'
import { InvestmentValueTooltip } from '../../../views/investments/_value_tooltip'
import { chartSeries } from '../../../views/pages/dashboard'
import { TrendChange } from '../../../views/shared/_trend_change'
import { TurboFrame } from '../../DS/buttonish'

const chartViews = {balance:'Total value',holdings_balance:'Holdings',cash_balance:'Cash'} as const
const investmentTitles = {balance:'Total account value',holdings_balance:'Holdings value',cash_balance:'Cash value'}
const balanceTitles = {
  depository:'Balance', other_asset:'Balance', credit_card:'Debt balance', other_liability:'Debt balance',
  property:'Estimated property value', vehicle:'Estimated vehicle value', loan:'Remaining principal balance',
}
const selectClass = 'bg-container border border-secondary rounded-lg text-sm pr-7 cursor-pointer text-primary focus:outline-hidden focus:ring-0'

export function AccountChart({account,points,view,period,householdCurrency,locale}:{
  account:AccountBalance; points:ChartPoint[]; view:AccountChartView; period:PeriodKey; householdCurrency:string; locale?:string
}) {
  const holdings = new Money(account.balance).minus(account.cash)
  const actual = view==='cash_balance' ? account.cash : view==='holdings_balance' ? holdings : account.balance
  const title = account.type==='investment' || account.type==='crypto' ? investmentTitles[view] : balanceTitles[account.type]
  const compared = account.currency===householdCurrency ? undefined : formatMoney(account.converted??account.balance,householdCurrency,{locale})
  const series = chartSeries(points,account.currency,account.classification==='liability'?'down':'up',locale)

  return <div id={`chart_account_${account.id}`} class="bg-container shadow-border-xs rounded-xl space-y-2">
    <div class="flex justify-between flex-col-reverse lg:flex-row gap-2 px-4 pt-4 mb-2">
      <div class="space-y-2 w-full">
        <div class="flex items-center gap-1">
          <p class="text-sm font-medium text-secondary">{title}</p>
          {account.type==='investment' && <InvestmentValueTooltip balance={account.balance} cash={account.cash}
            holdings={holdings} currency={account.currency} locale={locale} />}
        </div>
        <div class="flex flex-row gap-2 items-baseline">
          <p class="text-primary text-3xl font-medium truncate">{formatMoney(actual,account.currency,{locale})}</p>
          {compared && <p class="text-sm font-medium text-secondary">{compared}</p>}
        </div>
      </div>
      <form action={`/accounts/${account.id}`} method="get" data-controller="auto-submit-form" data-turbo-action="advance">
        <div class="flex items-center gap-2">
          {account.type==='investment' && <select name="chart_view" class={selectClass}
            aria-label="Chart view" data-auto-submit-form-target="auto">
            {Object.entries(chartViews).map(([value,label])=><option value={value} selected={view===value}>{label}</option>)}
          </select>}
          <select name="period" class={selectClass+' px-3 py-2'} aria-label="Period" data-auto-submit-form-target="auto">
            {Object.entries(periods).map(([value,[label]])=><option value={value} selected={period===value}>{label}</option>)}
          </select>
        </div>
      </form>
    </div>
    <TurboFrame id={`chart_details_account_${account.id}`}>
      <div class="px-4"><TrendChange trend={series.trend} comparison={periods[period][1]} /></div>
      <div class="h-64 pb-4">{points.length
        ? <div id="lineChart" class="w-full h-full" data-controller="time-series-chart" data-time-series-chart-data-value={JSON.stringify(series)} />
        : <div class="w-full h-full flex items-center justify-center"><p class="text-secondary text-sm">No data available</p></div>}
      </div>
    </TurboFrame>
  </div>
}
