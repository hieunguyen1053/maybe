import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { amountKey, Money } from '../../lib/money'
import { familyCurrency, first, InputError, rows } from '../models/application_record'
import { incomeStatementForPeriod } from '../models/income_statement'
import { budgetMonthName, budgetParam, categoryBudgetEstimates, findBudget, openBudget, uncategorizedBudgetCategoryId, type Budget } from '../models/budget'
import { allocationSummary, budgetCategories, budgetCategorySegments, budgetCategorySpending, familyBudgetCategory, maxBudgetAllocation, updateBudgetCategory, type BudgetCategory } from '../models/budget_category'
import { budgetAllocationErrorId, budgetAllocationInputId } from '../views/budget_categories/_budget_category_form'
import { BudgetAllocationProgress, BudgetAllocationWizard, budgetAllocationProgressId, ConfirmAllocation, confirmAllocationId, UnallocatedBudget, unallocatedBudgetId } from '../views/budget_categories/index'
import { BudgetCategoryShow, type BudgetRecentTransaction } from '../views/budget_categories/show'
import { Notice } from '../views/layouts/application'
import { budgetWizardNavigation } from '../views/budgets/_budget_nav'
import { redirect, render, type AppContext } from './application_controller'
import { budgetParams } from './budget_params'

export const budgetCategoryRoutes = new Hono<Environment>()
const stream = 'text/vnd.turbo-stream.html'
const streamHeaders = { 'Content-Type':`${stream}; charset=UTF-8`, Vary:'Accept' }
const categoryPath = '/budgets/:month_year/budget_categories'

async function recentTransactions(db:D1Database,budget:Budget,category?:BudgetCategory) {
  const filter = category?`(e.category_id=? OR e.category_id IN (SELECT id FROM categories WHERE parent_id=? AND family_id=a.family_id))`:'e.category_id IS NULL'
  const args = category?[category.id,category.id]:[]
  // Each sign can use its fixed-width amount key to rank the largest amounts exactly.
  const groups = await Promise.all([['<','ASC'],['>=','DESC']].map(([comparison,direction])=>
    rows<BudgetRecentTransaction>(db,`SELECT e.id,e.date,e.name,e.amount,e.currency FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
      WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND a.status IN ('active','draft')
        AND e.kind IN ('transaction','transfer') AND e.date BETWEEN ? AND ? AND ${filter}
        AND e.amount_key ${comparison} ? ORDER BY e.date DESC,e.amount_key ${direction} LIMIT 3`,
    budget.start_date,budget.end_date,...args,amountKey('0'))))
  return groups.flat().sort((left,right)=>right.date.localeCompare(left.date) ||
    new Money(right.amount).abs().cmp(new Money(left.amount).abs())).slice(0,3)
}

async function allocationWizard(c:AppContext,budget:Budget,categories:BudgetCategory[],error?:{id:string;message:string}) {
  const [estimates,currency,anyCategory] = await Promise.all([
    categoryBudgetEstimates(c.env.DB,[uncategorizedBudgetCategoryId,...categories.map(({id})=>id)]),familyCurrency(c.env.DB),
    first(c.env.DB,'SELECT id FROM categories WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1) LIMIT 1'),
  ])
  const summary = allocationSummary(budget,categories)
  return render(c,'Edit budget categories',<BudgetAllocationWizard budget={budget} categories={categories} hasCategories={Boolean(anyCategory)}
    summary={summary} estimates={estimates} currency={currency} locale={c.get('user').family_locale} error={error} />,error?422:200,
    {wizard:budgetWizardNavigation(budget,'categories',summary.valid)})
}

budgetCategoryRoutes.get(categoryPath,async(c)=>{
  const {budget} = await openBudget(c.env.DB,c.req.param('month_year'))
  return allocationWizard(c,budget,await budgetCategories(c.env.DB,budget.month))
})

