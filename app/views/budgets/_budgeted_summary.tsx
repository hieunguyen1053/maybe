import { formatMoney, Money } from '../../../lib/money'
import type { Budget } from '../../models/budget'
import type { IncomeStatementPeriod } from '../../models/income_statement'

export function BudgetedSummary({budget,actuals,locale='en'}:{budget:Budget;actuals:IncomeStatementPeriod;locale?:string}) {
  const sections = [
    {title:'Expected income',expected:budget.expected_income,actual:actuals.income.total,verb:'earned',fill:'bg-green-500',overFill:'bg-green-500',overText:'text-green-500'},
    {title:'Budgeted',expected:budget.budgeted_spending,actual:actuals.expenses.total,verb:'spent',fill:'bg-inverse',overFill:'bg-destructive',overText:'text-destructive'},
  ]
  return <div class="bg-container rounded-xl shadow-border-xs">
    {sections.map(({title,expected,actual,verb,fill,overFill,overText})=>{
      if (expected===null) return <section class="p-4 border-b border-secondary last:border-b-0">
        <h3 class="text-sm text-secondary mb-2">{title}</h3>
        <p class="mb-2 text-xl font-medium text-subdued" aria-label="Amount not set">—</p>
        <p class="text-sm text-secondary">{formatMoney(actual,budget.currency,{locale})} {verb}</p>
      </section>
      const target = new Money(expected)
      const value = actual
      const remaining = target.minus(value)
      const over = remaining.isNegative()
      const denominator = over && verb==='spent' ? value : target
      const progress = over
        ? denominator.isZero()?Infinity:remaining.abs().div(denominator).times(100).toNumber()
        : target.gt(0)?value.div(target).times(100).toNumber():0
      return <section class="p-4 border-b border-secondary last:border-b-0">
        <h3 class="text-sm text-secondary mb-2">{title}</h3>
        <p class="mb-2 text-xl font-medium text-primary">{formatMoney(expected,budget.currency,{locale})}</p>
        <div class="flex h-1.5 mb-3 gap-1" aria-hidden="true">
          <div class={`rounded-md h-1.5 ${fill}`} style={`width:${over?100-progress:progress}%`} />
          <div class={`rounded-md h-1.5 ${over?overFill:'bg-surface-inset'}`} style={`width:${over?progress:100-progress}%`} />
        </div>
        <div class="flex justify-between text-sm">
          <p class="text-secondary">{formatMoney(actual,budget.currency,{locale})} {verb}</p>
          <p class={`font-medium ${over?overText:'text-primary'}`}>{formatMoney(remaining.abs(),budget.currency,{locale})} {over?'over':'left'}</p>
        </div>
      </section>
    })}
  </div>
}
