import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'
import { first, InputError } from '../../models/application_record'
import { updateUserProfile } from '../../models/user/profile'
import { PreferencesShow, type Preferences } from '../../views/settings/preferences/show'
import { form, redirect, render } from '../application_controller'

export const preferenceRoutes = new Hono<Environment>()

preferenceRoutes.get('/settings/preferences',async(c)=>{
  const family = await first<Preferences>(c.env.DB,'SELECT family_id,currency,date_format,timezone,locale,country FROM family_preferences WHERE id=1')
  if (!family) throw new InputError('Household not found.',404)
  return render(c,'Preferences',<PreferencesShow user={c.get('user')} family={family} />)
})

preferenceRoutes.post('/settings/preferences',async(c)=>{
  const fields = await form(c)
  const user = c.get('user')
  await updateUserProfile(c.env.DB,user,fields,fields,user.email)
  return redirect(c,'/settings/preferences','Preferences saved.')
})
