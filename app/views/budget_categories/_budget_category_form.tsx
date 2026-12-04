import { currencyData, currencyStep, formatMoney, Money } from '../../../lib/money'
import type { Budget } from '../../models/budget'
import type { BudgetCategory } from '../../models/budget_category'
import { Notice } from '../layouts/application'

export function budgetAllocationInputId(id:string) { return `budgeted_spending_budget_category_${id}` }
export function budgetAllocationErrorId(id:string) { return `error_budget_category_${id}` }

export function BudgetCategoryForm({budget,category,path,median,max,error,locale='en'}: {
  budget:Budget;category:BudgetCategory;path:string;median:string;max?:string;error?:string;locale?:string
}) {
  const currency = currencyData(budget.currency)
  return <div id={`form_budget_category_${category.allocationId}`} class="w-full">
    <div class="flex gap-3">
      <div class="w-1 h-3 rounded-xl mt-1 shrink-0" style={`background-color:${category.color}`} />
      <label for={budgetAllocationInputId(category.allocationId)} class="min-w-0 text-sm mr-3">
        <span class="block text-primary font-medium mb-0.5">{category.name}</span>
        <span class="block text-secondary">{formatMoney(median,category.currency,{precision:0,locale})}/m avg</span>
      </label>
      <form method="post" action={`${path}/budget_categories/${category.allocationId}`} data-controller="auto-submit-form" class="ml-auto">
        <input type="hidden" name="_method" value="patch" />
        <div class="form-field w-[120px]"><div class="flex items-center">
          <span class="text-secondary text-sm mr-2">{currency.symbol}</span>
          <input id={budgetAllocationInputId(category.allocationId)} name="budget_category[budgeted_spending]" type="number"
            class="form-field__input text-right [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
            placeholder="0" min={0} max={max} step={currencyStep(budget.currency)}
            value={new Money(category.amount).toFixed()} data-auto-submit-form-target="auto" />
        </div></div>
      </form>
    </div>
    <div id={budgetAllocationErrorId(category.allocationId)}><Notice message={error} error /></div>
  </div>
}
