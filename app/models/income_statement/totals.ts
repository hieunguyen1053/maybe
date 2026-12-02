import { Money } from '../../../lib/money'
import { familyCurrency, familyToday, rows } from '../application_record'
import { periodStart, type PeriodKey } from '../period'

type FlowEntry = { id: string; amount: string; category_id: string | null; rate: string | null }

export const uncategorizedFlow = 'uncategorized'

export async function cashflowTotals(db: D1Database, period: PeriodKey) {
  const [today, currency] = await Promise.all([familyToday(db), familyCurrency(db)])
  const start = periodStart(today, period)
  const income = new Map<string, InstanceType<typeof Money>>()
  const expenses = new Map<string, InstanceType<typeof Money>>()
  let cursor = ''
  for (;;) {
    const entries = await rows<FlowEntry>(db, `SELECT e.id,e.amount,e.category_id,r.rate
      FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
      LEFT JOIN market_rates r ON r.date=e.date AND r.from_currency=e.currency AND r.to_currency=?
      WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
        AND a.status IN ('active','draft') AND e.kind IN ('transaction','transfer')
        AND e.transaction_kind NOT IN ('funds_movement','one_time','cc_payment') AND e.excluded=0
        AND e.date BETWEEN ? AND ? AND e.id>? ORDER BY e.id LIMIT 500`, currency, start, today, cursor)
    for (const entry of entries) {
      const amount = new Money(entry.amount)
      const totals = amount.isNegative() ? income : expenses
      const category = entry.category_id ?? uncategorizedFlow
      totals.set(category, (totals.get(category) ?? new Money(0)).plus(amount.times(entry.rate ?? 1).abs()))
    }
    if (entries.length < 500) break
    cursor = entries.at(-1)!.id
  }

  return { currency, income, expenses }
}
