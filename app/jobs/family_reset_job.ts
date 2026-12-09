import { sql } from '../models/application_record'
import { completeLeasedJob, invalidateHouseholdCache, ownsHouseholdJob, type LeasedJob } from './data_cache_clear_job'

export function removeFinancialRecords(db:D1Database,job:LeasedJob) {
  const ownedAccounts = 'SELECT id FROM accounts WHERE family_id=?'
  const ownedImports = 'SELECT id FROM imports WHERE family_id=?'
  const guard = [job.ref,job.id,job.lease] as const
  return [
    sql(db,`DELETE FROM jobs WHERE state IN ('pending','running') AND (
      (kind IN ('import','revert') AND ref IN (${ownedImports})) OR
      (kind='rebuild' AND ref IN (SELECT 'import:'||id FROM imports WHERE family_id=? UNION ALL
        SELECT 'revert:'||id FROM imports WHERE family_id=?)) OR
      (kind='rebuild' AND (sync_family_id=? OR (ref='refresh:'||? AND payload='{"kind":"rule_sync"}'))) OR
      (kind='account_delete' AND ref IN (${ownedAccounts})) OR
      (kind IN ('auto_categorize','auto_detect_merchants') AND ref=?)
    ) AND ${ownsHouseholdJob}`,job.ref,job.ref,job.ref,job.ref,job.ref,job.ref,job.ref,...guard),
    sql(db,`DELETE FROM data_enrichments WHERE (
      (enrichable_type='Entry' AND enrichable_id IN (SELECT id FROM entries WHERE account_id IN (${ownedAccounts}))) OR
      (enrichable_type='Transaction' AND enrichable_id IN (SELECT transaction_id FROM entries WHERE account_id IN (${ownedAccounts})))
    ) AND ${ownsHouseholdJob}`,job.ref,job.ref,...guard),
    ...['accounts','categories','tags','imports','budgets','mcp_requests'].map((table)=>sql(db,
      `DELETE FROM ${table} WHERE family_id=? AND ${ownsHouseholdJob}`,job.ref,...guard)),
    sql(db,`DELETE FROM merchants WHERE type='FamilyMerchant' AND family_id=? AND ${ownsHouseholdJob}`,job.ref,...guard),
  ]
}

export async function resetHousehold(db:D1Database,job:LeasedJob) {
  await db.batch([...removeFinancialRecords(db,job),...invalidateHouseholdCache(db,job),completeLeasedJob(db,job)])
}
