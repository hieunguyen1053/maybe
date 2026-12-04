import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'
import { first, InputError, required, rows } from '../../models/application_record'
import { updateUserProfile } from '../../models/user/profile'
import { ProfileShow, type Household, type Member } from '../../views/settings/profiles/show'
import { form, redirect, redirectAlert, render } from '../application_controller'
import { emailAddress } from '../concerns/authentication'
import { removeMember } from '../../models/user/deactivation'

export const profileRoutes = new Hono<Environment>()

profileRoutes.get('/settings/profile',async(c)=>{
  const db = c.env.DB
  const [family,members,avatar] = await Promise.all([
    first<Household>(db,'SELECT family_id,name FROM family_preferences WHERE id=1'),
    rows<Member>(db,`SELECT id,name,role FROM users WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1)
      ORDER BY created_at,id`),
    first(db,'SELECT user_id FROM avatars WHERE user_id=?',c.get('user').id),
  ])
  if (!family) throw new InputError('Household not found.',404)
  const ownerAccess = c.get('trueUser')?.role==='owner' ? c.get('impersonation') : undefined
  return render(c,'Account',<ProfileShow user={c.get('user')} family={family} members={members} hasProfileImage={Boolean(avatar)}
    ownerAccess={ownerAccess} />)
})

profileRoutes.post('/settings/profile',async(c)=>{
  const fields = await form(c)
  const user = c.get('user')
  if (typeof fields.name==='string' && fields.first_name===undefined && fields.last_name===undefined) {
    const [firstName,...lastParts] = required(fields.name,'Name',120).split(/\s+/)
    fields.first_name = firstName
    fields.last_name = lastParts.join(' ')
  }
  if (fields.email===undefined) fields.email = user.email
  await updateUserProfile(c.env.DB,user,fields,{},emailAddress(fields.email))
  return redirect(c,'/settings/profile','Profile saved.')
})

profileRoutes.delete('/settings/profile',async(c)=>{
  const actor=c.get('user')
  if(actor.role!=='owner') return redirectAlert(c,'/settings/profile','You are not authorized to remove members.')
  const id = required(c.req.query('user_id'),'Member ID',64)
  if(id===actor.id) return redirectAlert(c,'/settings/profile','You cannot remove yourself from the account.')
  if(!await removeMember(c.env.DB,id,actor.id)) return redirectAlert(c,'/settings/profile','Failed to remove member.')
  return redirect(c,'/settings/profile','Member removed successfully.')
})
