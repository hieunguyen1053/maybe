import { Icon, TurboFrame } from '../../components/DS/buttonish'
import { Tooltip } from '../../components/DS/tooltip'
import { holdingRouteKey, holdingTrend, holdingWeight } from '../../models/holding'
import type { AccountBalance } from '../../services/finance_compute'
import { formatMoney, Money } from '../../../lib/money'
import { ProgressCircle } from '../shared/_progress_circle'

export function HoldingRow({ position, account, averageCost,locale }: {
  position: AccountBalance['holdings'][number]; account: AccountBalance; averageCost: string | null;locale?:string
}) {
  const key = holdingRouteKey(account.id, position.id)
  const weight = holdingWeight(position.value, account.balance)
  const trend = holdingTrend(position, averageCost,locale)
  return <TurboFrame id={`holding_${key}`}>
    <div class="grid grid-cols-12 items-center text-primary text-sm font-medium p-4 gap-x-1">
      <div class="col-span-4 flex min-w-0 items-center gap-2 sm:gap-4">
        <span aria-hidden="true" class="w-9 h-9 flex shrink-0 items-center justify-center rounded-full bg-container-inset text-secondary">{Array.from(position.ticker)[0]}</span>
        <div class="min-w-0 space-y-0.5">
          <a href={`/holdings/${encodeURIComponent(key)}`} data-turbo-frame="drawer" class="block truncate hover:underline">{position.name || position.ticker}</a>
          {position.value === null ? <Tooltip crossAxis={50} text="This investment has missing values and we could not calculate its returns or value.">
            <span class="flex items-center gap-1 text-warning"><Icon name="info" size="sm" color="current" /><span class="font-normal text-xs">Missing data</span></span>
          </Tooltip> : <p class="text-secondary text-xs uppercase">{position.ticker}</p>}
        </div>
      </div>
      <div class="col-span-2 flex justify-end items-center gap-2">
        {weight ? <><ProgressCircle progress={weight.toNumber()} /><p>{weight.toFixed(1)}%</p></> : <p class="text-secondary">--</p>}
      </div>
      <div class="col-span-2 text-right">
        <p>{averageCost === null ? '--' : formatMoney(averageCost,account.currency,{locale})}</p>
        <p class="font-normal text-secondary">per share</p>
      </div>
      <div class="col-span-2 text-right">
        <p>{position.value === null ? '--' : formatMoney(position.value,account.currency,{locale})}</p>
        <p class="font-normal text-secondary">{new Money(position.quantity).toFixed(1)} shares</p>
      </div>
      <div class="col-span-2 text-right">
        {trend ? <div style={`color:${trend.color}`}><p>{trend.value.formatted}</p><p>({trend.percent_formatted === '＋∞' ? 'Inf%' : trend.percent_formatted})</p></div>
          : <p class="text-secondary">--</p>}
      </div>
    </div>
  </TurboFrame>
}
