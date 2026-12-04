import { rows, sql } from './application_record'
import { dispatchJob, type JobQueue } from '../jobs/dispatch'

export const expiredSync = 'The refresh expired.'
export const incompleteSync = "state IN ('pending','running')"
const staleAfter = 86_400
const visibleFor = 300

export type SyncScope = 'account' | 'family'
export type SyncVisibility = { family:boolean; accountIds:Set<string> }

export async function visibleSyncs(db:D1Database):Promise<SyncVisibility> {
  const records = await rows<{sync_scope:SyncScope;ref:string}>(db,`SELECT sync_scope,ref FROM jobs
    WHERE sync_family_id=(SELECT family_id FROM family_preferences WHERE id=1)
      AND sync_scope IS NOT NULL AND ${incompleteSync} AND created_at>unixepoch()-?`,visibleFor)
  return {
    family:records.some(({sync_scope})=>sync_scope==='family'),
    accountIds:new Set(records.filter(({sync_scope})=>sync_scope==='account').map(({ref})=>ref)),
  }
}

export function expireSyncs(db:D1Database) {
  return sql(db,`UPDATE jobs SET state='failed',lease=0,error=? WHERE sync_scope IS NOT NULL
    AND ${incompleteSync} AND created_at<unixepoch()-?`,expiredSync,staleAfter)
}

export const waitingForSyncChildren = `COALESCE(jobs.sync_scope='family' AND jobs.cursor='children',0)
  AND EXISTS(SELECT 1 FROM jobs child WHERE child.sync_parent_id=jobs.id AND child.${incompleteSync})`

type SyncGuard = { query:string; values:string[] }

export async function commitAccountWrites(db:D1Database,statements:D1PreparedStatement[],accountIds:readonly string[],queue?:JobQueue,guard?:SyncGuard) {
  if (!queue || !accountIds.length) return db.batch(statements)
  const result = await db.batch<{id:string;cursor:string}>([
    ...statements,
    expireSyncs(db),
    sql(db,`INSERT INTO jobs(id,kind,ref,sync_scope,sync_family_id)
      SELECT lower(hex(randomblob(16))),'rebuild',a.id,'account',a.family_id
      FROM visible_accounts a JOIN family_preferences f ON f.id=1 AND f.family_id=a.family_id
      WHERE a.id IN (SELECT value FROM json_each(?)) ${guard?`AND EXISTS(${guard.query})`:''}
      ON CONFLICT(sync_family_id,sync_scope,ref) WHERE sync_scope IS NOT NULL AND state IN ('pending','running')
      DO UPDATE SET cursor=CAST(CAST(jobs.cursor AS INTEGER)+1 AS TEXT) WHERE jobs.state='running'
      RETURNING id,cursor`,JSON.stringify(accountIds),...(guard?.values??[])),
  ])
  for (const {id,cursor} of result.at(-1)!.results) {
    if (!cursor) await dispatchJob(queue,id)
  }
  return result.slice(0,statements.length)
}
