import { Buttonish } from '../../../components/DS/buttonish'
import { loanNumber, loanRateTypes, monthlyLoanPayment } from '../../../models/loan'
import type { AccountBalance } from '../../../services/finance_compute'
import { formatMoney } from '../../../../lib/money'
import { AccountSummaryCard } from '../../accounts/_summary_card'

export function LoanOverview({ account, valuation,locale }: { account:AccountBalance; valuation:{amount:string;currency:string}|null;locale?:string }) {
  const details = JSON.parse(account.details ?? '{}') as Record<string,unknown>
  const principal = valuation?.amount ?? account.balance
  const interest = loanNumber(details.interest_rate)
  const term = loanNumber(details.term_months)
  const rateType = loanRateTypes.find(({value})=>value===details.rate_type)
  const payment = monthlyLoanPayment(principal,details)
  const termValue = term?.isInteger() ? term.lt(12) ? term : term.div(12).floor() : undefined
  const unit = term?.gte(12) ? 'year' : 'month'
  const values = [
    ['Original Principal',formatMoney(principal,valuation?.currency ?? account.currency,{locale})],
    ['Remaining Principal',formatMoney(account.balance,account.currency,{locale})],
    ['Interest Rate',interest ? `${interest.toFixed(3)}%` : 'Unknown'],
    ['Monthly Payment',payment === null ? (details.rate_type && details.rate_type!=='fixed' ? 'N/A' : 'Unknown') : formatMoney(payment,account.currency,{locale})],
    ['Term',termValue ? `${termValue.toFixed()} ${unit}${termValue.eq(1) ? '' : 's'}` : 'Unknown'],
    ['Type',rateType?.label ?? 'Unknown'],
  ]
  return <>
    <div class="grid grid-cols-3 gap-2">{values.map(([label,value])=>
      <AccountSummaryCard title={label}>{value}</AccountSummaryCard>)}</div>
    <div class="flex justify-center py-8"><Buttonish href={`/loans/${account.id}/edit`} variant="ghost" frame="modal">Edit loan details</Buttonish></div>
  </>
}
