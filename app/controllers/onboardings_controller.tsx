import { Hono } from 'hono'
import { raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import type { Environment, User } from '../../config/worker_types'
import { currency } from '../../lib/money'
import { validLocale } from '../helpers/languages_helper'
import { first, InputError, required, today } from '../models/application_record'
import { dateFormats } from '../models/period'
import { selectedOnboardingGoals } from '../models/user/onboarding'
import { updateUserProfile } from '../models/user/profile'
import { Wizard } from '../views/layouts/wizard'
import { OnboardingGoals } from '../views/onboardings/goals'
import { OnboardingPreferences } from '../views/onboardings/preferences'
import { OnboardingSetup } from '../views/onboardings/show'
import { form, impersonationBanner, redirect, type AppContext } from './application_controller'

export const onboardingRoutes = new Hono<Environment>()

type Household = {family_id:string;name:string;currency:string;date_format:string;timezone:string;country:string}
async function household(c:AppContext) {
  const family = await first<Household>(c.env.DB,'SELECT family_id,name,currency,date_format,timezone,country FROM family_preferences WHERE id=1')
  if (!family) throw new InputError('Household not found.',404)
  return family
}

function wizard(c:AppContext,title:string,step:1|2|3,content:Child,theme?:User['theme']) {
  return c.html(<>{raw('<!doctype html>')}<Wizard title={title} user={c.get('user')} sessionId={c.get('sessionId')} step={step} theme={theme}
    nonce={c.get('secureHeadersNonce')} alert={c.req.query('alert')?.slice(0,180)} topBanner={impersonationBanner(c)}>{content}</Wizard></>)
}

onboardingRoutes.get('/onboarding',async(c)=>{
  const user = c.get('user')
  const [family,photo] = await Promise.all([household(c),first(c.env.DB,'SELECT user_id FROM avatars WHERE user_id=?',user.id)])
  return wizard(c,'Set up your account',1,<OnboardingSetup user={user} family={family} hasPhoto={Boolean(photo)} />)
})

onboardingRoutes.get('/onboarding/preferences',async(c)=>{
  const user = c.get('user')
  if (user.role==='member') return redirect(c,user.onboarded_at?'/':'/onboarding')
  const family = await household(c)
  const locale = c.req.query('locale')
  const dateFormat = c.req.query('date_format')
  const previewDate = dateFormat&&dateFormats.some(([,value])=>value===dateFormat)?dateFormat:family.date_format
  const rawCurrency = c.req.query('currency')
  let previewCurrency = family.currency
  if (rawCurrency) {
    try { previewCurrency = currency(rawCurrency) } catch { /* Keep the saved currency for an invalid preview URL. */ }
  }
  const selected = c.req.query('theme')
  const theme = selected==='light'||selected==='dark'||selected==='system'?selected:user.theme
  return wizard(c,'Configure your preferences',2,<OnboardingPreferences user={user} familyId={family.family_id} currency={previewCurrency}
    dateFormat={previewDate} theme={theme} day={today(family.timezone)} selectedLocale={validLocale(locale)?locale:user.family_locale??'en'} />,theme)
})

onboardingRoutes.get('/onboarding/goals',(c)=>{
  const user = c.get('user')
  if (user.role==='member') return redirect(c,user.onboarded_at?'/':'/onboarding')
  return wizard(c,'Your goals',3,<OnboardingGoals user={user} />)
})

onboardingRoutes.get('/onboarding/trial',(c)=>redirect(c,'/'))

// Earlier Worker forms submitted directly to the wizard endpoints.
onboardingRoutes.post('/onboarding',async(c)=>{
  const fields = await form(c)
  const user = c.get('user')
  if (typeof fields.name==='string'&&fields.first_name===undefined&&fields.last_name===undefined) {
    const [firstName,...lastName] = required(fields.name,'Name',120).split(/\s+/)
    fields.first_name = firstName
    fields.last_name = lastName.join(' ')
  }
  const owner = user.role==='owner'
  const family = owner?{name:fields.family_name,country:fields.country}:{}
  await updateUserProfile(c.env.DB,user,fields,family,user.email,{onboarding:!owner&&!user.onboarded_at?{step:'member_profile'}:undefined})
  return redirect(c,owner?'/onboarding/preferences':'/')
})

onboardingRoutes.post('/onboarding/preferences',async(c)=>{
  const fields = await form(c)
  const user = c.get('user')
  if (user.role==='member') return redirect(c,user.onboarded_at?'/':'/onboarding')
  await updateUserProfile(c.env.DB,user,fields,fields,user.email,{onboarding:{step:'preferences'}})
  return redirect(c,'/onboarding/goals')
})

onboardingRoutes.post('/onboarding/goals',async(c)=>{
  const fields = await form(c)
  const user = c.get('user')
  if (user.role==='member') return redirect(c,user.onboarded_at?'/':'/onboarding')
  await updateUserProfile(c.env.DB,user,{},{},user.email,{onboarding:{step:'goals',goals:selectedOnboardingGoals(fields.goals)}})
  return redirect(c,'/')
})
