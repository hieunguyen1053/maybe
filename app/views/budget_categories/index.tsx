import { Buttonish, Icon } from '../../components/DS/buttonish'
import { currencyData, formatMoney } from '../../../lib/money'
import { budgetParam, uncategorizedBudgetCategoryId, type Budget } from '../../models/budget'
import { allocationSummary, maxBudgetAllocation, type BudgetCategory } from '../../models/budget_category'
import { BudgetCategoryForm } from './_budget_category_form'
import { NoBudgetCategories } from './_no_categories'

type Summary = ReturnType<typeof allocationSummary>
export type CategoryEstimates = Map<string,{median:string;average:string}>
export const budgetAllocationProgressId = (id:string)=>`allocation_progress_budget_${id}`
export const unallocatedBudgetId = (id:string)=>`uncategorized_budget_category_form_budget_${id}`
export const confirmAllocationId = (id:string)=>`confirm_button_budget_${id}`

export function BudgetAllocationProgress({budget,summary,locale='en'}: {budget:Budget;summary:Summary;locale?:string}) {
  const {allocated,budgeted,remaining,percent} = summary
  const over = remaining.isNegative()
  const width = over?100:percent.toNumber()
  return <div class="space-y-2 mb-6" id={budgetAllocationProgressId(budget.id)}>
    <div class="flex items-center gap-2">
      <span class={`rounded-full w-1.5 h-1.5 ${over?'bg-red-500 theme-dark:bg-red-400':allocated.gt(0)?'bg-gray-900 theme-dark:bg-gray-300':'bg-gray-100 theme-dark:bg-gray-700'}`} />
      <p class="text-sm">{over?'> 100% set':`${percent.toFixed(0)}% set`}</p>
      <p class="ml-auto text-sm"><span class={over?'text-red-500 theme-dark:text-red-400':'text-primary'}>{formatMoney(allocated,budget.currency,{locale})}</span>
        <span class="text-secondary"> / </span><span class="text-secondary">{formatMoney(budgeted,budget.currency,{locale})}</span></p>
    </div>
    <div class="relative h-1.5 rounded-2xl bg-gray-100 theme-dark:bg-gray-700"><div class={`absolute inset-0 rounded-2xl ${over?'bg-red-500 theme-dark:bg-red-400':'bg-gray-900 theme-dark:bg-gray-300'}`} style={`width:${width}%`} /></div>
    <p class="text-sm">{over
      ? <span class="text-secondary">Budget exceeded by <span class="text-red-500 theme-dark:text-red-400">{formatMoney(remaining.abs(),budget.currency,{locale})}</span></span>
      : <><span class="text-primary">{formatMoney(remaining,budget.currency,{locale})}</span><span class="text-secondary"> left to allocate</span></>}
    </p>
  </div>
}

export function UnallocatedBudget({budget,summary,average,currency,locale='en'}: {budget:Budget;summary:Summary;average:string;currency:string;locale?:string}) {
  const code = currencyData(currency)
  return <div id={unallocatedBudgetId(budget.id)} class="flex items-center gap-3">
    <span class="w-1 h-3 shrink-0 rounded-xl bg-gray-500" />
    <label for="uncategorized" class="min-w-0 text-sm mr-3"><span class="block text-primary font-medium">Uncategorized</span>
      <span class="block text-secondary">{formatMoney(average,currency,{precision:0,locale})}/m avg</span></label>
    <div class="ml-auto form-field w-[120px]"><div class="flex items-center">
      <span class="text-subdued text-sm mr-2">{code.symbol}</span><input id="uncategorized" disabled
        class="form-field__input text-right" value={summary.remaining.isNegative()?'0':summary.remaining.toFixed()} />
    </div></div>
  </div>
}

export function ConfirmAllocation({budget,summary,path}: {budget:Budget;summary:Summary;path:string}) {
  return <div id={confirmAllocationId(budget.id)}>
    {summary.valid ? <Buttonish href={path} classes="w-full justify-center">Confirm</Buttonish>
      : <button type="button" disabled class="button w-full justify-center disabled:opacity-50">Confirm</button>}
  </div>
}

export function BudgetAllocationWizard({budget,categories,hasCategories,summary,estimates,currency,error,locale='en'}: {
  budget:Budget;categories:BudgetCategory[];hasCategories:boolean;summary:Summary;estimates:CategoryEstimates;currency:string;error?:{id:string;message:string};locale?:string
}) {
  const path = '/budgets/'+budgetParam(budget.month)
  const roots = categories.filter((category)=>!category.parent_id)
  const renderForm = (category:BudgetCategory)=><BudgetCategoryForm budget={budget} category={category} path={path} locale={locale}
    median={estimates.get(category.id)?.median??'0'} max={maxBudgetAllocation(category,categories)}
    error={category.allocationId===error?.id?error.message:undefined} />
  return <div class="space-y-6">
    <header class="text-center space-y-2"><h1 class="text-3xl text-primary font-medium">Edit your category budgets</h1>
      <p class="text-sm text-secondary max-w-md mx-auto">Adjust category budgets to set spending limits. Unallocated funds will be automatically assigned as uncategorized.</p></header>
    <div class="max-w-lg mx-auto">
      {!hasCategories ? <div class="bg-container shadow-border-xs rounded-lg p-4"><NoBudgetCategories /></div> : <div class="max-w-md mx-auto">
        <BudgetAllocationProgress budget={budget} summary={summary} locale={locale} />
        <div class="space-y-4 mb-4">
          {roots.map((root)=><div class="space-y-4">
            {renderForm(root)}
            {categories.filter((category)=>category.parent_id===root.id).map((category)=><div class="w-full flex items-center gap-4">
              <div class="ml-4 text-subdued"><Icon name="corner-down-right" color="current" /></div>{renderForm(category)}
            </div>)}
          </div>)}
          <UnallocatedBudget budget={budget} summary={summary} currency={currency} locale={locale} average={estimates.get(uncategorizedBudgetCategoryId)?.average??'0'} />
        </div>
        <ConfirmAllocation budget={budget} path={path} summary={summary} />
      </div>}
    </div>
  </div>
}
