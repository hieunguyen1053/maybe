import { Hono } from 'hono'
import { first, rows, today } from '../models/application_record'
import { form, redirect, render } from './application_controller'
import { monthValue, queryEntries, saveBudget, saveBudgetCategory, type Category } from '../models/ledger'
import { budgetEstimates, budgetMonth, budgetMonthName, budgetParam, ensureBudget, oldestBudgetMonth } from '../models/budget'
import type { Environment } from '../../config/worker_types'
import { Field, Panel } from '../views/layouts/application'
import { BudgetPicker, BudgetView, type Allocation, type Budget } from '../views/budgets/show'
import { Buttonish, Dialog, TurboFrame } from '../components/DS/buttonish'
import { TransactionsTable } from '../views/transactions/_table'

export const budgetRoutes = new Hono<Environment>()

budgetRoutes.get('/budgets', (c) => redirect(c, '/budgets/' + budgetParam(monthValue(c.req.query('month') || today().slice(0,7)))))
budgetRoutes.get('/budgets/picker', async(c) => c.html(<TurboFrame id="budget_picker"><BudgetPicker
  year={Number(c.req.query('year')) || Number(today().slice(0,4))} minMonth={await oldestBudgetMonth(c.env.DB)} /></TurboFrame>))
budgetRoutes.get('/budgets/:month_year', async (c) => {
  const month = budgetMonth(c.req.param('month_year'))
  const db = c.env.DB
  if(month<await oldestBudgetMonth(db)) return c.notFound()
  await ensureBudget(db,month)
  const [report, budget, categories, allocations] = await Promise.all([
    c.env.COMPUTE.getByName('report').report(month),
    first<Budget>(db, 'SELECT * FROM budgets WHERE month=?', month),
    rows<Category>(db, "SELECT * FROM categories WHERE classification='expense' ORDER BY name"),
    rows<Allocation>(db, 'SELECT category_id,amount FROM budget_categories WHERE month=?', month),
  ])
  return render(c, 'Budgets', <BudgetView month={month} budget={budget} categories={categories} allocations={allocations} report={report} tab={c.req.query('tab')}
    minMonth={await oldestBudgetMonth(db)} />)
})
budgetRoutes.get('/budgets/:month_year/edit', async (c) => {
  const month = budgetMonth(c.req.param('month_year'))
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
    <Field id="budget_expected_income" label="Expected income" name="budget[expected_income]" value={budget?.initialized ? budget.expected_income : ''} required />
    <Field id="budget_budgeted_spending" label="Budgeted spending" name="budget[budgeted_spending]" value={budget?.initialized ? budget.budgeted_spending : ''} required />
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
  const month = budgetMonth(c.req.param('month_year'))
  const data = await form(c)
  await saveBudget(c.env.DB, { month, expected_income: data['budget[expected_income]'], budgeted_spending: data['budget[budgeted_spending]'] })
  return redirect(c, '/budgets/' + budgetParam(month) + '/budget_categories')
})
budgetRoutes.get('/budgets/:month_year/budget_categories', async (c) => {
  const month = budgetMonth(c.req.param('month_year'))
  if(month<await oldestBudgetMonth(c.env.DB)) return c.notFound()
  await ensureBudget(c.env.DB,month)
  const path = '/budgets/' + budgetParam(month)
  const [categories, allocations] = await Promise.all([
    rows<Category>(c.env.DB, "SELECT * FROM categories WHERE classification='expense' ORDER BY name"),
    rows<Allocation>(c.env.DB, 'SELECT category_id,amount FROM budget_categories WHERE month=?', month),
  ])
  return render(c, 'Edit budget categories', <Panel title="Categories"><div class="space-y-4">
    {categories.map((category) => <form method="post" action={path + '/budget_categories/' + category.id} class="flex items-end gap-2">
      <input type="hidden" name="_method" value="patch" />
      <Field label={category.name} name="budget_category[budgeted_spending]" inputMode="decimal"
        value={allocations.find((row) => row.category_id === category.id)?.amount ?? '0'} />
      <Buttonish type="submit" variant="outline">Save</Buttonish>
    </form>)}
    <Buttonish href={path}>Done</Buttonish>
  </div></Panel>)
})
budgetRoutes.get('/budgets/:month_year/budget_categories/:id', async (c) => {
  const month = budgetMonth(c.req.param('month_year'))
  if(month<await oldestBudgetMonth(c.env.DB)) return c.notFound()
  const id = c.req.param('id')
  const next = new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10)
  const category = id === 'uncategorized' ? undefined : await first<Category>(c.env.DB, 'SELECT * FROM categories WHERE id=?', id)
  if (id !== 'uncategorized' && !category) return c.notFound()
  const categoryIds = category && !category.parent_id
    ? (await rows<{id:string}>(c.env.DB,'SELECT id FROM categories WHERE id=? OR parent_id=?',id,id)).map((item)=>item.id)
    : category ? [category.id] : undefined
  const list = await queryEntries(c.env.DB, { ...(id==='uncategorized'?{category_id:'uncategorized'}:{}), start_date: month + '-01', end_date: next, per_page: '3' },
    categoryIds ? {category_ids:categoryIds} : {})
  const title=category?.name ?? 'Uncategorized'
  return render(c, title, <Dialog title={title} variant="drawer"><TransactionsTable entries={list.entries} /></Dialog>, 200, { frame: 'drawer' })
})
budgetRoutes.on(['PUT','PATCH','POST'], '/budgets/:month_year/budget_categories/:id', async (c) => {
  const month = budgetMonth(c.req.param('month_year'))
  const data = await form(c)
  await saveBudgetCategory(c.env.DB, { month, category_id: c.req.param('id'), amount: data['budget_category[budgeted_spending]'] || '0' })
  return redirect(c, '/budgets/' + budgetParam(month) + '/budget_categories')
})
