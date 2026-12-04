import { currency, decimal } from '../../lib/money'
import { date, first, rows, sql } from './application_record'
import type { Security } from './ledger'

export type SecurityPrice = { price: string; currency: string }

export function searchLocalSecurities(db:D1Database,query:string) {
  const text = query.trim().slice(0,80)
  if (!text) return rows<Security>(db,`SELECT * FROM securities ORDER BY ticker COLLATE NOCASE,exchange,id LIMIT 30`)
  const escaped = text.replace(/[\\%_]/g,(character)=>'\\'+character)
  const match = `%${escaped}%`
  return rows<Security>(db,`SELECT * FROM securities WHERE ticker LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\' OR exchange LIKE ? ESCAPE '\\'
    ORDER BY CASE WHEN ticker=? COLLATE NOCASE THEN 0 WHEN ticker LIKE ? ESCAPE '\\' THEN 1 ELSE 2 END,
    ticker COLLATE NOCASE,exchange,id LIMIT 30`,match,match,match,text,escaped+'%')
}

export function priceStatement(db:D1Database,security:Pick<Security,'id'|'currency'>,data:Record<string,unknown>) {
  const price = decimal(data.price,'Price')
  const code = currency(data.currency===undefined||data.currency===''?security.currency:data.currency)
  return sql(db,`INSERT INTO security_prices(security_id,date,currency,price) VALUES (?,?,?,?)
    ON CONFLICT(security_id,date,currency) DO UPDATE SET price=excluded.price`,security.id,date(data.date),code,price.toFixed())
}

export function currentSecurityPrice(db: D1Database, securityId: string, day: string) {
  return first<SecurityPrice>(db,`SELECT price,currency FROM market_prices WHERE security_id=? AND date=? AND quote_rank=1`,securityId,day)
}
