import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { enqueueHouseholdMaintenance } from '../jobs/application_job'
import { InputError, sql } from '../models/application_record'
import { deactivateUser } from '../models/user/deactivation'
import { avatarData, avatarLimit, type Avatar } from '../models/user/avatar'
import { selectedOnboardingGoals, type OnboardingUpdate } from '../models/user/onboarding'
import { updateUserProfile } from '../models/user/profile'
import { emailAddress, resetMember, signOut } from './concerns/authentication'
import { backPath, form, jsonObject, redirect, redirectAlert, type AppContext } from './application_controller'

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
  let data:Record<string,string|string[]>
  let multipartData:FormData|undefined
  if (multipart) {
    if ((await c.req.raw.clone().arrayBuffer()).byteLength>avatarLimit+32_000) throw new InputError('Request is too large.',413)
    multipartData=await c.req.formData()
    data={}
    for (const [key,value] of multipartData) {
      if (typeof value!=='string') continue
      const previous=data[key]
      data[key]=Array.isArray(previous)?[...previous,value]:previous===undefined?value:[previous,value]
    }
  } else data=await form(c)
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
  const upload = multipartData?.get('user[profile_image]')
  if (upload instanceof File && upload.size>avatarLimit) throw new InputError('Image must be 10 MB or smaller.',422)
  const avatar = upload instanceof File&&upload.size ? avatarData(await upload.arrayBuffer(),upload.type) : undefined
  return {user,family,avatar}
}

userRoutes.on(['PATCH','PUT','POST'],'/users/:id', async(c)=>{
  const actor = c.get('user')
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

userRoutes.on(['PATCH', 'POST'], '/users/:id/rule_prompt_settings', async (c) => {
  const user = c.get('user')
  const contentType = c.req.header('content-type')?.split(';')[0].trim().toLowerCase()
  let data: Record<string, unknown>
  if (contentType === 'application/json') {
    const body = await jsonObject(c)
    if (!body.user || typeof body.user !== 'object' || Array.isArray(body.user)) throw new InputError('Required parameters are missing or invalid.', 400)
    data = body.user as Record<string, unknown>
  } else {
    const fields = await form(c)
    data = {}
    let userRoot = false
    for (const [key, value] of Object.entries(fields)) {
      if (key === 'user') userRoot = true
      const nested = /^user\[([^\]]+)\]$/.exec(key)
      if (nested) { userRoot = true; data[nested[1]] = value }
    }
    if (!userRoot) throw new InputError('Required parameters are missing or invalid.', 400)
  }
  const updates: string[] = []
  const values: (string | number | null)[] = []
  if (Object.hasOwn(data, 'rule_prompt_dismissed_at')) {
    const submitted = data.rule_prompt_dismissed_at
    const timestamp = Array.isArray(submitted) ? submitted.at(-1) : submitted
    const parsed = typeof timestamp === 'string' && timestamp.trim() ? Date.parse(timestamp) : Number.NaN
    updates.push('rule_prompt_dismissed_at=?')
    values.push(Number.isFinite(parsed) ? new Date(parsed).toISOString() : null)
  }
  if (Object.hasOwn(data, 'rule_prompts_disabled')) {
    const submitted = data.rule_prompts_disabled
    const disabled = Array.isArray(submitted) ? submitted.at(-1) : submitted
    updates.push('rule_prompts_disabled=?')
    values.push(disabled === false || typeof disabled === 'string' && ['0', 'f', 'false', 'off'].includes(disabled.trim().toLowerCase()) ? 0 : 1)
  }
  if (updates.length) await sql(c.env.DB, `UPDATE users SET ${updates.join(',')} WHERE id=?`, ...values, user.id).run()
  if (c.req.header('Accept')?.includes('text/vnd.turbo-stream.html')) {
    return c.html(<turbo-stream action="update" target="cta"><template></template></turbo-stream>, 200,
      { 'Content-Type': 'text/vnd.turbo-stream.html; charset=UTF-8', Vary: 'Accept' })
  }
  return redirect(c, backPath(c, '/settings/profile'))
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
  const user = c.get('user')
  const deactivated = await deactivateUser(c.env,user.id,user.role==='owner')
  if (!deactivated) return redirectAlert(c,'/settings/profile','Admin cannot delete account while other users are present. Please delete all members first.')
  await signOut(c)
  return redirect(c,'/','Your account has been deleted.')
})
