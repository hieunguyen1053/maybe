import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { Money } from '../../lib/money'
import { familyCurrency, InputError, rows } from '../models/application_record'
import { budgetMonthName, budgetParam, categoryBudgetEstimates, openBudget, uncategorizedBudgetCategoryId, type Budget } from '../models/budget'
import { allocationSummary, budgetCategories, budgetCategorySegments, budgetCategorySpending, findBudgetCategory, maxBudgetAllocation, updateBudgetCategory, type BudgetCategory } from '../models/budget_category'
import { budgetAllocationErrorId, budgetAllocationInputId } from '../views/budget_categories/_budget_category_form'
import { BudgetAllocationProgress, BudgetAllocationWizard, budgetAllocationProgressId, ConfirmAllocation, confirmAllocationId, UnallocatedBudget, unallocatedBudgetId } from '../views/budget_categories/index'
import { BudgetCategoryShow, type BudgetRecentTransaction } from '../views/budget_categories/show'
import { Notice } from '../views/layouts/application'
import { form, redirect, render, type AppContext } from './application_controller'

export const budgetCategoryRoutes = new Hono<Environment>()
const stream = 'text/vnd.turbo-stream.html'
const streamHeaders = { 'Content-Type':`${stream}; charset=UTF-8`, Vary:'Accept' }
const categoryPath = '/budgets/:month_year/budget_categories'

async function allocationWizard(c:AppContext,budget:Budget,categories:BudgetCategory[],error?:{id:string;message:string}) {
  const [estimates,currency] = await Promise.all([
    categoryBudgetEstimates(c.env.DB,[uncategorizedBudgetCategoryId,...categories.map(({id})=>id)]),familyCurrency(c.env.DB),
  ])
  return render(c,'Edit budget categories',<BudgetAllocationWizard budget={budget} categories={categories} estimates={estimates} currency={currency} error={error} />,
    error?422:200)
}

budgetCategoryRoutes.get(categoryPath,async(c)=>{
  const {budget} = await openBudget(c.env.DB,c.req.param('month_year'))
  return allocationWizard(c,budget,await budgetCategories(c.env.DB,budget.month))
})

budgetCategoryRoutes.get(`${categoryPath}/:id`,async(c)=>{
  const db = c.env.DB
  const {budget} = await openBudget(db,c.req.param('month_year'))
  const id = c.req.param('id')
  const uncategorized = id===uncategorizedBudgetCategoryId || id==='uncategorized'
  const categories = await budgetCategories(db,budget.month)
  const category = uncategorized?undefined:findBudgetCategory(categories,id)
  if (!uncategorized && !category) return c.notFound()

  const estimateId = category?.id??uncategorizedBudgetCategoryId
  const filter = category?`(e.category_id=? OR e.category_id IN (SELECT id FROM categories WHERE parent_id=? AND family_id=a.family_id))`:'e.category_id IS NULL'
  const filters = category?[category.id,category.id]:[]
  const [report,estimates,recent,children] = await Promise.all([
    c.env.COMPUTE.getByName('report').report(budget.month),categoryBudgetEstimates(db,[estimateId]),
    rows<BudgetRecentTransaction>(db,`SELECT e.id,e.date,e.name,e.amount,e.currency FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
      WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND a.status IN ('active','draft')
      AND e.kind IN ('transaction','transfer') AND e.date BETWEEN ? AND ? AND ${filter}
      ORDER BY e.date DESC,ABS(CAST(e.amount AS REAL)) DESC,e.id DESC LIMIT 3`,budget.start_date,budget.end_date,...filters),
    category ? rows<{id:string;parent_id:string}>(db,`SELECT id,parent_id FROM categories WHERE parent_id=?
      AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`,category.id) : [],
  ])
  const title = category?.name??'Uncategorized'
  const color = category?.color??'#737373'
  const actual = budgetCategorySpending(category,children,report.spent)
  const unallocated = allocationSummary(budget,categories).remaining
  const planned = new Money(category?.amount??(unallocated.isNegative()?'0':unallocated.toFixed()))
  const segments = budgetCategorySegments(category?.allocationId??uncategorizedBudgetCategoryId,color,actual,planned.minus(actual))
  const query = new URLSearchParams({'q[start_date]':budget.start_date,'q[end_date]':budget.end_date,'q[categories][]':title})
  return render(c,title,<BudgetCategoryShow title={title} color={color} month={budgetMonthName(budget.month)} currency={category?.currency??report.currency}
    initialized={Boolean(budget.initialized)} actual={actual.toFixed()} budgeted={planned.toFixed()}
    average={estimates.get(estimateId)?.average??'0'} median={estimates.get(estimateId)?.median??'0'}
    segments={segments} recent={recent} transactionsUrl={'/transactions?'+query.toString()} />,200,{frame:'drawer'})
})

budgetCategoryRoutes.on(['PUT','PATCH','POST'],`${categoryPath}/:id`,async(c)=>{
  const db = c.env.DB
  const {budget} = await openBudget(db,c.req.param('month_year'))
  const categories = await budgetCategories(db,budget.month)
  const category = findBudgetCategory(categories,c.req.param('id'))
  if (!category) return c.notFound()
  const data = await form(c)
  const wantsStream = c.req.header('Accept')?.includes(stream)
  const errorId = budgetAllocationErrorId(category.allocationId)
  try {
    await updateBudgetCategory(db,budget,category,data['budget_category[budgeted_spending]'])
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
  const affected = latest.filter((item)=>item.id!==category.id && item.parent_id===(category.parent_id??category.id))
  return c.html(<>
    <turbo-stream action="replace" target={budgetAllocationProgressId(budget.id)}><template>
      <BudgetAllocationProgress budget={budget} summary={summary} />
    </template></turbo-stream>
    <turbo-stream action="replace" target={unallocatedBudgetId(budget.id)}><template>
      <UnallocatedBudget budget={budget} summary={summary} currency={currency} average={estimates.get(uncategorizedBudgetCategoryId)?.average??'0'} />
    </template></turbo-stream>
    <turbo-stream action="replace" target={confirmAllocationId(budget.id)}><template>
      <ConfirmAllocation budget={budget} path={path} summary={summary} />
    </template></turbo-stream>
    <turbo-stream action="update" target={errorId}><template></template></turbo-stream>
    {affected.map((item)=><turbo-stream action="update_budget_limit" target={budgetAllocationInputId(item.allocationId)}
      data-max={maxBudgetAllocation(item,latest)}><template></template></turbo-stream>)}
  </>,200,streamHeaders)
})
