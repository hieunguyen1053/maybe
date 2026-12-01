import { first, InputError, rows, sql, today } from './application_record'
import { monthValue } from './ledger'
import { Money } from '../../lib/money'

const months = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec']

export function budgetParam(month: string) {
  return months[Number(month.slice(5)) - 1] + '-' + month.slice(0,4)
}

export function budgetMonth(param: string) {
  const match = /^([a-z]{3})-(\d{4})$/.exec(param)
  const offset = match ? months.indexOf(match[1]) : -1
  if (!match || offset < 0) throw new InputError('Budget not found', 404)
  const month = monthValue(`${match[2]}-${String(offset + 1).padStart(2,'0')}`)
  if (month > today().slice(0,7)) throw new InputError('Budget not found', 404)
  return month
}

export function budgetMonthName(month: string) {
  return new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(month + '-01T00:00:00Z'))
}

export function shiftBudgetMonth(month: string, offset: number) {
  return new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5)) - 1 + offset, 1)).toISOString().slice(0,7)
}

export async function oldestBudgetMonth(db:D1Database) {
  const oldest=await first<{date:string|null}>(db,'SELECT MIN(date) AS date FROM ledger')
  const twoYearsAgo=shiftBudgetMonth(today().slice(0,7),-24)
  return oldest?.date && oldest.date.slice(0,7)<twoYearsAgo ? oldest.date.slice(0,7) : twoYearsAgo
}

export async function ensureBudget(db:D1Database,month:string) {
  await sql(db,'INSERT INTO budgets(month) VALUES (?) ON CONFLICT(month) DO NOTHING',month).run()
  await sql(db,`INSERT INTO budget_categories(month,category_id,amount)
    SELECT ?,id,'0' FROM categories WHERE classification='expense' ON CONFLICT(month,category_id) DO NOTHING`,month).run()
}

export async function budgetEstimates(db: D1Database) {
  const periods = await rows<{ classification:'income'|'expense'; total:string }>(db, `
    SELECT CASE WHEN e.amount_key<'10000000000000000000' THEN 'income' ELSE 'expense' END AS classification,
      strftime('%Y-%m',e.date) AS month,
      SUM(ABS(CAST(e.amount AS REAL))*COALESCE(CAST(r.rate AS REAL),1)) AS total
    FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
    LEFT JOIN market_rates r ON r.date=e.date AND r.from_currency=e.currency AND r.to_currency='VND'
    WHERE e.kind='transaction' AND e.excluded=0
    GROUP BY month,classification ORDER BY month`)
  const median = (classification:'income'|'expense') => {
    const values=periods.filter((item)=>item.classification===classification).map((item)=>new Money(item.total)).sort((a,b)=>a.comparedTo(b))
    if(!values.length) return null
    const middle=Math.floor(values.length/2)
    const result=values.length%2 ? values[middle] : values[middle-1].plus(values[middle]).div(2)
    return result.toDecimalPlaces(2).toFixed(2)
  }
  return { income:median('income'), spending:median('expense') }
}
