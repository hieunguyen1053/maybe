import { Money } from '../../../lib/money'
import type { Entry } from '../ledger'
import { latestOnOrBefore, shiftDate } from '../period'

type Decimal = InstanceType<typeof Money>
export type HoldingPrice = { date: string; price: string; currency: string }
type QuantityAtDate = { date: string; quantity: Decimal }
type PriceMark = { quantity: Decimal; price: Decimal; amount: Decimal }
type Holding = { id: string; quantity: Decimal; price: Decimal | null; amount: Decimal | null }
type HoldingHistory = { quantities: QuantityAtDate[]; tradePrices: HoldingPrice[]; marks: Map<string, PriceMark> }
type HoldingEntry = Pick<Entry,'kind'|'date'|'security_id'|'quantity'|'price'|'trade_currency'|'currency'>

export function forwardHoldings(entries: readonly HoldingEntry[], marketPrices: ReadonlyMap<string, readonly HoldingPrice[]>,
  syncDay: string, exchangePrice: (value: Decimal, from: string) => Decimal) {
  const start = entries.length ? shiftDate(entries[0].date, -1) : syncDay
  const histories = new Map<string, HoldingHistory>()
  for (const entry of entries) {
    if (entry.kind !== 'trade' || !entry.security_id || !entry.quantity) continue
    let history = histories.get(entry.security_id)
    if (!history) {
      history = { quantities:[], tradePrices:[], marks:new Map() }
      histories.set(entry.security_id, history)
    }
    const previous = history.quantities.at(-1)
    const quantity = new Money(previous?.quantity ?? 0).plus(entry.quantity)
    if (previous?.date === entry.date) previous.quantity = quantity
    else history.quantities.push({ date:entry.date, quantity })
    // Entries are chronological. Rails uses the first trade on the date as its fallback price.
    if (entry.price && history.tradePrices.at(-1)?.date !== entry.date) {
      history.tradePrices.push({ date:entry.date, price:entry.price, currency:entry.trade_currency ?? entry.currency })
    }
  }

  return function holdingsOn(day: string) {
    const holdings: Holding[] = []
    if (day > syncDay) return holdings
    for (const [id, history] of histories) {
      const current = latestOnOrBefore(history.quantities, day)
      if (!current) continue
      const marketPrice = latestOnOrBefore(marketPrices.get(id), day)
      const tradePrice = latestOnOrBefore(history.tradePrices, day)
      const quote = marketPrice && marketPrice.date >= start && (!tradePrice || marketPrice.date >= tradePrice.date)
        ? marketPrice : tradePrice
      if (!quote) {
        // Older local ledgers can have quantities without a price. Keep them visible as missing data.
        if (!current.quantity.isZero()) holdings.push({ id, quantity:current.quantity, price:null, amount:null })
        continue
      }
      let mark = history.marks.get(quote.date)
      if (!mark) {
        // A gap carries the entire mark from the last priced day, including its closing quantity.
        const quantity = latestOnOrBefore(history.quantities, quote.date)?.quantity ?? new Money(0)
        const price = exchangePrice(new Money(quote.price), quote.currency).toDecimalPlaces(4)
        mark = { quantity, price, amount:quantity.times(price).toDecimalPlaces(4) }
        history.marks.set(quote.date, mark)
      }
      if (!mark.quantity.isZero()) holdings.push({ id, ...mark })
    }
    return holdings
  }
}
