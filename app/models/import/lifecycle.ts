import type { ImportRow } from '../../jobs/application_job'
import { InputError, rows, sql, touchLedger } from '../application_record'

export const editableImportStatus = "(status='draft' OR (status='failed' AND failure_kind IS NOT 'revert'))"

export function importEditable(record: Pick<ImportRow,'status'|'failure_kind'>) {
  return record.status==='draft' || (record.status==='failed' && record.failure_kind!=='revert')
}

export const importDependencies = `(
  EXISTS(SELECT 1 FROM accounts a JOIN entries e ON e.account_id=a.id WHERE a.import_id=i.id AND e.import_id IS NOT i.id)
  OR EXISTS(SELECT 1 FROM accounts a JOIN imports other ON other.account_id=a.id
    WHERE a.import_id=i.id AND other.id<>i.id AND other.status IN ('processing','reverting'))
)`

export const importRemovalBlocked = 'Accounts created by this import have other transactions or an import in progress.'

export async function unlinkImportTransfers(db: D1Database, id: string, allowed: string, ...bindings: string[]) {
  const transfers = (await rows<{transfer_id:string}>(db,
    'SELECT DISTINCT transfer_id FROM entries WHERE import_id=? AND transfer_id IS NOT NULL',id)).map(({transfer_id})=>transfer_id)
  if (!transfers.length) return []
  const related = JSON.stringify(transfers)
  return [
    sql(db,`UPDATE entries SET kind='transaction',transaction_kind='standard',transfer_id=NULL
      WHERE transfer_id IN (SELECT value FROM json_each(?)) AND EXISTS(${allowed})`,related,...bindings),
    sql(db,`DELETE FROM transfers WHERE id IN (SELECT value FROM json_each(?)) AND EXISTS(${allowed})`,related,...bindings),
  ]
}

export async function discardImport(db: D1Database, record: ImportRow) {
  if (!importEditable(record)) throw new InputError('Only drafts and failed imports can be deleted.',409)
  const id = record.id
  const allowed = `SELECT i.id FROM imports i WHERE i.id=? AND i.family_id=? AND ${editableImportStatus}
    AND NOT ${importDependencies} AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.ref=i.id
      AND j.kind IN ('import','revert') AND j.state IN ('pending','running'))`
  const transfers = await unlinkImportTransfers(db,id,allowed,id,record.family_id)
  const result = await db.batch([...transfers,
    sql(db,`DELETE FROM imports WHERE id IN (${allowed}) RETURNING id`,id,record.family_id),
    touchLedger(db),
  ])
  if (!result[transfers.length].results.length) throw new InputError(`${importRemovalBlocked} An active import cannot be deleted.`,409)
}
