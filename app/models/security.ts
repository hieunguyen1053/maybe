import { currency, decimal } from '../../lib/money'
import { date, first, sql } from './application_record'
import type { Security } from './ledger'

export type SecurityPrice = { price: string; currency: string }

export function priceStatement(db:D1Database,security:Pick<Security,'id'|'currency'>,data:Record<string,unknown>) {
  const price = decimal(data.price,'Price')
  const code = currency(data.currency===undefined||data.currency===''?security.currency:data.currency)
  return sql(db,`INSERT INTO security_prices(security_id,date,currency,price) VALUES (?,?,?,?)
    ON CONFLICT(security_id,date,currency) DO UPDATE SET price=excluded.price`,security.id,date(data.date),code,price.toFixed())
}

export function currentSecurityPrice(db: D1Database, securityId: string, day: string) {
  return first<SecurityPrice>(db,`SELECT price,currency FROM market_prices WHERE security_id=? AND date=? AND quote_rank=1`,securityId,day)
}
