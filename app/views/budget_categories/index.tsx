import { Buttonish, Icon } from '../../components/DS/buttonish'
import { currencyData, formatMoney } from '../../../lib/money'
import { budgetMonthName, budgetParam, uncategorizedBudgetCategoryId, type Budget } from '../../models/budget'
import { allocationSummary, maxBudgetAllocation, type BudgetCategory } from '../../models/budget_category'
import { BudgetCategoryForm } from './_budget_category_form'

type Summary = ReturnType<typeof allocationSummary>
export type CategoryEstimates = Map<string,{median:string;average:string}>
export const budgetAllocationProgressId = (id:string)=>`allocation_progress_budget_${id}`
export const unallocatedBudgetId = (id:string)=>`uncategorized_budget_category_form_budget_${id}`
export const confirmAllocationId = (id:string)=>`confirm_button_budget_${id}`

export function BudgetAllocationProgress({budget,summary}: {budget:Budget;summary:Summary}) {
  const {allocated,budgeted,remaining,percent} = summary
  const over = remaining.isNegative()
  const width = over?100:Math.min(100,Math.max(0,percent.toNumber()))
  return <div class="space-y-2 mb-6" id={budgetAllocationProgressId(budget.id)}>
    <div class="flex items-center gap-2">
      <span class={`rounded-full w-1.5 h-1.5 ${over?'bg-red-500':allocated.gt(0)?'bg-gray-900':'bg-gray-100'}`} />
      <p class="text-sm">{over?'> 100% set':`${percent.toFixed(0)}% set`}</p>
      <p class="ml-auto text-sm"><span class={over?'text-red-500':'text-primary'}>{formatMoney(allocated,budget.currency)}</span>
        <span class="text-secondary"> / </span><span class="text-secondary">{formatMoney(budgeted,budget.currency)}</span></p>
    </div>
    <div class="relative h-1.5 rounded-2xl bg-gray-100"><div class={`absolute inset-0 rounded-2xl ${over?'bg-red-500':'bg-gray-900'}`} style={`width:${width}%`} /></div>
    <p class="text-sm">{over
      ? <span class="text-secondary">Budget exceeded by <span class="text-red-500">{formatMoney(remaining.abs(),budget.currency)}</span></span>
      : <><span class="text-primary">{formatMoney(remaining,budget.currency)}</span><span class="text-secondary"> left to allocate</span></>}
    </p>
  </div>
}

export function UnallocatedBudget({budget,summary,average,currency}: {budget:Budget;summary:Summary;average:string;currency:string}) {
  const code = currencyData(currency)
  return <div id={unallocatedBudgetId(budget.id)} class="flex items-center gap-3">
    <span class="w-1 h-3 shrink-0 rounded-xl bg-gray-500" />
    <label for="uncategorized" class="min-w-0 text-sm mr-3"><span class="block text-primary font-medium">Uncategorized</span>
      <span class="block text-secondary">{formatMoney(average,currency,{precision:0})}/m avg</span></label>
    <div class="ml-auto form-field w-[120px]"><div class="flex items-center">
      <span class="text-subdued text-sm mr-2">{code.symbol}</span><input id="uncategorized" disabled
        class="form-field__input text-right" value={summary.remaining.isNegative()?'0':summary.remaining.toFixed(code.default_precision)} />
    </div></div>
  </div>
}

export function ConfirmAllocation({budget,summary,path}: {budget:Budget;summary:Summary;path:string}) {
  return <div id={confirmAllocationId(budget.id)}>
    {summary.valid ? <Buttonish href={path} classes="w-full justify-center">Confirm</Buttonish>
      : <button type="button" disabled class="button w-full justify-center disabled:opacity-50">Confirm</button>}
  </div>
}

export function BudgetAllocationWizard({budget,categories,estimates,currency,error}: {
  budget:Budget;categories:BudgetCategory[];estimates:CategoryEstimates;currency:string;error?:{id:string;message:string}
}) {
  const path = '/budgets/'+budgetParam(budget.month)
  const summary = allocationSummary(budget,categories)
  const roots = categories.filter((category)=>!category.parent_id)
  const renderForm = (category:BudgetCategory)=><BudgetCategoryForm budget={budget} category={category} path={path}
    median={estimates.get(category.id)?.median??'0'} max={maxBudgetAllocation(category,categories)}
    error={category.allocationId===error?.id?error.message:undefined} />
  return <div class="mx-auto max-w-lg space-y-5">
    <nav class="flex items-center justify-between gap-3 text-sm"><a href={`${path}/edit`} class="link">Back</a>
      <p class="font-medium">{budgetMonthName(budget.month)}</p><a href={path} class="link">Cancel</a></nav>
    <header class="text-center space-y-2"><h1 class="text-3xl font-medium">Edit your category budgets</h1>
      <p class="text-sm text-secondary">Adjust category budgets to set spending limits. Unallocated funds will be automatically assigned as uncategorized.</p></header>
    <div class="max-w-md mx-auto space-y-4">
      {!roots.length ? <div class="py-8 text-center text-sm text-secondary">No categories yet. <a class="link" href="/categories">Edit categories</a></div> : <>
        <BudgetAllocationProgress budget={budget} summary={summary} />
        {roots.map((root)=><div class="space-y-4">
          {renderForm(root)}
          {categories.filter((category)=>category.parent_id===root.id).map((category)=><div class="w-full flex items-start gap-4 pt-1">
            <div class="ml-4 text-subdued"><Icon name="corner-down-right" color="current" /></div>{renderForm(category)}
          </div>)}
        </div>)}
        <UnallocatedBudget budget={budget} summary={summary} currency={currency} average={estimates.get(uncategorizedBudgetCategoryId)?.average??'0'} />
        <ConfirmAllocation budget={budget} path={path} summary={summary} />
      </>}
    </div>
  </div>
}
