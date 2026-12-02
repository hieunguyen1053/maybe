import { first, InputError, sql } from '../models/application_record'
import { completeLeasedJob, invalidateHouseholdCache, ownsHouseholdJob, type LeasedJob } from './data_cache_clear_job'
import { removeFinancialRecords } from './family_reset_job'

export const userPurgePayload = '{"kind":"user_purge"}'
const ownsPurge = "EXISTS(SELECT 1 FROM jobs WHERE id=? AND state='running' AND lease=?)"

export async function purgeUser(db:D1Database,job:LeasedJob) {
  const target = await first<{family_id:string;role:'owner'|'member'}>(db,`SELECT family_id,role FROM users WHERE id=? AND active=0
    AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`,job.ref)
  if (!target) {
    await completeLeasedJob(db,job).run()
    return
  }
  if (target.role==='member') {
    await db.batch([
      sql(db,`DELETE FROM users WHERE id=? AND family_id=? AND role='member' AND active=0 AND ${ownsPurge}`,
        job.ref,target.family_id,job.id,job.lease),
      completeLeasedJob(db,job),
    ])
    return
  }

  const familyId = target.family_id
  if (await first(db,'SELECT id FROM users WHERE family_id=? AND active=1 LIMIT 1',familyId))
    throw new InputError('Remove all household members before deleting the owner account.',409)
  const household = {...job,ref:familyId}
  const guard = [familyId,job.id,job.lease] as const
  const exclusiveMarket = `NOT EXISTS(SELECT 1 FROM accounts WHERE family_id<>?)
    AND NOT EXISTS(SELECT 1 FROM imports WHERE family_id<>?)`
  await db.batch([
    sql(db,`DELETE FROM jobs WHERE id<>? AND state IN ('pending','running') AND (
      (kind='rule' AND ref IN (SELECT id FROM rules WHERE family_id=?)) OR
      (kind='rebuild' AND ref=? AND payload IN ('{"kind":"data_cache_clear"}','{"kind":"family_reset"}')) OR
      (kind='rebuild' AND payload=? AND ref IN (SELECT id FROM users WHERE family_id=?))
    ) AND ${ownsHouseholdJob}`,job.id,familyId,familyId,userPurgePayload,familyId,...guard),
    ...removeFinancialRecords(db,household),
    sql(db,`DELETE FROM family_exports WHERE family_id=? AND ${ownsHouseholdJob}`,familyId,...guard),
    sql(db,`DELETE FROM rules WHERE family_id=? AND ${ownsHouseholdJob}`,familyId,...guard),
    sql(db,`DELETE FROM login_attempts WHERE ${exclusiveMarket} AND ${ownsHouseholdJob}`,familyId,familyId,...guard),
    sql(db,`DELETE FROM exchange_rates WHERE ${exclusiveMarket} AND ${ownsHouseholdJob}`,familyId,familyId,...guard),
    sql(db,`DELETE FROM securities WHERE ${exclusiveMarket} AND ${ownsHouseholdJob}`,familyId,familyId,...guard),
    ...invalidateHouseholdCache(db,household),
    sql(db,`DELETE FROM users WHERE family_id=? AND active=0 AND ${ownsHouseholdJob}`,familyId,...guard),
    sql(db,`DELETE FROM family_preferences WHERE id=1 AND family_id=? AND ${ownsPurge}
      AND NOT EXISTS(SELECT 1 FROM users WHERE users.family_id=family_preferences.family_id)`,familyId,job.id,job.lease),
    completeLeasedJob(db,job),
  ])
}
