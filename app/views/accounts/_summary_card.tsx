import type { Child } from 'hono/jsx'
import { moneyTrend } from '../../models/trend'

export function AccountSummaryCard({title,children}: {title:string; children?:Child}) {
  return <div class="rounded-xl bg-container shadow-xs border border-alpha-black-25 p-4">
    <h4 class="text-secondary text-sm">{title}</h4><div class="text-xl font-medium text-primary">{children}</div>
  </div>
}

export function AccountValuationTrend({balance,previous,currency,locale}: {balance:string; previous:string; currency:string;locale?:string}) {
  const trend = moneyTrend(balance,previous,currency,'up',locale)
  const percent = trend.percent_formatted.endsWith('%') ? trend.percent_formatted : 'Infinity%'
  return <div class="flex flex-wrap items-center gap-1" style={`color: ${trend.color}`}>
    <span>{trend.value.formatted}</span><span class="text-sm">({percent})</span>
  </div>
}
