import { Buttonish, TurboFrame } from '../../components/DS/buttonish'
import type { AccountBalance } from '../../services/finance_compute'
import { holdingMarketDataPath } from '../../models/holding'
import { currencyData, formatMoney, Money } from '../../../lib/money'
import { ProgressCircle } from '../shared/_progress_circle'
import { HoldingRow } from './_holding'

export function holdingsFrameId(accountId: string) {
  return `holdings_account_${accountId}`
}

export function HoldingsIndex({ account, positions, averageCosts,locale }: {
  account: AccountBalance; positions: AccountBalance['holdings']; averageCosts: Map<string, string | null>;locale?:string
}) {
  const balance = new Money(account.balance)
  const cashWeight = balance.isZero() ? new Money(0) : new Money(account.cash).div(balance).times(100)
  return <TurboFrame id={holdingsFrameId(account.id)}>
    <div class="bg-container space-y-4 p-5 rounded-xl shadow-border-xs">
      <div class="flex items-center justify-between">
        <h2 class="font-medium text-lg">Holdings</h2>
        <div class="flex flex-wrap justify-end items-center gap-2">
          <Buttonish href={holdingMarketDataPath(account.id)} frame="_top" variant="outline">Market data</Buttonish>
          <Buttonish id={`new_trade_account_${account.id}`} href={`/trades/new?account_id=${account.id}`} frame="modal" variant="secondary" icon="plus">New transaction</Buttonish>
        </div>
      </div>
      <div class="bg-container-inset rounded-xl p-1">
        <div class="grid grid-cols-12 items-center uppercase text-xs font-medium text-secondary px-4 py-2 gap-x-1">
          <p class="col-span-4">Name</p>
          {['Weight','Average cost','Holdings','Total return'].map((label) => <p class="col-span-2 justify-self-end text-right">{label}</p>)}
        </div>
        <div class="bg-container rounded-lg shadow-border-xs divide-y divide-tertiary">
          <div class="grid grid-cols-12 items-center text-primary text-sm font-medium p-4 gap-x-1">
            <div class="col-span-4 flex min-w-0 items-center gap-2 sm:gap-4">
              <span aria-hidden="true" class="w-9 h-9 flex shrink-0 items-center justify-center rounded-full bg-container-inset text-secondary">{currencyData(account.currency).symbol}</span>
              <div class="min-w-0 space-y-0.5"><p>Brokerage cash</p><p class="text-secondary text-xs uppercase">{account.currency}</p></div>
            </div>
            <div class="col-span-2 flex justify-end items-center gap-2"><ProgressCircle progress={cashWeight.toNumber()} /><p>{cashWeight.toFixed(1)}%</p></div>
            <p class="col-span-2 text-right text-secondary">--</p>
            <p class="col-span-2 text-right">{formatMoney(account.cash,account.currency,{locale})}</p>
            <p class="col-span-2 text-right text-secondary">--</p>
          </div>
          {positions.map((position) => <HoldingRow position={position} account={account} averageCost={averageCosts.get(position.id) ?? null} locale={locale} />)}
        </div>
      </div>
    </div>
  </TurboFrame>
}
