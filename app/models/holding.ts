import { commitAccountWrites } from './sync'
import { rows, sql, touchLedger } from './application_record'
import type { JobQueue } from '../jobs/dispatch'
import { Money } from '../../lib/money'
import type { AccountBalance } from '../services/finance_compute'
import { moneyTrend } from './trend'

type Position = AccountBalance['holdings'][number]
type Buy = { security_id: string; price: string; rate: string | null }

export function holdingRouteKey(accountId: string, securityId: string) {
  return `${accountId}~${securityId}`
}

export function holdingRouteParts(key: string, legacyAccountId?: string) {
  const parts = key.split('~')
  if (parts.length === 2 && parts.every(Boolean)) return { accountId:parts[0], securityId:parts[1] }
  if (parts.length === 1 && key && legacyAccountId) return { accountId:legacyAccountId, securityId:key }
}

export function holdingMarketDataPath(accountId:string,securityId?:string) {
  const query = new URLSearchParams({return_to:`/accounts/${accountId}?tab=holdings`})
  if (securityId) query.set('security_id',securityId)
  return `/investments?${query}#security-prices`
}

export function holdingWeight(value: string | null, balance: string) {
  if (value === null) return null
  const amount = new Money(value)
  if (amount.isZero()) return new Money(0)
  const total = new Money(balance)
  return total.isZero() ? new Money(1) : amount.div(total).times(100)
}

export function holdingTrend(position: Position, averageCost: string | null,locale?:string) {
  if (position.value === null || averageCost === null) return null
  const previous = new Money(position.quantity).times(averageCost).toFixed()
  return moneyTrend(position.value, previous, position.currency,'up',locale)
}

export async function holdingAverageCosts(db: D1Database, account: AccountBalance, positions: Position[], day: string) {
  const costs = new Map<string, { total: InstanceType<typeof Money>; count: number }>()
  if (!positions.length) return new Map<string, string | null>()
  const pendingDeletion=account.deletion_status==='pending_deletion'
  const entryFrom=pendingDeletion?'entries e LEFT JOIN imports i ON i.id=e.import_id':'ledger e'
  const importFilter=pendingDeletion?" AND (e.import_id IS NULL OR i.status='complete' OR (i.status='failed' AND i.failure_kind='revert'))":''
  const purchases = await rows<Buy>(db, `SELECT e.security_id,e.price,r.rate FROM ${entryFrom}
    LEFT JOIN market_rates r ON r.from_currency=COALESCE(e.trade_currency,e.currency) AND r.to_currency=? AND r.date=e.date
    WHERE e.account_id=? AND e.kind='trade' AND e.date<=? AND e.price IS NOT NULL
      AND CAST(e.quantity AS REAL)>0 AND e.security_id IN (SELECT value FROM json_each(?))${importFilter}`,
  account.currency, account.id, day, JSON.stringify(positions.map(({id}) => id)))
  for (const { security_id, price, rate } of purchases) {
    const prior = costs.get(security_id)
    const converted = new Money(price).times(rate ?? 1)
    costs.set(security_id, { total:prior ? prior.total.plus(converted) : converted, count:(prior?.count ?? 0) + 1 })
  }
  return new Map(positions.map(({ id, price }) => {
    const purchases = costs.get(id)
    return [id, purchases ? purchases.total.div(purchases.count).toFixed() : price]
  }))
}

export async function deleteHolding(db:D1Database,accountId:string,securityId:string,queue:JobQueue,pendingDeletion=false) {
  const source=pendingDeletion?'entries':'ledger'
  await commitAccountWrites(db,[
    sql(db,`DELETE FROM entries WHERE id IN (
      SELECT e.id FROM ${source} e ${pendingDeletion?'LEFT JOIN imports i ON i.id=e.import_id':''}
      WHERE e.account_id=? AND e.security_id=? AND e.kind='trade'
        ${pendingDeletion?"AND (e.import_id IS NULL OR i.status='complete' OR (i.status='failed' AND i.failure_kind='revert'))":''}
    )`,accountId,securityId),
    touchLedger(db),
  ],[accountId],queue)
}
