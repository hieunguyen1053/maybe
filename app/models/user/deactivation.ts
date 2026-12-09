import type { Bindings } from '../../../config/worker_types'
import { enqueue } from '../../jobs/application_job'
import { userPurgePayload } from '../../jobs/user_purge_job'
import { first, InputError, sql } from '../application_record'

export async function deactivateUser(env:Bindings,id:string,allowOwner=false) {
  const db = env.DB
  const user = await first<{email:string;role:'owner'|'member';active:number;family_id:string}>(db,`SELECT email,role,active,family_id FROM users
    WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`,id)
  if (!user || !user.active || (user.role==='owner'&&!allowOwner)) throw new InputError('Member not found.',404)

  const maskedEmail = user.email.replace('@',`-deactivated-${crypto.randomUUID()}@`)
  const jobId = `user-purge:${id}`
  const inactive = 'SELECT id FROM users WHERE id=? AND family_id=? AND active=0'
  const scope = [id,user.family_id] as const
  const [updated,queued] = await db.batch([
    sql(db,`UPDATE users AS target SET active=0,email=? WHERE target.id=? AND target.family_id=? AND target.active=1
      AND (target.role='member' OR (? AND NOT EXISTS (
        SELECT 1 FROM users other WHERE other.family_id=target.family_id AND other.id<>target.id
      )))`,maskedEmail,...scope,Number(allowOwner)),
    sql(db,`INSERT INTO jobs(id,kind,ref,payload)
      SELECT ?,'rebuild',id,? FROM (${inactive}) WHERE 1=1 ON CONFLICT(id) DO NOTHING`,jobId,userPurgePayload,...scope),
    ...['sessions','oauth_tokens','oauth_codes','mobile_devices','api_keys','recovery_codes','mfa_challenges','avatars'].map((table)=>
      sql(db,`DELETE FROM ${table} WHERE user_id IN (${inactive})`,...scope)),
    sql(db,`DELETE FROM impersonation_sessions WHERE impersonator_id IN (${inactive}) OR impersonated_id IN (${inactive})`,...scope,...scope),
    sql(db,`DELETE FROM oauth_clients WHERE owner_id IN (${inactive})`,...scope),
    sql(db,`UPDATE ledger_revision SET revision=revision+1 WHERE id=1 AND EXISTS(${inactive})`,...scope),
  ])
  if (queued.meta.changes) await enqueue(env,jobId)
  return updated.meta.changes===1
}

export async function removeMember(db:D1Database,id:string,currentUserId:string) {
  const member=await first<{family_id:string;role:'owner'|'member'}>(db,`SELECT id,family_id,role FROM users
    WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`,id)
  if(!member) throw new InputError('User not found.',404)
  if(id===currentUserId||member.role!=='member') return false
  const [,deleted]=await db.batch([
    sql(db,"DELETE FROM jobs WHERE id=? AND kind='rebuild' AND payload=?",'user-purge:'+id,userPurgePayload),
    sql(db,"DELETE FROM users WHERE id=? AND family_id=? AND role='member' RETURNING id",id,member.family_id),
  ])
  return deleted.results.length===1
}
