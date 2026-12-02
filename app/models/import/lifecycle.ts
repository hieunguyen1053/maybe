import type { ImportRow } from '../../jobs/application_job'
import { InputError, sql, touchLedger } from '../application_record'

export const editableImportStatus = "(status='draft' OR (status='failed' AND failure_kind IS NOT 'revert'))"

export function importEditable(record: Pick<ImportRow,'status'|'failure_kind'>) {
  return record.status==='draft' || (record.status==='failed' && record.failure_kind!=='revert')
}

function importTargetsAccount(importAlias:'i'|'other') {
  return `(${importAlias}.account_id=a.id OR EXISTS(
    SELECT 1 FROM json_each(${importAlias}.mapping,'$.__resources.account') WHERE value=a.id
  ))`
}

export const accountImportInProgress = `EXISTS(SELECT 1 FROM imports i WHERE i.family_id=a.family_id
  AND i.status IN ('processing','reverting') AND ${importTargetsAccount('i')})`

export const importDependencies = `(
  EXISTS(SELECT 1 FROM accounts a JOIN entries e ON e.account_id=a.id WHERE a.import_id=i.id AND e.import_id IS NOT i.id)
  OR EXISTS(SELECT 1 FROM accounts a JOIN imports other ON other.family_id=a.family_id
    WHERE a.import_id=i.id AND other.id<>i.id AND other.status IN ('processing','reverting') AND ${importTargetsAccount('other')})
)`

export const importRemovalBlocked = 'Accounts created by this import have other transactions or an import in progress.'

export async function discardImport(db: D1Database, record: ImportRow) {
  if (!importEditable(record)) throw new InputError('Only drafts and failed imports can be deleted.',409)
  const id = record.id
  const allowed = `SELECT i.id FROM imports i WHERE i.id=? AND i.family_id=? AND ${editableImportStatus}
    AND NOT ${importDependencies} AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.ref=i.id
      AND j.kind IN ('import','revert') AND j.state IN ('pending','running'))`
  const [deleted] = await db.batch([
    sql(db,`DELETE FROM imports WHERE id IN (${allowed}) RETURNING id`,id,record.family_id),
    touchLedger(db),
  ])
  if (!deleted.results.length) throw new InputError(`${importRemovalBlocked} An active import cannot be deleted.`,409)
}
