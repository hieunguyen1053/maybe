import { formatMoney, Money } from '../../../lib/money'
import { Icon } from '../../components/DS/buttonish'

type Amount = InstanceType<typeof Money>

export function InvestmentValueTooltip({balance,holdings,cash,currency,locale}:{
  balance:string; holdings:Amount; cash:string; currency:string;locale?:string
}) {
  const format = (amount:string|Amount)=>formatMoney(amount,currency,{precision:0,locale})
  return <div data-controller="DS--tooltip" data-DS--tooltip-placement-value="right"
    data-DS--tooltip-offset-value="10" data-DS--tooltip-cross-axis-value="50">
    <Icon name="info" size="sm" />
    <div role="tooltip" data-DS--tooltip-target="tooltip" class="absolute z-50 hidden bg-gray-700 text-sm p-2 rounded w-64">
      <div class="fg-inverse">The total portfolio balance is the sum of brokerage cash (available for trading) and the current market value of your holdings.</div>
      <div class="flex pt-3"><span class="text-gray-300">Cash</span><p class="fg-inverse ml-auto">{format(cash)}</p></div>
      <div class="flex"><span class="text-gray-300">Holdings</span><p class="fg-inverse ml-auto">{format(holdings)}</p></div>
      <hr class="my-2 border-secondary" />
      <div class="flex"><span class="text-gray-300">Portfolio balance</span><p class="fg-inverse font-bold ml-auto">{format(balance)}</p></div>
    </div>
  </div>
}
