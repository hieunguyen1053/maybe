import { Hono } from 'hono'
import type { Environment, User } from '../../config/worker_types'
import { first, InputError, required, sql } from '../models/application_record'
import { form, redirect } from './application_controller'

export const impersonationRoutes = new Hono<Environment>()

function trueUser(c:Parameters<typeof form>[0]) {
  return c.get('trueUser') ?? c.get('user')
}

function canActAsSupport(user:User) {
  return user.role==='owner'
}

impersonationRoutes.post('/impersonation_sessions',async(c)=>{
  const actor=trueUser(c)
  if(!canActAsSupport(actor)) return c.notFound()
  const data=await form(c)
  const raw=data['impersonation_session[impersonated_id]']??data.impersonated_id
  const id=required(raw,'Member ID',64)
  const target=await first<User&{family_id:string}>(c.env.DB,`SELECT u.id,u.email,u.name,u.first_name,u.last_name,u.role,u.active,u.otp_secret,u.otp_required,
      u.theme,u.show_sidebar,u.default_period,u.onboarded_at,u.goals,u.rule_prompts_disabled,u.rule_prompt_dismissed_at,u.family_id
    FROM users u JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    WHERE u.id=? AND u.role='member' AND u.active=1`,id)
  if(!target) return c.notFound()
  if(target.id===actor.id) throw new InputError('Impersonator cannot be the same as the impersonated user.')
  const timestamp=new Date().toISOString()
  await sql(c.env.DB,`INSERT INTO impersonation_sessions(id,impersonator_id,impersonated_id,status,created_at,updated_at)
    VALUES (?,?,?,'pending',?,?)`,crypto.randomUUID(),actor.id,target.id,timestamp,timestamp).run()
  return redirect(c,'/','Access request sent.')
})

impersonationRoutes.post('/impersonation_sessions/join',async(c)=>{
  const actor=trueUser(c)
  if(!canActAsSupport(actor)) return c.notFound()
  const data=await form(c)
  const id=required(data.impersonation_session_id,'Impersonation session ID',64)
  const joined=await sql(c.env.DB,`UPDATE sessions SET active_impersonator_session_id=? WHERE digest=? AND user_id=?
    AND EXISTS(SELECT 1 FROM impersonation_sessions i JOIN users u ON u.id=i.impersonated_id
      WHERE i.id=? AND i.impersonator_id=? AND i.status='in_progress' AND u.active=1
        AND u.family_id=(SELECT family_id FROM family_preferences WHERE id=1))`,id,c.get('sessionDigest'),actor.id,id,actor.id).run()
  if(!joined.meta.changes) return c.notFound()
  return redirect(c,'/','Support session started.')
})

impersonationRoutes.on(['DELETE','POST'],'/impersonation_sessions/leave',async(c)=>{
  if(c.req.method==='POST'&&(await form(c))._method!=='delete') return c.notFound()
  const actor=trueUser(c)
  if(!canActAsSupport(actor)) return c.notFound()
  await sql(c.env.DB,'UPDATE sessions SET active_impersonator_session_id=NULL WHERE digest=? AND user_id=?',c.get('sessionDigest'),actor.id).run()
  return redirect(c,'/','Support session left.')
})

impersonationRoutes.on(['PUT','POST'],'/impersonation_sessions/:id/approve',async(c)=>{
  if(c.req.method==='POST'&&(await form(c))._method!=='put') return c.notFound()
  const actor=trueUser(c),timestamp=new Date().toISOString()
  const updated=await sql(c.env.DB,`UPDATE impersonation_sessions SET status='in_progress',updated_at=? WHERE id=? AND impersonated_id=?
    AND status='pending' AND impersonator_id IN (SELECT id FROM users WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1))`,
    timestamp,c.req.param('id'),actor.id).run()
  if(!updated.meta.changes) return c.notFound()
  return redirect(c,'/','Support access approved.')
})

impersonationRoutes.on(['PUT','POST'],'/impersonation_sessions/:id/reject',async(c)=>{
  if(c.req.method==='POST'&&(await form(c))._method!=='put') return c.notFound()
  const actor=trueUser(c),timestamp=new Date().toISOString()
  const updated=await sql(c.env.DB,`UPDATE impersonation_sessions SET status='rejected',updated_at=? WHERE id=? AND impersonated_id=?
    AND status='pending' AND impersonator_id IN (SELECT id FROM users WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1))`,
    timestamp,c.req.param('id'),actor.id).run()
  if(!updated.meta.changes) return c.notFound()
  return redirect(c,'/','Support access rejected.')
})

impersonationRoutes.on(['PUT','POST'],'/impersonation_sessions/:id/complete',async(c)=>{
  if(c.req.method==='POST'&&(await form(c))._method!=='put') return c.notFound()
  const actor=trueUser(c),timestamp=new Date().toISOString()
  const updated=await sql(c.env.DB,`UPDATE impersonation_sessions SET status='complete',updated_at=? WHERE id=? AND status='in_progress'
    AND (impersonator_id=? OR impersonated_id=?)`,timestamp,c.req.param('id'),actor.id,actor.id).run()
  if(!updated.meta.changes) return c.notFound()
  return redirect(c,'/','Support session ended.')
})
