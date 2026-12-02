import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'
import { first, InputError, required, rows } from '../../models/application_record'
import { updateUserProfile } from '../../models/user/profile'
import { ProfileShow, type Household, type Member } from '../../views/settings/profiles/show'
import { form, redirect, render } from '../application_controller'
import { emailAddress, ownerOnly } from '../concerns/authentication'
import { deactivateUser } from '../../models/user/deactivation'

export const profileRoutes = new Hono<Environment>()

profileRoutes.get('/settings/profile',async(c)=>{
  const db = c.env.DB
  const [family,members] = await Promise.all([
    first<Household>(db,'SELECT family_id,name FROM family_preferences WHERE id=1'),
    rows<Member>(db,`SELECT id,name,role FROM users WHERE active=1 AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)
      ORDER BY created_at,id`),
  ])
  if (!family) throw new InputError('Household not found.',404)
  return render(c,'Account',<ProfileShow user={c.get('user')} family={family} members={members} />)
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

profileRoutes.delete('/settings/profile',ownerOnly,async(c)=>{
  const id = required(c.req.query('user_id'),'Member ID',64)
  await deactivateUser(c.env,id)
  return redirect(c,'/settings/profile','Member removed.')
})
