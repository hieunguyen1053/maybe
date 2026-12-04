import type { Entry } from '../../models/ledger'
import type { SecurityPrice } from '../../models/security'
import { moneyTrend } from '../../models/trend'
import { formatMoney, Money } from '../../../lib/money'
import { displayLongDate } from '../../helpers/languages_helper'
import { TrendChange } from '../shared/_trend_change'

export function TradeHeader({ entry, ticker, marketPrice, locale }: { entry: Entry; ticker: string; marketPrice: SecurityPrice | null; locale?:string }) {
  const quantity = new Money(entry.quantity ?? 0)
  const priceCode = entry.trade_currency ?? entry.currency
  const purchase = quantity.gt(0) && entry.price !== null
  const trend = purchase && marketPrice ? moneyTrend(quantity.times(marketPrice.price).toFixed(),
    quantity.times(entry.price!).toFixed(), marketPrice.currency,'up',locale) : null
  return <div id={`header_entry_${entry.id}`}>
    <div class="mb-4 space-y-1 pr-10">
      <p class="text-secondary text-sm">{new Money(entry.amount).lt(0) ? 'Sell' : 'Buy'}</p>
      <p class="font-medium"><span class="text-2xl">{formatMoney(entry.amount,entry.currency,{locale})}</span>{' '}
        <span class="text-lg text-secondary">{entry.currency}</span></p>
      <p class="text-secondary text-sm">{displayLongDate(entry.date,locale)}</p>
    </div>
    <details open>
      <summary class="cursor-pointer px-3 py-2 rounded-xl bg-surface text-sm font-medium">Overview</summary>
      <dl class="space-y-3 px-3 py-2 pb-4 text-sm">
        <div class="flex items-center justify-between"><dt class="text-secondary">Symbol</dt><dd>{ticker}</dd></div>
        {purchase && <>
          <div class="flex items-center justify-between"><dt class="text-secondary">Purchase Quantity</dt><dd>{quantity.toFixed()}</dd></div>
          <div class="flex items-center justify-between"><dt class="text-secondary">Purchase Price</dt><dd>{formatMoney(entry.price!,priceCode,{locale})}</dd></div>
        </>}
        {marketPrice && <div class="flex items-center justify-between"><dt class="text-secondary">Current Market Price</dt>
          <dd>{formatMoney(marketPrice.price,marketPrice.currency,{locale})}</dd></div>}
        {trend && <div class="flex items-center justify-between"><dt class="text-secondary">Unrealized gain/loss</dt><dd><TrendChange trend={trend} /></dd></div>}
      </dl>
    </details>
  </div>
}
