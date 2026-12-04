import { decimal, Money } from '../../lib/money'
import { first, InputError, rows, sql } from './application_record'
import type { Budget } from './budget'
import type { Category } from './ledger'

export type BudgetCategory = Category & { allocationId:string;amount:string;currency:string;month:string }

export function budgetCategories(db:D1Database,month:string) {
  return rows<BudgetCategory>(db,`SELECT c.*,bc.id AS allocationId,bc.amount,bc.currency,bc.month FROM budget_categories bc
    JOIN budgets b ON b.month=bc.month JOIN categories c ON c.id=bc.category_id AND c.family_id=b.family_id
    WHERE bc.month=? AND c.classification='expense' AND b.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
    ORDER BY c.name COLLATE BINARY,c.id`,month)
}

export function familyBudgetCategory(db:D1Database,id:string) {
  return first<BudgetCategory>(db,`SELECT c.*,bc.id AS allocationId,bc.amount,bc.currency,bc.month FROM budget_categories bc
    JOIN budgets b ON b.month=bc.month AND b.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
    JOIN categories c ON c.id=bc.category_id AND c.family_id=b.family_id
    WHERE bc.id=? AND c.classification='expense'`,id)
}

export async function updateBudgetCategory(db:D1Database,category:BudgetCategory,input:unknown) {
  const raw = input===undefined || input===null || input===false || (typeof input==='string'&&!input.trim()) ? '0' : input
  const amount = decimal(raw,'Budgeted spending').toFixed()
  const result = await sql(db,`UPDATE budget_categories SET amount=?,updated_at=? WHERE id=?`,
    amount,new Date().toISOString(),category.allocationId).run()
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

export function budgetCategorySpending(categoryId:string|null,spent:ReadonlyMap<string|null,InstanceType<typeof Money>>) {
  return spent.get(categoryId)??new Money(0)
}

export function budgetCategorySegments(id:string,color:string,actual:InstanceType<typeof Money>,remaining:InstanceType<typeof Money>) {
  const unused = 'var(--budget-unallocated-fill)'
  if (!actual.gt(0)) return [{id:'unused',amount:'1',color:unused}]
  const over = remaining.isNegative()
  return [{id,color,amount:actual.toFixed()},
    {id:over?'overage':'unused',amount:remaining.abs().toFixed(),color:over?'var(--color-destructive)':unused}]
}
