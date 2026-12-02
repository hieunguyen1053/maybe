import { formatMoney, Money } from '../../../lib/money'
import type { Budget } from '../../models/budget'
import type { IncomeStatementPeriod } from '../../models/income_statement'

export function BudgetedSummary({budget,actuals}:{budget:Budget;actuals:IncomeStatementPeriod}) {
  const sections = [
    {title:'Expected income',expected:budget.expected_income,actual:actuals.income.total,verb:'earned',fill:'bg-green-500',overFill:'bg-green-500',overText:'text-green-500'},
    {title:'Budgeted',expected:budget.budgeted_spending,actual:actuals.expenses.total,verb:'spent',fill:'bg-inverse',overFill:'bg-destructive',overText:'text-destructive'},
  ]
  return <div class="bg-container rounded-xl shadow-border-xs">
    {sections.map(({title,expected,actual,verb,fill,overFill,overText})=>{
      if (expected===null) return <section class="p-4 border-b border-secondary last:border-b-0">
        <h3 class="text-sm text-secondary mb-2">{title}</h3>
        <p class="mb-2 text-xl font-medium text-subdued" aria-label="Amount not set">—</p>
        <p class="text-sm text-secondary">{formatMoney(actual,budget.currency)} {verb}</p>
      </section>
      const target = new Money(expected)
      const value = actual
      const remaining = target.minus(value)
      const over = remaining.isNegative()
      const divisor = over && verb==='spent' ? value : target
      const progress = divisor.gt(0) ? (over?remaining.abs():value).div(divisor).times(100).toNumber() : over?100:0
      const width = Math.max(0,Math.min(100,progress))
      return <section class="p-4 border-b border-secondary last:border-b-0">
        <h3 class="text-sm text-secondary mb-2">{title}</h3>
        <p class="mb-2 text-xl font-medium text-primary">{formatMoney(expected,budget.currency)}</p>
        <div class="flex h-1.5 mb-3 gap-1" aria-hidden="true">
          <div class={`rounded-md h-1.5 ${fill}`} style={`width:${over?100-width:width}%`} />
          <div class={`rounded-md h-1.5 ${over?overFill:'bg-surface-inset'}`} style={`width:${over?width:100-width}%`} />
        </div>
        <div class="flex justify-between text-sm">
          <p class="text-secondary">{formatMoney(actual,budget.currency)} {verb}</p>
          <p class={`font-medium ${over?overText:'text-primary'}`}>{formatMoney(remaining.abs(),budget.currency)} {over?'over':'left'}</p>
        </div>
      </section>
    })}
  </div>
}
