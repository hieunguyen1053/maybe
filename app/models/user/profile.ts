import type { User } from '../../../config/worker_types'
import { currency } from '../../../lib/money'
import { validLocale } from '../../helpers/languages_helper'
import { first, InputError, optional, required, sql, touchLedger } from '../application_record'
import { countries } from '../countries'
import { dateFormats, periods } from '../period'
import { saveAvatar, type Avatar } from './avatar'
import type { OnboardingUpdate } from './onboarding'

type Fields = Record<string,unknown>
type Assignment = [key:string,value:string|number|null]

function householdSettings(family:Fields, user:User) {
  const updates:Assignment[] = []
  if (user.role==='owner' && typeof family.name==='string') updates.push(['name',required(family.name,'Household name',120)])
  if (user.role==='owner' && typeof family.currency==='string') updates.push(['currency',currency(family.currency)])
  if (typeof family.date_format==='string') {
    if (!dateFormats.some(([,format])=>format===family.date_format)) throw new InputError('Select a valid date format.')
    updates.push(['date_format',family.date_format])
  }
  if (typeof family.locale==='string') {
    if (!validLocale(family.locale)) throw new InputError('Select a valid language.')
    updates.push(['locale',family.locale])
  }
  if (typeof family.timezone==='string') {
    const timezone = required(family.timezone,'Time zone',100)
    try { new Intl.DateTimeFormat('en',{timeZone:timezone}) } catch { throw new InputError('Select a valid time zone.') }
    updates.push(['timezone',timezone])
  }
  if (typeof family.country==='string') {
    const country = required(family.country,'Country',2).toUpperCase()
    if (!countries.some(({value})=>value===country)) throw new InputError('Select a valid country.')
    updates.push(['country',country])
  }
  return updates
}

export async function updateUserProfile(db:D1Database,user:User,fields:Fields,family:Fields,email:string,
  {avatar,onboarding}:{avatar?:Avatar;onboarding?:OnboardingUpdate}={}) {
  const updates:Assignment[] = []
  const changedProfile = typeof fields.first_name==='string' || typeof fields.last_name==='string' || typeof fields.email==='string'
  if (changedProfile) {
    if (email!==user.email && await first(db,'SELECT id FROM users WHERE email=? COLLATE NOCASE AND id<>?',email,user.id))
      throw new InputError('An account already uses this email.',409)
    const firstName = typeof fields.first_name==='string' ? optional(fields.first_name.trim(),'First name',120) : user.first_name??null
    const lastName = typeof fields.last_name==='string' ? optional(fields.last_name.trim(),'Last name',120) : user.last_name??null
    updates.push(['name',[firstName,lastName].filter(Boolean).join(' ')||email],['first_name',firstName],['last_name',lastName],['email',email])
  }
  const {theme,show_sidebar:sidebar,default_period:period} = fields
  if (theme==='light'||theme==='dark'||theme==='system') updates.push(['theme',theme])
  const sidebarOn = sidebar===true||sidebar==='true'||sidebar==='1'
  if (sidebarOn||sidebar===false||sidebar==='false'||sidebar==='0') updates.push(['show_sidebar',Number(sidebarOn)])
  if (typeof period==='string') {
    if (!Object.hasOwn(periods,period)) throw new InputError('Select a valid default period.')
    updates.push(['default_period',period])
  }

  if (onboarding) {
    const stamp = new Date().toISOString()
    if (onboarding.step==='preferences') updates.push(['set_onboarding_preferences_at',stamp])
    if (onboarding.step==='goals') updates.push(['goals',JSON.stringify(onboarding.goals)],['set_onboarding_goals_at',stamp],['onboarded_at',stamp])
    if (onboarding.step==='member_profile') updates.push(['onboarded_at',stamp])
  }

  if (typeof family.id==='string' && !await first(db,'SELECT id FROM family_preferences WHERE id=1 AND family_id=?',family.id))
    throw new InputError('Household not found.',404)
  const household = householdSettings(family,user)
  const statements:D1PreparedStatement[] = []
  if (updates.length) statements.push(sql(db,'UPDATE users SET '+updates.map(([field])=>field+'=?').join(',')+' WHERE id=? AND active=1',
    ...updates.map(([,value])=>value),user.id))
  if (household.length) {
    statements.push(sql(db,'UPDATE family_preferences SET '+household.map(([field])=>field+'=?').join(',')+
      ' WHERE id=1 AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND family_id=family_preferences.family_id)',
      ...household.map(([,value])=>value),user.id))
    if (household.some(([field])=>['currency','timezone','locale'].includes(field))) statements.push(touchLedger(db))
  }
  const removePhoto = fields.delete_profile_image==='1'||fields.delete_profile_image===true
  if (avatar) statements.push(...saveAvatar(db,user.id,avatar))
  else if (removePhoto) statements.push(sql(db,'DELETE FROM avatars WHERE user_id=?',user.id))
  if (statements.length) await db.batch(statements)
  return changedProfile || household.length>0 || typeof period==='string' || removePhoto || Boolean(avatar||onboarding)
}
