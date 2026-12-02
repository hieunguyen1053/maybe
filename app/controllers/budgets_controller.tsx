import { Hono, type Context } from 'hono'
import { familyToday, first, rows } from '../models/application_record'
import { form, redirect, render } from './application_controller'
import { monthValue, saveBudget, saveBudgetCategory, type Category } from '../models/ledger'
import { budgetEstimates, budgetMonth, budgetMonthName, budgetParam, categoryBudgetEstimates, ensureBudget, oldestBudgetMonth, uncategorizedBudgetCategoryId } from '../models/budget'
import type { Environment } from '../../config/worker_types'
import { MoneyField, Panel } from '../views/layouts/application'
import { BudgetPicker, BudgetView, type Allocation, type Budget } from '../views/budgets/show'
import { BudgetCategoryShow } from '../views/budget_categories/show'
import { Buttonish, TurboFrame } from '../components/DS/buttonish'
import { Money, formatMoney } from '../../lib/money'

export const budgetRoutes = new Hono<Environment>()

async function selectedBudgetMonth(c:Context<Environment>,param:string) {
  return budgetMonth(param,(await familyToday(c.env.DB)).slice(0,7))
}

budgetRoutes.get('/budgets', async(c) => {
  const currentMonth=(await familyToday(c.env.DB)).slice(0,7)
  return redirect(c, '/budgets/' + budgetParam(monthValue(c.req.query('month') || currentMonth)))
})
budgetRoutes.get('/budgets/picker', async(c) => {
  const currentMonth=(await familyToday(c.env.DB)).slice(0,7)
  return c.html(<TurboFrame id="budget_picker"><BudgetPicker
    year={Number(c.req.query('year')) || Number(currentMonth.slice(0,4))} minMonth={await oldestBudgetMonth(c.env.DB)} currentMonth={currentMonth} /></TurboFrame>)
})
budgetRoutes.get('/budgets/:month_year', async (c) => {
  const month = await selectedBudgetMonth(c,c.req.param('month_year'))
  const db = c.env.DB
  if(month<await oldestBudgetMonth(db)) return c.notFound()
  await ensureBudget(db,month)
  const [report, budget, categories, allocations] = await Promise.all([
    c.env.COMPUTE.getByName('report').report(month),
    first<Budget>(db, 'SELECT * FROM budgets WHERE month=?', month),
    rows<Category>(db, "SELECT * FROM categories WHERE classification='expense' ORDER BY name"),
    rows<Allocation>(db, 'SELECT category_id,amount FROM budget_categories WHERE month=?', month),
  ])
  return render(c, 'Budgets', <BudgetView month={month} currentMonth={(await familyToday(db)).slice(0,7)} budget={budget} categories={categories} allocations={allocations} report={report} tab={c.req.query('tab')}
    minMonth={await oldestBudgetMonth(db)} />)
})
budgetRoutes.get('/budgets/:month_year/edit', async (c) => {
  const month = await selectedBudgetMonth(c,c.req.param('month_year'))
  if(month<await oldestBudgetMonth(c.env.DB)) return c.notFound()
  await ensureBudget(c.env.DB,month)
  const path = '/budgets/' + budgetParam(month)
  const [budget, estimates] = await Promise.all([
    first<Budget>(c.env.DB,'SELECT * FROM budgets WHERE month=?',month), budgetEstimates(c.env.DB),
  ])
  return render(c, 'Set up budget', <div class="mx-auto max-w-lg space-y-4">
    <header class="text-center space-y-2"><h1 class="text-3xl font-medium">Set up your budget</h1>
      <p class="text-sm text-secondary">Enter your monthly earnings and planned spending to set up your budget.</p></header>
    <Panel title={budgetMonthName(month)}><form method="post" action={path} data-controller="budget-form" class="grid gap-3">
    <input type="hidden" name="_method" value="patch" />
    <MoneyField name="budget[expected_income]" label="Expected income" value={budget?.initialized ? budget.expected_income : ''}
      currency={budget?.currency??'VND'} disableCurrency required />
    <MoneyField name="budget[budgeted_spending]" label="Budgeted spending" value={budget?.initialized ? budget.budgeted_spending : ''}
      currency={budget?.currency??'VND'} disableCurrency required />
    {estimates.income && estimates.spending && <label class="flex items-start gap-3 rounded-lg border border-secondary p-3 text-sm">
      <input type="checkbox" data-action="change->budget-form#toggleAutoFill"
        data-budget-form-income-param={JSON.stringify({key:'budget[expected_income]',value:estimates.income})}
        data-budget-form-spending-param={JSON.stringify({key:'budget[budgeted_spending]',value:estimates.spending})} />
      <span><strong>Autosuggest income and spending</strong><span class="block text-secondary mt-1">
        Based on transaction history. Review these estimates before continuing.</span></span>
    </label>}
    <div><Buttonish type="submit">Continue</Buttonish></div>
  </form></Panel></div>)
})
budgetRoutes.on(['PUT','PATCH','POST'], '/budgets/:month_year', async (c) => {
  const month = await selectedBudgetMonth(c,c.req.param('month_year'))
  const data = await form(c)
  await saveBudget(c.env.DB, { month, expected_income: data['budget[expected_income]'], budgeted_spending: data['budget[budgeted_spending]'] })
  return redirect(c, '/budgets/' + budgetParam(month) + '/budget_categories')
})
budgetRoutes.get('/budgets/:month_year/budget_categories', async (c) => {
  const month = await selectedBudgetMonth(c,c.req.param('month_year'))
  if(month<await oldestBudgetMonth(c.env.DB)) return c.notFound()
  await ensureBudget(c.env.DB,month)
  const path = '/budgets/' + budgetParam(month)
  const [categories, allocations, budget] = await Promise.all([
    rows<Category>(c.env.DB, "SELECT * FROM categories WHERE classification='expense' ORDER BY name"),
    rows<Allocation>(c.env.DB, 'SELECT category_id,amount FROM budget_categories WHERE month=?', month),
    first<{currency:string;budgeted_spending:string;initialized:number}>(c.env.DB, 'SELECT currency,budgeted_spending,initialized FROM budgets WHERE month=?', month),
  ])
  const allocated = new Map(allocations.map((row)=>[row.category_id,new Money(row.amount)]))
  const budgeted=new Money(budget?.budgeted_spending??0)
  const roots=categories.filter((category)=>!category.parent_id).sort((a,b)=>a.name.localeCompare(b.name))
  const orderedCategories=roots.flatMap((root)=>[root,...categories.filter((category)=>category.parent_id===root.id)
    .sort((a,b)=>a.name.localeCompare(b.name))])
  const allocatedSpending=roots.reduce((total,category)=>total.plus(allocated.get(category.id)??0),new Money(0))
  const availableToAllocate=budgeted.minus(allocatedSpending)
  const allocatedPercent=budgeted.gt(0)?allocatedSpending.times(100).div(budgeted).toNumber():0
  const allocationsValid=Boolean(budget?.initialized)&&!availableToAllocate.isNegative()&&allocatedSpending.gt(0)
  const maxAllocation = (category:Category) => {
    if(!category.parent_id) return undefined
    const parent = allocated.get(category.parent_id) ?? new Money(0)
    const siblings = categories.filter((item)=>item.parent_id===category.parent_id&&item.id!==category.id)
      .reduce((sum,item)=>sum.plus(allocated.get(item.id)??0),new Money(0))
    return Math.max(0,parent.minus(siblings).toNumber())
  }
  const estimates=await categoryBudgetEstimates(c.env.DB,categories.map(({id})=>id))
  return render(c, 'Edit budget categories', <div class="mx-auto max-w-lg space-y-5">
    <nav class="flex items-center gap-3 text-sm"><a href={path+'/edit'} class="text-green-700">1 · Setup</a><span class="text-secondary">→</span><span class="font-medium">2 · Categories</span></nav>
    <header class="text-center space-y-2"><h1 class="text-3xl font-medium">Edit your category budgets</h1>
      <p class="text-sm text-secondary">Adjust category budgets to set spending limits. Unallocated funds will be automatically assigned as uncategorized.</p></header>
    <Panel title="Categories"><div class="space-y-4">
    {budget && <div class="space-y-2 mb-6" id="budget_allocation_progress">
      <div class="flex items-center gap-2"><span class={`rounded-full w-1.5 h-1.5 ${availableToAllocate.isNegative()?'bg-red-500':allocatedSpending.gt(0)?'bg-gray-900':'bg-gray-100'}`} />
        <p class="text-sm">{availableToAllocate.isNegative()?'> 100% set':`${Math.round(allocatedPercent)}% set`}</p>
        <p class="ml-auto text-sm"><span class={availableToAllocate.isNegative()?'text-red-500':'text-primary'}>{formatMoney(allocatedSpending,budget.currency)}</span>
          <span class="text-secondary"> / </span><span class="text-secondary">{formatMoney(budgeted,budget.currency)}</span></p>
      </div>
      <div class="relative h-1.5 rounded-2xl bg-gray-100"><div class={`absolute inset-0 rounded-2xl ${availableToAllocate.isNegative()?'bg-red-500':'bg-gray-900'}`}
        style={`width:${availableToAllocate.isNegative()?100:Math.min(100,Math.max(0,allocatedPercent))}%;`} /></div>
      <p class="text-sm">{availableToAllocate.isNegative()
        ? <span class="text-secondary">Budget exceeded by <span class="text-red-500">{formatMoney(availableToAllocate.abs(),budget.currency)}</span></span>
        : <><span class="text-primary">{formatMoney(availableToAllocate,budget.currency)}</span><span class="text-secondary"> left to allocate</span></>}</p>
    </div>}
    {!categories.length ? <div class="py-8 text-center text-sm text-secondary">Create an expense category before allocating this budget.</div> : <>
    {orderedCategories.map((category) => <form method="post" action={path + '/budget_categories/' + category.id}
      data-controller="auto-submit-form" class={`flex items-end gap-2 ${category.parent_id?'ml-6':''}`}>
      <input type="hidden" name="_method" value="patch" />
      <div class="min-w-0 flex-1"><MoneyField ariaLabel={category.name} name="budget_category[budgeted_spending]" min={0}
        max={maxAllocation(category)??null} currency={budget?.currency??'VND'} disableCurrency autoSubmit containerClass="w-[120px]"
        inputClass="text-right [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
        value={allocations.find((row) => row.category_id === category.id)?.amount ?? '0'} />
        <p class="mt-1 text-xs text-secondary">{formatMoney(estimates.get(category.id)?.median ?? '0',budget?.currency ?? 'VND')}/m avg</p></div>
    </form>)}
    <div class="flex items-center gap-3 ml-6"><span class="w-1 h-3 rounded-xl bg-gray-500" />
      <div class="min-w-0 flex-1"><p class="text-sm font-medium">Uncategorized</p><p class="mt-1 text-xs text-secondary">Remaining budget is automatically assigned here.</p></div>
      <span class="text-sm font-medium">{formatMoney(availableToAllocate.isNegative()?'0':availableToAllocate,budget?.currency??'VND')}</span>
    </div>
    </>}
    {allocationsValid
      ? <Buttonish href={path} classes="w-full justify-center">Confirm</Buttonish>
      : <button type="button" disabled class="button w-full justify-center disabled:opacity-50">Confirm</button>}
    <div class="flex justify-between text-sm"><a class="link" href={path+'/edit'}>Back</a><a class="link" href={path}>Cancel</a></div>
  </div></Panel></div>)
})
budgetRoutes.get('/budgets/:month_year/budget_categories/:id', async (c) => {
  const month = await selectedBudgetMonth(c,c.req.param('month_year'))
  if(month<await oldestBudgetMonth(c.env.DB)) return c.notFound()
  const id = c.req.param('id')
  const uncategorizedId=id===uncategorizedBudgetCategoryId||id==='uncategorized'
  const db=c.env.DB
  const [budget,categories,report,allocations]=await Promise.all([
    first<Budget>(db,'SELECT * FROM budgets WHERE month=?',month),
    rows<Category>(db,"SELECT * FROM categories WHERE classification='expense' ORDER BY name"),
    c.env.COMPUTE.getByName('report').report(month),
    rows<Allocation>(db,'SELECT category_id,amount FROM budget_categories WHERE month=?',month),
  ])
  const category=uncategorizedId?undefined:categories.find((item)=>item.id===id)
  if(!budget||(!uncategorizedId&&!category)) return c.notFound()
  const title=category?.name??'Uncategorized'
  const categoryIds=category&&!category.parent_id
    ? categories.filter((item)=>item.id===category.id||item.parent_id===category.id).map((item)=>item.id)
    : category?[category.id]:[]
  const actual=categoryIds.length
    ? categoryIds.reduce((sum,categoryId)=>sum.plus(report.spent[categoryId]??0),new Money(0))
    : new Money(report.spent.uncategorized??0)
  const budgeted=new Money(budget.budgeted_spending??0)
  const allocation=new Map(allocations.map((item)=>[item.category_id,new Money(item.amount)]))
  const roots=categories.filter((item)=>!item.parent_id)
  const allocated=roots.reduce((sum,item)=>sum.plus(allocation.get(item.id)??0),new Money(0))
  const unallocated=budgeted.minus(allocated)
  const categoryBudgeted=category?allocation.get(category.id)??new Money(0):unallocated.gt(0)?unallocated:new Money(0)
  const estimateCategoryId=category?.id??uncategorizedBudgetCategoryId
  const estimates=await categoryBudgetEstimates(db,[estimateCategoryId])
  const monthlyEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10)
  const recentFilter=uncategorizedId?'e.category_id IS NULL':category?.parent_id
    ?'e.category_id=?':'(e.category_id=? OR e.category_id IN (SELECT id FROM categories WHERE parent_id=?))'
  const filterValues=uncategorizedId?[]:category?.parent_id?[category.id]:[category?.id??'',category?.id??'']
  const recent=await rows<{id:string;date:string;name:string;amount:string;currency:string}>(db,`SELECT e.id,e.date,e.name,e.amount,e.currency
    FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
    WHERE e.kind IN ('transaction','transfer') AND a.status IN ('active','draft') AND e.date BETWEEN ? AND ? AND ${recentFilter}
    ORDER BY e.date DESC,ABS(CAST(e.amount AS REAL)) DESC,e.id DESC LIMIT 3`,month+'-01',monthlyEnd,...filterValues)
  const categoryColor=category?.color??'#737373'
  const available=categoryBudgeted.minus(actual)
  const segments=actual.gt(0)
    ? [{id:category?.id??'uncategorized',amount:actual.toFixed(),color:categoryColor},
      {id:available.isNegative()?'overage':'unused',amount:available.abs().toFixed(),color:available.isNegative()?'var(--color-destructive)':'var(--budget-unused-fill)'}]
    : [{id:'unused',amount:'1',color:'var(--budget-unused-fill)'}]
  const query=new URLSearchParams({ 'q[start_date]':month+'-01','q[end_date]':monthlyEnd })
  query.append('q[categories][]',title)
  return render(c,title,<BudgetCategoryShow title={title} color={categoryColor} month={budgetMonthName(month)} currency={budget.currency}
    initialized={Boolean(budget.initialized)} actual={actual.toFixed()} budgeted={categoryBudgeted.toFixed()}
    average={estimates.get(estimateCategoryId)?.average??'0'} median={estimates.get(estimateCategoryId)?.median??'0'}
    segments={segments} recent={recent} transactionsUrl={'/transactions?'+query.toString()} />,200,{frame:'drawer'})
})
budgetRoutes.on(['PUT','PATCH','POST'], '/budgets/:month_year/budget_categories/:id', async (c) => {
  const month = await selectedBudgetMonth(c,c.req.param('month_year'))
  const data = await form(c)
  await saveBudgetCategory(c.env.DB, { month, category_id: c.req.param('id'), amount: data['budget_category[budgeted_spending]'] || '0' })
  return redirect(c, '/budgets/' + budgetParam(month) + '/budget_categories')
})
