import { familyToday, first, InputError, rows, sql, today } from './application_record'
import { monthValue } from './ledger'
import { Money, optionalDecimal } from '../../lib/money'

export type Budget = { id:string;month:string;start_date:string;end_date:string;expected_income:string|null;budgeted_spending:string|null;currency:string;initialized:number }

export function findBudget(db:D1Database,month:string) {
  return first<Budget>(db,`SELECT * FROM budgets WHERE month=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`,month)
}

export async function updateBudgetDetails(db:D1Database,budget:Budget,input:{ income?:unknown;spending?:unknown }) {
  if (input.income===undefined && input.spending===undefined) return
  const income = optionalDecimal(input.income,'Expected income')?.toFixed() ?? null
  const spending = optionalDecimal(input.spending,'Budgeted spending')?.toFixed() ?? null
  await sql(db,`UPDATE budgets SET expected_income=CASE WHEN ? THEN ? ELSE expected_income END,
    budgeted_spending=CASE WHEN ? THEN ? ELSE budgeted_spending END,updated_at=? WHERE id=?`,
    Number(input.income!==undefined),income,Number(input.spending!==undefined),spending,new Date().toISOString(),budget.id).run()
}

const months = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec']
export const uncategorizedBudgetCategoryId='3b9e8797-e104-5ff0-8114-3c41210d93c6'
const budgetEntries = `FROM entries e JOIN accounts a ON a.id=e.account_id
  LEFT JOIN imports i ON i.id=e.import_id`
const publishedBudgetEntries = `a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
  AND (e.import_id IS NULL OR i.status='complete' OR (i.status='failed' AND i.failure_kind='revert'))`
const budgetHistory = `${budgetEntries}
  LEFT JOIN market_rates r ON r.date=e.date AND r.from_currency=e.currency
    AND r.to_currency=(SELECT currency FROM family_preferences WHERE id=1)
  WHERE ${publishedBudgetEntries} AND e.kind IN ('transaction','transfer')
    AND e.transaction_kind NOT IN ('funds_movement','cc_payment','one_time') AND e.excluded=0`

export function budgetParam(month: string) {
  return months[Number(month.slice(5)) - 1] + '-' + month.slice(0,4)
}

export function budgetMonth(param: string,currentMonth=today().slice(0,7)) {
  const match = /^([a-z]{3})-(\d{4})$/.exec(param)
  const offset = match ? months.indexOf(match[1]) : -1
  if (!match || offset < 0) throw new InputError('Budget not found', 404)
  const month = monthValue(`${match[2]}-${String(offset + 1).padStart(2,'0')}`)
  if (month > currentMonth) throw new InputError('Budget not found', 404)
  return month
}

export function budgetMonthName(month: string) {
  return new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(month + '-01T00:00:00Z'))
}

export function shiftBudgetMonth(month: string, offset: number) {
  return new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5)) - 1 + offset, 1)).toISOString().slice(0,7)
}

export async function oldestBudgetMonth(db:D1Database,currentMonth?:string) {
  const oldest=await first<{date:string|null}>(db,`SELECT MIN(e.date) AS date ${budgetEntries}
    WHERE ${publishedBudgetEntries}`)
  const twoYearsAgo=shiftBudgetMonth(currentMonth??(await familyToday(db)).slice(0,7),-24)
  return oldest?.date && oldest.date.slice(0,7)<twoYearsAgo ? oldest.date.slice(0,7) : twoYearsAgo
}

export async function openBudget(db:D1Database,param:string) {
  const currentMonth = (await familyToday(db)).slice(0,7)
  const month = budgetMonth(param,currentMonth)
  const minMonth = await oldestBudgetMonth(db,currentMonth)
  if (month<minMonth) throw new InputError('Budget not found',404)
  await ensureBudget(db,month)
  const budget = await findBudget(db,month)
  if (!budget) throw new InputError('Budget not found',404)
  return {budget,currentMonth,minMonth}
}

