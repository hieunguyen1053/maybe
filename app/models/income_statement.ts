import { Money } from '../../lib/money'
import { familyCurrency, rows } from './application_record'
import { incomeStatementTotals, type IncomeAmount } from './income_statement/totals'
import type { Category } from './ledger'

type CategoryLabel = Pick<Category,'id'|'name'|'color'|'parent_id'>

export type CategoryPeriodTotal = {
  name:string;color:string;amount:IncomeAmount;children:CategoryPeriodTotal[]
}
export type IncomeStatementPeriod = Awaited<ReturnType<typeof incomeStatementForPeriod>>

export async function incomeStatementForPeriod(db:D1Database,start:string,end:string) {
  const currency = await familyCurrency(db)
  const [totals,categories] = await Promise.all([
    incomeStatementTotals(db,currency,start,end),
    rows<CategoryLabel>(db,`SELECT id,name,color,parent_id FROM categories
      WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY name,id`),
  ])
  const children = new Map<string,CategoryLabel[]>()
  const roots:CategoryLabel[] = []
  for (const category of categories) {
    if (category.parent_id) {
      const group = children.get(category.parent_id)??[]
      group.push(category)
      children.set(category.parent_id,group)
    } else roots.push(category)
  }
  const zero = () => new Money(0)
  function byCategory(values:Map<string|null,IncomeAmount>) {
    const amount = (id:string|null)=>(values.get(id)??zero()).abs()
    const byId = new Map<string|null,IncomeAmount>([[null,amount(null)]])
    const categories:CategoryPeriodTotal[] = roots.map((root)=>{
      const breakdown = (children.get(root.id)??[]).map((child)=>{
        const childAmount = amount(child.id)
        byId.set(child.id,childAmount)
        return {name:child.name,color:child.color,amount:childAmount,children:[]}
      })
      const rootAmount = breakdown.reduce((sum,child)=>sum.plus(child.amount),amount(root.id))
      byId.set(root.id,rootAmount)
      return {name:root.name,color:root.color,amount:rootAmount,children:breakdown}
    })
    categories.push({name:'Uncategorized',color:'#737373',amount:byId.get(null)!,children:[]})
    return {total:categories.reduce((sum,category)=>sum.plus(category.amount),zero()),categories,byId}
  }
  return {currency,income:byCategory(totals.income),expenses:byCategory(totals.expense)}
}
