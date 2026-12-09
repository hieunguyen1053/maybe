import { decimal, Money } from '../../lib/money'
import { InputError } from './application_record'
import { saveManualAccount, type ExistingManualAccount } from './account/manual_form'
import type { JobQueue } from '../jobs/dispatch'

export const loanRateTypes = [
  { value:'fixed', label:'Fixed' }, { value:'variable', label:'Variable' }, { value:'adjustable', label:'Adjustable' },
]
export const loanSubtypes = [
  { value:'mortgage', label:'Mortgage' }, { value:'student', label:'Student Loan' },
  { value:'auto', label:'Auto Loan' }, { value:'other', label:'Other Loan' },
]

export function loanNumber(value: unknown) {
  if ((typeof value !== 'string' && typeof value !== 'number') || value === '') return null
  try { return decimal(value,'Loan detail',4) } catch { return null }
}

export function monthlyLoanPayment(principal: string, details: Record<string,unknown>) {
  const interest = loanNumber(details.interest_rate)
  const term = loanNumber(details.term_months)
  if (details.rate_type !== 'fixed' || !interest || !term?.isInteger()) return null
  const amount = new Money(principal)
  if (amount.isZero() || term.isZero()) return '0'
  const monthlyRate = interest.div(1200)
  if (monthlyRate.isZero()) return amount.div(term).toFixed(0)
  const denominator = new Money(1).minus(new Money(1).plus(monthlyRate).pow(term.negated()))
  const payment = amount.times(monthlyRate).div(denominator)
  return payment.isFinite() ? payment.toFixed(0) : null
}

export const loanDetailParsers = {
  initial_balance: (value:string) => decimal(value,'Original loan balance').toFixed(),
  interest_rate: (value:string) => {
    const rate = decimal(value,'Interest rate',3)
    if (rate.abs().gte(10000000)) throw new InputError('Interest rate is outside the supported range.')
    return rate.toFixed()
  },
  term_months: (value:string) => {
    const term = decimal(value,'Term (months)',48)
    if (!term.isInteger() || term.lt(-2147483648) || term.gt(2147483647)) throw new InputError('Term (months) must be a whole number.')
    return term.toFixed()
  },
  rate_type: (value:string) => {
    if (!loanRateTypes.some((type)=>type.value===value)) throw new InputError('Select a valid rate type.')
    return value
  },
}

export function saveLoan(db: D1Database, input: Record<string,unknown>, existing?: ExistingManualAccount, queue?:JobQueue) {
  return saveManualAccount(db,input,'loan',loanDetailParsers,existing,loanSubtypes.map(({value})=>value),queue)
}