export async function ensureBudget(db:D1Database,month:string) {
  const start=month+'-01'
  const end=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10)
  const now=new Date().toISOString()
  await db.batch([
    sql(db,`INSERT INTO budgets(id,month,family_id,start_date,end_date,currency,created_at,updated_at)
      SELECT ?,?,family_id,?,?,currency,?,? FROM family_preferences WHERE id=1 ON CONFLICT(month) DO NOTHING`,crypto.randomUUID(),month,start,end,now,now),
    sql(db,`DELETE FROM budget_categories WHERE month=? AND category_id NOT IN (
      SELECT id FROM categories WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND classification='expense')`,month),
    sql(db,`INSERT INTO budget_categories(id,month,category_id,amount,currency,created_at,updated_at)
      SELECT lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||
        substr('89ab',1+(random()&3),1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))),?,c.id,'0',f.currency,?,?
      FROM categories c JOIN family_preferences f ON f.id=1 AND f.family_id=c.family_id
      WHERE c.classification='expense' AND NOT EXISTS(SELECT 1 FROM budget_categories bc WHERE bc.month=? AND bc.category_id=c.id)
      ON CONFLICT(month,category_id) DO NOTHING`,month,now,now,month),
  ])
}

export async function budgetEstimates(db: D1Database) {
  const totals=new Map<string,Partial<Record<'income'|'expense',InstanceType<typeof Money>>>>()
  let cursor=''
  for(;;) {
    const batch=await rows<{id:string;date:string;amount:string;rate:string|null}>(db,`SELECT e.id,e.date,e.amount,r.rate
      ${budgetHistory} AND e.id>?
      ORDER BY e.id LIMIT 500`,cursor)
    for(const entry of batch) {
      const month=entry.date.slice(0,7),classification=new Money(entry.amount).isNegative()?'income':'expense'
      const current=totals.get(month)??{}
      const amount=new Money(entry.amount).times(entry.rate??1).abs()
      current[classification]=(current[classification]??new Money(0)).plus(amount)
      totals.set(month,current)
    }
    if(batch.length<500) break
    cursor=batch.at(-1)!.id
  }
  const median = (classification:'income'|'expense') => {
    const values=[...totals.values()].flatMap((item)=>item[classification]?[item[classification]!]:[]).sort((a,b)=>a.comparedTo(b))
    if(!values.length) return null
    const middle=Math.floor(values.length/2)
    const result=values.length%2 ? values[middle] : values[middle-1].plus(values[middle]).div(2)
    return result.toDecimalPlaces(2).toFixed(2)
  }
  return { income:median('income'), spending:median('expense') }
}

export async function categoryBudgetEstimates(db:D1Database,categoryIds:string[]) {
  if(!categoryIds.length) return new Map<string,{median:string;average:string}>()
  const totals=new Map<string,Map<string,InstanceType<typeof Money>>>()
  const uniqueCategories=[...new Set(categoryIds)]
  const includeUncategorized=uniqueCategories.includes(uncategorizedBudgetCategoryId)
  const categories=uniqueCategories.filter((id)=>id!==uncategorizedBudgetCategoryId)
  if(!categories.length&&!includeUncategorized) return new Map<string,{median:string;average:string}>()
  const categoryFilter=categories.length
    ? `e.category_id IN (SELECT value FROM json_each(?))${includeUncategorized?' OR e.category_id IS NULL':''}`
    : 'e.category_id IS NULL'
  let cursor=''
  for(;;) {
    const batch=await rows<{id:string;category_id:string|null;date:string;amount:string;rate:string|null}>(db,`SELECT e.id,e.category_id,e.date,e.amount,r.rate
      ${budgetHistory} AND (${categoryFilter}) AND e.amount_key>='10000000000000000000' AND e.id>?
      ORDER BY e.id LIMIT 500`,...(categories.length?[JSON.stringify(categories)]:[]),cursor)
    for(const entry of batch) {
      const categoryId=entry.category_id??uncategorizedBudgetCategoryId
      const months=totals.get(categoryId)??new Map<string,InstanceType<typeof Money>>()
      months.set(entry.date.slice(0,7),(months.get(entry.date.slice(0,7))??new Money(0)).plus(new Money(entry.amount).times(entry.rate??1)))
      totals.set(categoryId,months)
    }
    if(batch.length<500) break
    cursor=batch.at(-1)!.id
  }
  const result=new Map<string,{median:string;average:string}>()
  for(const [category,months] of totals) {
    const values=[...months.values()].sort((a,b)=>a.comparedTo(b))
    if(!values.length) continue
    const middle=Math.floor(values.length/2)
    const median=values.length%2?values[middle]:values[middle-1].plus(values[middle]).div(2)
    const average=values.reduce((sum,value)=>sum.plus(value),new Money(0)).div(values.length)
    result.set(category,{median:median.toDecimalPlaces(4).toFixed(),average:average.toDecimalPlaces(4).toFixed()})
  }
  return result
}
