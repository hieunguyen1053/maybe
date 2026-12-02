import { Buttonish } from '../../../components/DS/buttonish'
import { loanNumber, loanRateTypes, monthlyLoanPayment } from '../../../models/loan'
import type { AccountBalance } from '../../../services/finance_compute'
import { formatMoney } from '../../../../lib/money'

export function LoanOverview({ account, valuation }: { account:AccountBalance; valuation:{amount:string;currency:string}|null }) {
  const details = JSON.parse(account.details ?? '{}') as Record<string,unknown>
  const principal = valuation?.amount ?? account.balance
  const interest = loanNumber(details.interest_rate)
  const term = loanNumber(details.term_months)
  const rateType = loanRateTypes.find(({value})=>value===details.rate_type)
  const payment = monthlyLoanPayment(principal,details)
  const termValue = term?.isInteger() ? term.lt(12) ? term : term.div(12).floor() : undefined
  const unit = term?.gte(12) ? 'year' : 'month'
  const values = [
    ['Original Principal',formatMoney(principal,valuation?.currency ?? account.currency)],
    ['Remaining Principal',formatMoney(account.balance,account.currency)],
    ['Interest Rate',interest ? `${interest.toFixed(3)}%` : 'Unknown'],
    ['Monthly Payment',payment === null ? (details.rate_type && details.rate_type!=='fixed' ? 'N/A' : 'Unknown') : formatMoney(payment,account.currency)],
    ['Term',termValue ? `${termValue.toFixed()} ${unit}${termValue.eq(1) ? '' : 's'}` : 'Unknown'],
    ['Type',rateType?.label ?? 'Unknown'],
  ]
  return <>
    <dl class="grid grid-cols-1 sm:grid-cols-3 gap-2">{values.map(([label,value])=>
      <div class="rounded-xl bg-container shadow-xs border border-secondary p-4">
        <dt class="text-secondary text-sm">{label}</dt><dd class="text-xl font-medium text-primary">{value}</dd>
      </div>)}</dl>
    <div class="flex justify-center py-8"><Buttonish href={`/loans/${account.id}/edit`} variant="ghost" frame="modal">Edit loan details</Buttonish></div>
  </>
}
