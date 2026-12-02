import { Buttonish, Icon, TurboFrame } from '../../components/DS/buttonish'
import { Tabs } from '../../components/DS/tabs'
import { budgetMonthName, budgetParam, shiftBudgetMonth, uncategorizedBudgetCategoryId } from '../../models/budget'
import type { Category } from '../../models/ledger'
import type { Dashboard } from '../../services/finance_compute'
import { formatMoney, Money } from '../../../lib/money'

export type Budget = { expected_income: string; budgeted_spending: string; currency:string; initialized:number }
export type Allocation = { category_id: string; amount: string }

export function BudgetPicker({ year,minMonth,currentMonth }: { year: number; minMonth:string;currentMonth:string }) {
  const current = currentMonth
  const previousYearLast=`${year-1}-12`
  const nextYearFirst=`${year+1}-01`
  return <div class="bg-container shadow-border-xs p-3 rounded-xl min-w-52 space-y-3" id="budget-picker">
    <div class="flex items-center justify-between">{previousYearLast>=minMonth ? <Buttonish href={`/budgets/picker?year=${year-1}`} frame="budget_picker" icon="chevron-left" variant="icon"
      label="Previous year" /> : <span class="w-9 h-9" />}
      <span class="font-medium">{year}</span>
      {nextYearFirst<=current ? <Buttonish href={`/budgets/picker?year=${year+1}`} frame="budget_picker" icon="chevron-right" variant="icon" label="Next year" />
        : <span class="w-9 h-9" />}</div>
    <div class="grid grid-cols-3 gap-1 text-center">{Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2,'0')}`).map((month) =>
      month >= minMonth && month <= current ? <Buttonish href={'/budgets/' + budgetParam(month)} frame="_top" variant="ghost">{budgetParam(month).slice(0,3)}</Buttonish>
        : <span class="px-3 py-2 text-sm text-subdued">{budgetParam(month).slice(0,3)}</span>)}
    </div>
  </div>
}

function Summary({ fields, currency }: { fields: [string,string][]; currency: string }) {
  return <dl class="bg-container rounded-xl shadow-border-xs">{fields.map(([label,value]) =>
    <div class="flex items-center justify-between gap-3 px-4 py-3 border-b border-tertiary last:border-b-0">
      <dt class="text-sm text-secondary">{label}</dt><dd class="text-sm font-medium">{formatMoney(value, currency)}</dd>
    </div>)}</dl>
}

export function BudgetView({ month, currentMonth, budget, allocations, categories, report, tab, minMonth }: {
  month: string; currentMonth:string;budget: Budget | null; allocations: Allocation[]; categories: Category[]; report: Dashboard; tab?: string; minMonth:string
}) {
  const path = '/budgets/' + budgetParam(month)
  const current = currentMonth
  const currency = budget?.currency ?? report.currency
  const allocation = new Map(allocations.map((item) => [item.category_id, new Money(item.amount)]))
  const roots = categories.filter((category) => !category.parent_id)
  const allocated = roots.reduce((sum, category) => sum.plus(allocation.get(category.id) ?? 0), new Money(0))
  const budgeted = new Money(budget?.budgeted_spending ?? 0)
  const initialized = Boolean(budget?.initialized)
  const remaining = budgeted.minus(report.expenses)
  const toAllocate = budgeted.minus(allocated)
  const allocationsValid=initialized&&!toAllocate.isNegative()&&allocated.gt(0)
  const actual = (category: Category) => new Money(report.spent[category.id] ?? 0)
  const groupedActual = (category:Category) => category.parent_id ? actual(category) :
    categories.filter((item)=>item.id===category.id||item.parent_id===category.id).reduce((sum,item)=>sum.plus(actual(item)),new Money(0))
  const segments = allocationsValid ? categories.filter((category)=>!actual(category).isZero())
    .map((category) => ({ id: category.id, amount: actual(category).toFixed(), color: category.color }))
    : [{id:'unused',amount:'1',color:'var(--budget-unused-fill)'}]
  const uncategorized = new Money(report.spent.uncategorized ?? 0)
  if (allocationsValid&&!uncategorized.isZero()) segments.push({ id: 'uncategorized', amount: uncategorized.toFixed(), color: '#737373' })
  if (allocationsValid&&remaining.gt(0)) segments.push({ id: 'unused', amount: remaining.toFixed(), color: 'var(--budget-unused-fill)' })
  if (allocationsValid&&!segments.length) segments.push({ id: 'unused', amount: '1', color: 'var(--budget-unused-fill)' })
  return <div class="pb-12">
    <div class="flex items-center gap-1 mb-4"><div class="flex items-center gap-2">
      {shiftBudgetMonth(month,-1)>=minMonth ? <Buttonish href={'/budgets/' + budgetParam(shiftBudgetMonth(month,-1))} icon="chevron-left" variant="icon" label="Previous month" /> :
        <span class="text-subdued"><Icon name="chevron-left" color="current" /></span>}
      {month < current ? <Buttonish href={'/budgets/' + budgetParam(shiftBudgetMonth(month,1))} icon="chevron-right" variant="icon" label="Next month" />
        : <span class="text-subdued"><Icon name="chevron-right" color="current" /></span>}
    </div><details class="relative"><summary class="list-none flex items-center gap-2 cursor-pointer rounded-md p-2 font-medium">{budgetMonthName(month)}<Icon name="chevron-down" /></summary>
      <div class="absolute z-20"><TurboFrame id="budget_picker" source={`/budgets/picker?year=${month.slice(0,4)}`}><BudgetPicker year={Number(month.slice(0,4))} minMonth={minMonth} currentMonth={currentMonth} /></TurboFrame></div></details>
      <div class="ml-auto"><Buttonish href={'/budgets/' + budgetParam(current)} variant="outline">Today</Buttonish></div>
    </div>
    <div class="flex flex-col items-start gap-4 md:flex-row">
      <div class="w-full md:max-w-[300px] space-y-4">
        <div class="h-[300px] bg-container rounded-xl shadow-border-xs p-8">
          {toAllocate.lt(0) ? <div class="h-full flex flex-col items-center justify-center gap-3"><Icon name="triangle-alert" color="warning" />
            <p class="font-medium">Budget over-allocated</p><p class="text-sm text-secondary">{formatMoney(toAllocate.abs(), currency)} over budget</p>
            <Buttonish href={path + '/budget_categories'} variant="outline">Edit categories</Buttonish></div> :
          <div class="relative h-full" data-controller="donut-chart" data-donut-chart-segments-value={JSON.stringify(segments)}>
            <div class="absolute inset-0 pointer-events-none" data-donut-chart-target="chartContainer"></div>
            <div class="flex justify-center items-center h-full" data-donut-chart-target="contentContainer">
              <div class="flex flex-col items-center" data-donut-chart-target="defaultContent">
                {initialized ? <><div class="text-gray-600 text-sm mb-2">Spent</div>
                  <div class={`mb-2 text-3xl font-medium ${remaining.lt(0) ? 'text-red-500' : 'text-primary'}`}>{formatMoney(report.expenses, currency)}</div>
                  <Buttonish href={path + '/edit'} variant="secondary">of {formatMoney(budgeted, currency)}</Buttonish></> :
                  <><div class="text-subdued text-3xl mb-2">{formatMoney('0', currency)}</div><Buttonish href={path + '/edit'} icon="plus">New budget</Buttonish></>}
              </div>
              {roots.map((root) => <div id={'segment_' + root.id} class="hidden"><p class="text-sm text-secondary">{root.name}</p><p class="text-2xl">{formatMoney(actual(root), currency)}</p></div>)}
              <div id="segment_unused" class="hidden"><p class="text-sm text-secondary">Unused</p><p class="text-2xl">{formatMoney(remaining, currency)}</p></div>
            </div>
          </div>}
        </div>
        {initialized && toAllocate.gt(0) ? <Tabs active={tab === 'actuals' ? 'actuals' : 'budgeted'} tabs={[
          { id: 'budgeted', name: 'Budgeted', content: <Summary currency={currency} fields={[[ 'Expected income',budget?.expected_income ?? '0'],['Budgeted spending',budgeted.toFixed()],['Available to allocate',toAllocate.toFixed()]]} /> },
          { id: 'actuals', name: 'Actual', content: <Summary currency={currency} fields={[[ 'Income',report.income],['Spending',report.expenses]]} /> },
        ]} /> : <Summary currency={currency} fields={[[ 'Income',report.income],['Spending',report.expenses]]} />}
      </div>
      <div class="w-full grow bg-container rounded-xl shadow-border-xs p-4">
        <div class="flex items-center justify-between mb-4"><h2 class="text-lg font-medium">Categories</h2>
          {initialized && <Buttonish href={path + '/budget_categories'} variant="secondary" icon="settings">Edit</Buttonish>}</div>
        <div class="bg-container-inset rounded-xl p-1">
          <div class="flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-secondary uppercase">
            <p>Categories</p><span>·</span><p>{categories.length}</p><p class="ml-auto">Amount</p></div>
          <div class="bg-container py-1 shadow-border-xs rounded-md">
            {roots.length ? [...roots.flatMap((root) => [root,...categories.filter((category) => category.parent_id === root.id)]), {
              id:uncategorizedBudgetCategoryId,name:'Uncategorized',classification:'expense' as const,color:'#737373',icon:'tag',parent_id:null,
            }].map((category) =>
              <a href={path + '/budget_categories/' + category.id} data-turbo-frame="drawer" class={`flex items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-container-hover ${category.parent_id ? 'pl-9' : ''}`}>
                <span class="font-medium">{category.name}</span><span>{formatMoney(category.id===uncategorizedBudgetCategoryId ? uncategorized : groupedActual(category), currency)}</span>
              </a>) : <div class="py-8 flex flex-col items-center gap-2"><p class="text-sm">No categories yet</p>
                <Buttonish href="/categories" variant="outline">Edit categories</Buttonish></div>}
          </div>
        </div>
      </div>
    </div>
  </div>
}
