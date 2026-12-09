import { z } from 'zod'
import { Money, optionalDecimal } from '../../../lib/money'
import { familyCurrency, familyToday, InputError, rows, sql } from '../application_record'
import { budgetCategories } from '../budget_category'
import { ensureBudgetStatements, findBudget, oldestBudgetMonth } from '../budget'
import { incomeStatementForPeriod } from '../income_statement'
import { monthValue, type Category } from '../ledger'
import { id, money, pageInput, queryPage, type ToolRegistry } from './tools'

const monthInput=z.object({month:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)})

export function registerBudgets({db,familyId,register}:ToolRegistry) {
  async function get(month:string) {
    const start=month+'-01'
    const end=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10)
    const [budget,categories,allocations,report]=await Promise.all([
      findBudget(db,month),
      rows<Category>(db,"SELECT id,name,parent_id FROM categories WHERE family_id=? AND classification='expense' ORDER BY name,id",familyId),
      budgetCategories(db,month),
      incomeStatementForPeriod(db,start,end),
    ])
    const amounts=new Map(allocations.map((category)=>[category.id,category.amount]))
    return {month,currency:budget?.currency??await familyCurrency(db),expected_income:budget?.expected_income??null,
      budgeted_spending:budget?.budgeted_spending??null,actual_spending:report.expenses.total.toFixed(),
      categories:categories.map(({id,name,parent_id})=>{
        const amount=amounts.get(id)??'0'
        const spent=report.expenses.byId.get(id)??new Money(0)
        return {id,name,parent_id,amount,spent:spent.toFixed(),remaining:new Money(amount).minus(spent).toFixed()}
      }),
    }
  }
  async function validMonth(input:string) {
    const month=monthValue(input)
    const current=(await familyToday(db)).slice(0,7)
    if (month>current||month<await oldestBudgetMonth(db,current)) throw new InputError('Budget month is out of range.',404)
    return month
  }
  register('list_budgets','List saved monthly budgets.',z.object(pageInput),'read',(page)=>
    queryPage(db,page,`SELECT id,month,currency,expected_income,budgeted_spending FROM budgets
      WHERE family_id=? ORDER BY month DESC`,familyId))
  register('get_budget','Get a month’s category limits, spending and remaining amounts.',monthInput,'read',async({month})=>get(await validMonth(month)))
  register('update_budget','Set monthly budget totals or category limits.',
    monthInput.extend({expected_income:money.nullable().optional(),budgeted_spending:money.nullable().optional(),
      categories:z.array(z.object({category_id:id,amount:money})).max(100).optional()}),'change',async(input)=>{
      const month=await validMonth(input.month)
      const allocations=input.categories??[]
      const categoryIds=[...new Set(allocations.map(({category_id})=>category_id))]
      const valid=await rows(db,`SELECT id FROM categories WHERE family_id=? AND classification='expense'
        AND id IN (SELECT value FROM json_each(?))`,familyId,JSON.stringify(categoryIds))
      if (valid.length!==allocations.length) throw new InputError('Choose distinct expense categories in this household.')
      const income=optionalDecimal(input.expected_income,'Expected income')?.toFixed()??null
      const spending=optionalDecimal(input.budgeted_spending,'Budgeted spending')?.toFixed()??null
      await db.batch([
        ...ensureBudgetStatements(db,month),
        sql(db,`UPDATE budgets SET expected_income=CASE WHEN ? THEN ? ELSE expected_income END,
          budgeted_spending=CASE WHEN ? THEN ? ELSE budgeted_spending END,updated_at=? WHERE month=? AND family_id=?`,
        Number(input.expected_income!==undefined),income,Number(input.budgeted_spending!==undefined),spending,new Date().toISOString(),month,familyId),
        ...allocations.map(({category_id,amount})=>sql(db,`UPDATE budget_categories SET amount=?,updated_at=?
          WHERE month=? AND category_id=?`,new Money(amount).toFixed(),new Date().toISOString(),month,category_id)),
      ])
      return get(month)
    })
}
