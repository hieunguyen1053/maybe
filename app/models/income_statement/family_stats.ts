import { Money } from '../../../lib/money'
import { rows } from '../application_record'
import { incomeStatementEntries, type IncomeAmount, type IncomeClassification } from './totals'

type MonthlyEntry = {id:string;date:string;amount:string;rate:string|null}

export async function familyIncomeStats(db:D1Database) {
  const months:Record<IncomeClassification,Map<string,IncomeAmount>> = {income:new Map(),expense:new Map()}
  let cursor = ''
  for (;;) {
    const entries = await rows<MonthlyEntry>(db,`SELECT e.id,e.date,e.amount,r.rate FROM entries e JOIN accounts a ON a.id=e.account_id
      JOIN family_preferences f ON f.id=1 AND f.family_id=a.family_id
      LEFT JOIN imports i ON i.id=e.import_id
      LEFT JOIN market_rates r ON r.date=e.date AND r.from_currency=e.currency AND r.to_currency=f.currency
      WHERE (e.import_id IS NULL OR i.status='complete' OR (i.status='failed' AND i.failure_kind='revert'))
        AND ${incomeStatementEntries} AND e.id>? ORDER BY e.id LIMIT 500`,cursor)
    for (const entry of entries) {
      const amount = new Money(entry.amount)
      const byMonth = months[amount.lt(0)?'income':'expense']
      const month = entry.date.slice(0,7)
      byMonth.set(month,(byMonth.get(month)??new Money(0)).plus(amount.times(entry.rate??1)))
    }
    if (entries.length<500) break
    cursor = entries.at(-1)!.id
  }
  function summarize(values:Map<string,IncomeAmount>) {
    const ordered = [...values.values()].sort((a,b)=>a.comparedTo(b))
    if (!ordered.length) return null
    const middle = Math.floor(ordered.length/2)
    const median = ordered.length%2 ? ordered[middle] : ordered[middle-1].plus(ordered[middle]).div(2)
    return {median:median.abs(),average:ordered.reduce((sum,amount)=>sum.plus(amount),new Money(0)).div(ordered.length).abs()}
  }
  return {income:summarize(months.income),expense:summarize(months.expense)}
}
