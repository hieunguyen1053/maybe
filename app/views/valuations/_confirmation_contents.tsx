import type { Account } from '../../models/ledger'
import { formatMoney, Money } from '../../../lib/money'
import { displayLongDate } from '../../helpers/languages_helper'

const balanceLabel: Record<Account['type'], string> = {
  depository: 'account balance', credit_card: 'credit card balance', loan: 'loan balance',
  property: 'property value', vehicle: 'vehicle value', investment: 'account value',
  crypto: 'crypto balance', other_asset: 'asset value', other_liability: 'liability balance',
}

export function ConfirmationContents({ account, day, amount, cash, updating,locale='en' }: {
  account: Account; day: string; amount: string; cash: string; updating: boolean;locale?:string
}) {
  const label = updating ? 'Update' : 'Set'
  const formattedDate = <strong class="font-medium text-primary">{displayLongDate(day,'en')}</strong>
  const formattedAmount = <strong class="font-medium text-primary">{formatMoney(amount, account.currency,{locale})}</strong>
  const brokerageCash = new Money(cash)
  const holdings = new Money(amount).minus(brokerageCash)

  return <div class="space-y-4 text-sm text-secondary">
    {account.type === 'investment' ? <>
      <p>This will {label.toLowerCase()} the account value on {formattedDate} to:</p>
      <dl class="space-y-2 rounded-lg border border-primary bg-container p-4">
        <div class="flex justify-between"><dt>Total account value</dt><dd>{formattedAmount}</dd></div>
        <div class="flex justify-between text-xs"><dt>Holdings value</dt><dd>{formatMoney(holdings, account.currency,{locale})}</dd></div>
        <div class="flex justify-between text-xs"><dt>Brokerage cash</dt>
          <dd class={brokerageCash.isNegative() ? 'text-red-500 theme-dark:text-red-400' : 'text-green-500 theme-dark:text-green-400'}>{formatMoney(brokerageCash, account.currency,{locale})}</dd></div>
      </dl>
    </> : <p>{label} {balanceLabel[account.type]} on {formattedDate} to {formattedAmount}.</p>}
    <p>All future transactions and balances will be recalculated based on this {updating ? 'change' : 'update'}.</p>
  </div>
}
