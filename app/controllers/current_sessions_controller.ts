import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { InputError, sql } from '../models/application_record'
import { form, jsonObject, type AppContext } from './application_controller'

export const currentSessionRoutes = new Hono<Environment>()

function present(value:unknown) {
  return typeof value==='string' ? Boolean(value.trim()) : typeof value==='number' || value===true
}

async function preferences(c:AppContext) {
  if (c.req.header('Content-Type')?.includes('application/json')) {
    const {current_session} = await jsonObject(c)
    if (current_session && typeof current_session==='object' && !Array.isArray(current_session) && Object.keys(current_session).length) {
      return current_session as Record<string,unknown>
    }
  } else if (c.req.header('Content-Type')) {
    const fields = await form(c)
    if (Object.keys(fields).some((key)=>key.startsWith('current_session['))) {
      const last = (value:string|string[]|undefined)=>Array.isArray(value)?value.at(-1):value
      return {tab_key:last(fields['current_session[tab_key]']),tab_value:last(fields['current_session[tab_value]'])}
    }
  }
  throw new InputError('Required parameters are missing or invalid',400)
}

currentSessionRoutes.on(['PATCH','PUT'],'/current_session',async(c)=>{
  const {tab_key,tab_value} = await preferences(c)
  if (present(tab_key) && present(tab_value)) {
    await sql(c.env.DB,`UPDATE sessions SET settings=json_set(settings,'$.tab_preferences',
      json_patch(COALESCE(json_extract(settings,'$.tab_preferences'),'{}'),json_object(?,json(?)))) WHERE digest=?`,
    String(tab_key),JSON.stringify(tab_value),c.get('sessionDigest')).run()
  }
  return c.body(null,200)
})
