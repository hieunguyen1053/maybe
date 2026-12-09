import { rows } from '../application_record'
import type { Account } from '../ledger'

export type AccountWithFirstEntry = Account & {first_entry_date?:string|null}

export function publishedAccounts(db:D1Database,{withFirstEntry=false,caseSensitive=false}={}) {
  const firstEntry = `,(SELECT MIN(e.date) FROM entries e
      LEFT JOIN imports i ON i.id=e.import_id WHERE e.account_id=a.id
      AND (e.import_id IS NULL OR i.status='complete' OR (i.status='failed' AND i.failure_kind='revert'))) AS first_entry_date`
  return rows<AccountWithFirstEntry>(db,`SELECT a.*${withFirstEntry?firstEntry:''}
    FROM accounts a LEFT JOIN imports i ON i.id=a.import_id
    WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
      AND (a.import_id IS NULL OR i.status='complete' OR (i.status='failed' AND i.failure_kind='revert'))
    ORDER BY a.name COLLATE ${caseSensitive?'BINARY':'NOCASE'},a.id`)
}
