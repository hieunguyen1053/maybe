import { first } from './application_record'

export type SecurityPrice = { price: string; currency: string }

export function currentSecurityPrice(db: D1Database, securityId: string, day: string) {
  return first<SecurityPrice>(db, `SELECT p.price,s.currency FROM market_prices p JOIN securities s ON s.id=p.security_id
    WHERE p.security_id=? AND p.date=?`, securityId, day)
}
