import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { enqueueHouseholdMaintenance } from '../jobs/application_job'
import { InputError } from '../models/application_record'
import { deactivateUser } from '../models/user/deactivation'
import { avatarData, avatarLimit, type Avatar } from '../models/user/avatar'
import { selectedOnboardingGoals, type OnboardingUpdate } from '../models/user/onboarding'
import { updateUserProfile } from '../models/user/profile'
import { emailAddress, resetMember, signOut } from './concerns/authentication'
import { form, jsonObject, redirect, redirectAlert, type AppContext } from './application_controller'

export const userRoutes = new Hono<Environment>()

type Fields = Record<string,unknown>
const record = (value:unknown):Fields => value!==null && typeof value==='object' && !Array.isArray(value) ? value as Fields : {}

async function userParams(c:AppContext):Promise<{user:Fields;family:Fields;avatar?:Avatar}> {
  if (c.req.header('Content-Type')?.includes('application/json')) {
    const body = await jsonObject(c,64000)
    const user = record(body.user)
    return {user,family:record(user.family_attributes)}
  }
  const multipart = c.req.header('Content-Type')?.includes('multipart/form-data')
  const data = await form(c,multipart?avatarLimit+32_000:undefined)
  const user:Fields = {}, family:Fields = {}
  for (const [key,value] of Object.entries(data)) {
    if (typeof value!=='string') continue
    const nested = /^user\[family_attributes\]\[([a-z_]+)\]$/.exec(key)
    if (nested) family[nested[1]] = value
    else {
      const direct = /^user\[([a-z_]+)\]$/.exec(key)
      if (direct) user[direct[1]] = value
      else if (['email','first_name','last_name','redirect_to'].includes(key)) user[key] = value
    }
  }
  user.goals = data['user[goals][]']??user.goals
  const upload = multipart?(await c.req.formData()).get('user[profile_image]'):null
  if (upload instanceof File && upload.size>avatarLimit) throw new InputError('Image must be smaller than 300 KB.',413)
  const avatar = upload instanceof File&&upload.size ? avatarData(await upload.arrayBuffer(),upload.type) : undefined
  return {user,family,avatar}
}

userRoutes.on(['PATCH','PUT','POST'],'/users/:id', async(c)=>{
  const actor = c.get('user')
  if (actor.id!==c.req.param('id')) return c.notFound()
  const {user,family,avatar} = await userParams(c)
  const email = typeof user.email==='string' ? emailAddress(user.email) : actor.email
  const destination = user.redirect_to
  let onboarding:OnboardingUpdate|undefined
  if (actor.role==='owner'&&destination==='goals'&&user.set_onboarding_preferences_at) onboarding={step:'preferences'}
  if (actor.role==='owner'&&(destination==='home'||destination==='trial')&&user.set_onboarding_goals_at&&user.onboarded_at)
    onboarding={step:'goals',goals:selectedOnboardingGoals(user.goals)}
  if (actor.role==='member'&&!actor.onboarded_at&&destination==='home'&&user.onboarded_at) onboarding={step:'member_profile'}
  const navigate = await updateUserProfile(c.env.DB,actor,user,onboarding?.step==='member_profile'?{}:family,email,{avatar,onboarding})
  if (c.req.header('Accept')?.includes('application/json') || (!navigate && typeof destination!=='string')) return c.body(null,200)
  switch (destination) {
    case 'home': return redirect(c,'/')
    case 'onboarding_preferences': return redirect(c,'/onboarding/preferences')
    case 'preferences': return redirect(c,'/settings/preferences','Your profile has been updated.')
    case 'goals': return redirect(c,'/onboarding/goals')
    case 'trial': return redirect(c,'/onboarding/trial')
    default: return redirect(c,'/settings/profile','Your profile has been updated.')
  }
})

userRoutes.on(['POST','DELETE'],'/users/:id/reset',async(c)=>{
  const id = c.req.param('id')
  const user = c.get('user')
  if (id===user.id && c.req.method==='DELETE') {
    if (user.role!=='owner') return redirectAlert(c,'/settings/profile','You are not authorized to perform this action')
    const body = c.req.header('content-type')?.includes('form') ? await form(c) : {}
    if (body.password!==undefined) throw new InputError('Use Change password to update your password.')
    await enqueueHouseholdMaintenance(c.env,'family_reset')
    return redirect(c,'/settings/profile','Household reset started.')
  }
  if (user.role!=='owner') throw new InputError('Only the owner can perform this action.',403)
  await resetMember(c.env,id,(await form(c)).password)
  return redirect(c,'/settings/members','Password reset and active sessions revoked.')
})
userRoutes.delete('/users/:id',async(c)=>{
  const id = c.req.param('id')
  const user = c.get('user')
  if (user.role!=='owner' && id!==user.id) throw new InputError('Only the owner can perform this action.',403)
  const deactivated = await deactivateUser(c.env,id,id===user.id&&user.role==='owner')
  if (!deactivated) return redirectAlert(c,'/settings/profile','Remove all household members before deleting the owner account.')
  if (id===user.id) {
    await signOut(c)
    return redirect(c,'/','Your account has been deleted.')
  }
  return redirect(c,'/settings/members','Member removed.')
})
