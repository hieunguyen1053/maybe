import { Buttonish, Dialog } from '../../components/DS/buttonish'
import { holdingMarketDataPath, holdingTrend, holdingWeight } from '../../models/holding'
import type { Entry } from '../../models/ledger'
import type { SecurityPrice } from '../../models/security'
import type { AccountBalance } from '../../services/finance_compute'
import { formatMoney, Money } from '../../../lib/money'
import { displayLongDate } from '../../helpers/languages_helper'
import { TrendChange } from '../shared/_trend_change'

export function HoldingDrawer({ action, account, position, averageCost, marketPrice, trades, locale }: {
  action: string; account: AccountBalance; position: AccountBalance['holdings'][number]; averageCost: string | null
  marketPrice: SecurityPrice | null; trades: Entry[]; locale?:string
}) {
  const weight = holdingWeight(position.value, account.balance)
  const trend = holdingTrend(position, averageCost,locale)
  const description = 'This deletes the holding and all its trades in this account. This action cannot be undone.'
  const summary = 'px-3 py-2 rounded-xl cursor-pointer bg-surface text-sm font-medium'
  const header = <div class="flex items-center justify-between gap-3">
    <div><h3 class="text-2xl font-medium text-primary">{position.name || position.ticker}</h3><p class="text-sm text-secondary">{position.ticker}</p></div>
    <img src={`https://logo.synthfinance.com/ticker/${position.ticker}`} loading="lazy" class="h-9 w-9 rounded-full" alt="" />
  </div>
  return <Dialog title={position.name || position.ticker} header={header} variant="drawer">
    <div class="space-y-4">
      <details open><summary class={summary}>Overview</summary>
        <dl class="space-y-3 px-3 py-2 pb-4 text-sm">
          {[
            ['Ticker', position.ticker],
            ['Current Market Price', marketPrice ? formatMoney(marketPrice.price,marketPrice.currency,{locale}) : 'Unknown'],
            ['Portfolio Weight', weight ? `${weight.toFixed(2)}%` : 'Unknown'],
            ['Average Cost', averageCost === null ? 'Unknown' : formatMoney(averageCost,account.currency,{locale})],
            ['Total Return', trend ? <TrendChange trend={trend} /> : 'Unknown'],
          ].map(([label, value]) => <div class="flex items-center justify-between gap-4"><dt class="text-secondary">{label}</dt><dd class="text-primary">{value}</dd></div>)}
        </dl>
        <div class="flex justify-end px-3 pb-4">
          <Buttonish href={holdingMarketDataPath(account.id,position.id)} frame="_top" variant="outline">
            {marketPrice?'Edit price':'Record price'}
          </Buttonish>
        </div>
      </details>
      <details open><summary class={summary}>History</summary>
        <div class="px-3 py-4 text-sm">{trades.length ? <ul class="space-y-2">
          {trades.map((trade, index) => <li class="flex gap-4 space-y-1">
            <div aria-hidden="true" class="flex flex-col items-center gap-1.5 pt-2"><div class="rounded-full h-1.5 w-1.5 bg-gray-300 theme-dark:bg-gray-600" />
              {index < trades.length - 1 && <div class="h-12 w-px bg-alpha-black-200" />}</div>
            <div><p class="text-secondary text-xs uppercase">{displayLongDate(trade.date,locale)}</p>
              <p>{new Money(trade.quantity ?? '0').toFixed()} shares of {position.ticker} at {trade.price === null ? 'Unknown' : formatMoney(trade.price,trade.trade_currency ?? trade.currency,{locale})}</p></div>
          </li>)}
        </ul> : <p class="text-secondary">No trade history available for this holding.</p>}</div>
      </details>
      <details open><summary class={summary}>Settings</summary>
        <div class="flex items-center justify-between gap-2 px-3 py-4">
          <div class="text-sm space-y-1"><h4 class="text-primary">Delete holding</h4><p class="text-secondary">{description}</p></div>
          <form method="post" action={action}
            data-turbo-confirm={JSON.stringify({ title:'Delete holding?',body:description,confirmText:'Delete',variant:'destructive' })}>
            <input type="hidden" name="_method" value="delete" />
            <button class="rounded-lg px-3 py-2 text-red-500 theme-dark:text-red-400 text-sm font-medium border border-secondary" type="submit">Delete</button>
          </form>
        </div>
      </details>
    </div>
  </Dialog>
}