budgetCategoryRoutes.get(`${categoryPath}/:id`,async(c)=>{
  const db = c.env.DB
  const {budget} = await openBudget(db,c.req.param('month_year'))
  const id = c.req.param('id')
  const uncategorized = id===uncategorizedBudgetCategoryId
  const categories = await budgetCategories(db,budget.month)
  const storedCategory = uncategorized?null:await familyBudgetCategory(db,id)
  if (!uncategorized && !storedCategory) return c.notFound()
  const category=storedCategory??undefined

  const categoryBudget=category?await findBudget(db,category.month):budget
  if(!categoryBudget) return c.notFound()
  const categoryBudgets=category?.month===budget.month?categories:await budgetCategories(db,categoryBudget.month)
  const estimateId = category?.id??uncategorizedBudgetCategoryId
  const [actuals,estimates,recent] = await Promise.all([
    incomeStatementForPeriod(db,categoryBudget.start_date,categoryBudget.end_date),categoryBudgetEstimates(db,[estimateId]),recentTransactions(db,budget,category),
  ])
  const title = category?.name??'Uncategorized'
  const color = category?.color??'#737373'
  const actual = budgetCategorySpending(category?.id??null,actuals.expenses.byId)
  const unallocated = allocationSummary(categoryBudget,categoryBudgets).remaining
  const planned = new Money(category?.amount??(unallocated.isNegative()?'0':unallocated.toFixed()))
  const segments = budgetCategorySegments(category?.allocationId??uncategorizedBudgetCategoryId,color,actual,planned.minus(actual))
  const query = new URLSearchParams({'q[start_date]':budget.start_date,'q[end_date]':budget.end_date,'q[categories][]':title})
  return render(c,title,<BudgetCategoryShow title={title} color={color} icon={category?.icon??'circle-dashed'} month={budgetMonthName(categoryBudget.month,'short')} currency={category?.currency??actuals.currency}
    initialized={Boolean(categoryBudget.initialized)} actual={actual.toFixed()} budgeted={planned.toFixed()}
    average={estimates.get(estimateId)?.average??'0'} median={estimates.get(estimateId)?.median??'0'}
    segments={segments} recent={recent} transactionsUrl={'/transactions?'+query.toString()} locale={c.get('user').family_locale} />,200,{frame:'drawer'})
})

budgetCategoryRoutes.on(['PUT','PATCH','POST'],`${categoryPath}/:id`,async(c)=>{
  const db = c.env.DB
  const {budget} = await openBudget(db,c.req.param('month_year'))
  const categories = await budgetCategories(db,budget.month)
  const category = await familyBudgetCategory(db,c.req.param('id'))
  if (!category) return c.notFound()
  const data = await budgetParams(c,'budget_category')
  const wantsStream = c.req.header('Accept')?.includes(stream)
  const errorId = budgetAllocationErrorId(category.allocationId)
  try {
    await updateBudgetCategory(db,category,data.budgeted_spending)
  } catch (error) {
    if (!(error instanceof InputError) || error.status!==422 || c.req.header('Accept')?.includes('application/json')) throw error
    if (wantsStream) return c.html(<turbo-stream action="update" target={errorId}><template><Notice message={error.message} error /></template></turbo-stream>,422,streamHeaders)
    return allocationWizard(c,budget,categories,{id:category.allocationId,message:error.message})
  }

  const path = '/budgets/'+budgetParam(budget.month)
  if (!wantsStream) return redirect(c,`${path}/budget_categories`)
  const [latest,estimates,currency] = await Promise.all([
    budgetCategories(db,budget.month),categoryBudgetEstimates(db,[uncategorizedBudgetCategoryId]),familyCurrency(db),
  ])
  const summary = allocationSummary(budget,latest)
  const categoryMonth = category.month===budget.month ? latest : await budgetCategories(db,category.month)
  const affected = categoryMonth.filter((item)=>item.id!==category.id && item.parent_id===(category.parent_id??category.id))
  return c.html(<>
    <turbo-stream action="replace" target={budgetAllocationProgressId(budget.id)}><template>
      <BudgetAllocationProgress budget={budget} summary={summary} locale={c.get('user').family_locale} />
    </template></turbo-stream>
    <turbo-stream action="replace" target={unallocatedBudgetId(budget.id)}><template>
      <UnallocatedBudget budget={budget} summary={summary} currency={currency} locale={c.get('user').family_locale} average={estimates.get(uncategorizedBudgetCategoryId)?.average??'0'} />
    </template></turbo-stream>
    <turbo-stream action="replace" target={confirmAllocationId(budget.id)}><template>
      <ConfirmAllocation budget={budget} path={path} summary={summary} />
    </template></turbo-stream>
    <turbo-stream action="update" target={errorId}><template></template></turbo-stream>
    {affected.map((item)=><turbo-stream action="update_budget_limit" target={budgetAllocationInputId(item.allocationId)}
      data-max={maxBudgetAllocation(item,latest)}><template></template></turbo-stream>)}
  </>,200,streamHeaders)
})
