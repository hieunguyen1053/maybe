import { decimal, Money } from '../../lib/money'
import { InputError, rows, sql } from './application_record'
import type { Budget } from './budget'
import type { Category } from './ledger'

export type BudgetCategory = Category & { allocationId:string;amount:string;currency:string }

export function budgetCategories(db:D1Database,month:string) {
  return rows<BudgetCategory>(db,`SELECT c.*,bc.id AS allocationId,bc.amount,bc.currency FROM budget_categories bc
    JOIN budgets b ON b.month=bc.month JOIN categories c ON c.id=bc.category_id AND c.family_id=b.family_id
    WHERE bc.month=? AND c.classification='expense' AND b.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
    ORDER BY c.name,c.id`,month)
}

export function findBudgetCategory(categories:BudgetCategory[],id:string) {
  return categories.find((category)=>category.allocationId===id) ?? categories.find((category)=>category.id===id)
}

export async function updateBudgetCategory(db:D1Database,budget:Budget,category:BudgetCategory,input:unknown) {
  const raw = input===undefined || (typeof input==='string'&&!input.trim()) ? '0' : input
  const amount = decimal(raw,'Budgeted spending').toFixed()
  const result = await sql(db,`UPDATE budget_categories SET amount=?,updated_at=? WHERE id=? AND month=?`,
    amount,new Date().toISOString(),category.allocationId,budget.month).run()
  if (!result.meta.changes) throw new InputError('Budget category not found.',404)
}

export function allocationSummary(budget:Budget,categories:BudgetCategory[]) {
  const budgeted = new Money(budget.budgeted_spending??0)
  const allocated = categories.filter((category)=>!category.parent_id).reduce((total,category)=>total.plus(category.amount),new Money(0))
  const remaining = budgeted.minus(allocated)
  const percent = budgeted.gt(0)?allocated.times(100).div(budgeted):new Money(0)
  const valid = Boolean(budget.initialized) && !remaining.isNegative() && allocated.gt(0)
  return {budgeted,allocated,remaining,percent,valid}
}

export function maxBudgetAllocation(category:BudgetCategory,categories:BudgetCategory[]) {
  if (!category.parent_id) return undefined
  const parent = categories.find(({id})=>id===category.parent_id)
  const siblings = categories.filter(({id,parent_id})=>parent_id===category.parent_id && id!==category.id)
    .reduce((total,sibling)=>total.plus(sibling.amount),new Money(0))
  const remaining = new Money(parent?.amount??0).minus(siblings)
  return remaining.lt(0)?'0':remaining.toFixed()
}

export function budgetCategorySpending(category:Pick<Category,'id'>|undefined,categories:Pick<Category,'id'|'parent_id'>[],spent:Record<string,string>) {
  if (!category) return new Money(spent.uncategorized??0)
  let amount = new Money(spent[category.id]??0)
  for (const child of categories) if (child.parent_id===category.id) amount = amount.plus(spent[child.id]??0)
  return amount
}

export function budgetCategorySegments(id:string,color:string,actual:InstanceType<typeof Money>,remaining:InstanceType<typeof Money>) {
  const unused = 'var(--budget-unallocated-fill)'
  if (!actual.gt(0)) return [{id:'unused',amount:'1',color:unused}]
  const over = remaining.isNegative()
  return [{id,color,amount:actual.toFixed()},
    {id:over?'overage':'unused',amount:remaining.abs().toFixed(),color:over?'var(--color-destructive)':unused}]
}
