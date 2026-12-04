import type { Account } from '../../../models/ledger'
import type { AccountActivityBalance } from '../../../services/finance_compute'
import { formatMoney, Money } from '../../../../lib/money'
import { Tooltip } from '../../DS/tooltip'

export function BalanceReconciliation({ account, balance,locale }: { account: Account; balance: AccountActivityBalance | null;locale?:string }) {
  if (!balance) return <p class="text-sm text-secondary">No balance data available for this date</p>
  return <div class="space-y-3">{accountActivityItems(account, balance).map((item) => <>
    {item.style === 'subtotal' && <hr class="border border-primary" />}
    <dl class="flex items-center gap-4 text-sm text-primary">
      <dt class="flex items-center gap-2">{item.label}<Tooltip text={item.tooltip} placement="left" /></dt>
      <hr class={`grow border-dashed ${item.style === 'final' ? 'border-primary' : 'border-secondary'}`} />
      <dd class={item.style === 'start' || item.style === 'final' ? 'font-bold' : item.style === 'subtotal' ? 'font-medium' : ''}>
        {formatMoney(item.value, account.currency,{locale})}</dd>
    </dl>
    {item.style === 'adjustment' && <hr class="border border-primary" />}
  </>)}</div>
}

type ActivityItem={label:string;value:string;tooltip:string;style:'start'|'flow'|'subtotal'|'adjustment'|'final'}
type ActivityAmount=InstanceType<typeof Money>
function accountActivityItems(account:Account,balance:AccountActivityBalance):ActivityItem[] {
  const cashIn=new Money(balance.cash_inflows),cashOut=new Money(balance.cash_outflows)
  const nonCashIn=new Money(balance.non_cash_inflows),nonCashOut=new Money(balance.non_cash_outflows)
  const cashAdjustment=new Money(balance.cash_adjustments),nonCashAdjustment=new Money(balance.non_cash_adjustments)
  const marketChange=new Money(balance.net_market_flows)
  const netCash=cashIn.minus(cashOut),netNonCash=nonCashIn.minus(nonCashOut)
  const totalAdjustment=cashAdjustment.plus(nonCashAdjustment)
  const endBefore=new Money(balance.end_balance).minus(totalAdjustment)
  const hasAdjustments=!cashAdjustment.isZero()||!nonCashAdjustment.isZero()
  const start=(label:string,tooltip:string):ActivityItem=>({label,value:balance.start_balance,tooltip,style:'start'})
  const flow=(label:string,value:ActivityAmount,tooltip:string):ActivityItem=>({label,value:value.toFixed(),tooltip,style:'flow'})
  const items:ActivityItem[]=[]
  if(account.type==='credit_card') {
    items.push(start('Start balance','The balance owed at the beginning of this day'))
    items.push(flow('Charges',cashOut,'New charges made during the day'))
    items.push(flow('Payments',cashIn.negated(),'Payments made to the card during the day'))
  } else if(account.type==='investment') {
    items.push(start('Start balance','The total portfolio value at the beginning of this day'))
    items.push(flow('Change in brokerage cash',netCash,'Net change in cash from deposits, withdrawals, and trades'))
    items.push(flow('Change in holdings (buys/sells)',netNonCash,'Impact on holdings from buying and selling securities'))
    items.push(flow('Change in holdings (market price activity)',marketChange,'Change in holdings value from market price movements'))
  } else if(account.type==='loan') {
    items.push(start('Start principal','The principal balance at the beginning of this day'))
    items.push(flow('Net principal change',netNonCash,'Principal payments and new borrowing during the day'))
  } else if(account.type==='property'||account.type==='vehicle') {
    items.push(start('Start value','The asset value at the beginning of this day'))
    items.push(flow('Net value change',netCash.plus(netNonCash).plus(marketChange),'All value changes including improvements and depreciation'))
  } else if(account.type==='crypto') {
    items.push(start('Start balance','The crypto holdings value at the beginning of this day'))
    if(!cashOut.isZero()) items.push(flow('Buys',cashOut.negated(),'Crypto purchases during the day'))
    if(!cashIn.isZero()) items.push(flow('Sells',cashIn,'Crypto sales during the day'))
    if(!marketChange.isZero()) items.push(flow('Market changes',marketChange,'Value changes from market price movements'))
  } else {
    items.push(start('Start balance','The account balance at the beginning of this day'))
    items.push(flow('Net cash flow',netCash,'Net change in balance from all transactions during the day'))
  }
  const propertyOrVehicle = account.type === 'property' || account.type === 'vehicle'
  if(hasAdjustments) {
    const endLabel=account.type==='loan'?'End principal':propertyOrVehicle?'End value':'End balance'
    const adjustment=account.type==='loan'?nonCashAdjustment:totalAdjustment
    const endTooltip = account.type === 'loan' ? 'The calculated principal after all transactions'
      : propertyOrVehicle ? 'The calculated value after all changes'
      : account.type === 'investment' || account.type === 'crypto' ? 'The calculated balance after all activity'
      : 'The calculated balance after all transactions'
    items.push({label:endLabel,value:endBefore.toFixed(),tooltip:endTooltip,style:'subtotal'})
    items.push({label:'Adjustments',value:adjustment.toFixed(),tooltip:propertyOrVehicle ? 'Manual value adjustments or appraisals'
      : 'Manual reconciliations or other adjustments',style:'adjustment'})
  }
  const finalLabel=account.type==='loan'?'Final principal':propertyOrVehicle?'Final value':'Final balance'
  const finalTooltip = account.type === 'loan' ? 'The final principal balance for the day'
    : propertyOrVehicle ? 'The final asset value for the day'
    : account.type === 'credit_card' ? 'The final balance owed for the day'
    : account.type === 'investment' ? 'The final portfolio value for the day'
    : account.type === 'crypto' ? 'The final crypto holdings value for the day'
    : 'The final account balance for the day'
  items.push({label:finalLabel,value:balance.end_balance,tooltip:finalTooltip,style:'final'})
  return items
}
