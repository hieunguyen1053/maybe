import { Money } from '../../../lib/money'
import { rows } from '../application_record'

export type IncomeClassification = 'income'|'expense'
export type IncomeAmount = InstanceType<typeof Money>

type FlowEntry = {id:string;amount:string;category_id:string|null;rate:string|null}

export const incomeStatementEntries = `e.kind IN ('transaction','transfer')
  AND e.transaction_kind NOT IN ('funds_movement','one_time','cc_payment') AND e.excluded=0`

export async function incomeStatementTotals(db:D1Database,currency:string,start:string,end:string) {
  const totals = {income:new Map<string|null,IncomeAmount>(),expense:new Map<string|null,IncomeAmount>()}
  let cursor = ''
  for (;;) {
    const entries = await rows<FlowEntry>(db,`SELECT e.id,e.amount,c.id AS category_id,r.rate
      FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
      LEFT JOIN categories c ON c.id=e.category_id AND c.family_id=a.family_id
      LEFT JOIN market_rates r ON r.date=e.date AND r.from_currency=e.currency AND r.to_currency=?
      WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
        AND a.status IN ('active','draft') AND ${incomeStatementEntries}
        AND e.date BETWEEN ? AND ? AND e.id>? ORDER BY e.id LIMIT 500`,currency,start,end,cursor)
    for (const entry of entries) {
      const amount = new Money(entry.amount)
      const group = totals[amount.lt(0)?'income':'expense']
      group.set(entry.category_id,(group.get(entry.category_id)??new Money(0)).plus(amount.times(entry.rate??1)))
    }
    if (entries.length<500) break
    cursor = entries.at(-1)!.id
  }
  return totals
}
