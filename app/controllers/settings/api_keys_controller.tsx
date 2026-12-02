import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'
import { familyTimeZone, first, InputError, sql } from '../../models/application_record'
import { ApiKeyForm } from '../../views/settings/api_keys/new'
import { ApiKeySettings, type ActiveKey } from '../../views/settings/api_keys/show'
import { form, redirect, redirectAlert, render } from '../application_controller'
import { createApiKey, decryptApiKeyDisplay, digest, revoke } from '../concerns/authentication'

export const apiKeyRoutes = new Hono<Environment>()
const path = '/settings/api_key'
const activeId = (db:D1Database,userId:string)=>first<{id:string}>(db,'SELECT id FROM api_keys WHERE user_id=? AND revoked_at IS NULL',userId)

apiKeyRoutes.get(path+'/new',async(c)=>{
  const active = await activeId(c.env.DB,c.get('user').id)
  if (active&&c.req.query('regenerate')===undefined) return redirect(c,path)
  return render(c,'Create New API Key',<ApiKeyForm replacing={Boolean(active)} />)
})

apiKeyRoutes.post(path,async(c)=>{
  const data = await form(c)
  const user = c.get('user')
  const name = data['api_key[name]']??data.name
  const scope = data['api_key[scopes]']??data['api_key[scope]']??data.scope
  try {
    const {token,tokenDigest,sealed} = await createApiKey(c.env,user,{name,scope})
    if (!sealed) await sql(c.env.DB,`UPDATE sessions SET settings=json_set(settings,'$.api_key_flash',?) WHERE digest=? AND user_id=?
      AND EXISTS(SELECT 1 FROM api_keys WHERE digest=? AND revoked_at IS NULL)`,token,c.get('sessionDigest'),user.id,tokenDigest).run()
  } catch (error) {
    if (!(error instanceof InputError)||error.status!==422) throw error
    const active = await activeId(c.env.DB,user.id)
    return render(c,'Create New API Key',<ApiKeyForm replacing={Boolean(active)} name={typeof name==='string'?name:undefined}
      scope={typeof scope==='string'?scope:undefined} error={error.message} />,422)
  }
  return redirect(c,path,'Your API key has been created successfully')
})

apiKeyRoutes.get(path,async(c)=>{
  const db = c.env.DB
  const user = c.get('user')
  const session = c.get('sessionDigest')
  const [[keys,flash],timeZone] = await Promise.all([
    db.batch([
      sql(db,`SELECT name,scope,created_at,last_used_at,digest,display_ciphertext,display_iv FROM api_keys
        WHERE user_id=? AND revoked_at IS NULL`,user.id),
      sql(db,"SELECT json_extract(settings,'$.api_key_flash') AS token FROM sessions WHERE digest=? AND user_id=?",session,user.id),
      sql(db,`UPDATE sessions SET settings=json_remove(settings,'$.api_key_flash') WHERE digest=? AND user_id=?
        AND json_extract(settings,'$.api_key_flash') IS NOT NULL`,session,user.id),
    ]),
    familyTimeZone(db),
  ])
  const active = keys.results[0] as (ActiveKey & {digest:string;display_ciphertext:string|null;display_iv:string|null})|undefined
  const oneTime = (flash.results[0] as {token?:unknown}|undefined)?.token
  const token = !active?null:typeof oneTime==='string'&&await digest(oneTime)===active.digest?oneTime:
    await decryptApiKeyDisplay(c.env,active.display_ciphertext,active.display_iv)
  return render(c,'API Key',<ApiKeySettings active={active} token={token} timeZone={timeZone} requestOrigin={new URL(c.req.url).origin} />)
})

apiKeyRoutes.delete(path,async(c)=>{
  const user = c.get('user')
  const active = await activeId(c.env.DB,user.id)
  if (!active) return redirectAlert(c,path,'Failed to revoke API key')
  await revoke(c.env,'key',active.id,user)
  return redirect(c,path,'API key has been revoked successfully')
})
