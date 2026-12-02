import { Buttonish, Icon, TurboFrame } from '../../components/DS/buttonish'
import { Tabs } from '../../components/DS/tabs'
import { budgetMonthName, budgetParam, shiftBudgetMonth, uncategorizedBudgetCategoryId, type Budget } from '../../models/budget'
import { allocationSummary, budgetCategorySpending, type BudgetCategory } from '../../models/budget_category'
import type { Category } from '../../models/ledger'
import type { Dashboard } from '../../services/finance_compute'
import { formatMoney, Money } from '../../../lib/money'
import { BudgetCategoryRow } from '../budget_categories/_budget_category'
import type { CategoryEstimates } from '../budget_categories/index'
import { BudgetActualsSummary } from './_actuals_summary'
import { BudgetedSummary } from './_budgeted_summary'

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

export function BudgetView({currentMonth,budget,categories,incomeStatementCategories,report,tab,minMonth,estimates}: {
  currentMonth:string;budget:Budget;categories:BudgetCategory[];incomeStatementCategories:Category[];report:Dashboard
  tab?:string;minMonth:string;estimates:CategoryEstimates
}) {
  const {month,currency} = budget
  const path = '/budgets/' + budgetParam(month)
  const current = currentMonth
  const roots = categories.filter((category) => !category.parent_id)
  const {budgeted,remaining:toAllocate,valid:allocationsValid} = allocationSummary(budget,categories)
  const initialized = Boolean(budget.initialized)
  const remaining = budgeted.minus(report.expenses)
  const actual = (category:BudgetCategory)=>budgetCategorySpending(category,incomeStatementCategories,report.spent)
  const row = (category:BudgetCategory)=><BudgetCategoryRow id={category.allocationId} path={path} name={category.name} color={category.color} icon={category.icon}
    actual={actual(category)} planned={new Money(category.amount)} currency={category.currency}
    initialized={initialized} median={estimates.get(category.id)?.median??'0'} />
  const unused = 'var(--budget-unallocated-fill)'
  const segments = allocationsValid ? categories.map((category)=>({id:category.allocationId,amount:actual(category).toFixed(),color:category.color}))
    : [{id:'unused',amount:'1',color:unused}]
  const uncategorized = new Money(report.spent.uncategorized ?? 0)
  if (allocationsValid&&remaining.gt(0)) segments.push({id:'unused',amount:remaining.toFixed(),color:unused})
  const actuals = <BudgetActualsSummary report={report} categories={incomeStatementCategories} currency={currency} />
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
              {categories.map((category)=><div id={`segment_${category.allocationId}`} class="hidden">
                <div class="flex flex-col gap-2 items-center">
                  <span class="text-sm text-secondary">{category.name}</span>
                  <span class={`text-3xl font-medium ${actual(category).gt(category.amount)?'text-red-500':'text-primary'}`}>
                    {formatMoney(actual(category),category.currency)}
                  </span>
                  <Buttonish href={`${path}/budget_categories`} variant="secondary" icon="pencil">of {formatMoney(category.amount,category.currency,{precision:0})}</Buttonish>
                </div>
              </div>)}
              <div id="segment_unused" class="hidden"><p class="text-sm text-secondary">Unused</p><p class="text-2xl">{formatMoney(remaining, currency)}</p></div>
            </div>
          </div>}
        </div>
        {initialized && toAllocate.gt(0) ? <Tabs active={tab === 'actuals' ? 'actuals' : 'budgeted'} tabs={[
          {id:'budgeted',name:'Budgeted',content:<BudgetedSummary budget={budget} report={report} />},
          {id:'actuals',name:'Actual',content:actuals},
        ]} /> : actuals}
      </div>
      <div class="w-full grow bg-container rounded-xl shadow-border-xs p-4">
        <div class="flex items-center justify-between mb-4"><h2 class="text-lg font-medium">Categories</h2>
          {initialized && <Buttonish href={path + '/budget_categories'} variant="secondary" icon="settings">Edit</Buttonish>}</div>
        <div class="bg-container-inset rounded-xl p-1">
          <div class="flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-secondary uppercase">
            <p>Categories</p><span>·</span><p>{categories.length}</p><p class="ml-auto">Amount</p></div>
          <div class="bg-container py-1 shadow-border-xs rounded-md">
            {roots.length ? <>
              {roots.map((category)=><div class="border-b border-tertiary">
                {row(category)}
                {categories.filter((child)=>child.parent_id===category.id).map((child)=><div class="flex items-center pl-8 text-subdued">
                  <Icon name="corner-down-right" color="current" />{row(child)}
                </div>)}
              </div>)}
              <BudgetCategoryRow id={uncategorizedBudgetCategoryId} path={path} name="Uncategorized" color="#737373" icon="tag"
                actual={uncategorized} planned={toAllocate.isNegative()?new Money(0):toAllocate} currency={report.currency}
                initialized={initialized} median={estimates.get(uncategorizedBudgetCategoryId)?.median??'0'} />
            </> : <div class="py-8 flex flex-col items-center gap-2"><p class="text-sm">No categories yet</p>
                <Buttonish href="/categories" variant="outline">Edit categories</Buttonish></div>}
          </div>
        </div>
      </div>
    </div>
  </div>
}
