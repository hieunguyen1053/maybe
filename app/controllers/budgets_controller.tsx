import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { familyToday } from '../models/application_record'
import { currencyData } from '../../lib/money'
import { monthValue } from '../models/ledger'
import { incomeStatementForPeriod } from '../models/income_statement'
import { budgetEstimates, budgetParam, categoryBudgetEstimates, oldestBudgetMonth,
  openBudget, uncategorizedBudgetCategoryId, updateBudgetDetails } from '../models/budget'
import { allocationSummary, budgetCategories } from '../models/budget_category'
import { BudgetView } from '../views/budgets/show'
import { BudgetPicker } from '../views/budgets/_picker'
import { BudgetEdit } from '../views/budgets/edit'
import { budgetWizardNavigation } from '../views/budgets/_budget_nav'
import { redirect, render } from './application_controller'
import { budgetParams } from './budget_params'

export const budgetRoutes = new Hono<Environment>()

budgetRoutes.get('/budgets',async(c)=>{
  const currentMonth = (await familyToday(c.env.DB)).slice(0,7)
  const param = budgetParam(monthValue(c.req.query('month') || currentMonth))
  await openBudget(c.env.DB,param)
  return redirect(c,'/budgets/'+param)
})

budgetRoutes.get('/budgets/picker',async(c)=>{
  const currentMonth = (await familyToday(c.env.DB)).slice(0,7)
  const requested = Number(c.req.query('year'))
  const year = Number.isInteger(requested)&&requested>0&&requested<=9999 ? requested : Number(currentMonth.slice(0,4))
  return c.html(<BudgetPicker year={year} minMonth={await oldestBudgetMonth(c.env.DB,currentMonth)} currentMonth={currentMonth} />)
})

budgetRoutes.get('/budgets/:month_year',async(c)=>{
  const db = c.env.DB
  const {budget,currentMonth,minMonth} = await openBudget(db,c.req.param('month_year'))
  const [actuals,categories] = await Promise.all([
    incomeStatementForPeriod(db,budget.start_date,budget.end_date),budgetCategories(db,budget.month),
  ])
  const estimates = budget.initialized ? new Map() :
    await categoryBudgetEstimates(db,[uncategorizedBudgetCategoryId,...categories.map(({id})=>id)])
  return render(c,'Budgets',<BudgetView budget={budget} currentMonth={currentMonth} minMonth={minMonth}
    categories={categories} actuals={actuals} tab={c.req.query('tab')} estimates={estimates} />)
})

budgetRoutes.get('/budgets/:month_year/edit',async(c)=>{
  const db = c.env.DB
  const {budget} = await openBudget(db,c.req.param('month_year'))
  const [estimates,categories] = await Promise.all([
    budgetEstimates(db,currencyData(budget.currency).default_precision),budgetCategories(db,budget.month),
  ])
  const wizard = budgetWizardNavigation(budget,'setup',allocationSummary(budget,categories).valid)
  return render(c,'Set up budget',<BudgetEdit budget={budget} estimates={estimates} />,200,{wizard})
})

budgetRoutes.on(['PUT','PATCH','POST'],'/budgets/:month_year',async(c)=>{
  const {budget} = await openBudget(c.env.DB,c.req.param('month_year'))
  const data = await budgetParams(c,'budget')
  await updateBudgetDetails(c.env.DB,budget,{income:data.expected_income,spending:data.budgeted_spending})
  return redirect(c,'/budgets/'+budgetParam(budget.month)+'/budget_categories')
})
