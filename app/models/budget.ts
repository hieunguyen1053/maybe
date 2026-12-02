import { familyToday, first, InputError, rows, sql, today } from './application_record'
import { monthValue } from './ledger'
import { Money } from '../../lib/money'

const months = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec']
export const uncategorizedBudgetCategoryId='3b9e8797-e104-5ff0-8114-3c41210d93c6'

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

export async function oldestBudgetMonth(db:D1Database) {
  const oldest=await first<{date:string|null}>(db,`SELECT MIN(e.date) AS date FROM entries e JOIN accounts a ON a.id=e.account_id
    WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)`)
  const twoYearsAgo=shiftBudgetMonth((await familyToday(db)).slice(0,7),-24)
  return oldest?.date && oldest.date.slice(0,7)<twoYearsAgo ? oldest.date.slice(0,7) : twoYearsAgo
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
  ])
  const missing=await rows<{id:string}>(db,`SELECT c.id FROM categories c
    WHERE c.family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND c.classification='expense'
    AND NOT EXISTS(SELECT 1 FROM budget_categories bc WHERE bc.month=? AND bc.category_id=c.id)`,month)
  if(missing.length) await db.batch(missing.map(({id})=>sql(db,`INSERT INTO budget_categories(id,month,category_id,amount,currency,created_at,updated_at)
    SELECT ?,?,?,'0',currency,?,? FROM family_preferences WHERE id=1 ON CONFLICT(month,category_id) DO NOTHING`,crypto.randomUUID(),month,id,now,now)))
}

export async function budgetEstimates(db: D1Database) {
  const totals=new Map<string,Partial<Record<'income'|'expense',InstanceType<typeof Money>>>>()
  let cursor=''
  for(;;) {
    const batch=await rows<{id:string;date:string;amount:string;rate:string|null}>(db,`SELECT e.id,e.date,e.amount,r.rate
      FROM entries e JOIN accounts a ON a.id=e.account_id
      LEFT JOIN market_rates r ON r.date=e.date AND r.from_currency=e.currency
        AND r.to_currency=(SELECT currency FROM family_preferences WHERE id=1)
      WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
        AND e.kind IN ('transaction','transfer') AND e.transaction_kind NOT IN ('funds_movement','cc_payment','one_time')
        AND e.excluded=0 AND e.id>?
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
      FROM entries e JOIN accounts a ON a.id=e.account_id
      LEFT JOIN market_rates r ON r.date=e.date AND r.from_currency=e.currency
        AND r.to_currency=(SELECT currency FROM family_preferences WHERE id=1)
      WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
        AND (${categoryFilter})
        AND e.kind IN ('transaction','transfer') AND e.transaction_kind NOT IN ('funds_movement','one_time','cc_payment')
        AND e.excluded=0 AND e.amount_key>='10000000000000000000' AND e.id>?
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
