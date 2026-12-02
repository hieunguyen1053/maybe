import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { familyToday, rows } from '../models/application_record'
import { monthValue, type Category } from '../models/ledger'
import { budgetEstimates, budgetMonthName, budgetParam, categoryBudgetEstimates, oldestBudgetMonth,
  openBudget, uncategorizedBudgetCategoryId, updateBudgetDetails } from '../models/budget'
import { budgetCategories } from '../models/budget_category'
import { Buttonish, TurboFrame } from '../components/DS/buttonish'
import { MoneyField, Panel } from '../views/layouts/application'
import { BudgetPicker, BudgetView } from '../views/budgets/show'
import { form, redirect, render } from './application_controller'

export const budgetRoutes = new Hono<Environment>()

budgetRoutes.get('/budgets',async(c)=>{
  const currentMonth = (await familyToday(c.env.DB)).slice(0,7)
  const param = budgetParam(monthValue(c.req.query('month') || currentMonth))
  await openBudget(c.env.DB,param)
  return redirect(c,'/budgets/'+param)
})

budgetRoutes.get('/budgets/picker',async(c)=>{
  const currentMonth = (await familyToday(c.env.DB)).slice(0,7)
  return c.html(<TurboFrame id="budget_picker"><BudgetPicker
    year={Number(c.req.query('year')) || Number(currentMonth.slice(0,4))}
    minMonth={await oldestBudgetMonth(c.env.DB,currentMonth)} currentMonth={currentMonth} /></TurboFrame>)
})

budgetRoutes.get('/budgets/:month_year',async(c)=>{
  const db = c.env.DB
  const {budget,currentMonth,minMonth} = await openBudget(db,c.req.param('month_year'))
  const [report,categories,incomeStatementCategories] = await Promise.all([
    c.env.COMPUTE.getByName('report').report(budget.month),budgetCategories(db,budget.month),
    rows<Category>(db,`SELECT * FROM categories WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY name,id`),
  ])
  const estimates = budget.initialized ? new Map() :
    await categoryBudgetEstimates(db,[uncategorizedBudgetCategoryId,...categories.map(({id})=>id)])
  return render(c,'Budgets',<BudgetView budget={budget} currentMonth={currentMonth} minMonth={minMonth}
    categories={categories} incomeStatementCategories={incomeStatementCategories} report={report} tab={c.req.query('tab')} estimates={estimates} />)
})

budgetRoutes.get('/budgets/:month_year/edit',async(c)=>{
  const {budget} = await openBudget(c.env.DB,c.req.param('month_year'))
  const path = '/budgets/'+budgetParam(budget.month)
  const estimates = await budgetEstimates(c.env.DB)
  return render(c,'Set up budget',<div class="mx-auto max-w-lg space-y-4">
    <header class="text-center space-y-2"><h1 class="text-3xl font-medium">Set up your budget</h1>
      <p class="text-sm text-secondary">Enter your monthly earnings and planned spending to set up your budget.</p></header>
    <Panel title={budgetMonthName(budget.month)}><form method="post" action={path} data-controller="budget-form" class="grid gap-3">
      <input type="hidden" name="_method" value="patch" />
      <MoneyField name="budget[budgeted_spending]" label="Budgeted spending" value={budget.budgeted_spending??''}
        currency={budget.currency} disableCurrency required />
      <MoneyField name="budget[expected_income]" label="Expected income" value={budget.expected_income??''}
        currency={budget.currency} disableCurrency required />
      {estimates.income && estimates.spending && <label class="flex items-start gap-3 rounded-lg border border-secondary p-3 text-sm">
        <input type="checkbox" data-action="change->budget-form#toggleAutoFill"
          data-budget-form-income-param={JSON.stringify({key:'budget[expected_income]',value:estimates.income})}
          data-budget-form-spending-param={JSON.stringify({key:'budget[budgeted_spending]',value:estimates.spending})} />
        <span><strong>Autosuggest income &amp; spending budget</strong><span class="block text-secondary mt-1">
          Based on transaction history. Review these estimates before continuing.</span></span>
      </label>}
      <Buttonish type="submit" classes="w-full justify-center">Continue</Buttonish>
    </form></Panel>
    <div class="flex justify-between text-sm"><a class="link" href={path}>Back</a><a class="link" href={path}>Cancel</a></div>
  </div>)
})

budgetRoutes.on(['PUT','PATCH','POST'],'/budgets/:month_year',async(c)=>{
  const {budget} = await openBudget(c.env.DB,c.req.param('month_year'))
  const data = await form(c)
  await updateBudgetDetails(c.env.DB,budget,{income:data['budget[expected_income]'],spending:data['budget[budgeted_spending]']})
  return redirect(c,'/budgets/'+budgetParam(budget.month)+'/budget_categories')
})
