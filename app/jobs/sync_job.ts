import type { Bindings } from '../../config/worker_types'
import { first, sql } from '../models/application_record'
import { expiredSync, incompleteSync, waitingForSyncChildren, type SyncScope } from '../models/sync'
import { autoMatchFamilyTransfers } from '../models/transfer/matcher'
import { completeLeasedJob, type LeasedJob } from './data_cache_clear_job'

export type SyncJob = LeasedJob & { sync_scope:SyncScope; sync_family_id:string; sync_parent_id:string|null; cursor:string }
export type JobGuard = {query:string;args:(string|number)[]}
export const ownsSync = `SELECT 1 FROM jobs WHERE id=? AND state='running' AND lease=?
  AND sync_family_id=(SELECT family_id FROM family_preferences WHERE id=1)`

export function insertSync(db:D1Database,id:string,accountId?:string,guard?:JobGuard) {
  return sql(db,`INSERT INTO jobs(id,kind,ref,sync_scope,sync_family_id)
    SELECT ?,'rebuild',COALESCE(?,f.family_id),?,f.family_id FROM family_preferences f WHERE f.id=1
      AND (? IS NULL OR EXISTS(SELECT 1 FROM visible_accounts a WHERE a.id=? AND a.family_id=f.family_id))
      ${guard?`AND EXISTS(${guard.query})`:''}
    ON CONFLICT DO NOTHING`,id,accountId??null,accountId===undefined?'family':'account',accountId??null,accountId??null,...(guard?.args??[]))
}

export function createAccountSyncs(db:D1Database,job:SyncJob) {
  return sql(db,`INSERT INTO jobs(id,kind,ref,sync_scope,sync_family_id,sync_parent_id)
    SELECT lower(hex(randomblob(16))),'rebuild',a.id,'account',a.family_id,?
    FROM visible_accounts a WHERE a.family_id=? AND EXISTS(${ownsSync})
    ON CONFLICT DO NOTHING RETURNING id`,job.id,job.sync_family_id,job.id,job.lease)
}

export function waitForAccountSyncs(db:D1Database,job:SyncJob) {
  return sql(db,`UPDATE jobs SET cursor='children',lease=0 WHERE id=? AND EXISTS(${ownsSync})`,job.id,job.id,job.lease)
}

export async function performSync(env:Bindings,job:SyncJob) {
  const db = env.DB
  const family = await first(db,ownsSync,job.id,job.lease)
  const account = job.sync_scope==='family' || await first(db,'SELECT 1 FROM visible_accounts WHERE id=? AND family_id=?',
    job.ref,job.sync_family_id)
  if (family && account) {
    await env.COMPUTE.getByName('report').report()
    await autoMatchFamilyTransfers(db,{id:job.id,familyId:job.sync_family_id,lease:job.lease,cursor:job.cursor})
  }
  if (job.sync_scope==='account') {
    const rerun = "CASE WHEN cursor<>? THEN 'pending' ELSE 'complete' END"
    const finished = await sql(db,`UPDATE jobs SET state=${rerun},lease=0,attempts=CASE WHEN cursor<>? THEN 0 ELSE attempts END
      WHERE id=? AND state='running' AND lease=? RETURNING state`,job.cursor,job.cursor,job.id,job.lease).first<{state:string}>()
    return finished?.state==='pending'
  }
  if (job.sync_scope==='family' && await first(db,`SELECT 1 FROM jobs
    WHERE sync_parent_id=? AND state='failed' AND error IS NOT ? LIMIT 1`,job.id,expiredSync)) {
    await sql(db,`UPDATE jobs SET state='failed',error='An account refresh failed.',lease=0
      WHERE id=? AND state='running' AND lease=?`,job.id,job.lease).run()
  } else await completeLeasedJob(db,job).run()
  return false
}

export function readySyncParent(db:D1Database,id:string) {
  return first(db,`SELECT 1 FROM jobs WHERE id=? AND jobs.sync_scope='family'
    AND ${incompleteSync} AND jobs.cursor='children' AND jobs.lease=0 AND NOT (${waitingForSyncChildren})`,id)
}
