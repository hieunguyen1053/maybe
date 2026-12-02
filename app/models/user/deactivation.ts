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
        SELECT 1 FROM users other WHERE other.family_id=target.family_id AND other.id<>target.id AND (
          other.active=1 OR EXISTS(SELECT 1 FROM jobs WHERE id='user-purge:'||other.id AND state IN ('pending','running'))
        )
      )))`,maskedEmail,...scope,Number(allowOwner)),
    sql(db,`INSERT INTO jobs(id,kind,ref,payload)
      SELECT ?,'rebuild',id,? FROM (${inactive}) WHERE 1=1 ON CONFLICT(id) DO NOTHING`,jobId,userPurgePayload,...scope),
    ...['sessions','oauth_tokens','oauth_codes','mobile_devices','api_keys','recovery_codes','mfa_challenges','avatars'].map((table)=>
      sql(db,`DELETE FROM ${table} WHERE user_id IN (${inactive})`,...scope)),
    sql(db,`DELETE FROM oauth_clients WHERE owner_id IN (${inactive})`,...scope),
    sql(db,`UPDATE ledger_revision SET revision=revision+1 WHERE id=1 AND EXISTS(${inactive})`,...scope),
  ])
  if (queued.meta.changes) await enqueue(env,jobId)
  return updated.meta.changes===1
}
