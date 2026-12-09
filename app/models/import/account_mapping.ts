import { rows } from '../application_record'
import type { Account } from '../ledger'

export function importableAccounts(db:D1Database,familyId:string) {
  return rows<Account>(db,`SELECT * FROM visible_accounts WHERE family_id=? AND status<>'pending_deletion'
    ORDER BY name COLLATE BINARY,id`,familyId)
}

export async function importedAccountIds(importId:string,names:Iterable<string>) {
  return new Map(await Promise.all([...new Set(names)].map(async(name)=>{
    const key = new TextEncoder().encode(JSON.stringify([importId,name]))
    const hash = await crypto.subtle.digest('SHA-256',key)
    return [name,Buffer.from(hash).toString('base64url')] as const
  })))
}
