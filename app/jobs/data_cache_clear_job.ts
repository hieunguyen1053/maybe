import { sql } from '../models/application_record'

export type LeasedJob = {id:string;ref:string;lease:number}
export const ownsHouseholdJob = `EXISTS(SELECT 1 FROM family_preferences WHERE id=1 AND family_id=?)
  AND EXISTS(SELECT 1 FROM jobs WHERE id=? AND state='running' AND lease=?)`

export function completeLeasedJob(db:D1Database,job:LeasedJob) {
  return sql(db,"UPDATE jobs SET state='complete',lease=0 WHERE id=? AND state='running' AND lease=?",job.id,job.lease)
}

export function invalidateHouseholdCache(db:D1Database,job:LeasedJob) {
  return [
    sql(db,`DELETE FROM snapshots WHERE ${ownsHouseholdJob}`,job.ref,job.id,job.lease),
    sql(db,`UPDATE ledger_revision SET revision=revision+1 WHERE id=1 AND ${ownsHouseholdJob}`,job.ref,job.id,job.lease),
  ]
}
